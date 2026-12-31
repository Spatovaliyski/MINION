// Written by `pnpm pin-agents`. Only what matches a checksum here is ever unpacked or started.
import type { InstallableName } from '@orc/contracts';

export interface AgentDownload {
  url: string;
  integrity: string;
  bytes: number;
  unpackedBytes: number;
}
/** By system and processor. A computer that isn't listed gets the maker's own instructions instead. */
export type AgentPackages = Record<InstallableName, { version: string; systems: Record<string, AgentDownload> }>;

export const AGENT_PACKAGES: AgentPackages = {
  claude: {
    version: '2.1.358',
    systems: {
      'windows-x64': {
        url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-win32-x64/-/claude-code-win32-x64-2.1.358.tgz',
        integrity: 'sha512-b9yS5gEnQTGbNsu3FIhbqlgQ9g7Yplc9VCZWuOHR2Y4Wc996iZ/u8+3BE8W2IkPGn0+iqnaX/7gQ+NZbL3OHGA==',
        bytes: 168640030,
        unpackedBytes: 328541401,
      },
      'windows-arm64': {
        url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-win32-arm64/-/claude-code-win32-arm64-2.1.358.tgz',
        integrity: 'sha512-+49l2YkBogKLJ8BRJD4VqlEIyvonG7vhBbvnN4OM09Pjd8XiIo3/aPL+nqFIJG4TW9Y18brgp6+AH8H4NNX0IQ==',
        bytes: 169744285,
        unpackedBytes: 348887777,
      },
      'macos-arm64': {
        url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-darwin-arm64/-/claude-code-darwin-arm64-2.1.358.tgz',
        integrity: 'sha512-ygAGn2BPSlrr3kACiuPG5P3keIb4MEJaUFVWIdquH2Y+3cTrIwWKCowp1HqBfQi3UUS+q0YCMK0v3LqucM0Q2A==',
        bytes: 160566728,
        unpackedBytes: 339743889,
      },
      'macos-x64': {
        url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-darwin-x64/-/claude-code-darwin-x64-2.1.358.tgz',
        integrity: 'sha512-4+KFh39Rxp5rUTftGUZS4abMb0rtfyhvRVd/6NWoktIBsE+lmfMMVMmGipq1NKS+oUIRRyvpqfkBM54PYA9quw==',
        bytes: 159668837,
        unpackedBytes: 318248521,
      },
    },
  },
  codex: {
    version: '0.180.0',
    systems: {
      'windows-x64': {
        url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-win32-x64.tgz',
        integrity: 'sha512-d2lvL89PG2IqUOoF66EeGOUP9swhXcXDrjcEUqf0oEwa6jUWbGGpi6pnZWugr4UsqsHNcPgMlA5JnHINRH6g0Q==',
        bytes: 173135347,
        unpackedBytes: 515129975,
      },
      'windows-arm64': {
        url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-win32-arm64.tgz',
        integrity: 'sha512-Xgm/yL/aXoyP3AGMPKCGf7n0MK6svAjEr9KZCjodbGnhESTLEpxgw13Qotc4swycbqmRVLOTMvArq/jrVOFbcw==',
        bytes: 160998024,
        unpackedBytes: 443798639,
      },
      'macos-arm64': {
        url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-darwin-arm64.tgz',
        integrity: 'sha512-19IG8fNGmwNPqdkP9EusfDJKCP1iexr+WqpgUMSBD5fSstK25p4G+g4w43G1Mlu286PI+nFEDWyA1bjVSTxAJA==',
        bytes: 147801584,
        unpackedBytes: 388522030,
      },
      'macos-x64': {
        url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-darwin-x64.tgz',
        integrity: 'sha512-ActayWiZ1sOVQCZkZEMFzRB5eEYi8Baiesav+QLZSkwjH8ZTPMRVVM/9mRkHRXv0LYdsjYrEr8okKSPNiqmHCA==',
        bytes: 159255419,
        unpackedBytes: 412747222,
      },
    },
  },
  git: {
    version: '2.56.1',
    systems: {
      'windows-x64': {
        url: 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip',
        integrity: 'sha256-6anK2b55bASdK/cJqttyjYVhUBFnW44MZ1SL2mbzDSg=',
        bytes: 52686313,
        unpackedBytes: 128228921,
      },
      'windows-arm64': {
        url: 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-arm64.zip',
        integrity: 'sha256-hK4dizkTGmrTYwBKNoHMn6dJDOjrgrxPlW+gR6JwHK8=',
        bytes: 50605000,
        unpackedBytes: 123975150,
      },
    },
  },
};
