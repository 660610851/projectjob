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
