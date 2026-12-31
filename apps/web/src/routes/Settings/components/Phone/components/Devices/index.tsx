import type { DeviceView } from '@orc/contracts';
import { Group } from 'components/Group';
import { Row } from 'components/Row';
import { Badge } from 'components/ui/Badge';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { Skeleton } from 'components/ui/Skeleton';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from 'utils/dateFormat';
import shared from '../../../shared.scss';
import type { useDevices } from '../../useDevices';
import cssClasses from './Devices.scss';

/** Every paired device on the PC; on a phone only the phone itself. */
export function Devices({ devices, isLocal }: Devices.Props) {
  const { t } = useTranslation();
  const { currentId, error, removing, refetch, remove } = devices;
  const [leaving, setLeaving] = React.useState<DeviceView | null>(null);
  const shown = devices.devices?.filter(device => isLocal || device.id === currentId);

  return (
    <Group title={t(isLocal ? 'phone.devices.title' : 'phone.devices.this')}>
      {!shown && !error && <Skeleton shape="row" />}
      {error && (
        <Row label={<span role="alert">{t('phone.devices.load_failed')}</span>}>
          <Button size="sm" onClick={() => void refetch()}>
            {t('phone.check')}
          </Button>
        </Row>
      )}
      {shown && shown.length > 0 && (
        <ul className={cssClasses.list}>
          {shown.map(device => (
            <li key={device.id} className={cssClasses.device}>
              <Row
                label={
                  <span className={cssClasses.title}>
                    <span>{device.name}</span>
                    <Badge>{t(device.kind === 'local' ? 'phone.devices.pc' : 'phone.devices.phone')}</Badge>
                    {isLocal && device.id === currentId && <Badge tone="accent">{t('phone.devices.this')}</Badge>}
                  </span>
                }
                hint={
                  <span className={cssClasses.facts}>
                    <span>{`${t('phone.devices.added')} ${formatDateTime(device.createdAt)}`}</span>
                    <span>{`${t('phone.devices.seen')} ${formatDateTime(device.lastSeenAt)}`}</span>
                  </span>
                }
              >
                {/* This browser is unpaired under Settings > This computer, which leaves the app properly. */}
                {isLocal && device.id !== currentId && (
                  <Button size="sm" kind="danger" aria-label={t('phone.devices.remove_name', { name: device.name })} onClick={() => setLeaving(device)}>
                    {t('phone.devices.remove')}
                  </Button>
                )}
              </Row>
            </li>
          ))}
        </ul>
      )}
      <Dialog
        open={leaving !== null}
        title={t('phone.devices.remove')}
        onClose={() => setLeaving(null)}
        actions={
          <>
            <Button onClick={() => setLeaving(null)}>{t('phone.devices.cancel')}</Button>
            <Button
              kind="danger"
              loading={removing}
              onClick={async () => {
                if (leaving && (await remove(leaving.id))) setLeaving(null);
              }}
            >
              {t('phone.devices.remove')}
            </Button>
          </>
        }
      >
        <p>{t('phone.devices.question', { name: leaving?.name })}</p>
      </Dialog>
    </Group>
  );
}

export namespace Devices {
  export interface Props {
    devices: ReturnType<typeof useDevices>;
    isLocal: boolean;
  }
}
