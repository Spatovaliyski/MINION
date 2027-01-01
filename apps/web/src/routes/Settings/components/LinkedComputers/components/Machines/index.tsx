import type { Id, MachineView } from '@orc/contracts';
import { Group } from 'components/Group';
import { Row } from 'components/Row';
import { StatusMark } from 'components/StatusMark';
import { Badge } from 'components/ui/Badge';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { useAction } from 'hooks/useAction';
import { useMachines } from 'hooks/useMachines';
import { useSystem } from 'hooks/useSystem';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { LinkService } from 'services/Link';
import { formatDateTime } from 'utils/dateFormat';
import { isGivenUp } from 'utils/mainNeed';
import { linkedMachines, offeredBy, partsOf } from 'utils/machines';
import shared from '../../../shared.scss';
import { Lending } from '../Lending';
import cssClasses from './Machines.scss';

/** What ends with the link, in numbers as far as something runs. */
function Unlink({ machine, onClose }: { machine: MachineView | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { busy, run } = useAction();
  const [service] = React.useState(() => new LinkService());
  const name = machine?.name ?? '';
  const { machines, handovers, reload } = useMachines();
  // Projects that one of the two has given up and the other one has not taken yet.
  const released = handovers.filter(({ machineId, state }) => machineId === machine?.id && state === 'released');
  const state = machines.find(({ id }) => id === machine?.id)?.state ?? machine?.state;
  const mustWait = released.length > 0 && state === 'connected';
  const given = released.filter(isGivenUp);
  const coming = released.filter(handover => !isGivenUp(handover));
  const namesOf = (list: typeof released) => list.map(({ projectName }) => projectName).join(', ');
  const { there, here } = machine?.running ?? { there: 0, here: 0 };

  return (
    <Dialog
      open={machine !== null}
      title={t('linked.unlink.title', { name })}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t('linked.cancel')}</Button>
          <Button
            kind="danger"
            loading={busy}
            disabled={mustWait}
            onClick={async () => {
              if (!machine) return;
              const isDone = await run(() => service.unlink(machine.id), { conflict: 'linked.unlink.moving' });
              // Also after a refusal: it can have come back just before.
              void reload();
              if (isDone) onClose();
            }}
          >
            {t('linked.unlink.action')}
          </Button>
        </>
      }
    >
      <div className={cssClasses.ends}>
        {/* Always there, so that a screen reader notices when it comes back. */}
        <div role="status">{mustWait && <p>{t('linked.unlink.wait', { projects: namesOf(released), name })}</p>}</div>
        {!mustWait && coming.length > 0 && <p>{t('linked.unlink.coming', { projects: namesOf(coming), name })}</p>}
        {!mustWait && given.length > 0 && (
          <>
            <p>
              {t('mainComputer.given.not_there', { projects: namesOf(given), name })} {t(`mainComputer.given.${state === 'version_mismatch' ? 'update' : 'turn_on'}`, { name })}
            </p>
            <p className={cssClasses.warning}>{t('mainComputer.recover.only', { name })}</p>
            <p>{t('mainComputer.given.back')}</p>
          </>
        )}
        <p>{t('linked.unlink.ends')}</p>
        <ul>
          {there > 0 && <li>{t('linked.unlink.there', { count: there, name })}</li>}
          {here > 0 && <li>{t('linked.unlink.here', { count: here, name })}</li>}
          {there + here === 0 && <li>{t('linked.unlink.both_ways', { name })}</li>}
        </ul>
        <p>{t('linked.unlink.copies', { name })}</p>
        {machine?.state !== 'connected' && <p>{t('linked.unlink.offline', { name })}</p>}
        <p>{t('linked.unlink.stays', { name })}</p>
      </div>
    </Dialog>
  );
}

