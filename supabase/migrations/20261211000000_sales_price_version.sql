-- Prevent offline sales from silently accepting a branch price changed since catalog sync.
create or replace function public.complete_sale_v2(
  p_sale_id uuid,
  p_organization_id uuid,
  p_branch_id uuid,
  p_items jsonb,
  p_payment_method text,
  p_received_cents bigint
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_item jsonb;
  v_current_price_updated_at timestamptz;
  v_current_product_updated_at timestamptz;
  v_product_id uuid;
begin
  if auth.uid() is null or not exists (
    select 1 from public.memberships m
    join public.permissions p on p.role=m.role and p.permission='sales.create'
    join public.organizations o on o.id=m.organization_id and o.status='active'
    join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
    where m.user_id=auth.uid() and m.organization_id=p_organization_id
      and (m.branch_id is null or m.branch_id=p_branch_id)
  ) then raise exception 'No tienes permiso para vender en esta sucursal' using errcode='42501'; end if;
  -- Existing requests remain idempotent even if prices changed after the original commit.
  if exists (select 1 from public.sales where id=p_sale_id) then
    return public.complete_sale(p_sale_id,p_organization_id,p_branch_id,p_items,p_payment_method,p_received_cents);
  end if;
  if p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 200 then
    raise exception 'La venta debe incluir de 1 a 200 productos';
  end if;
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_product_id := (v_item->>'product_id')::uuid;
    select bp.updated_at,p.updated_at into v_current_price_updated_at,v_current_product_updated_at
      from public.products p
      join public.branch_prices bp on bp.product_id=p.id and bp.organization_id=p.organization_id
      where p.id=v_product_id and p.organization_id=p_organization_id and p.active and p.deleted_at is null
        and bp.branch_id=p_branch_id
      for share of p,bp;
    if not found then raise exception 'Producto no disponible en esta sucursal'; end if;
    if v_item->>'price_updated_at' is null
      or (v_item->>'price_updated_at')::timestamptz is distinct from v_current_price_updated_at then
      raise exception 'El precio de un producto cambió; actualiza el catálogo y revisa la venta';
    end if;
    if v_item->>'product_updated_at' is null
      or (v_item->>'product_updated_at')::timestamptz is distinct from v_current_product_updated_at then
      raise exception 'Un producto cambió; actualiza el catálogo y revisa la venta';
    end if;
  end loop;
  -- Locks held above keep the validated price version stable through the insert.
  return public.complete_sale(p_sale_id,p_organization_id,p_branch_id,p_items,p_payment_method,p_received_cents);
end;
$$;
revoke all on function public.complete_sale_v2(uuid,uuid,uuid,jsonb,text,bigint) from public, anon;
grant execute on function public.complete_sale_v2(uuid,uuid,uuid,jsonb,text,bigint) to authenticated;
