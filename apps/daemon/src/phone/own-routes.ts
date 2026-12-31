import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const fileSchema = z.record(z.string(), z.string());

export interface OwnRoutes {
  /** Where our route for this host leads, or null when we made none. */
  target(host: string): string | null;
  hosts(): string[];
  remember(host: string, target: string): void;
  forget(host: string): void;
}

/**
 * Which routes this app made. Tailscale keeps a route over restarts and crashes, and says nothing
 * about who made it, so only this file tells ours from the owner's. One per host, because each
 * Tailscale account that this PC switches between has routes of its own.
 */
export const openOwnRoutes = (dataDir: string): OwnRoutes => {
  const file = path.join(dataDir, 'phone-routes.json');
  let routes: Record<string, string> = {};
  try {
    routes = fileSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    // Missing or damaged. Then no route counts as ours, and none is replaced or removed.
  }
  const save = (next: Record<string, string>) => {
    writeFileSync(`${file}.new`, JSON.stringify(next));
    renameSync(`${file}.new`, file);
    routes = next;
  };
  return {
    target: host => routes[host] ?? null,
    hosts: () => Object.keys(routes),
    remember: (host, target) => save({ ...routes, [host]: target }),
    forget: host => {
      if (routes[host] === undefined) return;
      const { [host]: _, ...rest } = routes;
      save(rest);
    },
  };
};
