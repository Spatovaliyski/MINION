import { describe, expect, it } from 'vitest';
import { LEAD_ROLE, libraryRole, MAX_TEAM, newRole, newTeamSchema, ROLE_GROUPS, ROLE_LIBRARY, roleInputSchema, roleNameFor, roleNameSchema, routes, TEAM_TEMPLATE, type NewTeam } from '../index.ts';

describe('the role library', () => {
  it('has the standard team and the 80 roles, each with a name of its own', () => {
    expect(ROLE_LIBRARY).toHaveLength(TEAM_TEMPLATE.length + 80);
    expect(new Set(ROLE_LIBRARY.map(role => role.name)).size).toBe(ROLE_LIBRARY.length);
    expect(new Set(ROLE_LIBRARY.map(role => role.title)).size).toBe(ROLE_LIBRARY.length);
    expect(ROLE_GROUPS.filter(group => !ROLE_LIBRARY.some(role => role.group === group))).toEqual([]);
  });

  it.each(ROLE_LIBRARY.map(role => [role.name, role] as const))('%s can be saved as it is', (name, role) => {
    expect(roleNameSchema.safeParse(name).success).toBe(true);
    expect(roleInputSchema.parse(newRole(role))).toEqual({ title: role.title, access: role.access, instructions: role.instructions, bindings: [] });
    expect(role.summary).toMatch(/\.$/);
  });

  it('has no second Manager: what overlaps it only advises', () => {
    for (const name of ['cto', 'technical-lead', 'project-manager', 'product-owner', 'scrum-master', 'technical-project-manager', 'operations-manager', 'game-director', 'creative-director']) {
      expect(libraryRole(name)).toMatchObject({ access: 'read', instructions: expect.stringContaining('the Manager plans and decides') });
    }
    expect(ROLE_LIBRARY.filter(role => role.name === LEAD_ROLE)).toHaveLength(1);
  });

  it('says of roles that make pictures, models or sound what an agent can\'t do', () => {
    const art = ROLE_LIBRARY.filter(role => role.isArt);
    expect(art.map(role => role.name)).toEqual(expect.arrayContaining(['character-artist', 'environment-artist', 'animator', 'vfx-artist', 'audio-designer', 'visual-designer']));
    for (const { instructions } of art) expect(instructions).toContain("can't paint");
  });
});

describe('roleNameFor', () => {
  it.each([
    ['Front End', [], 'front-end'],
    ['  3D & Sound!', [], 'd-sound'],
    ['Дизайнер', [], 'role'],
    ['Designer', ['designer', 'designer-2'], 'designer-3'],
  ] as const)('%j next to %j', (title, taken, name) => expect(roleNameFor(title, taken)).toBe(name));

  it('stays within what a name may be, also with a number', () => {
    const long = 'A very long title of a role, forty chars';
    const taken = Array.from({ length: 9 }, () => '').reduce<string[]>(names => [...names, roleNameFor(long, names)], []);
    expect([...taken, roleNameFor(long, taken)].filter(name => !roleNameSchema.safeParse(name).success)).toEqual([]);
  });
});

describe('a new team', () => {
  const role = (name: string, access: 'read' | 'write' = 'write'): NewTeam[number] => ({ name, title: name, access, instructions: '' });
  const lead = role(LEAD_ROLE, 'read');

  it.each([
    ['one Manager and others', [lead, role('developer')], true],
    ['nobody', [], false],
    ['no Manager', [role('developer')], false],
    ['two Managers', [lead, lead], false],
    ['a Manager that writes', [role(LEAD_ROLE)], false],
    ['two roles of one name', [lead, role('developer'), role('developer')], false],
    ['too many roles', [lead, ...Array.from({ length: MAX_TEAM }, (_, n) => role(`r${n}`))], false],
    ['accounts, which are chosen later', [lead, { ...role('developer'), bindings: [] }], false],
  ])('%s', (_, team, isFine) => expect(newTeamSchema.safeParse(team).success).toBe(isFine));

  it("can't come together with a team to copy", () => {
    const { body } = routes.addProject;
    expect(body.safeParse({ rootPath: '/a', team: [lead] }).success).toBe(true);
    expect(body.safeParse({ rootPath: '/a', team: [lead], copyTeamFrom: 'p1' }).success).toBe(false);
  });
});
