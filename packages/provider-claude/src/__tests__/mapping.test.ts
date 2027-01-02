import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import { MAX_TODO_STEPS, windowCovers, type AgentEvent, type DoneEvent } from '@orc/contracts';
import { compareVersions } from '../program.ts';
import { fromRateLimit, fromUnix, KnownQuota, readUsage } from '../quota.ts';
import { approvalDetail, summarize, Translator } from '../translate.ts';

const translate = (messages: object[], crash = '', model?: string): { events: AgentEvent[]; done: DoneEvent; stopped: DoneEvent } => {
  const translator = new Translator({
    request: { cwd: '/work', account: { id: 'a', provider: 'claude', auth: 'subscription', homeDir: '/home' }, ...(model ? { model } : {}) },
    mergeQuota: window => window,
    redact: text => text,
  });
  const events = messages.flatMap(message => [...translator.accept({ parent_tool_use_id: null, session_id: 's', ...message } as unknown as SDKMessage)]).filter(event => event.type !== 'alive');
  return { events, done: translator.done(false, crash), stopped: translator.done(true, crash) };
};
const text = (id: string, value: string, extra: object = {}) => ({ type: 'assistant', message: { id, content: [{ type: 'text', text: value }] }, ...extra });
const delta = (index: number, value: string) => ({ type: 'stream_event', event: { type: 'content_block_delta', index, delta: { type: 'text_delta', text: value } } });
const start = (id: string) => ({ type: 'stream_event', event: { type: 'message_start', message: { id } } });
const failed = (extra: object = {}) => ({ type: 'result', subtype: 'success', is_error: true, result: '', total_cost_usd: 0, ...extra });

describe('text blocks', () => {
  it('stay apart across blocks and messages, also when a blank one is never completed', () => {
    const { events } = translate([start('m1'), delta(0, ' '), delta(1, 'One'), text('m1', 'One'), start('m2'), delta(0, 'Two'), text('m2', 'Two'), text('m3', 'Three')]);
    const blocks = events.flatMap(event => (event.type === 'text' ? [[event.block, event.text]] : []));
    expect(blocks).toEqual([['m1:1', 'One'], ['m2:0', 'Two'], [expect.any(String), 'Three']]);
    expect(new Set(blocks.map(([block]) => block)).size).toBe(3);
  });

  it('ignore what subagents say', () => {
    expect(translate([text('m1', 'Hidden', { parent_tool_use_id: 'x' })]).events).toEqual([]);
  });
});

describe('what was read', () => {
  const read = (file: string, output: unknown, { name = 'Read', isError = false } = {}) =>
    translate([
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'c1', name, input: { file_path: file } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', is_error: isError, content: [] }] }, tool_use_result: output },
    ]).events.at(-1);
  const image = { type: 'image', file: { base64: 'AAAA', type: 'image/png', originalSize: 3 } };
  const end = { type: 'tool', callId: 'c1', name: 'Read', summary: '', phase: 'end', ok: true };

  it('names a picture as the model got it, and a skill whose instructions were read', () => {
    expect(read('/tmp/a.png', image)).toEqual({ ...end, picture: { data: 'AAAA' } });
    expect(read('/work/.claude/skills/code-style/SKILL.md', { type: 'text', file: {} })).toEqual({ ...end, skills: ['code-style'] });
  });

  it('names the picture of a page that an agent looked at', () => {
    const name = 'mcp__orc__look_at_page';
    const [start, seen] = translate([
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 'c1', name, input: { address: 'localhost:5173' } }] } },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: [{ type: 'text', text: '{}' }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'BBBB' } }] }] } },
    ]).events.filter(({ type }) => type === 'tool');
    expect(start).toMatchObject({ name, summary: 'localhost:5173' });
    expect(seen).toMatchObject({ name, ok: true, picture: { data: 'BBBB' } });
  });

  it('says nothing about other files, other tools and reads that failed', () => {
    expect(read('/work/a.ts', { type: 'text', file: { base64: 'AAAA' } })).toEqual(end);
    expect(read('/work/a.png', undefined)).toEqual(end);
    expect(read('/work/x/SKILL.md', image, { name: 'Write' })).toEqual({ ...end, name: 'Write' });
    expect(read('/work/x/SKILL.md', image, { isError: true })).toEqual({ ...end, ok: false });
  });
});

