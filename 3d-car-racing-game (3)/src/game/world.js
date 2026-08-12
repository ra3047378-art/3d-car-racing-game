/**
 * NEON RUSH — world builder (road, scenery, sky, cars)
 * Everything is low-poly + instanced so it stays at 60fps on phones.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export const LANES = 5;
export const LANE_W = 4.4;
export const ROAD_W = LANES * LANE_W;
export const HALF_ROAD = ROAD_W / 2;
export const laneX = (i) => (i - (LANES - 1) / 2) * LANE_W;

const TILE = 24; // road texture tile length in world units
const ROAD_LEN = 620;

/* -------------------------------------------------------------------------- */
/*                                 utilities                                  */
/* -------------------------------------------------------------------------- */

function tint(geo, hex) {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    arr[i * 3] = c.r;
    arr[i * 3 + 1] = c.g;
    arr[i * 3 + 2] = c.b;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  return geo;
}

function box(w, h, d, x, y, z, color) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return tint(g, color);
}

function cyl(r1, r2, h, seg, x, y, z, color, axis) {
  const g = new THREE.CylinderGeometry(r1, r2, h, seg);
  if (axis === "x") g.rotateZ(Math.PI / 2);
  g.translate(x, y, z);
  return tint(g, color);
}

/**
 * Same strictness rules as car.js: identical attribute sets, and all-indexed
 * or all-non-indexed. Normalise before merging so a single non-indexed source
 * can never return null and take the whole scene down.
 */
const MERGE_ATTRS = ["position", "normal", "uv", "color"];

function normalizeGeo(g) {
  if (!g || !g.attributes || !g.attributes.position) return null;
  const n = g.attributes.position.count;
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  if (!g.attributes.color) tint(g, 0xffffff);
  for (const k of Object.keys(g.attributes)) {
    if (MERGE_ATTRS.indexOf(k) === -1) g.deleteAttribute(k);
  }
  g.morphAttributes = {};
  g.clearGroups();
  if (g.index === null) {
    const arr = n > 65535 ? new Uint32Array(n) : new Uint16Array(n);
    for (let i = 0; i < n; i++) arr[i] = i;
    g.setIndex(new THREE.BufferAttribute(arr, 1));
  }
  return g;
}

