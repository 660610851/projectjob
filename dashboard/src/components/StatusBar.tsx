import type { LinkLevel, ModeView } from '../lib/status';
import { signalBars } from '../lib/status';
import type { Theme } from '../hooks/useTheme';
import { MoonIcon, SunIcon } from './Icons';

interface Props {
  robotName: string;
  mode: ModeView;
  link: LinkLevel;
  latencyMs: number | null;
  signalDbm: number | null;
  batteryPct: number | null;
  batteryV: number | null;
  sourceLabel: string;
  theme: Theme;
  onToggleTheme: () => void;
  /** Mock only: drop telemetry for a few seconds to test the watchdog UI. */
  onTestLinkDrop?: () => void;
}

const LINK_TEXT: Record<LinkLevel, string> = {
  ok: 'OK',
  slow: 'Slow',
  connecting: 'Connecting',
  lost: 'Lost',
};

const LINK_TONE: Record<LinkLevel, string> = { ok: 'ok', slow: 'warn', connecting: 'warn', lost: 'stop' };

function SignalBars({ bars }: { bars: number }) {
  return (
    <svg className="signal-bars" width="18" height="14" viewBox="0 0 18 14" aria-hidden="true" focusable="false">
      {[0, 1, 2, 3].map((i) => (
        <rect
          key={i}
          x={i * 4.5}
          y={10 - i * 3}
          width="3"
          height={4 + i * 3}
          className={i < bars ? 'bar-on' : 'bar-off'}
        />
      ))}
    </svg>
  );
}

/**
 * Header: large robot name with the mode line above it, and compact status capsules on the
 * right that wrap on small screens.
 */
export function StatusBar(p: Props) {
  const bars = signalBars(p.signalDbm);
  const batteryTone = p.batteryPct === null ? '' : p.batteryPct < 10 ? 'stop' : p.batteryPct < 20 ? 'warn' : '';

  return (
    <header className="statusbar">
      <div className="hdr-title">
        <p className={`hdr-mode tone-${p.mode.tone}`} role="status" aria-live="polite">
          <span className="visually-hidden">Mode: </span>
          <span className="mode-label">{p.mode.label}</span>
          <span className="mode-detail">{p.mode.detail}</span>
        </p>
        <h1 className="hdr-robot">{p.robotName}</h1>
      </div>

      <ul className="hdr-chips" aria-label="Status">
        <li className={`chip tone-${LINK_TONE[p.link]}`}>
          <span className="chip-label">Link</span>
          <span className="tone-text">{LINK_TEXT[p.link]}</span>
          {p.link !== 'lost' && p.latencyMs !== null && (
            <span className="tnum">
              {Math.round(p.latencyMs)}
              <span className="unit">ms</span>
            </span>
          )}
        </li>

        <li className="chip">
          <span className="chip-label">4G</span>
          <SignalBars bars={bars} />
          <span className="tnum">
            {p.signalDbm === null ? '—' : Math.round(p.signalDbm)}
            <span className="unit">dBm</span>
          </span>
        </li>

        <li className={`chip ${batteryTone ? `tone-${batteryTone}` : ''}`}>
          <span className="chip-label">Battery</span>
          <span className="tnum">
            {p.batteryPct === null ? '—' : Math.round(p.batteryPct)}
            <span className="unit">%</span>
          </span>
          <span className="tnum muted">
            {p.batteryV === null ? '—' : p.batteryV.toFixed(1)}
            <span className="unit">V</span>
          </span>
          {batteryTone && <span className="tone-text">Low</span>}
        </li>

        <li className="chip chip-source">
          <span className="chip-label">Source</span>
          <span className="source-label">{p.sourceLabel}</span>
        </li>

        {p.onTestLinkDrop && (
          <li className="chip-btn">
            <button type="button" className="btn btn-small" onClick={p.onTestLinkDrop}>
              Test link loss
            </button>
          </li>
        )}
      </ul>

      <button
        type="button"
        className="btn btn-icon hdr-theme"
        onClick={p.onToggleTheme}
        aria-label={p.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        title={p.theme === 'dark' ? 'Light theme' : 'Dark theme'}
      >
        {p.theme === 'dark' ? <SunIcon /> : <MoonIcon />}
      </button>
    </header>
  );
}
