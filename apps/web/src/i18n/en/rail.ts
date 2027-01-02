import type { ProviderId } from '@orc/contracts';

export default {
  cpu: 'CPU',
  memory: 'Memory',
  percent: '{{pct}}%',
  free: '{{disk}} disk free · {{memory}} memory free',
  workers: 'Workers',
  workers_used: '{{inUse}} of {{total}}',
  /** Under an account's bar in the side bar: "Week: 45%, resets in 3d 18h". */
  week: 'Week',
  and_resets: ', resets in {{left}}',
  /** In the small side bar. The second where the bar shows another limit, such as the weekly one. */
  short_reset: '5h limit resets in {{left}}',
  short_used: '5h: {{pct}}%, resets in {{left}}',
  slots: 'Workers: {{inUse}} of {{total}} slots in use',
  resources_paused: 'New turns paused: {{reason}}',
  accounts: 'Accounts',
  refresh: 'Refresh',
  no_accounts: 'No accounts yet.',
  manage: 'Manage accounts',
  provider: { claude: 'Claude Code', codex: 'Codex' } satisfies Record<ProviderId, string>,
  api_key: 'API key',
  manager: 'Manager',
  window: { '5h': '5 hours', weekly: 'Weekly', 'weekly-opus': 'Weekly · Opus', 'weekly-sonnet': 'Weekly · Sonnet' },
  usage: 'Usage',
  updated: 'Usage updated {{age}}',
  checked: 'Access checked {{age}}',
  status: {
    ready: 'Ready',
    paused: 'Paused',
    limited: 'Limit reached until {{time}}',
    expired: 'Signed out by the provider. Sign in again on the computer.',
    signing_in: 'Signing in',
    signed_out: 'Not signed in',
    needs_setup: "Can't change files yet: its sandbox needs setting up on the computer",
    blocked: 'Some work is blocked after repeated start failures',
  },
};
