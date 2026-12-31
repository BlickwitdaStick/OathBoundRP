"""
Builds the runestone models in Blender (PyNifly): holdstone.nif (holds and
thanedoms), factionstone.nif and clanstone.nif.

Starts from the vanilla TG08 standing stone NIF so the root node, BSX flags and
Havok collision setup are exactly what the exporter expects, then replaces its
geometry with the holdstone: a two-tier Nordic plinth, a tapered hewn monolith
and glowing runes on the front and back faces. The rune material is copied from
the Solstheim Sun stone (a glow-map lighting shader) with custom textures.

The faction stone is a broad arched slab between two posts with a sun wheel;
the clan stone is a small rough stone in a ring of rocks.

blender -b --factory-startup -P build_holdstone.py -- <scratch> <out.nif> <preview.png> <hold|faction|clan>
"""
import bpy, bmesh, sys, math, random, addon_utils
from mathutils import Vector, Matrix

args = sys.argv[sys.argv.index("--") + 1:]
SCRATCH, OUT_NIF, PREVIEW, KIND = args[0], args[1], args[2], args[3]
NODE = {"hold": "OBHoldstone", "faction": "OBFactionstone", "clan": "OBClanstone"}[KIND]
RUNE_FILE = {"hold": "holdstonerune", "faction": "factionrune", "clan": "clanrune"}[KIND]
# Rune face and glow colours; make_dds.js and set_glow.js hold the same ones.
FACE = {"hold": (170, 215, 255), "faction": (255, 214, 130), "clan": (255, 150, 105)}[KIND]
GLOW = {"hold": (0.55, 0.8, 1.0), "faction": (1.0, 0.72, 0.25), "clan": (1.0, 0.3, 0.12)}[KIND]
VAN = SCRATCH + r"\vanilla\meshes"
TEX = SCRATCH + r"\build\textures"

bpy.ops.wm.read_factory_settings(use_empty=True)
addon_utils.enable("io_scene_nifly", default_set=True)

# ── 1. Vanilla scaffolding ────────────────────────────────────────────────────
bpy.ops.import_scene.pynifly(filepath=VAN + r"\dlc02\landscape\standingstone\dlc2standingstonesun.nif")
glow_mat = bpy.data.materials["DLC2SSSun:4.Mat"]
glow_mat.use_fake_user = True
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)

bpy.ops.import_scene.pynifly(filepath=VAN + r"\clutter\quest\tg08standingstone.nif")
root = bpy.data.objects["TG08StandingStone:ROOT"]
coll = bpy.data.objects["bhkConvexVerticesShape"]
old = bpy.data.objects["TG08StandingStone:0"]
base_mat = old.data.materials[0]
base_mat.use_fake_user = True
template_props = {k: old[k] for k in old.keys() if not k.startswith("_")}
bpy.data.objects.remove(old, do_unlink=True)
root["pynNodeName"] = NODE
root.name = NODE + ":ROOT"


import os


def _png_twin(path):
    """Blender cannot show uncompressed DDS; give it a PNG twin with the same
    pixels. The exporter writes the path with a .dds suffix either way."""
    png = path[:-4] + ".png"
    if os.path.exists(png):
        return png
    if "oathbound" not in path.lower():
        return path
    across = lambda v: 1 - abs(v - 0.5) * 2
    s = 64
    img = bpy.data.images.new(os.path.basename(png), s, s, alpha=True)
    px = []
    for y in range(s):
        for x in range(s):
            v = y / s
            if path.lower().endswith("_n.dds"):
                px += [0.5, 0.5, 1.0, 1.0]
            elif path.lower().endswith("_g.dds"):
                k = (150 + 105 * across(v)) / 255
                px += [k, k, k, 1.0]
            else:
                k = 0.75 + 0.25 * across(v)
                px += [FACE[0] * k / 255, FACE[1] * k / 255, FACE[2] * k / 255 if KIND != "hold" else 1.0, 1.0]
    img.pixels = px
    img.filepath_raw = png
    img.file_format = "PNG"
    img.save()
    return png


