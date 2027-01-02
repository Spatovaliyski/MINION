import { z } from 'zod';
import { allowedHostSchema, deviceViewSchema, oneTimeCodeSchema, pairingSchema, type RouteAccess } from './access.ts';
import { toolOutputSchema } from './activity.ts';
import { cloneSchema, firstCommitSchema } from './adding.ts';
import { commandRuleSchema } from './commands.ts';
import {
  agentAddressSchema,
  approvalModeSchema,
  autonomySchema,
  authKindSchema,
  idSchema,
  mergePolicySchema,
  pushPolicySchema,
  projectModeSchema,
  providerIdSchema,
  roleNameSchema,
  shaSchema,
  taskKindSchema,
  textSchema,
} from './common.ts';
import { awaySchema } from './away.ts';
import { brainNodeDetailSchema, brainStatusSchema, projectGraphSchema, searchHitSchema } from './brain.ts';
import { changedTreeSchema, fileSearchSchema, fileTreeSchema, foundInFilesSchema, makeFileSchema, MAX_SHOWN_FILE_CHARS, renameFileSchema, savedFileSchema, saveFileSchema, shownFileSchema, symbolPlaceSchema } from './folder.ts';
import { diffPageSchema } from './git.ts';
import { installableSchema, installSchema } from './installing.ts';
import { projectConfigSchema, reviewFlagSchema } from './gates.ts';
import { GATE_TAIL_LINES, MAX_PICTURES, MAX_VIDEO_SHEETS, OWNER_TESTING_DEFAULT_MINUTES, OWNER_TESTING_MAX_MINUTES, TASK_BRIEF_MAX_CHARS, TIMELINE_PAGE_DEFAULT, TIMELINE_PAGE_MAX } from './limits.ts';
import { handoverReviewSchema } from './handover.ts';
import { lentWorkListSchema, lentWorkPageSchema } from './lentWork.ts';
import {
  findingSchema,
  handoverViewSchema,
  lendingSchema,
  linkAddressSchema,
  linkCodeSchema,
  linkPairingSchema,
  linkStateSchema,
  machineViewSchema,
  pairingNumberSchema,
  projectHelperSchema,
  projectPlaceSchema,
} from './link.ts';
import { noteSchema, noteTextSchema } from './memory.ts';
import { effortSchema } from './models.ts';
import { homeNetworkSchema, homePairingSchema, typedCodeSchema } from './home.ts';
import { openingSchema, openRequestSchema } from './opening.ts';
import { phoneAccessSchema } from './phone.ts';
import { MAX_PICTURE_BODY_BYTES, newPicturesSchema } from './pictures.ts';
import { newVideoSchema } from './videos.ts';
import { earlierRoleSchema, MAX_GOAL, newTeamSchema, projectScanSchema, proposalAccountSchema, teamProposalSchema } from './proposal.ts';
import { pushChoiceSchema, pushViewSchema } from './push.ts';
import { questionAnswerSchema } from './question.ts';
import { openTerminalSchema, terminalViewSchema } from './terminal.ts';
import { roleInputSchema, roleSchema } from './roles.ts';
import { generalSettingsPatchSchema, machineSettingsPatchSchema, settingsSchema } from './settings.ts';
import {
  accountViewSchema,
  gateRunViewSchema,
  holdViewSchema,
  messageViewSchema,
  overviewSchema,
  projectSnapshotSchema,
  projectUsageSchema,
  projectViewSchema,
  questionViewSchema,
  sessionViewSchema,
  setupViewSchema,
  storageViewSchema,
  systemViewSchema,
  taskDetailSchema,
  taskViewSchema,
  timelinePageSchema,
} from './views.ts';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RouteDef {
  method: HttpMethod;
  /** `:name` parts match the keys of `params`. */
  path: string;
  access: RouteAccess;
  params?: z.ZodObject;
  query?: z.ZodObject;
  body?: z.ZodType;
  /** For a route whose body may be larger than the usual limit. */
  maxBytes?: number;
  /** Always 200 with this body. Failures have an ErrorBody and the status from ERROR_STATUS. */
  response: z.ZodType;
}
const route = <const R extends RouteDef>(def: R): R => def;

// Bodies are strict, so a misspelled field is an error and not silently ignored. They have
// no defaults inside patches, see settings.ts.

const byId = z.object({ id: idSchema });
const folderShape = {
  /** Any folder inside the repository. The daemon uses the repository's root. */
  rootPath: z.string().trim().min(1).max(1000),
  baseBranch: z.string().trim().min(1).max(200).optional(),
};
const roleParams = z.object({ id: idSchema, name: roleNameSchema });
const ok = z.object({ ok: z.literal(true) });
const nameSchema = z.string().trim().min(1).max(60);
const atLeastOne = <S extends z.ZodObject>(schema: S) =>
  schema.refine(body => Object.values(body).some(value => value !== undefined), 'Name at least one change');
/** Query strings carry text. Callers pass real booleans and numbers. */
const queryFlag = z.union([z.boolean(), z.stringbool()]);
const queryNumber = () => z.coerce.number<number>().int();

/** Which owner action needs what. `headSha` is the commit the owner saw: another one gives `stale`. */
export const taskActionSchema = z.discriminatedUnion('action', [
  /** Approve the merge, with or without a recommendation from the lead. */
  z.strictObject({
    action: z.literal('approve_merge'),
    headSha: shaSchema,
    /** "Approve and push": what the owner saw waiting. It is pushed after the merge has landed, together with this task and nothing else. */
    push: pushChoiceSchema.optional(),
  }),
  /** Whether the Manager may push the work of this task once without asking. `conflict` for one that is over, unless its merge isn't pushed yet. */
  z.strictObject({ action: z.literal('allow_push'), allowed: z.boolean() }),
  /** The end of a report task. `stale` when a newer one was handed in than the one that was shown. */
  z.strictObject({ action: z.literal('accept_report'), reportId: idSchema }),
  /** `reportId`: the report that the message is about. `stale` when a newer one was handed in. */
  z.strictObject({ action: z.literal('request_changes'), message: textSchema(20_000), reportId: idSchema.optional() }),
  /** `needs_owner` back to `ready`. The message is the owner's answer to the worker. */
  z.strictObject({ action: z.literal('resolve'), message: textSchema(20_000).optional() }),
  /** Accepts the result of a task in `review` that has no commit. `rule_broken` for one that has something to merge. */
  z.strictObject({ action: z.literal('close') }),
  z.strictObject({ action: z.literal('retry_merge') }),
  /**
   * Of a merged task: makes a task that takes its changes out again, and answers with that one. Counts as the owner's yes to exactly that
   * commit, which lands once its checks pass. Where later work is in the way, a worker does it and the merge is decided as always.
   */
  z.strictObject({ action: z.literal('take_back') }),
  z.strictObject({ action: z.literal('cancel') }),
  /** Commits what is left to the task branch first, so nothing is lost. The branch stays. */
  z.strictObject({ action: z.literal('discard_worktree') }),
]);
export type TaskAction = z.infer<typeof taskActionSchema>;

/** The kinds the owner can create. `owner_testing` always ends by itself. */
export const createHoldSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('owner_testing'),
    projectId: idSchema,
    taskId: idSchema.optional(),
    reason: z.string().max(500).optional(),
    minutes: z.number().int().min(1).max(OWNER_TESTING_MAX_MINUTES).default(OWNER_TESTING_DEFAULT_MINUTES),
  }),
  z.strictObject({
    kind: z.literal('owner_paused'),
    projectId: idSchema,
    taskId: idSchema.optional(),
    reason: z.string().max(500).optional(),
    /** Left out: until released. */
    minutes: z.number().int().min(1).max(10_080).optional(),
  }),
]);

