-- 1) El encargado ve costos y margenes
insert into public.permissions (role, permission)
values ('manager', 'costs.view')
on conflict do nothing;

-- 2) Giros como catalogo
create table public.business_types (
  key text primary key,
  name text not null,
  default_modules text[] not null default '{}'
);

alter table public.business_types enable row level security;
revoke all on public.business_types from anon;
revoke insert, update, delete on public.business_types from authenticated;
create policy business_types_select on public.business_types
  for select to authenticated using (true);

insert into public.business_types (key, name, default_modules) values
  ('tienda',     'Tienda',     '{tienda}'),
  ('taqueria',   'Taquería',   '{taqueria}'),
  ('panaderia',  'Panadería',  '{panaderia}'),
  ('pasteleria', 'Pastelería', '{panaderia}'),
  ('ferreteria', 'Ferretería', '{tienda}');

alter table public.branches
  drop constraint if exists branches_business_type_check;
alter table public.branches
  add constraint branches_business_type_fk
  foreign key (business_type) references public.business_types (key);

-- 3) Administrador de plataforma
create table public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.platform_admins enable row level security;
revoke all on public.platform_admins from anon, authenticated;

create function public.is_platform_admin()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.platform_admins p where p.user_id = auth.uid()
  );
$$;

-- 4) Estado del negocio
alter table public.organizations
  add column status text not null default 'active'
  check (status in ('active', 'suspended'));

-- Miembro de la organizacion aunque este suspendida (para mostrar el aviso)
create function public.is_org_member(org uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.memberships m
    where m.user_id = auth.uid() and m.organization_id = org
  );
$$;

-- Las funciones de acceso ahora exigen que el negocio este activo
create or replace function public.has_org_access(org uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1
    from public.memberships m
    join public.organizations o on o.id = m.organization_id
    where m.user_id = auth.uid()
      and m.organization_id = org
      and o.status = 'active'
  );
$$;

create or replace function public.has_branch_access(org uuid, branch uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1
    from public.memberships m
    join public.organizations o on o.id = m.organization_id
    where m.user_id = auth.uid()
      and m.organization_id = org
      and o.status = 'active'
      and (m.branch_id is null or m.branch_id = branch)
  );
$$;

create or replace function public.has_org_role(org uuid, roles text[])
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1
    from public.memberships m
    join public.organizations o on o.id = m.organization_id
    where m.user_id = auth.uid()
      and m.organization_id = org
      and o.status = 'active'
      and m.branch_id is null
      and m.role = any (roles)
  );
$$;

create or replace function public.has_branch_role(org uuid, branch uuid, roles text[])
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1
    from public.memberships m
    join public.organizations o on o.id = m.organization_id
    where m.user_id = auth.uid()
      and m.organization_id = org
      and o.status = 'active'
      and m.role = any (roles)
      and (m.branch_id is null or m.branch_id = branch)
  );
$$;

drop policy if exists organizations_select on public.organizations;
create policy organizations_select on public.organizations for select
  using (public.is_org_member(id) or public.is_platform_admin());

-- Funciones de plataforma
create function public.platform_create_organization(p_name text, p_owner_email text)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_owner uuid;
  v_org uuid;
begin
  if not public.is_platform_admin() then
    raise exception 'Sin permiso' using errcode = '42501';
  end if;

  select u.id into v_owner
  from auth.users u
  where lower(u.email) = lower(p_owner_email);

  if v_owner is null then
    raise exception 'No existe un usuario con ese correo';
  end if;

  insert into public.organizations (name) values (p_name) returning id into v_org;

  insert into public.memberships (user_id, organization_id, branch_id, role)
  values (v_owner, v_org, null, 'owner');

  insert into public.audit_log
    (organization_id, user_id, action, entity, entity_id, details)
  values
    (v_org, auth.uid(), 'platform_create_organization', 'organization', v_org,
     jsonb_build_object('owner_id', v_owner));

  return v_org;
end;
$$;

create function public.platform_set_org_status(p_org uuid, p_status text)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Sin permiso' using errcode = '42501';
  end if;
  if p_status not in ('active', 'suspended') then
    raise exception 'Estado invalido';
  end if;

  update public.organizations set status = p_status where id = p_org;
  if not found then
    raise exception 'La organizacion no existe';
  end if;

  insert into public.audit_log
    (organization_id, user_id, action, entity, entity_id, details)
  values
    (p_org, auth.uid(), 'platform_set_status', 'organization', p_org,
     jsonb_build_object('status', p_status));
end;
$$;

create function public.platform_list_organizations()
returns table (
  id uuid,
  name text,
  status text,
  created_at timestamptz,
  branches bigint,
  members bigint
)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Sin permiso' using errcode = '42501';
  end if;

  return query
  select
    o.id,
    o.name,
    o.status,
    o.created_at,
    (select count(*) from public.branches b
      where b.organization_id = o.id and b.deleted_at is null),
    (select count(distinct m.user_id) from public.memberships m
      where m.organization_id = o.id)
  from public.organizations o
  order by o.created_at desc;
end;
$$;

revoke execute on function public.platform_create_organization(text, text) from public, anon;
revoke execute on function public.platform_set_org_status(uuid, text) from public, anon;
revoke execute on function public.platform_list_organizations() from public, anon;
grant execute on function public.platform_create_organization(text, text) to authenticated;
grant execute on function public.platform_set_org_status(uuid, text) to authenticated;
grant execute on function public.platform_list_organizations() to authenticated;
