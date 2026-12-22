"""Builds the 3D models of the yearly recap: our own battle-car and ball.

    blender -b --factory-startup -P scripts/recap/models.py -- [cover.png [samples [percentage]]]

Writes `src/assets/recap/stage.glb` and, when asked, renders the cover that
ends up as `src/assets/recap/cover.webp`. Material names are the contract with
`src/recap/stage`, which recolors `paint`, `accent` and `glow` at runtime.
"""

import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "src", "assets", "recap", "stage.glb")

bpy.ops.wm.read_factory_settings(use_empty=True)

MATERIALS = {
    #            base color             metal rough emission
    "paint": ((0.06, 0.22, 0.95, 1), 0.25, 0.28, None),
    "accent": ((1.0, 1.0, 1.0, 1), 0.1, 0.35, None),
    "dark": ((0.022, 0.024, 0.032, 1), 0.3, 0.5, None),
    "glass": ((0.01, 0.012, 0.02, 1), 0.6, 0.08, None),
    "rubber": ((0.013, 0.013, 0.016, 1), 0.0, 0.8, None),
    "metal": ((0.62, 0.65, 0.72, 1), 1.0, 0.25, None),
    "glow": ((1.0, 0.9, 0.7, 1), 0.0, 0.4, (1.0, 0.75, 0.35)),
    "lamp": ((1, 1, 1, 1), 0.0, 0.3, (0.85, 0.95, 1.0)),
    "tail": ((1, 0.05, 0.08, 1), 0.0, 0.3, (1.0, 0.03, 0.06)),
    "panel": ((0.72, 0.75, 0.82, 1), 0.55, 0.34, None),
    "panel_dark": ((0.08, 0.09, 0.12, 1), 0.6, 0.38, None),
    "seam": ((0.35, 0.8, 1.0, 1), 0.0, 0.4, (0.25, 0.7, 1.0)),
}


def material(name):
    found = bpy.data.materials.get(name)
    if found:
        return found
    color, metal, rough, emission = MATERIALS[name]
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = color
    bsdf.inputs["Metallic"].default_value = metal
    bsdf.inputs["Roughness"].default_value = rough
    if emission:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1)
        bsdf.inputs["Emission Strength"].default_value = 3.0
    return mat


def add(name, bm, mat, parent=None, bevel=0.0, subsurf=0, segments=2, smooth=True):
    mesh = bpy.data.meshes.new(name)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    mesh.materials.append(material(mat))
    if bevel:
        mod = obj.modifiers.new("bevel", "BEVEL")
        mod.width = bevel
        mod.segments = segments
        mod.limit_method = "ANGLE"
        mod.angle_limit = math.radians(28)
        mod.harden_normals = True
    if subsurf:
        mod = obj.modifiers.new("subsurf", "SUBSURF")
        mod.levels = mod.render_levels = subsurf
    if smooth:
        for poly in mesh.polygons:
            poly.use_smooth = True
    if parent:
        obj.parent = parent
    return obj


def loft(sections, close=True):
    """Skin over half-profiles `(x, [(y, z), ...])`, mirrored in Y."""
    bm = bmesh.new()
    rings = []
    for x, half in sections:
        left = [(y, z) for y, z in half]
        right = [(-y, z) for y, z in reversed(half) if y > 1e-5]
        rings.append([bm.verts.new((x, y, z)) for y, z in left + right])
    count = len(rings[0])
    for a, b in zip(rings, rings[1:]):
        for i in range(count):
            j = (i + 1) % count
            bm.faces.new((a[i], a[j], b[j], b[i]))
    if close:
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])
    return bm


