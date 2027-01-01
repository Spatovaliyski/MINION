import type { Database, Statement } from 'better-sqlite3';

type Params = Record<string, unknown>;

/** A connection with its prepared statements. SQL text must come from a fixed set, never contain values. */
export interface Sql {
  readonly db: Database;
  all<R>(text: string, params?: Params): R[];
  get<R>(text: string, params?: Params): R | undefined;
  /** One row after the other, for a table that is too large for the memory. `visit` may only read. */
  each<R>(text: string, params: Params, visit: (row: R) => void): void;
  /** First column of the first row. */
  value<V>(text: string, params?: Params): V | undefined;
  /** Returns the number of changed rows. */
  run(text: string, params?: Params): number;
  /** Several reads that must see the same moment. */
  consistent<T>(read: () => T): T;
}

export const createSql = (db: Database): Sql => {
  const statements = new Map<string, Statement<[Params]>>();
  const prepare = (text: string): Statement<[Params]> => {
    let statement = statements.get(text);
    if (!statement) {
      statement = db.prepare<[Params]>(text);
      statements.set(text, statement);
    }
    return statement;
  };
  // SQLite only folds ASCII, so a search for "über" would miss "Über".
  db.function('fold', { deterministic: true }, value => String(value).normalize('NFC').toLowerCase());

  return {
    db,
    all: <R>(text: string, params: Params = {}) => prepare(text).all(params) as R[],
    get: <R>(text: string, params: Params = {}) => prepare(text).get(params) as R | undefined,
    // A statement of its own: the kept ones can't run twice at the same time.
    each: <R>(text: string, params: Params, visit: (row: R) => void) => {
      for (const row of db.prepare<[Params]>(text).iterate(params)) visit(row as R);
    },
    value: <V>(text: string, params: Params = {}) => {
      const row = prepare(text).get(params) as Record<string, V> | undefined;
      return row === undefined ? undefined : Object.values(row)[0];
    },
    run: (text, params = {}) => prepare(text).run(params).changes,
    consistent: read => (db.inTransaction ? read() : db.transaction(read)()),
  };
};

/** Joins the conditions that apply. */
export const where = (...conditions: (string | false | undefined | null)[]): string => {
  const used = conditions.filter(Boolean);
  return used.length > 0 ? `WHERE ${used.join(' AND ')}` : '';
};

/** For `x IN (SELECT value FROM json_each(@ids))`: one statement whatever the number of ids. */
export const jsonList = (values: Iterable<unknown>): string => JSON.stringify([...values]);

/**
 * Connects the fields of a record to the columns of its table, for reading, inserting and
 * patching. Booleans are stored as 0 and 1, objects and lists as JSON.
 */
export interface Table<R> {
  readonly name: string;
  /** Columns named as their fields. */
  select(alias: string): string;
  /** Changes the row in place into the record. */
  decode(row: unknown): R;
  insert(sql: Sql, values: Partial<R>): void;
  /** Returns false when there is no such row. Fields that are undefined stay as they are. */
  update(sql: Sql, id: string, patch: Partial<R>, extra?: Partial<R>): boolean;
}

const encode = (value: unknown): unknown => {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value !== null && typeof value === 'object') return JSON.stringify(value);
  return value;
};

export const defineTable = <R>(
  name: string,
  fields: readonly (keyof R & string)[],
  kinds: { json?: readonly (keyof R & string)[]; bool?: readonly (keyof R & string)[]; rename?: Partial<Record<keyof R & string, string>> } = {},
): Table<R> => {
  const { json = [], bool = [], rename = {} } = kinds;
  const names: Partial<Record<string, string>> = rename;
  const column = (field: string): string => names[field] ?? field.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
  /** Goes by the known fields: a key the table doesn't have never becomes part of an SQL text. */
  const given = (values: Partial<R>): (keyof R & string)[] => fields.filter(field => values[field] !== undefined);
  const params = (values: Partial<R>): Params => Object.fromEntries(given(values).map(field => [field, encode(values[field])]));

  return {
    name,
    select: alias => fields.map(field => `${alias}.${column(field)} AS "${field}"`).join(', '),
    decode: row => {
      const record = row as Record<string, unknown>;
      for (const field of json) if (typeof record[field] === 'string') record[field] = JSON.parse(record[field]);
      for (const field of bool) if (record[field] !== null) record[field] = record[field] === 1;
      return record as R;
    },
    insert: (sql, values) => {
      const used = given(values);
      sql.run(`INSERT INTO ${name} (${used.map(column).join(', ')}) VALUES (${used.map(field => `@${field}`).join(', ')})`, params(values));
    },
    update: (sql, id, patch, extra = {}) => {
      const values = { ...patch, ...extra };
      const used = given(values);
      if (used.length === 0) return sql.value(`SELECT 1 FROM ${name} WHERE id = @id`, { id }) !== undefined;
      return sql.run(`UPDATE ${name} SET ${used.map(field => `${column(field)} = @${field}`).join(', ')} WHERE id = @id`, { ...params(values), id }) > 0;
    },
  };
};
