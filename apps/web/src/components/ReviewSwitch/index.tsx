import { needsOwnerApproval, type ProjectView, type TaskKind, type TaskView } from '@orc/contracts';
import { Row } from 'components/Row';
import { Switch } from 'components/ui/Switch';
import { useEnvironment } from 'hooks/useEnvironment';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { isUnchanged } from 'utils/taskStatus';

type Reviewed = Pick<TaskView, 'kind' | 'state' | 'headSha' | 'flags' | 'lastError'>;

/** What was handed in doesn't merge by itself, whatever the policy says. Before that, nobody can tell. */
const needsReview = (task: Reviewed, freshReview: boolean): boolean =>
  isUnchanged(task) || (task.state === 'review' && (task.lastError !== null || needsOwnerApproval(task.flags, freshReview)));

/**
 * Whether a reviewer reads results before the owner does, with what that costs. Where work merges by
 * itself nobody reviews it, so there it says that instead of promising one. Off always means the owner.
 */
export function ReviewSwitch({ project, task, kind = task?.kind ?? 'change', checked, saved = checked, disabled = false, row, onChange }: ReviewSwitch.Props) {
  const { t } = useTranslation();
  const id = React.useId();
  const hintId = React.useId();
  const { isLocal } = useEnvironment();
  const { mergePolicy, config } = project;
  const isUnreviewed = kind === 'change' && mergePolicy === 'auto' && config.gates.length > 0 && !(task && needsReview(task, project.freshReview));
  // The daemon refuses this from elsewhere: work could then be merged without the owner.
  const isLocked = !checked && !saved && mergePolicy !== 'manual' && isLocal !== true;
  const hint = isLocked ? 'only_pc' : !checked ? 'yours' : isUnreviewed ? 'unreviewed' : 'cost';

  const label = t(isUnreviewed ? 'task.review.without' : 'task.review.manager');
  const control = { label, checked, disabled: disabled || isLocked, onChange };

  if (!row) return <Switch {...control} hint={t(`task.review.${hint}`)} />;
  return (
    <Row label={label} htmlFor={id} hintId={hintId} hint={`${t(`task.review.${hint}`)}. ${row.note}`}>
      <Switch {...control} hideLabel id={id} describedBy={hintId} />
    </Row>
  );
}

export namespace ReviewSwitch {
  export interface Props {
    project: Pick<ProjectView, 'mergePolicy' | 'freshReview' | 'config'>;
    /** The one task that this is about. */
    task?: Reviewed;
    /** Of a task that doesn't exist yet. A report is never merged, so the Manager reads it whatever the policy says. */
    kind?: TaskKind;
    checked: boolean;
    /** What counts without this choice, in a form that isn't sent yet. Going back to it is always allowed. */
    saved?: boolean;
    disabled?: boolean;
    /** Shown as a row of a group, with `note` as a second sentence after what it costs. */
    row?: { note: string };
    onChange: (leadReviews: boolean) => void;
  }
}
