import { MESSAGE_BATCH_MS, REQUEST_BATCH_MS, REQUEST_KEY, type MessageRecord, type Ms } from '@orc/contracts';

/**
 * `wakeAt` exists twice: here for one list of messages, and in packages/db as part of a query
 * over all inboxes, because neither package may import the other. Both are tested with this
 * table, so that they can't drift apart. A new rule for waking needs a case here.
 */
export interface WakeCase {
  name: string;
  messages: (Pick<MessageRecord, 'sender' | 'wakes' | 'createdAt'> & Partial<Pick<MessageRecord, 'idempotencyKey'>>)[];
  notBefore: Ms | null;
  wakeAt: Ms | null;
}

const from = (sender: MessageRecord['sender'], createdAt: Ms, wakes = true) => ({ sender, createdAt, wakes });

const request = (id: string, createdAt: Ms) => ({ ...from('system', createdAt), idempotencyKey: `${REQUEST_KEY}${id}` });

export const wakeCases: WakeCase[] = [
  { name: 'nothing', messages: [], notBefore: null, wakeAt: null },
  { name: 'nothing, although a back-off is set', messages: [], notBefore: 50_000, wakeAt: null },
  { name: 'only messages that wake nobody', messages: [from('owner', 5, false), from('system', 5, false)], notBefore: null, wakeAt: null },
  { name: 'a back-off wakes nobody by itself', messages: [from('system', 5, false)], notBefore: 50_000, wakeAt: null },
  { name: 'collects messages from agents', messages: [from('task:t1', 1000), from('system', 9000)], notBefore: null, wakeAt: 1000 + MESSAGE_BATCH_MS },
  { name: 'an owner message at once', messages: [from('system', 1000), from('owner', 3000)], notBefore: null, wakeAt: 3000 },
  { name: 'an owner message does not delay the others', messages: [from('system', 1000), from('owner', 60_000)], notBefore: null, wakeAt: 1000 + MESSAGE_BATCH_MS },
  { name: 'an owner message at the end of the batch', messages: [from('system', 1000), from('owner', 1000 + MESSAGE_BATCH_MS)], notBefore: null, wakeAt: 1000 + MESSAGE_BATCH_MS },
  { name: 'the oldest of several owner messages', messages: [from('owner', 7000), from('owner', 3000)], notBefore: null, wakeAt: 3000 },
  { name: 'an owner message that wakes nobody does not end the batch', messages: [from('owner', 1000, false), from('system', 2000)], notBefore: null, wakeAt: 2000 + MESSAGE_BATCH_MS },
  { name: 'an older quiet message does not start the batch', messages: [from('system', 0, false), from('lead', 8000)], notBefore: null, wakeAt: 8000 + MESSAGE_BATCH_MS },
  { name: 'a message from the very first moment', messages: [from('owner', 0)], notBefore: null, wakeAt: 0 },
  { name: 'back-off holds back the owner too', messages: [from('owner', 3000)], notBefore: 50_000, wakeAt: 50_000 },
  { name: 'back-off and batch do not add up', messages: [from('system', 3000)], notBefore: 9000, wakeAt: 3000 + MESSAGE_BATCH_MS },
  { name: 'a request of a worker before other news', messages: [from('system', 1000), request('a', 1500), request('b', 3000)], notBefore: null, wakeAt: 1500 + REQUEST_BATCH_MS },
  { name: 'a request does not delay the others', messages: [from('system', 1000), request('a', 60_000)], notBefore: null, wakeAt: 1000 + MESSAGE_BATCH_MS },
  { name: 'back-off holds back a request too', messages: [request('a', 3000)], notBefore: 50_000, wakeAt: 50_000 },
  { name: 'a back-off that is over changes nothing', messages: [from('owner', 3000)], notBefore: 2000, wakeAt: 3000 },
];
