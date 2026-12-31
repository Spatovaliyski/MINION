import {
  EVENTS_PATH,
  type DeviceView,
  type Id,
  type Note,
  type Overview,
  type ProjectSnapshot,
  type ServerFrame,
  type TimelinePage,
} from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** Reads the snapshots and opens the event stream that keeps them current. */
export class LiveService extends HttpClient {
  me(): Promise<{ device: DeviceView; local: boolean }> {
    return this.call('me');
  }

  overview(): Promise<Overview> {
    return this.call('overview');
  }

  project(id: Id): Promise<ProjectSnapshot> {
    return this.call('snapshot', { params: { id } });
  }

  /** The newest page, or the one before `before`. */
  timeline(sessionId: Id, before?: number): Promise<TimelinePage> {
    return this.call('timeline', { params: { id: sessionId }, query: { before } });
  }

  /** The project's notes and those for all projects; with null only the latter. */
  async notes(projectId: Id | null): Promise<Note[]> {
    return (await this.call('listNotes', { query: { projectId: projectId ?? undefined } })).notes;
  }

  /**
   * Opens the event stream after `position`. `onClose` is called once, also when the
   * connection never opened, but not after `close`.
   */
  connect(position: LiveService.Position, handlers: LiveService.Handlers): LiveService.Stream {
    const url = new URL(`${this.baseUrl}${EVENTS_PATH}`, window.location.href);
    url.protocol = url.protocol.replace('http', 'ws');
    url.searchParams.set('after', String(position.after));
    url.searchParams.set('epoch', position.epoch);

    const socket = new WebSocket(url);
    socket.onmessage = message => handlers.onFrame(JSON.parse(String(message.data)) as ServerFrame);
    socket.onclose = event => handlers.onClose(event.code);
    return {
      close: () => {
        socket.onmessage = null;
        socket.onclose = null;
        socket.close();
      },
    };
  }
}

export namespace LiveService {
  export type Position = { after: number; epoch: string };
  export type Handlers = { onFrame: (frame: ServerFrame) => void; onClose: (code: number) => void };
  export type Stream = { close: () => void };
  /** What LiveStore needs, so tests can stand in for the daemon. */
  export type Source = Pick<LiveService, 'me' | 'overview' | 'project' | 'timeline' | 'notes' | 'connect'>;
}
