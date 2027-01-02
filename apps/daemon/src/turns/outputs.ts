import { MAX_TOOL_OUTPUT_CHARS, OrcError, type Id, type Writer } from '@orc/contracts';
import type { Core } from '../core.ts';
import type { Handlers } from '../http/routes.ts';
import { createStreamRedactor, redact, type StreamRedactor } from '../redact.ts';

interface Live {
  redactor: StreamRedactor;
  text: string;
  isCut: boolean;
}

/** What the steps of one turn print. */
export interface TurnOutputs {
  /** True for the first piece that can be shown. */
  heard(callId: string, piece: string): boolean;
  /** In the transaction that stores the end of the step. `whole`: all of it, from a provider that says it only then. */
  ended(w: Writer, callId: string, whole: string | undefined): boolean;
  close(): void;
}

export interface Outputs {
  open(turnId: Id): TurnOutputs;
  handlers: Pick<Handlers, 'toolOutput'>;
}

const keepEnd = (text: string, isCut: boolean): { text: string; isCut: boolean } =>
  text.length <= MAX_TOOL_OUTPUT_CHARS ? { text, isCut } : { text: text.slice(-MAX_TOOL_OUTPUT_CHARS), isCut: true };

/** Keeps the end of what commands print, for the owner. Without secrets, and of a running one only in memory. */
export const createOutputs = ({ store, clock }: Pick<Core, 'store' | 'clock'>): Outputs => {
  const turns = new Map<Id, Map<string, Live>>();

  return {
    open: turnId => {
      const live = new Map<string, Live>();
      turns.set(turnId, live);
      return {
        heard: (callId, piece) => {
          let step = live.get(callId);
          if (!step) live.set(callId, (step = { redactor: createStreamRedactor(), text: '', isCut: false }));
          const before = step.text;
          Object.assign(step, keepEnd(before + step.redactor.push(piece), step.isCut));
          return before.trim() === '' && step.text.trim() !== '';
        },
        ended: (w, callId, whole) => {
          const step = live.get(callId);
          live.delete(callId);
          const { text, isCut } = whole !== undefined ? keepEnd(redact(whole), false) : step ? keepEnd(step.text + step.redactor.end(), step.isCut) : { text: '', isCut: false };
          if (text.trim() === '') return false;
          w.saveToolOutput({ turnId, callId, text, isCut, at: clock() });
          return true;
        },
        close: () => void turns.delete(turnId),
      };
    },
    handlers: {
      toolOutput: ({ params: { id, callId } }) => {
        const step = turns.get(id)?.get(callId);
        if (step) return { text: step.text, isCut: step.isCut, isLive: true };
        const kept = store.read.toolOutput(id, callId);
        if (!kept) throw new OrcError('expired', 'This output is no longer kept');
        return { ...kept, isLive: false };
      },
    },
  };
};
