/**
 * NEON RUSH — vehicle models & garage
 *
 * Real 3D geometry only. Bodies are lofted super-elliptical surfaces so they
 * get true sports-car curvature (pinched sills, flared shoulders, tumblehome),
 * then dressed with bumpers, splitters, diffusers, LED lamps, mirrors, glass,
 * cabins and multi-part wheels.
 *
 * Performance
 * -----------
 *  - Geometry is built lazily ONCE per car model and shared by all instances.
 *  - A car = 4 merged meshes (paint / trim / glass / lamps) + glow quads.
 *  - Traffic wheels are baked into the trim merge (3D, zero extra draw calls);
 *    only the player gets 4 articulated wheels (spin + steer).
 *  - Reflections use a small procedural PMREM env (256x128) — offline, no HDR.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { glowTexture, blobTexture } from "./world.js";

/* -------------------------------------------------------------------------- */
/*                              geometry helpers                              */
/* -------------------------------------------------------------------------- */

/**
 * mergeGeometries() is strict: every input must expose the *same* attribute
 * set AND they must either all be indexed or all be non-indexed. Three's
 * primitives (Box/Cylinder/Torus/Lathe/Circle) and our loft() are indexed,
 * but RoundedBoxGeometry is NOT (it nulls its index in the constructor).
 * Mixing them made mergeGeometries return null, which then blew up on
 * `.clone()`. normalize() removes both classes of mismatch.
 */
const MERGE_ATTRS = ["position", "normal", "uv", "color"];

function ensure(g) {
  if (!g || !g.attributes || !g.attributes.position) return null;
  const n = g.attributes.position.count;
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  if (!g.attributes.color) g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
  // strip anything else (uv1, tangent, skinIndex…) so the attribute sets match
  for (const k of Object.keys(g.attributes)) {
    if (MERGE_ATTRS.indexOf(k) === -1) g.deleteAttribute(k);
  }
  g.morphAttributes = {};
  g.clearGroups();
  return g;
}

/**
 * Give a non-indexed geometry a trivial 0..n-1 index. This is far cheaper than
 * flattening the indexed lofts with toNonIndexed(), which would triple their
 * vertex count — important for keeping mobile performance.
 */
function withIndex(g) {
  if (g.index === null) {
    const n = g.attributes.position.count;
    const arr = n > 65535 ? new Uint32Array(n) : new Uint16Array(n);
    for (let i = 0; i < n; i++) arr[i] = i;
    g.setIndex(new THREE.BufferAttribute(arr, 1));
  }
  return g;
}

/** valid, renderable, empty geometry — used instead of ever returning null */
function emptyGeo() {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([], 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute([], 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute([], 2));
  g.setAttribute("color", new THREE.Float32BufferAttribute([], 3));
  g.setIndex([]);
  return g;
}

function col(g, hex) {
  if (!ensure(g)) return g;
  const c = new THREE.Color(hex);
  const a = g.attributes.color.array;
  for (let i = 0; i < a.length; i += 3) {
    a[i] = c.r;
    a[i + 1] = c.g;
    a[i + 2] = c.b;
  }
  return g;
}

/** Merge that can never return null. */
function fuse(list) {
  const ok = [];
  for (const raw of list || []) {
    const g = ensure(raw);
    if (g) ok.push(withIndex(g));
  }
  if (!ok.length) return emptyGeo();
  if (ok.length === 1) return ok[0];

  let merged = null;
  try {
    merged = mergeGeometries(ok, false);
  } catch (e) {
    merged = null;
  }
  // hard fallback: flatten everything and retry once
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
    console.warn("[car] geometry merge failed — falling back to first part");
    for (let i = 1; i < ok.length; i++) ok[i].dispose();
    return ok[0];
  }
  ok.forEach((g) => g.dispose());
  return merged;
}

const B = (w, h, d, x, y, z, c) => col(new THREE.BoxGeometry(w, h, d).translate(x, y, z), c);
const RB = (w, h, d, r, x, y, z, c, s) =>
  col(new RoundedBoxGeometry(w, h, d, s || 1, Math.min(r, Math.min(w, Math.min(h, d)) * 0.49)).translate(x, y, z), c);
function CY(r1, r2, h, seg, x, y, z, c, axis) {
  const g = new THREE.CylinderGeometry(r1, r2, h, seg);
  if (axis === "x") g.rotateZ(Math.PI / 2);
  else if (axis === "z") g.rotateX(Math.PI / 2);
  return col(g.translate(x, y, z), c);
}
/** ring facing +Z (round lamp housings / gauge bezels) */
function RING(r, tube, x, y, z, c, seg) {
  const g = new THREE.TorusGeometry(r, tube, seg || 5, seg ? seg * 2 : 12);
  return col(g.translate(x, y, z), c);
}
function DISC(r, x, y, z, c, seg) {
  return col(new THREE.CircleGeometry(r, seg || 12).translate(x, y, z), c);
}

/**
 * Loft a super-elliptical tube along Z.
 * station = [z, halfWidth@sill, halfWidth@shoulder, yBottom, yTop]
 */
