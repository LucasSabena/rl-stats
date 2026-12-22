import {
  BoxGeometry,
  BufferGeometry,
  CatmullRomCurve3,
  DoubleSide,
  Float32BufferAttribute,
  InstancedMesh,
  MathUtils,
  Matrix4,
  Mesh,
  PlaneGeometry,
  RingGeometry,
  Vector3,
} from "three";
import { mainMmr } from "../../story";
import { easeOut, LAUNCH_SECONDS, mmrProgress, ringGap, ringsOf, RINGS_START, winsAt } from "../../timing";
import { SpeedLines } from "../effects";
import { BALL_RADIUS } from "../kit";
import { flat, lay, makePitch, makeRing } from "../scenery";
import type { Act, World } from "../Stage";

const matrix = new Matrix4();

/** Marks on the ground that pass under a car that never moves. */
function makeRoad(world: World, spacing = 6) {
  const amount = 16;
  const length = amount * spacing;
  const ink = flat(world.palette.line);
  const dashes = new InstancedMesh(new PlaneGeometry(2.6, 0.24).rotateX(-Math.PI / 2), ink, amount * 2);
  const stripes = new InstancedMesh(new PlaneGeometry(0.5, 3.4).rotateX(-Math.PI / 2), ink, amount);
  dashes.frustumCulled = stripes.frustumCulled = false;
  world.group.add(dashes, stripes);
  let travelled = 0;
  return (distance: number) => {
    travelled += distance;
    for (let i = 0; i < amount; i++) {
      const x = ((((i * spacing - travelled) % length) + length) % length) - length / 2;
      dashes.setMatrixAt(i * 2, matrix.makeTranslation(x, 0.012, 3));
      dashes.setMatrixAt(i * 2 + 1, matrix.makeTranslation(x, 0.012, -3));
      stripes.setMatrixAt(i, matrix.makeTranslation(x + spacing / 2, 0.012, 7.5));
    }
    dashes.instanceMatrix.needsUpdate = stripes.instanceMatrix.needsUpdate = true;
  };
}

export function kickoff(world: World): Act {
  const { shot, puffs, confetti, camera, palette } = world;
  const start = -6.4;
  const car = world.makeCar();
  const ball = world.makeBall();
  world.group.add(makePitch(palette.line));
  shot.position.set(-18.5, 4.3, 10.6);
  shot.target.set(-2.4, 2.9, 0);
  shot.shift = world.narrow ? 0 : 0.25;

  let charge = 0;
  let launched = -1;
  let hit = false;
  const from = new Vector3(0, BALL_RADIUS, 0);
  const lens = new Vector3();

  return {
    signal(name, value) {
      if (name === "charge" && launched < 0) charge = value;
      if (name === "launch" && launched < 0) {
        launched = 0;
        shot.grip = 5;
      }
    },
    update({ dt, time, pulse }) {
      const enter = easeOut(time / 0.9);
      if (launched < 0) {
        car.root.position.set(start - (1 - enter) * 16 - charge * 0.5, 0, 0);
        car.speed = enter < 1 ? 26 * (1 - enter) : charge * 40;
        car.boost = Math.max(charge, enter < 0.8 ? 0.4 : 0);
        car.pitch += charge * dt * 0.8;
        ball.position.set(0, BALL_RADIUS + pulse * 0.18, 0);
        ball.rotation.y += dt * 0.25;
        shot.fov = 34 - charge * 7;
      } else {
        launched += dt;
        const run = Math.min(1, launched / 0.34);
        car.root.position.x = MathUtils.lerp(start - 0.5, -BALL_RADIUS - 1.2, run ** 2);
        car.boost = 1;
        car.speed = 70;
        shot.fov = 46;
        if (run === 1 && !hit) {
          hit = true;
          world.play("hit");
          car.jump(7);
          puffs.burst(new Vector3(-BALL_RADIUS, 1.4, 0), 40, 26, {
            size: 0.55,
            life: 0.6,
            colors: ["#ffffff", palette.pop, palette.line],
          });
          confetti.throw(new Vector3(0, 2, 0), 120, ["#ffffff", palette.pop, "#ffe04a"], { speed: 16 });
        }
        if (hit) {
          // Straight into the lens: the ball itself changes the slide.
          const flight = Math.min(1, (launched - 0.34) / (LAUNCH_SECONDS - 0.34));
          lens.set(0, 0, -1.2).applyMatrix4(camera.matrixWorld);
          ball.position.lerpVectors(from, lens, flight ** 2.2);
          ball.position.y += Math.sin(flight * Math.PI) * 2.4;
          ball.rotation.x += dt * 9;
          ball.rotation.z += dt * 6;
        }
      }
      car.update(dt, puffs);
    },
  };
}

