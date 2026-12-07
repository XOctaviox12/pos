-- Catalogo compartido por negocio; precios por sucursal y cantidades de peso en milésimas.
create or replace function public.can_manage_catalog(p_organization_id uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.memberships m
    join public.permissions p on p.role = m.role and p.permission = 'catalog.manage'
    join public.organizations o on o.id = m.organization_id and o.status = 'active'
    where m.user_id = auth.uid() and m.organization_id = p_organization_id
  );
$$;

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  name text not null check (length(btrim(name)) between 1 and 80),
  color text not null default '#2f7d57',
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id)
);
create unique index categories_name_active_unique
  on public.categories (organization_id, lower(name)) where deleted_at is null;

create table public.products (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  category_id uuid,
  sku text,
  barcode text,
  name text not null check (length(btrim(name)) between 1 and 160),
  description text not null default '',
  unit text not null default 'piece' check (unit in ('piece','kg','g','liter','ml','meter','box')),
  quantity_precision smallint not null default 0 check (quantity_precision between 0 and 3),
  active boolean not null default true,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id),
  foreign key (category_id, organization_id) references public.categories(id, organization_id)
);
create unique index products_sku_active_unique
  on public.products (organization_id, lower(sku)) where sku is not null and deleted_at is null;
create unique index products_barcode_active_unique
  on public.products (organization_id, barcode) where barcode is not null and deleted_at is null;
create index products_org_name_idx on public.products (organization_id, lower(name));

create table public.branch_prices (
  product_id uuid not null,
  branch_id uuid not null,
  organization_id uuid not null,
  price_cents bigint not null check (price_cents >= 0),
  cost_cents bigint check (cost_cents is null or cost_cents >= 0),
  updated_at timestamptz not null default now(),
  primary key (product_id, branch_id),
  foreign key (product_id, organization_id) references public.products(id, organization_id),
  foreign key (branch_id, organization_id) references public.branches(id, organization_id)
);

create table public.taxes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  name text not null,
  rate_basis_points integer not null check (rate_basis_points between 0 and 10000),
  included_in_price boolean not null default false,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id)
);
create unique index taxes_name_active_unique
  on public.taxes (organization_id, lower(name)) where deleted_at is null;

create trigger categories_updated_at before update on public.categories
  for each row execute function public.set_updated_at();
create trigger products_updated_at before update on public.products
  for each row execute function public.set_updated_at();
create trigger taxes_updated_at before update on public.taxes
  for each row execute function public.set_updated_at();
create trigger branch_prices_updated_at before update on public.branch_prices
  for each row execute function public.set_updated_at();

alter table public.categories enable row level security;
alter table public.products enable row level security;
alter table public.branch_prices enable row level security;
alter table public.taxes enable row level security;

create policy categories_select on public.categories for select to authenticated
  using (public.has_org_access(organization_id));
create policy categories_insert on public.categories for insert to authenticated
  with check (public.can_manage_catalog(organization_id));
create policy categories_update on public.categories for update to authenticated
  using (public.can_manage_catalog(organization_id)) with check (public.can_manage_catalog(organization_id));

create policy products_select on public.products for select to authenticated
  using (public.has_org_access(organization_id));
create policy products_insert on public.products for insert to authenticated
  with check (public.can_manage_catalog(organization_id));
create policy products_update on public.products for update to authenticated
  using (public.can_manage_catalog(organization_id)) with check (public.can_manage_catalog(organization_id));

create policy branch_prices_select on public.branch_prices for select to authenticated
  using (public.has_branch_access(organization_id, branch_id));
create policy branch_prices_insert on public.branch_prices for insert to authenticated
  with check (public.has_branch_role(organization_id, branch_id, array['owner','admin','manager']));
create policy branch_prices_update on public.branch_prices for update to authenticated
  using (public.has_branch_role(organization_id, branch_id, array['owner','admin','manager']))
  with check (public.has_branch_role(organization_id, branch_id, array['owner','admin','manager']));

