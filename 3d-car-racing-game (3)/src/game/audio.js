/**
 * NEON RUSH — Sound engine
 * Pure WebAudio synthesis: no external files, fully offline-capable.
 */

function makeNoiseBuffer(ctx, seconds = 2) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    const white = Math.random() * 2 - 1;
    last = (last + 0.02 * white) / 1.02;
    d[i] = last * 3.2 + white * 0.35;
  }
  return buf;
}

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this.engineNodes = null;
    this.screechNodes = null;
    this.ready = false;
    this.failed = false;
    this._unlocked = false;
    // Blanket safety net: an audio failure (blocked context, exhausted node
    // pool, backgrounded tab on iOS) must never propagate into the game loop.
    const guard = [
      "startEngine",
      "stopEngine",
      "setEngine",
      "setScreech",
      "crash",
      "explode",
      "whoosh",
      "pickup",
      "blip",
      "ui",
      "beep",
      "gameOver",
      "setMuted",
      "refresh",
    ];
    for (const name of guard) {
      const fn = this[name];
      if (typeof fn !== "function") continue;
      this[name] = (...args) => {
        try {
          return fn.apply(this, args);
        } catch (e) {
          return undefined;
        }
      };
    }
  }

  init() {
    if (this.ctx || this.failed) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) {
      this.failed = true;
      return;
    }
    try {
      this.ctx = new AC({ latencyHint: "interactive" });
    } catch (e) {
      this.failed = true;
      return;
    }
    try {
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0.0001 : 0.75;
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.ratio.value = 8;
      this.master.connect(comp);
      comp.connect(this.ctx.destination);
      // shorter noise bed on mobile: 2s of stereo-free noise is plenty
      this.noise = makeNoiseBuffer(this.ctx, 1.5);
      this.ready = true;
    } catch (e) {
      this.failed = true;
      this.ready = false;
    }
  }

  /**
   * Must be called from inside a real user-gesture handler on mobile.
   * iOS/Android only allow an AudioContext to leave "suspended" state there.
   * Every call is defensive: audio must never be able to crash the game.
   */
  resume() {
    try {
      this.init();
      if (!this.ctx) return;
      if (this.ctx.state === "suspended" || this.ctx.state === "interrupted") {
        const p = this.ctx.resume();
        if (p && p.catch) p.catch(() => {});
      }
      // iOS needs an actual sound scheduled during the gesture to fully unlock
      if (!this._unlocked && this.ctx.state === "running") {
        this._unlocked = true;
        try {
          const s = this.ctx.createBufferSource();
          s.buffer = this.ctx.createBuffer(1, 1, this.ctx.sampleRate);
          s.connect(this.ctx.destination);
          s.start(0);
        } catch (e) {
          /* non-fatal */
        }
      }
    } catch (e) {
      /* audio unavailable — game continues silently */
    }
  }

  /** Re-arm after the OS interrupts audio (call, alarm, tab switch). */
  refresh() {
    if (this.ctx && this.ctx.state !== "running") this.resume();
  }

  setMuted(m) {
    this.muted = m;
    if (this.master && this.ctx) {
      this.master.gain.cancelScheduledValues(this.ctx.currentTime);
      this.master.gain.setTargetAtTime(m ? 0.0001 : 0.75, this.ctx.currentTime, 0.05);
    }
  }

  /* ------------------------------- engine loop ------------------------------ */
  startEngine() {
    if (!this.ready || this.engineNodes) return;
    const ctx = this.ctx;
    const out = ctx.createGain();
    out.gain.value = 0.0001;
    out.connect(this.master);

    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 700;
    lp.Q.value = 4;
    lp.connect(out);

    const o1 = ctx.createOscillator();
    o1.type = "sawtooth";
    o1.frequency.value = 55;
    const g1 = ctx.createGain();
    g1.gain.value = 0.5;
    o1.connect(g1);
    g1.connect(lp);

    const o2 = ctx.createOscillator();
    o2.type = "square";
    o2.frequency.value = 27;
    const g2 = ctx.createGain();
    g2.gain.value = 0.32;
    o2.connect(g2);
    g2.connect(lp);

    const n = ctx.createBufferSource();
    n.buffer = this.noise;
    n.loop = true;
    const nf = ctx.createBiquadFilter();
    nf.type = "bandpass";
    nf.frequency.value = 160;
    nf.Q.value = 0.8;
    const ng = ctx.createGain();
    ng.gain.value = 0.18;
    n.connect(nf);
    nf.connect(ng);
    ng.connect(out);

    o1.start();
    o2.start();
    n.start();
    out.gain.setTargetAtTime(0.16, ctx.currentTime, 0.4);
    this.engineNodes = { o1, o2, n, out, lp, nf, ng };
  }

  stopEngine() {
    if (!this.engineNodes) return;
    const { o1, o2, n, out } = this.engineNodes;
    const t = this.ctx.currentTime;
    out.gain.cancelScheduledValues(t);
    out.gain.setTargetAtTime(0.0001, t, 0.12);
    setTimeout(() => {
      try {
        o1.stop();
        o2.stop();
        n.stop();
        out.disconnect();
      } catch (e) {
        /* already stopped */
      }
    }, 400);
    this.engineNodes = null;
  }

  setEngine(rpm, throttle, boost = 0) {
    if (!this.engineNodes || !this.ctx) return;
    const t = this.ctx.currentTime;
    const { o1, o2, lp, out, ng } = this.engineNodes;
    const wob = Math.sin(t * 22) * 3.5;
    o1.frequency.setTargetAtTime(58 + rpm * 250 + wob + boost * 40, t, 0.05);
    o2.frequency.setTargetAtTime(29 + rpm * 122 + boost * 20, t, 0.05);
    lp.frequency.setTargetAtTime(420 + rpm * 2700 + throttle * 500, t, 0.08);
    out.gain.setTargetAtTime(0.1 + throttle * 0.08 + rpm * 0.06, t, 0.15);
    ng.gain.setTargetAtTime(0.1 + rpm * 0.18, t, 0.2);
  }

  /* ------------------------------- tyre screech ----------------------------- */
  setScreech(on, amount = 1) {
    if (!this.ready) return;
    if (on && !this.screechNodes) {
      const ctx = this.ctx;
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      src.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 2100;
      bp.Q.value = 7;
      const g = ctx.createGain();
      g.gain.value = 0.0001;
      src.connect(bp);
      bp.connect(g);
      g.connect(this.master);
      src.start();
      this.screechNodes = { src, g, bp };
    }
    if (this.screechNodes) {
      const t = this.ctx.currentTime;
      this.screechNodes.g.gain.setTargetAtTime(on ? 0.05 * amount : 0.0001, t, on ? 0.05 : 0.12);
      this.screechNodes.bp.frequency.setTargetAtTime(1700 + amount * 900, t, 0.1);
    }
  }

  /* --------------------------------- one shots ------------------------------ */
  _env(node, t, a, d, peak) {
    node.gain.setValueAtTime(0.0001, t);
    node.gain.linearRampToValueAtTime(peak, t + a);
    node.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }

  crash(strength = 1) {
    if (!this.ready) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = "lowpass";
    bp.frequency.setValueAtTime(2600, t);
    bp.frequency.exponentialRampToValueAtTime(160, t + 0.5);
    const g = ctx.createGain();
    this._env(g, t, 0.005, 0.55 * strength, 0.75 * strength);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.master);
    src.start(t);
    src.stop(t + 0.9);

    const o = ctx.createOscillator();
    o.type = "sine";
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(35, t + 0.45);
    const og = ctx.createGain();
    this._env(og, t, 0.005, 0.45, 0.7 * strength);
    o.connect(og);
    og.connect(this.master);
    o.start(t);
    o.stop(t + 0.7);
  }

  explode() {
    this.crash(1.4);
    if (!this.ready) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + 0.05;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = "bandpass";
    f.frequency.setValueAtTime(900, t);
    f.frequency.exponentialRampToValueAtTime(90, t + 1.2);
    f.Q.value = 0.7;
    const g = ctx.createGain();
    this._env(g, t, 0.01, 1.3, 0.9);
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start(t);
    src.stop(t + 1.6);
  }

  whoosh() {
    if (!this.ready) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.value = 3.5;
    bp.frequency.setValueAtTime(500, t);
    bp.frequency.exponentialRampToValueAtTime(2600, t + 0.16);
    bp.frequency.exponentialRampToValueAtTime(420, t + 0.36);
    const g = ctx.createGain();
    this._env(g, t, 0.03, 0.32, 0.28);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.master);
    src.start(t);
    src.stop(t + 0.5);
  }

  pickup() {
    if (!this.ready) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    [0, 0.07, 0.14].forEach((off, i) => {
      const o = ctx.createOscillator();
      o.type = i === 2 ? "triangle" : "square";
      o.frequency.setValueAtTime(520 + i * 260, t + off);
      o.frequency.exponentialRampToValueAtTime(900 + i * 420, t + off + 0.12);
      const g = ctx.createGain();
      this._env(g, t + off, 0.005, 0.13, 0.16);
      o.connect(g);
      g.connect(this.master);
      o.start(t + off);
      o.stop(t + off + 0.25);
    });
  }

  blip(freq = 620, dur = 0.09, type = "square", vol = 0.14) {
    if (!this.ready) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    const g = ctx.createGain();
    this._env(g, t, 0.004, dur, vol);
    o.connect(g);
    g.connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.06);
  }

  ui() {
    this.blip(720, 0.06, "square", 0.1);
  }

  beep(high = false) {
    this.blip(high ? 900 : 480, high ? 0.25 : 0.12, "triangle", 0.18);
  }

  gameOver() {
    if (!this.ready) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(340, t);
    o.frequency.exponentialRampToValueAtTime(60, t + 1.1);
    const f = ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.setValueAtTime(1600, t);
    f.frequency.exponentialRampToValueAtTime(200, t + 1.1);
    const g = ctx.createGain();
    this._env(g, t, 0.02, 1.1, 0.22);
    o.connect(f);
    f.connect(g);
    g.connect(this.master);
    o.start(t);
    o.stop(t + 1.4);
  }
}
