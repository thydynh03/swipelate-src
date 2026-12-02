import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export function database(schema = "../schema.sql") {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL(schema, import.meta.url), "utf8"));
  const prepare = (sql, args = []) => {
    // SQLite's Node API treats numbered placeholders as named bindings.
    const numbers = [...new Set(sql.match(/\?\d+/g) ?? [])];
    const params = numbers.length ? [Object.fromEntries(numbers.map(name => [name, args[Number(name.slice(1)) - 1]]))] : args;
    const stmt = sqlite.prepare(sql);
    return {
      execute: async () => stmt.columns().length
        ? { results: stmt.all(...params) }
        : { results: [], meta: stmt.run(...params) },
      bind: (...values) => prepare(sql, values),
      first: async () => stmt.get(...params),
      all: async () => ({ results: stmt.all(...params) }),
      run: async () => ({ meta: stmt.run(...params) }),
    };
  };
  let tail = Promise.resolve();
  return { sqlite, DB: { prepare, batch: statements => {
    const result = tail.then(async () => {
    sqlite.exec("BEGIN");
    try {
      const results = [];
      for (const stmt of statements) results.push(await stmt.execute());
      sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
    });
    tail = result.catch(() => {});
    return result;
  } } };
}
