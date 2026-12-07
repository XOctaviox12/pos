create table public.branch_inventory_settings (
  organization_id uuid not null,
  branch_id uuid not null,
  product_id uuid not null,
  enabled boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (organization_id, branch_id, product_id),
  foreign key (branch_id, organization_id) references public.branches(id, organization_id),
  foreign key (product_id, organization_id) references public.products(id, organization_id)
);
alter table public.branch_inventory_settings enable row level security;
create policy branch_inventory_settings_select on public.branch_inventory_settings for select to authenticated
  using (public.has_branch_access(organization_id, branch_id));
revoke all on public.branch_inventory_settings from anon, authenticated;
grant select on public.branch_inventory_settings to authenticated;

create table public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  branch_id uuid not null,
  product_id uuid not null,
  sale_id uuid,
  movement_type text not null check (movement_type in ('sale','receive','waste','adjustment','count')),
  quantity_delta_milli bigint not null check (quantity_delta_milli <> 0),
  request_quantity_milli bigint,
  note text not null default '',
  actor_id uuid references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (branch_id, organization_id) references public.branches(id, organization_id),
  foreign key (product_id, organization_id) references public.products(id, organization_id),
  foreign key (sale_id, organization_id) references public.sales(id, organization_id)
);
create unique index inventory_sale_product_once on public.inventory_movements(sale_id, product_id)
  where sale_id is not null and movement_type='sale';
create index inventory_movements_lookup on public.inventory_movements(organization_id, branch_id, product_id, created_at desc);
alter table public.inventory_movements enable row level security;
create policy inventory_movements_select on public.inventory_movements for select to authenticated
  using (public.has_branch_access(organization_id, branch_id));
revoke all on public.inventory_movements from anon, authenticated;
grant select on public.inventory_movements to authenticated;

insert into public.permissions(role, permission)
select roles.role, perms.permission
from (values ('owner'),('admin'),('manager'),('cashier')) as roles(role)
cross join (values ('inventory.view')) as perms(permission)
on conflict do nothing;
insert into public.permissions(role, permission)
select roles.role, 'inventory.manage'
from (values ('owner'),('admin'),('manager')) as roles(role)
on conflict do nothing;

create or replace view public.inventory_balances with (security_invoker=true) as
select p.organization_id, bp.branch_id, p.id as product_id, p.name, p.sku, p.unit,
  p.quantity_precision, bis.enabled as track_inventory,
  coalesce(sum(im.quantity_delta_milli),0)::bigint as on_hand_milli
from public.products p
join public.branch_prices bp on bp.product_id=p.id and bp.organization_id=p.organization_id
join public.branch_inventory_settings bis on bis.product_id=p.id and bis.organization_id=p.organization_id and bis.branch_id=bp.branch_id and bis.enabled
left join public.inventory_movements im on im.product_id=p.id and im.organization_id=p.organization_id and im.branch_id=bp.branch_id
where p.deleted_at is null and p.active
group by p.organization_id,bp.branch_id,p.id,p.name,p.sku,p.unit,p.quantity_precision,bis.enabled;
grant select on public.inventory_balances to authenticated;

create or replace function public.set_product_inventory_tracking(
  p_product_id uuid, p_organization_id uuid, p_branch_id uuid, p_enabled boolean
)
returns boolean language plpgsql security definer set search_path=public
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.memberships m
    join public.permissions p on p.role=m.role and p.permission='inventory.manage'
    join public.organizations o on o.id=m.organization_id and o.status='active'
    where m.user_id=auth.uid() and m.organization_id=p_organization_id
      and (m.branch_id is null or m.branch_id=p_branch_id)
  ) or not exists (select 1 from public.branches b where b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null) then
    raise exception 'No tienes permiso para configurar inventario' using errcode='42501';
  end if;
  if p_enabled is null or not exists(select 1 from public.products where id=p_product_id and organization_id=p_organization_id and deleted_at is null) then
    raise exception 'Producto o estado de seguimiento inválido';
  end if;
  insert into public.branch_inventory_settings(organization_id,branch_id,product_id,enabled)
    values(p_organization_id,p_branch_id,p_product_id,p_enabled)
    on conflict(organization_id,branch_id,product_id) do update set enabled=excluded.enabled,updated_at=now();
  return true;
end;
$$;
revoke all on function public.set_product_inventory_tracking(uuid,uuid,uuid,boolean) from public,anon;
grant execute on function public.set_product_inventory_tracking(uuid,uuid,uuid,boolean) to authenticated;

