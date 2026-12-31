import type { MergePolicy, ProjectView, TaskView } from '@orc/contracts';
import classnames from 'classnames';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LeadNaming } from 'utils/roleChats';
import { isYoursToReview } from 'utils/taskStatus';
import cssClasses from './PolicyLine.scss';

/** `yours`: the owner reviews, but may have chosen otherwise for some tasks. */
const TONES: Record<MergePolicy | 'yours', 'calm' | 'careful' | 'open'> = { manual: 'calm', yours: 'calm', lead: 'careful', auto: 'open' };

/** Always on screen: who merges. Whether agents ask first is in the message box, `ApprovalMenu`. */
export function PolicyLine({ project, task, naming, isDirect = false }: PolicyLine.Props) {
  const { t } = useTranslation();
  const { config } = project;
  const isYours = task ? isYoursToReview(task) : !project.leadReviews;
  const mergePolicy = !isYours || project.mergePolicy === 'manual' ? project.mergePolicy : task ? 'manual' : 'yours';
  // Without checks there is nothing to rely on, so the daemon asks the owner whatever the policy says.
  const hasGates = config.gates.length > 0;
  const tone = hasGates && !isDirect ? TONES[mergePolicy] : 'calm';
  const Icon = tone === 'calm' ? ShieldCheck : ShieldAlert;

  return (
    <p className={classnames(cssClasses.line, cssClasses[tone])}>
      <Icon size={14} strokeWidth={1.75} aria-hidden />
      <span>
        {t(isDirect ? 'composer.policy.direct' : hasGates || mergePolicy === 'manual' ? `composer.policy.${mergePolicy}` : 'composer.policy.no_gates', naming)}
        {'.'}
      </span>
    </p>
  );
}

export namespace PolicyLine {
  export interface Props {
    project: Pick<ProjectView, 'mergePolicy' | 'config' | 'leadReviews'>;
    /** The task of this conversation, which can differ from the project. */
    task: Pick<TaskView, 'reportsToOwner' | 'leadReviews'> | undefined;
    /** What the Manager is called. */
    naming: LeadNaming;
    /** The agent works in the project's folder, so nothing is merged. */
    isDirect?: boolean;
  }
}
