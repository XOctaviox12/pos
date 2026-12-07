-- Primer corte de venta: totales calculados en servidor, snapshots y un pago.
create table public.sales (
  id uuid primary key,
  organization_id uuid not null references public.organizations(id),
  branch_id uuid not null references public.branches(id),
  cashier_id uuid not null references auth.users(id),
  status text not null default 'completed' check (status in ('completed','voided')),
  subtotal_cents bigint not null check (subtotal_cents >= 0),
  tax_cents bigint not null default 0 check (tax_cents >= 0),
  total_cents bigint not null check (total_cents >= 0),
  created_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (branch_id, organization_id) references public.branches(id, organization_id)
);
create index sales_branch_created_idx on public.sales(organization_id, branch_id, created_at desc);

create table public.sale_items (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null,
  organization_id uuid not null,
  product_id uuid not null,
  product_name text not null,
  sku text not null default '',
  unit text not null,
  quantity_milli bigint not null check (quantity_milli > 0),
  unit_price_cents bigint not null check (unit_price_cents >= 0),
  total_cents bigint not null check (total_cents >= 0),
  foreign key (sale_id, organization_id) references public.sales(id, organization_id),
  foreign key (product_id, organization_id) references public.products(id, organization_id)
);
create index sale_items_sale_idx on public.sale_items(sale_id);

create table public.sale_payments (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null,
  organization_id uuid not null,
  method text not null check (method in ('cash','card','transfer')),
  amount_cents bigint not null check (amount_cents >= 0),
  received_cents bigint not null check (received_cents >= amount_cents),
  change_cents bigint not null check (change_cents = received_cents - amount_cents),
  created_at timestamptz not null default now(),
  foreign key (sale_id, organization_id) references public.sales(id, organization_id)
);
create unique index sale_payments_one_payment on public.sale_payments(sale_id);

alter table public.sales enable row level security;
alter table public.sale_items enable row level security;
alter table public.sale_payments enable row level security;
create policy sales_select on public.sales for select to authenticated
  using (public.has_branch_access(organization_id, branch_id));
create policy sale_items_select on public.sale_items for select to authenticated
  using (exists (select 1 from public.sales s where s.id = sale_id and public.has_branch_access(s.organization_id, s.branch_id)));
create policy sale_payments_select on public.sale_payments for select to authenticated
  using (exists (select 1 from public.sales s where s.id = sale_id and public.has_branch_access(s.organization_id, s.branch_id)));
revoke all on public.sales, public.sale_items, public.sale_payments from anon, authenticated;
grant select on public.sales, public.sale_items, public.sale_payments to authenticated;

