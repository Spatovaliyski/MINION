import { Group } from 'components/Group';
import { Row } from 'components/Row';
import { Switch } from 'components/ui/Switch';
import { TextField } from 'components/ui/TextField';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from '../shared.scss';

/** Name and the hourly limit belong to the page's form, which its save bar submits. The switch counts at once. */
export function General({ titleId, formId, name, turns, isNameValid, isCountValid, hasTodos, busy, onName, onTurns, onTodos }: General.Props) {
  const { t } = useTranslation();
  const turnsHintId = React.useId();
  const todosId = React.useId();
  const todosHintId = React.useId();

  return (
    <Group titleId={titleId} title={t('projectSettings.general.title')}>
      <Row className={cssClasses.short} label={t('projectSettings.general.name')}>
        <TextField
          className={cssClasses.field}
          form={formId}
          label={t('projectSettings.general.name')}
          hideLabel
          maxLength={60}
          error={isNameValid ? undefined : t('projectSettings.general.name_missing')}
          value={name}
          onChange={event => onName(event.target.value)}
        />
      </Row>
      <Row label={t('projectSettings.general.turns')} hint={t('projectSettings.general.turns_hint')} hintId={turnsHintId}>
        <TextField
          className={cssClasses.number}
          aria-describedby={turnsHintId}
          form={formId}
          label={t('projectSettings.general.turns')}
          hideLabel
          error={isCountValid ? undefined : t('projectSettings.general.turns_range')}
          type="number"
          inputMode="numeric"
          min={1}
          max={1000}
          value={turns}
          onChange={event => onTurns(event.target.value)}
        />
      </Row>
      <Row label={t('projectSettings.general.todos')} htmlFor={todosId} hint={t('projectSettings.general.todos_hint')} hintId={todosHintId}>
        <Switch label={t('projectSettings.general.todos')} hideLabel id={todosId} describedBy={todosHintId} checked={hasTodos} disabled={busy} onChange={onTodos} />
      </Row>
    </Group>
  );
}

export namespace General {
  export interface Props {
    titleId: string;
    formId: string;
    name: string;
    turns: string;
    isNameValid: boolean;
    isCountValid: boolean;
    hasTodos: boolean;
    busy: boolean;
    onName: (name: string) => void;
    onTurns: (turns: string) => void;
    onTodos: (hasTodos: boolean) => void;
  }
}
