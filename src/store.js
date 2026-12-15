import fs from "node:fs";
import crypto from "node:crypto";

/*
 * The database. Two engines, the same SQL:
 *   - DATABASE_URL set   -> real PostgreSQL (your local Postgres, or Neon / Supabase on Vercel), through `pg`
 *   - DATABASE_URL empty -> PGlite: PostgreSQL compiled to WebAssembly, inside Node, saved in data/pglite
 *                           (nothing to install: handy for a quick try and for the tests)
 *
 * The tables:
 *   users      one row per person who has signed in
 *   games      one Chris Mom game (status: open = joining, drawn = secret season, revealed)
 *   members    who plays in which game, with their wishlist
 *   pairs      the draw: mom gives to child (one row per mom)
 *   messages   anonymous chat: kind to_child (mom -> child) or to_mom (child -> mom)
 *   guesses    each child's guess of their mom
 *   tasks      tasks a mom gives her child; the organiser marks them done
 *   settings   app settings kept in the database (the cookie-signing secret)
 */
export const SCHEMA = `
create table if not exists users (
  email         text primary key,
  name          text not null,
  picture       text not null default '',
  password_hash text not null default '',
  has_google    boolean not null default false
);
alter table users add column if not exists password_hash text not null default '';
alter table users add column if not exists has_google boolean not null default false;
create table if not exists games (
  id            text primary key,
  name          text not null,
  code          text not null unique,
  owner         text not null references users(email),
  budget        text not null default '',
  exchange_date text,
  status        text not null default 'open' check (status in ('open', 'drawn', 'revealed')),
  created_at    timestamptz not null default now(),
  drawn_at      timestamptz,
  revealed_at   timestamptz
);
create table if not exists members (
  game_id   text not null references games(id) on delete cascade,
  email     text not null references users(email),
  wishlist  text not null default '',
  joined_at timestamptz not null default now(),
  primary key (game_id, email)
);
create table if not exists pairs (
  game_id text not null references games(id) on delete cascade,
  mom     text not null,
  child   text not null,
  primary key (game_id, mom),
  unique (game_id, child)
);
create table if not exists messages (
  n          bigint generated always as identity primary key,
  id         text not null unique,
  game_id    text not null references games(id) on delete cascade,
  sender     text not null,
  recipient  text not null,
  kind       text not null check (kind in ('to_child', 'to_mom')),
  body       text not null,
  created_at timestamptz not null default now()
);
create index if not exists messages_game on messages (game_id);
create table if not exists guesses (
  game_id text not null references games(id) on delete cascade,
  child   text not null,
  guess   text not null,
  primary key (game_id, child)
);
create table if not exists tasks (
  n          bigint generated always as identity primary key,
  id         text not null unique,
  game_id    text not null references games(id) on delete cascade,
  giver      text not null,
  child      text not null,
  body       text not null,
  status     text not null default 'pending' check (status in ('pending', 'done')),
  created_at timestamptz not null default now(),
  done_at    timestamptz
);
create index if not exists tasks_game on tasks (game_id);
create table if not exists settings (
  key   text primary key,
  value text not null
);
`;

/**
 * Opens the database and creates the tables if they are missing.
 * @param {{ databaseUrl?: string, pgliteDir?: string }} opts  pgliteDir: a folder to keep PGlite in (none = in memory)
 * @returns {Promise<{ engine: string, query: (sql: string, params?: any[]) => Promise<any[]>, tx: <T>(fn: (q: (sql: string, params?: any[]) => Promise<any[]>) => Promise<T>) => Promise<T>, setting: (key: string, make: () => string) => Promise<string>, close: () => Promise<void> }>}
 */
export async function openStore({ databaseUrl, pgliteDir } = {}) {
  const store = databaseUrl ? await openPostgres(databaseUrl) : await openPglite(pgliteDir);
  await store.exec(SCHEMA);

  /** A setting kept in the database; made once with `make` the first time it is asked for. */
  store.setting = async (key, make) => {
    await store.query("insert into settings (key, value) values ($1, $2) on conflict (key) do nothing", [key, make()]);
    return (await store.query("select value from settings where key = $1", [key]))[0].value;
  };
  return store;
}

async function openPostgres(url) {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: url, max: Number(process.env.PG_POOL_MAX) || 5 });
  const query = async (sql, params) => (await pool.query(sql, params)).rows;
  return {
    engine: "postgres",
    query,
    exec: (sql) => pool.query(sql),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const result = await fn(async (sql, params) => (await client.query(sql, params)).rows);
        await client.query("commit");
        return result;
      } catch (err) {
        await client.query("rollback").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

async function openPglite(dir) {
  const { PGlite } = await import("@electric-sql/pglite");
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const db = new PGlite(dir);
  await db.waitReady;
  return {
    engine: dir ? `pglite (${dir})` : "pglite (in memory)",
    query: async (sql, params) => (await db.query(sql, params)).rows,
    exec: (sql) => db.exec(sql),
    tx: (fn) => db.transaction((t) => fn(async (sql, params) => (await t.query(sql, params)).rows)),
    close: () => db.close(),
  };
}

export const randomSecret = () => crypto.randomBytes(32).toString("hex");