export function time(world: World): Act {
  const { shot, puffs, palette, narrow } = world;
  const car = world.makeCar();
  const ball = world.makeBall(1.25);
  const road = makeRoad(world);
  const rush = new SpeedLines("#ffffff");
  world.group.add(rush.lines);
  shot.position.set(8.4, 2.5, 9.2);
  shot.target.set(0.4, 1.3, 0);
  shot.shift = narrow ? 0 : 0.22;
  let burst = 0;
  let drop = 0;

  return {
    tap() {
      car.jump();
      burst = 1;
      world.play("pop", { volume: 0.5 });
    },
    update({ dt, time: now, pulse }) {
      const enter = easeOut(now / 1.1);
      burst = Math.max(0, burst - dt * 0.8);
      const speed = 17 + burst * 26;
      road(speed * dt);
      rush.update(dt, speed);
      car.root.position.set((1 - enter) * -22 + burst * 1.4, 0, Math.sin(now * 0.7) * 0.35);
      car.root.rotation.y = -Math.cos(now * 0.7) * 0.03;
      car.speed = speed;
      car.boost = 0.35 + pulse * 0.25 + burst * 0.4;
      car.update(dt, puffs);

      // Dribbling: the ball bounces ahead, on its own time.
      drop += dt * (1.15 + burst * 0.5);
      const t = drop % 1;
      ball.position.set(
        car.root.position.x + 4 + Math.sin(now * 0.9) * 0.4,
        1.25 + 4 * 1.5 * t * (1 - t),
        -0.4,
      );
      ball.rotation.z -= (speed / 1.6) * dt * 0.6;
      if (t < 0.05 && Math.random() < 0.4) {
        puffs.burst(new Vector3(ball.position.x, 0.1, ball.position.z), 3, 4, {
          size: 0.16,
          life: 0.35,
          colors: ["#ffffff", palette.line],
        });
      }
    },
  };
}

