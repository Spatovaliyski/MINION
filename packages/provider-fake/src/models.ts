import type { EffortLevel, ModelInfo, ProviderId } from '@orc/contracts';

const CLAUDE_LEVELS: EffortLevel[] = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium', mark: 'recommended' },
  { id: 'high', name: 'High' },
  { id: 'xhigh', name: 'Extra' },
  { id: 'max', name: 'Max' },
];
/** Another name for the same id, and a level less, so that the page is seen with both. */
const LEVELS: EffortLevel[] = [
  { id: 'low', name: 'Low', description: 'Fast responses with lighter reasoning' },
  { id: 'medium', name: 'Medium', description: 'Balances speed and reasoning depth for everyday tasks', mark: 'default' },
  { id: 'high', name: 'High', description: 'Greater reasoning depth for complex problems' },
  { id: 'xhigh', name: 'Extra High', description: 'Extra high reasoning depth for complex problems' },
];

const model = (id: string, name: string, description: string, isDefault = false, efforts = CLAUDE_LEVELS): ModelInfo => ({ id, name, description, isDefault, efforts });
const older = (id: string, name: string, description = '', efforts?: EffortLevel[]): ModelInfo => ({ ...model(id, name, description, false, efforts), isOlder: true });

/** As the real programs listed them in December 2026 (Claude Code 2.1.358, Codex 0.162.1), without prices. */
export const sampleModels: Record<ProviderId, readonly ModelInfo[]> = {
  claude: [
    model('opus', 'Opus 5.6', 'Opus 5.6 · For complex work and everyday tasks', true),
    model('fable', 'Fable 5.2', 'Fable 5.2 · For your toughest challenges'),
    model('sonnet', 'Sonnet 5.6', 'Sonnet 5.6 · Most efficient for simpler tasks'),
    model('haiku', 'Haiku 5.5', 'Haiku 5.5 · Fastest for quick answers', false, []),
    older('claude-opus-5-5', 'Opus 5.5'),
    older('claude-opus-5', 'Opus 5'),
    older('claude-sonnet-5-5', 'Sonnet 5.5'),
    older('claude-haiku-4-5', 'Haiku 4.5', '', []),
  ],
  codex: [
    model('gpt-6.1-sol', 'GPT-6.1-Sol', 'Latest workhorse model for coding and everyday work.', true, LEVELS),
    model('gpt-6-astra', 'GPT-6-Astra', 'Frontier intelligence for the most demanding work.', false, LEVELS),
    model('gpt-6-luna', 'GPT-6-Luna', 'Fast and affordable model for easier tasks.', false, LEVELS),
    older('gpt-6-sol', 'GPT-6-Sol', 'Previous generation workhorse model.', LEVELS),
    older('gpt-5.5', 'GPT-5.5', 'Legacy coding model.', LEVELS),
  ],
};
