import * as THREE from 'three';

/** Developer free camera (WASD + drag). Also used for scripted screenshots via ?cam=x,y,z,yaw,pitch */
export class FlyCam {
  yaw = 0;
  pitch = 0;
  speed = 30;
  private keys = new Set<string>();
  private dragging = false;
  private lx = 0;
  private ly = 0;

  constructor(private camera: THREE.PerspectiveCamera, el: HTMLElement) {
    window.addEventListener('keydown', (e) => this.keys.add(e.code));
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    el.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.lx = e.clientX;
      this.ly = e.clientY;
    });
    window.addEventListener('pointerup', () => (this.dragging = false));
    window.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.yaw -= (e.clientX - this.lx) * 0.004;
      this.pitch = THREE.MathUtils.clamp(this.pitch - (e.clientY - this.ly) * 0.004, -1.5, 1.5);
      this.lx = e.clientX;
      this.ly = e.clientY;
    });
  }

  set(x: number, y: number, z: number, yawDeg: number, pitchDeg: number) {
    this.camera.position.set(x, y, z);
    this.yaw = THREE.MathUtils.degToRad(yawDeg);
    this.pitch = THREE.MathUtils.degToRad(pitchDeg);
    this.apply();
  }

  apply() {
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
  }

  update(dt: number) {
    const f = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const r = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const v = new THREE.Vector3();
    if (this.keys.has('KeyW')) v.add(f);
    if (this.keys.has('KeyS')) v.sub(f);
    if (this.keys.has('KeyD')) v.add(r);
    if (this.keys.has('KeyA')) v.sub(r);
    if (this.keys.has('KeyE')) v.y += 1;
    if (this.keys.has('KeyQ')) v.y -= 1;
    const s = this.speed * (this.keys.has('ShiftLeft') ? 4 : 1);
    this.camera.position.addScaledVector(v, s * dt);
    this.apply();
  }
}
