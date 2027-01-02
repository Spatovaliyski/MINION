import { adviserScript } from './demo/adviser.ts';
import { chattyScript, commandScripts } from './demo/commands.ts';
import { directScript } from './demo/direct.ts';
import { managerScript } from './demo/manager.ts';
import { proposalScript } from './demo/proposal.ts';
import { reviewerScript } from './demo/reviewer.ts';
import { workerScript } from './demo/worker.ts';
import type { FakeScript } from './script.ts';

/** Chat only, for agents without team tools. */
export const chattyDemo = (): FakeScript[] => [...commandScripts, chattyScript];

/**
 * A Manager that plans for the roles it finds on the board, answers and reports, a reviewer that reads each change,
 * workers that write real files, roles that answer the owner without a task, and an agent that works without the team.
 * All of them use nothing but the team tools and their prompt.
 */
export const teamDemo = (): FakeScript[] => [managerScript, reviewerScript, workerScript, adviserScript, directScript];

/** Everything demo mode needs: a team for a new project, commands, the team, and chat for whoever has no team tools. */
export const demoScripts = (): FakeScript[] => [proposalScript, ...commandScripts, ...teamDemo(), chattyScript];
