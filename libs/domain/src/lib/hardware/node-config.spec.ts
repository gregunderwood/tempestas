import { MQTT_SCHEMAS, mqttQos, mqttTopics } from './mqtt-contract';

describe('the config topics', () => {
  it('sit under the node, beside update', () => {
    expect(mqttTopics.nodeConfig('taldain')).toBe(
      'tempestas/v1/node/taldain/config',
    );
    expect(mqttTopics.nodeConfigResult('taldain')).toBe(
      'tempestas/v1/node/taldain/config/result',
    );
  });

  it('are never retained, so a node never boots into settings nobody sent', () => {
    expect(mqttQos.nodeConfig).toEqual({ qos: 1, retain: false });
    expect(mqttQos.nodeConfigResult).toEqual({ qos: 1, retain: false });
  });

  it('name their schemas', () => {
    expect(MQTT_SCHEMAS.nodeConfig).toBe('nodeConfig/1');
    expect(MQTT_SCHEMAS.nodeConfigResult).toBe('nodeConfigResult/1');
  });
});

describe('the reboot topic', () => {
  it('sits under the node and is never retained, so a broker cannot replay a reboot', () => {
    expect(mqttTopics.reboot('taldain')).toBe(
      'tempestas/v1/node/taldain/reboot',
    );
    expect(mqttQos.reboot).toEqual({ qos: 1, retain: false });
    expect(MQTT_SCHEMAS.reboot).toBe('reboot/1');
  });
});
