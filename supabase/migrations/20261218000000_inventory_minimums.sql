alter table public.branch_inventory_settings
  add column minimum_quantity_milli bigint check (minimum_quantity_milli is null or minimum_quantity_milli >= 0);

create or replace view public.inventory_balances with (security_invoker=true) as
select p.organization_id, bp.branch_id, p.id as product_id, p.name, p.sku, p.unit,
  p.quantity_precision, bis.enabled as track_inventory,
  coalesce(sum(im.quantity_delta_milli),0)::bigint as on_hand_milli,
  bis.minimum_quantity_milli,
  bis.minimum_quantity_milli is not null
    and coalesce(sum(im.quantity_delta_milli),0)<bis.minimum_quantity_milli as is_low_stock
from public.products p
join public.branch_prices bp on bp.product_id=p.id and bp.organization_id=p.organization_id
join public.branch_inventory_settings bis on bis.product_id=p.id and bis.organization_id=p.organization_id
  and bis.branch_id=bp.branch_id and bis.enabled
left join public.inventory_movements im on im.product_id=p.id and im.organization_id=p.organization_id
  and im.branch_id=bp.branch_id
where p.deleted_at is null and p.active
group by p.organization_id,bp.branch_id,p.id,p.name,p.sku,p.unit,p.quantity_precision,
  bis.enabled,bis.minimum_quantity_milli;
grant select on public.inventory_balances to authenticated;

create or replace function public.set_product_inventory_minimum(
  p_product_id uuid,p_organization_id uuid,p_branch_id uuid,p_minimum_quantity_milli bigint
)
returns boolean language plpgsql security definer set search_path=public
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from public.memberships m
    join public.permissions p on p.role=m.role and p.permission='inventory.manage'
    join public.organizations o on o.id=m.organization_id and o.status='active'
    join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id
      and (m.branch_id is null or m.branch_id=p_branch_id)
  ) then raise exception 'No tienes permiso para cambiar mínimos de inventario' using errcode='42501'; end if;
  if p_minimum_quantity_milli is not null and (p_minimum_quantity_milli<0 or p_minimum_quantity_milli>1000000000000) then
    raise exception 'El mínimo debe ser una cantidad válida';
  end if;
  if not exists(select 1 from public.products where id=p_product_id and organization_id=p_organization_id
    and active and deleted_at is null) then raise exception 'Producto inválido'; end if;
  update public.branch_inventory_settings set minimum_quantity_milli=p_minimum_quantity_milli,updated_at=now()
    where organization_id=p_organization_id and branch_id=p_branch_id and product_id=p_product_id and enabled;
  if not found then raise exception 'Activa el seguimiento de inventario antes de definir el mínimo'; end if;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'inventory.minimum_changed','product',p_product_id,
      jsonb_build_object('minimum_quantity_milli',p_minimum_quantity_milli));
  return true;
end;
$$;
revoke all on function public.set_product_inventory_minimum(uuid,uuid,uuid,bigint) from public,anon;
grant execute on function public.set_product_inventory_minimum(uuid,uuid,uuid,bigint) to authenticated;
