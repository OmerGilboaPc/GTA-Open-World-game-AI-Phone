import type { Engine } from '../core/Engine';
import { TIERS, type QualityTier } from '../core/Quality';
import type { WeatherKind } from '../env/Environment';
import type { Game } from '../game/Game';
import type { ButtonName } from '../game/Input';
import { BEACH_X0, GRID_X1, LAND, shoreX, type CityPlan } from '../world/CityPlan';

// Mobile-first HUD: touch controls (contextual per on-foot / driving),
// joystick overlay, rotating minimap, wanted stars, clock, speedometer,
// toasts, and a phone menu (map, time, weather, graphics, photo mode).

const MAP = { x0: -520, x1: 440, z0: -680, z1: 580, s: 0.75 };

const ICONS: Record<string, string> = {
  jump: '<svg viewBox="0 0 24 24"><path d="M12 4l-6 7h4v7h4v-7h4z"/></svg>',
  sprint: '<svg viewBox="0 0 24 24"><path d="M13.5 5.5a2 2 0 1 0 0-.1zM9.8 8.9L7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3A7.3 7.3 0 0 0 19 13v-2c-1.9 0-3.5-1-4.3-2.4l-1-1.6c-.4-.6-1-1-1.7-1-.3 0-.5.1-.8.1L6 8.3V13h2V9.6z"/></svg>',
  action: '<svg viewBox="0 0 24 24"><path d="M5 11l1.5-4.5A2 2 0 0 1 8.4 5h7.2a2 2 0 0 1 1.9 1.5L19 11v7a1 1 0 0 1-1 1h-1a1 1 0 0 1-1-1v-1H8v1a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1zm2.5 3a1.5 1.5 0 1 0 0-.1zm9 0a1.5 1.5 0 1 0 0-.1zM7 10h10l-1-3H8z"/></svg>',
  exit: '<svg viewBox="0 0 24 24"><path d="M10 17l1.4-1.4-2.6-2.6H19v-2H8.8l2.6-2.6L10 7l-5 5zM4 5h7V3H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7v-2H4z"/></svg>',
  horn: '<svg viewBox="0 0 24 24"><path d="M3 9v6h4l5 5V4L7 9zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/></svg>',
  phone: '<svg viewBox="0 0 24 24"><path d="M16 1H8a2.5 2.5 0 0 0-2.5 2.5v17A2.5 2.5 0 0 0 8 23h8a2.5 2.5 0 0 0 2.5-2.5v-17A2.5 2.5 0 0 0 16 1zm-4 21a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm4.5-4h-9V4h9z"/></svg>',
  camera: '<svg viewBox="0 0 24 24"><path d="M12 8.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4zM9 2L7.2 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-3.2L15 2z"/></svg>',
};

export class Hud {
  readonly root: HTMLElement;
  private el: Record<string, HTMLElement> = {};
  private map: HTMLCanvasElement;
  private mini: HTMLCanvasElement;
  private miniCtx: CanvasRenderingContext2D;
  private mapTimer = 0;
  private area = '';
  private areaTimer = 0;
  private toastTimer = 0;
  private photo = false;
  phoneOpen = false;
  private lastLevel = 0;
  private fpsAcc = 0;

