import type { Id, ProjectGraph, TaskView } from '@orc/contracts';

export type GraphNode = ProjectGraph['nodes'][number];

export interface Relations {
  /** Features whose code this one imports. */
  uses: GraphNode[];
  usedBy: GraphNode[];
  /** For a skill: the features it is about. */
  guides: GraphNode[];
  /** For a feature: the skills about it. */
  guidedBy: GraphNode[];
}

/** A label shorter than this, such as "UI", is in too many sentences to mean anything. */
const SHORTEST_NAME = 3;

export const byLabel = (a: GraphNode, b: GraphNode) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id);

/** Features and skills with every word of the query in their name or description. Names come first. */
export const findNodes = (graph: ProjectGraph, query: string): GraphNode[] => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const has = (text: string) => words.every(word => text.toLowerCase().includes(word));
  return graph.nodes
    .filter(node => node.kind !== 'root' && has(`${node.label} ${node.description ?? ''}`))
    .sort((a, b) => Number(has(b.label)) - Number(has(a.label)) || byLabel(a, b));
};

/** What each node is linked with. The lines that only say "part of the project" are left out. */
export const relationsOf = (graph: ProjectGraph): ReadonlyMap<string, Relations> => {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const relations = new Map(graph.nodes.map(({ id }): [string, Relations] => [id, { uses: [], usedBy: [], guides: [], guidedBy: [] }]));
  for (const { source, target, kind } of graph.edges) {
    const [from, to] = [nodes.get(source), nodes.get(target)];
    if (kind === 'part' || !from || !to) continue;
    const isGuide = kind === 'guides';
    relations.get(source)![isGuide ? 'guides' : 'uses'].push(to);
    relations.get(target)![isGuide ? 'guidedBy' : 'usedBy'].push(from);
  }
  for (const relation of relations.values()) for (const list of Object.values(relation)) list.sort(byLabel);
  return relations;
};

/** Lower-case words with single spaces, also around them. "CheckoutForm" and "checkout-form" become the same. */
const plain = (text: string): string =>
  ` ${text
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `;

/**
 * The nodes that running tasks touch, with those tasks.
 *
 * A node counts as touched while a task in the state `running` names it: the node's name stands
 * as whole words in the task's title or in the agent's latest progress note, where the folders
 * of a file path count as words. That is all the board data says. Which files a branch has
 * really changed is known per node only (`brainNode`), and only after a commit. So this can miss
 * a node or light up one that is merely mentioned, and the page says "named by a running task".
 */
export const touchedNodes = (graph: ProjectGraph, tasks: readonly TaskView[]): ReadonlyMap<string, Id[]> => {
  const running = tasks.filter(task => task.state === 'running').map(task => ({ id: task.id, text: plain(`${task.title}\n${task.progressNote ?? ''}`) }));
  const touched = new Map<string, Id[]>();
  if (running.length === 0) return touched;
  for (const { id, kind, label } of graph.nodes) {
    const name = plain(label);
    if (kind === 'root' || name.trim().length < SHORTEST_NAME) continue;
    const by = running.filter(task => task.text.includes(name)).map(task => task.id);
    if (by.length > 0) touched.set(id, by);
  }
  return touched;
};