// As recorded from Claude Code 2.1.358 with CLAUDE_CODE_ENABLE_TASKS=0, against a stand-in for its API.
describe('the to-do list', () => {
  const todo = (content: string, status: string) => ({ content, status, activeForm: `${content}ing` });
  const write = (id: string, newTodos: unknown, isError = false) => [
    { type: 'assistant', message: { id: `m${id}`, content: [{ type: 'tool_use', id, name: 'TodoWrite', input: { todos: newTodos } }], usage: { input_tokens: 10, output_tokens: 5 } } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, ...(isError && { is_error: true }), content: 'Todos have been modified successfully.' }] }, tool_use_result: isError ? 'InputValidationError' : { oldTodos: [], newTodos } },
  ];
  const lists = (messages: object[]) => translate(messages).events.filter(event => event.type === 'todo');

  it('is passed on whole after each call, with what the turn has used', () => {
    expect(lists([...write('1', [todo('Read', 'in_progress'), todo('Build', 'pending')]), ...write('2', [todo('Read', 'completed'), todo('Build', 'in_progress')])])).toEqual([
      { type: 'todo', steps: [{ text: 'Read', state: 'doing' }, { text: 'Build', state: 'open' }], usage: { inputTokens: 10, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 5 } },
      { type: 'todo', steps: [{ text: 'Read', state: 'done' }, { text: 'Build', state: 'doing' }], usage: { inputTokens: 20, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 10 } },
    ]);
  });

  it('is not made up from a call that failed or from a form that nobody knows', () => {
    expect(lists(write('1', 'bad', true))).toEqual([]);
    expect(lists(write('1', { odd: 1 }))).toEqual([]);
    expect(lists(write('1', [todo('Read', 'paused'), 7, null, todo('Build', 'pending')]))).toMatchObject([{ steps: [{ text: 'Build', state: 'open' }] }]);
  });

  it('comes again when more was used, and a turn without one names no usage before its end', () => {
    const more = { type: 'stream_event', event: { type: 'message_delta', delta: {}, usage: { output_tokens: 50 } } };
    expect(lists([...write('1', [todo('Read', 'in_progress')]), start('m9'), more]).map(event => event.type === 'todo' && event.usage?.outputTokens)).toEqual([5, 55]);
    expect(lists([start('m9'), more])).toEqual([]);
  });

  it('is limited in number', () => {
    expect(lists(write('1', Array.from({ length: 80 }, (_, i) => todo(`${i}`, 'pending'))))).toMatchObject([{ steps: { length: MAX_TODO_STEPS } }]);
  });
});

describe('the session', () => {
  it('is reported once the model has answered, not when only an error came back', () => {
    const init = { type: 'system', subtype: 'init', session_id: 'ref' };
    expect(translate([init, text('m1', 'Hi'), text('m2', 'Again')]).events.filter(event => event.type === 'session')).toEqual([{ type: 'session', ref: 'ref' }]);
    expect(translate([init, text('m1', 'Not logged in', { error: 'authentication_failed' })]).events).toEqual([]);
  });
});

