import './ui/styles.css';
import { Engine } from './core/Engine';
import { World } from './world/World';
import { FlyCam } from './dev/FlyCam';
import { Game } from './game/Game';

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
    engine.onUpdate((dt) => {
      game.update(dt);
      world.update(dt);
    });
    (window as any).game = game;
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
