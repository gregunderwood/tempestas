import { ConfigService } from '@nestjs/config';
import { FollowedLeader, readLeaderName } from './followed-leader';

const OWN_HOST_NAME = 'south-controller';

describe('readLeaderName', () => {
  it.each([
    ['mqtt://north-leader:1883', 'north-leader'],
    ['mqtt://north-leader.local:1883', 'north-leader'],
    ['mqtts://North-Leader.example.test', 'north-leader'],
  ])('names the leader by the host in %s', (brokerUrl, leaderName) => {
    expect(readLeaderName(brokerUrl, OWN_HOST_NAME)).toBe(leaderName);
  });

  it("never passes on the broker's login", () => {
    expect(
      readLeaderName('mqtt://follower:secret@north-leader:1883', OWN_HOST_NAME),
    ).toBe('north-leader');
  });

  it.each([
    undefined,
    '',
    'not an address',
    'mqtt://192.0.2.10:1883',
    'mqtt://[2001:db8::1]:1883',
    'mqtt://127.0.0.1:1883',
    'mqtt://localhost:1883',
    'mqtt://south-controller.local:1883',
  ])('gives no name for %s', (brokerUrl) => {
    expect(readLeaderName(brokerUrl, OWN_HOST_NAME)).toBeNull();
  });
});

describe('FollowedLeader', () => {
  it("reads the server's own broker address", () => {
    const config = new ConfigService({ MQTT_URL: 'mqtt://north-leader:1883' });

    expect(new FollowedLeader(config).name).toBe('north-leader');
  });
});