def set_image(mat, node_name, path):
    n = mat.node_tree.nodes.get(node_name)
    if n is None:
        return False
    n.image = bpy.data.images.load(_png_twin(path), check_existing=True)
    return True


def textured(src, name, diffuse, normal, glow=None):
    m = src.copy()
    m.name = name
    set_image(m, "Diffuse_Texture", TEX + "\\" + diffuse)
    set_image(m, "Normal_Texture", TEX + "\\" + normal)
    m["BSShaderTextureSet_Diffuse"] = "textures\\" + diffuse
    m["BSShaderTextureSet_Normal"] = "textures\\" + normal
    if glow:
        m["BSShaderTextureSet_Glow"] = "textures\\" + glow
        set_image(m, "Glow_Texture", TEX + "\\" + glow)
    return m


mat_stone = textured(base_mat, NODE + ":Stone.Mat",
                     r"architecture\windhelm\whstoneroughsurface.dds",
                     r"architecture\windhelm\whstoneroughsurface_n.dds")
mat_trim = textured(base_mat, NODE + ":Plinth.Mat",
                    r"architecture\windhelm\whtrimstone1.dds",
                    r"architecture\windhelm\whtrimstone1_n.dds")
mat_rune = textured(glow_mat, NODE + ":Rune.Mat",
                    "oathbound\\holdstone\\" + RUNE_FILE + ".dds",
                    r"oathbound\holdstone\holdstonerune_n.dds",
                    r"oathbound\holdstone\holdstonerune_g.dds")
for n in mat_rune.node_tree.nodes:
    if n.type == "GROUP":
        if "Emission Color" in n.inputs:
            n.inputs["Emission Color"].default_value = (*GLOW, 1.0)
        if "Emission Strength" in n.inputs:
            n.inputs["Emission Strength"].default_value = 2.0

# ── 2. Geometry helpers ───────────────────────────────────────────────────────
rng = random.Random(1715)


def box_uv(bm, scale):
    uv = bm.loops.layers.uv.verify()
    for f in bm.faces:
        n = f.normal
        ax = max(range(3), key=lambda i: abs(n[i]))
        for l in f.loops:
            c = l.vert.co
            if ax == 0:
                u, v = c.y, c.z
            elif ax == 1:
                u, v = c.x, c.z
            else:
                u, v = c.x, c.y
            l[uv].uv = (u * scale, v * scale)


def make_obj(name, bm, mat, uv_scale=None):
    if uv_scale:
        box_uv(bm, uv_scale)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    for p in me.polygons:
        p.use_smooth = False
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    o.parent = root
    for k, v in template_props.items():
        o[k] = v
    o["pynNodeName"] = name
    return o


def prism(bm, ring_lo, ring_hi):
    lo = [bm.verts.new(p) for p in ring_lo]
    hi = [bm.verts.new(p) for p in ring_hi]
    n = len(lo)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((lo[i], lo[j], hi[j], hi[i]))
    bm.faces.new(list(reversed(lo)))
    bm.faces.new(hi)


def octagon(r, z):
    return [(r * math.cos(math.pi / 8 + i * math.pi / 4), r * math.sin(math.pi / 8 + i * math.pi / 4), z)
            for i in range(8)]


