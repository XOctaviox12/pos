insert into public.permissions(role,permission) values
  ('owner','orders.cancel'),('admin','orders.cancel'),('manager','orders.cancel'),('waiter','orders.cancel')
on conflict do nothing;

create table public.orders (
  id uuid primary key,
  organization_id uuid not null references public.organizations(id),
  branch_id uuid not null references public.branches(id),
  order_type text not null check(order_type in ('dine_in','takeout','delivery')),
  table_label text not null default '',
  customer_name text not null default '',
  notes text not null default '',
  status text not null default 'submitted' check(status in ('submitted','preparing','ready','served','cancelled','paid')),
  revision integer not null default 1 check(revision>0),
  request_payload jsonb not null,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  cancelled_by uuid references auth.users(id),
  cancelled_at timestamptz,
  cancel_reason text not null default '',
  checkout_sale_id uuid not null default gen_random_uuid() unique,
  sale_id uuid unique references public.sales(id),
  payment_status text not null default 'unpaid' check(payment_status in ('unpaid','paid','refunded')),
  paid_at timestamptz,
  unique(id,organization_id,branch_id),
  foreign key(branch_id,organization_id) references public.branches(id,organization_id),
  check(order_type<>'dine_in' or char_length(btrim(table_label)) between 1 and 40),
  check(order_type<>'delivery' or char_length(btrim(customer_name)) between 1 and 120)
);
create index orders_branch_status_created on public.orders(organization_id,branch_id,status,created_at desc);
create trigger orders_updated_at before update on public.orders for each row execute function public.set_updated_at();

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null,
  organization_id uuid not null,
  branch_id uuid not null,
  product_id uuid not null,
  product_name text not null,
  sku text not null default '',
  unit text not null,
  quantity_precision smallint not null check(quantity_precision between 0 and 3),
  quantity_milli bigint not null check(quantity_milli>0),
  unit_price_cents bigint not null check(unit_price_cents>=0),
  product_updated_at timestamptz not null,
  price_updated_at timestamptz not null,
  tax_id uuid,
  tax_updated_at timestamptz,
  tax_link_updated_at timestamptz,
  tax_rate_basis_points integer not null default 0 check(tax_rate_basis_points between 0 and 10000),
  tax_included_in_price boolean not null default false,
  note text not null default '',
  created_at timestamptz not null default now(),
  foreign key(order_id,organization_id,branch_id) references public.orders(id,organization_id,branch_id),
  foreign key(product_id,organization_id) references public.products(id,organization_id)
);
create index order_items_order on public.order_items(order_id,created_at);

create table public.order_events (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null,
  organization_id uuid not null,
  branch_id uuid not null,
  actor_id uuid not null references auth.users(id),
  event_type text not null,
  from_status text,
  to_status text not null,
  details jsonb not null default '{}',
  created_at timestamptz not null default now(),
  foreign key(order_id,organization_id,branch_id) references public.orders(id,organization_id,branch_id)
);
create index order_events_order_created on public.order_events(order_id,created_at desc);

alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.order_events enable row level security;
create policy orders_read on public.orders for select to authenticated using (
  public.has_branch_access(organization_id,branch_id) and exists(
    select 1 from public.memberships m join public.permissions p on p.role=m.role
      and p.permission in ('orders.take','kitchen.view')
    where m.user_id=auth.uid() and m.organization_id=orders.organization_id
      and (m.branch_id is null or m.branch_id=orders.branch_id)
  )
);
create policy order_items_read on public.order_items for select to authenticated using (
  exists(select 1 from public.orders o where o.id=order_items.order_id and o.organization_id=order_items.organization_id
    and o.branch_id=order_items.branch_id)
);
create policy order_events_read on public.order_events for select to authenticated using (
  exists(select 1 from public.orders o where o.id=order_events.order_id and o.organization_id=order_events.organization_id
    and o.branch_id=order_events.branch_id)
);
revoke all on public.orders,public.order_items,public.order_events from anon,authenticated;
grant select on public.orders,public.order_items,public.order_events to authenticated;

