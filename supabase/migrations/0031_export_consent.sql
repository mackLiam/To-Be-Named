-- "Get a copy of your data" also holds whose legs a scan was said to be of
-- (capture_meta.consent, apps/app/src/lib/scanConsent.ts). Otherwise as in 0027.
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
        'mesh_deleted_at', s.mesh_deleted_at,
        'consent', s.capture_meta -> 'consent') order by s.created_at)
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
