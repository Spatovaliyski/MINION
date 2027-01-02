import { LEAD_ROLE, roleAddress, roleOf, taskIdOf, type AccountView, type AgentAddress, type ApprovalView, type GoalUsage, type Id, type MessageBadge, type MessageView, type ProviderId, type Role, type SessionView, type TaskView } from '@orc/contracts';
import classnames from 'classnames';
import { ApprovalCard } from 'components/ApprovalCard';
import { BrandMark } from 'components/BrandMark';
import { CopyButton } from 'components/CopyButton';
import { EmptyPlaceholder } from 'components/EmptyPlaceholder';
import { Markdown } from 'components/Markdown';
import { PictureThumbnails } from 'components/PictureThumbnails';
import { QuestionCard } from 'components/QuestionCard';
import { TokenTotals } from 'components/TokenTotals';
import { Badge } from 'components/ui/Badge';
import { Button } from 'components/ui/Button';
import { Spinner } from 'components/ui/Spinner';
import { VirtualList } from 'components/VirtualList';
import { useArrivals } from 'hooks/useArrivals';
import { useConnection, type useTimeline } from 'hooks/useLive';
import { useEditState } from 'hooks/useMessageEdit';
import { useTaskAddress } from 'hooks/useTaskAddress';
import { ArrowDown, ChevronRight, CornerDownRight, MessageCircleQuestionMark, MessageSquare, OctagonAlert, Pencil, ShieldAlert, type LucideIcon } from 'lucide-react';
import type { TFunction } from 'i18next';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { SHORT_PROVIDER_NAMES } from 'utils/accounts';
import { formatDateTime, formatTime } from 'utils/dateFormat';
import { approvalKey, questionKey } from 'utils/dockItems';
import { focusIfLost } from 'utils/focus';
import { toNotice } from 'utils/notice';
import { storedPictures } from 'utils/pictures';
import { splitQuestion } from 'utils/question';
import { roleNameOf, titleOf } from 'utils/roleChats';
import { formatSpan } from 'utils/quantity';
import type { ShownStatus } from 'utils/taskStatus';
import { continuedKeys, currentStep, foldTurns, toRows, type EndedTurn, type ToolStep, type TranscriptRow } from 'utils/transcript';
import { GoalTasks } from '../GoalTasks';
import { MessageEditor } from '../MessageEditor';
import { NowRow } from '../NowRow';
import { Step } from '../Step';
import { TalkRow } from '../TalkRow';
import cssClasses from './Transcript.scss';

/** More tool calls in a row than this are folded into one line. */
const MAX_OPEN_STEPS = 3;

/** `update` marks an ordinary message, so there is nothing to point out. */
const BADGES: Record<Exclude<MessageBadge, 'update' | null>, { tone: Badge.Tone; text: string }> = {
  needs_review: { tone: 'review', text: 'session.badge.needs_review' },
  failed: { tone: 'danger', text: 'session.badge.failed' },
};

function StatusBadge({ badge }: { badge: MessageBadge }) {
  const { t } = useTranslation();
  if (badge === null || badge === 'update') return null;
  const { tone, text } = BADGES[badge];
  return <Badge tone={tone}>{t(text)}</Badge>;
}

const Time = ({ at }: { at: number }) => (
  <time className={cssClasses.time} dateTime={new Date(at).toISOString()} title={formatDateTime(at)}>
    {formatTime(at)}
  </time>
);

/** Whether the agent has the message, and while it hasn't, what that waits for. */
function Receipt({ message, runningTurnId, waitsFor }: Pick<OwnerMessageProps, 'message' | 'runningTurnId' | 'waitsFor'>) {
  const { t } = useTranslation();
  const { deliveredTurn, passed } = message;
  const isGiven = deliveredTurn !== null && passed === 'sent' && deliveredTurn === runningTurnId;
  const state = deliveredTurn === null ? 'waiting' : isGiven ? 'given' : passed === 'sent' ? 'unsure' : 'read';
  return (
    // By its state, so that each new one comes in by itself.
    <span key={state} className={classnames(cssClasses.state, state === 'unsure' && cssClasses.unsure)} title={state === 'unsure' ? t('session.receipt.unsure_why') : undefined}>
      {state === 'waiting' && waitsFor !== null ? t('session.receipt.waiting_why', { reason: waitsFor }) : t(`session.receipt.${state}`)}
    </span>
  );
}

