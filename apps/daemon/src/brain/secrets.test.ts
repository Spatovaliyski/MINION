import { expect, it } from 'vitest';
import { looksSecret } from './secrets.ts';

it.each([
  '.env', 'apps/web/.env.local', '.ENV.md', 'prod.env', 'config/credentials.json', 'secrets.md', 'db-secrets.yaml', 'service-account.prod.json',
  'certs/server.pem', 'server.KEY', 'id_ed25519.pub', '.ssh/README.md', 'home/.aws/notes.md', '.npmrc', 'infra/live.tfvars',
])('treats %s as a secret', path => expect(looksSecret(path)).toBe(true));

it.each(['src/env.ts', 'src/secrets.ts', 'docs/password-reset.md', 'src/keys/index.ts', 'environment.md', 'src/keyboard.ts', 'package.json', 'SKILL.md', 'monkey.md'])(
  'indexes %s',
  path => expect(looksSecret(path)).toBe(false),
);
