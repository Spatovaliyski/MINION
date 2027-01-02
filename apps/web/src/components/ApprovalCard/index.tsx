import type { ApprovalDetail, ApprovalStatus, ApprovalView, PushView } from '@orc/contracts';
import classnames from 'classnames';
import { MachineMark } from 'components/MachineMark';
import { PushCommits } from 'components/PushCommits';
import { PushDialog } from 'components/PushDialog';
import { Badge } from 'components/ui/Badge';
import { Button } from 'components/ui/Button';
import { Card } from 'components/ui/Card';
import { useDecisions } from 'hooks/useDecisions';
import { useEnvironment } from 'hooks/useEnvironment';
import { useProject } from 'hooks/useLive';
import { useMachineName } from 'hooks/useMachines';
import { usePush } from 'hooks/usePush';
import { useSessionControls } from 'hooks/useSessionControls';
import { useTaskAddress } from 'hooks/useTaskAddress';
import { useTaskDiff } from 'hooks/useTaskDiff';
import { useToast } from 'hooks/useToast';
import { CircleAlert, OctagonAlert, ShieldAlert } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { checksOf, openLines } from 'utils/checkResults';
import { reviewLine } from 'utils/machines';
import { formatTime } from 'utils/dateFormat';
import { SHOW_CHANGES } from 'utils/paths';
import { choiceOf } from 'utils/push';
import { roleNameOf } from 'utils/roleChats';
import { lineText } from 'utils/taskLine';
import cssClasses from './ApprovalCard.scss';

const DECIDED_TONE: Record<Exclude<ApprovalStatus, 'pending'>, Badge.Tone> = { allowed: 'ok', denied: 'danger', expired: 'neutral' };

/** Enough of a commit's hash to recognise it. */
const SHORT_SHA = 7;

const toText = (input: unknown): string => (typeof input === 'string' ? input : (JSON.stringify(input, null, 2) ?? ''));

type MergeDetail = Extract<ApprovalDetail, { kind: 'merge' }>;
type PushDetail = Extract<ApprovalDetail, { kind: 'push' }>;
type AgentDetail = Exclude<ApprovalDetail, MergeDetail | PushDetail>;
type CommandDetail = Extract<ApprovalDetail, { kind: 'command' }>;

// Everything below was written by an agent, so it is shown as plain text and never as markup.
function Detail({ detail, isWhole }: { detail: AgentDetail; isWhole: boolean }) {
  const { t } = useTranslation();
  switch (detail.kind) {
    case 'command':
      return (
        <>
          <pre className={classnames(cssClasses.code, isWhole && cssClasses.whole)}>{detail.command}</pre>
          {detail.cwd && <div className={cssClasses.note}>{t('needs.in_folder', { folder: detail.cwd })}</div>}
        </>
      );
    case 'file_change':
      return detail.files.map(file => (
        <details key={file.path} className={cssClasses.file}>
          <summary>{file.path}</summary>
          <pre className={cssClasses.code}>{file.diff ?? t('needs.no_diff')}</pre>
        </details>
      ));
    case 'tool':
      return (
        <>
          <div className={cssClasses.note}>{detail.name}</div>
          <pre className={cssClasses.code}>{toText(detail.input)}</pre>
        </>
      );
  }
}

/** What is asked, what it is about, and the answers. */
function Frame({ label, kind, heading, aside, children, actions, place, isDanger = false }: FrameProps) {
  const { tools, asker, className } = place;
  const Icon = isDanger ? OctagonAlert : CircleAlert;
  if (tools) {
    // Its height has a limit there, so all but the line at the top and the answers scrolls.
    return (
      <Card className={classnames(cssClasses.card, cssClasses.docked, isDanger && cssClasses.danger, className)} role="group" aria-label={label} tabIndex={-1}>
        <div className={cssClasses.bar}>
          <Icon size={14} strokeWidth={1.75} aria-hidden />
          <span className={cssClasses.kind}>{kind}</span>
          <div className={cssClasses.tools}>{tools}</div>
        </div>
        <div className={cssClasses.content}>
          <div className={cssClasses.about}>
            {kind !== heading && <span className={cssClasses.title}>{heading}</span>}
            {aside}
            {asker !== undefined && <p className={cssClasses.asker}>{asker}</p>}
          </div>
          {children}
        </div>
        <div className={cssClasses.actions}>{actions}</div>
      </Card>
    );
  }
  return (
    <Card className={classnames(cssClasses.card, isDanger && cssClasses.danger)} role="group" aria-label={label}>
      <div className={cssClasses.header}>
        <Icon size={16} strokeWidth={1.75} aria-hidden />
        <div className={cssClasses.heading}>
          {/* Some agents give the kind as the title. */}
          {kind !== heading && <span className={cssClasses.kind}>{kind}</span>}
          <span className={cssClasses.title}>{heading}</span>
        </div>
        {aside}
      </div>
      {children}
      <div className={cssClasses.actions}>{actions}</div>
    </Card>
  );
}