create policy taxes_select on public.taxes for select to authenticated
  using (public.has_org_access(organization_id));
create policy taxes_insert on public.taxes for insert to authenticated
  with check (public.can_manage_catalog(organization_id));
create policy taxes_update on public.taxes for update to authenticated
  using (public.can_manage_catalog(organization_id)) with check (public.can_manage_catalog(organization_id));

revoke all on public.categories, public.products, public.branch_prices, public.taxes from anon;
revoke delete on public.categories, public.products, public.taxes from authenticated;

create or replace function public.audit_catalog_change()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  v_row jsonb := to_jsonb(new);
  v_org uuid := (v_row ->> 'organization_id')::uuid;
  v_branch uuid;
  v_entity_id uuid;
  v_entity text := tg_table_name;
  v_action text := case when tg_op = 'INSERT' then 'created' else 'updated' end;
begin
  if tg_table_name = 'branch_prices' then
    v_branch := (v_row ->> 'branch_id')::uuid;
    v_entity_id := (v_row ->> 'product_id')::uuid;
    v_entity := 'product_price';
  else
    v_entity_id := (v_row ->> 'id')::uuid;
    if new.deleted_at is not null and (tg_op = 'INSERT' or old.deleted_at is null) then
      v_action := 'soft_deleted';
    end if;
  end if;

  insert into public.audit_log (organization_id, branch_id, user_id, action, entity, entity_id, details)
  values (
    v_org, v_branch, auth.uid(), v_action, v_entity, v_entity_id,
    jsonb_build_object('name', coalesce(v_row ->> 'name', ''), 'sku', coalesce(v_row ->> 'sku', ''), 'price_cents', v_row ->> 'price_cents')
  );
  return new;
end;
$$;
create trigger categories_audit after insert or update on public.categories
  for each row execute function public.audit_catalog_change();
create trigger products_audit after insert or update on public.products
  for each row execute function public.audit_catalog_change();
create trigger branch_prices_audit after insert or update on public.branch_prices
  for each row execute function public.audit_catalog_change();
create trigger taxes_audit after insert or update on public.taxes
  for each row execute function public.audit_catalog_change();

-- Version checks implement the catalog conflict rule: a newer server version wins.
create or replace function public.save_catalog_category(
  p_id uuid,
  p_organization_id uuid,
  p_name text,
  p_color text,
  p_base_updated_at timestamptz
)
returns boolean
language plpgsql security invoker set search_path = public
as $$
declare
  v_current timestamptz;
begin
  select c.updated_at into v_current from public.categories c
  where c.id = p_id and c.organization_id = p_organization_id for update;
  if found then
    if p_base_updated_at is distinct from v_current then return false; end if;
  elsif p_base_updated_at is not null then
    return false;
  end if;

  insert into public.categories (id, organization_id, name, color)
  values (p_id, p_organization_id, btrim(p_name), p_color)
  on conflict (id) do update set name = excluded.name, color = excluded.color, deleted_at = null;
  return true;
end;
$$;

create or replace function public.deactivate_catalog_category(
  p_id uuid,
  p_organization_id uuid,
  p_base_updated_at timestamptz
)
returns boolean
language plpgsql security invoker set search_path = public
as $$
declare
  v_current timestamptz;
begin
  select c.updated_at into v_current from public.categories c
  where c.id = p_id and c.organization_id = p_organization_id for update;
  if not found or v_current is distinct from p_base_updated_at then return false; end if;
  update public.categories set deleted_at = now()
  where id = p_id and organization_id = p_organization_id and deleted_at is null;
  return found;
end;
$$;

create or replace function public.save_catalog_product(
  p_id uuid,
  p_organization_id uuid,
  p_branch_id uuid,
  p_category_id uuid,
  p_sku text,
  p_barcode text,
  p_name text,
  p_description text,
  p_unit text,
  p_quantity_precision smallint,
  p_price_cents bigint,
  p_cost_cents bigint,
  p_base_updated_at timestamptz,
  p_base_price_updated_at timestamptz
)
returns boolean
language plpgsql security invoker set search_path = public
as $$
declare
  v_product_updated timestamptz;
  v_price_updated timestamptz;
