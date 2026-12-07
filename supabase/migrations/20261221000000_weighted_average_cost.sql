create or replace function public.update_weighted_average_cost()
returns trigger language plpgsql security definer set search_path=public
as $$
declare
  v_branch uuid;
  v_on_hand bigint;
  v_previous_cost bigint;
  v_next_cost bigint;
  v_actor uuid;
begin
  select r.branch_id,r.received_by into v_branch,v_actor
    from public.purchase_receipts r where r.id=new.receipt_id and r.organization_id=new.organization_id;
  if v_branch is null then raise exception 'No se encontró la sucursal de la recepción'; end if;
  select coalesce(sum(im.quantity_delta_milli),0)::bigint into v_on_hand
    from public.inventory_movements im where im.organization_id=new.organization_id
      and im.branch_id=v_branch and im.product_id=new.product_id;
  select bp.cost_cents into v_previous_cost from public.branch_prices bp
    where bp.organization_id=new.organization_id and bp.branch_id=v_branch and bp.product_id=new.product_id
    for update;
  if not found then raise exception 'No existe un precio del producto para la sucursal'; end if;
  if v_previous_cost is null or v_on_hand<=0 then
    v_next_cost:=new.unit_cost_cents;
  else
    v_next_cost:=round((v_on_hand::numeric*v_previous_cost+new.quantity_milli::numeric*new.unit_cost_cents)
      /(v_on_hand::numeric+new.quantity_milli::numeric))::bigint;
  end if;
  update public.branch_prices set cost_cents=v_next_cost
    where organization_id=new.organization_id and branch_id=v_branch and product_id=new.product_id;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(new.organization_id,v_branch,v_actor,'purchase.weighted_cost_updated','product',new.product_id,
      jsonb_build_object('receipt_id',new.receipt_id,'previous_cost_cents',v_previous_cost,
        'unit_cost_cents',v_next_cost,'received_quantity_milli',new.quantity_milli));
  return new;
end;
$$;
revoke all on function public.update_weighted_average_cost() from public,anon,authenticated;
create trigger purchase_items_weighted_average_cost after insert on public.purchase_receipt_items
  for each row execute function public.update_weighted_average_cost();
