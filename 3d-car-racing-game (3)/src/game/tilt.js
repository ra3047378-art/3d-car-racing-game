/**
 * NEON RUSH — device-orientation (gyroscope) steering
 *
 * Reads the phone's roll angle and converts it to a normalised steering axis
 * in the range -1..1. Designed to be cheap: a single passive listener writes
 * to a field, and the game loop samples it — there is no per-frame work here.
 *
 * Handles the awkward parts of the real world:
 *  - iOS 13+ requires an explicit permission prompt from a user gesture.
 *  - The relevant axis flips depending on screen orientation (landscape-left
 *    vs landscape-right vs portrait), so we resolve it per reading.
 *  - Every phone is held at a different resting angle, so we calibrate a
 *    neutral offset when steering is enabled.
 */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function tiltSupported() {
  return typeof window !== "undefined" && typeof window.DeviceOrientationEvent !== "undefined";
}

/** iOS 13+ gates the sensor behind an explicit user-gesture permission call. */
export function tiltNeedsPermission() {
  return (
    tiltSupported() &&
    typeof window.DeviceOrientationEvent.requestPermission === "function"
  );
}

export class TiltSteering {
  /**
   * @param {object} o
   *  - dead      dead zone in degrees around neutral (default 3)
   *  - range     degrees of tilt for full lock (default 26)
   *  - smooth    smoothing factor per second (higher = snappier)
   */
  constructor(o) {
    o = o || {};
    this.dead = o.dead === undefined ? 3 : o.dead;
    this.range = o.range === undefined ? 26 : o.range;
    this.smooth = o.smooth === undefined ? 11 : o.smooth;

    this.enabled = false;
    this.active = false; // true once we've actually received a reading
    this.permission = tiltNeedsPermission() ? "prompt" : tiltSupported() ? "granted" : "unsupported";

    this.raw = 0; // latest resolved roll in degrees
    this.neutral = 0; // calibrated resting angle
    this.axis = 0; // smoothed steering output, -1..1
    this._target = 0;
    this._got = false;
    this._needCal = false;

    // pitch axis: +1 = tilt forward (accelerate), -1 = tilt back (brake)
    this.pitchDead = o.pitchDead === undefined ? 7 : o.pitchDead;
    this.pitchRange = o.pitchRange === undefined ? 24 : o.pitchRange;
    this.rawPitch = 0;
    this.neutralPitch = 0;
    this.pitch = 0;
    this._pitchTarget = 0;

    this._onOrient = this._onOrient.bind(this);
  }

  /** Screen rotation in degrees, normalised. */
  _screenAngle() {
    if (typeof window.orientation === "number") return window.orientation;
    if (window.screen && window.screen.orientation) return window.screen.orientation.angle || 0;
    return 0;
  }

  /** Resolve the roll (steering) angle for the CURRENT screen orientation. */
  _roll(e) {
    const beta = e.beta || 0; // front/back tilt
    const gamma = e.gamma || 0; // left/right tilt
    const angle = this._screenAngle();
    // In landscape the phone's "left/right" maps onto beta, and its sign
    // depends on which way the device was rotated.
    if (angle === 90) return -beta;
    if (angle === -90 || angle === 270) return beta;
    if (angle === 180) return -gamma;
    return gamma; // portrait
  }

  /**
   * Resolve the PITCH angle (tilt the top edge away = accelerate, pull it
   * back toward you = brake). This is the axis perpendicular to _roll.
   */
  _pitch(e) {
    const beta = e.beta || 0;
    const gamma = e.gamma || 0;
    const angle = this._screenAngle();
    if (angle === 90) return gamma;
    if (angle === -90 || angle === 270) return -gamma;
    if (angle === 180) return -beta;
    return beta;
  }

  _onOrient(e) {
    if (!this.enabled) return;
    if (e.beta === null && e.gamma === null) return;
    const r = this._roll(e);
    if (!isFinite(r)) return;
    const pch = this._pitch(e);
    this.raw = r;
    this.rawPitch = pch;
    if (!this._got || this._needCal) {
      this._got = true;
      this._needCal = false;
      this.neutral = r;
      this.neutralPitch = pch;
    }
    this.active = true;

    const rel = r - this.neutral;
    const mag = Math.abs(rel);
    if (mag <= this.dead) {
      this._target = 0;
    } else {
      // re-scale past the dead zone so control is continuous, not a jump
      const eff = (mag - this.dead) / Math.max(1, this.range - this.dead);
      // slight curve: gentle near centre, firmer at the extremes
      const shaped = eff * eff * 0.45 + eff * 0.55;
      this._target = clamp(shaped, 0, 1) * Math.sign(rel);
    }

    // pitch: tilt the top of the phone away from you to accelerate,
    // pull it back toward you to brake. Wider dead zone than steering
    // because players naturally rock the handset while cornering.
    const pRel = pch - this.neutralPitch;
    const pMag = Math.abs(pRel);
    if (pMag <= this.pitchDead) {
      this._pitchTarget = 0;
    } else {
      const eff = (pMag - this.pitchDead) / Math.max(1, this.pitchRange - this.pitchDead);
      this._pitchTarget = clamp(eff, 0, 1) * Math.sign(pRel);
    }
  }

  /**
   * Ask for permission (must be called from a user gesture on iOS) and start.
   * @returns {Promise<string>} resolved permission state
   */
  async enable() {
    if (!tiltSupported()) {
      this.permission = "unsupported";
      return this.permission;
    }
    if (tiltNeedsPermission()) {
      try {
        const res = await window.DeviceOrientationEvent.requestPermission();
        this.permission = res === "granted" ? "granted" : "denied";
        if (res !== "granted") return this.permission;
      } catch (err) {
        this.permission = "denied";
        return this.permission;
      }
    } else {
      this.permission = "granted";
    }
    if (!this._listening) {
      window.addEventListener("deviceorientation", this._onOrient, { passive: true });
      this._listening = true;
    }
    this.enabled = true;
    this._needCal = true; // recalibrate to however the player is holding it now
    return this.permission;
  }

  disable() {
    this.enabled = false;
    this.active = false;
    this.axis = 0;
    this.pitch = 0;
    this._target = 0;
    this._pitchTarget = 0;
  }

  /** Re-zero to the current holding angle (both axes). */
  recenter() {
    this._needCal = true;
    this.axis = 0;
    this.pitch = 0;
    this._target = 0;
    this._pitchTarget = 0;
  }

  /** Advance smoothing. Returns the current steering axis (-1..1). */
  update(dt) {
    if (!this.enabled) {
      // decay to zero so releasing tilt doesn't leave residual input
      this.axis += (0 - this.axis) * Math.min(1, dt * 12);
      this.pitch += (0 - this.pitch) * Math.min(1, dt * 12);
      if (Math.abs(this.axis) < 0.001) this.axis = 0;
      if (Math.abs(this.pitch) < 0.001) this.pitch = 0;
      return this.axis;
    }
    const k = Math.min(1, dt * this.smooth);
    this.axis += (this._target - this.axis) * k;
    // pitch is smoothed a little slower — throttle shouldn't feel twitchy
    this.pitch += (this._pitchTarget - this.pitch) * Math.min(1, dt * (this.smooth * 0.7));
    if (Math.abs(this.axis) < 0.0015) this.axis = 0;
    if (Math.abs(this.pitch) < 0.0015) this.pitch = 0;
    return this.axis;
  }

  dispose() {
    if (this._listening) {
      window.removeEventListener("deviceorientation", this._onOrient);
      this._listening = false;
    }
    this.enabled = false;
  }
}
