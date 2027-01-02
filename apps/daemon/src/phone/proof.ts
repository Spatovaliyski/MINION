import https from 'node:https';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Challenge } from './listener.ts';

const FIRST_PAUSE_MS = 2000;
/** An answer from somebody else is not going to become ours. This only covers a route that was made a moment ago. */
const WRONG_ANSWER_MS = 10_000;
const MAX_ANSWER_BYTES = 1000;

export interface Outside {
  /** The addresses of this PC in the private network. */
  addresses: string[];
  /** Only tests use another port than 443 and a certificate authority of their own. */
  port?: number | undefined;
  ca?: string | undefined;
}

type Failure = 'silent' | 'certificate' | 'untrusted' | 'wrong';

const NOTES: Record<Failure, (host: string) => string> = {
  silent: host => `https://${host} does not answer. Check that Tailscale is connected and that no other security program blocks it`,
  certificate: host =>
    `The certificate for https://${host} is not ready. Tailscale gets it on first use, which can take some minutes. This is checked again every minute`,
  untrusted: host => `https://${host} answers with a certificate that is not valid for it. Another program may be reading along or using this address`,
  wrong: host => `https://${host} is answered, but not by this app. Look at "tailscale serve status" on this computer`,
};

class Unproven extends Error {
  readonly failure: Failure;
  constructor(failure: Failure) {
    super(failure);
    this.failure = failure;
  }
}

const askOnce = (host: string, { path, answer }: Challenge, address: string, { port = 443, ca }: Outside, timeoutMs: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    let connected = false;
    let secured = false;
    const fail = (failure: Failure) => reject(new Unproven(failure));
    const request = https.request({
      // The address comes from Tailscale itself, because this PC may be set to ignore its names. The
      // certificate and the route are still chosen and checked by the name, exactly as for the phone.
      host: address,
      port,
      path,
      servername: host,
      headers: { host },
      agent: false,
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      ...(ca !== undefined && { ca }),
    });
    request.on('socket', socket => {
      socket.on('connect', () => void (connected = true));
      socket.on('secureConnect', () => void (secured = true));
    });
    request.on('response', response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        text += chunk;
        if (text.length > MAX_ANSWER_BYTES) response.destroy();
      });
      response.on('error', () => fail('silent'));
      response.on('close', () => (response.statusCode === 200 && text === answer ? resolve() : fail('wrong')));
    });
    request.on('error', (error: NodeJS.ErrnoException) => {
      if (secured) return fail('silent');
      if (/^(?:CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO|ERR_TLS_CERT)/.test(error.code ?? '')) return fail('untrusted');
      // The handshake waits while Tailscale gets the certificate, and is refused when it can't.
      fail(connected ? 'certificate' : 'silent');
    });
    request.end();
  });

/**
 * Asks the public address for the answer that only this daemon knows. Null when it came back,
 * otherwise what is wrong. Tries again with growing pauses, because the first certificate takes
 * time, and asking for one too often makes its issuer refuse for hours.
 */
export const prove = async (host: string, challenge: Challenge, outside: Outside, limitMs: number, signal: AbortSignal): Promise<string | null> => {
  const start = Date.now();
  // The address of the older kind comes first, and every PC has it.
  const address = outside.addresses[0];
  if (!address) return 'Tailscale has not given this computer an address yet';
  for (let pause = FIRST_PAUSE_MS; ; pause *= 2) {
    try {
      await askOnce(host, challenge, address, outside, Math.max(start + limitMs - Date.now(), 1), signal);
      return null;
    } catch (error) {
      if (signal.aborted) return 'The check was stopped';
      const { failure } = error as Unproven;
      const patience = failure === 'wrong' ? Math.min(limitMs, WRONG_ANSWER_MS) : limitMs;
      if (Date.now() - start + pause >= patience) return NOTES[failure](host);
    }
    await sleep(pause, undefined, { signal }).catch(() => {});
  }
};