export function streak(world: World): Act {
  const { shot, puffs, confetti, palette, recap } = world;
  const wins = recap.bestStreak?.count ?? 0;
  const rings = ringsOf(wins);
  const gap = 9;
  const pace = gap / ringGap(wins);
  const car = world.makeCar();
  const rush = new SpeedLines("#ffffff", 90, 46);
  world.group.add(rush.lines);

  /** The hoops go up and down so that the car has something to do. */
  const pathY = (x: number) => 3.4 + Math.sin(x * 0.11) * 1.1;
  const pathZ = (x: number) => Math.sin(x * 0.075 + 0.6) * 2.4;
  const hoops = Array.from({ length: rings }, (_, i) => {
    const hoop = makeRing(i === rings - 1 ? palette.stripe : palette.line);
    hoop.position.set(i * gap, pathY(i * gap), pathZ(i * gap));
    world.group.add(hoop);
    return { hoop, passed: -1 };
  });
  const posts = new InstancedMesh(new BoxGeometry(0.14, 1, 0.14).translate(0, 0.5, 0), flat(palette.line), rings);
  hoops.forEach(({ hoop }, i) =>
    posts.setMatrixAt(
      i,
      matrix.makeScale(1, Math.max(0.1, hoop.position.y - 3.1), 1).setPosition(hoop.position.x, 0, hoop.position.z),
    ),
  );
  posts.frustumCulled = false;
  world.group.add(posts);

  let counted = 0;
  let free = 0;
  const end = (rings - 1) * gap;
  shot.shift = world.narrow ? 0 : 0.17;
  shot.grip = 7;

  return {
    tap() {
      car.jump(5);
      free = 1;
      world.play("pop", { volume: 0.5 });
    },
    update({ dt, time: now, pulse }) {
      free = Math.max(0, free - dt);
      let x = (now - RINGS_START) * pace;
      // Past the last ring it lets go and coasts.
      if (x > end) x = end + (1 - Math.exp(-(x - end) / 26)) * 26;
      const slope = (pathY(x + 0.5) - pathY(x - 0.5)) * 0.9;
      const turn = pathZ(x + 0.5) - pathZ(x - 0.5);
      const over = Math.min(1, Math.max(0, x - end) / 20);
      car.root.position.set(
        x,
        MathUtils.lerp(pathY(x) - 0.7, 0, over ** 2),
        MathUtils.lerp(pathZ(x), pathZ(end), over),
      );
      car.root.rotation.set(0, -Math.atan(turn), Math.atan(slope) * (1 - over));
      car.roll = Math.sin(now * 2.2) * 0.12 * (1 - over) + turn * 0.6;
      car.speed = pace;
      car.boost = over > 0.6 ? 0 : 0.75 + pulse * 0.25;
      car.update(dt, puffs);
      rush.update(dt, over > 0.5 ? 0 : 26, x);

      const reached = Math.min(rings, Math.floor((now - RINGS_START) / ringGap(wins)) + 1);
      while (counted < reached) {
        const ring = hoops[counted];
        ring.passed = now;
        counted++;
        const last = counted === rings;
        world.play(last ? "goal" : "pop", {
          rate: last ? 1 : 0.8 + (counted / rings) * 0.9,
          volume: last ? 0.9 : 0.8,
        });
        puffs.burst(ring.hoop.position, last ? 60 : 12, last ? 24 : 13, {
          size: last ? 0.6 : 0.3,
          life: 0.6,
          colors: ["#ffffff", palette.stripe, "#ff8a1f"],
        });
        if (last) {
          confetti.throw(ring.hoop.position.clone().setX(end + 8), 220, ["#ffffff", palette.stripe, "#1f49ff"], {
            speed: 15,
          });
          car.jump(8);
          car.jump();
        }
      }
      for (const { hoop, passed } of hoops) {
        if (passed < 0) {
          hoop.scale.setScalar(1 + pulse * 0.04);
          continue;
        }
        const gone = Math.min(1, (now - passed) / 0.22);
        hoop.scale.setScalar(1 + gone * 0.7);
        hoop.material.transparent = true;
        hoop.material.opacity = 1 - gone;
        hoop.visible = gone < 1;
      }

      const close = MathUtils.lerp(1, 0.86, over);
      shot.position.set(x - 10.5 * close, car.root.position.y + 3.2, car.root.position.z + 7.6 * close);
      shot.target.set(x + 5 * (1 - over * 0.8), car.root.position.y + 1, car.root.position.z * 0.6);
      if (winsAt(now, wins) === 0) shot.fov = 40;
      else shot.fov = 40 + (1 - over) * 6;
    },
  };
}

const ROAD_LENGTH = 23;
const ROAD_HEIGHT = 5.4;

