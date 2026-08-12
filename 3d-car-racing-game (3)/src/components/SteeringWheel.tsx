import { useCallback, useEffect, useRef } from "react";
import type { PointerEvent as RPointerEvent } from "react";

/** served from /public — copied verbatim into dist/ by Vite */
const wheelImg = `${import.meta.env.BASE_URL}images/steering-wheel.png`;

type Props = {
  /** push the normalised steering axis (-1..1) into the game engine */
  onAxis: (v: number) => void;
  /** external angle in degrees (used while the player is NOT dragging) */
  externalAngle?: () => number;
  scale: number;
};

/** degrees of wheel rotation that equals full steering lock */
const LOCK = 135;
/** horizontal drag distance (as a fraction of wheel width) for full lock */
const DRAG_SPAN = 0.95;
/** how fast the wheel returns to centre once released (per second) */
const RETURN = 7.5;

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

/**
 * Cockpit steering wheel.
 *
 * Mounted inside the dashboard at bottom-centre so it reads as part of the car
 * interior rather than a floating control. The player drags it horizontally
 * (or in an arc — we track the angle around the hub) and the car steers
 * proportionally to how far the wheel is turned.
 *
 * Performance notes:
 *  - No React state during a drag. The transform is written straight to a ref
 *    inside one rAF loop, so dragging costs zero re-renders.
 *  - The rAF loop only runs while the wheel is turned or returning to centre;
 *    it stops itself once the wheel is settled and centred.
 */
export default function SteeringWheel({ onAxis, externalAngle, scale }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLDivElement>(null);

  const angle = useRef(0); // current visual angle, degrees
  const dragging = useRef(false);
  const pointerId = useRef<number | null>(null);
  const startAngle = useRef(0); // wheel angle when the drag began
  const startPos = useRef({ x: 0, y: 0 });
  const centre = useRef({ x: 0, y: 0, r: 120 });
  const raf = useRef(0);
  const last = useRef(0);

  const paint = useCallback(() => {
    const el = imgRef.current;
    if (el) el.style.transform = `rotate(${angle.current.toFixed(2)}deg)`;
  }, []);

  const stopLoop = useCallback(() => {
    if (raf.current) {
      cancelAnimationFrame(raf.current);
      raf.current = 0;
    }
  }, []);

  const tick = useCallback(
    (now: number) => {
      const dt = Math.min(0.05, (now - (last.current || now)) / 1000);
      last.current = now;

      if (!dragging.current) {
        // self-centre with an exponential ease, exactly like a real wheel
        // returning under caster. Follow the engine angle if one is supplied.
        const ext = externalAngle ? externalAngle() : 0;
        const target = Math.abs(ext) > 0.5 ? ext : 0;
        angle.current += (target - angle.current) * Math.min(1, dt * RETURN);
        if (Math.abs(angle.current) < 0.25 && Math.abs(target) < 0.25) {
          angle.current = 0;
          paint();
          onAxis(0);
          raf.current = 0;
          return; // settled — stop burning frames
        }
        onAxis(clamp(angle.current / LOCK, -1, 1));
      }
      paint();
      raf.current = requestAnimationFrame(tick);
    },
    [externalAngle, onAxis, paint]
  );

  const startLoop = useCallback(() => {
    if (raf.current) return;
    last.current = performance.now();
    raf.current = requestAnimationFrame(tick);
  }, [tick]);

  const measure = useCallback(() => {
    const el = hostRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    centre.current = { x: r.left + r.width / 2, y: r.top + r.height / 2, r: r.width / 2 || 120 };
  }, []);

  const onDown = useCallback(
    (e: RPointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      if (pointerId.current !== null) return;
      measure();
      pointerId.current = e.pointerId;
      dragging.current = true;
      startAngle.current = angle.current;
      startPos.current = { x: e.clientX, y: e.clientY };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* capture unsupported */
      }
      startLoop();
      if (navigator.vibrate && e.pointerType === "touch") navigator.vibrate(8);
    },
    [measure, startLoop]
  );

  const onMove = useCallback(
    (e: RPointerEvent<HTMLDivElement>) => {
      if (!dragging.current || e.pointerId !== pointerId.current) return;
      e.preventDefault();
      const c = centre.current;
      const dy = e.clientY - c.y;

      let next: number;
      // Grabbing near/below the hub behaves like a real wheel: rotate around
      // the centre. Grabbing high up (or on desktop) uses a linear horizontal
      // swipe, which feels far more predictable with a thumb.
      if (dy > c.r * 0.12) {
        const a0 = Math.atan2(startPos.current.y - c.y, startPos.current.x - c.x);
        const a1 = Math.atan2(dy, e.clientX - c.x);
        let d = ((a1 - a0) * 180) / Math.PI;
        while (d > 180) d -= 360;
        while (d < -180) d += 360;
        next = startAngle.current + d;
      } else {
        const dx = e.clientX - startPos.current.x;
        next = startAngle.current + (dx / (c.r * 2 * DRAG_SPAN)) * (LOCK * 2);
      }

      angle.current = clamp(next, -LOCK, LOCK);
      onAxis(clamp(angle.current / LOCK, -1, 1));
      paint();
    },
    [onAxis, paint]
  );

  const onUp = useCallback(
    (e: RPointerEvent<HTMLDivElement>) => {
      if (e.pointerId !== pointerId.current) return;
      e.preventDefault();
      pointerId.current = null;
      dragging.current = false;
      startLoop(); // let the return-to-centre animation run
    },
    [startLoop]
  );

  // keep the hub position correct across rotation / resize / HUD changes
  useEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("orientationchange", measure);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("orientationchange", measure);
    };
  }, [measure]);

  // release cleanly if the app is backgrounded mid-turn
  useEffect(() => {
    const release = () => {
      if (!dragging.current) return;
      pointerId.current = null;
      dragging.current = false;
      startLoop();
    };
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", release);
    return () => {
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", release);
    };
  }, [startLoop]);

  useEffect(() => {
    paint();
    return () => {
      stopLoop();
      onAxis(0);
    };
  }, [paint, stopLoop, onAxis]);

  return (
    <div className="cockpit-wheel" style={{ ["--wscale" as string]: String(scale) }}>
      <div
        className="cw-hit"
        ref={hostRef}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onLostPointerCapture={onUp}
        onContextMenu={(e) => e.preventDefault()}
        role="slider"
        aria-label="Steering wheel"
        aria-valuemin={-100}
        aria-valuemax={100}
        aria-valuenow={0}
      >
        <div className="cw-img" ref={imgRef}>
          <img src={wheelImg} alt="" draggable={false} />
        </div>
      </div>
    </div>
  );
}
