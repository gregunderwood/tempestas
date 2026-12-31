import { buildAFollowersWebAppScenes } from '../support/a-followers-web-app';
import { SIMULATED_PI } from '../support/simulated-pi';
import { walkthrough } from '../support/walkthrough';

// tools/lib/fake-stack.sh gives a follower's server this leader.
const STAND_IN_LEADER = 'north-leader';

walkthrough({
  name: 'a-followers-web-app-on-the-stack',
  title: 'A follower’s web app: what it shows, and where changes are made',
  startAt: '/dashboard',
  scenes: buildAFollowersWebAppScenes({
    machineName: SIMULATED_PI,
    leaderName: STAND_IN_LEADER,
  }),
});
