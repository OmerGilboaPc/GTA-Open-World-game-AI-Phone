// Graphics quality tiers and device heuristics. The engine starts from a tier
// chosen by device class and then adapts resolution (and, if needed, the tier)
// from measured frame times.

export type QualityTier = 'low' | 'medium' | 'high' | 'ultra';
export const TIERS: QualityTier[] = ['low', 'medium', 'high', 'ultra'];

export interface QualitySettings {
  tier: QualityTier;
  /** Upper bound for device pixel ratio before dynamic scaling. */
  maxPixelRatio: number;
  minRenderScale: number;
  shadowMapSize: number;
  cascades: number;
  shadowFar: number;
  ao: boolean;
  aoHalfRes: boolean;
  bloom: boolean;
  smaa: boolean;
  /** Ocean planar reflections of the city. */
  reflections: boolean;
  reflectionScale: number;
  drawDistance: number;
  pedestrians: number;
  traffic: number;
  textureSize: number;
  anisotropy: number;
  envMapSize: number;
  grass: boolean;
  /** Animated cloud layers in the sky dome. */
  cloudDetail: number;
  targetFps: number;
}

const PRESETS: Record<QualityTier, Omit<QualitySettings, 'tier'>> = {
  low: {
    maxPixelRatio: 1.25,
    minRenderScale: 0.6,
    shadowMapSize: 1024,
    cascades: 2,
    shadowFar: 140,
    ao: false,
    aoHalfRes: true,
    bloom: true,
    smaa: false,
    reflections: false,
    reflectionScale: 0.25,
    drawDistance: 900,
    pedestrians: 14,
    traffic: 12,
    textureSize: 512,
    anisotropy: 2,
    envMapSize: 128,
    grass: false,
    cloudDetail: 1,
    targetFps: 30,
  },
  medium: {
    maxPixelRatio: 1.6,
    minRenderScale: 0.6,
    shadowMapSize: 2048,
    cascades: 2,
    shadowFar: 200,
    ao: false,
    aoHalfRes: true,
    bloom: true,
    smaa: true,
    reflections: false,
    reflectionScale: 0.3,
    drawDistance: 1400,
    pedestrians: 22,
    traffic: 18,
    textureSize: 1024,
    anisotropy: 4,
    envMapSize: 256,
    grass: true,
    cloudDetail: 2,
    targetFps: 30,
  },
  high: {
    maxPixelRatio: 2,
    minRenderScale: 0.65,
    shadowMapSize: 2048,
    cascades: 3,
    shadowFar: 280,
    ao: true,
    aoHalfRes: true,
    bloom: true,
    smaa: true,
    reflections: true,
    reflectionScale: 0.35,
    drawDistance: 2200,
    pedestrians: 32,
    traffic: 26,
    textureSize: 1024,
    anisotropy: 8,
    envMapSize: 256,
    grass: true,
    cloudDetail: 3,
    targetFps: 60,
  },
  ultra: {
    maxPixelRatio: 2,
    minRenderScale: 0.75,
    shadowMapSize: 4096,
    cascades: 4,
    shadowFar: 360,
    ao: true,
    aoHalfRes: false,
    bloom: true,
    smaa: true,
    reflections: true,
    reflectionScale: 0.5,
    drawDistance: 3000,
    pedestrians: 40,
    traffic: 34,
    textureSize: 2048,
    anisotropy: 16,
    envMapSize: 256,
    grass: true,
    cloudDetail: 3,
    targetFps: 60,
  },
};

export function qualityFor(tier: QualityTier): QualitySettings {
  return { tier, ...PRESETS[tier] };
}

export const isTouchDevice = () =>
  typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0);

export const isMobileUA = () =>
  /Android|iPhone|iPad|iPod|Mobile|Silk/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** Picks the initial tier. URL ?q=low|medium|high|ultra overrides. */
export function detectTier(gl: WebGL2RenderingContext | null): QualityTier {
  const url = new URLSearchParams(location.search).get('q');
  if (url && (TIERS as string[]).includes(url)) return url as QualityTier;
  const saved = localStorage.getItem('sb.quality');
  if (saved && (TIERS as string[]).includes(saved)) return saved as QualityTier;
  let gpu = '';
  if (gl) {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
  }
  gpu = gpu.toLowerCase();
  if (/swiftshader|llvmpipe|software|basic render/.test(gpu)) return 'low';
  if (isMobileUA()) {
    // Modern Apple GPUs and flagship Adreno/Mali handle the medium tier well;
    // the adaptive controller will step up or down from there.
    if (/adreno \(tm\) (5|6[0-3])|mali-g(5|7[0-6])|powervr/.test(gpu)) return 'low';
    return 'medium';
  }
  if (/intel/.test(gpu) && !/arc/.test(gpu)) return 'medium';
  return 'high';
}
