-- Devoluciones parciales append-only, ligadas a la venta, partidas y método de pago original.
alter table public.sales drop constraint sales_status_check;
alter table public.sales add constraint sales_status_check
  check(status in ('completed','partially_refunded','refunded','voided'));
alter table public.sale_items add column quantity_precision smallint not null default 0
  check(quantity_precision between 0 and 3);
update public.sale_items si set quantity_precision=coalesce(p.quantity_precision,0)
  from public.products p where p.id=si.product_id and p.organization_id=si.organization_id;
create or replace function public.snapshot_sale_item_precision()
returns trigger language plpgsql security definer set search_path=public
as $$
begin
  select quantity_precision into new.quantity_precision from public.products
    where id=new.product_id and organization_id=new.organization_id;
  if not found then raise exception 'Producto de venta no disponible'; end if;
  return new;
end;
$$;
revoke all on function public.snapshot_sale_item_precision() from public,anon,authenticated;
create trigger sale_items_precision_snapshot before insert on public.sale_items
  for each row execute function public.snapshot_sale_item_precision();

create table public.sale_returns (
  id uuid primary key,
  sale_id uuid not null,
  organization_id uuid not null,
  branch_id uuid not null,
  actor_id uuid not null references auth.users(id),
  reason text not null check(char_length(reason) between 3 and 500),
  total_cents bigint not null check(total_cents>=0),
  request_payload jsonb not null,
  created_at timestamptz not null default now(),
  unique(id,organization_id),
  foreign key(sale_id,organization_id) references public.sales(id,organization_id),
  foreign key(branch_id,organization_id) references public.branches(id,organization_id)
);
create index sale_returns_sale_created on public.sale_returns(organization_id,sale_id,created_at,id);

create table public.sale_return_items (
  id uuid primary key default gen_random_uuid(),
  return_id uuid not null,
  sale_id uuid not null,
  organization_id uuid not null,
  sale_item_id uuid not null references public.sale_items(id),
  product_id uuid not null references public.products(id),
  product_name text not null,
  unit text not null,
  quantity_milli bigint not null check(quantity_milli>0),
  subtotal_cents bigint not null check(subtotal_cents>=0),
  tax_cents bigint not null check(tax_cents>=0),
  tax_added_cents bigint not null check(tax_added_cents>=0),
  amount_cents bigint not null check(amount_cents=subtotal_cents+tax_added_cents),
  created_at timestamptz not null default now(),
  unique(return_id,sale_item_id),
  foreign key(return_id,organization_id) references public.sale_returns(id,organization_id),
  foreign key(sale_id,organization_id) references public.sales(id,organization_id)
);
create index sale_return_items_sale_item on public.sale_return_items(sale_id,sale_item_id,created_at);

create table public.sale_return_payments (
  id uuid primary key default gen_random_uuid(),
  return_id uuid not null,
  organization_id uuid not null,
  method text not null check(method in ('cash','card','transfer')),
  amount_cents bigint not null check(amount_cents>0),
  external_status text not null check(external_status in ('not_applicable','pending','confirmed')),
  external_reference text not null default '',
  confirmed_by uuid references auth.users(id),
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  unique(return_id,method),
  foreign key(return_id,organization_id) references public.sale_returns(id,organization_id),
  check((method='cash' and external_status='not_applicable') or (method<>'cash' and external_status in ('pending','confirmed'))),
  check(char_length(external_reference)<=200)
);
create index sale_return_payments_pending on public.sale_return_payments(organization_id,external_status,created_at)
  where external_status='pending';

alter table public.sale_returns enable row level security;
alter table public.sale_return_items enable row level security;
alter table public.sale_return_payments enable row level security;
create policy sale_returns_select on public.sale_returns for select to authenticated
  using(public.has_branch_access(organization_id,branch_id));
create policy sale_return_items_select on public.sale_return_items for select to authenticated
  using(exists(select 1 from public.sale_returns r where r.id=sale_return_items.return_id
    and r.organization_id=sale_return_items.organization_id and public.has_branch_access(r.organization_id,r.branch_id)));
