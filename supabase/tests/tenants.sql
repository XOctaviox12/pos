do $$
declare
  u_platform uuid := gen_random_uuid();
  u_owner_a  uuid := gen_random_uuid();
  u_owner_c  uuid := gen_random_uuid();
  u_stranger uuid := gen_random_uuid();
  org_a uuid;
  org_c uuid;
  n integer;
  total integer := 0;
begin
  insert into auth.users (id, email) values
    (u_platform, 'platform@test.local'),
    (u_owner_a,  'owner_a@test.local'),
    (u_owner_c,  'owner_c@test.local'),
    (u_stranger, 'stranger@test.local');
  insert into public.platform_admins (user_id) values (u_platform);

  -- T1: el admin de plataforma crea un negocio (ferreteria) y su dueño crea una sucursal
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_platform, 'role', 'authenticated')::text, true);
  set local role authenticated;
  org_a := public.platform_create_organization('Ferreteria A', 'owner_a@test.local');

  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_owner_a, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into public.branches (organization_id, name, business_type)
    values (org_a, 'Ferreteria Centro', 'ferreteria');
  total := total + 1;

  -- T2: otro dueño crea su propio negocio (pasteleria) por su cuenta
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_owner_c, 'role', 'authenticated')::text, true);
  set local role authenticated;
  org_c := public.create_organization('Pasteleria C');
  insert into public.branches (organization_id, name, business_type)
    values (org_c, 'Pasteleria Sur', 'pasteleria');
  total := total + 1;

  -- T3: un usuario comun no puede usar las funciones de plataforma
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_stranger, 'role', 'authenticated')::text, true);
  set local role authenticated;

  begin
    perform public.platform_create_organization('Intruso', 'stranger@test.local');
    raise exception 'FALLO T3: un usuario comun creo un negocio como plataforma';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform * from public.platform_list_organizations();
    raise exception 'FALLO T3: un usuario comun listo los negocios';
  exception when insufficient_privilege then
    null;
  end;
  total := total + 1;

  -- T4: el admin de plataforma ve la lista, pero no los datos de los negocios
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_platform, 'role', 'authenticated')::text, true);
  set local role authenticated;

  select count(*) into n from public.platform_list_organizations()
    where name in ('Ferreteria A', 'Pasteleria C');
  if n <> 2 then raise exception 'FALLO T4: la lista trae % negocios de prueba (esperados 2)', n; end if;

  select count(*) into n from public.branches;
  if n <> 0 then raise exception 'FALLO T4: el admin de plataforma ve % sucursales de los negocios', n; end if;
  total := total + 1;

  -- T5: un giro que no existe en el catalogo se rechaza
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_owner_a, 'role', 'authenticated')::text, true);
  set local role authenticated;

  begin
    insert into public.branches (organization_id, name, business_type)
      values (org_a, 'Raro', 'giro_inexistente');
    raise exception 'FALLO T5: se acepto un giro que no existe';
  exception when foreign_key_violation then
    null;
  end;
  total := total + 1;

  -- T6: el dueño de A no ve nada del negocio C
  select count(*) into n from public.branches where organization_id = org_c;
  if n <> 0 then raise exception 'FALLO T6: el dueño de A ve sucursales de C'; end if;
  select count(*) into n from public.organizations where id = org_c;
  if n <> 0 then raise exception 'FALLO T6: el dueño de A ve el negocio C'; end if;
  total := total + 1;

  -- T7: al suspender el negocio A, su dueño pierde los datos pero ve su negocio
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_platform, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform public.platform_set_org_status(org_a, 'suspended');

  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_owner_a, 'role', 'authenticated')::text, true);
  set local role authenticated;

  select count(*) into n from public.branches;
  if n <> 0 then raise exception 'FALLO T7: el negocio suspendido sigue viendo % sucursales', n; end if;
  select count(*) into n from public.organizations where id = org_a;
  if n <> 1 then raise exception 'FALLO T7: el dueño suspendido no ve su negocio'; end if;
  select count(*) into n from public.memberships where organization_id = org_a;
  if n <> 1 then raise exception 'FALLO T7: el dueño suspendido no ve su membresia'; end if;

  -- El negocio C no se ve afectado
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_owner_c, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from public.branches;
  if n <> 1 then raise exception 'FALLO T7: el negocio C ve % sucursales (esperada 1)', n; end if;
  total := total + 1;

  -- T8: el encargado tiene permiso para ver costos
  reset role;
  select count(*) into n from public.permissions
    where role = 'manager' and permission = 'costs.view';
  if n <> 1 then raise exception 'FALLO T8: el encargado no tiene costs.view'; end if;
  total := total + 1;

  raise exception 'OK: % pruebas de negocios y giros pasaron (error intencional para revertir los datos de prueba)', total;
end;
$$;
