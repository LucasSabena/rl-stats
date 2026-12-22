import { CylinderGeometry, MathUtils, Mesh, RingGeometry, Vector3, type Object3D } from "three";
import { playStyle } from "../../story";
import { easeOut } from "../../timing";
import type { Car } from "../kit";
import { flat, lay, makeGoal, makePitch, makeStand, makeTrophy, solid } from "../scenery";
import type { Act, World } from "../Stage";

const PARTY = ["#ffffff", "#ffd23f", "#ff5b7a", "#1f49ff", "#22d38a"];

/** A black silhouette on a turntable until the card gets turned. */
export function style(world: World): Act {
  const { shot, puffs, confetti, palette, recap } = world;
  const kind = playStyle(recap);
  world.group.add(makeStand("#5a23d6", palette.pop, 3.6, 0.5));
  const turn = new Mesh(new CylinderGeometry(2.9, 2.9, 0.06, 64), solid("#6a30ea", 0.4));
  turn.position.y = 0.52;
  turn.receiveShadow = true;
  world.group.add(turn);
  const car = world.makeCar();
  car.root.position.y = 0.55;
  car.reveal(0);

  const props: Object3D[] = [];
  if (kind === "wall") {
    const goal = makeGoal("#ffffff", palette.line, { width: 8.4, height: 4.4, depth: 2.4 });
    goal.rotation.y = Math.PI / 2;
    goal.position.set(0, 0, -4);
    world.group.add(goal);
    props.push(goal);
  } else {
    const amount = kind === "playmaker" ? 3 : kind === "striker" ? 1 : 2;
    for (let i = 0; i < amount; i++) props.push(world.makeBall(kind === "striker" ? 1.3 : 0.8));
  }
  for (const prop of props) prop.scale.multiplyScalar(0.001);
  const sizes = props.map((prop) => prop.scale.x * 1000);

  shot.position.set(0, 3.5, 13.5);
  shot.target.set(0, 1.9, 0);
  shot.shift = world.narrow ? 0 : 0.24;
  let shown = 0;
  let open = false;
  let spin = 0.5;
  let angle = 0.6;

  return {
    signal(name) {
      if (name !== "answer" || open) return;
      open = true;
      spin = 9;
      car.jump(9);
      puffs.burst(new Vector3(0, 1.4, 0), 40, 18, { size: 0.5, life: 0.6, colors: ["#ffffff", palette.pop, palette.line] });
      confetti.throw(new Vector3(0, 3, 0), 170, PARTY, { speed: 13 });
    },
    drag(dx) {
      angle += dx * 9;
      spin = dx * 420;
    },
    tap: () => car.jump(),
    update({ dt, time: now, pulse }) {
      shown = MathUtils.damp(shown, open ? 1 : 0, 7, dt);
      car.reveal(shown);
      spin = MathUtils.damp(spin, 0.5, 1.6, dt);
      angle += spin * dt;
      car.root.rotation.y = turn.rotation.y = angle;
      car.boost = open ? pulse * 0.35 : 0;
      car.update(dt, puffs);
      props.forEach((prop, i) => {
        prop.scale.setScalar(Math.max(0.001, sizes[i] * shown));
        if (kind === "wall") return;
        const around = now * 0.9 + (i / props.length) * Math.PI * 2;
        prop.position.set(
          Math.cos(around) * 4,
          2.4 + Math.sin(now * 1.7 + i) * 0.5,
          Math.sin(around) * 4,
        );
        prop.rotation.x += dt;
        prop.rotation.y += dt * 1.4;
      });
    },
  };
}

const TEAM = [
  ["#1f49ff", "#ffffff"],
  ["#ff3f5f", "#ffffff"],
  ["#8a3bff", "#ffe04a"],
] as const;