interface FrameProps {
  label: string;
  kind: string;
  heading: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
  /** The answer that lets it happen comes first. None of them has focus by itself: allowing must be a choice. */
  actions: React.ReactNode;
  place: Place;
  /** In red, so that nobody takes it for a usual request. */
  isDanger?: boolean;
}

/** Where the card stands. */
type Place = Omit<ApprovalCard.Props, 'approval'>;

/**
 * A command that was stopped, because it would do harm. Not allowing it is the first answer here, and there is
 * none for good. Who asks is always named: it may be an agent that should not go on.
 */
function Dangerous({ approval, detail, danger, place }: { approval: ApprovalView; detail: CommandDetail; danger: NonNullable<CommandDetail['danger']>; place: Place }) {
  const { t } = useTranslation();
  const { busy, decide } = useDecisions();
  const { busy: isStopping, interrupt } = useSessionControls();
  const { project } = useProject(approval.projectId);
  const session = project?.sessions.find(({ runningTurn }) => runningTurn !== null && runningTurn.id === approval.turnId);
  const task = project?.tasks.find(({ id }) => id === approval.taskId);
  const role = session && project ? roleNameOf([...project.roles, ...(project.direct ? [project.direct] : [])], session.role, t) : null;
  const what = t(`needs.danger.what.${danger.why}`);

  return (
    <Frame
      isDanger
      label={t('needs.danger.label', { what })}
      kind={t('needs.danger.title')}
      heading={what}
      actions={
        <>
          <Button kind="primary" loading={busy} onClick={() => void decide(approval, 'deny')}>
            {t('needs.danger.deny')}
          </Button>
          <Button kind="danger" disabled={busy} onClick={() => void decide(approval, 'allow')}>
            {t('needs.allow')}
          </Button>
          {session && (
            <Button disabled={busy} loading={isStopping} onClick={() => void interrupt(session.id)}>
              {t('needs.danger.stop_agent')}
            </Button>
          )}
        </>
      }
      place={{ ...place, asker: undefined }}
    >
      <div className={cssClasses.body}>
        {approval.machineId !== undefined && <MachineMark machineId={approval.machineId} />}
        {role !== null && <p>{task ? t('needs.asked_by', { role, task: task.title }) : t('needs.asked_by_role', { role })}</p>}
        <Detail detail={detail} isWhole />
        <Target danger={danger} />
        <p className={cssClasses.note}>{t('needs.danger.hint')}</p>
        <Until at={approval.ownerUntil} />
      </div>
    </Frame>
  );
}

function Target({ danger }: { danger: NonNullable<CommandDetail['danger']> }) {
  const { t } = useTranslation();
  // Not through the translation: an agent wrote it.
  return danger.target === null ? null : (
    <p className={cssClasses.target}>
      {t('needs.danger.target')} <code>{danger.target}</code>
    </p>
  );
}

/** What the Manager did with it so far. */
function LeadLine({ lead }: { lead: NonNullable<ApprovalView['lead']> }) {
  const { t } = useTranslation();
  // Once it is decided, the card is a single line.
  if (lead.did === 'allowed' || lead.did === 'denied') return null;
  return (
    <p className={cssClasses.text}>
      {t(`needs.manager.${lead.did}`)}
      {lead.reason && ` ${lead.reason}`}
    </p>
  );
}

/** Until when the owner can answer, for an agent that doesn't wait for ever. */
function Until({ at }: { at: number | undefined }) {
  const { t } = useTranslation();
  return at === undefined ? null : <p>{t('needs.answer_until', { time: formatTime(at) })}</p>;
}

