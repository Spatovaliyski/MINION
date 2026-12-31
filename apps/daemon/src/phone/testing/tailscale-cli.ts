/**
 * Stands in for the `tailscale` command: node tailscale-cli.ts <state file> <arguments>.
 * It knows only what the app uses, answers like the documented command, and fails for anything
 * else, so that a wrong flag shows up in a test. Text and exit codes follow Tailscale's source.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import type { FakeState } from './fake-tailscale.ts';
import { writeState } from './state-file.ts';

const [file = '', ...args] = process.argv.slice(2);
const state = JSON.parse(readFileSync(file, 'utf8')) as FakeState;
appendFileSync(`${file}.calls`, `${args.join(' ')}\n`);

const say = (value: unknown): void => console.log(JSON.stringify(value, null, 2));
const fail = (text: string): never => {
  console.error(text);
  process.exit(1);
};

if (state.hangs) await new Promise(done => setTimeout(done, 60_000));
if (!state.isRunning) fail('failed to connect to local Tailscale service; is Tailscale running?');

const command = args.filter(arg => !arg.startsWith('--')).join(' ');
const flags = new Map(args.filter(arg => arg.startsWith('--')).map(arg => arg.split('=') as [string, string | undefined]));
const port = flags.get('--https');
const mount = flags.get('--set-path');
const address = `${state.host}:${port}`;

if (command === 'status' && flags.has('--json')) {
  const isIn = state.backend === 'Running';
  say({
    Version: '1.92.3-t0123abc-g0123abc',
    BackendState: state.backend,
    AuthURL: state.backend === 'NeedsLogin' ? 'https://login.tailscale.com/a/0123abc' : '',
    TailscaleIPs: isIn ? ['127.0.0.1', '::1'] : null,
    Self: { ID: 'n1CNTRL', HostName: 'PC', DNSName: isIn ? `${state.host}.` : '', OS: 'windows', TailscaleIPs: isIn ? ['127.0.0.1', '::1'] : null },
    MagicDNSSuffix: 'example.ts.net',
    CertDomains: isIn && state.hasHttps ? [state.host] : null,
    Peer: null,
  });
} else if (command === 'serve status' && flags.has('--json')) {
  say(state.config);
} else if (args[0] === 'serve' && port && [...flags.keys()].every(flag => ['--bg', '--yes', '--https', '--set-path'].includes(flag))) {
  const { config } = state;
  const handlers = { ...config.Web?.[address]?.Handlers };
  const target = args.at(-1);
  if (state.refusal) fail(state.refusal);
  if (state.consentPage) {
    console.log(`Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         ${state.consentPage}\n`);
    await new Promise(done => setTimeout(done, 60_000));
  }
  if (target === 'off') {
    const gone = mount ? [mount] : Object.keys(handlers);
    if (!gone.some(path => handlers[path])) fail('error: failed to remove web serve: error: handler does not exist');
    for (const path of gone) delete handlers[path];
  } else {
    if (!flags.has('--bg')) fail('This stand-in only knows --bg');
    if (config.TCP?.[port] && !config.TCP[port].HTTPS) fail(`error: port ${port} is already serving TCP`);
    // Exactly like the real one: whatever was there is replaced without a word.
    handlers[mount ?? '/'] = { Proxy: target! };
    // `serve` makes a port private again that `funnel` had opened.
    delete config.AllowFunnel?.[address];
  }
  const { [address]: _, ...otherHosts } = config.Web ?? {};
  if (Object.keys(handlers).length > 0) {
    config.TCP = { ...config.TCP, [port]: { HTTPS: true } };
    config.Web = { ...otherHosts, [address]: { Handlers: handlers } };
  } else {
    delete config.TCP?.[port];
    config.Web = otherHosts;
  }
  writeState(file, state);
  if (target !== 'off') console.log(`Available within your tailnet:\n\nhttps://${state.host}/\n|-- proxy ${target}\n\nServe started and running in the background.`);
} else {
  fail(`The stand-in does not know: tailscale ${args.join(' ')}`);
}
