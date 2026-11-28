"""Contact sheet of armor parts: every NIF laid out in a grid, each loose part in
its own colour, labelled, rendered front and back. Prints a legend per NIF
(part number, colour, size) in the same order kb_build.py counts parts.

blender -b --factory-startup -P kb_catalog.py -- <out_prefix> <cols> <label>=<nif> [...]
"""
import bpy, sys, json, math, addon_utils
from mathutils import Vector

args = sys.argv[sys.argv.index("--") + 1:]
OUT, COLS, items = args[0], int(args[1]), [a.split("=", 1) for a in args[2:]]
bpy.ops.wm.read_factory_settings(use_empty=True)
addon_utils.enable("io_scene_nifly", default_set=True)

PALETTE = [(0.9, 0.1, 0.1), (0.1, 0.7, 0.1), (0.1, 0.3, 0.95), (0.95, 0.8, 0.1), (0.8, 0.1, 0.8), (0.1, 0.85, 0.85),
           (1.0, 0.5, 0.0), (0.5, 0.25, 0.0), (0.55, 0.0, 0.3), (0.0, 0.4, 0.3), (0.6, 0.6, 1.0), (1.0, 0.6, 0.7)]
NAMES = ["red", "green", "blue", "yellow", "magenta", "cyan", "orange", "brown", "plum", "teal", "lavender", "pink"]
SPACING_X, SPACING_Z = 75, 150


def is_skin(o):
    m = o.data.materials[0].name.lower() if o.data.materials else ""
    return "body" in m or "skin" in m or "hand" in m


legend = {}
for n, (label, nif) in enumerate(items):
    before = set(bpy.data.objects)
    bpy.ops.object.select_all(action="DESELECT")
    bpy.ops.import_scene.pynifly(filepath=nif)
    new = [o for o in bpy.data.objects if o not in before]
    off = Vector(((n % COLS) * SPACING_X, 0, -(n // COLS) * SPACING_Z))
    parts = []
    for o in [o for o in new if o.type == "MESH"]:
        if is_skin(o):
            o.color = (0.8, 0.8, 0.8, 1); o["_skin"] = 1
            continue
        bpy.ops.object.select_all(action="DESELECT")
        o.select_set(True); bpy.context.view_layer.objects.active = o
        shape = o.name.split(".")[0]
        bpy.ops.object.mode_set(mode="EDIT"); bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.mesh.separate(type="LOOSE"); bpy.ops.object.mode_set(mode="OBJECT")
        ps = sorted(bpy.context.selected_objects, key=lambda p: -len(p.data.vertices))
        parts += [(shape, i, p) for i, p in enumerate(ps)]
    entries = []
    ci = 0
    for shape, i, p in parts:
        if len(p.data.vertices) >= 30 and ci < len(PALETTE):
            p.color = (*PALETTE[ci], 1); col = NAMES[ci]; ci += 1
        else:
            p.color = (0.3, 0.3, 0.3, 1); col = "grey"
        if col != "grey":
            entries.append(f"{shape}#{i} {col} ({len(p.data.vertices)})")
    legend[label] = entries
    # Move everything of this NIF to its grid cell (roots carry the meshes).
    for o in [o for o in bpy.data.objects if o not in before]:
        if o.parent is None:
            o.location += off
    t = bpy.data.curves.new(f"t{n}", "FONT"); t.body = label; t.size = 7; t.align_x = "CENTER"
    to = bpy.data.objects.new(f"t{n}", t); bpy.context.collection.objects.link(to)
    to.location = off + Vector((0, 0, 125)); to.rotation_euler = (math.pi / 2, 0, math.pi)
    to.color = (1, 1, 1, 1)

scene = bpy.context.scene
scene.render.engine = "BLENDER_WORKBENCH"
scene.display.shading.light = "STUDIO"
scene.display.shading.color_type = "OBJECT"
rows = math.ceil(len(items) / COLS)
scene.render.resolution_x = 360 * COLS
scene.render.resolution_y = 640 * rows
world = bpy.data.worlds.new("w"); scene.world = world; world.color = (0.1, 0.1, 0.1)
cd = bpy.data.cameras.new("cam"); cd.type = "ORTHO"; cd.ortho_scale = max(COLS * SPACING_X, rows * SPACING_Z * 360 * COLS / (640 * rows))
cam = bpy.data.objects.new("cam", cd); bpy.context.collection.objects.link(cam); scene.camera = cam
cx = (COLS - 1) * SPACING_X / 2
cz = 70 - (rows - 1) * SPACING_Z / 2
for view, y, rz in (("front", 300, math.pi), ("back", -300, 0)):
    cam.location = (cx, y, cz); cam.rotation_euler = (math.pi / 2, 0, rz)
    for o in bpy.data.objects:
        if o.type == "FONT":
            o.rotation_euler = (math.pi / 2, 0, rz)
    scene.render.filepath = f"{OUT}_{view}.png"
    bpy.ops.render.render(write_still=True)
print("LEGEND" + json.dumps(legend))
