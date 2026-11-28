"""Kitbash: builds one armor NIF from loose parts of vanilla meshes.

blender -b --factory-startup -P kb_build.py -- <spec.json>

spec: {
  "out": "<out.nif>",              written with PyNifly for Skyrim SE ("" = no export)
  "preview": "<prefix>",           renders <prefix>_front.png / _back.png, textured ("" = none)
  "textures": "<Data folder with textures\\>",   where preview textures are read from
  "sources": [ {"nif": "<path>", "body": true|false,
                "take": {"<shape name>": "all" | [part numbers as listed by kb_catalog.py]}} ]
}
The first source's armature is shared by the others, so every part keeps its
vanilla bone weights. Body (skin) shapes are kept only from sources with "body": true.
Part numbers count loose parts of a shape, largest first (same order as kb_catalog.py).
"""
import bpy, sys, json, math, os, addon_utils
from mathutils import Vector

spec = json.load(open(sys.argv[sys.argv.index("--") + 1]))
bpy.ops.wm.read_factory_settings(use_empty=True)
addon_utils.enable("io_scene_nifly", default_set=True)


def is_skin(o):
    m = o.data.materials[0].name.lower() if o.data.materials else ""
    return "body" in m or "skin" in m or "hand" in m


def split(o):
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.separate(type="LOOSE")
    bpy.ops.object.mode_set(mode="OBJECT")
    parts = list(bpy.context.selected_objects)
    parts.sort(key=lambda p: -len(p.data.vertices))
    return parts


armature = None
kept = []
for src in spec["sources"]:
    before = set(bpy.data.objects)
    bpy.ops.object.select_all(action="DESELECT")
    if armature:
        armature.select_set(True)
        bpy.context.view_layer.objects.active = armature
    bpy.ops.import_scene.pynifly(filepath=src["nif"])
    new = [o for o in bpy.data.objects if o not in before]
    if not armature:
        armature = next(o for o in new if o.type == "ARMATURE")
    for o in [o for o in new if o.type == "MESH"]:
        if is_skin(o):
            if src.get("body"):
                kept.append(o)
            else:
                bpy.data.objects.remove(o, do_unlink=True)
            continue
        base = o.name.split(".")[0]
        want = src["take"].get(base)
        if want is None:
            bpy.data.objects.remove(o, do_unlink=True)
            continue
        if want == "all":
            kept.append(o)
            continue
        name = o.name
        parts = split(o)
        if isinstance(want, dict):
            drop = set(want.get("drop", []))
            want = [i for i in range(len(parts)) if i not in drop]
        keep = [p for i, p in enumerate(parts) if i in want]
        for i, p in enumerate(parts):
            if i not in want:
                bpy.data.objects.remove(p, do_unlink=True)
        if not keep:
            raise SystemExit(f"no parts kept from {base}")
        bpy.ops.object.select_all(action="DESELECT")
        for p in keep:
            p.select_set(True)
        bpy.context.view_layer.objects.active = keep[0]
        bpy.ops.object.join()
        keep[0].name = name
        kept.append(keep[0])
for o in kept:
    for m in o.modifiers:
        if m.type == "ARMATURE":
            m.object = armature
    if o.parent is not armature:
        mw = o.matrix_world.copy()
        o.parent = armature
        o.matrix_world = mw

# Everything else (other sources' armatures, roots, markers) goes.
keep_names = {o.name for o in kept} | {armature.name}
root = armature.parent
if root:
    keep_names.add(root.name)
for o in list(bpy.data.objects):
    if o.name not in keep_names:
        bpy.data.objects.remove(o, do_unlink=True)

print("KEPT " + json.dumps([[o.name, len(o.data.vertices)] for o in kept]))

if spec.get("out"):
    os.makedirs(os.path.dirname(spec["out"]), exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    for o in kept:
        o.select_set(True)
    armature.select_set(True)
    bpy.context.view_layer.objects.active = kept[0]
    bpy.ops.export_scene.pynifly(filepath=spec["out"], target_game="SKYRIMSE")

if spec.get("preview"):
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import kb_preview
    kb_preview.render(kept, spec)
