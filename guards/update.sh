#!/bin/sh
# Rebuilds everything in this folder that opens in FreeCAD. See README.md.
set -e
cd "$(dirname "$0")"
repo=$(cd .. && pwd)
freecad=/Applications/FreeCAD.app/Contents/MacOS/FreeCAD
mkdir -p tools/work my-designs
rm -f tools/work/*.json
# An STL exported from FreeCAD into my-designs becomes a design the app and the print step read.
for stl in my-designs/*.stl; do
  [ -e "$stl" ] || continue
  name=$(basename "$stl" .stl)
  node "$repo/packages/shared/scripts/guard-design.mjs" "tools/work/$name.json" "shell:Shell=$PWD/$stl"
done
# The newest finished scan of each leg, from the local database. With it off, the last ones stay.
if docker exec supabase_db_forms psql -U postgres -d postgres -Atc "
  select coalesce(json_agg(t), '[]') from (
    select distinct on (s.leg) s.id, s.leg, s.created_at, m.model
    from public.scans s join public.leg_models m on m.scan_id = s.id
    order by s.leg, s.created_at desc, m.created_at desc) t" >tools/work/scans.new 2>/dev/null
then mv tools/work/scans.new tools/work/scans.txt
else echo "The database is off, so these are not from new scans."
fi
"$repo/services/pipeline/.venv/bin/python" tools/on_leg.py
FORMS_GUARDS=$PWD "$freecad" "$PWD/tools/to_freecad.py" >tools/work/freecad.log 2>&1 || true
cat tools/work/made.txt
