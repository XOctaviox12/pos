-- Permite registrar una venta con varias formas de pago dentro del mismo checkout.
drop index if exists public.sale_payments_one_payment;

create or replace function public.complete_sale_v6(
  p_sale_id uuid,
  p_organization_id uuid,
  p_branch_id uuid,
  p_cash_session_id uuid,
  p_items jsonb,
  p_payments jsonb
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_payment jsonb;
  v_method text;
  v_amount bigint;
  v_sum bigint:=0;
  v_methods text[]:='{}';
  v_result jsonb;
  v_total bigint;
  v_change bigint;
  v_payments jsonb;
begin
  if p_payments is null or jsonb_typeof(p_payments)<>'array' or jsonb_array_length(p_payments) not between 2 and 3 then
    raise exception 'El pago dividido debe incluir entre dos y tres formas de pago';
  end if;
  for v_payment in select value from jsonb_array_elements(p_payments) loop
    if jsonb_typeof(v_payment)<>'object' then raise exception 'Forma de pago inválida'; end if;
    v_method:=v_payment->>'method';
    if v_method is null or v_method not in ('cash','card','transfer') then raise exception 'Método de pago inválido'; end if;
    if v_method=any(v_methods) then raise exception 'Cada forma de pago debe aparecer una sola vez'; end if;
    v_methods:=array_append(v_methods,v_method);
    if coalesce(v_payment->>'amount_cents','') !~ '^[0-9]{1,16}$' then raise exception 'Importe de pago inválido'; end if;
    v_amount:=(v_payment->>'amount_cents')::bigint;
    if v_amount<=0 or v_amount>9000000000000000 then raise exception 'Cada parte del pago debe ser mayor que cero'; end if;
    v_sum:=v_sum+v_amount;
    if v_sum>9000000000000000 then raise exception 'Importe de pago fuera de rango'; end if;
  end loop;

  -- El checkout anterior conserva validación de permisos, caja, snapshots, impuestos e inventario.
  -- Se da margen al efectivo durante esa llamada y luego se sustituyen sus registros por partes exactas.
  v_method:=p_payments->0->>'method';
  v_result:=public.complete_sale_v5(
    p_sale_id,p_organization_id,p_branch_id,p_cash_session_id,p_items,v_method,
    case when v_method='cash' then 9000000000000000 else 0 end
  );
  v_total:=(v_result->>'total_cents')::bigint;
  if v_sum<>v_total then raise exception 'Las formas de pago deben sumar exactamente el total de la venta'; end if;

  if coalesce((v_result->>'replayed')::boolean,false) then
    select coalesce(jsonb_agg(jsonb_build_object('method',sp.method,'amount_cents',sp.amount_cents)
      order by sp.created_at,sp.id),'[]'::jsonb),coalesce(sum(sp.change_cents),0)
      into v_payments,v_change from public.sale_payments sp
      where sp.sale_id=p_sale_id and sp.organization_id=p_organization_id;
    return jsonb_build_object('sale_id',p_sale_id,'total_cents',v_total,'change_cents',v_change,
      'tax_cents',coalesce((v_result->>'tax_cents')::bigint,0),'replayed',true,'payments',v_payments);
  end if;

  delete from public.sale_payments where sale_id=p_sale_id and organization_id=p_organization_id;
  insert into public.sale_payments(sale_id,organization_id,method,amount_cents,received_cents,change_cents)
    select p_sale_id,p_organization_id,x.method,x.amount_cents,x.amount_cents,0
    from jsonb_to_recordset(p_payments) as x(method text,amount_cents bigint);

  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'sale.payment_split','sale',p_sale_id,
      jsonb_build_object('total_cents',v_total,'payments',p_payments));
  select coalesce(jsonb_agg(jsonb_build_object('method',sp.method,'amount_cents',sp.amount_cents)
    order by sp.created_at,sp.id),'[]'::jsonb),coalesce(sum(sp.change_cents),0)
    into v_payments,v_change from public.sale_payments sp
    where sp.sale_id=p_sale_id and sp.organization_id=p_organization_id;
  return jsonb_build_object('sale_id',p_sale_id,'total_cents',v_total,'change_cents',v_change,
    'tax_cents',coalesce((v_result->>'tax_cents')::bigint,0),'replayed',false,'payments',v_payments);
