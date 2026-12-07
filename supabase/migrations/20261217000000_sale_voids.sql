-- Cancelación append-only: conserva la venta original y registra el motivo y los reversos.
create table public.sale_voids (
  sale_id uuid primary key,
  organization_id uuid not null,
  branch_id uuid not null,
  actor_id uuid not null references auth.users(id),
  reason text not null check (char_length(reason) between 3 and 500),
  amount_cents bigint not null check (amount_cents >= 0),
  created_at timestamptz not null default now(),
  foreign key (sale_id, organization_id) references public.sales(id, organization_id),
  foreign key (branch_id, organization_id) references public.branches(id, organization_id)
);
alter table public.sale_voids enable row level security;
create policy sale_voids_select on public.sale_voids for select to authenticated
  using (public.has_branch_access(organization_id, branch_id));
revoke all on public.sale_voids from anon, authenticated;
grant select on public.sale_voids to authenticated;

create or replace function public.void_sale(p_sale_id uuid,p_organization_id uuid,p_branch_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_sale public.sales%rowtype;
  v_payment public.sale_payments%rowtype;
  v_existing public.sale_voids%rowtype;
  v_refund_session uuid;
  v_reason text:=btrim(coalesce(p_reason,''));
begin
  if auth.uid() is null or not exists (
    select 1 from public.memberships m
    join public.permissions p on p.role=m.role and p.permission='sales.cancel'
    join public.organizations o on o.id=m.organization_id and o.status='active'
    where m.user_id=auth.uid() and m.organization_id=p_organization_id
      and (m.branch_id is null or m.branch_id=p_branch_id)
  ) then raise exception 'No tienes permiso para cancelar ventas' using errcode='42501'; end if;
  if char_length(v_reason)<3 or char_length(v_reason)>500 then raise exception 'Escribe un motivo de 3 a 500 caracteres'; end if;
  select * into v_sale from public.sales where id=p_sale_id and organization_id=p_organization_id and branch_id=p_branch_id for update;
  if not found then raise exception 'La venta no existe en esta sucursal'; end if;
  select * into v_existing from public.sale_voids where sale_id=p_sale_id;
  if found then
    if v_existing.actor_id<>auth.uid() or v_existing.reason<>v_reason then raise exception 'La venta ya fue cancelada'; end if;
    return jsonb_build_object('sale_id',p_sale_id,'amount_cents',v_existing.amount_cents,'replayed',true);
  end if;
  if v_sale.status<>'completed' then raise exception 'Solo se pueden cancelar ventas completadas'; end if;

  select * into v_payment from public.sale_payments where sale_id=p_sale_id and organization_id=p_organization_id;
  insert into public.sale_voids(sale_id,organization_id,branch_id,actor_id,reason,amount_cents)
    values(p_sale_id,p_organization_id,p_branch_id,auth.uid(),v_reason,v_sale.total_cents);

  -- Reingresa al inventario lo vendido, sin editar ni borrar los movimientos originales.
  insert into public.inventory_movements(organization_id,branch_id,product_id,sale_id,movement_type,quantity_delta_milli,request_quantity_milli,note,actor_id)
    select p_organization_id,p_branch_id,si.product_id,p_sale_id,'adjustment',sum(si.quantity_milli),sum(si.quantity_milli),
      'Devolución por cancelación de venta '||p_sale_id::text,auth.uid()
    from public.sale_items si
    where si.sale_id=p_sale_id and si.organization_id=p_organization_id
      and exists(select 1 from public.inventory_movements original where original.sale_id=p_sale_id
        and original.product_id=si.product_id and original.movement_type='sale')
    group by si.product_id;

  -- El arqueo suma ventas en efectivo y movimientos. Este egreso neutraliza la venta cancelada.
  if v_payment.method='cash' then
    select id into v_refund_session from public.cash_sessions where organization_id=p_organization_id
      and branch_id=p_branch_id and status='open' for update;
    if v_refund_session is null then raise exception 'Abre un turno de caja para registrar el reembolso de efectivo'; end if;
    insert into public.cash_movements(id,organization_id,branch_id,session_id,movement_type,amount_cents,note,actor_id)
      values(gen_random_uuid(),p_organization_id,p_branch_id,v_refund_session,'out',v_payment.amount_cents,
        'Cancelación de venta '||p_sale_id::text,auth.uid());
  end if;
  update public.sales set status='voided' where id=p_sale_id and organization_id=p_organization_id;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'sale.voided','sale',p_sale_id,
      jsonb_build_object('reason',v_reason,'amount_cents',v_sale.total_cents,'payment_method',v_payment.method));
  return jsonb_build_object('sale_id',p_sale_id,'amount_cents',v_sale.total_cents,'replayed',false);
end;
$$;
revoke all on function public.void_sale(uuid,uuid,uuid,text) from public,anon;
grant execute on function public.void_sale(uuid,uuid,uuid,text) to authenticated;
