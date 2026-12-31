import { MESSAGE_BATCH_MS, type MessageRecord, type Ms } from '@orc/contracts';

/**
 * `wakeAt` exists twice: here for one list of messages, and in packages/db as part of a query
 * over all inboxes, because neither package may import the other. Both are tested with this
 * table, so that they can't drift apart. A new rule for waking needs a case here.
 */
export interface WakeCase {
  name: string;
  messages: Pick<MessageRecord, 'sender' | 'wakes' | 'createdAt'>[];
  notBefore: Ms | null;
  wakeAt: Ms | null;
}

const from = (sender: MessageRecord['sender'], createdAt: Ms, wakes = true) => ({ sender, createdAt, wakes });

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
  { name: 'a back-off that is over changes nothing', messages: [from('owner', 3000)], notBefore: 2000, wakeAt: 3000 },
];
