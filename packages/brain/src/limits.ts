export interface IndexLimits {
  /** Larger files are listed by path only. */
  maxFileBytes: number;
  maxSymbols: number;
  maxHeadings: number;
  maxImports: number;
}

export const DEFAULT_LIMITS: IndexLimits = {
  maxFileBytes: 512 * 1024,
  maxSymbols: 2000,
  maxHeadings: 300,
  maxImports: 400,
};

export const MAX_NAME = 120;
export const MAX_HEADING = 160;
export const MAX_IMPORT = 260;
/** Longer lines are data or bundled code. */
export const MAX_LINE = 1000;
