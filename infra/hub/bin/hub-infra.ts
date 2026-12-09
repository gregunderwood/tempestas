import { App } from 'aws-cdk-lib';
import { checkWithCdkNag } from 'nuwa';
import { createHubStacks } from '../src/hub-stacks';

const app = new App();
createHubStacks(app);
checkWithCdkNag(app);
