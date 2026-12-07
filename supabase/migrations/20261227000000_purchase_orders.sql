-- Órdenes de compra y recepciones parciales sobre el ledger de recepción existente.
create table public.purchase_orders (
  id uuid primary key,
  organization_id uuid not null references public.organizations(id),
  branch_id uuid not null,
  supplier_id uuid not null,
  supplier_name text not null,
  status text not null default 'draft'
    check (status in ('draft','ordered','partially_received','received','cancelled')),
  note text not null default '',
  expected_date date,
  total_cost_cents bigint not null default 0 check (total_cost_cents >= 0),
  request_payload jsonb not null,
  created_by uuid not null references auth.users(id),
  submitted_by uuid references auth.users(id),
  cancelled_by uuid references auth.users(id),
  cancel_reason text not null default '',
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  received_at timestamptz,
  cancelled_at timestamptz,
  unique (id,organization_id,branch_id),
  foreign key (branch_id,organization_id) references public.branches(id,organization_id),
  foreign key (supplier_id,organization_id) references public.suppliers(id,organization_id)
);
create index purchase_orders_branch_status on public.purchase_orders(organization_id,branch_id,status,created_at desc);
create index purchase_orders_supplier on public.purchase_orders(organization_id,supplier_id,created_at desc);

create table public.purchase_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null,
  organization_id uuid not null,
  branch_id uuid not null,
  product_id uuid not null,
  product_name text not null,
  sku text not null default '',
  unit text not null,
  quantity_precision smallint not null check (quantity_precision between 0 and 3),
  quantity_ordered_milli bigint not null check (quantity_ordered_milli > 0),
  quantity_received_milli bigint not null default 0 check (quantity_received_milli >= 0),
  unit_cost_cents bigint not null check (unit_cost_cents >= 0),
  created_at timestamptz not null default now(),
  unique (order_id,product_id),
  foreign key (order_id,organization_id,branch_id)
    references public.purchase_orders(id,organization_id,branch_id),
  foreign key (product_id,organization_id) references public.products(id,organization_id),
  check (quantity_received_milli <= quantity_ordered_milli)
);
create index purchase_order_items_order on public.purchase_order_items(order_id,created_at,id);

alter table public.purchase_receipts add column purchase_order_id uuid;
alter table public.purchase_receipts add constraint purchase_receipts_order_fk
  foreign key (purchase_order_id,organization_id,branch_id)
  references public.purchase_orders(id,organization_id,branch_id);
create index purchase_receipts_order_idx
  on public.purchase_receipts(purchase_order_id,id) where purchase_order_id is not null;

alter table public.purchase_orders enable row level security;
alter table public.purchase_order_items enable row level security;
create policy purchase_orders_select on public.purchase_orders for select to authenticated
  using (public.has_branch_access(organization_id,branch_id));
create policy purchase_order_items_select on public.purchase_order_items for select to authenticated
  using (exists (
    select 1 from public.purchase_orders o
    where o.id=purchase_order_items.order_id
      and o.organization_id=purchase_order_items.organization_id
      and o.branch_id=purchase_order_items.branch_id
      and public.has_branch_access(o.organization_id,o.branch_id)
  ));
revoke all on public.purchase_orders,public.purchase_order_items from anon,authenticated;
grant select on public.purchase_orders,public.purchase_order_items to authenticated;

