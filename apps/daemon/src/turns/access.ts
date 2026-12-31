import type { ApprovalMode } from '@orc/contracts';
import type { TurnPlan } from './runner.ts';

/** What a turn that writes may do by itself, and who answers when it wants more. */
export const writeAccess = (mode: ApprovalMode): Pick<TurnPlan, 'access' | 'isAutoReviewed'> =>
  mode === 'full' ? { access: 'full' } : { access: 'write', isAutoReviewed: mode === 'auto' };
