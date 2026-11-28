"""Builds a guard cuirass from scratch around the vanilla male body: quilted
gambeson and trousers, lamellar rows, banded pauldrons, a wool mantle with a
rolled hood, a belt with the hold emblem as its plate, and leather tassets.
Every piece is placed by casting rays at the body and takes its bone weights
from the nearest body surface.

blender -b --factory-startup -P forge.py -- <spec.json>

spec: {
  "body": "<malebody_1.nif>",          full vanilla body (shapes are derived from it)
  "rig": "<a vanilla cuirass nif>",    supplies the skeleton (with skirt bones) and the shader template
  "textures": "<folder holding textures\\oathbound\\<hold>\\>",
  "hold": "hjaalmarch",
  "out": "<out.nif>" | "",
  "preview": "<prefix>" | "", "previewTextures": "<Data-like folder for vanilla textures>",
  "views": {"front": 20, ...}
}
"""
import bpy, bmesh, sys, os, json, math, addon_utils
from collections import defaultdict
from mathutils import Vector, Matrix
from mathutils.bvhtree import BVHTree
from mathutils.interpolate import poly_3d_calc

spec = json.load(open(sys.argv[sys.argv.index("--") + 1]))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
bpy.ops.wm.read_factory_settings(use_empty=True)
addon_utils.enable("io_scene_nifly", default_set=True)

Z = Vector((0, 0, 1))
TEX = os.path.join(spec["textures"], "textures", "oathbound", spec["hold"])

# ── load rig + body ─────────────────────────────────────────────────────────
bpy.ops.import_scene.pynifly(filepath=spec["rig"])
arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
template = next(o for o in bpy.data.objects if o.type == "MESH" and "body" not in o.name.lower())
template_mat = template.data.materials[0]
for o in [o for o in bpy.data.objects if o.type == "MESH"]:
    if o is not template:
        bpy.data.objects.remove(o, do_unlink=True)

before = set(bpy.data.objects)
bpy.ops.object.select_all(action="DESELECT")
arm.select_set(True); bpy.context.view_layer.objects.active = arm
bpy.ops.import_scene.pynifly(filepath=spec["body"])
new = [o for o in bpy.data.objects if o not in before]
meshes = sorted((o for o in new if o.type == "MESH"), key=lambda o: -len(o.data.vertices))
body = meshes[0]
for o in new:
    if o.type not in ("ARMATURE", "MESH"):
        bpy.data.objects.remove(o, do_unlink=True)
for m in body.modifiers:
    if m.type == "ARMATURE":
        m.object = arm
if body.parent is not arm:
    mw = body.matrix_world.copy(); body.parent = arm; body.matrix_world = mw
# Reference surface: the body plus the underwear that fills its hips. Body
# vertices keep their indices (they come first).
ref = body.copy(); ref.data = body.data.copy(); bpy.context.collection.objects.link(ref)
bpy.ops.object.select_all(action="DESELECT")
for o in meshes[1:]:
    o.select_set(True)
ref.select_set(True); bpy.context.view_layer.objects.active = ref
if len(meshes) > 1:
    bpy.ops.object.join()
bpy.ops.object.select_all(action="DESELECT")

bones = {b.name: arm.matrix_world @ b.head_local for b in arm.data.bones}
BW = ref.matrix_world
P = [BW @ v.co for v in ref.data.vertices]
gname = {g.index: g.name for g in ref.vertex_groups}
WEIGHTS = []
for v in ref.data.vertices:
    WEIGHTS.append({gname[g.group]: g.weight for g in v.groups if not gname[g.group].startswith("SBP") and g.weight > 0})

def armw(w):
    return sum(x for g, x in w.items() if "upperarm" in g.lower() or "forearm" in g.lower())

def side_axis(x):
    s = "L" if x < 0 else "R"
    return bones[f"NPC UpperArm.{s}"], bones[f"NPC Forearm.{s}"]

def arm_t(p):
    S, E = side_axis(p.x)
    d = E - S
    return (p - S).dot(d) / d.length_squared

# Triangles of the body, all and torso only (no arm-dominant faces).
bm_body = bmesh.new(); bm_body.from_mesh(ref.data)
tris_all = [[l.vert.index for l in t] for t in bm_body.calc_loop_triangles()]
bm_body.free()
tris_torso = [t for t in tris_all if max(armw(WEIGHTS[i]) for i in t) < 0.3]
BVH_ALL = BVHTree.FromPolygons(P, tris_all)
BVH_TORSO = BVHTree.FromPolygons(P, tris_torso)

