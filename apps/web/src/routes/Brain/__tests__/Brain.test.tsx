import type { BrainNodeDetail, BrainStatus, ProjectGraph } from '@orc/contracts';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { openApp, settle } from '../../../testing/app';
import { failWith } from '../../../testing/daemon';
import { event, snapshot, T0, task } from '../../../testing/fixtures';
import { currentView, graphViews, resetGraphViews } from '../../../components/ProjectGraph/__tests__/fakeGraphView';
import { setViewport } from '../../../testing/viewport';

vi.mock('@orc/graph-view', async () => (await import('../../../components/ProjectGraph/__tests__/fakeGraphView')).graphViewModule);

type Node = ProjectGraph['nodes'][number];
const node = (id: string, label: string, o: Partial<Node> = {}): Node => ({ id, kind: 'feature', label, description: null, size: 1, ...o });
const graph = (o: Partial<ProjectGraph> = {}): ProjectGraph => ({
  nodes: [
    node('root', 'demo', { kind: 'root', size: 40 }),
    node('checkout', 'Checkout', { description: 'Pays for the basket', size: 3 }),
    node('mail', 'Mail'),
    node('rules', 'Money rules', { kind: 'skill', description: 'Always cents' }),
  ],
  edges: [
    { id: '1', kind: 'depends', source: 'checkout', target: 'mail', weight: 1 },
    { id: '2', kind: 'guides', source: 'rules', target: 'checkout', weight: 1 },
  ],
  counts: { features: 2, skills: 1, links: 2, files: 40, symbols: 90 },
  ...o,
});
const status = (o: Partial<BrainStatus> = {}): BrainStatus => ({ state: 'ready', sha: 'a'.repeat(40), indexedAt: T0, error: null, problems: [], ...o });
const detail: BrainNodeDetail = { node: graph().nodes[1]!, files: ['src/checkout/total.ts'], related: ['mail', 'rules'], taskIds: ['t2'] };
const done = task({ id: 't2', title: 'Rounding bug', state: 'merged' });

const open = (brain: BrainStatus = status(), answers = {}, { path = '', tasks = [done] } = {}) =>
  openApp(`/projects/p1/brain${path}`, {
    'GET /api/projects/p1/snapshot': snapshot({ brain, tasks }),
    'GET /api/projects/p1/brain': { status: brain, graph: graph() },
    'GET /api/projects/p1/brain/nodes/checkout': detail,
    'GET /api/projects/p1/brain/nodes/rules': { ...detail, node: graph().nodes[3], files: [], taskIds: [] },
    'GET /api/projects/p1/search': { hits: [{ path: 'src/basket/total.ts', matches: [{ text: 'checkoutTotal', line: 12 }] }] },
    ...answers,
  });

const click = async (element: HTMLElement) => {
  fireEvent.click(element);
  await settle();
};
const search = async (text: string) => {
  fireEvent.change(screen.getByLabelText('brain.search.label'), { target: { value: text } });
  await settle(300);
};
const panel = (name: string) => within(screen.getByRole('region', { name }));
const showList = () => click(screen.getByLabelText('brain.view.list'));

