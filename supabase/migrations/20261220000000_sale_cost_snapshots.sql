alter table public.sale_items
  add column unit_cost_cents bigint check (unit_cost_cents is null or unit_cost_cents >= 0);
alter table public.sale_items add column tax_included boolean;

create or replace function public.snapshot_sale_item_cost()
returns trigger language plpgsql security definer set search_path=public
as $$
declare v_branch uuid;
begin
  select branch_id into v_branch from public.sales
    where id=new.sale_id and organization_id=new.organization_id;
  if v_branch is null then raise exception 'La venta de la partida no existe'; end if;
  select bp.cost_cents into new.unit_cost_cents
    from public.branch_prices bp
    where bp.organization_id=new.organization_id and bp.branch_id=v_branch and bp.product_id=new.product_id
    for share;
  return new;
end;
$$;
revoke all on function public.snapshot_sale_item_cost() from public,anon,authenticated;
create trigger sale_items_snapshot_cost before insert on public.sale_items
  for each row execute function public.snapshot_sale_item_cost();

create or replace function public.snapshot_sale_item_tax_mode()
returns trigger language plpgsql security definer set search_path=public
as $$
begin
  select coalesce(t.included_in_price,false) into new.tax_included
    from public.product_taxes pt join public.taxes t on t.id=pt.tax_id and t.organization_id=pt.organization_id
    where pt.organization_id=new.organization_id and pt.product_id=new.product_id and t.deleted_at is null;
  if not found then new.tax_included:=false; end if;
  return new;
end;
$$;
revoke all on function public.snapshot_sale_item_tax_mode() from public,anon,authenticated;
create trigger sale_items_snapshot_tax_mode before update of tax_cents on public.sale_items
  for each row execute function public.snapshot_sale_item_tax_mode();
