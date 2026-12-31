import { TITLE_AREA_MARK } from '@orc/contracts';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { keepsRoom, titleBarOf } from './titleBar.ts';

const ORIGIN = 'https://pc.local:4337';
const page = (html: string) => vi.fn(async () => ({ text: async () => html }));

describe('titleBarOf', () => {
  it('draws the window controls over the page on Windows and Linux', () => {
    expect(titleBarOf(false, false)).toMatchObject({ titleBarStyle: 'hidden', titleBarOverlay: { symbolColor: '#55555f' } });
    expect(titleBarOf(false, true)).toMatchObject({ titleBarOverlay: { symbolColor: '#a6a6b0' } });
  });

  it('makes the window controls as tall as the title row of the page', () => {
    const styles = readFileSync(new URL('../../web/src/styles/variables.scss', import.meta.url), 'utf8');

    expect(titleBarOf(false, false).titleBarOverlay).toMatchObject({ height: Number(/^\$header-height: (\d+)px;/m.exec(styles)?.[1]) });
  });

  it('leaves a Mac its own buttons', () => {
    expect(titleBarOf(true, false)).toMatchObject({ titleBarStyle: 'hidden', titleBarOverlay: true, trafficLightPosition: expect.anything() });
  });
});

describe('keepsRoom', () => {
  it('finds the mark in the page of this build', async () => {
    const html = readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8');
    const fetchPage = page(html);

    expect(await keepsRoom(fetchPage, ORIGIN)).toBe(true);
    expect(fetchPage).toHaveBeenCalledWith(`${ORIGIN}/`, expect.anything());
    expect(html).toContain(TITLE_AREA_MARK);
  });

  it('gives an older page a window with a title bar', async () => {
    expect(await keepsRoom(page('<!doctype html><title>MINION</title>'), ORIGIN)).toBe(false);
  });

  it('does the same when the page cannot be read', async () => {
    expect(await keepsRoom(vi.fn().mockRejectedValue(new Error('offline')), ORIGIN)).toBe(false);
  });
});
