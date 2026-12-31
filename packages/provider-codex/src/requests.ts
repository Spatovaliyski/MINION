import { APP_NAME } from '@orc/contracts';
import { METHOD_NOT_FOUND, RpcError } from './rpc.ts';

/**
 * How to say no to everything Codex can ask, each in the shape that method expects. A wrong
 * shape or no answer at all would leave the turn hanging. For the two methods that have no
 * "no" (new tokens, attestation) and for unknown ones, the answer is a JSON-RPC error.
 */
export const refuse = (method: string): unknown => {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      // Not `cancel`, which would end the whole turn.
      return { decision: 'decline' };
    case 'item/permissions/requestApproval':
      return { permissions: {}, scope: 'turn' };
    case 'item/tool/requestUserInput':
      return { answers: {} };
    case 'mcpServer/elicitation/request':
      return { action: 'decline', content: null, _meta: null };
    case 'item/tool/call':
      return { contentItems: [{ type: 'inputText', text: 'This tool is not available here.' }], success: false };
    case 'execCommandApproval':
    case 'applyPatchApproval':
      return { decision: { denied: { rejection: 'Not allowed here.' } } };
    default:
      throw new RpcError(METHOD_NOT_FOUND, `${APP_NAME} does not support ${method}`);
  }
};
