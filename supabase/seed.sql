-- seed.sql
-- Local/dev seed data, applied after migrations by `supabase db reset`.
-- Idempotent: safe to re-run against a database that already has this row.

-- The demo product carries a "dry_run" CAD descriptor so the local pipeline
-- (queue -> extraction -> CAD -> STL) runs end to end without any Onshape
-- account: the dry-run provider returns a canned STL. Swap provider to
-- "onshape" and fill ref with real document/workspace/element ids to drive a
-- real model.
insert into public.products (name, slug, description, base_price_cents, currency, active, availability, cad_model)
values (
  'FORMS Custom Shin Guard', 'custom-guard',
  'Custom shell and liner, printed to your scan.',
  8900, 'usd', true, 'available',
  jsonb_build_object(
    'provider', 'dry_run',
    'schema_version', '1.1.0',
    'ref', '{}'::jsonb,
    'variable_map', null,
    'profile', jsonb_build_object(
      'kind', 'crest_spline_v1',
      'wrap', jsonb_build_object('inner_shin', 0.35, 'inner_calf', 0.6, 'outer', 0.7)
    )
  )
)
on conflict (slug) do update
  set description = excluded.description, cad_model = excluded.cad_model, availability = excluded.availability;
