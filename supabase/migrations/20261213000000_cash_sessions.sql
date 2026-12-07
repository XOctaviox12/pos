create table public.cash_sessions (
  id uuid primary key,
  organization_id uuid not null references public.organizations(id),
  branch_id uuid not null references public.branches(id),
  opened_by uuid not null references auth.users(id),
  opened_at timestamptz not null default now(),
  opening_cents bigint not null check (opening_cents >= 0),
  status text not null default 'open' check (status in ('open','closed')),
  expected_cents bigint,
  counted_cents bigint,
  difference_cents bigint,
  closed_by uuid references auth.users(id),
  closed_at timestamptz,
  unique (id, organization_id),
  foreign key (branch_id, organization_id) references public.branches(id, organization_id)
);
create unique index cash_one_open_per_branch on public.cash_sessions(branch_id) where status='open';
create index cash_sessions_branch_opened on public.cash_sessions(organization_id,branch_id,opened_at desc);

create table public.cash_movements (
  id uuid primary key,
  organization_id uuid not null,
  branch_id uuid not null,
  session_id uuid not null,
  movement_type text not null check (movement_type in ('in','out')),
  amount_cents bigint not null check (amount_cents > 0),
  note text not null default '',
  actor_id uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (session_id, organization_id) references public.cash_sessions(id, organization_id),
  foreign key (branch_id, organization_id) references public.branches(id, organization_id)
);
create index cash_movements_session on public.cash_movements(session_id,created_at);

alter table public.sales add column cash_session_id uuid;
alter table public.sales add constraint sales_cash_session_fk foreign key (cash_session_id,organization_id)
  references public.cash_sessions(id,organization_id);
create index sales_cash_session_idx on public.sales(cash_session_id) where cash_session_id is not null;

alter table public.cash_sessions enable row level security;
alter table public.cash_movements enable row level security;
create policy cash_sessions_select on public.cash_sessions for select to authenticated
  using (public.has_branch_access(organization_id,branch_id));
create policy cash_movements_select on public.cash_movements for select to authenticated
  using (public.has_branch_access(organization_id,branch_id));
revoke all on public.cash_sessions,public.cash_movements from anon,authenticated;
grant select on public.cash_sessions,public.cash_movements to authenticated;

create or replace function public.open_cash_session(p_id uuid,p_organization_id uuid,p_branch_id uuid,p_opening_cents bigint)
returns public.cash_sessions language plpgsql security definer set search_path=public
as $$
declare v_session public.cash_sessions;
begin
  if auth.uid() is null or p_opening_cents is null or p_opening_cents<0 or p_opening_cents>9000000000000000
    or not exists (
      select 1 from public.memberships m
      join public.permissions p on p.role=m.role and p.permission='cash.shift'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
      where m.user_id=auth.uid() and m.organization_id=p_organization_id and (m.branch_id is null or m.branch_id=p_branch_id)
    ) then raise exception 'No tienes permiso para abrir caja en esta sucursal' using errcode='42501'; end if;
  insert into public.cash_sessions(id,organization_id,branch_id,opened_by,opening_cents)
    values(p_id,p_organization_id,p_branch_id,auth.uid(),p_opening_cents);
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'cash.opened','cash_session',p_id,jsonb_build_object('opening_cents',p_opening_cents));
  select * into v_session from public.cash_sessions where id=p_id;
  return v_session;
end;
$$;

create or replace function public.record_cash_movement(
  p_id uuid,p_session_id uuid,p_organization_id uuid,p_branch_id uuid,
  p_movement_type text,p_amount_cents bigint,p_note text default ''
)
returns public.cash_movements language plpgsql security definer set search_path=public
as $$
declare v_session public.cash_sessions; v_movement public.cash_movements;
begin
  if auth.uid() is null or p_movement_type is null or p_movement_type not in ('in','out') or p_amount_cents is null or p_amount_cents<=0
    or p_amount_cents>9000000000000000 or not exists (
      select 1 from public.memberships m
      join public.permissions p on p.role=m.role and p.permission='cash.shift'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
      where m.user_id=auth.uid() and m.organization_id=p_organization_id and (m.branch_id is null or m.branch_id=p_branch_id)
    ) then raise exception 'Movimiento de caja inválido o sin permiso' using errcode='42501'; end if;
  select * into v_session from public.cash_sessions where id=p_session_id and organization_id=p_organization_id and branch_id=p_branch_id for update;
  if not found or v_session.status<>'open' then raise exception 'El turno no está abierto'; end if;
  select * into v_movement from public.cash_movements where id=p_id for update;
  if found then
    if v_movement.session_id<>p_session_id or v_movement.organization_id<>p_organization_id or v_movement.branch_id<>p_branch_id
      or v_movement.movement_type<>p_movement_type or v_movement.amount_cents<>p_amount_cents
      or v_movement.note is distinct from left(coalesce(p_note,''),500) or v_movement.actor_id<>auth.uid() then
      raise exception 'La clave del movimiento ya fue usada con otros datos';
    end if;
    return v_movement;
  end if;
  insert into public.cash_movements(id,organization_id,branch_id,session_id,movement_type,amount_cents,note,actor_id)
    values(p_id,p_organization_id,p_branch_id,p_session_id,p_movement_type,p_amount_cents,left(coalesce(p_note,''),500),auth.uid())
    returning * into v_movement;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'cash.'||p_movement_type,'cash_movement',p_id,
      jsonb_build_object('session_id',p_session_id,'amount_cents',p_amount_cents,'note',left(coalesce(p_note,''),500)));
  return v_movement;