def box(center, size, taper=1.0, shear=0.0):
    """A box whose top is scaled by `taper` and pushed back by `shear`."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    for v in bm.verts:
        if v.co.z > 0:
            v.co.x = v.co.x * taper
            v.co.y = v.co.y * taper
            v.co.x += shear
        v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2])) + Vector(center)
    return bm


def cylinder(radius, depth, segments=40, axis="Y", top=None):
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm, cap_ends=True, segments=segments, radius1=radius, radius2=radius if top is None else top, depth=depth
    )
    turn = {"Y": Matrix.Rotation(math.pi / 2, 4, "X"), "X": Matrix.Rotation(math.pi / 2, 4, "Y"), "Z": Matrix()}
    bmesh.ops.transform(bm, matrix=turn[axis], verts=bm.verts)
    return bm


def lathe(profile, segments=48):
    """Spin `(radius, y)` around the Y axis: tires and rims."""
    bm = bmesh.new()
    rings = []
    for step in range(segments):
        a = 2 * math.pi * step / segments
        rings.append([bm.verts.new((r * math.cos(a), y, r * math.sin(a))) for r, y in profile])
    for step in range(segments):
        a, b = rings[step], rings[(step + 1) % segments]
        for i in range(len(profile) - 1):
            bm.faces.new((a[i], a[i + 1], b[i + 1], b[i]))
    return bm


def merge(*parts):
    out = bmesh.new()
    for part in parts:
        mesh = bpy.data.meshes.new("tmp")
        part.to_mesh(mesh)
        part.free()
        out.from_mesh(mesh)
        bpy.data.meshes.remove(mesh)
    return out


def move(bm, x=0, y=0, z=0):
    bmesh.ops.translate(bm, vec=(x, y, z), verts=bm.verts)
    return bm


# --- Car --------------------------------------------------------------------
# X forward, Y left, Z up. Wheels touch z = 0.

FRONT, REAR = 1.22, -1.18
TRACK_F, TRACK_R = 0.86, 0.92
WHEEL_F, WHEEL_R = 0.43, 0.5


def build_car():
    car = bpy.data.objects.new("car", None)
    bpy.context.collection.objects.link(car)

    # Lower body: a wedge with a waist between the wheels.
    def section(x, floor, half, shoulder, deck, deck_half, crown):
        return (
            x,
            [
                (0, floor),
                (half * 0.86, floor),
                (half, floor + 0.09),
                (half * 0.985, shoulder),
                (deck_half, deck),
                (deck_half * 0.55, deck + crown),
                (0, deck + crown * 1.15),
            ],
        )

    body = loft(
        [
            section(-1.86, 0.52, 0.60, 0.80, 0.92, 0.44, 0.00),
            section(-1.74, 0.42, 0.68, 0.84, 0.99, 0.52, 0.02),
            section(-1.20, 0.30, 0.70, 0.84, 1.02, 0.56, 0.03),
            section(-0.60, 0.27, 0.74, 0.76, 0.98, 0.60, 0.03),
            section(0.00, 0.26, 0.76, 0.70, 0.90, 0.62, 0.02),
            section(0.62, 0.26, 0.70, 0.66, 0.84, 0.56, 0.05),
            section(1.20, 0.27, 0.60, 0.60, 0.75, 0.47, 0.06),
            section(1.72, 0.29, 0.58, 0.50, 0.60, 0.40, 0.05),
            section(1.94, 0.33, 0.50, 0.44, 0.49, 0.32, 0.02),
        ]
    )
    add("body", body, "paint", car, bevel=0.035, segments=3)

    # Greenhouse, and the painted roof that caps it.
    def cabin(x, base, half, top, top_half):
        return (x, [(0, base), (half, base), (top_half, top), (0, top + 0.02)])

    glass = loft(
        [
            cabin(-1.30, 0.94, 0.42, 1.00, 0.34),
            cabin(-0.82, 0.92, 0.55, 1.31, 0.42),
            cabin(-0.12, 0.88, 0.60, 1.37, 0.43),
            cabin(0.24, 0.86, 0.58, 1.23, 0.42),
            cabin(0.86, 0.80, 0.48, 0.86, 0.40),
        ]
    )
    add("cabin", glass, "glass", car, bevel=0.03, segments=3)

    def roof(x, half, z):
        return (x, [(0, z - 0.035), (half, z - 0.05), (half * 0.96, z + 0.022), (0, z + 0.05)])

    add(
        "roof",
        loft([roof(-0.86, 0.40, 1.325), roof(-0.5, 0.45, 1.365), roof(-0.10, 0.45, 1.385), roof(0.16, 0.42, 1.30)]),
        "paint",
        car,
        bevel=0.02,
    )
    # Pillars: the line that turns glass into a windshield.
    pillars = []
    for side in (1, -1):
        a, b = Vector((0.90, 0.455 * side, 0.845)), Vector((0.16, 0.435 * side, 1.315))
        c, d = Vector((-0.80, 0.445 * side, 1.31)), Vector((-1.36, 0.415 * side, 0.975))
        for start, end in ((a, b), (c, d)):
            bar = bmesh.new()
            bmesh.ops.create_cube(bar, size=1)
            length = (end - start).length
            bmesh.ops.scale(bar, vec=(length, 0.055, 0.05), verts=bar.verts)
            turn = (end - start).to_track_quat("X", "Z").to_matrix().to_4x4()
            bmesh.ops.transform(bar, matrix=Matrix.Translation((start + end) / 2) @ turn, verts=bar.verts)
            pillars.append(bar)
    add("pillars", merge(*pillars), "paint", car, bevel=0.012)

    # Fenders wrap each wheel: this is what makes it look muscular.
    arches = []
    for x, track, wheel, width in ((FRONT, TRACK_F, WHEEL_F, 0.36), (REAR, TRACK_R, WHEEL_R, 0.44)):
        for side in (1, -1):
            inner, outer = wheel + 0.055, wheel + 0.155
            bm = bmesh.new()
            rows = []
            steps = 18
            for i in range(steps + 1):
                a = math.radians(8 + 164 * i / steps)
                flare = 0.05 * math.sin(math.pi * i / steps)
                ring = []
                for r, y in (
                    (inner, -width / 2),
                    (outer - 0.03, -width / 2),
                    (outer + flare, width * 0.12),
                    (outer - 0.02 + flare, width / 2),
                    (inner, width / 2),
                ):
                    ring.append(
                        bm.verts.new((x + r * math.cos(a), side * (track - 0.03 + y), wheel + r * math.sin(a)))
                    )
                rows.append(ring)
            for p, q in zip(rows, rows[1:]):
                for i in range(5):
                    j = (i + 1) % 5
                    bm.faces.new((p[i], p[j], q[j], q[i]))
            bm.faces.new(rows[0])
            bm.faces.new(list(reversed(rows[-1])))
            arches.append(bm)
    add("fenders", merge(*arches), "paint", car, bevel=0.018)

    # Dark trim: splitter, skirts, diffuser, engine bay.
    trim = [
        box((1.80, 0, 0.27), (0.46, 1.34, 0.055)),
        box((0.02, 0.72, 0.29), (1.34, 0.12, 0.13)),
        box((0.02, -0.72, 0.29), (1.34, 0.12, 0.13)),
        box((-1.78, 0, 0.44), (0.24, 1.10, 0.26), 0.94),
        box((0.98, 0, 0.872), (0.42, 0.44, 0.09), 0.78, -0.12),
        box((-1.42, 0, 1.045), (0.50, 0.62, 0.07), 0.86),
        box((1.955, 0, 0.405), (0.06, 0.62, 0.10)),
    ]
    trim += [box((-1.90, y, 0.40), (0.10, 0.035, 0.26)) for y in (-0.42, -0.21, 0.21, 0.42)]
    add("trim", merge(*trim), "dark", car, bevel=0.014)

    # Racing stripes sit a hair over the paint.
    stripes = []
    for y in (0.17, -0.17):
        bm = bmesh.new()
        path = [(1.93, 0.532), (1.72, 0.668), (1.46, 0.755), (1.20, 0.834), (0.90, 0.872)]
        rows = [
            [bm.verts.new((x, y - 0.055, z)), bm.verts.new((x, y + 0.055, z))]
            for x, z in path
        ]
        for a, b in zip(rows, rows[1:]):
            bm.faces.new((a[0], a[1], b[1], b[0]))
        top = [(0.14, 1.352), (-0.10, 1.439), (-0.5, 1.419), (-0.85, 1.379)]
        rows = [
            [bm.verts.new((x, y - 0.055, z)), bm.verts.new((x, y + 0.055, z))]
            for x, z in top
        ]
        for a, b in zip(rows, rows[1:]):
            bm.faces.new((a[0], a[1], b[1], b[0]))
        stripes.append(bm)
    add("stripes", merge(*stripes), "accent", car)

    # Wing.
    wing = loft(
        [
            (-2.10, [(0, 1.375), (0.84, 1.375), (0.84, 1.40), (0, 1.40)]),
            (-1.92, [(0, 1.335), (0.86, 1.335), (0.86, 1.385), (0, 1.385)]),
            (-1.68, [(0, 1.325), (0.84, 1.325), (0.84, 1.35), (0, 1.35)]),
        ]
    )
    add("wing", wing, "paint", car, bevel=0.012)
    plates = [box((-1.90, y, 1.36), (0.52, 0.035, 0.22), 0.92) for y in (0.865, -0.865)]
    struts = [box((-1.76, y, 1.16), (0.20, 0.045, 0.36), 0.82, -0.35) for y in (0.36, -0.36)]
    add("wing_trim", merge(*plates, *struts), "dark", car, bevel=0.01)

    # Boost.
    shell = lathe([(0.115, 0.0), (0.215, 0.0), (0.235, 0.05), (0.205, 0.36), (0.135, 0.34), (0.115, 0.0)], 32)
    bmesh.ops.rotate(shell, matrix=Matrix.Rotation(-math.pi / 2, 3, "Z"), verts=shell.verts, cent=(0, 0, 0))
    turned = move(shell, -2.06, 0, 0.72)
    add("nozzle", turned, "metal", car)
    core = move(cylinder(0.15, 0.04, 28, "X"), -1.93, 0, 0.72)
    add("nozzle_core", core, "glow", car)

    # Lights.
    lamps = []
    for side in (1, -1):
        lamp = box((1.80, 0.40 * side, 0.552), (0.22, 0.19, 0.085), 0.72)
        bmesh.ops.rotate(lamp, cent=(1.80, 0.40 * side, 0.552), matrix=Matrix.Rotation(math.radians(24), 3, "Y"), verts=lamp.verts)
        lamps.append(lamp)
    add("lamps", merge(*lamps), "lamp", car, bevel=0.015)
    tails = [box((-1.865, 0.40 * s, 0.845), (0.05, 0.28, 0.07)) for s in (1, -1)]
    add("tails", merge(*tails), "tail", car, bevel=0.012)

    # Antenna with a little ball: no battle-car goes out without one.
    add("antenna", move(cylinder(0.011, 0.62, 8, "Z"), -1.10, 0.36, 1.30), "dark", car)
    topper = bmesh.new()
    bmesh.ops.create_icosphere(topper, subdivisions=2, radius=0.085)
    add("topper", move(topper, -1.10, 0.36, 1.66), "accent", car)

    # Wheels are their own objects so they can spin and steer.
    for name, x, track, radius, width, side in (
        ("wheel_fl", FRONT, TRACK_F, WHEEL_F, 0.30, 1),
        ("wheel_fr", FRONT, TRACK_F, WHEEL_F, 0.30, -1),
        ("wheel_rl", REAR, TRACK_R, WHEEL_R, 0.38, 1),
        ("wheel_rr", REAR, TRACK_R, WHEEL_R, 0.38, -1),
    ):
        hub = bpy.data.objects.new(name, None)
        bpy.context.collection.objects.link(hub)
        hub.location = (x, side * track, radius)
        hub.parent = car
        w = width / 2
        rim = radius * 0.64
        tire = lathe(
            [(rim, -w * 0.9), (radius * 0.93, -w), (radius, -w * 0.72), (radius, w * 0.72), (radius * 0.93, w), (rim, w * 0.9)]
        )
        add(name + "_tire", tire, "rubber", hub, bevel=0.012)
        # Tread: grooves read as speed when it spins.
        lugs = []
        for i in range(22):
            lug = box((0, 0, radius + 0.004), (0.055, width * 0.74, 0.028))
            bmesh.ops.rotate(lug, matrix=Matrix.Rotation(2 * math.pi * i / 22, 3, "Y"), verts=lug.verts, cent=(0, 0, 0))
            lugs.append(lug)
        add(name + "_tread", merge(*lugs), "rubber", hub)
        ring = lathe([(rim, w * 0.92 * side), (rim * 0.88, w * 0.92 * side), (rim * 0.84, w * 0.2 * side), (rim, w * 0.2 * side)])
        add(name + "_ring", ring, "accent", hub)
        spokes = [move(cylinder(rim * 0.22, 0.10, 20, "Y"), 0, w * 0.62 * side, 0)]
        for i in range(5):
            spoke = box((0, w * 0.56 * side, rim * 0.52), (rim * 0.24, 0.05, rim * 0.80), 0.72)
            bmesh.ops.rotate(spoke, matrix=Matrix.Rotation(2 * math.pi * i / 5, 3, "Y"), verts=spoke.verts, cent=(0, 0, 0))
            spokes.append(spoke)
        add(name + "_spokes", merge(*spokes), "metal", hub, bevel=0.008)
        add(name + "_disc", move(cylinder(rim * 0.9, 0.03, 32, "Y"), 0, w * 0.15 * side, 0), "dark", hub)
    return car


# --- Ball -------------------------------------------------------------------


def build_ball():
    """Radius 1. A football's 12 + 20 panels, plated, with light in the seams."""
    ball = bpy.data.objects.new("ball", None)
    bpy.context.collection.objects.link(ball)

    core = bmesh.new()
    bmesh.ops.create_icosphere(core, subdivisions=4, radius=0.945)
    add("ball_core", core, "seam", ball)

    solid = bmesh.new()
    bmesh.ops.create_icosphere(solid, subdivisions=1, radius=1)
    ico = [v.co.normalized() for v in solid.verts]
    solid.free()
    edge = min((a - b).length for i, a in enumerate(ico) for b in ico[i + 1 :])
    near = lambda a: [b for b in ico if 1e-3 < (a - b).length < edge * 1.05]

    faces = []
    for a in ico:
        faces.append(("pent", [(a * 2 + b) / 3 for b in near(a)]))
    seen = set()
    for i, a in enumerate(ico):
        for b in near(a):
            for c in near(a):
                if (b - c).length < edge * 1.05 and b != c:
                    key = tuple(sorted((ico.index(a), ico.index(b), ico.index(c))))
                    if key in seen:
                        continue
                    seen.add(key)
                    tri = [ico[k] for k in key]
                    faces.append(
                        ("hex", [(p * 2 + q) / 3 for p in tri for q in tri if p is not q])
                    )

    def plate(points, inner, outer, base, top, rings=4):
        """Curved plate between two scales of a panel (0 = its center)."""
        center = sum(points, Vector()) / len(points)
        normal = center.normalized()
        u = (points[0] - center).normalized()
        v = normal.cross(u)
        points = sorted(points, key=lambda p: math.atan2((p - center).dot(v), (p - center).dot(u)))
        outline = []
        for p, q in zip(points, points[1:] + points[:1]):
            for s in range(6):
                outline.append(p.lerp(q, s / 6))
        bm = bmesh.new()

        def ring(scale, radius):
            return [bm.verts.new(center.lerp(p, scale).normalized() * radius) for p in outline]

        loops = [ring(outer, base)]
        loops.append(ring(outer, top - 0.012))
        loops.append(ring(outer - 0.03, top))
        if inner == 0:
            for step in range(1, rings):
                loops.append(ring((outer - 0.03) * (1 - step / rings), top))
        else:
            loops.append(ring(inner + 0.03, top))
            loops.append(ring(inner, top - 0.012))
            loops.append(ring(inner, base))
        n = len(outline)
        for a, b in zip(loops, loops[1:]):
            for i in range(n):
                bm.faces.new((a[i], a[(i + 1) % n], b[(i + 1) % n], b[i]))
        if inner == 0:
            tip = bm.verts.new(normal * top)
            last = loops[-1]
            for i in range(n):
                bm.faces.new((last[i], last[(i + 1) % n], tip))
        return bm

    light, dark = [], []
    for kind, points in faces:
        if kind == "hex":
            light.append(plate(points, 0.56, 0.93, 0.94, 1.0))
            dark.append(plate(points, 0, 0.50, 0.94, 0.992, 3))
        else:
            dark.append(plate(points, 0, 0.90, 0.94, 1.0, 4))
    add("ball_light", merge(*light), "panel", ball)
    add("ball_dark", merge(*dark), "panel_dark", ball)
    return ball