const messageShape = z.strictObject({
  /** Made once per draft, so that sending again after a lost connection can't post it twice. Without a colon: MINION's own messages have one in their keys, and some of those count as a yes. */
  idempotencyKey: z.string().min(8).max(100).regex(/^[^:]*$/),
  to: agentAddressSchema,
  /** May be blank when there are pictures or a video. */
  body: z.string().max(100_000),
  pictures: newPicturesSchema.optional(),
  video: newVideoSchema.optional(),
  /**
   * now: read during the current turn, after the agent's current step, or else at the start of the next one.
   * queue: read when the current turn ends. interrupt: stops the current turn, then delivers.
   * All release an `owner_paused` hold on the task, or resume a paused lead or role.
   * A task in `review` goes back to its worker, one that works or is checked does so instead of being
   * reviewed. Where the owner has to decide first, the message waits for the task's next turn.
   * `conflict` for a task that is being merged, or is merged, accepted, closed or cancelled.
   */
  mode: z.enum(['now', 'queue', 'interrupt']),
  /**
   * An ended chat of the same role. `same`: it goes on, with all that its agent remembers. `summary`: a new
   * chat starts from its handoff. The chat that is open now ends in the same step as the message is stored.
   * Refused, and nothing changes: `busy` while that one works, `conflict` when it can't be done, with the
   * `Continuation` as details. For a chat that is open by now it is a usual message.
   */
  goOn: z.strictObject({ sessionId: idSchema, as: z.enum(['same', 'summary']) }).optional(),
});
export const sendMessageSchema = messageShape.refine(({ body, pictures, video }) => body.trim() !== '' || pictures !== undefined || video !== undefined, { path: ['body'], message: 'Must not be empty' });

/**
 * Why nobody can go on with an ended chat. `task`: it belongs to a task. `role_gone`, `role_off`: its role was
 * deleted or switched off. `unanswered`: the provider never had it. `lost`: the provider no longer has it. `full`:
 * it became too long. The rest is about its account, which alone has it: removed, no longer one of the role,
 * signed out, or paused.
 */
export const goOnProblemSchema = z.enum(['task', 'role_gone', 'role_off', 'unanswered', 'lost', 'full', 'account_gone', 'other_account', 'signed_out', 'account_off']);
export type GoOnProblem = z.infer<typeof goOnProblemSchema>;

export const continuationSchema = z.object({
  /** Null when it can be tried. Only the provider knows whether it still has the conversation. */
  problem: goOnProblemSchema.nullable(),
  /** Whether a new chat can start from its summary. */
  canSummarize: z.boolean(),
  /** The open chat of its role works. It has to end its turn before another one can take its place. */
  isBusy: z.boolean(),
});
export type Continuation = z.infer<typeof continuationSchema>;

/** What the message is from now on, as a whole. */
export const editMessageSchema = z
  .strictObject({
    body: messageShape.shape.body,
    /** Those of its pictures that stay, sheets of its video too. The others go. */
    keepPictures: z.array(idSchema).max(MAX_PICTURES + MAX_VIDEO_SHEETS),
    /** New ones, which come after those that stay. */
    pictures: newPicturesSchema.optional(),
    /** Only when it has none that stays. */
    video: newVideoSchema.optional(),
  })
  .refine(({ body, keepPictures, pictures, video }) => body.trim() !== '' || keepPictures.length > 0 || pictures !== undefined || video !== undefined, { path: ['body'], message: 'Must not be empty' });

