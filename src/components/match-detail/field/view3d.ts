import {
  AdditiveBlending,
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  ConeGeometry,
  DirectionalLight,
  DoubleSide,
  Float32BufferAttribute,
  Fog,
  FrontSide,
  Group,
  HemisphereLight,
  IcosahedronGeometry,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NeutralToneMapping,
  PCFShadowMap,
  PerspectiveCamera,
  PMREMGenerator,
  Quaternion,
  RingGeometry,
  Scene,
  Shape,
  ShapeGeometry,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
  type Material,
  type Object3D,
  type Texture,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import {
  CEILING,
  GOAL_DEPTH,
  GOAL_HALF_WIDTH,
  GOAL_HEIGHT,
  HALF_LENGTH,
  OUTLINE,
  VIEW,
} from "@/lib/pitch";
import { loadKit, type Kit } from "@/recap/stage/kit";
import { Pace } from "@/recap/stage/pace";
import type { Sampler } from "./track";
import { drawPitch, type MatchView } from "./view2d";

export type CameraMode = "tv" | "chase" | "free";

/** Game units in one unit of the scene: a metre. */
const UNIT = 100;
const TEAM_PAINT = ["#1f6fff", "#ff7a18"];
const TEAM_TRIM = ["#cfe3ff", "#ffe6cf"];
const SKY = "#0a0f16";
/** Half again as big as in the game. */
const CAR_SCALE = 0.43;
/** And even more from the stands, or they would be a few pixels. */
const FROM_FAR = 1.55;
/** How high the game puts the middle of a car, and of the ball, on the floor. */
const CAR_REST = 0.17;
const BALL_REST = 0.93;
const BALL_RADIUS = 1.05;
const NAME_PIXELS = 20;
const TAIL = 44;
const TAIL_STEP = 0.24;
const FLAME = 26;
const FLAME_STEP = 0.22;
const SPARKS = 150;

/** From the axes of the game to the ones of the scene. */
function toScene([x, y, z]: ArrayLike<number> & Iterable<number>, out: Vector3): Vector3 {
  return out.set(y / UNIT, z / UNIT, -x / UNIT);
}

/** The model looks along x; a car of the game without turning, away from us. */
const LOOKS_AWAY = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);

interface CarModel {
  root: Group;
  flame: Mesh;
  name: Sprite;
}

const place = [0, 0, 0];
const turn = [0, 0, 0, 1];
const at = new Vector3();
const ballAt = new Vector3();
const eye = new Vector3();
const focus = new Vector3();
const size = new Vector3();
const matrix = new Matrix4();
const STILL = new Quaternion();

