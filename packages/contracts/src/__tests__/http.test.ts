import { globSync, readFileSync } from 'node:fs';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  buildUrl,
  ERROR_STATUS,
  errorBodySchema,
  routes,
  type RouteDef,
  type RouteInput,
  type RouteName,
  type RouteRequest,
  tokenUseSchema,
  type Store,
} from '../index.ts';

const all = Object.entries(routes) as [RouteName, RouteDef][];
const namesOf = (access: RouteDef['access']) => all.filter(([, r]) => r.access === access).map(([name]) => name).sort();
/** For the page of this computer. A linked computer can call no route at all. */
const LINK_ROUTES = {
  device: ['getLentWork', 'linkState', 'listHandovers', 'listLentWork'],
  local: [
    'acceptHandover', 'cancelHandover', 'cancelLinkPairing', 'chooseMain', 'confirmHandover', 'confirmLinkPairing', 'continueHere', 'createLinkPairing', 'deleteProjectCopy',
    'findMachines', 'foundMachines', 'joinLink', 'linkPairing', 'proposeHandover', 'recoverMain', 'rejectLinkPairing', 'renewLinkIdentity', 'reviewHandover', 'setLending',
    'setProjectMachines', 'takeHandover', 'turnOffLink', 'turnOnLink', 'unlinkMachine',
  ],
};

