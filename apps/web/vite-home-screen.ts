import { APP_NAME } from '@orc/contracts';
import type { Plugin } from 'vite';

const MANIFEST_FILE = 'manifest.webmanifest';

/** The light surface of styles/variables.scss: behind the splash screen and in the system bar. */
const SURFACE = '#ffffff';

const manifest = JSON.stringify({
  name: APP_NAME,
  short_name: APP_NAME,
  id: '/',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: SURFACE,
  theme_color: SURFACE,
  icons: [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
});

const tag = (name: string, attrs: Record<string, string>) => ({ tag: name, attrs, injectTo: 'head' as const });

/**
 * What a phone needs to put the app on its home screen: a manifest, and for iOS its own tags.
 * Built here rather than written by hand, so that the app's name stays in one place. The icons
 * are drawn from assets/mark.svg.
 */
export function homeScreenApp(): Plugin {
  return {
    name: 'home-screen-app',
    transformIndexHtml: html => ({
      html: html.replace(/<title>.*<\/title>/, `<title>${APP_NAME}</title>`),
      tags: [
        tag('link', { rel: 'manifest', href: `/${MANIFEST_FILE}` }),
        tag('link', { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' }),
        tag('meta', { name: 'mobile-web-app-capable', content: 'yes' }),
        tag('meta', { name: 'apple-mobile-web-app-title', content: APP_NAME }),
      ],
    }),
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: MANIFEST_FILE, source: manifest });
    },
    configureServer(server) {
      server.middlewares.use(`/${MANIFEST_FILE}`, (_, response) => {
        response.setHeader('content-type', 'application/manifest+json');
        response.end(manifest);
      });
    },
  };
}
