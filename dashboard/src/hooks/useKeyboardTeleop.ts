import { useCallback, useEffect, useRef, useState } from 'react';
import { isTextEntryTarget } from './useStopHotkey';
import {
  driveKeyFromCode,
  isShiftCode,
  isZeroTwist,
  TELEOP_RATE_MS,
  twistFromKeys,
  ZERO_BURST,
  ZERO_TWIST,
  type DriveKey,
  type TwistCmd,
} from '../lib/teleop';

export interface KeyboardTeleop {
  keys: ReadonlySet<DriveKey>;
  fast: boolean;
  /** Command being sent now (zero when idle). */
  cmd: TwistCmd;
  /** Forget held keys and send zeros (used on STOP). Keys must be pressed again. */
  releaseAll: () => void;
}

const NO_KEYS: ReadonlySet<DriveKey> = new Set();

/**
 * Hold-to-drive keyboard teleop. While `enabled` (Manual, link up), W/A/S/D and the arrow keys
 * build a Twist (see lib/teleop) that is sent at 20 Hz while any drive key is held; releasing
 * all keys sends three zero commands and then nothing. Keys typed into text fields are ignored,
 * auto-repeat never starts driving (a key held from before must be pressed again), and window
 * blur, a hidden tab or `enabled` turning false count as "all keys released".
 */
export function useKeyboardTeleop(enabled: boolean, maxLinear: number, send: (cmd: TwistCmd) => void): KeyboardTeleop {
  const [keys, setKeys] = useState<ReadonlySet<DriveKey>>(NO_KEYS);
  const [fast, setFast] = useState(false);
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  const keysRef = useRef<Set<DriveKey>>(new Set());
  const fastRef = useRef(false);
  const maxRef = useRef(maxLinear);
  useEffect(() => {
    maxRef.current = maxLinear;
  }, [maxLinear]);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const zerosRef = useRef(0);

  const current = useCallback(() => twistFromKeys(keysRef.current, fastRef.current, maxRef.current), []);

  const tick = useCallback(() => {
    if (keysRef.current.size > 0) {
      sendRef.current(current());
      return;
    }
    if (zerosRef.current > 0) {
      zerosRef.current -= 1;
      sendRef.current(ZERO_TWIST);
    }
    if (zerosRef.current === 0 && timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, [current]);

  /** Called after every key change: send at once, then keep the 20 Hz loop running. */
  const changed = useCallback(
    (hadKeys: boolean) => {
      setKeys(new Set(keysRef.current));
      setFast(fastRef.current);
      const holding = keysRef.current.size > 0;
      if (holding) {
        zerosRef.current = 0;
        sendRef.current(current());
      } else if (hadKeys) {
        // Release: first zero now, the rest of the burst on the next ticks (20 Hz).
        sendRef.current(ZERO_TWIST);
        zerosRef.current = ZERO_BURST - 1;
      }
      if ((holding || zerosRef.current > 0) && !timerRef.current) timerRef.current = setInterval(tick, TELEOP_RATE_MS);
    },
    [current, tick],
  );

  const releaseAll = useCallback(() => {
    const had = keysRef.current.size > 0;
    keysRef.current.clear();
    fastRef.current = false;
    changed(had);
  }, [changed]);

  useEffect(() => {
    if (!enabled) {
      // Leaving Manual, link lost, STOP latched: stop at once.
      releaseAll();
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) {
        // Browser shortcuts (and macOS dropping key-ups while Cmd is held): stop driving.
        if (keysRef.current.size > 0) releaseAll();
        return;
      }
      if (isShiftCode(e.code)) {
        if (!fastRef.current) {
          fastRef.current = true;
          changed(keysRef.current.size > 0);
        }
        return;
      }
      const k = driveKeyFromCode(e.code);
      if (!k || isTextEntryTarget(e.target)) return;
      // Arrow keys must not scroll the page, move a slider or change a radio group.
      e.preventDefault();
      if (e.repeat && !keysRef.current.has(k)) return; // held from before: needs a fresh press
      if (keysRef.current.has(k) && fastRef.current === e.shiftKey) return;
      const had = keysRef.current.size > 0;
      keysRef.current.add(k);
      fastRef.current = e.shiftKey;
      changed(had);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (isShiftCode(e.code)) {
        if (fastRef.current) {
          fastRef.current = false;
          changed(keysRef.current.size > 0);
        }
        return;
      }
      const k = driveKeyFromCode(e.code);
      if (!k) return;
      if (!isTextEntryTarget(e.target)) e.preventDefault();
      if (!keysRef.current.has(k)) return;
      keysRef.current.delete(k);
      changed(true);
    };
    const onBlur = () => releaseAll();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') releaseAll();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    window.addEventListener('keyup', onKeyUp, { capture: true });
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      window.removeEventListener('keyup', onKeyUp, { capture: true });
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
      releaseAll();
    };
  }, [enabled, changed, releaseAll]);

  useEffect(
    () => () => {
      if (timerRef.current) clearInterval(timerRef.current);
    },
    [],
  );

  const cmd = twistFromKeys(keys, fast, maxLinear);
  return { keys, fast, cmd: isZeroTwist(cmd) ? ZERO_TWIST : cmd, releaseAll };
}
