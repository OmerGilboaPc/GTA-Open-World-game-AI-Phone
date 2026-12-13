import './ui/styles.css';
import { Engine } from './core/Engine';
import { World } from './world/World';
import { FlyCam } from './dev/FlyCam';
import { Game } from './game/Game';
import { GameAudio } from './game/Audio';
import { Hud } from './ui/Hud';
import { shoreX } from './world/CityPlan';

const canvas = document.getElementById('game') as HTMLCanvasElement;
const fill = document.getElementById('loading-fill') as HTMLElement;
const text = document.getElementById('loading-text') as HTMLElement;
const params = new URLSearchParams(location.search);

async function progress(p: number, msg: string) {
  fill.style.width = `${Math.round(p * 100)}%`;
  text.textContent = msg;
  await new Promise((r) => requestAnimationFrame(() => r(null)));
}

async function boot() {
  const engine = new Engine(canvas);
  engine.init();
  if (params.has('t')) engine.env.time = parseFloat(params.get('t')!);
  if (params.has('w')) engine.env.setWeather(params.get('w') as any);
  if (params.has('ts')) engine.env.timeScale = parseFloat(params.get('ts')!);

  const world = new World(engine);
  await world.build(async (p, m) => progress(p * 0.85, m));
  (window as any).engine = engine;
  (window as any).world = world;

  if (params.has('cam')) {
    // developer fly camera
    const fly = new FlyCam(engine.camera, canvas);
    const cam = params.get('cam')!.split(',').map(Number);
    fly.set(cam[0], cam[1], cam[2], cam[3], cam[4]);
    engine.onUpdate((dt) => {
      fly.update(dt);
      world.update(dt);
    });
  } else {
    const game = new Game(engine, world);
    await game.load((f) => progress(0.85 + f * 0.13, 'Meeting the locals'));
    game.start();
    const hud = new Hud(engine, game, world.plan);
    const audio = new GameAudio();
    audio.setVolume(parseFloat(localStorage.getItem('sb.vol') ?? '0.8'));
    hud.onVolume = (v) => audio.setVolume(v);
    const cam = engine.camera.position;
    game.onHorn = (v) => audio.horn(Math.hypot(v.x - cam.x, v.z - cam.z));
    game.onImpact = (speed) => audio.impact(speed / 3);
    game.onPedHit = (_v, speed) => audio.impact(speed / 6);
    game.onMessage = (t, k) => hud.bigMessage(t, k);
    game.onEnterVehicle = () => audio.start();
    engine.env.onLightning = (d) => audio.thunder(d);
    engine.onUpdate((dt) => {
      hud.update(dt);
      game.update(dt);
      world.update(dt);
      const v = game.vehicle;
      let siren = Infinity;
      for (const u of game.police.units) if (u.v.siren) siren = Math.min(siren, Math.hypot(u.v.x - cam.x, u.v.z - cam.z));
      audio.update(dt, {
        driving: !!v,
        speed: v ? v.speed : 0,
        throttle: v ? v.ctrl.throttle : 0,
        slip: v ? v.slip : 0,
        sirenDist: siren,
        shoreDist: Math.abs(cam.x - shoreX(cam.z)),
        rain: engine.env.rain,
        night: engine.env.night,
        paused: game.paused,
      });
    });
    (window as any).game = game;
    (window as any).hud = hud;
    // the first frames render behind the title screen (warms up shaders)
    await progress(1, 'Ready');
    engine.env.update(0, true);
    engine.start();
    const loading = document.getElementById('loading')!;
    const startBtn = document.getElementById('start-btn')!;
    const begin = () => {
      audio.start();
      const de = document.documentElement as any;
      if (matchMedia('(pointer: coarse)').matches) {
        try {
          const p = de.requestFullscreen?.({ navigationUI: 'hide' }) ?? de.webkitRequestFullscreen?.();
          Promise.resolve(p)
            .then(() => (screen.orientation as any)?.lock?.('landscape'))
            .catch(() => {});
        } catch {
          /* not supported (iPhone Safari) */
        }
      }
      loading.classList.add('hidden');
      setTimeout(() => (loading.style.display = 'none'), 800);
      game.paused = false;
    };
    if (params.has('autostart')) {
      loading.style.display = 'none';
    } else {
      game.paused = true;
      text.textContent = 'Ready';
      startBtn.hidden = false;
      startBtn.addEventListener('click', begin, { once: true });
    }
    return;
  }

  await progress(1, 'Ready');
  engine.env.update(0, true);
  document.getElementById('loading')!.style.display = 'none';
  engine.start();
}

boot().catch((e) => {
  console.error(e);
  text.textContent = 'Error: ' + (e?.message ?? e);
});