def ray(bvh, origin, direction):
    loc, n, idx, d = bvh.ray_cast(origin, direction)
    if loc is None:
        return None
    if n.dot(direction) < 0:
        n = -n
    return loc, n

def weights_at(p, bvh, tris):
    loc, n, idx, d = bvh.find_nearest(p)
    t = tris[idx]
    f = poly_3d_calc([P[i] for i in t], loc)
    acc = defaultdict(float)
    for i, k in zip(t, f):
        for g, w in WEIGHTS[i].items():
            acc[g] += w * k
    return acc

def top4(acc):
    best = sorted(acc.items(), key=lambda kv: -kv[1])[:4]
    s = sum(w for _, w in best) or 1
    return {g: w / s for g, w in best if w > 1e-4}

def chain(d, links):
    """Weights along a bone chain: links = [(bone, depth), ...] by depth."""
    if d <= links[0][1]:
        return {links[0][0]: 1.0}
    for (a, da), (b, db) in zip(links, links[1:]):
        if d <= db:
            f = (d - da) / (db - da)
            return {a: 1 - f, b: f}
    return {links[-1][0]: 1.0}

# ── mesh assembly ───────────────────────────────────────────────────────────
class Piece:
    """Accumulates quads with UVs and per-vertex weights."""

    def __init__(self):
        self.co, self.w, self.faces, self.uvs = [], [], [], []

    def grid(self, pts, uvs, weights, close_u=False):
        """pts/uvs/weights: rows (v) of columns (u)."""
        rows, cols = len(pts), len(pts[0])
        base = len(self.co)
        for r in range(rows):
            for c in range(cols):
                self.co.append(pts[r][c]); self.w.append(weights[r][c])
        cu = cols if close_u else cols - 1
        for r in range(rows - 1):
            for c in range(cu):
                c2 = (c + 1) % cols
                idx = [base + r * cols + c, base + r * cols + c2, base + (r + 1) * cols + c2, base + (r + 1) * cols + c]
                uv = [uvs[r][c], uvs[r][c2], uvs[r + 1][c2], uvs[r + 1][c]]
                if close_u and c2 == 0:
                    du = uvs[r][c][0] - uvs[r][0][0]
                    uv[1] = (uvs[r][0][0] + du + (uvs[r][1][0] - uvs[r][0][0]), uv[1][1])
                    uv[2] = (uvs[r + 1][0][0] + du + (uvs[r + 1][1][0] - uvs[r + 1][0][0]), uv[2][1])
                self.faces.append(idx); self.uvs.append(uv)

    def build(self, name, outward=None):
        me = bpy.data.meshes.new(name)
        me.from_pydata([tuple(c) for c in self.co], [], self.faces)
        uvl = me.uv_layers.new(name="UVMap")
        k = 0
        for poly, uv in zip(me.polygons, self.uvs):
            for li, u in zip(poly.loop_indices, uv):
                uvl.data[li].uv = u
        ob = bpy.data.objects.new(name, me)
        bpy.context.collection.objects.link(ob)
        for i, w in enumerate(self.w):
            for g, x in w.items():
                vg = ob.vertex_groups.get(g) or ob.vertex_groups.new(name=g)
                vg.add([i], x, "REPLACE")
        return ob

def solidify(ob, thickness):
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True); bpy.context.view_layer.objects.active = ob
    m = ob.modifiers.new("solid", "SOLIDIFY")
    m.thickness = thickness; m.offset = -1; m.use_even_offset = True
    bpy.ops.object.modifier_apply(modifier=m.name)

def frame(n, tangent):
    """Plate axes: right (along tangent), down (towards -Z), normal n."""
    right = (tangent - n * tangent.dot(n)).normalized()
    down = n.cross(right).normalized()
    if down.z > 0:
        down = -down
    if right.cross(down).dot(n) < 0:
        right = -right
    return right, down