if KIND == "hold":
    # ── 3. Plinth: two octagonal tiers, sunk a little so it sits on slopes ────────
    bm = bmesh.new()
    prism(bm, octagon(76, -14), octagon(76, 10))
    prism(bm, octagon(60, 10), octagon(60, 24))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    plinth = make_obj(NODE + ":Plinth", bm, mat_trim, uv_scale=1 / 64)

    # ── 4. Monolith: tapered, front/back faces flat for the runes ─────────────────
    Z0, Z1, APEX = 24, 178, 204
    HX0, HX1, HY0, HY1 = 30, 22, 20, 15


    def hx(z): return HX0 + (HX1 - HX0) * (z - Z0) / (Z1 - Z0)
    def hy(z): return HY0 + (HY1 - HY0) * (z - Z0) / (Z1 - Z0)


    def section(z, jitter):
        a, b = hx(z), hy(z)
        j = (lambda: rng.uniform(-jitter, jitter))
        return [(-a * 0.72, -b, z), (a * 0.72, -b, z),
                (a + j(), -b * 0.45, z), (a + j(), b * 0.45, z),
                (a * 0.72, b, z), (-a * 0.72, b, z),
                (-a + j(), b * 0.45, z), (-a + j(), -b * 0.45, z)]


    bm = bmesh.new()
    levels = [Z0, 62, 100, 140, Z1]
    rings = [[bm.verts.new(p) for p in section(z, 0 if z in (Z0, Z1) else 1.6)] for z in levels]
    for lo, hi in zip(rings, rings[1:]):
        for i in range(8):
            j = (i + 1) % 8
            bm.faces.new((lo[i], lo[j], hi[j], hi[i]))
    bm.faces.new(list(reversed(rings[0])))
    # hewn top: a slightly off-centre ridge instead of a clean point
    r1 = Vector((-6, 0, APEX - 4))
    r2 = Vector((5, 0, APEX))
    a1, a2 = bm.verts.new(r1), bm.verts.new(r2)
    top = rings[-1]
    bm.faces.new((top[0], top[1], a2, a1))
    bm.faces.new((top[1], top[2], a2))
    bm.faces.new((top[2], top[3], a2))
    bm.faces.new((top[3], top[4], a2))
    bm.faces.new((top[4], top[5], a1, a2))
    bm.faces.new((top[5], top[6], a1))
    bm.faces.new((top[6], top[7], a1))
    bm.faces.new((top[7], top[0], a1))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    monolith = make_obj(NODE + ":Stone", bm, mat_stone, uv_scale=1 / 96)

    STROKES = [
        ((0, 58), (0, 162)),                         # stem
        ((0, 140), (-11, 158)), ((0, 140), (11, 158)),  # upper arms
        ((0, 80), (-11, 62)), ((0, 80), (11, 62)),      # lower arms
        ((0, 96), (-9, 110)), ((-9, 110), (0, 124)),    # centre diamond
        ((0, 124), (9, 110)), ((9, 110), (0, 96)),
    ]
    foot = octagon(60, 0) + octagon(60, 24)
    solids = [monolith]

elif KIND == "faction":
    # A broad slab with a round top, flat front and back, between two posts
    # on one long step.
    HALF, DEPTH, SPRING = 38, 13, 112

    def hy(z): return DEPTH

    def box(bm, x0, x1, y, z0, z1, taper=0.0):
        t = 1 - taper
        cx = (x0 + x1) / 2
        lo = [(x0, -y, z0), (x1, -y, z0), (x1, y, z0), (x0, y, z0)]
        hi = [(cx + (p[0] - cx) * t, p[1] * t, z1) for p in lo]
        prism(bm, lo, hi)

    bm = bmesh.new()
    box(bm, -74, 74, 36, -14, 9)
    box(bm, -66, 66, 28, 9, 18)
    for side in (-1, 1):
        x = side * 52
        box(bm, x - 9, x + 9, 15, 18, 104, 0.12)
        box(bm, x - 11, x + 11, 17, 104, 114)
        box(bm, x - 9, x + 9, 14, 114, 128, 0.75)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    plinth = make_obj(NODE + ":Plinth", bm, mat_trim, uv_scale=1 / 64)

    outline = [(-HALF, 18), (HALF, 18), (HALF, 66), (HALF, SPRING)]
    outline += [(HALF * math.cos(i * math.pi / 10), SPRING + 40 * math.sin(i * math.pi / 10)) for i in range(1, 10)]
    outline += [(-HALF, SPRING), (-HALF, 66)]
    bm = bmesh.new()
    # The edge is chipped back from the flat faces.
    inner = [(x * 0.92, 18 if z == 18 else 85 + (z - 85) * 0.94) for x, z in outline]
    rim = [rng.uniform(-1.2, 1.2) if z != 18 else 0 for _, z in outline]
    front = [bm.verts.new((x, -DEPTH, z)) for x, z in inner]
    edge_f = [bm.verts.new((x + (r if x > 0 else -r), -DEPTH * 0.55, z)) for (x, z), r in zip(outline, rim)]
    edge_b = [bm.verts.new((x + (r if x > 0 else -r), DEPTH * 0.55, z)) for (x, z), r in zip(outline, rim)]
    back = [bm.verts.new((x, DEPTH, z)) for x, z in inner]
    for lo, hi in ((front, edge_f), (edge_f, edge_b), (edge_b, back)):
        for i in range(len(lo)):
            j = (i + 1) % len(lo)
            bm.faces.new((lo[i], lo[j], hi[j], hi[i]))
    bm.faces.new(front)
    bm.faces.new(list(reversed(back)))
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    monolith = make_obj(NODE + ":Stone", bm, mat_stone, uv_scale=1 / 96)

    def ring(r, n, cz):
        p = [(r * math.sin(i * 2 * math.pi / n), cz + r * math.cos(i * 2 * math.pi / n)) for i in range(n)]
        return [(p[i], p[(i + 1) % n]) for i in range(n)]

    CZ = 106
    STROKES = ring(25, 12, CZ) + ring(8, 6, CZ)
    STROKES += [((8 * math.sin(a), CZ + 8 * math.cos(a)), (25 * math.sin(a), CZ + 25 * math.cos(a)))
                for a in (i * math.pi / 3 for i in range(6))]
    STROKES += [((0, 81), (0, 36)), ((0, 58), (-10, 46)), ((0, 58), (10, 46))]
    foot = [(x, y, z) for x in (-66, 66) for y in (-28, 28) for z in (0, 18)] + [(x, y, 120) for x in (-60, 60) for y in (-12, 12)]
    solids = [monolith]