export function mates(world: World): Act {
  const { shot, puffs, confetti, palette, recap } = world;
  const team = recap.mates.slice(0, 3);
  const places = [
    { x: 0, height: 2.5 },
    { x: -4.4, height: 1.5 },
    { x: 4.4, height: 0.9 },
  ];
  const cars = team.map((_, i) => {
    const { x, height } = places[i];
    const stand = makeStand(i === 0 ? "#ffffff" : "#ffe37d", i === 0 ? TEAM[0][0] : palette.ink, 1.95, height);
    stand.position.x = x;
    const car = world.makeCar(...TEAM[i]);
    car.root.scale.setScalar(0.84);
    world.group.add(stand);
    return { car, stand, x, height, landed: false };
  });
  shot.position.set(-2.5, 5.6, 19.8);
  shot.target.set(0, 3.1, 0);
  shot.shift = world.narrow ? 0 : team.length > 1 ? 0.13 : 0.2;
  const label = new Vector3();

  return {
    tap(ray) {
      for (const { car } of cars) {
        if (ray.intersectObject(car.root, true).length === 0) continue;
        car.jump();
        world.play("pop");
      }
    },
    update({ dt, time: now, pulse }) {
      cars.forEach((entry, i) => {
        const { car, stand, x, height } = entry;
        // Bronze first: the best one lands last.
        const start = 0.5 + (cars.length - 1 - i) * 0.55;
        const rise = easeOut((now - start) / 0.5);
        stand.position.y = (rise - 1) * (height + 0.2);
        const fall = Math.min(1, Math.max(0, (now - start - 0.25) / 0.42));
        car.root.position.set(x, height + (1 - fall ** 2) * 13, 0);
        car.root.rotation.y = 0.45 + Math.sin(now * 0.8 + i) * 0.5 - (1 - fall) * 5;
        car.root.visible = now > start;
        if (fall === 1 && !entry.landed) {
          entry.landed = true;
          car.pitch = -0.12;
          world.play("hit", { volume: 0.7, rate: 1.25 - i * 0.12 });
          puffs.burst(new Vector3(x, height + 0.2, 0), 14, 9, {
            size: 0.3,
            life: 0.45,
            colors: ["#ffffff", palette.line],
          });
          if (i === 0) confetti.throw(new Vector3(0, 6, 0), 160, PARTY, { speed: 11 });
        }
        car.boost = entry.landed ? pulse * 0.25 : 0.8;
        car.update(dt, puffs);
        world.pin(
          `mate-${i}`,
          entry.landed ? label.copy(car.root.position).add(new Vector3(0, 1.75, 0)) : null,
        );
      });
    },
  };
}

