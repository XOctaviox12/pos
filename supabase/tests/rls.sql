do $$
declare
  u_owner_a   uuid := gen_random_uuid();
  u_admin_a   uuid := gen_random_uuid();
  u_cashier_a uuid := gen_random_uuid();
  u_owner_b   uuid := gen_random_uuid();
  org_a uuid;
  org_b uuid;
  br_a1 uuid;
  br_a2 uuid;
  br_b1 uuid;
  n integer;
  total integer := 0;
begin
  -- Usuarios de prueba (como postgres)
  insert into auth.users (id, email) values
    (u_owner_a,   'owner_a@test.local'),
    (u_admin_a,   'admin_a@test.local'),
    (u_cashier_a, 'cashier_a@test.local'),
    (u_owner_b,   'owner_b@test.local');

  -- Preparacion: organizacion A (como owner A)
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_owner_a, 'role', 'authenticated')::text, true);
  set local role authenticated;

  org_a := public.create_organization('Org A');
  insert into public.branches (organization_id, name, business_type)
    values (org_a, 'A1 Tienda', 'tienda') returning id into br_a1;
  insert into public.branches (organization_id, name, business_type)
    values (org_a, 'A2 Taqueria', 'taqueria') returning id into br_a2;
  insert into public.memberships (user_id, organization_id, branch_id, role) values
    (u_cashier_a, org_a, br_a1, 'cashier'),
    (u_admin_a,   org_a, null,  'admin');

  -- Preparacion: organizacion B (como owner B)
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_owner_b, 'role', 'authenticated')::text, true);
  set local role authenticated;

  org_b := public.create_organization('Org B');
  insert into public.branches (organization_id, name, business_type)
    values (org_b, 'B1 Panaderia', 'panaderia') returning id into br_b1;

  -- T1: owner A ve solo lo suyo
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_owner_a, 'role', 'authenticated')::text, true);
  set local role authenticated;

  select count(*) into n from public.branches;
  if n <> 2 then
    raise exception 'FALLO T1: owner A ve % sucursales (esperadas 2)', n;
  end if;
  select count(*) into n from public.organizations;
  if n <> 1 then
    raise exception 'FALLO T1: owner A ve % organizaciones (esperada 1)', n;
  end if;
  total := total + 1;

  -- T2: owner B no ve nada de la organizacion A
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_owner_b, 'role', 'authenticated')::text, true);
  set local role authenticated;

  select count(*) into n from public.branches where organization_id = org_a;
  if n <> 0 then raise exception 'FALLO T2: B ve % sucursales de A', n; end if;
  select count(*) into n from public.organizations where id = org_a;
  if n <> 0 then raise exception 'FALLO T2: B ve la organizacion A'; end if;
  select count(*) into n from public.memberships where organization_id = org_a;
  if n <> 0 then raise exception 'FALLO T2: B ve membresias de A'; end if;
  select count(*) into n from public.audit_log where organization_id = org_a;
  if n <> 0 then raise exception 'FALLO T2: B ve auditoria de A'; end if;
  total := total + 1;

  -- T3: el cajero solo ve su sucursal, no ve auditoria y si ve la matriz de permisos
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_cashier_a, 'role', 'authenticated')::text, true);
  set local role authenticated;

  select count(*) into n from public.branches;
  if n <> 1 then
    raise exception 'FALLO T3: el cajero ve % sucursales (esperada 1)', n;
  end if;
  select count(*) into n from public.branches where id = br_a1;
  if n <> 1 then raise exception 'FALLO T3: el cajero no ve su sucursal'; end if;
  select count(*) into n from public.audit_log;
  if n <> 0 then raise exception 'FALLO T3: el cajero ve la auditoria'; end if;
  select count(*) into n from public.memberships;
  if n <> 1 then
    raise exception 'FALLO T3: el cajero ve % membresias (esperada 1, la suya)', n;
  end if;
  select count(*) into n from public.permissions;
  if n = 0 then raise exception 'FALLO T3: el cajero no ve la matriz de permisos'; end if;
  total := total + 1;

  -- T4: el cajero no puede crear ni editar sucursales
  begin
    insert into public.branches (organization_id, name, business_type)
      values (org_a, 'Intruso', 'tienda');
    raise exception 'FALLO T4: el cajero pudo crear una sucursal';
  exception when insufficient_privilege then
    null;
  end;

  update public.branches set name = 'hack' where id = br_a1;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FALLO T4: el cajero pudo editar una sucursal'; end if;
  total := total + 1;

  -- T5: el admin puede crear sucursales pero no hacerse owner
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_admin_a, 'role', 'authenticated')::text, true);
  set local role authenticated;

  insert into public.branches (organization_id, name, business_type)
    values (org_a, 'A3 Nueva', 'tienda');

  begin
    update public.memberships set role = 'owner' where user_id = u_admin_a;
    raise exception 'FALLO T5: el admin se hizo owner';
  exception when insufficient_privilege then
    null;
  end;
  total := total + 1;

  -- T6: no se mezclan organizaciones (sucursal de A en dispositivo de B)
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_owner_b, 'role', 'authenticated')::text, true);
  set local role authenticated;

  begin
    insert into public.devices (organization_id, branch_id, name, platform, folio_series)
      values (org_b, br_a1, 'Dispositivo cruzado', 'electron', 'X1');
    raise exception 'FALLO T6: B pudo crear un dispositivo en una sucursal de A';
  exception when foreign_key_violation then
    null;
  end;
  total := total + 1;

  -- T7: el audit_log es append-only
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_owner_a, 'role', 'authenticated')::text, true);
  set local role authenticated;

  select count(*) into n from public.audit_log where organization_id = org_a;
  if n = 0 then raise exception 'FALLO T7: owner A no ve su auditoria'; end if;

  begin
    update public.audit_log set action = 'hack' where organization_id = org_a;
    raise exception 'FALLO T7: se pudo editar la auditoria';
  exception when insufficient_privilege then
    null;
  end;
  begin
    delete from public.audit_log where organization_id = org_a;
    raise exception 'FALLO T7: se pudo borrar la auditoria';
  exception when insufficient_privilege then
    null;
  end;
  total := total + 1;

  -- T8: nadie puede escribir auditoria a nombre de otro
  reset role;
  perform set_config('request.jwt.claims',
    json_build_object('sub', u_cashier_a, 'role', 'authenticated')::text, true);
  set local role authenticated;

  begin
    insert into public.audit_log (organization_id, user_id, action, entity)
      values (org_a, u_owner_a, 'suplantacion', 'test');
    raise exception 'FALLO T8: el cajero escribio auditoria a nombre de otro';
  exception when insufficient_privilege then
    null;
  end;
  total := total + 1;

  -- T9: anon no toca nada
  reset role;
  perform set_config('request.jwt.claims', '', true);
  set local role anon;

  begin
    perform count(*) from public.branches;
    raise exception 'FALLO T9: anon pudo leer sucursales';
  exception when insufficient_privilege then
    null;
  end;
  total := total + 1;

  -- T10: anon no puede crear organizaciones
  begin
    perform public.create_organization('Org anonima');
    raise exception 'FALLO T10: anon pudo crear una organizacion';
  exception when insufficient_privilege then
    null;
  end;
  total := total + 1;

  -- Fin: se revierte todo a proposito
  reset role;
  raise exception 'OK: % pruebas de RLS pasaron (error intencional para revertir los datos de prueba)', total;
end;
$$;
