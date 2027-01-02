import { z } from 'zod';
import { accountStatusSchema, idSchema, msSchema, providerIdSchema, roleNameSchema, sandboxStateSchema, type AuthKind, type ProviderId } from './common.ts';
import { TYPED_CODE_ALPHABET } from './home.ts';
import { LINK_FIND_MAX } from './limits.ts';

/**
 * Computers that run MINION and share work. For each project one of them is the main: it has the board, decides
 * and merges. Helpers run checks and tasks for it. Any number of them can be linked, and the same two can help each
 * other with different projects, so "main" and "helper" always belong to a project and never to a computer.
 */

/**
 * Whether this version can link computers at all. It opens nothing by itself: that takes the owner's own switch,
 * `settings.machine.link`, which is off at first. Typed as a boolean, so that the code for both values is checked.
 */
export const LINK_ENABLED: boolean = true;

// Names and addresses -----------------------------------------------------

/**
 * Control characters, such as line breaks, and those that turn the direction of writing: with them a name could forge a line of the log or
 * mislead on the page. Not the ones that Unicode hasn't given out, because a new emoji is one of those for an older program.
 */
const NOT_PLAIN = '[\\p{Cc}\\p{Cf}\\p{Cs}\\p{Zl}\\p{Zp}]';
/** A name that another computer gives. */
export const plainNameSchema = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(name => !new RegExp(NOT_PLAIN, 'u').test(name), 'Not a plain name');
/** An own name, made to fit: it can be one that others would refuse. */
export const plainNameOf = (name: string, max: number, otherwise: string): string => {
  const clean = (text: string): string => text.replace(new RegExp(NOT_PLAIN, 'gu'), '').trim();
  // Again after cutting, which can leave half a character.
  return clean(clean(name).slice(0, max)) || otherwise;
};

export const MAX_MACHINE_NAME = 64;
/** What a computer calls itself. */
export const machineNameSchema = plainNameSchema(MAX_MACHINE_NAME);
export const machineNameOf = (name: string): string => plainNameOf(name, MAX_MACHINE_NAME, 'Computer');
/** Of MINION on another computer. It ends up in the log and on the page. */
export const linkVersionSchema = z.string().regex(/^[0-9A-Za-z.+-]{1,50}$/, 'Not a version');

/** As this computer shows them, by id. Two can have one name, and then the later ones get a number. In the order they were paired. */
export const shownMachineNames = (machines: readonly { id: string; name: string }[]): Map<string, string> => {
  const taken = new Set<string>();
  return new Map(
    machines.map(({ id, name }) => {
      let shown = name;
      for (let number = 2; taken.has(shown.toLowerCase()); number++) shown = `${name} ${number}`;
      taken.add(shown.toLowerCase());
      return [id, shown];
    }),
  );
};

const portSchema = z.number().int().min(1024).max(65_535);

/** A name or number in the home network or the tailnet, optionally with a port. No scheme and no path. */
export const linkAddressSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(260)
  .regex(/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?(?::\d{1,5})?$/, 'Enter an address such as mac.local or 192.168.1.20')
  .refine(address => !address.includes(':') || portSchema.safeParse(Number(address.split(':')[1])).success, 'Not a usable port');

export const machineSystemSchema = z.enum(['windows', 'macos', 'linux']);
export type MachineSystem = z.infer<typeof machineSystemSchema>;

// Lending -----------------------------------------------------------------

/** off: nothing. checks: only checks. custom: checks, and the chosen kinds of tasks. */
export const lendModeSchema = z.enum(['off', 'checks', 'custom']);
export type LendMode = z.infer<typeof lendModeSchema>;

export const MAX_LENT_SLOTS = 8;

/**
 * What this computer does for one other. It has one of these for each, and only its own owner changes it. Lending anything lets
 * the other one run programs here, as the user that MINION runs as.
 */
