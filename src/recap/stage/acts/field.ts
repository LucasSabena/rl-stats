import {
  BoxGeometry,
  Color,
  InstancedMesh,
  MathUtils,
  Matrix4,
  MeshStandardMaterial,
  Vector3,
} from "three";
import { busiestDay, calendarDays } from "../../story";
import { easeOut, yearProgress } from "../../timing";
import { ballsFor } from "../balls";
import { BallPool } from "../effects";
import type { Car } from "../kit";
import { makePitch } from "../scenery";
import type { Act, Frame, World } from "../Stage";

const matrix = new Matrix4();
const scale = new Vector3();

/** The whole year as a city of days, one row per weekday. */
export function calendar(world: World): Act {
  const { shot, puffs, palette, recap } = world;
  const days = calendarDays(recap);
  const most = Math.max(...days.map((day) => day.matches), 1);
  const step = 0.42;
  const weeks = days[days.length - 1].week + 1;
  const placeOf = (week: number, weekday: number) =>
    [(week - (weeks - 1) / 2) * step, (weekday - 3) * step] as const;

  const towers = new InstancedMesh(
    new BoxGeometry(0.35, 1, 0.35).translate(0, 0.5, 0),
    new MeshStandardMaterial({ roughness: 0.55 }),
    days.length,
  );
  towers.castShadow = towers.receiveShadow = true;
  towers.frustumCulled = false;
  const empty = new Color("#1d2a78");
  const lost = new Color("#5d7bff");
  const won = new Color(palette.pop);
  const lit = new Color("#ffffff");
  const colorOf = (index: number) => {
    const { matches, wins } = days[index];
    return matches === 0 ? empty : wins * 2 > matches ? won : lost;
  };
  days.forEach((_, i) => towers.setColorAt(i, colorOf(i)));
  world.group.add(towers);

  const car = world.makeCar("#ff5b3a", "#ffffff");
  car.root.scale.setScalar(0.36);
  const laneZ = 4.6 * step;

  const best = busiestDay(recap);
  const bestIndex = days.findIndex((day) => day.date === best?.key);
  const heightOf = (matches: number) => (matches === 0 ? 0.06 : 0.3 + (matches / most) * 3.1);
  const spot = new Vector3();
  let over = -1;
  let cheered = false;

  const pinDay = (name: string, index: number) => {
    const day = days[index];
    const [x, z] = placeOf(day.week, day.weekday);
    world.pin(name, spot.set(x, heightOf(day.matches) + 0.25, z));
  };

  return {
    hover(ray) {
      const found = ray?.intersectObject(towers)[0]?.instanceId ?? -1;
      if (found === over) return;
      if (over >= 0) towers.setColorAt(over, colorOf(over));
      over = found;
      if (over >= 0) {
        towers.setColorAt(over, lit);
        if (days[over].matches > 0) world.play("tick", { volume: 0.35 });
      }
      if (towers.instanceColor) towers.instanceColor.needsUpdate = true;
      world.tell("day", over >= 0 ? days[over] : null);
    },
    tap: () => car.jump(9),
    update({ dt, time: now, pulse }) {
      const progress = yearProgress(now);
      const front = progress * (weeks + 6) - 1;
      days.forEach((day, i) => {
        const [x, z] = placeOf(day.week, day.weekday);
        const up = easeOut((front - day.week - day.weekday * 0.12) / 3.4);
        const bump = i === over ? 1.06 : 1 + (day.matches > 0 ? pulse * 0.02 : 0);
        scale.set(1, Math.max(0.02, heightOf(day.matches) * up * bump), 1);
        towers.setMatrixAt(i, matrix.makeScale(scale.x, scale.y, scale.z).setPosition(x, 0, z));
      });
      towers.instanceMatrix.needsUpdate = true;
      // Raycasting an instanced mesh trusts this sphere: it moved.
      if (progress < 1) towers.boundingSphere = null;

      const x = placeOf(Math.min(front, weeks + 2), 0)[0];
      car.root.position.set(x, 0, laneZ);
      car.speed = progress > 0 && progress < 1 ? 24 : 0;
      car.boost = progress > 0 && progress < 1 ? 0.8 : 0;
      car.update(dt, puffs);

      for (let month = 0; month < 12; month++) {
        const first = days.findIndex((day) => Number(day.date.slice(5, 7)) === month + 1);
        const week = days[first].week + 2;
        world.pin(
          `month-${month}`,
          front > week ? spot.set(placeOf(week, 0)[0], 0, laneZ + 0.95) : null,
        );
      }
      const finished = progress >= 1;
      if (finished && bestIndex >= 0) {
        pinDay("best", bestIndex);
        if (!cheered) {
          cheered = true;
          car.jump(8);
          world.play("right", { volume: 0.6 });
          puffs.burst(spot, 18, 8, { size: 0.2, life: 0.6, colors: ["#ffffff", palette.pop] });
        }
      }
      if (over >= 0) pinDay("day", over);
      else world.pin("day", null);

      if (finished) {
        shot.grip = 1.8;
        shot.position.set(0, 13.4, 20.5);
        shot.target.set(0, 2.7, 0);
      } else {
        shot.grip = 4;
        shot.position.set(x * 0.8 + 3.4, 6.4, 11.6);
        shot.target.set(x * 0.8 - 1.4, 2.2, 0);
      }
    },
  };
}

