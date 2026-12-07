-- Transferencias trazables: descontar al enviar, acreditar al recibir o devolver al cancelar.
-- Mantiene updated_at de precios estable al cambiar solo el costo promedio de una sucursal.
create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path=public
as $$
begin
  if tg_table_name='branch_prices' and tg_op='UPDATE' then
    if new.price_cents is distinct from old.price_cents then new.updated_at:=now();
    else new.updated_at:=old.updated_at; end if;
  else
    new.updated_at:=now();
  end if;
  return new;
end;
$$;

create or replace function public.audit_catalog_change()
returns trigger language plpgsql security definer set search_path=public
as $$
declare
  v_row jsonb:=to_jsonb(new);
  v_org uuid:=(v_row->>'organization_id')::uuid;
  v_branch uuid;
  v_entity_id uuid;
  v_entity text:=tg_table_name;
  v_action text:=case when tg_op='INSERT' then 'created' else 'updated' end;
  v_details jsonb;
begin
  if tg_table_name='branch_prices' then
    v_branch:=(v_row->>'branch_id')::uuid;
    v_entity_id:=(v_row->>'product_id')::uuid;
    v_entity:='product_price';
    if tg_op='UPDATE' and new.price_cents is not distinct from old.price_cents
      and new.cost_cents is distinct from old.cost_cents then v_action:='cost_updated'; end if;
    v_details:=jsonb_build_object('price_cents',new.price_cents,'cost_cents',new.cost_cents);
  else
    v_entity_id:=(v_row->>'id')::uuid;
    if new.deleted_at is not null and (tg_op='INSERT' or old.deleted_at is null) then v_action:='soft_deleted'; end if;
    v_details:=jsonb_build_object('name',coalesce(v_row->>'name',''),'sku',coalesce(v_row->>'sku',''),'price_cents',v_row->>'price_cents');
  end if;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(v_org,v_branch,auth.uid(),v_action,v_entity,v_entity_id,v_details);
  return new;
end;
$$;

alter table public.inventory_movements drop constraint if exists inventory_movements_movement_type_check;
alter table public.inventory_movements add constraint inventory_movements_movement_type_check
  check (movement_type in ('sale','receive','waste','adjustment','count','transfer_out','transfer_in','transfer_return'));

create table public.inventory_transfers (
  id uuid primary key,
  organization_id uuid not null references public.organizations(id),
  source_branch_id uuid not null,
  destination_branch_id uuid not null,
  created_by uuid not null references auth.users(id),
  resolved_by uuid references auth.users(id),
  status text not null default 'in_transit' check(status in ('in_transit','received','received_with_difference','cancelled')),
  note text not null default '',
  resolution_reason text not null default '',
  request_payload jsonb not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  check(source_branch_id<>destination_branch_id),
  unique(id,organization_id),
  foreign key(source_branch_id,organization_id) references public.branches(id,organization_id),
  foreign key(destination_branch_id,organization_id) references public.branches(id,organization_id)
);
create index inventory_transfers_source_idx on public.inventory_transfers(organization_id,source_branch_id,created_at desc);
create index inventory_transfers_destination_idx on public.inventory_transfers(organization_id,destination_branch_id,created_at desc);

create table public.inventory_transfer_items (
  id uuid primary key default gen_random_uuid(),
  transfer_id uuid not null references public.inventory_transfers(id),
  organization_id uuid not null,
  product_id uuid not null,
  product_name text not null,
  sku text not null default '',
  unit text not null,
  quantity_precision smallint not null check(quantity_precision between 0 and 3),
  quantity_milli bigint not null check(quantity_milli>0),
  unit_cost_cents bigint check(unit_cost_cents is null or unit_cost_cents>=0),
  movement_out_id uuid,
  movement_in_id uuid,
  movement_return_id uuid,
  unique(transfer_id,product_id),
  foreign key(transfer_id,organization_id) references public.inventory_transfers(id,organization_id),
  foreign key(product_id,organization_id) references public.products(id,organization_id)
);
alter table public.inventory_transfer_items add column received_quantity_milli bigint;
alter table public.inventory_transfer_items add column discrepancy_reason text not null default '';
alter table public.inventory_transfer_items add column discrepancy_cost_cents bigint not null default 0;
alter table public.inventory_transfer_items add constraint inventory_transfer_received_quantity_check
  check(received_quantity_milli is null or received_quantity_milli between 0 and quantity_milli);