function Action({ approval, detail, place }: { approval: ApprovalView; detail: AgentDetail; place: Place }) {
  const { t } = useTranslation();
  const { busy, decide, remember } = useDecisions();
  const { isLocal } = useEnvironment();
  const hintId = React.useId();
  // The daemon accepts it from the PC only.
  const danger = detail.kind === 'command' ? detail.danger : undefined;
  const canRemember = detail.kind === 'command' && detail.canRemember === true && isLocal === true;
  const always = canRemember && (
    <Button disabled={busy} aria-describedby={hintId} onClick={() => void remember(approval)}>
      {t('needs.always_allow')}
    </Button>
  );
  const isDocked = Boolean(place.tools);

  return (
    <Frame
      label={approval.title}
      kind={t(`needs.approval.${detail.kind}`)}
      heading={approval.title}
      actions={
        <>
          <Button kind="primary" loading={busy} onClick={() => void decide(approval, 'allow')}>
            {t('needs.allow')}
          </Button>
          <Button disabled={busy} onClick={() => void decide(approval, 'deny')}>
            {t('needs.deny')}
          </Button>
          {!isDocked && always}
        </>
      }
      place={place}
    >
      <div className={cssClasses.body}>
        {approval.machineId !== undefined && <MachineMark machineId={approval.machineId} />}
        {approval.lead && <LeadLine lead={approval.lead} />}
        <Until at={approval.ownerUntil} />
        <Detail detail={detail} isWhole={canRemember || danger !== undefined} />
        {danger && (
          <>
            <p>{t(`needs.danger.what.${danger.why}`)}</p>
            <Target danger={danger} />
          </>
        )}
        {canRemember && (
          <div id={hintId} className={cssClasses.note}>
            {detail.kind === 'command' && detail.shell && <p>{t(`projectSettings.commands.shell.${detail.shell}`)}</p>}
            <p>{t('needs.always_hint')}</p>
          </div>
        )}
        {/* Where the command scrolls, this is reached only past its end: nothing is allowed for good that was not in view. */}
        {isDocked && always && <div>{always}</div>}
      </div>
    </Frame>
  );
}

function Merge({ approval, detail, place }: { approval: ApprovalView; detail: MergeDetail; place: Place }) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { busy, decide } = useDecisions();
  const { push } = usePush(approval.projectId);
  const [shown, setShown] = React.useState<PushView | null>(null);
  const { linkTo } = useTaskAddress();
  // A merge always belongs to a task.
  const taskId = approval.taskId!;
  const { project } = useProject(approval.projectId);
  const { diff } = useTaskDiff(taskId, detail.headSha, null);
  // The agent may have handed in more since: then these are not the files of this commit.
  const files = diff?.headSha === detail.headSha ? diff.files : null;
  const task = project?.tasks.find(row => row.id === taskId);
  const nameOf = useMachineName();
  const makers = task?.makers ?? [];
  // One that is asked for in the middle of a merge has been checked as the result of that merge.
  const shas = task?.state === 'merging' ? [detail.headSha, task.mergeSha, task.stackSha] : [detail.headSha];
  const checks = checksOf(project?.project.config.gates ?? [], project?.gateRuns.filter(run => run.taskId === taskId) ?? [], shas);
  const passed = checks.passed.length;
  const open = openLines(checks);
  const added = files?.reduce((sum, file) => sum + (file.added ?? 0), 0) ?? 0;
  const removed = files?.reduce((sum, file) => sum + (file.removed ?? 0), 0) ?? 0;

  // Where work goes online by itself, the merge alone does it.
  const canPush = push !== null && push.remote !== null && project?.project.pushPolicy === 'ask';
  const approveAndPush = async (view: PushView) => {
    const name = view.remote?.name;
    const isDone = await decide(approval, 'allow', choiceOf(view) ?? undefined);
    setShown(null);
    if (isDone) addToast({ kind: 'success', message: t('push.approved', { name }) });
  };

  const reject = async () => {
    // A rejected merge is not over, and nothing on the page would say what comes next.
    if (await decide(approval, 'deny')) addToast({ kind: 'info', message: t('needs.merge_rejected') });
  };

  return (
    <Frame
      label={approval.title}
      kind={t('needs.approval.merge')}
      // The task says more than the daemon's "Merge ...", which repeats the line above it.
      heading={task?.title ?? approval.title}
      aside={<span className={cssClasses.sha}>{t('needs.commit', { sha: detail.headSha.slice(0, SHORT_SHA) })}</span>}
      actions={
        <>
          <Button kind="decision" loading={busy} onClick={() => void decide(approval, 'allow')}>
            {t('needs.approve_merge')}
          </Button>
          {canPush && (
            // What waits already goes along, so it is shown first.
            <Button disabled={busy} onClick={() => (push.list.count > 0 ? setShown(push) : void approveAndPush(push))}>
              {t('push.approve')}
            </Button>
          )}
          <Button disabled={busy} onClick={() => void reject()}>
            {t('needs.reject_merge')}
          </Button>
          <Link className={cssClasses.changes} to={linkTo(taskId)} state={SHOW_CHANGES}>
            {t('needs.open_changes')}
          </Link>
        </>
      }
      place={place}
    >
      {(files || passed > 0 || open.length > 0) && (
        <div className={cssClasses.facts}>
          {files && (
            <>
              <span>{t('needs.files_changed', { count: files.length })}</span>
              <span className={cssClasses.spoken}>{t('taskPanel.changes.counts', { added, removed })}</span>
              <span className={cssClasses.added} aria-hidden>
                +{added}
              </span>
              <span className={cssClasses.removed} aria-hidden>
                -{removed}
              </span>
            </>
          )}
          {passed > 0 && <span className={cssClasses.checks}>{t('needs.checks_passed', { count: passed })}</span>}
          {open.map(line => (
            <span key={lineText(line, t)}>{lineText(line, t)}</span>
          ))}
        </div>
      )}
      {(makers.length > 0 || detail.recommendation !== null) && (
        <div className={cssClasses.body}>
          {makers.length > 0 && <p>{t(...reviewLine(makers, project?.gateRuns ?? [], detail.headSha, (project?.project.config.gates.length ?? 0) > 0, nameOf))}</p>}
          {detail.recommendation !== null && <p className={cssClasses.text}>{detail.recommendation || t('needs.recommended')}</p>}
        </div>
      )}
      <PushDialog push={shown} isApproval busy={busy} onConfirm={view => void approveAndPush(view)} onClose={() => setShown(null)} />
    </Frame>
  );
}