export const routes = {
  // Access ------------------------------------------------------------------
  health: route({
    method: 'GET',
    path: '/healthz',
    access: 'public',
    response: z.object({ ok: z.literal(true), version: z.string() }),
  }),
  /**
   * Uses up a one-time code and sets the device cookie. The token is only in the Set-Cookie
   * header. The device kind comes from the code. `expired` for every code that can't be used,
   * unknown ones included. Attempts are limited: `too_many_requests`.
   */
  exchangeCode: route({
    method: 'POST',
    path: '/api/auth/exchange',
    access: 'public',
    body: z.strictObject({ code: z.union([oneTimeCodeSchema, typedCodeSchema]), name: nameSchema }),
    response: z.object({ device: deviceViewSchema }),
  }),
  me: route({
    method: 'GET',
    path: '/api/auth/me',
    access: 'device',
    /** `local`: whether `local` routes work from here, so the UI can say why a button is missing. */
    response: z.object({ device: deviceViewSchema, local: z.boolean() }),
  }),
  /** Revokes the calling device and clears its cookie. */
  signOut: route({ method: 'POST', path: '/api/auth/sign-out', access: 'device', response: ok }),
  /** Creates a remote one-time code for the QR code of a phone. A new one replaces an unused earlier one. */
  createPairing: route({
    method: 'POST',
    path: '/api/pairing',
    access: 'local',
    /** One of the allowed hosts from the settings, otherwise `rule_broken`. */
    body: z.strictObject({ host: allowedHostSchema }),
    response: pairingSchema,
  }),
  cancelPairing: route({ method: 'DELETE', path: '/api/pairing', access: 'local', response: ok }),
  listDevices: route({
    method: 'GET',
    path: '/api/devices',
    access: 'device',
    response: z.object({ devices: z.array(deviceViewSchema) }),
  }),
  /** Also closes the device's open sockets. */
  revokeDevice: route({ method: 'DELETE', path: '/api/devices/:id', access: 'local', params: byId, response: ok }),

  // Machine -----------------------------------------------------------------
  overview: route({ method: 'GET', path: '/api/overview', access: 'device', response: overviewSchema }),
  setup: route({ method: 'GET', path: '/api/setup', access: 'device', response: setupViewSchema }),
  /** Starts to install Git or the program of an agent, or its newer version. Refused as `busy` while another install runs. */
  startInstall: route({ method: 'POST', path: '/api/install', access: 'local', body: z.strictObject({ name: installableSchema }), response: installSchema }),
  /** The one that runs, or how the latest one ended. Null when there is none. */
  getInstall: route({ method: 'GET', path: '/api/install', access: 'local', response: z.object({ install: installSchema.nullable() }) }),
  /** Stops this one and deletes what it had fetched, or forgets it when it has ended. */
  stopInstall: route({ method: 'DELETE', path: '/api/install/:id', access: 'local', params: byId, response: ok }),
  /** Deletes the copy this app installed. Refused as `busy` while an agent uses it. Others on this computer stay. */
  removeProgram: route({ method: 'DELETE', path: '/api/programs/:name', access: 'local', params: z.object({ name: providerIdSchema }), response: ok }),
  system: route({ method: 'GET', path: '/api/system', access: 'device', response: systemViewSchema }),
  getSettings: route({ method: 'GET', path: '/api/settings', access: 'device', response: settingsSchema }),
  updateSettings: route({
    method: 'PATCH',
    path: '/api/settings',
    access: 'device',
    body: atLeastOne(generalSettingsPatchSchema),
    response: settingsSchema,
  }),
  /** Program paths, allowed hosts and the worktree folder. */
  updateMachineSettings: route({
    method: 'PATCH',
    path: '/api/settings/machine',
    access: 'local',
    body: atLeastOne(machineSettingsPatchSchema),
    response: settingsSchema,
  }),

  /** What the app keeps on the disk, as last measured. */
  storage: route({ method: 'GET', path: '/api/storage', access: 'device', response: storageViewSchema }),
  /** Removes what is no longer needed, whatever its age. Never touches work that isn't on a branch, or anything in use. */
  cleanStorage: route({ method: 'POST', path: '/api/storage/clean', access: 'device', response: storageViewSchema }),

  // Projects ----------------------------------------------------------------
  listProjects: route({
    method: 'GET',
    path: '/api/projects',
    access: 'device',
    response: z.object({ projects: z.array(projectViewSchema) }),
  }),
  /**
   * Creates the roles of TEAM_TEMPLATE, those in `team`, or a copy of another project's team and rules.
   * A folder that was in the app before comes back with the team it had. With `team` it gets that one:
   * earlier roles that aren't in it go, except those that unfinished tasks use (see `takesOver`).
   */
  addProject: route({
    method: 'POST',
    path: '/api/projects',
    access: 'local',
    body: z
      .strictObject({
        ...folderShape,
        name: nameSchema.optional(),
        /** Take roles, assignments and rules from this project. */
        copyTeamFrom: idSchema.optional(),
        team: newTeamSchema.optional(),
        /** The owner knows that the app itself runs from this folder. Without it, the reason is `runs_app`. */
        acceptRunsApp: z.literal(true).optional(),
      })
      .refine(({ copyTeamFrom, team }) => copyTeamFrom === undefined || team === undefined, 'Copy a team or bring one, not both'),
    response: projectViewSchema,
  }),
  /**
   * Only looks whether a folder can be added, and on which branch work would start. Refuses what `addProject` refuses,
   * with the same details, except for `runs_app`, which the owner can agree to.
   */
  checkFolder: route({
    method: 'POST',
    path: '/api/projects/check',
    access: 'local',
    body: z.strictObject(folderShape),
    response: z.object({ rootPath: z.string(), branch: z.string() }),
  }),
  /**
   * Starts to clone into a new folder `name` inside `parent`. Refused at once with a CloneProblem as
   * details for what is wrong with the request, and as `busy` while another clone runs. Git never
   * asks for a password: the owner's own Git setup signs in, or it fails.
   */
  startClone: route({
    method: 'POST',
    path: '/api/clone',
    access: 'local',
    body: z.strictObject({
      address: z.string().trim().min(1).max(2000),
      parent: z.string().trim().min(1).max(1000),
      name: z.string().trim().min(1).max(100),
    }),
    response: cloneSchema,
  }),
  getClone: route({
    method: 'GET',
    path: '/api/clone',
    access: 'local',
    response: z.object({
      /** The one that runs, or how the latest one ended. Null when there is none. */
      clone: cloneSchema.nullable(),
      /** A folder that is there and that a next one could go into. Only a suggestion. */
      parent: z.string(),
    }),
  }),
  /** Stops this one and deletes what it had fetched, or forgets it when it has ended. Another one goes on. */
  stopClone: route({ method: 'DELETE', path: '/api/clone/:id', access: 'local', params: byId, response: ok }),
  /** What a first commit of a folder without a repository, or without a commit, would hold. Changes nothing in the folder. */
  previewFirstCommit: route({
    method: 'POST',
    path: '/api/first-commit/preview',
    access: 'local',
    body: z.strictObject({ rootPath: z.string().trim().min(1).max(1000) }),
    response: firstCommitSchema,
  }),
  /**
   * Makes the folder a Git repository, if it is none, whose first commit holds what the preview listed, and adds the
   * rest to .gitignore. `stale` when the folder's files are not those of the preview any more.
   */
  makeFirstCommit: route({
    method: 'POST',
    path: '/api/first-commit',
    access: 'local',
    body: z.strictObject({ rootPath: z.string().trim().min(1).max(1000), fingerprint: z.string().min(1).max(100), includeLarge: z.boolean() }),
    response: ok,
  }),
  /** Looks at the committed files of a folder, whether it is a project already or not. Uses no agent. Refuses the folders that hold no usable repository as `addProject` does, and gives up a scan that takes too long as `unavailable` with a SlowScan. */
  scanFolder: route({
    method: 'POST',
    path: '/api/team-proposal/scan',
    access: 'local',
    body: z.strictObject(folderShape),
    response: z.object({
      scan: projectScanSchema,
      /** The base branch, whose last commit was looked at. */
      branch: z.string(),
      /** Those the project has, or had when it was in the app. Without the Manager. Empty for a folder that was never in the app. */
      earlierRoles: z.array(earlierRoleSchema),
      /** Which one `proposeTeam` would ask now. */
      account: proposalAccountSchema.nullable(),
      /** Why there is none. */
      noAccount: z.string().nullable(),
      /** The one that works on another proposal at this moment. After a reload the page knows it only from here. */
      asking: proposalAccountSchema.nullable(),
    }),
  }),
  /**
   * Creates nothing. With an account it is one turn of its agent, which uses its quota; without one
   * the team comes from the scan. Always answers with a team, and with `problem` when the agent
   * gave none. `invalid` for a project without code when there is no goal; `busy` while an agent is
   * asked already, with its ProposalAccount as details. Without an account it is never `busy`.
   */
  proposeTeam: route({
    method: 'POST',
    path: '/api/team-proposal',
    access: 'local',
    body: z.strictObject({
      ...folderShape,
      /** What the owner wants to build, in the owner's words. */
      goal: z.string().trim().max(MAX_GOAL).optional(),
      accountId: idSchema.nullable(),
    }),
    response: teamProposalSchema,
  }),
  /**
   * Gives a project this team. A role that stays keeps its accounts. Roles that aren't in it go, except those that
   * unfinished tasks use (see `takesOver`).
   */
  replaceTeam: route({
    method: 'PUT',
    path: '/api/projects/:id/team',
    access: 'local',
    params: byId,
    body: z.strictObject({ team: newTeamSchema }),
    response: ok,
  }),
  /** Also for a question that another page asked. `proposeTeam` answers then with a team from the scan. Harmless when nothing is going on. */
  stopTeamProposal: route({ method: 'DELETE', path: '/api/team-proposal', access: 'local', response: ok }),
  getProject: route({ method: 'GET', path: '/api/projects/:id', access: 'device', params: byId, response: projectViewSchema }),
  updateProject: route({
    method: 'PATCH',
    path: '/api/projects/:id',
    access: 'device',
    params: byId,
    /**
     * The approval mode has its own route, because only the PC may change it. For the same reason another
     * device can only set the merge policy to `manual` and the push policy to `ask`: anything else is `forbidden`. With another merge policy,
     * it can't set `leadReviews` to true either, here and for a task. And never `freshReview`.
     */
    body: atLeastOne(
      z.strictObject({
        name: nameSchema.optional(),
        /** The first change to `direct` makes that agent, with the accounts of the Manager. */
        mode: projectModeSchema.optional(),
        mergePolicy: mergePolicySchema.optional(),
        pushPolicy: pushPolicySchema.optional(),
        /** Counts at once for all open tasks without a choice of their own, also for those in review. */
        leadReviews: z.boolean().optional(),
        freshReview: z.boolean().optional(),
        /** Counts from the next turn of each agent. */
        agentTodos: z.boolean().optional(),
        maxTurnsPerHour: z.number().int().min(1).max(1000).optional(),
        /** `rule_broken` for `helpers` in a project that no helper works for. */
        runsOn: projectPlaceSchema.optional(),
      }),
    ),
    response: projectViewSchema,
  }),
  /** Tokens, never money. Changes with every turn that ends. */
  projectUsage: route({ method: 'GET', path: '/api/projects/:id/usage', access: 'device', params: byId, response: projectUsageSchema }),
  /** Counts from the next turn of each agent. */
  setApprovalMode: route({
    method: 'PUT',
    path: '/api/projects/:id/approval-mode',
    access: 'local',
    params: byId,
    body: z.strictObject({ mode: approvalModeSchema }),
    response: projectViewSchema,
  }),
  /**
   * Sets the approval mode, the merge policy and who reviews, all at once, see `AUTONOMY`. Another device can only choose `ask`:
   * anything else is `forbidden`. Counts at once for work in review, and for agents from their next turn.
   */
  setAutonomy: route({
    method: 'PUT',
    path: '/api/projects/:id/autonomy',
    access: 'device',
    params: byId,
    body: z.strictObject({ level: autonomySchema }),
    response: projectViewSchema,
  }),
  /** Which ignored files new worktrees get. Local, because agents can then read them. Replaces the list. */
  setCopyFiles: route({
    method: 'PUT',
    path: '/api/projects/:id/copy-files',
    access: 'local',
    params: byId,
    body: z.strictObject({ files: z.array(z.string().trim().min(1).max(500)).max(50) }),
    response: projectViewSchema,
  }),
  /** Ignored files in the owner's checkout that a project may need, such as `.env`. Names only, never content. */
  copyFileCandidates: route({
    method: 'GET',
    path: '/api/projects/:id/copy-files/candidates',
    access: 'local',
    params: byId,
    response: z.object({ files: z.array(z.string()) }),
  }),
  /** Rules for every role in the project. They apply from the next session of each agent. */
  saveRules: route({
    method: 'PUT',
    path: '/api/projects/:id/rules',
    access: 'device',
    params: byId,
    body: z.strictObject({ rules: z.string().max(20_000) }),
    response: z.object({ rules: z.string() }),
  }),
  /** What the owner can open outside the app: the project's folder and page, or with `taskId` the folder of that task. */
  getOpening: route({
    method: 'GET',
    path: '/api/projects/:id/open',
    access: 'local',
    params: byId,
    query: z.object({ taskId: idSchema.optional() }),
    response: openingSchema,
  }),
  /**
   * Starts one of the owner's own programs on this computer. `not_found` for a task of another project, `rule_broken`
   * for a folder that is gone or a page that isn't there, `unavailable` for a program that isn't.
   */
  openProject: route({ method: 'POST', path: '/api/projects/:id/open', access: 'local', params: byId, body: openRequestSchema, response: ok }),
  /** Only takes it out of the app. Never touches the repository. `busy` while a turn runs. */
  removeProject: route({ method: 'DELETE', path: '/api/projects/:id', access: 'device', params: byId, response: ok }),
  /** Reads minion.json from the base branch now. */
  projectConfig: route({
    method: 'GET',
    path: '/api/projects/:id/config',
    access: 'device',
    params: byId,
    response: z.object({
      found: z.boolean(),
      /** Null when the file is broken. */
      config: projectConfigSchema.nullable(),
      error: z.string().nullable(),
    }),
  }),
  snapshot: route({
    method: 'GET',
    path: '/api/projects/:id/snapshot',
    access: 'device',
    params: byId,
    response: projectSnapshotSchema,
  }),
  /** What is merged and not on the remote yet, as far as this computer knows. Doesn't ask the remote. */
  getPush: route({ method: 'GET', path: '/api/projects/:id/push', access: 'device', params: byId, response: pushViewSchema }),
  /** Exactly what was shown. Answers before the push has ended, see `push.changed`. */
  push: route({ method: 'POST', path: '/api/projects/:id/push', access: 'device', params: byId, body: pushChoiceSchema, response: pushViewSchema }),
  listRoles: route({
    method: 'GET',
    path: '/api/projects/:id/roles',
    access: 'device',
    params: byId,
    response: z.object({ roles: z.array(roleSchema) }),
  }),
  /** Creates or replaces the role, bindings included. Of DIRECT_ROLE only the bindings and instructions count. `rule_broken` for a lead that can write, or a binding clash. */
  saveRole: route({
    method: 'PUT',
    path: '/api/projects/:id/roles/:name',
    access: 'device',
    params: roleParams,
    body: roleInputSchema,
    response: roleSchema,
  }),
  /** `conflict` while tasks use it, `busy` while it answers the owner. The lead role can't be deleted. */
  deleteRole: route({
    method: 'DELETE',
    path: '/api/projects/:id/roles/:name',
    access: 'device',
    params: roleParams,
    response: ok,
  }),

  // Memory ------------------------------------------------------------------
  /** Pinned first, then newest. `projectId`: its notes and those for all projects. Left out: only the latter. */
  listNotes: route({
    method: 'GET',
    path: '/api/notes',
    access: 'device',
    query: z.object({ projectId: idSchema.optional(), q: z.string().max(200).optional() }),
    response: z.object({ notes: z.array(noteSchema) }),
  }),
  /** `projectId` null: for all projects. `rule_broken` beyond MAX_NOTES. */
  createNote: route({
    method: 'POST',
    path: '/api/notes',
    access: 'device',
    body: z.strictObject({ projectId: idSchema.nullable(), text: noteTextSchema, pinned: z.boolean().optional() }),
    response: noteSchema,
  }),
  /** `approved` accepts a proposal, `retired` brings one back. Editing a note keeps its author. */
  updateNote: route({
    method: 'PATCH',
    path: '/api/notes/:id',
    access: 'device',
    params: byId,
    body: atLeastOne(z.strictObject({ text: noteTextSchema.optional(), pinned: z.boolean().optional(), approved: z.literal(true).optional(), retired: z.literal(false).optional() })),
    response: noteSchema,
  }),
  deleteNote: route({ method: 'DELETE', path: '/api/notes/:id', access: 'device', params: byId, response: ok }),

  // Terminals, on the PC only -----------------------------------------------
  listTerminals: route({ method: 'GET', path: '/api/projects/:id/terminals', access: 'local', params: byId, response: z.array(terminalViewSchema) }),
  /** `conflict` when there are `MAX_TERMINALS` already. Input and output go through the socket at `TERMINAL_PATH`. */
  openTerminal: route({ method: 'POST', path: '/api/projects/:id/terminals', access: 'local', params: byId, body: openTerminalSchema, response: terminalViewSchema }),
  /** Ends what runs in it. */
  closeTerminal: route({ method: 'DELETE', path: '/api/terminals/:id', access: 'local', params: byId, response: ok }),

  // Brain -------------------------------------------------------------------
  /** Of the project, or with `taskId` of the work of that task. */
  projectFiles: route({
    method: 'GET',
    path: '/api/projects/:id/files',
    access: 'device',
    params: byId,
    query: z.object({ taskId: idSchema.optional() }),
    response: fileTreeSchema,
  }),
  /** `tree`: the `sha` of the files that the reader sees, which saves looking for them again. `not_found` when it isn't there. */
  projectFile: route({
    method: 'GET',
    path: '/api/projects/:id/file',
    access: 'device',
    params: byId,
    query: z.object({ taskId: idSchema.optional(), tree: shaSchema.optional(), path: z.string().min(1).max(1_000) }),
    response: shownFileSchema,
  }),
  /**
   * Writes a file that is there, in the project's folder or that of a task. `stale` with a SavedFile when it is no longer the one the
   * owner saw, `rule_broken` for what `projectFile` calls read-only, `unavailable` when another program holds it.
   */
  saveFile: route({
    method: 'PUT',
    path: '/api/projects/:id/file',
    access: 'local',
    params: byId,
    body: saveFileSchema.extend({ taskId: idSchema.optional() }),
    // JSON writes some characters with six.
    maxBytes: 6 * MAX_SHOWN_FILE_CHARS + 10_000,
    response: savedFileSchema,
  }),
  /** `conflict` when there is something of this name, `rule_broken` where none can be made, or when Git would leave it out. */
  makeFile: route({
    method: 'POST',
    path: '/api/projects/:id/file',
    access: 'local',
    params: byId,
    body: makeFileSchema.extend({ taskId: idSchema.optional() }),
    response: changedTreeSchema,
  }),
  /** A file or a folder. Refused like `makeFile`, and `unavailable` when another program holds it. */
  renameFile: route({
    method: 'POST',
    path: '/api/projects/:id/file/name',
    access: 'local',
    params: byId,
    body: renameFileSchema.extend({ taskId: idSchema.optional() }),
    response: changedTreeSchema,
  }),
  /** In the files that `projectFiles` lists. Not in those that are binary, very large or usually hold secrets. */
  searchFiles: route({
    method: 'GET',
    path: '/api/projects/:id/files/search',
    access: 'device',
    params: byId,
    query: fileSearchSchema.extend({ matchCase: queryFlag.default(false), taskId: idSchema.optional() }),
    response: foundInFilesSchema,
  }),
  /** Where something of exactly this name is defined, as far as the index knows. Empty before the first index. */
  projectSymbol: route({
    method: 'GET',
    path: '/api/projects/:id/symbol',
    access: 'device',
    params: byId,
    query: z.object({ name: z.string().min(1).max(200) }),
    response: z.array(symbolPlaceSchema),
  }),
  projectGraph: route({
    method: 'GET',
    path: '/api/projects/:id/brain',
    access: 'device',
    params: byId,
    /** Null before the first index. */
    response: z.object({ status: brainStatusSchema, graph: projectGraphSchema.nullable() }),
  }),
  brainNode: route({
    method: 'GET',
    path: '/api/projects/:id/brain/nodes/:node',
    access: 'device',
    params: z.object({ id: idSchema, node: z.string().min(1).max(200) }),
    response: brainNodeDetailSchema,
  }),
  searchProject: route({
    method: 'GET',
    path: '/api/projects/:id/search',
    access: 'device',
    params: byId,
    query: z.object({ q: textSchema(500), limit: queryNumber().min(1).max(50).default(20) }),
    response: z.object({ hits: z.array(searchHitSchema) }),
  }),
  /** Indexes the base branch again now. The result arrives as `brain.updated`. */
  reindex: route({ method: 'POST', path: '/api/projects/:id/brain/index', access: 'device', params: byId, response: ok }),

  // Phone access ------------------------------------------------------------
  phoneAccess: route({ method: 'GET', path: '/api/phone-access', access: 'device', response: phoneAccessSchema }),
  /** Sets up the route on the private network and checks it from outside. Repeat it after each fix. */
  turnOnPhoneAccess: route({ method: 'POST', path: '/api/phone-access', access: 'local', response: phoneAccessSchema }),
  /** Removes only the route this app made, and closes the remote port. Paired phones stay paired. */
  turnOffPhoneAccess: route({ method: 'DELETE', path: '/api/phone-access', access: 'local', response: phoneAccessSchema }),

  // Home network ------------------------------------------------------------
  homeNetwork: route({ method: 'GET', path: '/api/home-network', access: 'device', response: homeNetworkSchema }),
  /** Opens the port. Makes the certificate the first time. Repeat it after `failed`. */
  turnOnHomeNetwork: route({ method: 'POST', path: '/api/home-network', access: 'local', response: homeNetworkSchema }),
  /** Closes the port and cuts off who is connected. The certificate and the paired PCs stay. */
  turnOffHomeNetwork: route({ method: 'DELETE', path: '/api/home-network', access: 'local', response: homeNetworkSchema }),
  /** A new certificate for the addresses of now. Every other PC has to trust it again. */
  renewHomeCertificate: route({ method: 'POST', path: '/api/home-network/certificate', access: 'local', response: homeNetworkSchema }),
  /** A code to type on the other PC. `rule_broken` while the address is not on. */
  createHomePairing: route({ method: 'POST', path: '/api/home-network/pairing', access: 'local', response: homePairingSchema }),

  /** Withdraws the code that was not used yet. */
  cancelHomePairing: route({ method: 'DELETE', path: '/api/home-network/pairing', access: 'local', response: ok }),

  // Linked computers --------------------------------------------------------
  // `unavailable` while LINK_ENABLED is false. These are for the page of this computer. A linked one can call none of them, see `linkMessages`.
  linkState: route({ method: 'GET', path: '/api/link', access: 'device', response: linkStateSchema }),
  /** Opens the port for linked computers. Makes the key of this one the first time. Repeat it after `failed`. */
  turnOnLink: route({ method: 'POST', path: '/api/link', access: 'local', response: linkStateSchema }),
  /** Closes the port and ends what runs here for others. The linked computers stay linked. */
  turnOffLink: route({ method: 'DELETE', path: '/api/link', access: 'local', response: linkStateSchema }),
  /** A new key for this computer. Ends every link, and each one has to be paired again. */
  renewLinkIdentity: route({ method: 'POST', path: '/api/link/identity', access: 'local', response: linkStateSchema }),
  /** The one that is going on, or how the latest one ended. Null when there is none. */
  linkPairing: route({ method: 'GET', path: '/api/link/pairing', access: 'local', response: z.object({ pairing: linkPairingSchema.nullable() }) }),
  /** A code to type on the other computer. `rule_broken` while the link is off, `busy` while another pairing goes on. */
  createLinkPairing: route({ method: 'POST', path: '/api/link/pairing', access: 'local', response: linkPairingSchema }),
  /** Withdraws the code, or ends the pairing on both sides. */
  cancelLinkPairing: route({ method: 'DELETE', path: '/api/link/pairing', access: 'local', response: ok }),
  /** Dials once and never again by itself. How it goes on comes from `linkPairing`. */
  joinLink: route({
    method: 'POST',
    path: '/api/link/join',
    access: 'local',
    body: z.strictObject({ address: linkAddressSchema, code: linkCodeSchema }),
    response: linkPairingSchema,
  }),
  /** With `number` where the code was typed: what the other screen shows. Without it on the other computer, and only after that. `conflict` otherwise. */
  confirmLinkPairing: route({
    method: 'POST',
    path: '/api/link/pairing/confirm',
    access: 'local',
    body: z.strictObject({ number: pairingNumberSchema.optional() }),
    response: linkPairingSchema,
  }),
  /** "The numbers differ", or "that isn't my computer". */
  rejectLinkPairing: route({ method: 'POST', path: '/api/link/pairing/reject', access: 'local', response: ok }),
  /** Looks for LINK_FIND_MS in the home network for computers that show a code. Connects to none of them. */
  findMachines: route({ method: 'POST', path: '/api/link/find', access: 'local', response: findingSchema }),
  foundMachines: route({ method: 'GET', path: '/api/link/find', access: 'local', response: findingSchema }),
  /**
   * At once, from either side: ends the jobs of both directions and deletes what is here of its projects. `conflict` while that computer is
   * there and a handover to it can't be undone, because then it ends by itself. Once it is away, the owner may give up on it: nothing starts
   * here by itself afterwards, and `recoverMain` takes the project back.
   *
   * Also `conflict`, with `{ reason: 'copy' }` in its details, while a project of that computer lies here complete and only waits for its
   * word (`prepared`, `in`). That can be the last copy: see `takeHandover`. `copyMayGo`: the owner knows, and it is deleted. This also
   * deletes one of a computer that is no longer linked, because the other one ended the link.
   */
  unlinkMachine: route({ method: 'DELETE', path: '/api/machines/:id', access: 'local', params: byId, body: z.strictObject({ copyMayGo: z.literal(true).optional() }).optional(), response: ok }),
  /**
   * What this computer does for that one. Replaces all of it, and ends running jobs that it no longer covers.
   * `severalMains`: the owner knows that programs of one main can read and change the projects of the others here.
   * `rule_broken` without it when this lends to a second one.
   */
  setLending: route({
    method: 'PUT',
    path: '/api/machines/:id/lending',
    access: 'local',
    params: byId,
    body: z.strictObject({ lending: lendingSchema, severalMains: z.literal(true).optional() }),
    response: machineViewSchema,
  }),
  /** Deletes what this computer keeps of a project of that main. `busy` while a job uses it. */
  deleteProjectCopy: route({
    method: 'DELETE',
    path: '/api/machines/:id/copies/:projectId',
    access: 'local',
    params: z.object({ id: idSchema, projectId: idSchema }),
    response: ok,
  }),
  /** What runs here for other computers, and what ended lately. Only to look at: nothing here changes, answers or stops it, because its main decides. */
  listLentWork: route({ method: 'GET', path: '/api/lent-work', access: 'device', response: lentWorkListSchema }),
  /** What its agent does. `after`: the `revision` of the last answer, to get only what is new. `not_found` once nothing of it is kept any more. */
  getLentWork: route({
    method: 'GET',
    path: '/api/lent-work/:id/:jobId',
    access: 'device',
    params: z.object({ id: idSchema, jobId: idSchema }),
    query: z.object({ after: queryNumber().nonnegative().default(0) }),
    response: lentWorkPageSchema,
  }),
  /**
   * The helpers of a project, all of them, and which checks they may run. One that is left out deletes its copy.
   * `helperGates` null: DEFAULT_HELPER_GATES. `rule_broken` for a project that this computer isn't the main of.
   */
  setProjectMachines: route({
    method: 'PUT',
    path: '/api/projects/:id/machines',
    access: 'local',
    params: byId,
    body: z.strictObject({
      helpers: z
        .array(projectHelperSchema)
        .max(50)
        .refine(all => new Set(all.map(({ machineId }) => machineId)).size === all.length, 'Every computer only once'),
      helperGates: z.array(z.string().min(1).max(40)).max(20).nullable(),
    }),
    response: projectViewSchema,
  }),
  /**
   * Goes on here with the commits of a helper that is gone. From then on they run on this computer without an approval, so it
   * is for the commit that was shown: `stale` for another one. `conflict` for a task that doesn't wait for this.
   */
  continueHere: route({
    method: 'POST',
    path: '/api/tasks/:id/continue-here',
    access: 'local',
    params: byId,
    body: z.strictObject({ headSha: shaSchema }),
    response: taskViewSchema,
  }),
  /** Those that are going on, and the latest one of each project. */
  listHandovers: route({ method: 'GET', path: '/api/handovers', access: 'device', response: z.object({ handovers: z.array(handoverViewSchema) }) }),
  /** Offers the project to a linked computer as its new main. */
  proposeHandover: route({
    method: 'POST',
    path: '/api/projects/:id/handover',
    access: 'local',
    params: byId,
    body: z.strictObject({ machineId: idSchema }),
    response: handoverViewSchema,
  }),
  /** On the new main. An empty folder, or a clone of the project without changes of its own. */
  acceptHandover: route({
    method: 'POST',
    path: '/api/handovers/:id/accept',
    access: 'local',
    params: byId,
    body: z.strictObject({ rootPath: z.string().trim().min(1).max(1000) }),
    response: handoverViewSchema,
  }),
  /** On either side, also to refuse it. `conflict` once `canCancelHandover` says no. */
  cancelHandover: route({ method: 'POST', path: '/api/handovers/:id/cancel', access: 'local', params: byId, response: handoverViewSchema }),
  /**
   * The old main is gone for good, and its word that it gave the project up never came. Makes what lies here complete (`prepared`, `in`) the
   * project, and unlinks that computer, in one step. It then waits for `confirmHandover` like any other that arrived. `name`: that of the
   * project in the handover, typed by the owner. `conflict` while that computer is connected, or when the project has arrived meanwhile.
   * Only when it never runs again: it may not have given the project up, and then both work until they are linked again and both rest, see
   * `chooseMain`.
   */
  takeHandover: route({
    method: 'POST',
    path: '/api/handovers/:id/take',
    access: 'local',
    params: byId,
    body: z.strictObject({ name: nameSchema }),
    response: projectViewSchema,
  }),
  /** What came along with an arrived project. */
  reviewHandover: route({ method: 'GET', path: '/api/handovers/:id/review', access: 'local', params: byId, response: handoverReviewSchema }),
  /** The owner has looked at it. From now on the project may run here. */
  confirmHandover: route({ method: 'POST', path: '/api/handovers/:id/confirm', access: 'local', params: byId, response: projectViewSchema }),
  /**
   * Makes this computer the main again although the other one has the project, or was given it and never said that it took it. Only after
   * unlinking that one, and only when it never runs again: otherwise both would merge and push until they meet. Then both rest, see
   * `chooseMain`. Ends a handover that is still open. `name`: that of the project, typed by the owner.
   */
  recoverMain: route({
    method: 'POST',
    path: '/api/projects/:id/recover-main',
    access: 'local',
    params: byId,
    body: z.strictObject({ name: nameSchema }),
    response: projectViewSchema,
  }),
  /** Ends a `main_conflict`. The chosen computer goes on, and the other one keeps a copy to read. */
  chooseMain: route({
    method: 'POST',
    path: '/api/projects/:id/main',
    access: 'local',
    params: byId,
    body: z.strictObject({ main: z.enum(['here', 'there']) }),
    response: projectViewSchema,
  }),

  // Lead and conversation ---------------------------------------------------
  /** A repeated key returns the first message. */
  sendMessage: route({
    method: 'POST',
    path: '/api/projects/:id/messages',
    access: 'device',
    params: byId,
    body: sendMessageSchema,
    maxBytes: MAX_PICTURE_BODY_BYTES,
    response: messageViewSchema,
  }),
  /**
   * Changes a message of the owner that waits. It keeps its id and its place. `expired` once an agent has
   * read it, or may have: a turn that failed had it. `rule_broken` for one of somebody else, and for an answer to
   * a question. `conflict` when a picture to keep is no longer there.
   */
  editMessage: route({
    method: 'PATCH',
    path: '/api/projects/:id/messages/:messageId',
    access: 'device',
    params: z.object({ id: idSchema, messageId: idSchema }),
    body: editMessageSchema,
    maxBytes: MAX_PICTURE_BODY_BYTES,
    response: messageViewSchema,
  }),
  /** One that was sent to `VIDEO_PATH` and is no longer wanted. Does nothing to one that came with a message or a task. */
  discardVideo: route({ method: 'DELETE', path: '/api/projects/:id/videos/:videoId', access: 'device', params: z.object({ id: idSchema, videoId: idSchema }), response: ok }),
  resumeLead: route({
    method: 'POST',
    path: '/api/projects/:id/lead/resume',
    access: 'device',
    params: byId,
    response: projectViewSchema,
  }),
  /** Ends the lead's session. The next turn starts a new one from its handoff. `busy` while a turn runs. */
  newLeadSession: route({
    method: 'POST',
    path: '/api/projects/:id/lead/new-session',
    access: 'device',
    params: byId,
    response: ok,
  }),
  /** The same two for the conversation with another role. */
  resumeRole: route({
    method: 'POST',
    path: '/api/projects/:id/roles/:name/resume',
    access: 'device',
    params: z.object({ id: idSchema, name: roleNameSchema }),
    response: projectViewSchema,
  }),
  newRoleSession: route({
    method: 'POST',
    path: '/api/projects/:id/roles/:name/new-session',
    access: 'device',
    params: z.object({ id: idSchema, name: roleNameSchema }),
    response: ok,
  }),
  listSessions: route({
    method: 'GET',
    path: '/api/projects/:id/sessions',
    access: 'device',
    params: byId,
    query: z.object({ archived: queryFlag.default(false), q: z.string().max(200).optional() }),
    response: z.object({ sessions: z.array(sessionViewSchema) }),
  }),
  /** Archives all sessions of the project that have ended, and leaves open ones alone. Each can be restored with `updateSession`. */
  archiveEndedSessions: route({
    method: 'POST',
    path: '/api/projects/:id/sessions/archive-ended',
    access: 'device',
    params: byId,
    response: ok,
  }),
  timeline: route({
    method: 'GET',
    path: '/api/sessions/:id/timeline',
    access: 'device',
    params: byId,
    query: z.object({
      /** `nextBefore` of the page after it. Left out: the newest page. */
      before: queryNumber().positive().optional(),
      limit: queryNumber().min(1).max(TIMELINE_PAGE_MAX).default(TIMELINE_PAGE_DEFAULT),
    }),
    response: timelinePageSchema,
  }),
  /** Whether the owner can go on with an ended session, see `goOn` of a message. */
  continuation: route({
    method: 'GET',
    path: '/api/projects/:id/sessions/:sessionId/continuation',
    access: 'device',
    params: z.object({ id: idSchema, sessionId: idSchema }),
    response: continuationSchema,
  }),
  /** Archiving ends the session. `busy` while a turn runs. */
  updateSession: route({
    method: 'PATCH',
    path: '/api/sessions/:id',
    access: 'device',
    params: byId,
    body: atLeastOne(z.strictObject({ title: nameSchema.optional(), archived: z.boolean().optional() })),
    response: sessionViewSchema,
  }),
  /**
   * Stops the running turn and keeps it stopped: a task gets an `owner_paused` hold, the lead
   * or role is paused, both before the turn is told to end. `interrupted` is false when nothing was
   * running; then nothing is paused either.
   */
  interruptSession: route({
    method: 'POST',
    path: '/api/sessions/:id/interrupt',
    access: 'device',
    params: byId,
    response: z.object({ interrupted: z.boolean() }),
  }),
  /** The owner may also answer a question that was meant for the lead. `conflict` when it has an answer, `invalid` for what can't be chosen. */
  answerQuestion: route({
    method: 'POST',
    path: '/api/questions/:id/answer',
    access: 'device',
    params: byId,
    body: questionAnswerSchema,
    response: questionViewSchema,
  }),
  /**
   * Several at once, so that whoever asked reads all of them in one turn. `answered`: those that took the answer. The others had one
   * already. `conflict` when that goes for all of them. One that can't be chosen is `invalid`, and then none is stored.
   */
  answerQuestions: route({
    method: 'POST',
    path: '/api/projects/:id/answers',
    access: 'device',
    params: byId,
    body: z.strictObject({ answers: z.array(z.strictObject({ questionId: idSchema, given: questionAnswerSchema })).min(1).max(100) }),
    response: z.object({ answered: z.array(idSchema) }),
  }),

  // Tasks -------------------------------------------------------------------
  createTask: route({
    method: 'POST',
    path: '/api/projects/:id/tasks',
    access: 'device',
    params: byId,
    body: z.strictObject({
      title: textSchema(200),
      brief: textSchema(TASK_BRIEF_MAX_CHARS),
      acceptance: textSchema(8000),
      role: roleNameSchema,
      /** Left out: change. Only a report can go to a role that may not write. */
      kind: taskKindSchema.optional(),
      dependsOn: z.array(idSchema).max(50).optional(),
      priority: z.number().int().min(-100).max(100).optional(),
      /** One that an account of the role has while its model is AUTO_MODEL. `invalid` otherwise. */
      model: z.string().trim().min(1).max(100).optional(),
      /** A level that an account of the role has while its effort is AUTO_EFFORT. `invalid` otherwise. */
      effort: effortSchema.optional(),
      /** Left out: as in the project. */
      leadReviews: z.boolean().optional(),
      /** Parks it, so that nothing starts it. */
      backlog: z.boolean().optional(),
      /** THIS_COMPUTER or a helper of the project, otherwise `invalid`. Left out: as the project. */
      runsOn: idSchema.optional(),
      /** For its worker, such as how something should look. */
      pictures: newPicturesSchema.optional(),
      video: newVideoSchema.optional(),
    }),
    maxBytes: MAX_PICTURE_BODY_BYTES,
    response: taskViewSchema,
  }),
  getTask: route({ method: 'GET', path: '/api/tasks/:id', access: 'device', params: byId, response: taskDetailSchema }),
  updateTask: route({
    method: 'PATCH',
    path: '/api/tasks/:id',
    access: 'device',
    params: byId,
    body: atLeastOne(
      z.strictObject({
        priority: z.number().int().min(-100).max(100).optional(),
        dependsOn: z.array(idSchema).max(50).optional(),
        brief: textSchema(20_000).optional(),
        /** The project's own value takes the task's choice back. */
        leadReviews: z.boolean().optional(),
        /** Into the backlog or out of it. `conflict` for a task that isn't `ready`. */
        backlog: z.boolean().optional(),
        /** As in `createTask`. Null: as the project. `conflict` once a computer has something of the task, see `canChoosePlace`. */
        runsOn: idSchema.nullable().optional(),
      }),
    ),
    response: taskViewSchema,
  }),
  /** Takes ended tasks off the board, or puts them back. Without `taskIds` all of them. Nothing of them is deleted. */
  clearTasks: route({
    method: 'POST',
    path: '/api/projects/:id/tasks/clear',
    access: 'device',
    params: byId,
    body: z.strictObject({ cleared: z.boolean(), taskIds: z.array(idSchema).min(1).max(500).optional() }),
    response: z.object({ count: z.number().int().nonnegative() }),
  }),
  taskAction: route({
    method: 'POST',
    path: '/api/tasks/:id/actions',
    access: 'device',
    params: byId,
    body: taskActionSchema,
    response: taskViewSchema,
  }),
  /** From where the branch left the base to `headSha`. `not_found` while the task has no commit. */
  taskDiff: route({
    method: 'GET',
    path: '/api/tasks/:id/diff',
    access: 'device',
    params: byId,
    query: z.object({ path: z.string().min(1).optional(), cursor: z.string().min(1).optional() }),
    response: diffPageSchema.extend({ flags: z.array(reviewFlagSchema) }),
  }),
  /**
   * The same with what its agent hasn't handed in yet, so nothing of it can be approved: `headSha` is no commit here.
   * `not_found` while the task has no folder on this computer.
   */
  taskWork: route({
    method: 'GET',
    path: '/api/tasks/:id/work',
    access: 'device',
    params: byId,
    query: z.object({ path: z.string().min(1).optional(), cursor: z.string().min(1).optional() }),
    response: diffPageSchema,
  }),
  gateRunLog: route({
    method: 'GET',
    path: '/api/gate-runs/:id/log',
    access: 'device',
    params: byId,
    query: z.object({ tail: queryNumber().min(1).max(5000).default(GATE_TAIL_LINES) }),
    response: z.object({ run: gateRunViewSchema, lines: z.array(z.string()), truncated: z.boolean() }),
  }),

  /** The end of what a step printed. `expired` once it has been deleted. */
  toolOutput: route({
    method: 'GET',
    path: '/api/turns/:id/steps/:callId/output',
    access: 'device',
    params: byId.extend({ callId: z.string().min(1).max(300) }),
    response: toolOutputSchema,
  }),

  /** What went on in a project without the owner since then. */
  away: route({ method: 'GET', path: '/api/projects/:id/away', access: 'device', params: byId, query: z.object({ since: queryNumber().nonnegative() }), response: awaySchema }),

  // Holds and approvals -----------------------------------------------------
  createHold: route({ method: 'POST', path: '/api/holds', access: 'device', body: createHoldSchema, response: holdViewSchema }),
  releaseHold: route({ method: 'POST', path: '/api/holds/:id/release', access: 'device', params: byId, response: ok }),
  /**
   * `expired` when it is no longer pending. Merges need the `headSha` that was shown: `stale` for another one.
   * `remember` also allows the same command from now on, in this project. Only on this PC, otherwise
   * `forbidden`, and `rule_broken` for a request without `canRemember`.
   */
  decideApproval: route({
    method: 'POST',
    path: '/api/approvals/:id',
    access: 'device',
    params: byId,
    body: z
      .strictObject({
        decision: z.enum(['allow', 'deny']),
        headSha: shaSchema.optional(),
        remember: z.literal(true).optional(),
        /** Of a merge, as in `approve_merge`. */
        push: pushChoiceSchema.optional(),
      })
      .refine(({ decision, remember }) => !remember || decision === 'allow', 'Only an allowed command can be remembered')
      .refine(({ decision, push }) => !push || decision === 'allow', 'Only an approved merge can be pushed'),
    response: ok,
  }),
  /** Newest first. New ones come only from `decideApproval`. */
  listCommandRules: route({
    method: 'GET',
    path: '/api/projects/:id/command-rules',
    access: 'device',
    params: byId,
    response: z.object({ rules: z.array(commandRuleSchema) }),
  }),
  /** From any device, because it only makes the project stricter. Counts from the next command on. */
  deleteCommandRule: route({ method: 'DELETE', path: '/api/command-rules/:id', access: 'device', params: byId, response: ok }),

  // Accounts ----------------------------------------------------------------
  listAccounts: route({
    method: 'GET',
    path: '/api/accounts',
    access: 'device',
    response: z.object({ accounts: z.array(accountViewSchema) }),
  }),
  /** Creates the account folder. Signing in is a separate step. */
  addAccount: route({
    method: 'POST',
    path: '/api/accounts',
    access: 'local',
    body: z.strictObject({ provider: providerIdSchema, auth: authKindSchema, alias: nameSchema }),
    response: accountViewSchema,
  }),
  updateAccount: route({
    method: 'PATCH',
    path: '/api/accounts/:id',
    access: 'device',
    params: byId,
    body: atLeastOne(
      z.strictObject({
        alias: nameSchema.optional(),
        enabled: z.boolean().optional(),
        maxParallel: z.number().int().min(1).max(8).optional(),
        monthlyBudgetUsd: z.number().positive().max(100_000).nullable().optional(),
      }),
    ),
    response: accountViewSchema,
  }),
  /** Signs out, deletes the folder and drops its role bindings. `busy` while a turn runs. */
  removeAccount: route({ method: 'DELETE', path: '/api/accounts/:id', access: 'local', params: byId, response: ok }),
  /** Checks login, sandbox and quota now, and lifts `blocked`. `busy` while a turn runs on it. */
  refreshAccount: route({
    method: 'POST',
    path: '/api/accounts/:id/refresh',
    access: 'device',
    params: byId,
    response: accountViewSchema,
  }),
  /**
   * Subscriptions only. `conflict` while another sign-in runs for the provider, `busy` while a
   * turn runs on this account. The result arrives as `account.sign_in`.
   */
  startSignIn: route({
    method: 'POST',
    path: '/api/accounts/:id/sign-in',
    access: 'local',
    params: byId,
    body: z.strictObject({ method: z.enum(['browser', 'terminal']).default('browser') }),
    /** Set when the page still has to be opened. This response is the only place the link appears. */
    response: z.object({ url: z.url().nullable() }),
  }),
  cancelSignIn: route({ method: 'DELETE', path: '/api/accounts/:id/sign-in', access: 'local', params: byId, response: ok }),
  /** API-key accounts only. The key goes to the account's folder, never to the database, events or logs. */
  setApiKey: route({
    method: 'PUT',
    path: '/api/accounts/:id/api-key',
    access: 'local',
    params: byId,
    body: z.strictObject({ apiKey: z.string().trim().min(8).max(500) }),
    response: accountViewSchema,
  }),
  /** Codex on Windows. `elevated` may open the administrator prompt on the PC. */
  setUpSandbox: route({
    method: 'POST',
    path: '/api/accounts/:id/sandbox',
    access: 'local',
    params: byId,
    body: z.strictObject({ mode: z.enum(['elevated', 'unelevated']) }),
    response: accountViewSchema,
  }),
};

