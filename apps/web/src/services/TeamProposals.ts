import { PROPOSAL_TIMEOUT_MS, type Id, type RouteResponse, type TeamProposal } from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** The daemon scans the project and then waits for the agent, and answers by itself when that takes too long. */
const ANSWER_TIMEOUT_MS = PROPOSAL_TIMEOUT_MS + 45_000;

/** Suggests a team for a folder that is no project yet. Nothing of it is stored. */
export class TeamProposalsService extends HttpClient {
  scan(folder: TeamProposalsService.Folder): Promise<TeamProposalsService.Scan> {
    return this.call('scanFolder', { body: folder });
  }

  /** Without an account no agent is asked. */
  propose(folder: TeamProposalsService.Folder, goal: string, accountId: Id | null): Promise<TeamProposal> {
    return this.call('proposeTeam', { body: { ...folder, goal: goal.trim() || undefined, accountId } }, { timeoutMs: ANSWER_TIMEOUT_MS });
  }

  async stop(): Promise<void> {
    await this.call('stopTeamProposal');
  }
}

export namespace TeamProposalsService {
  export type Folder = { rootPath: string; baseBranch?: string };
  export type Scan = RouteResponse<'scanFolder'>;
}
