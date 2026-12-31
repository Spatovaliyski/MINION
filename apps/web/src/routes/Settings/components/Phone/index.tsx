import { APP_NAME } from '@orc/contracts';
import { Group } from 'components/Group';
import { Row } from 'components/Row';
import { Skeleton } from 'components/ui/Skeleton';
import { useEnvironment } from 'hooks/useEnvironment';
import { useTranslation } from 'react-i18next';
import shared from '../shared.scss';
import { AddPhone } from './components/AddPhone';
import { Devices } from './components/Devices';
import { Setup } from './components/Setup';
import cssClasses from './Phone.scss';
import { useDevices } from './useDevices';
import { usePhoneAccess } from './usePhoneAccess';

/** What only the PC may do: the `local` routes, and the merge policy rule. */
const PC_ONLY = ['accounts', 'projects', 'access', 'devices', 'machine'] as const;

/** Settings > Phone: setting it up on the PC; on a phone, how things stand for this phone. */
export function Phone() {
  const { t } = useTranslation();
  const { isLocal } = useEnvironment();
  const phone = usePhoneAccess();
  const devices = useDevices();

  if (isLocal === null) return <Skeleton shape="block" />;
  const host = phone.access?.state === 'on' ? phone.access.host : null;

  return (
    <>
      <Setup phone={phone} isLocal={isLocal} />
      {isLocal && host && <AddPhone key={host} host={host} refetchDevices={devices.refetch} />}
      <Devices devices={devices} isLocal={isLocal} />
      {!isLocal && (
        <Group title={t('phone.home.title')}>
          <p className={shared.text}>{t('phone.home.iphone')}</p>
          <p className={shared.text}>{t('phone.home.android')}</p>
        </Group>
      )}
      <Group title={t(isLocal ? 'phone.cant.title' : 'phone.only_pc')} description={isLocal ? undefined : t('phone.only_pc_hint', { app: APP_NAME })}>
        {!isLocal && <Row label={t('phone.cant.title')} />}
        <div className={shared.block}>
          <ul className={cssClasses.list}>
            {PC_ONLY.map(item => (
              <li key={item}>{t(`phone.cant.${item}`)}</li>
            ))}
          </ul>
        </div>
      </Group>
    </>
  );
}
