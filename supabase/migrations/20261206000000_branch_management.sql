-- CRUD de sucursales con su auditoría dentro de la misma transacción.
create or replace function public.save_branch(
  p_id uuid,
  p_organization_id uuid,
  p_name text,
  p_business_type text,
  p_timezone text,
  p_settings jsonb
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_id uuid;
  v_modules text[];
  v_action text;
begin
  if auth.uid() is null then
    raise exception 'Se requiere una sesión autenticada';
  end if;
  if nullif(btrim(p_name), '') is null then
    raise exception 'El nombre de sucursal es obligatorio';
  end if;

  select bt.default_modules into v_modules
  from public.business_types bt
  where bt.key = p_business_type;
  if not found then
    raise exception 'El giro seleccionado no existe';
  end if;

  if p_id is null then
    insert into public.branches (
      organization_id, name, business_type, modules, timezone, settings
    ) values (
      p_organization_id, btrim(p_name), p_business_type, v_modules,
      p_timezone, coalesce(p_settings, '{}'::jsonb)
    ) returning id into v_id;
    v_action := 'created';
  else
    update public.branches
    set name = btrim(p_name),
        business_type = p_business_type,
        modules = v_modules,
        timezone = p_timezone,
        settings = coalesce(p_settings, '{}'::jsonb)
    where id = p_id and organization_id = p_organization_id
      and deleted_at is null
    returning id into v_id;
    if v_id is null then
      raise exception 'La sucursal no existe o ya está desactivada';
    end if;
    v_action := 'updated';
  end if;

  insert into public.audit_log (
    organization_id, branch_id, user_id, action, entity, entity_id, details
  ) values (
    p_organization_id, v_id, auth.uid(), v_action, 'branches', v_id,
    jsonb_build_object('name', btrim(p_name), 'business_type', p_business_type)
  );
  return v_id;
end;
$$;

create or replace function public.deactivate_branch(
  p_organization_id uuid,
  p_branch_id uuid
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_name text;
begin
  if auth.uid() is null then
    raise exception 'Se requiere una sesión autenticada';
  end if;

  update public.branches
  set deleted_at = now()
  where id = p_branch_id and organization_id = p_organization_id
    and deleted_at is null
  returning name into v_name;
  if v_name is null then
    raise exception 'La sucursal no existe o ya está desactivada';
  end if;

  insert into public.audit_log (
    organization_id, branch_id, user_id, action, entity, entity_id, details
  ) values (
    p_organization_id, p_branch_id, auth.uid(), 'soft_deleted', 'branches', p_branch_id,
    jsonb_build_object('name', v_name)
  );
  return p_branch_id;
end;
$$;

revoke all on function public.save_branch(uuid, uuid, text, text, text, jsonb) from public, anon;
revoke all on function public.deactivate_branch(uuid, uuid) from public, anon;
grant execute on function public.save_branch(uuid, uuid, text, text, text, jsonb) to authenticated;
grant execute on function public.deactivate_branch(uuid, uuid) to authenticated;
