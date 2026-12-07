-- Cobra una comanda usando el checkout transaccional existente. El UUID de venta
-- se reserva al crear la comanda para que los reintentos nunca creen otra venta.
create or replace function public.complete_order_sale(
  p_order_id uuid,
  p_organization_id uuid,
  p_branch_id uuid,
  p_cash_session_id uuid,
  p_payment_method text,
  p_received_cents bigint
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_order public.orders%rowtype;
  v_items jsonb;
  v_receipt jsonb;
begin
  if auth.uid() is null then
    raise exception 'Inicia sesión para cobrar la comanda' using errcode='42501';
  end if;
  if not exists(
    select 1 from public.memberships m join public.permissions p on p.role=m.role and p.permission='sales.create'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id
      and (m.branch_id is null or m.branch_id=p_branch_id)
  ) then raise exception 'No tienes permiso para cobrar en esta sucursal' using errcode='42501'; end if;

  select * into v_order from public.orders
    where id=p_order_id and organization_id=p_organization_id and branch_id=p_branch_id
    for update;
  if not found then raise exception 'Comanda no encontrada en esta sucursal'; end if;

  if v_order.payment_status='paid' then
    if v_order.sale_id is distinct from v_order.checkout_sale_id then
      raise exception 'La venta asociada a la comanda no coincide';
    end if;
    select jsonb_build_object(
      'order_id',v_order.id,'sale_id',s.id,'total_cents',s.total_cents,
      'tax_cents',s.tax_cents,'change_cents',coalesce(sp.change_cents,0),
      'payment_status','paid','replayed',true
    ) into v_receipt from public.sales s
      left join public.sale_payments sp on sp.sale_id=s.id and sp.organization_id=s.organization_id
      where s.id=v_order.sale_id and s.organization_id=p_organization_id and s.branch_id=p_branch_id;
    if v_receipt is null then raise exception 'No se encontró la venta ya cobrada'; end if;
    return v_receipt;
  end if;

  if v_order.status='cancelled' then raise exception 'No se puede cobrar una comanda cancelada'; end if;
  if v_order.payment_status<>'unpaid' or v_order.sale_id is not null then
    raise exception 'La comanda tiene un estado de pago inválido';
  end if;

  select jsonb_agg(jsonb_build_object(
    'product_id',oi.product_id,
    'quantity_milli',oi.quantity_milli,
    'product_updated_at',oi.product_updated_at,
    'price_updated_at',oi.price_updated_at,
    'tax_id',oi.tax_id,
    'tax_updated_at',oi.tax_updated_at,
    'tax_link_updated_at',oi.tax_link_updated_at
  ) order by oi.created_at,oi.id) into v_items
    from public.order_items oi
    where oi.order_id=v_order.id and oi.organization_id=p_organization_id and oi.branch_id=p_branch_id;
  if v_items is null or jsonb_array_length(v_items)=0 then raise exception 'La comanda no contiene partidas'; end if;

  v_receipt:=public.complete_sale_v5(
    v_order.checkout_sale_id,p_organization_id,p_branch_id,p_cash_session_id,
    v_items,p_payment_method,p_received_cents
  );

  update public.orders set payment_status='paid',paid_at=now(),sale_id=v_order.checkout_sale_id
    where id=v_order.id and organization_id=p_organization_id and branch_id=p_branch_id;
  insert into public.order_events(order_id,organization_id,branch_id,actor_id,event_type,from_status,to_status,details)
    values(v_order.id,p_organization_id,p_branch_id,auth.uid(),'order.paid',v_order.status,v_order.status,
      jsonb_build_object('sale_id',v_order.checkout_sale_id,'total_cents',v_receipt->>'total_cents'));
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'order.paid','order',v_order.id,
      jsonb_build_object('sale_id',v_order.checkout_sale_id,'total_cents',v_receipt->>'total_cents'));

  return v_receipt || jsonb_build_object(
    'order_id',v_order.id,'sale_id',v_order.checkout_sale_id,'payment_status','paid'
  );
end;
$$;

revoke all on function public.complete_order_sale(uuid,uuid,uuid,uuid,text,bigint) from public,anon;
grant execute on function public.complete_order_sale(uuid,uuid,uuid,uuid,text,bigint) to authenticated;

create or replace function public.mark_order_refunded()
returns trigger language plpgsql security definer set search_path=public
as $$
declare
  v_order public.orders%rowtype;
  v_actor uuid;
begin
  v_actor:=coalesce(auth.uid(),new.cashier_id);
  if old.status='completed' and new.status='voided' then
    select * into v_order from public.orders where sale_id=new.id for update;
    if found and v_order.payment_status='paid' then
      update public.orders set payment_status='refunded' where id=v_order.id;
      insert into public.order_events(order_id,organization_id,branch_id,actor_id,event_type,from_status,to_status,details)
        values(v_order.id,v_order.organization_id,v_order.branch_id,v_actor,'order.refunded',v_order.status,v_order.status,
          jsonb_build_object('sale_id',new.id,'amount_cents',new.total_cents));
      insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
        values(v_order.organization_id,v_order.branch_id,v_actor,'order.refunded','order',v_order.id,
          jsonb_build_object('sale_id',new.id,'amount_cents',new.total_cents));
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.mark_order_refunded() from public,anon,authenticated;
create trigger sales_mark_order_refunded after update of status on public.sales
  for each row execute function public.mark_order_refunded();
