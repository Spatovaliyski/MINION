import { describe, expect, it } from 'vitest';
// The one file both packages share. It is data for tests only, so the packages stay independent.
import { wakeCases } from '../../../core/src/testing/wake-cases.ts';
import { newMessage, seeded } from './fixture.ts';

describe('wakeAt of an inbox agrees with the one in core', () => {
  it.each(wakeCases)('$name', ({ messages, notBefore, wakeAt }) => {
    const store = seeded();
    store.tx(w => {
      w.updateProject('p1', { leadNotBefore: notBefore });
      messages.forEach((message, i) => w.createMessage(newMessage(`m${i}`, message)));
    });
    expect(store.read.inboxes().find(inbox => inbox.recipient === 'lead')?.wakeAt ?? null).toBe(wakeAt);

    // The scheduler has to see the same moment: held back until just before it, free from then on.
    const heldUntil = (now: number) => store.read.schedulerInput(now, { leadSlots: 1, workerSlots: 1, resourceBlock: null }).candidates.map(c => c.notBefore?.at ?? null);
    expect(heldUntil(wakeAt ?? 0)).toEqual(wakeAt === null ? [] : [null]);
    if (wakeAt !== null && wakeAt > 0) expect(heldUntil(wakeAt - 1)).toEqual([wakeAt]);
  });
});