export const lendingSchema = z.strictObject({
  mode: lendModeSchema,
  /** Of `custom`: tasks that end in a report. */
  reports: z.boolean(),
  /** Of `custom`: the roles whose tasks may change files here. Their work is checked here, too. */
  roles: z.array(roleNameSchema).max(100),
  /** Also agents without a sandbox and without questions, for a project with the approval mode `full`. */
  full: z.boolean(),
  /** Also work that was made on a third computer and that nobody has approved yet. */
  foreign: z.boolean(),
  /** The accounts here that its agents may use. The other one never learns of the rest. */
  accounts: z.array(idSchema).max(50),
});
export type Lending = z.infer<typeof lendingSchema>;
/** Of a computer that was just paired. */
export const DEFAULT_LENDING: Lending = { mode: 'off', reports: false, roles: [], full: false, foreign: false, accounts: [] };

/**
 * Whether the agents of a provider can work here for another computer. Its commands have to be kept from reading what belongs to this computer
 * or to a third one. Codex only has whole sandbox modes, and none of them limits reading. The one place that decides this.
 */
const IS_LENDABLE: Record<ProviderId, boolean> = { claude: true, codex: false };
export const canBeLent = ({ provider }: { provider: ProviderId }): boolean => IS_LENDABLE[provider];

/** What another computer does for this one, as it says itself. It decides again about each piece of work. */
export const offerSchema = lendingSchema.omit({ accounts: true }).extend({
  /** What it runs at the same time for all its linked computers together: `linkSlots` of its settings. */
  slots: z.number().int().min(1).max(MAX_LENT_SLOTS),
  /** Of these, those that nobody uses now. */
  free: z.number().int().min(0).max(MAX_LENT_SLOTS),
  /** It works for others as well. Their programs can read and change what it has of our projects. */
  lendsToOthers: z.boolean(),
});
export type Offer = z.infer<typeof offerSchema>;

/**
 * Names the same account on two computers without a sign-in crossing: the hex SHA-256 of `accountKeyText`. An account
 * of a helper stands for the one of the main with the same key.
 */
export const accountKeySchema = z.string().regex(/^[0-9a-f]{64}$/, 'Not an account key');
/** Null for an account that nobody can recognise, because it has no identity yet. `identity`: `Identity.label`. */
export const accountKeyText = (account: { provider: ProviderId; auth: AuthKind; identity: string | null }): string | null =>
  account.identity === null ? null : JSON.stringify(['minion-account-1', account.provider, account.auth, account.identity.trim().toLowerCase()]);

/** An account on a helper, as the page of the main shows it. */
export const machineAccountViewSchema = z.object({
  /** The one of this computer with the same sign-in. Accounts without one can do no work for it and are left out. */
  accountId: idSchema,
  provider: providerIdSchema,
  status: accountStatusSchema,
  sandbox: sandboxStateSchema,
  limitedUntil: msSchema.nullable(),
});
export type MachineAccountView = z.infer<typeof machineAccountViewSchema>;

// Linked computers --------------------------------------------------------

/**
 * offline: not reachable now. version_mismatch: another version of MINION, so they only greet each other.
 * key_copied: two computers used its key at once, so both were cut off; only pairing again with a new key helps.
 * unlinked: kept for its name, which finished work still shows.
 */
export const machineStateSchema = z.enum(['connected', 'offline', 'version_mismatch', 'key_copied', 'unlinked']);
export type MachineState = z.infer<typeof machineStateSchema>;

export const MAX_PROCESSOR_NAME = 100;
const bytesSchema = z.number().int().nonnegative();
const slotCountSchema = z.number().int().nonnegative().max(1000);
/** What a computer has and how busy it is, as it says itself. Nothing else about it: no names, paths or programs. */
export const machineLoadSchema = z
  .strictObject({
    /** Null when its system doesn't say. */
    processor: plainNameSchema(MAX_PROCESSOR_NAME).nullable(),
    cores: z.number().int().positive().max(4096).nullable(),
    cpuPct: z.number().min(0).max(100),
    ramTotal: bytesSchema,
    ramFree: bytesSchema,
    diskTotal: bytesSchema,
    diskFree: bytesSchema,
    /** Slots for agents at work, on its own projects and for others. More can be in use than there are, after the owner chose fewer. */
    workers: z.strictObject({ inUse: slotCountSchema, total: slotCountSchema }),
  })
  .refine(({ ramFree, ramTotal, diskFree, diskTotal }) => ramFree <= ramTotal && diskFree <= diskTotal, 'More is free than there is');
