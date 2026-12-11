// Storage: Postgres when DATABASE_URL is set (permanent, e.g. a free Neon database),
// otherwise JSON files in DATA_DIR (fine on your own computer).
const fs = require('fs');
const path = require('path');
const SAMPLE = path.join(__dirname, 'sample-decks.json');

function fileStore(dir) {
  const decksFile = path.join(dir, 'decks.json'), resDir = path.join(dir, 'results');
  const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const write = (f, v) => { const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v, null, 2)); fs.renameSync(t, f); };
  const rf = id => path.join(resDir, String(id).replace(/[^a-z0-9-]/gi, '') + '.json');
  return {
    kind: 'files in ' + dir,
    async init() { fs.mkdirSync(resDir, { recursive: true }); if (!fs.existsSync(decksFile)) fs.copyFileSync(SAMPLE, decksFile); },
    async loadDecks() { return read(decksFile, []); },
    async saveDecks(decks) { write(decksFile, decks); },
    async putResult(r) { write(rf(r.id), r); },
    async getResult(id) { return read(rf(id), null); },
    async delResult(id) { try { fs.unlinkSync(rf(id)); } catch {} },
    async listResults() { return fs.readdirSync(resDir).filter(f => f.endsWith('.json')).map(f => read(path.join(resDir, f), null)).filter(Boolean); }
  };
}

function pgStore(url) {
  // Accept whatever was pasted (a psql command, a .env line, quotes) and pull the URL out of it.
  const found = String(url).match(/postgres(?:ql)?:\/\/[^\s'"`]+/i);
  let host = '';
  try { if (!found) throw 0; url = found[0]; host = new URL(url).hostname; if (!host) throw 0; } catch {}
  if (host && /%E2%80%A6|…|\.\.\./i.test(url)) throw new Error('DATABASE_URL still has the "…" placeholder dots from an example. Paste your own connection string copied from Neon (Connect button).');
  if (!host) {
    const v = String(url).trim();
    throw new Error(`DATABASE_URL is not a valid connection string (it is ${v.length} characters and starts with "${v.slice(0, 6)}"). ` +
      'It must contain postgresql://… (in Neon: Connect, then copy the connection string).');
  }
  url = url.replace(/([?&]sslmode=)(prefer|require|verify-ca)\b/, '$1verify-full');
  console.log('Connecting to database host ' + host);
  const { Pool } = require('pg');
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
  const pool = new Pool({ connectionString: url, ssl: local || /sslmode=disable/.test(url) ? false : { rejectUnauthorized: false }, max: 5 });
  pool.on('error', e => console.error('Database connection error:', e.message));
  return {
    kind: 'Postgres database',
    async init() {
      await pool.query(`CREATE TABLE IF NOT EXISTS qd_decks (id text PRIMARY KEY, data jsonb NOT NULL, pos serial);
        CREATE TABLE IF NOT EXISTS qd_results (id text PRIMARY KEY, data jsonb NOT NULL, started_at timestamptz NOT NULL DEFAULT now());
        CREATE TABLE IF NOT EXISTS qd_meta (key text PRIMARY KEY, value text)`);
      const { rowCount } = await pool.query(`INSERT INTO qd_meta VALUES ('seeded','1') ON CONFLICT DO NOTHING`);
      if (rowCount) for (const d of JSON.parse(fs.readFileSync(SAMPLE, 'utf8'))) await pool.query('INSERT INTO qd_decks (id, data) VALUES ($1,$2) ON CONFLICT DO NOTHING', [d.id, d]);
    },
    async loadDecks() { return (await pool.query('SELECT data FROM qd_decks ORDER BY pos')).rows.map(r => r.data); },
    async saveDecks(decks) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query('DELETE FROM qd_decks WHERE NOT (id = ANY($1))', [decks.map(d => d.id)]);
        for (const d of decks) await c.query('INSERT INTO qd_decks (id, data) VALUES ($1,$2) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data', [d.id, d]);
        await c.query('COMMIT');
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    },
    async putResult(r) { await pool.query('INSERT INTO qd_results (id, data, started_at) VALUES ($1,$2,$3) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data', [r.id, r, r.startedAt]); },
    async getResult(id) { return (await pool.query('SELECT data FROM qd_results WHERE id = $1', [String(id)])).rows[0]?.data || null; },
    async delResult(id) { await pool.query('DELETE FROM qd_results WHERE id = $1', [String(id)]); },
    async listResults() { return (await pool.query('SELECT data FROM qd_results ORDER BY started_at DESC')).rows.map(r => r.data); }
  };
}

module.exports = (env, dataDir) => env.DATABASE_URL ? pgStore(env.DATABASE_URL) : fileStore(dataDir);
