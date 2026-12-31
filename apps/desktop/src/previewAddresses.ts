import { readFileSync, writeFileSync } from 'node:fs';
import { parsePreviewAddress } from './previewRules.ts';

/** The address typed for each project, by MINION and project. It names a server as this computer reaches it, so it stays here. */
export interface PreviewAddresses {
  get(key: string): string | null;
  set(key: string, address: string): void;
}

export const previewAddresses = (file: string): PreviewAddresses => {
  const read = (): Record<string, unknown> => {
    try {
      const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
      return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };

  return {
    get: key => {
      const saved = read()[key];
      return typeof saved === 'string' ? parsePreviewAddress(saved) : null;
    },
    set: (key, address) => {
      // Losing it only means typing it once more.
      try {
        writeFileSync(file, JSON.stringify({ ...read(), [key]: address }));
      } catch {
        // Nothing to do about a disk that can't be written.
      }
    },
  };
};
