import './ui/styles.css';
import * as THREE from 'three';
import { Engine } from './core/Engine';
import { patchMaterial } from './render/Globals';

const canvas = document.getElementById('game') as HTMLCanvasElement;
const engine = new Engine(canvas);
engine.init();

// temporary test scene
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(2000, 2000).rotateX(-Math.PI / 2),
  patchMaterial(new THREE.MeshStandardMaterial({ color: 0x555555, roughness: 0.9 }), { wet: 'ground' }),
);
ground.receiveShadow = true;
engine.add(ground);
for (let i = 0; i < 40; i++) {
  const h = 10 + Math.random() * 80;
  const b = new THREE.Mesh(
    new THREE.BoxGeometry(20, h, 20).translate(0, h / 2, 0),
    new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(Math.random(), 0.3, 0.7), roughness: 0.6 }),
  );
  b.position.set((Math.random() - 0.5) * 600, 0, (Math.random() - 0.5) * 600);
  b.castShadow = b.receiveShadow = true;
  engine.add(b);
}
engine.camera.position.set(40, 8, 60);
engine.camera.lookAt(0, 10, 0);
const params = new URLSearchParams(location.search);
if (params.has('t')) engine.env.time = parseFloat(params.get('t')!);
if (params.has('w')) engine.env.setWeather(params.get('w') as any);
engine.env.update(0, true);
document.getElementById('loading')!.style.display = 'none';
engine.start();
(window as any).engine = engine;