function Push({ approval, detail, place }: { approval: ApprovalView; detail: PushDetail; place: Place }) {
  const { t } = useTranslation();
  const { busy, decide } = useDecisions();
  const { project } = useProject(approval.projectId);
  const { remote, why, reason } = detail;

  return (
    <Frame
      label={approval.title}
      kind={t('needs.approval.push', { name: remote.name })}
      heading={project?.project.name ?? approval.title}
      actions={
        <>
          <Button kind="decision" loading={busy} onClick={() => void decide(approval, 'allow')}>
            {t('push.confirm')}
          </Button>
          <Button disabled={busy} onClick={() => void decide(approval, 'deny')}>
            {t('push.not_now')}
          </Button>
        </>
      }
      place={place}
    >
      <div className={cssClasses.body}>
        <p>{t(`push.why.${why}`)}</p>
        {reason && <p className={cssClasses.text}>{t('push.reason', { reason })}</p>}
        <PushCommits list={detail} remote={remote} />
      </div>
    </Frame>
  );
}

/** Something an agent may not do without the owner. Once decided it is a single line. */
export function ApprovalCard({ approval, ...place }: ApprovalCard.Props) {
  const { t } = useTranslation();
  const { detail, status, title, lead, unanswered } = approval;
  const byLead = lead?.did === status;

  if (status !== 'pending') {
    return (
      <div className={cssClasses.decided}>
        <ShieldAlert size={14} strokeWidth={1.75} aria-hidden />
        <div className={cssClasses.summary}>
          <div className={cssClasses.outcome}>
            <span className={cssClasses.title}>{title}</span>
            <Badge tone={DECIDED_TONE[status]}>{t(`needs.decided.${status}`)}</Badge>
          </div>
          {(lead || unanswered) && status !== 'expired' && (
            <span className={cssClasses.reason}>{byLead ? `${t('needs.decided_by.manager')}: ${lead?.reason ?? ''}` : t(`needs.decided_by.${unanswered ? 'nobody' : 'owner'}`)}</span>
          )}
        </div>
      </div>
    );
  }

  if (detail.kind === 'merge') return <Merge approval={approval} detail={detail} place={place} />;
  if (detail.kind === 'push') return <Push approval={approval} detail={detail} place={place} />;
  if (detail.kind === 'command' && detail.danger?.isCertain) return <Dangerous approval={approval} detail={detail} danger={detail.danger} place={place} />;
  return <Action approval={approval} detail={detail} place={place} />;
}

export namespace ApprovalCard {
  export interface Props {
    approval: ApprovalView;
    /** Buttons at the top right that move or close the card. With them it stands above the message box, where its height has a limit. */
    tools?: React.ReactNode;
    /** Who asks, where that is not clear from the place. Only shown together with `tools`. */
    asker?: string | undefined;
    className?: string | undefined;
  }
}
