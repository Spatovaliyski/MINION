import type { Id, PushView, Sha, TaskAction, TaskKind, TaskView } from '@orc/contracts';
import { PushCommits } from 'components/PushCommits';
import { Button } from 'components/ui/Button';
import { IconButton } from 'components/ui/IconButton';
import { TextArea } from 'components/ui/TextArea';
import { useTaskActions } from 'hooks/useTaskActions';
import { useToast } from 'hooks/useToast';
import { X } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { feedbackMessage, placeKey, type CommentPlace, type LineComment } from 'utils/lineComments';
import { choiceOf } from 'utils/push';
import { shortSha } from 'utils/shortSha';
import type { Action } from './actions';
import cssClasses from './ActionBar.scss';

// The limit of the messages of the taskAction route.
const MESSAGE_MAX = 20_000;

/** Which question the bar asks before it does something. */
type Step = 'approve' | 'approve_push' | 'changes' | 'retry' | 'cancel' | 'discard' | 'take_back';

/** Only changes leave a branch behind. */
const CANCEL_QUESTIONS: Record<TaskKind, string> = { change: 'taskPanel.action.cancel_question', report: 'taskPanel.action.cancel_report_question' };

/** What goes along with the message, also from files and commits that aren't on screen. */
function Comments({ comments, shownSha, onRemove }: { comments: readonly LineComment[]; shownSha: Sha | null; onRemove: (place: CommentPlace) => void }) {
  const { t } = useTranslation();
  return (
    <ul className={cssClasses.comments} aria-label={t('taskPanel.comments.list')}>
      {comments.map(comment => (
        <li key={placeKey(comment)}>
          <div>
            <p className={cssClasses.place}>
              {t(comment.side === 'old' ? 'taskPanel.comments.place_removed' : 'taskPanel.comments.place', { name: comment.path, line: comment.line })}
              {comment.sha !== shownSha && ` (${t('taskPanel.comments.earlier')})`}
            </p>
            <p className={cssClasses.words}>{comment.text}</p>
          </div>
          <IconButton label={t('taskPanel.comments.remove')} icon={<X size={16} strokeWidth={1.75} />} onClick={() => onRemove(comment)} />
        </li>
      ))}
    </ul>
  );
}

/**
 * The owner's decisions about a task. What can't be undone, and what needs words, asks first in
 * the same place, so that a second dialog never covers the changes it is about.
 */
