import './ui/styles.css';
import { Engine } from './core/Engine';
import { World } from './world/World';
import { FlyCam } from './dev/FlyCam';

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
  await world.build(progress);

  const fly = new FlyCam(engine.camera, canvas);
  const cam = (params.get('cam') ?? '112,1.7,40,-10,2').split(',').map(Number);
  fly.set(cam[0], cam[1], cam[2], cam[3], cam[4]);
  engine.onUpdate((dt) => {
    fly.update(dt);
    world.update(dt);
  });

  await progress(1, 'Ready');
  engine.env.update(0, true);
  document.getElementById('loading')!.style.display = 'none';
  engine.start();
  (window as any).engine = engine;
  (window as any).world = world;
}

boot().catch((e) => {
  console.error(e);
  text.textContent = 'Error: ' + (e?.message ?? e);
});
