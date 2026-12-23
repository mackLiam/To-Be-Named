-- Behavioral checks for 0030_cart_checkout.sql: several orders in one payment are
-- paid, expired and refunded together or one by one, and the amounts always add
-- up. Payments for one order are covered by orders_checkout_checks.sql and
-- order_ops_checks.sql. Run by run_sql_checks.sh.

\set ON_ERROR_STOP 1
\set QUIET 1

-- Rolled back at the end: later files count orders and jobs globally.
begin;

create schema checks30;
grant usage on schema checks30 to anon, authenticated, service_role;

create function checks30.expect_error(p_sql text, p_state text) returns void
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

create function checks30.rows_affected(p_sql text) returns integer
language plpgsql as $$
declare
  v_count integer;
begin
  execute p_sql;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create function checks30.eq(p_actual anyelement, p_expected anyelement, p_label text) returns void
language plpgsql as $$
begin
  if p_actual is distinct from p_expected then
    raise exception 'check failed: % (expected %, got %)', p_label, p_expected, p_actual;
  end if;
  raise notice 'ok: %', p_label;
end;
$$;

grant execute on all functions in schema checks30 to anon, authenticated, service_role;

\set ua '30000000-0000-0000-0000-00000000000a'
\set p1 '30000000-1111-0000-0000-000000000001'
\set p2 '30000000-1111-0000-0000-000000000002'
\set sl '30000000-2222-0000-0000-000000000001'
\set o1 '30000000-3333-0000-0000-000000000001'
\set o2 '30000000-3333-0000-0000-000000000002'
\set o3 '30000000-3333-0000-0000-000000000003'
\set e1 '30000000-3333-0000-0000-000000000011'
\set e2 '30000000-3333-0000-0000-000000000012'
\set c1 '30000000-3333-0000-0000-000000000021'
\set c2 '30000000-3333-0000-0000-000000000022'

insert into auth.users (id, email, is_anonymous) values (:'ua', 'cart.alpha@example.test', false);
insert into public.products (id, name, slug, base_price_cents, availability, cad_model) values
  (:'p1', 'Cart30a', 'cart-30a', 8900, 'available', '{"provider":"dry_run"}'),
  (:'p2', 'Cart30b', 'cart-30b', 5000, 'available', '{"provider":"dry_run"}');
insert into public.scans (id, user_id, leg, status) values (:'sl', :'ua', 'L', 'ready');
insert into public.measurements (scan_id, schema_version, extraction_version, "values", validated)
  values (:'sl', '1.0.0', 'x', '{}', true);
insert into public.orders
  (id, user_id, product_id, scan_id_left, amount_cents, stripe_checkout_session_id, checkout_size)
values
  (:'o1', :'ua', :'p1', :'sl', 8900, 'cs_30_pay', 3),
  (:'o2', :'ua', :'p1', :'sl', 8900, 'cs_30_pay', 3),
  (:'o3', :'ua', :'p2', :'sl', 5000, 'cs_30_pay', 3),
  (:'e1', :'ua', :'p1', :'sl', 8900, 'cs_30_exp', 2),
  (:'e2', :'ua', :'p2', :'sl', 5000, 'cs_30_exp', 2),
  (:'c1', :'ua', :'p1', :'sl', 8900, 'cs_30_cancel', 2),
  (:'c2', :'ua', :'p2', :'sl', 5000, 'cs_30_cancel', 2);
select checks30.expect_error(
  format('update public.orders set checkout_size = %s where id = %L', n, :'o1'), '23514')
from unnest(array[0, 7]) n;

-- Paid: 24499 charged for 22800 of guards (shipping and tax on top).
select checks30.eq(
  public.stripe_checkout_completed('evt_30_1', 'cs_30_pay', 'pi_30_1', 24499, 'usd', '{"line1":"x"}'),
  'applied', 'one payment pays the whole cart');
select checks30.eq(
  (select string_agg(status || ':' || amount_cents || ':' || stripe_payment_intent || ':' || (address->>'line1'), ' ' order by id)
     from public.orders where stripe_checkout_session_id = 'cs_30_pay'),
  'paid:9563:pi_30_1:x paid:9563:pi_30_1:x paid:5373:pi_30_1:x',
  'every order is paid, with its share of the charge');
