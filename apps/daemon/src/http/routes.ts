import { OrcError, type DeviceKind, type DeviceRecord, type RouteName, type RouteRequest, type RouteResponse } from '@orc/contracts';

/** Where somebody came in. A one-time code only works at the door it was made for. */
export type Door = 'pc' | 'phone' | 'home';

/** Who is asking, worked out by the server before any handler runs. */
export interface Visitor {
  /** How it came in, from the host name it used. */
  arrivedAt: DeviceKind;
  door: Door;
  /** Of the connection. At the phone's door that is always the proxy on this PC. */
  address: string;
  /** The validated Host header. */
  host: string;
  /** Whether that host still leads here. Settings can change while a socket is open. */
  isHostAllowed(): boolean;
  /** Null only on public routes. */
  device: DeviceRecord | null;
  /** The device token from the cookie, whether it is still good or not. */
  token: string | null;
  /** Null clears the cookie. */
  setToken(token: string | null): void;
}

export type Handler<N extends RouteName> = (request: RouteRequest<N>, visitor: Visitor) => RouteResponse<N> | Promise<RouteResponse<N>>;
/** Routes without a handler answer `unavailable`. */
export type Handlers = { [N in RouteName]?: Handler<N> };

/** One set from every service. Two services for one route is a mistake in app.ts. */
export const mergeHandlers = (...sets: Handlers[]): Handlers => {
  const all: Handlers = {};
  for (const set of sets) {
    for (const name of Object.keys(set) as RouteName[]) {
      if (all[name]) throw new Error(`Route ${name} has two handlers`);
      Object.assign(all, { [name]: set[name] });
    }
  }
  return all;
};

export const theDevice = (visitor: Visitor): DeviceRecord => {
  if (!visitor.device) throw new OrcError('unauthorized', 'This device is not paired');
  return visitor.device;
};