begin
  select p.updated_at into v_product_updated from public.products p
  where p.id = p_id and p.organization_id = p_organization_id for update;
  if found then
    if p_base_updated_at is distinct from v_product_updated then return false; end if;
  elsif p_base_updated_at is not null then
    return false;
  end if;

  select bp.updated_at into v_price_updated from public.branch_prices bp
  where bp.product_id = p_id and bp.branch_id = p_branch_id and bp.organization_id = p_organization_id
  for update;
  if found then
    if p_base_price_updated_at is distinct from v_price_updated then return false; end if;
  elsif p_base_price_updated_at is not null then
    return false;
  end if;

  insert into public.products (
    id, organization_id, category_id, sku, barcode, name, description, unit, quantity_precision, active, deleted_at
  ) values (
    p_id, p_organization_id, p_category_id, nullif(btrim(p_sku), ''), nullif(btrim(p_barcode), ''),
    btrim(p_name), coalesce(p_description, ''), p_unit, p_quantity_precision, true, null
  )
  on conflict (id) do update set
    category_id = excluded.category_id,
    sku = excluded.sku,
    barcode = excluded.barcode,
    name = excluded.name,
    description = excluded.description,
    unit = excluded.unit,
    quantity_precision = excluded.quantity_precision,
    active = true,
    deleted_at = null;

  insert into public.branch_prices (product_id, branch_id, organization_id, price_cents, cost_cents)
  values (p_id, p_branch_id, p_organization_id, p_price_cents, p_cost_cents)
  on conflict (product_id, branch_id) do update set
    price_cents = excluded.price_cents,
    cost_cents = excluded.cost_cents;
  return true;
end;
$$;

create or replace function public.deactivate_catalog_product(
  p_id uuid,
  p_organization_id uuid,
  p_branch_id uuid,
  p_base_updated_at timestamptz,
  p_base_price_updated_at timestamptz
)
returns boolean
language plpgsql security invoker set search_path = public
as $$
declare
  v_current timestamptz;
  v_price_updated timestamptz;
begin
  select p.updated_at into v_current from public.products p
  where p.id = p_id and p.organization_id = p_organization_id for update;
  if not found or v_current is distinct from p_base_updated_at then return false; end if;
  select bp.updated_at into v_price_updated from public.branch_prices bp
  where bp.product_id = p_id and bp.branch_id = p_branch_id and bp.organization_id = p_organization_id
  for update;
  if found and p_base_price_updated_at is distinct from v_price_updated then return false; end if;
  if not found and p_base_price_updated_at is not null then return false; end if;
  update public.products set deleted_at = now(), active = false
  where id = p_id and organization_id = p_organization_id and deleted_at is null;
  return found;
end;
$$;

revoke all on function public.save_catalog_category(uuid, uuid, text, text, timestamptz) from public, anon;
revoke all on function public.deactivate_catalog_category(uuid, uuid, timestamptz) from public, anon;
revoke all on function public.save_catalog_product(uuid, uuid, uuid, uuid, text, text, text, text, text, smallint, bigint, bigint, timestamptz, timestamptz) from public, anon;
revoke all on function public.deactivate_catalog_product(uuid, uuid, uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.save_catalog_category(uuid, uuid, text, text, timestamptz) to authenticated;
grant execute on function public.deactivate_catalog_category(uuid, uuid, timestamptz) to authenticated;
grant execute on function public.save_catalog_product(uuid, uuid, uuid, uuid, text, text, text, text, text, smallint, bigint, bigint, timestamptz, timestamptz) to authenticated;
grant execute on function public.deactivate_catalog_product(uuid, uuid, uuid, timestamptz, timestamptz) to authenticated;
