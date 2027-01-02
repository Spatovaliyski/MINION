export interface IndexLimits {
  /** Larger files are listed by path only. */
  maxFileBytes: number;
  maxSymbols: number;
  maxHeadings: number;
  maxImports: number;
  /** Names from other files. */
  maxUses: number;
}

export const DEFAULT_LIMITS: IndexLimits = {
  maxFileBytes: 512 * 1024,
  maxSymbols: 2000,
  maxHeadings: 300,
  maxImports: 400,
  maxUses: 400,
};

export const MAX_NAME = 120;
export const MAX_HEADING = 160;
export const MAX_IMPORT = 260;
export const MAX_SIGNATURE = 120;
/** Of a constant, whose value is rarely worth more. */
export const MAX_VALUE = 50;
export const MAX_ABOUT = 120;
/** Of one name in one file. */
export const MAX_USE_LINES = 8;
/** In a language that finds names without an import, most of them are not from this project. */
export const MAX_LOOSE_USES = 150;
/** Longer lines are data or bundled code. */
export const MAX_LINE = 1000;
