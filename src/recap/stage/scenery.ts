import {
  BoxGeometry,
  BufferGeometry,
  CatmullRomCurve3,
  CircleGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  LatheGeometry,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  RingGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
  type Material,
} from "three";

/** Exactly the color of the palette: no light, no tone mapping. */
export const flat = (color: string, opacity = 1) =>
  new MeshBasicMaterial({ color, toneMapped: false, transparent: opacity < 1, opacity });

export const solid = (color: string, roughness = 0.45) =>
  new MeshStandardMaterial({ color, roughness });

export function lay(geometry: BufferGeometry, material: Material, x = 0, z = 0, y = 0.012) {
  const mesh = new Mesh(geometry, material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(x, y, z);
  return mesh;
}

/** Halfway line, center circle and both areas of the pitch. */
export function makePitch(line: string, { length = 44, width = 26 } = {}): Group {
  const group = new Group();
  const ink = flat(line);
  const bar = (w: number, d: number, x: number, z: number) =>
    group.add(lay(new PlaneGeometry(w, d), ink, x, z));
  bar(0.22, width, 0, 0);
  bar(length, 0.22, 0, width / 2);
  bar(length, 0.22, 0, -width / 2);
  for (const side of [-1, 1]) {
    bar(0.22, width, (side * length) / 2, 0);
    bar(0.22, 12, side * (length / 2 - 6), 0);
    bar(6, 0.22, side * (length / 2 - 3), 6);
    bar(6, 0.22, side * (length / 2 - 3), -6);
  }
  group.add(lay(new RingGeometry(4.2, 4.42, 72), ink));
  group.add(lay(new CircleGeometry(0.4, 32), ink));
  return group;
}

/** A goal facing -X, its mouth on the YZ plane. */
export function makeGoal(frame: string, net: string, { width = 9, height = 4.6, depth = 3 } = {}) {
  const group = new Group();
  const half = width / 2;
  const mouth = new CatmullRomCurve3(
    [
      new Vector3(0, 0, -half),
      new Vector3(0, height * 0.55, -half),
      new Vector3(0, height * 0.86, -half),
      new Vector3(0, height, -half * 0.86),
      new Vector3(0, height, -half * 0.4),
      new Vector3(0, height, half * 0.4),
      new Vector3(0, height, half * 0.86),
      new Vector3(0, height * 0.86, half),
      new Vector3(0, height * 0.55, half),
      new Vector3(0, 0, half),
    ],
    false,
    "catmullrom",
    0.35,
  );
  const post = new Mesh(new TubeGeometry(mouth, 80, 0.17, 12), solid(frame, 0.35));
  post.castShadow = true;
  group.add(post);

  const points: number[] = [];
  const segment = (a: [number, number, number], b: [number, number, number]) => points.push(...a, ...b);
  const step = 0.55;
  const top = height * 0.78;
  const backAt = (y: number) => depth * (1 - (y / height) * 0.35);
  for (let z = -half; z <= half + 0.01; z += step) {
    segment([backAt(0), 0, z], [backAt(top), top, z]);
    segment([backAt(top), top, z], [0, height, z]);
  }
  for (let y = 0; y <= top + 0.01; y += step) {
    segment([backAt(y), y, -half], [backAt(y), y, half]);
    segment([0, y, -half], [backAt(y), y, -half]);
    segment([0, y, half], [backAt(y), y, half]);
  }
  for (let i = 1; i < 4; i++) {
    const t = i / 4;
    const x = backAt(top) * (1 - t);
    const y = top + (height - top) * t;
    segment([x, y, -half], [x, y, half]);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(points, 3));
  group.add(
    new LineSegments(
      geometry,
      new LineBasicMaterial({ color: net, transparent: true, opacity: 0.6, toneMapped: false }),
    ),
  );
  return group;
}

export function makeTrophy(): Group {
  const group = new Group();
  const gold = new MeshStandardMaterial({ color: "#ffbf2e", metalness: 0.95, roughness: 0.2 });
  const profile = [
    [0, 0.55],
    [0.62, 0.55],
    [0.6, 0.66],
    [0.24, 0.8],
    [0.15, 1.02],
    [0.2, 1.18],
    [0.56, 1.34],
    [0.86, 1.75],
    [0.98, 2.35],
    [1.02, 2.75],
    [0.94, 2.78],
    [0.88, 2.35],
    [0.76, 1.8],
    [0.5, 1.46],
    [0, 1.36],
  ].map(([x, y]) => new Vector2(x, y));
  const cup = new Mesh(new LatheGeometry(profile, 56), gold);
  const base = new Mesh(new CylinderGeometry(0.72, 0.84, 0.55, 40), solid("#15182b", 0.4));
  base.position.y = 0.275;
  const plate = new Mesh(new BoxGeometry(0.62, 0.2, 0.06), gold);
  plate.position.set(0, 0.28, 0.79);
  for (const side of [-1, 1]) {
    const handle = new Mesh(new TorusGeometry(0.46, 0.085, 14, 36, Math.PI * 1.15), gold);
    handle.position.set(side * 0.93, 2.12, 0);
    handle.rotation.z = side > 0 ? -Math.PI / 2 - 0.25 : Math.PI / 2 - 0.22;
    group.add(handle);
  }
  group.add(cup, base, plate);
  group.traverse((node) => {
    if (node instanceof Mesh) node.castShadow = node.receiveShadow = true;
  });
  return group;
}

/** Round stand with a colored rim. */
export function makeStand(top: string, rim: string, radius: number, height: number): Group {
  const group = new Group();
  const body = new Mesh(new CylinderGeometry(radius, radius + 0.1, height, 80), solid(top, 0.6));
  body.position.y = height / 2;
  body.castShadow = body.receiveShadow = true;
  const ring = new Mesh(new TorusGeometry(radius + 0.02, 0.07, 12, 96), flat(rim));
  ring.rotation.x = Math.PI / 2;
  ring.position.y = height - 0.1;
  group.add(body, ring);
  return group;
}

/** Arch to fly through, standing across the X axis. */
export function makeRing(color: string, radius = 3.1): Mesh<TorusGeometry, MeshBasicMaterial> {
  const ring = new Mesh(new TorusGeometry(radius, 0.2, 14, 64), flat(color));
  ring.rotation.y = Math.PI / 2;
  return ring;
}
