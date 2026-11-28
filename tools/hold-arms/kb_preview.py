"""Lit / flat preview renders shared by kb_build.py and forge.py."""
import bpy, math, os
from mathutils import Vector


def render(kept, spec):
    scene = bpy.context.scene
    lit = spec.get("lit")
    if lit:
        engines = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items]
        scene.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in engines else "BLENDER_EEVEE"
        scene.view_settings.view_transform = "Standard"
    else:
        scene.render.engine = "BLENDER_WORKBENCH"
        scene.display.shading.light = "STUDIO"
        scene.display.shading.color_type = "OBJECT" if spec.get("flat") else "TEXTURE"
    if spec.get("flat"):
        for i, o in enumerate(kept):
            o.color = [(0.8, 0.2, 0.2, 1), (0.2, 0.7, 0.2, 1), (0.2, 0.3, 0.9, 1), (0.9, 0.8, 0.2, 1)][i % 4]
    scene.render.resolution_x = 700
    scene.render.resolution_y = 900
    world = bpy.data.worlds.new("w"); scene.world = world
    world.color = (0.15, 0.15, 0.16)
    if lit:
        world.use_nodes = True
        bg = world.node_tree.nodes.get("Background")
        if bg:
            bg.inputs[0].default_value = (0.3, 0.31, 0.33, 1)
            bg.inputs[1].default_value = 0.7
        for name, loc, energy, size in (("key", (-120, 170, 190), 400000, 90), ("fill", (170, 120, 110), 150000, 130), ("rim", (40, -200, 210), 250000, 70)):
            ld = bpy.data.lights.new(name, "AREA"); ld.energy = energy; ld.size = size
            lo_ = bpy.data.objects.new(name, ld); bpy.context.collection.objects.link(lo_)
            lo_.location = loc
            d = Vector((0, 0, 75)) - Vector(loc)
            lo_.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    tex_root = spec.get("textures", "")
    for img in bpy.data.images:
        p = img.filepath.replace("\\", "/")
        i = p.lower().find("textures/")
        if i >= 0 and tex_root:
            cand = os.path.join(tex_root, p[i:])
            if os.path.exists(cand):
                img.filepath = cand
                img.reload()
    if lit:
        # Plain preview materials: diffuse (alpha-tested) + tangent normal map.
        for o in kept:
            for slot in o.material_slots:
                old = slot.material
                if not old or not old.use_nodes:
                    continue
                imgs = [n.image for n in old.node_tree.nodes if n.type == "TEX_IMAGE" and n.image]
                diff = next((i for i in imgs if not any(s in i.filepath.lower() for s in ("_n.", "_msn.", "_s.", "_g.", "_e.", "_m."))), None)
                norm = next((i for i in imgs if i.filepath.lower().endswith("_n.dds")), None)
                m = bpy.data.materials.new(old.name + ".preview")
                m.use_nodes = True
                nt = m.node_tree
                bsdf = nt.nodes["Principled BSDF"]
                bsdf.inputs["Roughness"].default_value = 0.6
                if diff:
                    t = nt.nodes.new("ShaderNodeTexImage"); t.image = diff
                    nt.links.new(t.outputs["Color"], bsdf.inputs["Base Color"])
                    cmp = nt.nodes.new("ShaderNodeMath"); cmp.operation = "GREATER_THAN"
                    cmp.inputs[1].default_value = 0.5
                    nt.links.new(t.outputs["Alpha"], cmp.inputs[0])
                    nt.links.new(cmp.outputs[0], bsdf.inputs["Alpha"])
                if norm:
                    norm.colorspace_settings.name = "Non-Color"
                    tn = nt.nodes.new("ShaderNodeTexImage"); tn.image = norm
                    sep = nt.nodes.new("ShaderNodeSeparateColor"); comb = nt.nodes.new("ShaderNodeCombineColor")
                    inv = nt.nodes.new("ShaderNodeMath"); inv.operation = "SUBTRACT"; inv.inputs[0].default_value = 1.0
                    nt.links.new(tn.outputs["Color"], sep.inputs[0])
                    nt.links.new(sep.outputs[0], comb.inputs[0])
                    nt.links.new(sep.outputs[1], inv.inputs[1])
                    nt.links.new(inv.outputs[0], comb.inputs[1])
                    nt.links.new(sep.outputs[2], comb.inputs[2])
                    nm = nt.nodes.new("ShaderNodeNormalMap")
                    nt.links.new(comb.outputs[0], nm.inputs["Color"])
                    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
                try:
                    m.surface_render_method = "DITHERED"
                except Exception:
                    m.blend_method = "CLIP"
                m.use_backface_culling = False
                slot.material = m
    co = [o.matrix_world @ v.co for o in kept for v in o.data.vertices]
    lo = Vector([min(c[k] for c in co) for k in range(3)])
    hi = Vector([max(c[k] for c in co) for k in range(3)])
    mid = (lo + hi) / 2
    cd = bpy.data.cameras.new("cam"); cd.type = "ORTHO"
    cd.ortho_scale = max(hi.z - lo.z, hi.x - lo.x) * 1.15
    cam = bpy.data.objects.new("cam", cd); bpy.context.collection.objects.link(cam)
    scene.camera = cam
    # Angles around the figure (0 = in front of it, on +Y).
    views = spec.get("views") or {"front": 0, "back": 180, "side": 90}
    for view, deg in views.items():
        a = math.radians(deg)
        cam.location = (mid.x + 220 * math.sin(a), mid.y + 220 * math.cos(a), mid.z)
        cam.rotation_euler = (mid - cam.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = f"{spec['preview']}_{view}.png"
        bpy.ops.render.render(write_still=True)
