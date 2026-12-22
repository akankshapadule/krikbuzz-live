import { query } from '../config/database.ts';
import type { UserProfile, UserRole } from '../../../src/types/contract.ts';

export interface DbUserRow {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  role: UserRole;
  created_at: Date | string;
}

export function toPublicUser(row: Pick<DbUserRow, 'id' | 'name' | 'email' | 'role' | 'created_at'>): UserProfile {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

export const userRepository = {
  async findByEmail(email: string): Promise<DbUserRow | null> {
    const result = await query<DbUserRow>(
      `SELECT id, name, email, password_hash, role, created_at
       FROM users
       WHERE LOWER(email) = LOWER($1)
       LIMIT 1`,
      [email]
    );
    return result.rows[0] ?? null;
  },

  async findById(id: string): Promise<UserProfile | null> {
    const result = await query<Omit<DbUserRow, 'password_hash'>>(
      `SELECT id, name, email, role, created_at
       FROM users
       WHERE id = $1
       LIMIT 1`,
      [id]
    );
    return result.rows[0] ? toPublicUser(result.rows[0]) : null;
  },

  /** Public signup ALWAYS forces role = 'fan'. */
  async createFan(input: { name: string; email: string; passwordHash: string }): Promise<UserProfile> {
    const result = await query<Omit<DbUserRow, 'password_hash'>>(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ($1, LOWER($2), $3, 'fan')
       RETURNING id, name, email, role, created_at`,
      [input.name, input.email, input.passwordHash]
    );
    return toPublicUser(result.rows[0]);
  },
};
