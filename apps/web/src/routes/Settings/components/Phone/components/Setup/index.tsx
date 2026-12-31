import { APP_NAME, type PhoneAccess } from '@orc/contracts';
import classnames from 'classnames';
import { Group } from 'components/Group';
import { Row } from 'components/Row';
import { StatusMark } from 'components/StatusMark';
import { Button } from 'components/ui/Button';
import { Skeleton } from 'components/ui/Skeleton';
import { Spinner } from 'components/ui/Spinner';
import { Check, ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { paths } from 'utils/paths';
import shared from '../../../shared.scss';
import type { usePhoneAccess } from '../../usePhoneAccess';
import cssClasses from './Setup.scss';

const DOWNLOAD_URL = 'https://tailscale.com/download';
const STEPS = ['install', 'sign_in', 'https', 'turn_on'] as const;

interface Next {
  /** The one step to do now, as an index into STEPS. */
  step: number;
  /** How many of the first steps this state proves to be done. */
  done: number;
  link?: (access: PhoneAccess) => { href: string; label: string } | null;
}

const download = (access: PhoneAccess) => ({ href: access.actionUrl ?? DOWNLOAD_URL, label: access.actionUrl ? 'phone.open_page' : 'phone.download' });
const action = (access: PhoneAccess) => (access.actionUrl ? { href: access.actionUrl, label: 'phone.open_page' } : null);

// `off` and `failed` say nothing about Tailscale, so they tick no step.
const NEXT: Record<Exclude<PhoneAccess['state'], 'on'>, Next> = {
  off: { step: 3, done: 0 },
  not_installed: { step: 0, done: 0, link: download },
  signed_out: { step: 1, done: 1, link: download },
  needs_https: { step: 2, done: 2, link: action },
  route_taken: { step: 3, done: 3, link: action },
  checking: { step: 3, done: 3 },
  failed: { step: 3, done: 0, link: action },
};

function Steps({ access, busy, onCheck }: { access: PhoneAccess; busy: boolean; onCheck: () => void }) {
  const { t } = useTranslation();
  if (access.state === 'on') return null;
  const { step, done, link } = NEXT[access.state];
  const target = link?.(access);

  return (
    <ol className={cssClasses.steps} aria-label={t('phone.steps')}>
      {STEPS.map((name, index) => (
        <li key={name} className={classnames(cssClasses.step, index === step && cssClasses.current)} aria-current={index === step ? 'step' : undefined}>
          <span className={classnames(cssClasses.mark, index < done && cssClasses.ticked)} aria-hidden>
            {index < done ? <Check size={14} strokeWidth={2.5} /> : index + 1}
          </span>
          <div className={cssClasses.body}>
            <span className={cssClasses.name}>{t(`phone.step.${name}`)}</span>
            {index < done && <span className={cssClasses.hidden}>{t('phone.done')}</span>}
            {index === step && (
              <div className={cssClasses.detail}>
                <p role="status">{t(`phone.state.${access.state}`, { app: APP_NAME })}</p>
                {access.note && <p className={cssClasses.note}>{access.note}</p>}
                <div className={cssClasses.actions}>
                  {target && (
                    <a className={cssClasses.link} href={target.href} target="_blank" rel="noreferrer">
                      {t(target.label)}
                      <ExternalLink size={14} strokeWidth={1.75} aria-hidden />
                    </a>
                  )}
                  {access.state === 'checking' ? (
                    <Spinner />
                  ) : (
                    <Button kind="primary" size="sm" loading={busy} onClick={onCheck}>
                      {t(access.state === 'off' ? 'phone.turn_on' : 'phone.check')}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** The one thing to do next, or the address once phones can get in. */
export function Setup({ phone, isLocal }: Setup.Props) {
  const { t } = useTranslation();
  const { access, error, busy, reload, turnOn, turnOff } = phone;
  const isOn = access?.state === 'on';
  // In every other state the PC still wants phone access and keeps trying, so it can be taken back.
  const canTurnOff = access !== null && access.state !== 'off';

  return (
    <Group>
      {!access && !error && <Skeleton shape="row" />}
      {error && (
        <Row label={<span role="alert">{t('phone.load_failed')}</span>}>
          <Button size="sm" onClick={() => void reload()}>
            {t('phone.check')}
          </Button>
        </Row>
      )}
      {isOn && (
        <Row
          label={<span role="status">{t('phone.state.on', { app: APP_NAME })}</span>}
          hint={access.host && <span className={cssClasses.address}>https://{access.host}</span>}
        >
          <StatusMark tone="ok" label={t('phone.on')} />
          {isLocal && (
            <Button size="sm" loading={busy} onClick={() => void turnOn()}>
              {t('phone.check')}
            </Button>
          )}
        </Row>
      )}
      {access && !isOn && isLocal && <Steps access={access} busy={busy} onCheck={() => void turnOn()} />}
      {access && !isOn && !isLocal && <p className={shared.text}>{t('phone.only_pc')}</p>}
      {isLocal && canTurnOff && (
        <Row label={t('phone.title')} hint={t('phone.turn_off_hint')}>
          <Button size="sm" disabled={busy} onClick={() => void turnOff()}>
            {t('phone.turn_off')}
          </Button>
        </Row>
      )}
      <p className={shared.text}>
        {t('phone.awake')}{' '}
        <Link className={cssClasses.awake} to={paths.settings}>
          {t('phone.awake_link')}
        </Link>
      </p>
    </Group>
  );
}

export namespace Setup {
  export interface Props {
    phone: ReturnType<typeof usePhoneAccess>;
    /** Only the PC gets the steps and the switches. */
    isLocal: boolean;
  }
}
