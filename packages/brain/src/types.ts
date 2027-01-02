/**
 * Everything here is plain JSON, so the daemon can store it as it is.
 * Text fields hold repository text: untrusted, already limited in size, never instructions.
 */
export type SymbolKind =
  | 'class' | 'interface' | 'struct' | 'enum' | 'type' | 'trait'
  | 'function' | 'method' | 'property' | 'const' | 'macro'
  | 'namespace' | 'signal' | 'selector' | 'keyframes';

export interface SymbolEntry {
  name: string;
  kind: SymbolKind;
  /** 1-based. */
  line: number;
  /** The class, namespace, receiver or function it is in. */
  container?: string;
  /** Its last line. Left out when it has only one. */
  end?: number;
  /** In one line and clipped. Left out when it says no more than the name. */
  signature?: string;
  /** The beginning of the comment above it. */
  about?: string;
}

/**
 * A name from another file, the index of its import in `imports`, and the lines that use it. The name
 * is the one it has over there. `*`: everything that file exports. Without lines the name is only
 * passed on, as in `export { a } from './b'`. An import of -1 was not written
 * down: the language finds the name by itself. Short, because most entries have dozens of them.
 */
export type UseEntry = [name: string, from: number, ...lines: number[]];

export interface HeadingEntry {
  text: string;
  level: number;
  line: number;
}

/** What a package or compiler file says about finding other files. */
export interface Manifest {
  kind: 'npm' | 'go' | 'cargo' | 'tsconfig' | 'godot';
  name?: string;
  description?: string;
  /** Entry file, relative to the manifest's folder. */
  main?: string;
  /** `[pattern, target]`, both with at most one `*`; the target is relative to the manifest's folder. */
  aliases?: [string, string][];
}

/** The front matter of a SKILL.md or of a rule file, and the paths its text names. */
export interface SkillSource {
  name: string;
  /** One line. Empty when the file gives none. */
  description: string;
  globs: string[];
  /** Feature names or ids. */
  features: string[];
  mentions: string[];
  problems: string[];
}

/** Why only the path of a file is known. */
export type SkipReason = 'no_parser' | 'too_large' | 'binary' | 'generated' | 'unreadable';

export interface FileEntry {
  path: string;
  /**
   * Of the bytes this entry was made from. Null when they were not read and the caller gave no
   * hash, or when a parser failed and the file should be read again.
   */
  hash: string | null;
  /** Entries of another version are rebuilt. */
  version: number;
  language: string | null;
  parser: 'tree-sitter' | 'lines' | 'markdown' | null;
  skipped: SkipReason | null;
  /** A limit was reached, or the grammar gave up and the simpler parser took over. */
  partial: boolean;
  symbols: SymbolEntry[];
  headings: HeadingEntry[];
  /** As written in the file (normalised per language). Resolved later, because that depends on other files. */
  imports: string[];
  uses: UseEntry[];
  /** The beginning of the comment at the top of a file of code. */
  about?: string;
  /** First paragraph; only for README files. */
  intro?: string;
  manifest?: Manifest;
  skill?: SkillSource;
}

export interface Feature {
  /** Fits the id rules of the contracts. Depends only on the folder or the declared id, not on other features. */
  id: string;
  name: string;
  description: string | null;
  source: 'declared' | 'detected';
  /** The folder of a detected feature. Null for a declared one; '' is the repository root. */
  root: string | null;
  globs: string[];
  /** Sorted. Declared features may share files. */
  files: string[];
}

export interface FeatureLink {
  from: string;
  to: string;
  /** Files of `from` that import something from `to`. */
  files: number;
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  path: string;
  featureIds: string[];
  /** How the links were found. */
  linkedBy: 'declared' | 'mentions' | 'none';
}

export interface ProjectSummary {
  name: string;
  intro: string | null;
  files: number;
  symbols: number;
  languages: { language: string; files: number }[];
}

export interface ProjectModel {
  summary: ProjectSummary;
  features: Feature[];
  links: FeatureLink[];
  skills: Skill[];
  /** Files that belong to no feature. */
  unassigned: number;
  /** For the owner: mistakes in the features file or in skills. */
  problems: string[];
}
