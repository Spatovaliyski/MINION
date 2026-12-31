import type { DiffFile, GateRunView, Handoff, Ms, Sha } from '@orc/contracts';
import { clip, oneLine, quote, quoteList } from './quote.ts';

// Limits of `handoffInputSchema`.
const MAX_GOAL = 4000;
const MAX_LINE = 2000;
const MAX_LINES = 50;

const APP = '[app] ';
/** At the start of any line in the text, also behind a bullet, spaces or characters nobody sees. */
const FAKE_NOTE = /(^|[\n\r\v\f\u0085\u2028\u2029])([\s\p{Cf}>*-]*)(?=\[app\])/giu;
/** What an agent wrote may not pass for a note of the app, and the next handoff would drop it. */
const ofAgent = (line: string): string => clip(line.replace(FAKE_NOTE, '$1$2(agent) '), MAX_LINE);

const LEFT_OUT = /^\[app\] (\d+) more lines didn't fit$/;
/** How many lines an earlier system handoff had to leave out. */
const leftOut = (lines: readonly string[]): number => lines.reduce((sum, line) => sum + Number(LEFT_OUT.exec(line)?.[1] ?? 0), 0);

/** The agent's lines first, then the app's. Lines that don't fit are counted, never dropped silently. */
const merge = (agent: readonly string[], app: readonly string[], leftBefore: number): string[] => {
  const own = app.map(line => clip(APP + oneLine(line), MAX_LINE));
  const room = MAX_LINES - own.length;
  const kept = agent.length + (leftBefore > 0 ? 1 : 0) <= room ? agent : agent.slice(0, room - 1);
  const left = leftBefore + agent.length - kept.length;
  return [...kept, ...(left > 0 ? [`${APP}${left} more lines didn't fit`] : []), ...own];
};

const describeFile = (file: DiffFile): string => {
  const counts = file.added === null || file.removed === null ? 'binary' : `+${file.added} -${file.removed}`;
  return `${file.status} ${file.path} (${counts})`;
};

/**
 * The handoff that is always possible, because an agent at its limit can't write one any more.
 * It keeps what the agent recorded and adds what the app knows for a fact, marked `[app]`.
 *
 * `earlier` may itself be a system handoff: its `[app]` lines are replaced, so repeating this
 * after every turn doesn't pile up old facts.
 */
export const systemHandoff = (input: {
  /** Title and brief of the task, or what the lead's conversation was about. */
  goal: string;
  earlier: Handoff | null;
  /** Newest first, as `GitPort.log` returns them. */
  commits: Handoff['commits'];
  files: readonly DiffFile[];
  /** Runs on `headSha`; others prove nothing about the current work and are left out. */
  gateRuns: readonly GateRunView[];
  headSha: Sha | null;
  openQuestions: readonly string[];
  /** A conversation without a task. Its goal may long be reached. */
  isChat?: boolean;
  /** The last thing the agent said. */
  lastText: string | null;
  /** Why the work stopped, readable. */
  why: string;
  at: Ms;
}): Handoff => {
  const { earlier } = input;
  const agentLines = (lines: readonly string[] | undefined): string[] =>
    (lines ?? []).flatMap(line => (earlier?.by === 'system' ? (line.startsWith(APP) ? [] : [line]) : [ofAgent(line)]));
  const left = (lines: readonly string[] | undefined): number => (earlier?.by === 'system' ? leftOut(lines ?? []) : 0);

  const files = input.files.slice(0, 40).map(describeFile);
  const moreFiles = input.files.length - files.length;
  const done = files.length === 0 ? [] : [`Files changed (${input.files.length}): ${files.join(', ')}${moreFiles > 0 ? ` and ${moreFiles} more` : ''}`];

  const checks = input.gateRuns
    .filter(run => run.sha === input.headSha && run.status !== 'running')
    .map(run => `${run.gate} ${run.status}${run.exitCode === null ? '' : ` (exit code ${run.exitCode})`}`);

  const agentRemaining = agentLines(earlier?.remaining);
  const remaining = input.openQuestions.slice(0, 10).map(question => `Open question: ${question}`);
  if (agentRemaining.length === 0) {
    remaining.unshift(
      input.isChat
        ? 'Nobody recorded what is left. When the owner asks for something new now, do that and leave the earlier goal alone.'
        : 'Nobody recorded what is left. Compare the work with the goal before you continue.',
    );
  }

  const lastText = input.lastText?.trim();
  const risks = [`Stopped because: ${input.why}`];
  if (lastText) risks.push(`The agent's last words, not checked: ${lastText}`);

  return {
    goal: clip(earlier?.goal.trim() ? earlier.goal : input.goal, MAX_GOAL),
    decisions: agentLines(earlier?.decisions),
    done: merge(agentLines(earlier?.done), done, left(earlier?.done)),
    checks: merge(agentLines(earlier?.checks), checks.length === 0 ? [] : [`Gates on commit ${input.headSha}: ${checks.join(', ')}`], left(earlier?.checks)),
    remaining: merge(agentRemaining, remaining, left(earlier?.remaining)),
    risks: merge(agentLines(earlier?.risks), risks, left(earlier?.risks)),
    commits: input.commits,
    by: 'system',
    at: input.at,
  };
};

/** For a prompt. Empty parts are named too: "no checks" is something the next session has to know. */
export const renderHandoff = (handoff: Handoff): string => {
  const part = (title: string, lines: readonly string[]) => `${title}:\n${lines.length === 0 ? '(nothing recorded)' : quoteList(handoff.by === 'agent' ? lines.map(ofAgent) : lines)}`;
  return [
    `Goal:\n${handoff.goal.trim() === '' ? '(nothing recorded)' : quote(handoff.goal)}`,
    part('Decisions', handoff.decisions),
    part('Done', handoff.done),
    part('Commits', handoff.commits.map(commit => `${commit.sha.slice(0, 12)} ${oneLine(commit.subject)}`)),
    part('Checks', handoff.checks),
    part('Remaining', handoff.remaining),
    part('Risks', handoff.risks),
  ].join('\n');
};
