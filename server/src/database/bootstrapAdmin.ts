import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { closeDatabase, query } from '../config/database.ts';
import { env } from '../config/env.ts';

const __filename = fileURLToPath(import.meta.url);

/**
 * Controlled admin bootstrap script.
 * Requires ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME, and matching ADMIN_BOOTSTRAP_SECRET.
 * Never hardcodes credentials and refuses to run without explicit env configuration.
 */
async function bootstrapAdmin(): Promise<void> {
  const secret = process.env.ADMIN_BOOTSTRAP_SECRET ?? '';
  const providedSecret = process.env.ADMIN_SETUP_TOKEN ?? '';
  const email = (process.env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD ?? '';
  const name = (process.env.ADMIN_NAME ?? 'Krikbuzz Admin').trim();

  if (!secret || secret.length < 16) {
    throw new Error('ADMIN_BOOTSTRAP_SECRET must be set (min 16 characters).');
  }
  const secretBuf = Buffer.from(secret);
  const providedBuf = Buffer.from(providedSecret);
  if (secretBuf.length !== providedBuf.length || !crypto.timingSafeEqual(secretBuf, providedBuf)) {
    throw new Error('ADMIN_SETUP_TOKEN must match ADMIN_BOOTSTRAP_SECRET.');
  }
  if (!email.includes('@')) {
    throw new Error('A valid ADMIN_EMAIL is required.');
  }
  if (password.length < 10) {
    throw new Error('ADMIN_PASSWORD must be at least 10 characters.');
  }

  const existingAdmin = await query<{ id: string }>(
    `SELECT id FROM users WHERE role = 'admin' LIMIT 1`
  );
  if (existingAdmin.rows.length > 0) {
    throw new Error('An admin account already exists. Refusing to create duplicate bootstrap admin.');
  }

  const passwordHash = await bcrypt.hash(password, env.bcryptRounds);
  await query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ($1, $2, $3, 'admin')`,
    [name, email, passwordHash]
  );
  console.log(`[admin:bootstrap] Initial admin account created for ${email}.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  bootstrapAdmin()
    .catch((err) => {
      console.error('[admin:bootstrap] Failed:', err instanceof Error ? err.message : err);
      process.exitCode = 1;
    })
    .finally(() => closeDatabase());
}
