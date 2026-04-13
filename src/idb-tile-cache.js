/**
 * IndexedDB Tile Cache — MapLibre GL JS plugin
 *
 * Registers a 'cached://' protocol with MapLibre that serves tiles from
 * IndexedDB on repeat visits, falling back to the network on a miss.
 * Entries expire after `ttlDays` (default 7).
 *
 * Usage:
 *   import { registerTileCache } from './src/idb-tile-cache.js';
 *   registerTileCache(maplibregl);
 *
 *   Then prefix tile URLs with 'cached://' instead of 'https://':
 *   tiles: ['cached://example.com/tiles/{z}/{x}/{y}.pbf']
 *
 *  - Only works for sources with tiles:[] arrays — vector sources using
 *    a url: TileJSON reference need the tile URLs rewritten after fetch
 */

const DB_NAME = 'tile-cache';
const STORE   = 'tiles';

let _idb     = null;
let _ready   = null;
let _ttl     = 7 * 24 * 60 * 60 * 1000; // default 7 days in ms

function initIDB() {
    return new Promise(resolve => {
        try {
            const req = indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = () => {
                if (!req.result.objectStoreNames.contains(STORE))
                    req.result.createObjectStore(STORE);
            };
            req.onsuccess = () => { _idb = req.result; resolve(); };
            req.onerror   = () => resolve();
        } catch { resolve(); }
    });
}

function idbRead(key) {
    if (!_idb) return Promise.resolve(null);
    return new Promise(resolve => {
        try {
            const req = _idb.transaction(STORE, 'readonly').objectStore(STORE).get(key);
            req.onsuccess = () => {
                const r = req.result;
                resolve(r && r.expires > Date.now() ? r.data : null);
            };
            req.onerror = () => resolve(null);
        } catch { resolve(null); }
    });
}

function idbWrite(key, data) {
    if (!_idb) return;
    try {
        _idb.transaction(STORE, 'readwrite').objectStore(STORE)
            .put({ data, expires: Date.now() + _ttl }, key);
    } catch { /* non-fatal */ }
}

/**
 * @param {object} maplibregl  - The maplibregl global
 * @param {object} [options]
 * @param {number} [options.ttlDays=7] - Cache TTL in days
 */
export function registerTileCache(maplibregl, { ttlDays = 7 } = {}) {
    _ttl = ttlDays * 24 * 60 * 60 * 1000;

    maplibregl.addProtocol('cached', async (params, abortController) => {
        if (!_ready) _ready = initIDB();
        await _ready;

        const url = params.url.replace('cached://', 'https://');
        const key = new URL(url).pathname;

        const cached = await idbRead(key);
        if (cached) return { data: cached };

        const res = await fetch(url, { signal: abortController.signal });
        if (!res.ok) throw new Error(`Tile fetch failed: ${res.status} ${url}`);
        const data = await res.arrayBuffer();
        idbWrite(key, data);
        return { data };
    });
}
