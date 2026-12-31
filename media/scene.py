"""Obelisk film, rendered with Blender Cycles (pip install bpy numpy pillow).

  python scene.py still <frame> [width] [samples]
  python scene.py range <first> <last> <step> [width] [samples]
"""
import hashlib, math, os, sys, time
import bpy, bmesh
import numpy as np

OUT = os.environ.get("OBELISK_FRAMES", "/tmp/frames")
os.makedirs(OUT, exist_ok=True)
FPS = 24
SHOTS = {"approach": (0, 108), "inscribe": (108, 216), "crown": (216, 306), "field": (306, 420)}


def glyphs(path, rows=44, cols=6, cell=48):
    """Inscription drawn from a real chain of hashes: each cell is one byte."""
    img = np.zeros((rows * cell, cols * cell), np.float32)
    root = b"\0" * 32
    yy, xx = np.mgrid[0:cell, 0:cell] / cell
    for r in range(rows):
        root = hashlib.sha3_256(root + r.to_bytes(8, "big")).digest()
        for c in range(cols):
            b = root[c]
            g = np.zeros((cell, cell), bool)
            t = 0.062
            box = lambda x0, x1, y0, y1: (xx > x0) & (xx < x1) & (yy > y0) & (yy < y1)
            if b & 1: g |= box(0.2, 0.2 + t, 0.18, 0.82)
            if b & 2: g |= box(0.8 - t, 0.8, 0.18, 0.82)
            if b & 4: g |= box(0.2, 0.8, 0.18, 0.18 + t)
            if b & 8: g |= box(0.2, 0.8, 0.82 - t, 0.82)
            if b & 16: g |= box(0.2, 0.8, 0.5 - t / 2, 0.5 + t / 2)
            if b & 32: g |= np.abs(np.hypot(xx - 0.5, yy - 0.5) - 0.17) < t / 2
            if b & 64: g |= (np.abs(xx - yy) < t * 0.7) & box(0.2, 0.8, 0.18, 0.82)
            if b & 128: g |= box(0.5 - t / 2, 0.5 + t / 2, 0.18, 0.82)
            img[r * cell : (r + 1) * cell, c * cell : (c + 1) * cell] = g
    h, w = img.shape
    im = bpy.data.images.new("glyphs", w, h, float_buffer=False)
    im.colorspace_settings.name = "Non-Color"
    px = np.ones((h, w, 4), np.float32)
    px[..., :3] = img[..., None]
    im.pixels.foreach_set(px.ravel())
    im.pack()
    return im