function loft(stations, o) {
  o = o || {};
  const M = o.segments || 18;
  const nUp = o.nUp === undefined ? 2.7 : o.nUp;
  const nDn = o.nDown === undefined ? 4.2 : o.nDown;
  const open = o.theta1 !== undefined;
  const t0 = ((o.theta0 || 0) * Math.PI) / 180;
  const t1 = ((o.theta1 === undefined ? 360 : o.theta1) * Math.PI) / 180;
  const inf = o.inflate || 0;
  const N = stations.length;
  const cols = open ? M + 1 : M;
  const pos = new Float32Array(N * cols * 3);
  const uv = new Float32Array(N * cols * 2);
  const idx = [];
  for (let i = 0; i < N; i++) {
    const s = stations[i];
    const hwB = s[1] + inf;
    const hwT = s[2] + inf;
    const yB = s[3] - inf;
    const yT = s[4] + inf;
    const cy = (yB + yT) / 2;
    const hh = (yT - yB) / 2;
    for (let j = 0; j < cols; j++) {
      const f = j / M;
      const th = t0 + (t1 - t0) * f;
      const cth = Math.cos(th);
      const sth = Math.sin(th);
      const n = sth >= 0 ? nUp : nDn;
      const px = Math.sign(cth) * Math.pow(Math.abs(cth), 2 / n);
      const py = Math.sign(sth) * Math.pow(Math.abs(sth), 2 / n);
      const hw = hwB + (hwT - hwB) * (0.5 + 0.5 * py);
      const k = (i * cols + j) * 3;
      pos[k] = px * hw;
      pos[k + 1] = cy + py * hh;
      pos[k + 2] = s[0];
      uv[(i * cols + j) * 2] = f;
      uv[(i * cols + j) * 2 + 1] = i / (N - 1);
    }
  }
  for (let i = 0; i < N - 1; i++) {
    for (let j = 0; j < M; j++) {
      const j2 = open ? j + 1 : (j + 1) % M;
      const a = i * cols + j;
      const b = i * cols + j2;
      const c = (i + 1) * cols + j2;
      const d = (i + 1) * cols + j;
      idx.push(a, b, c, a, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function loftCap(station, front, o) {
  o = o || {};
  const M = o.segments || 18;
  const nUp = o.nUp === undefined ? 2.7 : o.nUp;
  const nDn = o.nDown === undefined ? 4.2 : o.nDown;
  const hwB = station[1];
  const hwT = station[2];
  const yB = station[3];
  const yT = station[4];
  const cy = (yB + yT) / 2;
  const hh = (yT - yB) / 2;
  const pos = [0, cy, station[0]];
  for (let j = 0; j < M; j++) {
    const th = (j / M) * Math.PI * 2;
    const cth = Math.cos(th);
    const sth = Math.sin(th);
    const n = sth >= 0 ? nUp : nDn;
    const px = Math.sign(cth) * Math.pow(Math.abs(cth), 2 / n);
    const py = Math.sign(sth) * Math.pow(Math.abs(sth), 2 / n);
    const hw = hwB + (hwT - hwB) * (0.5 + 0.5 * py);
    pos.push(px * hw, cy + py * hh, station[0]);
  }
  const idx = [];
  for (let j = 0; j < M; j++) {
    const a = 1 + j;
    const b = 1 + ((j + 1) % M);
    if (front) idx.push(0, b, a);
    else idx.push(0, a, b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function sub(stations, z0, z1, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const z = z0 + ((z1 - z0) * i) / (n - 1);
    let k = 0;
    while (k < stations.length - 2 && stations[k + 1][0] < z) k++;
    const a = stations[k];
    const b = stations[k + 1];
    const t = Math.max(0, Math.min(1, (z - a[0]) / (b[0] - a[0])));
    out.push([z, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t, a[4] + (b[4] - a[4]) * t]);
  }
  return out;
}

function arch(x, y, z, r, tube, wide, c, seg) {
  const g = new THREE.TorusGeometry(r, tube, seg || 5, (seg || 5) * 2, Math.PI);
  g.rotateY(Math.PI / 2);
  g.scale(wide, 1, 1);
  return col(g.translate(x, y, z), c);
}

/* -------------------------------------------------------------------------- */
/*                          procedural environment map                        */
/* -------------------------------------------------------------------------- */

function envSource(night) {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 128;
  const x = c.getContext("2d");
  if (!night) {
    const g = x.createLinearGradient(0, 0, 0, 128);
    g.addColorStop(0, "#3f86e4");
    g.addColorStop(0.36, "#a9d2f6");
    g.addColorStop(0.49, "#f2f8ff");
    g.addColorStop(0.51, "#6a6d78");
    g.addColorStop(0.72, "#3d3f47");
    g.addColorStop(1, "#26272c");
    x.fillStyle = g;
    x.fillRect(0, 0, 256, 128);
    const s = x.createRadialGradient(70, 28, 0, 70, 28, 30);
    s.addColorStop(0, "rgba(255,255,246,1)");
    s.addColorStop(1, "rgba(255,255,246,0)");
    x.fillStyle = s;
    x.fillRect(0, 0, 256, 128);
    x.globalAlpha = 0.55;
    x.fillStyle = "#ffffff";
    for (let i = 0; i < 10; i++) {
      x.beginPath();
      x.ellipse(Math.random() * 256, 10 + Math.random() * 34, 20 + Math.random() * 28, 5, 0, 0, 6.3);
      x.fill();
    }
    // skyline silhouette for believable building reflections
    x.globalAlpha = 0.85;
    x.fillStyle = "#5a6472";
    for (let i = 0; i < 34; i++) {
      const w = 6 + Math.random() * 14;
      const h = 8 + Math.random() * 26;
      x.fillRect(i * 8, 62 - h, w, h);
    }
    x.globalAlpha = 1;
  } else {
    const g = x.createLinearGradient(0, 0, 0, 128);
    g.addColorStop(0, "#05060f");
    g.addColorStop(0.42, "#131634");
    g.addColorStop(0.5, "#3a2050");
    g.addColorStop(0.56, "#14101f");
    g.addColorStop(1, "#08080e");
    x.fillStyle = g;
    x.fillRect(0, 0, 256, 128);
    const neon = ["#ff2f7e", "#35e8ff", "#b6ff3a", "#a15cff", "#ffc23a"];
    for (let i = 0; i < 30; i++) {
      x.globalAlpha = 0.25 + Math.random() * 0.55;
      x.fillStyle = neon[(Math.random() * neon.length) | 0];
      x.fillRect(Math.random() * 256, 42 + Math.random() * 18, 3 + Math.random() * 24, 1 + Math.random() * 3);
    }
    x.globalAlpha = 0.85;
    for (let i = 0; i < 110; i++) {
      x.fillStyle = Math.random() > 0.4 ? "#ffd89a" : "#9fe8ff";
      x.fillRect(Math.random() * 256, 22 + Math.random() * 32, 1.4, 1.4);
    }
    x.globalAlpha = 1;
    const m = x.createRadialGradient(196, 20, 0, 196, 20, 18);
    m.addColorStop(0, "rgba(226,238,255,1)");
    m.addColorStop(1, "rgba(226,238,255,0)");
    x.fillStyle = m;
    x.fillRect(0, 0, 256, 128);
  }
  const t = new THREE.CanvasTexture(c);
  t.mapping = THREE.EquirectangularReflectionMapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* -------------------------------------------------------------------------- */
/*                                the garage                                  */
/* -------------------------------------------------------------------------- */

/**
 * Every model has its own station tables (silhouette), detail flags and
 * handling stats. Stats feed straight into the physics.
 */
export const CAR_PRESETS = [
  {
    id: "gt",
    name: "NEON APEX",
    year: "2024",
    drive: "AWD",
    hp: 612,
    cls: "SPORTS",
    stats: { top: 315, accel: 2.9, handling: 8.7, braking: 8.9 },
    perf: { maxSpeed: 1.0, accel: 1.0, grip: 1.0 },
    boxy: 3.1,
    tail: "quad",
    wing: "wing",
    exhaust: 4,
    grille: "mesh",
    spokes: 5,
    hood: "vents",
    body: [
      [-2.36, 0.52, 0.66, 0.34, 0.66],
      [-2.16, 0.72, 0.9, 0.24, 0.76],
      [-1.9, 0.82, 0.99, 0.19, 0.82],
      [-1.45, 0.86, 1.03, 0.17, 0.86],
      [-0.95, 0.87, 1.04, 0.16, 0.9],
      [-0.4, 0.86, 1.03, 0.15, 0.95],
      [0.2, 0.86, 1.03, 0.15, 0.98],
      [0.85, 0.88, 1.06, 0.16, 0.99],
      [1.45, 0.89, 1.07, 0.18, 0.97],
      [1.95, 0.85, 1.02, 0.21, 0.92],
      [2.22, 0.76, 0.92, 0.27, 0.84],
      [2.4, 0.64, 0.78, 0.34, 0.74],
    ],
    cabin: [
      [-1.0, 0.42, 0.62, 0.8, 0.94],
      [-0.7, 0.48, 0.74, 0.8, 1.12],
      [-0.3, 0.52, 0.82, 0.8, 1.3],
      [0.15, 0.53, 0.84, 0.8, 1.38],
      [0.6, 0.53, 0.83, 0.8, 1.38],
      [1.05, 0.5, 0.79, 0.8, 1.3],
      [1.45, 0.44, 0.7, 0.8, 1.13],
      [1.8, 0.35, 0.54, 0.8, 0.96],
    ],
    axles: [-1.44, 1.5],
    wheelX: 0.94,
    wheelR: 0.39,
  },
  {
    id: "super",
    name: "NEON INFERNO",
    year: "2025",
    drive: "RWD",
    hp: 720,
    cls: "SUPERCAR",
    stats: { top: 340, accel: 2.6, handling: 9.2, braking: 9.0 },
    perf: { maxSpeed: 1.09, accel: 1.12, grip: 1.1 },
    boxy: 2.6,
    tail: "quad",
    wing: "ducktail",
    exhaust: 2,
    grille: "mesh",
    spokes: 5,
    hood: "low",
    body: [
      [-2.3, 0.48, 0.6, 0.28, 0.52],
      [-2.12, 0.68, 0.84, 0.2, 0.6],
      [-1.86, 0.79, 0.95, 0.16, 0.66],
      [-1.4, 0.83, 1.01, 0.14, 0.7],
      [-0.9, 0.85, 1.03, 0.13, 0.78],
      [-0.35, 0.84, 1.02, 0.13, 0.88],
      [0.25, 0.85, 1.03, 0.13, 0.94],
      [0.85, 0.88, 1.07, 0.14, 0.97],
      [1.4, 0.89, 1.08, 0.16, 0.96],
      [1.9, 0.85, 1.03, 0.19, 0.92],
      [2.18, 0.75, 0.91, 0.25, 0.85],
      [2.36, 0.62, 0.76, 0.32, 0.75],
    ],
    cabin: [
      [-0.86, 0.4, 0.58, 0.72, 0.86],
      [-0.55, 0.45, 0.7, 0.72, 1.04],
      [-0.15, 0.49, 0.78, 0.72, 1.22],
      [0.3, 0.5, 0.8, 0.72, 1.3],
      [0.72, 0.49, 0.78, 0.72, 1.27],
      [1.12, 0.45, 0.72, 0.72, 1.15],
      [1.5, 0.38, 0.58, 0.72, 0.98],
      [1.78, 0.3, 0.45, 0.72, 0.88],
    ],
    axles: [-1.42, 1.46],
    wheelX: 0.93,
    wheelR: 0.375,
  },

  /* ------------------------------- wedge supercar -------------------------- */
  {
    id: "wedge",
    name: "NEON VORTEX",
    year: "2026",
    drive: "AWD",
    hp: 780,
    cls: "SUPERCAR",
    stats: { top: 350, accel: 2.5, handling: 9.4, braking: 9.1 },
    perf: { maxSpeed: 1.12, accel: 1.16, grip: 1.14 },
    boxy: 2.05, // hard-edged, angular panels
    tail: "strip",
    wing: "gt",
    exhaust: 2,
    grille: "hex",
    spokes: 7,
    hood: "low",
    body: [
      [-2.44, 0.46, 0.66, 0.16, 0.38],
      [-2.2, 0.72, 0.94, 0.13, 0.45],
      [-1.9, 0.88, 1.06, 0.12, 0.5],
      [-1.4, 0.94, 1.12, 0.11, 0.55],
      [-0.85, 0.96, 1.15, 0.11, 0.66],
      [-0.25, 0.95, 1.14, 0.11, 0.8],
      [0.35, 0.96, 1.16, 0.11, 0.88],
      [0.95, 0.99, 1.19, 0.12, 0.92],
      [1.5, 0.99, 1.19, 0.14, 0.9],
      [1.98, 0.93, 1.12, 0.18, 0.85],
      [2.26, 0.8, 0.96, 0.24, 0.76],
      [2.44, 0.64, 0.78, 0.3, 0.64],
    ],
    cabin: [
      [-0.95, 0.36, 0.54, 0.62, 0.74],
      [-0.62, 0.42, 0.64, 0.62, 0.92],
      [-0.2, 0.45, 0.71, 0.62, 1.08],
      [0.25, 0.46, 0.73, 0.62, 1.14],
      [0.66, 0.44, 0.7, 0.62, 1.1],
      [1.05, 0.4, 0.62, 0.62, 0.98],
      [1.42, 0.33, 0.5, 0.62, 0.86],
      [1.72, 0.26, 0.4, 0.62, 0.79],
    ],
    axles: [-1.46, 1.52],
    wheelX: 1.02,
    wheelR: 0.39,
  },

  /* ---------------------------- rear-engine teardrop ----------------------- */
  {
    id: "spectra",
    name: "NEON SPECTRA",
    year: "2025",
    drive: "RWD",
    hp: 580,
    cls: "SPORTS",
    stats: { top: 308, accel: 3.0, handling: 9.5, braking: 9.3 },
    perf: { maxSpeed: 0.99, accel: 1.02, grip: 1.16 },
    boxy: 2.55, // soft rounded shoulders
    tail: "bar",
    wing: "ducktail",
    exhaust: 2,
    grille: "slat",
    spokes: 5,
    hood: "smooth",
    body: [
      [-2.18, 0.5, 0.66, 0.26, 0.6],
      [-2.0, 0.7, 0.88, 0.2, 0.7],
      [-1.74, 0.78, 0.94, 0.17, 0.76],
      [-1.3, 0.81, 0.98, 0.15, 0.8],
      [-0.8, 0.83, 1.0, 0.14, 0.86],
      [-0.25, 0.83, 1.0, 0.14, 0.92],
      [0.3, 0.85, 1.03, 0.14, 0.96],
      [0.9, 0.88, 1.07, 0.15, 0.99],
      [1.42, 0.89, 1.08, 0.17, 0.99],
      [1.9, 0.86, 1.04, 0.2, 0.95],
      [2.16, 0.77, 0.93, 0.25, 0.87],
      [2.34, 0.65, 0.79, 0.32, 0.76],
    ],
    cabin: [
      [-0.98, 0.42, 0.6, 0.76, 0.9],
      [-0.62, 0.47, 0.72, 0.76, 1.12],
      [-0.2, 0.5, 0.79, 0.76, 1.3],
      [0.24, 0.51, 0.81, 0.76, 1.36],
      [0.7, 0.5, 0.8, 0.76, 1.32],
      [1.16, 0.47, 0.75, 0.76, 1.18],
      [1.6, 0.4, 0.63, 0.76, 0.99],
      [1.94, 0.31, 0.48, 0.76, 0.87],
    ],
    axles: [-1.36, 1.44],
    wheelX: 0.92,
    wheelR: 0.375,
  },

  /* ------------------------------ luxury sedan ----------------------------- */
  {
    id: "phantom",
    name: "NEON PHANTOM",
    year: "2025",
    drive: "RWD",
    hp: 523,
    cls: "SEDAN",
    stats: { top: 290, accel: 3.4, handling: 8.0, braking: 8.6 },
    perf: { maxSpeed: 0.95, accel: 0.94, grip: 0.94 },
    boxy: 3.7,
    tail: "bar",
    wing: "none",
    exhaust: 2,
    grille: "kidney",
    spokes: 10,
    hood: "smooth",
    sedan: true,
    body: [
      [-2.66, 0.52, 0.66, 0.32, 0.76],
      [-2.44, 0.72, 0.9, 0.24, 0.86],
      [-2.12, 0.82, 0.99, 0.2, 0.9],
      [-1.6, 0.85, 1.02, 0.18, 0.93],
      [-1.0, 0.86, 1.03, 0.17, 0.95],
      [-0.3, 0.86, 1.03, 0.16, 0.97],
      [0.4, 0.86, 1.03, 0.16, 0.98],
      [1.1, 0.86, 1.04, 0.17, 0.98],
      [1.76, 0.85, 1.03, 0.19, 0.97],
      [2.3, 0.81, 0.98, 0.23, 0.94],
      [2.62, 0.72, 0.87, 0.29, 0.87],
      [2.8, 0.6, 0.73, 0.36, 0.77],
    ],
    cabin: [
      [-1.22, 0.44, 0.62, 0.84, 0.98],
      [-0.86, 0.5, 0.76, 0.84, 1.2],
      [-0.35, 0.54, 0.84, 0.84, 1.38],
      [0.2, 0.55, 0.86, 0.84, 1.44],
      [0.78, 0.55, 0.86, 0.84, 1.44],
      [1.3, 0.53, 0.83, 0.84, 1.36],
      [1.74, 0.46, 0.72, 0.84, 1.14],
      [2.02, 0.37, 0.56, 0.84, 0.98],
    ],
    axles: [-1.62, 1.7],
    wheelX: 0.92,
    wheelR: 0.4,
  },

  /* -------------------------- performance limousine ------------------------ */
  {
    id: "sovereign",
    name: "NEON SOVEREIGN",
    year: "2026",
    drive: "AWD",
    hp: 630,
    cls: "SEDAN",
    stats: { top: 300, accel: 3.2, handling: 8.3, braking: 8.8 },
    perf: { maxSpeed: 0.97, accel: 0.98, grip: 0.98 },
    boxy: 3.95,
    tail: "strip",
    wing: "none",
    exhaust: 4,
    grille: "mesh",
    spokes: 10,
    hood: "vents",
    sedan: true,
    body: [
      [-2.72, 0.54, 0.68, 0.3, 0.74],
      [-2.5, 0.74, 0.92, 0.23, 0.84],
      [-2.16, 0.84, 1.01, 0.19, 0.89],
      [-1.64, 0.88, 1.05, 0.17, 0.92],
      [-1.02, 0.89, 1.06, 0.16, 0.95],
      [-0.32, 0.89, 1.06, 0.16, 0.98],
      [0.42, 0.89, 1.06, 0.16, 1.0],
      [1.14, 0.89, 1.07, 0.17, 1.0],
      [1.8, 0.88, 1.06, 0.19, 0.98],
      [2.34, 0.84, 1.01, 0.23, 0.94],
      [2.66, 0.74, 0.9, 0.29, 0.86],
      [2.84, 0.62, 0.75, 0.35, 0.75],
    ],
    cabin: [
      [-1.18, 0.45, 0.64, 0.85, 0.99],
      [-0.8, 0.51, 0.78, 0.85, 1.22],
      [-0.28, 0.55, 0.86, 0.85, 1.4],
      [0.26, 0.56, 0.88, 0.85, 1.46],
      [0.84, 0.56, 0.88, 0.85, 1.45],
      [1.36, 0.53, 0.84, 0.85, 1.34],
      [1.8, 0.46, 0.72, 0.85, 1.12],
      [2.08, 0.36, 0.55, 0.85, 0.96],
    ],
    axles: [-1.66, 1.74],
    wheelX: 0.94,
    wheelR: 0.4,
  },

  /* ------------------------------- sportback ------------------------------- */
  {
    id: "vanguard",
    name: "NEON VANGUARD",
    year: "2025",
    drive: "AWD",
    hp: 591,
    cls: "SEDAN",
    stats: { top: 298, accel: 3.1, handling: 8.6, braking: 8.9 },
    perf: { maxSpeed: 0.96, accel: 1.0, grip: 1.02 },
    boxy: 3.35,
    tail: "bar",
    wing: "ducktail",
    exhaust: 4,
    grille: "hex",
    spokes: 6,
    hood: "smooth",
    sedan: true,
    body: [
      [-2.54, 0.52, 0.67, 0.3, 0.72],
      [-2.32, 0.73, 0.91, 0.23, 0.82],
      [-2.0, 0.83, 1.0, 0.19, 0.87],
      [-1.5, 0.86, 1.04, 0.17, 0.9],
      [-0.92, 0.87, 1.05, 0.16, 0.93],
      [-0.26, 0.87, 1.05, 0.16, 0.96],
      [0.42, 0.87, 1.05, 0.16, 0.98],
      [1.06, 0.88, 1.06, 0.17, 0.98],
      [1.66, 0.87, 1.05, 0.19, 0.96],
      [2.16, 0.83, 1.0, 0.22, 0.92],
      [2.46, 0.74, 0.89, 0.28, 0.85],
      [2.64, 0.62, 0.75, 0.34, 0.75],
    ],
    cabin: [
      [-1.14, 0.44, 0.63, 0.82, 0.96],
      [-0.78, 0.5, 0.77, 0.82, 1.18],
      [-0.28, 0.54, 0.84, 0.82, 1.35],
      [0.26, 0.55, 0.86, 0.82, 1.4],
      [0.82, 0.54, 0.85, 0.82, 1.37],
      [1.36, 0.51, 0.8, 0.82, 1.24],
      [1.86, 0.44, 0.68, 0.82, 1.04],
      [2.2, 0.34, 0.52, 0.82, 0.9],
    ],
    axles: [-1.56, 1.62],
    wheelX: 0.93,
    wheelR: 0.395,
  },

  /* --------------------------------- rugged SUV ---------------------------- */
  {
    id: "titan",
    name: "NEON TITAN",
    year: "2025",
    drive: "4WD",
    hp: 415,
    cls: "SUV",
    stats: { top: 210, accel: 4.6, handling: 6.8, braking: 7.4 },
    perf: { maxSpeed: 0.84, accel: 0.82, grip: 0.86 },
    boxy: 4.6, // upright, slab sided
    tail: "strip",
    wing: "none",
    exhaust: 2,
    grille: "slat",
    spokes: 6,
    hood: "vents",
    suv: true,
    body: [
      [-2.62, 0.6, 0.78, 0.52, 1.18],
      [-2.42, 0.82, 1.0, 0.44, 1.3],
      [-2.1, 0.92, 1.08, 0.4, 1.36],
      [-1.56, 0.95, 1.11, 0.38, 1.4],
      [-0.94, 0.96, 1.12, 0.37, 1.42],
      [-0.24, 0.96, 1.12, 0.36, 1.44],
      [0.5, 0.96, 1.12, 0.36, 1.45],
      [1.2, 0.96, 1.12, 0.37, 1.45],
      [1.86, 0.95, 1.11, 0.39, 1.44],
      [2.36, 0.92, 1.08, 0.43, 1.4],
      [2.64, 0.84, 1.0, 0.49, 1.32],
      [2.8, 0.72, 0.86, 0.56, 1.2],
    ],
    cabin: [
      [-1.36, 0.5, 0.7, 1.3, 1.46],
      [-0.98, 0.58, 0.86, 1.3, 1.76],
      [-0.42, 0.62, 0.94, 1.3, 1.96],
      [0.24, 0.63, 0.96, 1.3, 2.0],
      [0.92, 0.63, 0.96, 1.3, 2.0],
      [1.54, 0.62, 0.94, 1.3, 1.97],
      [2.06, 0.58, 0.87, 1.3, 1.9],
      [2.42, 0.5, 0.74, 1.3, 1.76],
    ],
    axles: [-1.7, 1.78],
    wheelX: 1.0,
    wheelR: 0.54,
  },

  /* ------------------------------ luxury SUV ------------------------------- */
  {
    id: "monarch",
    name: "NEON MONARCH",
    year: "2026",
    drive: "4WD",
    hp: 523,
    cls: "SUV",
    stats: { top: 242, accel: 4.1, handling: 7.2, braking: 7.9 },
    perf: { maxSpeed: 0.88, accel: 0.88, grip: 0.9 },
    boxy: 5.4, // near-rectangular, very upright
    tail: "bar",
    wing: "none",
    exhaust: 2,
    grille: "mesh",
    spokes: 10,
    hood: "smooth",
    suv: true,
    body: [
      [-2.7, 0.62, 0.8, 0.5, 1.2],
      [-2.5, 0.84, 1.02, 0.42, 1.32],
      [-2.16, 0.94, 1.1, 0.38, 1.38],
      [-1.6, 0.97, 1.13, 0.36, 1.42],
      [-0.96, 0.98, 1.14, 0.35, 1.44],
      [-0.24, 0.98, 1.14, 0.34, 1.46],
      [0.54, 0.98, 1.14, 0.34, 1.47],
      [1.26, 0.98, 1.14, 0.35, 1.47],
      [1.94, 0.97, 1.13, 0.37, 1.46],
      [2.46, 0.94, 1.1, 0.41, 1.43],
      [2.74, 0.86, 1.02, 0.47, 1.36],
      [2.9, 0.74, 0.88, 0.54, 1.24],
    ],
    cabin: [
      [-1.3, 0.52, 0.72, 1.32, 1.5],
      [-0.9, 0.6, 0.9, 1.32, 1.82],
      [-0.3, 0.64, 0.98, 1.32, 2.0],
      [0.36, 0.65, 1.0, 1.32, 2.04],
      [1.06, 0.65, 1.0, 1.32, 2.04],
      [1.7, 0.64, 0.98, 1.32, 2.02],
      [2.24, 0.6, 0.91, 1.32, 1.96],
      [2.6, 0.52, 0.78, 1.32, 1.82],
    ],
    axles: [-1.74, 1.84],
    wheelX: 1.02,
    wheelR: 0.55,
  },

  /* -------------------------------- muscle car ----------------------------- */
  {
    id: "fury",
    name: "NEON FURY",
    year: "2024",
    drive: "RWD",
    hp: 668,
    cls: "MUSCLE",
    stats: { top: 305, accel: 3.3, handling: 7.6, braking: 8.0 },
    perf: { maxSpeed: 0.98, accel: 1.06, grip: 0.9 },
    boxy: 3.45, // slab flanks, squared arches
    tail: "quad",
    wing: "ducktail",
    exhaust: 4,
    grille: "slat",
    spokes: 5,
    hood: "scoop",
    muscle: true,
    body: [
      [-2.58, 0.56, 0.72, 0.28, 0.72],
      [-2.36, 0.78, 0.96, 0.22, 0.82],
      [-2.02, 0.88, 1.05, 0.18, 0.87],
      [-1.5, 0.92, 1.1, 0.17, 0.9],
      [-0.88, 0.93, 1.11, 0.16, 0.92],
      [-0.22, 0.92, 1.1, 0.16, 0.95],
      [0.42, 0.94, 1.13, 0.16, 0.98],
      [1.04, 0.97, 1.16, 0.17, 0.99],
      [1.6, 0.97, 1.16, 0.19, 0.98],
      [2.08, 0.93, 1.11, 0.22, 0.94],
      [2.38, 0.83, 0.99, 0.27, 0.87],
      [2.56, 0.7, 0.84, 0.33, 0.77],
    ],
    cabin: [
      [-0.52, 0.46, 0.66, 0.83, 0.98],
      [-0.18, 0.52, 0.8, 0.83, 1.18],
      [0.22, 0.55, 0.86, 0.83, 1.33],
      [0.66, 0.56, 0.88, 0.83, 1.37],
      [1.06, 0.55, 0.86, 0.83, 1.34],
      [1.44, 0.51, 0.8, 0.83, 1.2],
      [1.82, 0.44, 0.67, 0.83, 1.02],
      [2.1, 0.35, 0.53, 0.83, 0.9],
    ],
    axles: [-1.6, 1.62],
    wheelX: 0.97,
    wheelR: 0.4,
  },

  /* ------------------------------ track weapon ----------------------------- */
  {
    id: "velocity",
    name: "NEON VELOCITY",
    year: "2026",
    drive: "RWD",
    hp: 755,
    cls: "SUPERCAR",
    stats: { top: 345, accel: 2.6, handling: 9.7, braking: 9.4 },
    perf: { maxSpeed: 1.1, accel: 1.14, grip: 1.18 },
    boxy: 2.3,
    tail: "strip",
    wing: "gt",
    exhaust: 2,
    grille: "hex",
    spokes: 7,
    hood: "low",
    body: [
      [-2.36, 0.44, 0.6, 0.2, 0.46],
      [-2.16, 0.66, 0.86, 0.15, 0.54],
      [-1.88, 0.8, 0.98, 0.13, 0.6],
      [-1.4, 0.86, 1.04, 0.12, 0.64],
      [-0.86, 0.88, 1.06, 0.12, 0.74],
      [-0.28, 0.86, 1.05, 0.12, 0.86],
      [0.3, 0.88, 1.07, 0.12, 0.92],
      [0.88, 0.92, 1.11, 0.13, 0.95],
      [1.42, 0.92, 1.11, 0.15, 0.93],
      [1.9, 0.87, 1.05, 0.18, 0.88],
      [2.18, 0.75, 0.91, 0.23, 0.79],
      [2.36, 0.6, 0.74, 0.29, 0.67],
    ],
    cabin: [
      [-0.88, 0.34, 0.5, 0.66, 0.78],
      [-0.58, 0.4, 0.61, 0.66, 0.96],
      [-0.18, 0.43, 0.68, 0.66, 1.12],
      [0.24, 0.44, 0.7, 0.66, 1.18],
      [0.64, 0.42, 0.67, 0.66, 1.14],
      [1.0, 0.38, 0.59, 0.66, 1.0],
      [1.36, 0.31, 0.47, 0.66, 0.86],
      [1.64, 0.24, 0.37, 0.66, 0.78],
    ],
    axles: [-1.4, 1.46],
    wheelX: 0.96,
    wheelR: 0.38,
  },

  /* -------------------------------- hypercar ------------------------------- */
  {
    id: "hyper",
    name: "NEON HYPER-X",
    year: "2026",
    drive: "AWD",
    hp: 1178,
    cls: "HYPERCAR",
    stats: { top: 412, accel: 2.0, handling: 9.6, braking: 9.5 },
    perf: { maxSpeed: 1.26, accel: 1.3, grip: 1.2 },
    boxy: 2.35,
    tail: "strip",
    wing: "gt",
    exhaust: 2,
    grille: "hex",
    spokes: 7,
    hood: "low",
    body: [
      [-2.4, 0.5, 0.64, 0.22, 0.44],
      [-2.2, 0.72, 0.9, 0.16, 0.52],
      [-1.92, 0.85, 1.02, 0.13, 0.58],
      [-1.45, 0.9, 1.08, 0.12, 0.63],
      [-0.9, 0.92, 1.1, 0.11, 0.72],
      [-0.3, 0.9, 1.09, 0.11, 0.84],
      [0.3, 0.92, 1.11, 0.11, 0.9],
      [0.9, 0.95, 1.14, 0.12, 0.93],
      [1.45, 0.95, 1.14, 0.14, 0.92],
      [1.95, 0.9, 1.09, 0.17, 0.88],
      [2.24, 0.78, 0.95, 0.22, 0.8],
      [2.42, 0.64, 0.78, 0.28, 0.7],
    ],
    cabin: [
      [-0.9, 0.38, 0.55, 0.66, 0.8],
      [-0.6, 0.43, 0.66, 0.66, 0.98],
      [-0.2, 0.46, 0.73, 0.66, 1.14],
      [0.25, 0.47, 0.75, 0.66, 1.2],
      [0.68, 0.46, 0.73, 0.66, 1.17],
      [1.08, 0.42, 0.66, 0.66, 1.05],
      [1.46, 0.35, 0.53, 0.66, 0.9],
      [1.76, 0.28, 0.42, 0.66, 0.82],
    ],
    axles: [-1.46, 1.5],
    wheelX: 1.0,
    wheelR: 0.385,
  },
  {
    id: "ev",
    name: "NEON NOVA EV",
    year: "2025",
    drive: "AWD",
    hp: 544,
    cls: "ELECTRIC",
    stats: { top: 268, accel: 3.1, handling: 8.2, braking: 9.2 },
    perf: { maxSpeed: 0.93, accel: 1.05, grip: 0.95 },
    boxy: 3.4,
    tail: "bar",
    wing: "none",
    exhaust: 0,
    grille: "ev",
    spokes: 10,
    hood: "smooth",
    body: [
      [-2.46, 0.5, 0.64, 0.34, 0.68],
      [-2.26, 0.7, 0.88, 0.25, 0.78],
      [-1.98, 0.8, 0.97, 0.2, 0.84],
      [-1.5, 0.84, 1.01, 0.18, 0.88],
      [-1.0, 0.85, 1.02, 0.17, 0.92],
      [-0.4, 0.85, 1.02, 0.16, 0.96],
      [0.3, 0.85, 1.02, 0.16, 0.98],
      [0.95, 0.86, 1.04, 0.17, 0.98],
      [1.55, 0.86, 1.04, 0.19, 0.96],
      [2.05, 0.82, 0.99, 0.22, 0.91],
      [2.32, 0.73, 0.89, 0.28, 0.83],
      [2.5, 0.62, 0.76, 0.35, 0.73],
    ],
    cabin: [
      [-1.25, 0.42, 0.6, 0.8, 0.94],
      [-0.9, 0.48, 0.74, 0.8, 1.16],
      [-0.4, 0.52, 0.82, 0.8, 1.34],
      [0.15, 0.53, 0.84, 0.8, 1.4],
      [0.7, 0.52, 0.83, 0.8, 1.38],
      [1.25, 0.49, 0.78, 0.8, 1.24],
      [1.75, 0.42, 0.66, 0.8, 1.04],
      [2.1, 0.33, 0.5, 0.8, 0.9],
    ],
    axles: [-1.5, 1.58],
    wheelX: 0.92,
    wheelR: 0.385,
  },
];

export const PAINTS = [
  { id: "silver", name: "Liquid Silver", hex: 0xc8ced6, swatch: "#c8ced6" },
  { id: "red", name: "Rosso Corsa", hex: 0xc1121f, swatch: "#d21f2c" },
  { id: "blue", name: "Riviera Blue", hex: 0x1747c8, swatch: "#1f56e0" },
  { id: "black", name: "Carbon Black", hex: 0x14161c, swatch: "#20232b" },
  { id: "white", name: "Pearl White", hex: 0xe9edf2, swatch: "#eef2f6" },
  { id: "orange", name: "Solar Orange", hex: 0xe0631a, swatch: "#f0721f" },
  { id: "lime", name: "Toxic Lime", hex: 0x8fd91b, swatch: "#9be21f" },
  { id: "magenta", name: "Neon Magenta", hex: 0xd91d76, swatch: "#ee2a86" },
];

export const getPreset = (id) => CAR_PRESETS.find((c) => c.id === id) || CAR_PRESETS[0];
export const getPaint = (id) => PAINTS.find((p) => p.id === id) || PAINTS[0];

/* -------------------------------------------------------------------------- */
/*                              shared materials                              */
/* -------------------------------------------------------------------------- */

let A = null;

export function initCarAssets(renderer, low) {
  if (A) return A;
  const Paint = low ? THREE.MeshStandardMaterial : THREE.MeshPhysicalMaterial;
  let dayEnv = null;
  let nightEnv = null;
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    if (pmrem.compileEquirectangularShader) pmrem.compileEquirectangularShader();
    const d = envSource(false);
    const n = envSource(true);
    dayEnv = pmrem.fromEquirectangular(d).texture;
    nightEnv = pmrem.fromEquirectangular(n).texture;
    d.dispose();
    n.dispose();
    pmrem.dispose();
  } catch (e) {
    dayEnv = nightEnv = null;
  }

  A = {
    low,
    shadows: false,
    env: { day: dayEnv, night: nightEnv },
    paints: new Map(),
    geo: new Map(),
    Paint,
    glowTex: glowTexture("rgba(255,255,255,1)"),
    trim: new THREE.MeshStandardMaterial({
      vertexColors: true,
      metalness: 0.62,
      roughness: 0.44,
      envMap: dayEnv,
      envMapIntensity: 0.75,
    }),
    glass: new (low ? THREE.MeshStandardMaterial : THREE.MeshPhysicalMaterial)(
      low
        ? { color: 0x0b1120, metalness: 0.9, roughness: 0.09, transparent: true, opacity: 0.76, envMap: dayEnv, envMapIntensity: 1.5 }
        : {
            color: 0x080d1a,
            metalness: 0.5,
            roughness: 0.045,
            clearcoat: 1,
            clearcoatRoughness: 0.03,
            transparent: true,
            opacity: 0.7,
            envMap: dayEnv,
            envMapIntensity: 1.9,
          }
    ),
    lamp: new THREE.MeshBasicMaterial({ vertexColors: true }),
    tire: new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.0, roughness: 0.92 }),
    rim: new THREE.MeshStandardMaterial({
      vertexColors: true,
      metalness: 0.98,
      roughness: 0.19,
      envMap: dayEnv,
      envMapIntensity: 1.25,
    }),
    shadow: new THREE.MeshBasicMaterial({
      map: blobTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.5,
      fog: false,
    }),
  };
  A.glowShared = new THREE.MeshBasicMaterial({
    map: A.glowTex,
    vertexColors: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  return A;
}

export function clearCarCache() {
  if (!A) return;
  A.geo.forEach((v) => {
    ["shell", "trim", "trimBaked", "glass", "lamps"].forEach((k) => v[k] && v[k].dispose());
    if (v.wheel) {
      v.wheel.tire && v.wheel.tire.dispose();
      v.wheel.rim && v.wheel.rim.dispose();
    }
  });
  A.geo.clear();
  eachPaint((m) => m.dispose());
  A.paints.clear();
  if (A.solo) A.solo.clear();
  if (A.env.day) A.env.day.dispose();
  if (A.env.night) A.env.night.dispose();
  A = null;
}

function paintMaterial(hex) {
  if (A.paints.has(hex)) return A.paints.get(hex);
  const base = {
    color: hex,
    vertexColors: true,
    metalness: A.low ? 0.5 : 0.36,
    roughness: A.low ? 0.26 : 0.3,
    envMap: A.env.day,
    envMapIntensity: A.low ? 1.0 : 1.15,
  };
  if (!A.low) {
    base.clearcoat = 1.0;
    base.clearcoatRoughness = 0.045;
  }
  const m = new A.Paint(base);
  A.paints.set(hex, m);
  return m;
}

/** private clone of a paint, still driven by the shared day/night updater */
function soloPaint(hex) {
  if (!A.solo) A.solo = new Map();
  if (A.solo.has(hex)) return A.solo.get(hex);
  const m = paintMaterial(hex).clone();
  A.solo.set(hex, m);
  return m;
}

function eachPaint(fn) {
  A.paints.forEach(fn);
  if (A.solo) A.solo.forEach(fn);
}

/* -------------------------------------------------------------------------- */
/*                                   wheels                                   */
/* -------------------------------------------------------------------------- */

const RUBBER = 0x0e0e12;
const SILVER = 0xc9d2dc;
const DARKMETAL = 0x4a4f5a;
const CALIPER = 0xd8341f;

function tireGeo(R, halfW, seg) {
  const bead = R * 0.63;
  const pts = [
    new THREE.Vector2(bead, -halfW * 0.96),
    new THREE.Vector2(R * 0.8, -halfW),
    new THREE.Vector2(R * 0.95, -halfW * 0.92),
    new THREE.Vector2(R * 0.995, -halfW * 0.66),
    new THREE.Vector2(R, 0),
    new THREE.Vector2(R * 0.995, halfW * 0.66),
    new THREE.Vector2(R * 0.95, halfW * 0.92),
    new THREE.Vector2(R * 0.8, halfW),
    new THREE.Vector2(bead, halfW * 0.96),
  ];
  const g = new THREE.LatheGeometry(pts, seg);
  g.rotateZ(-Math.PI / 2);
  return col(g, RUBBER);
}

function rimGeo(R, halfW, seg, spokes) {
  const rimR = R * 0.66;
  const p = [];
  p.push(CY(rimR * 0.86, rimR * 0.86, 0.035, seg, -0.01, 0, 0, DARKMETAL, "x"));
  p.push(CY(rimR * 0.5, rimR * 0.5, 0.05, seg, -0.012, 0, 0, 0x2a2e36, "x"));
  p.push(RB(0.075, 0.19, 0.11, 0.02, -0.035, rimR * 0.66, -rimR * 0.42, CALIPER));
  p.push(CY(rimR, rimR, halfW * 1.5, seg, halfW * 0.18, 0, 0, 0x8a939e, "x"));
  const lip = new THREE.TorusGeometry(rimR * 1.02, rimR * 0.075, 5, seg);
  lip.rotateY(Math.PI / 2);
  p.push(col(lip.translate(halfW * 0.92, 0, 0), 0xe4ecf5));
  p.push(CY(rimR * 0.99, rimR * 0.82, 0.05, seg, halfW * 0.66, 0, 0, SILVER, "x"));
  for (let i = 0; i < spokes; i++) {
    const a = (i / spokes) * Math.PI * 2;
    for (const off of [-0.11, 0.11]) {
      const g = new THREE.BoxGeometry(0.055, rimR * 0.94, 0.062);
      g.translate(0, rimR * 0.47, 0);
      g.rotateX(a + off);
      g.translate(halfW * 0.72, 0, 0);
      p.push(col(g, SILVER));
    }
  }
  p.push(CY(rimR * 0.3, rimR * 0.3, halfW * 1.1, seg, halfW * 0.62, 0, 0, 0x9aa4b0, "x"));
  p.push(CY(rimR * 0.19, rimR * 0.19, 0.04, seg, halfW * 0.95, 0, 0, 0xf0f4f8, "x"));
  return fuse(p);
}

/* -------------------------------------------------------------------------- */
/*                              sports car builder                            */
/* -------------------------------------------------------------------------- */

const CARBON = 0x14161c;
const PLASTIC = 0x1d2027;
const CHROME = 0xb9c3cf;

function buildSportsCar(S) {
  const low = A.low;
  const seg = low ? 14 : 20;
  const nUp = S.boxy;
  const nDn = S.boxy + 1.5;
  const lopt = { segments: seg, nUp, nDown: nDn };
  const BODY = S.body;
  const CABIN = S.cabin;
  const noseZ = BODY[0][0];
  const tailZ = BODY[BODY.length - 1][0];
  const [FA, RA] = S.axles;
  const WX = S.wheelX;
  const WR = S.wheelR;
  const cabZ0 = CABIN[0][0];
  const cabZ1 = CABIN[CABIN.length - 1][0];
  const deckY = BODY[BODY.length - 3][4];
  // heights derived from the silhouette so tall SUVs get correctly raised
  // mirrors and tail lamps instead of parts floating at sports-car height
  const mirrorY = CABIN[0][3] + 0.14;
  const ty = deckY - 0.2;

  /* ------------------------------- paint shell ------------------------------ */
  const shell = [];
  shell.push(loft(BODY, lopt));
  shell.push(loftCap(BODY[0], true, lopt));
  shell.push(loftCap(BODY[BODY.length - 1], false, lopt));
  shell.push(
    loft(sub(CABIN, cabZ0 + (cabZ1 - cabZ0) * 0.3, cabZ0 + (cabZ1 - cabZ0) * 0.68, 6), {
      segments: low ? 8 : 12,
      theta0: 42,
      theta1: 138,
      inflate: 0.016,
      nUp,
      nDown: nDn,
    })
  );
  for (const sx of [-1, 1]) {
    shell.push(arch(sx * WX, WR, FA, WR * 1.38, 0.095, 1.55, 0xffffff, low ? 4 : 6));
    shell.push(arch(sx * WX, WR + 0.01, RA, WR * 1.45, 0.1, 1.6, 0xffffff, low ? 4 : 6));
    shell.push(RB(0.3, 0.15, 0.16, 0.06, sx * (WX + 0.11), mirrorY, cabZ0 + 0.36, 0xffffff));
  }
  if (S.wing === "ducktail") shell.push(RB(1.72, 0.07, 0.34, 0.03, 0, deckY + 0.04, tailZ - 0.36, 0xf2f2f2));
  if (S.hood === "vents") shell.push(RB(1.02, 0.05, 1.05, 0.04, 0, BODY[2][4] - 0.02, FA + 0.02, 0xe8e8e8));
  const shellGeo = fuse(shell);

  /* ---------------------------------- trim --------------------------------- */
  const t = [];
  // front bumper: splitter, canards, intakes, grille
  t.push(RB(1.92, 0.07, 0.62, 0.03, 0, 0.15, noseZ + 0.22, CARBON));
  t.push(RB(0.42, 0.05, 0.3, 0.02, -0.86, 0.26, noseZ + 0.36, CARBON));
  t.push(RB(0.42, 0.05, 0.3, 0.02, 0.86, 0.26, noseZ + 0.36, CARBON));
  t.push(RB(0.5, 0.26, 0.24, 0.05, -0.66, 0.36, noseZ + 0.16, 0x090a0d));
  t.push(RB(0.5, 0.26, 0.24, 0.05, 0.66, 0.36, noseZ + 0.16, 0x090a0d));
  /* ------------------------------ front grille ------------------------------
   * Each family gets its own face — this is what makes the cars read as
   * different marques rather than one model in different colours.
   */
  const gy = S.suv ? 0.95 : 0.4;
  const gz = noseZ + 0.1;
  const gr = S.grille || "mesh";
  if (gr === "kidney") {
    // twin upright kidneys with vertical bars
    for (const sx of [-1, 1]) {
      t.push(RB(0.44, 0.34, 0.16, 0.05, sx * 0.27, gy + 0.04, gz, 0x07080b));
      t.push(RB(0.4, 0.3, 0.05, 0.03, sx * 0.27, gy + 0.04, gz - 0.06, CHROME));
      for (let i = 0; i < 4; i++) t.push(B(0.03, 0.26, 0.05, sx * 0.27 - 0.14 + i * 0.093, gy + 0.04, gz - 0.09, 0x11131a));
    }
  } else if (gr === "hex") {
    // low, wide hexagonal maw
    t.push(RB(1.24, 0.3, 0.18, 0.09, 0, gy, gz, 0x07080b));
    for (let i = 0; i < 5; i++) {
      const w = 1.1 - Math.abs(i - 2) * 0.16;
      t.push(B(w, 0.024, 0.06, 0, gy - 0.1 + i * 0.05, gz - 0.06, 0x2e343d));
    }
  } else if (gr === "slat") {
    // chunky horizontal chrome slats (SUV / muscle)
    t.push(RB(1.36, 0.36, 0.16, 0.04, 0, gy + 0.02, gz, 0x07080b));
    for (let i = 0; i < 4; i++) t.push(B(1.26, 0.045, 0.07, 0, gy - 0.1 + i * 0.088, gz - 0.05, CHROME));
  } else if (gr === "ev") {
    // sealed nose with a light blade instead of a radiator opening
    t.push(RB(1.1, 0.14, 0.1, 0.05, 0, gy + 0.02, gz - 0.02, 0x121620));
  } else {
    // fine mesh
    t.push(RB(0.98, 0.28, 0.18, 0.04, 0, gy, gz, 0x07080b));
    for (let i = 0; i < 4; i++) t.push(B(0.9, 0.026, 0.06, 0, gy - 0.09 + i * 0.064, gz - 0.05, 0x3a4049));
    for (let i = 0; i < 7; i++) t.push(B(0.022, 0.24, 0.05, -0.39 + i * 0.13, gy, gz - 0.06, 0x2b313a));
  }
  t.push(RB(0.52, 0.15, 0.05, 0.02, 0, gy + 0.18, noseZ + 0.03, 0xdfe4ea));
  // sills, scoops
  t.push(RB(0.14, 0.1, 2.1, 0.04, -(WX - 0.06), 0.16, 0.15, CARBON));
  t.push(RB(0.14, 0.1, 2.1, 0.04, WX - 0.06, 0.16, 0.15, CARBON));
  t.push(RB(0.13, 0.28, 0.62, 0.05, -(WX + 0.02), 0.62, RA - 0.72, 0x0a0b0f));
  t.push(RB(0.13, 0.28, 0.62, 0.05, WX + 0.02, 0.62, RA - 0.72, 0x0a0b0f));
  if (S.hood === "vents") {
    for (let i = 0; i < 3; i++) {
      t.push(B(0.34, 0.02, 0.07, -0.42, BODY[2][4] + 0.02, FA - 0.22 + i * 0.13, 0x0b0c10));
      t.push(B(0.34, 0.02, 0.07, 0.42, BODY[2][4] + 0.02, FA - 0.22 + i * 0.13, 0x0b0c10));
    }
  } else if (S.hood === "scoop") {
    // muscle-car bonnet blister + forward-facing ram-air mouth
    const hy = BODY[3][4];
    t.push(RB(0.72, 0.13, 1.15, 0.05, 0, hy + 0.03, FA + 0.25, 0x15171d));
    t.push(RB(0.56, 0.11, 0.1, 0.03, 0, hy + 0.06, FA - 0.3, 0x05060a));
  }

  /* --------------------------- body-style detailing ------------------------- */
  if (S.suv) {
    // roof rails, skid plates, side steps, wheel-arch cladding
    const roofY = CABIN[3][4];
    for (const sx of [-1, 1]) {
      t.push(RB(0.1, 0.09, 2.5, 0.04, sx * 0.62, roofY + 0.06, 0.4, 0x2c313a));
      t.push(RB(0.12, 0.14, 0.14, 0.04, sx * 0.62, roofY - 0.01, -0.75, 0x22262e));
      t.push(RB(0.12, 0.14, 0.14, 0.04, sx * 0.62, roofY - 0.01, 1.55, 0x22262e));
      // running board
      t.push(RB(0.3, 0.1, 2.2, 0.05, sx * (WX + 0.05), BODY[5][3] + 0.06, 0.2, 0x1b1e25));
      // arch cladding
      t.push(arch(sx * WX, WR, FA, WR * 1.42, 0.09, 1.5, 0x181b21, low ? 4 : 6));
      t.push(arch(sx * WX, WR, RA, WR * 1.42, 0.09, 1.5, 0x181b21, low ? 4 : 6));
    }
    // front + rear skid plates
    t.push(RB(1.5, 0.09, 0.5, 0.04, 0, BODY[1][3] + 0.02, noseZ + 0.36, 0xa8b0bb));
    t.push(RB(1.5, 0.09, 0.5, 0.04, 0, BODY[10][3] + 0.02, tailZ - 0.36, 0xa8b0bb));
    // roof spoiler over the tailgate
    t.push(RB(1.5, 0.1, 0.34, 0.04, 0, roofY + 0.02, cabZ1 - 0.12, 0x14161c));
  }

  if (S.sedan) {
    // four-door split: B-pillar, door shut lines and chrome window surround
    const midZ = (cabZ0 + cabZ1) * 0.5;
    for (const sx of [-1, 1]) {
      t.push(
        loft(sub(CABIN, midZ - 0.05, midZ + 0.05, 2), {
          segments: 3,
          theta0: sx < 0 ? 150 : 12,
          theta1: sx < 0 ? 178 : 40,
          inflate: 0.022,
          nUp,
          nDown: nDn,
        })
      );
      // door handles
      t.push(RB(0.07, 0.055, 0.24, 0.02, sx * (WX + 0.02), 0.78, midZ - 0.55, CHROME));
      t.push(RB(0.07, 0.055, 0.24, 0.02, sx * (WX + 0.02), 0.78, midZ + 0.62, CHROME));
    }
    // chrome belt-line trim along the glasshouse base
    for (const sx of [-1, 1]) {
      t.push(RB(0.05, 0.045, cabZ1 - cabZ0 - 0.3, 0.02, sx * (CABIN[3][2] + 0.02), CABIN[0][3] + 0.02, (cabZ0 + cabZ1) / 2, CHROME));
    }
  }

  if (S.muscle) {
    // twin bonnet-to-boot racing stripes
    for (const sx of [-1, 1]) {
      t.push(RB(0.2, 0.02, 1.5, 0.01, sx * 0.22, BODY[3][4] + 0.025, FA + 0.35, 0x101319));
      t.push(RB(0.2, 0.02, 0.9, 0.01, sx * 0.22, deckY + 0.02, tailZ - 0.75, 0x101319));
    }
    // side exhaust cut-outs behind the front arches
    for (const sx of [-1, 1]) t.push(RB(0.1, 0.12, 0.42, 0.04, sx * (WX + 0.01), 0.4, FA + 0.75, 0x0a0b0f));
  }
  // mirrors
  for (const sx of [-1, 1]) {
    t.push(RB(0.12, 0.05, 0.07, 0.02, sx * (WX + 0.01), mirrorY - 0.03, cabZ0 + 0.41, PLASTIC));
    t.push(B(0.02, 0.11, 0.12, sx * (WX + 0.255), mirrorY + 0.005, cabZ0 + 0.36, 0xd8e6f2));
  }
  // pillars
  for (const th of [[6, 26], [154, 174]]) {
    t.push(loft(sub(CABIN, cabZ0 + 0.02, cabZ0 + 0.76, 5), { segments: 4, theta0: th[0], theta1: th[1], inflate: 0.02, nUp, nDown: nDn }));
    t.push(loft(sub(CABIN, cabZ1 - 0.7, cabZ1 - 0.1, 4), { segments: 4, theta0: th[0], theta1: th[1], inflate: 0.02, nUp, nDown: nDn }));
  }
  t.forEach((g) => {
    if (!g.attributes.color) col(g, PLASTIC);
  });
  t.push(
    col(
      loft(sub(CABIN, cabZ0 + 0.66, cabZ0 + 0.78, 2), { segments: low ? 8 : 12, theta0: 38, theta1: 142, inflate: 0.024, nUp, nDown: nDn }),
      0x101216
    )
  );
  t.push(RB(0.05, 0.09, 0.26, 0.02, 0, CABIN[3][4] - 0.05, cabZ1 - 0.9, PLASTIC));

  /* -------------------------------- interior ------------------------------- */
  const dashZ = cabZ0 + 0.5;
  const seatZ = cabZ0 + 1.36;
  const floorY = CABIN[0][3] + 0.15;
  t.push(RB(1.36, 0.06, 1.6, 0.03, 0, floorY, cabZ0 + 1.2, 0x0c0d11));
  for (const sx of [-1, 1]) {
    t.push(RB(0.42, 0.12, 0.48, 0.06, sx * 0.34, floorY + 0.05, seatZ, 0x191c24));
    t.push(RB(0.4, 0.42, 0.12, 0.05, sx * 0.34, floorY + 0.21, seatZ + 0.26, 0x191c24));
    t.push(RB(0.24, 0.16, 0.1, 0.04, sx * 0.34, floorY + 0.45, seatZ + 0.25, 0x24272f));
    t.push(B(0.1, 0.28, 0.06, sx * 0.34, floorY + 0.19, seatZ + 0.2, 0xb32b40));
  }
  // dashboard with hooded binnacle + centre screen (visible in cockpit view)
  t.push(RB(1.34, 0.18, 0.36, 0.05, 0, floorY + 0.08, dashZ, 0x101319));
  t.push(RB(0.5, 0.12, 0.16, 0.03, -0.3, floorY + 0.16, dashZ + 0.1, 0x05070a));
  t.push(RB(0.36, 0.26, 0.05, 0.02, 0.16, floorY + 0.2, dashZ - 0.06, 0x05070a));
  t.push(RB(0.24, 0.05, 0.4, 0.02, 0, floorY + 0.04, dashZ + 0.5, 0x14171d));
  t.push(RB(0.1, 0.12, 0.06, 0.02, 0.16, floorY + 0.09, dashZ + 0.44, 0x2b2f38));
  const swR = new THREE.TorusGeometry(0.135, 0.028, 5, 12);
  swR.rotateX(-1.12);
  t.push(col(swR.translate(-0.3, floorY + 0.16, dashZ + 0.22), 0x0b0d11));
  t.push(B(0.2, 0.02, 0.05, -0.3, floorY + 0.16, dashZ + 0.24, 0x1a1d24));
  t.push(B(0.02, 0.1, 0.05, -0.3, floorY + 0.11, dashZ + 0.26, 0x1a1d24));

  /* -------------------------------- rear end -------------------------------- */
  t.push(RB(1.86, 0.34, 0.16, 0.05, 0, 0.42, tailZ - 0.1, 0x07080b));
  for (let i = 0; i < 5; i++) t.push(B(0.05, 0.3, 0.42, -0.66 + i * 0.33, 0.26, tailZ - 0.2, CARBON));
  t.push(RB(1.9, 0.09, 0.5, 0.03, 0, 0.13, tailZ - 0.26, CARBON));
  if (S.exhaust === 4) {
    for (const ex of [-0.52, -0.28, 0.28, 0.52]) {
      t.push(CY(0.085, 0.09, 0.22, low ? 8 : 12, ex, 0.42, tailZ + 0.02, CHROME, "z"));
      t.push(CY(0.06, 0.062, 0.18, low ? 6 : 10, ex, 0.42, tailZ + 0.06, 0x05060a, "z"));
    }
  } else if (S.exhaust === 2) {
    for (const ex of [-0.34, 0.34]) {
      t.push(CY(0.105, 0.115, 0.24, low ? 8 : 12, ex, 0.42, tailZ + 0.02, CHROME, "z"));
      t.push(CY(0.075, 0.08, 0.2, low ? 6 : 10, ex, 0.42, tailZ + 0.06, 0x05060a, "z"));
    }
  } else {
    t.push(RB(1.2, 0.1, 0.12, 0.04, 0, 0.34, tailZ - 0.02, 0x2a2e36));
  }
  // wings
  if (S.wing === "wing" || S.wing === "gt") {
    const tall = S.wing === "gt";
    const h = tall ? 0.5 : 0.26;
    const wz = tailZ - (tall ? 0.34 : 0.4);
    for (const sx of [-1, 1]) t.push(RB(0.07, h, 0.14, 0.02, sx * 0.72, deckY + h / 2, wz, CARBON));
    const wing = new RoundedBoxGeometry(tall ? 1.86 : 1.7, 0.05, tall ? 0.4 : 0.32, 1, 0.02);
    wing.rotateX(-0.17);
    t.push(col(wing.translate(0, deckY + h + 0.04, wz), 0x101318));
    if (tall) {
      for (const sx of [-1, 1]) t.push(B(0.03, 0.18, 0.38, sx * 0.93, deckY + h + 0.11, wz, CARBON));
    }
  }
  // lamp housings
  for (const sx of [-1, 1]) t.push(RB(0.58, 0.22, 0.2, 0.04, sx * 0.62, BODY[1][4] - 0.06, noseZ + 0.28, 0x05060a));
  t.push(RB(1.82, 0.2, 0.1, 0.03, 0, ty, tailZ - 0.05, 0x0a0b0f));

  /* ------------------------- baked wheels for traffic ----------------------- */
  const wseg = low ? 12 : 18;
  // SUVs run taller-walled tyres; sports cars run low-profile rubber
  const sidewall = S.suv ? 0.5 : 0.41;
  const wgeo = {
    tire: tireGeo(WR, WR * sidewall, wseg),
    rim: rimGeo(WR, WR * sidewall, low ? 10 : 16, S.spokes || 5),
  };
  if (!wgeo.tire) wgeo.tire = emptyGeo();
  if (!wgeo.rim) wgeo.rim = emptyGeo();
  const baked = [];
  for (const sx of [-1, 1]) {
    for (const az of [FA, RA]) {
      const tt = wgeo.tire.clone();
      const rr = wgeo.rim.clone();
      if (sx < 0) {
        tt.rotateY(Math.PI);
        rr.rotateY(Math.PI);
      }
      baked.push(tt.translate(sx * WX, WR, az));
      baked.push(rr.translate(sx * WX, WR, az));
    }
  }

  /* --------------------------------- lamps ---------------------------------- */
  const L = [];
  const LED = 0xeaf4ff;
  const DRL = 0x9ed8ff;
  const TAIL = 0xff1b32;
  const hz = noseZ + 0.19;
  const hy = BODY[1][4] - 0.06;
  const tz = tailZ + 0.01;
  for (const sx of [-1, 1]) {
    L.push(RB(0.46, 0.1, 0.08, 0.02, sx * 0.62, hy, hz, LED));
    L.push(CY(0.05, 0.05, 0.05, 9, sx * 0.52, hy, hz - 0.03, 0xffffff, "z"));
    L.push(CY(0.05, 0.05, 0.05, 9, sx * 0.73, hy, hz - 0.03, 0xffffff, "z"));
    L.push(B(0.52, 0.032, 0.05, sx * 0.62, hy - 0.11, hz - 0.02, DRL));
    L.push(B(0.032, 0.1, 0.05, sx * 0.86, hy - 0.06, hz, DRL));
    L.push(B(0.02, 0.03, 0.16, sx * (WX + 0.02), 0.72, FA + 0.5, 0xffa020));
  }
  // rear light signature per model
  if (S.tail === "quad") {
    for (const sx of [-1, 1]) {
      for (const ox of [0.4, 0.76]) {
        L.push(RING(0.115, 0.03, sx * ox, ty, tz, TAIL, 7));
        L.push(DISC(0.09, sx * ox, ty, tz - 0.012, 0x5c0710, 10));
      }
    }
    L.push(B(0.5, 0.03, 0.04, 0, ty - 0.14, tz, 0xff3b2a));
  } else if (S.tail === "bar") {
    L.push(B(1.72, 0.07, 0.05, 0, ty + 0.02, tz, TAIL));
    for (const sx of [-1, 1]) L.push(RB(0.34, 0.16, 0.05, 0.03, sx * 0.7, ty - 0.11, tz, 0xff3020));
  } else {
    for (const sx of [-1, 1]) {
      L.push(RB(0.42, 0.1, 0.05, 0.02, sx * 0.62, ty + 0.04, tz, TAIL));
      L.push(B(0.34, 0.035, 0.05, sx * 0.62, ty - 0.09, tz, 0xff3b2a));
    }
    L.push(B(1.4, 0.04, 0.04, 0, ty + 0.04, tz, TAIL));
  }
  L.push(B(0.44, 0.035, 0.05, 0, CABIN[4][4] - 0.16, cabZ1 - 0.2, 0xff2b3c));
  L.push(B(0.16, 0.05, 0.05, -0.24, ty - 0.19, tz, 0xfff2dc));
  L.push(B(0.16, 0.05, 0.05, 0.24, ty - 0.19, tz, 0xfff2dc));
  // instrument cluster glow (seen from the cockpit camera)
  L.push(RING(0.09, 0.014, -0.3, floorY + 0.17, dashZ + 0.03, 0x36c8ff, 6));
  L.push(B(0.3, 0.2, 0.01, 0.16, floorY + 0.2, dashZ - 0.038, 0x1b6fa8));

  const trimSolo = fuse(t.map((g) => g.clone()));
  const trimBaked = fuse(t.concat(baked));

  return {
    shell: shellGeo,
    trim: trimSolo,
    trimBaked,
    glass: loft(CABIN, { segments: seg, nUp, nDown: nDn }),
    lamps: fuse(L),
    wheel: wgeo,
    axles: [FA, RA],
    wheelX: WX,
    wheelR: WR,
    shadowW: 2.6,
    shadowL: (tailZ - noseZ) * 1.35,
    shadowZ: 0.1,
    headZ: hz - 0.03,
    headX: 0.62,
    headY: hy,
    tailZ: tz + 0.03,
    tailX: 0.62,
    tailY: ty,
    // cockpit camera anchor (driver's eyepoint)
    eye: new THREE.Vector3(-0.3, floorY + 0.53, seatZ - 0.28),
  };
}

/* -------------------------------------------------------------------------- */
/*                              delivery truck                                */
/* -------------------------------------------------------------------------- */

const CAB = [
  [-4.05, 0.72, 0.95, 1.0, 1.55],
  [-3.9, 1.0, 1.22, 0.86, 1.95],
  [-3.5, 1.12, 1.28, 0.8, 2.42],
  [-2.9, 1.14, 1.3, 0.78, 2.62],
  [-2.3, 1.14, 1.3, 0.78, 2.66],
  [-1.9, 1.12, 1.28, 0.8, 2.6],
];

function buildTruck() {
  const low = A.low;
  const seg = low ? 12 : 16;
  const lopt = { segments: seg, nUp: 5.5, nDown: 6.5 };
  const shell = [];
  shell.push(loft(CAB, lopt));
  shell.push(loftCap(CAB[0], true, lopt));
  shell.push(loftCap(CAB[CAB.length - 1], false, lopt));
  shell.push(RB(2.6, 2.66, 6.7, 0.09, 0, 2.36, 1.75, 0xffffff, 1));
  const defl = new RoundedBoxGeometry(2.3, 0.5, 1.1, 1, 0.16);
  defl.rotateX(0.34);
  shell.push(col(defl.translate(0, 2.72, -2.1), 0xf0f0f0));
  for (const sx of [-1, 1]) {
    shell.push(arch(sx * 1.12, 0.62, -3.05, 0.86, 0.12, 1.3, 0xffffff, low ? 4 : 6));
    shell.push(arch(sx * 1.12, 0.62, 2.0, 0.86, 0.12, 1.3, 0xffffff, low ? 4 : 6));
  }

  const t = [];
  t.push(RB(2.2, 0.24, 8.4, 0.05, 0, 0.6, 0.6, 0x111318));
  t.push(RB(2.66, 0.3, 6.7, 0.04, 0, 0.98, 1.75, 0x191c22));
  for (let i = 0; i < 7; i++) t.push(B(2.64, 2.5, 0.05, 0, 2.36, -1.2 + i * 0.95, 0x9aa2ae));
  t.push(RB(2.68, 0.16, 6.74, 0.03, 0, 3.66, 1.75, 0xb6bec9));
  t.push(RB(2.34, 0.34, 0.24, 0.06, 0, 0.72, -4.2, CHROME));
  t.push(RB(1.9, 0.62, 0.16, 0.05, 0, 1.5, -4.14, 0x0a0b0f));
  for (let i = 0; i < 4; i++) t.push(B(1.84, 0.05, 0.08, 0, 1.28 + i * 0.15, -4.2, CHROME));
  t.push(col(loft(sub(CAB, -4.0, -3.94, 2), { segments: seg, theta0: 26, theta1: 154, inflate: 0.032, nUp: 5.5, nDown: 6.5 }), 0x0e1015));
  t.push(B(0.9, 0.03, 0.03, -0.4, 1.72, -3.78, 0x111318));
  t.push(B(0.9, 0.03, 0.03, 0.5, 1.72, -3.78, 0x111318));
  for (const sx of [-1, 1]) {
    t.push(B(0.05, 0.05, 0.3, sx * 1.24, 2.1, -3.35, 0x22252c));
    t.push(RB(0.09, 0.52, 0.2, 0.04, sx * 1.4, 1.95, -3.3, 0x1a1d23));
    t.push(B(0.02, 0.46, 0.16, sx * 1.45, 1.95, -3.3, 0xcfe0ee));
  }
  t.push(CY(0.11, 0.11, 1.9, low ? 8 : 12, -1.2, 1.5, -1.55, CHROME, "y"));
  t.push(CY(0.32, 0.32, 1.1, low ? 8 : 12, 1.22, 0.86, -1.3, 0xa9b2bd, "z"));
  for (const sx of [-1, 1]) t.push(B(0.6, 0.5, 0.04, sx * 1.1, 0.32, 3.0, 0x0d0e12));
  t.push(RB(2.5, 2.4, 0.08, 0.03, 0, 2.3, 5.13, 0xa8b0bb));
  t.push(B(0.06, 2.3, 0.1, 0, 2.3, 5.17, 0x2a2e36));
  for (const sx of [-1, 1]) t.push(CY(0.03, 0.03, 1.9, 6, sx * 0.5, 2.3, 5.19, CHROME, "y"));

  const wseg = low ? 12 : 18;
  const wgeo = { tire: tireGeo(0.62, 0.2, wseg), rim: rimGeo(0.62, 0.2, low ? 8 : 12, 6) };
  if (!wgeo.tire) wgeo.tire = emptyGeo();
  if (!wgeo.rim) wgeo.rim = emptyGeo();
  const axles = [-3.05, 1.72, 2.9];
  const baked = [];
  for (const sx of [-1, 1]) {
    for (const az of axles) {
      const tt = wgeo.tire.clone();
      const rr = wgeo.rim.clone();
      if (sx < 0) {
        tt.rotateY(Math.PI);
        rr.rotateY(Math.PI);
      }
      baked.push(tt.translate(sx * 1.12, 0.62, az));
      baked.push(rr.translate(sx * 1.12, 0.62, az));
    }
  }

  const L = [];
  for (const sx of [-1, 1]) {
    L.push(RB(0.44, 0.26, 0.08, 0.03, sx * 0.86, 1.0, -4.2, 0xf2f7ff));
    L.push(B(0.4, 0.05, 0.05, sx * 0.86, 0.84, -4.22, 0xffb648));
    L.push(RB(0.26, 0.5, 0.06, 0.03, sx * 0.98, 1.2, 5.18, 0xff1b32));
    L.push(B(0.24, 0.12, 0.05, sx * 0.98, 0.86, 5.18, 0xffb648));
  }
  for (let i = 0; i < 5; i++) L.push(B(0.13, 0.06, 0.09, -0.8 + i * 0.4, 2.98, -2.52, 0xffb020));
  L.push(B(2.2, 0.06, 0.06, 0, 3.7, 5.1, 0xff2a2a));

  const trimSolo = fuse(t.map((g) => g.clone()));
  const trimBaked = fuse(t.concat(baked));

  return {
    shell: fuse(shell),
    trim: trimSolo,
    trimBaked,
    glass: fuse([
      loft(sub(CAB, -3.96, -3.5, 4), { segments: seg, theta0: 26, theta1: 154, inflate: 0.016, nUp: 5.5, nDown: 6.5 }),
      loft(sub(CAB, -3.44, -2.05, 3), { segments: 4, theta0: 10, theta1: 44, inflate: 0.016, nUp: 5.5, nDown: 6.5 }),
      loft(sub(CAB, -3.44, -2.05, 3), { segments: 4, theta0: 136, theta1: 170, inflate: 0.016, nUp: 5.5, nDown: 6.5 }),
    ]),
    lamps: fuse(L),
    wheel: wgeo,
    axles,
    wheelX: 1.12,
    wheelR: 0.62,
    shadowW: 3.6,
    shadowL: 10.5,
    shadowZ: 0.6,
    headZ: -4.24,
    headX: 0.86,
    headY: 0.98,
    tailZ: 5.22,
    tailX: 0.98,
    tailY: 1.2,
    eye: new THREE.Vector3(-0.4, 2.0, -3.2),
  };
}

/** last-resort vehicle: only indexed primitives, cannot fail */
function buildFallbackCar() {
  const shell = fuse([
    RB(1.9, 0.5, 4.3, 0.18, 0, 0.62, 0, 0xffffff),
    RB(1.5, 0.44, 1.9, 0.16, 0, 1.06, 0.2, 0xffffff),
  ]);
  const trim = fuse([
    B(2.0, 0.16, 0.5, 0, 0.5, -2.0, 0x14161c),
    B(2.0, 0.16, 0.5, 0, 0.5, 2.0, 0x14161c),
  ]);
  const wseg = 10;
  const wgeo = { tire: tireGeo(0.38, 0.16, wseg), rim: rimGeo(0.38, 0.16, wseg, 5) };
  return {
    shell,
    trim,
    trimBaked: trim,
    glass: fuse([B(1.4, 0.4, 1.7, 0, 1.1, 0.2, 0x88aacc)]),
    lamps: fuse([
      B(0.5, 0.14, 0.08, -0.6, 0.72, -2.16, 0xeaf4ff),
      B(0.5, 0.14, 0.08, 0.6, 0.72, -2.16, 0xeaf4ff),
      B(0.5, 0.14, 0.08, -0.6, 0.78, 2.16, 0xff1b32),
      B(0.5, 0.14, 0.08, 0.6, 0.78, 2.16, 0xff1b32),
    ]),
    wheel: wgeo,
    axles: [-1.42, 1.46],
    wheelX: 0.92,
    wheelR: 0.38,
    shadowW: 2.6,
    shadowL: 6.2,
    shadowZ: 0.1,
    headZ: -2.18,
    headX: 0.6,
    headY: 0.72,
    tailZ: 2.2,
    tailX: 0.6,
    tailY: 0.78,
    eye: new THREE.Vector3(-0.3, 1.12, 0.9),
  };
}

/** guarantee every field a caller relies on actually exists */
function validateGeo(G) {
  if (!G) return null;
  for (const k of ["shell", "trim", "trimBaked", "glass", "lamps"]) {
    if (!G[k]) G[k] = emptyGeo();
  }
  if (!G.wheel) G.wheel = { tire: emptyGeo(), rim: emptyGeo() };
  if (!G.wheel.tire) G.wheel.tire = emptyGeo();
  if (!G.wheel.rim) G.wheel.rim = emptyGeo();
  if (!G.axles || !G.axles.length) G.axles = [-1.42, 1.46];
  if (!G.eye) G.eye = new THREE.Vector3(-0.3, 1.1, 0.9);
  if (!G.wheelX) G.wheelX = 0.92;
  if (!G.wheelR) G.wheelR = 0.38;
  if (!G.shadowW) G.shadowW = 2.6;
  if (!G.shadowL) G.shadowL = 6.2;
  if (G.shadowZ === undefined) G.shadowZ = 0.1;
  return G;
}

/**
 * Free the GPU buffers of any model that is no longer on screen.
 *
 * This is what keeps 13 detailed cars affordable: geometry is built lazily on
 * first use (so the other 12 never exist), and when the player picks a new car
 * the previous one is released. Only the active player car + the small traffic
 * fleet are ever resident.
 *
 * @param {string[]} keep ids that must stay loaded
 */
export function releaseCarGeo(keep) {
  if (!A) return;
  const keepSet = new Set(keep || []);
  let freed = 0;
  A.geo.forEach((v, id) => {
    if (keepSet.has(id)) return;
    ["shell", "trim", "trimBaked", "glass", "lamps"].forEach((k) => v[k] && v[k].dispose && v[k].dispose());
    if (v.wheel) {
      v.wheel.tire && v.wheel.tire.dispose();
      v.wheel.rim && v.wheel.rim.dispose();
    }
    A.geo.delete(id);
    freed++;
  });
  return freed;
}

function kindGeo(kind) {
  if (A.geo.has(kind)) return A.geo.get(kind);
  let g = null;
  try {
    g = validateGeo(kind === "truck" ? buildTruck() : buildSportsCar(getPreset(kind)));
  } catch (e) {
    console.error("[car] failed to build model '" + kind + "', using fallback", e);
    g = null;
  }
  if (!g) {
    try {
      g = validateGeo(buildFallbackCar());
    } catch (e) {
      console.error("[car] fallback model failed too", e);
      g = validateGeo({});
    }
  }
  A.geo.set(kind, g);
  return g;
}

/* -------------------------------------------------------------------------- */
/*                                 assembly                                   */
/* -------------------------------------------------------------------------- */

function glowPlanes(specs) {
  const parts = [];
  for (const s of specs) {
    const p = new THREE.PlaneGeometry(s.w, s.h);
    if (s.flat) p.rotateX(-Math.PI / 2);
    parts.push(col(p.translate(s.x, s.y, s.z), s.c));
  }
  return fuse(parts);
}

export function createCar(kind, colorHex, isPlayer) {
  if (!A) {
    // assets unavailable — hand back a structurally valid empty car so every
    // consumer (camera anchor, wheels, lights, paint swap) stays safe
    console.error("[car] createCar() called before initCarAssets()");
    const stub = new THREE.Group();
    stub.userData = {
      kind,
      G: { eye: new THREE.Vector3(-0.3, 1.1, 0.9), wheelR: 0.38, axles: [-1.42, 1.46], wheelX: 0.92 },
      wheels: [],
      roll: 0,
    };
    return stub;
  }
  const G = kindGeo(kind);
  const group = new THREE.Group();
  // the player owns a private paint instance so the cockpit view can flip it
  // to double-sided (giving a real enclosed cabin) without affecting traffic
  const paint = isPlayer ? soloPaint(colorHex) : paintMaterial(colorHex);

  const shell = new THREE.Mesh(G.shell, paint);
  const trim = new THREE.Mesh(isPlayer ? G.trim : G.trimBaked, A.trim);
  const glass = new THREE.Mesh(G.glass, isPlayer ? A.glass.clone() : A.glass);
  const lamps = new THREE.Mesh(G.lamps, A.lamp);
  glass.renderOrder = 2;
  group.add(shell, trim, glass, lamps);
  if (A.shadows) {
    shell.castShadow = true;
    trim.castShadow = true;
  }

  const wheels = [];
  if (isPlayer && G.wheel && G.wheel.tire && G.wheel.rim) {
    for (const sx of [-1, 1]) {
      for (let ai = 0; ai < G.axles.length; ai++) {
        const pivot = new THREE.Group();
        pivot.position.set(sx * G.wheelX, G.wheelR, G.axles[ai]);
        pivot.rotation.y = sx < 0 ? Math.PI : 0;
        const spin = new THREE.Group();
        const tm = new THREE.Mesh(G.wheel.tire, A.tire);
        const rm = new THREE.Mesh(G.wheel.rim, A.rim);
        if (A.shadows) {
          tm.castShadow = true;
          rm.castShadow = true;
        }
        spin.add(tm, rm);
        pivot.add(spin);
        group.add(pivot);
        wheels.push({ pivot, spin, steer: ai === 0, flip: sx < 0 });
      }
    }
  }

  const rearGlow = new THREE.Mesh(
    glowPlanes([
      { w: 1.6, h: 1.6, x: -G.tailX, y: G.tailY, z: G.tailZ + 0.02, c: 0xff2436 },
      { w: 1.6, h: 1.6, x: G.tailX, y: G.tailY, z: G.tailZ + 0.02, c: 0xff2436 },
    ]),
    A.glowShared.clone()
  );
  rearGlow.renderOrder = 3;
  group.add(rearGlow);

  let frontGlow = null;
  if (isPlayer) {
    frontGlow = new THREE.Mesh(
      glowPlanes([
        { w: 2.2, h: 3.0, x: -G.headX, y: 0.24, z: G.headZ - 0.6, c: 0xfff0c8, flat: true },
        { w: 2.2, h: 3.0, x: G.headX, y: 0.24, z: G.headZ - 0.6, c: 0xfff0c8, flat: true },
        { w: 1.35, h: 1.35, x: -G.headX, y: G.headY, z: G.headZ - 0.04, c: 0xdfeeff },
        { w: 1.35, h: 1.35, x: G.headX, y: G.headY, z: G.headZ - 0.04, c: 0xdfeeff },
      ]),
      A.glowShared.clone()
    );
    frontGlow.renderOrder = 3;
    group.add(frontGlow);
  }

  // wet-road light smear: a long additive streak trailing the tail lamps
  const wetGlow = new THREE.Mesh(
    glowPlanes([
      { w: 1.5, h: 9, x: -G.tailX, y: 0.045, z: G.tailZ + 4.2, c: 0xff1c30, flat: true },
      { w: 1.5, h: 9, x: G.tailX, y: 0.045, z: G.tailZ + 4.2, c: 0xff1c30, flat: true },
    ]),
    A.glowShared.clone()
  );
  wetGlow.material.opacity = 0;
  wetGlow.renderOrder = 1;
  group.add(wetGlow);

  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(G.shadowW, G.shadowL), A.shadow);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0, 0.02, G.shadowZ);
  shadow.renderOrder = -1;
  group.add(shadow);

  group.userData = {
    kind,
    G,
    bodyMesh: shell,
    trimMesh: trim,
    glassMesh: glass,
    lightMesh: lamps,
    bodyMat: paint,
    glassMat: glass.material,
    shadow,
    wheels,
    rearGlow,
    frontGlow,
    wetGlow,
    roll: 0,
  };
  return group;
}

/** swap the paint colour of an existing car without rebuilding geometry */
export function setCarPaint(car, hex, isPlayer) {
  const m = isPlayer ? soloPaint(hex) : paintMaterial(hex);
  car.userData.bodyMat = m;
  car.userData.bodyMesh.material = m;
}

/** enclose the cabin when looking from inside the car */
export function setCockpitMode(car, on) {
  const m = car.userData && car.userData.bodyMat;
  if (!m) return;
  const want = on ? THREE.DoubleSide : THREE.FrontSide;
  if (m.side !== want) {
    m.side = want;
    m.needsUpdate = true;
  }
}

/* -------------------------------------------------------------------------- */
/*                                  runtime                                   */
/* -------------------------------------------------------------------------- */

export function updateWheels(car, dt, speed, steerNorm, slip) {
  const u = car.userData;
  if (!u || !u.wheels.length) return;
  const dr = (speed * dt) / u.G.wheelR;
  u.roll = (u.roll - dr * (slip ? 1.55 : 1)) % (Math.PI * 2);
  const st = Math.max(-0.42, Math.min(0.42, steerNorm));
  for (const w of u.wheels) {
    w.spin.rotation.x = w.flip ? -u.roll : u.roll;
    if (w.steer) w.pivot.rotation.y = (w.flip ? Math.PI : 0) + st;
  }
}

export function updateCarNight(night, wet) {
  if (!A) return;
  const env = night > 0.55 ? A.env.night : A.env.day;
  if (A.trim.envMap !== env) {
    A.trim.envMap = env;
    A.rim.envMap = env;
    A.trim.needsUpdate = true;
    A.rim.needsUpdate = true;
    A.glass.envMap = env;
    A.glass.needsUpdate = true;
    eachPaint((m) => {
      m.envMap = env;
      m.needsUpdate = true;
    });
  }
  const gi = 1 - night * 0.45;
  const wetBoost = 1 + (wet || 0) * 0.35;
  A.trim.envMapIntensity = (0.75 * gi + night * 0.5) * wetBoost;
  A.rim.envMapIntensity = (1.25 * gi + night * 0.6) * wetBoost;
  A.glass.envMapIntensity = (A.low ? 1.5 : 1.9) * gi + night * 0.9;
  eachPaint((m) => {
    m.envMapIntensity = ((A.low ? 1.0 : 1.15) * gi + night * 0.6) * wetBoost;
    // wet paint reads glossier and slightly darker
    m.roughness = (A.low ? 0.26 : 0.3) * (1 - (wet || 0) * 0.45);
  });
  A.lamp.color.setScalar(0.82 + night * 0.18);
  A.glowShared.opacity = 0.18 + night * 0.62;
  A.shadow.opacity = (A.shadows ? 0.34 : 0.52) - night * 0.24;
}

export function updateCarLights(car, night, braking, boosting, wet, cockpit) {
  const u = car.userData;
  if (!u) return;
  if (u.frontGlow) {
    u.frontGlow.material.opacity = 0.1 + night * 0.75 + (boosting ? 0.15 : 0);
    u.frontGlow.visible = !cockpit;
  }
  if (u.rearGlow) {
    const target = (braking ? 1.0 : 0.16 + night * 0.5) + (boosting ? 0.25 : 0);
    const m = u.rearGlow.material;
    m.opacity += (target - m.opacity) * 0.35;
  }
  if (u.wetGlow) {
    const w = (wet || 0) * (0.12 + night * 0.5) * (braking ? 2.2 : 1);
    u.wetGlow.material.opacity += (w - u.wetGlow.material.opacity) * 0.2;
    u.wetGlow.visible = w > 0.01;
  }
  if (u.glassMat && u.glassMat !== A.glass) {
    const want = cockpit ? 0.14 : A.low ? 0.76 : 0.7;
    u.glassMat.opacity += (want - u.glassMat.opacity) * 0.25;
  }
}

export function setCarShadows(on) {
  if (A) A.shadows = on;
}
