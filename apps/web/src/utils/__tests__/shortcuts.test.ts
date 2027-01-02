import { approval, note, project, question } from '../../testing/fixtures';
import type { Attention } from '../attention';
import { isCommandEnter, nextNeed, placeOf, shortcutOf } from '../shortcuts';

const press = (key: string, init: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { key, cancelable: true, ...init });

const items: Attention[] = [
  { key: 'question:q1', projectId: 'p1', kind: 'question', question: question() },
  { key: 'approval:ap1', projectId: 'p1', kind: 'approval', approval: approval() },
];

describe('shortcutOf', () => {
  it('should open the search with Ctrl+K, and with Cmd+K on a Mac', () => {
    expect(shortcutOf(press('k', { ctrlKey: true }), false)).toBe('search');
    expect(shortcutOf(press('k', { metaKey: true }), true)).toBe('search');
    expect(shortcutOf(press('k', { ctrlKey: true }), true)).toBeNull();
    expect(shortcutOf(press('k', { metaKey: true }), false)).toBeNull();
  });

  it('should know the keys for files, each with its own modifiers', () => {
    expect(shortcutOf(press('p', { ctrlKey: true }), false)).toBe('file');
    expect(shortcutOf(press('з', { code: 'KeyP', metaKey: true }), true)).toBe('file');
    expect(shortcutOf(press('F', { ctrlKey: true, shiftKey: true }), false)).toBe('find');
    expect(shortcutOf(press('p', { ctrlKey: true }), true)).toBeNull();
    expect(shortcutOf(press('P', { ctrlKey: true, shiftKey: true }), false)).toBeNull();
    expect(shortcutOf(press('f', { ctrlKey: true }), false)).toBeNull();
  });

  it('should leave keys with a modifier to the browser and the system', () => {
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      expect(shortcutOf(press('n', init), false)).toBeNull();
      expect(shortcutOf(press('?', init), false)).toBeNull();
    }
    expect(shortcutOf(press('k', { ctrlKey: true, altKey: true }), false)).toBeNull();
  });

  it('should know the keys on a Cyrillic layout, and ignore a held one', () => {
    expect(shortcutOf(press('н', { code: 'KeyN' }), false)).toBe('next');
    expect(shortcutOf(press('n', { repeat: true }), false)).toBeNull();
    expect(shortcutOf(press('k', { ctrlKey: true, repeat: true }), false)).toBe('search');
    expect(shortcutOf(press('?', { shiftKey: true }), false)).toBe('help');
  });
});

describe('isCommandEnter', () => {
  it('should be Ctrl+Enter, and Cmd+Enter on a Mac, and nothing more or less', () => {
    expect(isCommandEnter(press('Enter', { ctrlKey: true }), false)).toBe(true);
    expect(isCommandEnter(press('Enter', { metaKey: true }), true)).toBe(true);
    for (const init of [{}, { metaKey: true }, { shiftKey: true, ctrlKey: true }, { altKey: true, ctrlKey: true }, { ctrlKey: true, isComposing: true }]) {
      expect(isCommandEnter(press('Enter', init), false)).toBe(false);
    }
  });
});

describe('nextNeed', () => {
  it('should go round the list', () => {
    const first = nextNeed(items, null)!;
    const second = nextNeed(items, first)!;

    expect([first.key, second.key, nextNeed(items, second)!.key]).toEqual(['question:q1', 'approval:ap1', 'question:q1']);
    expect(nextNeed([], first)).toBeNull();
  });

  it('should go on with what took the place of a finished one', () => {
    expect(nextNeed(items.slice(1), { key: 'question:q1', index: 0 })!.key).toBe('approval:ap1');
  });
});

describe('placeOf', () => {
  it('should point out the card in the "Needs you" panel', () => {
    expect(placeOf(items[1]!)).toBe('/projects/p1?needs=approval%3Aap1');
  });

  it('should open the panel also where the entry is about a page that may be on screen', () => {
    const paused: Attention = { key: 'lead:p1', projectId: 'p1', kind: 'lead', project: project(), reason: 'stopped' };
    const proposal: Attention = { key: 'note:n1', projectId: 'p1', kind: 'note', note: note({ projectId: null }) };

    expect(placeOf(paused)).toBe('/projects/p1/roles/lead?needs=lead%3Ap1');
    expect(placeOf(proposal)).toBe('/settings/notes?needs=note%3An1');
    expect(placeOf({ ...proposal, note: note({ projectId: 'p1' }) })).toBe('/projects/p1/memory?needs=note%3An1');
  });
});
