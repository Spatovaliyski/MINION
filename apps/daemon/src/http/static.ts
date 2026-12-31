import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

const NOT_BUILT = `<!doctype html><meta charset="utf-8"><title>MINION</title>
<h1>The web app isn't built yet</h1><p>Run <code>pnpm build</code>, then reload this page.</p>`;

/**
 * The built web app. Every address without a file is answered with index.html, because the page
 * has its own router. A missing script or image stays a 404: HTML in its place would only hide the mistake.
 */
export const serveWebApp = async (app: FastifyInstance, dist: string): Promise<void> => {
  const root = path.resolve(dist);
  await app.register(fastifyStatic, { root, serve: false, cacheControl: false, dotfiles: 'deny', suppressWarning: true });

  app.get('/*', (request, reply) => {
    let wanted = '\0';
    try {
      wanted = decodeURIComponent(request.url.replace(/[?#].*$/, ''));
    } catch {
      // Not valid, so there is nothing to find.
    }
    if (wanted.includes('\0')) return reply.callNotFound();
    // Checked at each request, so that a build shows up without a restart.
    const file = path.join(root, wanted);
    const inside = file.startsWith(root + path.sep);
    if (inside && statSync(file, { throwIfNoEntry: false })?.isFile()) {
      const name = path.relative(root, file).replaceAll(path.sep, '/');
      // Vite puts a hash of the content into the names in this folder.
      reply.header('cache-control', name.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
      return reply.sendFile(name);
    }
    if (path.posix.extname(wanted) !== '' || /^\/(?:api|mcp)(?:\/|$)/.test(wanted)) return reply.callNotFound();
    reply.header('cache-control', 'no-cache');
    if (!existsSync(path.join(root, 'index.html'))) return reply.code(503).type('text/html').send(NOT_BUILT);
    return reply.sendFile('index.html');
  });
};
