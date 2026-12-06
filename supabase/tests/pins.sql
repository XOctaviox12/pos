do $$
declare
  u_owner_a   uuid := gen_random_uuid();
  u_admin_a   uuid := gen_random_uuid();
  u_manager_a uuid := gen_random_uuid();
  u_cashier_a uuid := gen_random_uuid();
  u_owner_b   uuid := gen_random_uuid();
  org_a uuid;
  org_b uuid;
  br_a1 uuid;
  n integer;
  total integer := 0;
  h text := repeat('a', 44);
  s text := repeat('b', 24);
begin
  insert into auth.users (id, email) values
    (u_owner_a,   'owner_a@test.local'),
    (u_admin_a,   'admin_a@test.local'),
    (u_manager_a, 'manager_a@test.local'),
    (u_cashier_a, 'cashier_a@test.local'),
    (u_owner_b,   'owner_b@test.local');

  -- Preparacion: organizacion A
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_owner_a, 'role', 'authenticated')::text, true);
  set local role authenticated;

  org_a := public.create_organization('Org A');
  insert into public.branches (organization_id, name, business_type)
    values (org_a, 'A1 Tienda', 'tienda') returning id into br_a1;
  insert into public.memberships (user_id, organization_id, branch_id, role) values
    (u_admin_a,   org_a, null,  'admin'),
    (u_manager_a, org_a, br_a1, 'manager'),
    (u_cashier_a, org_a, br_a1, 'cashier');

  -- Preparacion: organizacion B
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_owner_b, 'role', 'authenticated')::text, true);
  set local role authenticated;
  org_b := public.create_organization('Org B');

  -- T1: el owner fija su PIN y el del cajero
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_owner_a, 'role', 'authenticated')::text, true);
  set local role authenticated;

  perform public.set_user_pin(u_owner_a, org_a, h, s, 600000);
  perform public.set_user_pin(u_cashier_a, org_a, h, s, 600000);
  total := total + 1;

  -- T2: el cajero fija su propio PIN pero no el de otros
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_cashier_a, 'role', 'authenticated')::text, true);
  set local role authenticated;

  perform public.set_user_pin(u_cashier_a, org_a, h, s, 600000);
  begin
    perform public.set_user_pin(u_manager_a, org_a, h, s, 600000);
    raise exception 'FALLO T2: el cajero fijo el PIN de otro usuario';
  exception when insufficient_privilege then
    null;
  end;
  total := total + 1;

  -- T3: el admin fija el PIN de un cajero pero no el del owner
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_admin_a, 'role', 'authenticated')::text, true);
  set local role authenticated;

  perform public.set_user_pin(u_cashier_a, org_a, h, s, 600000);
  begin
    perform public.set_user_pin(u_owner_a, org_a, h, s, 600000);
    raise exception 'FALLO T3: el admin fijo el PIN del owner';
  exception when insufficient_privilege then
    null;
  end;
  total := total + 1;

  -- T4: el cajero no lee la tabla ni el directorio de PIN
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_cashier_a, 'role', 'authenticated')::text, true);
  set local role authenticated;

  begin
    perform count(*) from public.user_pins;
    raise exception 'FALLO T4: el cajero leyo user_pins';
  exception when insufficient_privilege then
    null;
  end;
  begin
    perform * from public.branch_pin_directory(org_a, br_a1);
    raise exception 'FALLO T4: el cajero obtuvo el directorio de PIN';
  exception when insufficient_privilege then
    null;
  end;
  total := total + 1;

  -- T5: el manager de la sucursal obtiene el directorio (owner y cajero tienen PIN)
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_manager_a, 'role', 'authenticated')::text, true);
  set local role authenticated;

  select count(*) into n from public.branch_pin_directory(org_a, br_a1);
  if n <> 2 then
    raise exception 'FALLO T5: el directorio trae % entradas (esperadas 2)', n;
  end if;
  total := total + 1;

  -- T6: el owner de otra organizacion no obtiene el directorio de A
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_owner_b, 'role', 'authenticated')::text, true);
  set local role authenticated;

  begin
    perform * from public.branch_pin_directory(org_a, br_a1);
    raise exception 'FALLO T6: el owner de B obtuvo el directorio de A';
  exception when insufficient_privilege then
    null;
  end;
  total := total + 1;

  -- T7: anon no puede fijar PIN
  reset role;
  perform set_config('request.jwt.claims', '', true);
  set local role anon;

  begin
    perform public.set_user_pin(u_cashier_a, org_a, h, s, 600000);
    raise exception 'FALLO T7: anon pudo fijar un PIN';
  exception when insufficient_privilege then
    null;
  end;
  total := total + 1;

  reset role;
  raise exception 'OK: % pruebas de PIN pasaron (error intencional para revertir los datos de prueba)', total;
end;
$$;