function Machine({ machine, isLocal, onLend, onUnlink }: { machine: MachineView; isLocal: boolean; onLend: () => void; onUnlink: () => void }) {
  const { t } = useTranslation();
  const system = useSystem();
  const { name, state, lending, offer, running, version, lastSeenAt } = machine;
  const parts = partsOf(machine);
  const isOnline = state === 'connected';
  const offered = offeredBy(machine);

  return (
    <li className={cssClasses.machine}>
      <Row
        label={
          <span className={cssClasses.title}>
            <span>{name}</span>
            {parts.map(part => (
              <Badge key={part} tone="accent">
                {t(`linked.list.${part}`)}
              </Badge>
            ))}
            {parts.length === 0 && state !== 'key_copied' && <Badge>{t('linked.list.nothing_shared')}</Badge>}
          </span>
        }
        hint={
          <span className={cssClasses.facts}>
            <StatusMark tone={isOnline ? 'ok' : state === 'offline' ? 'off' : 'warn'} label={t(isOnline ? 'linked.list.online' : 'linked.list.offline')} />
            {!isOnline && <span>{lastSeenAt === null ? t('linked.list.never_seen') : t('linked.list.seen', { time: formatDateTime(lastSeenAt) })}</span>}
            <span>{t(`linked.list.system.${machine.system}`)}</span>
            <span>{t('linked.list.version', { version })}</span>
          </span>
        }
      >
        {isLocal && state !== 'key_copied' && (
          <Button size="sm" kind="danger" aria-label={t('linked.unlink.name', { name })} onClick={onUnlink}>
            {t('linked.unlink.action')}
          </Button>
        )}
      </Row>
      {state === 'version_mismatch' && (
        <p className={shared.warning}>{system ? t('linked.list.mismatch', { there: version, here: system.version }) : t('linked.list.mismatch_plain')}</p>
      )}
      {state === 'key_copied' ? (
        <p className={shared.warning}>{t('linked.list.copied', { name })}</p>
      ) : (
        <>
          <Row
            label={t('linked.list.lends', { name })}
            hint={
              <>
                {t(`linked.list.lends_hint.${lending.mode}`, { name, count: lending.slots })}
                {running.here > 0 && ` ${t('linked.list.running_here', { count: running.here })}`}
              </>
            }
          >
            {isLocal && (
              <Button size="sm" aria-label={t('linked.list.change_name', { name })} onClick={onLend}>
                {t('linked.list.change')}
              </Button>
            )}
          </Row>
          <Row
            label={t('linked.list.offers', { name })}
            hint={
              <>
                {t(`linked.list.offers_hint.${offer ? offered : 'unknown'}`, { name, count: offer?.slots })}
                {offered !== 'off' && ` ${t('linked.list.offers_projects', { name })}`}
                {running.there > 0 && ` ${t('linked.list.running_there', { count: running.there })}`}
              </>
            }
          />
        </>
      )}
    </li>
  );
}

/** Every linked computer, with what each does for the other. What this one does is chosen only here, on the PC itself. */
export function Machines({ machines, isLocal, linkSlots }: Machines.Props) {
  const { t } = useTranslation();
  const [lendingTo, setLendingTo] = React.useState<Id | null>(null);
  const [leaving, setLeaving] = React.useState<Id | null>(null);
  // By id, so that a dialog follows what changes and closes when the computer is gone.
  const byId = (id: Id | null) => linkedMachines(machines).find(machine => machine.id === id) ?? null;
  const borrower = byId(lendingTo);

  if (machines.length === 0) return null;
  return (
    <Group title={t('linked.list.title')}>
      <ul className={cssClasses.list}>
        {machines.map(machine => (
          <Machine key={machine.id} machine={machine} isLocal={isLocal} onLend={() => setLendingTo(machine.id)} onUnlink={() => setLeaving(machine.id)} />
        ))}
      </ul>
      {borrower && (
        <Lending
          key={borrower.id}
          machine={borrower}
          others={linkedMachines(machines).filter(({ id, lending }) => id !== borrower.id && lending.mode !== 'off')}
          linkSlots={linkSlots}
          onClose={() => setLendingTo(null)}
        />
      )}
      <Unlink machine={byId(leaving)} onClose={() => setLeaving(null)} />
    </Group>
  );
}

export namespace Machines {
  export interface Props {
    /** Without unlinked ones. */
    machines: readonly MachineView[];
    isLocal: boolean;
    /** What all of them together get here. Null while it isn't known. */
    linkSlots: number | null;
  }
}
