"""Shop pictures of the guards, rendered from STL exports of the CAD parts.

  blender -b --factory-startup -P render-guards.py -- MODE out.png PART=RRGGBB [PART=RRGGBB ...]

PART is an STL path; put @MM after the path to move a part that far toward the
leg, for a model drawn pulled apart. Modes: pair (outside of one, inside of the
other) and single. The background is transparent and the image is not cropped.
The STLs are not in git: export each solid part in mm from Onshape (reading the
original is fine, editing it is not). Use each product's first color, because
these are product photos to a buyer.
"""

import math
import os
import re
import sys

import bpy
from mathutils import Matrix, Vector

FACES = 40000

mode, out, *specs = sys.argv[sys.argv.index("--") + 1 :]


def linear(hex_color):
    channels = [int(hex_color[i : i + 2], 16) / 255 for i in (0, 2, 4)]
    return [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels] + [1]


def material(hex_color, roughness):
    m = bpy.data.materials.new(hex_color)
    m.use_nodes = True
    shader = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    shader.inputs["Base Color"].default_value = linear(hex_color)
    shader.inputs["Roughness"].default_value = roughness
    return m


def area_light(location, size, energy):
    light = bpy.data.lights.new("area", "AREA")
    light.energy, light.size, light.color = energy, size, (1, 0.99, 0.97)
    o = bpy.data.objects.new("area", light)
    o.location = location
    o.rotation_euler = (-Vector(location)).to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(o)


bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

parts = []
for spec in specs:
    path, drop, color = re.fullmatch(r"(.+?)(?:@([\d.]+))?=([0-9A-Fa-f]{6})", spec).groups()
    bpy.ops.object.select_all(action="DESELECT")
    bpy.ops.wm.stl_import(filepath=os.path.abspath(path))
    part = bpy.context.selected_objects[0]
    bpy.context.view_layer.objects.active = part
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.remove_doubles(threshold=0.0005)
    bpy.ops.object.mode_set(mode="OBJECT")
    decimate = part.modifiers.new("decimate", "DECIMATE")
    decimate.ratio = min(1, FACES / len(part.data.polygons))
    bpy.ops.object.modifier_apply(modifier="decimate")
    # A model stood up to print faces -y; everything here faces -y, ankle down.
    if part.dimensions.y > part.dimensions.z:
        part.data.transform(Matrix.Rotation(math.pi / 2, 4, "X"))
    part.data.transform(Matrix.Translation((0, float(drop or 0), 0)))
    part.data.materials.clear()
    part.data.materials.append(material(color, 0.55))
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(35))
    parts.append(part)

corners = [Vector(c) for part in parts for c in part.bound_box]
low = Vector([min(c[a] for c in corners) for a in range(3)])
high = Vector([max(c[a] for c in corners) for a in range(3)])
fit = Matrix.Scale(1.2 / (high.z - low.z), 4) @ Matrix.Translation(-(low + high) / 2)
for part in parts:
    part.data.transform(fit)


def place(location, degrees, mirrored=False):
    root = bpy.data.objects.new("guard", None)
    root.location = location
    root.rotation_euler = [math.radians(d) for d in degrees]
    root.scale = (-1 if mirrored else 1, 1, 1)
    scene.collection.objects.link(root)
    for part in parts:
        copy = part.copy()
        copy.parent = root
        scene.collection.objects.link(copy)


if mode == "pair":
    place((-0.3, -0.35, -0.06), (8, -9, -34))
    place((0.46, 0.45, 0.12), (4, 10, 146), mirrored=True)
else:
    place((0, 0, 0), (6, -6, -32))
for part in parts:
    part.hide_render = True

area_light((-3.6, -1.6, 2.2), 1.6, 235)
area_light((3, -0.2, 1.6), 1, 50)
area_light((1, -5, -0.5), 4, 42)
world = bpy.data.worlds.new("world")
scene.world = world
world.use_nodes = True
background = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
background.inputs[0].default_value = (0.02, 0.015, 0.012, 1)

camera = bpy.data.cameras.new("camera")
camera.lens = 85
view = bpy.data.objects.new("camera", camera)
view.location = (0, -5.2 if mode == "pair" else -4.1, 0.35)
view.rotation_euler = (-view.location).to_track_quat("-Z", "Y").to_euler()
scene.collection.objects.link(view)
scene.camera = view

scene.render.engine = "CYCLES"
scene.cycles.samples = 64
scene.cycles.use_denoising = True
scene.render.threads_mode = "FIXED"
scene.render.threads = max(2, (os.cpu_count() or 4) // 2)
scene.view_settings.view_transform = "Standard"
scene.render.film_transparent = True
scene.render.resolution_x = 1000
scene.render.resolution_y = 1000
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA"
scene.render.filepath = os.path.abspath(out)
bpy.ops.render.render(write_still=True)
