/**
 * Portrait blocker for phones. Shown only when the device is a real touch
 * device held in portrait — never on desktop, and never on tablets that are
 * comfortably wide enough to race in.
 */
export default function RotateOverlay() {
  return (
    <div className="rotate-overlay" role="alertdialog" aria-label="Please rotate your device">
      <div className="rot-inner">
        <div className="rot-phone" aria-hidden="true">
          <svg viewBox="0 0 120 200">
            <rect
              className="rot-body"
              x="8"
              y="4"
              width="104"
              height="192"
              rx="16"
              ry="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="5"
            />
            <rect x="46" y="13" width="28" height="4" rx="2" fill="currentColor" opacity="0.75" />
            <circle cx="60" cy="184" r="5" fill="currentColor" opacity="0.55" />
            <rect className="rot-screen" x="18" y="26" width="84" height="148" rx="6" fill="currentColor" opacity="0.14" />
            <path
              className="rot-road"
              d="M60 42 L60 160"
              stroke="currentColor"
              strokeWidth="4"
              strokeDasharray="10 12"
              strokeLinecap="round"
              opacity="0.5"
            />
          </svg>
          <svg className="rot-arrow" viewBox="0 0 64 64" aria-hidden="true">
            <path
              d="M12 34a20 20 0 1 1 8 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="5"
              strokeLinecap="round"
            />
            <path d="M20 36 L20 52 L6 52" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <h2 className="rot-title">ROTATE YOUR PHONE</h2>
        <p className="rot-sub">Neon Rush is best played in landscape</p>
        <div className="rot-bar">
          <i />
        </div>
      </div>
    </div>
  );
}