create or replace function public.save_purchase_order(
  p_order_id uuid,p_organization_id uuid,p_branch_id uuid,p_supplier_id uuid,
  p_note text,p_expected_date date,p_items jsonb
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_existing public.purchase_orders%rowtype;
  v_supplier public.suppliers%rowtype;
  v_item jsonb;
  v_product record;
  v_qty bigint;
  v_cost bigint;
  v_step bigint;
  v_total numeric:=0;
  v_line_total numeric;
  v_payload jsonb;
begin
  if auth.uid() is null or not exists (
    select 1 from public.memberships m
    join public.permissions p on p.role=m.role and p.permission='purchases.manage'
    join public.organizations o on o.id=m.organization_id and o.status='active'
    join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id
      and (m.branch_id is null or m.branch_id=p_branch_id)
  ) then raise exception 'No tienes permiso para gestionar órdenes en esta sucursal' using errcode='42501'; end if;
  if p_order_id is null or p_supplier_id is null
    or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 200
    or char_length(coalesce(p_note,''))>500
    or exists(select value->>'product_id' from jsonb_array_elements(p_items) group by value->>'product_id' having count(*)>1) then
    raise exception 'Datos de la orden o partidas inválidos';
  end if;
  select * into v_supplier from public.suppliers
    where id=p_supplier_id and organization_id=p_organization_id and active and deleted_at is null;
  if not found then raise exception 'Proveedor inactivo o inexistente en este negocio'; end if;
  v_payload:=jsonb_build_object('supplier_id',p_supplier_id,'note',left(btrim(coalesce(p_note,'')),500),
    'expected_date',p_expected_date,'items',p_items);

  select * into v_existing from public.purchase_orders where id=p_order_id for update;
  if found then
    if v_existing.organization_id<>p_organization_id or v_existing.branch_id<>p_branch_id
      or v_existing.created_by<>auth.uid() then raise exception 'La clave de orden ya pertenece a otro alcance'; end if;
    if v_existing.status<>'draft' then
      if v_existing.request_payload is distinct from v_payload then raise exception 'La orden ya fue enviada y no se puede editar'; end if;
      return jsonb_build_object('order_id',p_order_id,'status',v_existing.status,'total_cost_cents',v_existing.total_cost_cents,'replayed',true);
    end if;
    if v_existing.request_payload is distinct from v_payload then
      update public.purchase_orders set supplier_id=p_supplier_id,supplier_name=v_supplier.name,
        note=left(btrim(coalesce(p_note,'')),500),expected_date=p_expected_date,request_payload=v_payload
        where id=p_order_id;
      delete from public.purchase_order_items where order_id=p_order_id;
    else
      return jsonb_build_object('order_id',p_order_id,'status','draft','total_cost_cents',v_existing.total_cost_cents,'replayed',true);
    end if;
  else
    insert into public.purchase_orders(id,organization_id,branch_id,supplier_id,supplier_name,note,expected_date,request_payload,created_by)
      values(p_order_id,p_organization_id,p_branch_id,p_supplier_id,v_supplier.name,
        left(btrim(coalesce(p_note,'')),500),p_expected_date,v_payload,auth.uid());
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item)<>'object' or coalesce(v_item->>'quantity_milli','') !~ '^[0-9]{1,13}$'
      or coalesce(v_item->>'unit_cost_cents','') !~ '^[0-9]{1,16}$' then raise exception 'Partida de compra inválida'; end if;
    v_qty:=(v_item->>'quantity_milli')::bigint;
    v_cost:=(v_item->>'unit_cost_cents')::bigint;
    if v_qty<=0 or v_qty>1000000000000 or v_cost>9000000000000000 then raise exception 'Cantidad o costo fuera de rango'; end if;
    select p.id,p.name,coalesce(p.sku,'') as sku,p.unit,p.quantity_precision,bis.enabled into v_product
      from public.products p join public.branch_inventory_settings bis
        on bis.product_id=p.id and bis.organization_id=p.organization_id and bis.branch_id=p_branch_id
      where p.id=(v_item->>'product_id')::uuid and p.organization_id=p_organization_id
        and p.active and p.deleted_at is null for share of p,bis;
    if not found or not v_product.enabled then raise exception 'Producto no disponible para inventario en esta sucursal'; end if;
    v_step:=power(10,3-v_product.quantity_precision)::bigint;
    if mod(v_qty,v_step)<>0 then raise exception 'Cantidad excede la precisión configurada'; end if;
    v_line_total:=floor((v_qty::numeric*v_cost+500)/1000);
    v_total:=v_total+v_line_total;
    if v_total>9000000000000000 then raise exception 'Total de orden fuera de rango'; end if;
    insert into public.purchase_order_items(order_id,organization_id,branch_id,product_id,product_name,sku,unit,
      quantity_precision,quantity_ordered_milli,unit_cost_cents)
      values(p_order_id,p_organization_id,p_branch_id,v_product.id,v_product.name,v_product.sku,v_product.unit,
        v_product.quantity_precision,v_qty,v_cost);
  end loop;
  update public.purchase_orders set total_cost_cents=v_total::bigint where id=p_order_id;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'purchase_order.saved','purchase_order',p_order_id,
      jsonb_build_object('supplier_id',p_supplier_id,'total_cost_cents',v_total,'item_count',jsonb_array_length(p_items)));
  return jsonb_build_object('order_id',p_order_id,'status','draft','total_cost_cents',v_total,'replayed',false);
end;
$$;

