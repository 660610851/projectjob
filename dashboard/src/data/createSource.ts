import { config } from '../config';
import { MockSource } from './MockSource';
import { RosSource } from './RosSource';
import type { RobotSource } from './RobotSource';

export function createSource(): RobotSource {
  return config.source === 'ros' ? new RosSource(config.rosbridgeUrl, config.rosVersion) : new MockSource();
}
