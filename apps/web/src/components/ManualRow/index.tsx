import { MANUAL_TASK, type BrainStatus } from '@orc/contracts';
import { Row } from 'components/Row';
import { Button } from 'components/ui/Button';
import { useFilledTask } from 'hooks/useFilledTask';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { ProjectData } from 'utils/liveViews';

/** Null: nothing to offer, because there is no code to write a manual from. */
const TEXTS: Record<NonNullable<BrainStatus['manual']>, { label: string; hint: string; action: string } | null> = {
  missing: { label: 'manual.missing', hint: 'manual.missing_hint', action: 'manual.write' },
  written: { label: 'manual.written', hint: 'manual.written_hint', action: 'manual.renew' },
  no_code: null,
};

/** Has an agent write the project's manual, or renew it. Shows nothing before the index knows whether there is one. */
export function ManualRow({ data }: ManualRow.Props) {
  const { t } = useTranslation();
  const openTask = useFilledTask(data.project.id);
  const hintId = React.useId();
  const texts = data.brain.manual && TEXTS[data.brain.manual];
  if (!texts) return null;

  return (
    <Row label={t(texts.label)} hint={t(texts.hint)} hintId={hintId}>
      <Button aria-describedby={hintId} onClick={() => openTask(MANUAL_TASK)}>
        {t(texts.action)}
      </Button>
    </Row>
  );
}

export namespace ManualRow {
  export interface Props {
    data: Pick<ProjectData, 'project' | 'brain'>;
  }
}
