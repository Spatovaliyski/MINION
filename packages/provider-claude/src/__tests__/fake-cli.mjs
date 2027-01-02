// Speaks the stream protocol of Claude Code as SDK 0.3.358 expects it. No account and no network.
// FAKE_MODE selects what happens, FAKE_LOG is a file that records what the CLI was given.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const mode = process.env.FAKE_MODE ?? 'ok';
const args = process.argv.slice(2);
const note = (kind, value) => process.env.FAKE_LOG && appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ kind, value })}\n`);
const has = name => mode.split('+').includes(name);

note('args', args);
note('env', process.env);
note('pid', process.pid);

const loginFile = join(process.env.CLAUDE_CONFIG_DIR, 'fake-login.json');
if (args[0] === 'auth') {
  await auth();
} else {
  session();
}

async function auth() {
  // Long enough for a second one to be seen beside it.
  if (has('slow')) await new Promise(resolve => setTimeout(resolve, 200));
  if (args[1] === 'login') {
    console.log('Open https://example.invalid/secret-code');
    if (has('hang')) setInterval(() => {}, 1000);
    else if (has('refuse')) process.exit(1);
    else writeFileSync(loginFile, JSON.stringify({ email: 'new@example.com', loginExpiresAt: '2027-01-20T00:00:00Z' }));
  } else if (args[1] === 'logout') {
    if (!has('stuck')) rmSync(loginFile, { force: true });
  } else {
    if (has('garbage')) {
      console.log('Something else entirely');
      process.exit(0);
    }
    const key = process.env.ANTHROPIC_API_KEY;
    const blip = join(process.env.CLAUDE_CONFIG_DIR, 'blip');
    const isBlip = has('blip') && !existsSync(blip);
    if (isBlip) writeFileSync(blip, '');
    const login = existsSync(loginFile) && !isBlip ? JSON.parse(readFileSync(loginFile, 'utf8')) : null;
    const status = {
      loggedIn: Boolean(key || login),
      authMethod: key ? 'api_key' : login ? 'claude.ai' : 'none',
      apiProvider: 'firstParty',
      loginExpiresAt: null,
      ...login,
    };
    console.log(JSON.stringify(status, null, 2));
    process.exitCode = status.loggedIn ? 0 : 1;
  }
}

function session() {
  const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
  const resumed = args.find(arg => arg.startsWith('--resume='))?.slice(9) ?? (args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null);
  const ids = () => ({ uuid: crypto.randomUUID(), session_id: resumed ?? '11111111-1111-4111-8111-111111111111', parent_tool_use_id: null });
  const result = extra =>
    send({
      type: 'result', subtype: 'success', is_error: false, result: 'All done', duration_ms: 1, duration_api_ms: 1, num_turns: 1,
      stop_reason: null, total_cost_usd: 0.5, usage: {}, modelUsage: {}, permission_denials: [], ...ids(), ...extra,
    });
  const assistant = (id, content, extra) => send({ type: 'assistant', message: { id, role: 'assistant', content }, ...ids(), ...extra });
  const stream = event => send({ type: 'stream_event', event, ...ids() });

  const waiting = new Map();
  const ask = request =>
    new Promise(resolve => {
      const id = crypto.randomUUID();
      waiting.set(id, resolve);
      send({ type: 'control_request', request_id: id, request });
    });

  if (has('ignore-eof')) setInterval(() => {}, 1000);
  if (has('grandchild')) note('grandchild', spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }).pid);

  let hooks = [];
  let prompts = 0;
  /** As with `--replay-user-messages`: once the agent has the message, it comes back. */
  const replay = message => send({ ...message, ...ids(), uuid: message.uuid, isReplay: true });
  const told = async message => {
    if (has('told-silent')) return;
    if (has('told-late')) {
      // It came after the last step, so the program answers first and begins with it then.
      result({ result: 'The first answer' });
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    replay(message);
    if (has('told-crash')) return void setTimeout(() => process.exit(7), 50);
    assistant('m2', [{ type: 'text', text: `Read: ${message.message.content[0].text}` }]);
    result({ result: 'The last answer', total_cost_usd: 0.7 });
  };
  const lines = createInterface({ input: process.stdin });
  lines.on('close', () => {
    if (has('late-result')) result({ is_error: true, result: 'Request was aborted' });
    if (!has('ignore-eof')) process.exit(Number(process.env.FAKE_EXIT ?? 0));
  });
  lines.on('line', async line => {
    const message = JSON.parse(line);
    if (message.type === 'control_response') {
      const { request_id, response } = message.response;
      waiting.get(request_id)?.(response);
    } else if (message.type === 'control_request') {
      const { subtype } = message.request;
      if (has('never-start')) return;
      note(subtype, message.request);
      let response = {};
      if (subtype === 'initialize') {
        hooks = (message.request.hooks?.PreToolUse ?? []).flatMap(entry => entry.hookCallbackIds);
        response = {
          commands: [], agents: [], output_style: 'default', available_output_styles: [], models: JSON.parse(process.env.FAKE_MODELS ?? '[]'),
          account: { email: 'asked@example.com', organization: 'Workshop', subscriptionType: 'max' },
          mcp_servers_applied: true, claude_code_version: '2.1.358',
        };
      } else if (subtype === 'get_usage') {
        if (has('usage-hang')) return;
        response = JSON.parse(process.env.FAKE_USAGE ?? '{}');
      } else if (subtype === 'get_context_usage') {
        if (has('context-hang')) return;
        if (has('context-unknown')) return send({ type: 'control_response', response: { subtype: 'error', request_id: message.request_id, error: 'Unsupported control request subtype: get_context_usage' } });
        response = JSON.parse(process.env.FAKE_CONTEXT ?? '{}');
      }
      send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } });
    } else if (message.type === 'user') {
      note('prompt', message);
      prompts += 1;
      if (prompts > 1) return told(message);
      await turn();
    }
  });

  async function turn() {
    if (has('lost')) {
      process.stderr.write('No conversation found with session ID: gone\n');
      process.exit(1);
    }
    send({ type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'claude-opus-4-8', permissionMode: 'default', cwd: process.cwd(), slash_commands: [], skills: [], plugins: [], ...ids() });
    if (has('hang')) return;
    if (has('told-silent')) return void setTimeout(() => result({}), 150);
    if (has('told')) return;
    if (has('signed-out')) {
      assistant('e1', [{ type: 'text', text: 'Not logged in · Please run /login' }], { error: 'authentication_failed' });
      return result({ is_error: true, result: 'Not logged in · Please run /login', total_cost_usd: 0 });
    }
    if (has('limit')) {
      send({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1798600000 }, ...ids() });
      if (has('opus')) send({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day_opus', resetsAt: 1798700000 }, ...ids() });
      assistant('e1', [{ type: 'text', text: 'You have hit your limit' }], { error: 'rate_limit' });
      return result({ is_error: true, result: 'You have hit your limit' });
    }
    if (has('wait-for-limit')) {
      return send({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 9e6, error_status: 429, error: 'rate_limit', usage_limit: { resets_at: 1798600000 }, ...ids() });
    }
    if (has('crash')) {
      assistant('m1', [{ type: 'text', text: 'Working on' }]);
      process.stderr.write(`Out of memory with key ${process.env.ANTHROPIC_API_KEY ?? 'none'}\n`);
      return void setTimeout(() => process.exit(7), 50);
    }
    if (has('spills-key')) {
      const key = process.env.ANTHROPIC_API_KEY;
      stream({ type: 'message_start', message: { id: 'm1' } });
      for (const text of ['The key is ', key.slice(0, 9), key.slice(9), ' and the class ends in s']) stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
      assistant('m1', [{ type: 'text', text: `The key is ${key} and the class ends in s` }]);
      return result({});
    }
    if (has('endless-line')) return void setInterval(() => process.stdout.write('x'.repeat(1024 * 1024)), 1);
    if (has('chatty')) setInterval(() => send({ type: 'system', subtype: 'status', status: null, ...ids() }), 100);
    if (has('streaming')) {
      stream({ type: 'message_start', message: { id: 'm1' } });
      stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } });
      stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } });
      assistant('m1', [{ type: 'text', text: 'Hello' }]);
      return result({});
    }
    if (has('thinking')) {
      stream({ type: 'message_start', message: { id: 'm0' } });
      for (let i = 0; i < 44; i += 1) {
        await new Promise(resolve => setTimeout(resolve, 50));
        stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hm' } });
      }
    }
    if (has('tool')) {
      const tool = JSON.parse(process.env.FAKE_TOOL);
      const id = 'tool-1';
      assistant('m1', [{ type: 'tool_use', id, name: tool.name, input: tool.input }]);
      let decision = 'none';
      for (const callback_id of tool.skipHook ? [] : hooks) {
        const answer = await ask({
          subtype: 'hook_callback', callback_id, tool_use_id: tool.hookId ?? id,
          input: { hook_event_name: 'PreToolUse', tool_name: tool.name, tool_input: tool.input, tool_use_id: tool.hookId ?? id, session_id: 's', transcript_path: '', cwd: tool.cwd ?? process.cwd() },
        });
        decision = answer.hookSpecificOutput?.permissionDecision ?? decision;
      }
      note('hook', decision);
      let allowed = decision !== 'deny';
      if (allowed && !tool.skipAsking) {
        const answer = await ask({ subtype: 'can_use_tool', tool_name: tool.name, input: tool.input, tool_use_id: id, ...tool.asking });
        note('answer', answer);
        allowed = answer.behavior === 'allow';
      }
      send({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: '', is_error: !allowed }] }, ...ids() });
      return result({});
    }
    assistant('m1', [{ type: 'text', text: 'All done' }]);
    result({});
  }
}