export function mmr(world: World): Act {
  const { shot, puffs, confetti, palette, recap } = world;
  const line = mainMmr(recap);
  const values = line?.points.map(([, value]) => value) ?? [0, 0];
  const low = Math.min(...values);
  const span = Math.max(Math.max(...values) - low, 1);

  // Every rating of a long year is noise at this size: a few averaged knots.
  const knots = Math.min(values.length, 26);
  const heights = Array.from({ length: knots }, (_, i) => {
    const at = (i / (knots - 1)) * (values.length - 1);
    const reach = i === 0 || i === knots - 1 ? 0 : values.length / knots / 2;
    const slice = values.slice(Math.max(0, Math.floor(at - reach)), Math.floor(at + reach) + 1);
    return slice.reduce((sum, value) => sum + value, 0) / slice.length;
  });
  const curve = new CatmullRomCurve3(
    heights.map(
      (value, i) =>
        new Vector3(
          (i / (knots - 1) - 0.5) * ROAD_LENGTH,
          0.7 + ((value - low) / span) * ROAD_HEIGHT,
          0,
        ),
    ),
    false,
    "centripetal",
  );

  const steps = 220;
  const half = 1.25;
  const top: number[] = [];
  const wall: number[] = [];
  let previous = curve.getPoint(0);
  for (let i = 1; i <= steps; i++) {
    const point = curve.getPoint(i / steps);
    const [a, b] = [previous, point];
    top.push(a.x, a.y, -half, a.x, a.y, half, b.x, b.y, half, a.x, a.y, -half, b.x, b.y, half, b.x, b.y, -half);
    wall.push(a.x, 0, half, b.x, 0, half, b.x, b.y, half, a.x, 0, half, b.x, b.y, half, a.x, a.y, half);
    previous = point;
  }
  const strip = (points: number[], color: string) => {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(points, 3));
    geometry.computeVertexNormals();
    const material = flat(color);
    material.side = DoubleSide;
    const mesh = new Mesh(geometry, material);
    mesh.frustumCulled = false;
    world.group.add(mesh);
    return mesh;
  };
  const road = strip(top, palette.pop);
  const cliff = strip(wall, palette.line);

  const car = world.makeCar();
  car.root.scale.setScalar(0.52);

  const peakAt = heights.indexOf(Math.max(...heights)) / (knots - 1);
  const peak = curve.getPoint(peakAt).add(new Vector3(0, 0.1, 0));
  const pole = new Mesh(new BoxGeometry(0.09, 2.6, 0.09).translate(0, 1.3, 0), flat("#ffffff"));
  pole.position.copy(peak).setZ(-half + 0.1);
  pole.visible = false;
  world.group.add(pole);
  const halo = lay(new RingGeometry(1, 1.3, 40), flat("#ffffff"), 0, 0, 0.03);
  world.group.add(halo);

  const label = new Vector3();
  let scrub: number | null = null;
  let shown = 0;
  let party = false;
  /** Seconds since the car got to the end. */
  let rest = 0;

  return {
    hover(ray) {
      const target = ray?.intersectObjects([road, cliff])[0];
      scrub = target ? MathUtils.clamp(target.point.x / ROAD_LENGTH + 0.5, 0, 1) : null;
    },
    tap: () => car.jump(8),
    update({ dt, time: now }) {
      const drive = mmrProgress(now);
      const done = drive >= 1;
      const goal = done && scrub !== null ? scrub : drive;
      shown = done ? MathUtils.damp(shown, goal, 8, dt) : drive;
      world.tell("mmr", done && Math.abs(shown - 1) > 0.004 ? shown : null);

      road.geometry.setDrawRange(0, Math.ceil(drive * steps) * 6);
      cliff.geometry.setDrawRange(0, Math.ceil(drive * steps) * 6);
      const here = curve.getPoint(shown);
      const slope = curve.getTangent(shown);
      car.root.position.set(here.x, here.y, 0);
      car.root.rotation.z = Math.atan2(slope.y, slope.x);
      car.speed = done ? (goal - shown) * 160 : drive > 0 ? 18 : 0;
      car.boost = done ? Math.min(1, Math.abs(goal - shown) * 8) : slope.y > 0.25 ? 0.9 : 0.35;
      car.update(dt, puffs);
      halo.position.set(here.x, 0.03, 0);

      // Up close the flag would stand in front of the number.
      if (done) rest += dt;
      if (!pole.visible && rest > 1.1) {
        pole.visible = true;
        world.play("right", { volume: 0.6 });
        puffs.burst(peak, 16, 9, { size: 0.24, life: 0.6, colors: ["#ffffff", palette.pop] });
      }
      world.pin("peak", pole.visible ? label.copy(pole.position).add(new Vector3(0, 2.7, 0)) : null);
      if (done && !party) {
        party = true;
        confetti.throw(here, 90, ["#ffffff", palette.pop, palette.line], { speed: 9 });
      }

      if (done) {
        shot.grip = 1.8;
        shot.position.set(-4, 9, 25);
        shot.target.set(0, 4.8, 0);
        shot.fov = 34;
      } else {
        shot.grip = 4;
        shot.position.set(here.x - 5, here.y + 3.4, 11.5);
        shot.target.set(here.x + 1.8, here.y + 1.4, 0);
      }
    },
  };
}