  constructor(
    private engine: Engine,
    private game: Game,
    private plan: CityPlan,
  ) {
    this.root = document.getElementById('ui')!;
    this.root.innerHTML = `
      <div class="hud" id="hud">
        <div class="hud-tl">
          <div class="minimap-wrap"><canvas class="minimap"></canvas><div class="mm-north">N</div></div>
        </div>
        <div class="hud-tr">
          <div class="stars"><i></i><i></i><i></i><i></i><i></i></div>
          <div class="clock-row"><span class="weather"></span><span class="clock">--:--</span></div>
          <div class="fps"></div>
        </div>
        <button class="btn phone-btn" data-btn="phone">${ICONS.phone}</button>
        <div class="area-toast"></div>
        <div class="toast"></div>
        <div class="big-msg"></div>
        <div class="stick"><div class="stick-base"></div><div class="stick-knob"></div></div>
        <div class="stick-hint">MOVE</div>
        <div class="controls foot">
          <button class="btn b-sprint" data-btn="sprint">${ICONS.sprint}</button>
          <button class="btn b-jump" data-btn="jump">${ICONS.jump}</button>
          <button class="btn b-action" data-btn="action">${ICONS.action}<span>ENTER</span></button>
        </div>
        <div class="controls car">
          <button class="btn b-exit" data-btn="action">${ICONS.exit}</button>
          <button class="btn b-horn" data-btn="horn">${ICONS.horn}</button>
          <button class="btn b-hand" data-btn="handbrake"><span>HAND<br>BRAKE</span></button>
          <button class="btn b-brake" data-btn="brake"><span>BRAKE</span></button>
          <button class="btn b-gas" data-btn="gas"><span>GAS</span></button>
          <div class="speedo"><b class="spd">0</b><small>KM/H</small></div>
        </div>
        <div class="prompt">Press <b>F</b> to enter</div>
        <div class="key-hints">WASD move/steer · Mouse look · Shift sprint · Space jump/handbrake · F enter/exit · H horn · P phone</div>
      </div>
      <div class="fade"></div>
      <div class="phone hidden">
        <div class="phone-body">
          <div class="phone-status"><span class="ph-clock"></span><span>Solana Bay</span><span class="ph-close">✕</span></div>
          <div class="phone-screen">
            <div class="apps">
              <button data-app="map"><i style="background:linear-gradient(135deg,#2ee6d6,#2a7bd6)">🗺</i>Map</button>
              <button data-app="time"><i style="background:linear-gradient(135deg,#ffb36b,#ff4f9a)">☀</i>Time</button>
              <button data-app="weather"><i style="background:linear-gradient(135deg,#8fb7d9,#47607a)">☁</i>Weather</button>
              <button data-app="gfx"><i style="background:linear-gradient(135deg,#a06bff,#5b2fd1)">◈</i>Graphics</button>
              <button data-app="photo"><i style="background:linear-gradient(135deg,#ffd66b,#ff8a4c)">${ICONS.camera}</i>Photo</button>
              <button data-app="controls"><i style="background:linear-gradient(135deg,#5ee08a,#1f9b5a)">✥</i>Controls</button>
              <button data-app="about"><i style="background:linear-gradient(135deg,#ff6b8a,#b3366e)">ℹ</i>About</button>
            </div>
            <div class="app app-map"><canvas class="bigmap"></canvas></div>
            <div class="app app-time">
              <h3>Time of day</h3><div class="big-time"></div>
              <input type="range" min="0" max="24" step="0.05" class="time-slider">
              <div class="row"><button data-ts="0">Freeze</button><button data-ts="1">Normal</button><button data-ts="8">Fast</button></div>
            </div>
            <div class="app app-weather"><h3>Weather</h3><div class="col">
              <button data-w="clear">☀ Clear</button><button data-w="cloudy">⛅ Cloudy</button><button data-w="overcast">☁ Overcast</button><button data-w="rain">🌧 Rain</button><button data-w="storm">⛈ Storm</button></div></div>
            <div class="app app-gfx"><h3>Graphics</h3><div class="col">
              <button data-q="auto">Auto</button>${TIERS.map((t) => `<button data-q="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>
              <label class="chk"><input type="checkbox" class="show-fps"> Show FPS</label><div class="gfx-info"></div></div>
            <div class="app app-controls"><h3>Controls</h3>
              <label>Look sensitivity <input type="range" min="0.4" max="2.2" step="0.05" class="sens"></label>
              <label>Volume <input type="range" min="0" max="1" step="0.05" class="vol"></label>
              <p>Left side: drag to walk or steer. Right side: drag to look around. Driving: GAS / BRAKE (hold to reverse), HAND BRAKE to slide, ✕ door button to get out.</p></div>
            <div class="app app-about"><h3>Solana Bay</h3>
              <p>An open-world sandbox in a fictional Miami-inspired beach town. City, textures, sky, water, cars and audio are generated procedurally in your browser.</p>
              <p>Characters: Mixamo-rigged models and animations from the three.js examples (see CREDITS.md).</p></div>
          </div>
          <div class="phone-home"></div>
        </div>
      </div>`;
    const q = (s: string) => this.root.querySelector(s) as HTMLElement;
    for (const k of ['hud', 'stars', 'clock', 'weather', 'fps', 'area-toast', 'toast', 'big-msg', 'stick', 'stick-hint', 'foot', 'car', 'b-action', 'spd', 'fade', 'phone', 'ph-clock', 'big-time', 'gfx-info', 'key-hints'])
      this.el[k] = q('.' + k)!;
    this.mini = q('.minimap') as HTMLCanvasElement;
    this.mini.width = this.mini.height = 256;
    this.miniCtx = this.mini.getContext('2d')!;
    this.map = this.renderMap();

    // touch buttons
    this.root.querySelectorAll<HTMLElement>('[data-btn]').forEach((b) => {
      const name = b.dataset.btn as ButtonName;
      const down = (e: PointerEvent) => {
        e.preventDefault();
        e.stopPropagation();
        b.setPointerCapture?.(e.pointerId);
        b.classList.add('down');
        if (name === 'phone') {
          this.togglePhone();
          return;
        }
        game.input.press(name);
      };
      const up = (e: PointerEvent) => {
        e.preventDefault();
        b.classList.remove('down');
        if (name !== 'phone') game.input.release(name);
      };
      b.addEventListener('pointerdown', down);
      b.addEventListener('pointerup', up);
      b.addEventListener('pointercancel', up);
      b.addEventListener('lostpointercapture', up);
      b.addEventListener('contextmenu', (e) => e.preventDefault());
    });
    this.setupPhone();
    if (!matchMedia('(pointer: coarse)').matches) this.root.classList.add('desktop');
    if (localStorage.getItem('sb.fps') === '1') this.root.classList.add('show-fps');
  }

  // ------------------------------------------------------------------
  private renderMap(): HTMLCanvasElement {
    const c = document.createElement('canvas');
    const W = Math.ceil((MAP.x1 - MAP.x0) * MAP.s),
      H = Math.ceil((MAP.z1 - MAP.z0) * MAP.s);
    c.width = W;
    c.height = H;
    const g = c.getContext('2d')!;
    const X = (x: number) => (x - MAP.x0) * MAP.s,
      Z = (z: number) => (z - MAP.z0) * MAP.s;
    // sea
    const sea = g.createLinearGradient(0, 0, W, 0);
    sea.addColorStop(0, '#1a4f6e');
    sea.addColorStop(1, '#13405e');
    g.fillStyle = sea;
    g.fillRect(0, 0, W, H);
    // beach
    g.fillStyle = '#d9c79c';
    g.beginPath();
    g.moveTo(X(BEACH_X0 - 4), Z(LAND.z0 - 10));
    for (let z = LAND.z0 - 10; z <= LAND.z1 + 10; z += 10) g.lineTo(X(shoreX(z)), Z(z));
    g.lineTo(X(BEACH_X0 - 4), Z(LAND.z1 + 10));
    g.fill();
    // island
    g.fillStyle = '#3b4148';
    g.fillRect(X(LAND.x0), Z(LAND.z0), (BEACH_X0 - LAND.x0) * MAP.s, (LAND.z1 - LAND.z0) * MAP.s);
    // park strip
    g.fillStyle = '#4f7a46';
    g.fillRect(X(GRID_X1 + 7), Z(LAND.z0), (BEACH_X0 - GRID_X1 - 7) * MAP.s, (LAND.z1 - LAND.z0) * MAP.s);
    const zoneCol: Record<string, string> = {
      deco: '#e9b9c4',
      towers: '#b7c3d1',
      commercial: '#d8c6a8',
      residential: '#c9b8a6',
      park: '#5f9a52',
      houses: '#a9b88f',
      waterfront: '#9fb58a',
      plaza: '#d6cbb5',
      south: '#a9b88f',
      collins: '#b7c3d1',
    };
    for (const b of this.plan.blocks) {
      g.fillStyle = zoneCol[b.zone] ?? '#999';
      const r = 4 * MAP.s;
      const x = X(b.x0),
        y = Z(b.z0),
        w = (b.x1 - b.x0) * MAP.s,
        h = (b.z1 - b.z0) * MAP.s;
      g.beginPath();
      g.roundRect?.(x, y, w, h, r);
      if (!g.roundRect) g.rect(x, y, w, h);
      g.fill();
    }
    // roads (lighter for avenues)
    for (const r of this.plan.roads) {
      g.fillStyle = r.lanes > 1 ? '#f3f3f0' : '#e2e2de';
      if (r.dir === 'ns') g.fillRect(X(r.c - r.width / 2), Z(r.from), r.width * MAP.s, (r.to - r.from) * MAP.s);
      else g.fillRect(X(r.from), Z(r.c - r.width / 2), (r.to - r.from) * MAP.s, r.width * MAP.s);
    }
    // labels
    g.fillStyle = 'rgba(30,34,40,0.75)';
    g.font = `bold ${Math.round(11)}px system-ui, sans-serif`;
    g.textAlign = 'center';
    for (const r of this.plan.roads) {
      if (r.dir === 'ns') {
        g.save();
        g.translate(X(r.c) + 3, Z(-250));
        g.rotate(-Math.PI / 2);
        g.fillText(r.name.toUpperCase(), 0, 0);
        g.restore();
      }
    }
    return c;
  }

  private drawMinimap() {
    const g = this.miniCtx;
    const S = this.mini.width;
    const zoom = this.game.vehicle ? 1.6 : 2.4;
    g.clearRect(0, 0, S, S);
    g.save();
    g.beginPath();
    g.arc(S / 2, S / 2, S / 2 - 2, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = '#13405e';
    g.fillRect(0, 0, S, S);
    const p = this.game.vehicle ? { x: this.game.vehicle.x, z: this.game.vehicle.z } : { x: this.game.player.pos.x, z: this.game.player.pos.z };
    const yaw = this.game.cam.yaw;
    g.translate(S / 2, S / 2);
    g.scale(zoom, zoom);
    g.rotate(yaw);
    const px = (p.x - MAP.x0) * MAP.s,
      pz = (p.z - MAP.z0) * MAP.s;
    g.drawImage(this.map, -px, -pz);
    // police search area & units
    const pol = this.game.police;
    if (pol.level > 0) {
      if (pol.searching) {
        g.fillStyle = 'rgba(255,40,60,0.16)';
        g.beginPath();
        g.arc((pol.lastX - MAP.x0) * MAP.s - px, (pol.lastZ - MAP.z0) * MAP.s - pz, (45 + pol.level * 25) * MAP.s, 0, Math.PI * 2);
        g.fill();
      }
      const blink = (performance.now() / 250) % 2 < 1;
      for (const u of pol.units) {
        g.fillStyle = blink ? '#ff3344' : '#3a7bff';
        g.beginPath();
        g.arc((u.v.x - MAP.x0) * MAP.s - px, (u.v.z - MAP.z0) * MAP.s - pz, 3.2 / zoom * 2, 0, Math.PI * 2);
        g.fill();
      }
    }
    // player arrow (pointing along its heading)
    const h = this.game.vehicle ? this.game.vehicle.heading : this.game.player.yaw;
    g.rotate(Math.atan2(Math.cos(h), Math.sin(h)));
    g.fillStyle = '#ffffff';
    g.strokeStyle = '#ff4f9a';
    g.lineWidth = 1.2 / zoom * 2;
    const a = 7 / zoom * 1.6;
    g.beginPath();
    g.moveTo(a * 1.3, 0);
    g.lineTo(-a, a * 0.85);
    g.lineTo(-a * 0.45, 0);
    g.lineTo(-a, -a * 0.85);
    g.closePath();
    g.fill();
    g.stroke();
    g.restore();
    // north marker position
    // north (-Z) after the map rotation sits at (sin yaw, -cos yaw)
    const nEl = this.root.querySelector('.mm-north') as HTMLElement;
    const r = 50;
    nEl.style.transform = `translate(${Math.sin(yaw) * r}px, ${-Math.cos(yaw) * r}px)`;
  }

  private mapPan = { x: 0, y: 0 };
  private drawBigMap(recenter = false) {
    const c = this.root.querySelector('.bigmap') as HTMLCanvasElement;
    const box = c.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(box.width * dpr)),
      h = Math.max(1, Math.round(box.height * dpr));
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const g = c.getContext('2d')!;
    const mw = this.map.width,
      mh = this.map.height;
    // fill the screen's width (landscape phone), pan to see the rest
    const k = Math.max(Math.min(w / mw, h / mh), w / mw);
    const p = this.game.vehicle ? { x: this.game.vehicle.x, z: this.game.vehicle.z } : { x: this.game.player.pos.x, z: this.game.player.pos.z };
    const px = (p.x - MAP.x0) * MAP.s * k,
      py = (p.z - MAP.z0) * MAP.s * k;
    if (recenter) {
      this.mapPan.x = w / 2 - px;
      this.mapPan.y = h / 2 - py;
    }
    const clampPan = (v: number, view: number, size: number) => (size <= view ? (view - size) / 2 : Math.min(0, Math.max(view - size, v)));
    this.mapPan.x = clampPan(this.mapPan.x, w, mw * k);
    this.mapPan.y = clampPan(this.mapPan.y, h, mh * k);
    const ox = this.mapPan.x,
      oy = this.mapPan.y;
    g.fillStyle = '#13405e';
    g.fillRect(0, 0, w, h);
    g.drawImage(this.map, ox, oy, mw * k, mh * k);
    // police units and search area
    const pol = this.game.police;
    if (pol.level > 0) {
      for (const u of pol.units) {
        g.fillStyle = (performance.now() / 250) % 2 < 1 ? '#3a7bff' : '#ff3a4a';
        g.beginPath();
        g.arc(ox + (u.v.x - MAP.x0) * MAP.s * k, oy + (u.v.z - MAP.z0) * MAP.s * k, 4 * dpr, 0, Math.PI * 2);
        g.fill();
      }
    }
    g.fillStyle = '#ff4f9a';
    g.strokeStyle = '#fff';
    g.lineWidth = 2 * dpr;
    g.beginPath();
    g.arc(ox + px, oy + py, 6 * dpr, 0, Math.PI * 2);
    g.fill();
    g.stroke();
  }

  // ------------------------------------------------------------------
  private setupPhone() {
    const ph = this.el['phone'];
    const show = (app: string | null) => {
      ph.querySelectorAll('.app').forEach((a) => a.classList.remove('open'));
      ph.querySelector('.apps')!.classList.toggle('hidden', !!app);
      if (app) ph.querySelector('.app-' + app)?.classList.add('open');
      if (app === 'map') requestAnimationFrame(() => this.drawBigMap(true));
      this.refreshPhone();
    };
    ph.querySelectorAll<HTMLElement>('[data-app]').forEach((b) =>
      b.addEventListener('click', () => {
        const app = b.dataset.app!;
        if (app === 'photo') {
          this.togglePhone(false);
          this.setPhoto(true);
          return;
        }
        show(app);
      }),
    );
    ph.querySelector('.ph-close')!.addEventListener('click', () => this.togglePhone(false));
    ph.querySelector('.phone-home')!.addEventListener('click', () => show(null));
    ph.addEventListener('pointerdown', (e) => e.stopPropagation());
    // drag the big map
    const bm = ph.querySelector('.bigmap') as HTMLCanvasElement;
    let drag: { id: number; x: number; y: number } | null = null;
    bm.addEventListener('pointerdown', (e) => {
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      bm.setPointerCapture(e.pointerId);
    });
    bm.addEventListener('pointermove', (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.mapPan.x += (e.clientX - drag.x) * dpr;
      this.mapPan.y += (e.clientY - drag.y) * dpr;
      drag.x = e.clientX;
      drag.y = e.clientY;
      this.drawBigMap();
    });
    const endDrag = () => (drag = null);
    bm.addEventListener('pointerup', endDrag);
    bm.addEventListener('pointercancel', endDrag);
    const slider = ph.querySelector('.time-slider') as HTMLInputElement;
    slider.addEventListener('input', () => {
      this.engine.env.time = parseFloat(slider.value);
      this.engine.env.update(0, false);
      this.refreshPhone();
    });
    ph.querySelectorAll<HTMLElement>('[data-ts]').forEach((b) =>
      b.addEventListener('click', () => {
        this.engine.env.timeScale = parseFloat(b.dataset.ts!);
        this.refreshPhone();
      }),
    );
    ph.querySelectorAll<HTMLElement>('[data-w]').forEach((b) =>
      b.addEventListener('click', () => {
        this.engine.env.setWeather(b.dataset.w as WeatherKind);
        this.refreshPhone();
      }),
    );
    ph.querySelectorAll<HTMLElement>('[data-q]').forEach((b) =>
      b.addEventListener('click', () => {
        const q = b.dataset.q!;
        if (q === 'auto') this.engine.setAuto();
        else this.engine.setTier(q as QualityTier, true);
        this.refreshPhone();
      }),
    );
    const fps = ph.querySelector('.show-fps') as HTMLInputElement;
    fps.checked = localStorage.getItem('sb.fps') === '1';
    fps.addEventListener('change', () => {
      localStorage.setItem('sb.fps', fps.checked ? '1' : '0');
      this.root.classList.toggle('show-fps', fps.checked);
    });
    const sens = ph.querySelector('.sens') as HTMLInputElement;
    const s0 = parseFloat(localStorage.getItem('sb.sens') ?? '1');
    sens.value = String(s0);
    this.game.cam.sensitivity = 0.0042 * s0;
    sens.addEventListener('input', () => {
      this.game.cam.sensitivity = 0.0042 * parseFloat(sens.value);
      localStorage.setItem('sb.sens', sens.value);
    });
    const vol = ph.querySelector('.vol') as HTMLInputElement;
    vol.value = localStorage.getItem('sb.vol') ?? '0.8';
    vol.addEventListener('input', () => {
      localStorage.setItem('sb.vol', vol.value);
      this.onVolume?.(parseFloat(vol.value));
    });
    // leave photo mode with a tap
    this.el['fade'].addEventListener('pointerdown', () => {
      if (this.photo) this.setPhoto(false);
    });
  }
  onVolume?: (v: number) => void;

  private refreshPhone() {
    const env = this.engine.env;
    const ph = this.el['phone'];
    (ph.querySelector('.time-slider') as HTMLInputElement).value = String(env.time);
    this.el['big-time'].textContent = fmtTime(env.time);
    ph.querySelectorAll<HTMLElement>('[data-ts]').forEach((b) => b.classList.toggle('on', parseFloat(b.dataset.ts!) === env.timeScale));
    ph.querySelectorAll<HTMLElement>('[data-w]').forEach((b) => b.classList.toggle('on', b.dataset.w === env.weather));
    ph.querySelectorAll<HTMLElement>('[data-q]').forEach((b) =>
      b.classList.toggle('on', b.dataset.q === 'auto' ? this.engine.autoQuality : !this.engine.autoQuality && b.dataset.q === this.engine.quality.tier),
    );
    this.el['gfx-info'].textContent = `Current: ${this.engine.quality.tier} · ${Math.round(this.engine.fps)} fps · render scale ${this.engine.renderScale.toFixed(2)}`;
  }

  togglePhone(open = !this.phoneOpen) {
    this.phoneOpen = open;
    this.el['phone'].classList.toggle('hidden', !open);
    this.game.paused = open;
    if (open) {
      this.el['phone'].querySelector('.apps')!.classList.remove('hidden');
      this.el['phone'].querySelectorAll('.app').forEach((a) => a.classList.remove('open'));
      this.refreshPhone();
      if (document.pointerLockElement) document.exitPointerLock();
    }
  }

  setPhoto(on: boolean) {
    this.photo = on;
    this.el['hud'].classList.toggle('hidden', on);
    this.el['fade'].classList.toggle('photo', on);
  }

  // ------------------------------------------------------------------
  toast(text: string, secs = 2.5) {
    this.el['toast'].textContent = text;
    this.el['toast'].classList.add('show');
    this.toastTimer = secs;
  }

  bigMessage(text: string, kind = '') {
    const m = this.el['big-msg'];
    m.textContent = text;
    m.className = 'big-msg show ' + kind;
    this.el['fade'].classList.add('on');
    setTimeout(() => {
      m.classList.remove('show');
      this.el['fade'].classList.remove('on');
    }, 2600);
  }

  private areaName(x: number, z: number): string {
    if (x > shoreX(z) + 4) return 'Atlantic Ocean';
    if (x > BEACH_X0) return 'South Shore Beach';
    if (x > GRID_X1 + 7 && z > LAND.z0 && z < LAND.z1) return 'Lummus Park';
    const b = this.plan.blockAt(x, z);
    if (b) {
      switch (b.zone) {
        case 'deco':
          return 'Ocean Drive · Art Deco District';
        case 'towers':
          return 'Collins Avenue';
        case 'commercial':
          return 'Washington Avenue';
        case 'plaza':
          return b.col < 0 ? 'North Beach Promenade' : 'Lincoln Road Mall';
        case 'park':
          return 'Flamingo Park';
        case 'residential':
          return 'Flamingo District';
        case 'houses':
          return 'Palm View';
        case 'waterfront':
          return 'Bayshore Estates';
        case 'south':
          return 'South Pointe Marina';
      }
    }
    const r = this.plan.roadAt(x, z);
    if (r) return r.name;
    return x < LAND.x0 ? 'Biscayne Bay' : 'Solana Bay';
  }

  update(dt: number) {
    const g = this.game;
    const env = this.engine.env;
    const inCar = !!g.vehicle;
    this.root.classList.toggle('in-car', inCar);
    this.el['b-action'].classList.toggle('avail', g.hint === 'enter');
    this.root.classList.toggle('can-enter', g.hint === 'enter');
    // stick visual
    const st = g.input.stick;
    const stEl = this.el['stick'];
    if (st.active) {
      stEl.style.display = 'block';
      stEl.style.left = st.ox + 'px';
      stEl.style.top = st.oy + 'px';
      stEl.style.setProperty('--r', st.radius + 'px');
      const dx = Math.max(-1, Math.min(1, (st.x - st.ox) / st.radius)) * st.radius,
        dy = Math.max(-1, Math.min(1, (st.y - st.oy) / st.radius)) * st.radius;
      (stEl.lastElementChild as HTMLElement).style.transform = `translate(${dx}px, ${dy}px)`;
      this.el['stick-hint'].style.opacity = '0';
    } else {
      stEl.style.display = 'none';
      this.el['stick-hint'].style.opacity = '';
    }
    // wanted stars
    const pol = g.police;
    if (pol.level !== this.lastLevel) {
      if (pol.level > this.lastLevel) this.el['stars'].classList.add('pulse');
      else if (pol.level === 0 && this.lastLevel > 0) this.toast('You lost the police');
      setTimeout(() => this.el['stars'].classList.remove('pulse'), 900);
      this.lastLevel = pol.level;
    }
    this.el['stars'].querySelectorAll('i').forEach((s, i) => s.classList.toggle('on', i < pol.level));
    this.el['stars'].classList.toggle('searching', pol.searching);
    this.el['stars'].classList.toggle('active', pol.level > 0);
    // clock / weather
    this.el['clock'].textContent = fmtTime(env.time);
    const wIcon: Record<string, string> = { clear: env.night > 0.5 ? '☾' : '☀', cloudy: '⛅', overcast: '☁', rain: '🌧', storm: '⛈' };
    this.el['weather'].textContent = wIcon[env.weather] ?? '';
    this.fpsAcc += dt;
    if (this.fpsAcc > 0.5) {
      this.fpsAcc = 0;
      this.el['fps'].textContent = `${Math.round(this.engine.fps)} FPS · ${this.engine.quality.tier} · ${this.engine.renderScale.toFixed(2)}x`;
      if (this.phoneOpen) {
        this.el['ph-clock'].textContent = fmtTime(env.time);
        this.refreshPhone();
      }
    }
    if (inCar) this.el['spd'].textContent = String(Math.round(g.vehicle!.speed * 3.6));
    // minimap at ~20 Hz
    this.mapTimer -= dt;
    if (this.mapTimer <= 0) {
      this.mapTimer = 0.05;
      this.drawMinimap();
    }
    // area name
    this.areaTimer -= dt;
    if (this.areaTimer <= 0) {
      this.areaTimer = 0.5;
      const p = g.vehicle ? { x: g.vehicle.x, z: g.vehicle.z } : { x: g.player.pos.x, z: g.player.pos.z };
      const name = this.areaName(p.x, p.z);
      if (name !== this.area) {
        this.area = name;
        const a = this.el['area-toast'];
        a.textContent = name;
        a.classList.remove('show');
        void a.offsetWidth;
        a.classList.add('show');
      }
    }
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.el['toast'].classList.remove('show');
    }
    if (g.input.wasPressed('phone')) this.togglePhone();
  }
}

function fmtTime(t: number) {
  const h = Math.floor(t) % 24;
  const m = Math.floor((t - Math.floor(t)) * 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
