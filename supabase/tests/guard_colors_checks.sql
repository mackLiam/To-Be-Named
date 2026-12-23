-- Behavioral checks for 0027_guard_colors.sql: defaults and bounds, clients can
-- read what is offered and what they ordered but write neither, a remake keeps
-- the original's colors, and the data export carries them. Run by
-- run_sql_checks.sh.

\set ON_ERROR_STOP 1
\set QUIET 1

create schema checks27;
grant usage on schema checks27 to anon, authenticated, service_role;

create function checks27.expect_error(p_sql text, p_state text) returns void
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

create function checks27.rows_affected(p_sql text) returns integer
language plpgsql as $$
declare
  v_count integer;
begin
  execute p_sql;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create function checks27.eq(p_actual anyelement, p_expected anyelement, p_label text) returns void
language plpgsql as $$
begin
  if p_actual is distinct from p_expected then
    raise exception 'check failed: % (expected %, got %)', p_label, p_expected, p_actual;
  end if;
  raise notice 'ok: %', p_label;
end;
$$;

grant execute on all functions in schema checks27 to anon, authenticated, service_role;

\set ua '27000000-0000-0000-0000-00000000000a'
\set ub '27000000-0000-0000-0000-00000000000b'
\set p '27000000-1111-0000-0000-000000000001'
\set sl '27000000-2222-0000-0000-000000000001'
\set o1 '27000000-3333-0000-0000-000000000001'
\set o2 '27000000-3333-0000-0000-000000000002'
\set offered '[{"id":"shell","name":"Shell","colors":[{"id":"black","name":"Black","hex":"#111111"}]}]'
\set picked '[{"part":"shell","part_name":"Shell","color":"black","color_name":"Black","hex":"#111111"}]'

insert into auth.users (id, email, is_anonymous) values
  (:'ua', 'colors.alpha@example.test', false),
  (:'ub', 'colors.beta@example.test', false);
insert into public.products (id, name, slug, base_price_cents, availability, cad_model)
  values (:'p', 'Colors27', 'colors-27', 8900, 'available', '{"provider":"dry_run"}');
insert into public.scans (id, user_id, leg, status) values (:'sl', :'ua', 'L', 'ready');
insert into public.measurements (scan_id, schema_version, extraction_version, "values", validated)
  values (:'sl', '1.0.0', 'x', '{}', true);

select checks27.eq((select color_options from public.products where id = :'p'), '[]'::jsonb,
  'a product offers no colors until the admin adds some');
select checks27.expect_error(
  format('update public.products set color_options = %L where id = %L', '{}', :'p'), '23514');
select checks27.expect_error(
  format('update public.products set color_options = null where id = %L', :'p'), '23502');
select checks27.expect_error(
  format('update public.products set color_options = to_jsonb(array[repeat(%L, 20000)]) where id = %L', 'x', :'p'),
  '23514');
update public.products set color_options = :'offered' where id = :'p';

insert into public.orders
  (id, user_id, product_id, scan_id_left, status, amount_cents, stripe_payment_intent, colors)
values
  (:'o1', :'ua', :'p', :'sl', 'delivered', 8900, 'pi_colors27_1', :'picked'),
  (:'o2', :'ua', :'p', :'sl', 'delivered', 8900, 'pi_colors27_2', null);
select checks27.expect_error(
  format('update public.orders set colors = %L where id = %L', '"black"', :'o1'), '23514');

-- Withdrawing the color leaves the order as it was sold, and a remake of it
-- still copies the original.
update public.products set color_options = '[]' where id = :'p';
select public.create_order_remake(o, 'print_defect', null, 'both', 'admin@example.test')
  from unnest(array[:'o1', :'o2']::uuid[]) o;
select checks27.eq(
  (select colors from public.orders where remake_of = :'o1'),
  :'picked'::jsonb, 'a remake keeps the colors of the order it replaces');
select checks27.eq(
  (select colors from public.orders where remake_of = :'o2'),
  null::jsonb, 'a remake of an order without colors has none');
update public.products set color_options = :'offered' where id = :'p';

-- Clients: read, never write.
begin;
set local role anon;
select checks27.eq((select color_options from public.products where id = :'p'), :'offered'::jsonb,
  'a visitor sees the colors on offer');
rollback;

begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'ua', 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', :'ua', true);
select checks27.eq((select colors from public.orders where id = :'o1'), :'picked'::jsonb,
  'a customer sees the colors they ordered');
select checks27.eq(checks27.rows_affected(
  format('update public.orders set colors = null where id = %L', :'o1')), 0,
  'a customer cannot change ordered colors');
select checks27.eq(checks27.rows_affected(
  format('update public.products set color_options = %L where id = %L', '[]', :'p')), 0,
  'a customer cannot change what is offered');
select checks27.eq(
  (select count(*)::int from jsonb_array_elements(public.export_my_data() -> 'orders') o
    where o -> 'colors' = :'picked'::jsonb), 2,
  'the data export carries ordered colors');
rollback;

begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'ub', 'role', 'authenticated')::text, true);
select set_config('request.jwt.claim.sub', :'ub', true);
select checks27.eq((select count(*)::int from public.orders where id = :'o1'), 0,
  'another customer sees nothing');
rollback;