// The page loads the map as its own chunk. On a busy PC the first load outlasts settle().
beforeAll(async () => void (await import('../../../components/ProjectGraph')));
beforeEach(() => resetGraphViews());
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Project brain', () => {
  it('should draw the index with its counts, state and controls', async () => {
    await open();

    expect(screen.getByRole('heading', { level: 1, name: 'brain.title' })).toBeTruthy();
    expect(screen.getByRole('application', { name: 'brain.map' })).toBeTruthy();
    expect(currentView().data().nodes).toHaveLength(3);
    expect(screen.getByText('brain.features · brain.skills · brain.links')).toBeTruthy();
    await click(screen.getByRole('button', { name: 'brain.controls.pause' }));
    expect(currentView().setPaused).toHaveBeenLastCalledWith(true);
    await click(screen.getByRole('button', { name: 'brain.controls.labels' }));
    expect(currentView().setLabels).toHaveBeenLastCalledWith(false);
    await click(screen.getByRole('button', { name: 'brain.controls.zoom_in' }));
    expect(currentView().zoomIn).toHaveBeenCalledTimes(1);
    await click(screen.getByRole('button', { name: 'brain.controls.fit' }));
    expect(currentView().fit).toHaveBeenCalledTimes(1);
  });

  it('should show everything about a node chosen on the map', async () => {
    const { router } = await open();

    act(() => currentView().options.onSelect!('checkout'));
    await settle();

    const checkout = panel('Checkout');
    expect(checkout.getByText('brain.kind.feature')).toBeTruthy();
    expect(checkout.getByText('Pays for the basket')).toBeTruthy();
    expect(checkout.getByText('src/checkout/total.ts')).toBeTruthy();
    expect(checkout.getByText('brain.panel.more_files')).toBeTruthy();
    expect(checkout.getByRole('link', { name: 'Mail' })).toBeTruthy();
    expect(checkout.getByRole('link', { name: 'Rounding bug' }).getAttribute('href')).toBe('/projects/p1/brain?node=checkout&task=t2');

    await click(checkout.getByRole('link', { name: 'Money rules' }));
    expect(panel('Money rules').getByText('Always cents')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Money rules' }));

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await settle();
    expect(screen.queryByRole('region', { name: 'Money rules' })).toBeNull();
    expect(router.state.location.search).toBe('');
    expect(document.activeElement).toBe(screen.getByRole('application'));
  });

  it('should open a linked node, and ignore one that is gone', async () => {
    const first = await open(status(), {}, { path: '?node=checkout' });
    expect(currentView().select).toHaveBeenLastCalledWith('checkout');
    first.unmount();

    await open(status(), {}, { path: '?node=nope' });
    expect(currentView().select).toHaveBeenLastCalledWith(null);
  });

  it('should light up what a search finds and list the files below', async () => {
    await open();

    await search('check');
    const results = panel('brain.search.results');
    expect(currentView().setHighlight).toHaveBeenLastCalledWith(['checkout']);
    expect(results.getByRole('link', { name: 'Checkout' })).toBeTruthy();
    expect(results.getByText('src/basket/total.ts')).toBeTruthy();
    expect(results.getByText('checkoutTotal')).toBeTruthy();

    await click(results.getByRole('link', { name: 'Checkout' }));
    await click(screen.getByRole('button', { name: 'brain.panel.to_results' }));
    await click(screen.getByRole('button', { name: 'brain.search.clear' }));
    expect(currentView().setHighlight).toHaveBeenLastCalledWith(null);
    expect(screen.queryByRole('region', { name: 'brain.search.results' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('application'));
  });

  it('should not dim the map when only files match, and say when files can’t be searched', async () => {
    await open(status(), { 'GET /api/projects/p1/search': failWith('internal') });

    await search('zebra');

    expect(currentView().setHighlight).toHaveBeenLastCalledWith(null);
    expect(screen.getByText('brain.search.no_nodes')).toBeTruthy();
    expect(screen.getByText('brain.search.failed')).toBeTruthy();
  });

  it('should send sparks to the nodes that running tasks name, and keep up', async () => {
    const running = task({ title: 'Send mail', state: 'running' });
    const { daemon } = await open(status(), {}, { tasks: [running] });
    expect(currentView().setActive).toHaveBeenLastCalledWith(['mail']);
    expect(screen.getByText('brain.legend_touched')).toBeTruthy();

    act(() => daemon.sendEvents(event(11, 'task.progress', { taskId: 't1', sessionId: 's2', text: 'Now in checkout' } as never)));
    await settle();
    expect(currentView().setActive).toHaveBeenLastCalledWith(['checkout', 'mail']);

    act(() => daemon.sendEvents(event(12, 'task.updated', { task: { ...running, state: 'review' } })));
    await settle();
    expect(currentView().setActive).toHaveBeenLastCalledWith([]);
  });

  it('should offer the same data as a list, and remember the choice', async () => {
    const first = await open();
    await showList();

    expect(screen.queryByRole('application')).toBeNull();
    const list = panel('brain.heading');
    expect(list.getAllByRole('link').map(link => link.textContent)).toEqual(['Checkout', 'Mail', 'Money rules']);
    expect(list.getByRole('link', { name: 'Checkout' }).closest('li')!.textContent).toContain('brain.relation.uses: Mail');

    await click(list.getByRole('link', { name: 'Checkout' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Checkout' }));
    await click(screen.getByRole('button', { name: 'common.close' }));
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Checkout' }));

    await search('money');
    expect(screen.getAllByRole('link', { name: /Checkout|Money/ }).map(link => link.textContent)).toEqual(['Money rules']);

    first.unmount();
    await open();
    expect(screen.queryByRole('application')).toBeNull();
  });

  it('should fall back to the list when the browser can’t draw', async () => {
    resetGraphViews({ renderer: 'none', animating: false });
    await open();

    expect(screen.getByText('brain.no_map')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Checkout' })).toBeTruthy();
    expect(screen.queryByLabelText('brain.view.map')).toBeNull();
  });

  it('should have nothing to pause in a still picture', async () => {
    resetGraphViews({ renderer: 'static', animating: false });
    await open();

    expect(screen.getByText('brain.still')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'brain.controls.pause' })).toBeNull();
    expect(screen.getByRole('button', { name: 'brain.controls.zoom_in' })).toBeTruthy();
  });

  it('should put the panel below the map on a phone', async () => {
    setViewport(375);
    await open(status(), {}, { path: '?node=checkout' });

    const right = () => currentView().setInsets.mock.lastCall![0].right;
    expect(right()).toBeLessThan(100);
    act(() => setViewport(1440));
    await settle();
    expect(right()).toBeGreaterThan(300);
  });
});

describe('index', () => {
  const next = status({ indexedAt: T0 + 1000 });

  it('should follow the first index from waiting to the map', async () => {
    const never = status({ state: 'never', sha: null, indexedAt: null });
    const { daemon } = await open(never, { 'GET /api/projects/p1/brain': { status: never, graph: null }, 'POST /api/projects/p1/brain/index': { ok: true } });
    const step = () => screen.getAllByRole('listitem').find(item => item.getAttribute('aria-current') === 'step')?.textContent;
    expect(screen.getByText('brain.first.title')).toBeTruthy();
    expect(step()).toBe('brain.first.step.never');

    await click(screen.getByRole('button', { name: 'brain.first.start' }));
    expect(daemon.changes()).toMatchObject([{ call: 'POST /api/projects/p1/brain/index' }]);
    act(() => daemon.sendEvents(event(11, 'brain.updated', { projectId: 'p1', status: { ...never, state: 'indexing' } })));
    await settle();
    expect(step()).toBe('brain.first.step.indexing');

    daemon.answers['GET /api/projects/p1/brain'] = { status: next, graph: graph() };
    act(() => daemon.sendEvents(event(12, 'brain.updated', { projectId: 'p1', status: next })));
    await settle();
    expect(screen.queryByText('brain.first.title')).toBeNull();
    expect(screen.getByRole('application')).toBeTruthy();
  });

  it('should index again and add the news to the same map', async () => {
    const { daemon } = await open(status(), { 'POST /api/projects/p1/brain/index': { ok: true } });
    const reindex = () => screen.getByRole<HTMLButtonElement>('button', { name: 'brain.reindex' });

    await click(reindex());
    act(() => daemon.sendEvents(event(11, 'brain.updated', { projectId: 'p1', status: status({ state: 'indexing' }) })));
    await settle();
    expect(reindex().disabled).toBe(true);
    expect(screen.getByRole('application')).toBeTruthy();

    daemon.answers['GET /api/projects/p1/brain'] = { status: next, graph: graph({ nodes: [...graph().nodes, node('new', 'Gift cards')] }) };
    act(() => daemon.sendEvents(event(12, 'brain.updated', { projectId: 'p1', status: next })));
    await settle();
    expect(reindex().disabled).toBe(false);
    expect(graphViews()).toHaveLength(1);
    expect(currentView().data().nodes.at(-1)!.label).toBe('Gift cards');
  });

  it('should not redraw for an index without news', async () => {
    const { daemon } = await open();

    act(() => daemon.sendEvents(event(11, 'brain.updated', { projectId: 'p1', status: next })));
    await settle();

    expect(daemon.calls.filter(({ call }) => call === 'GET /api/projects/p1/brain')).toHaveLength(2);
    expect(currentView().setData).toHaveBeenCalledTimes(1);
  });

  it('should list problems and keep the old map after a failure', async () => {
    await open(status({ state: 'failed', error: 'bad object main', problems: ['"Gift cards" has no files'] }));

    expect(screen.getByText('brain.failed')).toBeTruthy();
    expect(screen.getByText('bad object main')).toBeTruthy();
    expect(screen.getByText('"Gift cards" has no files')).toBeTruthy();
    expect(screen.getByRole('application')).toBeTruthy();
  });

  it('should explain a first index that failed', async () => {
    const failed = status({ state: 'failed', indexedAt: null, sha: null, error: 'bad object main' });
    await open(failed, { 'GET /api/projects/p1/brain': { status: failed, graph: null } });

    expect(screen.getByRole('alert').textContent).toContain('bad object main');
    expect(screen.getByRole('button', { name: 'brain.first.try_again' })).toBeTruthy();
  });

  it('should try again when the map can’t be loaded', async () => {
    const { daemon } = await open(status(), { 'GET /api/projects/p1/brain': failWith('internal') });
    expect(screen.getByText('brain.failed_load')).toBeTruthy();

    daemon.answers['GET /api/projects/p1/brain'] = { status: status(), graph: graph() };
    await click(screen.getByRole('button', { name: 'brain.try_again' }));
    expect(screen.getByRole('application')).toBeTruthy();
  });

  it('should say when there is nothing to draw', async () => {
    await open(status(), { 'GET /api/projects/p1/brain': { status: status(), graph: graph({ nodes: graph().nodes.slice(0, 1), edges: [] }) } });

    expect(screen.getByText('brain.empty')).toBeTruthy();
  });

  it('should say when a project does not exist', async () => {
    await openApp('/projects/gone/brain');

    expect(screen.getByText('brain.not_found')).toBeTruthy();
  });
});