export type MachineLoad = z.infer<typeof machineLoadSchema>;

/** Without addresses and fingerprints: this goes to every paired device and into stored events. */
export const machineViewSchema = z.object({
  id: idSchema,
  /** As this computer shows it. With a number behind it when two have the same. */
  name: z.string(),
  system: machineSystemSchema,
  /** As it says itself. */
  version: z.string(),
  state: machineStateSchema,
  pairedAt: msSchema,
  lastSeenAt: msSchema.nullable(),
  /** What this computer does for it. */
  lending: lendingSchema,
  /** What it does for this computer. Null until it was connected once. */
  offer: offerSchema.nullable(),
  accounts: z.array(machineAccountViewSchema),
  /** Of its projects that it shares with this computer: what the owner can choose from in `lending.roles`. */
  roles: z.array(z.object({ name: roleNameSchema, title: z.string() })),
  /** Jobs that run: there for this computer, and here for that one. */
  running: z.object({ there: z.number().int().nonnegative(), here: z.number().int().nonnegative() }),
  /** At most a minute old. Only in a `LinkState`, never in an event, because those are stored. Left out of one that isn't connected or hasn't said it yet. */
  load: machineLoadSchema.optional(),
});
export type MachineView = z.infer<typeof machineViewSchema>;

/** A project of another main, as far as this computer keeps it for its work. Never more than a copy: it can't be shared on. */
export const projectCopySchema = z.object({
  machineId: idSchema,
  projectId: idSchema,
  name: z.string(),
  bytes: z.number().int().nonnegative(),
  lastUsedAt: msSchema,
  /** When it goes by itself. */
  deletesAt: msSchema,
});
export type ProjectCopy = z.infer<typeof projectCopySchema>;

/** The door for other computers. */
export const linkStatusSchema = z.object({
  state: z.enum(['off', 'opening', 'on', /** On, but this computer is in no network. */ 'no_network', 'failed']),
  /** Readable, for `failed`. */
  note: z.string().nullable(),
});
export type LinkStatus = z.infer<typeof linkStatusSchema>;

export const linkStateSchema = z.object({
  link: linkStatusSchema,
  /** Unlinked ones come last. */
  machines: z.array(machineViewSchema),
  /** Null for a visitor from another device: only this computer shows where others are and what they are recognised by. */
  local: z
    .object({
      port: portSchema,
      /** Of this computer, the best first. */
      addresses: z.array(z.string()),
      /** SHA-256 of its public key. */
      fingerprint: z.string(),
      machines: z.array(z.object({ id: idSchema, fingerprint: z.string(), addresses: z.array(z.string()) })),
      copies: z.array(projectCopySchema),
    })
    .nullable(),
});
export type LinkState = z.infer<typeof linkStateSchema>;

// Pairing -----------------------------------------------------------------

/** 80 bits, because whoever answers the other computer could try codes for as long as they like. Longer than the code for a device. */
export const linkCodeSchema = z
  .string()
  .regex(new RegExp(`^[${TYPED_CODE_ALPHABET}]{4}(?:-[${TYPED_CODE_ALPHABET}]{4}){3}$`), 'Not a valid code');
/** What both computers work out from their keys. Equal only when nobody is between them. */
export const pairingNumberSchema = z.string().regex(/^\d{6}$/, 'Enter the six digits');

/**
 * wrong_code: the other one did not know the code. wrong_number: what was typed isn't what the other screen shows, so
 * somebody may be between the two. same_machine: this very computer. key_copied: somebody may have copied the key of one of the two, and
 * it never counts again. Every one but `unreachable` and `wrong_code` needs a new code.
 */