alter table public.inventory_transfer_items add constraint inventory_transfer_discrepancy_reason_check
  check(char_length(discrepancy_reason)<=500);
alter table public.inventory_transfer_items add constraint inventory_transfer_discrepancy_cost_check
  check(discrepancy_cost_cents>=0);
alter table public.inventory_movements add column transfer_id uuid references public.inventory_transfers(id);
create index inventory_movements_transfer_idx on public.inventory_movements(transfer_id) where transfer_id is not null;

alter table public.inventory_transfers enable row level security;
alter table public.inventory_transfer_items enable row level security;
create policy inventory_transfers_select on public.inventory_transfers for select to authenticated
  using (public.has_branch_access(organization_id,source_branch_id) or public.has_branch_access(organization_id,destination_branch_id));
create policy inventory_transfer_items_select on public.inventory_transfer_items for select to authenticated
  using (exists(select 1 from public.inventory_transfers t where t.id=inventory_transfer_items.transfer_id and t.organization_id=inventory_transfer_items.organization_id
    and (public.has_branch_access(t.organization_id,t.source_branch_id) or public.has_branch_access(t.organization_id,t.destination_branch_id))));
revoke all on public.inventory_transfers,public.inventory_transfer_items from anon,authenticated;
grant select on public.inventory_transfers,public.inventory_transfer_items to authenticated;

create or replace function public.inventory_transfer_branches(p_organization_id uuid,p_source_branch_id uuid)
returns table(id uuid,name text) language plpgsql security definer set search_path=public
as $$
begin
  if auth.uid() is null or not exists(
    select 1 from public.memberships m join public.permissions p on p.role=m.role and p.permission='inventory.manage'
      join public.organizations o on o.id=m.organization_id and o.status='active'
    where m.user_id=auth.uid() and m.organization_id=p_organization_id
      and (m.branch_id is null or m.branch_id=p_source_branch_id)
  ) then raise exception 'No tienes permiso para consultar destinos de inventario' using errcode='42501'; end if;
  return query select b.id,b.name from public.branches b
    where b.organization_id=p_organization_id and b.deleted_at is null and b.id<>p_source_branch_id order by b.name;
end;
$$;
revoke all on function public.inventory_transfer_branches(uuid,uuid) from public,anon;
grant execute on function public.inventory_transfer_branches(uuid,uuid) to authenticated;

