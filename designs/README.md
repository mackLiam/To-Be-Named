# Guard designs

Files to open in FreeCAD. Double-click any `.FCStd` file.

| Folder or file | What it is |
|---|---|
| `start-here.FCStd` | A simple oval guard to change into your own |
| `my-designs/` | Save your own guards here |
| `shop/` | Every guard in the shop, on a made-up leg |
| `on-my-legs/` | The same guards bent onto the last scanned left and right leg |
| `print/` | An STL for each part of each guard on those legs |

Do not print from `print/` yet. The scan sizes are not trusted for that, and these come from
the copies slimmed for the phone. `docs/FIT-AND-LOOK-PLAN.md` section 5 says what is left.

## Making your own

1. Open `start-here.FCStd` and save it into `my-designs/` under a new name.
2. Click a step in the list on the left and change its numbers: `Thickness` (Value) or
   `Outline` (the two radii). The guard rebuilds. Leave the gray leg alone: designs are drawn on
   it so they can be bent to any other leg. Draw a left guard; right ones are mirrored.
3. Click `Rounded guard`, then File > Export, and save it into `my-designs/` as an STL.
4. Run `designs/update.sh`. It shows up in `shop/`, `on-my-legs/` and `print/`.

The shop guards are finished shapes, good to look at and build around but without steps to
edit. The editable originals of the Onshape ones are in Onshape.

## Rules

- Only `.FCStd` files in `my-designs/` go into git. Everything `update.sh` makes stays on this
  computer, because it follows real scans of legs.
- `update.sh` replaces the files it makes, so never save your own work outside `my-designs/`.
- It needs FreeCAD, the pipeline's `.venv` and a built `packages/shared`.
