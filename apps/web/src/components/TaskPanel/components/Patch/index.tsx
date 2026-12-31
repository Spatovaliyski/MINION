import type { Sha } from '@orc/contracts';
import classnames from 'classnames';
import { Button } from 'components/ui/Button';
import { TextArea } from 'components/ui/TextArea';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { placeKey, type CommentPlace, type LineComment } from 'utils/lineComments';
import { parsePatch, type PatchLine } from 'utils/patch';
import cssClasses from './Patch.scss';

/** Enough for one line. What needs more words belongs in the general message. */
const COMMENT_MAX = 4000;

// Everything in the lines was written by an agent, so it is plain text, never markup.

/** Memoised: a page has more than a thousand lines, and every key pressed in a comment changes only one of them. */
const Line = React.memo(function Line({ line: { kind, text, place }, sha, comment, isFirst, canComment, onWrite, onRemove }: LineProps) {
  const { t } = useTranslation();
  const number = React.useRef<HTMLButtonElement>(null);
  const isOpen = comment !== undefined;
  const label = place && t(place.side === 'old' ? 'taskPanel.comments.on_removed' : 'taskPanel.comments.on', { name: place.path, line: place.line });
  const close = () => {
    onRemove({ ...place!, sha });
    number.current?.focus();
  };

  return (
    <>
      <div className={classnames(cssClasses.line, cssClasses[kind])}>
        {place &&
          (canComment ? (
            <button
              ref={number}
              type="button"
              className={cssClasses.number}
              aria-label={label!}
              aria-expanded={isOpen}
              // One stop for the Tab key, not one for every line. The arrow keys do the rest.
              tabIndex={isFirst ? 0 : -1}
              data-line
              onClick={() => (isOpen ? undefined : onWrite({ ...place, sha, code: text, text: '' }))}
            >
              {place.line}
            </button>
          ) : (
            <span className={cssClasses.number}>{place.line}</span>
          ))}
        <span className={cssClasses.text}>
          {text}
          {'\n'}
        </span>
      </div>
      {place && isOpen && (
        <div className={cssClasses.comment}>
          <TextArea
            label={label!}
            rows={2}
            maxLength={COMMENT_MAX}
            // Only one that was just opened is empty. The others come back when the file is shown again.
            autoFocus={comment === ''}
            value={comment}
            onChange={event => onWrite({ ...place, sha, code: text, text: event.target.value })}
            onKeyDown={event => {
              if (event.key !== 'Escape') return;
              // It would close the whole panel.
              event.preventDefault();
              if (comment.trim() === '') close();
              else number.current?.focus();
            }}
          />
          <Button size="sm" onClick={close}>
            {t('taskPanel.comments.remove')}
          </Button>
        </div>
      )}
    </>
  );
});

interface LineProps extends Pick<Patch.Props, 'sha' | 'canComment' | 'onWrite' | 'onRemove'> {
  line: PatchLine;
  /** Its text, empty when it was just opened. Undefined without a comment. */
  comment: string | undefined;
  /** The first line that can have a comment. */
  isFirst: boolean;
}

/** A unified diff. A press on the number of a line opens a comment below it. */
export function Patch({ patch, label, comments, sha, ...rest }: Patch.Props) {
  const lines = React.useMemo(() => parsePatch(patch), [patch]);
  const first = React.useMemo(() => lines.findIndex(line => line.place !== null), [lines]);
  const texts = new Map(comments.map(comment => [placeKey(comment), comment.text]));

  const moveByArrow = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0 || !(event.target instanceof HTMLButtonElement) || event.target.dataset.line === undefined) return;
    event.preventDefault();
    const numbers = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-line]')];
    numbers[numbers.indexOf(event.target) + step]?.focus();
  };

  return (
    // Focusable, because the arrow keys are the only way to scroll it without a mouse.
    <div className={cssClasses.patch} role="region" aria-label={label} tabIndex={0} onKeyDown={moveByArrow}>
      <div>
        {lines.map((line, index) => (
          <Line key={index} line={line} sha={sha} comment={line.place ? texts.get(placeKey({ ...line.place, sha })) : undefined} isFirst={index === first} {...rest} />
        ))}
      </div>
    </div>
  );
}

export namespace Patch {
  export interface Props {
    patch: string;
    label: string;
    /** The commit the patch belongs to. Comments on others aren't shown here. */
    sha: Sha;
    comments: readonly LineComment[];
    canComment: boolean;
    /** Both must stay the same function, or every line is drawn again for each key that is pressed. */
    onWrite: (comment: LineComment) => void;
    onRemove: (place: CommentPlace) => void;
  }
}
