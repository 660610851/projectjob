import { describe, expect, it } from 'vitest';
import { parseCameras, rosTypeName, videoSignalUrl } from './config';

describe('parseCameras', () => {
  it('parses stream:label pairs in order', () => {
    expect(parseCameras('front:Front,left:Left,right:Right')).toEqual([
      { stream: 'front', label: 'Front' },
      { stream: 'left', label: 'Left' },
      { stream: 'right', label: 'Right' },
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

describe('rosTypeName', () => {
  it('keeps ROS 2 type names for a ROS 2 rosbridge', () => {
    expect(rosTypeName('sensor_msgs/msg/NavSatFix', 2)).toBe('sensor_msgs/msg/NavSatFix');
  });

  it('drops /msg/ and /srv/ for a ROS1 rosbridge', () => {
    expect(rosTypeName('sensor_msgs/msg/NavSatFix', 1)).toBe('sensor_msgs/NavSatFix');
    expect(rosTypeName('husky_msgs/msg/HuskyStatus', 1)).toBe('husky_msgs/HuskyStatus');
    expect(rosTypeName('rosapi_msgs/srv/GetTime', 1)).toBe('rosapi/GetTime');
  });
});
