import { contactsOf, isOwnersRole, mayCall, toolNames, type AgentRole, type Role, type ToolName } from '@orc/contracts';
import type { Relations } from '@orc/core';

/**
 * `contacts`: of its role. Without any there is nobody that ask_role could reach. Never report_progress: each call
 * would cost a request to the model, and the page shows what the agent is doing anyway.
 */
export const toolsFor = (role: AgentRole, contacts: readonly unknown[]): ToolName[] =>
  toolNames.filter(name => mayCall(role, name) && name !== 'report_progress' && (name !== 'ask_role' || contacts.length > 0));

export const relationsOf = (role: Role, roles: readonly Role[]): Relations => ({
  ownersRoles: roles.filter(isOwnersRole),
  reportsToOwner: isOwnersRole(role),
  contacts: contactsOf(role, roles),
});
