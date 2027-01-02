// Pure: no I/O, no clock and no random numbers. Every time and every random value is passed in.
export { createRowCheck, type CheckedRows, type RowCheck, type RowCheckOptions } from './arriving.ts';
export { createCommandCheck, createHarmlessCheck, type Surroundings } from './danger/index.ts';
export { clockTime } from './format.ts';
export { renderHandoff, systemHandoff } from './handoff.ts';
export { buildInstructions, type Relations, type RepoRules } from './instructions.ts';
export { machineLimits } from './machine.ts';
export { canMerge, gateEvidence, gatesOf, mergeApprover, type GateEvidence, type MergeBlocker } from './merge.ts';
export {
  buildPrompt,
  gatesFailedMessage,
  mergeConflictMessage,
  nudgeMessage,
  taskChangedMessage,
  type PromptInput,
  type Recovery,
} from './prompt.ts';
export { takePictures, type PictureCounts, type ShownVideo, type TurnPictures, type VideoFacts } from './pictures.ts';
export { createRanges, tasksOfCommits, type CommitRange, type GraphCommit } from './push.ts';
export { clip, oneLine, quote, quoteList } from './quote.ts';
export { rememberable } from './remember.ts';
export { schedule } from './schedule.ts';
export { stackOn, stackPart, wholeStack, type Stacked } from './stack.ts';
export { startFailure } from './start-failure.ts';
export {
  leadPauseReason,
  limitBackoff,
  overloadBackoff,
  OVERLOAD_RETRY_FIRST_MS,
  OVERLOAD_RETRY_MAX_MS,
  wakeAt,
} from './timing.ts';
export { transition, turnEndEvent } from './transition.ts';
