import type { SDKAssistantMessageError, SDKStartupFailureReason, TerminalReason } from '@anthropic-ai/claude-agent-sdk';
import type { AuthKind, ErrorKind } from '@orc/contracts';

export interface Failure {
  text: string;
  error?: SDKAssistantMessageError | undefined;
  terminal?: TerminalReason | undefined;
  startup?: SDKStartupFailureReason | undefined;
}

const AUTH_ERRORS = new Set<string>(['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold', 'verification_required']);
const AUTH_STARTUP = new Set<string>([
  'org_pin_api_key_conflict',
  'org_pin_mismatch',
  'org_verify_failed',
  'org_signin_ended',
  'gateway_signin_required',
  'gateway_access_denied',
  'consumer_terms_review_in_terminal',
  'consumer_terms_accept_on_web',
]);
/** `blocking_limit` is about the context window, not about quota. */
const FULL = new Set<string>(['prompt_too_long', 'blocking_limit', 'rapid_refill_breaker']);

export const errorKindOf = ({ text, error, terminal, startup }: Failure): ErrorKind => {
  if (startup === 'resume_target_not_found' || /No conversation found with session ID/i.test(text)) return 'session_lost';
  if (startup === 'sandbox_required_unavailable') return 'sandbox';
  if ((error && AUTH_ERRORS.has(error)) || (startup && AUTH_STARTUP.has(startup))) return 'auth';
  if (startup) return 'process';
  if ((terminal && FULL.has(terminal)) || /^(API Error: )?Prompt is too long/i.test(text)) return 'context_full';
  if (error === 'overloaded' || error === 'server_error') return 'overloaded';
  return 'other';
};

/** Claude Code tells people to run its own commands, which doesn't help anybody inside this app. */
export const reasonOf = (failure: Failure, kind: ErrorKind, auth: AuthKind): string => {
  if (failure.error === 'authentication_failed') {
    return auth === 'api_key' ? 'Anthropic did not accept the API key of this account.' : 'This Claude account is signed out. Sign in again in the settings.';
  }
  if (failure.text) return failure.text;
  if (kind === 'overloaded') return 'Claude is overloaded at the moment.';
  if (kind === 'context_full') return 'The conversation no longer fits into the context window.';
  return failure.error || failure.terminal ? `Claude Code stopped: ${failure.error ?? failure.terminal}.` : 'Claude Code stopped without giving a reason.';
};
