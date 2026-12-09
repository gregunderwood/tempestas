// Which box a demo may record on: a dev box given by name, never a production box. apps/web-e2e/playwright.demo.config.ts applies it before a browser opens.

const PRODUCTION_BOXES = ['elantris', 'patji', 'braize'];
export const DEV_BOXES = ['taldain'];
const WEB_SCHEMES = ['http:', 'https:'];
const LOCAL_DOMAIN_SUFFIX = '.local';
const EXAMPLE_BOX_ADDRESS = 'http://taldain:7000';

export function readBoxName(address) {
  const hostname = new URL(address).hostname.toLowerCase();
  return hostname.endsWith(LOCAL_DOMAIN_SUFFIX)
    ? hostname.slice(0, -LOCAL_DOMAIN_SUFFIX.length)
    : hostname;
}

// A box is named exactly, never given by number or under another domain, so an address cannot quietly point at a production box.
export function describeBoxAddressRefusals(address) {
  let url;
  try {
    url = new URL(address);
  } catch {
    return [
      `the box address is not an address, such as ${EXAMPLE_BOX_ADDRESS}.`,
    ];
  }
  if (url.username || url.password) {
    return [
      'the box address carries a username or password. Give the box by name alone.',
    ];
  }
  if (!WEB_SCHEMES.includes(url.protocol)) {
    return [
      `the box address is not a web address. Give one such as ${EXAMPLE_BOX_ADDRESS}.`,
    ];
  }
  if (DEV_BOXES.includes(readBoxName(address))) return [];
  const productionBox = findProductionBoxNamedIn(url.hostname);
  if (productionBox) {
    return [
      `${url.host} names ${productionBox}, a production box. A demo records only on a dev box: ${DEV_BOXES.join(', ')}.`,
    ];
  }
  return [
    `${url.host} is not a dev box. Give one by name: ${DEV_BOXES.map((box) => `http://${box}:7000`).join(', ')}.`,
  ];
}

function findProductionBoxNamedIn(hostname) {
  const labels = hostname.toLowerCase().split('.');
  return PRODUCTION_BOXES.find((host) => labels.includes(host));
}
