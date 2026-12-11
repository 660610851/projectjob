import { describe, expect, it } from 'vitest';
import { destination, distanceM } from '../lib/geo';
import { MOCK_CRUISE_MPS, MockSource, seededRandom } from './MockSource';
import type { Telemetry } from './RobotSource';

const start = { lat: 18.7964, lon: 98.9531 };

function makeMock() {
  let clock = 0;
  const mock = new MockSource({ random: seededRandom(42), now: () => clock, start, startHeadingDeg: 0 });
  const advance = (seconds: number) => {
    for (let i = 0; i < Math.round(seconds / 0.1); i++) {
      mock.step(0.1);
      clock += 100;
    }
  };
  return { mock, advance };
}

const wp1 = { name: 'A', ...destination(start, 0, 20) };
const wp2 = { name: 'B', ...destination(wp1, 90, 15) };

describe('MockSource', () => {
  it('stays put without a mission', () => {
    const { mock, advance } = makeMock();
    advance(10);
    expect(distanceM(mock.truePosition(), start)).toBe(0);
    expect(mock.snapshot().mission.state).toBe('idle');
  });

  it('drives through the waypoints at about cruise speed and finishes', () => {
    const { mock, advance } = makeMock();
    mock.startMission([wp1, wp2]);
    advance(10);
    const mid = mock.snapshot();
    expect(mid.mission).toMatchObject({ state: 'running', activeIndex: 0, total: 2 });
    expect(mid.speedMps).toBeCloseTo(MOCK_CRUISE_MPS, 1);
    expect(mid.mission.distanceM).toBeGreaterThan(6);
    expect(mid.mission.distanceM).toBeLessThan(8.1);

    advance(20);
    expect(mock.snapshot().mission.activeIndex).toBe(1);

    advance(40);
    const end = mock.snapshot();
    expect(end.mission.state).toBe('done');
    expect(end.mission.activeIndex).toBe(2);
    expect(distanceM(mock.truePosition(), wp2)).toBeLessThan(1.5);
    // Path is ~35 m; turning adds a little.
    expect(end.mission.distanceM).toBeGreaterThan(33);
    expect(end.mission.distanceM).toBeLessThan(40);
  });

  it('stops instantly on STOP and does not move afterwards', () => {
    const { mock, advance } = makeMock();
    mock.startMission([wp1, wp2]);
    advance(8);
    mock.stop();
    const p = mock.truePosition();
    expect(mock.snapshot().speedMps).toBe(0);
    expect(mock.snapshot().mission.state).toBe('stopped');
    advance(5);
    expect(distanceM(mock.truePosition(), p)).toBe(0);
  });

  it('pauses and resumes', () => {
    const { mock, advance } = makeMock();
    mock.startMission([wp1]);
    advance(5);
    mock.pause();
    advance(5); // decelerates to zero
    const p = mock.truePosition();
    advance(3);
    expect(distanceM(mock.truePosition(), p)).toBe(0);
    expect(mock.snapshot().mission.state).toBe('paused');
    mock.resume();
    advance(3);
    expect(distanceM(mock.truePosition(), p)).toBeGreaterThan(1);
  });

  it('drains the battery and keeps vitals in range', () => {
    const { mock, advance } = makeMock();
    const before = mock.snapshot().batteryPct!;
    mock.startMission([wp1, wp2]);
    advance(60);
    const t = mock.snapshot();
    expect(t.batteryPct!).toBeLessThan(before);
    expect(t.latencyMs!).toBeGreaterThanOrEqual(40);
    expect(t.latencyMs!).toBeLessThanOrEqual(500);
    expect(t.signalDbm!).toBeLessThan(-70);
  });

  it('adds only small GPS noise', () => {
    const { mock } = makeMock();
    for (let i = 0; i < 50; i++) {
      expect(distanceM(mock.snapshot().position!, mock.truePosition())).toBeLessThan(2);
    }
  });

  it('goes silent during a simulated link drop', () => {
    let clock = 0;
    const mock = new MockSource({ random: seededRandom(1), now: () => clock, start });
    const got: Telemetry[] = [];
    mock.onTelemetry((t) => got.push(t));
    mock.simulateLinkDrop(1000);
    mock.pause(); // emits if not silent
    expect(got).toHaveLength(0);
    clock = 1500;
    mock.pause();
    expect(got).toHaveLength(1);
  });
});