/** The car goes after the pointer; left alone it draws eights. */
function makeDriver(car: Car, bounds: { x: number; z: number }) {
  const velocity = new Vector3();
  const goal = new Vector3();
  let heading = 0;
  let idle = 10;
  let speed = 0;
  let last: Vector3 | null = null;
  return {
    velocity,
    drive({ dt, time, aim }: Frame, top = 15) {
      if (aim && (!last || last.distanceToSquared(aim) > 0.0004)) idle = 0;
      else idle += dt;
      last = aim?.clone() ?? null;
      if (aim && idle < 2.5) goal.copy(aim);
      else goal.set(Math.sin(time * 0.8) * bounds.x * 0.7, 0, Math.sin(time * 1.6) * bounds.z * 0.65);
      goal.x = MathUtils.clamp(goal.x, -bounds.x + 1.6, bounds.x - 1.6);
      goal.z = MathUtils.clamp(goal.z, -bounds.z + 1.3, bounds.z - 1.3);

      const { position } = car.root;
      const dx = goal.x - position.x;
      const dz = goal.z - position.z;
      const distance = Math.hypot(dx, dz);
      const wanted = Math.min(top, distance * 3.2);
      speed = MathUtils.damp(speed, distance < 0.5 ? 0 : wanted, 4, dt);
      const turn = distance < 0.5 ? 0 : MathUtils.euclideanModulo(Math.atan2(-dz, dx) - heading + Math.PI, Math.PI * 2) - Math.PI;
      heading += turn * (1 - Math.exp(-7 * dt));
      velocity.set(Math.cos(heading) * speed, 0, -Math.sin(heading) * speed);
      position.addScaledVector(velocity, dt);
      car.root.rotation.y = heading;
      car.steer = MathUtils.clamp(turn, -0.5, 0.5);
      car.roll += turn * dt * 1.4;
      car.speed = speed;
      car.boost = speed > 6 ? Math.min(1, speed / top) * 0.8 : 0;
    },
  };
}

