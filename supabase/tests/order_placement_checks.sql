-- Behavioral checks for 0032_order_placement.sql: only a placement a guard may have is
-- stored, a remake keeps it, its owner reads it and cannot change it, and the data
-- export carries it. Run by run_sql_checks.sh.

\set ON_ERROR_STOP 1
\set QUIET 1

create schema checks32;
grant usage on schema checks32 to anon, authenticated, service_role;

create function checks32.expect_error(p_sql text, p_state text) returns void
language plpgsql as $$
begin
  execute p_sql;
  raise exception 'expected SQLSTATE % but succeeded: %', p_state, p_sql;
exception when others then
  if sqlstate <> p_state then
    raise exception 'expected SQLSTATE %, got % (%): %', p_state, sqlstate, sqlerrm, p_sql;
  end if;
end;
$$;

create function checks32.rows_affected(p_sql text) returns integer
language plpgsql as $$
declare
  v_count integer;
begin
  execute p_sql;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create function checks32.eq(p_actual anyelement, p_expected anyelement, p_label text) returns void
language plpgsql as $$
begin
  if p_actual is distinct from p_expected then
    raise exception 'check failed: % (expected %, got %)', p_label, p_expected, p_actual;
  end if;
  raise notice 'ok: %', p_label;
end;
$$;

grant execute on all functions in schema checks32 to anon, authenticated, service_role;

\set ua '32000000-0000-0000-0000-00000000000a'
\set ub '32000000-0000-0000-0000-00000000000b'
\set p '32000000-1111-0000-0000-000000000001'
\set sl '32000000-2222-0000-0000-000000000001'
\set o1 '32000000-3333-0000-0000-000000000001'
\set placed '{"size":0.8,"up":0.05,"around":-0.1}'

select checks32.eq(public.is_guard_placement(v::jsonb), ok, v) from (values
  ('{"size":0.8,"up":0.05,"around":-0.1}', true),
  ('{"size":1.15,"up":0.105,"around":0.35}', true),
  ('{"size":0.6,"up":-0.24,"around":-0.35}', true),
  ('{"size":0.6,"up":0.27,"around":0}', true),
  ('{"size":0.5,"up":0,"around":0}', false),
  ('{"size":1.2,"up":0,"around":0}', false),
  ('{"size":1,"up":0.2,"around":0}', false),
  ('{"size":1,"up":-0.2,"around":0}', false),
  ('{"size":1,"up":0,"around":0.5}', false),
  ('{"size":0.8,"up":0}', false),
  ('{"size":"0.8","up":0,"around":0}', false),
  ('{"size":null,"up":0,"around":0}', false),
  ('{"size":0.8,"up":0,"around":0,"note":"x"}', false),
  ('[1,0,0]', false),
  ('null', false)) t(v, ok);

insert into auth.users (id, email, is_anonymous) values
  (:'ua', 'placement.alpha@example.test', false),
  (:'ub', 'placement.beta@example.test', false);
insert into public.products (id, name, slug, base_price_cents, availability, cad_model)
  values (:'p', 'Placement32', 'placement-32', 8900, 'available', '{"provider":"dry_run"}');
insert into public.scans (id, user_id, leg, status) values (:'sl', :'ua', 'L', 'ready');
insert into public.measurements (scan_id, schema_version, extraction_version, "values", validated)
  values (:'sl', '1.0.0', 'x', '{}', true);
insert into public.orders
  (id, user_id, product_id, scan_id_left, status, amount_cents, stripe_payment_intent, placement)
values (:'o1', :'ua', :'p', :'sl', 'delivered', 8900, 'pi_placement32_1', :'placed');

select checks32.expect_error(
  format('update public.orders set placement = %L where id = %L', '{"size":9,"up":0,"around":0}', :'o1'),
  '23514');

select public.create_order_remake(:'o1', 'print_defect', null, 'both', 'admin@example.test');
select checks32.eq(
  (select placement from public.orders where remake_of = :'o1'),
  :'placed'::jsonb, 'a remake sits where the guard it replaces did');

begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'ua', 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', :'ua', true);
select checks32.eq((select placement from public.orders where id = :'o1'), :'placed'::jsonb,
  'a customer sees where they put it');
select checks32.eq(checks32.rows_affected(
  format('update public.orders set placement = null where id = %L', :'o1')), 0,
  'a customer cannot change it once ordered');
select checks32.eq(
  (select count(*)::int from jsonb_array_elements(public.export_my_data() -> 'orders') o
    where o -> 'placement' = :'placed'::jsonb), 2,
  'the data export carries it');
rollback;

begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'ub', 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', :'ub', true);
select checks32.eq((select count(*)::int from public.orders where id = :'o1'), 0,
  'another customer sees nothing');
rollback;