end;
$$;

revoke all on function public.complete_sale_v6(uuid,uuid,uuid,uuid,jsonb,jsonb) from public,anon;
grant execute on function public.complete_sale_v6(uuid,uuid,uuid,uuid,jsonb,jsonb) to authenticated;

create or replace function public.complete_order_sale_v2(
  p_order_id uuid,
  p_organization_id uuid,
  p_branch_id uuid,
  p_cash_session_id uuid,
  p_payments jsonb
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_order public.orders%rowtype;
  v_items jsonb;
  v_receipt jsonb;
  v_payments jsonb;
begin
  if auth.uid() is null or not exists(
    select 1 from public.memberships m join public.permissions p on p.role=m.role and p.permission='sales.create'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id
      and (m.branch_id is null or m.branch_id=p_branch_id)
  ) then raise exception 'No tienes permiso para cobrar en esta sucursal' using errcode='42501'; end if;

  select * into v_order from public.orders
    where id=p_order_id and organization_id=p_organization_id and branch_id=p_branch_id for update;
  if not found then raise exception 'Comanda no encontrada en esta sucursal'; end if;
  if v_order.payment_status='refunded' then raise exception 'La comanda ya fue reembolsada'; end if;
  if v_order.payment_status='paid' then
    if v_order.sale_id is distinct from v_order.checkout_sale_id then raise exception 'La venta asociada a la comanda no coincide'; end if;
    select coalesce(jsonb_agg(jsonb_build_object('method',sp.method,'amount_cents',sp.amount_cents)
        order by sp.created_at,sp.id),'[]'::jsonb)
      into v_payments from public.sale_payments sp where sp.sale_id=v_order.sale_id and sp.organization_id=p_organization_id;
    select jsonb_build_object('order_id',v_order.id,'sale_id',s.id,'total_cents',s.total_cents,
      'tax_cents',s.tax_cents,'change_cents',coalesce((select sum(sp.change_cents) from public.sale_payments sp where sp.sale_id=s.id),0),
      'payment_status','paid','replayed',true,'payments',v_payments)
      into v_receipt from public.sales s where s.id=v_order.sale_id and s.organization_id=p_organization_id and s.branch_id=p_branch_id;
    if v_receipt is null then raise exception 'No se encontró la venta ya cobrada'; end if;
    return v_receipt;
  end if;
  if v_order.status='cancelled' then raise exception 'No se puede cobrar una comanda cancelada'; end if;
  if v_order.payment_status<>'unpaid' or v_order.sale_id is not null then raise exception 'La comanda tiene un estado de pago inválido'; end if;

  select jsonb_agg(jsonb_build_object(
    'product_id',oi.product_id,'quantity_milli',oi.quantity_milli,
    'product_updated_at',oi.product_updated_at,'price_updated_at',oi.price_updated_at,
    'tax_id',oi.tax_id,'tax_updated_at',oi.tax_updated_at,'tax_link_updated_at',oi.tax_link_updated_at
  ) order by oi.created_at,oi.id) into v_items
    from public.order_items oi where oi.order_id=v_order.id and oi.organization_id=p_organization_id and oi.branch_id=p_branch_id;
  if v_items is null or jsonb_array_length(v_items)=0 then raise exception 'La comanda no contiene partidas'; end if;

  v_receipt:=public.complete_sale_v6(v_order.checkout_sale_id,p_organization_id,p_branch_id,p_cash_session_id,v_items,p_payments);
  update public.orders set payment_status='paid',paid_at=now(),sale_id=v_order.checkout_sale_id
    where id=v_order.id and organization_id=p_organization_id and branch_id=p_branch_id;
  insert into public.order_events(order_id,organization_id,branch_id,actor_id,event_type,from_status,to_status,details)
    values(v_order.id,p_organization_id,p_branch_id,auth.uid(),'order.paid',v_order.status,v_order.status,
      jsonb_build_object('sale_id',v_order.checkout_sale_id,'total_cents',v_receipt->>'total_cents','payments',v_receipt->'payments'));
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'order.paid','order',v_order.id,
      jsonb_build_object('sale_id',v_order.checkout_sale_id,'total_cents',v_receipt->>'total_cents','payments',v_receipt->'payments'));
  return v_receipt || jsonb_build_object('order_id',v_order.id,'sale_id',v_order.checkout_sale_id,'payment_status','paid');
