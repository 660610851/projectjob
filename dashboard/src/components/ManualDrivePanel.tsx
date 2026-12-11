import type { DriveKey, TeleopState, TwistCmd } from '../lib/teleop';
import {
  angularLimitFor,
  describeKeys,
  LIMIT_TEXT,
  LOCK_TEXT,
  MAX_SPEED_MAX,
  MAX_SPEED_MIN,
  MAX_SPEED_STEP,
} from '../lib/teleop';
import type { Tone } from '../lib/status';

interface Props {
  keys: ReadonlySet<DriveKey>;
  fast: boolean;
  cmd: TwistCmd;
  maxSpeed: number;
  onMaxSpeed: (v: number) => void;
  /** Fresh /teleop/state, null if the robot has not reported it recently. */
  teleop: TeleopState | null;
  speedMps: number | null;
  linkLost: boolean;
  /** False on touch-only devices: the panel is read-only there. */
  hasKeyboard: boolean;
  onClearStop: () => void;
}

const KEYS: { key: DriveKey; cap: string; arrow: string; name: string; area: string }[] = [
  { key: 'forward', cap: 'W', arrow: '↑', name: 'forward', area: 'w' },
  { key: 'left', cap: 'A', arrow: '←', name: 'turn left', area: 'a' },
  { key: 'reverse', cap: 'S', arrow: '↓', name: 'reverse', area: 's' },
  { key: 'right', cap: 'D', arrow: '→', name: 'turn right', area: 'd' },
];

const f2 = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toFixed(2));

function driveState(p: Props): { text: string; tone: Tone } {
  if (p.linkLost) return { text: 'LINK LOST', tone: 'stop' };
  if (p.teleop?.lock === 'stop') return { text: 'STOP LATCHED', tone: 'stop' };
  if (p.teleop?.lock === 'link') return { text: 'ROBOT LINK LOCK', tone: 'stop' };
  if (p.teleop?.lock === 'estop') return { text: 'E-STOP', tone: 'stop' };
  if (p.teleop?.limitedBy === 'rearm') return { text: 'RELEASE KEYS', tone: 'warn' };
  if (!p.hasKeyboard) return { text: 'READ ONLY', tone: 'neutral' };
  if (p.keys.size > 0) return { text: 'DRIVING', tone: 'manual' };
  return { text: 'READY', tone: 'neutral' };
}

