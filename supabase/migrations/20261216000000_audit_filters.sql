create or replace function public.organization_audit_log_filtered(
  p_organization_id uuid,
  p_limit integer default 50,
  p_before_created_at timestamptz default null,
  p_before_id uuid default null,
  p_branch_id uuid default null,
  p_action text default null,
  p_actor_email text default null,
  p_from timestamptz default null,
  p_to timestamptz default null
)
returns table (
  id uuid, organization_id uuid, branch_id uuid, branch_name text, branch_timezone text,
  actor_email text, action text, entity text, entity_id uuid, details jsonb, created_at timestamptz
)
language plpgsql stable security definer set search_path=public
as $$
declare v_limit integer;
begin
  if auth.uid() is null or not public.has_org_role(p_organization_id,array['owner','admin']) then
    raise exception 'Sin permiso para consultar la bitácora' using errcode='42501';
  end if;
  if (p_before_created_at is null)<>(p_before_id is null) then raise exception 'Cursor de paginación incompleto'; end if;
  if p_from is not null and p_to is not null and p_from>=p_to then raise exception 'Rango de fechas inválido'; end if;
  if p_branch_id is not null and not exists(select 1 from public.branches b where b.id=p_branch_id and b.organization_id=p_organization_id) then
    raise exception 'La sucursal no pertenece a este negocio';
  end if;
  v_limit:=greatest(1,least(coalesce(p_limit,50),100));
  return query
    select a.id,a.organization_id,a.branch_id,b.name,b.timezone,u.email::text,a.action,a.entity,a.entity_id,a.details,a.created_at
    from public.audit_log a
    left join public.branches b on b.id=a.branch_id
    left join auth.users u on u.id=a.user_id
    where a.organization_id=p_organization_id
      and (p_before_created_at is null or (a.created_at,a.id)<(p_before_created_at,p_before_id))
      and (p_branch_id is null or a.branch_id=p_branch_id)
      and (p_action is null or a.action=p_action)
      and (p_actor_email is null or lower(u.email::text)=lower(trim(p_actor_email)))
      and (p_from is null or a.created_at>=p_from)
      and (p_to is null or a.created_at<p_to)
    order by a.created_at desc,a.id desc limit v_limit;
end;
$$;
revoke all on function public.organization_audit_log_filtered(uuid,integer,timestamptz,uuid,uuid,text,text,timestamptz,timestamptz) from public,anon;
grant execute on function public.organization_audit_log_filtered(uuid,integer,timestamptz,uuid,uuid,text,text,timestamptz,timestamptz) to authenticated;