create or replace function public.create_order(
  p_order_id uuid,p_organization_id uuid,p_branch_id uuid,p_order_type text,
  p_table_label text,p_customer_name text,p_notes text,p_items jsonb
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_item jsonb;
  v_product record;
  v_order public.orders%rowtype;
  v_quantity bigint;
  v_step bigint;
  v_payload jsonb;
begin
  if auth.uid() is null or not exists(
    select 1 from public.memberships m join public.permissions p on p.role=m.role and p.permission='orders.take'
    join public.organizations o on o.id=m.organization_id and o.status='active'
    join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id and (m.branch_id is null or m.branch_id=p_branch_id)
  ) then raise exception 'No tienes permiso para tomar órdenes en esta sucursal' using errcode='42501'; end if;
  if p_order_type is null or p_order_type not in ('dine_in','takeout','delivery') or p_items is null
    or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 100
    or octet_length(p_items::text)>100000 then
    raise exception 'Tipo de orden o partidas inválidos';
  end if;
  if p_order_type='dine_in' and char_length(btrim(coalesce(p_table_label,''))) not between 1 and 40 then
    raise exception 'Indica la mesa o identificador del pedido';
  end if;
  if p_order_type='delivery' and char_length(btrim(coalesce(p_customer_name,''))) not between 1 and 120 then
    raise exception 'Indica el nombre del cliente de entrega';
  end if;
  v_payload:=jsonb_build_object('order_type',p_order_type,'table_label',btrim(coalesce(p_table_label,'')),
    'customer_name',btrim(coalesce(p_customer_name,'')),'notes',left(btrim(coalesce(p_notes,'')),500),'items',p_items);
  select * into v_order from public.orders where id=p_order_id for update;
  if found then
    if v_order.organization_id<>p_organization_id or v_order.branch_id<>p_branch_id
      or v_order.created_by<>auth.uid() or v_order.request_payload is distinct from v_payload then
      raise exception 'La clave de orden ya fue usada con otros datos';
    end if;
    return jsonb_build_object('order_id',v_order.id,'status',v_order.status,'replayed',true);
  end if;
  for v_item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item)<>'object' or char_length(coalesce(v_item->>'note',''))>300 then
      raise exception 'Partida inválida o nota demasiado larga';
    end if;
    v_quantity:=(v_item->>'quantity_milli')::bigint;
    if v_quantity<=0 or v_quantity>1000000000 then raise exception 'Cantidad inválida en la comanda'; end if;
    perform 1 from public.product_taxes pt join public.taxes t
      on t.id=pt.tax_id and t.organization_id=pt.organization_id
      where pt.organization_id=p_organization_id and pt.product_id=(v_item->>'product_id')::uuid
        and t.deleted_at is null for share of pt,t;
    select p.id,p.name,coalesce(p.sku,'') as sku,p.unit,p.quantity_precision,p.updated_at,bp.price_cents,bp.updated_at as price_updated_at,
      tax.tax_id,tax.tax_updated_at,tax.tax_link_updated_at,tax.rate_basis_points,tax.included_in_price
      into v_product from public.products p join public.branch_prices bp
        on bp.product_id=p.id and bp.organization_id=p.organization_id
      left join lateral (
        select pt.tax_id,t.updated_at as tax_updated_at,pt.updated_at as tax_link_updated_at,
          t.rate_basis_points,t.included_in_price
        from public.product_taxes pt join public.taxes t on t.id=pt.tax_id and t.organization_id=pt.organization_id
        where pt.organization_id=p.organization_id and pt.product_id=p.id and t.deleted_at is null
      ) tax on true
      where p.id=(v_item->>'product_id')::uuid and p.organization_id=p_organization_id and p.active
        and p.deleted_at is null and bp.branch_id=p_branch_id for share of p,bp;
    if not found then raise exception 'Producto no disponible en esta sucursal'; end if;
    v_step:=power(10,3-v_product.quantity_precision)::bigint;
    if mod(v_quantity,v_step)<>0 then raise exception 'Cantidad excede la precisión configurada'; end if;
    if (v_item->>'product_updated_at')::timestamptz is distinct from v_product.updated_at
      or (v_item->>'price_updated_at')::timestamptz is distinct from v_product.price_updated_at then
      raise exception 'El producto o precio cambió; actualiza el catálogo y revisa la comanda';
    end if;
    if nullif(v_item->>'tax_id','')::uuid is distinct from v_product.tax_id
      or nullif(v_item->>'tax_updated_at','')::timestamptz is distinct from v_product.tax_updated_at
      or nullif(v_item->>'tax_link_updated_at','')::timestamptz is distinct from v_product.tax_link_updated_at then
      raise exception 'El impuesto del producto cambió; actualiza el catálogo y revisa la comanda';
    end if;
  end loop;
  insert into public.orders(id,organization_id,branch_id,order_type,table_label,customer_name,notes,status,request_payload,created_by)
    values(p_order_id,p_organization_id,p_branch_id,p_order_type,left(btrim(coalesce(p_table_label,'')),40),
      left(btrim(coalesce(p_customer_name,'')),120),left(btrim(coalesce(p_notes,'')),500),'submitted',v_payload,auth.uid());
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_quantity:=(v_item->>'quantity_milli')::bigint;
    select p.id,p.name,coalesce(p.sku,'') as sku,p.unit,p.quantity_precision,bp.price_cents,p.updated_at as product_updated_at,
      bp.updated_at as price_updated_at,case when t.id is null then null else pt.tax_id end as tax_id,
      t.updated_at as tax_updated_at,case when t.id is null then null else pt.updated_at end as tax_link_updated_at,
      coalesce(t.rate_basis_points,0) as tax_rate_basis_points,coalesce(t.included_in_price,false) as tax_included_in_price into v_product
      from public.products p join public.branch_prices bp on bp.product_id=p.id and bp.organization_id=p.organization_id
      left join public.product_taxes pt on pt.product_id=p.id and pt.organization_id=p.organization_id
      left join public.taxes t on t.id=pt.tax_id and t.organization_id=pt.organization_id and t.deleted_at is null
      where p.id=(v_item->>'product_id')::uuid and p.organization_id=p_organization_id and bp.branch_id=p_branch_id;
    insert into public.order_items(order_id,organization_id,branch_id,product_id,product_name,sku,unit,quantity_precision,quantity_milli,unit_price_cents,
      product_updated_at,price_updated_at,tax_id,tax_updated_at,tax_link_updated_at,tax_rate_basis_points,tax_included_in_price,note)
      values(p_order_id,p_organization_id,p_branch_id,v_product.id,v_product.name,v_product.sku,v_product.unit,v_product.quantity_precision,
        v_quantity,v_product.price_cents,v_product.product_updated_at,v_product.price_updated_at,v_product.tax_id,
        v_product.tax_updated_at,v_product.tax_link_updated_at,v_product.tax_rate_basis_points,v_product.tax_included_in_price,
        left(btrim(coalesce(v_item->>'note','')),300));
  end loop;
  insert into public.order_events(order_id,organization_id,branch_id,actor_id,event_type,to_status,details)
    values(p_order_id,p_organization_id,p_branch_id,auth.uid(),'order.submitted','submitted',
      jsonb_build_object('order_type',p_order_type,'item_count',jsonb_array_length(p_items)));
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'order.submitted','order',p_order_id,
      jsonb_build_object('order_type',p_order_type,'table_label',left(btrim(coalesce(p_table_label,'')),40)));
  return jsonb_build_object('order_id',p_order_id,'status','submitted','replayed',false);