export class View3D implements MatchView {
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(38, 1, 0.1, 400);
  private readonly sun = new DirectionalLight("#ffffff", 2.3);
  private readonly cars: CarModel[] = [];
  private readonly ball: Object3D;
  private readonly tail: InstancedMesh;
  private readonly flames: InstancedMesh;
  private readonly sparks: InstancedMesh;
  private readonly sparkWays: Vector3[];
  private readonly marker = new Mesh(
    new RingGeometry(1.5, 1.85, 40).rotateX(-Math.PI / 2),
    new MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.8, depthWrite: false }),
  );
  private readonly controls: OrbitControls;
  private readonly environment: Texture;
  private readonly pace = new Pace();
  private readonly focusNow = new Vector3();
  private mode: CameraMode = "tv";
  private selected: number | null = null;
  private last = Number.NaN;
  private snap = true;
  private size: [number, number, number] = [1, 1, 1];

  private constructor(
    private readonly renderer: WebGLRenderer,
    kit: Kit,
    private readonly sampler: Sampler,
    private readonly onMove: () => void,
  ) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    renderer.toneMapping = NeutralToneMapping;
    renderer.setClearColor(SKY, 1);
    const { scene, sun } = this;
    scene.fog = new Fog(SKY, 110, 260);
    const pmrem = new PMREMGenerator(renderer);
    this.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
    pmrem.dispose();
    scene.environment = this.environment;
    scene.environmentIntensity = 0.45;

    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.05;
    Object.assign(sun.shadow.camera, { left: -45, right: 45, top: 45, bottom: -45, far: 160 });
    scene.add(sun, sun.target, new HemisphereLight("#dbe8ff", "#26323c", 0.75));
    scene.add(makeArena(renderer.capabilities.getMaxAnisotropy()));

    this.ball = kit.ball.clone(true);
    this.ball.scale.setScalar(BALL_RADIUS);
    scene.add(this.ball);

    const parts = mergeByMaterial(kit.car);
    for (const player of sampler.track.players) {
      const car = makeCar(parts, player.team, player.name);
      this.cars.push(car);
      scene.add(car.root, car.name);
    }

    scene.add(this.marker);

    const dot = new IcosahedronGeometry(1, 2);
    const glow = (color: string, opacity: number) =>
      new MeshBasicMaterial({
        color,
        opacity,
        transparent: true,
        blending: AdditiveBlending,
        depthWrite: false,
        fog: false,
      });
    this.tail = new InstancedMesh(dot, glow("#9fc6ff", 0.07), TAIL);
    this.flames = new InstancedMesh(dot, glow("#ff8a2a", 0.15), FLAME * this.cars.length);
    this.sparks = new InstancedMesh(dot, glow("#ffffff", 0.7), SPARKS);
    for (const mesh of [this.tail, this.flames, this.sparks]) {
      mesh.frustumCulled = false;
      scene.add(mesh);
    }
    this.sparkWays = Array.from({ length: SPARKS }, (_, i) => {
      // Evenly around, always the same: going back shows the same goal.
      const height = 1 - (2 * (i + 0.5)) / SPARKS;
      const angle = i * 2.39996;
      const flat = Math.sqrt(1 - height * height);
      const strength = 9 + ((i * 7919) % 100) / 9;
      return new Vector3(Math.cos(angle) * flat, height, Math.sin(angle) * flat).multiplyScalar(strength);
    });

    this.controls = new OrbitControls(this.camera, renderer.domElement);
    Object.assign(this.controls, {
      enabled: false,
      enableDamping: false,
      maxPolarAngle: Math.PI * 0.49,
      minDistance: 8,
      maxDistance: 130,
    });
    this.controls.addEventListener("change", onMove);
  }

  /** Rejects when the computer cannot do WebGL. */
  static async create(canvas: HTMLCanvasElement, sampler: Sampler, onMove: () => void) {
    const renderer = new WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: "high-performance",
    });
    try {
      return new View3D(renderer, await loadKit(), sampler, onMove);
    } catch (error) {
      renderer.dispose();
      throw error;
    }
  }

  resize(width: number, height: number, ratio: number) {
    this.size = [Math.max(1, width), Math.max(1, height), ratio];
    this.renderer.setPixelRatio(Math.min(ratio, this.pace.ratio));
    this.renderer.setSize(this.size[0], this.size[1], false);
    this.camera.aspect = this.size[0] / this.size[1];
    this.camera.updateProjectionMatrix();
  }

  select(player: number | null) {
    this.selected = player;
  }

  look(mode: CameraMode) {
    if (mode === "free" && this.mode !== "free") {
      this.controls.target.set(0, 0, 0);
      this.camera.position.set(0, 48, 82);
      this.camera.fov = 38;
      this.camera.updateProjectionMatrix();
      this.controls.enabled = true;
      this.controls.update();
    }
    this.controls.enabled = mode === "free";
    // Coming back from far away, flying there would take long.
    this.snap ||= this.mode === "free" || mode === "chase";
    this.mode = mode;
  }

  draw(t: number, elapsed: number): boolean {
    if (this.pace.frame(elapsed)) this.resize(...this.size);
    const { sampler } = this;
    const { track } = sampler;
    // Another round, or another part of the match.
    if (!(Math.abs(t - this.last) < track.hz) || sampler.roundAt(t)[0] !== sampler.roundAt(this.last)[0]) {
      this.snap = true;
    }
    this.last = t;
    const [first] = sampler.roundAt(t);
    const goal = sampler.celebration(t);

    toScene(sampler.place(track.ball, goal ? goal.at : t, place), ballAt);
    this.ball.visible = !goal;
    this.ball.position.copy(ballAt);
    const grow = this.mode === "chase" ? 1 : FROM_FAR;
    const radius = BALL_RADIUS * (grow === 1 ? 1 : 1.25);
    this.ball.scale.setScalar(radius);
    this.ball.position.y += radius - BALL_REST;
    this.ball.rotation.set(ballAt.z / BALL_RADIUS, 0, -ballAt.x / BALL_RADIUS);
    for (let i = 0; i < TAIL; i++) {
      const then = t - (i + 1) * TAIL_STEP;
      const shown = !goal && then > first;
      if (shown) toScene(sampler.place(track.ball, then, place), at);
      put(this.tail, i, at, shown ? radius * 0.8 * (1 - i / TAIL) : 0);
    }
    this.tail.instanceMatrix.needsUpdate = true;

    this.marker.visible = false;
    this.cars.forEach((car, player) => this.placeCar(car, player, t, first, grow));
    this.flames.instanceMatrix.needsUpdate = true;

    const age = goal ? (t - goal.at) / track.hz : 2;
    this.sparks.visible = age < 1.5;
    if (goal && this.sparks.visible) {
      (this.sparks.material as MeshBasicMaterial).color.set(TEAM_PAINT[goal.team]);
      this.sparkWays.forEach((way, i) => {
        at.copy(ballAt).addScaledVector(way, 1 - Math.exp(-3 * age));
        at.y = Math.max(0.1, at.y - age * age * 3);
        put(this.sparks, i, at, 0.38 * Math.max(0, 1 - age / 1.5));
      });
      this.sparks.instanceMatrix.needsUpdate = true;
    }

    const settling = this.moveCamera(t, elapsed);
    this.sun.target.position.set(this.focusNow.x * 0.6, 0, this.focusNow.z * 0.6);
    this.sun.position.copy(this.sun.target.position).add(at.set(-22, 70, 34));
    this.renderer.render(this.scene, this.camera);
    return settling;
  }

  private placeCar(
    { root, flame, name }: CarModel,
    player: number,
    t: number,
    first: number,
    grow: number,
  ) {
    const { sampler } = this;
    const car = sampler.track.cars[player];
    const shown = sampler.hasCar(player, t);
    root.visible = shown;
    name.visible = shown && !(this.mode === "chase" && player === this.followed());
    const boosting = shown && car.boosting[sampler.index(t)] > 0;
    flame.visible = boosting;
    for (let i = 0; i < FLAME; i++) {
      const then = t - (i + 1) * FLAME_STEP;
      const burnt = shown && then > first && car.boosting[sampler.index(then)] > 0;
      if (burnt) toScene(sampler.place(car.place, then, place), at);
      put(this.flames, player * FLAME + i, at, burnt ? 0.42 * grow * (1 - i / FLAME) : 0);
    }
    if (!shown) return;
    toScene(sampler.place(car.place, t, place), root.position);
    if (player === this.selected && this.mode !== "chase") {
      this.marker.visible = true;
      this.marker.position.set(root.position.x, 0.04, root.position.z);
      this.marker.scale.setScalar(grow);
    }
    root.scale.setScalar(grow);
    root.position.y += CAR_REST * (grow - 1);
    const [x, y, z, w] = sampler.turn(car.turn, t, turn);
    // The axes of the game are the mirror of these ones.
    root.quaternion.set(-y, -z, x, w).multiply(LOOKS_AWAY);
    if (boosting) flame.scale.set(1 + 0.25 * Math.sin(t * 9), 1 + 0.4 * Math.sin(t * 13), 1);
    name.position.copy(root.position);
    name.position.y += 1.4 * grow;
    const { width, height } = (name.material as SpriteMaterial).map?.image as HTMLCanvasElement;
    const tall =
      ((player === this.selected ? 1.2 : 1) * NAME_PIXELS * 2 * Math.tan((this.camera.fov * Math.PI) / 360)) /
      Math.max(this.size[1], 380);
    name.scale.set((tall * width) / height, tall, 1);
  }

  /** Who the camera goes after. */
  private followed(): number {
    return this.selected ?? 0;
  }

  /** Returns whether it is still on its way. */
  private moveCamera(t: number, elapsed: number): boolean {
    const { camera, sampler, mode } = this;
    if (mode === "free") {
      this.focusNow.copy(this.controls.target);
      return false;
    }
    let grip = 3;
    const player = this.followed();
    if (mode === "chase" && sampler.track.cars.length > 0) {
      toScene(sampler.place(sampler.track.cars[player].place, t, place), at);
      // Behind the car, with the ball ahead: how it is played.
      eye.copy(ballAt).sub(at).setY(0);
      if (eye.lengthSq() < 0.5) eye.copy(this.focusNow).sub(camera.position).setY(0);
      eye.normalize();
      focus.copy(at).addScaledVector(eye, 7).lerp(ballAt, 0.35);
      focus.y = Math.max(focus.y, 1.2);
      eye.multiplyScalar(-7.5).add(at);
      eye.y = Math.max(1.4, at.y + 3);
      grip = 9;
      camera.fov = 62;
    } else {
      focus.set(ballAt.x * 0.86, ballAt.y * 0.4, ballAt.z * 0.62);
      eye.set(ballAt.x * 0.72, 27 + ballAt.y * 0.3, 56 + ballAt.z * 0.3);
      camera.fov = 34;
    }
    camera.updateProjectionMatrix();
    const step = this.snap ? 1 : 1 - Math.exp(-grip * Math.min(elapsed, 0.1));
    this.snap = false;
    camera.position.lerp(eye, step);
    this.focusNow.lerp(focus, step);
    camera.lookAt(this.focusNow);
    return camera.position.distanceToSquared(eye) + this.focusNow.distanceToSquared(focus) > 0.01;
  }

  dispose() {
    this.controls.removeEventListener("change", this.onMove);
    this.controls.dispose();
    this.environment.dispose();
    this.scene.traverse((node) => {
      if (!(node instanceof Mesh || node instanceof LineSegments || node instanceof Sprite)) return;
      node.geometry.dispose();
      for (const material of [node.material].flat() as Material[]) {
        (material as MeshBasicMaterial).map?.dispose();
        material.dispose();
      }
    });
    this.sun.shadow.map?.dispose();
    this.renderer.dispose();
  }
}

