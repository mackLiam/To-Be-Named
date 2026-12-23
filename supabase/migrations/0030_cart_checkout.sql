-- 0030_cart_checkout.sql
-- A cart: one Stripe payment for several orders (docs/DESIGN.md 7a.7). An order
-- stays what it was, one guard or pair to make, ship and support; orders bought
-- together share a Checkout Session and a payment intent.
--
--   - Both Stripe ids stop being unique on orders. checkout_size says how many
--     orders the payment covers.
--   - The webhook RPCs (0013, 0025) apply to every order of the payment, all in
--     one transaction. Names, arguments and results are unchanged, and a payment
--     for one order behaves exactly as before.
--   - What was charged (tax, shipping and codes included) is split over the orders
--     by price, so the orders always add up to the charge and each can be refunded
--     on its own.
--   - Stripe reports refunds per payment, not per order. For a shared payment the
--     webhook therefore only acts when all of it went back; a single order's
--     refunds are counted from the admin ledger (order_refunds).
--
-- Exercised by supabase/tests/cart_checkout_checks.sql.

alter table public.orders
  drop constraint orders_stripe_checkout_session_id_key,
  drop constraint orders_stripe_payment_intent_key,
  -- 6 is MAX_CHECKOUT_ITEMS in packages/shared/src/checkout.ts.
  add column checkout_size smallint not null default 1
    constraint orders_checkout_size_range check (checkout_size between 1 and 6);

create index orders_stripe_checkout_session_id_idx
  on public.orders(stripe_checkout_session_id) where stripe_checkout_session_id is not null;
create index orders_stripe_payment_intent_idx
  on public.orders(stripe_payment_intent) where stripe_payment_intent is not null;

comment on column public.orders.checkout_size is
  'How many orders were bought in the same Stripe payment, this one included (0030). Set by the checkout endpoint.';
comment on column public.orders.stripe_checkout_session_id is
  'Stripe Checkout Session id (cs_...). Orders bought together share it (0030). The completed/expired webhooks find the orders by it.';

