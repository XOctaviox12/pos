create table public.proto_sales (
  id uuid primary key,
  total_cents integer not null,
  created_at timestamptz not null,
  received_at timestamptz not null default now()
);

alter table public.proto_sales enable row level security;

create or replace function public.sync_push(p_sales jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inserted integer := 0;
begin
  with incoming as (
    select
      (e->>'id')::uuid as id,
      (e->>'total_cents')::integer as total_cents,
      (e->>'created_at')::timestamptz as created_at
    from jsonb_array_elements(p_sales) as e
  ),
  ins as (
    insert into public.proto_sales (id, total_cents, created_at)
    select id, total_cents, created_at from incoming
    on conflict (id) do nothing
    returning 1
  )
  select count(*) into v_inserted from ins;

  return jsonb_build_object(
    'received', jsonb_array_length(p_sales),
    'inserted', v_inserted
  );
end;
$$;

grant execute on function public.sync_push(jsonb) to anon;