def perimeter(bvh, z, cy=-1.5, steps=240, smooth=3):
    """Points + outward normals around the torso at height z, by arc length."""
    pts = []
    for k in range(steps):
        a = 2 * math.pi * k / steps
        d = Vector((math.sin(a), math.cos(a), 0))
        h = ray(bvh, Vector((0, cy, z)), d)
        if h:
            pts.append([h[0], h[1], a])
    for _ in range(smooth):
        pts = [[(pts[i - 1][0] + pts[i][0] * 2 + pts[(i + 1) % len(pts)][0]) / 4,
                (pts[i - 1][1] + pts[i][1] * 2 + pts[(i + 1) % len(pts)][1]).normalized(), pts[i][2]] for i in range(len(pts))]
    for p in pts:  # keep normals horizontal-ish
        p[1].z *= 0.3; p[1].normalize()
    arc = [0.0]
    for i in range(1, len(pts) + 1):
        arc.append(arc[-1] + (pts[i % len(pts)][0] - pts[i - 1][0]).length)
    return pts, arc

def along(pts, arc, s):
    """Point, normal and tangent at arc length s on a closed perimeter."""
    L = arc[-1]; s %= L
    lo, hi = 0, len(pts)
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if arc[mid] <= s:
            lo = mid
        else:
            hi = mid
    f = (s - arc[lo]) / max(arc[lo + 1] - arc[lo], 1e-6)
    a, b = pts[lo], pts[(lo + 1) % len(pts)]
    return a[0].lerp(b[0], f), a[1].lerp(b[1], f).normalized(), (b[0] - a[0]).normalized()

pieces = defaultdict(list)  # material name -> objects

# ── gambeson (body-derived) ─────────────────────────────────────────────────
SLEEVE_T = 0.86
gb = bmesh.new(); gb.from_mesh(ref.data)
gb.verts.ensure_lookup_table()
dl = gb.verts.layers.deform.active
drop = []
for v in gb.verts:
    p = P[v.index]; w = WEIGHTS[v.index]
    if p.z < 58 or (p.z > 108.5 and abs(p.x) < 7.5):
        drop.append(v); continue
    if armw(w) > 0.5 and arm_t(p) > SLEEVE_T:
        drop.append(v)
bmesh.ops.delete(gb, geom=drop, context="VERTS")
gb.normal_update()
for v in gb.verts:
    v.co = BW.inverted() @ (BW @ v.co + (BW.to_3x3() @ v.normal).normalized() * 0.9)
# Straighten the cuffs: boundary verts on the arm move to the cut line.
for v in gb.verts:
    if v.is_boundary:
        p = BW @ v.co
        if abs(p.x) > 12 and p.z > 75:
            S, E = side_axis(p.x)
            t = arm_t(p)
            if t > SLEEVE_T - 0.15:
                v.co = BW.inverted() @ (p + (E - S) * (SLEEVE_T - t))
uvl = gb.loops.layers.uv.active
for f in gb.faces:
    cs = [BW @ v.co for v in f.verts]
    c = sum(cs, Vector()) / len(cs)
    isarm = sum(armw({gname[g]: x for g, x in v[dl].items()}) for v in f.verts) / len(f.verts) > 0.5
    for l, p in zip(f.loops, cs):
        if isarm:
            S, E = side_axis(p.x); d = (E - S).normalized()
            up = (Z - d * Z.dot(d)).normalized(); side = d.cross(up)
            r = p - (S + d * (p - S).dot(d))
            ang = math.atan2(r.dot(side), r.dot(up))
            l[uvl].uv = (ang * 5 / 24, -(p - S).dot(d) / 24)
        else:
            ang = math.atan2(p.x, p.y)
            l[uvl].uv = (ang * 16 / 24, p.z / 24)
    # fix wrap seam per face
    us = [l[uvl].uv.x for l in f.loops]
    if max(us) - min(us) > 1.5:
        for l in f.loops:
            if l[uvl].uv.x < 0:
                l[uvl].uv.x += 2 * math.pi * (5 if isarm else 16) / 24
me = bpy.data.meshes.new("gambeson"); gb.to_mesh(me); gb.free()
gam = bpy.data.objects.new("gambeson", me); bpy.context.collection.objects.link(gam)
gam.matrix_world = BW
for g in ref.vertex_groups:
    gam.vertex_groups.new(name=g.name)
pieces["gambeson"].append(gam)

# ── gambeson skirt: four panels ─────────────────────────────────────────────
Z_TOP, Z_BOT = 70.0, 37.0
top = []
for k in range(120):
    a = 2 * math.pi * k / 120
    h = ray(BVH_ALL, Vector((0, -1.0, 66)), Vector((math.sin(a), math.cos(a), 0)))
    top.append((h[0] - Vector((0, -1.0, 66))).length if h else 14)