create or replace function public.submit_purchase_order(p_order_id uuid,p_organization_id uuid,p_branch_id uuid)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare v_order public.purchase_orders%rowtype;
begin
  if auth.uid() is null or not exists (
    select 1 from public.memberships m join public.permissions p on p.role=m.role and p.permission='purchases.manage'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id and (m.branch_id is null or m.branch_id=p_branch_id)
  ) then raise exception 'No tienes permiso para enviar órdenes de compra' using errcode='42501'; end if;
  select * into v_order from public.purchase_orders
    where id=p_order_id and organization_id=p_organization_id and branch_id=p_branch_id for update;
  if not found then raise exception 'Orden de compra no encontrada'; end if;
  if v_order.status='ordered' then return jsonb_build_object('order_id',p_order_id,'status',v_order.status,'replayed',true); end if;
  if v_order.status<>'draft' then raise exception 'Solo se pueden enviar órdenes en borrador'; end if;
  update public.purchase_orders set status='ordered',submitted_by=auth.uid(),submitted_at=now() where id=p_order_id;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'purchase_order.submitted','purchase_order',p_order_id,'{}');
  return jsonb_build_object('order_id',p_order_id,'status','ordered','replayed',false);
end;
$$;

create or replace function public.receive_purchase_order(
  p_order_id uuid,p_receipt_id uuid,p_organization_id uuid,p_branch_id uuid,p_items jsonb
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_order public.purchase_orders%rowtype;
  v_line public.purchase_order_items%rowtype;
  v_item jsonb;
  v_items jsonb:='[]'::jsonb;
  v_existing public.purchase_receipts%rowtype;
  v_qty bigint;
  v_step bigint;
  v_receipt_note text;
  v_receipt jsonb;
  v_next_status text;
begin
  if auth.uid() is null or not exists (
    select 1 from public.memberships m join public.permissions p on p.role=m.role and p.permission='purchases.manage'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id and (m.branch_id is null or m.branch_id=p_branch_id)
  ) then raise exception 'No tienes permiso para recibir esta orden' using errcode='42501'; end if;
  select * into v_order from public.purchase_orders
    where id=p_order_id and organization_id=p_organization_id and branch_id=p_branch_id for update;
  if not found then raise exception 'Orden de compra no encontrada'; end if;
  if p_receipt_id is null or p_items is null or jsonb_typeof(p_items)<>'array'
    or jsonb_array_length(p_items) not between 1 and 200
    or exists(select value->>'product_id' from jsonb_array_elements(p_items) group by value->>'product_id' having count(*)>1) then
    raise exception 'Captura cantidades recibidas únicas para esta entrega';
  end if;
  v_receipt_note:='Orden de compra '||p_order_id::text;

  for v_item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item)<>'object' or coalesce(v_item->>'quantity_milli','') !~ '^[0-9]{1,13}$'
      or coalesce(v_item->>'unit_cost_cents','') !~ '^[0-9]{1,16}$'
      or coalesce(v_item->>'movement_id','') !~ '^[0-9a-fA-F-]{36}$' then raise exception 'Partida de recepción inválida'; end if;
    v_qty:=(v_item->>'quantity_milli')::bigint;
    if v_qty<=0 or v_qty>1000000000000 then raise exception 'Cantidad recibida fuera de rango'; end if;
    select * into v_line from public.purchase_order_items
      where order_id=p_order_id and organization_id=p_organization_id and branch_id=p_branch_id
        and product_id=(v_item->>'product_id')::uuid for update;
    if not found then raise exception 'El producto no pertenece a esta orden'; end if;
    if (v_item->>'unit_cost_cents')::bigint<>v_line.unit_cost_cents then raise exception 'El costo recibido debe ser el costo acordado en la orden'; end if;
    v_step:=power(10,3-v_line.quantity_precision)::bigint;
    if mod(v_qty,v_step)<>0 then raise exception 'Cantidad recibida excede la precisión permitida'; end if;
    v_items:=v_items||jsonb_build_array(jsonb_build_object('product_id',v_line.product_id,
      'quantity_milli',v_qty,'unit_cost_cents',v_line.unit_cost_cents,'movement_id',(v_item->>'movement_id')::uuid));
  end loop;

  select * into v_existing from public.purchase_receipts where id=p_receipt_id for update;
  if found then
    if v_existing.organization_id<>p_organization_id or v_existing.branch_id<>p_branch_id
      or v_existing.purchase_order_id is distinct from p_order_id
      or v_existing.request_payload->'items' is distinct from v_items then
      raise exception 'La clave de recepción ya se usó con otros datos';
    end if;
    return jsonb_build_object('order_id',p_order_id,'receipt_id',p_receipt_id,'status',v_order.status,
      'total_cost_cents',v_existing.total_cost_cents,'replayed',true);
  end if;
  if v_order.status not in ('ordered','partially_received') then raise exception 'La orden no admite más recepciones'; end if;
  if exists (
    select 1 from jsonb_array_elements(v_items) x
      join public.purchase_order_items i on i.order_id=p_order_id and i.organization_id=p_organization_id
        and i.branch_id=p_branch_id and i.product_id=(x.value->>'product_id')::uuid
      where (x.value->>'quantity_milli')::bigint>i.quantity_ordered_milli-i.quantity_received_milli
  ) then raise exception 'La cantidad supera lo pendiente de recibir en la orden'; end if;

  v_receipt:=public.receive_purchase(p_receipt_id,p_organization_id,p_branch_id,v_order.supplier_name,v_receipt_note,v_items);
  update public.purchase_receipts set purchase_order_id=p_order_id where id=p_receipt_id and organization_id=p_organization_id;
  update public.purchase_order_items i set quantity_received_milli=i.quantity_received_milli+(x.value->>'quantity_milli')::bigint
    from jsonb_array_elements(v_items) x
    where i.order_id=p_order_id and i.organization_id=p_organization_id and i.branch_id=p_branch_id
      and i.product_id=(x.value->>'product_id')::uuid;
  if exists(select 1 from public.purchase_order_items where order_id=p_order_id and quantity_received_milli<quantity_ordered_milli) then
    v_next_status:='partially_received';
  else
    v_next_status:='received';
  end if;
  update public.purchase_orders set status=v_next_status,
    received_at=case when v_next_status='received' then now() else received_at end where id=p_order_id;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'purchase_order.received','purchase_order',p_order_id,
      jsonb_build_object('receipt_id',p_receipt_id,'status',v_next_status,'items',v_items));
  return jsonb_build_object('order_id',p_order_id,'receipt_id',p_receipt_id,'status',v_next_status,
    'total_cost_cents',v_receipt->'total_cost_cents','replayed',false);
