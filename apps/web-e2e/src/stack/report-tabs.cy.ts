// Runs against tools/e2e-stack.sh, whose simulated nodes give each report something to show.
const PHONE_WIDTH = 390;
const PHONE_HEIGHT = 844;
const MOST_PAGES_ACROSS_THE_TAB_BAR = 5;
const PAGE_RIGHT_BUTTON = '.mat-mdc-tab-header-pagination-after';
const DISABLED_PAGE_BUTTON = 'mat-mdc-tab-header-pagination-disabled';

interface ReportTab {
  path: string;
  tabLabel: string;
  heading: string;
}

const RUNTIME: ReportTab = {
  path: 'runtime',
  tabLabel: 'Runtime',
  heading: 'Equipment runtime',
};
const FREEZE_MARGIN: ReportTab = {
  path: 'freeze-margin',
  tabLabel: 'Freeze margin',
  heading: 'Freeze margin',
};
const TIME_IN_RANGE: ReportTab = {
  path: 'time-in-range',
  tabLabel: 'Time in range',
  heading: 'Time in range',
};
const NODE_HEALTH: ReportTab = {
  path: 'node-health',
  tabLabel: 'Node health',
  heading: 'Node health',
};
const CO2_ENRICHMENT: ReportTab = {
  path: 'co2-enrichment',
  tabLabel: 'CO₂ enrichment',
  heading: 'CO₂ enrichment',
};

function findTab(report: ReportTab): Cypress.Chainable<JQuery<HTMLElement>> {
  return cy.contains('[mat-tab-link]', report.tabLabel);
}

function pageTabBarToTheEnd(pagesLeft: number): void {
  cy.get(PAGE_RIGHT_BUTTON).then((pageRightButton) => {
    if (pageRightButton.hasClass(DISABLED_PAGE_BUTTON)) return;
    if (pagesLeft === 0) throw new Error('the tab bar never reached its end');
    cy.wrap(pageRightButton).click();
    pageTabBarToTheEnd(pagesLeft - 1);
  });
}

function shouldShowReport(report: ReportTab): void {
  cy.location('pathname').should('eq', `/reports/${report.path}`);
  findTab(report).should('have.attr', 'aria-selected', 'true');
  cy.get('temp-report-section h2').should('have.text', report.heading);
  cy.title().should('eq', `${report.tabLabel} - Reports - tempestas`);
}

describe('Moving between the reports', () => {
  beforeEach(() => cy.clearLocalStorage());

  it('opens runtime first, switches tabs, and goes back with the browser', () => {
    cy.visit('/reports');
    shouldShowReport(RUNTIME);

    findTab(FREEZE_MARGIN).click();
    shouldShowReport(FREEZE_MARGIN);

    findTab(NODE_HEALTH).click();
    shouldShowReport(NODE_HEALTH);

    cy.go('back');
    shouldShowReport(FREEZE_MARGIN);
  });

  it('opens the report viewed last when /reports is opened again', () => {
    cy.visit(`/reports/${TIME_IN_RANGE.path}`);
    shouldShowReport(TIME_IN_RANGE);

    cy.visit('/reports');
    shouldShowReport(TIME_IN_RANGE);
  });

  it('pages the tab bar sideways on a phone', () => {
    cy.viewport(PHONE_WIDTH, PHONE_HEIGHT);
    cy.visit(`/reports/${RUNTIME.path}`);

    cy.get(PAGE_RIGHT_BUTTON).should('be.visible');
    pageTabBarToTheEnd(MOST_PAGES_ACROSS_THE_TAB_BAR);
    // Cypress scrolling the tab into view fights the tab bar's own paging, and the click misses.
    findTab(CO2_ENRICHMENT).click({ scrollBehavior: false });
    shouldShowReport(CO2_ENRICHMENT);
  });
});
