import type { BrainNodeDetail, Id, ProjectGraph, ProjectSearchHit } from '@orc/contracts';
import { HttpClient } from 'utils/http';

/** What the index knows about a project. How the index itself stands is live, see `useBrainStatus`. */
export class BrainService extends HttpClient {
  /** Null before the first index. */
  async graph(projectId: Id): Promise<ProjectGraph | null> {
    return (await this.call('projectGraph', { params: { id: projectId } })).graph;
  }

  node(projectId: Id, nodeId: string): Promise<BrainNodeDetail> {
    return this.call('brainNode', { params: { id: projectId, node: nodeId } });
  }

  /** Files whose path, symbols or headings fit, best first. */
  async searchFiles(projectId: Id, query: string, signal: AbortSignal): Promise<ProjectSearchHit[]> {
    return (await this.call('searchProject', { params: { id: projectId }, query: { q: query } }, { signal })).hits;
  }

  /** Only starts it. The result arrives as a new status. */
  async reindex(projectId: Id): Promise<void> {
    await this.call('reindex', { params: { id: projectId } });
  }
}