describe('route table', () => {
  it('has no two routes with the same method and path', () => {
    const keys = all.map(([, r]) => `${r.method} ${r.path.replace(/:\w+/g, ':x')}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each(all)('%s declares exactly the parameters in its path, and no body for GET', (_, r) => {
    const inPath = [...r.path.matchAll(/:(\w+)/g)].map(match => match[1]);
    expect(Object.keys(r.params?.shape ?? {}).sort()).toEqual(inPath.sort());
    if (r.method === 'GET') expect(r.body).toBeUndefined();
  });

  it('opens only the sign-in exchange and the health check to strangers', () => {
    expect(all.filter(([, r]) => r.access === 'public').map(([name]) => name).sort()).toEqual(['exchangeCode', 'health']);
  });

  it('keeps accounts, new projects, the approval mode, devices and machine settings on the PC', () => {
    expect(namesOf('local').filter(name => !LINK_ROUTES.local.includes(name))).toEqual([
      'addAccount',
      'addProject',
      'cancelHomePairing',
      'cancelPairing',
      'cancelSignIn',
      'checkFolder',
      'closeTerminal',
      'copyFileCandidates',
      'createHomePairing',
      'createPairing',
      'getClone',
      'getInstall',
      'getOpening',
      'listTerminals',
      'makeFile',
      'makeFirstCommit',
      'openProject',
      'openTerminal',
      'previewFirstCommit',
      'proposeTeam',
      'removeAccount',
      'removeProgram',
      'renameFile',
      'renewHomeCertificate',
      'replaceTeam',
      'revokeDevice',
      'saveFile',
      'scanFolder',
      'setApiKey',
      'setApprovalMode',
      'setCopyFiles',
      'setUpSandbox',
      'startClone',
      'startInstall',
      'startSignIn',
      'stopClone',
      'stopInstall',
      'stopTeamProposal',
      'turnOffHomeNetwork',
      'turnOffPhoneAccess',
      'turnOnHomeNetwork',
      'turnOnPhoneAccess',
      'updateMachineSettings',
    ]);
  });

  it('leaves to every paired device what it may use, and nothing by accident', () => {
    const names = namesOf('device').filter(name => !LINK_ROUTES.device.includes(name));
    expect(names.join(' ')).toBe(
      'answerQuestion answerQuestions archiveEndedSessions away brainNode cleanStorage clearTasks continuation createHold createNote createTask decideApproval deleteCommandRule deleteNote deleteRole discardVideo editMessage gateRunLog getProject ' +
        'getPush getSettings getTask homeNetwork interruptSession listAccounts listCommandRules listDevices listNotes listProjects listRoles listSessions me newLeadSession ' +
        'newRoleSession overview phoneAccess projectConfig projectFile projectFiles projectGraph projectSymbol projectUsage push refreshAccount reindex releaseHold removeProject resumeLead resumeRole saveRole saveRules ' +
        'searchFiles searchProject sendMessage setAutonomy setup signOut snapshot storage system taskAction taskDiff taskWork timeline toolOutput updateAccount updateNote updateProject updateSession updateSettings updateTask',
    );
  });

  it('keeps linking, lending and the choice of the main on the PC', () => {
    expect(namesOf('local').filter(name => LINK_ROUTES.local.includes(name))).toEqual(LINK_ROUTES.local);
    expect(namesOf('device').filter(name => LINK_ROUTES.device.includes(name))).toEqual(LINK_ROUTES.device);
  });

  it('gives no way round the local routes through the open ones', () => {
    expect(routes.updateProject.body.safeParse({ approvalMode: 'full' }).success).toBe(false);
    expect(routes.updateProject.body.safeParse({ copyFiles: ['.env'] }).success).toBe(false);
    expect(routes.updateSettings.body.safeParse({ allowedHosts: ['a.example'] }).success).toBe(false);
    expect(routes.updateAccount.body.safeParse({ status: 'ready' }).success).toBe(false);
  });

  it.each(all)('%s returns no token, key or account folder', (_, r) => {
    const properties = [...JSON.stringify(z.toJSONSchema(r.response)).matchAll(/"([^"]+)":\{/g)].map(match => match[1]!);
    // How many a model has read and written. Numbers, not the kind that opens a door.
    const counts = Object.keys(tokenUseSchema.shape);
    expect(properties.filter(name => /token|secret|homeDir|apiKey|providerRef/i.test(name) && !counts.includes(name))).toEqual([]);
  });
});

describe('requests', () => {
  it('fills in defaults from a query string', () => {
    expect(routes.timeline.query.parse({ before: '120' })).toEqual({ before: 120, limit: 50 });
    expect(routes.listSessions.query.parse({ archived: 'false' })).toEqual({ archived: false });
    expect(routes.listSessions.query.parse({ archived: '1', q: 'login' })).toEqual({ archived: true, q: 'login' });
    expect(routes.timeline.query.safeParse({ limit: '5000' }).success).toBe(false);
    expect(routes.timeline.query.safeParse({ before: 'x' }).success).toBe(false);
  });

  it('refuses an empty patch', () => {
    expect(routes.updateTask.body.safeParse({}).success).toBe(false);
    expect(routes.updateTask.body.safeParse({ priority: 0 }).success).toBe(true);
    expect(routes.updateMachineSettings.body.safeParse({ allowedHosts: [] }).success).toBe(true);
  });

  it('asks for what each owner action needs', () => {
    const action = (body: object) => routes.taskAction.body.safeParse(body).success;
    expect(action({ action: 'approve_merge' })).toBe(false);
    expect(action({ action: 'approve_merge', headSha: 'a'.repeat(40) })).toBe(true);
    expect(action({ action: 'request_changes', message: ' ' })).toBe(false);
    expect(action({ action: 'resolve' })).toBe(true);
  });

  it('lets the owner create only owner holds, and ends testing after an hour', () => {
    const hold = { projectId: 'p1', kind: 'owner_testing' };
    expect(routes.createHold.body.parse(hold)).toMatchObject({ minutes: 60 });
    expect(routes.createHold.body.parse({ ...hold, kind: 'owner_paused' })).not.toHaveProperty('minutes');
    expect(routes.createHold.body.safeParse({ ...hold, kind: 'base_blocked' }).success).toBe(false);
  });

  it('knows from its type what a route needs', () => {
    expectTypeOf<RouteInput<'overview'>>().toEqualTypeOf<{}>();
    expectTypeOf<{ params: { id: string } }>().toExtend<RouteInput<'timeline'>>();
    expectTypeOf<{}>().not.toExtend<RouteInput<'timeline'>>();
    expectTypeOf<{ params: { id: string } }>().not.toExtend<RouteInput<'answerQuestion'>>();
    expectTypeOf<RouteRequest<'timeline'>['query']['limit']>().toEqualTypeOf<number>();
  });
});

describe('buildUrl', () => {
  it('puts parameters in the path and the query', () => {
    expect(buildUrl('overview', {})).toBe('/api/overview');
    expect(buildUrl('timeline', { params: { id: 's1' }, query: { before: 40, limit: undefined } })).toBe('/api/sessions/s1/timeline?before=40');
    expect(buildUrl('taskDiff', { params: { id: 't1' }, query: { path: 'src/a b&c.ts' } })).toBe('/api/tasks/t1/diff?path=src%2Fa+b%26c.ts');
  });

  it('cannot be led to another route by a parameter', () => {
    expect(buildUrl('getTask', { params: { id: '../accounts?x=' } })).toBe('/api/tasks/..%2Faccounts%3Fx%3D');
    expect(() => buildUrl('getTask', { params: { id: '' } })).toThrow('Missing path part');
  });
});

describe('errors', () => {
  it('sends only codes from the closed list, and never offline', () => {
    const body = (code: string) => errorBodySchema.safeParse({ error: { code, message: 'm' } }).success;
    expect(Object.keys(ERROR_STATUS).every(body)).toBe(true);
    expect(body('offline')).toBe(false);
  });
});

it('takes no message with a key like those of MINION itself, of which some count as a yes', () => {
  const parses = (idempotencyKey: string) => routes.sendMessage.body.safeParse({ idempotencyKey, to: 'lead', body: 'x', mode: 'now' }).success;
  expect([parses('3f2b8c1e-aaaa-4bbb-8ccc-0123456789ab'), parses('fresh-good:t1:abc')]).toEqual([true, false]);
});

describe('store transactions', () => {
  it('do not compile with an async function', () => {
    const use = (store: Store) => {
      expectTypeOf(store.tx(writer => writer.latestSeq())).toEqualTypeOf<number>();
      expectTypeOf(store.tx(() => {})).toEqualTypeOf<void>();
      // @ts-expect-error an async function would commit before its work is done
      store.tx(async writer => writer.latestSeq());
    };
    expect(use).toBeTypeOf('function');
  });
});

it('uses nothing a browser lacks', () => {
  const files = globSync('*.ts', { cwd: new URL('..', import.meta.url) });
  expect(files.length).toBeGreaterThan(15);
  for (const file of files) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/ .*/g, '');
    const imports = [...source.matchAll(/from '([^']+)'/g)].map(match => match[1]!);
    expect(imports.filter(from => from !== 'zod' && !from.startsWith('./')), file).toEqual([]);
    expect(/\bprocess\.|\bBuffer\b|\bNodeJS\b/.test(source), file).toBe(false);
  }
});
