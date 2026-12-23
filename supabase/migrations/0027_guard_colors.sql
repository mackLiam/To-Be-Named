-- 0027_guard_colors.sql
-- Guard colors: the admin sets which colors each part of a product comes in,
-- the customer picks one per part, and the order keeps what was picked.
-- docs/DESIGN.md 7a.5.
--
--   - products.color_options: [{id, name, colors: [{id, name, hex}]}], one
--     entry per part (shell, liner, and any part a later design adds). Empty
--     means the product has no color choice. The full shape is validated by
--     packages/shared/src/colors.ts on every write (admin) and read (app);
--     here only the container and its size are bounded.
--   - orders.colors: a snapshot [{part, part_name, color, color_name, hex}],
--     written by checkout. A snapshot, not ids: withdrawing or renaming a color
--     must never change an order that is already paid. Null means the order has
--     no colors (placed before 0027, or the product offers none).
--
-- Clients read both and write neither: products has no client write policy
-- (0002, 0022) and orders lost its insert policy in 0017.
--
-- Exercised by supabase/tests/guard_colors_checks.sql.

alter table public.products
  add column color_options jsonb not null default '[]'::jsonb
    constraint products_color_options_shape check (
      jsonb_typeof(color_options) = 'array' and octet_length(color_options::text) <= 16384);

alter table public.orders
  add column colors jsonb
    constraint orders_colors_shape check (
      colors is null
      or (jsonb_typeof(colors) = 'array' and octet_length(colors::text) <= 4096));

comment on column public.products.color_options is
  'Parts and the colors each comes in, set in the admin: [{id, name, colors: [{id, name, hex}]}]. Empty means no color choice. Shape: packages/shared/src/colors.ts.';
comment on column public.orders.colors is
  'What the customer picked, as a snapshot: [{part, part_name, color, color_name, hex}]. Null when the order has no colors.';

-- Column grant (0013 H) extended to the new column; cad_model stays hidden.
grant select (color_options) on public.products to anon, authenticated;