create or replace function public.create_inventory_transfer(
  p_transfer_id uuid,p_organization_id uuid,p_source_branch_id uuid,p_destination_branch_id uuid,p_items jsonb,p_note text default ''
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_item jsonb;
  v_product record;
  v_quantity bigint;
  v_step bigint;
  v_balance bigint;
  v_source_cost bigint;
  v_out_id uuid;
  v_existing public.inventory_transfers%rowtype;
  v_request jsonb;
begin
  if auth.uid() is null or not exists(
    select 1 from public.memberships m join public.permissions p on p.role=m.role and p.permission='inventory.manage'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=p_source_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id
      and (m.branch_id is null or m.branch_id=p_source_branch_id)
  ) then raise exception 'No tienes permiso para enviar inventario desde esta sucursal' using errcode='42501'; end if;
  if p_transfer_id is null or p_destination_branch_id is null or p_source_branch_id=p_destination_branch_id
    or p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 100
    or char_length(coalesce(p_note,''))>500 then raise exception 'Datos de transferencia inválidos'; end if;
  if not exists(select 1 from public.branches where id=p_destination_branch_id and organization_id=p_organization_id and deleted_at is null) then
    raise exception 'La sucursal destino no existe o está desactivada';
  end if;
  v_request:=jsonb_build_object('items',p_items,'note',btrim(coalesce(p_note,'')));
  select * into v_existing from public.inventory_transfers where id=p_transfer_id for update;
  if found then
    if v_existing.organization_id<>p_organization_id or v_existing.source_branch_id<>p_source_branch_id
      or v_existing.destination_branch_id<>p_destination_branch_id or v_existing.created_by<>auth.uid()
      or v_existing.request_payload is distinct from v_request then raise exception 'La clave de transferencia ya fue usada con otros datos'; end if;
    return jsonb_build_object('transfer_id',p_transfer_id,'status',v_existing.status,'replayed',true);
  end if;

  -- Bloquea los productos en orden estable para serializar salidas concurrentes.
  for v_item in select value from jsonb_array_elements(p_items) order by value->>'product_id' loop
    if jsonb_typeof(v_item)<>'object' or coalesce(v_item->>'quantity_milli','') !~ '^[0-9]{1,13}$' then raise exception 'Partida de transferencia inválida'; end if;
    v_quantity:=(v_item->>'quantity_milli')::bigint;
    if v_quantity<=0 or v_quantity>1000000000000 then raise exception 'La cantidad transferida debe ser positiva y válida'; end if;
    select p.id,p.name,coalesce(p.sku,'') as sku,p.unit,p.quantity_precision into v_product
      from public.products p where p.id=(v_item->>'product_id')::uuid and p.organization_id=p_organization_id
        and p.active and p.deleted_at is null for update;
    if not found then raise exception 'Producto no disponible'; end if;
    v_step:=power(10,3-v_product.quantity_precision)::bigint;
    if mod(v_quantity,v_step)<>0 then raise exception 'La cantidad excede la precisión permitida'; end if;
    if not exists(select 1 from public.branch_inventory_settings where organization_id=p_organization_id and branch_id=p_source_branch_id and product_id=v_product.id and enabled)
      or not exists(select 1 from public.branch_inventory_settings where organization_id=p_organization_id and branch_id=p_destination_branch_id and product_id=v_product.id and enabled) then
      raise exception 'Activa el control de inventario del producto en ambas sucursales antes de transferirlo';
    end if;
    if not exists(select 1 from public.branch_prices where organization_id=p_organization_id and branch_id=p_destination_branch_id and product_id=v_product.id) then
      raise exception 'Configura el producto y su precio en sucursal destino antes de transferirlo';
    end if;
    select coalesce(sum(quantity_delta_milli),0)::bigint into v_balance from public.inventory_movements
      where organization_id=p_organization_id and branch_id=p_source_branch_id and product_id=v_product.id;
    if v_balance<v_quantity then raise exception 'Existencia insuficiente en la sucursal origen para %',v_product.name; end if;
    select cost_cents into v_source_cost from public.branch_prices
      where organization_id=p_organization_id and branch_id=p_source_branch_id and product_id=v_product.id for share;
    if not found then raise exception 'No existe precio/costo para % en sucursal origen',v_product.name; end if;
  end loop;

  insert into public.inventory_transfers(id,organization_id,source_branch_id,destination_branch_id,created_by,note,request_payload)
    values(p_transfer_id,p_organization_id,p_source_branch_id,p_destination_branch_id,auth.uid(),btrim(coalesce(p_note,'')),v_request);
  for v_item in select value from jsonb_array_elements(p_items) order by value->>'product_id' loop
    v_quantity:=(v_item->>'quantity_milli')::bigint;
    select p.id,p.name,coalesce(p.sku,'') as sku,p.unit,p.quantity_precision into v_product
      from public.products p where p.id=(v_item->>'product_id')::uuid and p.organization_id=p_organization_id for update;
    select cost_cents into v_source_cost from public.branch_prices
      where organization_id=p_organization_id and branch_id=p_source_branch_id and product_id=v_product.id for share;
    insert into public.inventory_transfer_items(transfer_id,organization_id,product_id,product_name,sku,unit,quantity_precision,quantity_milli,unit_cost_cents)
      values(p_transfer_id,p_organization_id,v_product.id,v_product.name,v_product.sku,v_product.unit,v_product.quantity_precision,v_quantity,v_source_cost);
    v_out_id:=gen_random_uuid();
    insert into public.inventory_movements(id,organization_id,branch_id,product_id,movement_type,quantity_delta_milli,request_quantity_milli,note,actor_id,transfer_id)
      values(v_out_id,p_organization_id,p_source_branch_id,v_product.id,'transfer_out',-v_quantity,v_quantity,
        'Traspaso enviado '||p_transfer_id::text,auth.uid(),p_transfer_id);
    update public.inventory_transfer_items set movement_out_id=v_out_id where transfer_id=p_transfer_id and product_id=v_product.id;
  end loop;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_source_branch_id,auth.uid(),'inventory.transfer_sent','inventory_transfer',p_transfer_id,
      jsonb_build_object('destination_branch_id',p_destination_branch_id,'item_count',jsonb_array_length(p_items),'note',btrim(coalesce(p_note,''))));
  return jsonb_build_object('transfer_id',p_transfer_id,'status','in_transit','replayed',false);