else:
    # Waist high, no plinth: a rough stone with rocks around its foot.
    Z0, Z1 = -12, 74

    def hx(z): return 21 + (13 - 21) * (z - Z0) / (Z1 - Z0)
    def hy(z): return 14 + (9 - 14) * (z - Z0) / (Z1 - Z0)

    def section(z, jitter):
        a, b = hx(z), hy(z)
        j = (lambda: rng.uniform(-jitter, jitter))
        return [(-a * 0.7, -b, z), (a * 0.7, -b, z),
                (a + j(), -b * 0.4, z + j()), (a + j(), b * 0.5, z + j()),
                (a * 0.7, b, z), (-a * 0.7, b, z),
                (-a + j(), b * 0.4, z + j()), (-a + j(), -b * 0.5, z + j())]

    bm = bmesh.new()
    rings = [[bm.verts.new(p) for p in section(z, 0 if z == Z0 else 2.2)] for z in (Z0, 14, 34, 54, Z1)]
    for lo, hi in zip(rings, rings[1:]):
        for i in range(8):
            j = (i + 1) % 8
            bm.faces.new((lo[i], lo[j], hi[j], hi[i]))
    bm.faces.new(list(reversed(rings[0])))
    peak = bm.verts.new((-4, 1, 88))
    for i in range(8):
        bm.faces.new((rings[-1][i], rings[-1][(i + 1) % 8], peak))
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    monolith = make_obj(NODE + ":Stone", bm, mat_stone, uv_scale=1 / 72)

    bm = bmesh.new()
    COUNT = 9
    for i in range(COUNT):
        a = (i + rng.uniform(-0.18, 0.18)) * 2 * math.pi / COUNT
        r = rng.uniform(29, 33)
        size = rng.uniform(7, 10.5)
        rock = bmesh.ops.create_icosphere(bm, subdivisions=1, radius=size)["verts"]
        turn = Matrix.Rotation(rng.uniform(0, math.pi), 3, "Z")
        for v in rock:
            p = turn @ Vector((v.co.x * 1.25, v.co.y * 0.95, v.co.z * 0.7))
            v.co = p * rng.uniform(0.85, 1.12) + Vector((r * math.cos(a), r * 0.85 * math.sin(a), 1))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    plinth = make_obj(NODE + ":Plinth", bm, mat_stone, uv_scale=1 / 40)

    # The rune of people and kin.
    STROKES = [((-7, 26), (-7, 64)), ((7, 26), (7, 64)), ((-7, 64), (7, 48)), ((7, 64), (-7, 48))]
    foot = octagon(22, 0)
    solids = [monolith]

