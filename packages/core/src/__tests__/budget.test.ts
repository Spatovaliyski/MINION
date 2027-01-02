import { describe, expect, it } from 'vitest';
import { LEAD_ROLE, mayCall, mcpTools, TEAM_TEMPLATE, toolNames, type AgentRole } from '@orc/contracts';
import { buildInstructions } from '../index.ts';

/**
 * The most characters that go along with every single request of an agent, whatever it works on. Rules
 * and descriptions grow by a sentence at a time, and nobody notices what that costs the owner. So
 * raising a number here is a decision about cost: first look for what can be shorter or go.
 */
const BUDGET: Record<AgentRole, number> = { lead: 13_400, worker: 7_500, adviser: 5_100, direct: 3_000, reviewer: 3_400 };

/** What `see_video` adds, which only a session with a video gets. */
const VIDEO_BUDGET = 520;

/** As the MCP server sends them. `report_progress` exists, but no agent gets it. */
const definitionsFor = (role: AgentRole, hasVideo = false): string =>
  JSON.stringify(
    toolNames
      .filter(name => mayCall(role, name) && name !== 'report_progress' && (name !== 'see_video' || hasVideo))
      .map(name => {
        const { $schema: _, ...inputSchema } = mcpTools[name].input.toJSONSchema({ io: 'input' });
        return { name, description: mcpTools[name].description, inputSchema };
      }),
  );

const instructionsFor = (role: AgentRole): string => {
  const own = TEAM_TEMPLATE.find(({ name }) => (role === 'lead' ? name === LEAD_ROLE : name === 'developer'));
  if (!own) throw new Error(`There is no template for a ${role}`);
  return buildInstructions({ role, projectName: 'Shop', tools: toolNames, roleName: own.name, roleTitle: own.title, roleInstructions: own.instructions, projectRules: '', repoRules: null, hasTodo: true });
};

it('asks for a to-do list only where one is wanted, and never the Manager, whose plan is the board', () => {
  const asks = (role: AgentRole, more: Partial<Parameters<typeof buildInstructions>[0]>) =>
    buildInstructions({ role, projectName: 'Shop', tools: toolNames, roleName: 'x', roleTitle: 'X', roleInstructions: '', projectRules: '', repoRules: null, ...more }).includes('keep a to-do list');
  for (const role of ['worker', 'adviser', 'direct'] as const) expect([role, asks(role, { hasTodo: true }), asks(role, { hasTodo: false }), asks(role, {})]).toEqual([role, true, false, false]);
  expect(asks('worker', { kind: 'report', hasTodo: true })).toBe(true);
  expect(asks('lead', { hasTodo: true })).toBe(false);
});

describe('what every request of an agent carries', () => {
  it.each(['lead', 'worker', 'adviser', 'direct', 'reviewer'] as const)('stays within its budget: %s', role => {
    expect(instructionsFor(role).length + definitionsFor(role).length).toBeLessThanOrEqual(BUDGET[role]);
  });

  it('grows by little with a video', () => {
    expect(definitionsFor('direct', true).length - definitionsFor('direct').length).toBeLessThanOrEqual(VIDEO_BUDGET);
  });
});
