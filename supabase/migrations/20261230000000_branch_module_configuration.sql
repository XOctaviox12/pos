-- Permite configurar los módulos operativos de cada sucursal sin fijarlos al giro.
-- Los módulos base se agregan a las sucursales existentes sin borrar valores previos.
do $$
declare
  v_core_modules text[] := array[
    'catalog','sales','cash','inventory','purchases','reports','sales-history','staff','audit'
  ];
begin
  update public.branches b
    set modules=(
      select coalesce(array_agg(distinct module_key order by module_key),'{}'::text[])
      from unnest(coalesce(b.modules,'{}'::text[])||v_core_modules) as modules(module_key)
    );

  update public.business_types bt
    set default_modules=(
      select coalesce(array_agg(distinct module_key order by module_key),'{}'::text[])
      from unnest(coalesce(bt.default_modules,'{}'::text[])||v_core_modules) as modules(module_key)
    );

  update public.business_types bt
    set default_modules=(
      select coalesce(array_agg(distinct module_key order by module_key),'{}'::text[])
      from unnest(bt.default_modules || case
        when bt.key in ('taqueria','panaderia','pasteleria') then array['orders','kitchen']::text[]
        else '{}'::text[] end) as modules(module_key)
    );

  update public.branches b
    set modules=(
      select coalesce(array_agg(distinct module_key order by module_key),'{}'::text[])
      from unnest(b.modules || case
        when b.business_type in ('taqueria','panaderia','pasteleria') then array['orders','kitchen']::text[]
        else '{}'::text[] end) as modules(module_key)
    );
end;
$$;

create or replace function public.save_branch_configuration(
  p_id uuid,
  p_organization_id uuid,
  p_name text,
  p_business_type text,
  p_timezone text,
  p_settings jsonb,
  p_modules text[] default null
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_id uuid;
  v_modules text[];
  v_default_modules text[];
begin
  select bt.default_modules into v_default_modules
    from public.business_types bt where bt.key=p_business_type;
  if not found then raise exception 'El giro seleccionado no existe'; end if;

  if p_modules is null then
    v_modules:=v_default_modules;
  else
    if cardinality(p_modules)>50 or exists(
      select 1 from unnest(p_modules) as modules(module_key)
      where module_key is null or btrim(module_key) !~ '^[a-z][a-z0-9_-]{0,63}$'
    ) then
      raise exception 'La configuración de módulos contiene valores inválidos';
    end if;
    select coalesce(array_agg(distinct btrim(module_key) order by btrim(module_key)),'{}'::text[])
      into v_modules from unnest(p_modules) as modules(module_key);
  end if;

  v_id:=public.save_branch(p_id,p_organization_id,p_name,p_business_type,p_timezone,p_settings);
  update public.branches set modules=v_modules
    where id=v_id and organization_id=p_organization_id and deleted_at is null;
  if not found then raise exception 'No se pudo guardar la configuración de módulos'; end if;

  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,v_id,auth.uid(),'modules.configured','branches',v_id,
      jsonb_build_object('modules',v_modules));
  return v_id;
end;
$$;

revoke all on function public.save_branch_configuration(uuid,uuid,text,text,text,jsonb,text[]) from public,anon;
grant execute on function public.save_branch_configuration(uuid,uuid,text,text,text,jsonb,text[]) to authenticated;

create or replace function public.clone_branch_configuration(
  p_organization_id uuid,
  p_source_branch_id uuid,
  p_new_name text
)
returns uuid
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_source public.branches%rowtype;
  v_new_branch_id uuid;
  v_prices_copied integer;
begin
  if auth.uid() is null or not public.has_org_role(p_organization_id,array['owner','admin']) then
    raise exception 'No tienes permiso para clonar sucursales' using errcode='42501';
  end if;
  if char_length(btrim(coalesce(p_new_name,''))) not between 1 and 100 then
    raise exception 'El nombre de la nueva sucursal debe tener entre 1 y 100 caracteres';
  end if;

  select * into v_source from public.branches
    where id=p_source_branch_id and organization_id=p_organization_id and deleted_at is null
    for share;
  if not found then raise exception 'La sucursal de origen no existe o está desactivada'; end if;

  insert into public.branches(organization_id,name,business_type,modules,timezone,settings)
    values(p_organization_id,btrim(p_new_name),v_source.business_type,v_source.modules,
      v_source.timezone,v_source.settings)
    returning id into v_new_branch_id;

  -- El catálogo es compartido por organización; solo se copian precio y costo por sucursal.
  -- El inventario inicia en cero y no se duplica desde la sucursal de origen.
  insert into public.branch_prices(product_id,branch_id,organization_id,price_cents,cost_cents)
    select bp.product_id,v_new_branch_id,bp.organization_id,bp.price_cents,bp.cost_cents
    from public.branch_prices bp
    where bp.organization_id=p_organization_id and bp.branch_id=p_source_branch_id;
  get diagnostics v_prices_copied=row_count;

  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,v_new_branch_id,auth.uid(),'branch.cloned','branches',v_new_branch_id,
      jsonb_build_object('source_branch_id',p_source_branch_id,'price_rows_copied',v_prices_copied,
        'inventory_copied',false));
  return v_new_branch_id;
end;
$$;

revoke all on function public.clone_branch_configuration(uuid,uuid,text) from public,anon;
grant execute on function public.clone_branch_configuration(uuid,uuid,text) to authenticated;

notify pgrst, 'reload schema';
