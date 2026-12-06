-- Que migraciones ya estan aplicadas (true = aplicada)
select
  to_regclass('public.audit_log') is not null as "1_core_schema",
  exists (
    select 1 from pg_constraint where conname = 'devices_branch_org_fk'
  ) as "2_tenant_integrity",
  to_regclass('public.user_pins') is not null as "3_user_pins",
  exists (
    select 1 from pg_constraint
    where conname = 'memberships_role_check'
      and pg_get_constraintdef(oid) like '%waiter%'
  ) as "4_waiter_role",
  to_regclass('public.platform_admins') is not null as "5_tenants_giros_platform";