export const pairingProblemSchema = z.enum(['unreachable', 'wrong_code', 'expired', 'wrong_number', 'rejected', 'disconnected', 'version', 'same_machine', 'key_copied', 'failed']);
export type PairingProblem = z.infer<typeof pairingProblemSchema>;

const ended = [
  z.object({ state: z.literal('paired'), machineId: idSchema }),
  /** `versions`: of `version`, when the other one could still say which it has. */
  z.object({ state: z.literal('failed'), problem: pairingProblemSchema, versions: z.object({ here: z.string(), there: z.string() }).optional() }),
] as const;
const other = { name: machineNameSchema, version: z.string(), expiresAt: msSchema };

/** One pairing at a time. Never in an event, because those are stored and go to every device: the page reads it from its `local` route. */
export const linkPairingSchema = z.discriminatedUnion('side', [
  /** The computer that shows the code. */
  z.object({
    side: z.literal('shows'),
    step: z.discriminatedUnion('state', [
      z.object({ state: z.literal('waiting'), code: linkCodeSchema, addresses: z.array(z.string()), expiresAt: msSchema }),
      /** The owner types the number on the other computer. */
      z.object({ state: z.literal('number'), number: pairingNumberSchema, ...other }),
      /** It was right. Now this side has to be confirmed. */
      z.object({ state: z.literal('confirm'), number: pairingNumberSchema, ...other }),
      ...ended,
    ]),
  }),
  /** The computer where the code is typed. */
  z.object({
    side: z.literal('types'),
    step: z.discriminatedUnion('state', [
      z.object({ state: z.literal('connecting') }),
      z.object({ state: z.literal('number'), ...other }),
      /** The number was right. The owner confirms on the other computer. */
      z.object({ state: z.literal('confirm'), ...other }),
      ...ended,
    ]),
  }),
]);
export type LinkPairing = z.infer<typeof linkPairingSchema>;

/** A computer that answered while it shows a code. Not checked: anybody in the network can answer, also with this name. */
export const foundMachineSchema = z.object({
  name: machineNameSchema,
  /** From the sender of the packet, never from what it says. With the port. */
  address: linkAddressSchema,
});
export type FoundMachine = z.infer<typeof foundMachineSchema>;

export const findingSchema = z.object({
  /** Null when nobody has looked, or it has ended. */
  endsAt: msSchema.nullable(),
  /** One for each address. Several can have one name, and all are shown. */
  machines: z.array(foundMachineSchema).max(LINK_FIND_MAX),
});
export type Finding = z.infer<typeof findingSchema>;

const findNonceSchema = z.string().regex(/^[0-9a-f]{32}$/);
/** "Who shows a code?" to the whole network. Filled up with spaces to LINK_FIND_BYTES, so that the answer is never larger. */
export const findRequestSchema = z.strictObject({ t: z.literal('minion-find'), v: z.literal(1), nonce: findNonceSchema });
/** Only to who asked, and only while a code is shown. Nothing else may be in it, above all nothing made from the code or the key. */
export const findAnswerSchema = z.strictObject({
  t: z.literal('minion-here'),
  v: z.literal(1),
  nonce: findNonceSchema,
  name: machineNameSchema,
  port: portSchema,
});

// Projects ----------------------------------------------------------------

/** The checks that a helper may run for a project where the owner chose none. Quick ones that come out alike on every system. */
export const DEFAULT_HELPER_GATES: readonly string[] = ['typecheck', 'boundaries'];

/** A task's own choice to run on this computer. Any other value is the id of a helper. */
export const THIS_COMPUTER = 'here';
/**
 * Where the agents of a project work on tasks. auto: where the most worker slots are free. here: only on this computer. helpers: only
 * on linked ones. It gives no helper more than its owner lends, and says nothing about chats and checks.
 */
export const projectPlaceSchema = z.enum(['auto', THIS_COMPUTER, 'helpers']);
export type ProjectPlace = z.infer<typeof projectPlaceSchema>;