describe('how a turn ended', () => {
  const error = (code: string, value = 'Reason') => text('e', value, { error: code });
  it.each([
    ['auth', [error('authentication_failed'), failed()]],
    ['auth', [error('account_on_hold'), failed()]],
    ['overloaded', [error('overloaded'), failed()]],
    ['overloaded', [error('server_error'), failed()]],
    ['context_full', [failed({ terminal_reason: 'prompt_too_long' })]],
    ['context_full', [error('invalid_request', 'Prompt is too long'), failed()]],
    ['session_lost', [failed({ subtype: 'error_during_execution', errors: ['x'], startup_failure_reason: 'resume_target_not_found' })]],
    ['sandbox', [failed({ subtype: 'error_during_execution', errors: ['x'], startup_failure_reason: 'sandbox_required_unavailable' })]],
    ['other', [error('billing_error', 'Credit balance is too low'), failed()]],
    ['other', [failed({ subtype: 'error_max_turns', errors: [] })]],
    ['process', []],
  ])('%s', (kind, messages) => {
    const { done } = translate(messages);
    expect(done).toMatchObject({ outcome: 'error', kind });
    expect(done.text).not.toBe('');
    expect(done.sessionCostUsd).toBeUndefined();
  });

  const rejected = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: 1798600000 } };
  it('is a limit only when requests were really refused', () => {
    expect(translate([rejected, failed()]).done).toMatchObject({ outcome: 'limit', resetsAt: 1798600000000 });
    expect(translate([error('rate_limit'), failed()]).done).toMatchObject({ outcome: 'limit', resetsAt: null });
    const paid = { ...rejected, rate_limit_info: { ...rejected.rate_limit_info, isUsingOverage: true } };
    expect(translate([paid, error('overloaded'), failed()]).done).toMatchObject({ outcome: 'error', kind: 'overloaded' });
    expect(translate([rejected, text('m1', 'Goes on'), error('overloaded'), failed()]).done).toMatchObject({ kind: 'overloaded' });
    expect(translate([rejected, failed({ is_error: false, result: 'Fine' })]).done).toMatchObject({ outcome: 'ok' });
  });

  const refusedBy = (rateLimitType: string, resetsAt?: number) => ({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType, resetsAt } });
  const init = { type: 'system', subtype: 'init', model: 'claude-fable-5[1m]' };
  it.each([
    ['the whole account', [refusedBy('seven_day', 100)], { resetsAt: 100_000, model: null }],
    ['one model', [refusedBy('seven_day_opus', 100)], { resetsAt: 100_000, model: 'opus' }],
    ['the later of two, in any order', [refusedBy('seven_day_opus', 200), refusedBy('five_hour', 100)], { resetsAt: 200_000, model: 'opus' }],
    ['the account when both end together', [refusedBy('seven_day_opus', 100), refusedBy('five_hour', 100)], { resetsAt: 100_000, model: null }],
    ['a window that is fine says nothing about another', [refusedBy('seven_day', 100), { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour' } }], { resetsAt: 100_000, model: null }],
    // Otherwise the same turn would be tried again at once.
    ['the model of the turn when the window does not name one', [init, refusedBy('seven_day_overage_included', 100)], { resetsAt: 100_000, model: 'claude-fable-5' }],
  ])('names the limit: %s', (_name, messages, limit) => {
    expect(translate([...messages, failed()]).done).toMatchObject({ outcome: 'limit', ...limit });
  });
  it('names the model that was asked for, which can be a short name', () => {
    expect(translate([init, refusedBy('seven_day_new', 100), failed()], '', 'Fable').done).toMatchObject({ outcome: 'limit', model: 'fable' });
  });

  it('forgets an error that the agent recovered from', () => {
    expect(translate([error('authentication_failed'), text('m1', 'Hi')], 'It exited').done).toMatchObject({ kind: 'process', text: 'It exited' });
  });
});

describe('the tokens of a turn', () => {
  const usage = (input: number, cached: number, written: number, output: number) => ({
    input_tokens: input, cache_read_input_tokens: cached, cache_creation_input_tokens: written, output_tokens: output,
  });
  /** One request as Claude Code reports it, up to the end of its answer unless `cut`. */
  const request = (id: string, output: number, cut = false) => [
    { type: 'stream_event', event: { type: 'message_start', message: { id, usage: usage(3, 1000, 200, 1) } } },
    text(id, 'Hi', { message: { id, content: [{ type: 'text', text: 'Hi' }], usage: usage(3, 1000, 200, 1) } }),
    ...(cut ? [] : [{ type: 'stream_event', event: { type: 'message_delta', delta: {}, usage: { output_tokens: output } } }]),
  ];
  const ok = (extra: object = {}) => failed({ is_error: false, result: 'Fine', ...extra });
  const running = { modelUsage: { opus: { inputTokens: 9000, outputTokens: 9000, cacheReadInputTokens: 9000, cacheCreationInputTokens: 9000 } } };

  it('come from the result, and not from the running total next to it', () => {
    const { done } = translate([...request('m1', 40), ...request('m2', 60), ok({ usage: usage(6, 2000, 400, 100), ...running })]);
    expect(done.usage).toEqual({ inputTokens: 6, cachedTokens: 2000, cacheWriteTokens: 400, outputTokens: 100 });
  });

  it('are those of all results when Claude Code goes on by itself after the first', () => {
    const { done } = translate([ok({ usage: usage(1, 10, 100, 1000) }), ok({ usage: usage(2, 20, 200, 2000) })]);
    expect(done.usage).toEqual({ inputTokens: 3, cachedTokens: 30, cacheWriteTokens: 300, outputTokens: 3000 });
  });

  it('are added up from the requests when there is no result, or one with nothing but zeros', () => {
    const known = { inputTokens: 6, cachedTokens: 2000, cacheWriteTokens: 400, outputTokens: 41 };
    const messages = [...request('m1', 40), ...request('m2', 0, true)];
    expect(translate(messages, 'It crashed').done).toMatchObject({ kind: 'process', usage: known });
    expect(translate(messages).stopped).toMatchObject({ outcome: 'interrupted', usage: known });
    expect(translate([...messages, failed({ usage: usage(0, 0, 0, 0) })]).done.usage).toEqual(known);
  });

  it('are left out when nobody named any', () => {
    expect(translate([text('m1', 'Hi'), ok({ usage: {} })]).done).not.toHaveProperty('usage');
  });
});

describe('what the agent does besides its steps', () => {
  const options = { request: { cwd: '/work', account: { id: 'a', provider: 'claude' as const, auth: 'subscription' as const, homeDir: '/home' } }, mergeQuota: <T,>(window: T) => window, redact: (value: string) => value.replaceAll('hush', '[removed]'), now: () => 5000 };
  const start = () => {
    const translator = new Translator(options);
    return (message: object) => [...translator.accept({ parent_tool_use_id: null, session_id: 's', ...message } as unknown as SDKMessage)].flatMap(event => (event.type === 'activity' ? [event.activity] : []));
  };
  const block = (content_block: object) => ({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block } });
  const input = (partial_json: string) => ({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json } } });

  it('names the file it writes as soon as that is known, in pieces and without secrets', () => {
    const accept = start();
    expect(accept(block({ type: 'tool_use', name: 'Write' }))).toEqual([{ kind: 'writing', file: null }]);
    expect(accept(input('{"file_path": "/work/src/hu'))).toEqual([]);
    expect(accept(input('sh.ts", "content": "'))).toEqual([{ kind: 'writing', file: 'src/[removed].ts' }]);
    expect(accept(input('{\\"file_path\\": \\"other\\"'))).toEqual([]);
    expect(accept(block({ type: 'tool_use', name: 'Bash' }))).toEqual([]);
  });

  it('says why the program tries again, and that it sums the conversation up', () => {
    const accept = start();
    const retry = (error: string, error_status: number | null) => accept({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 2000, error_status, error });
    expect(retry('overloaded', 529)).toEqual([{ kind: 'retrying', why: 'overloaded', until: 7000 }]);
    expect(retry('unknown', null)).toEqual([{ kind: 'retrying', why: 'network', until: 7000 }]);
    expect(accept({ type: 'system', subtype: 'status', status: 'compacting' })).toEqual([{ kind: 'compacting' }]);
    expect(accept({ type: 'system', subtype: 'status', status: null })).toEqual([]);
  });

  it('keeps what a command printed and why a step failed, but not what was read', () => {
    const translator = new Translator(options);
    const accept = (message: object) => [...translator.accept({ parent_tool_use_id: null, session_id: 's', ...message } as unknown as SDKMessage)];
    const outputOf = (name: string, content: unknown, is_error = false) => {
      accept({ type: 'assistant', message: { id: 'm', content: [{ type: 'tool_use', id: name, name, input: {} }] } });
      const [end] = accept({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: name, content, is_error }] } });
      return end?.type === 'tool' ? end.output : null;
    };
    expect(outputOf('Bash', [{ type: 'text', text: 'hush 3 passed' }])).toBe('[removed] 3 passed');
    expect(outputOf('Read', 'The whole file')).toBeUndefined();
    expect(outputOf('Edit', 'No such text', true)).toBe('No such text');
  });
});

