do $$
declare
  u_owner      uuid := gen_random_uuid();
  u_mgr_a1     uuid := gen_random_uuid();
  u_cashier_a1 uuid := gen_random_uuid();
  u_waiter_a2  uuid := gen_random_uuid();
  org uuid;
  br1 uuid;
  br2 uuid;
  n integer;
  total integer := 0;
begin
  insert into auth.users (id, email) values
    (u_owner,      'owner@test.local'),
    (u_mgr_a1,     'mgr_a1@test.local'),
    (u_cashier_a1, 'cashier_a1@test.local'),
    (u_waiter_a2,  'waiter_a2@test.local');

  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_owner, 'role', 'authenticated')::text, true);
  set local role authenticated;

  org := public.create_organization('Org A');
  insert into public.branches (organization_id, name, business_type)
    values (org, 'A1', 'taqueria') returning id into br1;
  insert into public.branches (organization_id, name, business_type)
    values (org, 'A2', 'tienda') returning id into br2;
  insert into public.memberships (user_id, organization_id, branch_id, role) values
    (u_mgr_a1,     org, br1, 'manager'),
    (u_cashier_a1, org, br1, 'cashier'),
    (u_waiter_a2,  org, br2, 'waiter');

  -- T1: el owner ve a todos (4 membresias)
  select count(*) into n from public.memberships;
  if n <> 4 then raise exception 'FALLO T1: owner ve % membresias (esperadas 4)', n; end if;
  total := total + 1;

  -- T2: el encargado de A1 ve su membresia y la del cajero de A1, nada mas
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_mgr_a1, 'role', 'authenticated')::text, true);
  set local role authenticated;

  select count(*) into n from public.memberships;
  if n <> 2 then raise exception 'FALLO T2: el encargado ve % membresias (esperadas 2)', n; end if;
  total := total + 1;

  -- T3: el cajero solo ve la suya
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_cashier_a1, 'role', 'authenticated')::text, true);
  set local role authenticated;

  select count(*) into n from public.memberships;
  if n <> 1 then raise exception 'FALLO T3: el cajero ve % membresias (esperada 1)', n; end if;
  total := total + 1;

  -- T4: el mesero de A2 solo ve la suya y no ve gente de A1
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_waiter_a2, 'role', 'authenticated')::text, true);
  set local role authenticated;

  select count(*) into n from public.memberships;
  if n <> 1 then raise exception 'FALLO T4: el mesero ve % membresias (esperada 1)', n; end if;
  total := total + 1;

  reset role;
  raise exception 'OK: % pruebas de visibilidad pasaron (error intencional para revertir los datos de prueba)', total;
end;
$$;
