import { test } from '@playwright/test';
import { buildAFollowersWebAppScenes } from '../support/a-followers-web-app';
import { demo, readDemoMachineName } from '../support/demo';

const LEADER_VARIABLE = 'TEMPESTAS_DEMO_LEADER';
const leaderName = process.env[LEADER_VARIABLE] ?? '';

// Checked when the demo runs, not when it is listed, so listing the demos needs no leader.
test.beforeEach(() => {
  if (!leaderName) {
    throw new Error(
      `set ${LEADER_VARIABLE} to the name of the controller this one follows, as its pages say it`,
    );
  }
});

demo({
  name: 'a-followers-web-app',
  title: 'A follower’s web app: what it shows, and where changes are made',
  startAt: '/dashboard',
  scenes: buildAFollowersWebAppScenes({
    machineName: readDemoMachineName(process.env['PTAH_BOX_URL']),
    leaderName,
  }),
});