/** `children`: what stands below its receipt. */
function OwnerMessage({ message, isLive, runningTurnId, waitsFor, onTyping, children }: OwnerMessageProps) {
  const { t } = useTranslation();
  const { state, start } = useEditState(message);
  // Only what the owner has just opened or closed takes the focus, not what scrolls into view.
  const wasPressed = React.useRef(false);
  const button = React.useRef<HTMLButtonElement>(null);
  const isEditing = state !== null;

  React.useEffect(() => {
    if (isEditing || !wasPressed.current) return;
    wasPressed.current = false;
    focusIfLost(button.current);
  }, [isEditing]);

  if (isEditing) {
    return (
      <article className={cssClasses.owner} aria-label={t('session.you')}>
        <MessageEditor message={message} isLive={isLive} takesFocus={wasPressed.current} onTyping={onTyping} />
      </article>
    );
  }
  return (
    <article className={cssClasses.owner} aria-label={t('session.you')}>
      <PictureThumbnails className={cssClasses.attached} pictures={storedPictures(message.pictures)} />
      {/* One that is only pictures has no text to frame. */}
      {message.body !== '' && <div className={cssClasses.bubble}>{message.body}</div>}
      <div className={cssClasses.receipt}>
        <Receipt message={message} runningTurnId={runningTurnId} waitsFor={waitsFor} />
        <Time at={message.createdAt} />
        {isLive && message.isEditable && (
          <button
            ref={button}
            type="button"
            className={cssClasses.edit}
            aria-label={t('session.edit.label')}
            onClick={() => {
              wasPressed.current = true;
              start();
            }}
          >
            <Pencil size={12} strokeWidth={1.75} aria-hidden />
            {t('session.edit.action')}
          </button>
        )}
      </div>
      {children}
    </article>
  );
}

interface OwnerMessageProps {
  message: MessageView;
  /** This conversation goes on, so there is a next turn for it. */
  isLive: boolean;
  runningTurnId: Id | null;
  /** Why an agent doesn't read it yet. Null when nothing says so. */
  waitsFor: string | null;
  onTyping: (isTyping: boolean) => void;
  children?: React.ReactNode;
}

/** Who wrote a message: a member of the team by the name the owner gave it. */
interface Author {
  name: string;
  /** Undefined while its account is unknown. */
  provider?: ProviderId | undefined;
  /** The title of the task it works on, when that isn't the one on screen. */
  task?: string | undefined;
}

type AgentRow = Extract<TranscriptRow, { kind: 'agent' }>;

/** What people call whoever an address belongs to. */
const nameOfAddress = (address: AgentAddress, { tasks, roles }: Team, t: TFunction): string => {
  const role = address === 'lead' ? LEAD_ROLE : roleOf(address);
  if (role !== null) return roleNameOf(roles, role, t);
  const task = tasks.find(({ id }) => id === taskIdOf(address));
  return task ? titleOf(roles, task.role) : t('session.agent');
};

/** The author of a message that came from another conversation than this one. */
const otherAuthor = (row: AgentRow, from: NonNullable<AgentRow['from']>, { tasks, roles, sessions, accounts }: Team, t: TFunction): Author => {
  const accountId = sessions.find(({ id }) => id === row.fromSessionId)?.accountId;
  const provider = accounts.find(({ id }) => id === accountId)?.provider;
  const role = from === 'lead' ? LEAD_ROLE : roleOf(from);
  if (role !== null) return { name: roleNameOf(roles, role, t), provider };
  const task = tasks.find(({ id }) => id === taskIdOf(from));
  return task ? { name: titleOf(roles, task.role), provider, task: task.title } : { name: t('session.agent'), provider };
};