end;
$$;

drop function if exists public.receive_inventory_transfer(uuid,uuid);
create function public.receive_inventory_transfer(p_transfer_id uuid,p_organization_id uuid,p_received_items jsonb)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_transfer public.inventory_transfers%rowtype;
  v_item record;
  v_received_line jsonb;
  v_received_quantity bigint;
  v_step bigint;
  v_reason text;
  v_movement_id uuid;
  v_on_hand bigint;
  v_previous_cost bigint;
  v_next_cost bigint;
  v_has_difference boolean:=false;
  v_receipt_details jsonb:='[]'::jsonb;
begin
  select * into v_transfer from public.inventory_transfers where id=p_transfer_id and organization_id=p_organization_id for update;
  if not found then raise exception 'Transferencia no encontrada'; end if;
  if auth.uid() is null or not exists(
    select 1 from public.memberships m join public.permissions p on p.role=m.role and p.permission='inventory.manage'
      join public.organizations o on o.id=m.organization_id and o.status='active'
    where m.user_id=auth.uid() and m.organization_id=p_organization_id
      and (m.branch_id is null or m.branch_id=v_transfer.destination_branch_id)
  ) then raise exception 'No tienes permiso para recibir inventario en esta sucursal' using errcode='42501'; end if;
  if v_transfer.status in ('received','received_with_difference') then
    return jsonb_build_object('transfer_id',p_transfer_id,'status',v_transfer.status,'replayed',true);
  end if;
  if v_transfer.status<>'in_transit' then raise exception 'La transferencia ya fue cancelada'; end if;
  if p_received_items is null or jsonb_typeof(p_received_items)<>'array'
    or jsonb_array_length(p_received_items)<>(select count(*) from public.inventory_transfer_items where transfer_id=p_transfer_id)
    or exists(select value->>'product_id' from jsonb_array_elements(p_received_items) group by value->>'product_id' having count(*)>1) then
    raise exception 'Captura una cantidad recibida para cada producto del traspaso';
  end if;
  for v_received_line in select value from jsonb_array_elements(p_received_items) order by value->>'product_id' loop
    if jsonb_typeof(v_received_line)<>'object' or coalesce(v_received_line->>'quantity_milli','') !~ '^[0-9]{1,13}$' then
      raise exception 'Cantidad de recepción inválida';
    end if;
    select * into v_item from public.inventory_transfer_items
      where transfer_id=p_transfer_id and product_id=(v_received_line->>'product_id')::uuid for update;
    if not found then raise exception 'El producto no pertenece a este traspaso'; end if;
    v_received_quantity:=(v_received_line->>'quantity_milli')::bigint;
    v_reason:=btrim(coalesce(v_received_line->>'discrepancy_reason',''));
    if v_received_quantity>v_item.quantity_milli then raise exception 'No puedes recibir más de lo enviado para %',v_item.product_name; end if;
    v_step:=power(10,3-v_item.quantity_precision)::bigint;
    if mod(v_received_quantity,v_step)<>0 then raise exception 'La cantidad recibida supera la precisión permitida'; end if;
    if v_received_quantity<v_item.quantity_milli and char_length(v_reason)<3 then
      raise exception 'Describe el faltante o daño de % con al menos 3 caracteres',v_item.product_name;
    end if;
    if char_length(v_reason)>500 then raise exception 'El motivo de diferencia no puede superar 500 caracteres'; end if;
    if v_received_quantity<v_item.quantity_milli then v_has_difference:=true; end if;
    perform 1 from public.products where id=v_item.product_id and organization_id=p_organization_id for update;
    if not exists(select 1 from public.branch_inventory_settings where organization_id=p_organization_id and branch_id=v_transfer.destination_branch_id and product_id=v_item.product_id and enabled) then
      raise exception 'Activa el control de inventario de % en la sucursal destino',v_item.product_name;
    end if;
    if v_received_quantity>0 then
      select coalesce(sum(quantity_delta_milli),0)::bigint into v_on_hand from public.inventory_movements
        where organization_id=p_organization_id and branch_id=v_transfer.destination_branch_id and product_id=v_item.product_id;
      select cost_cents into v_previous_cost from public.branch_prices
        where organization_id=p_organization_id and branch_id=v_transfer.destination_branch_id and product_id=v_item.product_id for update;
      if not found then raise exception 'No existe precio/costo para % en sucursal destino',v_item.product_name; end if;
      v_movement_id:=gen_random_uuid();
      insert into public.inventory_movements(id,organization_id,branch_id,product_id,movement_type,quantity_delta_milli,request_quantity_milli,note,actor_id,transfer_id)
        values(v_movement_id,p_organization_id,v_transfer.destination_branch_id,v_item.product_id,'transfer_in',v_received_quantity,v_received_quantity,
          'Traspaso recibido '||p_transfer_id::text,auth.uid(),p_transfer_id);
      update public.inventory_transfer_items set movement_in_id=v_movement_id where id=v_item.id;
      if v_item.unit_cost_cents is not null then
        if v_previous_cost is null or v_on_hand<=0 then v_next_cost:=v_item.unit_cost_cents;
        else v_next_cost:=round((v_on_hand::numeric*v_previous_cost+v_received_quantity::numeric*v_item.unit_cost_cents)
          /(v_on_hand::numeric+v_received_quantity::numeric))::bigint; end if;
        update public.branch_prices set cost_cents=v_next_cost
          where organization_id=p_organization_id and branch_id=v_transfer.destination_branch_id and product_id=v_item.product_id;
      end if;
    end if;
    update public.inventory_transfer_items set received_quantity_milli=v_received_quantity,discrepancy_reason=v_reason,
      discrepancy_cost_cents=case when v_item.unit_cost_cents is null then 0 else
        round((v_item.quantity_milli-v_received_quantity)::numeric*v_item.unit_cost_cents/1000)::bigint end
      where id=v_item.id;
    v_receipt_details:=v_receipt_details||jsonb_build_array(jsonb_build_object('product_id',v_item.product_id,
      'sent_quantity_milli',v_item.quantity_milli,'received_quantity_milli',v_received_quantity,
      'missing_quantity_milli',v_item.quantity_milli-v_received_quantity,
      'discrepancy_cost_cents',case when v_item.unit_cost_cents is null then null else
        round((v_item.quantity_milli-v_received_quantity)::numeric*v_item.unit_cost_cents/1000)::bigint end,
      'discrepancy_reason',v_reason));
  end loop;
  update public.inventory_transfers set status=case when v_has_difference then 'received_with_difference' else 'received' end,
    resolution_reason=case when v_has_difference then 'Recepción con diferencias' else '' end,
    resolved_by=auth.uid(),resolved_at=now() where id=p_transfer_id;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,v_transfer.destination_branch_id,auth.uid(),
      case when v_has_difference then 'inventory.transfer_received_with_difference' else 'inventory.transfer_received' end,
      'inventory_transfer',p_transfer_id,jsonb_build_object('source_branch_id',v_transfer.source_branch_id,'items',v_receipt_details));
  return jsonb_build_object('transfer_id',p_transfer_id,'status',case when v_has_difference then 'received_with_difference' else 'received' end,
    'replayed',false,'items',v_receipt_details);
