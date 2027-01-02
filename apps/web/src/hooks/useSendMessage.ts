import type { AgentAddress, Id } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import * as React from 'react';
import { SessionsService } from 'services/Sessions';
import type { Attached } from 'utils/pictures';
import { randomKey } from 'utils/randomKey';

const samePictures = (a: readonly string[] = [], b: readonly string[] = []) => a.length === b.length && a.every((data, at) => data === b[at]);

/** The usual texts would not say that nothing was moved. */
const GO_ON_REFUSED = { busy: 'composer.past.refused_busy', conflict: 'composer.past.refused' };

/** Sends the owner's messages to one agent. `goOn`: with an ended chat, which the first message opens again. `send` resolves false when it failed, after telling the user. */
export const useSendMessage: (
  projectId: Id,
  to: AgentAddress,
  goOn?: SessionsService.GoOn,
) => {
  sending: boolean;
  send: (body: string, mode: SessionsService.Mode, attached?: Attached) => Promise<boolean>;
} = (projectId, to, goOn) => {
  const { busy, run } = useAction();
  const [service] = React.useState(() => new SessionsService());
  // A failed attempt may have arrived all the same, so trying it again must use its key. A
  // changed text or picture needs a new one: under the old key the daemon would answer with the old.
  const unconfirmed = React.useRef<SessionsService.Outgoing | null>(null);

  const send = async (body: string, mode: SessionsService.Mode, attached: Attached = {}) => {
    const last = unconfirmed.current;
    const isRepeat = last !== null && last.body === body && last.mode === mode && last.to === to && last.goOn?.sessionId === goOn?.sessionId && last.goOn?.as === goOn?.as && samePictures(last.pictures, attached.pictures) && last.video?.id === attached.video?.id;
    const message = isRepeat ? last : { idempotencyKey: randomKey(), to, body, mode, ...attached, ...(goOn && { goOn }) };
    const sent = await run(() => {
      unconfirmed.current = message;
      return service.send(projectId, message);
    }, goOn && GO_ON_REFUSED);
    if (sent) unconfirmed.current = null;
    return sent !== null;
  };

  return { sending: busy, send };
};