describe('MockSource manual driving', () => {
  function makeManual() {
    let clock = 0;
    const mock = new MockSource({ random: seededRandom(7), now: () => clock, start, startHeadingDeg: 0 });
    /** Hold a command at 20 Hz for `seconds` (sim steps at 10 Hz). */
    const drive = (cmd: { linear: number; angular: number }, seconds: number) => {
      for (let i = 0; i < Math.round(seconds / 0.05); i++) {
        mock.sendTeleop(cmd);
        clock += 50;
        if (i % 2 === 1) mock.step(0.1);
      }
    };
    const idle = (seconds: number) => {
      for (let i = 0; i < Math.round(seconds / 0.1); i++) {
        clock += 100;
        mock.step(0.1);
      }
    };
    return { mock, drive, idle };
  }

  it('ignores teleop in Auto', () => {
    const { mock, drive } = makeManual();
    drive({ linear: 0.5, angular: 0 }, 2);
    expect(distanceM(mock.truePosition(), start)).toBe(0);
    expect(mock.snapshot().teleop?.limitedBy).toBe('mode');
  });

  it('drives forward with an accel ramp, clamps to the robot limit, and stops after release', () => {
    const { mock, drive, idle } = makeManual();
    mock.setMode('manual');
    drive({ linear: 0.25, angular: 0 }, 0.2);
    expect(mock.snapshot().teleop?.limitedBy).toBe('accel');
    drive({ linear: 3, angular: 0 }, 3);
    const t = mock.snapshot();
    expect(t.teleop?.linear).toBe(0.5); // robot cap, not 3
    expect(t.teleop?.limitedBy).toBe('speed_limit');
    expect(t.speedMps).toBe(0.5);
    // Heading 0 = north: latitude increased.
    expect(mock.truePosition().lat).toBeGreaterThan(start.lat);
    // Release: 3 zeros, then silence; decel 1 m/s^2 stops within 0.5 s.
    for (let i = 0; i < 3; i++) mock.sendTeleop({ linear: 0, angular: 0 });
    idle(0.6);
    expect(mock.snapshot().speedMps).toBe(0);
    const p = mock.truePosition();
    idle(2);
    expect(distanceM(mock.truePosition(), p)).toBe(0);
  });

  it('turns left with positive angular.z (heading decreases) and moves in an arc', () => {
    const { mock, drive } = makeManual();
    mock.setMode('manual');
    drive({ linear: 0.25, angular: 0.5 }, 2);
    const h = mock.snapshot().teleop!;
    expect(h.angular).toBeCloseTo(0.5);
    const heading = mock.snapshot().headingDeg!;
    expect(heading).toBeGreaterThan(270); // turned left from 0
    expect(distanceM(mock.truePosition(), start)).toBeGreaterThan(0.2);
  });

  it('stops by itself when commands stop arriving (0.5 s timeout)', () => {
    const { mock, drive, idle } = makeManual();
    mock.setMode('manual');
    drive({ linear: 0.5, angular: 0 }, 2);
    idle(0.4);
    expect(mock.snapshot().speedMps).toBeGreaterThan(0);
    idle(0.8);
    expect(mock.snapshot().speedMps).toBe(0);
  });

  it('latches STOP, needs clearStop and a re-arm (release keys) before driving again', () => {
    const { mock, drive, idle } = makeManual();
    mock.setMode('manual');
    drive({ linear: 0.5, angular: 0 }, 1);
    mock.stop();
    expect(mock.snapshot().speedMps).toBe(0);
    expect(mock.snapshot().teleop?.lock).toBe('stop');
    const p = mock.truePosition();
    drive({ linear: 0.5, angular: 0 }, 1);
    expect(distanceM(mock.truePosition(), p)).toBe(0);
    mock.clearStop();
    drive({ linear: 0.5, angular: 0 }, 1); // key still held: ignored
    expect(mock.snapshot().teleop?.limitedBy).toBe('rearm');
    expect(distanceM(mock.truePosition(), p)).toBe(0);
    mock.sendTeleop({ linear: 0, angular: 0 }); // keys released
    idle(0.1);
    drive({ linear: 0.5, angular: 0 }, 1);
    expect(distanceM(mock.truePosition(), p)).toBeGreaterThan(0.1);
  });

  it('pauses a running mission on Manual and does not resume it on Auto', () => {
    const { mock, idle } = makeManual();
    mock.startMission([wp1]);
    idle(3);
    mock.setMode('manual');
    expect(mock.snapshot().mission.state).toBe('paused');
    idle(3);
    mock.setMode('auto');
    expect(mock.snapshot().mission.state).toBe('paused');
    const p = mock.truePosition();
    idle(3);
    expect(distanceM(mock.truePosition(), p)).toBe(0);
  });

  it('engages a link lock and drops commands during a simulated link loss', () => {
    const { mock, drive, idle } = makeManual();
    mock.setMode('manual');
    drive({ linear: 0.5, angular: 0 }, 1);
    mock.simulateLinkDrop(2000);
    idle(0.1);
    expect(mock.snapshot().teleop?.lock).toBe('link');
    expect(mock.snapshot().speedMps).toBe(0);
    idle(2.5);
    expect(mock.snapshot().teleop?.lock).toBe('none');
  });
});
