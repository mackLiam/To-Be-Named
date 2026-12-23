"""Product shots of the guard, rendered from an STL export of the CAD model.

  blender -b --factory-startup -P render-guards.py -- guard.stl pair out.png

Modes: pair (outside of one, liner of the other) and single. The background is
transparent and the image is not cropped. The STL is not in git; export it
from the template copy, never from the original MVP document. Colors are the
brand ones until the printed shell and liner colors are settled; change SHELL
and LINER to match the real part then, because these are product photos to a
buyer.
"""

import math
import os
import sys

import bpy
from mathutils import Matrix, Vector

SHELL = "EDD27A"
LINER = "B0362C"
SHELL_FACES = 9000
LINER_FACES = 3000

stl, mode, out = sys.argv[sys.argv.index("--") + 1 :]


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
bpy.ops.wm.stl_import(filepath=os.path.abspath(stl))
bpy.context.view_layer.objects.active = bpy.context.selected_objects[0]
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.mesh.remove_doubles(threshold=0.0005)
bpy.ops.mesh.separate(type="LOOSE")
bpy.ops.object.mode_set(mode="OBJECT")

# The export holds two bodies; the shell is much the denser one.
liner, shell = sorted(
    (o for o in bpy.data.objects if o.type == "MESH"), key=lambda o: len(o.data.vertices)
)
center = Vector((5.3, 100.5, 0))
for o, faces, mat in (
    (shell, SHELL_FACES, material(SHELL, 0.55)),
    (liner, LINER_FACES, material(LINER, 0.9)),
):
    bpy.context.view_layer.objects.active = o
    decimate = o.modifiers.new("decimate", "DECIMATE")
    decimate.ratio = min(1, faces / len(o.data.polygons))
    bpy.ops.object.modifier_apply(modifier="decimate")
    o.data.materials.clear()
    o.data.materials.append(mat)
    o.data.transform(
        Matrix.Scale(0.01, 4) @ Matrix.Rotation(math.pi / 2, 4, "X") @ Matrix.Translation(-center)
    )
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(40))


def place(location, degrees, mirrored=False):
    root = bpy.data.objects.new("guard", None)
    root.location = location
    root.rotation_euler = [math.radians(d) for d in degrees]
    root.scale = (-1 if mirrored else 1, 1, 1)
    scene.collection.objects.link(root)
    for o in (shell, liner):
        copy = o.copy()
        copy.parent = root
        scene.collection.objects.link(copy)


if mode == "pair":
    place((-0.3, -0.35, -0.06), (8, -9, -34))
    place((0.46, 0.45, 0.12), (4, 10, 146), mirrored=True)
else:
    place((0, 0, 0), (6, -6, -32))
for o in (shell, liner):
    o.hide_render = True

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
scene.render.resolution_x = 1200
scene.render.resolution_y = 1200
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA"
scene.render.filepath = os.path.abspath(out)
bpy.ops.render.render(write_still=True)
