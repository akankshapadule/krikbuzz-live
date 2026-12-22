import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeDatabase, withTransaction, getPool } from '../config/database.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function runMigrations(): Promise<string[]> {
  const migrationsDir = path.resolve(__dirname, 'migrations');
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const pool = getPool();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(128) PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const appliedRows = await pool.query<{ version: string }>('SELECT version FROM schema_migrations');
  const applied = new Set(appliedRows.rows.map((r) => r.version));
  const newlyApplied: string[] = [];

  for (const file of files) {
    if (applied.has(file)) continue;
    const sqlPath = path.resolve(migrationsDir, file);
    if (!sqlPath.startsWith(migrationsDir + path.sep)) {
      throw new Error(`Unsafe migration path rejected: ${file}`);
    }
    const sql = fs.readFileSync(sqlPath, 'utf8');
    await withTransaction(async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
    });
    newlyApplied.push(file);
    console.log(`[migrate] Applied ${file}`);
  }

  return newlyApplied;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runMigrations()
    .then((applied) => {
      console.log(
        applied.length > 0
          ? `[migrate] Completed. Applied ${applied.length} migration(s).`
          : '[migrate] Database is already up to date.'
      );
    })
    .catch((err) => {
      console.error('[migrate] Failed:', err instanceof Error ? err.message : err);
      process.exitCode = 1;
    })
    .finally(() => closeDatabase());
}
