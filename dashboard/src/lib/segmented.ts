/** Keyboard model for a radiogroup-style segmented control (WAI-ARIA radio group pattern). */

/**
 * Index to select after `key` is pressed on the segment at `current`, or null if the key
 * does nothing. Arrow keys wrap around; Home and End jump to the ends.
 */
export function segmentKeyTarget(key: string, current: number, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (current + 1) % count;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (current - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}
