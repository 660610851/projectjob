import { describe, expect, it } from 'vitest';
import { parseCameras, videoSignalUrl } from './config';

describe('parseCameras', () => {
  it('parses stream:label pairs in order', () => {
    expect(parseCameras('front:Front,rear:Rear,gimbal:Gimbal')).toEqual([
      { stream: 'front', label: 'Front' },
      { stream: 'rear', label: 'Rear' },
      { stream: 'gimbal', label: 'Gimbal' },
    ]);
  });

  it('uses the stream name when a label is missing and trims spaces', () => {
    expect(parseCameras(' front , rear: Rear cam ,')).toEqual([
      { stream: 'front', label: 'front' },
      { stream: 'rear', label: 'Rear cam' },
    ]);
  });

  it('falls back to one camera for an empty spec', () => {
    expect(parseCameras(' , ')).toEqual([{ stream: 'camera', label: 'Camera' }]);
  });
});

describe('videoSignalUrl', () => {
  it('builds a go2rtc webrtc URL with the encoded stream name', () => {
    expect(videoSignalUrl('front lo')).toMatch(/\/api\/webrtc\?src=front%20lo$/);
  });
});
