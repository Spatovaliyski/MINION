import { compare } from './text.ts';
import type { ProjectModel } from './types.ts';

export type GraphNodeKind = 'root' | 'feature' | 'skill';
/** part: the project contains it. depends: imports. guides: a skill for a feature. */
export type GraphEdgeKind = 'part' | 'depends' | 'guides';

export interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  label: string;
  description: string | null;
  /** Files of a feature, features of a skill, files of the project. */
  size: number;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  kind: GraphEdgeKind;
  /** Importing files for `depends`, otherwise 1. */
  weight: number;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** `links` leaves out the `part` edges: they only hold the picture together. */
  counts: { features: number; skills: number; links: number; files: number; symbols: number };
}

export const ROOT_NODE = 'root';

/** The same model always gives the same data in the same order, so the picture doesn't jump. */
export function buildGraph(model: ProjectModel): GraphData {
  const { summary, features, skills, links } = model;
  const nodes: GraphNode[] = [
    ...features.map(({ id, name, description, files }) => ({ id, kind: 'feature' as const, label: name, description, size: files.length })),
    ...skills.map(({ id, name, description, featureIds }) => ({ id, kind: 'skill' as const, label: name, description: description || null, size: featureIds.length })),
  ].sort((a, b) => compare(a.kind, b.kind) || compare(a.id, b.id));
  const edge = (kind: GraphEdgeKind, source: string, target: string, weight = 1): GraphEdge => ({ id: `${kind}:${source}:${target}`, source, target, kind, weight });
  const real = [
    ...links.map(({ from, to, files }) => edge('depends', from, to, files)),
    ...skills.flatMap(skill => skill.featureIds.map(id => edge('guides', skill.id, id))),
  ];
  return {
    nodes: [{ id: ROOT_NODE, kind: 'root', label: summary.name, description: summary.intro, size: summary.files }, ...nodes],
    edges: [...nodes.map(node => edge('part', ROOT_NODE, node.id)), ...real].sort((a, b) => compare(a.id, b.id)),
    counts: { features: features.length, skills: skills.length, links: real.length, files: summary.files, symbols: summary.symbols },
  };
}
