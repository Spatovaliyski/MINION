import { detectFeatures } from './detect-features.ts';
import { FEATURES_FILE, parseFeaturesFile } from './features-file.ts';
import { declaredFeatures, featuresByFile, linkFeatures } from './features.ts';
import { GlobBudget } from './glob.ts';
import { ImportResolver } from './resolver.ts';
import { linkSkills } from './skills.ts';
import { runSliced, type Slicer, type Steps } from './slices.ts';
import { compare, dirOf, oneLine } from './text.ts';
import type { FileEntry, ProjectModel } from './types.ts';

export interface ModelInput {
  projectName: string;
  /** Sorted by path, as `indexFiles` returns them. */
  entries: readonly FileEntry[];
  /** Text of FEATURES_FILE, or null when the repository has none. */
  featuresFile?: string | null;
}

/** Built again after every index run: it takes milliseconds, and one moved file can change any part. */
export const buildModel = (input: ModelInput, slicer?: Slicer): Promise<ProjectModel> => runSliced(modelSteps(input), slicer);

export function* modelSteps({ projectName, entries, featuresFile = null }: ModelInput): Steps<ProjectModel> {
  const resolver = yield* ImportResolver.build(entries);
  const imports = new Map<string, string[]>();
  const languages = new Map<string, number>();
  let symbols = 0;
  let intro: string | null = null;
  let introPath = '';
  for (const entry of entries) {
    yield;
    symbols += entry.symbols.length;
    if (entry.language && entry.language !== 'markdown') languages.set(entry.language, (languages.get(entry.language) ?? 0) + 1);
    if (entry.intro && dirOf(entry.path) === '' && (introPath === '' || entry.path < introPath)) {
      intro = entry.intro;
      introPath = entry.path;
    }
    if (entry.imports.length === 0) continue;
    const targets = yield* resolver.importsOf(entry);
    if (targets.length > 0) imports.set(entry.path, targets);
  }
  intro ??= entries.find(entry => entry.path === 'package.json')?.manifest?.description ?? null;

  const declared = parseFeaturesFile(featuresFile);
  const budget = new GlobBudget();
  const features = declared.features ? yield* declaredFeatures(declared.features, entries, budget) : yield* detectFeatures({ entries, projectName });
  const owners = yield* featuresByFile(features);
  const links = yield* linkFeatures(imports, owners);
  const { skills, problems } = yield* linkSkills(entries, features, owners);
  return {
    summary: {
      name: oneLine(projectName, 120),
      intro,
      files: entries.length,
      symbols,
      languages: [...languages].map(([language, files]) => ({ language, files })).sort((a, b) => b.files - a.files || compare(a.language, b.language)),
    },
    features,
    links,
    skills,
    unassigned: entries.length - owners.size,
    problems: [
      ...(budget.isUsedUp ? [`${FEATURES_FILE}: the globs take too long to match, so some files are missing`] : []),
      ...declared.problems,
      ...features.filter(feature => feature.files.length === 0).map(feature => `No file belongs to the feature "${feature.name}"`),
      ...problems,
    ].slice(0, 100),
  };
}