end;
$$;

create or replace function public.cancel_inventory_transfer(p_transfer_id uuid,p_organization_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_transfer public.inventory_transfers%rowtype;
  v_item record;
  v_movement_id uuid;
  v_reason text:=btrim(coalesce(p_reason,''));
begin
  select * into v_transfer from public.inventory_transfers where id=p_transfer_id and organization_id=p_organization_id for update;
  if not found then raise exception 'Transferencia no encontrada'; end if;
  if auth.uid() is null or not exists(
    select 1 from public.memberships m join public.permissions p on p.role=m.role and p.permission='inventory.manage'
      join public.organizations o on o.id=m.organization_id and o.status='active'
    where m.user_id=auth.uid() and m.organization_id=p_organization_id
      and (m.branch_id is null or m.branch_id=v_transfer.source_branch_id)
  ) then raise exception 'No tienes permiso para cancelar esta transferencia' using errcode='42501'; end if;
  if char_length(v_reason)<3 or char_length(v_reason)>500 then raise exception 'El motivo debe tener entre 3 y 500 caracteres'; end if;
  if v_transfer.status='cancelled' then
    if v_transfer.resolved_by<>auth.uid() or v_transfer.resolution_reason<>v_reason then raise exception 'La transferencia ya fue cancelada'; end if;
    return jsonb_build_object('transfer_id',p_transfer_id,'status','cancelled','replayed',true);
  end if;
  if v_transfer.status<>'in_transit' then raise exception 'Una transferencia recibida no se puede cancelar'; end if;
  for v_item in select * from public.inventory_transfer_items where transfer_id=p_transfer_id order by product_id for update loop
    perform 1 from public.products where id=v_item.product_id and organization_id=p_organization_id for update;
    v_movement_id:=gen_random_uuid();
    insert into public.inventory_movements(id,organization_id,branch_id,product_id,movement_type,quantity_delta_milli,request_quantity_milli,note,actor_id,transfer_id)
      values(v_movement_id,p_organization_id,v_transfer.source_branch_id,v_item.product_id,'transfer_return',v_item.quantity_milli,v_item.quantity_milli,
        'Devolución de traspaso cancelado '||p_transfer_id::text,auth.uid(),p_transfer_id);
    update public.inventory_transfer_items set movement_return_id=v_movement_id where id=v_item.id;
  end loop;
  update public.inventory_transfers set status='cancelled',resolved_by=auth.uid(),resolved_at=now(),resolution_reason=v_reason where id=p_transfer_id;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,v_transfer.source_branch_id,auth.uid(),'inventory.transfer_cancelled','inventory_transfer',p_transfer_id,
      jsonb_build_object('reason',v_reason,'destination_branch_id',v_transfer.destination_branch_id));
  return jsonb_build_object('transfer_id',p_transfer_id,'status','cancelled','replayed',false);
end;
$$;

revoke all on function public.create_inventory_transfer(uuid,uuid,uuid,uuid,jsonb,text) from public,anon;
revoke all on function public.receive_inventory_transfer(uuid,uuid,jsonb) from public,anon;
revoke all on function public.cancel_inventory_transfer(uuid,uuid,text) from public,anon;
grant execute on function public.create_inventory_transfer(uuid,uuid,uuid,uuid,jsonb,text) to authenticated;
grant execute on function public.receive_inventory_transfer(uuid,uuid,jsonb) to authenticated;
grant execute on function public.cancel_inventory_transfer(uuid,uuid,text) to authenticated;
