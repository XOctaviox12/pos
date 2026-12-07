-- Entregas parciales e idempotentes para transferencias entre sucursales.
alter table public.inventory_transfers drop constraint inventory_transfers_status_check;
alter table public.inventory_transfers add constraint inventory_transfers_status_check
  check(status in ('in_transit','partially_received','received','received_with_difference','cancelled'));
alter table public.inventory_transfer_items add column closed_shortage boolean not null default false;

create table public.inventory_transfer_receipts (
  id uuid primary key,
  transfer_id uuid not null,
  organization_id uuid not null,
  received_by uuid not null references auth.users(id),
  request_payload jsonb not null,
  receipt_details jsonb not null,
  created_at timestamptz not null default now(),
  foreign key(transfer_id,organization_id) references public.inventory_transfers(id,organization_id)
);
create index inventory_transfer_receipts_transfer_idx
  on public.inventory_transfer_receipts(organization_id,transfer_id,created_at,id);
alter table public.inventory_transfer_receipts enable row level security;
create policy inventory_transfer_receipts_select on public.inventory_transfer_receipts for select to authenticated
  using (exists(select 1 from public.inventory_transfers t where t.id=inventory_transfer_receipts.transfer_id
    and t.organization_id=inventory_transfer_receipts.organization_id
    and public.has_branch_access(t.organization_id,t.destination_branch_id)));
revoke all on public.inventory_transfer_receipts from anon,authenticated;
grant select on public.inventory_transfer_receipts to authenticated;

