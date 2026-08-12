/**
 * NEON RUSH — core game engine (Three.js)
 * State machine + physics + AI traffic + collisions + juice.
 */
import * as THREE from "three";
import { World, Particles, Rain, glowTexture, laneX, LANES, HALF_ROAD } from "./world.js";
import {
  initCarAssets,
  createCar,
  clearCarCache,
  updateWheels,
  updateCarNight,
  updateCarLights,
  setCarShadows,
  setCarPaint,
  setCockpitMode,
  releaseCarGeo,
  CAR_PRESETS,
  getPreset,
  getPaint,
} from "./car.js";
import { SoundEngine } from "./audio.js";
import { detectTouch, supportsTouch, detectTier, pixelRatioCap, isLandscape, viewportSize, onViewportChange } from "./device.js";
import { TiltSteering, tiltSupported, tiltNeedsPermission } from "./tilt.js";

const SCORES_KEY = "neonrush.scores.v1";
const MUTE_KEY = "neonrush.muted";
const SETTINGS_KEY = "neonrush.settings.v2";

const DEFAULT_SETTINGS = {
  car: "gt",
  paint: "red",
  camera: "chase",
  weather: "auto",
  touchUI: "auto", // "auto" | "on" | "off"
  touchScale: 1, // 0.8 .. 1.25 thumb-reach scaling
  touchSide: "normal", // "normal" | "swap" (left-handed layout)
  tilt: false, // gyroscope steering opt-in
  wheelSize: 1, // cockpit steering-wheel scale
};

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw ? Object.assign({}, DEFAULT_SETTINGS, JSON.parse(raw)) : Object.assign({}, DEFAULT_SETTINGS);
  } catch (e) {
    return Object.assign({}, DEFAULT_SETTINGS);
  }
}
export function saveSettings(s) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch (e) {
    /* storage unavailable */
  }
}

/** 6-speed gearbox — normalised speed thresholds for each ratio */
const GEAR_EDGES = [0.09, 0.22, 0.38, 0.56, 0.77, 1.02];
export const CAMERA_MODES = ["chase", "hood", "cockpit"];

