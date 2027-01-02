/**
 * The project brain (spec 12): index, features, skills, graph data, search and the text every
 * session starts with. It reads and stores nothing itself. The daemon passes in Git's file
 * list and a read function, and keeps the entries in the database.
 */
export { buildContextPack, PACK_TOKENS, type ContextPack, type ContextPackInput } from './context-pack.ts';
export type { ReadText } from './current.ts';
export { explore, EXPLORE_TOKENS, findUsers, type Explored, type ExploreInput } from './explore.ts';
export { FEATURES_FILE, parseFeaturesFile, type FeatureDef } from './features-file.ts';
export { compileGlob, type Glob } from './glob.ts';
export { buildGraph, ROOT_NODE, type GraphData, type GraphEdge, type GraphEdgeKind, type GraphNode, type GraphNodeKind } from './graph.ts';
export { blobHash, INDEX_VERSION, indexFiles, type IndexOptions, type IndexResult, type ReadFile, type TrackedFile } from './indexer.ts';
export { DEFAULT_LIMITS, type IndexLimits } from './limits.ts';
export { buildModel, type ModelInput } from './model.ts';
export { rankNotes, type RankedNote } from './notes.ts';
export { MAX_RULE_BYTES, outdatedRules, type RuleFile } from './outdated-rules.ts';
export { BM25, buildQuery, rankHits, SEARCH_CANDIDATES, searchRow, type RankedHit, type SearchHit, type SearchQuery, type SearchRow } from './search.ts';
export { isRulePath } from './skill-file.ts';
export { estimateTokens } from './text.ts';
export type * from './types.ts';
export type { Usage } from './usage.ts';
