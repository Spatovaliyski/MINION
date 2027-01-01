import type { Id } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import type { useErrorToast } from 'hooks/useErrorToast';
import { useMachines } from 'hooks/useMachines';
import { useToast } from 'hooks/useToast';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { LinkService } from 'services/Link';

/**
 * The owner's decisions about the main computer of a project. Each resolves false when it failed, after telling
 * the user. How a move goes on comes from `useMachines`, which each of them reads again.
 */
export const useMainComputer: () => {
  busy: boolean;
  propose: (projectId: Id, machineId: Id) => Promise<boolean>;
  accept: (handoverId: Id, folder: string) => Promise<boolean>;
  /** Also declines one that was proposed here. */
  stop: (handoverId: Id) => Promise<boolean>;
  /** Of a copy that waits here for a computer that is gone. */
  take: (handoverId: Id, name: string) => Promise<boolean>;
  /** Deletes all copies of that computer that wait here, and unlinks it. */
  deleteWaiting: (machineId: Id) => Promise<boolean>;
  confirmArrival: (handoverId: Id) => Promise<boolean>;
  recover: (projectId: Id, name: string) => Promise<boolean>;
  choose: (projectId: Id, main: 'here' | 'there') => Promise<boolean>;
} = () => {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const { busy, run } = useAction();
  const { reload } = useMachines();
  const [service] = React.useState(() => new LinkService());

  const attempt = async (action: () => Promise<void>, messages: useErrorToast.Messages, done?: string) => {
    const isDone = (await run(action, messages)) !== null;
    if (isDone && done) addToast({ kind: 'success', message: t(done) });
    // Also after a refusal: then things are not as they were on screen.
    void reload();
    return isDone;
  };

  return {
    busy,
    propose: (projectId, machineId) => attempt(() => service.propose(projectId, machineId), { conflict: 'mainComputer.choose.conflict', rule_broken: 'mainComputer.choose.conflict' }),
    accept: (handoverId, folder) =>
      attempt(
        () => service.accept(handoverId, folder),
        { conflict: 'mainComputer.proposal.gone', expired: 'mainComputer.proposal.gone', invalid: 'mainComputer.broke.problem.folder', rule_broken: 'mainComputer.broke.problem.folder' },
        'mainComputer.proposal.accepted',
      ),
    stop: handoverId => attempt(() => service.cancelHandover(handoverId), { conflict: 'mainComputer.move.gone' }),
    take: (handoverId, name) =>
      attempt(() => service.take(handoverId, name), { conflict: 'mainComputer.take.conflict', rule_broken: 'mainComputer.take.link_off', invalid: 'mainComputer.take.wrong_name' }, 'mainComputer.take.done'),
    deleteWaiting: machineId => attempt(() => service.unlink(machineId, true), { conflict: 'linked.unlink.moving' }, 'mainComputer.waiting.deleted'),
    confirmArrival: handoverId => attempt(() => service.confirmArrival(handoverId), {}, 'mainComputer.arrived.done'),
    recover: (projectId, name) => attempt(() => service.recoverMain(projectId, name), { conflict: 'mainComputer.recover.conflict', rule_broken: 'mainComputer.recover.conflict' }),
    choose: (projectId, main) => attempt(() => service.chooseMain(projectId, main), {}),
  };
};
