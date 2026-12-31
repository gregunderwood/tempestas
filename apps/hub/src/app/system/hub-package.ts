import type { RequestingApp } from '@tempestas/machine-upgrade';

export const HUB_PACKAGE = 'tempestas-hub';

export const HUB_APP: RequestingApp = {
  name: 'The hub',
  packageName: HUB_PACKAGE,
};
