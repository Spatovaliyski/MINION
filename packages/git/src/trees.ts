import { OrcError } from '@orc/contracts';

/** Windows opens a device for these, whatever follows a dot or spaces. */
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[\d¹²³]|lpt[\d¹²³])\s*(?:[.:]|$)/i;
const CONTROL = /[\u0000-\u001f\u007f]/;
const LINK_MODES = new Set(['120000', '160000']);
const MODES = new Set(['40000', '100644', '100755', '100664', ...LINK_MODES]);

/** The same for two names that Windows or a Mac takes for one. */
const folded = (name: string): string => name.replace(/\p{Default_Ignorable_Code_Point}/gu, '').normalize('NFKC').toLowerCase();

/**
 * Why a name in a commit could lead somewhere else than it says, on Windows or a Mac. Null when it can't.
 * `git index-pack --strict` refuses the spellings of `.git` already; these it lets through.
 */
export const nameProblem = (name: string): string | null => {
  if (name === '' || name === '.' || name === '..' || name.includes('/')) return 'is not a name';
  if (name.includes('\\')) return 'has a backslash, which separates folders on Windows';
  if (name.includes(':')) return 'has a colon, which names a drive or a hidden part of a file on Windows';
  if (CONTROL.test(name)) return 'has a control character';
  if (/[. ]$/.test(name)) return 'ends in a dot or space, which Windows leaves out';
  if (DEVICE.test(name)) return 'is a device on Windows';
  return null;
};

const refuse = (tree: string, name: string, why: string): never => {
  // Shown to people, and the name comes from the other side.
  const shown = name.replace(/[\p{C}\u2028\u2029]/gu, '?').slice(0, 200);
  throw new OrcError('rule_broken', `These commits hold a file or folder whose name ${why}: ${shown}`, { reason: 'paths', tree });
};

/** Checks one tree as Git stores it: "<mode> <name>", a zero byte and the id, again and again. */
export const checkTree = (tree: string, data: Buffer, idBytes: number): void => {
  const seen = new Map<string, { isLink: boolean }>();
  for (let at = 0; at < data.length; ) {
    const space = data.indexOf(0x20, at);
    const end = data.indexOf(0, space);
    if (space < 0 || end < 0 || end + 1 + idBytes > data.length) throw new OrcError('rule_broken', `This folder in the commits can't be read: ${tree}`, { reason: 'damaged' });
    const mode = data.toString('latin1', at, space);
    const name = data.toString('utf8', space + 1, end);
    at = end + 1 + idBytes;
    if (!MODES.has(mode)) refuse(tree, name, `has an unknown kind (${mode.slice(0, 10)})`);
    const problem = nameProblem(name);
    if (problem !== null) refuse(tree, name, problem);
    // One of them a link: what belongs into the folder could be written to where the link leads.
    const isLink = LINK_MODES.has(mode);
    const other = seen.get(folded(name));
    if (other !== undefined && (isLink || other.isLink)) refuse(tree, name, 'is the same as that of a link beside it, on Windows or a Mac');
    seen.set(folded(name), { isLink: isLink || other?.isLink === true });
  }
};

/** Reads the output of `git cat-file --batch` for trees, in pieces of any size, and checks each. `missing()` says how many of `count` did not come. */
export const treeChecker = (count: number, idBytes: number) => {
  let left = count;
  let header = '';
  let body: { id: string; pieces: Buffer[]; left: number } | null = null;
  return {
    push: (chunk: Uint8Array) => {
      const data = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      let at = 0;
      while (at < data.length) {
        if (body) {
          const piece = data.subarray(at, at + body.left);
          at += piece.length;
          body.left -= piece.length;
          body.pieces.push(piece);
          if (body.left > 0) continue;
          // Without the line break that follows each object.
          const all = Buffer.concat(body.pieces);
          checkTree(body.id, all.subarray(0, all.length - 1), idBytes);
          left -= 1;
          body = null;
          continue;
        }
        const end = data.indexOf(10, at);
        header += data.toString('latin1', at, end < 0 ? data.length : end);
        if (end < 0) break;
        at = end + 1;
        const [, id, size] = /^([0-9a-f]+) tree (\d+)$/.exec(header) ?? [];
        if (id === undefined) throw new OrcError('rule_broken', "The folders of these commits can't be read", { reason: 'damaged' });
        body = { id, pieces: [], left: Number(size) + 1 };
        header = '';
      }
    },
    missing: () => left,
  };
};
