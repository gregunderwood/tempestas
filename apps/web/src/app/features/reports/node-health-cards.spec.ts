import {
  identifyNodeHealthCard,
  listNodeHealthCards,
} from './node-health-cards';
import { nodeHealthReport } from './report-fixtures';

describe('listNodeHealthCards', () => {
  it('lists every zone before every node', () => {
    const report = nodeHealthReport();
    const kinds = listNodeHealthCards(report).map((card) => card.kind);
    expect(kinds).toEqual([
      ...report.zones.map(() => 'zone'),
      ...report.nodes.map(() => 'node'),
    ]);
  });

  it('lists nothing before the report arrives', () => {
    expect(listNodeHealthCards(null)).toEqual([]);
  });

  it('keeps a zone and a node with the same id apart', () => {
    const report = nodeHealthReport();
    const zoneCard = identifyNodeHealthCard({
      kind: 'zone',
      zone: { ...report.zones[0], zoneId: 'patji' },
    });
    const nodeCard = identifyNodeHealthCard({
      kind: 'node',
      node: { ...report.nodes[0], nodeId: 'patji' },
    });
    expect(zoneCard).not.toBe(nodeCard);
  });
});
