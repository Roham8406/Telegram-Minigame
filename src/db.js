import pg from "pg";

const { Pool } = pg;

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

export async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS games (
      slug TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS sessions (
      session_key TEXT PRIMARY KEY,
      chat_id BIGINT NOT NULL,
      message_id BIGINT,
      game_slug TEXT NOT NULL REFERENCES games(slug) ON DELETE CASCADE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS updates (
      serial BIGSERIAL PRIMARY KEY,
      session_key TEXT NOT NULL REFERENCES sessions(session_key) ON DELETE CASCADE,
      sender_id BIGINT NOT NULL,
      sender_name TEXT NOT NULL,
      payload JSONB NOT NULL,
      descr TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_updates_session_serial
      ON updates (session_key, serial);

    CREATE TABLE IF NOT EXISTS scores (
      session_key TEXT NOT NULL REFERENCES sessions(session_key) ON DELETE CASCADE,
      user_id BIGINT NOT NULL,
      user_name TEXT NOT NULL,
      score NUMERIC NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (session_key, user_id)
    );

    CREATE TABLE IF NOT EXISTS chat_settings (
      chat_id BIGINT PRIMARY KEY,
      pb_mode TEXT NOT NULL DEFAULT 'always',
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS games (
      slug TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      is_template BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );

    ALTER TABLE games
      ADD COLUMN IF NOT EXISTS is_template BOOLEAN NOT NULL DEFAULT FALSE;

  `);
}