import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, LanguageDescription, syntaxHighlighting, type LanguageSupport } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { gotoLine, highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  getDialog,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import { nameOf } from 'utils/fileTree';
import { look, syntax } from './theme';

/** What the editor writes itself, by the words it uses for it. */
const PHRASES: Record<string, string> = {
  Find: 'find',
  Replace: 'replace_with',
  next: 'next',
  previous: 'previous',
  all: 'all',
  'match case': 'match_case',
  regexp: 'regexp',
  'by word': 'by_word',
  replace: 'replace',
  'replace all': 'replace_all',
  close: 'close',
  'Go to line': 'go_to_line',
  go: 'go',
  'Fold line': 'fold',
  'Unfold line': 'unfold',
  unfold: 'unfold',
  'folded code': 'folded',
  'current match': 'current_match',
  'on line': 'on_line',
  'replaced match on line $': 'replaced_one',
  'replaced $ matches': 'replaced_all',
};

export interface EditorSetup {
  t: (key: string) => string;
  /** For screen readers. */
  label: string;
  isReadOnly: boolean;
  onSave: () => void;
  /** Where is this defined? */
  onDefine: (name: string) => void;
  onUpdate: (state: EditorState) => void;
}

/** The language is known only once its part of the program has been loaded. */
const language = new Compartment();

/** Of any file whose name tells it. Null for plain text, and when it can't be loaded, which only costs the colours. */
export const loadLanguage = async (path: string): Promise<LanguageSupport | null> => {
  const found = LanguageDescription.matchFilename(languages, nameOf(path));
  return found ? found.load().catch(() => null) : null;
};
/** Null while it has never been needed. */
export const loadedLanguage = (path: string): LanguageSupport | null => LanguageDescription.matchFilename(languages, nameOf(path))?.support ?? null;
export const withLanguage = (support: LanguageSupport) => language.reconfigure(support);

const defineAt = (state: EditorState, position: number, { onDefine }: EditorSetup): boolean => {
  const word = state.wordAt(position);
  if (word) onDefine(state.sliceDoc(word.from, word.to));
  return word !== null;
};

/** The library looks in the page for what has the focus, which doesn't see into a shadow root, and so would lose it with the field. */
const askForLine = (view: EditorView): boolean => {
  const wasOpen = getDialog(view, 'cm-goto-line') !== null;
  gotoLine(view);
  const field = getDialog(view, 'cm-goto-line')?.dom;
  if (!field || wasOpen) return true;
  const goBack = () => setTimeout(() => !field.isConnected && view.dom.isConnected && view.focus());
  for (const type of ['keydown', 'submit', 'click']) field.addEventListener(type, goBack);
  return true;
};

export const extensionsFor = (setup: EditorSetup, support: LanguageSupport | null): Extension => {
  const { t, label, isReadOnly, onSave, onUpdate } = setup;
  return [
    // Before those of the library: some of them mean something else there.
    Prec.highest(
      keymap.of([
        { key: 'Mod-s', preventDefault: true, run: () => (onSave(), true) },
        { key: 'F12', preventDefault: true, run: ({ state }) => defineAt(state, state.selection.main.head, setup) },
        { key: 'Ctrl-g', preventDefault: true, run: askForLine },
      ]),
    ),
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    foldGutter(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    syntaxHighlighting(syntax),
    bracketMatching(),
    closeBrackets(),
    autocompletion(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true }),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...(isReadOnly ? [] : [indentWithTab])]),
    EditorState.phrases.of(Object.fromEntries(Object.entries(PHRASES).map(([phrase, key]) => [phrase, t(`files.editor.${key}`)]))),
    EditorState.readOnly.of(isReadOnly),
    // Without a field a phone opens no keyboard. The keys still reach it.
    EditorView.editable.of(!isReadOnly),
    EditorView.contentAttributes.of({ 'aria-label': label, tabindex: '0', ...(isReadOnly ? { 'aria-readonly': 'true' } : { 'aria-description': t('files.editor.leave') }) }),
    EditorView.domEventHandlers({
      mousedown: (event, view) => {
        if (event.button !== 0 || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey)) return false;
        const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (position === null || !defineAt(view.state, position, setup)) return false;
        event.preventDefault();
        return true;
      },
    }),
    EditorView.updateListener.of(({ docChanged, state }) => {
      if (docChanged) onUpdate(state);
    }),
    language.of(support ?? []),
    look,
  ];
};
