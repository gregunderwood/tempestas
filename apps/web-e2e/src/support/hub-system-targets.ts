import type { Target } from 'ptah/walkthrough';

export const RUNNING_HUB_RELEASE = '0.5.0';
export const OFFERED_HUB_RELEASE = '0.6.0';
export const HUB_INSTALLED_WORDS = `Installed ${OFFERED_HUB_RELEASE}, was ${RUNNING_HUB_RELEASE}`;

export const systemLink: Target = (page) =>
  page.getByRole('link', { name: 'System' });
export const releaseCard: Target = (page) =>
  page.locator('mat-card').filter({ hasText: 'This hub runs' });
export const releaseNotes: Target = (page) =>
  page.getByRole('region', { name: 'Release notes' });
export const reasonsToWait: Target = (page) =>
  page.getByRole('note', { name: 'Why it waits' });
export const upgradeProgress: Target = (page) =>
  releaseCard(page).locator('.progress');
export const enabledUpgradeButton: Target = (page) =>
  releaseCard(page)
    .locator('button:enabled')
    .filter({ hasText: `Upgrade to ${OFFERED_HUB_RELEASE}` });
