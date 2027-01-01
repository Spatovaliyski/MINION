import { CONFIG_FILE, type ProjectView } from '@orc/contracts';
import { Group } from 'components/Group';
import { Badge } from 'components/ui/Badge';
import { Button } from 'components/ui/Button';
import { Skeleton } from 'components/ui/Skeleton';
import { RefreshCw, Terminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { useProjectConfig } from '../../hooks/useProjectFiles';
import cssClasses from '../shared.scss';

const EXAMPLE = `{
  "gates": [
    { "name": "test", "run": "npm test" }
  ]
}`;

/** The gates of the config file, read from the base branch when the page opens. */
export function Checks({ titleId, project, config }: Checks.Props) {
  const { t } = useTranslation();
  const { value, loading, error, refetch } = config;
  const gates = value?.config?.gates ?? [];
  const file = { file: CONFIG_FILE, branch: project.baseBranch };

  return (
    <Group
      titleId={titleId}
      title={t('projectSettings.checks.title')}
      description={t('projectSettings.checks.intro', file)}
      actions={
        <Button size="sm" icon={<RefreshCw aria-hidden />} loading={loading} onClick={refetch}>
          {t('projectSettings.checks.again')}
        </Button>
      }
    >
      {!value && loading && <Skeleton shape="row" />}
      {error && <p className={cssClasses.error}>{t('projectSettings.checks.failed')}</p>}
      {value?.error && (
        <p className={cssClasses.error}>
          {t('projectSettings.checks.broken', file)} {value.error}
        </p>
      )}
      {gates.length > 0 && (
        <ul className={cssClasses.gates}>
          {gates.map(gate => (
            <li key={gate.name}>
              <Terminal size={14} strokeWidth={1.75} aria-hidden />
              <span className={cssClasses.name}>{gate.name}</span>
              <code>{gate.run}</code>
              {!gate.beforeReview && <Badge>{t('projectSettings.checks.late')}</Badge>}
            </li>
          ))}
        </ul>
      )}
      {gates.length > 0 && <p className={cssClasses.note}>{t('projectSettings.checks.risk')}</p>}
      {value && !value.error && gates.length === 0 && (
        <div className={cssClasses.text}>
          <p className={cssClasses.warn}>{t(value.found ? 'projectSettings.checks.none' : 'projectSettings.checks.no_file', file)}</p>
          <p>{t('projectSettings.checks.example', file)}</p>
          <pre className={cssClasses.code} tabIndex={0}>
            {EXAMPLE}
          </pre>
        </div>
      )}
    </Group>
  );
}

export namespace Checks {
  export interface Props {
    titleId: string;
    project: ProjectView;
    config: ReturnType<typeof useProjectConfig>;
  }
}
