import type { ProjectGraph } from '@orc/contracts';
import { findNodes, relationsOf, touchedNodes } from '../brain';
import { task } from '../../../testing/fixtures';

type Node = ProjectGraph['nodes'][number];
const node = (id: string, label: string, o: Partial<Node> = {}): Node => ({ id, kind: 'feature', label, description: null, size: 1, ...o });
const graph: ProjectGraph = {
  nodes: [
    node('root', 'tea shop', { kind: 'root' }),
    node('mail', 'Mail', { description: 'Sends the checkout receipt' }),
    node('checkout', 'CheckoutForm'),
    node('ui', 'UI'),
    node('rules', 'Payment rules', { kind: 'skill' }),
  ],
  edges: [
    { id: '1', kind: 'part', source: 'root', target: 'mail', weight: 1 },
    { id: '2', kind: 'depends', source: 'checkout', target: 'mail', weight: 3 },
    { id: '3', kind: 'depends', source: 'checkout', target: 'gone', weight: 1 },
    { id: '4', kind: 'guides', source: 'rules', target: 'checkout', weight: 1 },
  ],
  counts: { features: 3, skills: 1, links: 2, files: 4, symbols: 9 },
};
const labels = (nodes: Node[]) => nodes.map(({ label }) => label);

describe('findNodes', () => {
  it.each([
    ['checkout', ['CheckoutForm', 'Mail']],
    ['  RULES pay ', ['Payment rules']],
    ['tea', []],
    [' ', []],
  ])('should find %j, names first', (query, expected) => {
    expect(labels(findNodes(graph, query))).toEqual(expected);
  });
});

describe('relationsOf', () => {
  it('should name both ends of a link and leave out the project and missing nodes', () => {
    const relations = relationsOf(graph);

    expect(labels(relations.get('checkout')!.uses)).toEqual(['Mail']);
    expect(labels(relations.get('checkout')!.guidedBy)).toEqual(['Payment rules']);
    expect(labels(relations.get('rules')!.guides)).toEqual(['CheckoutForm']);
    expect(labels(relations.get('mail')!.usedBy)).toEqual(['CheckoutForm']);
    expect(Object.values(relations.get('root')!).flat()).toEqual([]);
  });
});

describe('touchedNodes', () => {
  const touchedBy = (title: string, progressNote: string | null = null, state = 'running' as const) => [...touchedNodes(graph, [task({ title, progressNote, state })]).keys()];

  it.each([
    ['its title', 'Send mail in the background', null, ['mail']],
    ['its progress note', 'Fix the total', 'Reads src/checkout-form/total.ts', ['checkout']],
    ['a skill', 'Apply the payment rules', null, ['rules']],
  ])('should follow %s', (_, title, note, expected) => {
    expect(touchedBy(title, note)).toEqual(expected);
  });

  it.each([
    ['part of a word', 'Read the mailbox'],
    ['a name too short to mean anything', 'New UI for the shop'],
    ['the project itself', 'Open the tea shop'],
  ])('should not take %s', (_, title) => {
    expect(touchedBy(title)).toEqual([]);
  });

  it('should only count running tasks, and say which', () => {
    const tasks = [task({ title: 'Mail' }), task({ id: 't2', title: 'Mail', state: 'running' }), task({ id: 't3', title: 'More mail', state: 'running' })];

    expect(touchedNodes(graph, tasks).get('mail')).toEqual(['t2', 't3']);
  });
});
