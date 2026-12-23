-- seed_guard_designs.sql
-- Gives the seeded guards (seed.sql) their 3D shape from packages/shared/guard-designs.
-- Local/dev only; elsewhere, add shapes on the product's admin page. Safe to re-run.
-- psql only (it reads the files), so `supabase db reset` cannot run it:
--
--   cd supabase && psql "$SUPABASE_DB_URL" -f seed_guard_designs.sql
--
-- `make db-reset` runs it for you.

\set ON_ERROR_STOP 1
\set d_mvp_1 `cat ../packages/shared/guard-designs/mvp-1.json`
\set d_vented `cat ../packages/shared/guard-designs/vented.json`
\set d_zoned `cat ../packages/shared/guard-designs/zoned.json`
\set d_shell_and_liner `cat ../packages/shared/guard-designs/shell-and-liner.json`
\set d_shield `cat ../packages/shared/guard-designs/shield.json`

insert into public.guard_designs (product_id, design)
select p.id, d.design::jsonb
from (values
  ('custom-guard', :'d_mvp_1'),
  ('vented', :'d_vented'),
  ('zoned', :'d_zoned'),
  ('shell-and-liner', :'d_shell_and_liner'),
  ('shield', :'d_shield')
) d(slug, design)
join public.products p using (slug)
on conflict (product_id) do update set design = excluded.design, updated_at = now();
