import type { Id, NewTeam, Role, RoleInput } from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** A project's roles and the rules for all of them. */
export class TeamService extends HttpClient {
  async roles(projectId: Id): Promise<Role[]> {
    return (await this.call('listRoles', { params: { id: projectId } })).roles;
  }

  /** Creates or replaces the role, its accounts included. */
  async saveRole(projectId: Id, name: string, role: RoleInput): Promise<void> {
    await this.call('saveRole', { params: { id: projectId, name }, body: role });
  }

  /** The roles that stay keep their accounts. The PC only. */
  async replaceTeam(projectId: Id, team: NewTeam): Promise<void> {
    await this.call('replaceTeam', { params: { id: projectId }, body: { team } });
  }

  async deleteRole(projectId: Id, name: string): Promise<void> {
    await this.call('deleteRole', { params: { id: projectId, name } });
  }

  async saveRules(projectId: Id, rules: string): Promise<void> {
    await this.call('saveRules', { params: { id: projectId }, body: { rules } });
  }
}