function put(mesh: InstancedMesh, index: number, where: Vector3, scale: number) {
  mesh.setMatrixAt(index, matrix.compose(where, STILL, size.setScalar(scale)));
}

/** The model has dozens of pieces: together, a car is one draw per material. */
function mergeByMaterial(model: Object3D): { material: MeshStandardMaterial; geometry: BufferGeometry }[] {
  model.updateMatrixWorld(true);
  const pieces = new Map<string, { material: MeshStandardMaterial; geometries: BufferGeometry[] }>();
  model.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    const material = node.material as MeshStandardMaterial;
    const from = (node.geometry as BufferGeometry).toNonIndexed();
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", from.getAttribute("position").clone());
    geometry.setAttribute("normal", from.getAttribute("normal").clone());
    geometry.applyMatrix4(node.matrixWorld);
    const piece = pieces.get(material.name) ?? { material, geometries: [] };
    piece.geometries.push(geometry);
    pieces.set(material.name, piece);
  });
  return [...pieces.values()].map(({ material, geometries }) => ({
    material,
    geometry: mergeGeometries(geometries),
  }));
}

function makeCar(parts: ReturnType<typeof mergeByMaterial>, team: number, name: string): CarModel {
  const root = new Group();
  const model = new Group();
  model.scale.setScalar(CAR_SCALE);
  model.position.y = -CAR_REST;
  for (const { material, geometry } of parts) {
    const own = material.clone();
    if (material.name === "paint") own.color.set(TEAM_PAINT[team]);
    if (material.name === "accent") own.color.set(TEAM_TRIM[team]);
    const mesh = new Mesh(geometry, own);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    model.add(mesh);
  }
  const flame = new Mesh(
    new ConeGeometry(0.34, 2.4, 14, 1, true).rotateZ(Math.PI / 2).translate(-3.2, 0.72, 0),
    new MeshBasicMaterial({
      color: "#ffb347",
      transparent: true,
      opacity: 0.85,
      blending: AdditiveBlending,
      depthWrite: false,
    }),
  );
  model.add(flame);
  root.add(model);
  return { root, flame, name: makeName(name, TEAM_PAINT[team]) };
}

