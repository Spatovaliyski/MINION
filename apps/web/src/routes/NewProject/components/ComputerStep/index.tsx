import { Group } from 'components/Group';
import { ProgramList } from 'components/ProgramList';
import { Button } from 'components/ui/Button';
import { Skeleton } from 'components/ui/Skeleton';
import type { useSetup } from 'hooks/useSetup';
import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Step } from '../Step';
import cssClasses from './ComputerStep.scss';

/** Whether the PC has Git. The programs of the agents come with the account, in the next step. */
export function ComputerStep({ computer, onNext, ...step }: ComputerStep.Props) {
  const { t } = useTranslation();
  const { setup, loading, refetch } = computer;
  const state = () => {
    if (!setup) return t(loading ? 'setup.checking' : 'setup.check_failed');
    return t(setup.ready ? 'setup.ready' : 'setup.need_git');
  };

  return (
    <Step
      {...step}
      note={<span role="status">{state()}</span>}
      action={
        <Button size="lg" kind="primary" disabled={!setup?.ready || loading} onClick={onNext}>
          {t('setup.next')}
        </Button>
      }
    >
      {!setup && loading && <Skeleton shape="block" />}
      {setup && (
        <Group>
          <ProgramList programs={setup.programs.filter(program => program.name === 'git')} />
        </Group>
      )}
      <div className={cssClasses.again}>
        <Button size="sm" kind="ghost" icon={<RefreshCw aria-hidden />} loading={loading} onClick={refetch}>
          {t('setup.check_again')}
        </Button>
      </div>
    </Step>
  );
}

export namespace ComputerStep {
  export interface Props extends Pick<Step.Props, 'heading' | 'isMoved'> {
    computer: ReturnType<typeof useSetup>;
    onNext: () => void;
  }
}
