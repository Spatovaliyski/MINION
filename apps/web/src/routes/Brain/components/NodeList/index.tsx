import type { ProjectSearchHit } from '@orc/contracts';
import classnames from 'classnames';
import { Badge } from 'components/ui/Badge';
import { Spinner } from 'components/ui/Spinner';
import type * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Link, type To } from 'react-router';
import type { GraphNode, Relations } from '../../brain';
import cssClasses from './NodeList.scss';

const RELATIONS = ['uses', 'usedBy', 'guides', 'guidedBy'] as const satisfies (keyof Relations)[];
/** Matches shown per file. The best ones come first. */
const MAX_MATCHES = 4;

/** The element of a node's row, so the page can put the keyboard back on it. */
export const rowId = (nodeId: string) => `brain-node-${nodeId}`;

function Group({ title, number, children }: { title: string; number?: number; children: React.ReactNode }) {
  return (
    <section>
      <h3 className={cssClasses.heading}>
        {title} {number !== undefined && <span className={cssClasses.number}>{number}</span>}
      </h3>
      {children}
    </section>
  );
}

/**
 * The map in words: every feature and skill with what it is linked with. With `files` it is a
 * list of search results instead, and the files that fit come after the features and skills.
 */
export function NodeList({ nodes, relations, touched, selectedId, linkTo, files, isCompact = false }: NodeList.Props) {
  const { t } = useTranslation();

  const row = (node: GraphNode) => {
    const relation = relations.get(node.id);
    return (
      <li key={node.id} className={cssClasses.row}>
        <Link id={rowId(node.id)} to={linkTo(node.id)} className={cssClasses.link} aria-current={node.id === selectedId || undefined}>
          {node.label}
        </Link>
        {touched.has(node.id) && <Badge tone="accent">{t('brain.touched')}</Badge>}
        {node.description && <p className={cssClasses.description}>{node.description}</p>}
        {!isCompact &&
          relation &&
          RELATIONS.map(
            kind =>
              relation[kind].length > 0 && (
                <p key={kind} className={cssClasses.relation}>
                  <span>{t(`brain.relation.${kind}`)}:</span> {relation[kind].map(other => other.label).join(', ')}
                </p>
              ),
          )}
      </li>
    );
  };

  const groups = (['feature', 'skill'] as const).map(kind => ({ kind, rows: nodes.filter(node => node.kind === kind) }));

  return (
    <div className={classnames(cssClasses.list, isCompact && cssClasses.compact)}>
      {files && nodes.length === 0 && <p className={cssClasses.note}>{t('brain.search.no_nodes')}</p>}
      {groups.map(
        ({ kind, rows }) =>
          rows.length > 0 && (
            <Group key={kind} title={t(`brain.group.${kind}`)} number={rows.length}>
              <ul className={cssClasses.rows}>{rows.map(row)}</ul>
            </Group>
          ),
      )}
      {files && (
        <Group title={t('brain.group.file')} number={files.hits?.length}>
          {files.error && <p className={cssClasses.note}>{t('brain.search.failed')}</p>}
          {files.loading && !files.hits && <Spinner size="sm" label={t('brain.search.loading')} />}
          {files.hits?.length === 0 && <p className={cssClasses.note}>{t('brain.search.no_files')}</p>}
          <ul className={cssClasses.rows}>
            {files.hits?.map(hit => (
              <li key={hit.path} className={cssClasses.row}>
                <code className={cssClasses.path}>{hit.path}</code>
                {hit.matches.length > 0 && (
                  <ul className={cssClasses.matches}>
                    {hit.matches.slice(0, MAX_MATCHES).map(match => (
                      <li key={`${match.line}:${match.text}`}>
                        <span>{match.text}</span> <span className={cssClasses.number}>{t('brain.search.line', { line: match.line })}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </Group>
      )}
    </div>
  );
}

export namespace NodeList {
  export interface Props {
    /** In the order to show them. The project itself is left out. */
    nodes: readonly GraphNode[];
    relations: ReadonlyMap<string, Relations>;
    /** Nodes that a running task names. */
    touched: ReadonlyMap<string, unknown>;
    selectedId: string | null;
    linkTo: (nodeId: string) => To;
    /** Only while searching. */
    files?: { hits: readonly ProjectSearchHit[] | null; loading: boolean; error: boolean };
    /** For the narrow panel beside the map: without the links, which the map shows. */
    isCompact?: boolean;
  }
}
