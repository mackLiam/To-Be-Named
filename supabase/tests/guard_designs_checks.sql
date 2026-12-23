-- Behavioral checks for 0029_guard_designs.sql: only well-formed documents of a
-- sane size, visible to clients exactly while the product is, never writable by
-- them, gone with the product. Run by run_sql_checks.sh.

\set ON_ERROR_STOP 1
\set QUIET 1

create schema checks29;
grant usage on schema checks29 to anon, authenticated, service_role;

create function checks29.expect_error(p_sql text, p_state text) returns void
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

create function checks29.rows_affected(p_sql text) returns integer
language plpgsql as $$
declare
  v_count integer;
begin
  execute p_sql;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create function checks29.eq(p_actual anyelement, p_expected anyelement, p_label text) returns void
language plpgsql as $$
begin
  if p_actual is distinct from p_expected then
    raise exception 'check failed: % (expected %, got %)', p_label, p_expected, p_actual;
  end if;
  raise notice 'ok: %', p_label;
end;
$$;

grant execute on all functions in schema checks29 to anon, authenticated, service_role;

\set shown '29000000-1111-0000-0000-000000000001'
\set paused '29000000-1111-0000-0000-000000000002'
\set archived '29000000-1111-0000-0000-000000000003'
\set design '{"format":"forms.guard-design","version":1,"parts":[]}'

insert into public.products (id, name, slug, base_price_cents, availability, active) values
  (:'shown', 'Shown29', 'shown-29', 8900, 'coming_soon', true),
  (:'paused', 'Paused29', 'paused-29', 8900, 'paused', true),
  (:'archived', 'Archived29', 'archived-29', 8900, 'coming_soon', false);
insert into public.guard_designs (product_id, design) values
  (:'shown', :'design'), (:'paused', :'design'), (:'archived', :'design');

select checks29.expect_error(
  format('update public.guard_designs set design = %L where product_id = %L', d, :'shown'), '23514')
from unnest(array[
  '{}', '[]', 'null',
  '{"format":"other","version":1,"parts":[]}',
  '{"format":"forms.guard-design","version":"1","parts":[]}',
  '{"format":"forms.guard-design","version":2,"parts":[]}',
  '{"format":"forms.guard-design","version":1}',
  '{"format":"forms.guard-design","version":1,"parts":["' || repeat('A', 1000000) || '"]}'
]) d;

begin;
set local role anon;
select checks29.eq((select array_agg(product_id) from public.guard_designs), array[:'shown']::uuid[],
  'a visitor sees designs of shown products only');
select checks29.expect_error(
  format('insert into public.guard_designs values (%L, %L)', :'shown', :'design'), '42501');
rollback;

begin;
set local role authenticated;
select checks29.eq((select array_agg(product_id) from public.guard_designs), array[:'shown']::uuid[],
  'a customer sees designs of shown products only');
select checks29.expect_error(
  format('update public.guard_designs set design = %L', :'design'), '42501');
select checks29.expect_error('delete from public.guard_designs', '42501');
rollback;

begin;
set local role service_role;
select checks29.eq(checks29.rows_affected(
  format('update public.guard_designs set updated_at = now() where product_id = %L', :'paused')), 1,
  'the admin panel can replace a design');
rollback;

delete from public.products where id = :'archived';
select checks29.eq((select count(*)::int from public.guard_designs where product_id = :'archived'), 0,
  'a design goes with its product');
