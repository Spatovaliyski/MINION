import type { Id } from '@orc/contracts';
import classnames from 'classnames';
import { Button } from 'components/ui/Button';
import { useTerminalLink, type LinkState } from 'hooks/useTerminalLink';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { inputFrames, isCopyKey, isLeaveKey, isPasteKey, keyText, pasteText } from 'utils/terminalKeys';
import { createDrawing, selectedText, type Drawing } from './drawing';
import cssClasses from './Screen.scss';

/** While the panel is dragged, each step would make the program draw itself anew. */
const SIZE_DELAY_MS = 120;
/** As the daemon takes them. */
const MAX_COLUMNS = 500;
const MAX_ROWS = 300;
/** Measured over several, because the width of one is rounded. */
const MEASURED = '0'.repeat(50);
/** Beyond this the page is too far behind, and starts again with the last of the output. */
const MAX_BEHIND_CHARS = 8 * 1024 * 1024;
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock']);

/** What the owner has to know about the connection. */
const NOTICE: Partial<Record<LinkState, string>> = {
  connecting: 'terminal.state.connecting',
  lost: 'terminal.state.lost',
  refused: 'terminal.state.refused',
  gone: 'terminal.state.gone',
};

/** One terminal: what it shows, and what is typed into it. Give it the terminal's id as its `key`. */
export function Screen({ id, name, isNew, exitCode, onEnd, onGone, onLeave, onAnother }: Screen.Props) {
  const { t } = useTranslation();
  const scroller = React.useRef<HTMLDivElement>(null);
  const rows = React.useRef<HTMLDivElement>(null);
  const field = React.useRef<HTMLTextAreaElement>(null);
  const measure = React.useRef<HTMLSpanElement>(null);
  const drawing = React.useRef<Drawing | null>(null);
  const size = React.useRef<{ columns: number; rows: number } | null>(null);
  const behind = React.useRef(0);
  const isComposing = React.useRef(false);
  // What a new one asks for right at its start waits for this page. Later that is old.
  const isUnanswered = React.useRef(isNew);

  const { state, send, skipAhead } = useTerminalLink(id, {
    onStart: data => {
      behind.current = 0;
      drawing.current?.clear();
      drawing.current?.write(data, { isOld: !isUnanswered.current });
      isUnanswered.current = false;
      // Another window may have given it another size meanwhile.
      if (size.current) send({ t: 'size', ...size.current });
    },
    onOutput: data => {
      behind.current += data.length;
      if (behind.current > MAX_BEHIND_CHARS) return skipAhead();
      drawing.current?.write(data, { done: () => (behind.current = Math.max(0, behind.current - data.length)) });
    },
    onEnd,
  });
  const isEnded = state === 'ended' || exitCode !== null;

  // Before the first answer can arrive, so that nothing of it is missed.
  React.useLayoutEffect(() => {
    const made = createDrawing({ scroller: scroller.current!, rows: rows.current!, field: field.current!, classes: cssClasses, onReply: data => inputFrames(data).forEach(send) });
    drawing.current = made;

    const fit = () => {
      const room = scroller.current!;
      const { width, height } = measure.current!.getBoundingClientRect();
      // Nothing is laid out yet.
      if (width === 0 || height === 0 || rows.current!.clientWidth === 0) return;
      const columns = Math.min(MAX_COLUMNS, Math.max(2, Math.floor((rows.current!.clientWidth * MEASURED.length) / width)));
      const style = window.getComputedStyle(room);
      const lines = Math.min(MAX_ROWS, Math.max(1, Math.floor((room.clientHeight - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom)) / height)));
      if (size.current?.columns === columns && size.current.rows === lines) return;
      size.current = { columns, rows: lines };
      made.resize(columns, lines);
      send({ t: 'size', columns, rows: lines });
    };
    fit();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The measured text changes its size with the font, which can come later.
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(fit, SIZE_DELAY_MS);
    });
    observer.observe(scroller.current!);
    observer.observe(measure.current!);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      made.dispose();
      drawing.current = null;
      size.current = null;
    };
  }, [send]);

  React.useEffect(() => {
    if (isNew) field.current?.focus({ preventScroll: true });
    // Only when it appears: whoever has gone on to something else stays there.
  }, []);

  const handledGone = React.useRef(false);
  React.useEffect(() => {
    if (state !== 'gone' || handledGone.current) return;
    handledGone.current = true;
    onGone();
  }, [state, onGone]);

  const type = (text: string) => {
    if (text === '') return;
    inputFrames(text).forEach(send);
    drawing.current?.toEnd();
  };
  const takeTyped = () => {
    const typed = field.current!;
    type(typed.value.replace(/\n/g, '\r'));
    typed.value = '';
  };
  const selected = () => selectedText(rows.current!, window.getSelection());

  const onKeyDown = (event: React.KeyboardEvent) => {
    const press = event.nativeEvent;
    if (press.isComposing || MODIFIERS.has(press.key)) return;
    const take = () => {
      event.preventDefault();
      // The page's own shortcuts are keys of the program here.
      event.stopPropagation();
    };
    if (isLeaveKey(press)) {
      take();
      return onLeave();
    }
    if (isCopyKey(press, selected() !== '')) {
      take();
      document.execCommand('copy');
      window.getSelection()?.removeAllRanges();
      return field.current!.focus({ preventScroll: true });
    }
    if (press.shiftKey && !press.ctrlKey && !press.altKey && (press.key === 'PageUp' || press.key === 'PageDown')) {
      take();
      return scroller.current!.scrollBy({ top: (press.key === 'PageUp' ? -1 : 1) * scroller.current!.clientHeight * 0.9 });
    }
    // Without a program Tab moves on, as everywhere else.
    if (isEnded) return;
    const isAltGraph = press.getModifierState?.('AltGraph') ?? false;
    const text = keyText({ key: press.key, code: press.code, shiftKey: press.shiftKey, altKey: press.altKey, ctrlKey: press.ctrlKey, metaKey: press.metaKey, isAltGraph }, drawing.current?.modes());
    // A Mac copies with Cmd, and that needs what is selected.
    if (press.metaKey && text === null) return;
    // After selecting text with the mouse, the next key goes to the program again.
    field.current!.focus({ preventScroll: true });
    if (isPasteKey(press)) return event.stopPropagation();
    if (text === null) return;
    take();
    type(text);
  };

  const notice = isEnded ? undefined : NOTICE[state];
  const leaveKeys = t('terminal.leave_keys');
  return (
    <div className={cssClasses.wrapper}>
      {/* The mouse reaches the field through the screen. The keyboard gets to the field itself. */}
      <div
        ref={scroller}
        className={classnames(cssClasses.scroller, { [cssClasses.ended!]: isEnded })}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onClick={() => window.getSelection()?.isCollapsed !== false && field.current!.focus({ preventScroll: true })}
        onPaste={event => {
          event.preventDefault();
          if (!isEnded) type(pasteText(event.clipboardData.getData('text/plain'), drawing.current?.modes().isBracketed ?? false));
        }}
        onCopy={event => {
          const text = selected();
          if (text === '') return;
          event.preventDefault();
          event.clipboardData.setData('text/plain', text);
        }}
      >
        <div className={cssClasses.canvas}>
          <div ref={rows} role="group" aria-label={t('terminal.screen', { name })} />
          <textarea
            ref={field}
            className={cssClasses.field}
            aria-label={t('terminal.input', { name, keys: leaveKeys })}
            readOnly={isEnded}
            rows={1}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            onCompositionStart={() => {
              isComposing.current = true;
              field.current!.toggleAttribute('data-composing', true);
            }}
            onCompositionEnd={() => {
              isComposing.current = false;
              field.current!.toggleAttribute('data-composing', false);
              takeTyped();
            }}
            onInput={() => !isComposing.current && takeTyped()}
          />
          <span ref={measure} className={cssClasses.measure} aria-hidden>
            {MEASURED}
          </span>
        </div>
      </div>
      <div className={cssClasses.foot}>
        <p role="status" className={cssClasses.state}>
          {isEnded ? t('terminal.ended', { code: exitCode }) : notice && t(notice)}
        </p>
        {isEnded ? (
          <Button size="sm" onClick={onAnother}>
            {t('terminal.another')}
          </Button>
        ) : (
          !notice && <p className={cssClasses.hint}>{t('terminal.leave', { keys: leaveKeys })}</p>
        )}
      </div>
    </div>
  );
}

export namespace Screen {
  export interface Props {
    id: Id;
    /** As its tab calls it. */
    name: string;
    /** This page has just opened it. */
    isNew: boolean;
    /** Null while it runs. */
    exitCode: number | null;
    onEnd: (exitCode: number) => void;
    /** The daemon doesn't know it any more. */
    onGone: () => void;
    /** The keyboard leaves it. */
    onLeave: () => void;
    onAnother: () => void;
  }
}