for _ in range(6):
    top = [(top[i - 1] + 2 * top[i] + top[(i + 1) % 120]) / 4 for i in range(120)]

def skirt_r(a, z, extra=0.0):
    k = (a % (2 * math.pi)) / (2 * math.pi) * 120
    i = int(k) % 120; f = k - int(k)
    r0 = top[i] * (1 - f) + top[(i + 1) % 120] * f
    d = (Z_TOP - z) / (Z_TOP - Z_BOT)
    flare = 3 + 3.5 * abs(math.sin(a))
    return r0 + 1.6 + flare * d + extra

def skirt_pt(a, z, extra=0.0):
    r = skirt_r(a, z, extra)
    return Vector((math.sin(a) * r, -1.0 + math.cos(a) * r, z))

PANELS = [  # centre angle, half width (deg), extra offset, weight chain
    (0, 52, 0.5, [("NPC Pelvis", 0), ("SkirtFBone01", 0.15), ("SkirtFBone02", 0.5), ("SkirtFBone03", 0.95)]),
    (180, 52, 0.5, [("NPC Pelvis", 0), ("SkirtBBone01", 0.15), ("SkirtBBone02", 0.5), ("SkirtBBone03", 0.95)]),
    (90, 55, 0.0, [("NPC Pelvis", 0.05), ("NPC Thigh.R", 0.45)]),
    (270, 55, 0.0, [("NPC Pelvis", 0.05), ("NPC Thigh.L", 0.45)]),
]
sk = Piece()
for ca, hw, extra, links in PANELS:
    cols, rows = 14, 11
    pts, uvs, ws = [], [], []
    for r in range(rows):
        d = r / (rows - 1)
        z = Z_TOP - (Z_TOP - Z_BOT) * d
        prow, urow, wrow = [], [], []
        for c in range(cols):
            a = math.radians(ca - hw + 2 * hw * c / (cols - 1))
            zz = z + (0.7 * math.sin(a * 14) if r == rows - 1 else 0)
            p = skirt_pt(a, zz, extra)
            prow.append(p); urow.append((a * 16 / 24, zz / 24)); wrow.append(chain(d, links))
        pts.append(prow); uvs.append(urow); ws.append(wrow)
    # Rows go downward; flip so faces point outward.
    sk.grid(pts[::-1], uvs[::-1], ws[::-1])
skirt = sk.build("skirt")
pieces["gambeson"].append(skirt)

# ── lamellar ────────────────────────────────────────────────────────────────
lam = Piece()
PW, PH = 2.9, 4.6
for row in range(8):
    zc = 96.5 - row * 3.35
    pts, arc = perimeter(BVH_TORSO, zc)
    n_pl = max(8, round(arc[-1] / 2.45))
    step = arc[-1] / n_pl
    for k in range(n_pl):
        s = (k + (0.5 if row % 2 else 0)) * step
        c, n, tan = along(pts, arc, s)
        right, down = frame(n, tan)
        gp, gu, gw = [], [], []
        for j in range(5):
            t = j / 4
            prow, urow, wrow = [], [], []
            for i in range(3):
                u = i / 2
                off = 1.7 + 0.75 * t + 0.25 * (1 - (2 * u - 1) ** 2)
                p = c + right * (u - 0.5) * PW + down * (t - 0.25) * PH + n * off
                prow.append(p); urow.append((u, 1 - t)); wrow.append(top4(weights_at(c + down * (t - 0.25) * PH, BVH_TORSO, tris_torso)))
            gp.append(prow); gu.append(urow); gw.append(wrow)
        lam.grid(gp, gu, gw)
lamellar = lam.build("lamellar")
solidify(lamellar, 0.3)
pieces["lamellar"].append(lamellar)

