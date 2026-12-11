import { describe, expect, it } from 'vitest';
import {
  angularLimitFor,
  clampMaxSpeed,
  describeKeys,
  driveKeyFromCode,
  parseSavedMaxSpeed,
  parseTeleopState,
  radioKeyIndex,
  twistFromKeys,
  type DriveKey,
} from './teleop';

const keys = (...k: DriveKey[]) => new Set<DriveKey>(k);

describe('driveKeyFromCode', () => {
  it('maps WASD and arrows by physical key', () => {
    expect(driveKeyFromCode('KeyW')).toBe('forward');
    expect(driveKeyFromCode('ArrowUp')).toBe('forward');
    expect(driveKeyFromCode('KeyS')).toBe('reverse');
    expect(driveKeyFromCode('ArrowDown')).toBe('reverse');
    expect(driveKeyFromCode('KeyA')).toBe('left');
    expect(driveKeyFromCode('ArrowLeft')).toBe('left');
    expect(driveKeyFromCode('KeyD')).toBe('right');
    expect(driveKeyFromCode('ArrowRight')).toBe('right');
  });
  it('ignores other keys', () => {
    expect(driveKeyFromCode('Space')).toBeNull();
    expect(driveKeyFromCode('KeyQ')).toBeNull();
    expect(driveKeyFromCode('ShiftLeft')).toBeNull();
  });
});

describe('twistFromKeys', () => {
  it('is zero with no keys', () => {
    expect(twistFromKeys(keys(), false, 0.5)).toEqual({ linear: 0, angular: 0 });
    expect(twistFromKeys(keys(), true, 0.5)).toEqual({ linear: 0, angular: 0 });
  });
  it('drives at half the limit without Shift and the full limit with Shift', () => {
    expect(twistFromKeys(keys('forward'), false, 0.5)).toEqual({ linear: 0.25, angular: 0 });
    expect(twistFromKeys(keys('forward'), true, 0.5)).toEqual({ linear: 0.5, angular: 0 });
    expect(twistFromKeys(keys('reverse'), true, 0.5)).toEqual({ linear: -0.5, angular: 0 });
  });
  it('turns left with positive angular.z and scales angular with the slider', () => {
    expect(twistFromKeys(keys('left'), true, 0.5)).toEqual({ linear: 0, angular: 1 });
    expect(twistFromKeys(keys('right'), false, 0.5)).toEqual({ linear: 0, angular: -0.5 });
    expect(twistFromKeys(keys('left'), true, 0.3).angular).toBeCloseTo(0.6);
  });
  it('combines drive and turn', () => {
    expect(twistFromKeys(keys('forward', 'right'), false, 0.5)).toEqual({ linear: 0.25, angular: -0.5 });
    expect(twistFromKeys(keys('reverse', 'left'), true, 0.5)).toEqual({ linear: -0.5, angular: 1 });
  });
  it('cancels opposite keys on their axis', () => {
    expect(twistFromKeys(keys('forward', 'reverse'), true, 0.5)).toEqual({ linear: 0, angular: 0 });
    expect(twistFromKeys(keys('left', 'right', 'forward'), true, 0.5)).toEqual({ linear: 0.5, angular: 0 });
  });
  it('never exceeds the clamped limits', () => {
    const t = twistFromKeys(keys('forward', 'left'), true, 5);
    expect(t.linear).toBe(1);
    expect(t.angular).toBe(1.5);
    expect(twistFromKeys(keys('forward'), true, 0).linear).toBe(0.1);
  });
});

describe('speed limit helpers', () => {
  it('clamps and steps the slider value', () => {
    expect(clampMaxSpeed(0.54)).toBe(0.5);
    expect(clampMaxSpeed(0.01)).toBe(0.1);
    expect(clampMaxSpeed(3)).toBe(1);
    expect(clampMaxSpeed(Number.NaN)).toBe(0.5);
  });
  it('parses saved values with a default', () => {
    expect(parseSavedMaxSpeed(null)).toBe(0.5);
    expect(parseSavedMaxSpeed('')).toBe(0.5);
    expect(parseSavedMaxSpeed('0.8')).toBe(0.8);
    expect(parseSavedMaxSpeed('junk')).toBe(0.5);
  });
  it('derives the angular limit with a cap', () => {
    expect(angularLimitFor(0.5)).toBe(1);
    expect(angularLimitFor(1)).toBe(1.5);
  });
});

describe('describeKeys', () => {
  it('names the direction in words', () => {
    expect(describeKeys(keys())).toBe('No key held');
    expect(describeKeys(keys('forward', 'left'))).toBe('Forward + Left');
    expect(describeKeys(keys('reverse'))).toBe('Reverse');
    expect(describeKeys(keys('forward', 'reverse'))).toBe('Keys cancel out');
  });
});

describe('parseTeleopState', () => {
  it('parses the robot JSON', () => {
    const s = parseTeleopState(
      '{"mode":"manual","active":true,"limited_by":"speed_limit","max_linear":0.5,"max_angular":1.0,"lock":"none","linear":0.42,"angular":0}',
    );
    expect(s).toEqual({
      mode: 'manual',
      active: true,
      limitedBy: 'speed_limit',
      maxLinear: 0.5,
      maxAngular: 1,
      lock: 'none',
      linear: 0.42,
      angular: 0,
    });
  });
  it('falls back safely on unknown or missing fields', () => {
    expect(parseTeleopState('{"mode":"x","lock":"weird","limited_by":7}')).toMatchObject({
      mode: 'unknown',
      active: false,
      limitedBy: 'none',
      lock: 'none',
      maxLinear: null,
      linear: null,
    });
    expect(parseTeleopState('not json')).toBeNull();
    expect(parseTeleopState('[1]')).toBeNull();
  });
});

describe('radioKeyIndex', () => {
  it('moves with arrows and wraps', () => {
    expect(radioKeyIndex('ArrowRight', 0, 3)).toBe(1);
    expect(radioKeyIndex('ArrowDown', 2, 3)).toBe(0);
    expect(radioKeyIndex('ArrowLeft', 0, 3)).toBe(2);
    expect(radioKeyIndex('ArrowUp', 1, 3)).toBe(0);
  });
  it('jumps with Home and End', () => {
    expect(radioKeyIndex('Home', 2, 3)).toBe(0);
    expect(radioKeyIndex('End', 0, 3)).toBe(2);
  });
  it('ignores other keys and empty groups', () => {
    expect(radioKeyIndex('Enter', 0, 3)).toBeNull();
    expect(radioKeyIndex('ArrowRight', 0, 0)).toBeNull();
  });
});
