import {
  BufferGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  IcosahedronGeometry,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  Vector3,
} from "three";

const matrix = new Matrix4();
const color = new Color();
const other = new Color();
const scale = new Vector3();
const position = new Vector3();
const quaternion = new Quaternion();
const axis = new Vector3();
const still = new Quaternion();
const hidden = new Matrix4().makeScale(0, 0, 0);

interface PuffOptions {
  size: number;
  life: number;
  /** From birth to death. */
  colors: string[];
  gravity?: number;
}

interface Puff {
  position: Vector3;
  velocity: Vector3;
  size: number;
  life: number;
  age: number;
  gravity: number;
  colors: Color[];
}

const ramps = new Map<string, Color[]>();
function rampOf(colors: string[]): Color[] {
  const key = colors.join();
  let ramp = ramps.get(key);
  if (!ramp) {
    ramp = colors.map((value) => new Color(value));
    ramps.set(key, ramp);
  }
  return ramp;
}

/** Cartoon smoke: solid blobs that grow, change color and shrink away. */
export class Puffs {
  readonly mesh: InstancedMesh;
  private readonly alive: Puff[] = [];

  constructor(private readonly capacity = 260) {
    this.mesh = new InstancedMesh(
      new IcosahedronGeometry(1, 2),
      new MeshBasicMaterial({ toneMapped: false }),
      capacity,
    );
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
  }

  emit(from: Vector3, velocity: Vector3, options: PuffOptions) {
    if (this.alive.length >= this.capacity) this.alive.shift();
    this.alive.push({
      position: from.clone(),
      velocity: velocity.clone(),
      size: options.size,
      life: options.life,
      age: 0,
      gravity: options.gravity ?? 0,
      colors: rampOf(options.colors),
    });
  }

  burst(from: Vector3, amount: number, speed: number, options: PuffOptions) {
    for (let i = 0; i < amount; i++) {
      axis.randomDirection().multiplyScalar(speed * (0.35 + Math.random() * 0.65));
      this.emit(from, axis, {
        ...options,
        size: options.size * (0.5 + Math.random() * 0.8),
        life: options.life * (0.6 + Math.random() * 0.6),
      });
    }
  }

  clear() {
    this.alive.length = 0;
    this.mesh.count = 0;
  }

  update(dt: number) {
    let index = 0;
    for (let i = this.alive.length - 1; i >= 0; i--) {
      const puff = this.alive[i];
      puff.age += dt;
      if (puff.age >= puff.life) {
        this.alive.splice(i, 1);
        continue;
      }
      const t = puff.age / puff.life;
      puff.velocity.multiplyScalar(Math.exp(-3.2 * dt));
      puff.velocity.y -= puff.gravity * dt;
      puff.position.addScaledVector(puff.velocity, dt);
      const swell = Math.min(1, t * 6) * (1 - t) ** 0.7 * (1 + t * 1.5);
      matrix.compose(puff.position, still, scale.setScalar(puff.size * swell));
      this.mesh.setMatrixAt(index, matrix);
      const place = t * (puff.colors.length - 1);
      const stop = Math.floor(place);
      color
        .copy(puff.colors[stop])
        .lerp(puff.colors[Math.min(stop + 1, puff.colors.length - 1)], place - stop);
      this.mesh.setColorAt(index, color);
      index++;
    }
    this.mesh.count = index;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}

interface Paper {
  position: Vector3;
  velocity: Vector3;
  axis: Vector3;
  turn: number;
  angle: number;
  life: number;
}

export class Confetti {
  readonly mesh: InstancedMesh;
  private readonly papers: Paper[] = [];
  private next = 0;

  constructor(private readonly capacity = 320) {
    this.mesh = new InstancedMesh(
      new PlaneGeometry(0.26, 0.15),
      new MeshBasicMaterial({ side: DoubleSide, toneMapped: false }),
      capacity,
    );
    this.mesh.frustumCulled = false;
    for (let i = 0; i < capacity; i++) this.mesh.setMatrixAt(i, hidden);
  }