end;
$$;

create or replace function public.close_cash_session(p_session_id uuid,p_organization_id uuid,p_branch_id uuid,p_counted_cents bigint)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare v_session public.cash_sessions; v_expected numeric; v_difference bigint;
begin
  if auth.uid() is null or p_counted_cents is null or p_counted_cents<0 or p_counted_cents>9000000000000000
    or not exists (
      select 1 from public.memberships m
      join public.permissions p on p.role=m.role and p.permission='cash.shift'
      join public.organizations o on o.id=m.organization_id and o.status='active'
      join public.branches b on b.id=p_branch_id and b.organization_id=p_organization_id and b.deleted_at is null
      where m.user_id=auth.uid() and m.organization_id=p_organization_id and (m.branch_id is null or m.branch_id=p_branch_id)
    ) then raise exception 'No tienes permiso para cerrar caja o el conteo no es válido' using errcode='42501'; end if;
  select * into v_session from public.cash_sessions where id=p_session_id and organization_id=p_organization_id and branch_id=p_branch_id for update;
  if not found then raise exception 'El turno no existe'; end if;
  if v_session.status='closed' then
    if v_session.counted_cents=p_counted_cents then
      return jsonb_build_object('session_id',p_session_id,'expected_cents',v_session.expected_cents,
        'counted_cents',v_session.counted_cents,'difference_cents',v_session.difference_cents,'replayed',true);
    end if;
    raise exception 'El turno ya está cerrado con otro conteo';
  end if;
  select v_session.opening_cents
    + coalesce((select sum(sp.amount_cents) from public.sales s join public.sale_payments sp on sp.sale_id=s.id
      where s.cash_session_id=p_session_id and s.organization_id=p_organization_id and sp.method='cash'),0)
    + coalesce((select sum(case when cm.movement_type='in' then cm.amount_cents else -cm.amount_cents end)
      from public.cash_movements cm where cm.session_id=p_session_id),0)
    into v_expected;
  if v_expected<0 or v_expected>9000000000000000 then raise exception 'El efectivo esperado está fuera de rango'; end if;
  v_difference:=p_counted_cents-v_expected::bigint;
  update public.cash_sessions set status='closed',expected_cents=v_expected::bigint,counted_cents=p_counted_cents,
    difference_cents=v_difference,closed_by=auth.uid(),closed_at=now() where id=p_session_id;
  insert into public.audit_log(organization_id,branch_id,user_id,action,entity,entity_id,details)
    values(p_organization_id,p_branch_id,auth.uid(),'cash.closed','cash_session',p_session_id,
      jsonb_build_object('expected_cents',v_expected,'counted_cents',p_counted_cents,'difference_cents',v_difference));
  return jsonb_build_object('session_id',p_session_id,'expected_cents',v_expected,'counted_cents',p_counted_cents,'difference_cents',v_difference);
end;
$$;

create or replace function public.complete_sale_v4(
  p_sale_id uuid,p_organization_id uuid,p_branch_id uuid,p_cash_session_id uuid,
  p_items jsonb,p_payment_method text,p_received_cents bigint
)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare v_session public.cash_sessions; v_result jsonb; v_existing uuid;
begin
  select * into v_session from public.cash_sessions where id=p_cash_session_id and organization_id=p_organization_id
    and branch_id=p_branch_id for share;
  if not found then raise exception 'Turno de caja inválido'; end if;
  select cash_session_id into v_existing from public.sales where id=p_sale_id and organization_id=p_organization_id;
  if found then
    if v_existing is distinct from p_cash_session_id then raise exception 'La venta pertenece a otro turno'; end if;
    return public.complete_sale_v3(p_sale_id,p_organization_id,p_branch_id,p_items,p_payment_method,p_received_cents);
  end if;
  if v_session.status<>'open' then raise exception 'Abre un turno de caja para registrar ventas'; end if;
  v_result:=public.complete_sale_v3(p_sale_id,p_organization_id,p_branch_id,p_items,p_payment_method,p_received_cents);
  update public.sales set cash_session_id=p_cash_session_id where id=p_sale_id and organization_id=p_organization_id;
  return v_result;
end;
$$;

revoke all on function public.open_cash_session(uuid,uuid,uuid,bigint) from public,anon;
revoke all on function public.record_cash_movement(uuid,uuid,uuid,uuid,text,bigint,text) from public,anon;
revoke all on function public.close_cash_session(uuid,uuid,uuid,bigint) from public,anon;
revoke all on function public.complete_sale_v4(uuid,uuid,uuid,uuid,jsonb,text,bigint) from public,anon;
grant execute on function public.open_cash_session(uuid,uuid,uuid,bigint) to authenticated;
grant execute on function public.record_cash_movement(uuid,uuid,uuid,uuid,text,bigint,text) to authenticated;
grant execute on function public.close_cash_session(uuid,uuid,uuid,bigint) to authenticated;
grant execute on function public.complete_sale_v4(uuid,uuid,uuid,uuid,jsonb,text,bigint) to authenticated;