# ── pauldrons: four lames per side, rays out from the upper arm axis ────────
pa = Piece()
for sx in (-1, 1):
    S, E = side_axis(sx)
    d = (E - S); dn = d.normalized()
    up = (Z - dn * Z.dot(dn)).normalized(); side = dn.cross(up)
    if side.x * sx < 0:
        side = -side
    for i in range(4):
        t0 = -0.14 + i * 0.17; t1 = t0 + 0.25
        gp, gu, gw = [], [], []
        for j in range(5):
            t = t0 + (t1 - t0) * j / 4
            prow, urow, wrow = [], [], []
            for c in range(17):
                ang = math.radians(-115 + 230 * c / 16)
                dirv = (up * math.cos(ang) + side * math.sin(ang)).normalized()
                o = S + d * t
                h = ray(BVH_ALL, o, dirv)
                p = (h[0] if h else o + dirv * 6)
                off = 2.0 + 0.5 * i + 0.5 * (j / 4)
                prow.append(p + dirv * off)
                urow.append((ang * 6 / 24, 1 - j / 4))
                wrow.append(top4(weights_at(p, BVH_ALL, tris_all)))
            gp.append(prow); gu.append(urow); gw.append(wrow)
        # smooth the rows a little (rays hit uneven skin)
        for _ in range(2):
            gp = [[(r[max(c - 1, 0)] + r[c] * 2 + r[min(c + 1, len(r) - 1)]) / 4 for c in range(len(r))] for r in gp]
        if sx < 0:
            gp = [r[::-1] for r in gp]; gu = [r[::-1] for r in gu]; gw = [r[::-1] for r in gw]
        pa.grid(gp, gu, gw)
paul = pa.build("pauldrons")
solidify(paul, 0.45)
pieces["iron"].append(paul)

# ── mantle + rolled hood: rays out from inside the upper chest ──────────────
MC = Vector((0, -3.0, 100.0))
ma = Piece()
AZ, EL = 72, 9
grid_p, grid_n = [], []
for e in range(EL):
    prow, nrow = [], []
    for a in range(AZ):
        az = 2 * math.pi * a / AZ
        side = abs(math.sin(az))
        lo = -6 + 16 * side
        el = math.radians(lo + (44 - lo) * e / (EL - 1))
        dirv = Vector((math.sin(az) * math.cos(el), math.cos(az) * math.cos(el), math.sin(el)))
        h = ray(BVH_ALL, MC, dirv)
        p, n = (h if h else (MC + dirv * 12, dirv))
        prow.append(p); nrow.append(n)
    grid_p.append(prow); grid_n.append(nrow)
for _ in range(4):
    grid_p = [[(grid_p[e][a - 1] + grid_p[e][(a + 1) % AZ] + grid_p[max(e - 1, 0)][a] + grid_p[min(e + 1, EL - 1)][a] + grid_p[e][a] * 4) / 8
               for a in range(AZ)] for e in range(EL)]
mp, mu, mw = [], [], []
for e in range(EL):
    prow, urow, wrow = [], [], []
    for a in range(AZ):
        p = grid_p[e][a]; n = (p - MC).normalized().lerp(grid_n[e][a], 0.5).normalized()
        off = 4.2 + (0.8 if e == 0 else 0)  # hem flares out a little
        prow.append(p + n * off)
        urow.append((a / AZ * 6, e / (EL - 1) * 0.8))
        wrow.append(top4(weights_at(p, BVH_ALL, tris_all)))
    mp.append(prow); mu.append(urow); mw.append(wrow)
ma.grid(mp, mu, mw, close_u=True)
# Rolled hood around the top edge, thick at the back.
ring = mp[-1]; ringw = mw[-1]
SEG = 10
hp, hu, hw_ = [], [], []
for s in range(SEG + 1):
    phi = 2 * math.pi * s / SEG
    prow, urow, wrow = [], [], []
    for a in range(AZ):
        az = 2 * math.pi * a / AZ
        back = max(0.0, -math.cos(az)) ** 2
        R = 1.7 * (1 + 1.2 * back)
        p = ring[a]
        out = Vector((p.x, p.y + 3.0, 0)).normalized()
        centre = p + out * (R * 0.5) - Vector((0, 1.2 * back, 1.0 + 3.0 * back))
        q = centre + (out * math.cos(phi) + Z * math.sin(phi)) * R
        prow.append(q); urow.append((a / AZ * 8, s / SEG)); wrow.append(ringw[a])
    hp.append(prow); hu.append(urow); hw_.append(wrow)
ma.grid(hp, hu, hw_, close_u=True)
mantle = ma.build("mantle")
pieces["wool"].append(mantle)

# ── belt, buckle and tassets ────────────────────────────────────────────────
le = Piece()
pts, arc = perimeter(BVH_TORSO, 70.5)
n_s = 96
bp, bu, bw = [], [], []
for j, dz in enumerate((-2.1, 0, 2.1)):
    prow, urow, wrow = [], [], []
    for k in range(n_s):
        s = arc[-1] * k / n_s
        c, n, tan = along(pts, arc, s)
        prow.append(c + n * (3.5 + (0.2 if j == 1 else 0)) + Vector((0, 0, dz)))
        urow.append((s / 14, j / 2)); wrow.append(top4(weights_at(c, BVH_TORSO, tris_torso)))
    bp.append(prow); bu.append(urow); bw.append(wrow)