-- ---------------------------------------------------------------------------
-- create_order_remake: the 0024 body unchanged, plus the original's colors, so
-- a reprint matches the guard it replaces.
-- ---------------------------------------------------------------------------
create or replace function public.create_order_remake(
  p_order_id uuid,
  p_reason text,
  p_note text,
  p_legs text,
  p_actor text
)
returns table (remake_id uuid, outcome text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_existing uuid;
  v_left uuid;
  v_right uuid;
  v_id uuid;
begin
  if p_reason is null or p_reason not in (
    'fit_too_tight', 'fit_too_loose', 'print_defect',
    'damaged_in_transit', 'wrong_item', 'other') then
    raise exception 'unknown remake reason' using errcode = 'invalid_parameter_value';
  end if;
  -- 500 matches the admin form (apps/web lib/remake.ts).
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'remake note is longer than 500 characters' using errcode = 'invalid_parameter_value';
  end if;
  if p_reason = 'other' and v_note is null then
    raise exception 'a remake for reason other needs a note' using errcode = 'invalid_parameter_value';
  end if;
  if p_legs is null or p_legs not in ('both', 'left', 'right') then
    raise exception 'legs must be both, left or right' using errcode = 'invalid_parameter_value';
  end if;
  if nullif(btrim(coalesce(p_actor, '')), '') is null then
    raise exception 'actor is required' using errcode = 'invalid_parameter_value';
  end if;

  -- Serializes concurrent remakes of the same order, so the duplicate check
  -- below sees a remake committed by a racing call.
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'order % not found', p_order_id using errcode = 'no_data_found';
  end if;

  select o.id into v_existing
    from public.orders o
    where o.remake_of = p_order_id and o.status <> 'cancelled'
    limit 1;
  if v_existing is not null then
    return query select v_existing, 'duplicate'::text;
    return;
  end if;

  if v_order.status not in ('shipped', 'delivered') then
    raise exception 'only a shipped or delivered order can be remade (status is %)', v_order.status
      using errcode = 'check_violation';
  end if;
  -- Order records outlive accounts (0012). Making new guards for someone who
  -- erased their account would reprocess data they asked us to delete.
  if v_order.user_id is null then
    raise exception 'the customer deleted their account' using errcode = 'check_violation';
  end if;
  -- A pending deletion request (0012) is the same request, not yet carried
  -- out. checkout (apps/web lib/checkout.ts) refuses new orders for it too.
  if exists (
    select 1 from public.account_deletion_requests r where r.user_id = v_order.user_id
  ) then
    raise exception 'the customer asked to delete their account' using errcode = 'check_violation';
  end if;

  v_left := case when p_legs in ('both', 'left') then v_order.scan_id_left end;
  v_right := case when p_legs in ('both', 'right') then v_order.scan_id_right end;
  if v_left is null and v_right is null then
    raise exception 'order % has no % leg', p_order_id, p_legs using errcode = 'invalid_parameter_value';
  end if;

  -- orders_enqueue_cad fires on this insert; if the product lost its CAD
  -- model or a scan has no measurements it raises 23514 and nothing is kept.
  insert into public.orders (
    user_id, product_id, scan_id_left, scan_id_right, status, amount_cents,
    address, remake_of, remake_reason, colors)
  values (
    v_order.user_id, v_order.product_id, v_left, v_right, 'paid', 0,
    v_order.address, v_order.id, p_reason, v_order.colors)
  returning id into v_id;

  insert into public.audit_log (actor, action, subject_table, subject_id, detail)
  values
    (p_actor, 'order.remake', 'orders', v_order.id,
      jsonb_build_object('remake_order_id', v_id, 'reason', p_reason, 'legs', p_legs,
        'note', v_note, 'status_at_remake', v_order.status)),
    (p_actor, 'order.remake_created', 'orders', v_id,
      jsonb_build_object('remake_of', v_order.id, 'reason', p_reason, 'legs', p_legs));

  return query select v_id, 'created'::text;
end;
$$;

-- ---------------------------------------------------------------------------
-- export_my_data: the 0019 body unchanged, plus orders.colors.
-- ---------------------------------------------------------------------------
create or replace function public.export_my_data()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = 'insufficient_privilege';
  end if;

  return jsonb_build_object(
    'exported_at', now(),
    'account', (
      select jsonb_build_object('user_id', u.id, 'email', u.email,
        'is_anonymous', u.is_anonymous, 'created_at', u.created_at)
      from auth.users u where u.id = v_uid),
    'profile', (select to_jsonb(p) from public.profiles p where p.user_id = v_uid),
    'scans', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'leg', s.leg, 'status', s.status,
        'pair_id', s.pair_id, 'created_at', s.created_at, 'deleted_at', s.deleted_at,
        'mesh_deleted_at', s.mesh_deleted_at) order by s.created_at)
      from public.scans s where s.user_id = v_uid), '[]'::jsonb),
    'measurements', coalesce((
      select jsonb_agg(jsonb_build_object('scan_id', m.scan_id, 'schema_version', m.schema_version,
        'values', m."values", 'created_at', m.created_at) order by m.created_at)
      from public.measurements m join public.scans s on s.id = m.scan_id
      where s.user_id = v_uid), '[]'::jsonb),
    'leg_models', coalesce((
      select jsonb_agg(jsonb_build_object('scan_id', lm.scan_id,
        'extraction_version', lm.extraction_version, 'model', lm.model,
        'created_at', lm.created_at) order by lm.created_at)
      from public.leg_models lm join public.scans s on s.id = lm.scan_id
      where s.user_id = v_uid), '[]'::jsonb),
    'orders', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'status', o.status,
        'amount_cents', o.amount_cents, 'address', o.address,
        'tracking_carrier', o.tracking_carrier, 'tracking_number', o.tracking_number,
        'created_at', o.created_at, 'product_name', p.name, 'colors', o.colors) order by o.created_at)
      from public.orders o join public.products p on p.id = o.product_id
      where o.user_id = v_uid), '[]'::jsonb)
  );
end;
$$;
