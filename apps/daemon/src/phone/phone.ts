import { networkInterfaces } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';
import { OrcError, type MachineSettings, type PhoneAccess } from '@orc/contracts';
import type { Core } from '../core.ts';
import { describeError } from '../log.ts';
import type { Handler, Handlers } from '../http/routes.ts';
import { createListener } from './listener.ts';
import { openOwnRoutes } from './own-routes.ts';
import { prove, type Outside } from './proof.ts';
import { createTailscale } from './tailscale.ts';

/** Nothing here asks Tailscale more often than this, unless the owner presses the button. */
const LOOK_EVERY_MS = 60_000;
/** With no phone heard for this long, nobody else would notice that the way in is broken. */
const QUIET_MS = 5 * 60_000;
/** The first certificate comes from the internet and takes a while. */
const FIRST_PROOF_MS = 90_000;
const LATER_PROOF_MS = 30_000;
/** A request answers after this at the latest, with `checking`. The page then asks again. */
const ANSWER_WITHIN_MS = 15_000;
const MAX_ALLOWED_HOSTS = 10;

/** What tests change. */
export interface PhoneOptions {
  lookEveryMs?: number;
  quietMs?: number;
  proofMs?: number;
  answerWithinMs?: number;
  outside?: Pick<Outside, 'port' | 'ca'>;
  /** Changes when this PC joins another network. */
  networkId?(): string;
}

export interface PhoneParts {
  core: Core;
  /** The port of the remote listener. It must stay the same, because Tailscale remembers it. 0 takes any free one. */
  port: number;
  /** A new server like the one for the PC, but with `listener: 'remote'`. Not listening yet. */
  buildServer(): Promise<FastifyInstance>;
  /** Makes the one-time code, once it is certain that a phone can use it. */
  createPairing: Handler<'createPairing'>;
  options?: PhoneOptions;
}

export interface Phone {
  handlers: Handlers;
  /** Works out the state again. It is never taken over from the last run. */
  start(): void;
  /** Removes our route and closes the port. The setting stays, so the next start turns it on again. */
  stop(): Promise<void>;
}

/** Beside the main port, so that both are easy to recognise. */
export const remotePortFor = (mainPort: number): number => {
  if (mainPort === 0) return 0;
  return mainPort + 10 <= 65535 ? mainPort + 10 : mainPort - 10;
};

const interfaces = (): string =>
  Object.entries(networkInterfaces())
    .flatMap(([name, entries = []]) => entries.map(({ address }) => `${name} ${address}`))
    .sort()
    .join('|');

const publicNote = (host: string): string =>
  `Tailscale Funnel makes https://${host} public on the internet, which this app never uses. Turn it off with "tailscale funnel --https=443 off", then try again`;
const takenNote = (host: string, what: string): string =>
  `https://${host} is used already: ${what}. This app does not replace it. Remove it with "tailscale serve" if you no longer need it, then try again`;

/**
 * Lets paired phones in through Tailscale. The setting says what the owner wants. `converge` looks
 * at what is really there, does the next missing thing, and ends in the one state that is true.
 * It runs one at a time, and a change of mind stops the wait of the one before.
 */
