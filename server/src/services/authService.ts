import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.ts';
import { toPublicUser, userRepository } from '../repositories/userRepository.ts';
import type { AuthResponse, UserProfile } from '../../../src/types/contract.ts';
import { ConflictError, UnauthorizedError, isPgUniqueViolation } from '../utils/errors.ts';

function signToken(user: UserProfile): string {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    },
    env.jwtSecret,
    {
      algorithm: 'HS256',
      expiresIn: env.jwtExpiresIn as jwt.SignOptions['expiresIn'],
    }
  );
}

export const authService = {
  async signup(input: { name: string; email: string; password: string }): Promise<AuthResponse> {
    const normalizedEmail = input.email.trim().toLowerCase();
    const trimmedName = input.name.trim();

    const existing = await userRepository.findByEmail(normalizedEmail);
    if (existing) {
      throw new ConflictError('An account with this email already exists.');
    }

    const passwordHash = await bcrypt.hash(input.password, env.bcryptRounds);
    let user: UserProfile;
    try {
      user = await userRepository.createFan({
        name: trimmedName,
        email: normalizedEmail,
        passwordHash,
      });
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ConflictError('An account with this email already exists.');
      }
      throw err;
    }

    const token = signToken(user);
    return { token, user };
  },

  async login(input: { email: string; password: string }): Promise<AuthResponse> {
    const normalizedEmail = input.email.trim().toLowerCase();
    const record = await userRepository.findByEmail(normalizedEmail);
    if (!record) {
      // Constant generic message avoids disclosing whether the email exists
      throw new UnauthorizedError('Invalid email or password.');
    }

    const matches = await bcrypt.compare(input.password, record.password_hash);
    if (!matches) {
      throw new UnauthorizedError('Invalid email or password.');
    }

    const user = toPublicUser(record);
    const token = signToken(user);
    return { token, user };
  },
};
