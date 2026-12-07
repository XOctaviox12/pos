create table public.purchase_receipts (
  id uuid primary key,
  organization_id uuid not null,
  branch_id uuid not null,
  supplier_name text not null,
  note text not null default '',
  total_cost_cents bigint not null check (total_cost_cents >= 0),
  request_payload jsonb not null,
  received_by uuid not null references auth.users(id),
  received_at timestamptz not null default now(),
  foreign key (branch_id,organization_id) references public.branches(id,organization_id),
  unique(id,organization_id)
);
create table public.purchase_receipt_items (
  id uuid primary key default gen_random_uuid(),
  receipt_id uuid not null,
  organization_id uuid not null,
  product_id uuid not null,
  product_name text not null,
  quantity_milli bigint not null check (quantity_milli > 0),
  unit_cost_cents bigint not null check (unit_cost_cents >= 0),
  total_cost_cents bigint not null check (total_cost_cents >= 0),
  foreign key (receipt_id,organization_id) references public.purchase_receipts(id,organization_id),
  foreign key (product_id,organization_id) references public.products(id,organization_id)
);
create index purchase_receipts_branch_received on public.purchase_receipts(organization_id,branch_id,received_at desc);
create index purchase_receipt_items_receipt on public.purchase_receipt_items(receipt_id);
alter table public.purchase_receipts enable row level security;
alter table public.purchase_receipt_items enable row level security;
create policy purchase_receipts_select on public.purchase_receipts for select to authenticated
  using (public.has_branch_access(organization_id,branch_id));
create policy purchase_items_select on public.purchase_receipt_items for select to authenticated
  using (exists(select 1 from public.purchase_receipts r where r.id=receipt_id and public.has_branch_access(r.organization_id,r.branch_id)));
revoke all on public.purchase_receipts,public.purchase_receipt_items from anon,authenticated;
grant select on public.purchase_receipts,public.purchase_receipt_items to authenticated;

create or replace function public.receive_purchase(
  p_receipt_id uuid,p_organization_id uuid,p_branch_id uuid,p_supplier_name text,p_note text,p_items jsonb
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_existing public.purchase_receipts;
  v_item jsonb;
  v_product record;
  v_qty bigint;
  v_cost bigint;
  v_line_total numeric;
  v_total numeric := 0;
  v_step bigint;
  v_index integer := 0;
  v_movement_id uuid;
  v_payload jsonb;
begin
  if auth.uid() is null or not exists (
    select 1 from public.memberships m
    join public.permissions p on p.role=m.role and p.permission='purchases.manage'
    join public.organizations o on o.id=m.organization_id and o.status='active'
    join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id and (m.branch_id is null or m.branch_id=p_branch_id)
  ) then raise exception 'No tienes permiso para recibir compras en esta sucursal' using errcode='42501'; end if;
  if p_supplier_name is null or length(trim(p_supplier_name)) not between 1 and 200
    or p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 200 then
    raise exception 'Proveedor o partidas inválidos';
  end if;
  v_payload:=jsonb_build_object('supplier_name',trim(p_supplier_name),'note',left(coalesce(p_note,''),500),'items',p_items);
  select * into v_existing from public.purchase_receipts where id=p_receipt_id for update;
  if found then
    if v_existing.organization_id<>p_organization_id or v_existing.branch_id<>p_branch_id or v_existing.received_by<>auth.uid()
      or v_existing.request_payload is distinct from v_payload then raise exception 'La clave de compra ya fue usada con otros datos'; end if;
    return jsonb_build_object('receipt_id',p_receipt_id,'total_cost_cents',v_existing.total_cost_cents,'replayed',true);
  end if;
  for v_item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item)<>'object' then raise exception 'Partida inválida'; end if;
    v_qty:=(v_item->>'quantity_milli')::bigint; v_cost:=(v_item->>'unit_cost_cents')::bigint;
    if v_qty<=0 or v_qty>1000000000000 or v_cost<0 or v_cost>9000000000000000 then raise exception 'Cantidad o costo inválidos'; end if;
    select p.id,p.name,p.quantity_precision,bis.enabled into v_product
      from public.products p join public.branch_inventory_settings bis on bis.product_id=p.id and bis.organization_id=p.organization_id and bis.branch_id=p_branch_id
      where p.id=(v_item->>'product_id')::uuid and p.organization_id=p_organization_id and p.active and p.deleted_at is null
      for share of p,bis;
    if not found or not v_product.enabled then raise exception 'Producto no activo para inventario en esta sucursal'; end if;
    v_step:=power(10,3-v_product.quantity_precision)::bigint;
    if mod(v_qty,v_step)<>0 then raise exception 'Cantidad excede la precisión configurada'; end if;
    v_line_total:=floor((v_qty::numeric*v_cost+500)/1000); v_total:=v_total+v_line_total;
    if v_total>9000000000000000 then raise exception 'Total de compra fuera de rango'; end if;
  end loop;
  insert into public.purchase_receipts(id,organization_id,branch_id,supplier_name,note,total_cost_cents,request_payload,received_by)
    values(p_receipt_id,p_organization_id,p_branch_id,trim(p_supplier_name),left(coalesce(p_note,''),500),v_total::bigint,v_payload,auth.uid());
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_index:=v_index+1; v_qty:=(v_item->>'quantity_milli')::bigint; v_cost:=(v_item->>'unit_cost_cents')::bigint;
    select p.id,p.name into v_product from public.products p where p.id=(v_item->>'product_id')::uuid and p.organization_id=p_organization_id;
    v_line_total:=floor((v_qty::numeric*v_cost+500)/1000);
    insert into public.purchase_receipt_items(receipt_id,organization_id,product_id,product_name,quantity_milli,unit_cost_cents,total_cost_cents)
      values(p_receipt_id,p_organization_id,v_product.id,v_product.name,v_qty,v_cost,v_line_total::bigint);
    v_movement_id:=(v_item->>'movement_id')::uuid;
    perform public.record_inventory_change(v_movement_id,v_product.id,p_organization_id,p_branch_id,'receive',v_qty,'Compra '||p_receipt_id::text);
  end loop;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'purchase.received','purchase_receipt',p_receipt_id,
      jsonb_build_object('supplier_name',trim(p_supplier_name),'total_cost_cents',v_total,'item_count',jsonb_array_length(p_items)));
  return jsonb_build_object('receipt_id',p_receipt_id,'total_cost_cents',v_total,'replayed',false);
end;
$$;
revoke all on function public.receive_purchase(uuid,uuid,uuid,text,text,jsonb) from public,anon;
grant execute on function public.receive_purchase(uuid,uuid,uuid,text,text,jsonb) to authenticated;