end;
$$;
revoke all on function public.complete_order_sale_v2(uuid,uuid,uuid,uuid,jsonb) from public,anon;
grant execute on function public.complete_order_sale_v2(uuid,uuid,uuid,uuid,jsonb) to authenticated;

-- Conserva el reembolso de la porción en efectivo cuando se anula una venta mixta.
create or replace function public.void_sale(p_sale_id uuid,p_organization_id uuid,p_branch_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_sale public.sales%rowtype;
  v_existing public.sale_voids%rowtype;
  v_refund_session uuid;
  v_cash_amount bigint:=0;
  v_payments jsonb;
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

  select coalesce(sum(amount_cents) filter(where method='cash'),0),
    coalesce(jsonb_agg(jsonb_build_object('method',method,'amount_cents',amount_cents) order by created_at,id),'[]'::jsonb)
    into v_cash_amount,v_payments from public.sale_payments
    where sale_id=p_sale_id and organization_id=p_organization_id;
  insert into public.sale_voids(sale_id,organization_id,branch_id,actor_id,reason,amount_cents)
    values(p_sale_id,p_organization_id,p_branch_id,auth.uid(),v_reason,v_sale.total_cents);

  insert into public.inventory_movements(organization_id,branch_id,product_id,sale_id,movement_type,quantity_delta_milli,request_quantity_milli,note,actor_id)
    select p_organization_id,p_branch_id,si.product_id,p_sale_id,'adjustment',sum(si.quantity_milli),sum(si.quantity_milli),
      'Devolución por cancelación de venta '||p_sale_id::text,auth.uid()
    from public.sale_items si where si.sale_id=p_sale_id and si.organization_id=p_organization_id
      and exists(select 1 from public.inventory_movements original where original.sale_id=p_sale_id
        and original.product_id=si.product_id and original.movement_type='sale')
    group by si.product_id;

  if v_cash_amount>0 then
    select id into v_refund_session from public.cash_sessions where organization_id=p_organization_id
      and branch_id=p_branch_id and status='open' for update;
    if v_refund_session is null then raise exception 'Abre un turno de caja para registrar el reembolso de efectivo'; end if;
    insert into public.cash_movements(id,organization_id,branch_id,session_id,movement_type,amount_cents,note,actor_id)
      values(gen_random_uuid(),p_organization_id,p_branch_id,v_refund_session,'out',v_cash_amount,
        'Reembolso en efectivo por cancelación de venta '||p_sale_id::text,auth.uid());
  end if;
  update public.sales set status='voided' where id=p_sale_id and organization_id=p_organization_id;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'sale.voided','sale',p_sale_id,
      jsonb_build_object('reason',v_reason,'amount_cents',v_sale.total_cents,'payments',v_payments,
        'cash_refund_cents',v_cash_amount));
  return jsonb_build_object('sale_id',p_sale_id,'amount_cents',v_sale.total_cents,'cash_refund_cents',v_cash_amount,'replayed',false);
end;
$$;
revoke all on function public.void_sale(uuid,uuid,uuid,text) from public,anon;
grant execute on function public.void_sale(uuid,uuid,uuid,text) to authenticated;
