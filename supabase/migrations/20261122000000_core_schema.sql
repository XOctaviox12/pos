-- Tablas base

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.branches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  name text not null,
  business_type text not null check (business_type in ('tienda','taqueria','panaderia')),
  modules text[] not null default '{}',
  timezone text not null default 'America/Mexico_City',
  settings jsonb not null default '{}',
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  organization_id uuid not null references public.organizations(id),
  branch_id uuid references public.branches(id), -- null = todas las sucursales
  role text not null check (role in ('owner','admin','manager','cashier','kitchen')),
  created_at timestamptz not null default now(),
  unique nulls not distinct (user_id, organization_id, branch_id)
);

create table public.devices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  branch_id uuid not null references public.branches(id),
  name text not null,
  platform text not null check (platform in ('electron','android','ios','web')),
  folio_series text not null,
  authorized boolean not null default false,
  last_seen_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (branch_id, folio_series)
);

create table public.audit_log (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  branch_id uuid references public.branches(id),
  user_id uuid references auth.users(id),
  action text not null,
  entity text not null,
  entity_id uuid,
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create index audit_log_org_created_idx
  on public.audit_log (organization_id, created_at desc);

create table public.permissions (
  role text not null check (role in ('owner','admin','manager','cashier','kitchen')),
  permission text not null,
  primary key (role, permission)
);

-- updated_at automatico

create function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger organizations_updated_at before update on public.organizations
  for each row execute function public.set_updated_at();
create trigger branches_updated_at before update on public.branches
  for each row execute function public.set_updated_at();
create trigger devices_updated_at before update on public.devices
  for each row execute function public.set_updated_at();

-- Funciones de acceso (security definer para no caer en recursion de RLS)

create function public.has_org_access(org uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.memberships m
    where m.user_id = auth.uid() and m.organization_id = org
  );
$$;

create function public.has_branch_access(org uuid, branch uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.memberships m
    where m.user_id = auth.uid()
      and m.organization_id = org
      and (m.branch_id is null or m.branch_id = branch)
  );
$$;

-- Rol en toda la organizacion (membresia sin sucursal)
create function public.has_org_role(org uuid, roles text[])
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.memberships m
    where m.user_id = auth.uid()
      and m.organization_id = org
      and m.branch_id is null
      and m.role = any (roles)
  );
$$;

-- Permisos base (se amplian con cada modulo)

insert into public.permissions (role, permission)
select r, p
from (values ('owner'), ('admin')) as roles(r),
     (values ('branches.manage'), ('users.manage'), ('audit.view'),
             ('catalog.manage'), ('sales.create'), ('sales.cancel'),
             ('discounts.apply'), ('cash.manage'), ('reports.view')) as perms(p);

insert into public.permissions (role, permission)
select 'manager', p
from (values ('catalog.manage'), ('sales.create'), ('sales.cancel'),
             ('discounts.apply'), ('cash.manage'), ('reports.view')) as perms(p);

insert into public.permissions (role, permission) values ('cashier', 'sales.create');

-- RLS

alter table public.organizations enable row level security;
alter table public.branches enable row level security;
alter table public.memberships enable row level security;
alter table public.devices enable row level security;
alter table public.audit_log enable row level security;
alter table public.permissions enable row level security;

create policy organizations_select on public.organizations for select
  using (public.has_org_access(id));
create policy organizations_update on public.organizations for update
  using (public.has_org_role(id, array['owner']))
  with check (public.has_org_role(id, array['owner']));

create policy branches_select on public.branches for select
  using (public.has_branch_access(organization_id, id));
create policy branches_insert on public.branches for insert
  with check (public.has_org_role(organization_id, array['owner','admin']));
create policy branches_update on public.branches for update
  using (public.has_org_role(organization_id, array['owner','admin']))
  with check (public.has_org_role(organization_id, array['owner','admin']));

create policy memberships_select on public.memberships for select
  using (user_id = auth.uid()
         or public.has_org_role(organization_id, array['owner','admin']));
create policy memberships_insert on public.memberships for insert
  with check (
    public.has_org_role(organization_id, array['owner','admin'])
    and (role <> 'owner' or public.has_org_role(organization_id, array['owner']))
  );
create policy memberships_update on public.memberships for update
  using (public.has_org_role(organization_id, array['owner','admin']))
  with check (
    public.has_org_role(organization_id, array['owner','admin'])
    and (role <> 'owner' or public.has_org_role(organization_id, array['owner']))
  );
create policy memberships_delete on public.memberships for delete
  using (public.has_org_role(organization_id, array['owner','admin']));

create policy devices_select on public.devices for select
  using (public.has_branch_access(organization_id, branch_id));
create policy devices_insert on public.devices for insert
  with check (public.has_org_role(organization_id, array['owner','admin']));
create policy devices_update on public.devices for update
  using (public.has_org_role(organization_id, array['owner','admin']))
  with check (public.has_org_role(organization_id, array['owner','admin']));

create policy audit_select on public.audit_log for select
  using (public.has_org_role(organization_id, array['owner','admin']));
create policy audit_insert on public.audit_log for insert
  with check (
    user_id = auth.uid()
    and (
      (branch_id is null and public.has_org_access(organization_id))
      or (branch_id is not null
          and public.has_branch_access(organization_id, branch_id))
    )
  );

create policy permissions_select on public.permissions for select
  to authenticated using (true);

-- Privilegios: anon no toca nada; el audit_log es append-only

revoke all on public.organizations, public.branches, public.memberships,
  public.devices, public.audit_log, public.permissions from anon;
revoke update, delete on public.audit_log from authenticated;

-- Alta de una organizacion: el usuario queda como owner

create function public.create_organization(p_name text)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_org uuid;
begin
  if auth.uid() is null then
    raise exception 'No autenticado';
  end if;

  insert into public.organizations (name) values (p_name) returning id into v_org;

  insert into public.memberships (user_id, organization_id, branch_id, role)
  values (auth.uid(), v_org, null, 'owner');

  insert into public.audit_log (organization_id, user_id, action, entity, entity_id)
  values (v_org, auth.uid(), 'create', 'organization', v_org);

  return v_org;
end;
$$;

revoke execute on function public.create_organization(text) from public, anon;
grant execute on function public.create_organization(text) to authenticated;