create or replace function public.record_inventory_change(
  p_movement_id uuid, p_product_id uuid, p_organization_id uuid, p_branch_id uuid,
  p_movement_type text, p_quantity_milli bigint, p_note text default ''
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_precision smallint;
  v_track_inventory boolean;
  v_step bigint;
  v_delta bigint;
  v_balance bigint;
  v_existing public.inventory_movements%rowtype;
begin
  if auth.uid() is null or not exists (
    select 1 from public.memberships m
    join public.permissions p on p.role=m.role and p.permission='inventory.manage'
    join public.organizations o on o.id=m.organization_id and o.status='active'
    join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id
      and (m.branch_id is null or m.branch_id=p_branch_id)
  ) then raise exception 'No tienes permiso para modificar inventario en esta sucursal' using errcode='42501'; end if;
  if p_movement_type is null or p_movement_type not in ('receive','waste','adjustment','count')
    or p_quantity_milli is null or p_quantity_milli < -1000000000000 or p_quantity_milli > 1000000000000 then
    raise exception 'Movimiento o cantidad inválidos';
  end if;
  select quantity_precision into v_precision from public.products
    where id=p_product_id and organization_id=p_organization_id and active and deleted_at is null
    for update;
  if not found then raise exception 'El producto no está habilitado para inventario'; end if;
  select * into v_existing from public.inventory_movements where id=p_movement_id;
  if found then
    if v_existing.organization_id<>p_organization_id or v_existing.branch_id<>p_branch_id
      or v_existing.product_id<>p_product_id or v_existing.movement_type<>p_movement_type
      or v_existing.request_quantity_milli is distinct from p_quantity_milli
      or v_existing.note is distinct from left(coalesce(p_note,''),500)
      or v_existing.actor_id<>auth.uid() then
      raise exception 'La clave del movimiento ya fue usada con otros datos';
    end if;
    select coalesce(sum(quantity_delta_milli),0)::bigint into v_balance from public.inventory_movements
      where product_id=p_product_id and organization_id=p_organization_id and branch_id=p_branch_id;
    return jsonb_build_object('movement_delta_milli',v_existing.quantity_delta_milli,'on_hand_milli',v_balance,'replayed',true);
  end if;
  select enabled into v_track_inventory from public.branch_inventory_settings
    where product_id=p_product_id and organization_id=p_organization_id and branch_id=p_branch_id;
  if not coalesce(v_track_inventory,false) then raise exception 'El producto no está habilitado para inventario en esta sucursal'; end if;
  v_step := power(10,3-v_precision)::bigint;
  if mod(abs(p_quantity_milli),v_step)<>0 then raise exception 'La cantidad supera la precisión configurada'; end if;
  if p_movement_type='receive' then
    if p_quantity_milli<=0 then raise exception 'La entrada debe ser mayor que cero'; end if;
    v_delta:=p_quantity_milli;
  elsif p_movement_type='waste' then
    if p_quantity_milli<=0 then raise exception 'La merma debe ser mayor que cero'; end if;
    v_delta:=-p_quantity_milli;
  elsif p_movement_type='adjustment' then
    if p_quantity_milli=0 then raise exception 'El ajuste no puede ser cero'; end if;
    v_delta:=p_quantity_milli;
  else
    if p_quantity_milli<0 then raise exception 'El conteo físico no puede ser negativo'; end if;
    select coalesce(sum(quantity_delta_milli),0)::bigint into v_balance from public.inventory_movements
      where product_id=p_product_id and organization_id=p_organization_id and branch_id=p_branch_id;
    v_delta:=p_quantity_milli-v_balance;
    if v_delta=0 then raise exception 'El conteo coincide con la existencia actual'; end if;
  end if;
  insert into public.inventory_movements(id,organization_id,branch_id,product_id,movement_type,quantity_delta_milli,request_quantity_milli,note,actor_id)
    values(p_movement_id,p_organization_id,p_branch_id,p_product_id,p_movement_type,v_delta,p_quantity_milli,left(coalesce(p_note,''),500),auth.uid());
  select coalesce(sum(quantity_delta_milli),0)::bigint into v_balance from public.inventory_movements
    where product_id=p_product_id and organization_id=p_organization_id and branch_id=p_branch_id;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'inventory.'||p_movement_type,'product',p_product_id,
      jsonb_build_object('quantity_delta_milli',v_delta,'on_hand_milli',v_balance,'note',left(coalesce(p_note,''),500)));
  return jsonb_build_object('movement_delta_milli',v_delta,'on_hand_milli',v_balance);
end;
$$;
revoke all on function public.record_inventory_change(uuid,uuid,uuid,uuid,text,bigint,text) from public,anon;
grant execute on function public.record_inventory_change(uuid,uuid,uuid,uuid,text,bigint,text) to authenticated;

create or replace function public.complete_sale_v3(
  p_sale_id uuid, p_organization_id uuid, p_branch_id uuid,
  p_items jsonb, p_payment_method text, p_received_cents bigint
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare
  v_result jsonb;
begin
  v_result:=public.complete_sale_v2(p_sale_id,p_organization_id,p_branch_id,p_items,p_payment_method,p_received_cents);
  if coalesce((v_result->>'replayed')::boolean,false) then return v_result; end if;
  insert into public.inventory_movements(organization_id,branch_id,product_id,sale_id,movement_type,quantity_delta_milli,actor_id,note)
    select p_organization_id,p_branch_id,p.id,p_sale_id,'sale',-sum((i.value->>'quantity_milli')::bigint),auth.uid(),'Venta '||p_sale_id::text
    from jsonb_array_elements(p_items) as i(value)
    join public.products p on p.id=(i.value->>'product_id')::uuid and p.organization_id=p_organization_id
    join public.branch_inventory_settings bis on bis.product_id=p.id and bis.organization_id=p.organization_id
      and bis.branch_id=p_branch_id and bis.enabled
    where p.organization_id=p_organization_id
    group by p.id
    on conflict(sale_id,product_id) where sale_id is not null and movement_type='sale' do nothing;
  return v_result;
end;
$$;
revoke all on function public.complete_sale_v3(uuid,uuid,uuid,jsonb,text,bigint) from public,anon;
grant execute on function public.complete_sale_v3(uuid,uuid,uuid,jsonb,text,bigint) to authenticated;
