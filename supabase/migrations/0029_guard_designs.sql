-- 0029_guard_designs.sql
-- The real shape of a guard, slimmed down for the app's 3D preview: one
-- forms.guard-design v1 document per product (packages/shared
-- src/guardDesign.ts, docs/DESIGN.md 7a.6). A drawing aid only: the printed
-- guard always comes from products.cad_model.
--
-- A table and not a products column, so shop lists never carry up to 1 MB per
-- product. Catalog data, no customer data in it.
--
-- Writes are service-role only: the admin panel validates every document
-- server-side before storing it (apps/web/src/lib/guard-design-writes.ts).
--
-- Exercised by supabase/tests/guard_designs_checks.sql.

create table public.guard_designs (
  product_id uuid primary key references public.products(id) on delete cascade,
  -- Envelope only; readGuardDesign checks the parts before a write and again
  -- before drawing. coalesce: a NULL check result would otherwise pass.
  design jsonb not null
    constraint guard_designs_format_check check (coalesce(
      jsonb_typeof(design) = 'object'
      and design ->> 'format' = 'forms.guard-design'
      and design -> 'version' = '1'::jsonb
      and jsonb_typeof(design -> 'parts') = 'array'
      and octet_length(design::text) <= 1000000, false)),
  updated_at timestamptz not null default now()
);

comment on table public.guard_designs is
  'forms.guard-design v1 per product: the shape the app draws on a leg (0029). Read with the product; writes via the admin panel only.';

alter table public.guard_designs enable row level security;

revoke all on public.guard_designs from anon, authenticated;
grant select on public.guard_designs to anon, authenticated;

-- Same rule as product_images (0023): visible only while its product is.
create policy "guard_designs: select shop visible"
on public.guard_designs for select
to anon, authenticated
using (
  exists (
    select 1 from public.products p
    where p.id = guard_designs.product_id
      and p.active
      and p.availability <> 'paused'
  )
);

-- No insert/update/delete policies: service role only.