/** One goal, told like the game tells them: slow motion included. */
export function match(world: World): Act {
  const { shot, puffs, confetti, palette } = world;
  const goalX = 12;
  const car = world.makeCar();
  const ball = world.makeBall(1.35);
  world.group.add(makePitch(palette.line, { length: 24, width: 26 }));
  const goal = makeGoal("#ffffff", "#ffffff", { width: 10, height: 5, depth: 3.2 });
  goal.position.x = goalX;
  world.group.add(goal);
  const waves = [0, 1].map(() => {
    const wave = new Mesh(new RingGeometry(0.86, 1, 64), flat("#ffffff"));
    wave.rotation.y = -Math.PI / 2;
    wave.visible = false;
    world.group.add(wave);
    return wave;
  });

  const HIT = 1.36;
  const SCORE = 2.05;
  const strike = new Vector3(-0.6, 3.35, 0);
  const net = new Vector3(goalX + 1, 2.6, -1.4);
  let clock = -0.5;
  const done = new Set<string>();
  const once = (key: string, run: () => void) => {
    if (done.has(key)) return;
    done.add(key);
    run();
  };
  const replay = () => {
    clock = -0.5;
    done.clear();
    ball.visible = true;
    for (const wave of waves) wave.visible = false;
  };
  shot.shift = world.narrow ? 0 : 0.17;

  return {
    tap: () => clock > SCORE + 1 && replay(),
    update({ dt }) {
      const slow = clock > HIT - 0.12 && clock < HIT + 0.14;
      const step = dt * (slow ? 0.2 : 1);
      clock += step;
      if (clock > SCORE + 6) replay();

      const run = MathUtils.clamp(clock / HIT, 0, 1);
      const after = Math.max(0, clock - HIT);
      const x = MathUtils.lerp(-15, strike.x - 2.1, run) + (1 - Math.exp(-after * 1.6)) * 5.4;
      car.root.position.set(x, 0, MathUtils.lerp(2.4, 0, easeOut(run)) + after * 0.25);
      car.root.rotation.y = MathUtils.lerp(0.14, 0, run) - Math.min(after, 2) * 0.32;
      car.speed = after > 1.8 ? 0 : 24;
      car.boost = clock < HIT ? 1 : 0;
      if (clock > HIT - 0.42) once("jump", () => car.jump(10.5));
      if (clock > HIT - 0.16) once("flip", () => car.jump());
      car.update(step, puffs);

      if (clock < HIT) {
        const drop = 1 - MathUtils.clamp(clock / HIT, 0, 1);
        ball.position.set(strike.x + drop * 2.4, strike.y + drop * 4 - (1 - drop) * drop * 3, drop * -2);
        ball.rotation.z += step * 2;
      } else if (clock < SCORE) {
        once("hit", () => {
          world.play("hit");
          puffs.burst(strike.clone().setX(strike.x - 1), 34, 17, {
            size: 0.42,
            life: 0.5,
            colors: ["#ffffff", "#ffe04a", palette.pop],
          });
        });
        const t = (clock - HIT) / (SCORE - HIT);
        ball.position.lerpVectors(strike, net, t);
        ball.position.y += Math.sin(t * Math.PI) * 1.1;
        ball.rotation.z -= step * 16;
        puffs.emit(ball.position, new Vector3(-3, 0, 0), {
          size: 0.42,
          life: 0.4,
          colors: ["#ffffff", palette.pop, palette.line],
        });
      } else {
        once("goal", () => {
          ball.visible = false;
          world.play("goal");
          for (const wave of waves) wave.position.copy(net);
          puffs.burst(net, 90, 34, {
            size: 1,
            life: 0.95,
            colors: ["#ffffff", "#ffe04a", palette.pop, "#0b1a8a"],
          });
          confetti.throw(net.clone().setX(goalX - 2), 260, PARTY, { speed: 19 });
        });
        waves.forEach((wave, i) => {
          const t = (clock - SCORE - i * 0.12) / 0.7;
          wave.visible = t > 0 && t < 1;
          wave.scale.setScalar(1 + easeOut(t) * (15 - i * 5));
        });
      }

      const focus = MathUtils.clamp((clock - 0.6) / 1.4, 0, 1);
      shot.grip = slow ? 5 : 3;
      if (slow) {
        shot.position.set(-6.5, 1.5, 10);
        shot.target.set(strike.x - 0.4, 3, 0);
        shot.fov = 30;
      } else {
        shot.position.set(MathUtils.lerp(-9, -3.5, focus), 3.8, 19.5);
        shot.target.set(MathUtils.lerp(-4, 4.4, focus), 2.9, 0);
        shot.fov = 36;
      }
    },
  };
}

export function final(world: World): Act {
  const { shot, puffs, confetti, palette } = world;
  world.group.add(makeStand("#ffffff", palette.pop, 3.9, 0.7));
  world.group.add(lay(new RingGeometry(4.9, 5.12, 90), flat(palette.line)));
  const car: Car = world.makeCar();
  car.root.position.set(-0.7, 0.7, -0.6);
  const trophy = makeTrophy();
  trophy.position.set(2.3, 0.7, 1.7);
  world.group.add(trophy);
  shot.position.set(1.5, 4.8, 17.5);
  shot.target.set(0, 2.1, 0);
  shot.shift = world.narrow ? 0 : 0.2;
  let next = 0.4;
  let side = 1;
  let angle = 0.5;
  let spin = 0;

  return {
    tap() {
      car.jump(10);
      world.play("pop");
      confetti.throw(new Vector3(0, 4, 0), 60, PARTY, { speed: 12 });
    },
    drag(dx) {
      angle += dx * 9;
      spin = dx * 420;
    },
    update({ dt, time: now, pulse }) {
      spin = MathUtils.damp(spin, 0, 2, dt);
      angle += (spin + 0.22) * dt;
      car.root.rotation.y = angle;
      car.boost = 0.15 + pulse * 0.45;
      car.update(dt, puffs);
      trophy.rotation.y = -now * 0.9;
      trophy.scale.setScalar(1.1 + pulse * 0.05);
      if (now > next) {
        next = now + 1.94;
        side = -side;
        confetti.throw(new Vector3(side * 4.6, 0.3, -1.5), 60, PARTY, { speed: 15, spread: 0.32, up: 1.6 });
      }
    },
  };
}
