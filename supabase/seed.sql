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
  'One smooth hard shell, printed to your scan.',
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

-- Placeholder colors, the first one matching the picture. Only where none are
-- set: colors edited in the admin are never overwritten.
update public.products set color_options = '[
     {"id":"shell","name":"Shell","colors":[{"id":"yellow","name":"Yellow","hex":"#edd27a"},{"id":"white","name":"White","hex":"#f5f4f2"},{"id":"black","name":"Black","hex":"#2b2725"},{"id":"blue","name":"Blue","hex":"#2c5fa8"},{"id":"green","name":"Green","hex":"#2f7d4f"}]}
   ]'
where slug = 'custom-guard' and color_options = '[]';

-- The other prototypes from Onshape. Coming soon: they can be tried on a leg in
-- the app, but the pipeline has no CAD model to make them from yet. Names, prices
-- and colors are placeholders. Their 3D shapes come from seed_guard_designs.sql.
insert into public.products
  (name, slug, description, base_price_cents, currency, active, availability, display_order, color_options)
values
  ('Vented', 'vented', 'One flexible piece with two rows of holes.', 8900, 'usd', true, 'coming_soon', 1,
   '[
     {"id":"body","name":"Guard","colors":[{"id":"blue","name":"Blue","hex":"#2c5fa8"},{"id":"black","name":"Black","hex":"#2b2725"},{"id":"white","name":"White","hex":"#f5f4f2"},{"id":"red","name":"Red","hex":"#b0362c"}]}
   ]'),
  ('Zoned', 'zoned', 'One flexible piece, thicker along the shin and ribs.', 8900, 'usd', true, 'coming_soon', 2,
   '[
     {"id":"body","name":"Guard","colors":[{"id":"green","name":"Green","hex":"#2f7d4f"},{"id":"black","name":"Black","hex":"#2b2725"},{"id":"white","name":"White","hex":"#f5f4f2"},{"id":"blue","name":"Blue","hex":"#2c5fa8"}]}
   ]'),
  ('Shell and Liner', 'shell-and-liner', 'A thin hard shell over a soft liner.', 8900, 'usd', true, 'coming_soon', 3,
   '[
     {"id":"shell","name":"Shell","colors":[{"id":"black","name":"Black","hex":"#2b2725"},{"id":"white","name":"White","hex":"#f5f4f2"},{"id":"yellow","name":"Yellow","hex":"#edd27a"},{"id":"blue","name":"Blue","hex":"#2c5fa8"}]},
     {"id":"liner","name":"Liner","colors":[{"id":"red","name":"Red","hex":"#b0362c"},{"id":"black","name":"Black","hex":"#2b2725"},{"id":"grey","name":"Grey","hex":"#a8a39d"}]}
   ]'),
  ('Shield', 'shield', 'A hard center shield set into a soft base.', 8900, 'usd', true, 'coming_soon', 4,
   '[
     {"id":"shield","name":"Shield","colors":[{"id":"white","name":"White","hex":"#f5f4f2"},{"id":"yellow","name":"Yellow","hex":"#edd27a"},{"id":"red","name":"Red","hex":"#b0362c"},{"id":"blue","name":"Blue","hex":"#2c5fa8"}]},
     {"id":"base","name":"Base","colors":[{"id":"black","name":"Black","hex":"#2b2725"},{"id":"grey","name":"Grey","hex":"#a8a39d"},{"id":"green","name":"Green","hex":"#2f7d4f"}]}
   ]')
on conflict (slug) do nothing;

-- Our own rounded shapes (packages/shared/scripts/oval-designs.mjs). Coming soon: they
-- have no CAD model yet. Listed ahead of the prototypes above.
insert into public.products
  (name, slug, description, base_price_cents, currency, active, availability, display_order, color_options)
values
  ('Oval', 'oval', 'A smooth round shell over thin foam, thickest on the shin bone.', 8900, 'usd', true, 'coming_soon', 0,
   '[
     {"id":"shell","name":"Shell","colors":[{"id":"white","name":"White","hex":"#f5f4f2"},{"id":"yellow","name":"Yellow","hex":"#edd27a"},{"id":"black","name":"Black","hex":"#2b2725"},{"id":"red","name":"Red","hex":"#b0362c"},{"id":"blue","name":"Blue","hex":"#2c5fa8"},{"id":"green","name":"Green","hex":"#2f7d4f"}]},
     {"id":"foam","name":"Foam","colors":[{"id":"black","name":"Black","hex":"#2b2725"},{"id":"grey","name":"Grey","hex":"#a8a39d"},{"id":"red","name":"Red","hex":"#b0362c"}]}
   ]'),
  ('Ridge', 'ridge', 'Round, with a raised spine down the shin bone. Foam behind.', 8900, 'usd', true, 'coming_soon', 0,
   '[
     {"id":"shell","name":"Shell","colors":[{"id":"red","name":"Red","hex":"#b0362c"},{"id":"white","name":"White","hex":"#f5f4f2"},{"id":"black","name":"Black","hex":"#2b2725"},{"id":"blue","name":"Blue","hex":"#2c5fa8"},{"id":"yellow","name":"Yellow","hex":"#edd27a"}]},
     {"id":"foam","name":"Foam","colors":[{"id":"black","name":"Black","hex":"#2b2725"},{"id":"grey","name":"Grey","hex":"#a8a39d"}]}
   ]'),
  ('Drop', 'drop', 'Full at the calf, slim at the ankle. Foam behind.', 8900, 'usd', true, 'coming_soon', 0,
   '[
     {"id":"shell","name":"Shell","colors":[{"id":"blue","name":"Blue","hex":"#2c5fa8"},{"id":"white","name":"White","hex":"#f5f4f2"},{"id":"black","name":"Black","hex":"#2b2725"},{"id":"green","name":"Green","hex":"#2f7d4f"},{"id":"red","name":"Red","hex":"#b0362c"}]},
     {"id":"foam","name":"Foam","colors":[{"id":"grey","name":"Grey","hex":"#a8a39d"},{"id":"black","name":"Black","hex":"#2b2725"}]}
   ]')
on conflict (slug) do nothing;
