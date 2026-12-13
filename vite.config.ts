import { defineConfig } from 'vite';

// GitHub Pages serves this project from /<repo-name>/. The repository name is
// case-sensitive in the URL, so it must match exactly.
const REPO_BASE = '/GTA-Open-World-game-AI-Phone/';

export default defineConfig(({ command, isPreview }) => ({
  // `vite preview` mimics Pages, the dev server stays at /
  base: command === 'build' || isPreview ? (process.env.BASE_PATH ?? REPO_BASE) : '/',
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 2000,
    sourcemap: false,
  },
  server: { host: true },
}));
