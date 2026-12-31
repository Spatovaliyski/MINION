import { OrcError, proposalAccountSchema, type Id, type LibraryRole, type NewTeam, type ProposalAccount, type ProposedRole, type TeamProposal } from '@orc/contracts';
import * as React from 'react';
import { TeamProposalsService } from 'services/TeamProposals';

/** A proposed role as the owner has changed it so far. */
export interface DraftRole extends ProposedRole {
  isChosen: boolean;
}

/**
 * Suggests a team for a folder and keeps what the owner makes of it, also while it isn't shown,
 * until the folder changes. Nothing of it exists before the project is added.
 */
export const useTeamProposal: (onError: (error: unknown) => void) => {
  /** The folder is being looked at. */
  scanning: boolean;
  /** What was found. Null until `scan` was successful. */
  found: TeamProposalsService.Scan | null;
  /** Null when nobody is asked now; otherwise whether that is an agent. */
  asking: 'agent' | 'scan' | null;
  /** An account that still works on a question which this page didn't ask, for example before it was loaded again. */
  elsewhere: ProposalAccount | null;
  /** The latest one. It stays until another answer replaces it. */
  proposal: TeamProposal | null;
  /** Whether the proposal is looked at, and not the question. */
  isReviewing: boolean;
  roles: DraftRole[];
  /** What the owner wants to build, in the owner's words. */
  goal: string;
  setGoal: (goal: string) => void;
  /**
   * Looks at this folder. Only the goal stays, and for the same folder what was found, until the
   * new answer is there. True when it was read and nothing was asked for since.
   */
  scan: (folder: TeamProposalsService.Folder) => Promise<boolean>;
  /** Without an account no agent is asked. */
  ask: (accountId: Id | null) => Promise<void>;
  /** The question is answered then with a team from the scan. */
  stop: () => void;
  stopElsewhere: () => Promise<void>;
  change: (name: string, patch: Partial<Pick<DraftRole, 'isChosen' | 'title' | 'instructions'>>) => void;
  add: (role: LibraryRole, why: string) => void;
  /** Goes to the question, or back to the proposal. */
  review: (isReviewing: boolean) => void;
  /** Nobody looks any more. An open question is stopped; everything else is there the next time. */
  close: () => void;
  /** For another folder. */
  forget: () => void;
} = onError => {
  const [service] = React.useState(() => new TeamProposalsService());
  const [scanning, setScanning] = React.useState(false);
  const [found, setFound] = React.useState<TeamProposalsService.Scan | null>(null);
  const [asking, setAsking] = React.useState<'agent' | 'scan' | null>(null);
  const [elsewhere, setElsewhere] = React.useState<ProposalAccount | null>(null);
  const [proposal, setProposal] = React.useState<TeamProposal | null>(null);
  const [isReviewing, setIsReviewing] = React.useState(false);
  const [roles, setRoles] = React.useState<DraftRole[]>([]);
  const [goal, setGoal] = React.useState('');
  const folder = React.useRef<TeamProposalsService.Folder | null>(null);
  /** Counts up whenever an answer that is still on its way is no longer wanted. */
  const latest = React.useRef(0);
  const isAgentAsked = React.useRef(false);

  const stop = React.useCallback(() => {
    // It ends by itself anyway, so nobody has to hear that stopping it failed.
    if (isAgentAsked.current) service.stop().catch(() => {});
  }, [service]);

  const giveUp = React.useCallback(() => {
    latest.current++;
    stop();
    isAgentAsked.current = false;
    setScanning(false);
    setAsking(null);
  }, [stop]);

  const startOver = (keepsFound = false) => {
    giveUp();
    if (!keepsFound) setFound(null);
    setElsewhere(null);
    setProposal(null);
    setIsReviewing(false);
    setRoles([]);
  };

  // An agent must not go on for somebody who has left the page.
  React.useEffect(
    () => () => {
      latest.current++;
      stop();
    },
    [stop],
  );

  const scan = async (next: TeamProposalsService.Folder) => {
    startOver(folder.current?.rootPath === next.rootPath && folder.current.baseBranch === next.baseBranch);
    folder.current = next;
    const mine = latest.current;
    setScanning(true);
    try {
      const result = await service.scan(next);
      if (mine === latest.current) {
        setFound(result);
        setElsewhere(result.asking);
      }
    } catch (error) {
      if (mine === latest.current) {
        setScanning(false);
        setFound(null);
        onError(error);
      }
      return false;
    }
    if (mine !== latest.current) return false;
    setScanning(false);
    return true;
  };

  const ask = async (accountId: Id | null) => {
    if (folder.current === null) return;
    const mine = ++latest.current;
    isAgentAsked.current = accountId !== null;
    setAsking(accountId === null ? 'scan' : 'agent');
    try {
      const result = await service.propose(folder.current, goal, accountId);
      if (mine !== latest.current) return;
      // Who stops a second question still has the answer to the first one.
      if (result.problem?.reason !== 'stopped' || proposal === null) {
        setProposal(result);
        setRoles(result.roles.map(role => ({ ...role, isChosen: true })));
        setIsReviewing(true);
      }
    } catch (error) {
      if (mine !== latest.current) return;
      const other = error instanceof OrcError && error.code === 'busy' ? proposalAccountSchema.safeParse(error.details).data : undefined;
      if (other) setElsewhere(other);
      else onError(error);
    }
    isAgentAsked.current = false;
    setAsking(null);
  };

  const stopElsewhere = async () => {
    try {
      await service.stop();
      setElsewhere(null);
    } catch (error) {
      onError(error);
    }
  };

  return {
    scanning,
    found,
    asking,
    elsewhere,
    proposal,
    isReviewing,
    roles,
    goal,
    setGoal,
    scan,
    ask,
    stop,
    stopElsewhere,
    change: (name, patch) => setRoles(current => current.map(role => (role.name === name ? { ...role, ...patch } : role))),
    add: ({ name, title, access, instructions }, why) =>
      setRoles(current => [...current.filter(role => role.name !== name), { name, title, access, instructions, why, library: name, added: null, isChosen: true }]),
    review: setIsReviewing,
    close: () => {
      giveUp();
      setIsReviewing(proposal !== null);
    },
    forget: () => {
      startOver();
      setGoal('');
    },
  };
};

/** The roles that stay, as the daemon takes them. */
export const teamOf = (roles: readonly DraftRole[]): NewTeam =>
  roles.filter(role => role.isChosen).map(({ name, title, access, instructions }) => ({ name, title: title.trim(), access, instructions }));
