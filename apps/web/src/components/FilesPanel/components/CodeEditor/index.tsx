import { EditorSelection, EditorState, StateEffect } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import * as React from 'react';
import { useTranslation } from 'react-i18next';
import type { KeptEditor } from 'utils/fileDesk';
import { changeBetween } from 'utils/textChange';
import cssClasses from './CodeEditor.scss';
import { extensionsFor, loadedLanguage, loadLanguage, withLanguage } from './setup';

/** Takes another text in such a way that the cursor and what is on screen stay, and that it can be undone. */
const replaced = (state: EditorState, text: string) => state.update({ changes: changeBetween(state.doc.toString(), text) });

/**
 * One file in an editor. Mount it with the path as its key. It lives in a shadow root: there the library adds its styles in a way that
 * the page's rules for content allow, and the styles of the page stay out of it.
 */
export function CodeEditor({ path, name, text, version, isReadOnly, kept, goTo, onArrive, onKeep, onSave, onDefine }: CodeEditor.Props) {
  const { t } = useTranslation();
  const host = React.useRef<HTMLDivElement>(null);
  const view = React.useRef<EditorView>(null);
  const label = t('files.content', { name });
  // For the listeners, which are made once.
  const latest = React.useRef({ text, version, kept, onArrive, onKeep, onSave, onDefine });
  React.useLayoutEffect(() => {
    latest.current = { text, version, kept, onArrive, onKeep, onSave, onDefine };
  });

  React.useLayoutEffect(() => {
    const element = host.current!;
    const root = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
    const { text: first, version: firstVersion } = latest.current;
    const before = latest.current.kept();
    const known = loadedLanguage(path);
    const extensions = extensionsFor(
      {
        t,
        label,
        isReadOnly,
        onSave: () => latest.current.onSave(),
        onDefine: word => latest.current.onDefine(word),
        onUpdate: state => latest.current.onKeep({ state, scroll: null, version: latest.current.version }),
      },
      known,
    );
    // The one that was kept has the listeners of an editor that is gone.
    let state = before ? before.state.update({ effects: StateEffect.reconfigure.of(extensions) }).state : EditorState.create({ doc: first, extensions });
    if (before && before.version !== firstVersion) state = replaced(state, first).state;
    const editor = new EditorView({ state, parent: root, root, ...(before?.scroll && { scrollTo: before.scroll }) });
    view.current = editor;
    let isOver = false;
    if (!known) void loadLanguage(path).then(support => !isOver && support && editor.dispatch({ effects: withLanguage(support) }));
    return () => {
      isOver = true;
      latest.current.onKeep({ state: editor.state, scroll: editor.scrollSnapshot(), version: latest.current.version });
      editor.destroy();
      view.current = null;
    };
  }, [path, label, isReadOnly, t]);

  // Somebody else wrote it, and nothing was typed here.
  const shownVersion = React.useRef(version);
  React.useLayoutEffect(() => {
    if (shownVersion.current === version) return;
    shownVersion.current = version;
    view.current?.dispatch(replaced(view.current.state, text));
  }, [version, text]);

  React.useEffect(() => {
    const editor = view.current;
    if (!editor || !goTo) return;
    if (goTo.line !== null) {
      const { from } = editor.state.doc.line(Math.min(goTo.line, editor.state.doc.lines));
      editor.dispatch({ selection: EditorSelection.cursor(from), effects: EditorView.scrollIntoView(from, { y: 'center' }) });
    }
    editor.focus();
    latest.current.onArrive();
  }, [goTo]);

  return <div ref={host} className={cssClasses.host} />;
}

export namespace CodeEditor {
  export interface Props {
    path: string;
    name: string;
    /** With "\n" between lines. Counts at the start and when `version` changes, and never replaces what was typed. */
    text: string;
    version: number;
    isReadOnly: boolean;
    /** From the last time it was on screen. */
    kept: () => KeptEditor | undefined;
    /** To take the focus, at this line or where it was. */
    goTo: { line: number | null } | null;
    /** It is at `goTo`, and doesn't go there again when it comes back later. */
    onArrive: () => void;
    /** After each change and at the end. */
    onKeep: (editor: KeptEditor) => void;
    onSave: () => void;
    onDefine: (name: string) => void;
  }
}
