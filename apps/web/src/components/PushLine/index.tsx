import type { ProjectView, PushView } from '@orc/contracts';
import classnames from 'classnames';
import { PushDialog } from 'components/PushDialog';
import { Button } from 'components/ui/Button';
import { Spinner } from 'components/ui/Spinner';
import { CircleX, CloudUpload } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from './PushLine.scss';

/**
 * What is merged but not on the remote yet, with the way to push it, or why it isn't there. Nothing while all
 * of it is online, or while nothing was merged and there is no remote.
 */
export function PushLine({ project, push, busy, onPush }: PushLine.Props) {
  const { t } = useTranslation();
  const [shown, setShown] = React.useState<PushView | null>(null);
  if (push === null) return null;
  const { remote, problem, list, state, failure } = push;
  if (remote === null) {
    if (problem === null || project.progress.merged === 0) return null;
    return <p className={cssClasses.line}>{t(`push.problem.${problem}`, { branch: project.baseBranch })}</p>;
  }
  const { name } = remote;
  const isPushing = state === 'pushing';
  const isFailed = state === 'failed';
  if (list.count === 0 && !isPushing) return null;

  return (
    <div className={classnames(cssClasses.line, isFailed && cssClasses.failed)}>
      {isPushing ? <Spinner size="sm" /> : React.createElement(isFailed ? CircleX : CloudUpload, { size: 16, strokeWidth: 1.75, 'aria-hidden': true })}
      <div className={cssClasses.words} role="status">
        <p>{isPushing ? t('push.pushing', { name }) : t('push.waits', { count: list.count, name })}</p>
        {failure && (
          <>
            <p>
              {t(`push.problem.${failure.problem}`, { name, branch: project.baseBranch })}
              {state === 'retrying' && ` ${t('push.retrying')}`}
            </p>
            {/* What the remote said, so plain text and never markup. */}
            {failure.detail && <p className={cssClasses.detail}>{failure.detail}</p>}
          </>
        )}
      </div>
      {!isPushing && (
        <Button size="sm" loading={busy} onClick={() => setShown(push)}>
          {t(failure ? 'push.try_again' : 'push.open')}
        </Button>
      )}
      <PushDialog
        push={shown}
        busy={busy}
        onConfirm={async view => {
          await onPush(view);
          setShown(null);
        }}
        onClose={() => setShown(null)}
      />
    </div>
  );
}

export namespace PushLine {
  export interface Props {
    project: Pick<ProjectView, 'baseBranch' | 'progress'>;
    /** From `usePush`, as the next two. */
    push: PushView | null;
    busy: boolean;
    onPush: (shown: PushView) => Promise<boolean>;
  }
}
