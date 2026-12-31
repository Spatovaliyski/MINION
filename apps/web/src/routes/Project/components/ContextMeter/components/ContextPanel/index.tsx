import type { ContextPart, ContextUse } from '@orc/contracts';
import classnames from 'classnames';
import { useNow } from 'hooks/useNow';
import { ChevronRight } from 'lucide-react';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { groupParts, slicesOf } from 'utils/contextUse';
import { formatAge } from 'utils/dateFormat';
import { formatShare, formatTokensShort } from 'utils/quantity';
import cssClasses from './ContextPanel.scss';

const MINUTE_MS = 60_000;

/** The parts that have a name and a colour here, by the provider's `id`. Any other one keeps the name it came with. */
const PARTS: Partial<Record<string, string | undefined>> = {
  messages: cssClasses.messages,
  mcp_tools: cssClasses.mcpTools,
  system_tools: cssClasses.systemTools,
  system_prompt: cssClasses.systemPrompt,
  skills: cssClasses.skills,
  mcp_instructions: cssClasses.mcpInstructions,
  memory_files: cssClasses.memoryFiles,
  custom_agents: cssClasses.customAgents,
  mcp_tools_deferred: cssClasses.deferred,
  system_tools_deferred: cssClasses.deferred,
};

const toneOf = ({ id, kind }: ContextPart) => (kind === 'used' ? (PARTS[id ?? ''] ?? cssClasses.other) : cssClasses[kind]);

const useNameOf = () => {
  const { t } = useTranslation();
  return ({ id, kind, name }: ContextPart): string => {
    if (kind === 'free' || kind === 'buffer') return t(`session.context.part.${kind}`);
    if (id !== null && Object.hasOwn(PARTS, id)) return t(`session.context.part.${id}`);
    return name || t('session.context.part.other');
  };
};

function Bar({ parts, window }: { parts: readonly ContextPart[]; window: number }) {
  const { t } = useTranslation();
  const nameOf = useNameOf();
  const hatch = React.useId();

  return (
    // Positions as attributes, because the page allows no inline styles. The list below says the same in words.
    <svg className={cssClasses.bar} role="img" aria-label={t('session.context.bar')}>
      <defs>
        <pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect className={cssClasses.line} width="2" height="6" />
        </pattern>
      </defs>
      {slicesOf(parts, window).map(({ part, start, width }, at) => (
        <rect key={at} className={classnames(cssClasses.slice, toneOf(part))} x={`${start}%`} width={`${width}%`} height="100%" fill={part.kind === 'buffer' ? `url(#${hatch})` : undefined}>
          <title>{nameOf(part)}</title>
        </rect>
      ))}
    </svg>
  );
}

/** One part. With its single things known it unfolds. `window` null: it takes no room, so it has no share. */
function Row({ part, window }: { part: ContextPart; window: number | null }) {
  const { t } = useTranslation();
  const nameOf = useNameOf();
  const { items = [], itemCount = items.length, size } = part;
  const line = (
    <>
      <span className={classnames(cssClasses.mark, toneOf(part))} aria-hidden />
      <span className={cssClasses.name}>
        {nameOf(part)}
        {items.length > 0 && (
          <>
            <span className={cssClasses.count}>{itemCount}</span>
            <ChevronRight className={cssClasses.chevron} size={14} strokeWidth={1.75} aria-hidden />
          </>
        )}
      </span>
      <span className={cssClasses.number}>{formatTokensShort(size)}</span>
      <span className={cssClasses.number}>{window === null ? <span aria-label={t('session.context.no_share')} role="img">–</span> : formatShare(size / window)}</span>
    </>
  );
  if (items.length === 0) return <li className={cssClasses.row}>{line}</li>;

  return (
    <li>
      <details className={cssClasses.details}>
        <summary className={cssClasses.row}>{line}</summary>
        <ul className={cssClasses.items}>
          {items.map((item, at) => (
            <li key={at} className={cssClasses.item}>
              <span className={cssClasses.itemName}>{item.name}</span>
              <span className={cssClasses.number}>{formatTokensShort(item.size)}</span>
            </li>
          ))}
          {itemCount > items.length && <li className={cssClasses.item}>{t('session.context.more', { number: itemCount - items.length })}</li>}
        </ul>
      </details>
    </li>
  );
}

/** What fills a conversation, as its provider reported it. Takes the focus as it opens. */
export function ContextPanel({ context, share, providerName }: ContextPanel.Props) {
  const { t } = useTranslation();
  const now = useNow(MINUTE_MS);
  const panel = React.useRef<HTMLDivElement>(null);
  const titleId = React.useId();
  const { parts = [], compactAt, at, compactedAt } = context;
  const [used, window] = [context.used ?? 0, context.window ?? 0];
  const { used: filling, room, deferred, sum } = groupParts(parts);
  const isUneven = parts.length > 0 && formatTokensShort(sum) !== formatTokensShort(used);
  const left = compactAt === undefined ? null : compactAt - used;

  React.useEffect(() => panel.current?.focus({ preventScroll: true }), []);

  return (
    <div ref={panel} className={cssClasses.panel} role="dialog" aria-labelledby={titleId} tabIndex={-1}>
      <h2 id={titleId} className={cssClasses.title}>
        {t('session.context.name')}
      </h2>
      <p className={cssClasses.total}>
        <span>{t('session.context.used', { pct: share })}</span>
        <span>{t('session.context.room', { used: formatTokensShort(used), room: formatTokensShort(window) })}</span>
      </p>
      {parts.length === 0 ? (
        <>
          <progress className={cssClasses.plain} max={100} value={share} aria-label={t('session.context.name')} />
          <p className={cssClasses.note}>{t('session.context.only_total', { provider: providerName })}</p>
        </>
      ) : (
        <>
          <Bar parts={[...filling, ...room]} window={window} />
          <ul className={cssClasses.list}>
            {filling.map((part, index) => (
              <Row key={index} part={part} window={window} />
            ))}
          </ul>
          {isUneven && <p className={cssClasses.note}>{t('session.context.uneven', { provider: providerName, sum: formatTokensShort(sum) })}</p>}
          {room.length > 0 && (
            <ul className={cssClasses.list}>
              {room.map((part, index) => (
                <Row key={index} part={part} window={window} />
              ))}
            </ul>
          )}
          {deferred.length > 0 && (
            <div className={cssClasses.apart}>
              <p className={cssClasses.note}>{t('session.context.deferred')}</p>
              <ul className={cssClasses.list}>
                {deferred.map((part, index) => (
                  <Row key={index} part={part} window={null} />
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      <div className={cssClasses.foot}>
        {left !== null && <p>{left > 0 ? t('session.context.left', { left: formatTokensShort(left) }) : t('session.context.soon')}</p>}
        {compactedAt !== undefined && <p>{t('session.context.summarized', { age: formatAge(compactedAt, now) })}</p>}
        <p>{at === undefined ? t('session.context.measured') : t('session.context.measured_at', { age: formatAge(at, now) })}</p>
      </div>
    </div>
  );
}

export namespace ContextPanel {
  export interface Props {
    /** With both numbers known. */
    context: ContextUse;
    /** Full percent, as on the meter that opens this. */
    share: number;
    /** Of the provider, as the owner knows it. */
    providerName: string;
  }
}
