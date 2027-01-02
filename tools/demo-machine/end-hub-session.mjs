// tools/demo-machine/end-hub-session.mjs <session file>
// Signs the kept hub session out on the hub itself, so no copy of its cookies outlives the recording, and never prints them.

import { readFileSync } from 'node:fs';

const USAGE =
  'Usage: node tools/demo-machine/end-hub-session.mjs <session file>';
const HUB_ADDRESS = 'http://localhost:7100';
const SIGN_OUT_ADDRESS = `${HUB_ADDRESS}/api/auth/sign-out`;
const SIGNED_OUT = 204;
const SIGN_OUT_TIME_LIMIT_MS = 10_000;

const [sessionFile] = process.argv.slice(2);
if (!sessionFile) {
  console.error(USAGE);
  process.exit(2);
}

// A rotated-away refresh token still names its session to sign-out, so the file's first cookies are enough.
function readCookieHeader() {
  const { cookies } = JSON.parse(readFileSync(sessionFile, 'utf8'));
  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}

async function signOut() {
  try {
    const response = await fetch(SIGN_OUT_ADDRESS, {
      method: 'POST',
      headers: { cookie: readCookieHeader(), origin: HUB_ADDRESS },
      signal: AbortSignal.timeout(SIGN_OUT_TIME_LIMIT_MS),
    });
    return response.status === SIGNED_OUT;
  } catch {
    return false;
  }
}

if (!(await signOut())) {
  console.error(
    `the hub at ${HUB_ADDRESS} did not sign the recording's session out, so end it as the owner with DELETE /api/sessions/<id>.`,
  );
  process.exit(1);
}
console.log(`Signed the recording's session out on the hub at ${HUB_ADDRESS}.`);
