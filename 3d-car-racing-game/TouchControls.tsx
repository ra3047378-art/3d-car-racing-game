import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as RPointerEvent } from "react";

type Props = {
  press: (name: string, val: boolean) => void;
  scale: number;
  swap: boolean;
  /** cockpit view supplies its own steering wheel, so hide the arrow buttons */
  hideSteer?: boolean;
};

const BTNS = ["left", "right", "up", "down", "hand"] as const;
type Btn = (typeof BTNS)[number];

/**
 * Multi-touch driving pad.
 *
 * Each button owns its own set of active pointerIds, so steering + gas +
 * handbrake can all be held simultaneously by different fingers. We use
 * Pointer Events with setPointerCapture, which gives us guaranteed
 * pointerup/pointercancel delivery even if the finger slides off the button.
 */
export default function TouchControls({ press, scale, swap, hideSteer }: Props) {
  const [held, setHeld] = useState<Record<string, boolean>>({});
  // pointerId sets per button — the key to reliable multi-touch
  const owners = useRef<Record<string, Set<number>>>({
    left: new Set(),
    right: new Set(),
    up: new Set(),
    down: new Set(),
    hand: new Set(),
  });

  const apply = useCallback(
    (name: Btn, on: boolean) => {
      press(name, on);
      setHeld((h) => (h[name] === on ? h : { ...h, [name]: on }));
    },
    [press]
  );

  const down = useCallback(
    (name: Btn) => (e: RPointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const el = e.currentTarget;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* capture unsupported — pointerup still fires */
      }
      const set = owners.current[name];
      set.add(e.pointerId);
      if (set.size === 1) apply(name, true);
      if (navigator.vibrate && e.pointerType === "touch") navigator.vibrate(8);
    },
    [apply]
  );

  const up = useCallback(
    (name: Btn) => (e: RPointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const set = owners.current[name];
      set.delete(e.pointerId);
      if (set.size === 0) apply(name, false);
    },
    [apply]
  );

  // Release everything if the app loses focus / is backgrounded mid-press,
  // otherwise a button can latch "on" forever.
  useEffect(() => {
    const releaseAll = () => {
      for (const name of BTNS) {
        owners.current[name].clear();
        apply(name, false);
      }
    };
    window.addEventListener("blur", releaseAll);
    document.addEventListener("visibilitychange", releaseAll);
    window.addEventListener("pointercancel", releaseAll);
    return () => {
      window.removeEventListener("blur", releaseAll);
      document.removeEventListener("visibilitychange", releaseAll);
      window.removeEventListener("pointercancel", releaseAll);
      releaseAll();
    };
  }, [apply]);

  // switching into cockpit view removes the arrow buttons — make sure neither
  // is left stuck "on" when it disappears from under the player's thumb
  useEffect(() => {
    if (!hideSteer) return;
    for (const n of ["left", "right"] as Btn[]) {
      owners.current[n].clear();
      apply(n, false);
    }
  }, [hideSteer, apply]);

  const bind = (name: Btn) => ({
    onPointerDown: down(name),
    onPointerUp: up(name),
    onPointerCancel: up(name),
    onLostPointerCapture: up(name),
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    onDragStart: (e: React.DragEvent) => e.preventDefault(),
  });

  return (
    <div
      className={"touch-controls" + (swap ? " swap" : "")}
      style={{ ["--tscale" as string]: String(scale) }}
    >
      <div className="tc-steer" hidden={hideSteer}>
        <button
          className={"wheelbtn" + (held.left ? " on" : "")}
          aria-label="Steer left"
          {...bind("left")}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M15 4.5L7.5 12L15 19.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <i className="ripple" />
        </button>
        <button
          className={"wheelbtn" + (held.right ? " on" : "")}
          aria-label="Steer right"
          {...bind("right")}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M9 4.5L16.5 12L9 19.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <i className="ripple" />
        </button>
      </div>

      <div className="tc-drive">
        <button
          className={"handbrake" + (held.hand ? " on" : "")}
          aria-label="Handbrake"
          {...bind("hand")}
        >
          <span>HAND</span>
        </button>
        <div className="tc-pedals">
          <button
            className={"pedal brake" + (held.down ? " on" : "")}
            aria-label="Brake"
            {...bind("down")}
          >
            <span className="plabel">BRAKE</span>
          </button>
          <button className={"pedal gas" + (held.up ? " on" : "")} aria-label="Accelerate" {...bind("up")}>
            <span className="plabel">GAS</span>
          </button>
        </div>
      </div>
    </div>
  );
}
