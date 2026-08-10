import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent as RMouseEvent, PointerEvent as RPointerEvent } from "react";
import "./game/style.css";
// @ts-ignore - plain JS engine modules
import { RacingGame, loadScores, loadMuted, loadSettings, bestDistance } from "./game/game.js";
// @ts-ignore
import { CAR_PRESETS, PAINTS } from "./game/car.js";

type Screen = "menu" | "garage" | "countdown" | "playing" | "paused" | "crash" | "over";
type ScoreRow = { score: number; dist: number; date: string };
type Summary = {
  score: number;
  distance: number;
  topSpeed: number;
  nearMisses: number;
  level: number;
  isRecord: boolean;
  table: ScoreRow[];
};
type Preset = {
  id: string;
  name: string;
  year: string;
  drive: string;
  hp: number;
  stats: { top: number; accel: number; handling: number; braking: number };
};
type Paint = { id: string; name: string; swatch: string };

const CARS = CAR_PRESETS as Preset[];
const COLORS = PAINTS as Paint[];
const CAMS = [
  { id: "chase", label: "CHASE", icon: "🎥" },
  { id: "hood", label: "HOOD", icon: "🚘" },
  { id: "cockpit", label: "COCKPIT", icon: "🪟" },
];
const WEATHERS = [
  { id: "auto", label: "AUTO", icon: "🎲" },
  { id: "clear", label: "CLEAR", icon: "☀️" },
  { id: "rain", label: "RAIN", icon: "🌧️" },
];

const fmt = (n: number) => n.toLocaleString("en-US");
const fmtDist = (m: number) => (m < 1000 ? `${m} M` : `${(m / 1000).toFixed(2)} KM`);

