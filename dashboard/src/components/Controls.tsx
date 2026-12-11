import type { MissionState } from '../data/RobotSource';
import { PauseIcon, PlayIcon, StopIcon } from './Icons';

interface Props {
  missionState: MissionState;
  canStart: boolean;
  startBlockedReason?: string;
  /** Set while Resume is not allowed (e.g. Manual mode). */
  resumeBlockedReason?: string;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
}

export function Controls(p: Props) {
  const running = p.missionState === 'running';
  const paused = p.missionState === 'paused';

  let primary;
  if (running) {
    primary = (
      <button type="button" className="btn btn-control" onClick={p.onPause}>
        <PauseIcon /> Pause
      </button>
    );
  } else if (paused) {
    primary = (
      <button
        type="button"
        className="btn btn-control btn-accent"
        onClick={p.onResume}
        disabled={!!p.resumeBlockedReason}
        aria-describedby={p.resumeBlockedReason ? 'start-blocked' : undefined}
      >
        <PlayIcon /> Resume
      </button>
    );
  } else {
    primary = (
      <button
        type="button"
        className="btn btn-control btn-accent"
        onClick={p.onStart}
        disabled={!p.canStart}
        aria-describedby={p.startBlockedReason ? 'start-blocked' : undefined}
      >
        <PlayIcon /> Start mission
      </button>
    );
  }

  return (
    <div className="controls" role="group" aria-label="Mission controls">
      <div className="controls-primary">
        {primary}
        {p.startBlockedReason && !running && !paused && (
          <span id="start-blocked" className="controls-note">
            {p.startBlockedReason}
          </span>
        )}
        {p.resumeBlockedReason && paused && (
          <span id="start-blocked" className="controls-note">
            {p.resumeBlockedReason}
          </span>
        )}
      </div>
      <button type="button" className="btn btn-stop" onClick={p.onStop} aria-keyshortcuts="Space">
        <StopIcon size={22} />
        <span>STOP</span>
        <kbd className="kbd">Space</kbd>
      </button>
    </div>
  );
}