export const createPhone = ({ core, port, buildServer, createPairing, options = {} }: PhoneParts): Phone => {
  const { store, clock, log } = core;
  const { lookEveryMs = LOOK_EVERY_MS, quietMs = QUIET_MS, proofMs, answerWithinMs = ANSWER_WITHIN_MS, outside, networkId = interfaces } = options;
  const tailscale = createTailscale(core);
  const listener = createListener({ port, clock, build: buildServer });
  const own = openOwnRoutes(core.dataDir);

  let access: PhoneAccess = { state: 'off', host: null, note: null, actionUrl: null, checkedAt: null };
  /** Hosts that came through the check since this start. For them a long wait makes no sense. */
  const proven = new Set<string>();
  let running: Promise<void> | null = null;
  let again = false;
  /** The owner waits for the next round. */
  let asked = false;
  let current = new AbortController();
  let checkedOn = '';
  let timer: NodeJS.Timeout | null = null;
  let stopping = false;
  let saving = false;

  const machine = (): MachineSettings => store.read.settings().machine;

  const save = (patch: Partial<Pick<MachineSettings, 'phoneAccess' | 'allowedHosts'>>): void => {
    saving = true;
    try {
      const at = clock();
      store.tx(w => {
        w.saveSettings({ machine: patch });
        w.emit({ type: 'settings.updated', payload: { settings: w.settings() }, projectId: null, at });
      });
    } finally {
      saving = false;
    }
  };

  /** The allowed hosts with this one instead of any other that this app has put there. */
  const hostsWith = (host: string | null): string[] => {
    const ours = [...own.hosts(), access.host];
    const others = machine().allowedHosts.filter(name => !ours.includes(name) && name !== host);
    return host ? [...others, host] : others;
  };

  const settle = (state: PhoneAccess['state'], host: string | null, note: string | null = null, actionUrl: string | null = null): void => {
    if (state !== access.state) log(state === 'failed' ? 'warn' : 'info', `Phone access: ${state}`, { host, note });
    access = { state, host, note, actionUrl, checkedAt: state === 'checking' ? access.checkedAt : clock() };
  };

  /** Only what we made, and only while it still leads to us. Says what went wrong, or null. */
  const removeOwnRoute = async (): Promise<string | null> => {
    if (own.hosts().length === 0) return null;
    const network = await tailscale.network();
    // Then nobody can come in either. It stays on record in case Tailscale comes back.
    if (network.state === 'not_installed') return null;
    // The command always works on the name this PC has now. Under another one it would hit a route that isn't ours.
    if (network.state !== 'ready' && !network.host) return network.note;
    const host = network.host!;
    const target = own.target(host);
    if (target === null) return null;
    const route = await tailscale.route(host);
    if (route.target === target) {
      const removed = await tailscale.removeRoute();
      if (!removed.ok) return removed.note;
    }
    own.forget(host);
    return null;
  };

  const tryRemoveOwnRoute = async (): Promise<string | null> => {
    try {
      return await removeOwnRoute();
    } catch (error) {
      return (error as Error).message;
    }
  };

  /** Every open connection of a phone ends right here, as its host is not allowed any more. */
  const disallow = (): void => save({ phoneAccess: false, allowedHosts: hostsWith(null) });

  const turnedOff = async (): Promise<void> => {
    if (hostsWith(null).length !== machine().allowedHosts.length) disallow();
    const problem = await tryRemoveOwnRoute();
    await listener.close();
    proven.clear();
    settle('off', null, problem && `Phone access is off, but its route in Tailscale could not be removed yet. ${problem}`);
  };

  /** Shuts the door, for when nobody can or should come in. */
  const shut = async (...state: Parameters<typeof settle>): Promise<void> => {
    await listener.close();
    settle(...state);
  };

  const converge = async (asked: boolean, signal: AbortSignal): Promise<void> => {
    if (!machine().phoneAccess) return turnedOff();
    const network = await tailscale.network();
    if (signal.aborted) return;
    if (network.state !== 'ready') {
      // A command that fails once says nothing about the phone that is connected right now.
      if (network.state === 'failed') return settle('failed', network.host ?? access.host, network.note, network.actionUrl);
      return shut(network.state, network.host, network.note, network.actionUrl);
    }

    const { host, addresses } = network;
    const route = await tailscale.route(host);
    if (signal.aborted) return;
    if (route.isPublic) return shut('route_taken', host, publicNote(host));

    // Open before the route exists, or another program could take the port and get what is meant for us.
    let target: string;
    try {
      target = `http://127.0.0.1:${await listener.open()}`;
    } catch (error) {
      // Windows also keeps ranges of ports to itself, and calls that a missing permission.
      if (!['EADDRINUSE', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      const problem = await tryRemoveOwnRoute();
      const note = `Port ${port} on this computer is not free. Close the program that uses it, or start the app with another port`;
      return settle('failed', host, problem ? `${note}. The old route in Tailscale still leads there. ${problem}` : note);
    }

    const isOurs = route.target !== null && (route.target === target || route.target === own.target(host));
    if (route.other || (route.target && !isOurs)) {
      const taken = [!isOurs && route.target && `/ leads to ${route.target}`, route.other].filter(Boolean).join(', ');
      // Whoever is on this address too would receive the phone's cookie. Our part must not lead to a closed port.
      if (isOurs) await tryRemoveOwnRoute();
      else if (route.target) own.forget(host);
      return shut('route_taken', host, takenNote(host, taken));
    }

    const isNew = route.target !== target;
    const isAllowed = machine().allowedHosts.includes(host);
    if (!isAllowed && !isNew && !asked) {
      return settle('failed', host, `${host} was removed from the allowed addresses. Turn phone access on again to add it`);
    }
    if (!isAllowed && hostsWith(host).length > MAX_ALLOWED_HOSTS) {
      return settle('failed', host, `Only ${MAX_ALLOWED_HOSTS} addresses can be allowed. Remove one first`);
    }

    if (isNew) {
      // Written down first: a crash in between must not leave a route that nobody knows about.
      const before = own.target(host);
      own.remember(host, target);
      const made = await tailscale.setRoute(target);
      const now = await tailscale.route(host);
      if (now.target !== target) {
        if (before !== null && now.target === before) own.remember(host, before);
        else own.forget(host);
        if (made.ok) return settle('failed', host, 'Tailscale accepted the route but does not show it. Look at "tailscale serve status" on this computer');
        return made.actionUrl
          ? shut('needs_https', host, 'Your Tailscale network has to allow this first. Open this page, then try again', made.actionUrl)
          : settle('failed', host, made.note);
      }
      if (now.isPublic) return shut('route_taken', host, publicNote(host));
    }
    if (signal.aborted) return;
    if (!isAllowed) save({ allowedHosts: hostsWith(host) });
    // What was proven before says nothing about a new route or name.
    if (isNew || access.host !== host) settle('checking', host);

    const challenge = listener.challenge();
    const limitMs = proofMs ?? (asked && !proven.has(host) ? FIRST_PROOF_MS : LATER_PROOF_MS);
    const problem = await prove(host, challenge, { addresses, ...outside }, limitMs, signal).finally(challenge.done);
    if (signal.aborted) return;
    if (problem) return settle('failed', host, problem);
    proven.add(host);
    settle('on', host);
  };

  const isDue = (): boolean => {
    // Off, but our route is still there.
    if (!machine().phoneAccess) return access.note !== null;
    if (access.state !== 'on' || networkId() !== checkedOn) return true;
    return clock() - Math.max(listener.lastHeardAt(), access.checkedAt ?? 0) >= quietMs;
  };
  const schedule = (): void => {
    if (timer) clearTimeout(timer);
    if (stopping) return;
    timer = setTimeout(() => (isDue() ? void check('look') : schedule()), lookEveryMs);
    timer.unref();
  };

  /**
   * Resolves when the state is settled again. `owner` pressed a button, `change` is a setting that
   * was changed elsewhere, and `look` is only the clock, which never interrupts what is running.
   */
  const check = (why: 'owner' | 'change' | 'look'): Promise<void> => {
    if (stopping) return running ?? Promise.resolve();
    if (why === 'owner') {
      asked = true;
      settle('checking', access.host);
    }
    if (running) {
      if (why !== 'look') {
        again = true;
        current.abort();
      }
      return running;
    }
    running = (async () => {
      do {
        again = false;
        const byOwner = asked;
        asked = false;
        current = new AbortController();
        checkedOn = networkId();
        try {
          await converge(byOwner, current.signal);
        } catch (error) {
          log('error', 'Checking phone access failed', describeError(error));
          settle('failed', access.host, `The check failed: ${(error as Error).message}`);
        }
      } while (again && !stopping);
    })().finally(() => {
      running = null;
      known = relevant();
      schedule();
    });
    return running;
  };

  const answerSoon = async (): Promise<PhoneAccess> => {
    const waiting = new AbortController();
    await Promise.race([check('owner'), sleep(answerWithinMs, undefined, { signal: waiting.signal }).catch(() => {})]);
    waiting.abort();
    return access;
  };

  /** Only what matters here. Other settings change often and are no reason to ask Tailscale. */
  const relevant = (): string => {
    const { phoneAccess, programs, allowedHosts } = machine();
    return JSON.stringify([phoneAccess, programs.tailscale, access.host !== null && allowedHosts.includes(access.host)]);
  };
  let known = '';
  let unsubscribe = (): void => {};

  return {
    handlers: {
      phoneAccess: () => access,
      turnOnPhoneAccess: () => {
        if (!machine().phoneAccess) save({ phoneAccess: true });
        return answerSoon();
      },
      turnOffPhoneAccess: () => {
        // At once, however long Tailscale takes for the rest.
        disallow();
        return answerSoon();
      },
      createPairing: (request, visitor) => {
        if (access.state !== 'on' || request.body.host !== access.host) {
          throw new OrcError('rule_broken', 'Turn on phone access first. A code only helps once a phone can reach this computer');
        }
        return createPairing(request, visitor);
      },
    },
    start: () => {
      known = relevant();
      unsubscribe = store.subscribe(events => {
        if (!events.some(event => event.type === 'settings.updated')) return;
        const before = known;
        known = relevant();
        if (!saving && known !== before) void check('change');
      });
      if (machine().phoneAccess || own.hosts().length > 0) void check('owner');
    },
    stop: async () => {
      stopping = true;
      unsubscribe();
      if (timer) clearTimeout(timer);
      current.abort();
      await running;
      const problem = await tryRemoveOwnRoute();
      if (problem) log('warn', 'The route for phones could not be removed. The next start does it', { problem });
      await listener.close();
    },
  };
};
