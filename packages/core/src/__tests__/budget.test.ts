import { describe, expect, it } from 'vitest';
import { LEAD_ROLE, mayCall, mcpTools, TEAM_TEMPLATE, toolNames, type AgentRole } from '@orc/contracts';
import { buildInstructions } from '../index.ts';

/**
 * The most characters that go along with every single request of an agent, whatever it works on. Rules
 * and descriptions grow by a sentence at a time, and nobody notices what that costs the owner. So
 * raising a number here is a decision about cost: first look for what can be shorter or go.
 */
const BUDGET: Record<AgentRole, number> = { lead: 13_400, worker: 7_500, adviser: 5_100, direct: 3_000 };

/** As the MCP server sends them. `report_progress` exists, but no agent gets it. */
const definitionsFor = (role: AgentRole): string =>
  JSON.stringify(
    toolNames
      .filter(name => mayCall(role, name) && name !== 'report_progress')
      .map(name => ({ name, description: mcpTools[name].description, inputSchema: mcpTools[name].input.toJSONSchema({ io: 'input' }) })),
  );

const instructionsFor = (role: AgentRole): string => {
  const own = TEAM_TEMPLATE.find(({ name }) => (role === 'lead' ? name === LEAD_ROLE : name === 'developer'));
  if (!own) throw new Error(`There is no template for a ${role}`);
  return buildInstructions({ role, projectName: 'Shop', tools: toolNames, roleName: own.name, roleTitle: own.title, roleInstructions: own.instructions, projectRules: '', repoRules: null });
};

describe('what every request of an agent carries', () => {
  it.each(['lead', 'worker', 'adviser', 'direct'] as const)('stays within its budget: %s', role => {
    expect(instructionsFor(role).length + definitionsFor(role).length).toBeLessThanOrEqual(BUDGET[role]);
  });
});
