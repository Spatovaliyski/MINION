import { Group } from 'components/Group';
import { Row } from 'components/Row';
import { Select } from 'components/ui/Select';
import { Skeleton } from 'components/ui/Skeleton';
import { Switch } from 'components/ui/Switch';
import { useSettings } from 'hooks/useSettings';
import { useSystem } from 'hooks/useSystem';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Notifications } from '../Notifications';
import cssClasses from '../shared.scss';

/** As many as the settings accept. */
const MAX_WORKERS = 8;
const MAX_MANAGERS = 4;

const upTo = (most: number) => Array.from({ length: most }, (_, index) => ({ value: String(index + 1), label: String(index + 1) }));

/** How much runs at once, whether the PC stays awake for it, and whether this device is told of what needs the owner. */
export function General() {
  const { t } = useTranslation();
  const { settings, error, saving, save } = useSettings();
  const system = useSystem();
  const awakeId = React.useId();
  const awakeHintId = React.useId();
  const workersHintId = React.useId();
  const managersHintId = React.useId();

  if (error) return <p className={cssClasses.message}>{t('settings.load_failed')}</p>;
  if (!settings) return <Skeleton shape="block" />;
  const { workerSlots, leadSlots, keepAwake } = settings.general;

  return (
    <>
      <Group title={t('settings.slots.title')} description={t('settings.slots.hint')}>
        <Row
          label={t('settings.workers')}
          hint={system ? t('settings.workers_hint_now', { total: system.slots.worker.total }) : t('settings.workers_hint')}
          hintId={workersHintId}
        >
          <Select
            className={cssClasses.choice}
            aria-describedby={workersHintId}
            label={t('settings.workers')}
            hideLabel
            value={workerSlots === null ? 'auto' : String(workerSlots)}
            disabled={saving}
            options={[{ value: 'auto', label: t('settings.automatic') }, ...upTo(MAX_WORKERS)]}
            onChange={event => void save({ workerSlots: event.target.value === 'auto' ? null : Number(event.target.value) })}
          />
        </Row>
        <Row label={t('settings.managers')} hint={t('settings.managers_hint')} hintId={managersHintId}>
          <Select
            className={cssClasses.choice}
            aria-describedby={managersHintId}
            label={t('settings.managers')}
            hideLabel
            value={String(leadSlots)}
            disabled={saving}
            options={upTo(MAX_MANAGERS)}
            onChange={event => void save({ leadSlots: Number(event.target.value) })}
          />
        </Row>
      </Group>
      <Group title={t('settings.awake.title')}>
        <Row label={t('settings.keep_awake')} hint={t('settings.awake.hint')} htmlFor={awakeId} hintId={awakeHintId}>
          <Switch
            hideLabel
            id={awakeId}
            describedBy={awakeHintId}
            label={t('settings.keep_awake')}
            checked={keepAwake}
            disabled={saving}
            onChange={checked => void save({ keepAwake: checked })}
          />
        </Row>
      </Group>
      <Notifications />
    </>
  );
}
