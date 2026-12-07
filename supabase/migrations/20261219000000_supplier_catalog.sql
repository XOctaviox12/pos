create table public.suppliers (
  id uuid primary key,
  organization_id uuid not null references public.organizations(id),
  name text not null check (char_length(btrim(name)) between 1 and 200),
  tax_id text not null default '',
  phone text not null default '',
  email text not null default '',
  notes text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique(id,organization_id)
);
create unique index suppliers_org_name_active on public.suppliers(organization_id,lower(btrim(name))) where active and deleted_at is null;
create index suppliers_org_updated on public.suppliers(organization_id,updated_at desc);
create trigger suppliers_updated_at before update on public.suppliers for each row execute function public.set_updated_at();
alter table public.suppliers enable row level security;
create policy suppliers_select on public.suppliers for select to authenticated using (
  exists(select 1 from public.memberships m join public.permissions p on p.role=m.role and p.permission='purchases.manage'
    join public.organizations o on o.id=m.organization_id and o.status='active'
    where m.user_id=auth.uid() and m.organization_id=suppliers.organization_id)
);
revoke all on public.suppliers from anon,authenticated;
grant select on public.suppliers to authenticated;

create or replace function public.save_supplier(
  p_id uuid,p_organization_id uuid,p_branch_id uuid,p_name text,
  p_tax_id text default '',p_phone text default '',p_email text default '',p_notes text default ''
)
returns public.suppliers language plpgsql security definer set search_path=public
as $$
declare v_supplier public.suppliers;
begin
  if auth.uid() is null or not exists(
    select 1 from public.memberships m
    join public.permissions p on p.role=m.role and p.permission='purchases.manage'
    join public.organizations o on o.id=m.organization_id and o.status='active'
    join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id and (m.branch_id is null or m.branch_id=p_branch_id)
  ) then raise exception 'No tienes permiso para gestionar proveedores en esta sucursal' using errcode='42501'; end if;
  if p_id is null or char_length(btrim(coalesce(p_name,''))) not between 1 and 200
    or char_length(coalesce(p_tax_id,''))>30 or char_length(coalesce(p_phone,''))>40
    or char_length(coalesce(p_email,''))>254 or char_length(coalesce(p_notes,''))>1000 then
    raise exception 'Datos del proveedor inválidos';
  end if;
  insert into public.suppliers(id,organization_id,name,tax_id,phone,email,notes)
    values(p_id,p_organization_id,btrim(p_name),btrim(coalesce(p_tax_id,'')),btrim(coalesce(p_phone,'')),
      lower(btrim(coalesce(p_email,''))),left(btrim(coalesce(p_notes,'')),1000))
    on conflict(id) do update set name=excluded.name,tax_id=excluded.tax_id,phone=excluded.phone,
      email=excluded.email,notes=excluded.notes,active=true,deleted_at=null
      where suppliers.organization_id=excluded.organization_id
    returning * into v_supplier;
  if not found then raise exception 'El proveedor pertenece a otro negocio'; end if;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'supplier.saved','supplier',p_id,
      jsonb_build_object('name',v_supplier.name,'active',v_supplier.active));
  return v_supplier;
end;
$$;

create or replace function public.deactivate_supplier(p_id uuid,p_organization_id uuid,p_branch_id uuid)
returns boolean language plpgsql security definer set search_path=public
as $$
begin
  if auth.uid() is null or not exists(
    select 1 from public.memberships m
    join public.permissions p on p.role=m.role and p.permission='purchases.manage'
    join public.organizations o on o.id=m.organization_id and o.status='active'
    join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id and (m.branch_id is null or m.branch_id=p_branch_id)
  ) then raise exception 'No tienes permiso para gestionar proveedores en esta sucursal' using errcode='42501'; end if;
  update public.suppliers set active=false,deleted_at=now() where id=p_id and organization_id=p_organization_id and active;
  if not found then raise exception 'Proveedor no encontrado o ya desactivado'; end if;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'supplier.deactivated','supplier',p_id,'{}');
  return true;
end;
$$;
revoke all on function public.save_supplier(uuid,uuid,uuid,text,text,text,text,text) from public,anon;
revoke all on function public.deactivate_supplier(uuid,uuid,uuid) from public,anon;
grant execute on function public.save_supplier(uuid,uuid,uuid,text,text,text,text,text) to authenticated;
grant execute on function public.deactivate_supplier(uuid,uuid,uuid) to authenticated;
