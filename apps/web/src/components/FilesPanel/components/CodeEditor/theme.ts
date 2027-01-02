import { HighlightStyle } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';

/** A token of the app. Custom properties reach into the shadow root, so one theme serves light and dark. */
const color = (name: string) => `var(--color-${name})`;
/** A wash of a token over what is below, for marks behind the text. */
const wash = (name: string, percent: number) => `color-mix(in srgb, ${color(name)} ${percent}%, transparent)`;

const FIELD = { border: `1px solid ${color('border-control')}`, borderRadius: '6px', backgroundColor: color('surface-field'), color: color('ink') };
const CHOSEN = { backgroundColor: color('selected'), color: color('ink') };

/** The library brings its own look for each part, also for those that only appear at times, so all of them are named here. */
export const look = EditorView.theme({
  '&': { height: '100%', color: color('ink'), backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: '1.6', overflow: 'auto' },
  // As in global.scss, which doesn't reach in here.
  '.cm-scroller::-webkit-scrollbar': { width: '10px', height: '10px' },
  '.cm-scroller::-webkit-scrollbar-thumb': { border: '3px solid transparent', borderRadius: '999px', background: `${color('border-control')} content-box` },
  '.cm-scroller::-webkit-scrollbar-thumb:hover': { backgroundColor: color('ink-subtle') },
  '.cm-scroller::-webkit-scrollbar-button': { display: 'none' },
  '.cm-scroller::-webkit-scrollbar-track, .cm-scroller::-webkit-scrollbar-corner': { background: 'transparent' },
  '.cm-content': { caretColor: color('ink') },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: color('ink') },
  '.cm-gutters': { backgroundColor: color('surface'), color: color('ink-subtle'), border: 'none' },
  '.cm-foldGutter .cm-gutterElement': { cursor: 'pointer' },
  '.cm-activeLine': { backgroundColor: color('hover') },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: color('ink') },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': { backgroundColor: wash('chart-violet', 30) },
  '.cm-selectionMatch': { backgroundColor: wash('chart-violet', 16) },
  '.cm-searchMatch': { backgroundColor: wash('chart-amber', 30) },
  '.cm-searchMatch-selected': { backgroundColor: wash('chart-amber', 60) },
  '&.cm-focused .cm-matchingBracket, .cm-matchingBracket': { backgroundColor: color('selected'), outline: `1px solid ${color('border-control')}` },
  '&.cm-focused .cm-nonmatchingBracket, .cm-nonmatchingBracket': { backgroundColor: color('danger-soft') },
  '.cm-foldPlaceholder': { padding: '0 6px', border: 'none', backgroundColor: color('track'), color: color('ink-muted') },
  '.cm-specialChar': { color: color('danger-ink') },
  '.cm-panels': { backgroundColor: color('surface-card'), color: color('ink'), zIndex: '1' },
  '.cm-panels.cm-panels-top': { borderBottom: `1px solid ${color('border')}` },
  '.cm-panel.cm-search, .cm-panel.cm-dialog': { padding: '8px 32px 8px 12px', fontFamily: 'var(--editor-text-font)', fontSize: 'inherit' },
  '.cm-panel.cm-search label': { fontSize: 'inherit', color: color('ink-muted') },
  '.cm-textfield': { ...FIELD, padding: '4px 8px', fontFamily: 'inherit', fontSize: 'inherit' },
  '.cm-button': { ...FIELD, padding: '4px 8px', backgroundImage: 'none', fontFamily: 'inherit', fontSize: 'inherit', cursor: 'pointer' },
  '.cm-button:hover': { backgroundColor: color('hover'), backgroundImage: 'none' },
  '.cm-button:active': { backgroundColor: color('selected'), backgroundImage: 'none' },
  '.cm-textfield:focus-visible, .cm-button:focus-visible, .cm-panel [name=close]:focus-visible': { outline: `2px solid ${color('accent')}`, outlineOffset: '1px' },
  '.cm-panel.cm-search [name=close], .cm-panel .cm-dialog-close': { top: '8px', right: '10px', color: color('ink-muted'), fontSize: '16px', cursor: 'pointer' },
  '.cm-tooltip': { border: `1px solid ${color('border-control')}`, borderRadius: '8px', backgroundColor: color('surface-raised'), color: color('ink'), overflow: 'hidden' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'inherit' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '3px 8px' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': CHOSEN,
});

/** In the colours that tell parts apart elsewhere. Each has enough contrast on both surfaces. */
export const syntax = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword, tags.controlKeyword, tags.moduleKeyword, tags.self], color: color('chart-violet') },
  { tag: [tags.string, tags.special(tags.string), tags.character, tags.attributeValue], color: color('chart-green') },
  { tag: [tags.regexp, tags.escape, tags.url, tags.link], color: color('chart-teal') },
  { tag: [tags.number, tags.bool, tags.null, tags.atom, tags.unit, tags.color], color: color('chart-amber') },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.labelName], color: color('chart-blue') },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName], color: color('chart-teal') },
  { tag: [tags.attributeName, tags.definition(tags.propertyName), tags.propertyName], color: color('chart-brown') },
  { tag: [tags.meta, tags.processingInstruction, tags.annotation, tags.documentMeta], color: color('chart-pink') },
  { tag: [tags.comment, tags.quote], color: color('ink-subtle'), fontStyle: 'italic' },
  { tag: tags.heading, color: color('chart-blue'), fontWeight: '600' },
  { tag: tags.strong, fontWeight: '600' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: [tags.deleted, tags.invalid], color: color('danger-ink') },
  { tag: tags.inserted, color: color('ok-ink') },
]);