create or replace function public.stripe_checkout_completed(
  p_event_id text,
  p_session_id text,
  p_payment_intent text,
  p_amount_cents integer,
  p_currency text,
  p_address jsonb
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders;
  v_product_currency text;
  v_count integer := 0;
  v_expected bigint;
  v_seen integer := 0;
  v_left integer := p_amount_cents;
  v_share integer;
  v_applied boolean;
  v_outcome text := 'ignored';
begin
  insert into public.stripe_events (id, type)
  values (p_event_id, 'checkout.session.completed')
  on conflict (id) do nothing;
  if not found then
    return 'duplicate';
  end if;

  perform 1 from public.orders
    where stripe_checkout_session_id = p_session_id order by id for update;
  select count(*), sum(amount_cents) into v_count, v_expected
    from public.orders where stripe_checkout_session_id = p_session_id;

  if v_count = 0 then
    insert into public.audit_log (actor, action, subject_table, subject_id, detail)
    values ('stripe-webhook', 'stripe.checkout.session.completed', 'orders', null,
      jsonb_build_object('event_id', p_event_id, 'outcome', v_outcome,
        'session_id', p_session_id, 'charged_amount_cents', p_amount_cents,
        'charged_currency', p_currency));
    return v_outcome;
  end if;

  for v_order in
    select * from public.orders where stripe_checkout_session_id = p_session_id order by id
  loop
    v_seen := v_seen + 1;
    -- The last order takes the remainder, so the shares add up to the charge.
    v_share := case
      when v_seen = v_count then v_left
      when coalesce(v_expected, 0) = 0 then p_amount_cents / v_count
      else (p_amount_cents::bigint * coalesce(v_order.amount_cents, 0) / v_expected)::integer
    end;
    v_left := v_left - v_share;
    v_applied := false;

    if v_order.status = 'pending_payment' then
      -- orders_enqueue_cad (0008) fires on this update; if it raises, the whole
      -- call (including the ledger row) rolls back and Stripe retries.
      update public.orders
        set status = 'paid',
            paid_at = now(),
            amount_cents = v_share,
            stripe_payment_intent = p_payment_intent,
            address = p_address
        where id = v_order.id;
      v_applied := true;
      v_outcome := 'applied';
    elsif v_order.status = 'cancelled' and v_order.stripe_payment_intent is null then
      -- Paid after an admin or account deletion cancelled the pending order:
      -- the customer was charged, so record the payment where the admin
      -- refund path looks for it. Status stays cancelled; no CAD runs.
      update public.orders
        set paid_at = now(),
            amount_cents = v_share,
            stripe_payment_intent = p_payment_intent
        where id = v_order.id;
    end if;

    select currency into v_product_currency from public.products where id = v_order.product_id;
    insert into public.audit_log (actor, action, subject_table, subject_id, detail)
    values ('stripe-webhook', 'stripe.checkout.session.completed', 'orders', v_order.id,
      jsonb_build_object(
        'event_id', p_event_id,
        'outcome', case when v_applied then 'applied' else 'ignored' end,
        'session_id', p_session_id,
        'order_status', v_order.status,
        'needs_refund', v_order.status = 'cancelled',
        'expected_amount_cents', v_order.amount_cents,
        'charged_amount_cents', v_share,
        'expected_currency', v_product_currency,
        'charged_currency', p_currency)
      || case when v_count > 1
           then jsonb_build_object('payment_total_cents', p_amount_cents, 'orders_in_payment', v_count)
           else '{}'::jsonb end);
  end loop;

  return v_outcome;
end;
$$;

comment on function public.stripe_checkout_completed(text, text, text, integer, text, jsonb) is
  'Webhook: checkout.session.completed. Idempotent on p_event_id. Every pending_payment order of the session -> paid (enqueues CAD via orders_enqueue_cad), the charge split by price. Service role only.';

create or replace function public.stripe_checkout_expired(p_event_id text, p_session_id text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders;
  v_outcome text := 'ignored';
begin
  insert into public.stripe_events (id, type)
  values (p_event_id, 'checkout.session.expired')
  on conflict (id) do nothing;
  if not found then
    return 'duplicate';
  end if;

  for v_order in
    select * from public.orders
      where stripe_checkout_session_id = p_session_id order by id for update
  loop
    if v_order.status = 'pending_payment' then
      update public.orders set status = 'cancelled' where id = v_order.id;
      v_outcome := 'applied';
    end if;
    insert into public.audit_log (actor, action, subject_table, subject_id, detail)
    values ('stripe-webhook', 'stripe.checkout.session.expired', 'orders', v_order.id,
      jsonb_build_object(
        'event_id', p_event_id,
        'outcome', case when v_order.status = 'pending_payment' then 'applied' else 'ignored' end,
        'session_id', p_session_id,
        'order_status', v_order.status));
  end loop;

  -- FOUND after a loop says whether it ran at all.
  if not found then
    insert into public.audit_log (actor, action, subject_table, subject_id, detail)
    values ('stripe-webhook', 'stripe.checkout.session.expired', 'orders', null,
      jsonb_build_object('event_id', p_event_id, 'outcome', v_outcome, 'session_id', p_session_id));
  end if;
  return v_outcome;
end;
$$;

comment on function public.stripe_checkout_expired(text, text) is
  'Webhook: checkout.session.expired. Idempotent on p_event_id. Every pending_payment order of the session -> cancelled. Service role only.';

create or replace function public.stripe_charge_refunded_amount(
  p_event_id text,
  p_payment_intent text,
  p_fully_refunded boolean,
  p_amount_refunded_cents integer
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders;
  v_outcome text := 'ignored';
  v_total integer := case when p_amount_refunded_cents >= 0 then p_amount_refunded_cents end;
begin
  insert into public.stripe_events (id, type)
  values (p_event_id, 'charge.refunded')
  on conflict (id) do nothing;
  if not found then
    return 'duplicate';
  end if;

  for v_order in
    select * from public.orders
      where stripe_payment_intent = p_payment_intent order by id for update
  loop
    v_outcome := 'applied';
    if v_order.checkout_size = 1 then
      update public.orders
        set refunded_at = case when p_fully_refunded then coalesce(refunded_at, now()) else refunded_at end,
            -- Events can arrive out of order; the total only ever grows.
            stripe_refunded_cents = case
              when v_total is null then stripe_refunded_cents
              else greatest(coalesce(stripe_refunded_cents, 0), v_total)
            end
        where id = v_order.id;
    elsif p_fully_refunded then
      update public.orders
        set refunded_at = coalesce(refunded_at, now()),
            stripe_refunded_cents = amount_cents
        where id = v_order.id;
    end if;
    insert into public.audit_log (actor, action, subject_table, subject_id, detail)
    values ('stripe-webhook', 'stripe.charge.refunded', 'orders', v_order.id,
      jsonb_build_object(
        'event_id', p_event_id,
        'outcome', v_outcome,
        'payment_intent', p_payment_intent,
        'fully_refunded', p_fully_refunded,
        'amount_refunded_cents', p_amount_refunded_cents,
        'order_status', v_order.status)
      || case when v_order.checkout_size > 1
           then jsonb_build_object('orders_in_payment', v_order.checkout_size)
           else '{}'::jsonb end);
  end loop;

  if not found then
    insert into public.audit_log (actor, action, subject_table, subject_id, detail)
    values ('stripe-webhook', 'stripe.charge.refunded', 'orders', null,
      jsonb_build_object('event_id', p_event_id, 'outcome', v_outcome,
        'payment_intent', p_payment_intent, 'fully_refunded', p_fully_refunded,
        'amount_refunded_cents', p_amount_refunded_cents));
  end if;
  return v_outcome;
end;
$$;

comment on function public.stripe_charge_refunded_amount(text, text, boolean, integer) is
  'Webhook: charge.refunded. Idempotent on p_event_id. Full refund stamps refunded_at on every order of the payment. The cumulative amount is a high-water mark, kept only when the payment was for one order. Never changes status. Service role only.';

-- 0013's version, unused since 0025, would stamp one order of a shared payment.
create or replace function public.stripe_charge_refunded(
  p_event_id text,
  p_payment_intent text,
  p_fully_refunded boolean
)
returns text
language sql
security definer
set search_path = public
as $$
  select public.stripe_charge_refunded_amount(p_event_id, p_payment_intent, p_fully_refunded, null);
$$;

-- 0025's body plus the refunded_at stamp for shared payments.
create or replace function public.record_order_refund(
  p_order_id uuid,
  p_seq integer,
  p_kind text,
  p_amount_cents integer,
  p_stripe_refund_id text,
  p_stripe_status text,
  p_actor text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_seq integer := p_seq;
begin
  if nullif(btrim(coalesce(p_actor, '')), '') is null then
    raise exception 'actor is required' using errcode = 'invalid_parameter_value';
  end if;

  -- Serializes refunds of one order, so the seq and duplicate checks below
  -- see rows committed by a racing call.
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'order % not found', p_order_id using errcode = 'no_data_found';
  end if;
  if v_order.stripe_payment_intent is null then
    raise exception 'order % has no Stripe payment', p_order_id using errcode = 'check_violation';
  end if;

  if exists (select 1 from public.order_refunds where stripe_refund_id = p_stripe_refund_id) then
    return 'duplicate';
  end if;

  -- A different refund already holds this seq (two keys raced, for example a
  -- full and a partial refund at once, and Stripe accepted both): record it
  -- after the others instead of losing it.
  if exists (select 1 from public.order_refunds where order_id = p_order_id and seq = p_seq) then
    select max(seq) + 1 into v_seq from public.order_refunds where order_id = p_order_id;
  end if;

  insert into public.order_refunds
    (order_id, seq, kind, amount_cents, stripe_refund_id, stripe_status, actor)
  values
    (p_order_id, v_seq, p_kind, p_amount_cents, p_stripe_refund_id, p_stripe_status, p_actor);

  -- The webhook only knows when a whole payment went back. When it covered several
  -- orders, this one is fully refunded once its own refunds add up.
  if v_order.checkout_size > 1 then
    update public.orders
      set refunded_at = coalesce(refunded_at, now())
      where id = p_order_id
        and amount_cents <= (
          select sum(r.amount_cents) from public.order_refunds r
            where r.order_id = p_order_id
              and coalesce(r.stripe_status, '') not in ('failed', 'canceled'));
  end if;

  insert into public.audit_log (actor, action, subject_table, subject_id, detail)
  values (p_actor, 'order.refund', 'orders', p_order_id,
    jsonb_build_object(
      'payment_intent', v_order.stripe_payment_intent,
      'refund_id', p_stripe_refund_id,
      'refund_status', p_stripe_status,
      'status_at_refund', v_order.status,
      'kind', p_kind,
      'amount_cents', p_amount_cents,
      'seq', v_seq));

  return 'recorded';
end;
$$;
