/**
 * MapLibre Walking Camera Plugin
 * First-person WASD + mouse-look camera controls for MapLibre GL JS.
 *
 * Uses MapLibre's free camera API: sets camera position + euler angles
 * directly on the view matrix, bypassing the orbit camera model.
 * Center/zoom/pitch are set separately for tile loading only.
 */

const DEFAULTS = {
    speed: 30,           // meters per second
    runMultiplier: 4.5,  // shift key speed multiplier
    sensitivity: 0.15,   // degrees per pixel of mouse movement
    lookDamping: 0.12,   // rotation smoothing (lerp factor per frame)
    moveDamping: 0.08,   // velocity smoothing (lerp factor per frame)
    maxPitch: 120,       // max look angle (90=horizon, 120=30° above)
    minPitch: 10,        // min look angle
    startAltitude: 50,   // meters above ground on enable
    minAltitude: 1.5,    // minimum altitude (eye level)
    maxZoom: 19.5,       // cap zoom for tile loading
};

const DEG = Math.PI / 180;
const METERS_PER_DEG = 111320;

export class WalkingCam {
    constructor(map, options = {}) {
        this._map = map;
        this._options = { ...DEFAULTS, ...options };
        this._active = false;

        // Camera 3D state
        this._lng = 0;
        this._lat = 0;
        this._alt = 50;
        this._bearing = 0;     // yaw in degrees
        this._pitch = 75;      // tilt in degrees (0=down, 90=horizontal, >90=above horizon)
        this._targetBearing = 0;
        this._targetPitch = 75;

        // Velocity (meters/sec: east, north, up)
        this._velE = 0;
        this._velN = 0;
        this._velU = 0;

        this._keys = { forward: false, back: false, left: false, right: false, up: false, down: false, sprint: false };
        this._savedMaxPitch = null;
        this._savedHandlers = [];

        this._onKeyDown = this._handleKeyDown.bind(this);
        this._onKeyUp = this._handleKeyUp.bind(this);
        this._onMouseMove = this._handleMouseMove.bind(this);
        this._onPointerLockChange = this._handlePointerLockChange.bind(this);
        this._onCanvasClick = this._handleCanvasClick.bind(this);

        this._rafId = null;
        this._lastTime = 0;
        this._pointerLocked = false;
    }

    get active() { return this._active; }

    enable() {
        if (this._active) return;
        this._active = true;
        const map = this._map;

        this._bearing = map.getBearing();
        this._targetBearing = this._bearing;
        this._pitch = Math.min(map.getPitch(), 85);
        this._targetPitch = this._pitch;

        // Match current camera position so there's no jump on enter
        const tr = map.transform;
        const camLngLat = tr.getCameraLngLat();
        this._lng = camLngLat.lng;
        this._lat = camLngLat.lat;
        this._alt = Math.max(tr.getCameraAltitude(), this._options.minAltitude);

        this._savedMaxPitch = map.getMaxPitch();
        map.setMaxPitch(85); // for tile loading pitch only

        const handlerNames = ['dragPan', 'dragRotate', 'keyboard', 'scrollZoom', 'doubleClickZoom', 'touchZoomRotate', 'touchPitch', 'boxZoom'];
        this._savedHandlers = [];
        for (const name of handlerNames) {
            const h = map[name];
            if (h && h.isEnabled()) { this._savedHandlers.push(name); h.disable(); }
        }

        document.addEventListener('keydown', this._onKeyDown);
        document.addEventListener('keyup', this._onKeyUp);
        document.addEventListener('mousemove', this._onMouseMove);
        document.addEventListener('pointerlockchange', this._onPointerLockChange);

        const canvas = map.getCanvas();
        canvas.addEventListener('click', this._onCanvasClick);
        canvas.requestPointerLock();

        console.log('[WalkingCam] enabled', {
            lng: this._lng.toFixed(4), lat: this._lat.toFixed(4), alt: this._alt.toFixed(1)
        });

        this._applyCamera();
        this._lastTime = performance.now();
        this._rafId = requestAnimationFrame((t) => this._tick(t));
    }

