import { autonomyOf, type MergePolicy, type ProjectView, type TaskView } from '@orc/contracts';
import classnames from 'classnames';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LeadNaming } from 'utils/roleChats';
import { isYoursToReview } from 'utils/taskStatus';
import cssClasses from './PolicyLine.scss';

/** `yours`: the owner reviews, but may have chosen otherwise for some tasks. */
const TONES: Record<MergePolicy | 'yours', 'calm' | 'careful' | 'open'> = { manual: 'calm', yours: 'calm', lead: 'careful', auto: 'open' };

/** Always on screen: who merges, and what still comes to the owner when little does. The choice itself is in the message box, `AutonomyMenu`. */
export function PolicyLine({ project, task, naming, isDirect = false }: PolicyLine.Props) {
  const { t } = useTranslation();
  const { config } = project;
  const isYours = task ? isYoursToReview(task) : !project.leadReviews;
  const mergePolicy = !isYours || project.mergePolicy === 'manual' ? project.mergePolicy : task ? 'manual' : 'yours';
  // Without checks there is nothing to rely on, so the daemon asks the owner whatever the policy says.
  const hasGates = config.gates.length > 0;
  const tone = hasGates && !isDirect ? TONES[mergePolicy] : 'calm';
  const level = isYours || !hasGates ? null : autonomyOf(project);
  const text = isDirect ? 'direct' : level === 'lead' ? 'decides' : level === 'own' ? 'own' : hasGates || mergePolicy === 'manual' ? mergePolicy : 'no_gates';
  const Icon = tone === 'calm' ? ShieldCheck : ShieldAlert;

  return (
    <p className={classnames(cssClasses.line, cssClasses[tone])} title={t(`composer.policy.${text}`, naming)}>
      <Icon size={14} strokeWidth={1.75} aria-hidden />
      <span>
        {t(`composer.policy.${text}`, naming)}
        {'.'}
      </span>
    </p>
  );
}

export namespace PolicyLine {
  export interface Props {
    project: Pick<ProjectView, 'mode' | 'mergePolicy' | 'approvalMode' | 'freshReview' | 'config' | 'leadReviews'>;
    /** The task of this conversation, which can differ from the project. */
    task: Pick<TaskView, 'reportsToOwner' | 'leadReviews'> | undefined;
    /** What the Manager is called. */
    naming: LeadNaming;
    /** The agent works in the project's folder, so nothing is merged. */
    isDirect?: boolean;
  }
}
