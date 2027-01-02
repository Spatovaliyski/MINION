import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { OrcError, type Clock, type Ms } from '@orc/contracts';

const PROOF_PATH = '/api/phone-access/proof';

/** A question that only this running daemon can answer, and only while it is being asked. */
export interface Challenge {
  path: string;
  answer: string;
  done(): void;
}

export interface RemoteListener {
  /** The port, also when it was open already. Throws when another program has it. */
  open(): Promise<number>;
  /** Cuts off every open socket. */
  close(): Promise<void>;
  challenge(): Challenge;
  /** When a paired phone was last there. A phone with an open socket is there now. */
  lastHeardAt(): Ms;
}

export interface ListenerParts {
  port: number;
  clock: Clock;
  /** A new server for the remote side. A closed one can't be opened again. */
  build(): Promise<FastifyInstance>;
}

/** The door for phones. Whatever comes in here is remote, even when it was sent from this PC. */
export const createListener = ({ port, clock, build }: ListenerParts): RemoteListener => {
  let app: FastifyInstance | null = null;
  let heardAt = 0;
  let asked: { token: string; answer: string } | null = null;

  /**
   * The server decides who may do what. These rules hold in addition, so that this door stays
   * shut when something about that changes one day.
   */
  const guard = (server: FastifyInstance): void => {
    server.addHook('onRequest', async request => {
      // Tailscale marks what came in from the open internet. A route is only public if somebody made it so.
      if (request.headers['tailscale-funnel-request'] !== undefined) throw new OrcError('forbidden', 'This address is only for your own devices');
      // Null on the agents' route, which has no business here.
      if (request.visitor?.arrivedAt !== 'remote') throw new OrcError('forbidden', 'This only works on the computer that runs MINION');
      const { device } = request.visitor;
      // The PC's own cookie never belongs to this name. If it shows up here, somebody has copied it.
      if (device && device.kind !== 'remote') throw new OrcError('unauthorized', 'This device is not paired');
      if (device) heardAt = clock();
    });
  };

  return {
    open: async () => {
      if (!app) {
        const server = await build();
        guard(server);
        server.get<{ Params: { token: string } }>(`${PROOF_PATH}/:token`, { config: { access: 'public' } }, (request, reply) => {
          if (asked === null || request.params.token !== asked.token) return reply.callNotFound();
          return reply.type('text/plain').send(asked.answer);
        });
        try {
          await server.listen({ host: '127.0.0.1', port });
        } catch (error) {
          await server.close();
          throw error;
        }
        app = server;
      }
      return (app.server.address() as AddressInfo).port;
    },
    close: async () => {
      const server = app;
      app = null;
      if (!server) return;
      // A polite close waits for the phone, which may be out of reach.
      for (const socket of server.websocketServer.clients) socket.terminate();
      await server.close();
    },
    challenge: () => {
      const mine = { token: randomBytes(24).toString('base64url'), answer: randomBytes(24).toString('base64url') };
      asked = mine;
      return {
        path: `${PROOF_PATH}/${mine.token}`,
        answer: mine.answer,
        done: () => {
          if (asked === mine) asked = null;
        },
      };
    },
    lastHeardAt: () => (app && app.websocketServer.clients.size > 0 ? clock() : heardAt),
  };
};
