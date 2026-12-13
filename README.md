# Solana Bay

Solana Bay is an open-world sandbox set in a fictional, Miami-inspired beach town. It runs in a mobile browser and is built with Three.js and WebGL2. You can walk the Art Deco strip, take a car, cruise past the beach and the marina at sunset, and try to lose the police.

**Play:** https://omergilboapc.github.io/GTA-Open-World-game-AI-Phone/

The game is built for phones. Open the link on an iPhone or Android phone, turn it sideways and tap **TAP TO PLAY**. On iPhone, *Share → Add to Home Screen* gives true full screen. It also plays on desktop with keyboard and mouse.

## What's in it

- **The city:** about 1 km² with no loading screens.
  - an Ocean Drive–style strip of neon Art Deco hotels with café terraces
  - Collins and Washington avenues with towers, shops and apartments
  - a pedestrian mall: shopfronts on both sides, a fountain, palm planters, café tables under umbrellas and shade sails, and a glass pavilion
  - residential blocks with shared gardens, pools and resident parking; bay-front houses and mansions with pools and docks
  - a city park with footpaths, a fountain, benches and lamps
  - a palm-lined beach park, lifeguard towers and umbrellas, a marina with moored yachts, and open ocean
  - dressed rooftops: stair bulkheads, HVAC units and ducts, skylights, solar panels and dishes
- **Graphics:**
  - PBR materials with textures baked on the GPU at load
  - shader-detailed facades: interior-mapped rooms behind every window, and storefronts with furnished shop interiors
  - cascaded shadows, contact shadows, ambient occlusion on high tiers, bloom and colour grading
  - a physically based sky with a full day/night cycle, moon and stars, plus clouds, fog and five weather types (rain, storm, lightning)
  - a depth-aware ocean with swell, surf and caustics
  - lit windows, neon and street lights at night
- **Gameplay:**
  - third-person movement on foot (walk, sprint, jump)
  - enter and exit any car, or carjack one
  - six vehicle classes with tyre-model handling, handbrake slides and damage
  - traffic AI that follows lanes and obeys traffic lights
  - pedestrians who cross at crosswalks, chat at cafés and flee from danger
  - a wanted system with police that chase, box you in, and get out on foot
- **Mobile:**
  - virtual joystick and touch camera; on-screen gas, brake, handbrake, horn and door buttons
  - a minimap and wanted stars
  - a phone menu with a map, time of day, weather, graphics settings, photo mode and controls
  - adaptive quality: device tier detection plus dynamic resolution

## Controls

| | Touch | Keyboard / mouse |
|---|---|---|
| Move / steer | left side of the screen | WASD |
| Look | drag on the right side | mouse (click to lock) |
| Sprint | run button | Shift |
| Jump / handbrake | jump button / HAND BRAKE | Space |
| Enter / exit car | car button (appears near a car) | F |
| Gas / brake / reverse | GAS / BRAKE (hold BRAKE to reverse) | W / S |
| Horn | horn button | H |
| Phone menu | phone button, top right | P |

## Development

```bash
npm install
npm run dev        # dev server on http://localhost:5173
npm run build      # type-check and production build into dist/
npm run preview    # serve dist/ locally
```

URL options for testing:

- `?q=low|medium|high|ultra` forces a quality tier.
- `?t=18.5` sets the time of day.
- `?fixed` freezes the clock.
- `?autostart` skips the title screen.
- `?cam=x,y,z,yaw,pitch` opens a free-flying debug camera at that position.

`npm run assets` rebuilds the optimised character models in `public/models` (see [CREDITS.md](CREDITS.md)).

## Deploying to GitHub Pages

`.github/workflows/deploy.yml` builds the game and publishes `dist/` to GitHub Pages on every push to `main`.

1. Merge the development branch into `main`.
2. In the repository's *Settings → Pages*, set **Source** to **GitHub Actions** (one-time).
3. The game is served at `https://<user>.github.io/<repository>/`. The base path is taken from the repository name automatically.

## Code layout

```
src/
  core/    engine, render loop, quality tiers and dynamic resolution
  render/  shared shader uniforms, material patching, GPU texture baking, post-processing
  env/     sky, sun and moon, clouds, weather, day/night environment
  world/   city plan, terrain, roads, buildings (facade shader), props, vegetation, ocean, collisions
  game/    player, camera, input, vehicles and car models, traffic, pedestrians, police, audio
  ui/      HUD, touch controls, minimap and phone menu
```
