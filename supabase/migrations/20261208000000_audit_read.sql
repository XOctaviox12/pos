-- Lectura paginada de bitacora con correos y sucursal, solo owner/admin del negocio.
create or replace function public.organization_audit_log(
  p_organization_id uuid,
  p_limit integer default 50,
  p_before_created_at timestamptz default null,
  p_before_id uuid default null
)
returns table (
  id uuid,
  organization_id uuid,
  branch_id uuid,
  branch_name text,
  branch_timezone text,
  actor_email text,
  action text,
  entity text,
  entity_id uuid,
  details jsonb,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_limit integer;
begin
  if auth.uid() is null or not public.has_org_role(p_organization_id, array['owner','admin']) then
    raise exception 'Sin permiso para consultar la bitacora' using errcode = '42501';
  end if;
  if (p_before_created_at is null) <> (p_before_id is null) then
    raise exception 'El cursor de paginacion esta incompleto';
  end if;

  v_limit := greatest(1, least(coalesce(p_limit, 50), 100));
  return query
  select
    a.id,
    a.organization_id,
    a.branch_id,
    b.name,
    b.timezone,
    u.email::text,
    a.action,
    a.entity,
    a.entity_id,
    a.details,
    a.created_at
  from public.audit_log a
  left join public.branches b on b.id = a.branch_id
  left join auth.users u on u.id = a.user_id
  where a.organization_id = p_organization_id
    and (
      p_before_created_at is null
      or (a.created_at, a.id) < (p_before_created_at, p_before_id)
    )
  order by a.created_at desc, a.id desc
  limit v_limit;
end;
$$;

revoke all on function public.organization_audit_log(uuid, integer, timestamptz, uuid) from public, anon;
grant execute on function public.organization_audit_log(uuid, integer, timestamptz, uuid) to authenticated;