export function ManualDrivePanel(p: Props) {
  const state = driveState(p);
  const robotMax = p.teleop?.maxLinear ?? null;
  const capped = robotMax !== null && p.maxSpeed > robotMax + 1e-6;
  const held = describeKeys(p.keys);

  return (
    <section className="manual" aria-labelledby="manual-heading">
      <div className="panel-head">
        <h2 id="manual-heading" className="panel-title">
          Manual drive <span className="muted">· keyboard</span>
        </h2>
        <span className={`drive-state tone-${state.tone}`} role="status">
          <span className="tone-text">{state.text}</span>
        </span>
      </div>

      {p.teleop?.lock === 'stop' && (
        <div className="manual-alert" role="alert">
          <span>
            <strong>STOP latched.</strong> The robot ignores drive commands until you clear it.
          </span>
          <button type="button" className="btn btn-small btn-clear" onClick={p.onClearStop}>
            Clear stop
          </button>
        </div>
      )}
      {p.teleop?.limitedBy === 'rearm' && p.teleop.lock === 'none' && (
        <div className="manual-alert manual-alert-warn" role="status">
          <strong>Release keys to drive.</strong> The robot waits until all keys are released.
        </div>
      )}
      {p.linkLost && (
        <div className="manual-alert" role="status">
          <strong>Keyboard commands stopped.</strong> Link lost: nothing is sent until it returns.
        </div>
      )}

      <div className="manual-body">
        <div className="keypad-wrap">
          <div className="keypad" role="img" aria-label={`Drive keys. ${held}${p.fast ? ', fast' : ''}`}>
            {KEYS.map((k) => {
              const on = p.keys.has(k.key);
              return (
                <span key={k.key} className={on ? 'key key-on' : 'key'} style={{ gridArea: k.area }} title={k.name}>
                  <span className="key-cap">{k.cap}</span>
                  <span className="key-arrow" aria-hidden="true">
                    {k.arrow}
                  </span>
                </span>
              );
            })}
            <span className={p.fast ? 'key key-wide key-on' : 'key key-wide'} style={{ gridArea: 'sh' }}>
              <span className="key-cap">Shift</span>
              <span className="key-arrow">fast</span>
            </span>
          </div>
          <p className="keypad-text">
            {held}
            {p.fast && p.keys.size > 0 ? ' · fast' : ''}
          </p>
        </div>

        <div className="manual-values">
          <table className="manual-table">
            <caption className="visually-hidden">Commanded and robot velocities</caption>
            <thead>
              <tr>
                <th scope="col">
                  <span className="visually-hidden">Value</span>
                </th>
                <th scope="col">Command</th>
                <th scope="col">Robot</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">
                  Linear <span className="unit">m/s</span>
                </th>
                <td className="num">{f2(p.cmd.linear)}</td>
                <td className="num">{f2(p.teleop?.linear)}</td>
              </tr>
              <tr>
                <th scope="row">
                  Angular <span className="unit">rad/s</span>
                </th>
                <td className="num">{f2(p.cmd.angular)}</td>
                <td className="num">{f2(p.teleop?.angular)}</td>
              </tr>
            </tbody>
          </table>
          <dl className="manual-robot">
            <div>
              <dt>Speed (odometry)</dt>
              <dd className="num">
                {f2(p.speedMps)}
                <span className="unit">m/s</span>
              </dd>
            </div>
            <div>
              <dt>Robot limit</dt>
              <dd className="num">
                {robotMax === null ? (
                  'no robot state'
                ) : (
                  <>
                    {f2(robotMax)}
                    <span className="unit">m/s</span> {f2(p.teleop?.maxAngular)}
                    <span className="unit">rad/s</span>
                  </>
                )}
              </dd>
            </div>
            <div>
              <dt>Limited by</dt>
              <dd>{p.teleop ? LIMIT_TEXT[p.teleop.limitedBy] : '—'}</dd>
            </div>
            <div>
              <dt>Lock</dt>
              <dd className={p.teleop && p.teleop.lock !== 'none' ? 'lock-on' : undefined}>
                {p.teleop ? LOCK_TEXT[p.teleop.lock] : '—'}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      <div className="manual-speed">
        <label htmlFor="max-speed" className="manual-speed-label">
          Max speed
        </label>
        <input
          id="max-speed"
          type="range"
          className="range"
          min={MAX_SPEED_MIN}
          max={MAX_SPEED_MAX}
          step={MAX_SPEED_STEP}
          value={p.maxSpeed}
          onChange={(e) => p.onMaxSpeed(Number(e.target.value))}
          aria-valuetext={`${p.maxSpeed.toFixed(1)} metres per second`}
        />
        <span className="manual-speed-value num">
          {p.maxSpeed.toFixed(1)}
          <span className="unit">m/s</span> {angularLimitFor(p.maxSpeed).toFixed(1)}
          <span className="unit">rad/s</span>
        </span>
      </div>

      {capped && (
        <p className="manual-note">
          The robot caps speed at <span className="num">{f2(robotMax)}</span> m/s; higher settings have no effect.
        </p>
      )}

      {p.hasKeyboard ? (
        <p className="manual-hint">
          Hold <kbd className="kbd">W</kbd> <kbd className="kbd">A</kbd> <kbd className="kbd">S</kbd>{' '}
          <kbd className="kbd">D</kbd> or arrow keys to drive · <kbd className="kbd">Shift</kbd> faster ·{' '}
          <kbd className="kbd">Space</kbd> to stop
        </p>
      ) : (
        <p className="manual-hint">
          Driving needs a keyboard (laptop). This screen shows the robot state only; STOP works here.
        </p>
      )}
    </section>
  );
}