select checks30.eq(
  (select sum(amount_cents)::int from public.orders where stripe_checkout_session_id = 'cs_30_pay'),
  24499, 'the shares add up to the charge');
select checks30.eq(
  (select count(distinct order_id)::int from public.pipeline_jobs
     where order_id in (:'o1', :'o2', :'o3') and step = 'generating_cad'),
  3, 'each order goes into production');
select checks30.eq(
  (select count(*)::int from public.audit_log where action = 'stripe.checkout.session.completed'
     and subject_id in (:'o1', :'o2', :'o3') and detail->>'payment_total_cents' = '24499'),
  3, 'each order is audited with the payment total');
select checks30.eq(
  public.stripe_checkout_completed('evt_30_1', 'cs_30_pay', 'pi_30_1', 24499, 'usd', null),
  'duplicate', 'a redelivered payment changes nothing');

-- Expired.
select checks30.eq(public.stripe_checkout_expired('evt_30_2', 'cs_30_exp'), 'applied', 'an abandoned cart expires');
select checks30.eq(
  (select string_agg(status, ',') from public.orders where stripe_checkout_session_id = 'cs_30_exp'),
  'cancelled,cancelled', 'all of its orders are cancelled');

-- One of two was cancelled by an admin while the customer was paying.
update public.orders set status = 'cancelled' where id = :'c1';
select checks30.eq(
  public.stripe_checkout_completed('evt_30_3', 'cs_30_cancel', 'pi_30_2', 13900, 'usd', null),
  'applied', 'the rest of the cart is still paid');
select checks30.eq(
  (select string_agg(status || ':' || amount_cents || ':' || (paid_at is not null), ' ' order by id)
     from public.orders where stripe_checkout_session_id = 'cs_30_cancel'),
  'cancelled:8900:true paid:5000:true', 'the cancelled one records the money to give back');

-- Refund one order of the cart.
select checks30.eq(
  public.record_order_refund(:'o3', 1, 'partial', 1000, 're_30a', 'succeeded', 'admin@example.test'),
  'recorded', 'part of one order is refunded');
select checks30.eq((select refunded_at is null from public.orders where id = :'o3'), true,
  'a partly refunded order is not marked refunded');
select checks30.eq(
  public.stripe_charge_refunded_amount('evt_30_4', 'pi_30_1', false, 1000), 'applied',
  'Stripe reports a partial refund of the payment');
select checks30.eq(
  (select count(*)::int from public.orders where stripe_payment_intent = 'pi_30_1'
     and (stripe_refunded_cents is not null or refunded_at is not null)),
  0, 'a partial refund of a shared payment is pinned on no order');
select checks30.eq(
  public.record_order_refund(:'o3', 2, 'full', 4373, 're_30b', 'succeeded', 'admin@example.test'),
  'recorded', 'the rest of it is refunded');
select checks30.eq(
  (select string_agg((refunded_at is not null)::text, ',' order by id) from public.orders
     where stripe_payment_intent = 'pi_30_1'),
  'false,false,true', 'only that order is marked refunded');

-- Everything goes back.
select checks30.eq(
  public.stripe_charge_refunded_amount('evt_30_5', 'pi_30_1', true, 24499), 'applied',
  'Stripe reports the whole payment refunded');
select checks30.eq(
  (select bool_and(refunded_at is not null and stripe_refunded_cents = amount_cents)
     from public.orders where stripe_payment_intent = 'pi_30_1'),
  true, 'every order of it is marked refunded, each for its own amount');

set local role authenticated;
select checks30.expect_error(format('select public.%s', f), '42501')
from unnest(array[
  'stripe_checkout_completed(''e'', ''s'', ''p'', 1, ''usd'', null)',
  'stripe_checkout_expired(''e'', ''s'')',
  'stripe_charge_refunded_amount(''e'', ''p'', true, 1)',
  'stripe_charge_refunded(''e'', ''p'', true)'
]) f;
rollback;
