/**
 * Finds the first thing that is wrong with a JSON text. JSON.parse quotes the file in its messages
 * and often gives no position. It also accepts a key that appears twice, keeping the last, so that
 * a second "gates": [] would switch all gates off without a word.
 */
export const findJsonProblem = (text: string): string | null => {
  const token = /\s*(?:([{}[\]:,])|("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")|(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null))/y;
  let at = 0;
  let start = 0;

  const fail = (what: string, index: number): never => {
    const before = text.slice(0, index).split('\n');
    throw new SyntaxError(`${what} at line ${before.length}, column ${before.at(-1)!.length + 1}`);
  };
  const broken = () => fail('Not valid JSON (comments and trailing commas are not allowed)', Math.min(start, text.length));
  const next = (): string => {
    token.lastIndex = at;
    const match = token.exec(text);
    if (!match) {
      start = at + /^\s*/.exec(text.slice(at))![0].length;
      return broken();
    }
    at = token.lastIndex;
    const found = (match[1] ?? match[2] ?? match[3])!;
    start = at - found.length;
    return found;
  };

  const value = (first: string, depth: number): void => {
    if (depth > 64) fail('Nested too deeply', start);
    if (first === '{') {
      const keys = new Set<string>();
      let item = next();
      while (item !== '}') {
        if (!item.startsWith('"')) broken();
        const key = JSON.parse(item) as string;
        if (keys.has(key)) fail(`The key ${JSON.stringify(key)} appears twice`, start);
        keys.add(key);
        if (next() !== ':') broken();
        value(next(), depth + 1);
        item = next();
        if (item === '}') break;
        if (item !== ',') broken();
        item = next();
        if (item === '}') broken();
      }
    } else if (first === '[') {
      let item = next();
      while (item !== ']') {
        value(item, depth + 1);
        item = next();
        if (item === ']') break;
        if (item !== ',') broken();
        item = next();
        if (item === ']') broken();
      }
    } else if (first.length === 1 && '}]:,'.includes(first)) {
      broken();
    }
  };

  try {
    value(next(), 0);
    start = at + /^\s*/.exec(text.slice(at))![0].length;
    if (start < text.length) broken();
    return null;
  } catch (error) {
    if (error instanceof SyntaxError) return error.message;
    throw error;
  }
};
