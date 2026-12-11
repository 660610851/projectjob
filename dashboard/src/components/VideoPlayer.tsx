/**
 * Receive-only WebRTC player for go2rtc. Sends an SDP offer with a plain HTTP POST
 * (go2rtc's /api/webrtc?src=<stream>, which also speaks WHEP) and plays the answer.
 * Shows a plain "No video" state with the reason when it cannot play.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

interface Props {
  /** URL to POST the SDP offer to. */
  signalUrl: string;
  /** When set, the player does not connect and shows this reason instead. */
  disabledReason?: string;
  /** Camera name shown on the view. */
  label: string;
  /** Small view: shorter overlay and empty state. */
  compact?: boolean;
}

type Phase = 'idle' | 'connecting' | 'live' | 'error';

interface Stats {
  width: number | null;
  height: number | null;
  fps: number | null;
  latencyMs: number | null;
}

const RETRY_MS = 5000;
const ICE_GATHER_TIMEOUT_MS = 2000;

function waitForIce(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    pc.addEventListener('icegatheringstatechange', check);
    setTimeout(done, ICE_GATHER_TIMEOUT_MS);
  });
}

async function readStats(pc: RTCPeerConnection, prev: { frames: number; t: number } | null) {
  const report = await pc.getStats();
  const out: Stats = { width: null, height: null, fps: null, latencyMs: null };
  let frames = 0;
  let rtt: number | null = null;
  let jitterMs: number | null = null;
  report.forEach((s) => {
    if (s.type === 'inbound-rtp' && s.kind === 'video') {
      out.width = s.frameWidth ?? null;
      out.height = s.frameHeight ?? null;
      out.fps = typeof s.framesPerSecond === 'number' ? s.framesPerSecond : null;
      frames = s.framesDecoded ?? 0;
      if (s.jitterBufferEmittedCount) jitterMs = (s.jitterBufferDelay / s.jitterBufferEmittedCount) * 1000;
    }
    if (s.type === 'candidate-pair' && s.state === 'succeeded' && typeof s.currentRoundTripTime === 'number') {
      rtt = s.currentRoundTripTime * 1000;
    }
  });
  const now = performance.now();
  if (out.fps === null && prev && now > prev.t) out.fps = ((frames - prev.frames) * 1000) / (now - prev.t);
  // Rough glass-to-glass estimate: one-way network + jitter buffer (encode/capture not visible here).
  if (rtt !== null || jitterMs !== null) out.latencyMs = (rtt ?? 0) / 2 + (jitterMs ?? 0);
  return { stats: out, sample: { frames, t: now } };
}

export function VideoPlayer({ signalUrl, disabledReason, label, compact = false }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState('');
  const [stats, setStats] = useState<Stats>({ width: null, height: null, fps: null, latencyMs: null });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((a) => a + 1), []);

  useEffect(() => {
    if (disabledReason) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let statsTimer: ReturnType<typeof setInterval> | undefined;
    const pc = new RTCPeerConnection();
    const fail = (msg: string) => {
      if (cancelled) return;
      setPhase('error');
      setError(msg);
      retryTimer = setTimeout(() => setAttempt((a) => a + 1), RETRY_MS);
    };

    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.ontrack = (e) => {
      if (videoRef.current && e.streams[0]) videoRef.current.srcObject = e.streams[0];
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') fail('WebRTC connection failed (check Tailscale / ICE candidates)');
      if (pc.connectionState === 'disconnected') fail('Video stream disconnected');
    };

    (async () => {
      try {
        setPhase('connecting');
        setError('');
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await waitForIce(pc);
        const res = await fetch(signalUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/sdp' },
          body: pc.localDescription?.sdp ?? offer.sdp,
        });
        if (!res.ok) throw new Error(`go2rtc answered HTTP ${res.status}`);
        const sdp = await res.text();
        if (cancelled) return;
        await pc.setRemoteDescription({ type: 'answer', sdp });
        setPhase('live');
        let sample: { frames: number; t: number } | null = null;
        statsTimer = setInterval(async () => {
          try {
            const r = await readStats(pc, sample);
            sample = r.sample;
            if (!cancelled) setStats(r.stats);
          } catch {
            /* stats are best effort */
          }
        }, 1000);
      } catch (e) {
        fail(e instanceof TypeError ? `Cannot reach video server at ${new URL(signalUrl).host}` : String(e instanceof Error ? e.message : e));
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      clearInterval(statsTimer);
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.close();
    };
  }, [signalUrl, disabledReason, attempt]);

  const showVideo = !disabledReason && phase === 'live';
  const res = stats.width && stats.height ? `${stats.width}×${stats.height}` : '—';

  return (
    <div className={compact ? 'video-view compact' : 'video-view'}>
      <video ref={videoRef} className={showVideo ? 'video' : 'video hidden'} autoPlay playsInline muted aria-label={`${label} camera`} />
      <div className="video-overlay">
        <span className="cam-label">
          {showVideo && !compact && <span className="live-badge">LIVE</span>}
          {showVideo && compact && <span className="live-dot" aria-hidden="true" />}
          {label}
          {showVideo && compact && <span className="visually-hidden"> live</span>}
        </span>
        {showVideo && !compact && (
          <span className="video-stats num">
            {res} · {stats.fps === null ? '—' : Math.round(stats.fps)} fps ·{' '}
            {stats.latencyMs === null ? '—' : `~${Math.round(stats.latencyMs)}`} ms
          </span>
        )}
      </div>
      {!showVideo && (
        <div className="video-empty">
          <span className="video-empty-title">
            {disabledReason ? 'No video' : phase === 'connecting' || phase === 'idle' ? 'Connecting…' : 'No video'}
          </span>
          {!compact && (
            <span className="video-empty-reason">{disabledReason ?? (phase === 'error' ? error : signalUrl)}</span>
          )}
          {!compact && !disabledReason && phase === 'error' && (
            <button type="button" className="btn btn-quiet btn-small" onClick={retry}>
              Retry now
            </button>
          )}
        </div>
      )}
    </div>
  );
}
