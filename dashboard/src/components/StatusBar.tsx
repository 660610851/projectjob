import type { LinkLevel, ModeView } from '../lib/status';
import { signalBars } from '../lib/status';
import type { Theme } from '../hooks/useTheme';
import type { DriveMode } from '../lib/teleop';
import { MoonIcon, SunIcon } from './Icons';

interface Props {
  robotName: string;
  mode: ModeView;
  link: LinkLevel;
  latencyMs: number | null;
  signalDbm: number | null;
  batteryPct: number | null;
  batteryV: number | null;
  driveMode: DriveMode;
  onDriveMode: (mode: DriveMode) => void;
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

export function StatusBar(p: Props) {
  const bars = signalBars(p.signalDbm);
  const batteryTone = p.batteryPct === null ? '' : p.batteryPct < 10 ? 'stop' : p.batteryPct < 20 ? 'warn' : '';

  return (
    <header className="statusbar">
      <div className="sb-item sb-name">
        <span className="sb-label">Robot</span>
        <span className="sb-value sb-robot">{p.robotName}</span>
      </div>

      <div className={`sb-item sb-mode tone-${p.mode.tone}`} role="status" aria-live="polite">
        <span className="sb-label">Mode</span>
        <span className="sb-value">
          <span className="mode-label">{p.mode.label}</span>
          <span className="mode-detail">{p.mode.detail}</span>
        </span>
      </div>

      <div className="sb-item sb-drive" role="group" aria-label="Drive mode">
        <div className="seg">
          {(['auto', 'manual'] as const).map((m) => (
            <button
              key={m}
              type="button"
              className="seg-btn"
              aria-pressed={p.driveMode === m}
              onClick={() => p.driveMode !== m && p.onDriveMode(m)}
            >
              {m === 'auto' ? 'Auto' : 'Manual'}
            </button>
          ))}
        </div>
      </div>

      <div className={`sb-item tone-${LINK_TONE[p.link]}`}>
        <span className="sb-label">Link</span>
        <span className="sb-value">
          <span className="tone-text">{LINK_TEXT[p.link]}</span>
          {p.link !== 'lost' && p.latencyMs !== null && (
            <span className="num">
              {Math.round(p.latencyMs)}
              <span className="unit">ms</span>
            </span>
          )}
        </span>
      </div>

      <div className="sb-item">
        <span className="sb-label">4G</span>
        <span className="sb-value">
          <SignalBars bars={bars} />
          <span className="num">
            {p.signalDbm === null ? '—' : Math.round(p.signalDbm)}
            <span className="unit">dBm</span>
          </span>
        </span>
      </div>

      <div className={`sb-item ${batteryTone ? `tone-${batteryTone}` : ''}`}>
        <span className="sb-label">Battery</span>
        <span className="sb-value">
          <span className="num">
            {p.batteryPct === null ? '—' : Math.round(p.batteryPct)}
            <span className="unit">%</span>
          </span>
          <span className="num muted">
            {p.batteryV === null ? '—' : p.batteryV.toFixed(1)}
            <span className="unit">V</span>
          </span>
          {batteryTone && <span className="tone-text">Low</span>}
        </span>
      </div>

      <div className="sb-spacer" />

      <div className="sb-item sb-source">
        <span className="sb-label">Source</span>
        <span className="sb-value">
          <span className="source-label" title={p.sourceLabel}>
            {p.sourceLabel}
          </span>
          {p.onTestLinkDrop && (
            <button type="button" className="btn btn-quiet btn-small" onClick={p.onTestLinkDrop}>
              Test link loss
            </button>
          )}
        </span>
      </div>

      <button
        type="button"
        className="btn btn-icon sb-theme"
        onClick={p.onToggleTheme}
        aria-label={p.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        title={p.theme === 'dark' ? 'Light theme' : 'Dark theme'}
      >
        {p.theme === 'dark' ? <SunIcon /> : <MoonIcon />}
      </button>
    </header>
  );
}