/** `isContinued`: it is part of what its author says above. */
function AgentMessage({ row, author, isContinued }: { row: AgentRow; author: Author; isContinued: boolean }) {
  const { t } = useTranslation();
  const provider = author.provider && SHORT_PROVIDER_NAMES[author.provider];
  const name = provider ? `${author.name} (${provider})` : author.name;
  return (
    <article className={cssClasses.agent} aria-label={author.task ? `${name}: ${author.task}` : name}>
      {!isContinued && (
        <header className={cssClasses.header}>
          <BrandMark size="sm" />
          <span className={cssClasses.author}>{author.name}</span>
          {provider && <Badge tone="accent">{provider}</Badge>}
          {author.task && (
            <span className={cssClasses.task} title={author.task}>
              {author.task}
            </span>
          )}
          <StatusBadge badge={row.badge} />
          <Time at={row.at} />
          <span className={cssClasses.copy}>
            <CopyButton text={row.text} label={t('session.copy')} />
          </span>
        </header>
      )}
      <div className={classnames(cssClasses.body, row.state === 'streaming' && cssClasses.streaming)}>
        <Markdown text={row.text} />
        {row.state === 'cut' && <p className={cssClasses.note}>{t('session.cut_off')}</p>}
      </div>
    </article>
  );
}

/** The list keeps what is open, because a row that scrolls out of view is unmounted. */
interface Folding {
  isOpen: (key: string) => boolean;
  onToggle: (key: string) => void;
}

function OpenableStep({ step, isOpen, onToggle }: { step: ToolStep } & Folding) {
  const key = `output:${step.turnId}:${step.callId}`;
  return <Step step={step} isOpen={isOpen(key)} onToggle={() => onToggle(key)} />;
}

function Steps({ row, isOpen, onToggle }: { row: Extract<TranscriptRow, { kind: 'steps' }> } & Folding) {
  const { t } = useTranslation();
  const { steps, isWhole = false } = row;
  const failed = steps.filter(step => step.status === 'failed');
  const isFolded = !isWhole && steps.length > MAX_OPEN_STEPS;
  const isUnfolded = isOpen(row.key);
  // The last one tells how far it is, and nobody should have to look for what failed.
  const shown = isFolded && !isUnfolded ? steps.filter(step => step === steps.at(-1) || failed.slice(-MAX_OPEN_STEPS).includes(step)) : steps;
  const list = shown.map(step => <OpenableStep key={step.callId} step={step} isOpen={isOpen} onToggle={onToggle} />);
  if (!isFolded) return list;
  return (
    <div>
      <button type="button" className={cssClasses.fold} aria-expanded={isUnfolded} onClick={() => onToggle(row.key)}>
        <ChevronRight size={14} strokeWidth={1.75} aria-hidden className={classnames(isUnfolded && cssClasses.open)} />
        {t('session.steps', { count: steps.length })}
        {failed.length > 0 && <Badge tone="danger">{t('session.steps_failed', { count: failed.length })}</Badge>}
      </button>
      {list}
    </div>
  );
}

/** The line that stands for the work of a turn that is over. */
function Worked({ row, isOpen, onToggle }: { row: Extract<TranscriptRow, { kind: 'worked' }> } & Folding) {
  const { t } = useTranslation();
  const steps = t('session.steps', { count: row.steps });
  const open = isOpen(row.key);
  return (
    <div>
      <button type="button" className={cssClasses.fold} aria-expanded={open} onClick={() => onToggle(row.key)}>
        <ChevronRight size={14} strokeWidth={1.75} aria-hidden className={classnames(open && cssClasses.open)} />
        {row.ms === null ? steps : t('session.worked', { time: formatSpan(row.ms), steps })}
        {row.failed > 0 && <Badge tone="danger">{t('session.steps_failed', { count: row.failed })}</Badge>}
      </button>
      {row.inSight.map(step => (
        <OpenableStep key={step.callId} step={step} isOpen={isOpen} onToggle={onToggle} />
      ))}
    </div>
  );
}