describe('signs of life', () => {
  it('come at most once per second, and only for what says nothing else', () => {
    let now = 5000;
    const translator = new Translator({ request: { cwd: '/work', account: { id: 'a', provider: 'claude', auth: 'subscription', homeDir: '/home' } }, mergeQuota: window => window, redact: value => value, now: () => now });
    const accept = (message: object) => [...translator.accept({ parent_tool_use_id: null, session_id: 's', ...message } as unknown as SDKMessage)].map(({ type }) => type);
    const thinking = { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hm' } } };
    expect(accept(thinking)).toEqual(['activity']);
    expect(accept(thinking)).toEqual(['alive']);
    expect(accept(thinking)).toEqual([]);
    now += 999;
    expect(accept({ type: 'system', subtype: 'thinking_tokens' })).toEqual([]);
    now += 1;
    expect(accept({ type: 'tool_progress' })).toEqual(['alive']);
    now += 1000;
    expect(accept(text('m1', 'Hi'))).toEqual(['text']);
    expect(accept({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{' } } })).toEqual(['alive']);
    now += 1000;
    expect(accept(failed())).toEqual([]);
  });
});

describe('how full the conversation is', () => {
  const usage = (input: number, cached: number, written: number, output: number) => ({
    input_tokens: input, cache_read_input_tokens: cached, cache_creation_input_tokens: written, output_tokens: output,
  });
  const init = { type: 'system', subtype: 'init', model: 'claude-fable-5[1m]' };
  const request = (id: string, cached: number, output: number) => [
    { type: 'stream_event', event: { type: 'message_start', message: { id, model: 'claude-fable-5', usage: usage(3, cached, 200, 1) } } },
    { type: 'stream_event', event: { type: 'message_delta', delta: {}, usage: { output_tokens: output } } },
  ];
  const room = (contextWindow: number) => ({ contextWindow });
  const ok = (modelUsage: object) => failed({ is_error: false, result: 'Fine', usage: usage(6, 3000, 400, 90), modelUsage });
  const used = { 'claude-haiku-4-5-20251001': room(200_000), 'claude-fable-5[1m]': room(1_000_000) };

  it('is the last request with its answer, not the sum of the turn, in the room of the model that answered', () => {
    const { done } = translate([init, ...request('m1', 1000, 40), ...request('m2', 2000, 60), ok(used)]);
    expect(done.context).toEqual({ used: 2263, window: 1_000_000 });
  });

  it.each([
    ['another name for it', { 'eu.fable': { ...room(500), canonicalModel: 'claude-fable-5' } }, 500],
    ['only other models', { 'claude-haiku-4-5': room(200_000) }, null],
    ['two rooms under its name', { 'claude-fable-5-20260101': room(1), 'claude-fable-5-20260202': room(2) }, null],
    ['no number', { 'claude-fable-5': {} }, null],
    ['nothing', undefined, null],
  ])('names no room it cannot tell: %s', (_name, modelUsage, window) => {
    const { done } = translate([...request('m1', 1000, 40), ok(modelUsage as object)]);
    expect(done.context).toEqual({ used: 1243, window });
  });

  it('keeps the room of the model for a turn that is stopped, which has no result', () => {
    const windows = new Map<string, number>();
    const run = (messages: object[]) => {
      const translator = new Translator({ request: { cwd: '/work', account: { id: 'a', provider: 'claude', auth: 'subscription', homeDir: '/home' } }, mergeQuota: window => window, redact: text => text, windows });
      for (const message of messages) [...translator.accept({ parent_tool_use_id: null, session_id: 's', ...message } as unknown as SDKMessage)];
      return translator.done(true, '').context;
    };
    expect(run([init, ...request('m1', 1000, 40)])).toEqual({ used: 1243, window: null });
    run([init, ...request('m2', 1000, 40), ok(used)]);
    expect(run([init, ...request('m3', 5000, 7)])).toEqual({ used: 5210, window: 1_000_000 });
  });

  it('is what Claude Code says about it after the result, until the conversation goes on', () => {
    const windows = new Map<string, number>();
    const make = () => new Translator({ request: { cwd: '/work', account: { id: 'a', provider: 'claude', auth: 'subscription', homeDir: '/home' } }, mergeQuota: window => window, redact: value => value.replace('KEY', '[removed]'), windows, now: () => 7 });
    const feed = (translator: Translator, messages: object[]) => {
      for (const message of messages) [...translator.accept({ parent_tool_use_id: null, session_id: 's', ...message } as unknown as SDKMessage)];
    };
    const compacted = { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 90_000 } };
    const translator = make();
    feed(translator, [init, ...request('m1', 90_000, 40), compacted, ...request('m2', 1000, 40), ok(used)]);
    translator.measured({ used: 1200, window: 400_000, compactAt: 367_000, parts: [{ id: 'skills', kind: 'used', name: 'Skills', size: 1200, items: [{ name: 'KEY', size: 1200 }] }] });
    expect(translator.done(false, '')).toMatchObject({
      compactedAt: 7,
      context: { used: 1200, window: 400_000, compactAt: 367_000, parts: [{ id: 'skills', items: [{ name: '[removed]', size: 1200 }] }] },
    });

    feed(translator, [text('m3', 'One more thing', { message: { id: 'm3', content: [], usage: usage(0, 5000, 0, 1) } })]);
    expect(translator.done(false, '').context).toEqual({ used: 5001, window: 1_000_000 });

    // Stopped, so nobody could be asked: the room is still the one that Claude Code really uses.
    translator.measured({ used: 1200, window: 400_000, parts: [] });
    translator.done(false, '');
    const next = make();
    feed(next, [init, ...request('m4', 2000, 40)]);
    expect(next.done(true, '')).toMatchObject({ outcome: 'interrupted', context: { used: 2243, window: 400_000 } });
  });

  it('forgets what was summed up, and ignores subagents and messages without numbers', () => {
    const boundary = (post_tokens?: number) => ({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 90_000, post_tokens } });
    expect(translate([...request('m1', 1000, 40), boundary(500), failed()]).done.context?.used).toBe(500);
    // Not the same as saying nothing: the number from before the turn is gone too.
    expect(translate([boundary(), failed()]).done.context).toBeNull();
    const inside = request('m2', 90_000, 5).map(message => ({ ...message, parent_tool_use_id: 'x' }));
    const own = text('m3', 'No login', { message: { id: 'm3', content: [], usage: usage(0, 0, 0, 0) } });
    expect(translate([...request('m1', 1000, 40), ...inside, own, failed()]).done.context?.used).toBe(1243);
    expect(translate([failed()]).done).not.toHaveProperty('context');
  });
});

describe('quota', () => {
  it('reads fractions from notifications and percentages from reports', () => {
    expect(fromRateLimit({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.823, resetsAt: 1798600000 })).toEqual({ label: '5h', minutes: 300, usedPct: 82.3, resetsAt: 1798600000000, model: null });
    expect(readUsage({ rate_limits: { five_hour: { utilization: 1, resets_at: null } } })).toMatchObject({ windows: [{ usedPct: 1 }] });
  });

  it('says nothing instead of "unknown" when a notification has no number', () => {
    expect(fromRateLimit({ status: 'allowed', rateLimitType: 'five_hour' })).toBeNull();
    expect(fromRateLimit({ status: 'rejected', rateLimitType: 'overage' })).toBeNull();
  });

  it('keeps a known reset time while it lies ahead', () => {
    const known = new KnownQuota();
    const window = { label: '5h', minutes: 300, usedPct: 10, resetsAt: 1000, model: null };
    known.merge('a', window, 0);
    expect(known.merge('a', { ...window, usedPct: 20, resetsAt: null }, 500)).toMatchObject({ usedPct: 20, resetsAt: 1000 });
    expect(known.merge('b', { ...window, resetsAt: null }, 500).resetsAt).toBeNull();
    expect(known.merge('a', { ...window, resetsAt: null }, 1500).resetsAt).toBeNull();
  });

  it('includes windows of single models once, and survives odd values', () => {
    const reading = readUsage({
      rate_limits: {
        five_hour: { utilization: 'many', resets_at: 5 },
        seven_day_opus: { utilization: 40, resets_at: 'soon' },
        model_scoped: [{ display_name: 'Opus', utilization: 41, resets_at: null }, { display_name: 'New Model', utilization: 3, resets_at: null }, 7],
      },
    });
    expect(reading).toEqual({
      kind: 'windows',
      windows: [
        { label: '5h', minutes: 300, usedPct: null, resetsAt: null, model: null },
        { label: 'weekly-opus', minutes: 10080, usedPct: 40, resetsAt: null, model: 'opus' },
        { label: 'weekly-new-model', minutes: 10080, usedPct: 3, resetsAt: null, model: 'new-model' },
      ],
    });
    expect(readUsage({ rate_limits: null, rate_limits_available: false })).toEqual({ kind: 'windows', windows: [] });
    for (const odd of [null, 'x', {}, { rate_limits: [] }, { rate_limits: { five_hour: 12 } }]) expect(readUsage(odd)).toEqual({ kind: 'changed' });
  });

  it('keeps a window it does not know, but not as a limit of the whole account', () => {
    const windows = { seven_day_later: { utilization: 100, resets_at: null }, monthly: { utilization: 5, resets_at: null }, extra_usage: { utilization: 99 }, note: 'x' };
    const reading = readUsage({ rate_limits: { seven_day: { utilization: 7, resets_at: null }, ...windows } });
    expect(reading.kind === 'windows' && reading.windows.map(({ label, minutes, model }) => [label, minutes, model])).toEqual([
      ['weekly', 10080, null],
      ['weekly-later', 10080, 'later'],
      ['monthly', null, 'monthly'],
    ]);
    expect(fromRateLimit({ status: 'rejected', rateLimitType: 'seven_day_overage_included' })).toMatchObject({ label: 'weekly-overage-included', usedPct: 100, model: 'overage-included' });
  });

  it('gives a model with a version the spelling of its id', () => {
    const reading = readUsage({ rate_limits: { model_scoped: [{ display_name: 'Opus 4.5', utilization: 3, resets_at: null }] } });
    const [window] = reading.kind === 'windows' ? reading.windows : [];
    expect([windowCovers(window!, 'claude-opus-4-5-20251101'), windowCovers(window!, 'claude-sonnet-4-5')]).toEqual([true, false]);
  });

  it('accepts seconds and milliseconds', () => {
    expect([fromUnix(1798600000), fromUnix(1798600000000), fromUnix(undefined), fromUnix(Number.NaN)]).toEqual([1798600000000, 1798600000000, null, null]);
  });
});

describe('small things', () => {
  it('summarises a call in one short line', () => {
    expect(summarize('Bash', { command: 'a\nb' }, '/work')).toBe('a');
    expect(summarize('Edit', { file_path: 'src/a.ts' }, '/work')).toBe('src/a.ts');
    expect(summarize('Bash', { command: 'x'.repeat(500) }, '/work')).toHaveLength(200);
    expect(summarize('mcp__orc__get_board', undefined, '/work')).toBe('');
  });

  it('shows what an edit would change', () => {
    expect(approvalDetail('Edit', { file_path: 'a', old_string: 'x\ny', new_string: 'z' }, '/work')).toEqual({ kind: 'file_change', files: [{ path: 'a', diff: '-x\n-y\n+z' }] });
    expect(approvalDetail('Read', { file_path: 'a' }, '/work')).toEqual({ kind: 'tool', name: 'Read', input: { file_path: 'a' } });
  });

  it('names the shell of a command only when the text is all there is to it', () => {
    const plain = { command: 'pnpm test', description: 'Run the tests', timeout: 1000, run_in_background: true };
    expect(approvalDetail('Bash', plain, '/work')).toEqual({ kind: 'command', command: 'pnpm test', cwd: '/work', shell: 'bash', says: 'Run the tests' });
    expect(approvalDetail('PowerShell', { command: 'pnpm test' }, '/work')).toMatchObject({ shell: 'powershell' });
    for (const more of [{ dangerouslyDisableSandbox: true }, { dangerouslyDisableSandbox: false }, { allowed_domains: ['example.com'] }, { something_new: 1 }]) {
      expect(approvalDetail('Bash', { ...plain, ...more }, '/work')).toStrictEqual({ kind: 'command', command: 'pnpm test', cwd: '/work', says: 'Run the tests' });
    }
    expect(approvalDetail('Bash', plain, null)).toStrictEqual({ kind: 'command', command: 'pnpm test', cwd: null, says: 'Run the tests' });
  });

  it('compares versions by number', () => {
    expect(compareVersions('2.1.9', '2.1.326')).toBeLessThan(0);
    expect(compareVersions('2.1.326', '2.1.326')).toBe(0);
    expect(compareVersions('10.0.0', '9.9.9')).toBeGreaterThan(0);
    expect(compareVersions('dev', '1.0.0')).toBeNull();
  });
});
