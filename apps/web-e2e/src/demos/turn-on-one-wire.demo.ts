import { demo, readDemoMachineName } from '../support/demo';
import { buildTurnOnOneWireScenes } from '../support/turn-on-one-wire';

const MACHINE_NAME = readDemoMachineName(process.env['PTAH_BOX_URL']);
const USUAL_ONE_WIRE_PIN = 4;
const USUAL_PROBE_NAMES = 'pipe,tank,air';

const oneWirePin = Number(
  process.env['TEMPESTAS_DEMO_ONE_WIRE_PIN'] ?? USUAL_ONE_WIRE_PIN,
);
// In the order the machine lists its probes, so read its page first when it matters which is which.
const probeNames = (
  process.env['TEMPESTAS_DEMO_PROBE_NAMES'] ?? USUAL_PROBE_NAMES
).split(',');

demo({
  name: 'turn-on-one-wire',
  title: 'Turning on 1-wire and naming the probes, from the web',
  startAt: `/nodes/${MACHINE_NAME}`,
  scenes: buildTurnOnOneWireScenes({
    name: MACHINE_NAME,
    oneWirePin,
    probeNames,
  }),
});
