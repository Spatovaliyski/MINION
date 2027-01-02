import { terminalSocketPath, type Id, type OpenTerminal, type TerminalInput, type TerminalOutput, type TerminalView } from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** The owner's terminals. They work only on the PC itself. */
export class TerminalsService extends HttpClient {
  list(projectId: Id): Promise<TerminalView[]> {
    return this.call('listTerminals', { params: { id: projectId } });
  }

  open(projectId: Id, body: OpenTerminal): Promise<TerminalView> {
    return this.call('openTerminal', { params: { id: projectId }, body });
  }

  /** Ends what runs in it. */
  async close(id: Id): Promise<void> {
    await this.call('closeTerminal', { params: { id } });
  }

  /** `onClose` is called once, also when the connection never opened, but not after `close`. */
  connect(id: Id, handlers: TerminalsService.Handlers): TerminalsService.Connection {
    const url = new URL(`${this.baseUrl}${terminalSocketPath(id)}`, window.location.href);
    url.protocol = url.protocol.replace('http', 'ws');
    const socket = new WebSocket(url);
    socket.onmessage = message => handlers.onFrame(JSON.parse(String(message.data)) as TerminalOutput);
    socket.onclose = event => handlers.onClose(event.code);
    return {
      send: frame => {
        // What is typed while there is no connection is lost, as the page shows.
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
      },
      close: () => {
        socket.onmessage = null;
        socket.onclose = null;
        socket.close();
      },
    };
  }
}

export namespace TerminalsService {
  export type Handlers = { onFrame: (frame: TerminalOutput) => void; onClose: (code: number) => void };
  export type Connection = { send: (frame: TerminalInput) => void; close: () => void };
}
