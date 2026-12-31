import { isToolName, MCP_SERVER_NAME } from '@orc/contracts';
import type { TFunction } from 'i18next';

const OURS = `mcp__${MCP_SERVER_NAME}__`;

/** The team's own tools in plain words, any other by the name its provider gives it. */
export const toolText = (t: TFunction, name: string): string => {
  const tool = name.startsWith(OURS) ? name.slice(OURS.length) : '';
  return isToolName(tool) ? t(`session.tool.${tool}`) : name;
};
