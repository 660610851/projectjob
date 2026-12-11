import { useEffect, useRef } from 'react';

const TEXT_INPUT_TYPES = new Set([
  'text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', 'time', 'datetime-local', 'month', 'week',
]);

/** True when the key event target is somewhere the user types text. */
export function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(target.type);
  return false;
}

/**
 * Binds the Space key to `onStop` everywhere except text inputs. Space is also
 * swallowed on key-up so a focused button is not "clicked" as a side effect.
 */
export function useStopHotkey(onStop: () => void): void {
  const ref = useRef(onStop);
  useEffect(() => {
    ref.current = onStop;
  }, [onStop]);

  useEffect(() => {
    const isSpace = (e: KeyboardEvent) => e.code === 'Space' || e.key === ' ';
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isSpace(e) || isTextEntryTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      if (!e.repeat) ref.current();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (isSpace(e) && !isTextEntryTarget(e.target)) e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    window.addEventListener('keyup', onKeyUp, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      window.removeEventListener('keyup', onKeyUp, { capture: true });
    };
  }, []);
}
