"""Runs inside FreeCAD (update.sh starts it): writes the .FCStd files, then quits."""

import json
import os
import traceback

import FreeCAD as App
import FreeCADGui as Gui
import Mesh
import Part

ROOT = os.environ["FORMS_GUARDS"]
WORK = os.path.join(ROOT, "tools", "work")
SKIN = (0.78, 0.76, 0.74)
COLORS = {"foam": (0.23, 0.18, 0.15), "liner": (0.23, 0.18, 0.15), "base": (0.23, 0.18, 0.15)}
BRICK = (0.69, 0.21, 0.17)
SECTION_GAP = 78.0  # a 234 mm guard, the size every design is drawn at
notes = []


def add_mesh(doc, file, label, color, see_through=0):
    item = doc.addObject("Mesh::Feature", "Mesh")
    item.Label = label
    item.Mesh = Mesh.Mesh(os.path.join(WORK, file))
    item.ViewObject.ShapeColor = color
    item.ViewObject.Transparency = see_through
    return item


def save(doc, path, picture):
    doc.recompute()
    view = Gui.getDocument(doc.Name).activeView()
    view.viewIsometric()
    view.fitAll()
    if picture:
        view.saveImage(os.path.join(WORK, picture + ".png"), 900, 700, "White")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    # Moved into place, or FreeCAD leaves a dated backup beside it every time.
    fresh = os.path.join(WORK, "saving.FCStd")
    doc.saveAs(fresh)
    App.closeDocument(doc.Name)
    os.replace(fresh, path)
    notes.append(os.path.relpath(path, ROOT))


def guard_files(plan, folder, legs):
    names = sorted({g["name"] for g in plan["guards"]})
    for name in names:
        doc = App.newDocument("Guard")
        for i, leg in enumerate(legs):
            # Turned to face FreeCAD's front view.
            turned = App.Rotation(App.Vector(0, 0, 1), 180)
            spot = App.Placement(App.Vector(i * 180, 0, 0), turned)
            items = [add_mesh(doc, "leg-" + leg + ".stl", leg.title() + " leg", SKIN, 15)]
            for g in plan["guards"]:
                if g["name"] == name and g["leg"] == leg:
                    label = leg.title() + " " + g["part"]
                    items.append(add_mesh(doc, g["file"], label, COLORS.get(g["part"], BRICK)))
            for item in items:
                item.Placement = spot
        save(doc, os.path.join(ROOT, folder, name + ".FCStd"), folder + "-" + name)


def rim(shape, edge):
    """Between a wall of the outline cut (upright faces) and the inside or outside."""
    walls = 0
    for face in shape.Faces:
        if any(edge.isSame(other) for other in face.Edges):
            u0, u1, v0, v1 = face.ParameterRange
            walls += abs(face.normalAt((u0 + u1) / 2, (v0 + v1) / 2).z) < 1e-3
    return walls == 1


def starter(plan):
    """A guard made of real, editable steps on the model leg: outline, thickness, rounding."""
    doc = App.newDocument("Start")
    sections = []
    for i, points in enumerate(plan["curves"]):
        at = [App.Vector(x, i * SECTION_GAP, z) for x, z in points]
        curve = Part.BSplineCurve()
        curve.interpolate(at)
        # Straight on past both edges, so the outline never reaches the corners.
        ends = [
            tip + (tip - near).normalize() * 20 for tip, near in ((at[-1], at[-2]), (at[0], at[1]))
        ]
        low = [App.Vector(p.x, p.y, -90) for p in ends]
        section = doc.addObject("Part::Feature", "LegCurve")
        section.Label = f"Leg slice {i + 1}"
        section.Shape = Part.Wire(
            [
                curve.toShape(),
                Part.makeLine(at[-1], ends[0]),
                Part.makeLine(ends[0], low[0]),
                Part.makeLine(*low),
                Part.makeLine(low[1], ends[1]),
                Part.makeLine(ends[1], at[0]),
            ]
        )
        section.ViewObject.Visibility = False
        sections.append(section)
    leg = doc.addObject("Part::Loft", "Leg")
    leg.Label = "Leg (do not change)"
    leg.Sections = sections
    leg.Solid = True
    doc.recompute()
    slab = doc.addObject("Part::Offset", "Thickness")
    slab.Label = "Thickness (change Value)"
    slab.Source = leg
    slab.Join = "Intersection"
    slab.Value = 5
    doc.recompute()
    outline = doc.addObject("Part::Ellipse", "Outline")
    outline.Label = "Outline (change the radii)"
    outline.MajorRadius, outline.MinorRadius = 114, 34
    outline.Placement = App.Placement(
        App.Vector(4, 1.5 * SECTION_GAP, -60), App.Rotation(App.Vector(0, 0, 1), 90)
    )
    cutter = doc.addObject("Part::Extrusion", "Cutter")
    cutter.Base = outline
    cutter.DirMode = "Custom"
    cutter.Dir = App.Vector(0, 0, 1)
    cutter.LengthFwd = 120
    cutter.Solid = True
    guard = doc.addObject("Part::MultiCommon", "Whole")
    guard.Shapes = [slab, cutter]
    whole = guard
    guard = doc.addObject("Part::Cut", "GuardShape")
    guard.Label = "Guard with sharp edges"
    guard.Base, guard.Tool = whole, leg
    doc.recompute()
    rounded = doc.addObject("Part::Fillet", "RoundedGuard")
    rounded.Label = "Rounded guard (export this one)"
    rounded.Base = guard
    # The rim only: edges between the outline's wall and the two big faces.
    for radius in (2.0, 1.5, 1.0, 0.5):
        rounded.Edges = [
            (n + 1, radius, radius) for n, e in enumerate(guard.Shape.Edges) if rim(guard.Shape, e)
        ]
        doc.recompute()
        if not rounded.Shape.isNull() and rounded.Shape.isValid():
            notes.append(f"rounded {radius:.1f} mm")
            break
    for part in (leg, slab, outline, cutter, whole, guard):
        part.ViewObject.Visibility = False
    leg.ViewObject.Visibility = True
    leg.ViewObject.ShapeColor = SKIN
    leg.ViewObject.Transparency = 60
    rounded.ViewObject.ShapeColor = BRICK
    box = rounded.Shape.BoundBox
    shape = rounded.Shape
    notes.append(
        f"starter: valid {shape.isValid()}, solids {len(shape.Solids)}, "
        f"{box.XLength:.0f} x {box.YLength:.0f} x {box.ZLength:.0f} mm"
    )
    import MeshPart

    MeshPart.meshFromShape(Shape=rounded.Shape, LinearDeflection=0.05, AngularDeflection=0.2).write(
        os.path.join(WORK, "starter-check.stl")
    )
    save(doc, os.path.join(ROOT, "starter-guard.FCStd"), "starter-guard")


try:
    with open(os.path.join(WORK, "plan.json")) as f:
        the_plan = json.load(f)
    # Never over one that has been worked on.
    if not os.path.exists(os.path.join(ROOT, "starter-guard.FCStd")):
        starter(the_plan)
    guard_files(the_plan, "shop-guards", ["sample"])
    # The way you see someone standing in front of you.
    real = [leg for leg in ("right", "left") if leg in the_plan["legs"]]
    if real:
        guard_files(the_plan, "fitted-to-scan", real)
except Exception:
    notes.append(traceback.format_exc())
with open(os.path.join(WORK, "made.txt"), "w") as f:
    f.write("\n".join(notes) + "\n")
os._exit(0)
