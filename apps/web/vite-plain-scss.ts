import type { Plugin } from 'vite';

// Vite only treats *.module.scss as CSS modules. The code style imports plain
// ./Name.scss as a class map, so tag those ids with a query Vite's test matches.
// This also hashes a global stylesheet's classes, so those need :global(...).
export function plainScssModules(): Plugin {
  return {
    name: 'plain-scss-modules',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!source.endsWith('.scss') || !importer || !/\.[jt]sx?($|\?)/.test(importer)) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved && `${resolved.id}?.module.scss`;
    },
  };
}
