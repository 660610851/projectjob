import { describe, expect, it } from 'vitest';
import {
  angleDiffDeg,
  bearingDeg,
  compassPoint,
  destination,
  distanceM,
  enuYawToHeading,
  etaSeconds,
  formatDuration,
  pathLengthM,
} from './geo';

const home = { lat: 18.7964, lon: 98.9531 };

describe('distanceM', () => {
  it('is zero for the same point', () => {
    expect(distanceM(home, home)).toBe(0);
  });

  it('matches one degree of latitude (~111.2 km)', () => {
    expect(distanceM({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })).toBeCloseTo(111_195, -1);
  });

  it('round-trips with destination()', () => {
    const p = destination(home, 63, 125);
    expect(distanceM(home, p)).toBeCloseTo(125, 6);
    expect(bearingDeg(home, p)).toBeCloseTo(63, 4);
  });
});

describe('bearingDeg', () => {
  it('gives cardinal directions', () => {
    expect(Math.abs(angleDiffDeg(0, bearingDeg(home, destination(home, 0, 50))))).toBeLessThan(1e-4);
    expect(bearingDeg(home, destination(home, 90, 50))).toBeCloseTo(90, 4);
    expect(bearingDeg(home, destination(home, 180, 50))).toBeCloseTo(180, 4);
    expect(bearingDeg(home, destination(home, 270, 50))).toBeCloseTo(270, 4);
  });
});

describe('angles', () => {
  it('takes the short way round', () => {
    expect(angleDiffDeg(350, 10)).toBe(20);
    expect(angleDiffDeg(10, 350)).toBe(-20);
    expect(angleDiffDeg(0, 180)).toBe(180);
  });

  it('maps headings to compass points', () => {
    expect(compassPoint(0)).toBe('N');
    expect(compassPoint(359)).toBe('N');
    expect(compassPoint(44)).toBe('NE');
    expect(compassPoint(135)).toBe('SE');
    expect(compassPoint(-90)).toBe('W');
  });

  it('converts ENU yaw to compass heading', () => {
    expect(enuYawToHeading(0)).toBeCloseTo(90); // facing east
    expect(enuYawToHeading(Math.PI / 2)).toBeCloseTo(0); // facing north
    expect(enuYawToHeading(Math.PI)).toBeCloseTo(270); // facing west
  });
});

describe('ETA', () => {
  it('divides distance by speed', () => {
    expect(etaSeconds(40, 0.8)).toBeCloseTo(50);
  });

  it('is null when stationary or invalid', () => {
    expect(etaSeconds(40, 0)).toBeNull();
    expect(etaSeconds(40, 0.01)).toBeNull();
    expect(etaSeconds(Number.NaN, 1)).toBeNull();
  });

  it('formats durations', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(53)).toBe('0:53');
    expect(formatDuration(125.4)).toBe('2:05');
    expect(formatDuration(3725)).toBe('1:02:05');
  });
});

describe('pathLengthM', () => {
  it('sums segments', () => {
    const a = destination(home, 90, 30);
    const b = destination(a, 0, 40);
    expect(pathLengthM([home, a, b])).toBeCloseTo(70, 3);
  });
});
