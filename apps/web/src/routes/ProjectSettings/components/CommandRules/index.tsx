import type { CommandRule, ProjectView } from '@orc/contracts';
import { Row } from 'components/Row';
import { Button } from 'components/ui/Button';
import { Skeleton } from 'components/ui/Skeleton';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from 'utils/dateFormat';
import { useCommandRules } from '../../hooks/useCommandRules';
import shared from '../shared.scss';
import cssClasses from './CommandRules.scss';

// The command was written by an agent, so it is shown as plain text and never as markup.
function Rule({ rule, busy, onDelete }: { rule: CommandRule; busy: boolean; onDelete: () => void }) {
  const { t } = useTranslation();
  const id = React.useId();
  const [buttonId, commandId, factsId] = [`${id}button`, `${id}command`, `${id}facts`];

  return (
    <li className={cssClasses.rule}>
      <pre id={commandId} className={cssClasses.command}>
        {rule.command}
      </pre>
      <div className={cssClasses.about}>
        <div id={factsId} className={cssClasses.facts}>
          <span>{t(`projectSettings.commands.shell.${rule.shell}`)}</span>
          {rule.folder && <span>{t('projectSettings.commands.folder', { folder: rule.folder })}</span>}
          <span>{t('projectSettings.commands.since', { time: formatDateTime(rule.createdAt) })}</span>
        </div>
        {/* Named by the rule it belongs to, which tells the buttons apart. */}
        <Button id={buttonId} size="sm" kind="danger" disabled={busy} aria-labelledby={`${buttonId} ${commandId} ${factsId}`} onClick={onDelete}>
          {t('projectSettings.commands.delete')}
        </Button>
      </div>
    </li>
  );
}

/** What runs without asking. Deleting works from every device, as it only makes the project stricter. */
export function CommandRules({ project }: CommandRules.Props) {
  const { t } = useTranslation();
  const { rules, loading, error, removing, refetch, remove } = useCommandRules(project.id);

  return (
    <div role="group" aria-label={t('projectSettings.commands.title')}>
      <Row
        label={t('projectSettings.commands.title')}
        hint={rules && t(rules.length === 0 ? 'projectSettings.commands.none' : 'projectSettings.commands.intro')}
      />
      {!rules && loading && <Skeleton shape="row" />}
      {error && (
        <div className={cssClasses.failed}>
          <p className={shared.failure} role="alert">
            {t('projectSettings.commands.failed')}
          </p>
          <Button size="sm" onClick={refetch}>
            {t('projectSettings.commands.again')}
          </Button>
        </div>
      )}
      {rules && rules.length > 0 && (
        <ul className={cssClasses.list}>
          {rules.map(rule => (
            <Rule key={rule.id} rule={rule} busy={removing} onDelete={() => void remove(rule.id)} />
          ))}
        </ul>
      )}
    </div>
  );
}

export namespace CommandRules {
  export interface Props {
    project: ProjectView;
  }
}
