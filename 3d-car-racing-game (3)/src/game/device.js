/**
 * NEON RUSH — device capability detection & viewport helpers
 *
 * Deliberately conservative: a small window on a desktop is NOT a phone, and a
 * touchscreen laptop is NOT "low end". Touch support and performance tier are
 * detected independently so we never show thumb controls to mouse users or
 * needlessly downgrade visuals on a capable machine.
 */

/** True only when the primary pointer is actually coarse (finger/stylus). */
export function detectTouch() {
  if (typeof window === "undefined") return false;
  const mm = window.matchMedia;
  // `pointer: coarse` describes the PRIMARY input; `any-pointer: fine` means a
  // mouse/trackpad also exists (hybrid laptop) — those users get keyboard UI.
  const coarsePrimary = mm && mm("(pointer: coarse)").matches;
  const finePointer = mm && mm("(any-pointer: fine)").matches;
  const hasTouchEvents = "ontouchstart" in window || (navigator.maxTouchPoints || 0) > 0;
  if (coarsePrimary && hasTouchEvents) return true;
  // iPadOS 13+ reports as desktop Safari; maxTouchPoints is the reliable tell.
  const iPadOS = navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1;
  if (iPadOS) return true;
  if (finePointer) return false;
  return hasTouchEvents && /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");
}

/** True when the device *can* take touch input, even if a mouse is present. */
export function supportsTouch() {
  if (typeof window === "undefined") return false;
  return "ontouchstart" in window || (navigator.maxTouchPoints || 0) > 0;
}

/**
 * Performance tier: 0 = low, 1 = medium, 2 = high.
 * Based on core count, device memory and screen area — never on window size.
 */
export function detectTier() {
  if (typeof navigator === "undefined") return 1;
  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 4;
  const touch = detectTouch();
  let score = 0;
  if (cores >= 8) score += 2;
  else if (cores >= 6) score += 1;
  else if (cores <= 3) score -= 1;
  if (mem >= 8) score += 2;
  else if (mem >= 4) score += 1;
  else if (mem <= 2) score -= 2;
  // phones/tablets carry a thermal + fill-rate penalty vs a desktop GPU
  if (touch) score -= 1;
  const px = (window.screen && window.screen.width * window.screen.height) || 0;
  if (px > 4000000 && touch) score -= 1; // very high-res phone = heavy fill cost
  if (score >= 3) return 2;
  if (score >= 1) return 1;
  return 0;
}

/**
 * Pixel-ratio cap. Rendering a 3D scene at DPR 3 on a phone is pure waste —
 * cap hard so fill rate stays sane, and scale down further on low tiers.
 */
export function pixelRatioCap(tier, touch) {
  const raw = (typeof window !== "undefined" && window.devicePixelRatio) || 1;
  let cap;
  if (touch) cap = tier >= 2 ? 1.75 : tier === 1 ? 1.5 : 1.25;
  else cap = tier >= 2 ? 2 : tier === 1 ? 1.75 : 1.5;
  return Math.max(1, Math.min(raw, cap));
}

/** Landscape check that works on every browser (incl. iOS Safari quirks). */
export function isLandscape() {
  if (typeof window === "undefined") return true;
  const so = window.screen && window.screen.orientation;
  if (so && typeof so.type === "string") return so.type.indexOf("landscape") === 0;
  if (window.matchMedia) return window.matchMedia("(orientation: landscape)").matches;
  return window.innerWidth >= window.innerHeight;
}

/**
 * Real usable viewport. visualViewport excludes mobile browser chrome, which
 * is what we actually want to fill; fall back to innerWidth/Height.
 */
export function viewportSize() {
  if (typeof window === "undefined") return { w: 1280, h: 720 };
  const vv = window.visualViewport;
  const w = Math.max(1, Math.round(vv ? vv.width : window.innerWidth));
  const h = Math.max(1, Math.round(vv ? vv.height : window.innerHeight));
  return { w, h };
}

/**
 * Subscribe to every event that can change the viewport or orientation.
 * Returns an unsubscribe function. Calls back (debounced to a frame).
 */
export function onViewportChange(cb) {
  if (typeof window === "undefined") return () => {};
  let raf = 0;
  const fire = () => {
    if (raf) cancelAnimationFrame(raf);
    // rAF + a short settle pass: iOS reports stale sizes right after rotating
    raf = requestAnimationFrame(() => {
      raf = 0;
      cb();
      setTimeout(cb, 220);
    });
  };
  window.addEventListener("resize", fire);
  window.addEventListener("orientationchange", fire);
  const vv = window.visualViewport;
  if (vv) {
    vv.addEventListener("resize", fire);
    vv.addEventListener("scroll", fire);
  }
  const so = window.screen && window.screen.orientation;
  if (so && so.addEventListener) so.addEventListener("change", fire);
  return () => {
    if (raf) cancelAnimationFrame(raf);
    window.removeEventListener("resize", fire);
    window.removeEventListener("orientationchange", fire);
    if (vv) {
      vv.removeEventListener("resize", fire);
      vv.removeEventListener("scroll", fire);
    }
    if (so && so.removeEventListener) so.removeEventListener("change", fire);
  };
}
