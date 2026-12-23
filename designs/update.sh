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
"$repo/services/pipeline/.venv/bin/python" tools/on_leg.py
FORMS_DESIGNS=$PWD "$freecad" "$PWD/tools/to_freecad.py" >tools/work/freecad.log 2>&1 || true
cat tools/work/made.txt