le.grid(bp, bu, bw, close_u=True)
TASSETS = [(-24, PANELS[0][3]), (24, PANELS[0][3]), (180 - 24, PANELS[1][3]), (180 + 24, PANELS[1][3])]
for ca, links in TASSETS:
    gp, gu, gw = [], [], []
    for r in range(9):
        d = r / 8
        z = 70 - 22 * d
        prow, urow, wrow = [], [], []
        for c in range(6):
            a = math.radians(ca - 17 + 34 * c / 5)
            prow.append(skirt_pt(a, z, 1.4 + 0.3 * math.sin(c / 5 * math.pi)))
            urow.append((r / 8 * 1.6, c / 5)); wrow.append(chain(d * 0.8, links))
        gp.append(prow); gu.append(urow); gw.append(wrow)
    le.grid(gp[::-1], gu[::-1], gw[::-1])
leather = le.build("leather")
solidify(leather, 0.4)
pieces["leather"].append(leather)

# ── belt plate: the hold's emblem, riveted onto the belt front ──────────────
c, n, tan = along(pts, arc, 0.0)
right, down = frame(n, tan)
R = 3.7
bo = Piece()
w = top4(weights_at(c, BVH_TORSO, tris_torso))
gp, gu, gw = [], [], []
for ri in range(7):
    rr = ri / 6
    prow, urow, wrow = [], [], []
    for k in range(33):
        a = 2 * math.pi * k / 32
        x, y = math.cos(a) * rr, math.sin(a) * rr
        dome = 0.6 * (1 - rr * rr)
        prow.append(c + n * (4.0 + dome) + right * x * R - down * y * R)
        urow.append((0.5 + 0.5 * x, 0.5 + 0.5 * y)); wrow.append(w)
    gp.append(prow); gu.append(urow); gw.append(wrow)
bo.grid(gp, gu, gw)
boss = bo.build("belt_plate")
solidify(boss, 0.5)
pieces["emblem"].append(boss)

# ── trousers (body-derived legs, hip to ankle) ──────────────────────────────
ANKLE, CALF_TOP = 12.5, 34.0
tb = bmesh.new(); tb.from_mesh(ref.data); tb.verts.ensure_lookup_table()
drop = [v for v in tb.verts if not (ANKLE - 1.5 < P[v.index].z < 66 and armw(WEIGHTS[v.index]) < 0.5)]
bmesh.ops.delete(tb, geom=drop, context="VERTS")
tb.normal_update()
inv = BW.inverted()
for v in tb.verts:
    p = BW @ v.co
    off = 0.35 + 0.45 * min(1.0, max(0.0, (p.z - CALF_TOP) / 12))  # snug below the knee for boots
    q = p + (BW.to_3x3() @ v.normal).normalized() * off
    if v.is_boundary and q.z < ANKLE + 2:
        q.z = ANKLE
    v.co = inv @ q
# Cut at the knee line so no face straddles the two partitions.
bmesh.ops.bisect_plane(tb, geom=tb.verts[:] + tb.edges[:] + tb.faces[:],
                       plane_co=inv @ Vector((0, 0, CALF_TOP)), plane_no=(BW.to_3x3().inverted().transposed().inverted() @ Z).normalized())
uvl = tb.loops.layers.uv.active
for f in tb.faces:
    for l in f.loops:
        p = BW @ l.vert.co
        s = 1 if p.x >= 0 else -1
        lx = s * (6.6 + (10.1 - 6.6) * (68.9 - p.z) / 35.4) if p.z > 33.5 else s * 10.1
        ang = math.atan2((p.x - lx) * s, p.y + 1.0)  # seam on the outside of the leg
        l[uvl].uv = ((ang / math.pi + 1) / 2, p.z / 40)
me = bpy.data.meshes.new("trousers"); tb.to_mesh(me); tb.free()
trs = bpy.data.objects.new("trousers", me); bpy.context.collection.objects.link(trs)
trs.matrix_world = BW
for g in ref.vertex_groups:
    trs.vertex_groups.new(name=g.name)
pieces["trousers"].append(trs)

