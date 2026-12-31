import type { SetupView } from '@orc/contracts';
import { ProviderTile } from 'components/ProviderTile';
import { StatusMark } from 'components/StatusMark';
import { Button, ButtonLink } from 'components/ui/Button';
import type { StatusDot } from 'components/ui/StatusDot';
import type { useInstall } from 'hooks/useInstall';
import { ArrowUpRight, GitBranch } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import cssClasses from './ProgramList.scss';

type Program = SetupView['programs'][number];

const TONES: Record<Program['status'], StatusDot.Tone> = { ok: 'ok', missing: 'off', too_old: 'warn', broken: 'danger' };

/** The programs the PC has, and how to get the ones it lacks: from MINION where it can, or from their makers. */
export function ProgramList({ programs, installing }: ProgramList.Props) {
  const { t } = useTranslation();

  const detail = ({ status, version, minVersion }: Program): string | null => {
    if (status === 'too_old') return t('setup.program_detail.too_old', { version, minVersion });
    if (status === 'broken') return t('setup.program_detail.broken');
    return status === 'ok' ? version && t('setup.version', { version }) : null;
  };

  return (
    <ul className={cssClasses.programs}>
      {programs.map(program => {
        const { name, status, installUrl, offer } = program;
        const line = detail(program);
        return (
          <li key={name} className={cssClasses.program}>
            {name === 'git' ? <GitBranch className={cssClasses.icon} size={16} strokeWidth={1.75} aria-hidden /> : <ProviderTile provider={name} />}
            <span className={cssClasses.text}>
              <span className={cssClasses.name}>{t(`setup.program.${name}`)}</span>
              {line && <span className={cssClasses.detail}>{line}</span>}
            </span>
            <StatusMark tone={TONES[status]} label={t(`setup.program_status.${status}`)} />
            {offer && installing && !installing.isInstalling && (
              <Button size="sm" kind={status === 'ok' ? 'secondary' : 'primary'} loading={installing.starting} onClick={() => void installing.start(name)}>
                {t(status === 'missing' ? 'agents.install' : 'agents.update')}
              </Button>
            )}
            {status !== 'ok' && (
              <ButtonLink size="sm" href={installUrl}>
                {t('setup.get', { name: t(`setup.program.${name}`) })}
                <ArrowUpRight size={14} strokeWidth={1.75} aria-hidden />
              </ButtonLink>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export namespace ProgramList {
  export interface Props {
    programs: SetupView['programs'];
    /** Only on the PC itself. Without it nothing can be installed from here. */
    installing?: ReturnType<typeof useInstall>;
  }
}
