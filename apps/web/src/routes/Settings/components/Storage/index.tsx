import { DEFAULT_DISK_LIMIT_GB, type StorageKind, type StorageView } from '@orc/contracts';
import classnames from 'classnames';
import { Group } from 'components/Group';
import { Row } from 'components/Row';
import { Button } from 'components/ui/Button';
import { Skeleton } from 'components/ui/Skeleton';
import { Switch } from 'components/ui/Switch';
import { TextField } from 'components/ui/TextField';
import { useSettings } from 'hooks/useSettings';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from 'utils/dateFormat';
import { formatBytes } from 'utils/quantity';
import shared from '../shared.scss';
import cssClasses from './Storage.scss';
import { useStorage } from './useStorage';

/** The range the settings accept. */
const MIN_LIMIT_GB = 5;
const MAX_LIMIT_GB = 2000;

const KIND_NAMES: Record<StorageKind, string> = {
  worktrees: 'storage.kind.worktrees',
  agent_temp: 'storage.kind.agent_temp',
  accounts: 'storage.kind.accounts',
  programs: 'storage.kind.programs',
  logs: 'storage.kind.logs',
  database: 'storage.kind.database',
  other: 'storage.kind.other',
};

/** What the app keeps on the PC's disk, how to free some of it, and how much it may take. */
export function Storage() {
  const { t } = useTranslation();
  const { view, error, cleaning, refetch, clean } = useStorage();
  const isBusy = cleaning || (view?.busy ?? false);

  return (
    <Group title={t('storage.title')}>
      {!view && !error && <Skeleton shape="row" />}
      {error && (
        <Row label={t('storage.load_failed')}>
          <Button size="sm" onClick={() => void refetch()}>
            {t('storage.try_again')}
          </Button>
        </Row>
      )}
      {view && <Usage view={view} />}
      {view && (
        <Row
          label={t('storage.clean_title')}
          hint={
            <>
              {t('storage.clean_hint')}
              {/* Always there, because screen readers only announce changes to a region they already know. */}
              <span className={cssClasses.status} role="status">
                <CleanupState view={view} cleaning={cleaning} />
              </span>
            </>
          }
        >
          <Button size="sm" loading={cleaning} disabled={isBusy} onClick={() => void clean()}>
            {t('storage.clean')}
          </Button>
        </Row>
      )}
      <LimitSetting onSaved={() => refetch({ silent: true })} />
    </Group>
  );
}

function Usage({ view }: { view: StorageView }) {
  const { t } = useTranslation();
  const { measuredAt, totalBytes, limitBytes, parts } = view;
  if (measuredAt === null) return <p className={shared.text}>{t('storage.first')}</p>;

  const used = formatBytes(totalBytes);
  const isOver = limitBytes !== null && totalBytes > limitBytes;
  return (
    <div className={classnames(cssClasses.usage, isOver && cssClasses.isOver)}>
      <p className={cssClasses.total}>
        {limitBytes === null ? t('storage.used_no_limit', { used }) : t('storage.used', { used, limit: formatBytes(limitBytes) })}
      </p>
      {limitBytes !== null && (
        <progress className={cssClasses.bar} aria-label={t('storage.bar')} max={limitBytes} value={Math.min(totalBytes, limitBytes)} />
      )}
      {isOver && <p className={cssClasses.over}>{t('storage.over', { size: formatBytes(totalBytes - limitBytes) })}</p>}
      <ul className={cssClasses.parts}>
        {[...parts]
          .sort((a, b) => b.bytes - a.bytes)
          .map(part => (
            <li key={part.kind} className={cssClasses.part}>
              <span>{t(KIND_NAMES[part.kind])}</span>
              <span className={cssClasses.size}>{formatBytes(part.bytes)}</span>
            </li>
          ))}
      </ul>
      <p className={cssClasses.measured}>{t('storage.measured', { time: formatDateTime(measuredAt) })}</p>
    </div>
  );
}

function CleanupState({ view, cleaning }: { view: StorageView; cleaning: boolean }) {
  const { t } = useTranslation();
  if (cleaning) return t('storage.cleaning');
  if (view.busy) return t('storage.busy');
  if (!view.lastCleanup) return null;
  const { at, freedBytes } = view.lastCleanup;
  const time = formatDateTime(at);
  return freedBytes > 0 ? t('storage.freed', { time, size: formatBytes(freedBytes) }) : t('storage.freed_nothing', { time });
}

/** The switch saves at once; a number is saved with its button, so half-typed ones never are. */
function LimitSetting({ onSaved }: { onSaved: () => Promise<void> }) {
  const { t } = useTranslation();
  const { settings, error, saving, save } = useSettings();
  /** Null until something is typed: then the saved limit shows. */
  const [draft, setDraft] = React.useState<string | null>(null);
  const [isInvalid, setInvalid] = React.useState(false);
  const switchId = React.useId();
  const hintId = React.useId();
  const rangeId = React.useId();

  if (error) return <p className={shared.warning}>{t('settings.load_failed')}</p>;
  if (!settings) return <Skeleton shape="row" />;
  const { diskLimitGb } = settings.general;

  const store = async (next: number | null) => {
    await save({ diskLimitGb: next });
    await onSaved();
  };

  const toggle = (isLimited: boolean) => {
    setDraft(null);
    setInvalid(false);
    void store(isLimited ? DEFAULT_DISK_LIMIT_GB : null);
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const next = Number(draft ?? diskLimitGb);
    const isValid = Number.isInteger(next) && next >= MIN_LIMIT_GB && next <= MAX_LIMIT_GB;
    setInvalid(!isValid);
    if (isValid) void store(next);
  };

  return (
    <>
      <Row label={t('storage.limit_switch')} hint={t('storage.limit_hint')} htmlFor={switchId} hintId={hintId}>
        <Switch hideLabel id={switchId} describedBy={hintId} label={t('storage.limit_switch')} checked={diskLimitGb !== null} disabled={saving} onChange={toggle} />
      </Row>
      {diskLimitGb !== null && (
        <Row label={t('storage.limit_label')} hint={t('storage.limit_range', { min: MIN_LIMIT_GB, max: MAX_LIMIT_GB })} hintId={rangeId}>
          {/* Checked here rather than by the browser, so the message is ours and stays on the page. */}
          <form className={cssClasses.limit} noValidate onSubmit={submit}>
            <TextField
              className={cssClasses.number}
              type="number"
              inputMode="numeric"
              min={MIN_LIMIT_GB}
              max={MAX_LIMIT_GB}
              label={t('storage.limit_label')}
              hideLabel
              aria-describedby={rangeId}
              error={isInvalid ? t('storage.limit_invalid', { min: MIN_LIMIT_GB, max: MAX_LIMIT_GB }) : undefined}
              value={draft ?? String(diskLimitGb)}
              onChange={event => {
                setDraft(event.target.value);
                setInvalid(false);
              }}
            />
            <Button type="submit" loading={saving}>
              {t('storage.save')}
            </Button>
          </form>
        </Row>
      )}
    </>
  );
}
