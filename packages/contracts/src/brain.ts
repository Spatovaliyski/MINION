import { z } from 'zod';
import { idSchema, msSchema, shaSchema } from './common.ts';

/** `root` is the project itself. All text comes from the repository: show it as plain text. */
export const graphNodeSchema = z.object({
  id: z.string(),
  kind: z.enum(['root', 'feature', 'skill']),
  label: z.string(),
  description: z.string().nullable(),
  /** Files of a feature, features of a skill, files of the project. */
  size: z.number().int().nonnegative(),
});
export const graphEdgeSchema = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  /** part: the project contains it. depends: imports. guides: a skill for a feature. */
  kind: z.enum(['part', 'depends', 'guides']),
  weight: z.number(),
});
export const projectGraphSchema = z.object({
  nodes: z.array(graphNodeSchema),
  edges: z.array(graphEdgeSchema),
  counts: z.object({
    features: z.number().int(),
    skills: z.number().int(),
    links: z.number().int(),
    files: z.number().int(),
    symbols: z.number().int(),
  }),
});
export type ProjectGraph = z.infer<typeof projectGraphSchema>;

export const brainStatusSchema = z.object({
  /** never: not indexed yet. failed: `error` says why, and the last good index stays in use. */
  state: z.enum(['never', 'indexing', 'ready', 'failed']),
  /** The base commit the current index was made from. */
  sha: shaSchema.nullable(),
  indexedAt: msSchema.nullable(),
  error: z.string().nullable(),
  /** Mistakes in the features file or in skills, for the owner. */
  problems: z.array(z.string()),
  /** Whether the base branch has a manual, see `MANUAL_FILES`. no_code: nothing to write one about yet. Left out before the first index. */
  manual: z.enum(['written', 'missing', 'no_code']).optional(),
});
export type BrainStatus = z.infer<typeof brainStatusSchema>;

/** One feature or skill, for the panel beside the graph. */
export const brainNodeDetailSchema = z.object({
  node: graphNodeSchema,
  /** Sorted, at most 200. `node.size` has the real number for a feature. */
  files: z.array(z.string()),
  /** Ids of the nodes it is linked with, without the root. */
  related: z.array(z.string()),
  /** Tasks whose branch changed one of its files, newest first, at most 20. */
  taskIds: z.array(idSchema),
});
export type BrainNodeDetail = z.infer<typeof brainNodeDetailSchema>;

export const searchHitSchema = z.object({
  path: z.string(),
  /** Symbols and headings that fit, with their line. */
  matches: z.array(z.object({ text: z.string(), line: z.number().int().positive() })),
});
export type ProjectSearchHit = z.infer<typeof searchHitSchema>;
