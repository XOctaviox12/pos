-- Asignación simple: una tasa por producto. El snapshot de cada venta conserva el importe fiscal aplicado.
create table public.product_taxes (
  organization_id uuid not null,
  product_id uuid not null,
  tax_id uuid not null,
  updated_at timestamptz not null default now(),
  primary key (organization_id, product_id),
  foreign key (product_id, organization_id) references public.products(id, organization_id),
  foreign key (tax_id, organization_id) references public.taxes(id, organization_id)
);
create index product_taxes_tax on public.product_taxes(organization_id, tax_id);
alter table public.product_taxes enable row level security;
create policy product_taxes_select on public.product_taxes for select to authenticated
  using (public.has_org_access(organization_id));
revoke all on public.product_taxes from anon, authenticated;
grant select on public.product_taxes to authenticated;

alter table public.sale_items add column tax_cents bigint not null default 0 check (tax_cents >= 0);
create or replace function public.assign_product_tax(p_org uuid,p_product uuid,p_tax uuid default null)
returns boolean language plpgsql security definer set search_path=public
as $$
begin
  if auth.uid() is null or not public.can_manage_catalog(p_org) then
    raise exception 'No tienes permiso para asignar impuestos' using errcode='42501';
  end if;
  perform 1 from public.products where id=p_product and organization_id=p_org and deleted_at is null for update;
  if not found then
    raise exception 'Producto inválido';
  end if;
  if p_tax is null then
    delete from public.product_taxes where organization_id=p_org and product_id=p_product;
  else
    if not exists(select 1 from public.taxes where id=p_tax and organization_id=p_org and deleted_at is null) then
      raise exception 'Impuesto inválido';
    end if;
    insert into public.product_taxes(organization_id,product_id,tax_id)
      values(p_org,p_product,p_tax)
      on conflict(organization_id,product_id) do update set tax_id=excluded.tax_id,updated_at=now();
  end if;
  insert into public.audit_log(organization_id,user_id,action,entity,entity_id,details)
    values(p_org,auth.uid(),'product.tax_assigned','product',p_product,jsonb_build_object('tax_id',p_tax));
  return true;
end;
$$;
revoke all on function public.assign_product_tax(uuid,uuid,uuid) from public,anon;
grant execute on function public.assign_product_tax(uuid,uuid,uuid) to authenticated;

