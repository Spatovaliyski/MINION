import { contactsOf, isOwnersRole, mayCall, toolNames, type AgentRole, type Role, type ToolName } from '@orc/contracts';
import type { Relations } from '@orc/core';

/**
 * `contacts`: of its role. Without any there is nobody that ask_role could reach. Never report_progress: each call
 * would cost a request to the model, and the page shows what the agent is doing anyway. `canLook`: there is a browser for
 * look_at_page. `hasVideo`: it was given one that can be read here. No instruction speaks of these two, so only who lists the tools has to know.
 */
export const toolsFor = (role: AgentRole, contacts: readonly unknown[], canLook = false, hasVideo = false): ToolName[] =>
  toolNames.filter(name => mayCall(role, name) && name !== 'report_progress' && (name !== 'ask_role' || contacts.length > 0) && (name !== 'look_at_page' || canLook) && (name !== 'see_video' || hasVideo));

export const relationsOf = (role: Role, roles: readonly Role[]): Relations => ({
  ownersRoles: roles.filter(isOwnersRole),
  reportsToOwner: isOwnersRole(role),
  contacts: contactsOf(role, roles),
});
