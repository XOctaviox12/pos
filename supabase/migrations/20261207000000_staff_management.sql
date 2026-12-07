-- Consultas y cambios de membresias limitados a owner/admin.
create or replace function public.organization_staff(p_organization_id uuid)
returns table (
  membership_id uuid,
  user_id uuid,
  email text,
  branch_id uuid,
  role text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.has_org_role(p_organization_id, array['owner','admin']) then
    raise exception 'Sin permiso para administrar el equipo' using errcode = '42501';
  end if;

  return query
  select m.id, m.user_id, u.email::text, m.branch_id, m.role, m.created_at
  from public.memberships m
  join auth.users u on u.id = m.user_id
  where m.organization_id = p_organization_id
  order by lower(u.email), m.role, m.branch_id nulls first;
end;
$$;

create or replace function public.save_org_membership(
  p_organization_id uuid,
  p_email text,
  p_branch_id uuid,
  p_role text,
  p_membership_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid;
  v_membership_id uuid;
  v_old_user_id uuid;
  v_old_role text;
  v_action text;
begin
  if auth.uid() is null or not public.has_org_role(p_organization_id, array['owner','admin']) then
    raise exception 'Sin permiso para administrar el equipo' using errcode = '42501';
  end if;
  if p_role not in ('owner','admin','manager','cashier','waiter','kitchen') then
    raise exception 'El rol seleccionado no es válido';
  end if;
  if p_role = 'owner' and not public.has_org_role(p_organization_id, array['owner']) then
    raise exception 'Solo un owner puede asignar el rol owner' using errcode = '42501';
  end if;
  if p_role = 'owner' and p_branch_id is not null then
    raise exception 'El rol owner debe abarcar todo el negocio';
  end if;
  if p_branch_id is not null and not exists (
    select 1 from public.branches b
    where b.id = p_branch_id and b.organization_id = p_organization_id and b.deleted_at is null
  ) then
    raise exception 'La sucursal no existe, está desactivada o pertenece a otro negocio';
  end if;

  select u.id into v_user_id
  from auth.users u
  where lower(u.email) = lower(btrim(p_email))
  limit 1;
  if v_user_id is null then
    raise exception 'No existe una cuenta registrada con ese correo';
  end if;

  if p_membership_id is not null then
    select m.user_id, m.role into v_old_user_id, v_old_role
    from public.memberships m
    where m.id = p_membership_id and m.organization_id = p_organization_id;
    if v_old_user_id is null then
      raise exception 'La asignación que intentas editar ya no existe';
    end if;
    if v_old_user_id = auth.uid() then
      raise exception 'No puedes modificar tu propia asignación';
    end if;
    if v_old_user_id <> v_user_id then
      raise exception 'No se puede cambiar el correo de una asignación existente';
    end if;
    if v_old_role = 'owner' and not public.has_org_role(p_organization_id, array['owner']) then
      raise exception 'Solo un owner puede cambiar otra asignación owner' using errcode = '42501';
    end if;
    if v_old_role = 'owner' and p_role <> 'owner' and (
      select count(*) from public.memberships m
      where m.organization_id = p_organization_id and m.role = 'owner'
    ) <= 1 then
      raise exception 'El negocio debe conservar al menos un owner';
    end if;
    delete from public.memberships where id = p_membership_id;
    v_action := 'updated';
  else
    if exists (
      select 1 from public.memberships m
      where m.user_id = v_user_id
        and m.organization_id = p_organization_id
        and m.branch_id is not distinct from p_branch_id
    ) then
      v_action := 'updated';
    else
      v_action := 'created';
    end if;
  end if;

  insert into public.memberships (user_id, organization_id, branch_id, role)
  values (v_user_id, p_organization_id, p_branch_id, p_role)
  on conflict (user_id, organization_id, branch_id) do update set role = excluded.role
  returning id into v_membership_id;

  insert into public.audit_log (
    organization_id, branch_id, user_id, action, entity, entity_id, details
  ) values (
    p_organization_id, p_branch_id, auth.uid(), v_action, 'membership', v_membership_id,
    jsonb_build_object('member_user_id', v_user_id, 'email', lower(btrim(p_email)), 'role', p_role)
  );
  return v_membership_id;
end;
$$;

create or replace function public.remove_org_membership(
  p_organization_id uuid,
  p_membership_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid;
  v_branch_id uuid;
  v_role text;
  v_email text;
begin
  if auth.uid() is null or not public.has_org_role(p_organization_id, array['owner','admin']) then
    raise exception 'Sin permiso para administrar el equipo' using errcode = '42501';
  end if;

  select m.user_id, m.branch_id, m.role, u.email::text
  into v_user_id, v_branch_id, v_role, v_email
  from public.memberships m
  join auth.users u on u.id = m.user_id
  where m.id = p_membership_id and m.organization_id = p_organization_id;
  if v_user_id is null then
    raise exception 'La asignación ya no existe';
  end if;
  if v_user_id = auth.uid() then
    raise exception 'No puedes retirar tu propia asignación';
  end if;
  if v_role = 'owner' and (
    select count(*) from public.memberships m
    where m.organization_id = p_organization_id and m.role = 'owner'
  ) <= 1 then
    raise exception 'El negocio debe conservar al menos un owner';
  end if;
  if v_role = 'owner' and not public.has_org_role(p_organization_id, array['owner']) then
    raise exception 'Solo un owner puede retirar otra asignación owner' using errcode = '42501';
  end if;

  delete from public.memberships where id = p_membership_id;
  if not exists (
    select 1 from public.memberships m
    where m.organization_id = p_organization_id and m.user_id = v_user_id
  ) then
    delete from public.user_pins p
    where p.organization_id = p_organization_id and p.user_id = v_user_id;
  end if;

  insert into public.audit_log (
    organization_id, branch_id, user_id, action, entity, entity_id, details
  ) values (
    p_organization_id, v_branch_id, auth.uid(), 'removed', 'membership', p_membership_id,
    jsonb_build_object('member_user_id', v_user_id, 'email', lower(v_email), 'role', v_role)
  );
end;
$$;

revoke all on function public.organization_staff(uuid) from public, anon;
revoke all on function public.save_org_membership(uuid, text, uuid, text, uuid) from public, anon;
revoke all on function public.remove_org_membership(uuid, uuid) from public, anon;
grant execute on function public.organization_staff(uuid) to authenticated;
grant execute on function public.save_org_membership(uuid, text, uuid, text, uuid) to authenticated;
grant execute on function public.remove_org_membership(uuid, uuid) to authenticated;
