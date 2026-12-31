import type { TaskView } from '@orc/contracts';
import { Switch } from 'components/ui/Switch';
import { useAction } from 'hooks/useAction';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { TasksService } from 'services/Tasks';

/** Lets the Manager push the work of one task, once. It counts at once and can be taken back until it is used. */
export function PushSwitch({ task, disabled }: PushSwitch.Props) {
  const { t } = useTranslation();
  const { busy, run } = useAction();
  const [tasks] = React.useState(() => new TasksService());
  return (
    <Switch
      label={t('push.allow')}
      hint={t('push.allow_hint')}
      checked={task.mayPush}
      disabled={disabled || busy}
      onChange={allowed => void run(() => tasks.setMayPush(task.id, allowed))}
    />
  );
}

export namespace PushSwitch {
  export interface Props {
    task: Pick<TaskView, 'id' | 'mayPush'>;
    disabled: boolean;
  }
}
