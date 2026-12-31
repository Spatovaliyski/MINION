import type { BrainStatus } from '@orc/contracts';
import type { StatusDot } from 'components/ui/StatusDot';
import { formatDateTime } from './dateFormat';

const TONES: Record<BrainStatus['state'], StatusDot.Tone> = { never: 'off', indexing: 'busy', ready: 'ok', failed: 'danger' };
const TEXT: Record<BrainStatus['state'], string> = {
  never: 'brain.first.step.never',
  indexing: 'brain.indexing',
  ready: 'brain.indexed',
  failed: 'brain.index_failed',
};

/** How the project's index stands: the colour of its dot, and the key and values of its text. */
export const describeBrainStatus = ({ state, indexedAt }: BrainStatus): { tone: StatusDot.Tone; text: [key: string, values: { time: string }] } => ({
  tone: TONES[state],
  text: [TEXT[state], { time: indexedAt === null ? '' : formatDateTime(indexedAt) }],
});