export const projectHelperSchema = z.strictObject({
  machineId: idSchema,
  /** Also ignored files such as `.env`, see `ProjectView.copyFiles`. Off unless the owner turns it on for this project and helper. */
  sendIgnoredFiles: z.boolean(),
});
export type ProjectHelper = z.infer<typeof projectHelperSchema>;

/**
 * here: this computer decides. moving: it still does, but a handover is on, so nothing new starts. arrived: it came from
 * another one, and the owner has not confirmed yet what came along. elsewhere: another computer decides, and this is a
 * copy to read. conflict: two claim it, so both rest until the owner chooses.
 */
export const mainStateSchema = z.enum(['here', 'moving', 'arrived', 'elsewhere', 'conflict']);
export type MainState = z.infer<typeof mainStateSchema>;

export const projectMainSchema = z.object({
  state: mainStateSchema,
  /** The other computer. Null for `here`. */
  machineId: idSchema.nullable(),
  /** One more with each change of the main. */
  epoch: z.number().int().positive(),
});
export type ProjectMain = z.infer<typeof projectMainSchema>;

// Jobs --------------------------------------------------------------------

/** One piece of work that a helper does: the checks of a commit, or one turn on a task with all that belongs to it. */
export const jobKindSchema = z.enum(['check', 'report', 'change']);
export type JobKind = z.infer<typeof jobKindSchema>;
export const remoteJobStateSchema = z.enum(['offered', 'running', 'done', 'lost', 'cancelled']);
export type RemoteJobState = z.infer<typeof remoteJobStateSchema>;

// Handover of the main ----------------------------------------------------

/** In this order. What each means is in HANDOVER_NEXT. */
export const handoverStateSchema = z.enum(['proposed', 'accepted', 'draining', 'copying', 'prepared', 'released', 'done', 'cancelled']);
export type HandoverState = z.infer<typeof handoverStateSchema>;

/**
 * proposed: nobody agreed yet. accepted: the new one has a folder for it. draining: running work ends. copying: all goes over.
 * prepared: both hold the same. released: the old main has given it up, for good. done: the new one has it.
 * Nothing leads out of `released` but `done`: cancelled then, there could be two mains.
 */
export const HANDOVER_NEXT: Record<HandoverState, readonly HandoverState[]> = {
  proposed: ['accepted', 'cancelled'],
  accepted: ['draining', 'cancelled'],
  draining: ['copying', 'cancelled'],
  copying: ['prepared', 'cancelled'],
  prepared: ['released', 'cancelled'],
  released: ['done'],
  done: [],
  cancelled: [],
};
export const canCancelHandover = (state: HandoverState): boolean => HANDOVER_NEXT[state].includes('cancelled');

export const handoverProblemSchema = z.enum(['expired', 'refused', 'stopped', 'disconnected', 'unlinked', 'version', 'folder', 'disk', 'data', 'failed']);
export type HandoverProblem = z.infer<typeof handoverProblemSchema>;

export const handoverViewSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  projectName: z.string(),
  /** out: this computer gives the project away. */
  direction: z.enum(['out', 'in']),
  /** The other computer. */
  machineId: idSchema,
  state: handoverStateSchema,
  /** Why it was cancelled. */
  problem: handoverProblemSchema.nullable(),
  /** Of `copying`. `total` null while nobody knows. */
  progress: z.object({ bytes: z.number().int().nonnegative(), total: z.number().int().nonnegative().nullable() }).nullable(),
  /** Of `draining`: work that is still out on a helper. What isn't back in time is lost, so the owner sees it first. */
  waitsFor: z.array(z.object({ taskId: idSchema, title: z.string(), machineId: idSchema })),
  /** Arrived here, and nothing runs before the owner has looked at it, see `reviewHandover`. */
  needsConfirmation: z.boolean(),
  /** Of `proposed`. */
  expiresAt: msSchema.nullable(),
  createdAt: msSchema,
  updatedAt: msSchema,
});
export type HandoverView = z.infer<typeof handoverViewSchema>;
