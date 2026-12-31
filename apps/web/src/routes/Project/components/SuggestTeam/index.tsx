import { MAX_GOAL, MAX_TEAM, PROPOSAL_TIMEOUT_MS, takesOver, type EarlierRole, type NewTeam } from '@orc/contracts';
import { RoleLibrary } from 'components/RoleLibrary';
import { Button } from 'components/ui/Button';
import { Dialog } from 'components/ui/Dialog';
import { Spinner } from 'components/ui/Spinner';
import { TextArea } from 'components/ui/TextArea';
import { Plus } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { TeamProposalsService } from 'services/TeamProposals';
import { PROVIDER_NAMES } from 'utils/accounts';
import { teamOf, type useTeamProposal } from '../../hooks/useTeamProposal';
import { ProjectFacts } from './components/ProjectFacts';
import { SuggestedRole } from './components/SuggestedRole';
import cssClasses from './SuggestTeam.scss';

type Proposing = ReturnType<typeof useTeamProposal>;

/** Before anybody is asked: what was found, what the owner wants, and what asking costs. */
function Question({ found, proposing, onClose }: { found: TeamProposalsService.Scan; proposing: Proposing; onClose: () => void }) {
  const { t } = useTranslation();
  const { scan, branch, account, noAccount } = found;
  const { asking, elsewhere, proposal, goal, setGoal, ask, stop, stopElsewhere, review } = proposing;
  const isEmpty = scan.size === 'empty';
  const canAsk = asking === null && (!isEmpty || goal.trim() !== '');
  const waitingRef = React.useRef<HTMLDivElement>(null);

  // The pressed button can't keep the focus while it is disabled. Not on Stop itself: Enter that is held down would press it.
  React.useEffect(() => {
    if (asking === 'agent') waitingRef.current?.focus();
  }, [asking]);

  return (
    <Dialog
      open
      placement="right-wide"
      title={t('proposal.title')}
      onClose={onClose}
      actions={
        // They stay where they are while an agent is asked, so that a double click meets no other button.
        <>
          {proposal && (
            <Button kind="ghost" disabled={asking !== null} onClick={() => review(true)}>
              {t('proposal.forward')}
            </Button>
          )}
          <Button kind={account ? 'secondary' : 'primary'} loading={asking === 'scan'} disabled={!canAsk} onClick={() => void ask(null)}>
            {t('proposal.from_scan')}
          </Button>
          {account && (
            <Button kind="primary" loading={asking === 'agent'} disabled={!canAsk || elsewhere !== null} onClick={() => void ask(account.id)}>
              {t('proposal.ask', { alias: account.alias })}
            </Button>
          )}
        </>
      }
    >
      <div className={cssClasses.body}>
        <ProjectFacts scan={scan} branch={branch} />
        <TextArea
          label={t(isEmpty ? 'proposal.goal_empty' : 'proposal.goal')}
          hint={t(isEmpty ? 'proposal.goal_empty_hint' : 'proposal.goal_hint')}
          maxLength={MAX_GOAL}
          disabled={asking !== null}
          value={goal}
          onChange={event => setGoal(event.target.value)}
        />
        {account ? (
          <div className={cssClasses.hint}>
            <p>{t(account.auth === 'api_key' ? 'proposal.billed' : 'proposal.quota', { alias: account.alias, provider: PROVIDER_NAMES[account.provider] })}</p>
            <p>{t('proposal.sent')}</p>
          </div>
        ) : (
          <p className={cssClasses.hint}>{t('proposal.no_account', { reason: noAccount })}</p>
        )}
        {asking === 'agent' && account && (
          <div ref={waitingRef} tabIndex={-1} className={cssClasses.waiting}>
            <Spinner size="sm" />
            <p role="status">{t('proposal.asking', { alias: account.alias, minutes: Math.ceil(PROPOSAL_TIMEOUT_MS / 60_000) })}</p>
            <Button size="sm" onClick={stop}>
              {t('proposal.stop')}
            </Button>
          </div>
        )}
        {elsewhere && (
          <div className={cssClasses.waiting}>
            <p role="status">{t('proposal.elsewhere', { alias: elsewhere.alias })}</p>
            <Button size="sm" onClick={() => void stopElsewhere()}>
              {t('proposal.stop')}
            </Button>
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** The proposed team, for the owner to cut down, change and extend. */
function Review({ earlierRoles, proposing, busy, onConfirm, onClose }: { earlierRoles: readonly EarlierRole[]; proposing: Proposing; busy: boolean; onConfirm: (team: NewTeam) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const [isAdding, setIsAdding] = React.useState(false);
  const blockedId = React.useId();
  const { roles, change, add, review } = proposing;
  const { source, account, problem } = proposing.proposal!;
  const team = teamOf(roles);
  const tooMany = team.length - MAX_TEAM;
  const blocked = tooMany > 0 ? t('proposal.too_many', { max: MAX_TEAM, count: tooMany }) : team.some(role => role.title === '') ? t('proposal.missing_titles') : null;
  const alias = account?.alias ?? '';
  const titles = (some: readonly EarlierRole[]) => some.map(role => role.title).join(', ');
  const stay = earlierRoles.filter(({ name, hasTasks }) => hasTasks && !takesOver(team, name));
  const go = earlierRoles.filter(({ name, hasTasks }) => !hasTasks && !team.some(role => role.name === name));

  return (
    <>
      <Dialog
        open
        placement="right-wide"
        title={t('proposal.title')}
        onClose={onClose}
        actions={
          <>
            {blocked && (
              <p id={blockedId} className={cssClasses.blocked}>
                {blocked}
              </p>
            )}
            <Button onClick={() => review(false)}>{t('proposal.back')}</Button>
            <Button kind="primary" loading={busy} disabled={blocked !== null} aria-describedby={blocked ? blockedId : undefined} onClick={() => onConfirm(team)}>
              {t('proposal.use')}
            </Button>
          </>
        }
      >
        <div className={cssClasses.body}>
          {problem ? (
            <div className={cssClasses.problem} role="alert">
              <p>{t(`proposal.problem.${problem.reason}`, { alias })}</p>
              {problem.text && <p className={cssClasses.reason}>{problem.text}</p>}
              <p>{t('proposal.instead')}</p>
            </div>
          ) : (
            <p>{source === 'agent' ? t('proposal.by_agent', { alias }) : t('proposal.by_scan')}</p>
          )}
          <p className={cssClasses.hint}>{t('proposal.few')}</p>
          <ul className={cssClasses.roles} aria-label={t('proposal.roles')}>
            {roles.map(role => (
              <SuggestedRole key={role.name} role={role} onChange={patch => change(role.name, patch)} />
            ))}
          </ul>
          <Button className={cssClasses.add} icon={<Plus size={16} strokeWidth={1.75} aria-hidden />} onClick={() => setIsAdding(true)}>
            {t('proposal.add_role')}
          </Button>
          {stay.length > 0 && <p className={cssClasses.problem}>{t('proposal.stay', { names: titles(stay) })}</p>}
          {go.length > 0 && <p className={cssClasses.problem}>{t('proposal.go', { names: titles(go) })}</p>}
        </div>
      </Dialog>
      {isAdding && (
        <RoleLibrary
          taken={roles.filter(role => role.isChosen).map(role => role.name)}
          onPick={role => {
            add(role, t('proposal.from_library'));
            setIsAdding(false);
          }}
          onClose={() => setIsAdding(false)}
        />
      )}
    </>
  );
}

/** From a scanned project to a team that the owner has confirmed. Changes nothing itself. */
export function SuggestTeam({ proposing, busy, onConfirm, onClose }: SuggestTeam.Props) {
  if (proposing.found === null) return null;
  return proposing.proposal && proposing.isReviewing ? (
    <Review earlierRoles={proposing.found.earlierRoles} proposing={proposing} busy={busy} onConfirm={onConfirm} onClose={onClose} />
  ) : (
    <Question found={proposing.found} proposing={proposing} onClose={onClose} />
  );
}

export namespace SuggestTeam {
  export interface Props {
    proposing: Proposing;
    /** The confirmed team is being saved. */
    busy: boolean;
    onConfirm: (team: NewTeam) => void;
    onClose: () => void;
  }
}
