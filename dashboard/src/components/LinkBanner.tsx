import { AlertIcon } from './Icons';

interface Props {
  silentForMs: number;
  detail?: string;
}

/** Full-width alert shown while the link watchdog has tripped. */
export function LinkBanner({ silentForMs, detail }: Props) {
  return (
    <div className="link-banner" role="alert">
      <AlertIcon size={20} />
      <strong>Link lost</strong>
      <span>
        No telemetry for <span className="num">{(silentForMs / 1000).toFixed(1)}</span>&nbsp;s. Values shown are stale. The robot-side watchdog
        should stop the robot. Start is disabled until the link returns.
        {detail ? ` ${detail}.` : ''}
      </span>
    </div>
  );
}
