import { APP_SLUG } from '@orc/contracts';
import { compileGlob } from './glob.ts';
import { MAX_NAME } from './limits.ts';
import { compare, makeId, oneLine } from './text.ts';

/**
 * Optional, at the root of the repository. It is a file of its own because the
 * project's configuration is strict and protected: grouping files is no reason to ask the owner
 * for approval.
 *
 *   { "features": [{ "name": "Checkout", "globs": ["src/checkout/**"], "description": "Cart to payment" }] }
 */
export const FEATURES_FILE = `${APP_SLUG}.features.json`;

export interface FeatureDef {
  id: string;
  name: string;
  description: string | null;
  globs: string[];
}

const MAX_FEATURES = 200;
const MAX_GLOBS = 50;

/**
 * Null when there is no usable file, and features are then detected. Every mistake is reported
 * by name; one bad entry doesn't take the others with it.
 */
export function parseFeaturesFile(json: string | null): { features: FeatureDef[] | null; problems: string[] } {
  if (json === null) return { features: null, problems: [] };
  const problems: string[] = [];
  const problem = (text: string): void => {
    if (problems.length < 20) problems.push(`${FEATURES_FILE}: ${text}`);
  };
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    problem('not valid JSON');
    return { features: null, problems };
  }
  const items = isFields(value) ? value['features'] : undefined;
  if (!Array.isArray(items)) {
    problem('needs a list named "features"');
    return { features: null, problems };
  }
  if (items.length > MAX_FEATURES) problem(`only the first ${MAX_FEATURES} features are used`);
  const features = new Map<string, FeatureDef>();
  items.slice(0, MAX_FEATURES).forEach((item: unknown, index) => {
    const where = `feature ${index + 1}`;
    if (!isFields(item)) return problem(`${where} is not an object`);
    const name = typeof item['name'] === 'string' ? oneLine(item['name'], MAX_NAME) : '';
    if (name === '') return problem(`${where} has no name`);
    const globs = Array.isArray(item['globs']) ? item['globs'].slice(0, MAX_GLOBS) : [];
    const good = globs.filter((glob): glob is string => typeof glob === 'string' && compileGlob(glob) !== null);
    if (good.length < globs.length) problem(`"${name}" has a glob that can't be used`);
    if (good.length === 0) return problem(`"${name}" has no globs`);
    // With an id of its own, a feature can be renamed without becoming another one.
    const key = typeof item['id'] === 'string' && item['id'] !== '' ? item['id'].slice(0, MAX_NAME) : name.toLowerCase();
    const id = makeId('f', `declared:${key}`);
    if (features.has(id)) return problem(`"${name}" is there twice`);
    const description = typeof item['description'] === 'string' ? oneLine(item['description'], 300) : '';
    features.set(id, { id, name, description: description || null, globs: good });
  });
  return { features: features.size > 0 ? [...features.values()].sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id)) : null, problems };
}

const isFields = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
