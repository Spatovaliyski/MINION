import { isToolName, MCP_SERVER_NAME } from '@orc/contracts';
import type { TFunction } from 'i18next';
import { Bot, CornerDownRight, FilePen, FileText, Globe, Image, ListChecks, Search, SquareTerminal, Users, type LucideIcon } from 'lucide-react';

const OURS = `mcp__${MCP_SERVER_NAME}__`;

interface Look {
  text: string;
  icon: LucideIcon;
}

const RUN: Look = { text: 'session.does.run', icon: SquareTerminal };
const CHANGE: Look = { text: 'session.does.change', icon: FilePen };
const WEB: Look = { text: 'session.does.web', icon: Globe };
const HELPER: Look = { text: 'session.does.helper', icon: Bot };

/** The tools that come with the agents, by the names their programs give them. */
const KNOWN = new Map<string, Look>([
  ['Read', { text: 'session.does.read', icon: FileText }],
  ['Bash', RUN],
  ['PowerShell', RUN],
  ['shell', RUN],
  ['Edit', CHANGE],
  ['MultiEdit', CHANGE],
  ['NotebookEdit', CHANGE],
  ['apply_patch', CHANGE],
  ['Write', { text: 'session.does.write', icon: FilePen }],
  ['Grep', { text: 'session.does.search', icon: Search }],
  ['Glob', { text: 'session.does.find', icon: Search }],
  ['WebSearch', WEB],
  ['web_search', WEB],
  ['WebFetch', { text: 'session.does.page', icon: Globe }],
  ['view_image', { text: 'session.does.picture', icon: Image }],
  ['Task', HELPER],
  ['Agent', HELPER],
  // Codex reports the list alone, without a tool.
  ['TodoWrite', { text: 'todo.tool', icon: ListChecks }],
]);

/** What a tool does, in plain words. One that nobody knows keeps the name its provider gives it. */
export const toolText = (t: TFunction, name: string): string => {
  const tool = name.startsWith(OURS) ? name.slice(OURS.length) : '';
  if (isToolName(tool)) return t(`session.tool.${tool}`);
  const known = KNOWN.get(name);
  return known ? t(known.text) : name;
};

export const toolIcon = (name: string): LucideIcon => (name.startsWith(OURS) ? Users : (KNOWN.get(name)?.icon ?? CornerDownRight));