create or replace function public.receive_inventory_transfer(
  p_transfer_id uuid,p_receipt_id uuid,p_organization_id uuid,p_received_items jsonb,p_close_shortages boolean default false
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_transfer public.inventory_transfers%rowtype;
  v_line public.inventory_transfer_items%rowtype;
  v_input jsonb;
  v_item jsonb;
  v_items jsonb:='[]'::jsonb;
  v_details jsonb:='[]'::jsonb;
  v_existing public.inventory_transfer_receipts%rowtype;
  v_qty bigint;
  v_pending bigint;
  v_step bigint;
  v_reason text;
  v_movement_id uuid;
  v_on_hand bigint;
  v_previous_cost bigint;
  v_next_cost bigint;
  v_any_activity boolean:=false;
  v_has_difference boolean:=false;
  v_next_status text;
begin
  if auth.uid() is null or not exists(
    select 1 from public.memberships m join public.permissions p on p.role=m.role and p.permission='inventory.manage'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=(select t.destination_branch_id from public.inventory_transfers t
        where t.id=p_transfer_id and t.organization_id=p_organization_id)
        and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id
      and (m.branch_id is null or m.branch_id=b.id)
  ) then raise exception 'No tienes permiso para recibir inventario en esta sucursal' using errcode='42501'; end if;
  select * into v_transfer from public.inventory_transfers where id=p_transfer_id and organization_id=p_organization_id for update;
  if not found then raise exception 'Transferencia no encontrada'; end if;
  if p_receipt_id is null or p_close_shortages is null or p_received_items is null or jsonb_typeof(p_received_items)<>'array'
    or jsonb_array_length(p_received_items) not between 1 and 100
    or exists(select value->>'product_id' from jsonb_array_elements(p_received_items) group by value->>'product_id' having count(*)>1) then
    raise exception 'Captura partidas de recepción válidas y sin duplicados';
  end if;

  for v_input in select value from jsonb_array_elements(p_received_items) order by value->>'product_id' loop
    if jsonb_typeof(v_input)<>'object' or coalesce(v_input->>'quantity_milli','') !~ '^[0-9]{1,13}$' then
      raise exception 'Cantidad de recepción inválida';
    end if;
    v_qty:=(v_input->>'quantity_milli')::bigint;
    v_reason:=btrim(coalesce(v_input->>'discrepancy_reason',''));
    select * into v_line from public.inventory_transfer_items where transfer_id=p_transfer_id
      and organization_id=p_organization_id and product_id=(v_input->>'product_id')::uuid for update;
    if not found then raise exception 'El producto no pertenece a este traspaso'; end if;
    v_pending:=v_line.quantity_milli-coalesce(v_line.received_quantity_milli,0);
    if v_qty>v_line.quantity_milli then raise exception 'La cantidad recibida supera lo enviado de %',v_line.product_name; end if;
    if (v_line.closed_shortage or v_pending<=0) and v_qty=0 and v_reason='' then continue; end if;
    v_step:=power(10,3-v_line.quantity_precision)::bigint;
    if mod(v_qty,v_step)<>0 then raise exception 'La cantidad recibida excede la precisión permitida'; end if;
    if not p_close_shortages and v_reason<>'' then raise exception 'Solo registra motivo cuando cierres un faltante'; end if;
    if char_length(v_reason)>500 then raise exception 'El motivo no puede superar 500 caracteres'; end if;
    if v_qty>0 or p_close_shortages then
      v_items:=v_items||jsonb_build_array(jsonb_build_object('product_id',v_line.product_id,
        'quantity_milli',v_qty,'discrepancy_reason',case when p_close_shortages then v_reason else '' end));
      v_any_activity:=true;
    end if;
  end loop;
  if not v_any_activity then raise exception 'La recepción no contiene cantidades'; end if;
  select * into v_existing from public.inventory_transfer_receipts where id=p_receipt_id for update;
  if found then
    if v_existing.transfer_id<>p_transfer_id or v_existing.organization_id<>p_organization_id
      or v_existing.received_by<>auth.uid() or v_existing.request_payload is distinct from
        jsonb_build_object('items',v_items,'close_shortages',p_close_shortages) then
      raise exception 'El ID de recepción ya se usó con otros datos';
    end if;
    return jsonb_build_object('transfer_id',p_transfer_id,'receipt_id',p_receipt_id,'status',v_transfer.status,
      'replayed',true,'items',v_existing.receipt_details);
  end if;
  if v_transfer.status not in ('in_transit','partially_received') then raise exception 'La transferencia no admite más recepciones'; end if;

  for v_item in select value from jsonb_array_elements(v_items) order by value->>'product_id' loop
    select * into v_line from public.inventory_transfer_items where transfer_id=p_transfer_id and organization_id=p_organization_id
      and product_id=(v_item->>'product_id')::uuid for update;
    v_qty:=(v_item->>'quantity_milli')::bigint;
    v_pending:=v_line.quantity_milli-coalesce(v_line.received_quantity_milli,0);
    v_reason:=v_item->>'discrepancy_reason';
    if v_line.closed_shortage or v_pending<=0 or v_qty>v_pending then
      raise exception 'La recepción supera el saldo pendiente de %',v_line.product_name;
    end if;
    if p_close_shortages and v_qty<v_pending and char_length(v_reason)<3 then
      raise exception 'Describe el faltante o daño de % (mínimo 3 caracteres)',v_line.product_name;
    end if;
    perform 1 from public.products where id=v_line.product_id and organization_id=p_organization_id for update;
    if not exists(select 1 from public.branch_inventory_settings where organization_id=p_organization_id
      and branch_id=v_transfer.destination_branch_id and product_id=v_line.product_id and enabled) then
      raise exception 'Activa inventario de % en la sucursal destino',v_line.product_name;
    end if;
    if v_qty>0 then
      select coalesce(sum(quantity_delta_milli),0)::bigint into v_on_hand from public.inventory_movements
        where organization_id=p_organization_id and branch_id=v_transfer.destination_branch_id and product_id=v_line.product_id;
      select cost_cents into v_previous_cost from public.branch_prices where organization_id=p_organization_id
        and branch_id=v_transfer.destination_branch_id and product_id=v_line.product_id for update;
      if not found then raise exception 'No existe precio/costo para % en sucursal destino',v_line.product_name; end if;
      v_movement_id:=gen_random_uuid();
      insert into public.inventory_movements(id,organization_id,branch_id,product_id,movement_type,quantity_delta_milli,
        request_quantity_milli,note,actor_id,transfer_id)
        values(v_movement_id,p_organization_id,v_transfer.destination_branch_id,v_line.product_id,'transfer_in',v_qty,v_qty,
          'Recepción '||p_receipt_id::text||' de traspaso '||p_transfer_id::text,auth.uid(),p_transfer_id);
      if v_line.unit_cost_cents is not null then
        if v_previous_cost is null or v_on_hand<=0 then v_next_cost:=v_line.unit_cost_cents;
        else v_next_cost:=round((v_on_hand::numeric*v_previous_cost+v_qty::numeric*v_line.unit_cost_cents)
          /(v_on_hand::numeric+v_qty::numeric))::bigint; end if;
        update public.branch_prices set cost_cents=v_next_cost where organization_id=p_organization_id
          and branch_id=v_transfer.destination_branch_id and product_id=v_line.product_id;
      end if;
    else v_movement_id:=null;
    end if;
    update public.inventory_transfer_items set received_quantity_milli=coalesce(received_quantity_milli,0)+v_qty,
      movement_in_id=coalesce(movement_in_id,v_movement_id),
      closed_shortage=p_close_shortages and v_qty<v_pending,
      discrepancy_reason=case when p_close_shortages and v_qty<v_pending then v_reason else discrepancy_reason end,
      discrepancy_cost_cents=discrepancy_cost_cents+case when p_close_shortages and v_qty<v_pending and unit_cost_cents is not null
        then round((v_pending-v_qty)::numeric*unit_cost_cents/1000)::bigint else 0 end
      where id=v_line.id;
    if p_close_shortages and v_qty<v_pending then v_has_difference:=true; end if;
    v_details:=v_details||jsonb_build_array(jsonb_build_object('product_id',v_line.product_id,'quantity_milli',v_qty,
      'remaining_milli',v_pending-v_qty,'movement_id',v_movement_id,'closed_shortage',p_close_shortages and v_qty<v_pending,
      'reason',v_reason));
  end loop;

  insert into public.inventory_transfer_receipts(id,transfer_id,organization_id,received_by,request_payload,receipt_details)
    values(p_receipt_id,p_transfer_id,p_organization_id,auth.uid(),jsonb_build_object('items',v_items,'close_shortages',p_close_shortages),v_details);
  if exists(select 1 from public.inventory_transfer_items where transfer_id=p_transfer_id
      and not closed_shortage and coalesce(received_quantity_milli,0)<quantity_milli) then
    v_next_status:='partially_received';
  elsif exists(select 1 from public.inventory_transfer_items where transfer_id=p_transfer_id and closed_shortage) then
    v_next_status:='received_with_difference';
  else v_next_status:='received'; end if;
  update public.inventory_transfers set status=v_next_status,
    resolved_by=case when v_next_status in ('received','received_with_difference') then auth.uid() else null end,
    resolved_at=case when v_next_status in ('received','received_with_difference') then now() else null end,
    resolution_reason=case when v_next_status='received_with_difference' then 'Recepción cerrada con faltantes o daños' else '' end
    where id=p_transfer_id;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,v_transfer.destination_branch_id,auth.uid(),'inventory.transfer_receipt','inventory_transfer',p_transfer_id,
      jsonb_build_object('receipt_id',p_receipt_id,'status',v_next_status,'items',v_details));
  return jsonb_build_object('transfer_id',p_transfer_id,'receipt_id',p_receipt_id,'status',v_next_status,'replayed',false,'items',v_details);
