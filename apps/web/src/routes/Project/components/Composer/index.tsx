import { DIRECT_ROLE, roleAddress, taskIdOf, type AgentAddress, type Id, type TaskState } from '@orc/contracts';
import { PictureButton } from 'components/PictureButton';
import { PictureThumbnails } from 'components/PictureThumbnails';
import { IconButton } from 'components/ui/IconButton';
import { SegmentedControl } from 'components/ui/SegmentedControl';
import { useDraft } from 'hooks/useDraft';
import { useDroppedFiles } from 'hooks/useDroppedFiles';
import { useConnection } from 'hooks/useLive';
import { useMediaQuery } from 'hooks/useMediaQuery';
import { usePictures } from 'hooks/usePictures';
import { useSendMessage } from 'hooks/useSendMessage';
import { useSessionControls } from 'hooks/useSessionControls';
import classnames from 'classnames';
import { ArrowUp, ImagePlus, Info, Square } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import type { SessionsService } from 'services/Sessions';
import { focusIfLost } from 'utils/focus';
import { wantsComposer } from 'utils/paths';
import { attachedOf, isPreparing, shownPictures } from 'utils/pictures';
import type { LeadNaming } from 'utils/roleChats';
import { isCommandEnter } from 'utils/shortcuts';
import { PreviewButton } from '../PreviewButton';
import cssClasses from './Composer.scss';

type Mode = SessionsService.Mode;
type Kind = 'lead' | 'worker' | 'role' | 'direct';

/** Nothing can be sent. The other hints only say when it is read. */
const WARNINGS: ReadonlySet<string> = new Set(['composer.offline']);

const kindOf = (to: AgentAddress): Kind => (to === 'lead' ? 'lead' : to === roleAddress(DIRECT_ROLE) ? 'direct' : taskIdOf(to) !== null ? 'worker' : 'role');

/**
 * When the message will be read, which depends on what the agent does now, or what else sending it
 * does. Null when there is nothing to say: the Manager reads at once while other things go on.
 */
const hintOf = ({ kind, isRunning, isWaiting, isBusy, hasQuestion, mode, taskState }: HintInput) => {
  if (isRunning && mode === 'interrupt') return 'composer.hint.interrupt';
  if (isRunning) return `composer.hint.${mode}_${kind}`;
  if (taskState === 'review' || taskState === 'merging') return `composer.hint.${taskState}`;
  if (isWaiting) return 'composer.hint.waiting';
  if (hasQuestion) return 'composer.hint.question';
  if (kind === 'lead' && isBusy) return null;
  return `composer.hint.idle_${kind}`;
};

interface HintInput extends Pick<Composer.Props, 'isWaiting' | 'taskState'> {
  kind: Kind;
  isRunning: boolean;
  mode: Mode;
  isBusy: boolean;
  hasQuestion: boolean;
}

