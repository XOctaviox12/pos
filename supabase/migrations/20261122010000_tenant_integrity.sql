alter table public.branches
  add constraint branches_id_org_unique unique (id, organization_id);

alter table public.memberships
  add constraint memberships_branch_org_fk
  foreign key (branch_id, organization_id)
  references public.branches (id, organization_id);

alter table public.devices
  add constraint devices_branch_org_fk
  foreign key (branch_id, organization_id)
  references public.branches (id, organization_id);

alter table public.audit_log
  add constraint audit_branch_org_fk
  foreign key (branch_id, organization_id)
  references public.branches (id, organization_id);
