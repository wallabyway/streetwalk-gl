# streetwalk-gl

First-person walking camera for [MapLibre GL JS](https://maplibre.org/maplibre-gl-js/).
Walk through any map with WASD + mouse-look, including above-horizon pitch.

![Image](https://github.com/user-attachments/assets/b82d5269-55db-483b-872f-c246beb8ad68)

**[Live Demo](https://wallabyway.github.io/streetwalk-gl/)**

---

## Controls

| Input | Action |
|---|---|
| `Click` | Enter walk mode / lock pointer |
| `W / S` | Move forward / back |
| `A / D` | Strafe left / right |
| `Mouse` | Look around (including above horizon) |
| `Shift` | Sprint |
| `Esc` | Exit walk mode |

---

## How it works

A minimal patch to MapLibre GL JS adds a single `setCustomViewMatrix()` extension point.
The walking camera plugin uses this to inject a first-person view matrix directly,
bypassing the orbit camera — while MapLibre continues to handle tile loading, fog, and rendering normally.

Tile caching uses the `cached://` protocol plugin (`src/idb-tile-cache.js`), which
stores fetched tiles in IndexedDB with a 7-day TTL for fast repeat visits.

---

## Files

```
index.html              — demo page
maplibre-gl-dev.js      — patched MapLibre GL JS build
maplibre-gl.css
src/
  walking-cam.js        — first-person camera plugin
  idb-tile-cache.js     — IndexedDB tile cache plugin
```

---

## Usage in your own project

```js
import { WalkingCam } from './src/walking-cam.js';
import { registerTileCache } from './src/idb-tile-cache.js';

registerTileCache(maplibregl);          // optional — adds 'cached://' protocol

const map = new maplibregl.Map({ ... });
const cam = new WalkingCam(map);
```

Tile sources that should be cached use `cached://` instead of `https://`:
```js
tiles: ['cached://example.com/tiles/{z}/{x}/{y}.pbf']
```

> Requires the patched `maplibre-gl-dev.js` — see
> [patches/](https://github.com/wallabyway/maplibre-walking-cam/tree/main/patches)
> for the free-camera patch.