create or replace function public.complete_sale(
  p_sale_id uuid,
  p_organization_id uuid,
  p_branch_id uuid,
  p_items jsonb,
  p_payment_method text,
  p_received_cents bigint
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_total bigint := 0;
  v_received bigint;
  v_change bigint;
  v_item jsonb;
  v_product record;
  v_quantity bigint;
  v_line_total bigint;
  v_exact_total numeric;
  v_quantity_step bigint;
  v_item_count integer := 0;
begin
  if auth.uid() is null or not exists (
    select 1 from public.memberships m
    join public.permissions p on p.role = m.role and p.permission = 'sales.create'
    join public.organizations o on o.id = m.organization_id and o.status = 'active'
    join public.branches b on b.id = p_branch_id and b.organization_id = p_organization_id and b.deleted_at is null
    where m.user_id = auth.uid() and m.organization_id = p_organization_id
      and (m.branch_id is null or m.branch_id = p_branch_id)
  ) then raise exception 'No tienes permiso para vender en esta sucursal' using errcode = '42501'; end if;
  if p_payment_method is null or p_payment_method not in ('cash','card','transfer') then raise exception 'Método de pago inválido'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 200 then
    raise exception 'La venta debe incluir de 1 a 200 productos';
  end if;

  -- Un reintento con el mismo UUID no duplica venta ni pago.
  if exists (select 1 from public.sales where id = p_sale_id) then
    if not exists (select 1 from public.sales where id=p_sale_id and organization_id=p_organization_id and branch_id=p_branch_id and cashier_id=auth.uid()) then
      raise exception 'Identificador de venta ya utilizado';
    end if;
    return (select jsonb_build_object('sale_id',s.id,'total_cents',s.total_cents,'change_cents',coalesce((select sp.change_cents from public.sale_payments sp where sp.sale_id=s.id),0),'replayed',true)
      from public.sales s where s.id=p_sale_id);
  end if;

  for v_item in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(v_item) <> 'object' then raise exception 'Artículo inválido'; end if;
    v_quantity := (v_item->>'quantity_milli')::bigint;
    if v_quantity <= 0 or v_quantity > 1000000000 then raise exception 'Cantidad inválida'; end if;
    select p.id, p.name, coalesce(p.sku,'') as sku, p.unit, p.quantity_precision, bp.price_cents
      into v_product
      from public.products p join public.branch_prices bp on bp.product_id=p.id and bp.organization_id=p.organization_id
      where p.id=(v_item->>'product_id')::uuid and p.organization_id=p_organization_id
        and p.active and p.deleted_at is null and bp.branch_id=p_branch_id
      for share of p, bp;
    if not found then raise exception 'Producto no disponible en esta sucursal'; end if;
    v_quantity_step := power(10, 3 - v_product.quantity_precision)::bigint;
    if mod(v_quantity, v_quantity_step) <> 0 then raise exception 'Cantidad excede la precisión permitida'; end if;
    v_exact_total := floor((v_quantity::numeric * v_product.price_cents + 500) / 1000);
    if v_exact_total > 9000000000000000 then raise exception 'Importe de partida fuera de rango'; end if;
    v_line_total := v_exact_total::bigint;
    v_total := v_total + v_line_total;
    v_item_count := v_item_count + 1;
    if v_total > 9000000000000000 then raise exception 'Total fuera de rango'; end if;
  end loop;

  v_received := case when p_payment_method='cash' then p_received_cents else v_total end;
  if v_received is null or v_received < v_total then raise exception 'El pago recibido no cubre el total'; end if;
  v_change := v_received - v_total;
  if p_payment_method <> 'cash' and v_change <> 0 then raise exception 'El cambio solo aplica a efectivo'; end if;

  insert into public.sales(id,organization_id,branch_id,cashier_id,subtotal_cents,tax_cents,total_cents)
    values (p_sale_id,p_organization_id,p_branch_id,auth.uid(),v_total,0,v_total);
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_quantity := (v_item->>'quantity_milli')::bigint;
    select p.id,p.name,coalesce(p.sku,'') as sku,p.unit,p.quantity_precision,bp.price_cents into v_product
      from public.products p join public.branch_prices bp on bp.product_id=p.id and bp.organization_id=p.organization_id
      where p.id=(v_item->>'product_id')::uuid and p.organization_id=p_organization_id and p.active and p.deleted_at is null and bp.branch_id=p_branch_id;
    v_exact_total := floor((v_quantity::numeric * v_product.price_cents + 500) / 1000);
    v_line_total := v_exact_total::bigint;
    insert into public.sale_items(sale_id,organization_id,product_id,product_name,sku,unit,quantity_milli,unit_price_cents,total_cents)
      values(p_sale_id,p_organization_id,v_product.id,v_product.name,v_product.sku,v_product.unit,v_quantity,v_product.price_cents,v_line_total);
  end loop;
  insert into public.sale_payments(sale_id,organization_id,method,amount_cents,received_cents,change_cents)
    values(p_sale_id,p_organization_id,p_payment_method,v_total,v_received,v_change);
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'sale.completed','sale',p_sale_id,jsonb_build_object('total_cents',v_total,'item_count',v_item_count,'payment_method',p_payment_method));
  return jsonb_build_object('sale_id',p_sale_id,'total_cents',v_total,'change_cents',v_change,'replayed',false);
end;
$$;
revoke all on function public.complete_sale(uuid,uuid,uuid,jsonb,text,bigint) from public, anon;
grant execute on function public.complete_sale(uuid,uuid,uuid,jsonb,text,bigint) to authenticated;
