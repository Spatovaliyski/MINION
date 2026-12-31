import { Group } from 'components/Group';
import { Row } from 'components/Row';
import { TextField } from 'components/ui/TextField';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import cssClasses from '../shared.scss';

/** Name and the hourly limit. They belong to the page's form, which its save bar submits. */
export function General({ titleId, formId, name, turns, isNameValid, isCountValid, onName, onTurns }: General.Props) {
  const { t } = useTranslation();
  const turnsHintId = React.useId();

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
    onName: (name: string) => void;
    onTurns: (turns: string) => void;
  }
}
