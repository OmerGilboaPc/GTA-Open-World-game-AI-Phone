# Credits

## Generated in the browser (original, made for this project)

Everything below is created by code in `src/` when the game starts. Nothing is downloaded at runtime except the character models listed further down.

- City layout, buildings, Art Deco hotels, towers, houses, roads, props, the marina and the beach (`src/world`)
- PBR textures for stucco, asphalt, pavers, sand, grass, foliage and more, baked on the GPU (`src/render/TextureFactory.ts`, `src/render/Materials.ts`)
- Sky, clouds, sun and moon, fog, weather, ocean and water shaders (`src/env`, `src/world/Ocean.ts`)
- Palms and trees (`src/world/Vegetation.ts`)
- Cars: procedural bodies and paint shader (`src/game/CarModels.ts`)
- Sound: engine, tyres, wind, surf, rain, sirens and horn, synthesised with WebAudio (`src/game/Audio.ts`)
- User interface and icons (`src/ui`)

## Third-party assets

### Character models and animations

The files in `public/models/*.glb` are optimised by `scripts/build-assets.mjs` from models in the three.js examples (`examples/models/gltf`, release r170):

- `Michelle.glb` is the civilian characters (recoloured at runtime)
- `Soldier.glb` is the police officers, plus its idle, walk and run clips
- `Xbot.glb` supplies the shared walk, run, idle and gesture clips

These characters and animations come from Adobe Mixamo (https://www.mixamo.com). They are **not CC0**. Adobe's Mixamo terms allow royalty-free use inside games and other projects, but not redistribution as standalone assets. They are included here only as part of the game.

To make the project fully CC0, swap them for CC0 rigged characters on the Mixamo skeleton and rerun `npm run assets`. Quaternius' character packs are one option.

### Libraries

- three.js (MIT), https://threejs.org
- postprocessing (Zlib), https://github.com/pmndrs/postprocessing
- N8AO (ISC), https://github.com/N8python/n8ao

## Names

All place names, hotel names, shop names and brands in the game are invented. Any resemblance to real businesses is coincidental.
