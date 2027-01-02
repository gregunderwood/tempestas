// tools/demo-machine/keep-hub-session.mjs <signed-in browser profile> <session file>
// Writes only the hub's own localhost session cookies from a profile the owner signed in with into a mode-600 Playwright storage state, and never prints them.

import { chromium } from '@playwright/test';
import { writeFileSync } from 'node:fs';

const USAGE =
  'Usage: node tools/demo-machine/keep-hub-session.mjs <signed-in browser profile> <session file>';
const HUB_ADDRESS = 'http://localhost:7100';
const HUB_SESSION_COOKIES = ['__Host-hub_access', '__Host-hub_refresh'];
const OWNER_ONLY = 0o600;

const [profileFolder, sessionFile] = process.argv.slice(2);
if (!profileFolder || !sessionFile) {
  console.error(USAGE);
  process.exit(2);
}

function isHubSessionCookie(cookie) {
  return (
    cookie.domain === 'localhost' && HUB_SESSION_COOKIES.includes(cookie.name)
  );
}

async function readHubSessionCookies() {
  const context = await chromium.launchPersistentContext(profileFolder, {
    channel: 'chrome',
    headless: true,
  });
  try {
    const cookies = await context.cookies(HUB_ADDRESS);
    return cookies.filter(isHubSessionCookie);
  } finally {
    await context.close();
  }
}

const hubSessionCookies = await readHubSessionCookies();
if (hubSessionCookies.length === 0) {
  console.error(
    `the browser closed without a hub session at ${HUB_ADDRESS}, so the owner did not finish signing in.`,
  );
  process.exit(1);
}
writeFileSync(
  sessionFile,
  JSON.stringify({ cookies: hubSessionCookies, origins: [] }),
  { mode: OWNER_ONLY },
);
console.log(
  `Kept the hub's own session for ${HUB_ADDRESS}, and nothing else from the browser.`,
);