car = build_car()
ball = build_ball()

os.makedirs(os.path.dirname(OUT), exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=OUT,
    export_format="GLB",
    export_apply=True,
    export_texcoords=False,
    export_yup=True,
    export_animations=False,
)
print("GLB", os.path.getsize(OUT) // 1024, "KB")

args = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
if args:
    import random

    random.seed(7)
    scene = bpy.context.scene

    # The cover: the car on its way to the ball, on nothing, to go over any color.
    MATERIALS["paint"] = ((1.0, 0.19, 0.012, 1), 0.2, 0.26, None)
    paint = bpy.data.materials["paint"].node_tree.nodes["Principled BSDF"]
    paint.inputs["Base Color"].default_value = MATERIALS["paint"][0]
    car.rotation_euler = (math.radians(9), math.radians(-17), math.radians(-27))
    car.location = (0, 0, 0.35)
    ball.location = (3.45, 1.2, 2.5)
    ball.scale = (1.3, 1.3, 1.3)
    ball.rotation_euler = (0.5, 0.35, 0.2)

    SMOKE = (((1, 0.93, 0.7, 1), 1.0), ((1, 0.6, 0.06, 1), 0.5), ((1, 0.2, 0.02, 1), 0.4), ((0.95, 0.95, 1, 1), 0.18))
    for i, (color, strength) in enumerate(SMOKE):
        MATERIALS[f"smoke{i}"] = (color, 0, 1, color[:3])
        material(f"smoke{i}").node_tree.nodes["Principled BSDF"].inputs["Emission Strength"].default_value = strength
    bpy.context.view_layer.update()
    for i in range(110):
        t = (i / 109) ** 1.15
        spread = 0.1 + t * 0.62
        spot = car.matrix_world @ Vector((-2.0 - t * 4.4, random.gauss(0, spread * 0.5), 0.72 + random.gauss(0, spread * 0.45)))
        blob = bmesh.new()
        bmesh.ops.create_icosphere(blob, subdivisions=4, radius=(0.15 + 0.24 * t) * random.uniform(0.7, 1.25) * (1 - max(0, t - 0.55) * 1.9))
        obj = add(f"puff{i}", blob, f"smoke{min(3, int(t * 3.2 + random.uniform(-0.3, 0.5)))}" if t > 0.06 else "smoke0")
        obj.location = spot

    world = bpy.data.worlds.new("w")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (0.62, 0.7, 1.0, 1)
    world.node_tree.nodes["Background"].inputs[1].default_value = 0.72
    scene.world = world
    for loc, energy, size in (((3, -6, 7), 1500, 4), ((-6, 4, 5), 900, 3), ((7, 3, 2), 700, 3), ((1, -5, -3), 260, 5)):
        light = bpy.data.lights.new("l", "AREA")
        light.energy, light.size = energy, size
        obj = bpy.data.objects.new("l", light)
        obj.location = loc
        obj.rotation_euler = (Vector((0, 0, 0.8)) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        bpy.context.collection.objects.link(obj)

    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    bpy.context.collection.objects.link(cam)
    scene.camera = cam
    cam.location = (3.2, -12.4, 2.3)
    cam.rotation_euler = (Vector((0.1, 0.2, 1.3)) - cam.location).to_track_quat("-Z", "Y").to_euler()
    cam.data.lens = 45
    scene.render.engine = "CYCLES"
    scene.render.film_transparent = True
    scene.cycles.samples = int(args[1]) if len(args) > 1 else 128
    scene.cycles.use_denoising = True
    scene.render.resolution_x, scene.render.resolution_y = 1800, 1125
    scene.render.resolution_percentage = int(args[2]) if len(args) > 2 else 100
    scene.view_settings.view_transform = "Standard"
    scene.render.filepath = args[0]
    bpy.ops.render.render(write_still=True)