/** Writes to one agent. Mount it with a `key` per recipient: each has its own unsent text. */
export function Composer({ projectId, to, naming, picker, approvals, runningSessionId, isWaiting, isBusy = false, hasQuestion = false, isFirst = false, isBlocked = false, taskState, goOn, note, handle, onAnswerKeys, onSent, onSendingChange }: Composer.Props) {
  const { t } = useTranslation();
  const location = useLocation();
  const { connection } = useConnection();
  // What is written to an ended chat isn't meant for the one that is open now.
  const draftKey = goOn ? `${projectId}/${to}/${goOn.sessionId}` : `${projectId}/${to}`;
  const { text, setDraft } = useDraft(draftKey);
  const { pictures, add, remove, sent, target } = usePictures(draftKey, projectId);
  // The whole chat takes them: nobody should have to aim at this box.
  const isOver = useDroppedFiles(files => void add(files));
  const { sending, send } = useSendMessage(projectId, to, goOn);
  const { busy: stopping, interrupt } = useSessionControls();
  // A phone's Enter key is the only way to start a new line there.
  const isTouch = useMediaQuery('(pointer: coarse)');
  const [mode, setMode] = React.useState<Mode>('now');
  const input = React.useRef<HTMLTextAreaElement>(null);
  const latest = React.useRef(text);

  React.useEffect(() => {
    onSendingChange?.(sending);
  }, [sending, onSendingChange]);

  React.useEffect(() => {
    latest.current = text;
  }, [text]);

  // By location, so pressing "New goal" again on the same page works too.
  React.useEffect(() => {
    if (wantsComposer(location.state)) input.current?.focus();
  }, [location]);

  React.useImperativeHandle(handle, () => ({
    // A phone would open its keyboard over the conversation.
    takeFocus: () => isTouch || focusIfLost(input.current),
  }));

  const isOnline = connection === 'online';
  // With nobody at work there is no turn to wait for or to stop.
  const isRunning = runningSessionId !== null;
  const asked = isRunning ? mode : 'now';
  const kind = kindOf(to);
  // The daemon refuses a message to a task that is being merged.
  const isWaitingForVideo = isPreparing(pictures);
  const canSend = isOnline && !isBlocked && !sending && !isWaitingForVideo && taskState !== 'merging' && (text.trim() !== '' || pictures.length > 0);
  // Pictures can take long on a slow network, in which nothing else would show that they are on their way.
  const isSendingPictures = sending && pictures.length > 0;
  const usualHint = isSendingPictures ? 'composer.sending' : isWaitingForVideo ? 'common.pictures.wait' : hintOf({ kind, isRunning, isWaiting, isBusy, hasQuestion, mode: asked, taskState });
  // Before the first goal there is nothing to be warned of.
  const isObvious = isFirst && usualHint === 'composer.hint.idle_lead';
  const hint = !isOnline ? 'composer.offline' : isObvious ? null : usualHint;
  const isNoted = note !== undefined && isOnline && !isSendingPictures && !isWaitingForVideo;

  const submit = async () => {
    if (!canSend) return;
    if (!(await send(text, asked, attachedOf(pictures)))) return onSent?.(false);
    // What was typed or attached while it was being sent is the next message.
    if (latest.current === text) setDraft('');
    sent(pictures);
    setMode('now');
    onSent?.(true);
  };

  return (
    <>
      {/* Outside the box that is typed in, or it reads as part of what can be written there. */}
      <div className={cssClasses.above}>
        {picker?.(sending)}
        {/* Always there, so that a screen reader hears what appears in it. */}
        <p className={hint === null ? cssClasses.quiet : classnames(cssClasses.notice, { [cssClasses.warn as string]: !isNoted && WARNINGS.has(hint) })} role="status">
          {hint !== null && (
            <>
              <Info size={14} strokeWidth={1.75} aria-hidden />
              <span>{isNoted ? note : t(hint, naming)}</span>
            </>
          )}
        </p>
      </div>
      <form
      onPaste={target.onPaste}
      className={classnames(cssClasses.composer, isOver && cssClasses.over)}
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
    >
      {isOver && (
        <p className={cssClasses.drop}>
          <ImagePlus size={16} strokeWidth={1.75} aria-hidden />
          {t('common.pictures.drop')}
        </p>
      )}
      <PictureThumbnails
        className={cssClasses.pictures}
        pictures={shownPictures(pictures)}
        // What is on its way can't be taken back.
        onRemove={sending ? undefined : id => remove({ id })}
      />
      <textarea
        ref={input}
        className={cssClasses.input}
        aria-label={t('composer.label')}
        placeholder={t(`composer.placeholder_${kind}`, naming)}
        value={text}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={event => {
          // Not with a phone, where the card can be out of sight while this has the focus. Only where there is no message that these keys could be meant for. The field itself is asked: what is on screen counts.
          if (onAnswerKeys && !isTouch && isCommandEnter(event.nativeEvent) && event.currentTarget.value === '' && pictures.length === 0 && !sending) {
            event.preventDefault();
            if (!event.repeat) onAnswerKeys();
            return;
          }
          // While an input method is composing, Enter picks a word.
          if (event.key !== 'Enter' || event.shiftKey || isTouch || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void submit();
        }}
      />
      <div className={cssClasses.footer}>
        {isRunning && !goOn && (
          <SegmentedControl
            label={t('composer.mode')}
            options={[
              { value: 'now', label: t('composer.now') },
              { value: 'queue', label: t('composer.queue') },
              { value: 'interrupt', label: t('composer.interrupt') },
            ]}
            value={mode}
            onChange={setMode}
          />
        )}
        <div className={cssClasses.buttons}>
          {approvals}
          <PictureButton onPick={add} plain />
          {kind !== 'worker' && !goOn && <PreviewButton projectId={projectId} to={to} />}
          {isRunning && (
            <IconButton
              kind="stop"
              label={t('composer.stop')}
              icon={<Square size={14} fill="currentColor" aria-hidden />}
              disabled={!isOnline || stopping}
              onClick={() => void interrupt(runningSessionId)}
            />
          )}
          <IconButton kind="primary" type="submit" label={t('composer.send')} icon={<ArrowUp size={16} strokeWidth={2} aria-hidden />} disabled={!canSend} />
        </div>
      </div>
      </form>
    </>
  );
}

export namespace Composer {
  export interface Handle {
    /** When what had the focus is gone. */
    takeFocus: () => void;
  }
  export interface Props {
    projectId: Id;
    to: AgentAddress;
    /** What the Manager is called. Only the texts of its own chat use it. */
    naming: LeadNaming;
    /** Chooses another recipient, where it has no place outside. Not while a message is on its way: its text would be taken along. */
    picker?: (isSending: boolean) => React.ReactNode;
    /** Chooses who decides what the agents may do. */
    approvals?: React.ReactNode;
    /** The session whose turn runs now, which the stop button ends. */
    runningSessionId: Id | null;
    /** Something keeps the agent from starting; the page says what above the composer. */
    isWaiting: boolean;
    /** Agents, checks or merges go on in the project, so it must not say that nothing runs. */
    isBusy?: boolean;
    /** A question is in view above, which a message doesn't answer. */
    hasQuestion?: boolean;
    handle?: React.Ref<Handle>;
    /** Ctrl+Enter while there is no message to send: answers the question in view. */
    onAnswerKeys?: (() => void) | undefined;
    /** Nothing has happened in the project yet. */
    isFirst?: boolean;
    /** Nobody could read a message. The page says why. */
    isBlocked?: boolean;
    /** Of the worker's task. Null for the lead. */
    taskState: TaskState | null;
    /** Sending goes on with this ended chat. */
    goOn?: SessionsService.GoOn;
    /** What sending does, instead of the usual hint. Translated. */
    note?: string;
    /** After a try to send, also one that failed. */
    onSent?: (isSent: boolean) => void;
    /** For what is outside and has to wait while a message is on its way. */
    onSendingChange?: (isSending: boolean) => void;
  }
}
