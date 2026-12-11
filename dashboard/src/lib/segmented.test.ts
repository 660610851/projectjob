import { describe, expect, it } from 'vitest';
import { segmentKeyTarget } from './segmented';

describe('segmentKeyTarget', () => {
  it('moves forward and wraps', () => {
    expect(segmentKeyTarget('ArrowRight', 0, 3)).toBe(1);
    expect(segmentKeyTarget('ArrowDown', 1, 3)).toBe(2);
    expect(segmentKeyTarget('ArrowRight', 2, 3)).toBe(0);
  });

  it('moves back and wraps', () => {
    expect(segmentKeyTarget('ArrowLeft', 2, 3)).toBe(1);
    expect(segmentKeyTarget('ArrowUp', 0, 3)).toBe(2);
  });

  it('jumps with Home and End', () => {
    expect(segmentKeyTarget('Home', 2, 3)).toBe(0);
    expect(segmentKeyTarget('End', 0, 3)).toBe(2);
  });

  it('ignores other keys and empty groups', () => {
    expect(segmentKeyTarget(' ', 0, 3)).toBeNull();
    expect(segmentKeyTarget('Enter', 0, 3)).toBeNull();
    expect(segmentKeyTarget('ArrowRight', 0, 0)).toBeNull();
  });
});
