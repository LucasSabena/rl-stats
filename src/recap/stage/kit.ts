import {
  Color,
  Group,
  MathUtils,
  Mesh,
  MeshStandardMaterial,
  Vector3,
  type Object3D,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import modelsUrl from "@/assets/recap/stage.glb?url";
import type { Puffs } from "./effects";

/** The Blender models of `scripts/recap/models.py`, loaded once per recap. */
export interface Kit {
  car: Object3D;
  ball: Object3D;
}

export async function loadKit(): Promise<Kit> {
  const { scene } = await new GLTFLoader().loadAsync(modelsUrl);
  const car = scene.getObjectByName("car");
  const ball = scene.getObjectByName("ball");
  if (!car || !ball) throw new Error("recap models are missing");
  scene.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    node.castShadow = true;
    node.receiveShadow = true;
    // The kit outlives the acts that borrow its geometry.
    node.geometry.userData.shared = true;
  });
  return { car, ball };
}

function ownMaterials(root: Object3D): Map<string, MeshStandardMaterial> {
  const owned = new Map<string, MeshStandardMaterial>();
  root.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    const source = node.material as MeshStandardMaterial;
    let material = owned.get(source.name);
    if (!material) {
      material = source.clone();
      owned.set(source.name, material);
    }
    node.material = material;
  });
  return owned;
}

const AXLE = 0.7;
const GRAVITY = 26;
const BOOST_COLORS = ["#ffffff", "#ffe27a", "#ff9d2e", "#ff5a1f"];
const nozzle = new Vector3();
const thrust = new Vector3();

export class Car {
  /** Where it is and where it points. Forward is +X. */
  readonly root = new Group();
  /** Everything the suspension, the jumps and the flips move. */
  readonly rig = new Group();
  private readonly wheels: Object3D[] = [];
  private readonly front: Object3D[] = [];
  private readonly materials: Map<string, MeshStandardMaterial>;
  private readonly colors = new Map<string, { base: Color; glow: Color }>();
  private height = 0;
  private rise = 0;
  private spin = 0;
  private spinLeft = 0;
  private exhaust = 0;

  /** Units per second, only to turn the wheels. */
  speed = 0;
  /** 0-1 */
  boost = 0;
  /** Radians the front wheels point to. */
  steer = 0;
  /** Extra lean, in radians, for charging and landing. */
  pitch = 0;
  roll = 0;

  constructor(kit: Kit, paint: string, accent: string) {
    const model = kit.car.clone(true);
    this.materials = ownMaterials(model);
    model.position.y = -AXLE;
    this.rig.position.y = AXLE;
    this.rig.add(model);
    this.root.add(this.rig);
    for (const name of ["wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr"]) {
      const hub = model.getObjectByName(name);
      if (!hub) continue;
      hub.rotation.order = "YXZ";
      this.wheels.push(hub);
      if (name.startsWith("wheel_f")) this.front.push(hub);
    }
    this.materials.get("paint")?.color.set(paint);
    this.materials.get("accent")?.color.set(accent);
    for (const [name, material] of this.materials) {
      this.colors.set(name, { base: material.color.clone(), glow: material.emissive.clone() });
    }
  }

  /** 0 leaves a black silhouette, 1 the finished car. */
  reveal(amount: number) {
    for (const [name, material] of this.materials) {
      const color = this.colors.get(name);
      if (!color) continue;
      material.color.copy(color.base).multiplyScalar(amount);
      material.emissive.copy(color.glow).multiplyScalar(amount);
      material.envMapIntensity = amount;
    }
  }

  get airborne() {
    return this.height > 0;
  }

  jump(power = 9.5) {
    if (this.airborne) {
      // Second tap in the air: a front flip, like in the game.
      if (this.spinLeft === 0) {
        this.spinLeft = Math.PI * 2;
        this.rise = Math.max(this.rise, 5.5);
      }
      return;
    }
    this.rise = power;
    this.height = 0.001;
  }

  update(dt: number, puffs?: Puffs) {
    if (this.airborne) {
      this.rise -= GRAVITY * dt;
      this.height = Math.max(0, this.height + this.rise * dt);
      if (this.height === 0) {
        this.pitch -= Math.min(0.12, -this.rise * 0.012);
        this.rise = 0;
        this.spinLeft = 0;
        this.spin = 0;
      }
    }
    if (this.spinLeft > 0) {
      const turn = Math.min(this.spinLeft, dt * 13);
      this.spinLeft -= turn;
      this.spin -= turn;
      if (this.spinLeft === 0) this.spin = 0;
    }
    this.pitch = MathUtils.damp(this.pitch, this.boost * 0.05, 9, dt);
    this.roll = MathUtils.damp(this.roll, 0, 7, dt);

    const shake = this.boost > 0 && !this.airborne ? Math.random() * 0.018 * this.boost : 0;
    this.rig.position.y = AXLE + this.height + shake;
    this.rig.rotation.z = this.spin + this.pitch + (this.airborne ? this.rise * 0.018 : 0);
    this.rig.rotation.x = this.roll;
    for (const wheel of this.wheels) wheel.rotation.z -= (this.speed / 0.47) * dt;
    for (const wheel of this.front) wheel.rotation.y = this.steer;

    const glow = this.materials.get("glow");
    if (glow) glow.emissiveIntensity = 1 + this.boost * 3;
    if (puffs && this.boost > 0.02) this.burn(dt, puffs);
  }

  /** Keeps the smoke behind it dense whatever the frame rate. */
  private burn(dt: number, puffs: Puffs) {
    this.exhaust += dt * (30 + this.boost * 60);
    this.rig.updateWorldMatrix(true, false);
    const scale = this.root.scale.x;
    while (this.exhaust > 1) {
      this.exhaust -= 1;
      nozzle.set(-2.1, 0.02, 0).applyMatrix4(this.rig.matrixWorld);
      thrust
        .set(-(5 + this.boost * 9), (Math.random() - 0.35) * 2, (Math.random() - 0.5) * 2)
        .transformDirection(this.rig.matrixWorld)
        .multiplyScalar((4 + this.boost * 9) * scale);
      // Spread along the frame, or slow frames would leave clots.
      nozzle.addScaledVector(thrust, Math.random() * dt);
      puffs.emit(nozzle, thrust, {
        size: (0.2 + Math.random() * 0.24) * (0.5 + this.boost * 0.7) * scale,
        life: 0.28 + Math.random() * 0.3,
        colors: BOOST_COLORS,
      });
    }
  }

  dispose() {
    for (const material of this.materials.values()) material.dispose();
  }
}

/** The ball at its real proportion next to the car, more or less. */
export const BALL_RADIUS = 2.1;

export function makeBall(kit: Kit, radius = BALL_RADIUS): Object3D {
  const ball = kit.ball.clone(true);
  ownMaterials(ball);
  ball.scale.setScalar(radius);
  return ball;
}