create policy sale_return_payments_select on public.sale_return_payments for select to authenticated
  using(exists(select 1 from public.sale_returns r where r.id=sale_return_payments.return_id
    and r.organization_id=sale_return_payments.organization_id and public.has_branch_access(r.organization_id,r.branch_id)));
revoke all on public.sale_returns,public.sale_return_items,public.sale_return_payments from anon,authenticated;
grant select on public.sale_returns,public.sale_return_items,public.sale_return_payments to authenticated;

create or replace function public.return_sale_items(
  p_return_id uuid,p_sale_id uuid,p_organization_id uuid,p_branch_id uuid,p_reason text,p_items jsonb
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_sale public.sales%rowtype;
  v_existing public.sale_returns%rowtype;
  v_input jsonb;
  v_item jsonb;
  v_line public.sale_items%rowtype;
  v_request_items jsonb:='[]'::jsonb;
  v_returned_qty bigint;
  v_returned_base bigint;
  v_returned_tax bigint;
  v_returned_added_tax bigint;
  v_new_qty bigint;
  v_step bigint;
  v_base_total bigint;
  v_added_tax_total bigint;
  v_line_added_tax bigint;
  v_tax_target bigint;
  v_base_target bigint;
  v_added_tax_target bigint;
  v_base_delta bigint;
  v_tax_delta bigint;
  v_added_tax_delta bigint;
  v_amount_delta bigint;
  v_total bigint:=0;
  v_cash_refund bigint:=0;
  v_refund_cumulative bigint;
  v_allocated bigint:=0;
  v_target bigint;
  v_already_refunded bigint;
  v_payment_count integer;
  v_payment_index integer:=0;
  v_payment record;
  v_refund_session uuid;
  v_reason text:=btrim(coalesce(p_reason,''));
  v_was_stocked boolean;
begin
  if auth.uid() is null or not exists(select 1 from public.memberships m
      join public.permissions p on p.role=m.role and p.permission='sales.cancel'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id and (m.branch_id is null or m.branch_id=p_branch_id)) then
    raise exception 'No tienes permiso para devolver ventas en esta sucursal' using errcode='42501'; end if;
  if p_return_id is null or char_length(v_reason) not between 3 and 500 or p_items is null
    or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 100
    or exists(select value->>'sale_item_id' from jsonb_array_elements(p_items) group by value->>'sale_item_id' having count(*)>1) then
    raise exception 'Indica motivo y cantidades válidas, sin repetir partidas';
  end if;
  for v_input in select value from jsonb_array_elements(p_items) order by value->>'sale_item_id' loop
    if jsonb_typeof(v_input)<>'object' or coalesce(v_input->>'sale_item_id','') !~ '^[0-9a-fA-F-]{36}$'
      or coalesce(v_input->>'quantity_milli','') !~ '^[0-9]{1,13}$' then raise exception 'Partida de devolución inválida'; end if;
    v_new_qty:=(v_input->>'quantity_milli')::bigint;
    if v_new_qty<=0 or v_new_qty>1000000000000 then raise exception 'La cantidad devuelta debe ser positiva'; end if;
    v_request_items:=v_request_items||jsonb_build_array(jsonb_build_object(
      'sale_item_id',(v_input->>'sale_item_id')::uuid,'quantity_milli',v_new_qty));
  end loop;
  select * into v_sale from public.sales where id=p_sale_id and organization_id=p_organization_id
    and branch_id=p_branch_id for update;
  if not found then raise exception 'La venta no existe en esta sucursal'; end if;
  select * into v_existing from public.sale_returns where id=p_return_id for update;
  if found then
    if v_existing.sale_id<>p_sale_id or v_existing.organization_id<>p_organization_id
      or v_existing.branch_id<>p_branch_id or v_existing.actor_id<>auth.uid()
      or v_existing.reason<>v_reason or v_existing.request_payload->'items' is distinct from v_request_items then
      raise exception 'El ID de devolución ya se usó con otros datos';
    end if;
    return jsonb_build_object('return_id',p_return_id,'sale_id',p_sale_id,'amount_cents',v_existing.total_cents,
      'cash_refund_cents',(select coalesce(sum(amount_cents),0) from public.sale_return_payments where return_id=p_return_id and method='cash'),
      'external_pending_cents',(select coalesce(sum(amount_cents),0) from public.sale_return_payments where return_id=p_return_id and external_status='pending'),
      'replayed',true);
  end if;
  if v_sale.status not in ('completed','partially_refunded') then raise exception 'La venta no admite más devoluciones'; end if;
  select coalesce(sum(total_cents),0)::bigint into v_base_total from public.sale_items
    where sale_id=p_sale_id and organization_id=p_organization_id;
  v_added_tax_total:=greatest(v_sale.total_cents-v_base_total,0);
  if v_base_total=0 and v_sale.total_cents>0 then raise exception 'No se pudo distribuir el impuesto de esta venta'; end if;
  for v_item in select value from jsonb_array_elements(v_request_items) order by value->>'sale_item_id' loop
    select * into v_line from public.sale_items where id=(v_item->>'sale_item_id')::uuid
      and sale_id=p_sale_id and organization_id=p_organization_id for update;
    if not found then raise exception 'La partida no pertenece a esta venta'; end if;
    v_new_qty:=(v_item->>'quantity_milli')::bigint;
    v_step:=power(10,3-v_line.quantity_precision)::bigint;
    if mod(v_new_qty,v_step)<>0 then raise exception 'La devolución de % excede su precisión permitida',v_line.product_name; end if;
    select coalesce(sum(quantity_milli),0)::bigint,coalesce(sum(subtotal_cents),0)::bigint,
      coalesce(sum(tax_cents),0)::bigint,coalesce(sum(tax_added_cents),0)::bigint
      into v_returned_qty,v_returned_base,v_returned_tax,v_returned_added_tax
      from public.sale_return_items where sale_item_id=v_line.id;
    if v_new_qty>v_line.quantity_milli-v_returned_qty then raise exception 'La cantidad devuelta supera lo vendido de %',v_line.product_name; end if;
    v_new_qty:=v_returned_qty+v_new_qty;
    v_base_target:=floor((v_line.total_cents::numeric*v_new_qty/v_line.quantity_milli)+0.5)::bigint;
    v_tax_target:=floor((v_line.tax_cents::numeric*v_new_qty/v_line.quantity_milli)+0.5)::bigint;
    if v_line.id=(select id from public.sale_items where sale_id=p_sale_id and organization_id=p_organization_id order by id desc limit 1) then
      select v_added_tax_total-coalesce(sum(floor(si.total_cents::numeric*v_added_tax_total/nullif(v_base_total,0)))
        filter(where si.id<>v_line.id),0)::bigint into v_line_added_tax
        from public.sale_items si where si.sale_id=p_sale_id and si.organization_id=p_organization_id;
    else
      v_line_added_tax:=floor(v_line.total_cents::numeric*v_added_tax_total/nullif(v_base_total,0))::bigint;
    end if;
    v_added_tax_target:=floor((v_line_added_tax::numeric*v_new_qty/v_line.quantity_milli)+0.5)::bigint;
    v_base_delta:=v_base_target-v_returned_base;
    v_tax_delta:=v_tax_target-v_returned_tax;
    v_added_tax_delta:=v_added_tax_target-v_returned_added_tax;
    v_amount_delta:=v_base_delta+v_added_tax_delta;
    if v_base_delta<0 or v_tax_delta<0 or v_added_tax_delta<0 then raise exception 'El prorrateo de la devolución no es válido'; end if;
    insert into public.sale_return_items(return_id,sale_id,organization_id,sale_item_id,product_id,product_name,unit,
      quantity_milli,subtotal_cents,tax_cents,tax_added_cents,amount_cents)
      values(p_return_id,p_sale_id,p_organization_id,v_line.id,v_line.product_id,v_line.product_name,v_line.unit,
        (v_item->>'quantity_milli')::bigint,v_base_delta,v_tax_delta,v_added_tax_delta,v_amount_delta);
    v_total:=v_total+v_amount_delta;
    select exists(select 1 from public.inventory_movements im where im.sale_id=p_sale_id
      and im.product_id=v_line.product_id and im.movement_type='sale') into v_was_stocked;
    if v_was_stocked then
      insert into public.inventory_movements(organization_id,branch_id,product_id,sale_id,movement_type,
        quantity_delta_milli,request_quantity_milli,note,actor_id)
        values(p_organization_id,p_branch_id,v_line.product_id,p_sale_id,'adjustment',
          (v_item->>'quantity_milli')::bigint,(v_item->>'quantity_milli')::bigint,
          'Devolución '||p_return_id::text||': '||v_reason,auth.uid());
    end if;
  end loop;
  if v_total>v_sale.total_cents then raise exception 'El reembolso supera el total cobrado'; end if;
  insert into public.sale_returns(id,sale_id,organization_id,branch_id,actor_id,reason,total_cents,request_payload)
    values(p_return_id,p_sale_id,p_organization_id,p_branch_id,auth.uid(),v_reason,v_total,
      jsonb_build_object('items',v_request_items));

  select count(*) into v_payment_count from public.sale_payments where sale_id=p_sale_id and organization_id=p_organization_id;
  v_refund_cumulative:=coalesce((select sum(total_cents) from public.sale_returns
    where sale_id=p_sale_id and organization_id=p_organization_id),0)::bigint;
  for v_payment in select * from public.sale_payments where sale_id=p_sale_id and organization_id=p_organization_id
      order by method,created_at,id loop
    v_payment_index:=v_payment_index+1;
    if v_sale.total_cents=0 then continue; end if;
    if v_payment_index<v_payment_count then
      v_target:=floor(v_payment.amount_cents::numeric*v_refund_cumulative/v_sale.total_cents)::bigint;
      v_allocated:=v_allocated+v_target;
    else v_target:=v_refund_cumulative-v_allocated;
    end if;
    select coalesce(sum(rp.amount_cents),0)::bigint into v_already_refunded
      from public.sale_return_payments rp join public.sale_returns r on r.id=rp.return_id
      where r.sale_id=p_sale_id and r.organization_id=p_organization_id and rp.method=v_payment.method;
    v_amount_delta:=v_target-v_already_refunded;
    if v_amount_delta<0 then raise exception 'El reparto por método de pago quedó inconsistente'; end if;
    if v_amount_delta>0 then
      insert into public.sale_return_payments(return_id,organization_id,method,amount_cents,external_status)
        values(p_return_id,p_organization_id,v_payment.method,v_amount_delta,
          case when v_payment.method='cash' then 'not_applicable' else 'pending' end);
      if v_payment.method='cash' then v_cash_refund:=v_cash_refund+v_amount_delta; end if;
    end if;
  end loop;
  if v_cash_refund>0 then
    select id into v_refund_session from public.cash_sessions where organization_id=p_organization_id
      and branch_id=p_branch_id and status='open' for update;
    if v_refund_session is null then raise exception 'Abre un turno de caja para registrar el reembolso en efectivo'; end if;
    insert into public.cash_movements(id,organization_id,branch_id,session_id,movement_type,amount_cents,note,actor_id)
      values(p_return_id,p_organization_id,p_branch_id,v_refund_session,'out',v_cash_refund,
        'Devolución parcial de venta '||p_sale_id::text,auth.uid());
  end if;
  update public.sales set status=case when exists(select 1 from public.sale_items si where si.sale_id=p_sale_id
      and coalesce((select sum(ri.quantity_milli) from public.sale_return_items ri where ri.sale_item_id=si.id),0)<si.quantity_milli)
    then 'partially_refunded' else 'refunded' end where id=p_sale_id and organization_id=p_organization_id;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'sale.items_returned','sale',p_sale_id,
      jsonb_build_object('return_id',p_return_id,'reason',v_reason,'amount_cents',v_total,'cash_refund_cents',v_cash_refund,
        'external_refund_pending_cents',(select coalesce(sum(amount_cents),0) from public.sale_return_payments where return_id=p_return_id and external_status='pending')));
  return jsonb_build_object('return_id',p_return_id,'sale_id',p_sale_id,'amount_cents',v_total,
    'cash_refund_cents',v_cash_refund,'external_pending_cents',
    (select coalesce(sum(amount_cents),0) from public.sale_return_payments where return_id=p_return_id and external_status='pending'),
    'replayed',false);
