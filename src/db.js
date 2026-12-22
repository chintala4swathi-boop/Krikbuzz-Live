import fs from 'node:fs';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
     password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin')),
     created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS balls (
     match_id TEXT NOT NULL, seq INTEGER NOT NULL, game INTEGER NOT NULL, innings INTEGER NOT NULL,
     over_no INTEGER NOT NULL, data JSONB NOT NULL, PRIMARY KEY (match_id, seq))`,
  `CREATE INDEX IF NOT EXISTS balls_game ON balls (match_id, game, innings, over_no)`,
  `CREATE TABLE IF NOT EXISTS predictions (
     id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), match_id TEXT NOT NULL,
     game INTEGER NOT NULL, innings INTEGER NOT NULL, over_no INTEGER NOT NULL, bucket TEXT NOT NULL,
     points INTEGER, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     UNIQUE (user_id, match_id, game, innings, over_no))`,
  `CREATE TABLE IF NOT EXISTS chat (
     id SERIAL PRIMARY KEY, match_id TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
     name TEXT NOT NULL, text TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
  `CREATE TABLE IF NOT EXISTS summaries (
     match_id TEXT NOT NULL, game INTEGER NOT NULL, innings INTEGER NOT NULL, data JSONB NOT NULL,
     PRIMARY KEY (match_id, game, innings))`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, data JSONB NOT NULL)`,
];

/** Real Postgres when DATABASE_URL is set; embedded Postgres (PGlite) otherwise. */
export async function createDb({ databaseUrl, dataDir }) {
  let query, close;
  if (databaseUrl) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
    pool.on('error', (e) => console.error('pg pool error', e.message));
    query = async (sql, params) => (await pool.query(sql, params)).rows;
    close = () => pool.end();
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    if (dataDir) fs.mkdirSync(dataDir, { recursive: true });
    const lite = new PGlite(dataDir || undefined);
    query = async (sql, params) => (await lite.query(sql, params)).rows;
    close = () => lite.close();
  }
  for (const statement of SCHEMA) await query(statement);
  return { query, close };
}
