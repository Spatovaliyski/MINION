import { Group } from 'components/Group';
import { Row } from 'components/Row';
import { Switch } from 'components/ui/Switch';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from '../shared.scss';
import { useNoticeSetting } from './useNoticeSetting';

/** Whether this device tells the owner through the system, also when the app is out of sight. */
export function Notifications() {
  const { t } = useTranslation();
  const { channel, isOn, isBlocked, isFailed, busy, set } = useNoticeSetting();
  const id = React.useId();
  const hintId = React.useId();

  return (
    <Group title={t('notices.setting.title')} description={t('notices.setting.hint')}>
      {channel === 'none' ? (
        <p className={cssClasses.text}>{t('notices.setting.unsupported')}</p>
      ) : (
        <Row label={t('notices.setting.label')} hint={t(`notices.setting.${channel}_hint`)} htmlFor={id} hintId={hintId}>
          <Switch
            hideLabel
            id={id}
            describedBy={hintId}
            label={t('notices.setting.label')}
            checked={isOn}
            disabled={busy || isBlocked}
            onChange={next => void set(next)}
          />
        </Row>
      )}
      {isBlocked && <p className={cssClasses.warning}>{t('notices.setting.blocked')}</p>}
      {isFailed && (
        <p className={cssClasses.warning} role="alert">
          {t('notices.setting.failed')}
        </p>
      )}
    </Group>
  );
}