end;
$$;

create or replace function public.confirm_external_sale_refund(
  p_return_id uuid,p_organization_id uuid,p_branch_id uuid,p_method text,p_reference text
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare v_payment public.sale_return_payments%rowtype; v_reference text:=btrim(coalesce(p_reference,''));
begin
  if auth.uid() is null or not exists(select 1 from public.memberships m
      join public.permissions p on p.role=m.role and p.permission='sales.cancel'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id and (m.branch_id is null or m.branch_id=p_branch_id)) then
    raise exception 'No tienes permiso para confirmar reembolsos' using errcode='42501'; end if;
  if p_method is null or p_method not in ('card','transfer') or char_length(v_reference) not between 1 and 200 then
    raise exception 'Indica el método y la referencia del reembolso externo'; end if;
  select rp.* into v_payment from public.sale_return_payments rp join public.sale_returns r on r.id=rp.return_id
    where rp.return_id=p_return_id and rp.organization_id=p_organization_id and rp.method=p_method
      and r.branch_id=p_branch_id for update of rp;
  if not found then raise exception 'No existe ese reembolso externo'; end if;
  if v_payment.external_status='confirmed' then
    if v_payment.external_reference<>v_reference then raise exception 'El reembolso ya se confirmó con otra referencia'; end if;
    return jsonb_build_object('return_id',p_return_id,'method',p_method,'status','confirmed','replayed',true);
  end if;
  update public.sale_return_payments set external_status='confirmed',external_reference=v_reference,
    confirmed_by=auth.uid(),confirmed_at=now() where id=v_payment.id;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'sale.external_refund_confirmed','sale_return',p_return_id,
      jsonb_build_object('method',p_method,'amount_cents',v_payment.amount_cents,'reference',v_reference));
  return jsonb_build_object('return_id',p_return_id,'method',p_method,'status','confirmed','replayed',false);