export type Routes = typeof routes;
export type RouteName = keyof Routes;

type PartName = 'params' | 'query' | 'body';
type PartKeys<N extends RouteName> = Extract<keyof Routes[N], PartName>;
type SchemaAt<N extends RouteName, P> = P extends keyof Routes[N] ? (Routes[N][P] extends z.ZodType ? Routes[N][P] : never) : never;
/** A query whose fields are all optional may be left out by the caller, and so may a body that the route can do without. */
type OptionalParts<N extends RouteName> = {
  [P in PartKeys<N>]: P extends 'query' ? ({} extends z.input<SchemaAt<N, P>> ? P : never) : undefined extends z.input<SchemaAt<N, P>> ? P : never;
}[PartKeys<N>];

/** What the caller passes: only the parts this route has. */
export type RouteInput<N extends RouteName> = {
  [P in Exclude<PartKeys<N>, OptionalParts<N>>]: z.input<SchemaAt<N, P>>;
} & { [P in OptionalParts<N>]?: z.input<SchemaAt<N, P>> };

/** What the daemon's handler receives: parsed, with defaults filled in. */
export type RouteRequest<N extends RouteName> = { [P in PartKeys<N>]: z.output<SchemaAt<N, P>> };
export type RouteResponse<N extends RouteName> = z.output<Routes[N]['response']>;

/** Path and query string for a request. Leaves out `undefined`; throws when a path part is missing. */
export const buildUrl = <N extends RouteName>(name: N, input: Pick<RouteInput<N>, Extract<'params' | 'query', keyof RouteInput<N>>>): string => {
  const { params = {}, query = {} } = input as { params?: Record<string, unknown>; query?: Record<string, unknown> };
  const path = routes[name].path.replace(/:(\w+)/g, (_, key: string) => {
    const value = params[key];
    if (value === undefined || value === '') throw new Error(`Missing path part "${key}" for ${name}`);
    return encodeURIComponent(String(value));
  });
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) search.set(key, String(value));
  const text = search.toString();
  return text ? `${path}?${text}` : path;
};
