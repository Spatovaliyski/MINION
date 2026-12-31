import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { stripVTControlCharacters } from 'node:util';

export const TAIL_LINES = 200;
/** A line without end, such as minified code, keeps only this much of its end. */
const LINE_CHARS = 2_000;
export const DEFAULT_MAX_LOG_BYTES = 20 * 1024 * 1024;

/** What a terminal would still show of the line. */
const shown = (line: string) => {
  const text = stripVTControlCharacters(line.replace(/\r+$/, ''));
  const last = text.slice(text.lastIndexOf('\r') + 1);
  if (last.length <= LINE_CHARS) return last;
  return `…${last.slice(-LINE_CHARS).replace(/^[\uDC00-\uDFFF]/, '')}`;
};

/**
 * Writes everything to the log as it arrives, up to a size limit, and remembers the last lines.
 * Each stream is decoded on its own, so that a character split between two chunks stays whole even
 * when the other stream writes in between.
 */
export const createOutput = (logPath: string, maxBytes: number) => {
  mkdirSync(path.dirname(logPath), { recursive: true });
  const file = openSync(logPath, 'w');
  const lines: string[] = [];
  let written = 0;
  let leftOut = 0;
  let logError: string | null = null;
  let closed = false;

  const write = (data: Buffer) => {
    if (logError !== null) return;
    try {
      writeSync(file, data);
    } catch (error) {
      // A full disk must not end the daemon, and the gate's result still counts.
      logError = error instanceof Error ? error.message : String(error);
    }
  };
  const log = (text: string) => {
    const data = Buffer.from(text);
    let room = Math.min(data.length, maxBytes - written);
    // Never cuts inside a character.
    while (room > 0 && room < data.length && (data[room]! & 0xc0) === 0x80) room--;
    if (leftOut > 0) room = 0;
    if (room > 0) write(data.subarray(0, room));
    written += room;
    leftOut += data.length - room;
  };
  const push = (line: string) => {
    lines.push(shown(line));
    if (lines.length > TAIL_LINES * 2) lines.splice(0, lines.length - TAIL_LINES);
  };

  const stream = () => {
    const decoder = new StringDecoder('utf8');
    let pending = '';
    const take = (text: string) => {
      if (text === '') return;
      log(text);
      const parts = (pending + text).split('\n');
      pending = parts.pop()!;
      for (const part of parts.slice(-TAIL_LINES)) push(part);
      // One more than is shown, so that a cut line is still marked as cut.
      if (pending.length > LINE_CHARS * 4) pending = pending.slice(-(LINE_CHARS + 1));
    };
    return {
      add: (chunk: Uint8Array) => {
        if (!closed) take(decoder.write(Buffer.from(chunk)));
      },
      end: () => {
        take(decoder.end());
        if (pending !== '') push(pending);
        pending = '';
      },
    };
  };

  const stdout = stream();
  const stderr = stream();
  const tail = () => lines.slice(-TAIL_LINES).join('\n');

  return {
    stdout: stdout.add,
    stderr: stderr.add,
    /** A remark of the gate runner itself, in the log and the tail. */
    note: (text: string) => {
      push(`[${text}]`);
      log(`[${text}]\n`);
    },
    /** Ends the log and returns the tail. `note` says why the gate ended, when the output can't. */
    finish: (note: string | null): string => {
      stdout.end();
      stderr.end();
      closed = true;
      if (note !== null) {
        push(`[${note}]`);
        log(`\n[${note}]\n`);
      }
      // The end of the output is what explains a failure, so it is kept past the limit.
      if (leftOut > 0) write(Buffer.from(`\n[Log limit reached, ${leftOut} bytes left out. The last lines were:]\n${tail()}\n`));
      const result = logError === null ? tail() : `${tail()}\n[The log is incomplete: ${logError}]`;
      try {
        closeSync(file);
      } catch {
        // Nothing left to save.
      }
      return result;
    },
  };
};
