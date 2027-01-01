import { APP_NAME, MAX_LENT_SLOTS } from '@orc/contracts';
import { Group } from 'components/Group';
import { Row } from 'components/Row';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { Select } from 'components/ui/Select';
import { Skeleton } from 'components/ui/Skeleton';
import { useAction } from 'hooks/useAction';
import { useEnvironment } from 'hooks/useEnvironment';
import { useLinkState } from 'hooks/useLinkState';
import { useSettings } from 'hooks/useSettings';
import { useToast } from 'hooks/useToast';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { LinkService } from 'services/Link';
import { linkedMachines, shownMachines } from 'utils/machines';
import { isCopyRefusal } from 'utils/mainNeed';
import shared from '../shared.scss';
import { Copies } from './components/Copies';
import { Linking } from './components/Linking';
import { Machines } from './components/Machines';
import { Moves } from './components/Moves';

const SLOTS = Array.from({ length: MAX_LENT_SLOTS }, (_, index) => ({ value: String(index + 1), label: String(index + 1) }));

/** Settings > Linked computers: what is linked, what this computer does for each, and how to link one more. */
export function LinkedComputers() {
  const { t } = useTranslation();
  const { isLocal } = useEnvironment();
  const { link, error, reload, put } = useLinkState();
  const { settings, saving, saveMachine } = useSettings();
  const { busy, run } = useAction();
  const { addToast } = useToast();
  const [service] = React.useState(() => new LinkService());
  const [isRenewing, setIsRenewing] = React.useState(false);
  const togetherHintId = React.useId();

  if (isLocal === null) return <Skeleton shape="block" />;
  const state = link?.link.state;
  const machines = shownMachines(link?.machines ?? []);
  const hasLinked = linkedMachines(machines).length > 0;
  const linkSlots = settings?.machine.linkSlots ?? null;

  const change = async (action: () => ReturnType<LinkService['state']>) => {
    const result = await run(action);
    if (result) put(result.value);
    return result !== null;
  };

  const renewKey = async () => {
    const result = await run(
      async () => {
        try {
          return await service.renewKey();
        } catch (error) {
          if (isCopyRefusal(error)) return null;
          throw error;
        }
      },
      { conflict: 'linked.key.moving' },
    );
    if (!result) return;
    if (!result.value) return addToast({ kind: 'error', message: t('linked.key.copy') });
    put(result.value);
    setIsRenewing(false);
  };

  return (
    <>
      <Group>
        {!link && !error && <Skeleton shape="row" />}
        {error && (
          <Row label={<span role="alert">{t('linked.load_failed')}</span>}>
            <Button size="sm" onClick={() => void reload()}>
              {t('linked.again')}
            </Button>
          </Row>
        )}
        {link && (
          <Row
            label={t('linked.access.label')}
            hint={
              <>
                {/* Always there, so that a screen reader notices what changes in it. */}
                <span role="status">
                  {state === 'failed' ? `${t('linked.access.failed')} ${link.link.note ?? ''}` : t(`linked.access.${state}`)}
                </span>{' '}
                {isLocal && state !== 'off' && t('linked.access.turn_off_hint')}
              </>
            }
          >
            {isLocal && (
              <>
                {(state === 'off' || state === 'failed') && (
                  <Button kind="primary" size="sm" loading={busy} onClick={() => void change(() => service.turnOn())}>
                    {t(state === 'off' ? 'linked.access.turn_on' : 'linked.again')}
                  </Button>
                )}
                {state !== 'off' && (
                  <Button size="sm" disabled={busy} onClick={() => void change(() => service.turnOff())}>
                    {t('linked.access.turn_off')}
                  </Button>
                )}
              </>
            )}
          </Row>
        )}
        {isLocal && hasLinked && linkSlots !== null && (
          <Row label={t('linked.together.label')} hint={t('linked.together.hint')} hintId={togetherHintId}>
            <Select
              label={t('linked.together.label')}
              hideLabel
              className={shared.choice}
              aria-describedby={togetherHintId}
              value={String(linkSlots)}
              disabled={saving}
              options={SLOTS}
              onChange={event => void saveMachine({ linkSlots: Number(event.target.value) })}
            />
          </Row>
        )}
        {isLocal && link && (state !== 'off' || machines.length > 0) && (
          <Row label={t('linked.key.label')} hint={t('linked.key.hint')}>
            <Button size="sm" onClick={() => setIsRenewing(true)}>
              {t('linked.key.renew')}
            </Button>
          </Row>
        )}
        {!isLocal && <p className={shared.text}>{t('linked.only_pc', { app: APP_NAME })}</p>}
      </Group>
      <Moves />
      <Machines machines={machines} isLocal={isLocal} linkSlots={linkSlots} />
      {isLocal && (state === 'on' || state === 'no_network') && <Linking machines={machines} />}
      {isLocal && link?.local && <Copies copies={link.local.copies} machines={link.machines} onDeleted={() => void reload()} />}
      <Dialog
        open={isRenewing}
        title={t('linked.key.question')}
        onClose={() => setIsRenewing(false)}
        actions={
          <>
            <Button onClick={() => setIsRenewing(false)}>{t('linked.cancel')}</Button>
            <Button
              kind="danger"
              loading={busy}
              onClick={() => void renewKey()}
            >
              {t('linked.key.renew')}
            </Button>
          </>
        }
      >
        <p>{t('linked.key.ends')}</p>
      </Dialog>
    </>
  );
}
