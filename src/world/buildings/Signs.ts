import * as THREE from 'three';
import { G, patchMaterial } from '../../render/Globals';

// Canvas-rendered sign atlas: hotel names, vertical blade signs and shop
// fascias. RGB = letter colour, A = letter mask. At night letters become neon.

export interface SignEntry {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  aspect: number;
  color: THREE.Color;
}

const HOTEL_NAMES = [
  'SOLANA', 'MARISOL', 'AZUL', 'LUNA BLANCA', 'THE OSPREY', 'CORALINE', 'SEAGRAPE', 'HIBISCUS',
  'STELLA MARIS', 'THE ORCHID', 'EL CARACOL', 'PALOMA', 'VERANO', 'SEASHELL', 'MANGO TIDE',
  'BELLA VISTA', 'THE SANDPIPER', 'CASA LUMINA', 'NOVELLA', 'THE MARLIN BAY', 'ROSALIND', 'AQUAMARINE',
];
const SHOP_NAMES = [
  'CAFE', 'SURF SHOP', 'PHARMACY', 'GELATO', 'SUSHI BAR', 'TATTOO', 'CUBAN COFFEE', 'COCKTAILS',
  'PIZZA', 'BOUTIQUE', 'LIQUORS', 'GALLERY', 'JUICE BAR', 'SWIMWEAR', 'TACOS', 'BOOKS', 'BARBER', 'MARKET',
];
const NEON = ['#ff3d9a', '#3df2ff', '#ffd23d', '#b05cff', '#4dff8a', '#ff6a3d', '#ffffff'];

export class SignAtlas {
  readonly texture: THREE.CanvasTexture;
  readonly material: THREE.MeshStandardMaterial;
  readonly hotels: SignEntry[] = [];
  readonly blades: SignEntry[] = [];
  readonly shops: SignEntry[] = [];
  private ctx: CanvasRenderingContext2D;
  private x = 0;
  private y = 0;
  private rowH = 0;
  private size: number;

  constructor(size = 2048) {
    this.size = size;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    this.ctx = c.getContext('2d')!;
    this.ctx.clearRect(0, 0, size, size);
    const decoFont = '"Futura", "Avenir Next Condensed", "Avenir Next", "Century Gothic", "Arial Narrow", "DejaVu Sans Condensed", sans-serif';
    const scriptFont = '"Snell Roundhand", "Brush Script MT", "Segoe Script", "Lucida Handwriting", cursive';
    HOTEL_NAMES.forEach((name, i) => {
      const script = i % 4 === 1;
      const col = NEON[i % NEON.length];
      this.hotels.push(this.draw(name, script ? `italic 700 110px ${scriptFont}` : `700 104px ${decoFont}`, col, 1200, 150, script ? name.charAt(0) + name.slice(1).toLowerCase() : name));
    });
    HOTEL_NAMES.slice(0, 14).forEach((name, i) => {
      this.blades.push(this.drawVertical(name.replace('THE ', ''), `800 92px ${decoFont}`, NEON[(i + 3) % NEON.length]));
    });
    SHOP_NAMES.forEach((name, i) => {
      this.shops.push(this.draw(name, `700 70px ${decoFont}`, NEON[(i + 1) % NEON.length], 640, 100));
    });
    this.texture = new THREE.CanvasTexture(c);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    this.texture.generateMipmaps = true;
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;

    const m = new THREE.MeshStandardMaterial({ map: this.texture, transparent: false, roughness: 0.5, metalness: 0.1, alphaTest: 0.35, side: THREE.DoubleSide });
    patchMaterial(m, {
      key: 'signs',
      noShadows: true,
      custom: (s) => {
        s.uniforms.uCityLights = G.uCityLights;
        s.fragmentShader = s.fragmentShader
          .replace('void main() {', 'uniform float uCityLights;\nvoid main() {')
          .replace(
            '#include <map_fragment>',
            `vec4 sTex = texture2D(map, vMapUv);
             diffuseColor.rgb = mix(vec3(0.9), sTex.rgb, 0.85);
             diffuseColor.a = sTex.a;
             vec3 sGlow = sTex.rgb * sTex.a * mix(0.35, 5.5, uCityLights);`,
          )
          .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += sGlow;');
      },
    });
    this.material = m;
  }

  private alloc(w: number, h: number) {
    if (this.x + w > this.size) {
      this.x = 0;
      this.y += this.rowH + 8;
      this.rowH = 0;
    }
    const r = { x: this.x, y: this.y };
    this.x += w + 8;
    this.rowH = Math.max(this.rowH, h);
    return r;
  }

  private entry(px: number, py: number, w: number, h: number, color: string): SignEntry {
    const s = this.size;
    return { u0: px / s, v0: 1 - (py + h) / s, u1: (px + w) / s, v1: 1 - py / s, aspect: w / h, color: new THREE.Color(color) };
  }

  private draw(text: string, font: string, color: string, maxW: number, h: number, display = text): SignEntry {
    const ctx = this.ctx;
    ctx.font = font;
    const m = ctx.measureText(display);
    const w = Math.min(maxW, Math.ceil(m.width) + 40);
    const p = this.alloc(w, h);
    ctx.save();
    ctx.translate(p.x + w / 2, p.y + h / 2);
    const sx = Math.min(1, (w - 40) / m.width);
    ctx.scale(sx, 1);
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 0;
    ctx.fillText(display, 0, 4);
    ctx.restore();
    return this.entry(p.x, p.y, w, h, color);
  }

  private drawVertical(text: string, font: string, color: string): SignEntry {
    const ctx = this.ctx;
    const letters = text.replace(/\s+/g, '').split('');
    const lh = 96;
    const w = 110,
      h = lh * letters.length + 20;
    const p = this.alloc(w, h);
    ctx.save();
    ctx.font = font;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = color;
    letters.forEach((ch, i) => ctx.fillText(ch, p.x + w / 2, p.y + 10 + lh * (i + 0.5)));
    ctx.restore();
    return this.entry(p.x, p.y, w, h, color);
  }
}