/** What the app told the agent. */
function Report({ row, tasks, open, onToggle }: { row: Extract<TranscriptRow, { kind: 'notice' }>; tasks: readonly TaskView[]; open: boolean; onToggle: () => void }) {
  const { t } = useTranslation();
  const { linkTo } = useTaskAddress();
  const { text, details } = toNotice(row.text, new Map(tasks.map(({ id, title }) => [id, title])));
  const isKnown = tasks.some(({ id }) => id === row.taskId);
  return (
    <div className={cssClasses.line}>
      <CornerDownRight size={14} strokeWidth={1.75} aria-hidden />
      <div className={cssClasses.report}>
        <span className={cssClasses.notice}>{text}</span> <StatusBadge badge={row.badge} />
        {(isKnown || details !== '') && (
          <div className={cssClasses.more}>
            {isKnown && row.taskId !== null && <Link to={linkTo(row.taskId)}>{t('needs.open_task')}</Link>}
            {details !== '' && (
              <button type="button" className={cssClasses.fold} aria-expanded={open} onClick={onToggle}>
                <ChevronRight size={14} strokeWidth={1.75} aria-hidden className={classnames(open && cssClasses.open)} />
                {t('session.report_more')}
              </button>
            )}
          </div>
        )}
        {open && details !== '' && <p className={classnames(cssClasses.notice, cssClasses.details)}>{details}</p>}
      </div>
    </div>
  );
}

function Ended({ turn }: { turn: EndedTurn }) {
  const { t } = useTranslation();
  const what = t(`session.turn.${turn.state}`);
  return (
    <div className={classnames(cssClasses.line, turn.state === 'error' && cssClasses.failed)}>
      <OctagonAlert size={14} strokeWidth={1.75} aria-hidden />
      {/* Why a turn was stopped is a sentence of its own: "Stopped by the owner". */}
      <span>{!turn.reason ? what : turn.state === 'interrupted' ? turn.reason : t('session.turn.with_reason', { what, reason: turn.reason })}</span>
    </div>
  );
}

/** The place of something whose card is above the message box, so that it isn't there twice. */
function DockedLine({ icon: Icon, lead, title, onShow }: { icon: LucideIcon; lead: string; title: string; onShow: () => void }) {
  const { t } = useTranslation();
  return (
    <div className={classnames(cssClasses.line, cssClasses.docked)}>
      <Icon size={14} strokeWidth={1.75} aria-hidden />
      <span className={cssClasses.step} title={title}>
        {lead} {title}
      </span>
      <Button kind="ghost" size="sm" aria-label={t('needs.show_item', { title })} onClick={onShow}>
        {t('needs.show')}
      </Button>
    </div>
  );
}

/** What an agent did or asks for stands under its name, in line with what it wrote. */
const Indented = ({ children }: { children: React.ReactNode }) => <div className={cssClasses.indented}>{children}</div>;

