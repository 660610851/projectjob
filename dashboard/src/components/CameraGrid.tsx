/**
 * Shows every camera: one large view plus small views. Clicking a small view makes it the
 * large one. Players stay mounted while views swap, so a swap does not reconnect unless the
 * small views use separate low-resolution streams (config.thumbSuffix).
 */

import { useState } from 'react';
import { config, videoSignalUrl, type Camera } from '../config';
import { SegmentedControl } from './SegmentedControl';
import { VideoPlayer } from './VideoPlayer';

const STORAGE_KEY = 'husky.mainCamera';

function initialMain(cameras: Camera[]): string {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && cameras.some((c) => c.stream === saved)) return saved;
  } catch {
    /* storage unavailable */
  }
  return cameras[0].stream;
}

interface Props {
  cameras?: Camera[];
  disabledReason?: string;
}

export function CameraGrid({ cameras = config.cameras, disabledReason }: Props) {
  const [main, setMain] = useState(() => initialMain(cameras));

  const pick = (stream: string) => {
    setMain(stream);
    try {
      localStorage.setItem(STORAGE_KEY, stream);
    } catch {
      /* storage unavailable */
    }
  };

  const small = cameras.filter((c) => c.stream !== main);

  return (
    <section
      className="video-panel"
      aria-label="Cameras"
      style={{ gridTemplateColumns: `repeat(${Math.max(1, small.length)}, minmax(0, 1fr))` }}
    >
      {cameras.length > 1 && (
        <div className="cam-toolbar" style={{ order: -1 }}>
          <span className="cam-toolbar-label" aria-hidden="true">
            Main camera
          </span>
          <SegmentedControl
            label="Main camera"
            options={cameras.map((c) => ({ value: c.stream, label: c.label }))}
            value={main}
            onChange={pick}
          />
        </div>
      )}
      {cameras.map((cam) => {
        const isMain = cam.stream === main;
        const stream = isMain || !config.thumbSuffix ? cam.stream : cam.stream + config.thumbSuffix;
        const order = isMain ? 0 : small.indexOf(cam) + 1;
        return (
          <div key={cam.stream} className={isMain ? 'cam cam-main' : 'cam cam-small'} style={{ order }}>
            <VideoPlayer
              signalUrl={videoSignalUrl(stream)}
              disabledReason={disabledReason}
              label={cam.label}
              compact={!isMain}
            />
            {!isMain && (
              <button
                type="button"
                className="cam-pick"
                onClick={() => pick(cam.stream)}
                aria-label={`Show ${cam.label} camera large`}
              />
            )}
          </div>
        );
      })}
    </section>
  );
}
