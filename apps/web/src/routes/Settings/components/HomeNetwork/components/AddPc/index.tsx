import { HOME_CERTIFICATE_PATH, type DeviceView, type HomeNetwork } from '@orc/contracts';
import { Group } from 'components/Group';
import { Button } from 'components/ui/Button';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import shared from '../../../shared.scss';
import { usePairing } from '../../../Phone/usePairing';
import { HomeNetworkService } from '../../HomeNetworkService';
import cssClasses from './AddPc.scss';

const minutes = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** Trust first, then the code: typed past a warning, it could go to somebody else in the network. */
export function AddPc({ certificate, refetchDevices }: AddPc.Props) {
  const { t } = useTranslation();
  const [service] = React.useState(() => new HomeNetworkService());
  const { pairing, secondsLeft, added, busy, create } = usePairing(
    { make: () => service.createPairing(), cancel: () => service.cancelPairing() },
    refetchDevices,
  );
  const live = pairing && secondsLeft > 0 ? pairing : null;

  return (
    <Group title={t('homeNetwork.add.title')}>
      <div className={shared.block}>
        <ol className={cssClasses.steps} aria-label={t('homeNetwork.add.steps')}>
          <li>
            <p>{t('homeNetwork.add.file')}</p>
            <a href={HOME_CERTIFICATE_PATH} download>
              {t('homeNetwork.add.save')}
            </a>
          </li>
          <li>
            <p>{t('homeNetwork.add.trust')}</p>
            <p>{t('homeNetwork.add.compare')}</p>
            <dl className={cssClasses.fingerprints}>
              <dt>{t('homeNetwork.add.fingerprint')}</dt>
              <dd>{certificate.sha1.replaceAll(':', ' ')}</dd>
              <dt>{t('homeNetwork.add.fingerprint_long')}</dt>
              <dd>{certificate.sha256.replaceAll(':', ' ')}</dd>
            </dl>
          </li>
          <li>
            <p>{t('homeNetwork.add.open')}</p>
            <p>{t('homeNetwork.add.secure')}</p>
          </li>
          <li>
            <p>{t('homeNetwork.add.type')}</p>
            {live && (
              <>
                <p className={cssClasses.code}>{live.code}</p>
                <p className={cssClasses.hint}>{t('homeNetwork.add.left', { time: minutes(secondsLeft) })}</p>
              </>
            )}
            {/* Announced, because both happen by themselves while the owner is at the other PC. */}
            <div role="status">
              {pairing && !live && <p>{t('homeNetwork.add.expired')}</p>}
              {added && <p className={cssClasses.added}>{t('homeNetwork.add.added', { name: added.name })}</p>}
            </div>
            <Button kind={live ? 'secondary' : 'primary'} loading={busy} onClick={() => void create()}>
              {t(pairing || added ? 'homeNetwork.add.again' : 'homeNetwork.add.show')}
            </Button>
          </li>
        </ol>
      </div>
    </Group>
  );
}

export namespace AddPc {
  export interface Props {
    certificate: NonNullable<HomeNetwork['certificate']>;
    refetchDevices: () => Promise<DeviceView[] | null>;
  }
}