    disable() {
        if (!this._active) return;
        this._active = false;

        if (this._rafId) { cancelAnimationFrame(this._rafId); this._rafId = null; }

        document.removeEventListener('keydown', this._onKeyDown);
        document.removeEventListener('keyup', this._onKeyUp);
        document.removeEventListener('mousemove', this._onMouseMove);
        document.removeEventListener('pointerlockchange', this._onPointerLockChange);

        const canvas = this._map.getCanvas();
        canvas.removeEventListener('click', this._onCanvasClick);
        if (document.pointerLockElement === canvas) document.exitPointerLock();
        this._pointerLocked = false;

        // Clear custom view matrix first
        this._map.transform.setCustomViewMatrix(null);

        // Restore orbit view at walking cam's last position.
        // In orbit model, "center" is the ground point being looked at,
        // offset from camera position by alt*tan(pitch) in the bearing direction.
        const exitPitch = Math.min(this._pitch, this._savedMaxPitch || 60, 85);
        const exitPitchRad = exitPitch * DEG;
        const bearingRad = this._bearing * DEG;
        const cosLat = Math.cos(this._lat * DEG);
        const horizDist = this._alt * Math.tan(exitPitchRad);
        const centerLng = this._lng + (horizDist * Math.sin(bearingRad)) / (METERS_PER_DEG * cosLat);
        const centerLat = Math.max(-89.9, Math.min(89.9,
            this._lat + (horizDist * Math.cos(bearingRad)) / METERS_PER_DEG));

        // Zoom from altitude
        const tr = this._map.transform;
        const height = tr.height;
        const fov = tr.fov * DEG;
        const pixelDist = height / 2 / Math.tan(fov / 2);
        const circumference = 40075016.686;
        const mercZPerMeter = 1 / (circumference * cosLat);
        const meterDist = this._alt / Math.cos(exitPitchRad);
        const worldSize = (pixelDist / meterDist) / mercZPerMeter;
        const zoom = Math.log2(worldSize / 512);

        this._map.jumpTo({
            center: [centerLng, centerLat],
            zoom,
            bearing: this._bearing,
            pitch: exitPitch,
        });

        if (this._savedMaxPitch !== null) this._map.setMaxPitch(this._savedMaxPitch);

        for (const name of this._savedHandlers) {
            const h = this._map[name]; if (h) h.enable();
        }

        this._keys = { forward: false, back: false, left: false, right: false, up: false, down: false, sprint: false };
        this._velE = 0; this._velN = 0; this._velU = 0;

        console.log('[WalkingCam] disabled');
    }

    toggle() { this._active ? this.disable() : this.enable(); }

    // --- Private ---

    _applyCamera() {
        const map = this._map;
        const tr = map.transform;
        const cosLat = Math.cos(this._lat * DEG);
        const height = tr.height;
        const fov = tr.fov * DEG;
        const pixelDist = height / 2 / Math.tan(fov / 2);
        const circumference = 40075016.686;
        const mercZPerMeter = 1 / (circumference * cosLat);

        // Zoom: match the orbit camera's formula (altitude + pitch) so tiles,
        // POIs, and far plane are identical to normal mode at the same view.
        const effectivePitch = Math.min(this._pitch, 85) * DEG;
        const styleWorldSize = (pixelDist * Math.cos(effectivePitch) / this._alt) / mercZPerMeter;
        const zoom = Math.max(0, Math.min(Math.log2(styleWorldSize / 512) || 0, this._options.maxZoom));

        // Derive world-pixel coords from the zoom we're about to set
        const worldSize = 512 * Math.pow(2, zoom);
        const pixelPerMeter = worldSize * mercZPerMeter;

        // Camera position in world pixels
        const mercX = (this._lng + 180) / 360;
        const latRad = this._lat * DEG;
        const mercY = (1 - Math.log(Math.tan(Math.PI / 4 + latRad / 2)) / Math.PI) / 2;
        const camX = mercX * worldSize;
        const camY = mercY * worldSize;
        const camZ = this._alt * pixelPerMeter; // elevation=0 for now

        // Build view matrix: V = Rx(pitch) * Rz(-yaw) * T(-cam)
        const yaw = this._bearing * DEG;
        const pitch = this._pitch * DEG;
        const cp = Math.cos(pitch), sp = Math.sin(pitch);
        const cy = Math.cos(yaw), sy = Math.sin(yaw);

        // Column-major 4x4
        const vm = new Float64Array(16);
        vm[0]  = cy;         vm[4]  = sy;         vm[8]  = 0;    vm[12] = -cy * camX - sy * camY;
        vm[1]  = -cp * sy;   vm[5]  = cp * cy;    vm[9]  = -sp;  vm[13] = cp * sy * camX - cp * cy * camY + sp * camZ;
        vm[2]  = -sp * sy;   vm[6]  = sp * cy;    vm[10] = cp;   vm[14] = sp * sy * camX - sp * cy * camY - cp * camZ;
        vm[3]  = 0;          vm[7]  = 0;          vm[11] = 0;    vm[15] = 1;

        tr.setCustomViewMatrix(vm);

        // jumpTo must match the orbit camera's parameters exactly so that
        // internal calculations (near/far, horizon, tile coverage) are identical
        // to normal mode. In orbit mode, "center" is the ground point being
        // looked at — offset from camera by alt*tan(pitch) in the bearing direction.
        // Cap at 80° to keep farZ bounded (85° pushes horizon too far at low alt).
        const orbitPitch = Math.min(this._pitch, 80);
        const horizDist = this._alt * Math.tan(orbitPitch * DEG);
        const bearingRad = this._bearing * DEG;
        const centerLng = this._lng + (horizDist * Math.sin(bearingRad)) / (METERS_PER_DEG * cosLat);
        const centerLat = Math.max(-89.9, Math.min(89.9,
            this._lat + (horizDist * Math.cos(bearingRad)) / METERS_PER_DEG));

        map.jumpTo({
            center: [centerLng, centerLat],
            zoom,
            bearing: this._bearing,
            pitch: orbitPitch,
        });
    }