end;
$$;

-- El RPC anterior cerraba el traspaso en una sola llamada; se bloquea para evitar saltarse el nuevo ledger de entregas.
drop function if exists public.receive_inventory_transfer(uuid,uuid,jsonb);
revoke all on function public.receive_inventory_transfer(uuid,uuid,uuid,jsonb,boolean) from public,anon;
grant execute on function public.receive_inventory_transfer(uuid,uuid,uuid,jsonb,boolean) to authenticated;

create or replace function public.cancel_inventory_transfer(p_transfer_id uuid,p_organization_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_transfer public.inventory_transfers%rowtype;
  v_line public.inventory_transfer_items%rowtype;
  v_remaining bigint;
  v_movement_id uuid;
  v_reason text:=btrim(coalesce(p_reason,''));
begin
  if auth.uid() is null or not exists(select 1 from public.memberships m
      join public.permissions p on p.role=m.role and p.permission='inventory.manage'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=(select t.source_branch_id from public.inventory_transfers t
        where t.id=p_transfer_id and t.organization_id=p_organization_id)
        and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id
      and (m.branch_id is null or m.branch_id=b.id)) then
    raise exception 'No tienes permiso para cancelar esta transferencia' using errcode='42501'; end if;
  select * into v_transfer from public.inventory_transfers where id=p_transfer_id and organization_id=p_organization_id for update;
  if not found then raise exception 'Transferencia no encontrada'; end if;
  if char_length(v_reason) not between 3 and 500 then raise exception 'El motivo debe tener entre 3 y 500 caracteres'; end if;
  if v_transfer.status='cancelled' then
    if v_transfer.resolved_by<>auth.uid() or v_transfer.resolution_reason<>v_reason then raise exception 'La transferencia ya fue cancelada'; end if;
    return jsonb_build_object('transfer_id',p_transfer_id,'status','cancelled','replayed',true);
  end if;
  if v_transfer.status not in ('in_transit','partially_received') then raise exception 'Una transferencia cerrada no se puede cancelar'; end if;
  for v_line in select * from public.inventory_transfer_items where transfer_id=p_transfer_id order by product_id for update loop
    v_remaining:=case when v_line.closed_shortage then 0 else v_line.quantity_milli-coalesce(v_line.received_quantity_milli,0) end;
    if v_remaining>0 then
      perform 1 from public.products where id=v_line.product_id and organization_id=p_organization_id for update;
      v_movement_id:=gen_random_uuid();
      insert into public.inventory_movements(id,organization_id,branch_id,product_id,movement_type,quantity_delta_milli,
        request_quantity_milli,note,actor_id,transfer_id)
        values(v_movement_id,p_organization_id,v_transfer.source_branch_id,v_line.product_id,'transfer_return',v_remaining,v_remaining,
          'Saldo devuelto por cancelación '||p_transfer_id::text,auth.uid(),p_transfer_id);
      update public.inventory_transfer_items set movement_return_id=v_movement_id where id=v_line.id;
    end if;
  end loop;
  update public.inventory_transfers set status='cancelled',resolved_by=auth.uid(),resolved_at=now(),resolution_reason=v_reason where id=p_transfer_id;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,v_transfer.source_branch_id,auth.uid(),'inventory.transfer_cancelled','inventory_transfer',p_transfer_id,
      jsonb_build_object('reason',v_reason,'destination_branch_id',v_transfer.destination_branch_id,'returned_remaining_only',true));
  return jsonb_build_object('transfer_id',p_transfer_id,'status','cancelled','replayed',false);
end;
$$;
revoke all on function public.cancel_inventory_transfer(uuid,uuid,text) from public,anon;
grant execute on function public.cancel_inventory_transfer(uuid,uuid,text) to authenticated;

notify pgrst, 'reload schema';
