import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const SCRIPT = readFileSync(path.join(import.meta.dirname, 'preview', 'preview.js'), 'utf8');

/** As much of an element as the bar's script touches. */
const element = () => {
  const listeners = new Map<string, (event: object) => unknown>();
  return {
    value: '',
    disabled: false,
    hidden: false,
    classList: { toggle: () => {} },
    addEventListener: (type: string, listener: (event: object) => unknown) => listeners.set(type, listener),
    fire: (type: string, event: object = {}) => listeners.get(type)?.({ preventDefault: () => {}, ...event }),
    focus: () => {},
    getContext: () => ({ drawImage: () => {}, beginPath: () => {}, arc: () => {}, stroke: () => {} }),
    toDataURL: () => 'data:image/png;base64,AAAA',
  };
};

/** The bar with a captured picture in front of the owner. */
const marking = async () => {
  const elements = new Map<string, ReturnType<typeof element>>();
  const byId = (id: string) => elements.get(id) ?? elements.set(id, element()).get(id)!;
  const preview = {
    state: async () => null,
    onChange: () => {},
    capture: async () => 'data:image/png;base64,AAAA',
    add: vi.fn(async (_mark: { x: number; y: number }) => null),
    cancel: async () => {},
  };
  class Picture {
    naturalWidth = 800;
    naturalHeight = 600;
    onload = () => {};
    set src(_url: string) {
      this.onload();
    }
  }
  // As preview.html starts it.
  byId('add').disabled = true;
  runInNewContext(SCRIPT, { preview, document: { getElementById: byId }, window: element(), Image: Picture });
  await byId('mark').fire('click');
  const press = (key: string, shiftKey = false) => byId('shot').fire('keydown', { key, shiftKey });
  const add = async () => {
    await byId('note').fire('submit');
    return preview.add.mock.calls.at(-1)?.[0];
  };
  return { addButton: byId('add'), press, add };
};

describe('placing the spot without a mouse', () => {
  it('should put the ring in the middle first, then move it with the arrows', async () => {
    const bar = await marking();
    bar.press('Tab');
    expect(bar.addButton.disabled).toBe(true);

    bar.press('Enter');
    expect(bar.addButton.disabled).toBe(false);
    bar.press('ArrowRight', true);
    bar.press('ArrowUp');

    const mark = await bar.add();
    expect(mark?.x).toBeCloseTo(0.6);
    expect(mark?.y).toBeCloseTo(0.49);
  });

  it('should keep the ring on the picture', async () => {
    const bar = await marking();
    bar.press('ArrowLeft');
    for (let i = 0; i < 8; i++) bar.press('ArrowLeft', true);

    expect((await bar.add())?.x).toBe(0);
  });
});