function Row({ row, author, team, goals, docked, isLive, runningTurnId, waitsFor, statusOf, isContinued, onTyping, onShow, isOpen, onToggle: toggle }: RowProps) {
  const { t } = useTranslation();
  const { tasks, roles } = team;
  const open = isOpen(row.key);
  const onToggle = () => toggle(row.key);
  switch (row.kind) {
    case 'owner': {
      // Only the message that names a goal carries its total.
      const goal = goals.find(({ messageId }) => messageId === row.message.id);
      const made = statusOf ? tasks.filter(({ goalId }) => goalId === row.message.id) : [];
      return (
        <OwnerMessage message={row.message} isLive={isLive} runningTurnId={runningTurnId} waitsFor={waitsFor} onTyping={onTyping}>
          {statusOf && made.length > 0 && <GoalTasks projectId={row.message.projectId} tasks={made} roles={roles} statusOf={statusOf} />}
          {goal && <TokenTotals className={cssClasses.tokens} scope="goal" groups={goal.groups} open={open} onToggle={onToggle} />}
        </OwnerMessage>
      );
    }
    case 'agent':
      return <AgentMessage row={row} author={row.from === null ? author : otherAuthor(row, row.from, team, t)} isContinued={isContinued} />;
    case 'notice':
      return (
        <Indented>
          <Report row={row} tasks={tasks} open={open} onToggle={onToggle} />
        </Indented>
      );
    case 'picture':
      return (
        <Indented>
          <PictureThumbnails pictures={storedPictures([row.picture]).map(stored => ({ ...stored, ...(row.what && { name: row.what }) }))} isLarge hidesMissing />
        </Indented>
      );
    case 'steps':
      return (
        <Indented>
          <Steps row={row} isOpen={isOpen} onToggle={toggle} />
        </Indented>
      );
    case 'worked':
      return (
        <Indented>
          <Worked row={row} isOpen={isOpen} onToggle={toggle} />
        </Indented>
      );
    case 'talk':
      return (
        <Indented>
          <TalkRow
            from={nameOfAddress(row.from, team, t)}
            to={nameOfAddress(row.to, team, t)}
            task={tasks.find(({ id }) => id === row.taskId)?.title ?? null}
            text={row.text}
            answer={row.question === undefined ? undefined : (row.question?.answer ?? null)}
            // Once it has gone on to the owner, either of them can have answered.
            answeredBy={row.question?.audience === 'lead' ? nameOfAddress(roleAddress(LEAD_ROLE), team, t) : null}
            time={<Time at={row.at} />}
            isOpen={open}
            onToggle={onToggle}
          />
        </Indented>
      );
    case 'ended':
      return (
        <Indented>
          <Ended turn={row.turn} />
        </Indented>
      );
    case 'approval':
      return (
        <Indented>
          {row.approval.status === 'pending' && docked.has(approvalKey(row.approval)) ? (
            <DockedLine icon={ShieldAlert} lead={t('needs.waits_for_decision')} title={row.approval.title} onShow={() => onShow?.(approvalKey(row.approval))} />
          ) : (
            <ApprovalCard approval={row.approval} />
          )}
        </Indented>
      );
    case 'question':
      return (
        <Indented>
          {row.question.answer === null && docked.has(questionKey(row.question)) ? (
            <DockedLine
              icon={MessageCircleQuestionMark}
              lead={t('needs.waits_for_you')}
              title={splitQuestion(row.question.body).question}
              onShow={() => onShow?.(questionKey(row.question))}
            />
          ) : (
            <QuestionCard question={row.question} roles={roles} />
          )}
        </Indented>
      );
  }
}

/** What tells who the other agents are that wrote here. */
interface Team {
  tasks: readonly TaskView[];
  roles: readonly Role[];
  sessions: readonly SessionView[];
  accounts: readonly AccountView[];
}

interface RowProps extends Folding {
  row: TranscriptRow;
  author: Author;
  team: Team;
  goals: readonly GoalUsage[];
  docked: ReadonlySet<string>;
  isLive: boolean;
  runningTurnId: Id | null;
  waitsFor: string | null;
  statusOf: ((task: TaskView) => ShownStatus) | undefined;
  /** Of a message: it goes on from the one above, by the same agent. */
  isContinued: boolean;
  /** The owner has begun or stopped to change a message in this row. */
  onTyping: (isTyping: boolean) => void;
  onShow: ((key: string) => void) | undefined;
}

/** The last line of a turn that runs is no part of the timeline: it changes every second. */
type ListRow = TranscriptRow | { key: string; kind: 'now'; turn: NowRow.Turn };