export default function App() {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const toastRef = useRef<HTMLDivElement>(null);
  const gameRef = useRef<any>(null);

  const [screen, setScreen] = useState<Screen>("menu");
  const [summary, setSummary] = useState<Summary | null>(null);
  const [scores, setScores] = useState<ScoreRow[]>(() => loadScores());
  const [muted, setMuted] = useState<boolean>(() => loadMuted());
  const [settings, setSettings] = useState(() => loadSettings());
  const [touch, setTouch] = useState(false);
  const [held, setHeld] = useState<Record<string, boolean>>({});

  const carIndex = Math.max(0, CARS.findIndex((c) => c.id === settings.car));
  const car = CARS[carIndex] || CARS[0];

  const [fatal, setFatal] = useState<string | null>(null);

  useEffect(() => {
    let game: any = null;
    try {
      game = new RacingGame({
        canvas: canvasRef.current,
        root: rootRef.current,
        toastLayer: toastRef.current,
        onState: (s: Screen) => setScreen(s),
        onSummary: (s: Summary) => {
          setSummary(s);
          setScores(s.table);
        },
        onMute: (m: boolean) => setMuted(m),
        onGarage: () => setSettings(loadSettings()),
        onCamera: () => setSettings(loadSettings()),
        onWeather: () => setSettings(loadSettings()),
      });
      gameRef.current = game;
      setTouch(game.isTouch);
      if (game.isTouch && rootRef.current) rootRef.current.classList.add("touch");
    } catch (err) {
      // never let a construction failure unmount the app into a black screen
      console.error("[app] game failed to start", err);
      setFatal(err instanceof Error ? err.message : String(err));
      return;
    }
    return () => {
      try {
        game.dispose();
      } catch (err) {
        console.error("[app] dispose failed", err);
      }
      gameRef.current = null;
    };
  }, []);

  const press = useCallback((name: string, val: boolean) => {
    gameRef.current?.setInput(name, val);
    setHeld((h) => (h[name] === val ? h : { ...h, [name]: val }));
  }, []);

  const touchProps = (name: string) => ({
    onPointerDown: (e: RPointerEvent) => {
      e.preventDefault();
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
      press(name, true);
    },
    onPointerUp: (e: RPointerEvent) => {
      e.preventDefault();
      press(name, false);
    },
    onPointerCancel: () => press(name, false),
    onLostPointerCapture: () => press(name, false),
    onContextMenu: (e: RMouseEvent) => e.preventDefault(),
  });

  const g = () => gameRef.current;
  const play = () => g()?.start();
  const restart = () => g()?.restart();
  const pause = () => g()?.pause();
  const resume = () => g()?.resume();
  const quit = () => g()?.quitToMenu();
  const toggleMute = () => g()?.setMuted(!muted);
  const openGarage = () => g()?.openGarage();
  const closeGarage = () => g()?.closeGarage();
  const pickCar = (i: number) => g()?.selectCar(CARS[(i + CARS.length) % CARS.length].id);
  const pickPaint = (id: string) => g()?.selectPaint(id);
  const setCam = (id: string) => g()?.setCameraMode(id);
  const setWeather = (id: string) => g()?.setWeather(id);
  const cycleCam = () => g()?.cycleCamera();

  const best = scores.length ? scores[0].score : 0;
  const bestDist = bestDistance();
  const camIcon = CAMS.find((c) => c.id === settings.camera)?.icon || "🎥";

  const table = (rows: ScoreRow[], highlight?: number) => (
    <div className="table">
      <div className="row head">
        <span>#</span>
        <span>SCORE</span>
        <span>DIST</span>
        <span>DATE</span>
      </div>
      {rows.length === 0 && <div className="empty">No runs yet — set the first record!</div>}
      {rows.map((r, i) => (
        <div key={i} className={"row" + (highlight !== undefined && r.score === highlight ? " me" : "")}>
          <span className="rank">{i + 1}</span>
          <span className="sc">{fmt(r.score)}</span>
          <span className="dt">{fmtDist(r.dist)}</span>
          <span className="dt">{r.date}</span>
        </div>
      ))}
    </div>
  );

  const bar = (label: string, value: number, max: number, unit?: string) => (
    <div className="specrow">
      <span className="sk">{label}</span>
      <span className="strack">
        <i style={{ width: `${Math.min(100, (value / max) * 100)}%` }} />
      </span>
      <span className="sv">
        {value}
        {unit || ""}
      </span>
    </div>
  );

  return (
    <div className="game-root" ref={rootRef}>
      <canvas className="game-canvas" ref={canvasRef} />

      <div className="fx fx-speedlines" />
      <div className="fx fx-boost" />
      <div className="fx fx-rain" />
      <div className="fx fx-vignette" />
      <div className="fx fx-flash" />

      {fatal && (
        <div className="screen">
          <h2 className="screen-title bad">ENGINE FAULT</h2>
          <div className="hint" style={{ maxWidth: 460, lineHeight: 1.6 }}>
            The 3D renderer could not start on this device.
            <br />
            <code style={{ color: "#ff9db0" }}>{fatal}</code>
          </div>
          <button className="btn primary" onClick={() => window.location.reload()}>
            ↻ Reload
          </button>
        </div>
      )}

      {/* ------------------------------- HUD ------------------------------- */}
      <div className="hud">
        <div className="stat-stack">
          <div className="sbox">
            <div className="sk">SCORE</div>
            <div className="sv" id="hud-score">
              0
            </div>
          </div>
          <div className="sbox">
            <div className="sk">DISTANCE</div>
            <div className="sv sm" id="hud-dist">
              0 M
            </div>
          </div>
          <div className="sbox">
            <div className="sk">HIGH SCORE</div>
            <div className="sv sm green" id="hud-high">
              {fmtDist(bestDist)}
            </div>
          </div>
        </div>

        <div className="hud-center">
          <div className="shields">
            <i className="shield" id="shield-0" />
            <i className="shield" id="shield-1" />
            <i className="shield" id="shield-2" />
          </div>
          <div className="chips">
            <span className="chip">
              LV <b id="hud-level">1</b>
            </span>
            <span className="chip mult">
              <b id="hud-mult">x1</b>
            </span>
          </div>
        </div>

        <div className="hud-right">
          <div className="top-btns">
            <button className="icon-btn" onClick={cycleCam} aria-label="camera">
              {camIcon}
            </button>
            <button className="icon-btn" onClick={toggleMute} aria-label="sound">
              {muted ? "🔇" : "🔊"}
            </button>
            <button className="icon-btn" onClick={pause} aria-label="pause">
              ❚❚
            </button>
          </div>

          <div className="speedo">
            <svg viewBox="0 0 130 130" aria-hidden="true">
              <defs>
                <linearGradient id="spdgrad" x1="0" y1="1" x2="1" y2="0">
                  <stop offset="0%" stopColor="#ff5a3c" />
                  <stop offset="60%" stopColor="#ff2436" />
                  <stop offset="100%" stopColor="#ff0a4a" />
                </linearGradient>
              </defs>
              <circle
                className="track"
                cx="65"
                cy="65"
                r="54"
                pathLength={100}
                strokeDasharray="42 100"
                transform="rotate(-72 65 65)"
              />
              <circle
                id="hud-arc"
                className="arc"
                cx="65"
                cy="65"
                r="54"
                pathLength={100}
                strokeDasharray="0 100"
                transform="rotate(-72 65 65)"
              />
            </svg>
            <div className="digits">
              <div className="lab">SPEED</div>
              <div className="kmh" id="hud-speed">
                0
              </div>
              <div className="unit">KM/H</div>
            </div>
            <div className="needle-wrap">
              <div className="needle" id="hud-needle" />
            </div>
          </div>

          <div className="gearbox">
            <div className="lab">GEAR</div>
            <div className="gear" id="hud-gear">
              N
            </div>
          </div>

          <div className="boost-bar">
            <i id="hud-boost" />
          </div>
        </div>
      </div>

      <div className="toasts" ref={toastRef} />
      <div className="countdown" id="countdown" />

      {/* --------------------------- touch controls ------------------------ */}
      {touch && (
        <div className="touch-controls">
          <button className={"wheelbtn left" + (held.left ? " on" : "")} {...touchProps("left")}>
            <svg viewBox="0 0 24 24">
              <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button className={"wheelbtn right" + (held.right ? " on" : "")} {...touchProps("right")}>
            <svg viewBox="0 0 24 24">
              <path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button className={"pedal brake" + (held.down ? " on" : "")} {...touchProps("down")}>
            <span className="plabel">BRAKE</span>
          </button>
          <button className={"pedal gas" + (held.up ? " on" : "")} {...touchProps("up")}>
            <span className="plabel">GAS</span>
          </button>
          <button className={"handbrake" + (held.hand ? " on" : "")} {...touchProps("hand")}>
            HAND
          </button>
        </div>
      )}

      {/* ------------------------------ screens ---------------------------- */}
      {screen === "menu" && (
        <div className="screen menu">
          <div className="menu-left">
            <h1 className="title">
              NEON<span>RUSH</span>
            </h1>
            <div className="tagline">Endless City Highway</div>
            <div className="menu-btns">
              <button className="btn primary" onClick={play}>
                ▶ Start Race
              </button>
              <button className="btn ghost" onClick={openGarage}>
                🔧 Garage
              </button>
            </div>
            <div className="seg-group">
              <div className="seg-label">CAMERA</div>
              <div className="seg">
                {CAMS.map((c) => (
                  <button
                    key={c.id}
                    className={"segbtn" + (settings.camera === c.id ? " on" : "")}
                    onClick={() => setCam(c.id)}
                  >
                    {c.icon} {c.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="seg-group">
              <div className="seg-label">WEATHER</div>
              <div className="seg">
                {WEATHERS.map((w) => (
                  <button
                    key={w.id}
                    className={"segbtn" + (settings.weather === w.id ? " on" : "")}
                    onClick={() => setWeather(w.id)}
                  >
                    {w.icon} {w.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="menu-foot">
              <span className="best-chip">
                BEST <b>{fmt(best)}</b>
              </span>
              <button className="icon-btn sm" onClick={toggleMute}>
                {muted ? "🔇" : "🔊"}
              </button>
            </div>
          </div>

          <div className="menu-right">
            <div className="card-mini">
              <div className="cm-head">YOUR CAR</div>
              <div className="cm-name">{car.name}</div>
              <div className="cm-sub">
                {car.drive} · {car.hp} HP
              </div>
              <div className="swatches sm">
                {COLORS.slice(0, 6).map((p) => (
                  <button
                    key={p.id}
                    className={"sw" + (settings.paint === p.id ? " on" : "")}
                    style={{ background: p.swatch }}
                    onClick={() => pickPaint(p.id)}
                    aria-label={p.name}
                  />
                ))}
              </div>
            </div>
            {scores.length > 0 && table(scores.slice(0, 3))}
            <div className="hint">
              <kbd>WASD</kbd> drive · <kbd>Space</kbd> handbrake · <kbd>C</kbd> camera · <kbd>P</kbd> pause
            </div>
          </div>
        </div>
      )}

      {screen === "garage" && (
        <div className="screen garage">
          <div className="gr-top">
            <button className="icon-btn" onClick={closeGarage}>
              ‹
            </button>
            <span className="gr-title">GARAGE</span>
            <span className="gr-spacer" />
          </div>

          <div className="gr-head">
            <div className="gr-name">
              <span className="yr">{car.year}</span> {car.name}
            </div>
            <div className="gr-sub">
              {car.drive} <em>|</em> {car.hp} HP
            </div>
          </div>

          <button className="gr-arrow l" onClick={() => pickCar(carIndex - 1)} aria-label="previous car">
            ‹
          </button>
          <button className="gr-arrow r" onClick={() => pickCar(carIndex + 1)} aria-label="next car">
            ›
          </button>

          <div className="gr-bottom">
            <div className="gr-panel">
              <div className="swatches">
                {COLORS.map((p) => (
                  <button
                    key={p.id}
                    className={"sw" + (settings.paint === p.id ? " on" : "")}
                    style={{ background: p.swatch }}
                    onClick={() => pickPaint(p.id)}
                    aria-label={p.name}
                  />
                ))}
              </div>
              <div className="paint-name">{COLORS.find((p) => p.id === settings.paint)?.name}</div>
              <div className="dots">
                {CARS.map((c, i) => (
                  <i key={c.id} className={i === carIndex ? "on" : ""} onClick={() => pickCar(i)} />
                ))}
              </div>
            </div>

            <div className="gr-panel specs">
              {bar("TOP SPEED", car.stats.top, 400, " KM/H")}
              {bar("ACCELERATION", car.stats.accel, 5, "s")}
              {bar("HANDLING", car.stats.handling, 10)}
              {bar("BRAKING", car.stats.braking, 10)}
            </div>
          </div>

          <div className="gr-actions">
            <button className="btn ghost" onClick={closeGarage}>
              Back
            </button>
            <button className="btn primary" onClick={play}>
              ▶ Race This Car
            </button>
          </div>
        </div>
      )}

      {screen === "paused" && (
        <div className="screen">
          <div className="pause-card">
            <h2 className="screen-title">PAUSED</h2>
            <div className="seg">
              {CAMS.map((c) => (
                <button
                  key={c.id}
                  className={"segbtn" + (settings.camera === c.id ? " on" : "")}
                  onClick={() => setCam(c.id)}
                >
                  {c.icon} {c.label}
                </button>
              ))}
            </div>
            <div className="btn-row">
              <button className="btn primary" onClick={resume}>
                Resume
              </button>
              <button className="btn ghost" onClick={restart}>
                Restart
              </button>
            </div>
            <div className="btn-row">
              <button className="btn ghost" onClick={quit}>
                Quit to Menu
              </button>
              <button className="btn ghost" onClick={toggleMute}>
                {muted ? "🔇" : "🔊"}
              </button>
            </div>
            <div className="hint">P / ESC to resume · C to change camera</div>
          </div>
        </div>
      )}

      {screen === "over" && summary && (
        <div className="screen">
          <h2 className="screen-title bad">WRECKED</h2>
          {summary.isRecord && <div className="record">★ NEW RECORD ★</div>}
          <div className="stats">
            <div className="stat hi">
              <div className="k">SCORE</div>
              <div className="v">{fmt(summary.score)}</div>
            </div>
            <div className="stat">
              <div className="k">DISTANCE</div>
              <div className="v">{fmtDist(summary.distance)}</div>
            </div>
            <div className="stat">
              <div className="k">TOP SPEED</div>
              <div className="v">{summary.topSpeed} km/h</div>
            </div>
            <div className="stat">
              <div className="k">NEAR MISSES</div>
              <div className="v">{summary.nearMisses}</div>
            </div>
          </div>
          {table(scores, summary.score)}
          <div className="btn-row">
            <button className="btn primary" onClick={restart}>
              ↻ Race Again
            </button>
            <button className="btn ghost" onClick={openGarage}>
              🔧 Garage
            </button>
            <button className="btn ghost" onClick={quit}>
              Menu
            </button>
          </div>
          <div className="hint">Press R or ENTER to restart instantly</div>
        </div>
      )}
    </div>
  );
}
