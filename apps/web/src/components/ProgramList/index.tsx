import type { SetupView } from '@orc/contracts';
import { StatusMark } from 'components/StatusMark';
import { ButtonLink } from 'components/ui/Button';
import type { StatusDot } from 'components/ui/StatusDot';
import { ArrowUpRight, Asterisk, GitBranch, Terminal, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import cssClasses from './ProgramList.scss';

type Program = SetupView['programs'][number];

const TONES: Record<Program['status'], StatusDot.Tone> = { ok: 'ok', missing: 'off', too_old: 'warn', broken: 'danger' };

// The agents have the glyphs of their provider tiles.
const ICONS: Record<Program['name'], LucideIcon> = { git: GitBranch, claude: Asterisk, codex: Terminal };

/** The programs the PC has, and where to get the ones it lacks. */
export function ProgramList({ programs }: ProgramList.Props) {
  const { t } = useTranslation();

  const detail = ({ status, version, minVersion }: Program): string | null => {
    if (status === 'too_old') return t('setup.program_detail.too_old', { version, minVersion });
    if (status === 'broken') return t('setup.program_detail.broken');
    return status === 'ok' ? version && t('setup.version', { version }) : null;
  };

  return (
    <ul className={cssClasses.programs}>
      {programs.map(program => {
        const { name, status, installUrl } = program;
        const Icon = ICONS[name];
        const line = detail(program);
        return (
          <li key={name} className={cssClasses.program}>
            <Icon className={cssClasses.icon} size={16} strokeWidth={1.75} aria-hidden />
            <span className={cssClasses.text}>
              <span className={cssClasses.name}>{t(`setup.program.${name}`)}</span>
              {line && <span className={cssClasses.detail}>{line}</span>}
            </span>
            <StatusMark tone={TONES[status]} label={t(`setup.program_status.${status}`)} />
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
  }
}
