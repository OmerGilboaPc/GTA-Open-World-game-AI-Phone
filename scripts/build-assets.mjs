// Asset pipeline: downloads the rigged character sources and produces
// web-optimised GLBs (WebP textures, meshopt geometry, simplified LODs and a
// shared animation library).
//
// Usage: npm run assets   (outputs to public/models)
//
// Sources (see CREDITS.md): three.js example models, rigged with the Mixamo
// skeleton, so all clips can be shared between characters.

import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune, dedup, textureCompress, simplify, weld, meshopt, resample } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CACHE = path.join(ROOT, '.asset-cache');
const OUT = path.join(ROOT, 'public', 'models');
fs.mkdirSync(CACHE, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

const SRC = 'https://raw.githubusercontent.com/mrdoob/three.js/r170/examples/models/gltf/';

async function fetchCached(name) {
  const file = path.join(CACHE, name);
  if (!fs.existsSync(file)) {
    const res = await fetch(SRC + name);
    if (!res.ok) throw new Error(`download failed ${name}: ${res.status}`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
  return file;
}

await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;

const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.encoder': MeshoptEncoder });

async function writeGLB(doc, name) {
  await doc.transform(meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
  const out = path.join(OUT, name);
  await io.write(out, doc);
  console.log(`  -> ${name} ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
}

function removeAnimations(doc, keep = []) {
  for (const a of doc.getRoot().listAnimations()) {
    if (keep.includes(a.getName())) continue;
    for (const c of a.listChannels()) c.dispose();
    for (const s of a.listSamplers()) s.dispose();
    a.dispose();
  }
}

function removeMeshes(doc) {
  for (const n of doc.getRoot().listNodes()) {
    if (n.getMesh()) n.setMesh(null);
    if (n.getSkin()) n.setSkin(null);
  }
  for (const m of doc.getRoot().listMeshes()) m.dispose();
  for (const s of doc.getRoot().listSkins()) s.dispose();
}

// Strip translation/scale channels except the hips' translation so clips
// retarget cleanly between Mixamo characters of different proportions.
function cleanTracks(doc) {
  for (const a of doc.getRoot().listAnimations()) {
    for (const c of a.listChannels()) {
      const p = c.getTargetPath();
      const n = c.getTargetNode()?.getName() ?? '';
      if (p === 'scale' || (p === 'translation' && !/Hips$/.test(n))) {
        c.getSampler()?.dispose();
        c.dispose();
      }
    }
  }
}

async function character(srcName, outName, opts) {
  console.log(`character ${srcName}`);
  const file = await fetchCached(srcName);
  for (const lod of [0, 1]) {
    const doc = await io.read(file);
    removeAnimations(doc, []);
    await doc.transform(
      dedup(),
      textureCompress({ encoder: sharp, targetFormat: 'webp', resize: lod === 0 ? [1024, 1024] : [512, 512], quality: 82 }),
    );
    if (lod === 1) {
      await doc.transform(weld({}), simplify({ simplifier: MeshoptSimplifier, ratio: opts.lodRatio, error: 0.03 }));
      // LOD meshes reuse the full-detail materials at runtime: drop textures.
      for (const t of doc.getRoot().listTextures()) t.dispose();
    }
    await doc.transform(prune());
    await writeGLB(doc, lod === 0 ? `${outName}.glb` : `${outName}_lod.glb`);
  }
}

async function animations() {
  console.log('animation library');
  const file = await fetchCached('Xbot.glb');
  const doc = await io.read(file);
  removeMeshes(doc);
  removeAnimations(doc, ['idle', 'walk', 'run', 'agree', 'headShake']);
  cleanTracks(doc);
  await doc.transform(resample(), prune({ keepLeaves: true }), dedup());
  await writeGLB(doc, 'anims.glb');

  const sdoc = await io.read(await fetchCached('Soldier.glb'));
  removeMeshes(sdoc);
  removeAnimations(sdoc, ['Idle', 'Walk', 'Run']);
  cleanTracks(sdoc);
  for (const a of sdoc.getRoot().listAnimations()) a.setName('soldier_' + a.getName().toLowerCase());
  await sdoc.transform(resample(), prune({ keepLeaves: true }), dedup());
  await writeGLB(sdoc, 'anims_soldier.glb');
}

await character('Michelle.glb', 'civilian', { lodRatio: 0.18 });
await character('Soldier.glb', 'officer', { lodRatio: 0.25 });
await animations();
console.log('done');
