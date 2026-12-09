// What a recording may do: reach no real host except a dev box under --local, and type no credential it cannot mask. terminal.sh, typed-session.mjs, walkthrough.sh and the demo config all apply it.

import { isSecretLookingName } from './api-examples.mjs';
import { listTypedSecrets, listTypedTexts } from './typed-steps.mjs';

export const REAL_HOSTS = ['elantris', 'patji', 'braize', 'taldain'];
export const DEV_BOXES = ['taldain'];
// terminal.sh sets it to local or pull-request, so a session wrapped in another command still knows where its recording goes.
export const RECORDING_MODE_VARIABLE = 'SHOWCASE_TERMINAL_RECORDING';
export const LOCAL_RECORDING = 'local';
export const ASSIGNMENT_INSIDE_WORD = /(?:^|[^\w-])([A-Za-z_][A-Za-z0-9_]*)=/g;

export function findRealHostsNamed(texts) {
  const joinedText = texts.join(' ');
  return REAL_HOSTS.filter((host) =>
    new RegExp(`\\b${host}\\b`, 'i').test(joinedText),
  );
}

const WEB_SCHEMES = ['http:', 'https:'];
const LOCAL_DOMAIN_SUFFIX = '.local';
const EXAMPLE_BOX_ADDRESS = 'http://taldain:7000';

// A box is named exactly, never given by number or under another domain, so an address cannot quietly point at a production box.
export function readBoxName(address) {
  const hostname = new URL(address).hostname.toLowerCase();
  return hostname.endsWith(LOCAL_DOMAIN_SUFFIX)
    ? hostname.slice(0, -LOCAL_DOMAIN_SUFFIX.length)
    : hostname;
}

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
  return REAL_HOSTS.filter((host) => !DEV_BOXES.includes(host)).find((host) =>
    labels.includes(host),
  );
}

export function describeTypedScriptRefusals(script, { isLocal, environment }) {
  return [
    ...describeSessionHostRefusals(script.host, isLocal),
    ...describeTypedTextRefusals(script),
    ...describeTypedSecretRefusals(script, environment),
  ];
}

function describeSessionHostRefusals(host, isLocal) {
  if (host === null) return [];
  if (!DEV_BOXES.includes(host)) {
    return [
      `the typed session opens on ${host}, which is not a dev box. Only ${DEV_BOXES.join(', ')} can be recorded.`,
    ];
  }
  if (!isLocal) {
    return [
      `the typed session opens on ${host}, a real host, so it records only under --local, which uploads and posts nothing.`,
    ];
  }
  return [];
}

function describeTypedTextRefusals(script) {
  const typedTexts = listTypedTexts(script);
  const refusals = [];
  const hosts = findRealHostsNamed(typedTexts).filter(
    (host) => host !== script.host,
  );
  if (hosts.length > 0) {
    refusals.push(
      `the typed session types the real host ${hosts.join(', ')}. A session stays on its own host.`,
    );
  }
  const typedCredentials = [
    ...new Set(typedTexts.flatMap(findCredentialsSetIn)),
  ];
  if (typedCredentials.length > 0) {
    refusals.push(
      `the typed session types a value for ${typedCredentials.join(', ')}, where it cannot be masked. Type it with type-secret from an environment variable instead.`,
    );
  }
  return refusals;
}

// Only a value whose variable looks like a credential is masked, so any other name would be recorded in clear.
function describeTypedSecretRefusals(script, environment) {
  return listTypedSecrets(script).flatMap((variable) => {
    const value = environment[variable];
    if (!isSecretLookingName(variable)) {
      return [
        `type-secret reads ${variable}, which does not look like a credential, so its value would not be masked. Name it like one, such as ${variable}_PASSWORD.`,
      ];
    }
    if (!value) {
      return [`type-secret reads ${variable}, which is not set.`];
    }
    const hosts = findRealHostsNamed([value]);
    if (hosts.length > 0) {
      return [
        `type-secret reads ${variable}, whose value names the real host ${hosts.join(', ')}.`,
      ];
    }
    return [];
  });
}

function findCredentialsSetIn(text) {
  return [...text.matchAll(ASSIGNMENT_INSIDE_WORD)]
    .map((match) => match[1])
    .filter(isSecretLookingName);
}
