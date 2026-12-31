import type { ProjectGraph } from '@orc/contracts';
import type { GraphData } from '@orc/graph-view';

/**
 * The index as the renderer wants it. A skill hangs on the features it guides, so its own line
 * to the project is left out: with one line per node the middle would be a solid ball. The
 * renderer still ties a skill that guides nothing to the project.
 */
export const toGraphData = ({ nodes, edges }: ProjectGraph): GraphData => {
  const root = nodes.find(node => node.kind === 'root');
  const skills = new Set(nodes.filter(node => node.kind === 'skill').map(node => node.id));
  return {
    root: root ? { id: root.id, label: root.label } : null,
    nodes: nodes.filter(node => node.kind !== 'root').map(({ id, label, kind }) => ({ id, label, group: kind })),
    edges: edges.filter(edge => edge.kind !== 'part' || !(skills.has(edge.source) || skills.has(edge.target))).map(({ source, target }) => ({ source, target })),
  };
};