export function goals(world: World): Act {
  const { shot, puffs, confetti, palette, recap } = world;
  const bounds = { x: 10.5, z: 5.6 };
  const car = world.makeCar("#ff5b3a", "#ffffff");
  const lone = world.makeBall(1.5);
  world.group.add(makePitch(palette.line, { length: 34, width: 19 }));
  const driver = makeDriver(car, bounds);
  let pool: BallPool | null = null;
  let since = 0;

  car.root.position.set(-4.4, 0, 0.4);
  shot.position.set(-3, 4.2, 18);
  shot.target.set(-0.6, 1.5, 0);
  shot.shift = world.narrow ? 0 : 0.17;

  return {
    signal(name) {
      if (name !== "answer" || pool) return;
      const { balls } = ballsFor(recap.goals);
      pool = new BallPool(balls, bounds, 0.46, Math.max(14, balls / 3.4), {
        light: "#ffffff",
        dark: "#0b2417",
      });
      world.group.add(pool.mesh);
      lone.visible = false;
      puffs.burst(lone.position, 40, 20, { size: 0.5, life: 0.6, colors: ["#ffffff", "#ffe04a", palette.line] });
      confetti.throw(lone.position, 180, ["#ffffff", "#ffe04a", "#ff5b3a", "#1f49ff"], { speed: 15 });
      shot.grip = 1.8;
      shot.shift = 0;
      shot.position.set(0, 14, 16.5);
      shot.target.set(0, 1.9, 0);
    },
    tap(ray) {
      if (!pool) {
        car.jump();
        return;
      }
      const { origin, direction } = ray.ray;
      const at = origin.clone().addScaledVector(direction, -origin.y / direction.y);
      pool.shove(at, 4.2, 15);
      puffs.burst(at.setY(0.4), 18, 13, { size: 0.36, life: 0.45, colors: ["#ffffff", "#ffe04a"] });
      world.play("hit", { volume: 0.6, rate: 1.2 });
    },
    update(frame) {
      const { dt, time: now, pulse } = frame;
      if (!pool) {
        lone.position.set(0.5, 1.5 + Math.abs(Math.sin(now * 2.6)) * 1.5, -1);
        lone.rotation.y += dt;
        car.root.rotation.y = -0.35;
        car.pitch += pulse * dt * 0.6;
        car.update(dt, puffs);
        return;
      }
      since += dt;
      driver.drive(frame);
      car.update(dt, puffs);
      pool.update(dt, { position: car.root.position, radius: 1.5, velocity: driver.velocity });
      if (since < 4 && pulse > 0.85) world.play("tick", { volume: 0.25, rate: 0.7 + Math.random() * 0.5 });
    },
  };
}

/** A row of balls jumping to the music, for slides that are about something else. */
export function bounce(world: World): Act {
  const { shot } = world;
  const balls = Array.from({ length: 7 }, (_, i) => {
    const ball = world.makeBall(1.5);
    ball.rotation.set(i, i * 2, 0);
    return ball;
  });
  shot.position.set(0, 4.2, 25);
  shot.target.set(0, 5.4, 0);
  return {
    update({ dt, time: now }) {
      balls.forEach((ball, i) => {
        const t = (now * 1.03 + i * 0.14) % 1;
        const squash = Math.max(0, 1 - Math.min(t, 1 - t) * 14) * 0.16;
        ball.position.set((i - 3) * 4.4, 1.5 * (1 - squash) + 4 * 2.6 * t * (1 - t), -5);
        ball.scale.set(1.5 * (1 + squash * 0.6), 1.5 * (1 - squash), 1.5 * (1 + squash * 0.6));
        ball.rotation.y += dt * 0.6;
      });
    },
  };
}

export function donuts(world: World): Act {
  const { shot, puffs, palette } = world;
  const car = world.makeCar();
  world.group.add(makePitch(palette.line, { length: 60, width: 34 }));
  shot.position.set(0, 7.5, 24);
  shot.target.set(0, 4.6, 0);
  let angle = 0;
  return {
    tap: () => car.jump(),
    signal(name) {
      if (name === "answer") car.jump(11);
    },
    update({ dt, pulse }) {
      angle += dt * 1.15;
      car.root.position.set(Math.cos(angle) * 11, 0, Math.sin(angle) * 5 - 2);
      car.root.rotation.y = -Math.atan2(Math.cos(angle) * 5, -Math.sin(angle) * 11) - 0.25;
      car.steer = 0.4;
      car.speed = 14;
      car.boost = 0.4 + pulse * 0.4;
      car.update(dt, puffs);
    },
  };
}

export function quiet({ shot }: World): Act {
  shot.position.set(0, 3, 20);
  shot.target.set(0, 5, 0);
  return { update: () => undefined };
}