  throw(from: Vector3, amount: number, colors: string[], { speed = 9, spread = 1, up = 1 } = {}) {
    for (let i = 0; i < amount; i++) {
      const slot = this.next;
      this.next = (this.next + 1) % this.capacity;
      this.papers[slot] = {
        position: from.clone(),
        velocity: new Vector3(
          (Math.random() - 0.5) * 2 * spread,
          (0.4 + Math.random() * 0.8) * up,
          (Math.random() - 0.5) * 2 * spread,
        ).multiplyScalar(speed * (0.5 + Math.random() * 0.6)),
        axis: new Vector3().randomDirection(),
        turn: 4 + Math.random() * 9,
        angle: Math.random() * 6,
        life: 4 + Math.random() * 2,
      };
      this.mesh.setColorAt(slot, color.set(colors[i % colors.length]));
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  clear() {
    this.papers.length = 0;
    this.next = 0;
    for (let i = 0; i < this.capacity; i++) this.mesh.setMatrixAt(i, hidden);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (this.papers.length === 0) return;
    this.papers.forEach((paper, slot) => {
      if (paper.life <= 0) return;
      paper.life -= dt;
      const landed = paper.position.y <= 0.02;
      if (!landed) {
        paper.velocity.multiplyScalar(Math.exp(-1.9 * dt));
        paper.velocity.y -= 7 * dt;
        paper.angle += paper.turn * dt;
        paper.position.addScaledVector(paper.velocity, dt);
        paper.position.x += Math.sin(paper.angle * 0.7) * dt * 0.6;
        paper.position.y = Math.max(0.02, paper.position.y);
      }
      quaternion.setFromAxisAngle(paper.axis, paper.angle);
      matrix.compose(
        paper.position,
        quaternion,
        scale.setScalar(Math.min(1, Math.max(0, paper.life) * 2)),
      );
      this.mesh.setMatrixAt(slot, matrix);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** A football in 720 triangles: dark patches around the 12 icosahedron tips. */
function patchedBall(light: string, dark: string): BufferGeometry {
  const ball = new IcosahedronGeometry(1, 5);
  const tips = new IcosahedronGeometry(1, 0).getAttribute("position");
  const corners = ball.getAttribute("position");
  const colors: number[] = [];
  const middle = new Vector3();
  for (let face = 0; face < corners.count; face += 3) {
    middle.set(0, 0, 0);
    for (let i = 0; i < 3; i++) middle.add(position.fromBufferAttribute(corners, face + i));
    middle.normalize();
    let nearest = 0;
    for (let i = 0; i < tips.count; i++) {
      nearest = Math.max(nearest, middle.dot(axis.fromBufferAttribute(tips, i).normalize()));
    }
    other.set(nearest > 0.945 ? dark : light);
    for (let i = 0; i < 3; i++) colors.push(other.r, other.g, other.b);
  }
  ball.setAttribute("color", new Float32BufferAttribute(colors, 3));
  return ball;
}

const CELL = 1.1;

/** A few hundred balls that fall, pile up and get out of the way of the car. */
export class BallPool {
  readonly mesh: InstancedMesh;
  private readonly place: Float32Array;
  private readonly speed: Float32Array;
  private readonly turn: Quaternion[] = [];
  private active = 0;
  private debt = 0;

  constructor(
    readonly amount: number,
    private readonly bounds: { x: number; z: number },
    private readonly radius: number,
    private readonly perSecond: number,
    colors: { light: string; dark: string },
  ) {
    this.mesh = new InstancedMesh(
      patchedBall(colors.light, colors.dark),
      new MeshStandardMaterial({ vertexColors: true, roughness: 0.45 }),
      amount,
    );
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.place = new Float32Array(amount * 3);
    this.speed = new Float32Array(amount * 3);
    for (let i = 0; i < amount; i++) {
      this.turn.push(new Quaternion().random());
      this.place[i * 3] = (Math.random() - 0.5) * bounds.x * 1.5;
      this.place[i * 3 + 1] = 11 + Math.random() * 5;
      this.place[i * 3 + 2] = (Math.random() - 0.5) * bounds.z * 1.5;
      this.speed[i * 3 + 1] = -7;
    }
  }

  get landed() {
    return this.active;
  }

  /** Everything within reach gets thrown away from the point. */
  shove(at: Vector3, reach: number, power: number, lift = 0.6) {
    const { place, speed } = this;
    for (let i = 0; i < this.active; i++) {
      const at3 = i * 3;
      position.set(place[at3] - at.x, 0, place[at3 + 2] - at.z);
      const distance = position.length();
      if (distance > reach || place[at3 + 1] > 5) continue;
      const force = (1 - distance / reach) * power;
      position.normalize();
      speed[at3] += position.x * force;
      speed[at3 + 1] += force * lift * (0.6 + Math.random() * 0.6);
      speed[at3 + 2] += position.z * force;
    }
  }

  update(dt: number, obstacle?: { position: Vector3; radius: number; velocity: Vector3 }) {
    this.debt += dt * this.perSecond;
    const fresh = Math.min(Math.floor(this.debt), this.amount - this.active);
    this.active += fresh;
    this.debt -= Math.floor(this.debt);

    const steps = dt > 0.024 ? 3 : 2;
    for (let i = 0; i < steps; i++) this.step(dt / steps, obstacle);

    const { place, speed, radius } = this;
    for (let i = 0; i < this.active; i++) {
      const at = i * 3;
      const travel = Math.hypot(speed[at], speed[at + 2]);
      if (travel > 0.05) {
        axis.set(speed[at + 2] / travel, 0, -speed[at] / travel);
        this.turn[i].premultiply(quaternion.setFromAxisAngle(axis, (travel / radius) * dt));
      }
      position.set(place[at], place[at + 1], place[at + 2]);
      matrix.compose(position, this.turn[i], scale.setScalar(radius));
      this.mesh.setMatrixAt(i, matrix);
    }
    this.mesh.count = this.active;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  private step(
    dt: number,
    obstacle?: { position: Vector3; radius: number; velocity: Vector3 },
  ) {
    const { place, speed, radius, bounds } = this;
    const grid = new Map<number, number[]>();
    const keyOf = (x: number, y: number, z: number) =>
      (Math.floor(x / CELL) + 64) * 16384 + (Math.floor(y / CELL) + 8) * 128 + Math.floor(z / CELL) + 64;

    for (let i = 0; i < this.active; i++) {
      const at = i * 3;
      speed[at + 1] -= 22 * dt;
      place[at] += speed[at] * dt;
      place[at + 1] += speed[at + 1] * dt;
      place[at + 2] += speed[at + 2] * dt;

      if (place[at + 1] < radius) {
        place[at + 1] = radius;
        speed[at + 1] = speed[at + 1] < -1.2 ? speed[at + 1] * -0.5 : 0;
        const drag = Math.exp(-0.9 * dt);
        speed[at] *= drag;
        speed[at + 2] *= drag;
      }
      for (const [offset, limit] of [
        [0, bounds.x],
        [2, bounds.z],
      ] as const) {
        const edge = limit - radius;
        if (Math.abs(place[at + offset]) > edge) {
          place[at + offset] = Math.sign(place[at + offset]) * edge;
          speed[at + offset] *= -0.55;
        }
      }
      if (obstacle) {
        const dx = place[at] - obstacle.position.x;
        const dy = place[at + 1] - obstacle.position.y - 0.7;
        const dz = place[at + 2] - obstacle.position.z;
        const distance = Math.hypot(dx, dy, dz) || 0.001;
        const reach = obstacle.radius + radius;
        if (distance < reach) {
          const push = reach - distance;
          place[at] += (dx / distance) * push;
          place[at + 1] = Math.max(radius, place[at + 1] + (dy / distance) * push);
          place[at + 2] += (dz / distance) * push;
          const hit = Math.hypot(obstacle.velocity.x, obstacle.velocity.z);
          speed[at] += (dx / distance) * hit * 0.35 + obstacle.velocity.x * 0.12;
          speed[at + 1] += hit * 0.12;
          speed[at + 2] += (dz / distance) * hit * 0.35 + obstacle.velocity.z * 0.12;
        }
      }
      const key = keyOf(place[at], place[at + 1], place[at + 2]);
      const cell = grid.get(key);
      if (cell) cell.push(i);
      else grid.set(key, [i]);
    }

    for (let i = 0; i < this.active; i++) {
      const a = i * 3;
      for (let ox = -1; ox <= 1; ox++)
        for (let oy = -1; oy <= 1; oy++)
          for (let oz = -1; oz <= 1; oz++) {
            const cell = grid.get(
              keyOf(place[a] + ox * CELL, place[a + 1] + oy * CELL, place[a + 2] + oz * CELL),
            );
            if (!cell) continue;
            for (const j of cell) {
              if (j <= i) continue;
              const b = j * 3;
              const dx = place[b] - place[a];
              const dy = place[b + 1] - place[a + 1];
              const dz = place[b + 2] - place[a + 2];
              const distance = Math.hypot(dx, dy, dz);
              if (distance >= radius * 2 || distance === 0) continue;
              const nx = dx / distance;
              const ny = dy / distance;
              const nz = dz / distance;
              const push = (radius * 2 - distance) / 2;
              place[a] -= nx * push;
              place[a + 1] -= ny * push;
              place[a + 2] -= nz * push;
              place[b] += nx * push;
              place[b + 1] += ny * push;
              place[b + 2] += nz * push;
              const closing =
                (speed[b] - speed[a]) * nx +
                (speed[b + 1] - speed[a + 1]) * ny +
                (speed[b + 2] - speed[a + 2]) * nz;
              if (closing >= 0) continue;
              const impulse = closing * 0.72;
              speed[a] += nx * impulse;
              speed[a + 1] += ny * impulse;
              speed[a + 2] += nz * impulse;
              speed[b] -= nx * impulse;
              speed[b + 1] -= ny * impulse;
              speed[b + 2] -= nz * impulse;
            }
          }
    }
  }
}

/** Straight strokes that rush past the camera when something goes fast. */
export class SpeedLines {
  readonly lines: LineSegments<BufferGeometry, LineBasicMaterial>;
  private readonly starts: { x: number; y: number; z: number; length: number }[];

  constructor(ink: string, amount = 60, private readonly range = 34) {
    this.starts = Array.from({ length: amount }, () => ({
      x: (Math.random() - 0.5) * range,
      y: 0.4 + Math.random() * 7,
      z: (Math.random() < 0.5 ? -1 : 1) * (3 + Math.random() * 9),
      length: 1 + Math.random() * 2.5,
    }));
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(new Float32Array(amount * 6), 3));
    this.lines = new LineSegments(
      geometry,
      new LineBasicMaterial({ color: ink, transparent: true, opacity: 0, toneMapped: false }),
    );
    this.lines.frustumCulled = false;
  }

  update(dt: number, speed: number, around = 0) {
    const spots = this.lines.geometry.getAttribute("position");
    this.starts.forEach((line, i) => {
      line.x -= speed * dt * 1.6;
      if (line.x < -this.range / 2) line.x += this.range;
      spots.setXYZ(i * 2, around + line.x, line.y, line.z);
      spots.setXYZ(i * 2 + 1, around + line.x + line.length * Math.min(2, speed / 14), line.y, line.z);
    });
    spots.needsUpdate = true;
    this.lines.material.opacity = Math.min(0.5, Math.max(0, (speed - 8) / 60));
  }
}
