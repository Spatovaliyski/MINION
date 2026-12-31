import type { ProjectGraph } from '@orc/contracts';
import { toGraphData } from '../graphData';

const node = (id: string, kind: ProjectGraph['nodes'][number]['kind']) => ({ id, kind, label: id.toUpperCase(), description: null, size: 1 });
const edge = (kind: ProjectGraph['edges'][number]['kind'], source: string, target: string) => ({ id: `${kind}:${source}:${target}`, kind, source, target, weight: 1 });

describe('toGraphData', () => {
  it('should tie features to the project and skills to their features only', () => {
    const graph: ProjectGraph = {
      nodes: [node('root', 'root'), node('f', 'feature'), node('s', 'skill')],
      edges: [edge('part', 'root', 'f'), edge('part', 'root', 's'), edge('guides', 's', 'f')],
      counts: { features: 1, skills: 1, links: 1, files: 1, symbols: 1 },
    };

    expect(toGraphData(graph)).toEqual({
      root: { id: 'root', label: 'ROOT' },
      nodes: [
        { id: 'f', label: 'F', group: 'feature' },
        { id: 's', label: 'S', group: 'skill' },
      ],
      edges: [
        { source: 'root', target: 'f' },
        { source: 's', target: 'f' },
      ],
    });
  });
});
