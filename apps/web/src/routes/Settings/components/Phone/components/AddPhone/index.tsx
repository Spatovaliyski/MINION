import type { DeviceView } from '@orc/contracts';
import { CopyButton } from 'components/CopyButton';
import { Group } from 'components/Group';
import { QrCode } from 'components/QrCode';
import { Button } from 'components/ui/Button';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import shared from '../../../shared.scss';
import { PhoneService } from '../../PhoneService';
import { usePairing } from '../../usePairing';
import cssClasses from './AddPhone.scss';

/** Tailscale on the phone first, then a code to scan. */
export function AddPhone({ host, refetchDevices }: AddPhone.Props) {
  const { t } = useTranslation();
  const [service] = React.useState(() => new PhoneService());
  const { pairing, secondsLeft, added, busy, create } = usePairing(
    { make: () => service.createPairing(host), cancel: () => service.cancelPairing() },
    refetchDevices,
  );
  const live = pairing && secondsLeft > 0 ? pairing : null;

  return (
    <Group title={t('phone.add.title')}>
      <div className={shared.block}>
        <p>
        {t('phone.add.install')}{' '}
          <a href="https://tailscale.com/download" target="_blank" rel="noreferrer">
            {t('phone.download')}
          </a>
        </p>
        <p>{t('phone.add.scan')}</p>
        {live && (
          <div className={cssClasses.code}>
            <QrCode value={live.url} label={t('phone.add.qr')} />
            <div className={cssClasses.about}>
              <p className={cssClasses.hint}>{t('phone.add.left', { count: secondsLeft })}</p>
              <p className={cssClasses.hint}>{t('phone.add.address')}</p>
              <div className={cssClasses.address}>
                <span>{live.url}</span>
                <CopyButton text={live.url} label={t('phone.add.copy')} />
              </div>
            </div>
          </div>
        )}
        {/* Announced, because both happen by themselves while the eyes are on the phone. */}
        <div role="status">
          {pairing && !live && <p>{t('phone.add.expired')}</p>}
          {added && <p className={cssClasses.added}>{t('phone.add.added', { name: added.name })}</p>}
        </div>
        <Button kind={live ? 'secondary' : 'primary'} loading={busy} onClick={() => void create()}>
          {t(pairing || added ? 'phone.add.again' : 'phone.add.show')}
        </Button>
      </div>
    </Group>
  );
}

export namespace AddPhone {
  export interface Props {
    /** The name the phone opens. */
    host: string;
    refetchDevices: () => Promise<DeviceView[] | null>;
  }
}
