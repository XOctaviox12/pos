-- Búsqueda y paginación acotadas al negocio/sucursal y al permiso efectivo del usuario.
create index if not exists orders_branch_created_page
  on public.orders(organization_id, branch_id, created_at desc, id desc);

create or replace function public.search_branch_orders(
  p_organization_id uuid,
  p_branch_id uuid,
  p_query text default '',
  p_status text default 'all',
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_query text;
  v_total bigint;
  v_orders jsonb;
begin
  if auth.uid() is null or not exists (
    select 1
    from public.memberships m
    join public.permissions p on p.role = m.role
      and p.permission in ('orders.take', 'kitchen.view')
    join public.organizations o on o.id = m.organization_id and o.status = 'active'
    join public.branches b on b.id = p_branch_id
      and b.organization_id = p_organization_id and b.deleted_at is null
    where m.user_id = auth.uid()
      and m.organization_id = p_organization_id
      and (m.branch_id is null or m.branch_id = p_branch_id)
  ) then
    raise exception 'No tienes permiso para consultar comandas de esta sucursal' using errcode = '42501';
  end if;

  if p_status is null or p_status not in ('all','active','submitted','preparing','ready','served','cancelled','paid')
    or p_limit is null or p_limit not between 1 and 100
    or p_offset is null or p_offset not between 0 and 1000000
    or char_length(coalesce(p_query,'')) > 100 then
    raise exception 'Filtros o paginación inválidos';
  end if;

  -- Escapa comodines para que %, _ y \ se busquen como texto literal.
  v_query := replace(replace(replace(lower(btrim(coalesce(p_query,''))), E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_');

  select count(*) into v_total
  from public.orders o
  where o.organization_id = p_organization_id
    and o.branch_id = p_branch_id
    and (p_status = 'all'
      or (p_status = 'active' and o.status in ('submitted','preparing','ready'))
      or o.status = p_status)
    and (v_query = '' or
      o.id::text ilike ('%' || v_query || '%') escape E'\\' or
      o.table_label ilike ('%' || v_query || '%') escape E'\\' or
      o.customer_name ilike ('%' || v_query || '%') escape E'\\' or
      o.notes ilike ('%' || v_query || '%') escape E'\\');

  select coalesce(jsonb_agg(page.order_data order by page.created_at desc, page.id desc), '[]'::jsonb)
    into v_orders
  from (
    select o.id, o.created_at,
      jsonb_build_object(
        'id', o.id,
        'organization_id', o.organization_id,
        'branch_id', o.branch_id,
        'order_type', o.order_type,
        'table_label', o.table_label,
        'customer_name', o.customer_name,
        'notes', o.notes,
        'status', o.status,
        'created_by', o.created_by,
        'created_at', o.created_at,
        'cancel_reason', o.cancel_reason,
        'checkout_sale_id', o.checkout_sale_id,
        'sale_id', o.sale_id,
        'payment_status', o.payment_status,
        'paid_at', o.paid_at,
        'revision', o.revision,
        'items', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', oi.id,
            'product_id', oi.product_id,
            'product_name', oi.product_name,
            'sku', oi.sku,
            'unit', oi.unit,
            'quantity_precision', oi.quantity_precision,
            'quantity_milli', oi.quantity_milli,
            'unit_price_cents', oi.unit_price_cents,
            'note', oi.note,
            'product_updated_at', oi.product_updated_at,
            'price_updated_at', oi.price_updated_at,
            'tax_id', oi.tax_id,
            'tax_rate_basis_points', oi.tax_rate_basis_points,
            'tax_included_in_price', oi.tax_included_in_price,
            'tax_updated_at', oi.tax_updated_at,
            'tax_link_updated_at', oi.tax_link_updated_at
          ) order by oi.created_at, oi.id)
          from public.order_items oi
          where oi.order_id = o.id
            and oi.organization_id = o.organization_id
            and oi.branch_id = o.branch_id
        ), '[]'::jsonb)
      ) as order_data
    from public.orders o
    where o.organization_id = p_organization_id
      and o.branch_id = p_branch_id
      and (p_status = 'all'
        or (p_status = 'active' and o.status in ('submitted','preparing','ready'))
        or o.status = p_status)
      and (v_query = '' or
        o.id::text ilike ('%' || v_query || '%') escape E'\\' or
        o.table_label ilike ('%' || v_query || '%') escape E'\\' or
        o.customer_name ilike ('%' || v_query || '%') escape E'\\' or
        o.notes ilike ('%' || v_query || '%') escape E'\\')
    order by o.created_at desc, o.id desc
    offset p_offset limit p_limit
  ) page;

  return jsonb_build_object('orders', v_orders, 'total_count', v_total,
    'limit', p_limit, 'offset', p_offset);
end;
$$;

revoke all on function public.search_branch_orders(uuid,uuid,text,text,integer,integer) from public, anon;
grant execute on function public.search_branch_orders(uuid,uuid,text,text,integer,integer) to authenticated;