const rowKey = (row: ListRow) => row.key;
const NOTHING_OPEN: ReadonlySet<string> = new Set();
const NO_GOALS: readonly GoalUsage[] = [];
const NO_MERGES: readonly ApprovalView[] = [];
const NOTHING_DOCKED: ReadonlySet<string> = new Set();

/**
 * The conversation, oldest first. Follows new content while you are at the end; when you
 * have scrolled up it stays put and offers a way back.
 */
export function Transcript({ sessionId, timeline, queued, merges = NO_MERGES, runningTurnId, now = null, waitsFor = null, statusOf, author, tasks, roles, sessions, accounts, goals = NO_GOALS, docked = NOTHING_DOCKED, isLive = true, onShow, emptyText }: Transcript.Props) {
  const { t } = useTranslation();
  const { items, hasOlder, loadingOlder, error, loadOlder } = timeline;
  const list = React.useRef<VirtualList.Handle>(null);
  const [atEnd, setAtEnd] = React.useState(true);
  // The same, for the effect that follows: it must not run because the reader came back to the end.
  const isFollowing = React.useRef(true);
  // Kept here, because a row that scrolls out of view is unmounted.
  const [open, setOpen] = React.useState(NOTHING_OPEN);
  // Following what the agent writes would carry the text field out of view, and the focus with it.
  const [isTyping, setIsTyping] = React.useState(false);
  const isHeld = React.useRef(false);
  React.useLayoutEffect(() => {
    isHeld.current = isTyping;
  }, [isTyping]);

  const nowId = now?.id ?? null;
  const { written, unsent, continued, ends, newest } = React.useMemo(() => {
    const step = nowId === null ? null : currentStep(items, nowId);
    const all = toRows(items, sessionId ?? '', runningTurnId, step?.kind === 'tool' ? step.step.callId : null);
    const written = foldTurns(all, items, runningTurnId, open);
    // These belong to no turn, so the timeline doesn't have them. Each stands where it was asked for.
    for (const approval of merges) {
      const place = written.findLastIndex(({ at }) => at <= approval.createdAt) + 1;
      // Before all that is loaded: its place is on an earlier page.
      if (place === 0 && hasOlder) continue;
      written.splice(place, 0, { key: approvalKey(approval), at: approval.createdAt, turnId: null, kind: 'approval', approval });
    }
    const unsent = queued.map((message): TranscriptRow => ({ key: `message:${message.id}`, at: message.createdAt, turnId: null, kind: 'owner', message }));
    return {
      written,
      unsent,
      continued: continuedKeys(written),
      // What is written comes above a message that waits, so the last row alone doesn't tell that something arrived.
      ends: [written, unsent].map(part => part.at(-1)?.key).join(' '),
      newest: unsent.at(-1) ?? written.at(-1),
    };
  }, [items, sessionId, runningTurnId, nowId, merges, queued, hasOlder, open]);
  // Below what the turn did, and above what it hasn't read yet.
  const rows: ListRow[] = [...written, ...(now ? [{ key: `now:${now.id}`, kind: 'now' as const, turn: now }] : []), ...unsent];

  const isArriving = useArrivals([...written, ...unsent].map(rowKey));
  // What the reader opens comes in too, which the list above doesn't count as new.
  const [unfolded, setUnfolded] = React.useState<Id | null>(null);
  const [seenEnds, setSeenEnds] = React.useState(ends);
  if (atEnd && !isTyping && seenEnds !== ends) setSeenEnds(ends);

  // The list itself only follows a new last row.
  React.useEffect(() => {
    if (isFollowing.current && !isHeld.current) list.current?.scrollToEnd();
  }, [ends]);

  // The owner's own message is always followed, wherever they had scrolled to.
  const ownKey = newest?.kind === 'owner' ? newest.key : null;
  React.useEffect(() => {
    if (ownKey) list.current?.scrollToEnd();
  }, [ownKey]);

  const toggle = (key: string) => {
    const head = written.find(row => row.key === key);
    if (head?.kind === 'worked') setUnfolded(open.has(key) ? null : head.turnId);
    setOpen(current => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };
  const isOpen = (key: string) => open.has(key);

  if (rows.length === 0 && !hasOlder) return <EmptyPlaceholder icon={MessageSquare} message={emptyText} className={cssClasses.empty} />;

  return (
    <div className={cssClasses.wrapper}>
      {(loadingOlder || error) && (
        <div className={cssClasses.older} role="status">
          {loadingOlder ? (
            <Spinner size="sm" label={t('session.loading_older')} />
          ) : (
            <>
              {t('session.older_failed')}
              <Button size="sm" kind="ghost" onClick={loadOlder}>
                {t('connection.try_again')}
              </Button>
            </>
          )}
        </div>
      )}
      <VirtualList
        rows={rows}
        rowKey={rowKey}
        label={t('session.messages')}
        handle={list}
        isHeld={isTyping}
        onAtEndChange={isAtEnd => {
          isFollowing.current = isAtEnd;
          setAtEnd(isAtEnd);
        }}
        // Not again by itself after a failure, or an unreachable PC would be asked in a loop.
        onNearStart={hasOlder && !loadingOlder && !error && !isTyping ? loadOlder : undefined}
        renderRow={row => (
          <div className={classnames(cssClasses.row, row.kind !== 'now' && (isArriving(row.key) || (unfolded !== null && row.turnId === unfolded && row.kind !== 'worked')) && cssClasses.arriving)}>
            {row.kind === 'now' ? (
              <Indented>
                <NowRow turn={row.turn} items={items} isOpen={isOpen(row.key)} onToggle={() => toggle(row.key)} />
              </Indented>
            ) : (
              <Row
                row={row}
                author={author}
                team={{ tasks, roles, sessions, accounts }}
                goals={goals}
                docked={docked}
                isLive={isLive}
                runningTurnId={runningTurnId}
                waitsFor={waitsFor}
                statusOf={statusOf}
                isContinued={continued.has(row.key)}
                onTyping={setIsTyping}
                onShow={onShow}
                isOpen={isOpen}
                onToggle={toggle}
              />
            )}
          </div>
        )}
      />
      {/* Not over the buttons of a message that is being changed. */}
      {!atEnd && !isTyping && (
        <Button
          size="sm"
          className={cssClasses.jump}
          icon={<ArrowDown size={14} strokeWidth={1.75} aria-hidden />}
          onClick={() => list.current?.scrollToEnd()}
        >
          {t(seenEnds === ends ? 'session.jump_to_latest' : 'session.new_messages')}
        </Button>
      )}
    </div>
  );
}

export namespace Transcript {
  export interface Props extends Team {
    sessionId: Id | null;
    timeline: ReturnType<typeof useTimeline>;
    /** The owner's messages that no session has yet. */
    queued: readonly MessageView[];
    /** Merges and pushes that wait for the owner. Only the Manager's chat has them. */
    merges?: readonly ApprovalView[];
    runningTurnId: Id | null;
    /** The turn that runs, while it is known to go on. Its current step stands at the end. */
    now?: NowRow.Turn | null;
    /** Why messages wait that no turn has yet. */
    waitsFor?: string | null;
    /** Only for the Manager's chat: shows the tasks of each message below it. */
    statusOf?: ((task: TaskView) => ShownStatus) | undefined;
    /** Who this session's own agent is. */
    author: Author;
    /** The token totals of the Manager's goals. Each shows below the message that names it. */
    goals?: readonly GoalUsage[] | undefined;
    /** The keys of what waits above the message box, see `dockItems`. Here only a line says so. */
    docked?: ReadonlySet<string>;
    /** False for a session that has ended: nobody goes on in it. */
    isLive?: boolean;
    onShow?: (key: string) => void;
    emptyText: string;
  }
}
