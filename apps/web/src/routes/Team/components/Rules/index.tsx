import { LEAD_ROLE } from '@orc/contracts';
import classnames from 'classnames';
import { Group } from 'components/Group';
import { ManualRow } from 'components/ManualRow';
import { Row } from 'components/Row';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { TextArea } from 'components/ui/TextArea';
import { useDecisions } from 'hooks/useDecisions';
import { useDraft } from 'hooks/useDraft';
import { useToast } from 'hooks/useToast';
import { ChevronRight } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import type { ProjectData } from 'utils/liveViews';
import { RULES_ID, showRules } from '../../showRules';
import cssClasses from './Rules.scss';

/** The rules to read. Only a text that is longer than the fold gets the button that opens it. */
function RulesText({ text }: { text: string }) {
  const { t } = useTranslation();
  const textId = React.useId();
  const ref = React.useRef<HTMLParagraphElement>(null);
  const [isLong, setIsLong] = React.useState(false);
  const [isOpen, setIsOpen] = React.useState(false);

  React.useLayoutEffect(() => {
    // Open, nothing is cut off, and the button has to stay to fold it again.
    if (isOpen) return;
    const element = ref.current!;
    const measure = () => setIsLong(element.scrollHeight > element.clientHeight);
    measure();
    // How many lines the text takes changes with the window.
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [isOpen]);

  return (
    <div className={cssClasses.reading}>
      <p id={textId} ref={ref} className={classnames(cssClasses.text, { [cssClasses.folded!]: !isOpen, [cssClasses.cut!]: isLong && !isOpen })}>
        {text}
      </p>
      {isLong && (
        <Button size="sm" kind="ghost" className={cssClasses.fold} aria-expanded={isOpen} aria-controls={textId} onClick={() => setIsOpen(open => !open)}>
          {t(isOpen ? 'team.rules.show_less' : 'team.rules.show_all')}
        </Button>
      )}
    </div>
  );
}

/**
 * One text for every role of the project, and below it the way to a Manager session that starts with
 * it. It is written in a dialog. Only Cancel and Discard drop what was written there: closing it any
 * other way, or leaving the page, keeps the text for later.
 */
export function Rules({ data, isCompact, busy, onSave }: Rules.Props) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { busy: restarting, startNewChat } = useDecisions();
  const { hash } = useLocation();
  const formId = React.useId();
  const heading = React.useRef<HTMLHeadingElement>(null);
  const textId = React.useId();
  const restartId = React.useId();
  const restartHintId = React.useId();
  const kept = useDraft(`rules:${data.project.id}`);
  const [isEditing, setEditing] = React.useState(false);
  // Beside the kept text, which can't be empty: someone may clear the field to start over.
  const [typed, setTyped] = React.useState<string | null>(null);
  const shown = typed ?? (kept.text || data.rules);
  const isChanged = shown !== data.rules;

  // The router doesn't scroll to an anchor by itself.
  React.useEffect(() => {
    if (hash === `#${RULES_ID}`) showRules();
  }, [hash]);

  const close = () => {
    setEditing(false);
    setTyped(null);
  };

  const drop = () => {
    close();
    kept.setDraft('');
  };

  const write = (text: string) => {
    setTyped(text);
    kept.setDraft(text === data.rules ? '' : text);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!isChanged || !(await onSave(shown))) return;
    addToast({ kind: 'success', message: t('team.rules.saved') });
    drop();
  };

  const edit = () => setEditing(true);
  const isKept = !isEditing && isChanged;

  return (
    <>
      <Group
        className={cssClasses.section}
        title={t('team.rules.title')}
        description={isCompact ? undefined : t('team.rules.hint')}
        titleId={RULES_ID}
        titleRef={heading}
        actions={!isCompact && data.rules && <Button onClick={edit}>{t('team.rules.edit')}</Button>}
      >
        {isCompact ? (
          // Named by the group: by its content it would be read out as all of the rules.
          <button type="button" className={cssClasses.summary} aria-labelledby={RULES_ID} aria-describedby={textId} onClick={edit}>
            <span id={textId} className={data.rules ? cssClasses.start : cssClasses.empty}>
              {data.rules || t('team.rules.empty')}
            </span>
            <ChevronRight className={cssClasses.chevron} size={16} strokeWidth={1.75} aria-hidden />
          </button>
        ) : data.rules ? (
          // Another text starts folded and is measured again.
          <RulesText key={data.rules} text={data.rules} />
        ) : (
          <Row label={t('team.rules.none')} hint={t('team.rules.none_hint')}>
            <Button onClick={edit}>{t('team.rules.write')}</Button>
          </Row>
        )}
        {isKept && (
          <Row label={t('team.rules.unsaved')} hint={t('team.rules.unsaved_hint')}>
            <Button size="sm" onClick={drop}>
              {t('team.rules.discard')}
            </Button>
          </Row>
        )}
        <ManualRow data={data} />
        {data.leadSessionId !== null && (
          <Row label={<span id={restartId}>{t('team.rules.new_session')}</span>} hint={t('team.rules.new_session_hint')} hintId={restartHintId}>
            <Button
              size="sm"
              // Its own words don't say what it starts.
              aria-describedby={`${restartId} ${restartHintId}`}
              loading={restarting}
              onClick={async () => {
                if (await startNewChat(data.project.id, LEAD_ROLE)) addToast({ kind: 'success', message: t('team.rules.restarted') });
              }}
            >
              {t('team.rules.start_new')}
            </Button>
          </Row>
        )}
      </Group>

      <Dialog
        open={isEditing}
        placement="large"
        title={t('team.rules.title')}
        onClose={close}
        actions={
          <>
            <Button onClick={drop}>{t('team.cancel')}</Button>
            <Button type="submit" form={formId} kind="primary" loading={busy} disabled={!isChanged}>
              {t('team.rules.save')}
            </Button>
          </>
        }
      >
        <form id={formId} onSubmit={submit}>
          <TextArea
            className={cssClasses.field}
            label={t('team.rules.title')}
            hideLabel
            hint={t('team.rules.hint')}
            data-autofocus
            maxLength={20_000}
            placeholder={t('team.rules.example')}
            // What is typed while it saves would be neither saved nor kept.
            readOnly={busy}
            value={shown}
            onChange={event => write(event.target.value)}
          />
        </form>
      </Dialog>
    </>
  );
}

export namespace Rules {
  export interface Props {
    data: ProjectData;
    isCompact: boolean;
    busy: boolean;
    onSave: (rules: string) => Promise<boolean>;
  }
}
