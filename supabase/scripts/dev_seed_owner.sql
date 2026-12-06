-- Solo para desarrollo. Antes: crear el usuario en Authentication -> Users del panel de Supabase.
-- Cambia el correo por el tuyo.
do $$
declare
  v_user uuid;
  v_org uuid;
  v_branch uuid;
begin
  select id into v_user from auth.users where email = 'alfonsosanch123@gmail.com';
  if v_user is null then
    raise exception 'No existe ese usuario en auth.users';
  end if;

  insert into public.organizations (name) values ('Mi negocio de prueba')
    returning id into v_org;

  insert into public.memberships (user_id, organization_id, branch_id, role)
    values (v_user, v_org, null, 'owner');

  insert into public.branches (organization_id, name, business_type)
    values (v_org, 'Tienda Centro', 'tienda') returning id into v_branch;
  insert into public.branches (organization_id, name, business_type)
    values (v_org, 'Taqueria Norte', 'taqueria');

  insert into public.audit_log (organization_id, user_id, action, entity, entity_id)
    values (v_org, v_user, 'seed', 'organization', v_org);
end;
$$;
