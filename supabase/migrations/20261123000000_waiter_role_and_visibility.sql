-- Rol mesero en memberships y permissions
alter table public.memberships drop constraint if exists memberships_role_check;
alter table public.memberships add constraint memberships_role_check
  check (role in ('owner','admin','manager','cashier','waiter','kitchen'));

alter table public.permissions drop constraint if exists permissions_role_check;
alter table public.permissions add constraint permissions_role_check
  check (role in ('owner','admin','manager','cashier','waiter','kitchen'));

-- Rol en una sucursal concreta (o en toda la organizacion si la membresia no tiene sucursal)
create function public.has_branch_role(org uuid, branch uuid, roles text[])
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.memberships m
    where m.user_id = auth.uid()
      and m.organization_id = org
      and m.role = any (roles)
      and (m.branch_id is null or m.branch_id = branch)
  );
$$;

-- El encargado ve a la gente de sus sucursales
drop policy if exists memberships_select on public.memberships;
create policy memberships_select on public.memberships for select
  using (
    user_id = auth.uid()
    or public.has_org_role(organization_id, array['owner','admin'])
    or (
      branch_id is not null
      and public.has_branch_role(organization_id, branch_id, array['manager'])
    )
  );

-- Permisos nuevos por area
insert into public.permissions (role, permission)
select r, p
from (values ('owner'), ('admin')) as roles(r),
     (values ('orders.take'), ('kitchen.view'), ('cash.shift'),
             ('inventory.view'), ('inventory.manage'), ('purchases.manage'),
             ('costs.view'), ('staff.view')) as perms(p)
on conflict do nothing;

insert into public.permissions (role, permission)
select 'manager', p
from (values ('orders.take'), ('kitchen.view'), ('cash.shift'),
             ('inventory.view'), ('inventory.manage'), ('purchases.manage'),
             ('staff.view')) as perms(p)
on conflict do nothing;

insert into public.permissions (role, permission) values
  ('cashier', 'orders.take'),
  ('cashier', 'cash.shift'),
  ('waiter',  'orders.take'),
  ('kitchen', 'kitchen.view')
on conflict do nothing;