end;
$$;

create or replace function public.change_order_status(
  p_order_id uuid,p_organization_id uuid,p_branch_id uuid,p_status text,p_reason text default ''
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_order public.orders%rowtype;
  v_can_cancel_all boolean;
  v_can_cancel_own boolean;
  v_event text;
  v_reason text:=btrim(coalesce(p_reason,''));
begin
  if auth.uid() is null then raise exception 'Inicia sesión para actualizar la orden' using errcode='42501'; end if;
  select * into v_order from public.orders where id=p_order_id and organization_id=p_organization_id
    and branch_id=p_branch_id for update;
  if not found then raise exception 'Orden no encontrada en esta sucursal'; end if;
  if v_order.status=p_status then return jsonb_build_object('order_id',p_order_id,'status',p_status,'replayed',true); end if;
  if p_status='cancelled' then
    if v_order.payment_status='paid' then
      raise exception 'La comanda ya está cobrada; registra la cancelación desde el historial de ventas';
    end if;
    select exists(select 1 from public.memberships m join public.permissions p on p.role=m.role and p.permission='orders.cancel'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
      where m.user_id=auth.uid() and m.organization_id=p_organization_id and m.role in ('owner','admin','manager')
        and (m.branch_id is null or m.branch_id=p_branch_id)) into v_can_cancel_all;
    select exists(select 1 from public.memberships m join public.permissions p on p.role=m.role and p.permission='orders.cancel'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
      where m.user_id=auth.uid() and m.organization_id=p_organization_id and m.role='waiter'
        and (m.branch_id is null or m.branch_id=p_branch_id)) and v_order.created_by=auth.uid()
      and v_order.status='submitted' into v_can_cancel_own;
    if not (v_can_cancel_all or v_can_cancel_own) or v_order.status not in ('submitted','preparing','ready')
      or char_length(v_reason) not between 3 and 500 then
      raise exception 'No tienes permiso para cancelar esta orden o el motivo no es válido' using errcode='42501';
    end if;
    update public.orders set status='cancelled',cancelled_by=auth.uid(),cancelled_at=now(),
      cancel_reason=left(v_reason,500) where id=p_order_id;
    v_event:='order.cancelled';
  else
    if not exists(select 1 from public.memberships m join public.permissions p on p.role=m.role and p.permission='kitchen.view'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
      where m.user_id=auth.uid() and m.organization_id=p_organization_id
        and (m.branch_id is null or m.branch_id=p_branch_id)) then
      raise exception 'No tienes permiso para actualizar la cola de cocina' using errcode='42501';
    end if;
    if not ((v_order.status='submitted' and p_status='preparing') or
      (v_order.status='preparing' and p_status='ready') or (v_order.status='ready' and p_status='served')) then
      raise exception 'Transición de estado no permitida';
    end if;
    update public.orders set status=p_status where id=p_order_id;
    v_event:='order.'||p_status;
  end if;
  insert into public.order_events(order_id,organization_id,branch_id,actor_id,event_type,from_status,to_status,details)
    values(p_order_id,p_organization_id,p_branch_id,auth.uid(),v_event,v_order.status,p_status,
      case when p_status='cancelled' then jsonb_build_object('reason',left(v_reason,500)) else '{}'::jsonb end);
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),v_event,'order',p_order_id,
      jsonb_build_object('from_status',v_order.status,'to_status',p_status,'reason',case when p_status='cancelled' then v_reason else null end));
  return jsonb_build_object('order_id',p_order_id,'status',p_status,'replayed',false);