def nodes(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    return m, m.node_tree, m.node_tree.nodes["Principled BSDF"]


def obelisk_mesh():
    me = bpy.data.meshes.new("obelisk")
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new()
    b, t, h, p = 0.72, 0.5, 9.2, 1.05
    ring = lambda s, z: [bm.verts.new((x * s, y * s, z)) for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    lo, hi, apex = ring(b, 0), ring(t, h), bm.verts.new((0, 0, h + p))
    for i in range(4):
        j = (i + 1) % 4
        f = bm.faces.new((lo[i], lo[j], hi[j], hi[i]))
        for l, c in zip(f.loops, ((0, 0), (1, 0), (1, 1), (0, 1))):
            l[uv].uv = c
        f = bm.faces.new((hi[i], hi[j], apex))
        f.material_index = 1
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    return me


def key(target, path, frames, index=-1):
    for f, v in frames:
        setattr(target, path, v)
        target.keyframe_insert(path, frame=f, index=index)


def build():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = "CYCLES"
    s.render.fps = FPS
    s.view_settings.view_transform = "AgX"
    s.view_settings.look = "AgX - Medium High Contrast"
    c = s.cycles
    c.device, c.max_bounces, c.glossy_bounces, c.diffuse_bounces = "CPU", 4, 3, 1
    c.caustics_reflective = c.caustics_refractive = False
    c.use_adaptive_sampling, c.use_denoising = True, True
    s.render.use_persistent_data = True

    # Sky: a gradient by elevation, hot at the horizon.
    w = bpy.data.worlds.new("w")
    s.world = w
    w.use_nodes = True
    nt = w.node_tree
    co, sep, ramp = nt.nodes.new("ShaderNodeTexCoord"), nt.nodes.new("ShaderNodeSeparateXYZ"), nt.nodes.new("ShaderNodeValToRGB")
    nt.links.new(co.outputs["Generated"], sep.inputs[0])
    nt.links.new(sep.outputs["Z"], ramp.inputs[0])
    nt.links.new(ramp.outputs[0], nt.nodes["Background"].inputs[0])
    e = ramp.color_ramp.elements
    e[0].position, e[0].color = 0.0, (1.0, 0.16, 0.03, 1)
    e[1].position, e[1].color = 0.75, (0.012, 0.012, 0.03, 1)
    for pos, col in ((0.07, (0.75, 0.09, 0.035, 1)), (0.2, (0.24, 0.03, 0.04, 1)), (0.42, (0.05, 0.016, 0.045, 1))):
        n = e.new(pos)
        n.color = col
    nt.nodes["Background"].inputs[1].default_value = 0.8

    # Stone, with the inscription as grooves that light up from the ground.
    img = glyphs("g")
    stone, nt, bsdf = nodes("stone")
    bsdf.inputs["Base Color"].default_value = (0.012, 0.011, 0.013, 1)
    bsdf.inputs["Roughness"].default_value = 0.2
    tc, mp, tex = nt.nodes.new("ShaderNodeTexCoord"), nt.nodes.new("ShaderNodeMapping"), nt.nodes.new("ShaderNodeTexImage")
    tex.image, tex.extension = img, "CLIP"
    mp.inputs["Location"].default_value = (-0.12, -0.03, 0)
    mp.inputs["Scale"].default_value = (1.24, 1.06, 1)
    sx, less, mul, em = (nt.nodes.new("ShaderNodeSeparateXYZ"), nt.nodes.new("ShaderNodeMapRange"), nt.nodes.new("ShaderNodeMath"), nt.nodes.new("ShaderNodeMath"))
    bump, noise, nb = nt.nodes.new("ShaderNodeBump"), nt.nodes.new("ShaderNodeTexNoise"), nt.nodes.new("ShaderNodeBump")
    less.name, em.name = "front", "glow"
    mul.operation = em.operation = "MULTIPLY"
    L = nt.links.new
    L(tc.outputs["UV"], mp.inputs[0]); L(mp.outputs[0], tex.inputs[0]); L(tc.outputs["UV"], sx.inputs[0])
    L(sx.outputs["Y"], less.inputs[0])
    less.inputs[3].default_value, less.inputs[4].default_value = 1, 0
    L(tex.outputs[0], mul.inputs[0]); L(less.outputs[0], mul.inputs[1]); L(mul.outputs[0], em.inputs[0])
    em.inputs[1].default_value = 2.6
    bsdf.inputs["Emission Color"].default_value = (1, 0.17, 0.02, 1)
    L(em.outputs[0], bsdf.inputs["Emission Strength"])
    bump.invert = True
    bump.inputs["Strength"].default_value, bump.inputs["Distance"].default_value = 0.7, 0.02
    L(tex.outputs[0], bump.inputs["Height"])
    noise.inputs["Scale"].default_value, noise.inputs["Detail"].default_value = 7, 9
    nb.inputs["Strength"].default_value, nb.inputs["Distance"].default_value = 0.16, 0.02
    L(tc.outputs["Object"], noise.inputs[0]); L(noise.outputs[0], nb.inputs["Height"]); L(nb.outputs[0], bump.inputs["Normal"]); L(bump.outputs[0], bsdf.inputs["Normal"])

    cap, nt, bsdf = nodes("cap")
    bsdf.inputs["Base Color"].default_value = (1.0, 0.56, 0.24, 1)
    bsdf.inputs["Metallic"].default_value, bsdf.inputs["Roughness"].default_value = 1, 0.16

    me = obelisk_mesh()
    me.materials.append(stone); me.materials.append(cap)
    hero = bpy.data.objects.new("hero", me)
    s.collection.objects.link(hero)
    bv = hero.modifiers.new("b", "BEVEL"); bv.width, bv.segments = 0.018, 2
    hero.rotation_euler[2] = math.radians(24)

    # The others: same stone, already lit, standing far behind.
    lit = stone.copy(); lit.node_tree.nodes["front"].inputs[1].default_value = 1.1; lit.node_tree.nodes["front"].inputs[2].default_value = 1.2
    lit.node_tree.nodes["glow"].inputs[1].default_value = 1.1
    me2 = me.copy(); me2.materials[0] = lit
    rng = np.random.default_rng(4)
    for r in range(9):
        for k in range(-7, 8):
            if r == 0 and abs(k) < 2 or (r + k) % 2: continue
            o = bpy.data.objects.new("o", me2)
            s.collection.objects.link(o)
            o.location = (k * 8 + rng.uniform(-1, 1), 12 + r * 13 + rng.uniform(-2, 2), -0.3)
            o.scale = (1, 1, rng.uniform(0.6, 1.0))
            o.rotation_euler[2] = math.radians(24)
            o.hide_render = True
            o.keyframe_insert("hide_render", frame=SHOTS["field"][0] - 1)
            o.hide_render = False
            o.keyframe_insert("hide_render", frame=SHOTS["field"][0])

    water, nt, bsdf = nodes("water")
    bsdf.inputs["Base Color"].default_value = (0.006, 0.004, 0.006, 1)
    bsdf.inputs["Roughness"].default_value = 0.05
    tc, mp, n, bp = nt.nodes.new("ShaderNodeTexCoord"), nt.nodes.new("ShaderNodeMapping"), nt.nodes.new("ShaderNodeTexNoise"), nt.nodes.new("ShaderNodeBump")
    n.noise_dimensions = "4D"
    mp.inputs["Scale"].default_value = (0.7, 1.5, 1)
    n.inputs["Scale"].default_value, n.inputs["Detail"].default_value = 1.1, 3
    bp.inputs["Strength"].default_value, bp.inputs["Distance"].default_value = 0.22, 0.12
    nt.links.new(tc.outputs["Object"], mp.inputs[0]); nt.links.new(mp.outputs[0], n.inputs["Vector"]); nt.links.new(n.outputs[0], bp.inputs["Height"]); nt.links.new(bp.outputs[0], bsdf.inputs["Normal"])
    for f in (0, 420):
        n.inputs["W"].default_value = f / FPS * 0.28
        n.inputs["W"].keyframe_insert("default_value", frame=f)
    bpy.ops.mesh.primitive_plane_add(size=1200)
    bpy.context.object.data.materials.append(water)

    # The sun: a huge disc on the horizon.
    sun, nt, bsdf = nodes("sun")
    bsdf.inputs["Base Color"].default_value = (0, 0, 0, 1)
    tc, sep, ramp = nt.nodes.new("ShaderNodeTexCoord"), nt.nodes.new("ShaderNodeSeparateXYZ"), nt.nodes.new("ShaderNodeValToRGB")
    nt.links.new(tc.outputs["Generated"], sep.inputs[0]); nt.links.new(sep.outputs["Y"], ramp.inputs[0]); nt.links.new(ramp.outputs[0], bsdf.inputs["Emission Color"])
    r = ramp.color_ramp.elements
    r[0].color, r[1].color = (1, 0.12, 0.02, 1), (1, 0.5, 0.19, 1)
    r[1].position = 0.85
    bsdf.inputs["Emission Strength"].default_value = 3.4
    bpy.ops.mesh.primitive_circle_add(vertices=160, radius=62, fill_type="NGON", location=(0, 330, 40), rotation=(math.pi / 2, 0, 0))
    disc = bpy.context.object
    disc.data.materials.append(sun)
    key(disc, "location", [(0, (0, 330, 22)), (108, (0, 330, 44)), (216, (0, 330, 46)), (420, (0, 330, 52))])

    def area(loc, energy, size, color, glossy):
        bpy.ops.object.light_add(type="AREA", location=loc)
        l = bpy.context.object
        l.data.energy, l.data.size, l.data.color = energy, size, color
        t = l.constraints.new("TRACK_TO"); t.target = hero
        l.visible_glossy = glossy
        return l
    area((-9, -7, 9), 420, 5, (0.55, 0.65, 1), True)
    area((7, 9, 6), 900, 4, (1, 0.45, 0.18), False)

    # Inscription rises during the second shot.
    fr = stone.node_tree.nodes["front"]
    for f, v in ((0, -0.05), (106, 0.1), (112, 0.12), (206, 1.0), (216, 1.1)):
        for i, d in ((1, 0), (2, 0.05)):
            fr.inputs[i].default_value = v + d
            fr.inputs[i].keyframe_insert("default_value", frame=f)

    def shot(name, a, b, ta, tb, lens):
        f0, f1 = SHOTS[name]
        cam = bpy.data.objects.new(name, bpy.data.cameras.new(name)); s.collection.objects.link(cam)
        cam.data.lens = lens
        cam.data.clip_end = 2000
        aim = bpy.data.objects.new(name + "_aim", None); s.collection.objects.link(aim)
        key(cam, "location", [(f0, a), (f1, b)]); key(aim, "location", [(f0, ta), (f1, tb)])
        t = cam.constraints.new("TRACK_TO"); t.target, t.track_axis, t.up_axis = aim, "TRACK_NEGATIVE_Z", "UP_Y"
        m = s.timeline_markers.new(name, frame=f0); m.camera = cam
        return cam
    s.camera = shot("approach", (0.0, -40, 0.7), (0, -25, 1.3), (0, 0, 5.2), (0, 0, 5.0), 40)
    shot("inscribe", (-2.6, -4.6, 1.3), (-2.9, -5.0, 6.9), (0, 0, 2.2), (0.0, 0, 7.4), 34)
    shot("crown", (3.4, -9, 7.2), (-3.4, -9, 8.2), (0, 0, 9.0), (0, 0, 9.1), 48)
    shot("field", (0, -15, 5.5), (0, -46, 17), (0, 8, 5.2), (0, 30, 5), 34)
    for a in bpy.data.actions:
        for layer in a.layers:
            for strip in layer.strips:
                for bag in strip.channelbags:
                    for fc in bag.fcurves:
                        for k in fc.keyframe_points:
                            if k.interpolation != "CONSTANT": k.interpolation = "LINEAR" if "nodes" in fc.data_path else "SINE"
                            k.easing = "EASE_IN_OUT"
    return s


def render(s, frame, width, samples, path):
    s.render.resolution_x, s.render.resolution_y = width, width * 9 // 16
    s.cycles.samples = samples
    s.frame_set(frame)
    s.render.filepath = path
    s.render.image_settings.file_format = "PNG"
    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    scene = build()
    mode, a = sys.argv[1], [int(x) for x in sys.argv[2:]]
    if mode == "still":
        t = time.time()
        render(scene, a[0], a[1] if len(a) > 1 else 1280, a[2] if len(a) > 2 else 16, f"{OUT}/still-{a[0]:04d}.png")
        print("seconds", round(time.time() - t, 1))
    else:
        for f in range(a[0], a[1], a[2]):
            p = f"{OUT}/{f:04d}.png"
            if not os.path.exists(p):
                render(scene, f, a[3] if len(a) > 3 else 1280, a[4] if len(a) > 4 else 12, p)
