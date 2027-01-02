import { describe, expect, it } from 'vitest';
import type { FromDaemon, ToDaemon, VideoLook, VideoSeen } from '@orc/contracts';
import { watchThrough } from './watching.ts';

const wanted: VideoLook = { file: 'a', type: 'video/mp4', fromMs: 0, toMs: 1000, moments: 9 };
const seen: VideoSeen = { sheets: [], isLabelled: true, everyMs: 33, untilMs: 1000 };

describe('watchThrough', () => {
  it('gives each answer to the one that asked, and does not wait for ever', async () => {
    const sent: Extract<FromDaemon, { type: 'watch' }>[] = [];
    let answer: (message: ToDaemon) => void = () => {};
    const watching = watchThrough({ send: message => void sent.push(message), onMessage: listener => (answer = listener) }, 100);
    const first = watching.watch(wanted);
    const second = watching.watch({ ...wanted, moments: 3 });
    const third = watching.watch(wanted);
    answer({ type: 'watched', id: sent[1]!.id, seen });
    answer({ type: 'watched', id: 99, seen });
    answer({ type: 'watched', id: sent[0]!.id, seen: { problem: 'Broken' } });

    await expect(first).rejects.toThrow('Broken');
    expect(await second).toEqual(seen);
    expect(sent[1]!.wanted.moments).toBe(3);
    await expect(third).rejects.toThrow('too long');
  });
});