end;
$$;

revoke all on function public.return_sale_items(uuid,uuid,uuid,uuid,text,jsonb) from public,anon;
revoke all on function public.confirm_external_sale_refund(uuid,uuid,uuid,text,text) from public,anon;
grant execute on function public.return_sale_items(uuid,uuid,uuid,uuid,text,jsonb) to authenticated;
grant execute on function public.confirm_external_sale_refund(uuid,uuid,uuid,text,text) to authenticated;

create or replace function public.mark_order_refunded()
returns trigger language plpgsql security definer set search_path=public
as $$
declare v_order public.orders%rowtype; v_actor uuid; v_refunded bigint;
begin
  v_actor:=coalesce(auth.uid(),new.cashier_id);
  if old.status in ('completed','partially_refunded') and new.status in ('voided','refunded') then
    select * into v_order from public.orders where sale_id=new.id for update;
    if found and v_order.payment_status='paid' then
      update public.orders set payment_status='refunded' where id=v_order.id;
      select coalesce(sum(total_cents),0)::bigint into v_refunded from public.sale_returns where sale_id=new.id;
      insert into public.order_events(order_id,organization_id,branch_id,actor_id,event_type,from_status,to_status,details)
        values(v_order.id,v_order.organization_id,v_order.branch_id,v_actor,'order.refunded',v_order.status,v_order.status,
          jsonb_build_object('sale_id',new.id,'amount_cents',case when new.status='voided' then new.total_cents else v_refunded end));
      insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
        values(v_order.organization_id,v_order.branch_id,v_actor,'order.refunded','order',v_order.id,
          jsonb_build_object('sale_id',new.id,'amount_cents',case when new.status='voided' then new.total_cents else v_refunded end));
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.mark_order_refunded() from public,anon,authenticated;
notify pgrst, 'reload schema';
