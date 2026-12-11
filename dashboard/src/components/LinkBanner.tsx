import { AlertIcon } from './Icons';

interface Props {
  silentForMs: number;
  detail?: string;
  /** Manual mode: keyboard commands are stopped while the link is down. */
  manual?: boolean;
}

/** Full-width alert shown while the link watchdog has tripped. */
export function LinkBanner({ silentForMs, detail, manual }: Props) {
  return (
    <div className="link-banner" role="alert">
      <AlertIcon size={20} />
      <strong>Link lost</strong>
      <span>
        No telemetry for <span className="num">{(silentForMs / 1000).toFixed(1)}</span>&nbsp;s. Values shown are stale. The robot-side watchdog
        should stop the robot. {manual ? 'Keyboard driving stopped: release all keys. ' : ''}Start is disabled until the
        link returns.
        {detail ? ` ${detail}.` : ''}
      </span>
    </div>
  );
}
