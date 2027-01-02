import classnames from 'classnames';
import * as React from 'react';
import cssClasses from './SearchBox.scss';

/** For a dialog: a field that filters, and the results below it. Arrows move, Enter runs. The focus stays in the field. */
export function SearchBox({ label, listLabel, query, results, status, onQuery, onRun, onRest }: SearchBox.Props) {
  const listId = React.useId();
  // By id, because entries come and go while it is open, and Enter must run what is marked.
  const [chosen, setChosen] = React.useState<{ id: string; index: number } | null>(null);
  const list = React.useRef<HTMLUListElement>(null);
  const found = results.findIndex(result => result.id === chosen?.id);
  // Where it was, if it is gone.
  const active = found >= 0 ? found : Math.max(0, Math.min(chosen?.index ?? 0, results.length - 1));
  const activeId = results[active]?.id ?? null;
  const choose = (index: number) => setChosen({ id: results[index]!.id, index });
  const optionId = (index: number) => `${listId}-${index}`;

  React.useEffect(() => {
    // jsdom has no layout and so no scrolling.
    list.current?.children[active]?.scrollIntoView?.({ block: 'nearest' });
  }, [active, query]);

  const rest = React.useEffectEvent((id: string | null) => onRest?.(id));
  React.useEffect(() => {
    rest(activeId);
    return () => rest(null);
  }, [activeId]);

  return (
    <div className={cssClasses.search}>
      <input
        type="text"
        role="combobox"
        className={cssClasses.field}
        aria-label={label}
        aria-expanded
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={results.length > 0 ? optionId(active) : undefined}
        placeholder={label}
        autoComplete="off"
        spellCheck={false}
        data-autofocus
        value={query}
        onChange={event => {
          onQuery(event.target.value);
          setChosen(null);
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
          if (step === 0 && event.key !== 'Enter') return;
          // Enter must not reach the button that gets the focus back when this closes.
          event.preventDefault();
          if (step === 0) onRun(activeId);
          else if (results.length > 0) choose((active + step + results.length) % results.length);
        }}
      />
      <ul ref={list} id={listId} role="listbox" aria-label={listLabel} className={cssClasses.results}>
        {results.map((result, index) => (
          <li
            key={result.id}
            id={optionId(index)}
            role="option"
            aria-selected={index === active}
            title={result.title}
            className={classnames(cssClasses.result, { [cssClasses.active as string]: index === active })}
            onPointerMove={() => choose(index)}
            onClick={() => onRun(result.id)}
          >
            {result.icon}
            <span className={cssClasses.label}>{result.label}</span>
            <span className={cssClasses.hint}>{result.hint}</span>
          </li>
        ))}
      </ul>
      {/* There from the start: a screen reader may not announce a region that comes with its words. */}
      <p role="status" className={cssClasses.none}>
        {status}
      </p>
    </div>
  );
}

export namespace SearchBox {
  export interface Result {
    id: string;
    label: string;
    /** Where it belongs, or what it is. */
    hint: string;
    icon?: React.ReactNode;
    /** Shown on hover. */
    title?: string;
  }
  export interface Props {
    /** What the field is for. */
    label: string;
    listLabel: string;
    query: string;
    /** For `query`, the best first. */
    results: readonly Result[];
    /** Below the results, such as that there are none. */
    status: string | null;
    onQuery: (query: string) => void;
    /** With the marked one, or null while there is none. */
    onRun: (id: string | null) => void;
    /** Another one is marked. Null at the end. */
    onRest?: (id: string | null) => void;
  }
}