# ── 5. Runes: glowing strokes standing just proud of the front and back faces ─
WIDTH, LIFT = (2.6 if KIND != "clan" else 2.2), 0.45

bm = bmesh.new()
uvl = bm.loops.layers.uv.verify()
for side in (-1, 1):
    for (x1, z1), (x2, z2) in STROKES:
        d = Vector((x2 - x1, z2 - z1)).normalized()
        nrm = Vector((-d.y, d.x)) * (WIDTH / 2)
        ext = d * (WIDTH / 2)   # square caps so joints meet cleanly
        pts = [(x1 - ext.x + nrm.x, z1 - ext.y + nrm.y), (x2 + ext.x + nrm.x, z2 + ext.y + nrm.y),
               (x2 + ext.x - nrm.x, z2 + ext.y - nrm.y), (x1 - ext.x - nrm.x, z1 - ext.y - nrm.y)]
        vs = [bm.verts.new((x, side * (hy(z) + LIFT), z)) for x, z in pts]
        # winding: this order faces +Y, so reverse it on the front (-Y) face
        f = bm.faces.new(vs if side > 0 else list(reversed(vs)))
        for l, (u, v) in zip(f.loops, [(0, 0), (1, 0), (1, 1), (0, 1)]):
            l[uvl].uv = (u, v)
bm.normal_update()
runes = make_obj(NODE + ":Rune", bm, mat_rune)

# ── 6. Collision: one convex hull around plinth top and monolith ──────────────
pts = [o.matrix_world @ v.co for o in solids for v in o.data.vertices]
pts += [Vector(p) for p in foot]
bm = bmesh.new()
for p in pts:
    bm.verts.new(coll.matrix_world.inverted() @ p)
bmesh.ops.convex_hull(bm, input=bm.verts)
me = bpy.data.meshes.new("bhkConvexVerticesShape")
bm.to_mesh(me)
bm.free()
old_me = coll.data
coll.data = me
bpy.data.meshes.remove(old_me)

# ── 7. Export ─────────────────────────────────────────────────────────────────
for o in bpy.data.objects:
    print("OBJ", o.name, o.type, "parent=", o.parent.name if o.parent else None,
          "dims=", tuple(round(d, 1) for d in o.dimensions))
for n in mat_rune.node_tree.nodes:
    print("RUNE NODE", n.type, n.name, getattr(n, "image", None) and n.image.filepath)
os.makedirs(os.path.dirname(OUT_NIF), exist_ok=True)
bpy.ops.object.select_all(action="SELECT")
bpy.context.view_layer.objects.active = root
bpy.ops.export_scene.pynifly(filepath=OUT_NIF, target_game="SKYRIMSE")
print("EXPORTED", OUT_NIF)

# ── 8. Preview render ─────────────────────────────────────────────────────────
scene = bpy.context.scene
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
scene.collection.objects.link(cam)
# One camera for all three, so the previews show their sizes.
cam.location = (190, -300, 150)
cam.rotation_euler = (Vector((0, 0, 100)) - cam.location).to_track_quat("-Z", "Y").to_euler()
cam.data.lens = 50
scene.camera = cam
sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
sun.data.energy = 3.0
sun.rotation_euler = (math.radians(50), 0, math.radians(30))
scene.collection.objects.link(sun)
ground = bpy.data.meshes.new("ground")
ground.from_pydata([(-400, -400, 0), (400, -400, 0), (400, 400, 0), (-400, 400, 0)], [], [(0, 1, 2, 3)])
g = bpy.data.objects.new("ground", ground)
scene.collection.objects.link(g)
coll.hide_render = True
world = bpy.data.worlds.new("w")
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (0.35, 0.42, 0.5, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = 0.6
scene.world = world
scene.render.engine = "BLENDER_EEVEE"
scene.render.resolution_x, scene.render.resolution_y = 900, 1100
scene.render.filepath = PREVIEW
bpy.ops.render.render(write_still=True)
print("RENDERED", PREVIEW)