export function ActionBar({ task, actions, push, shownSha, isOutdated, reportId, dependents, comments, onRemoveComment, onCommentsDone, onStale }: ActionBar.Props) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { busy, act, setBacklog } = useTaskActions();
  const [step, setStep] = React.useState<Step | null>(null);
  const [text, setText] = React.useState('');
  // What the question about a push shows. It must not change while it is read.
  const [shownPush, setShownPush] = React.useState(push);
  const bar = React.useRef<HTMLDivElement>(null);
  // The question is about the comments. Without them it must not come back with the next one.
  if (step === 'approve' && comments.length === 0) setStep(null);
  // The state can change while a question is open, and then it no longer applies.
  const asked = step !== null && actions.includes(step === 'approve_push' ? 'approve' : step) ? step : null;

  const wasAsking = React.useRef(false);
  React.useEffect(() => {
    // The button that had the focus went away with the question.
    if (wasAsking.current && asked === null) bar.current?.querySelector('button')?.focus();
    wasAsking.current = asked !== null;
  }, [asked]);

  // Every decision about a report is about the one on screen, also one in words.
  const isOldReport = reportId !== null && isOutdated;

  const send = async (action: TaskAction, done: string, values: Record<string, unknown> = {}) => {
    const outcome = await act(task.id, action);
    if (outcome === 'stale') {
      onStale();
      setStep(null);
    }
    // The general words for a conflict wouldn't say what to do about the folder.
    if (outcome === 'changed') addToast({ kind: 'error', message: t('taskPanel.action.close_refused') });
    if (outcome !== 'done') return;
    if (action.action !== 'cancel') onCommentsDone();
    addToast({ kind: 'success', message: t(done, values) });
    setStep(null);
    setText('');
  };
  const back = (label: string, autoFocus = false) => (
    <Button disabled={busy} autoFocus={autoFocus} onClick={() => setStep(null)}>
      {t(label)}
    </Button>
  );

  if (asked === 'changes' || asked === 'retry') {
    const message = feedbackMessage(text, comments);
    const isTooLong = message.length > MESSAGE_MAX;
    const isRetry = asked === 'retry';
    return (
      <form
        className={cssClasses.ask}
        onSubmit={event => {
          event.preventDefault();
          if (isTooLong) return;
          if (isRetry) void send({ action: 'resolve', message: message || undefined }, 'taskPanel.action.retry_sent');
          else if (message !== '' && !isOldReport) void send({ action: 'request_changes', message, reportId: reportId ?? undefined }, 'taskPanel.action.changes_sent');
        }}
      >
        {comments.length > 0 && <Comments comments={comments} shownSha={shownSha} onRemove={onRemoveComment} />}
        <TextArea
          label={t(isRetry ? 'taskPanel.action.retry_label' : comments.length > 0 ? 'taskPanel.action.changes_label_comments' : 'taskPanel.action.changes_label')}
          rows={3}
          maxLength={MESSAGE_MAX}
          error={isTooLong ? t('taskPanel.action.too_long') : undefined}
          autoFocus
          value={text}
          onChange={event => setText(event.target.value)}
        />
        <div className={cssClasses.buttons}>
          {back('taskPanel.action.back')}
          <Button type="submit" kind="primary" loading={busy} disabled={isTooLong || (!isRetry && (message === '' || isOldReport))}>
            {t(isRetry ? 'taskPanel.action.retry' : 'taskPanel.action.changes_send')}
          </Button>
        </div>
      </form>
    );
  }

  const approve = () => void send({ action: 'approve_merge', headSha: shownSha! }, 'taskPanel.action.approved');
  const approveAndPush = (view: PushView) =>
    void send({ action: 'approve_merge', headSha: shownSha!, push: choiceOf(view) ?? undefined }, 'push.approved', { name: view.remote?.name });
  // Approving is about what is on screen, never about something that arrived since.
  const cantApprove = shownSha === null || isOutdated;

  if (asked === 'approve_push' && shownPush?.remote) {
    const { list, remote } = shownPush;
    return (
      <div className={cssClasses.ask} role="group" aria-label={t('push.title', { name: remote.name })}>
        {comments.length > 0 && <p>{t('taskPanel.action.approve_question', { count: comments.length })}</p>}
        {list.count > 0 && <PushCommits list={list} remote={remote} intro={t('push.approve_note', { count: list.count, name: remote.name })} />}
        <div className={cssClasses.buttons}>
          {back('taskPanel.action.back', true)}
          <Button kind="decision" loading={busy} disabled={cantApprove} onClick={() => approveAndPush(shownPush)}>
            {t('push.approve')}
          </Button>
        </div>
      </div>
    );
  }

  if (asked === 'approve') {
    const question = t('taskPanel.action.approve_question', { count: comments.length });
    return (
      <div className={cssClasses.ask} role="group" aria-label={question}>
        <p>{question}</p>
        <div className={cssClasses.buttons}>
          {back('taskPanel.action.back', true)}
          <Button kind="decision" loading={busy} disabled={cantApprove} onClick={approve}>
            {t('taskPanel.action.approve')}
          </Button>
        </div>
      </div>
    );
  }

  if (asked === 'take_back') {
    const question = t(`taskPanel.action.take_back_question${dependents.length > 0 ? '_dependents' : ''}`, { titles: dependents.join(', ') });
    return (
      <div className={cssClasses.ask} role="group" aria-label={question}>
        <p>{question}</p>
        <div className={cssClasses.buttons}>
          {back('taskPanel.action.back', true)}
          <Button kind="decision" loading={busy} onClick={() => void send({ action: 'take_back' }, 'taskPanel.action.take_back_sent')}>
            {t('taskPanel.action.take_back')}
          </Button>
        </div>
      </div>
    );
  }

  if (asked === 'cancel' || asked === 'discard') {
    const isCancel = asked === 'cancel';
    const question = isCancel
      ? t(`${CANCEL_QUESTIONS[task.kind]}${dependents.length > 0 ? '_dependents' : ''}`, { titles: dependents.join(', ') })
      : t('taskPanel.action.discard_question', { branch: task.branch });
    return (
      <div className={cssClasses.ask} role="group" aria-label={question}>
        <p>{question}</p>
        <div className={cssClasses.buttons}>
          {back(isCancel ? 'taskPanel.action.cancel_keep' : 'taskPanel.action.discard_keep', true)}
          <Button
            kind="danger"
            loading={busy}
            onClick={() =>
              void (isCancel
                ? send({ action: 'cancel' }, 'taskPanel.action.cancelled')
                : send({ action: 'discard_worktree' }, 'taskPanel.action.discarded'))
            }
          >
            {t(isCancel ? 'taskPanel.action.cancel' : 'taskPanel.action.discard')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div ref={bar} className={cssClasses.bar} role="group" aria-label={t('taskPanel.action.label')}>
      {actions.includes('approve') && shownSha !== null && <span className={cssClasses.commit}>{t('taskPanel.commit', { sha: shortSha(shownSha) })}</span>}
      {actions.map(action => {
        switch (action) {
          case 'approve':
            return (
              <React.Fragment key={action}>
                {push && (
                  <Button
                    disabled={busy || cantApprove}
                    onClick={() => {
                      if (comments.length === 0 && push.list.count === 0) return approveAndPush(push);
                      setShownPush(push);
                      setStep('approve_push');
                    }}
                  >
                    {t('push.approve')}
                  </Button>
                )}
                <Button kind="decision" loading={busy} disabled={cantApprove} onClick={comments.length > 0 ? () => setStep('approve') : approve}>
                  {t('taskPanel.action.approve')}
                </Button>
              </React.Fragment>
            );
          case 'close':
            return (
              <Button key={action} kind="primary" loading={busy} onClick={() => void send({ action: 'close' }, 'taskPanel.action.closed')}>
                {t('taskPanel.action.close')}
              </Button>
            );
          case 'accept':
            return (
              <Button
                key={action}
                kind="primary"
                loading={busy}
                disabled={reportId === null || isOldReport}
                onClick={() => void send({ action: 'accept_report', reportId: reportId! }, 'taskPanel.action.accepted')}
              >
                {t('taskPanel.action.accept')}
              </Button>
            );
          case 'merge_again':
            return (
              <Button key={action} kind="primary" loading={busy} onClick={() => void send({ action: 'retry_merge' }, 'taskPanel.action.merge_again_sent')}>
                {t('taskPanel.action.merge_again')}
              </Button>
            );
          case 'to_backlog':
          case 'from_backlog':
            return (
              <Button key={action} kind={action === 'from_backlog' ? 'primary' : 'secondary'} loading={busy} onClick={() => void setBacklog(task.id, action === 'to_backlog')}>
                {t(action === 'to_backlog' ? 'board.card.to_backlog' : 'board.start')}
              </Button>
            );
          default:
            return (
              <Button key={action} kind={action === 'retry' ? 'primary' : 'secondary'} disabled={busy} onClick={() => setStep(action)}>
                {comments.length > 0 && (action === 'changes' || action === 'retry')
                  ? t(`taskPanel.action.${action}_comments`, { number: comments.length })
                  : t(`taskPanel.action.${action}`)}
              </Button>
            );
        }
      })}
    </div>
  );
}

export namespace ActionBar {
  export interface Props {
    task: TaskView;
    /** From `actionsFor`. */
    actions: readonly Action[];
    /** What waits to be pushed, if a merge can be approved together with a push. */
    push: PushView | null;
    /** The commit whose changes are on screen: approving counts for this one only. */
    shownSha: Sha | null;
    /** The task has a newer commit than that. */
    isOutdated: boolean;
    /** The report on screen, if there is one: accepting counts for this one only. */
    reportId: Id | null;
    /** Titles of the open tasks that wait for this one. */
    dependents: readonly string[];
    /** The owner's comments on lines of the changes. They go along with the next message. */
    comments: readonly LineComment[];
    onRemoveComment: (place: CommentPlace) => void;
    /** They were sent, or the owner has approved without them. */
    onCommentsDone: () => void;
    /** Nothing was merged or accepted, because the daemon knows a newer commit or report. */
    onStale: () => void;
  }
}