end;
$$;

create or replace function public.edit_order(
  p_order_id uuid,p_organization_id uuid,p_branch_id uuid,p_expected_revision integer,
  p_order_type text,p_table_label text,p_customer_name text,p_notes text,p_items jsonb,p_reason text
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_order public.orders%rowtype;
  v_item jsonb;
  v_product record;
  v_quantity bigint;
  v_step bigint;
  v_before jsonb;
  v_after jsonb;
  v_updated_payload jsonb;
  v_reason text:=btrim(coalesce(p_reason,''));
begin
  if auth.uid() is null then raise exception 'Inicia sesión para editar la comanda' using errcode='42501'; end if;
  select * into v_order from public.orders where id=p_order_id and organization_id=p_organization_id
    and branch_id=p_branch_id for update;
  if not found then raise exception 'Comanda no encontrada en esta sucursal'; end if;
  if not exists(
    select 1 from public.memberships m join public.permissions p on p.role=m.role and p.permission='orders.take'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id
      and (m.branch_id is null or m.branch_id=p_branch_id)
      and (m.user_id=v_order.created_by or m.role in ('owner','admin','manager'))
  ) then raise exception 'No tienes permiso para editar esta comanda' using errcode='42501'; end if;
  if v_order.revision<>p_expected_revision then raise exception 'La comanda cambió en otro dispositivo; actualízala antes de editar'; end if;
  if v_order.status<>'submitted' or v_order.payment_status<>'unpaid' then
    raise exception 'Solo se editan comandas nuevas que no estén cobradas';
  end if;
  if char_length(v_reason) not between 3 and 500 then raise exception 'Indica el motivo del cambio (3 a 500 caracteres)'; end if;
  if p_order_type is null or p_order_type not in ('dine_in','takeout','delivery') or p_items is null
    or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 100
    or octet_length(p_items::text)>100000 then
    raise exception 'Tipo de orden o partidas inválidos';
  end if;
  if p_order_type='dine_in' and char_length(btrim(coalesce(p_table_label,''))) not between 1 and 40 then
    raise exception 'Indica la mesa o identificador del pedido';
  end if;
  if p_order_type='delivery' and char_length(btrim(coalesce(p_customer_name,''))) not between 1 and 120 then
    raise exception 'Indica el nombre del cliente de entrega';
  end if;

  select jsonb_build_object('order_type',v_order.order_type,'table_label',v_order.table_label,
    'customer_name',v_order.customer_name,'notes',v_order.notes,'items',coalesce(jsonb_agg(jsonb_build_object(
      'product_id',oi.product_id,'product_name',oi.product_name,'sku',oi.sku,'unit',oi.unit,
      'quantity_precision',oi.quantity_precision,'quantity_milli',oi.quantity_milli,
      'unit_price_cents',oi.unit_price_cents,'product_updated_at',oi.product_updated_at,
      'price_updated_at',oi.price_updated_at,'note',oi.note,'tax_id',oi.tax_id,
      'tax_updated_at',oi.tax_updated_at,'tax_link_updated_at',oi.tax_link_updated_at,
      'tax_rate_basis_points',oi.tax_rate_basis_points,'tax_included_in_price',oi.tax_included_in_price
    ) order by oi.created_at,oi.id),'[]'::jsonb)) into v_before
    from public.order_items oi where oi.order_id=v_order.id;

  for v_item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item)<>'object' or char_length(coalesce(v_item->>'note',''))>300 then
      raise exception 'Partida inválida o nota demasiado larga';
    end if;
    v_quantity:=(v_item->>'quantity_milli')::bigint;
    if v_quantity<=0 or v_quantity>1000000000 then raise exception 'Cantidad inválida en la comanda'; end if;
    perform 1 from public.product_taxes pt join public.taxes t on t.id=pt.tax_id and t.organization_id=pt.organization_id
      where pt.organization_id=p_organization_id and pt.product_id=(v_item->>'product_id')::uuid
        and t.deleted_at is null for share of pt,t;
    select p.id,p.name,coalesce(p.sku,'') as sku,p.unit,p.quantity_precision,p.updated_at,
      bp.price_cents,bp.updated_at as price_updated_at,tax.tax_id,tax.tax_updated_at,tax.tax_link_updated_at
      into v_product from public.products p join public.branch_prices bp
        on bp.product_id=p.id and bp.organization_id=p.organization_id
      left join lateral (
        select pt.tax_id,t.updated_at as tax_updated_at,pt.updated_at as tax_link_updated_at
        from public.product_taxes pt join public.taxes t on t.id=pt.tax_id and t.organization_id=pt.organization_id
        where pt.organization_id=p.organization_id and pt.product_id=p.id and t.deleted_at is null
      ) tax on true
      where p.id=(v_item->>'product_id')::uuid and p.organization_id=p_organization_id
        and p.active and p.deleted_at is null and bp.branch_id=p_branch_id for share of p,bp;
    if not found then raise exception 'Producto no disponible en esta sucursal'; end if;
    v_step:=power(10,3-v_product.quantity_precision)::bigint;
    if mod(v_quantity,v_step)<>0 then raise exception 'Cantidad excede la precisión configurada'; end if;
    if (v_item->>'product_updated_at')::timestamptz is distinct from v_product.updated_at
      or (v_item->>'price_updated_at')::timestamptz is distinct from v_product.price_updated_at
      or nullif(v_item->>'tax_id','')::uuid is distinct from v_product.tax_id
      or nullif(v_item->>'tax_updated_at','')::timestamptz is distinct from v_product.tax_updated_at
      or nullif(v_item->>'tax_link_updated_at','')::timestamptz is distinct from v_product.tax_link_updated_at then
      raise exception 'El producto, precio o impuesto cambió; actualiza el catálogo antes de guardar';
    end if;
  end loop;

  delete from public.order_items where order_id=v_order.id and organization_id=p_organization_id and branch_id=p_branch_id;
  v_updated_payload:=jsonb_build_object(
    'order_type',p_order_type,
    'table_label',left(btrim(coalesce(p_table_label,'')),40),
    'customer_name',left(btrim(coalesce(p_customer_name,'')),120),
    'notes',left(btrim(coalesce(p_notes,'')),500),
    'items',p_items
  );
  update public.orders set order_type=p_order_type,table_label=left(btrim(coalesce(p_table_label,'')),40),
    customer_name=left(btrim(coalesce(p_customer_name,'')),120),notes=left(btrim(coalesce(p_notes,'')),500),
    revision=revision+1,request_payload=v_updated_payload
    where id=v_order.id;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_quantity:=(v_item->>'quantity_milli')::bigint;
    select p.id,p.name,coalesce(p.sku,'') as sku,p.unit,p.quantity_precision,bp.price_cents,p.updated_at as product_updated_at,
      bp.updated_at as price_updated_at,case when t.id is null then null else pt.tax_id end as tax_id,
      t.updated_at as tax_updated_at,case when t.id is null then null else pt.updated_at end as tax_link_updated_at,
      coalesce(t.rate_basis_points,0) as tax_rate_basis_points,coalesce(t.included_in_price,false) as tax_included_in_price into v_product
      from public.products p join public.branch_prices bp on bp.product_id=p.id and bp.organization_id=p.organization_id
      left join public.product_taxes pt on pt.product_id=p.id and pt.organization_id=p.organization_id
      left join public.taxes t on t.id=pt.tax_id and t.organization_id=pt.organization_id and t.deleted_at is null
      where p.id=(v_item->>'product_id')::uuid and p.organization_id=p_organization_id and bp.branch_id=p_branch_id;
    insert into public.order_items(order_id,organization_id,branch_id,product_id,product_name,sku,unit,quantity_precision,quantity_milli,
      unit_price_cents,product_updated_at,price_updated_at,tax_id,tax_updated_at,tax_link_updated_at,
      tax_rate_basis_points,tax_included_in_price,note)
      values(v_order.id,p_organization_id,p_branch_id,v_product.id,v_product.name,v_product.sku,v_product.unit,v_product.quantity_precision,
        v_quantity,v_product.price_cents,v_product.product_updated_at,v_product.price_updated_at,v_product.tax_id,
        v_product.tax_updated_at,v_product.tax_link_updated_at,v_product.tax_rate_basis_points,v_product.tax_included_in_price,
        left(btrim(coalesce(v_item->>'note','')),300));
  end loop;

  select jsonb_build_object('order_type',p_order_type,'table_label',left(btrim(coalesce(p_table_label,'')),40),
    'customer_name',left(btrim(coalesce(p_customer_name,'')),120),'notes',left(btrim(coalesce(p_notes,'')),500),
    'items',coalesce(jsonb_agg(jsonb_build_object('product_id',oi.product_id,'product_name',oi.product_name,
      'sku',oi.sku,'unit',oi.unit,'quantity_precision',oi.quantity_precision,'quantity_milli',oi.quantity_milli,
      'unit_price_cents',oi.unit_price_cents,'product_updated_at',oi.product_updated_at,
      'price_updated_at',oi.price_updated_at,'note',oi.note,
      'tax_id',oi.tax_id,'tax_updated_at',oi.tax_updated_at,'tax_link_updated_at',oi.tax_link_updated_at,
      'tax_rate_basis_points',oi.tax_rate_basis_points,
      'tax_included_in_price',oi.tax_included_in_price) order by oi.created_at,oi.id),'[]'::jsonb)) into v_after
    from public.order_items oi where oi.order_id=v_order.id;
  insert into public.order_events(order_id,organization_id,branch_id,actor_id,event_type,from_status,to_status,details)
    values(v_order.id,p_organization_id,p_branch_id,auth.uid(),'order.edited',v_order.status,v_order.status,
      jsonb_build_object('reason',v_reason,'revision',v_order.revision+1,'before',v_before,'after',v_after));
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'order.edited','order',v_order.id,
      jsonb_build_object('reason',v_reason,'revision',v_order.revision+1,'before',v_before,'after',v_after));
  return jsonb_build_object('order_id',v_order.id,'revision',v_order.revision+1,'status',v_order.status,'replayed',false);
end;
$$;

revoke all on function public.create_order(uuid,uuid,uuid,text,text,text,text,jsonb) from public,anon;
revoke all on function public.change_order_status(uuid,uuid,uuid,text,text) from public,anon;
revoke all on function public.edit_order(uuid,uuid,uuid,integer,text,text,text,text,jsonb,text) from public,anon;
grant execute on function public.create_order(uuid,uuid,uuid,text,text,text,text,jsonb) to authenticated;
grant execute on function public.change_order_status(uuid,uuid,uuid,text,text) to authenticated;
grant execute on function public.edit_order(uuid,uuid,uuid,integer,text,text,text,text,jsonb,text) to authenticated;