function makeName(text: string, color: string): Sprite {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  const font = `600 44px ${getComputedStyle(document.body).fontFamily}`;
  if (context) {
    context.font = font;
    canvas.width = Math.ceil(context.measureText(text).width) + 48;
    canvas.height = 72;
    context.font = font;
    context.fillStyle = "rgb(8 12 18 / 0.72)";
    context.beginPath();
    context.roundRect(0, 0, canvas.width, canvas.height, 20);
    context.fill();
    context.fillStyle = color;
    context.fillRect(20, canvas.height - 9, canvas.width - 40, 5);
    context.fillStyle = "#f8fafc";
    context.textBaseline = "middle";
    context.fillText(text, 24, canvas.height / 2 - 1);
  }
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  const sprite = new Sprite(
    new SpriteMaterial({ map, sizeAttenuation: false, depthTest: false, transparent: true, fog: false, toneMapped: false }),
  );
  sprite.renderOrder = 5;
  return sprite;
}

function makeArena(anisotropy: number): Group {
  const arena = new Group();
  const canvas = document.createElement("canvas");
  canvas.width = 2048;
  canvas.height = Math.round((canvas.width * VIEW.height) / VIEW.width);
  const context = canvas.getContext("2d");
  if (context) {
    const scale = canvas.width / VIEW.width;
    context.setTransform(scale, 0, 0, scale, canvas.width / 2, canvas.height / 2);
    drawPitch(
      context,
      {
        team: ["#2f7dff", "#ff8126"],
        floor: "#1c3a33",
        stripe: "#22443b",
        line: "rgb(235 255 245 / 0.62)",
        pad: "rgb(255 220 120 / 0.4)",
        bigPad: "rgb(255 190 60 / 0.75)",
      },
      2.2 / scale,
    );
  }
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = anisotropy;

  const shape = new Shape();
  // A shape lies on the floor with its y pointing away.
  OUTLINE.forEach(([x, y], i) => (i ? shape.lineTo(x / UNIT, -y / UNIT) : shape.moveTo(x / UNIT, -y / UNIT)));
  const floor = new ShapeGeometry(shape);
  const uv = floor.getAttribute("uv");
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) / (VIEW.width / UNIT) + 0.5, uv.getY(i) / (VIEW.height / UNIT) + 0.5);
  }
  const ground = new Mesh(floor.rotateX(-Math.PI / 2), new MeshStandardMaterial({ map, roughness: 0.92 }));
  ground.receiveShadow = true;
  arena.add(ground);

  const top = CEILING / UNIT;
  const walls: number[] = [];
  const shades: number[] = [];
  OUTLINE.forEach(([x, y], i) => {
    const [nextX, nextY] = OUTLINE[(i + 1) % OUTLINE.length];
    const [ax, az, bx, bz] = [x, y, nextX, nextY].map((value) => value / UNIT);
    walls.push(ax, 0, az, bx, 0, bz, bx, top, bz, ax, 0, az, bx, top, bz, ax, top, az);
    for (const strength of [0.24, 0.24, 0.03, 0.24, 0.03, 0.03]) shades.push(0.45, 0.68, 1, strength);
    // The rim, where the glass ends.
    const rim = top - 0.22;
    walls.push(ax, rim, az, bx, rim, bz, bx, top, bz, ax, rim, az, bx, top, bz, ax, top, az);
    for (let corner = 0; corner < 6; corner++) shades.push(0.6, 0.8, 1, 0.4);
  });
  const glass = new BufferGeometry();
  glass.setAttribute("position", new Float32BufferAttribute(walls, 3));
  glass.setAttribute("color", new Float32BufferAttribute(shades, 4));
  arena.add(
    new Mesh(
      glass,
      // Only from inside: the wall between the camera and the pitch is not there.
      new MeshBasicMaterial({ vertexColors: true, transparent: true, side: FrontSide, depthWrite: false }),
    ),
  );

  for (const side of [-1, 1]) {
    const color = TEAM_PAINT[side === -1 ? 0 : 1];
    const [front, back] = [side * HALF_LENGTH, side * (HALF_LENGTH + GOAL_DEPTH)].map((x) => x / UNIT);
    const [half, high] = [GOAL_HALF_WIDTH / UNIT, GOAL_HEIGHT / UNIT];
    const corners = (x: number) => [
      [x, 0, -half],
      [x, high, -half],
      [x, high, half],
      [x, 0, half],
    ];
    const [near, far] = [corners(front), corners(back)];
    const frame: number[] = [];
    for (let i = 0; i < 4; i++) {
      frame.push(...near[i], ...far[i], ...far[i], ...far[(i + 1) % 4], ...near[i], ...near[(i + 1) % 4]);
    }
    const net = new BufferGeometry();
    const quad = (a: number[], b: number[], c: number[], d: number[]) => [...a, ...b, ...c, ...a, ...c, ...d];
    net.setAttribute(
      "position",
      new Float32BufferAttribute(
        [
          ...quad(far[0], far[1], far[2], far[3]),
          ...quad(near[0], near[1], far[1], far[0]),
          ...quad(near[3], near[2], far[2], far[3]),
          ...quad(near[0], far[0], far[3], near[3]),
        ],
        3,
      ),
    );
    const paint = new MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.7 });
    for (const [height, width, y, z] of [
      [high, 0.24, high / 2, -half],
      [high, 0.24, high / 2, half],
      [0.24, half * 2 + 0.24, high, 0],
    ]) {
      const post = new Mesh(new BoxGeometry(0.24, height, width), paint);
      post.position.set(front, y, z);
      post.castShadow = true;
      arena.add(post);
    }
    arena.add(
      lines(frame, color),
      new Mesh(
        net,
        new MeshBasicMaterial({ color, transparent: true, opacity: 0.2, side: DoubleSide, depthWrite: false }),
      ),
    );
  }
  return arena;
}

function lines(points: number[], color: string): LineSegments {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(points, 3));
  return new LineSegments(geometry, new LineBasicMaterial({ color }));
}
