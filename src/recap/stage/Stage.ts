import {
  Color,
  DirectionalLight,
  Fog,
  Group,
  HemisphereLight,
  LineSegments,
  MathUtils,
  Mesh,
  NeutralToneMapping,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Raycaster,
  Scene,
  ShadowMaterial,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Material,
  type Object3D,
  type Texture,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { YearRecap } from "@/lib/api";
import type { Effect } from "../audio";
import type { Palette } from "../look";
import type { SlideId } from "../story";
import { ACTS } from "./acts";
import { Confetti, Puffs } from "./effects";
import { Car, loadKit, makeBall, type Kit } from "./kit";
import { Pace } from "./pace";
import { flat, lay } from "./scenery";

export interface Frame {
  dt: number;
  /** Seconds since the slide appeared, not counting pauses. */
  time: number;
  /** 1 on the beat, 0 in between. */
  pulse: number;
  /** Where the pointer touches the floor, null while it is somewhere else. */
  aim: Vector3 | null;
}

export interface Act {
  update(frame: Frame): void;
  /** Something the player did on the page: `charge`, `answer`… */
  signal?(name: string, value: number): void;
  tap?(ray: Raycaster): void;
  hover?(ray: Raycaster | null): void;
  drag?(dx: number): void;
}

export interface Shot {
  position: Vector3;
  target: Vector3;
  /** Moves the subject sideways, in screen widths, to leave room for text. */
  shift: number;
  fov: number;
  /** How fast the camera gets there; higher is stiffer. */
  grip: number;
}

/** What an act gets to work with. Whatever it adds goes away with it. */
export interface World {
  group: Group;
  camera: PerspectiveCamera;
  shot: Shot;
  puffs: Puffs;
  confetti: Confetti;
  palette: Palette;
  recap: YearRecap;
  /** Portrait or almost: there is no room next to the text. */
  narrow: boolean;
  makeCar(paint?: string, accent?: string): Car;
  makeBall(radius?: number): Object3D;
  /** Keeps a page element with this name stuck to a point of the scene. */
  pin(name: string, at: Vector3 | null): void;
  play(effect: Effect, options?: { volume?: number; rate?: number }): void;
  tell(name: string, value: unknown): void;
}

export interface StageEvents {
  play: World["play"];
  /** News from the scene for the page, like the day under the pointer. */
  tell: World["tell"];
}

const FLOOR = 400;
const projected = new Vector3();

export class Stage {
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(34, 1, 0.1, 260);
  private readonly key = new DirectionalLight("#ffffff", 2.1);
  private readonly fill = new HemisphereLight("#ffffff", "#ffffff", 0.45);
  private readonly floor = flat("#000000");
  private readonly puffs = new Puffs();
  private readonly confetti = new Confetti();
  private readonly ray = new Raycaster();
  private readonly environment: Texture;
  private readonly cars: Car[] = [];
  private readonly pins = new Map<string, HTMLElement>();
  private readonly pointer = new Vector2();
  private readonly sway = new Vector2();
  private pointing = false;
  private group = new Group();
  private act: Act | null = null;
  private readonly shot: Shot = {
    position: new Vector3(8, 4, 12),
    target: new Vector3(),
    shift: 0,
    fov: 34,
    grip: 3,
  };
  private readonly eye = new Vector3();
  private readonly focus = new Vector3();
  private shift = 0;
  private snap = true;
  private width = 1;
  private height = 1;
  private ratio = 1;
  private readonly pace = new Pace();

  private constructor(
    private readonly renderer: WebGLRenderer,
    private readonly kit: Kit,
    private readonly events: StageEvents,
    private readonly calm: boolean,
  ) {
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    renderer.toneMapping = NeutralToneMapping;
    renderer.toneMappingExposure = 1;

    const pmrem = new PMREMGenerator(renderer);
    this.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
    pmrem.dispose();
    this.scene.environment = this.environment;
    this.scene.environmentIntensity = 0.5;

    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.03;
    const { camera } = this.key.shadow;
    camera.left = camera.bottom = -17;
    camera.right = camera.top = 17;
    camera.far = 60;

    const shade = lay(
      new PlaneGeometry(FLOOR, FLOOR),
      new ShadowMaterial({ color: "#05020f", opacity: 0.26 }),
      0,
      0,
      0.02,
    );
    shade.receiveShadow = true;
    this.scene.add(
      this.key,
      this.key.target,
      this.fill,
      lay(new PlaneGeometry(FLOOR, FLOOR), this.floor, 0, 0, 0),
      shade,
      this.puffs.mesh,
      this.confetti.mesh,
      this.group,
    );
  }

  /** Rejects when the computer cannot do WebGL; the recap goes on without it. */
  static async create(
    canvas: HTMLCanvasElement,
    events: StageEvents,
    calm: boolean,
  ): Promise<Stage> {
    const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    try {
      return new Stage(renderer, await loadKit(), events, calm);
    } catch (error) {
      renderer.dispose();
      throw error;
    }
  }

  resize(width: number, height: number, ratio: number) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.ratio = ratio;
    this.renderer.setPixelRatio(Math.min(ratio, this.pace.ratio));
    this.renderer.setSize(this.width, this.height, false);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
  }

  show(id: SlideId, palette: Palette, recap: YearRecap) {
    this.strike();
    if (this.pace.restart()) this.resize(this.width, this.height, this.ratio);
    const sky = new Color(palette.sky);
    this.renderer.setClearColor(sky, 1);
    this.scene.fog = new Fog(sky, 26, 74);
    this.floor.color.set(palette.floor);
    this.fill.color.set("#ffffff");
    this.fill.groundColor.set(palette.floor);
    Object.assign(this.shot, { shift: 0, fov: 34, grip: 3 });
    this.snap = true;

    this.group = new Group();
    this.scene.add(this.group);
    this.act = ACTS[id]({
      group: this.group,
      camera: this.camera,
      shot: this.shot,
      puffs: this.puffs,
      confetti: this.confetti,
      palette,
      recap,
      narrow: this.width / this.height < 1.1,
      makeCar: (paint = palette.car, accent = palette.stripe) => {
        const car = new Car(this.kit, paint, accent);
        this.cars.push(car);
        this.group.add(car.root);
        return car;
      },
      makeBall: (radius) => {
        const ball = makeBall(this.kit, radius);
        this.group.add(ball);
        return ball;
      },
      pin: (name, at) => this.pin(name, at),
      play: this.events.play,
      tell: this.events.tell,
    });
  }

  /** Clears the set, but never the geometry that belongs to the kit. */
  private strike() {
    this.act = null;
    this.puffs.clear();
    this.confetti.clear();
    this.scene.remove(this.group);
    this.group.traverse((node) => {
      if (!(node instanceof Mesh || node instanceof LineSegments)) return;
      if (!node.geometry.userData.shared) node.geometry.dispose();
      for (const material of [node.material].flat() as Material[]) material.dispose();
    });
    for (const car of this.cars) car.dispose();
    this.cars.length = 0;
  }

  signal(name: string, value: number) {
    this.act?.signal?.(name, value);
  }

  /** The element follows whatever the act pins under that name. */
  attach(name: string, element: HTMLElement | null) {
    if (element) this.pins.set(name, element);
    else this.pins.delete(name);
  }

  private pin(name: string, at: Vector3 | null) {
    const element = this.pins.get(name);
    if (!element) return;
    if (!at) {
      element.style.opacity = "0";
      return;
    }
    projected.copy(at).project(this.camera);
    const x = ((projected.x + 1) / 2) * this.width;
    const y = ((1 - projected.y) / 2) * this.height;
    element.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
    element.style.opacity = projected.z < 1 ? "1" : "0";
  }

  /** Normalized device coordinates, -1 to 1. */
  point(x: number, y: number) {
    this.pointer.set(x, y);
    this.pointing = true;
  }

  leave() {
    this.pointing = false;
    this.act?.hover?.(null);
  }

  tap() {
    this.ray.setFromCamera(this.pointer, this.camera);
    this.act?.tap?.(this.ray);
  }

  drag(dx: number) {
    this.act?.drag?.(dx / this.width);
  }

  /** `elapsed` is real time; `dt` is what the story moved, 0 while paused. */
  frame(elapsed: number, dt: number, time: number, pulse: number) {
    if (this.pace.frame(elapsed)) this.resize(this.width, this.height, this.ratio);
    const { act, shot, camera } = this;
    if (act) {
      let aim: Vector3 | null = null;
      if (this.pointing) {
        this.ray.setFromCamera(this.pointer, camera);
        const { origin, direction } = this.ray.ray;
        if (direction.y < -0.01) {
          aim = origin.clone().addScaledVector(direction, -origin.y / direction.y);
        }
        act.hover?.(this.ray);
      }
      act.update({ dt, time, pulse: this.calm ? 0 : pulse, aim });
    }
    this.puffs.update(dt);
    this.confetti.update(dt);

    const grip = this.snap ? 1 : 1 - Math.exp(-shot.grip * dt);
    this.eye.lerp(shot.position, grip);
    this.focus.lerp(shot.target, grip);
    this.shift = MathUtils.lerp(this.shift, shot.shift, grip);
    camera.fov = MathUtils.lerp(camera.fov, shot.fov, grip);
    this.snap = false;

    const lean = this.calm || !this.pointing ? 0 : 1;
    this.sway.x = MathUtils.damp(this.sway.x, this.pointer.x * 0.5 * lean, 3, dt);
    this.sway.y = MathUtils.damp(this.sway.y, this.pointer.y * 0.25 * lean, 3, dt);
    camera.position.copy(this.eye);
    camera.lookAt(this.focus);
    camera.translateX(this.sway.x);
    camera.translateY(this.sway.y);
    camera.position.y = Math.max(0.35, camera.position.y);
    camera.lookAt(this.focus);
    camera.setViewOffset(
      this.width,
      this.height,
      -this.shift * this.width,
      0,
      this.width,
      this.height,
    );

    this.key.target.position.copy(this.focus);
    this.key.position.copy(this.focus).add(projected.set(-6, 17, 9));
    this.renderer.render(this.scene, camera);
  }

  dispose() {
    this.strike();
    this.pins.clear();
    this.environment.dispose();
    this.scene.traverse((node) => {
      if (!(node instanceof Mesh)) return;
      node.geometry.dispose();
      for (const material of [node.material].flat() as Material[]) material.dispose();
    });
    this.key.shadow.map?.dispose();
    this.renderer.dispose();
  }
}