function emptyGeo() {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([], 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute([], 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute([], 2));
  g.setAttribute("color", new THREE.Float32BufferAttribute([], 3));
  g.setIndex([]);
  return g;
}

function merge(list) {
  const ok = [];
  for (const raw of list || []) {
    const g = normalizeGeo(raw);
    if (g) ok.push(g);
  }
  if (!ok.length) return emptyGeo();
  if (ok.length === 1) return ok[0];
  let merged = null;
  try {
    merged = mergeGeometries(ok, false);
  } catch (e) {
    merged = null;
  }
  if (!merged) {
    let flat = null;
    try {
      flat = ok.map((g) => g.toNonIndexed());
      merged = mergeGeometries(flat, false);
    } catch (e) {
      merged = null;
    }
    if (flat) flat.forEach((f) => f !== merged && f.dispose());
  }
  if (!merged) {
    console.warn("[world] geometry merge failed — falling back to first part");
    for (let i = 1; i < ok.length; i++) ok[i].dispose();
    return ok[0];
  }
  ok.forEach((g) => g.dispose());
  return merged;
}

function lerpColor(out, a, b, t) {
  out.setRGB(a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t);
  return out;
}

/* -------------------------------------------------------------------------- */
/*                                  textures                                  */
/* -------------------------------------------------------------------------- */

function roadTexture() {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 512;
  const x = c.getContext("2d");
  x.fillStyle = "#2b2b36";
  x.fillRect(0, 0, 256, 512);
  // asphalt grain
  for (let i = 0; i < 2400; i++) {
    const v = 30 + Math.random() * 34;
    x.fillStyle = `rgba(${v},${v},${v + 8},${0.25 + Math.random() * 0.4})`;
    x.fillRect(Math.random() * 256, Math.random() * 512, 2, 2);
  }
  // darker tyre tracks in each lane
  x.fillStyle = "rgba(0,0,0,0.16)";
  for (let l = 0; l < LANES; l++) {
    const cx = (l + 0.5) * (256 / LANES);
    x.fillRect(cx - 13, 0, 9, 512);
    x.fillRect(cx + 5, 0, 9, 512);
  }
  // outer solid lines
  x.fillStyle = "#f4f7ff";
  x.fillRect(3, 0, 7, 512);
  x.fillRect(246, 0, 7, 512);
  // dashed lane separators
  for (let l = 1; l < LANES; l++) {
    const cx = l * (256 / LANES) - 2.5;
    for (let d = 0; d < 2; d++) {
      x.fillStyle = "rgba(244,247,255,0.92)";
      x.fillRect(cx, d * 256 + 30, 5, 150);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1, ROAD_LEN / TILE);
  return t;
}

function windowTextures() {
  const w = 128;
  const h = 256;
  const wall = document.createElement("canvas");
  wall.width = w;
  wall.height = h;
  const a = wall.getContext("2d");
  a.fillStyle = "#8f96b5";
  a.fillRect(0, 0, w, h);
  const emis = document.createElement("canvas");
  emis.width = w;
  emis.height = h;
  const b = emis.getContext("2d");
  b.fillStyle = "#000";
  b.fillRect(0, 0, w, h);
  const cols = 4;
  const rows = 10;
  for (let r = 0; r < rows; r++) {
    for (let cIdx = 0; cIdx < cols; cIdx++) {
      const px = 10 + cIdx * ((w - 20) / cols);
      const py = 8 + r * ((h - 16) / rows);
      const pw = (w - 20) / cols - 8;
      const ph = (h - 16) / rows - 9;
      a.fillStyle = "#39405e";
      a.fillRect(px, py, pw, ph);
      if (Math.random() > 0.42) {
        const warm = Math.random() > 0.25;
        b.fillStyle = warm ? "#ffd89a" : "#9fe8ff";
        b.globalAlpha = 0.55 + Math.random() * 0.45;
        b.fillRect(px, py, pw, ph);
        b.globalAlpha = 1;
      }
    }
  }
  const mkTex = (canvas) => {
    const t = new THREE.CanvasTexture(canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  };
  return { map: mkTex(wall), emissiveMap: mkTex(emis) };
}

export /** streaky vertical smears used for the wet-asphalt sheen overlay */
function wetTexture() {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 512;
  const x = c.getContext("2d");
  x.fillStyle = "#000";
  x.fillRect(0, 0, 128, 512);
  for (let i = 0; i < 90; i++) {
    const w = 1 + Math.random() * 7;
    const h = 60 + Math.random() * 260;
    const px = Math.random() * 128;
    const py = Math.random() * 512;
    const g = x.createLinearGradient(0, py, 0, py + h);
    const a = 0.06 + Math.random() * 0.22;
    g.addColorStop(0, "rgba(255,255,255,0)");
    g.addColorStop(0.5, `rgba(200,225,255,${a})`);
    g.addColorStop(1, "rgba(255,255,255,0)");
    x.fillStyle = g;
    x.fillRect(px, py, w, h);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(2, 8);
  return t;
}

function blobTextureImpl() {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const x = c.getContext("2d");
  const g = x.createRadialGradient(32, 32, 2, 32, 32, 31);
  g.addColorStop(0, "rgba(0,0,0,0.75)");
  g.addColorStop(0.6, "rgba(0,0,0,0.32)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

let _blob = null;
export function blobTexture() {
  if (!_blob) _blob = blobTextureImpl();
  return _blob;
}

export function glowTexture(inner = "rgba(255,255,255,1)", outer = "rgba(255,255,255,0)") {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const x = c.getContext("2d");
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, inner);
  g.addColorStop(0.35, "rgba(255,255,255,0.45)");
  g.addColorStop(1, outer);
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

/* -------------------------------------------------------------------------- */
/*                              scenery geometry                              */
/* -------------------------------------------------------------------------- */

/** tall palm — trunk segments arcing over, plus drooping fronds */
function palmGeo(low) {
  const parts = [];
  const seg = low ? 5 : 7;
  const H = 8.5;
  const lean = 0.55;
  const N = low ? 5 : 7;
  for (let i = 0; i < N; i++) {
    const f = i / N;
    const y = f * H;
    const r = 0.3 - f * 0.16;
    const g = new THREE.CylinderGeometry(r * 0.88, r, H / N + 0.06, seg);
    g.translate(lean * f * f, y + H / N / 2, 0);
    parts.push(tint(g, 0x8a7355 + (i % 2 ? 0x060606 : 0)));
  }
  const topX = lean;
  const fronds = low ? 6 : 9;
  for (let i = 0; i < fronds; i++) {
    const a = (i / fronds) * Math.PI * 2;
    const g = new THREE.ConeGeometry(0.42, 3.5, 4, 1, true);
    g.scale(1, 1, 0.16);
    g.rotateX(Math.PI / 2);
    g.rotateZ(-0.5 - Math.random() * 0.35);
    g.translate(0, -0.15, 1.55);
    g.rotateY(a);
    g.translate(topX, H + 0.15, 0);
    parts.push(tint(g, i % 2 ? 0x3f8a3c : 0x50a548));
  }
  parts.push(tint(new THREE.SphereGeometry(0.34, 6, 4).translate(topX, H + 0.1, 0), 0x6b5a3a));
  return merge(parts);
}

/** roadside speed-limit / direction sign on a pole */
function signGeo(low) {
  const parts = [];
  parts.push(cyl(0.09, 0.11, 4.4, low ? 5 : 7, 0, 2.2, 0, 0x8d949f));
  parts.push(box(1.9, 1.15, 0.09, -0.95, 3.9, 0, 0x1c6b3a));
  parts.push(box(1.78, 1.03, 0.03, -0.95, 3.9, 0.07, 0x2a8a4c));
  for (let i = 0; i < 3; i++) parts.push(box(1.2 - i * 0.24, 0.11, 0.03, -1.05, 4.2 - i * 0.3, 0.1, 0xe8f2ea));
  return merge(parts);
}

/** overhead gantry spanning the carriageway with two exit boards */
function gantryGeo(low) {
  const parts = [];
  const span = ROAD_W + 8;
  const seg = low ? 5 : 7;
  for (const sx of [-1, 1]) {
    parts.push(cyl(0.19, 0.24, 8.4, seg, sx * (HALF_ROAD + 3.4), 4.2, 0, 0x9aa2ad));
    parts.push(box(1.1, 0.3, 1.1, sx * (HALF_ROAD + 3.4), 0.15, 0, 0x6f7681));
  }
  parts.push(cyl(0.16, 0.16, span, seg, 0, 8.3, 0, 0x9aa2ad, "x"));
  parts.push(cyl(0.13, 0.13, span, seg, 0, 7.5, 0, 0x8b939e, "x"));
  for (let i = -3; i <= 3; i++) parts.push(box(0.09, 0.86, 0.09, i * 2.6, 7.9, 0, 0x8b939e));
  for (const sx of [-1, 1]) {
    parts.push(box(6.2, 2.5, 0.14, sx * 4.0, 6.1, 0, 0x1c6b3a));
    parts.push(box(5.9, 2.24, 0.05, sx * 4.0, 6.1, 0.1, 0x2a8a4c));
    parts.push(box(4.4, 0.19, 0.04, sx * 4.0, 6.55, 0.14, 0xeaf4ec));
    parts.push(box(3.1, 0.19, 0.04, sx * 4.0 - 0.6, 6.1, 0.14, 0xeaf4ec));
    parts.push(box(1.3, 0.6, 0.04, sx * 4.0 + 1.9, 5.5, 0.14, 0xeaf4ec));
  }
  return merge(parts);
}

/* -------------------------------------------------------------------------- */
/*                               day/night cycle                              */
/* -------------------------------------------------------------------------- */

const KEYS = [
  { t: 0.0, top: 0x2f7fd4, bot: 0xd3ecff, fog: 0xbcd9f2, hemiS: 0xcfe8ff, hemiG: 0x64744c, dir: 0xfff5dd, dirI: 1.3, amb: 0.5, night: 0, sky: 0.62, sun: 0xfff4cb },
  { t: 0.26, top: 0x3d2a72, bot: 0xff9a54, fog: 0xa96f70, hemiS: 0xffb98a, hemiG: 0x5a4340, dir: 0xffa563, dirI: 1.0, amb: 0.42, night: 0.28, sky: 0.2, sun: 0xff9a4e },
  { t: 0.4, top: 0x160d33, bot: 0x6a2360, fog: 0x452050, hemiS: 0x6f4a8f, hemiG: 0x2a2038, dir: 0xff7a5c, dirI: 0.5, amb: 0.3, night: 0.72, sky: 0.05, sun: 0xff5a3c },
  { t: 0.6, top: 0x04030e, bot: 0x160e35, fog: 0x0a0820, hemiS: 0x2b3a6b, hemiG: 0x0f1024, dir: 0x8fa8ff, dirI: 0.22, amb: 0.22, night: 1, sky: 0.5, sun: 0xdfe8ff },
  { t: 0.86, top: 0x241b52, bot: 0xff9d78, fog: 0x7d5f86, hemiS: 0xffc3a1, hemiG: 0x453a48, dir: 0xffc59b, dirI: 0.75, amb: 0.38, night: 0.3, sky: 0.18, sun: 0xffd0a0 },
  { t: 1.0, top: 0x2f7fd4, bot: 0xd3ecff, fog: 0xbcd9f2, hemiS: 0xcfe8ff, hemiG: 0x64744c, dir: 0xfff5dd, dirI: 1.3, amb: 0.5, night: 0, sky: 0.62, sun: 0xfff4cb },
];
const KEY_COLORS = KEYS.map((k) => ({
  top: new THREE.Color(k.top),
  bot: new THREE.Color(k.bot),
  fog: new THREE.Color(k.fog),
  hemiS: new THREE.Color(k.hemiS),
  hemiG: new THREE.Color(k.hemiG),
  dir: new THREE.Color(k.dir),
  sun: new THREE.Color(k.sun),
}));

/* -------------------------------------------------------------------------- */
/*                                   World                                    */
/* -------------------------------------------------------------------------- */

export class World {
  constructor(scene, lowSpec) {
    this.scene = scene;
    this.low = lowSpec;
    this.night = 0;
    this._c = new THREE.Color();
    this._d = new THREE.Object3D();

    const far = lowSpec ? 235 : 300;
    scene.fog = new THREE.Fog(0xbcd9f2, 45, far);
    this.far = far;

    /* ------------------------------- lighting ------------------------------ */
    this.hemi = new THREE.HemisphereLight(0xcfe8ff, 0x64744c, 1.0);
    scene.add(this.hemi);
    this.dir = new THREE.DirectionalLight(0xfff5dd, 1.3);
    this.dir.position.set(-46, 64, 18);
    this.dir.target.position.set(0, 0, -34);
    scene.add(this.dir);
    scene.add(this.dir.target);
    this.amb = new THREE.AmbientLight(0xffffff, 0.5);
    scene.add(this.amb);

    /* --------------------------------- sky --------------------------------- */
    this.skyMat = new THREE.ShaderMaterial({
      uniforms: {
        topColor: { value: new THREE.Color(0x2f7fd4) },
        botColor: { value: new THREE.Color(0xd3ecff) },
      },
      vertexShader: `varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `uniform vec3 topColor; uniform vec3 botColor; varying vec3 vP;
        void main(){ float h = normalize(vP).y; float k = clamp(pow(max(h,0.0),0.5),0.0,1.0); gl_FragColor = vec4(mix(botColor, topColor, k),1.0); }`,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(700, 20, 12), this.skyMat);
    sky.renderOrder = -10;
    scene.add(sky);

    // stars
    const starCount = lowSpec ? 260 : 520;
    const sp = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const y = Math.random() * 0.85 + 0.08;
      const r = Math.sqrt(1 - y * y);
      sp[i * 3] = Math.cos(a) * r * 640;
      sp[i * 3 + 1] = y * 640;
      sp[i * 3 + 2] = Math.sin(a) * r * 640;
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.BufferAttribute(sp, 3));
    this.starMat = new THREE.PointsMaterial({
      color: 0xffffff,
      size: 2.4,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
    });
    this.stars = new THREE.Points(sg, this.starMat);
    scene.add(this.stars);

    // sun / moon
    this.sunMat = new THREE.MeshBasicMaterial({
      map: glowTexture(),
      color: 0xfff4cb,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    this.sun = new THREE.Mesh(new THREE.PlaneGeometry(150, 150), this.sunMat);
    this.sun.position.set(-150, 120, -560);
    scene.add(this.sun);

    /* -------------------------------- ground -------------------------------- */
    this.groundMat = new THREE.MeshLambertMaterial({ color: 0x4b6b3a });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(1600, ROAD_LEN + 400), this.groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(0, -0.06, -ROAD_LEN / 2 + 60);
    scene.add(ground);
    this.ground = ground;

    /* --------------------------------- road --------------------------------- */
    this.roadTex = roadTexture();
    const roadMat = new THREE.MeshLambertMaterial({ map: this.roadTex });
    this.roadMat = roadMat;
    const road = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_W, ROAD_LEN), roadMat);
    road.rotation.x = -Math.PI / 2;
    road.position.set(0, 0, -ROAD_LEN / 2 + 60);
    scene.add(road);
    this.road = road;

    // shoulders
    this.shoulderMat = new THREE.MeshLambertMaterial({ color: 0x3a3a48 });
    for (const s of [-1, 1]) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(3.2, ROAD_LEN), this.shoulderMat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(s * (HALF_ROAD + 1.6), -0.02, -ROAD_LEN / 2 + 60);
      scene.add(m);
    }

    // wet-asphalt sheen: additive streaks that scroll with the road
    this.wetTex = wetTexture();
    this.wetMat = new THREE.MeshBasicMaterial({
      map: this.wetTex,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const wet = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_W + 6, ROAD_LEN), this.wetMat);
    wet.rotation.x = -Math.PI / 2;
    wet.position.set(0, 0.012, -ROAD_LEN / 2 + 60);
    wet.renderOrder = 1;
    scene.add(wet);
    this.wet = 0;

    // neon edge strips
    this.edgeMats = [];
    for (const s of [-1, 1]) {
      const mat = new THREE.MeshBasicMaterial({
        color: s < 0 ? 0x25e6ff : 0xff2fb8,
        transparent: true,
        opacity: 0.25,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: true,
      });
      this.edgeMats.push(mat);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(0.55, ROAD_LEN), mat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(s * (HALF_ROAD - 0.1), 0.03, -ROAD_LEN / 2 + 60);
      scene.add(m);
    }

    // guard rails
    this.railMat = new THREE.MeshLambertMaterial({ color: 0x9aa3bb });
    for (const s of [-1, 1]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.7, ROAD_LEN), this.railMat);
      m.position.set(s * (HALF_ROAD + 3.1), 0.75, -ROAD_LEN / 2 + 60);
      scene.add(m);
    }

    this._buildScenery();
  }

  _buildScenery() {
    const low = this.low;
    const d = this._d;

    /* --------------------------------- trees -------------------------------- */
    const treeGeo = merge([
      cyl(0.28, 0.36, 2.4, 6, 0, 1.2, 0, 0x6b5236),
      cyl(0.01, 1.75, 3.6, 7, 0, 3.9, 0, 0x4a9e5a),
      cyl(0.01, 1.25, 2.7, 7, 0, 5.9, 0, 0x5cb86a),
    ]);
    this.treeCount = low ? 34 : 56;
    this.treeSpan = 340;
    this.trees = new THREE.InstancedMesh(
      treeGeo,
      new THREE.MeshLambertMaterial({ vertexColors: true }),
      this.treeCount
    );
    this.trees.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.treeData = [];
    for (let i = 0; i < this.treeCount; i++) {
      const it = { x: 0, z: -(i / this.treeCount) * this.treeSpan, s: 1, r: 0, c: new THREE.Color() };
      this._randTree(it);
      this.treeData.push(it);
      this.trees.setColorAt(i, it.c);
    }
    this.scene.add(this.trees);

    /* ------------------------------- buildings ------------------------------ */
    const wt = windowTextures();
    this.buildMat = new THREE.MeshLambertMaterial({
      map: wt.map,
      emissiveMap: wt.emissiveMap,
      emissive: new THREE.Color(0xffc98a),
      emissiveIntensity: 0,
    });
    const bgeo = new THREE.BoxGeometry(1, 1, 1);
    bgeo.translate(0, 0.5, 0);
    this.buildCount = low ? 22 : 34;
    this.buildSpan = 460;
    this.buildings = new THREE.InstancedMesh(bgeo, this.buildMat, this.buildCount);
    this.buildings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.buildData = [];
    for (let i = 0; i < this.buildCount; i++) {
      const it = { x: 0, z: -(i / this.buildCount) * this.buildSpan, w: 10, h: 20, dp: 10, c: new THREE.Color() };
      this._randBuilding(it);
      this.buildData.push(it);
      this.buildings.setColorAt(i, it.c);
    }
    this.scene.add(this.buildings);

    /* -------------------------------- lamps --------------------------------- */
    const lampGeo = merge([
      cyl(0.14, 0.18, 7.4, 6, 0, 3.7, 0, 0x6d7488),
      box(1.9, 0.18, 0.18, 0.9, 7.3, 0, 0x6d7488),
      box(0.9, 0.2, 0.5, 1.68, 7.1, 0, 0x2f3446),
    ]);
    this.lampPairs = low ? 8 : 11;
    this.lampSpacing = 30;
    this.lampSpan = this.lampPairs * this.lampSpacing;
    const lampCount = this.lampPairs * 2;
    this.lamps = new THREE.InstancedMesh(lampGeo, new THREE.MeshLambertMaterial({ vertexColors: true }), lampCount);
    this.lamps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.lamps);

    this.bulbMat = new THREE.MeshBasicMaterial({
      map: glowTexture("rgba(255,236,190,1)"),
      color: 0xffe6a8,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const bulbGeo = new THREE.PlaneGeometry(4.2, 4.2);
    this.bulbs = new THREE.InstancedMesh(bulbGeo, this.bulbMat, lampCount);
    this.bulbs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.bulbs);

    this.poolMat = new THREE.MeshBasicMaterial({
      map: glowTexture("rgba(255,225,170,0.85)"),
      color: 0xffd899,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.pools = new THREE.InstancedMesh(new THREE.PlaneGeometry(16, 22), this.poolMat, lampCount);
    this.pools.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.pools);

    for (const m of [this.trees, this.buildings, this.lamps, this.bulbs, this.pools]) {
      m.frustumCulled = false;
    }

    /* --------------------------- palms & road signs -------------------------- */
    this.palmCount = low ? 12 : 20;
    this.palmSpan = 300;
    this.palms = new THREE.InstancedMesh(
      palmGeo(low),
      new THREE.MeshLambertMaterial({ vertexColors: true }),
      this.palmCount
    );
    this.palms.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.palms.frustumCulled = false;
    this.palmData = [];
    for (let i = 0; i < this.palmCount; i++) {
      const it = { x: 0, z: -(i / this.palmCount) * this.palmSpan, s: 1, r: 0 };
      this._randPalm(it);
      this.palmData.push(it);
    }
    this.scene.add(this.palms);

    this.signCount = low ? 4 : 6;
    this.signSpan = 260;
    this.signs = new THREE.InstancedMesh(
      signGeo(low),
      new THREE.MeshLambertMaterial({ vertexColors: true }),
      this.signCount
    );
    this.signs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.signs.frustumCulled = false;
    this.signData = [];
    for (let i = 0; i < this.signCount; i++) {
      this.signData.push({ z: -(i / this.signCount) * this.signSpan, side: i % 2 ? 1 : -1 });
    }
    this.scene.add(this.signs);

    this.gantryCount = 2;
    this.gantrySpan = 420;
    this.gantries = new THREE.InstancedMesh(
      gantryGeo(low),
      new THREE.MeshLambertMaterial({ vertexColors: true }),
      this.gantryCount
    );
    this.gantries.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.gantries.frustumCulled = false;
    this.gantryData = [];
    for (let i = 0; i < this.gantryCount; i++) this.gantryData.push({ z: -140 - (i / this.gantryCount) * this.gantrySpan });
    this.scene.add(this.gantries);

    this.lampData = [];
    for (let i = 0; i < this.lampPairs; i++) {
      this.lampData.push({ z: -i * this.lampSpacing });
    }
    // initial placement
    for (let i = 0; i < this.lampPairs; i++) {
      for (let s = 0; s < 2; s++) {
        const idx = i * 2 + s;
        const sx = s === 0 ? -1 : 1;
        d.position.set(sx * (HALF_ROAD + 4.2), 0, this.lampData[i].z);
        d.rotation.set(0, sx > 0 ? 0 : Math.PI, 0);
        d.scale.set(1, 1, 1);
        d.updateMatrix();
        this.lamps.setMatrixAt(idx, d.matrix);
      }
    }
    this.trees.instanceMatrix.needsUpdate = true;
  }

  /** real-time shadow casting for the cars (desktop only) */
  enableShadows() {
    const d = this.dir;
    d.castShadow = true;
    const c = d.shadow.camera;
    c.left = -32;
    c.right = 32;
    c.top = 64;
    c.bottom = -64;
    c.near = 20;
    c.far = 190;
    c.updateProjectionMatrix();
    d.shadow.mapSize.set(1024, 1024);
    d.shadow.bias = -0.0009;
    d.shadow.normalBias = 0.03;
    this.road.receiveShadow = true;
    this.ground.receiveShadow = true;
  }

  _randPalm(it) {
    const side = Math.random() > 0.5 ? 1 : -1;
    it.x = side * (HALF_ROAD + 7 + Math.random() * 16);
    it.s = 0.72 + Math.random() * 0.5;
    it.r = Math.random() * Math.PI * 2;
  }

  _randTree(it) {
    const side = Math.random() > 0.5 ? 1 : -1;
    it.x = side * (HALF_ROAD + 6 + Math.random() * 26);
    it.s = 0.7 + Math.random() * 0.9;
    it.r = Math.random() * Math.PI;
    const g = 0.72 + Math.random() * 0.34;
    it.c.setRGB(g * (0.6 + Math.random() * 0.32), g, g * (0.5 + Math.random() * 0.25));
  }

  _randBuilding(it) {
    const side = Math.random() > 0.5 ? 1 : -1;
    it.x = side * (HALF_ROAD + 40 + Math.random() * 90);
    it.w = 9 + Math.random() * 16;
    it.dp = 9 + Math.random() * 16;
    it.h = 14 + Math.random() * 62;
    const b = 0.45 + Math.random() * 0.4;
    it.c.setRGB(b * (0.75 + Math.random() * 0.35), b * 0.82, b * (0.95 + Math.random() * 0.3));
  }

  /** advance the world by dz metres */
  update(dz) {
    const d = this._d;
    // road markings scroll
    this.roadTex.offset.y = (this.roadTex.offset.y + dz / TILE) % 1;
    if (this.wet > 0.005) this.wetTex.offset.y = (this.wetTex.offset.y + dz / 90) % 1;

    // palms
    for (let i = 0; i < this.palmCount; i++) {
      const it = this.palmData[i];
      it.z += dz;
      if (it.z > 45) {
        it.z -= this.palmSpan;
        this._randPalm(it);
      }
      d.position.set(it.x, 0, it.z);
      d.rotation.set(0, it.r, 0);
      d.scale.setScalar(it.s);
      d.updateMatrix();
      this.palms.setMatrixAt(i, d.matrix);
    }
    this.palms.instanceMatrix.needsUpdate = true;

    // road signs
    for (let i = 0; i < this.signCount; i++) {
      const it = this.signData[i];
      it.z += dz;
      if (it.z > 45) {
        it.z -= this.signSpan;
        it.side = Math.random() > 0.5 ? 1 : -1;
      }
      d.position.set(it.side * (HALF_ROAD + 5.4), 0, it.z);
      d.rotation.set(0, it.side > 0 ? 0.16 : Math.PI - 0.16, 0);
      d.scale.set(1, 1, 1);
      d.updateMatrix();
      this.signs.setMatrixAt(i, d.matrix);
    }
    this.signs.instanceMatrix.needsUpdate = true;

    // overhead gantries
    for (let i = 0; i < this.gantryCount; i++) {
      const it = this.gantryData[i];
      it.z += dz;
      if (it.z > 50) it.z -= this.gantrySpan;
      d.position.set(0, 0, it.z);
      d.rotation.set(0, 0, 0);
      d.scale.set(1, 1, 1);
      d.updateMatrix();
      this.gantries.setMatrixAt(i, d.matrix);
    }
    this.gantries.instanceMatrix.needsUpdate = true;

    // trees
    for (let i = 0; i < this.treeCount; i++) {
      const it = this.treeData[i];
      it.z += dz;
      if (it.z > 45) {
        it.z -= this.treeSpan;
        this._randTree(it);
        this.trees.setColorAt(i, it.c);
        this._treeColorDirty = true;
      }
      d.position.set(it.x, 0, it.z);
      d.rotation.set(0, it.r, 0);
      d.scale.setScalar(it.s);
      d.updateMatrix();
      this.trees.setMatrixAt(i, d.matrix);
    }
    this.trees.instanceMatrix.needsUpdate = true;
    if (this._treeColorDirty && this.trees.instanceColor) {
      this.trees.instanceColor.needsUpdate = true;
      this._treeColorDirty = false;
    }

    // buildings
    for (let i = 0; i < this.buildCount; i++) {
      const it = this.buildData[i];
      it.z += dz;
      if (it.z > 90) {
        it.z -= this.buildSpan;
        this._randBuilding(it);
        this.buildings.setColorAt(i, it.c);
        this._bColorDirty = true;
      }
      d.position.set(it.x, 0, it.z);
      d.rotation.set(0, 0, 0);
      d.scale.set(it.w, it.h, it.dp);
      d.updateMatrix();
      this.buildings.setMatrixAt(i, d.matrix);
    }
    this.buildings.instanceMatrix.needsUpdate = true;
    if (this._bColorDirty && this.buildings.instanceColor) {
      this.buildings.instanceColor.needsUpdate = true;
      this._bColorDirty = false;
    }

    // lamps
    for (let i = 0; i < this.lampPairs; i++) {
      const it = this.lampData[i];
      it.z += dz;
      if (it.z > 40) it.z -= this.lampSpan;
      for (let s = 0; s < 2; s++) {
        const idx = i * 2 + s;
        const sx = s === 0 ? -1 : 1;
        d.position.set(sx * (HALF_ROAD + 4.2), 0, it.z);
        d.rotation.set(0, sx > 0 ? 0 : Math.PI, 0);
        d.scale.set(1, 1, 1);
        d.updateMatrix();
        this.lamps.setMatrixAt(idx, d.matrix);

        d.position.set(sx * (HALF_ROAD + 2.6), 7.1, it.z);
        d.rotation.set(0, 0, 0);
        d.updateMatrix();
        this.bulbs.setMatrixAt(idx, d.matrix);

        d.position.set(sx * (HALF_ROAD + 1.4), 0.05, it.z);
        d.rotation.set(-Math.PI / 2, 0, 0);
        d.updateMatrix();
        this.pools.setMatrixAt(idx, d.matrix);
      }
    }
    this.lamps.instanceMatrix.needsUpdate = true;
    this.bulbs.instanceMatrix.needsUpdate = true;
    this.pools.instanceMatrix.needsUpdate = true;
  }

  /**
   * Wetness 0..1 — darkens the asphalt, sharpens the sheen streaks and
   * stretches every light pool into a long vertical reflection.
   */
  setWet(w) {
    this.wet = w;
    this.wetMat.opacity = w * (0.2 + this.night * 0.55);
    this._wetDirty = true;
  }

  /** phase: 0..1 (0 = noon, 0.6 = deep night) */
  setPhase(p) {
    p = ((p % 1) + 1) % 1;
    let i = 0;
    while (i < KEYS.length - 2 && p > KEYS[i + 1].t) i++;
    const a = KEYS[i];
    const b = KEYS[i + 1];
    const ca = KEY_COLORS[i];
    const cb = KEY_COLORS[i + 1];
    const t = (p - a.t) / (b.t - a.t);

    lerpColor(this.skyMat.uniforms.topColor.value, ca.top, cb.top, t);
    lerpColor(this.skyMat.uniforms.botColor.value, ca.bot, cb.bot, t);
    lerpColor(this.scene.fog.color, ca.fog, cb.fog, t);
    lerpColor(this.hemi.color, ca.hemiS, cb.hemiS, t);
    lerpColor(this.hemi.groundColor, ca.hemiG, cb.hemiG, t);
    lerpColor(this.dir.color, ca.dir, cb.dir, t);
    lerpColor(this.sunMat.color, ca.sun, cb.sun, t);
    this.dir.intensity = a.dirI + (b.dirI - a.dirI) * t;
    this.amb.intensity = a.amb + (b.amb - a.amb) * t;
    const night = a.night + (b.night - a.night) * t;
    this.night = night;
    const skyH = a.sky + (b.sky - a.sky) * t;

    this.sun.position.set(-150 + night * 260, 30 + skyH * 240, -560);
    this.sunMat.opacity = 0.55 + skyH * 0.45;
    this.starMat.opacity = Math.max(0, night * 1.1 - 0.25);
    this.buildMat.emissiveIntensity = night * 1.35;
    this.bulbMat.opacity = night * 0.85;
    const wet = this.wet;
    this.poolMat.opacity = night * (0.5 + wet * 0.75);
    this.edgeMats[0].opacity = 0.12 + night * 0.75;
    this.edgeMats[1].opacity = 0.12 + night * 0.75;
    this.groundMat.color.setRGB(
      (0.29 - night * 0.2) * (1 - wet * 0.35),
      (0.42 - night * 0.31) * (1 - wet * 0.35),
      (0.23 - night * 0.15) * (1 - wet * 0.25)
    );
    this.railMat.color.setRGB(0.6 - night * 0.35, 0.64 - night * 0.37, 0.73 - night * 0.4);
    // rain-slick tarmac goes dark and mirror-like
    const rd = 1 - wet * 0.42;
    this.roadMat.color.setRGB(rd, rd, rd * (1 + wet * 0.06));
    this.wetMat.opacity = wet * (0.18 + night * 0.5);
    this.shoulderMat.color.setRGB(0.23 * rd, 0.23 * rd, 0.28 * rd);
    return night;
  }
}

/* -------------------------------------------------------------------------- */
/*                                   rain                                     */
/* -------------------------------------------------------------------------- */

/**
 * Falling rain as GPU line segments — one draw call, no per-frame allocation.
 * Streaks are stretched along their velocity so they read as real rain rather
 * than dots, and they recycle inside a box that follows the camera.
 */
export class Rain {
  constructor(scene, low, veryLow) {
    this.n = veryLow ? 260 : low ? 420 : 900;
    this.W = 46;
    this.H = 34;
    this.D = 120;
    this.intensity = 0;
    const pos = new Float32Array(this.n * 6);
    this.pos = pos;
    this.seed = new Float32Array(this.n * 4); // x, y, z, speed
    for (let i = 0; i < this.n; i++) {
      this.seed[i * 4] = (Math.random() - 0.5) * this.W;
      this.seed[i * 4 + 1] = Math.random() * this.H;
      this.seed[i * 4 + 2] = -Math.random() * this.D;
      this.seed[i * 4 + 3] = 34 + Math.random() * 26;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    this.geo = g;
    this.mat = new THREE.LineBasicMaterial({
      color: 0xbcd8f0,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: true,
    });
    this.lines = new THREE.LineSegments(g, this.mat);
    this.lines.frustumCulled = false;
    this.lines.visible = false;
    scene.add(this.lines);
  }

  setIntensity(v) {
    this.intensity = v;
    this.mat.opacity = v * 0.55;
    this.lines.visible = v > 0.01;
  }

  update(dt, carSpeed, camZ) {
    if (this.intensity <= 0.01) return;
    const p = this.pos;
    const s = this.seed;
    // rain leans back hard at speed — classic windscreen streaking
    const lean = Math.min(carSpeed * 0.11, 12);
    for (let i = 0; i < this.n; i++) {
      const k = i * 4;
      s[k + 1] -= s[k + 3] * dt;
      s[k + 2] += carSpeed * dt * 0.55;
      if (s[k + 1] < 0) {
        s[k + 1] = this.H;
        s[k] = (Math.random() - 0.5) * this.W;
        s[k + 2] = camZ - Math.random() * this.D;
      }
      if (s[k + 2] > camZ + 12) s[k + 2] -= this.D;
      const j = i * 6;
      const len = 0.55 + s[k + 3] * 0.022;
      p[j] = s[k];
      p[j + 1] = s[k + 1];
      p[j + 2] = s[k + 2];
      p[j + 3] = s[k];
      p[j + 4] = s[k + 1] + len;
      p[j + 5] = s[k + 2] - lean * 0.1 - len * 0.35;
    }
    this.geo.attributes.position.needsUpdate = true;
  }
}

/* -------------------------------------------------------------------------- */
/*                              particle system                               */
/* -------------------------------------------------------------------------- */

export class Particles {
  /**
   * @param scene
   * @param max   pool size
   * @param opt   { soft:boolean, maxSize:number }
   *   soft = true  -> alpha blended (smoke/spray: darkens, never blooms white)
   *   soft = false -> additive (sparks, fire, nitro)
   *
   * Two safeguards stop close particles from washing out the screen:
   *  - gl_PointSize is HARD CLAMPED to uMaxSize physical pixels. Without this a
   *    quad 6 units from the camera resolved to ~400px and additive-blended the
   *    whole view white.
   *  - a near-camera fade dissolves anything that drifts inside ~5 units, so
   *    exhaust never smears across the lens.
   */
  constructor(scene, max = 340, opt) {
    opt = opt || {};
    const soft = !!opt.soft;
    this.soft = soft;
    this.max = max;
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.siz = new Float32Array(max);
    this.alp = new Float32Array(max);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.base = new Float32Array(max * 3);
    this.baseA = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.head = 0;
    for (let i = 0; i < max; i++) this.pos[i * 3 + 1] = -999;

    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute("pcolor", new THREE.BufferAttribute(this.col, 3));
    g.setAttribute("psize", new THREE.BufferAttribute(this.siz, 1));
    g.setAttribute("palpha", new THREE.BufferAttribute(this.alp, 1));
    const m = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: soft ? THREE.NormalBlending : THREE.AdditiveBlending,
      uniforms: {
        uScale: { value: 340 },
        uMaxSize: { value: soft ? 46 : 74 },
        uNear: { value: soft ? 6.5 : 4.0 },
      },
      vertexShader: `
        uniform float uScale; uniform float uMaxSize; uniform float uNear;
        attribute vec3 pcolor; attribute float psize; attribute float palpha;
        varying vec3 vC; varying float vA;
        void main(){
          vC = pcolor;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float dist = max(-mv.z, 0.001);
          // hard clamp: a single particle can never cover the screen
          gl_PointSize = min(psize * (uScale / max(dist, 1.0)), uMaxSize);
          // dissolve anything drifting into the camera's face
          vA = palpha * smoothstep(0.0, uNear, dist);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        varying vec3 vC; varying float vA;
        void main(){
          vec2 d = gl_PointCoord - vec2(0.5);
          float r = dot(d, d);
          if (r > 0.25) discard;
          float a = smoothstep(0.25, 0.02, r) * vA;
          if (a < 0.004) discard;
          gl_FragColor = vec4(vC, a);
        }`,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    this.points.renderOrder = soft ? 4 : 5;
    this.geo = g;
    this.mat = m;
    scene.add(this.points);
  }

  setScale(s) {
    this.mat.uniforms.uScale.value = s;
    // keep the pixel clamp proportional to the render resolution
    const k = Math.max(1, s / 340);
    this.mat.uniforms.uMaxSize.value = (this.soft ? 46 : 74) * k;
  }

  emit(x, y, z, count, opt) {
    const o = opt || {};
    const spread = o.spread || 6;
    const up = o.up || 4;
    const life = o.life || 0.6;
    const size = o.size || 7;
    const c = o.color || [1, 0.8, 0.3];
    const fwd = o.fwd || 0;
    const alpha = o.alpha === undefined ? 1 : o.alpha;
    for (let k = 0; k < count; k++) {
      const i = this.head;
      this.head = (this.head + 1) % this.max;
      this.pos[i * 3] = x + (Math.random() - 0.5) * (o.jitter || 0.6);
      this.pos[i * 3 + 1] = y + (Math.random() - 0.5) * (o.jitter || 0.6);
      this.pos[i * 3 + 2] = z + (Math.random() - 0.5) * (o.jitter || 0.6);
      this.vel[i * 3] = (Math.random() - 0.5) * spread;
      this.vel[i * 3 + 1] = Math.random() * up;
      this.vel[i * 3 + 2] = (Math.random() - 0.5) * spread + fwd;
      const l = life * (0.6 + Math.random() * 0.7);
      this.life[i] = l;
      this.maxLife[i] = l;
      this.grav[i] = o.gravity === undefined ? -9 : o.gravity;
      const v = 0.75 + Math.random() * 0.5;
      this.base[i * 3] = c[0] * v;
      this.base[i * 3 + 1] = c[1] * v;
      this.base[i * 3 + 2] = c[2] * v;
      this.baseA[i] = alpha * (0.7 + Math.random() * 0.45);
      this.siz[i] = size * (0.6 + Math.random() * 0.8);
      this.alp[i] = 0;
    }
  }

  update(dt, worldDz) {
    let alive = false;
    for (let i = 0; i < this.max; i++) {
      if (this.life[i] <= 0) continue;
      alive = true;
      this.life[i] -= dt;
      const f = Math.max(this.life[i] / this.maxLife[i], 0);
      this.vel[i * 3 + 1] += this.grav[i] * dt;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt + worldDz;
      if (this.pos[i * 3 + 1] < 0.05) {
        this.pos[i * 3 + 1] = 0.05;
        this.vel[i * 3 + 1] *= -0.35;
        this.vel[i * 3] *= 0.7;
      }
      const e = f * f;
      if (this.soft) {
        // Smoke keeps its colour and fades via ALPHA only, so it dissipates
        // instead of blooming. Puffs also grow slightly as they disperse.
        this.col[i * 3] = this.base[i * 3];
        this.col[i * 3 + 1] = this.base[i * 3 + 1];
        this.col[i * 3 + 2] = this.base[i * 3 + 2];
        // quick fade-in, then a fast ease-out so nothing lingers on screen
        const fadeIn = Math.min(1, (1 - f) * 6);
        this.alp[i] = this.baseA[i] * e * fadeIn;
      } else {
        this.col[i * 3] = this.base[i * 3] * e;
        this.col[i * 3 + 1] = this.base[i * 3 + 1] * e;
        this.col[i * 3 + 2] = this.base[i * 3 + 2] * e;
        this.alp[i] = this.baseA[i];
      }
      if (this.life[i] <= 0) {
        this.pos[i * 3 + 1] = -999;
        this.alp[i] = 0;
        this.col[i * 3] = this.col[i * 3 + 1] = this.col[i * 3 + 2] = 0;
      }
    }
    if (alive || this._wasAlive) {
      this.geo.attributes.position.needsUpdate = true;
      this.geo.attributes.pcolor.needsUpdate = true;
      this.geo.attributes.psize.needsUpdate = true;
      this.geo.attributes.palpha.needsUpdate = true;
    }
    this._wasAlive = alive;
  }
}
