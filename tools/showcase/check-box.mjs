// Refuses a box a demo may not record on, for tools/showcase/walkthrough.sh --box.
// Usage: node tools/showcase/check-box.mjs <address>

import { describeBoxAddressRefusals } from './recording-rules.mjs';

const [address, ...extraWords] = process.argv.slice(2);
if (!address || extraWords.length > 0) {
  console.error('Usage: node tools/showcase/check-box.mjs <address>');
  process.exit(2);
}
const refusals = describeBoxAddressRefusals(address);
if (refusals.length > 0) {
  console.error(`refusing to record: ${refusals.join(' ')}`);
  process.exit(1);
}