create or replace function public.complete_sale_v5(
  p_sale_id uuid,p_organization_id uuid,p_branch_id uuid,p_cash_session_id uuid,
  p_items jsonb,p_payment_method text,p_received_cents bigint
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_result jsonb;
  v_line record;
  v_tax bigint;
  v_tax_total numeric:=0;
  v_included_total numeric:=0;
  v_added_total numeric:=0;
  v_base_total bigint;
  v_total bigint;
  v_received bigint;
  v_change bigint;
  v_expected_tax_id uuid;
  v_expected_tax_updated timestamptz;
  v_expected_link_updated timestamptz;
  v_actual_tax_id uuid;
  v_actual_tax_updated timestamptz;
  v_actual_link_updated timestamptz;
  v_rate integer;
  v_included boolean;
begin
  if auth.uid() is null or not exists (
    select 1 from public.memberships m
    join public.permissions p on p.role=m.role and p.permission='sales.create'
    join public.organizations o on o.id=m.organization_id and o.status='active'
    join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id and (m.branch_id is null or m.branch_id=p_branch_id)
  ) then raise exception 'No tienes permiso para vender en esta sucursal' using errcode='42501'; end if;
  -- Replay de una venta confirmada: conserva exactamente el snapshot fiscal original.
  if exists(select 1 from public.sales where id=p_sale_id) then
    return public.complete_sale_v4(p_sale_id,p_organization_id,p_branch_id,p_cash_session_id,p_items,p_payment_method,p_received_cents);
  end if;
  if p_items is null or jsonb_typeof(p_items)<>'array' then raise exception 'Artículos inválidos'; end if;
  for v_line in select value from jsonb_array_elements(p_items) loop
    -- Serializa también el caso sin impuesto para que no se asigne una tasa entre validación y cobro.
    perform 1 from public.products where id=(v_line.value->>'product_id')::uuid and organization_id=p_organization_id for share;
    v_expected_tax_id:=nullif(v_line.value->>'tax_id','')::uuid;
    v_expected_tax_updated:=nullif(v_line.value->>'tax_updated_at','')::timestamptz;
    v_expected_link_updated:=nullif(v_line.value->>'tax_link_updated_at','')::timestamptz;
    v_actual_tax_id:=null; v_actual_tax_updated:=null; v_actual_link_updated:=null;
    select t.id,t.updated_at,pt.updated_at,t.rate_basis_points,t.included_in_price
      into v_actual_tax_id,v_actual_tax_updated,v_actual_link_updated,v_rate,v_included
      from public.product_taxes pt join public.taxes t on t.id=pt.tax_id and t.organization_id=pt.organization_id
      where pt.organization_id=p_organization_id and pt.product_id=(v_line.value->>'product_id')::uuid and t.deleted_at is null
      for share of pt,t;
    if not found then v_actual_tax_id:=null; v_actual_tax_updated:=null; v_actual_link_updated:=null; end if;
    if v_expected_tax_id is distinct from v_actual_tax_id or v_expected_tax_updated is distinct from v_actual_tax_updated
      or v_expected_link_updated is distinct from v_actual_link_updated then
      raise exception 'El impuesto del producto cambió. Actualiza el catálogo antes de confirmar la venta';
    end if;
  end loop;
  v_result:=public.complete_sale_v4(p_sale_id,p_organization_id,p_branch_id,p_cash_session_id,p_items,p_payment_method,p_received_cents);
  v_base_total:=(v_result->>'total_cents')::bigint;
  for v_line in
    select si.id,si.total_cents,t.rate_basis_points,t.included_in_price
      from public.sale_items si
      join public.product_taxes pt on pt.product_id=si.product_id and pt.organization_id=si.organization_id
      join public.taxes t on t.id=pt.tax_id and t.organization_id=pt.organization_id and t.deleted_at is null
      where si.sale_id=p_sale_id and si.organization_id=p_organization_id
  loop
    if v_line.included_in_price then
      v_tax:=floor((v_line.total_cents::numeric*v_line.rate_basis_points)/(10000+v_line.rate_basis_points)+0.5)::bigint;
      v_included_total:=v_included_total+v_tax;
    else
      v_tax:=floor((v_line.total_cents::numeric*v_line.rate_basis_points)/10000+0.5)::bigint;
      v_added_total:=v_added_total+v_tax;
    end if;
    update public.sale_items set tax_cents=v_tax where id=v_line.id;
  end loop;
  v_tax_total:=v_included_total+v_added_total;
  v_total:=v_base_total+v_added_total;
  if v_total>9000000000000000 then raise exception 'Total de venta excede el límite permitido'; end if;
  if p_payment_method='cash' then
    if p_received_cents is null or p_received_cents<v_total then raise exception 'El efectivo recibido no cubre total e impuestos'; end if;
    v_received:=p_received_cents;
  else
    v_received:=v_total;
  end if;
  v_change:=v_received-v_total;
  update public.sales set subtotal_cents=v_base_total-v_included_total,tax_cents=v_tax_total,total_cents=v_total
    where id=p_sale_id and organization_id=p_organization_id;
  update public.sale_payments set amount_cents=v_total,received_cents=v_received,change_cents=v_change
    where sale_id=p_sale_id and organization_id=p_organization_id;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'sale.tax_applied','sale',p_sale_id,
      jsonb_build_object('subtotal_cents',v_base_total-v_included_total,'tax_cents',v_tax_total,'total_cents',v_total));
  return jsonb_build_object('sale_id',p_sale_id,'total_cents',v_total,'change_cents',v_change,'tax_cents',v_tax_total,'replayed',false);
end;
$$;
revoke all on function public.complete_sale_v5(uuid,uuid,uuid,uuid,jsonb,text,bigint) from public,anon;
grant execute on function public.complete_sale_v5(uuid,uuid,uuid,uuid,jsonb,text,bigint) to authenticated;