export function loadScores() {
  try {
    const raw = localStorage.getItem(SCORES_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.slice(0, 5) : [];
  } catch (e) {
    return [];
  }
}
export function bestScore() {
  const s = loadScores();
  return s.length ? s[0].score : 0;
}
export function bestDistance() {
  const s = loadScores();
  return s.reduce((m, e) => Math.max(m, e.dist || 0), 0);
}
export function fmtDistance(m) {
  return m < 1000 ? m + " M" : (m / 1000).toFixed(2) + " KM";
}
function saveScore(entry) {
  try {
    const arr = loadScores();
    arr.push(entry);
    arr.sort((a, b) => b.score - a.score);
    const top = arr.slice(0, 5);
    localStorage.setItem(SCORES_KEY, JSON.stringify(top));
    return top;
  } catch (e) {
    return [entry];
  }
}
export function loadMuted() {
  try {
    return localStorage.getItem(MUTE_KEY) === "1";
  } catch (e) {
    return false;
  }
}

const TRAFFIC_COLORS = [0x3ad1ff, 0xffd23a, 0x9b5cff, 0xff8a3a, 0x59e08a, 0xe8ecff, 0xff4d6d, 0x2f7bff];
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const rand = (a, b) => a + Math.random() * (b - a);

export class RacingGame {
  constructor(opts) {
    this.opts = opts;
    this.canvas = opts.canvas;
    this.root = opts.root;
    this.toastLayer = opts.toastLayer;
    this.state = "menu";
    this.sound = new SoundEngine();
    this.muted = loadMuted();
    this.sound.muted = this.muted;

    // capability detection (touch and performance are independent signals)
    this.isTouch = detectTouch();
    this.canTouch = supportsTouch();
    this.tier = detectTier();
    this.low = this.tier <= 1;
    this.veryLow = this.tier === 0;

    this.input = { left: false, right: false, up: false, down: false, hand: false };
    // Analog steering sources feed the SAME steering pipeline as the keys.
    // wheelAxis = cockpit steering wheel drag, tiltAxis = gyroscope.
    this.wheelAxis = 0;
    this.tiltAxis = 0;
    this.steerInput = 0; // resolved -1..1 actually used by the physics
    this.tilt = new TiltSteering();
    this.keys = new Set();

    this.settings = loadSettings();
    // Android/desktop sensors need no prompt, so a saved tilt preference can be
    // restored immediately. iOS waits for the player to tap TILT (gesture-gated).
    if (this.settings.tilt && tiltSupported() && !tiltNeedsPermission()) {
      this.tilt.enable().catch(() => {});
    }
    this.cameraMode = CAMERA_MODES.includes(this.settings.camera) ? this.settings.camera : "chase";
    this.preset = getPreset(this.settings.car);
    this.paint = getPaint(this.settings.paint);
    this.gear = 1;
    this.rpm = 0;
    this.wet = 0;
    this.targetWet = 0;
    this._eye = new THREE.Vector3();
    this._look = new THREE.Vector3();

    // Renderer/scene/camera are critical — if these fail there is nothing to
    // show, so let that throw. Everything after is wrapped so a single bad
    // entity can never stop the game from rendering.
    this._initThree();

    try {
      this._initEntities();
    } catch (e) {
      console.error("[game] entity init failed", e);
    }
    if (!this.player) {
      console.warn("[game] player missing after init — inserting placeholder");
      this.player = new THREE.Group();
      this.player.userData = { G: { eye: new THREE.Vector3(-0.3, 1.1, 0.9), wheelR: 0.38, axles: [-1.4, 1.5] }, wheels: [] };
      this.scene.add(this.player);
    }
    if (!this.traffic) this.traffic = [];
    if (!this.orbs) this.orbs = [];

    try {
      this._bindUI();
    } catch (e) {
      console.error("[game] HUD binding failed", e);
      this.ui = this.ui || {};
    }
    this._bindEvents();
    try {
      this.resetRun(true);
    } catch (e) {
      console.error("[game] resetRun failed", e);
    }
    this.setState("menu");
    // always start the loop, even if something above degraded
    this.renderer.setAnimationLoop(this._loop);
  }

  /* ------------------------------------------------------------------ setup */
  _initThree() {
    const renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: !this.low,
      powerPreference: "high-performance",
      alpha: false,
      stencil: false,
    });
    // hard pixel-ratio cap — never render a 3D scene at DPR 3 on a phone
    this.dpr = pixelRatioCap(this.tier, this.isTouch);
    this.maxDpr = this.dpr;
    renderer.setPixelRatio(this.dpr);
    renderer.setClearColor(0x0a0820, 1);
    // soft shadows are the single most expensive effect — high tier only
    this.useShadows = this.tier >= 2;
    if (this.useShadows) {
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.shadowMap.autoUpdate = true;
    }
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(64, 1, 0.5, 900);
    this.camera.position.set(0, 5, 11);

    // A visible background even if world building fails, so we never show black
    this.scene.background = new THREE.Color(0x101a2e);

    try {
      this.world = new World(this.scene, this.low);
      if (this.useShadows) this.world.enableShadows();
    } catch (e) {
      console.error("[game] world init failed", e);
      this.world = null;
    }
    if (!this.world) {
      // minimal but valid stand-in so every world.* call downstream is safe
      this.scene.fog = this.scene.fog || new THREE.Fog(0x101a2e, 45, 260);
      this.scene.add(new THREE.HemisphereLight(0xcfe8ff, 0x44506a, 1.1));
      this.world = {
        night: 0,
        wet: 0,
        update() {},
        setPhase() {
          return 0;
        },
        setWet() {},
        enableShadows() {},
        bulbMat: { map: null },
      };
    }

    try {
      initCarAssets(renderer, this.low);
      setCarShadows(this.useShadows);
    } catch (e) {
      console.error("[game] car asset init failed", e);
    }

    try {
      // additive pool: sparks, fire, nitro, debris
      this.particles = new Particles(this.scene, this.veryLow ? 150 : this.low ? 240 : 420);
      this.particles.setScale(340 * this.dpr);
      // alpha-blended pool: exhaust, brake and tyre smoke. Kept separate so
      // smoke can NEVER additively blow out to white over the road.
      this.smoke = new Particles(this.scene, this.veryLow ? 40 : this.low ? 60 : 90, { soft: true });
      this.smoke.setScale(340 * this.dpr);
    } catch (e) {
      console.error("[game] particles init failed", e);
      const stub = { emit() {}, update() {}, setScale() {} };
      this.particles = stub;
      this.smoke = stub;
    }

    try {
      this.rain = new Rain(this.scene, this.low, this.veryLow);
    } catch (e) {
      console.error("[game] rain init failed", e);
      this.rain = { setIntensity() {}, update() {} };
    }
    this.resize();
  }

  _initEntities() {
    // player
    this.player = createCar(this.preset.id, this.paint.hex, true);
    this.scene.add(this.player);
    this.playerX = 0;
    this.vx = 0;

    // underglow + headlight pool
    const glowTex = (this.world && this.world.bulbMat && this.world.bulbMat.map) || glowTexture();
    this.underglow = new THREE.Mesh(
      new THREE.PlaneGeometry(5.2, 8.2),
      new THREE.MeshBasicMaterial({
        map: glowTex,
        color: 0xff2f7e,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.underglow.rotation.x = -Math.PI / 2;
    this.underglow.position.y = 0.06;
    this.player.add(this.underglow);

    this.beam = new THREE.Mesh(
      new THREE.PlaneGeometry(11, 34),
      new THREE.MeshBasicMaterial({
        map: glowTex,
        color: 0xfff0c0,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.beam.rotation.x = -Math.PI / 2;
    this.beam.position.set(0, 0.08, -15);
    this.player.add(this.beam);

    // traffic pool — fewer cars on weak hardware keeps draw calls in budget
    this.maxTraffic = this.veryLow ? 7 : this.low ? 9 : 13;
    this.traffic = [];
    // Civilian fleet: a deliberately SMALL set of body styles (saloon, SUV,
    // hatch, lorry). Repeating 4 shared geometries across 13 slots keeps the
    // resident buffer count low while the road still looks varied, because
    // each slot gets its own paint colour.
    const FLEET = ["ev", "phantom", "titan", "truck", "ev", "phantom", "ev", "titan", "phantom", "ev", "truck", "phantom", "ev"];
    this.trafficKinds = ["ev", "phantom", "titan", "truck"];
    for (let i = 0; i < this.maxTraffic; i++) {
      const kind = FLEET[i % FLEET.length];
      let mesh = null;
      try {
        mesh = createCar(kind, TRAFFIC_COLORS[i % TRAFFIC_COLORS.length], false);
      } catch (e) {
        console.error("[game] traffic car '" + kind + "' failed to build", e);
        continue; // one bad car must not stop the rest of the fleet
      }
      if (!mesh) continue;
      mesh.visible = false;
      this.scene.add(mesh);
      this.traffic.push({
        mesh,
        kind,
        active: false,
        z: 0,
        x: 0,
        tx: 0,
        lane: 0,
        speed: 30,
        passed: false,
        cd: 3,
        // collision box derived from the model's own silhouette so the longer
        // saloons / SUVs collide accurately instead of using one shared size
        hw: kind === "truck" ? 1.34 : (getPreset(kind).wheelX || 0.92) + 0.12,
        hl:
          kind === "truck"
            ? 5.2
            : Math.max(2.2, ((getPreset(kind).body.slice(-1)[0][0] - getPreset(kind).body[0][0]) / 2) * 0.92),
      });
    }

    // nitro orbs
    this.orbs = [];
    const orbGeo = new THREE.OctahedronGeometry(0.95, 0);
    for (let i = 0; i < 4; i++) {
      const g = new THREE.Group();
      const core = new THREE.Mesh(
        orbGeo,
        new THREE.MeshBasicMaterial({ color: 0x5df7ff, transparent: true, opacity: 0.95 })
      );
      const halo = new THREE.Mesh(
        new THREE.PlaneGeometry(5, 5),
        new THREE.MeshBasicMaterial({
          map: glowTex,
          color: 0x35e8ff,
          transparent: true,
          opacity: 0.9,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      g.add(core, halo);
      g.visible = false;
      g.position.y = 1.4;
      this.scene.add(g);
      this.orbs.push({ mesh: g, active: false, z: 0, x: 0, core, halo });
    }
  }

  _bindUI() {
    const id = (n) => document.getElementById(n);
    this.ui = {
      score: id("hud-score"),
      dist: id("hud-dist"),
      speed: id("hud-speed"),
      mult: id("hud-mult"),
      gear: id("hud-gear"),
      high: id("hud-high"),
      level: id("hud-level"),
      arc: id("hud-arc"),
      needle: id("hud-needle"),
      boost: id("hud-boost"),
      shields: [id("shield-0"), id("shield-1"), id("shield-2")],
      count: id("countdown"),
    };
  }

  _bindEvents() {
    this._onKeyDown = (e) => {
      const k = e.key.toLowerCase();
      if (["arrowup", "arrowdown", "arrowleft", "arrowright", " ", "spacebar"].includes(k)) e.preventDefault();
      if (this.keys.has(k)) return;
      this.keys.add(k);
      if (k === "arrowleft" || k === "a") this.input.left = true;
      if (k === "arrowright" || k === "d") this.input.right = true;
      if (k === "arrowup" || k === "w") this.input.up = true;
      if (k === "arrowdown" || k === "s") this.input.down = true;
      if (k === " " || k === "spacebar") this.input.hand = true;
      if (k === "c") this.cycleCamera();
      if (k === "g" && (this.state === "menu" || this.state === "garage")) {
        if (this.state === "menu") this.openGarage();
        else this.closeGarage();
      }
      if (k === "p" || k === "escape") {
        if (this.state === "playing") this.pause();
        else if (this.state === "paused") this.resume();
      }
      if (k === "enter") {
        if (this.state === "menu") this.start();
        else if (this.state === "over") this.restart();
      }
      if (k === "r" && (this.state === "over" || this.state === "paused" || this.state === "playing")) this.restart();
      if (k === "m") this.setMuted(!this.muted);
    };
    this._onKeyUp = (e) => {
      const k = e.key.toLowerCase();
      this.keys.delete(k);
      if (k === "arrowleft" || k === "a") this.input.left = false;
      if (k === "arrowright" || k === "d") this.input.right = false;
      if (k === "arrowup" || k === "w") this.input.up = false;
      if (k === "arrowdown" || k === "s") this.input.down = false;
      if (k === " " || k === "spacebar") this.input.hand = false;
    };
    this._onBlur = () => {
      this.input.left = this.input.right = this.input.up = this.input.down = this.input.hand = false;
      this.wheelAxis = 0;
      this.keys.clear();
      if (this.state === "playing") this.pause();
    };
    this._onVis = () => {
      if (document.hidden && this.state === "playing") this.pause();
      if (!document.hidden) this.sound.refresh();
    };
    // First real user gesture anywhere unlocks WebAudio (required by iOS/Android)
    this._onFirstGesture = () => {
      this.sound.resume();
      if (this.sound.ctx && this.sound.ctx.state === "running") {
        window.removeEventListener("pointerdown", this._onFirstGesture);
        window.removeEventListener("touchend", this._onFirstGesture);
        window.removeEventListener("keydown", this._onFirstGesture);
      }
    };
    window.addEventListener("pointerdown", this._onFirstGesture);
    window.addEventListener("touchend", this._onFirstGesture);
    window.addEventListener("keydown", this._onFirstGesture);
    // stop pinch-zoom / double-tap-zoom / rubber-band scroll during play
    this._onGesture = (e) => e.preventDefault();
    this._onTouchMove = (e) => {
      if (e.touches && e.touches.length > 1) e.preventDefault();
    };
    window.addEventListener("keydown", this._onKeyDown, { passive: false });
    window.addEventListener("keyup", this._onKeyUp);
    window.addEventListener("blur", this._onBlur);
    document.addEventListener("visibilitychange", this._onVis);
    document.addEventListener("gesturestart", this._onGesture, { passive: false });
    document.addEventListener("gesturechange", this._onGesture, { passive: false });
    document.addEventListener("dblclick", this._onGesture, { passive: false });
    document.addEventListener("touchmove", this._onTouchMove, { passive: false });
    // single subscription covering resize + orientationchange + visualViewport
    this._offViewport = onViewportChange(() => this.resize());
  }

  dispose() {
    this.renderer.setAnimationLoop(null);
    window.removeEventListener("keydown", this._onKeyDown);
    window.removeEventListener("keyup", this._onKeyUp);
    window.removeEventListener("blur", this._onBlur);
    document.removeEventListener("visibilitychange", this._onVis);
    document.removeEventListener("gesturestart", this._onGesture);
    document.removeEventListener("gesturechange", this._onGesture);
    document.removeEventListener("dblclick", this._onGesture);
    document.removeEventListener("touchmove", this._onTouchMove);
    window.removeEventListener("pointerdown", this._onFirstGesture);
    window.removeEventListener("touchend", this._onFirstGesture);
    window.removeEventListener("keydown", this._onFirstGesture);
    if (this._offViewport) this._offViewport();
    if (this.tilt) this.tilt.dispose();
    this.sound.stopEngine();
    this.scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const m = Array.isArray(o.material) ? o.material : [o.material];
        m.forEach((mm) => mm.dispose());
      }
    });
    clearCarCache();
    this.renderer.dispose();
  }

  /**
   * Recalculate renderer size, camera aspect and HUD scale.
   * Safe to call at any time, in any game state — never disturbs simulation.
   */
  resize() {
    const { w, h } = viewportSize();
    if (!w || !h) return;
    this.viewW = w;
    this.viewH = h;
    this.landscape = isLandscape();
    const aspect = w / h;

    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = aspect;

    // Widen the FOV on tall/narrow viewports so the road stays readable, and
    // on ultra-wide phone ratios (19.5:9, 20:9) so the sides don't feel cropped.
    let fov;
    if (aspect < 1) fov = 74; // portrait
    else if (aspect < 1.5) fov = 68; // 4:3 tablet
    else if (aspect < 1.9) fov = 64; // 16:9
    else if (aspect < 2.1) fov = 66; // 18:9 / 19.5:9
    else fov = 68; // 20:9 and wider
    this.baseFov = fov;
    this.camera.updateProjectionMatrix();

    // HUD scale factor consumed by CSS (clamped so it can never overflow)
    if (this.root) {
      const shortSide = Math.min(w, h);
      const s = clamp(shortSide / 720, 0.62, 1.15);
      this.root.style.setProperty("--hud-scale", s.toFixed(3));
      this.root.style.setProperty("--vw-px", w + "px");
      this.root.style.setProperty("--vh-px", h + "px");
      this.root.dataset.orient = this.landscape ? "landscape" : "portrait";
    }
    if (this.opts.onResize) this.opts.onResize({ w, h, landscape: this.landscape, aspect });
  }

  /* ------------------------------------------------------------ run control */
  resetRun(initial) {
    this.speed = initial ? 34 : 26;
    this.playerX = 0;
    this.vx = 0;
    this.distance = 0;
    this.score = 0;
    this.shields = 3;
    this.combo = 0;
    this.mult = 1;
    this.comboTimer = 0;
    this.level = 1;
    this.boost = 0;
    this.invuln = 0;
    this.shake = 0;
    this.topSpeed = 0;
    this.nearMisses = 0;
    this.timeScale = 1;
    this.crashTimer = 0;
    this.gear = 1;
    this.rpm = 0;
    this.slip = false;
    this.wheelAxis = 0;
    this.steerInput = 0;
    this._pitch = 0;
    this.player.rotation.set(0, 0, 0);
    setCockpitMode(this.player, this.cameraMode === "cockpit");
    this.spawnAcc = 0;
    this.nextGap = 40;
    this.orbAcc = 0;
    this.nextOrb = 150;
    this.phase = 0.04;
    this.player.rotation.set(0, 0, 0);
    this.player.position.set(0, 0, 0);
    this.player.visible = true;
    for (const t of this.traffic) {
      t.active = false;
      t.mesh.visible = false;
    }
    for (const o of this.orbs) {
      o.active = false;
      o.mesh.visible = false;
    }
    this.shields = 3;
    this._seedTraffic();
    this._syncShields();
    this._pushHud(true);
  }

  setState(s) {
    this.state = s;
    if (this.opts.onState) this.opts.onState(s);
    if (this.root) this.root.dataset.state = s;
  }

  start() {
    this.sound.resume();
    this.sound.ui();
    this.resetRun(false);
    this._applyWeather();
    this.sound.startEngine();
    this.setState("countdown");
    this.countdown = 3.2;
    this._lastCount = 4;
  }

  restart() {
    this.start();
  }

  pause() {
    if (this.state !== "playing" && this.state !== "countdown") return;
    this._prePause = this.state;
    this.setState("paused");
    this.sound.setScreech(false);
    this.sound.stopEngine();
    this.sound.ui();
    this.renderer.render(this.scene, this.camera);
  }

  resume() {
    if (this.state !== "paused") return;
    this.sound.resume();
    this.sound.startEngine();
    this.sound.ui();
    this.setState(this._prePause === "countdown" ? "countdown" : "playing");
  }

  quitToMenu() {
    this.sound.ui();
    this.sound.setScreech(false);
    this.sound.stopEngine();
    this.setState("menu");
    this.resetRun(true);
  }

  setMuted(m) {
    this.muted = m;
    this.sound.setMuted(m);
    try {
      localStorage.setItem(MUTE_KEY, m ? "1" : "0");
    } catch (e) {
      /* ignore */
    }
    if (this.opts.onMute) this.opts.onMute(m);
  }

  setInput(name, val) {
    if (name in this.input) this.input[name] = val;
    if (val) this.sound.resume();
  }

  /* --------------------------- analog steering API -------------------------- */

  /** Cockpit steering-wheel drag. v is -1..1. Feeds the shared steer pipeline. */
  setWheelAxis(v) {
    const n = Number(v);
    this.wheelAxis = isFinite(n) ? clamp(n, -1, 1) : 0;
  }

  /** Is the gyroscope usable on this device at all? */
  tiltAvailable() {
    return tiltSupported();
  }

  tiltNeedsPrompt() {
    return tiltNeedsPermission() && this.tilt.permission !== "granted";
  }

  get tiltEnabled() {
    return this.tilt.enabled;
  }

  /** Enable/disable gyro steering. Must be called from a user gesture on iOS. */
  async setTilt(on) {
    let state = this.tilt.permission;
    if (on) {
      this.sound.resume();
      state = await this.tilt.enable();
    } else {
      this.tilt.disable();
    }
    this.settings.tilt = !!(on && this.tilt.enabled);
    saveSettings(this.settings);
    if (this.opts.onSettings) this.opts.onSettings(this.settings);
    if (this.opts.onTilt) this.opts.onTilt({ enabled: this.tilt.enabled, permission: state });
    return state;
  }

  /** Re-zero the gyro to however the player is currently holding the phone. */
  recenterTilt() {
    this.tilt.recenter();
  }

  /** Steering-wheel visual angle in degrees (drives the cockpit wheel image). */
  steerAngleDeg() {
    return this.steerInput * 135;
  }

  /* ------------------------------------------------------------- garage API */
  _rebuildPlayer() {
    const old = this.player;
    this.scene.remove(old);
    old.remove(this.underglow);
    old.remove(this.beam);
    this.player = createCar(this.preset.id, this.paint.hex, true);
    this.player.add(this.underglow, this.beam);
    this.scene.add(this.player);
    this.player.position.set(this.playerX, 0, 0);
    setCockpitMode(this.player, this.cameraMode === "cockpit");
    // release the previous model's buffers — only the active car plus the
    // traffic fleet stay resident, so the garage size costs no extra memory
    const keep = [this.preset.id].concat(this.trafficKinds || []);
    releaseCarGeo(keep);
  }

  selectCar(id) {
    if (this.preset.id === id) return;
    this.preset = getPreset(id);
    this.settings.car = id;
    saveSettings(this.settings);
    this._rebuildPlayer();
    this.sound.ui();
    if (this.opts.onGarage) this.opts.onGarage();
  }

  selectPaint(id) {
    const p = getPaint(id);
    if (this.paint.id === p.id) return;
    this.paint = p;
    this.settings.paint = p.id;
    saveSettings(this.settings);
    setCarPaint(this.player, p.hex, true);
    setCockpitMode(this.player, this.cameraMode === "cockpit");
    this.sound.blip(880, 0.07, "triangle", 0.12);
    if (this.opts.onGarage) this.opts.onGarage();
  }

  setCameraMode(m) {
    if (!CAMERA_MODES.includes(m)) return;
    this.cameraMode = m;
    this.settings.camera = m;
    saveSettings(this.settings);
    setCockpitMode(this.player, m === "cockpit");
    this.sound.ui();
    if (this.opts.onCamera) this.opts.onCamera(m);
  }

  cycleCamera() {
    const i = CAMERA_MODES.indexOf(this.cameraMode);
    this.setCameraMode(CAMERA_MODES[(i + 1) % CAMERA_MODES.length]);
  }

  /** persist any UI setting and notify React */
  setSetting(key, value) {
    this.settings[key] = value;
    saveSettings(this.settings);
    if (this.opts.onSettings) this.opts.onSettings(this.settings);
  }

  /** should the on-screen thumb controls be rendered right now? */
  wantsTouchUI() {
    const m = this.settings.touchUI;
    if (m === "on") return true;
    if (m === "off") return false;
    return this.isTouch;
  }

  setWeather(w) {
    this.settings.weather = w;
    saveSettings(this.settings);
    if (this.state === "playing" || this.state === "countdown") this._applyWeather();
    if (this.opts.onWeather) this.opts.onWeather(w);
  }

  _applyWeather() {
    const w = this.settings.weather;
    if (w === "rain") this.targetWet = 1;
    else if (w === "clear") this.targetWet = 0;
    else this.targetWet = Math.random() < 0.4 ? 0.85 + Math.random() * 0.15 : 0;
  }

  openGarage() {
    this.sound.resume();
    this.sound.ui();
    this.setState("garage");
    this._turn = 0.65;
  }

  closeGarage() {
    this.sound.ui();
    this.setState("menu");
    this.resetRun(true);
  }

  /* ------------------------------------------------------------------- loop */
  _loop = () => {
    const now = performance.now();
    let dt = (now - (this._prev || now)) / 1000;
    this._prev = now;
    dt = clamp(dt, 0, 0.05);

    if (this.state === "paused") return;

    // A failure inside a single simulation step must never stop the renderer.
    try {
      this._adaptive(dt);
      const scaled = dt * this.timeScale;
      if (this.state === "menu") this._updateMenu(scaled);
      else if (this.state === "garage") this._updateGarage(scaled);
      else if (this.state === "countdown") this._updateCountdown(scaled);
      else if (this.state === "playing") this._updatePlaying(scaled);
      else if (this.state === "crash" || this.state === "over") this._updateCrash(scaled);
    } catch (e) {
      if (!this._loopErr) {
        this._loopErr = true;
        console.error("[game] update step failed — rendering continues", e);
      }
    }

    try {
      this.renderer.render(this.scene, this.camera);
    } catch (e) {
      if (!this._renderErr) {
        this._renderErr = true;
        console.error("[game] render failed", e);
      }
    }
  };

  /**
   * Adaptive quality: walk resolution (and fog distance) down when frames are
   * slow, and carefully back up when there's headroom. Hysteresis + a cooldown
   * keep it from oscillating.
   */
  _adaptive(dt) {
    this._fpsAcc = (this._fpsAcc || 0) + dt;
    this._fpsN = (this._fpsN || 0) + 1;
    this._qCool = Math.max(0, (this._qCool || 0) - dt);
    if (this._fpsAcc < 1.5) return;
    const fps = this._fpsN / this._fpsAcc;
    this._fpsAcc = 0;
    this._fpsN = 0;
    this.fps = fps;
    if (this._qCool > 0) return;

    const minDpr = this.isTouch ? 0.75 : 1;
    if (fps < 45 && this.dpr > minDpr) {
      this.dpr = Math.max(minDpr, this.dpr - 0.2);
      this.renderer.setPixelRatio(this.dpr);
      if (this.scene.fog) this.scene.fog.far = Math.max(170, this.scene.fog.far - 22);
      this._qCool = 2.5;
    } else if (fps < 32 && this.useShadows) {
      // last resort before touching resolution again: drop realtime shadows
      this.useShadows = false;
      this.renderer.shadowMap.enabled = false;
      setCarShadows(false);
      this._qCool = 3;
    } else if (fps > 58 && this.dpr < this.maxDpr) {
      this.dpr = Math.min(this.maxDpr, this.dpr + 0.1);
      this.renderer.setPixelRatio(this.dpr);
      this._qCool = 4;
    }
  }

  /* -------------------------------------------------------------- menu mode */
  _updateMenu(dt) {
    this.phase += dt * 0.02;
    this.world.setPhase(this.phase);
    this.speed += (58 - this.speed) * dt;
    const dz = this.speed * dt;
    this.world.update(dz);
    this._updateTraffic(dt, dz, true);

    // autopilot: weave down the road and dodge whatever is ahead
    let target = Math.sin(performance.now() * 0.00035) * 6.5;
    for (const t of this.traffic) {
      if (!t.active) continue;
      if (t.z > -74 && t.z < 8 && Math.abs(t.x - this.playerX) < 5.2) {
        target = t.x + (t.x > 0 ? -6.6 : 6.6);
        break;
      }
    }
    target = clamp(target, -HALF_ROAD + 1.6, HALF_ROAD - 1.6);
    const prevX = this.playerX;
    this.playerX += (target - this.playerX) * clamp(dt * 2.6, 0, 1);
    const vx = (this.playerX - prevX) / Math.max(dt, 0.001);
    this.player.position.x = this.playerX;
    this.player.rotation.y = -vx * 0.02;
    this.player.rotation.z = -vx * 0.016;
    this._menuAcc = (this._menuAcc || 0) + dt;
    if (this._menuAcc > 0.16) {
      this._menuAcc = 0;
      this.smoke.emit(this.playerX, 0.36, 2.45, 1, {
        color: [0.5, 0.52, 0.56],
        spread: 0.3,
        up: 0.5,
        size: 2.8,
        life: 0.24,
        gravity: 0.5,
        fwd: 3,
        jitter: 0.16,
        alpha: 0.2,
      });
    }
    this.particles.update(dt, dz);
    this.smoke.update(dt, dz);
    this._nightFx();

    const t = performance.now() * 0.00022;
    const camX = Math.sin(t) * 7;
    this.camera.position.set(camX, 3.6 + Math.sin(t * 1.7) * 0.7, 12.5);
    this.camera.lookAt(this.playerX * 0.4, 1.3, -26);
    this.camera.fov += (this.baseFov - this.camera.fov) * 0.1;
    this.camera.updateProjectionMatrix();
  }

  /* ------------------------------------------------------------ garage mode */
  _updateGarage(dt) {
    // studio turntable: slow rotate, dusk lighting, static scenery
    this.phase += (0.9 - this.phase) * clamp(dt * 0.7, 0, 1);
    this.world.setPhase(this.phase);
    this.world.setWet(this.wet);
    this.world.update(0.6);
    this.rain.setIntensity(this.wet * 0.5);
    this.rain.update(dt, 6, this.camera.position.z);
    this._turn = (this._turn || 0) + dt * 0.32;
    const p = this.player;
    p.position.set(0, 0, 0);
    p.rotation.set(0, this._turn, 0);
    updateWheels(p, dt, 0.4, Math.sin(this._turn * 0.7) * 0.18);
    this.particles.update(dt, 0);
    this.smoke.update(dt, 0);
    updateCarNight(this.world.night, this.wet);
    updateCarLights(p, Math.max(this.world.night, 0.55), false, false, this.wet, false);
    this.beam.material.opacity = 0.35;
    this.underglow.material.opacity = 0.4;

    const cam = this.camera;
    const t = performance.now() * 0.00018;
    const port = window.innerHeight > window.innerWidth;
    const r = port ? 11.5 : 8.6;
    cam.position.set(Math.sin(t) * 1.6, 2.5 + Math.sin(t * 1.6) * 0.35, r);
    cam.lookAt(0, port ? 1.0 : 0.85, 0);
    const fov = port ? 46 : 40;
    if (Math.abs(cam.fov - fov) > 0.05) {
      cam.fov += (fov - cam.fov) * clamp(dt * 5, 0, 1);
      cam.updateProjectionMatrix();
    }
  }

  /* ---------------------------------------------------------- countdown mode */
  _updateCountdown(dt) {
    this.countdown -= dt;
    const n = Math.ceil(this.countdown - 0.2);
    if (n !== this._lastCount) {
      this._lastCount = n;
      if (this.ui.count) {
        this.ui.count.textContent = n > 0 ? String(n) : "GO!";
        this.ui.count.classList.remove("pop");
        void this.ui.count.offsetWidth;
        this.ui.count.classList.add("pop");
      }
      if (n >= 0) this.sound.beep(n === 0);
    }
    this._drive(dt, true);
    if (this.countdown <= 0) this.setState("playing");
  }

  /* ------------------------------------------------------------ playing mode */
  _updatePlaying(dt) {
    this._drive(dt, false);
    this.score += this.speed * dt * 0.85 * this.mult;
    this.distance += this.speed * dt;
    this.topSpeed = Math.max(this.topSpeed, this.speed);
    const lv = clamp(Math.floor(this.distance / 420) + 1, 1, 14);
    if (lv !== this.level) {
      this.level = lv;
      this._toast("LEVEL " + lv, "lvl");
      this.sound.pickup();
    }
    if (this.comboTimer > 0) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) {
        this.combo = 0;
        this.mult = 1;
      }
    }
    this._pushHud(false);
  }

  /* ------------------------------------------------------------- crash mode */
  _updateCrash(dt) {
    this.crashTimer -= dt;
    this.timeScale += (0.32 - this.timeScale) * dt * 4;
    this.speed *= 1 - dt * 1.6;
    const dz = this.speed * dt;
    this.world.update(dz);
    this._updateTraffic(dt, dz, true);
    this.particles.update(dt, dz);
    this.smoke.update(dt, dz);
    this.phase += dt * 0.004;
    this.world.setPhase(this.phase);
    this._nightFx();

    // tumbling wreck
    this.player.rotation.z += dt * 5.5 * this._spinDir;
    this.player.rotation.x += dt * 2.2;
    this.player.position.y = Math.max(0, this.player.position.y + this._vy * dt);
    this._vy -= 16 * dt;
    if (this.player.position.y <= 0.02) {
      this.player.position.y = 0.02;
      if (this._vy < -1) {
        this._vy *= -0.35;
        this.shake = Math.max(this.shake, 0.5);
        this.particles.emit(this.player.position.x, 0.3, 0, 10, {
          color: [1, 0.55, 0.15],
          spread: 7,
          up: 4,
          size: 8,
          life: 0.5,
        });
      } else this._vy = 0;
    }
    this._camera(dt, true);
    if (this.crashTimer <= 0 && this.state === "crash") this._gameOver();
  }

  /* ---------------------------------------------------------------- driving */
  _drive(dt, autoThrottle) {
    const P = this.preset.perf;
    const maxSpeed = clamp(90 + this.level * 6.5, 90, 172) * P.maxSpeed;
    const boosting = this.boost > 0;
    const wet = this.wet;
    const hand = this.input.hand && !autoThrottle;
    // gyro pitch: tilt forward to accelerate, pull back to brake. Only used
    // when the corresponding button/key is NOT already held.
    const tp = this.tilt.enabled && !autoThrottle ? this.tilt.pitch : 0;
    const tiltGas = this.input.up || this.input.down || hand ? 0 : Math.max(0, tp);
    const tiltBrake = this.input.up || this.input.down || hand ? 0 : Math.max(0, -tp);
    this.tiltGas = tiltGas;
    this.tiltBrake = tiltBrake;
    let throttle = 0;

    if (boosting) {
      this.boost -= dt;
      const target = maxSpeed * 1.32;
      this.speed += (target - this.speed) * dt * 2.2;
      throttle = 1;
    } else if (hand) {
      // handbrake: violent scrub, tail steps out
      this.speed -= (96 - wet * 26) * dt;
      throttle = 0;
    } else if (this.input.up || autoThrottle || tiltGas > 0.02) {
      // torque falls off across the rev range, so each gear pulls differently
      const revPull = 0.55 + 0.45 * Math.sin(Math.min(this.rpm, 1) * Math.PI);
      // tilting further forward = more throttle (buttons are always full)
      const pedal = this.input.up || autoThrottle ? 1 : 0.45 + tiltGas * 0.55;
      const a = (30 * (1 - this.speed / (maxSpeed * 1.02)) + 9) * P.accel * revPull * pedal;
      this.speed += a * dt;
      throttle = pedal;
    } else if (this.input.down || tiltBrake > 0.02) {
      const force = this.input.down ? 1 : tiltBrake;
      this.speed -= (78 - wet * 22) * force * dt;
      throttle = 0;
    } else {
      this.speed -= (10 + this.speed * 0.06) * dt;
      throttle = 0.25;
    }
    const braking = this.input.down || hand || tiltBrake > 0.02;
    const floor = braking ? 8 : 22;
    this.speed = clamp(this.speed, floor, maxSpeed * 1.36);

    /* ------------------------------- gearbox -------------------------------- */
    const f = clamp(this.speed / maxSpeed, 0, 1.2);
    let g = 1;
    while (g < 6 && f > GEAR_EDGES[g - 1]) g++;
    const lo = g === 1 ? 0 : GEAR_EDGES[g - 2];
    const hi = GEAR_EDGES[g - 1];
    this.rpm = clamp(0.22 + ((f - lo) / (hi - lo)) * 0.78, 0, 1.1);
    if (g !== this.gear) {
      const up = g > this.gear;
      this.gear = g;
      if (this.state === "playing") {
        this.sound.blip(up ? 210 : 150, 0.05, "square", 0.07);
        if (up) this.speed -= 0.6; // brief interruption of drive
      }
    }

    /* ------------------------------- steering ------------------------------- */
    // One pipeline, three sources. Keyboard / on-screen arrows are digital and
    // take priority the moment they're held; otherwise the analog sources
    // (cockpit wheel drag, then gyro tilt) supply a proportional value.
    const keyed = (this.input.right ? 1 : 0) - (this.input.left ? 1 : 0);
    this.tiltAxis = this.tilt.update(dt);
    let steer;
    if (keyed !== 0) steer = keyed;
    else if (Math.abs(this.wheelAxis) > 0.002) steer = clamp(this.wheelAxis, -1, 1);
    else steer = clamp(this.tiltAxis, -1, 1);
    this.steerInput = steer;
    const gripLoss = wet * 0.22 + (hand ? 0.5 : 0);
    const agility = (16.5 - 3.5 * (this.speed / maxSpeed)) * P.grip * (1 - wet * 0.12);
    const target = steer * agility * (hand ? 1.5 : 1);
    // slower weight transfer on a wet road / with the handbrake up = real slide
    const k = 1 - Math.exp(-(9.5 - gripLoss * 5.5) * dt);
    this.vx += (target - this.vx) * k;
    this.playerX += this.vx * dt;
    this.slip = hand || (wet > 0.3 && Math.abs(this.vx) > 12 && this.speed > 80);
    if (this.slip && this.speed > 30) {
      this.sound.setScreech(true, 1);
      this._scraping = true;
      const rr = this.preset.axles ? this.preset.axles[1] : 1.45;
      this._slipAcc = (this._slipAcc || 0) + dt;
      if (this._slipAcc > 0.055) {
        this._slipAcc = 0;
        for (const sx of [-1, 1]) {
          this.smoke.emit(this.playerX + sx * (this.preset.wheelX || 0.92), 0.22, rr, 1, {
            color: wet > 0.3 ? [0.58, 0.62, 0.68] : [0.46, 0.46, 0.5],
            spread: 0.9,
            up: 1.3,
            size: 5,
            life: 0.4,
            gravity: 0.4,
            jitter: 0.3,
            alpha: 0.34,
          });
        }
      }
    }

    const limit = HALF_ROAD - 1.2;
    if (Math.abs(this.playerX) > limit) {
      this.playerX = clamp(this.playerX, -limit, limit);
      this.vx *= -0.2;
      this.speed *= 1 - dt * 0.9;
      this.shake = Math.max(this.shake, 0.28);
      const sx = Math.sign(this.playerX) * 1.0;
      this.particles.emit(this.playerX + sx, 0.5, rand(-1.5, 1.5), 3, {
        color: [1, 0.85, 0.35],
        spread: 5,
        up: 3,
        size: 6,
        life: 0.35,
        fwd: 6,
      });
      this.sound.setScreech(true, 1);
      this._scraping = true;
    } else if (this._scraping) {
      this._scraping = false;
      this.sound.setScreech(false);
    }

    // hard cornering screech
    const cornering = Math.abs(this.vx) > 11 && this.speed > 70;
    if (!this._scraping) this.sound.setScreech(cornering, 0.7);

    // visual body attitude — squat under power, dive under braking, roll in turns
    const p = this.player;
    p.position.x += (this.playerX - p.position.x) * clamp(dt * 22, 0, 1);
    const yaw = -this.vx * (hand ? 0.055 : 0.028);
    p.rotation.z += (-this.vx * 0.022 - p.rotation.z) * clamp(dt * 10, 0, 1);
    p.rotation.y += (yaw - p.rotation.y) * clamp(dt * 10, 0, 1);
    const pitchT = (this.input.down || hand ? 0.035 : 0) - (throttle > 0.9 ? 0.018 : 0);
    this._pitch = (this._pitch || 0) + (pitchT - (this._pitch || 0)) * clamp(dt * 7, 0, 1);
    p.rotation.x = this._pitch;
    const bump = Math.sin(performance.now() * 0.03) * 0.012 * (this.speed / 100);
    p.position.y = bump + (boosting ? 0.03 : 0);
    // rolling wheels + front-axle steering angle
    updateWheels(this.player, dt, this.speed, this.vx * 0.03, this.slip);

    // rain spray thrown up off the tyres
    if (wet > 0.15 && this.speed > 40) {
      this._sprayAcc = (this._sprayAcc || 0) + dt;
      if (this._sprayAcc > 0.05) {
        this._sprayAcc = 0;
        const rr = this.preset.axles[1];
        for (const sx of [-1, 1]) {
          this.smoke.emit(p.position.x + sx * this.preset.wheelX, 0.18, rr, 1, {
            color: [0.66, 0.72, 0.8],
            spread: 0.8,
            up: 1.4 + this.speed * 0.008,
            size: 4.4,
            life: 0.3,
            gravity: 1.4,
            fwd: 3,
            jitter: 0.25,
            alpha: 0.26,
          });
        }
      }
    }

    /* ------------------------------- exhaust --------------------------------
     * Deliberately restrained. Tail-pipe wisps only: small, dark, short-lived
     * and low opacity, emitted at the bumper line so they fall behind the car
     * instead of drifting into the lens. Speed adds a little more, but the
     * volume is capped so it can never fog the view.
     */
    const tailZ = (this.player.userData.G && this.player.userData.G.tailZ) || 2.3;
    this._emitAcc = (this._emitAcc || 0) + dt;
    if (boosting) {
      // nitro flame: additive (it SHOULD glow), but tight and brief
      if (this._emitAcc > 0.03) {
        this._emitAcc = 0;
        for (const sx of [-0.34, 0.34]) {
          this.particles.emit(p.position.x + sx, 0.44, tailZ + 0.1, 1, {
            color: [0.28, 0.9, 1.0],
            spread: 0.7,
            up: 0.5,
            size: 5,
            life: 0.2,
            gravity: 0.6,
            fwd: 5,
            jitter: 0.22,
            alpha: 0.85,
          });
        }
      }
    } else {
      // idle → cruise: a faint puff roughly 6x/sec, never more than one per pipe
      const spd01 = clamp((this.speed - 34) / 120, 0, 1);
      const rate = 0.17 - spd01 * 0.05; // 0.17s .. 0.12s
      if (this._emitAcc > rate && this.speed > 34) {
        this._emitAcc = 0;
        const sootiness = 0.16 + spd01 * 0.16; // 0.16 .. 0.32 alpha, max
        for (const sx of [-0.34, 0.34]) {
          this.smoke.emit(p.position.x + sx, 0.36, tailZ + 0.16, 1, {
            color: [0.5, 0.52, 0.56],
            spread: 0.34,
            up: 0.5,
            size: 2.6 + spd01 * 1.1,
            life: 0.2 + spd01 * 0.1,
            gravity: 0.5,
            fwd: 3,
            jitter: 0.16,
            alpha: sootiness,
          });
        }
      }
    }

    // brake smoke — thin, from the rear tyre contact patch, not the bodywork
    if ((this.input.down || hand || tiltBrake > 0.35) && this.speed > 60) {
      this._brakeAcc = (this._brakeAcc || 0) + dt;
      if (this._brakeAcc > 0.07) {
        this._brakeAcc = 0;
        const rw = this.preset.wheelX || 0.92;
        const ra = this.preset.axles ? this.preset.axles[1] : 1.45;
        for (const sx of [-1, 1]) {
          this.smoke.emit(p.position.x + sx * rw, 0.2, ra, 1, {
            color: [0.42, 0.43, 0.47],
            spread: 0.7,
            up: 1.0,
            size: 4.2,
            life: 0.34,
            gravity: 0.35,
            jitter: 0.25,
            alpha: 0.3,
          });
        }
      }
    }

    if (this.invuln > 0) {
      this.invuln -= dt;
      this.player.visible = this.invuln <= 0 || Math.sin(performance.now() * 0.035) > 0;
    }

    const dz = this.speed * dt;
    this.phase += dt * 0.0125;
    this.wet += (this.targetWet - this.wet) * clamp(dt * 0.4, 0, 1);
    this.world.setWet(this.wet);
    this.world.setPhase(this.phase);
    this.world.update(dz);
    this.rain.setIntensity(this.wet);
    this.rain.update(dt, this.speed, this.camera.position.z);
    this._updateTraffic(dt, dz, this.state === "countdown");
    this._updateOrbs(dt, dz);
    this.particles.update(dt, dz);
    this.smoke.update(dt, dz);
    this._nightFx();
    this._camera(dt, false);

    // engine note now tracks the gearbox, so it rises and drops on every shift
    this.sound.setEngine(clamp(this.rpm, 0, 1.2), throttle, boosting ? 1 : 0);

    if (this.root) {
      const spd = clamp((this.speed - 60) / 110, 0, 1);
      this.root.style.setProperty("--spd", spd.toFixed(3));
      this.root.style.setProperty("--boost", boosting ? "1" : "0");
      this.root.style.setProperty("--rain", this.wet.toFixed(2));
    }
  }

  _nightFx() {
    const n = this.world.night;
    const cockpit = this.cameraMode === "cockpit";
    this.beam.material.opacity = n * 0.55;
    this.underglow.material.opacity = (0.12 + n * 0.5) * (cockpit ? 0 : 1);
    const braking =
      this.state === "playing" &&
      (this.input.down || this.input.hand || (this.tiltBrake || 0) > 0.05) &&
      this.speed > 24;
    updateCarNight(n, this.wet);
    updateCarLights(this.player, n, braking, this.boost > 0, this.wet, cockpit);
    for (const t of this.traffic) {
      if (t.active) updateCarLights(t.mesh, n, false, false, this.wet, false);
    }
  }

  /* ---------------------------------------------------------------- camera */
  _camera(dt, crashing) {
    const sn = clamp(this.speed / 150, 0, 1.3);
    const cam = this.camera;
    const mode = crashing ? "chase" : this.cameraMode;
    let fov = this.baseFov + sn * 12 + (this.boost > 0 ? 8 : 0);

    if (mode === "chase") {
      const tx = this.player.position.x * 0.7;
      cam.position.x += (tx - cam.position.x) * clamp(dt * 5.5, 0, 1);
      const ty = crashing ? 6.2 : 4.35 + sn * 0.75;
      const tz = crashing ? 14 : 10.2 + sn * 2.2;
      cam.position.y += (ty - cam.position.y) * clamp(dt * 4, 0, 1);
      cam.position.z += (tz - cam.position.z) * clamp(dt * 4, 0, 1);
      cam.lookAt(this.player.position.x * 0.35, 1.5, -16 - sn * 10);
    } else {
      // rigid-mounted views: follow the chassis exactly, look down the road
      const G = this.player.userData.G;
      const e = this._eye;
      if (mode === "cockpit") e.copy(G.eye);
      else e.set(0, G.eye.y + 0.42, G.eye.z - 2.25);
      this.player.localToWorld(e);
      cam.position.lerp(e, clamp(dt * 26, 0, 1));
      this._look.set(mode === "cockpit" ? -0.22 : 0, 0.55, -34);
      this.player.localToWorld(this._look);
      cam.lookAt(this._look);
      cam.rotation.z += this.player.rotation.z * 0.55;
      fov = (mode === "cockpit" ? this.baseFov + 6 : this.baseFov + 2) + sn * 9 + (this.boost > 0 ? 7 : 0);
    }

    if (Math.abs(cam.fov - fov) > 0.05) {
      cam.fov += (fov - cam.fov) * clamp(dt * 4, 0, 1);
      cam.updateProjectionMatrix();
    }

    if (this.shake > 0.001) {
      this.shake *= Math.exp(-dt * 5.5);
      const s = this.shake;
      cam.position.x += (Math.random() - 0.5) * s * 1.6;
      cam.position.y += (Math.random() - 0.5) * s * 1.1;
      cam.rotation.z += (Math.random() - 0.5) * s * 0.09;
    } else this.shake = 0;
  }

  /* --------------------------------------------------------------- traffic */
  _updateTraffic(dt, dz, ghost) {
    let active = 0;
    for (const t of this.traffic) {
      if (!t.active) continue;
      // relative movement: world scrolls by dz, they drive away at their own speed
      t.z += dz - t.speed * dt;
      if (t.z > 40 || t.z < -(this.scene.fog.far + 160)) {
        t.active = false;
        t.mesh.visible = false;
        continue;
      }
      // lane changes
      t.cd -= dt;
      if (t.cd <= 0) {
        t.cd = rand(2.5, 6);
        if (t.z < -60 && Math.random() < 0.35) {
          const dir = Math.random() > 0.5 ? 1 : -1;
          const nl = t.lane + dir;
          if (nl >= 0 && nl < LANES && this._laneFree(nl, t.z, 26, t)) {
            t.lane = nl;
            t.tx = laneX(nl);
          }
        }
      }
      t.x += (t.tx - t.x) * clamp(dt * 1.8, 0, 1);
      t.mesh.position.set(t.x, 0, t.z);
      t.mesh.rotation.z = (t.tx - t.x) * 0.05;
      active++;

      if (!ghost) this._checkCar(t);
    }

    // spawning
    this.spawnAcc += dz;
    if (this.spawnAcc >= this.nextGap && active < this.maxTraffic - 1) {
      this.spawnAcc = 0;
      const lvl = this.level;
      const gMin = clamp(46 - lvl * 2.6, 20, 46);
      this.nextGap = rand(gMin, gMin + clamp(40 - lvl * 1.8, 14, 40));
      this._spawnCar();
      if (lvl > 3 && Math.random() < 0.35) this._spawnCar();
    }
  }

  _laneFree(lane, z, span, ignore) {
    for (const t of this.traffic) {
      if (!t.active || t === ignore) continue;
      if (t.lane === lane && Math.abs(t.z - z) < span) return false;
    }
    return true;
  }

  /** seed the road with traffic so the action starts instantly */
  _seedTraffic() {
    for (const z of [-64, -104, -148, -196, -238]) {
      this._spawnCar(z, true);
    }
  }

  _spawnCar(zAt, force) {
    const spawnZ = zAt === undefined ? -(this.scene.fog.far * 0.82) : zAt;
    const free = [];
    for (let i = 0; i < LANES; i++) if (this._laneFree(i, spawnZ, 55, null)) free.push(i);
    if (!free.length) return;
    // never fill more than LANES-2 lanes in the far band
    if (!force) {
      let busy = 0;
      for (const t of this.traffic) if (t.active && t.z < spawnZ + 60) busy++;
      if (busy >= LANES - 2) return;
    }

    const slot = this.traffic.find((t) => !t.active);
    if (!slot) return;
    const lane = free[(Math.random() * free.length) | 0];
    slot.active = true;
    slot.lane = lane;
    slot.x = laneX(lane);
    slot.tx = slot.x;
    slot.z = spawnZ;
    slot.passed = false;
    slot.cd = rand(1.5, 5);
    const base = slot.kind === "truck" ? 22 : 30;
    slot.speed = base + Math.random() * 24 + this.level * 2.4;
    // attract mode: gentle overtaking speeds
    if (this.state === "menu") slot.speed = 30 + Math.random() * 18;
    slot.mesh.visible = true;
    slot.mesh.position.set(slot.x, 0, slot.z);
  }

  _checkCar(t) {
    const dx = t.x - this.playerX;
    const dz = t.z;
    const hitX = Math.abs(dx) < t.hw + 0.92;
    const hitZ = Math.abs(dz) < t.hl + 2.2;
    if (hitX && hitZ) {
      if (this.invuln <= 0 && this.state === "playing") this._collide(t, dx);
      return;
    }
    if (!t.passed && dz > 2.5) {
      t.passed = true;
      if (this.state === "playing" && Math.abs(dx) < 3.6) this._nearMiss(Math.abs(dx));
    }
  }

  _nearMiss(dx) {
    this.combo++;
    this.mult = clamp(1 + this.combo * 0.25, 1, 8);
    this.comboTimer = 3.6;
    this.nearMisses++;
    const pts = Math.round((60 + (3.6 - dx) * 40) * this.mult);
    this.score += pts;
    this.sound.whoosh();
    this._toast("NEAR MISS +" + pts, "near");
    if (this.combo % 5 === 0) this._toast("COMBO x" + this.mult.toFixed(2).replace(/0+$/, "").replace(/\.$/, ""), "combo");
    this.shake = Math.max(this.shake, 0.12);
  }

  _collide(t, dx) {
    this.shields--;
    this.sound.crash(1);
    this.combo = 0;
    this.mult = 1;
    this._syncShields();
    const px = this.playerX + Math.sign(dx || 1) * -0.6;
    this.particles.emit(px, 0.9, t.z > 0 ? 1.5 : -1.5, 22, {
      color: [1, 0.75, 0.25],
      spread: 12,
      up: 8,
      size: 9,
      life: 0.7,
      jitter: 1.2,
    });
    if (this.root) {
      this.root.classList.remove("hit");
      void this.root.offsetWidth;
      this.root.classList.add("hit");
    }
    if (this.shields <= 0) {
      this._crash();
      return;
    }
    this.speed *= 0.42;
    this.vx = -Math.sign(dx || 1) * 9;
    this.shake = 1.1;
    this.invuln = 1.6;
    this._toast("-1 SHIELD", "bad");
    if (navigator.vibrate) navigator.vibrate(60);
  }

  _crash() {
    this.setState("crash");
    this.invuln = 0;
    this.player.visible = true;
    this.crashTimer = 1.7;
    this._spinDir = Math.random() > 0.5 ? 1 : -1;
    this._vy = 7;
    this.shake = 2.2;
    this.sound.explode();
    this.sound.setScreech(false);
    this.sound.stopEngine();
    this.particles.emit(this.player.position.x, 1.1, 0, 60, {
      color: [1, 0.6, 0.15],
      spread: 18,
      up: 13,
      size: 13,
      life: 1.1,
      jitter: 1.6,
    });
    this.particles.emit(this.player.position.x, 1.1, 0, 26, {
      color: [1, 1, 0.9],
      spread: 22,
      up: 8,
      size: 8,
      life: 0.5,
      jitter: 1.2,
    });
    if (this.root) {
      this.root.classList.remove("boom");
      void this.root.offsetWidth;
      this.root.classList.add("boom");
    }
    if (navigator.vibrate) navigator.vibrate([40, 60, 120]);
  }

  _gameOver() {
    const finalScore = Math.floor(this.score);
    const entry = {
      score: finalScore,
      dist: Math.floor(this.distance),
      date: new Date().toISOString().slice(0, 10),
    };
    const prevBest = bestScore();
    const table = saveScore(entry);
    this.setState("over");
    this.timeScale = 1;
    this.sound.gameOver();
    if (this.opts.onSummary) {
      this.opts.onSummary({
        score: finalScore,
        distance: Math.floor(this.distance),
        topSpeed: Math.round(this.topSpeed * 2.2),
        nearMisses: this.nearMisses,
        level: this.level,
        isRecord: finalScore > prevBest && finalScore > 0,
        table,
      });
    }
  }

  /* ------------------------------------------------------------------ orbs */
  _updateOrbs(dt, dz) {
    const time = performance.now() * 0.003;
    for (const o of this.orbs) {
      if (!o.active) continue;
      o.z += dz;
      o.mesh.position.set(o.x, 1.45 + Math.sin(time + o.x) * 0.25, o.z);
      o.core.rotation.y += dt * 2.4;
      o.core.rotation.x += dt * 1.2;
      o.halo.scale.setScalar(1 + Math.sin(time * 2 + o.x) * 0.12);
      if (o.z > 25) {
        o.active = false;
        o.mesh.visible = false;
        continue;
      }
      const dx = Math.abs(o.x - this.playerX);
      if (dx < 2.0 && Math.abs(o.z) < 2.8 && this.state === "playing") {
        o.active = false;
        o.mesh.visible = false;
        this.boost = Math.max(this.boost, 2.4);
        this.combo++;
        this.mult = clamp(1 + this.combo * 0.25, 1, 8);
        this.comboTimer = 4;
        const pts = Math.round(300 * this.mult);
        this.score += pts;
        this.sound.pickup();
        this._toast("NITRO +" + pts, "nitro");
        this.particles.emit(this.playerX, 1.2, 0, 26, {
          color: [0.25, 0.95, 1],
          spread: 10,
          up: 7,
          size: 10,
          life: 0.7,
          jitter: 1,
        });
        this.shake = Math.max(this.shake, 0.4);
        if (navigator.vibrate) navigator.vibrate(25);
      }
    }
    this.orbAcc += dz;
    if (this.orbAcc > this.nextOrb) {
      this.orbAcc = 0;
      this.nextOrb = rand(230, 420);
      const slot = this.orbs.find((o) => !o.active);
      if (slot) {
        const spawnZ = -(this.scene.fog.far * 0.8);
        const free = [];
        for (let i = 0; i < LANES; i++) if (this._laneFree(i, spawnZ, 48, null)) free.push(i);
        if (free.length) {
          slot.active = true;
          slot.x = laneX(free[(Math.random() * free.length) | 0]);
          slot.z = spawnZ;
          slot.mesh.visible = true;
          slot.mesh.position.set(slot.x, 1.4, slot.z);
        }
      }
    }
  }

  /* -------------------------------------------------------------------- HUD */
  _syncShields() {
    if (!this.ui.shields) return;
    for (let i = 0; i < 3; i++) {
      const el = this.ui.shields[i];
      if (!el) continue;
      const on = i < this.shields;
      if (el.classList.contains("off") === on) el.classList.toggle("off", !on);
      if (!on) el.classList.add("off");
      else el.classList.remove("off");
    }
  }

  _pushHud(force) {
    const u = this.ui;
    if (!u.score) return;
    const s = Math.floor(this.score);
    if (force || s !== this._lastScore) {
      u.score.textContent = s.toLocaleString("en-US");
      this._lastScore = s;
    }
    const d = Math.floor(this.distance);
    if (force || d !== this._lastDist) {
      u.dist.textContent = fmtDistance(d);
      this._lastDist = d;
    }
    const kmh = Math.round(this.speed * 2.2);
    if (force || kmh !== this._lastKmh) {
      u.speed.textContent = String(kmh);
      const p = clamp(this.speed / 172, 0, 1);
      if (u.arc) u.arc.style.strokeDasharray = `${(p * 66).toFixed(1)} 100`;
      if (u.needle) u.needle.style.transform = `rotate(${(-118 + p * 236).toFixed(1)}deg)`;
      this._lastKmh = kmh;
    }
    const m = this.mult;
    if (force || m !== this._lastMult) {
      const txt = "x" + (Math.round(m * 100) / 100).toFixed(2).replace(/\.?0+$/, "");
      u.mult.textContent = txt;
      u.mult.parentElement.classList.toggle("hot", m > 1.01);
      this._lastMult = m;
    }
    if (force || this.level !== this._lastLvl) {
      u.level.textContent = String(this.level);
      this._lastLvl = this.level;
    }
    if (u.gear && (force || this.gear !== this._lastGear)) {
      u.gear.textContent = this.speed < 12 ? "N" : String(this.gear);
      u.gear.parentElement.classList.remove("shift");
      void u.gear.parentElement.offsetWidth;
      u.gear.parentElement.classList.add("shift");
      this._lastGear = this.gear;
    }
    if (u.high && force) {
      u.high.textContent = fmtDistance(bestDistance());
    }
    if (u.boost) {
      const b = clamp(this.boost / 2.4, 0, 1);
      if (force || Math.abs(b - (this._lastBoost || 0)) > 0.02) {
        u.boost.style.transform = `scaleX(${b.toFixed(2)})`;
        this._lastBoost = b;
      }
    }
  }

  _toast(text, cls) {
    const layer = this.toastLayer;
    if (!layer) return;
    if (layer.childElementCount > 6) layer.removeChild(layer.firstChild);
    const el = document.createElement("div");
    el.className = "toast " + (cls || "");
    el.textContent = text;
    layer.appendChild(el);
    setTimeout(() => {
      if (el.parentNode === layer) layer.removeChild(el);
    }, 1000);
  }
}