# ── skin left showing ───────────────────────────────────────────────────────
sb = bmesh.new(); sb.from_mesh(body.data); sb.verts.ensure_lookup_table()
drop = []
for v in sb.verts:
    p = P[v.index]; w = WEIGHTS[v.index]
    keep = (armw(w) > 0.5 and arm_t(p) > SLEEVE_T - 0.1) or p.z < ANKLE + 1 or (p.z > 107 and abs(p.x) < 7.5)
    if not keep:
        drop.append(v)
bmesh.ops.delete(sb, geom=drop, context="VERTS")
sb.to_mesh(body.data); sb.free()
body.name = "MaleBody"
bpy.data.objects.remove(ref, do_unlink=True)

# ── materials, partitions, join, parent ─────────────────────────────────────
final = [body]
for mat_name, objs in pieces.items():
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    ob = objs[0]
    ob.name = f"{spec['hold'].capitalize()}{mat_name.capitalize()}"
    ob.data.name = ob.name
    # Weights: at most four bones, normalized; one body partition.
    vgs = {g.index: g.name for g in ob.vertex_groups}
    for g in list(ob.vertex_groups):
        if g.name.startswith("SBP"):
            ob.vertex_groups.remove(g)
    for v in ob.data.vertices:
        ws = sorted(((vgs[g.group], g.weight) for g in v.groups if not vgs[g.group].startswith("SBP")), key=lambda x: -x[1])
        keep = ws[:4]; tot = sum(x for _, x in keep) or 1
        for name, _ in ws[4:]:
            ob.vertex_groups[name].remove([v.index])
        for name, x in keep:
            ob.vertex_groups[name].add([v.index], x / tot, "REPLACE")
    # Trouser legs below the knee sit in the calves partition, so boots that
    # cover slot 38 hide them.
    # Faces are split by their centre; a vertex on the line sits in both.
    upper, lower = set(), set()
    for poly in ob.data.polygons:
        low = mat_name == "trousers" and (ob.matrix_world @ poly.center).z < CALF_TOP
        (lower if low else upper).update(poly.vertices)
    ob.vertex_groups.new(name="SBP_32_BODY").add(sorted(upper), 1.0, "REPLACE")
    if lower:
        ob.vertex_groups.new(name="SBP_38_CALVES").add(sorted(lower), 1.0, "REPLACE")
    for g in list(ob.vertex_groups):
        if not g.name.startswith("SBP") and g.name not in bones:
            ob.vertex_groups.remove(g)
    # Material: the vanilla armor shader with this set's textures.
    m = template_mat.copy(); m.name = ob.name
    rel = f"textures\\oathbound\\{spec['hold']}\\{mat_name}"
    m["BSShaderTextureSet_Diffuse"] = rel + ".dds"
    m["BSShaderTextureSet_Normal"] = rel + "_n.dds"
    for nd in m.node_tree.nodes:
        if nd.type == "TEX_IMAGE":
            f = os.path.join(TEX, mat_name + ("_n.dds" if "Normal" in nd.name else ".dds"))
            if "Normal" in nd.name or "Diffuse" in nd.name:
                nd.image = bpy.data.images.load(f)
                if "Normal" in nd.name:
                    nd.image.colorspace_settings.name = "Non-Color"
    ob.data.materials.clear(); ob.data.materials.append(m)
    if not any(md.type == "ARMATURE" for md in ob.modifiers):
        md = ob.modifiers.new("Armature", "ARMATURE"); md.object = arm
    mw_ = ob.matrix_world.copy(); ob.parent = arm; ob.matrix_world = mw_
    for k in ("pynBlockName", "PYN_GAME", "PYN_RENAME_BONES", "PYN_BLENDER_XF", "PYN_RENAME_BONES_NIFTOOLS"):
        if k in template:
            ob[k] = template[k]
    final.append(ob)
bpy.data.objects.remove(template, do_unlink=True)

print("BUILT " + json.dumps([[o.name, len(o.data.vertices)] for o in final]))

if spec.get("out"):
    os.makedirs(os.path.dirname(spec["out"]), exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    for o in final:
        o.select_set(True)
    arm.select_set(True)
    bpy.context.view_layer.objects.active = final[0]
    bpy.ops.export_scene.pynifly(filepath=spec["out"], target_game="SKYRIMSE")

if spec.get("preview"):
    import kb_preview
    kb_preview.render(final, {**spec, "textures": spec.get("previewTextures", ""), "lit": True})
