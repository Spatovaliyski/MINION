/** The Claude SDK sends it on every turn. Our own hook answers those questions on purpose. */
const EXPECTED_WARNINGS = new Set(['CLAUDE_SDK_CAN_USE_TOOL_SHADOWED']);

export const quietExpectedWarnings = (): void => {
  process.removeAllListeners('warning');
  process.on('warning', warning => {
    if (!EXPECTED_WARNINGS.has((warning as { code?: string }).code ?? '')) console.warn(`${warning.name}: ${warning.message}`);
  });
};
