create table public.user_pins (
  user_id uuid not null references auth.users(id) on delete cascade,
  organization_id uuid not null references public.organizations(id),
  pin_hash text not null,
  salt text not null,
  iterations integer not null check (iterations >= 100000),
  algorithm text not null default 'pbkdf2-sha256',
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id),
  primary key (user_id, organization_id)
);

-- Sin politicas y sin privilegios: solo se toca por las funciones de abajo
alter table public.user_pins enable row level security;
revoke all on public.user_pins from anon, authenticated;

create function public.set_user_pin(
  p_user uuid,
  p_org uuid,
  p_hash text,
  p_salt text,
  p_iterations integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'No autenticado' using errcode = '42501';
  end if;

  if p_iterations < 100000 or length(p_hash) < 20 or length(p_salt) < 8 then
    raise exception 'Parametros de PIN invalidos';
  end if;

  if not exists (
    select 1 from public.memberships m
    where m.user_id = p_user and m.organization_id = p_org
  ) then
    raise exception 'El usuario no pertenece a la organizacion';
  end if;

  -- Cada quien puede fijar su propio PIN. Para otros:
  -- owners y admins solo los puede fijar un owner; el resto, owner o admin.
  if p_user <> auth.uid() then
    if exists (
      select 1 from public.memberships m
      where m.user_id = p_user
        and m.organization_id = p_org
        and m.role in ('owner', 'admin')
    ) then
      if not public.has_org_role(p_org, array['owner']) then
        raise exception 'Sin permiso' using errcode = '42501';
      end if;
    elsif not public.has_org_role(p_org, array['owner', 'admin']) then
      raise exception 'Sin permiso' using errcode = '42501';
    end if;
  end if;

  insert into public.user_pins
    (user_id, organization_id, pin_hash, salt, iterations, updated_by)
  values
    (p_user, p_org, p_hash, p_salt, p_iterations, auth.uid())
  on conflict (user_id, organization_id) do update set
    pin_hash = excluded.pin_hash,
    salt = excluded.salt,
    iterations = excluded.iterations,
    algorithm = 'pbkdf2-sha256',
    updated_at = now(),
    updated_by = auth.uid();

  insert into public.audit_log
    (organization_id, user_id, action, entity, entity_id, details)
  values
    (p_org, auth.uid(), 'set_pin', 'user', p_user, '{}'::jsonb);
end;
$$;

create function public.branch_pin_directory(p_org uuid, p_branch uuid)
returns table (
  user_id uuid,
  email text,
  roles text[],
  pin_hash text,
  salt text,
  iterations integer,
  algorithm text
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.memberships m
    where m.user_id = auth.uid()
      and m.organization_id = p_org
      and m.role in ('owner', 'admin', 'manager')
      and (m.branch_id is null or m.branch_id = p_branch)
  ) then
    raise exception 'Sin permiso' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.branches b
    where b.id = p_branch and b.organization_id = p_org
  ) then
    raise exception 'La sucursal no pertenece a la organizacion';
  end if;

  return query
  select
    p.user_id,
    u.email::text,
    array_agg(distinct m.role order by m.role),
    p.pin_hash,
    p.salt,
    p.iterations,
    p.algorithm
  from public.user_pins p
  join public.memberships m
    on m.user_id = p.user_id
   and m.organization_id = p.organization_id
   and (m.branch_id is null or m.branch_id = p_branch)
  join auth.users u on u.id = p.user_id
  where p.organization_id = p_org
  group by p.user_id, u.email, p.pin_hash, p.salt, p.iterations, p.algorithm;
end;
$$;

revoke execute on function public.set_user_pin(uuid, uuid, text, text, integer)
  from public, anon;
grant execute on function public.set_user_pin(uuid, uuid, text, text, integer)
  to authenticated;

revoke execute on function public.branch_pin_directory(uuid, uuid)
  from public, anon;
grant execute on function public.branch_pin_directory(uuid, uuid)
  to authenticated;