end;
$$;

create or replace function public.cancel_purchase_order(p_order_id uuid,p_organization_id uuid,p_branch_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare v_order public.purchase_orders%rowtype; v_reason text:=btrim(coalesce(p_reason,''));
begin
  if auth.uid() is null or not exists (
    select 1 from public.memberships m join public.permissions p on p.role=m.role and p.permission='purchases.manage'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id and (m.branch_id is null or m.branch_id=p_branch_id)
  ) then raise exception 'No tienes permiso para cancelar órdenes de compra' using errcode='42501'; end if;
  select * into v_order from public.purchase_orders
    where id=p_order_id and organization_id=p_organization_id and branch_id=p_branch_id for update;
  if not found then raise exception 'Orden de compra no encontrada'; end if;
  if char_length(v_reason) not between 3 and 500 then raise exception 'Indica el motivo de cancelación (3 a 500 caracteres)'; end if;
  if v_order.status='cancelled' then
    if v_order.cancelled_by<>auth.uid() or v_order.cancel_reason<>v_reason then raise exception 'La orden ya fue cancelada'; end if;
    return jsonb_build_object('order_id',p_order_id,'status','cancelled','replayed',true);
  end if;
  if v_order.status not in ('draft','ordered','partially_received') then raise exception 'Una orden recibida no se puede cancelar'; end if;
  update public.purchase_orders set status='cancelled',cancelled_by=auth.uid(),cancel_reason=v_reason,cancelled_at=now()
    where id=p_order_id;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'purchase_order.cancelled','purchase_order',p_order_id,
      jsonb_build_object('reason',v_reason,'received_items_remain',v_order.status='partially_received'));
  return jsonb_build_object('order_id',p_order_id,'status','cancelled','replayed',false);
end;
$$;

revoke all on function public.save_purchase_order(uuid,uuid,uuid,uuid,text,date,jsonb) from public,anon;
revoke all on function public.submit_purchase_order(uuid,uuid,uuid) from public,anon;
revoke all on function public.receive_purchase_order(uuid,uuid,uuid,uuid,jsonb) from public,anon;
revoke all on function public.cancel_purchase_order(uuid,uuid,uuid,text) from public,anon;
grant execute on function public.save_purchase_order(uuid,uuid,uuid,uuid,text,date,jsonb) to authenticated;
grant execute on function public.submit_purchase_order(uuid,uuid,uuid) to authenticated;
grant execute on function public.receive_purchase_order(uuid,uuid,uuid,uuid,jsonb) to authenticated;
grant execute on function public.cancel_purchase_order(uuid,uuid,uuid,text) to authenticated;
