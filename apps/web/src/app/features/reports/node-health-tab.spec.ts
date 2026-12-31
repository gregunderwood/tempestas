import { of, throwError } from 'rxjs';
import { pushDevice, pushNode } from '../../testing/fake-realtime';
import { device, node } from '../zones/zone-fixtures';
import { NodeHealthTab } from './node-health-tab';
import { heaterCycle, nodeHealthReport } from './report-fixtures';
import { renderReportTab } from '../../testing/render-report-tab';

describe('NodeHealthTab', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("shows a card per node with its gaps and reboots in the node's timezone", () => {
    const { page } = renderReportTab(NodeHealthTab, {
      fetchNodeHealth: [of(nodeHealthReport())],
    });
    const card = page.querySelector('temp-node-health-card');
    expect(card?.textContent).toContain('Pumphouse Pi');
    expect(card?.textContent).toContain('patji · 3 h 30 min without readings');
    expect(card?.textContent).toContain(
      '1 gap, 1 reboot, no agent updates in the last 30 days.',
    );
    const rows = Array.from(card?.querySelectorAll('tbody tr') ?? [], (row) =>
      Array.from(row.children, (cell) => cell.textContent?.trim()).join(' | '),
    );
    expect(rows).toEqual([
      'Tue 1 Sept, 05:00 | Rebooted | —',
      'Tue 1 Sept, 01:30 | No readings | 3 h 30 min',
    ]);
  });

  it('names a node once when its name is its slug', () => {
    const report = nodeHealthReport();
    report.nodes[0] = { ...report.nodes[0], nodeName: 'patji', gaps: [] };
    const { page } = renderReportTab(NodeHealthTab, {
      fetchNodeHealth: [of(report)],
    });
    expect(
      page.querySelector('temp-node-health-card mat-card-subtitle')
        ?.textContent,
    ).toBe('');
  });

  it("shows each zone's stale-sensor periods with their start, end and policy", () => {
    const { page } = renderReportTab(NodeHealthTab, {
      fetchNodeHealth: [of(nodeHealthReport())],
    });
    const card = page.querySelector('temp-stale-sensor-periods-card');
    expect(card?.textContent).toContain('Pumphouse');
    expect(card?.textContent).toContain(
      '1 stale-sensor period in the last 30 days.',
    );
    const rows = Array.from(card?.querySelectorAll('tbody tr') ?? [], (row) =>
      Array.from(row.children, (cell) => cell.textContent?.trim()).join(' | '),
    );
    expect(rows).toEqual([
      'Tue 1 Sept, 01:35 | Tue 1 Sept, 05:00 | Heater turned on',
    ]);
  });

  it('fetches again when a zone goes stale or recovers, not on every rules cycle', () => {
    const rendered = renderReportTab(NodeHealthTab, {
      fetchNodeHealth: [
        of(nodeHealthReport()),
        of(nodeHealthReport()),
        of(nodeHealthReport()),
      ],
    });
    rendered.render();
    rendered.realtime.latestRulesCycle.set(heaterCycle('dead-band'));
    rendered.render();
    expect(rendered.requestCount('fetchNodeHealth')).toBe(1);
    rendered.realtime.latestRulesCycle.set(heaterCycle('sensor-stale'));
    rendered.render();
    expect(rendered.requestCount('fetchNodeHealth')).toBe(2);
    rendered.realtime.latestRulesCycle.set(heaterCycle('sensor-stale'));
    rendered.render();
    expect(rendered.requestCount('fetchNodeHealth')).toBe(2);
    rendered.realtime.latestRulesCycle.set(heaterCycle('dead-band'));
    rendered.render();
    expect(rendered.requestCount('fetchNodeHealth')).toBe(3);
  });

  it('says so when there are no admitted nodes', () => {
    const { page } = renderReportTab(NodeHealthTab, {
      fetchNodeHealth: [of({ ...nodeHealthReport(), nodes: [] })],
    });
    expect(page.textContent).toContain('No admitted agents yet.');
  });

  it('says it could not load node health when the request fails', () => {
    const { page } = renderReportTab(NodeHealthTab, {
      fetchNodeHealth: [throwError(() => new Error('offline'))],
    });
    expect(page.textContent).toContain('Could not load the agent health.');
  });

  it('fetches again when a node goes quiet or comes back, not when a device switches', () => {
    const rendered = renderReportTab(NodeHealthTab, {
      fetchNodeHealth: [of(nodeHealthReport()), of(nodeHealthReport())],
    });
    rendered.render();
    expect(rendered.requestCount('fetchNodeHealth')).toBe(1);
    pushDevice(rendered.realtime, device());
    rendered.render();
    expect(rendered.requestCount('fetchNodeHealth')).toBe(1);
    pushNode(rendered.realtime, { ...node('patji', null), online: false });
    rendered.render();
    expect(rendered.requestCount('fetchNodeHealth')).toBe(2);
  });
});