    _tick(now) {
        if (!this._active) return;
        const dt = Math.min((now - this._lastTime) / 1000, 0.1);
        this._lastTime = now;
        const opts = this._options;
        const map = this._map;

        // Smooth look
        this._bearing += (this._targetBearing - this._bearing) * opts.lookDamping;
        this._pitch += (this._targetPitch - this._pitch) * opts.lookDamping;

        // Target velocity from WASD -- scale speed with altitude for consistent feel
        const altScale = Math.max(1, 1 + (this._alt - 50) / 200);
        const speed = opts.speed * altScale * (this._keys.sprint ? opts.runMultiplier : 1);
        let tE = 0, tN = 0, tU = 0;
        const bRad = this._bearing * DEG;
        const fE = Math.sin(bRad), fN = Math.cos(bRad);
        const rE = fN, rN = -fE;

        if (this._keys.forward) { tE += fE * speed; tN += fN * speed; }
        if (this._keys.back)    { tE -= fE * speed; tN -= fN * speed; }
        if (this._keys.right)   { tE += rE * speed; tN += rN * speed; }
        if (this._keys.left)    { tE -= rE * speed; tN -= rN * speed; }
        if (this._keys.up)      { tU += speed; }
        if (this._keys.down)    { tU -= speed; }

        // Smooth velocity
        const d = opts.moveDamping;
        this._velE += (tE - this._velE) * d;
        this._velN += (tN - this._velN) * d;
        this._velU += (tU - this._velU) * d;

        // Integrate camera position
        const cosLat = Math.cos(this._lat * DEG);
        this._lng += (this._velE * dt) / (METERS_PER_DEG * Math.max(cosLat, 0.01));
        this._lat = Math.max(-85, Math.min(85, this._lat + (this._velN * dt) / METERS_PER_DEG));
        this._alt += this._velU * dt;
        this._alt = Math.max(opts.minAltitude, this._alt);

        this._applyCamera();

        this._rafId = requestAnimationFrame((t) => this._tick(t));
    }

    _handleMouseMove(e) {
        if (!this._pointerLocked) return;
        const s = this._options.sensitivity;
        this._targetBearing += e.movementX * s;
        this._targetPitch = Math.max(
            this._options.minPitch,
            Math.min(this._options.maxPitch, this._targetPitch - e.movementY * s)
        );
    }

    _handleKeyDown(e) {
        switch (e.code) {
            case 'KeyW': this._keys.forward = true; break;
            case 'KeyS': this._keys.back = true; break;
            case 'KeyA': this._keys.left = true; break;
            case 'KeyD': this._keys.right = true; break;
            case 'KeyQ': this._keys.up = true; break;
            case 'KeyE': this._keys.down = true; break;
            case 'ShiftLeft': case 'ShiftRight': this._keys.sprint = true; break;
        }
    }

    _handleKeyUp(e) {
        switch (e.code) {
            case 'KeyW': this._keys.forward = false; break;
            case 'KeyS': this._keys.back = false; break;
            case 'KeyA': this._keys.left = false; break;
            case 'KeyD': this._keys.right = false; break;
            case 'KeyQ': this._keys.up = false; break;
            case 'KeyE': this._keys.down = false; break;
            case 'ShiftLeft': case 'ShiftRight': this._keys.sprint = false; break;
        }
    }

    _handleCanvasClick() {
        if (!this._active) return;
        this._map.getCanvas().requestPointerLock();
    }

    _handlePointerLockChange() {
        const canvas = this._map.getCanvas();
        this._pointerLocked = document.pointerLockElement === canvas;
        // ESC exits pointer lock -> disable walking mode
        if (!this._pointerLocked && this._active) {
            this.disable();
        }
    }
}
