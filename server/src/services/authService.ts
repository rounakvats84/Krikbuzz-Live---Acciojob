import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { z } from 'zod';
import { db } from '../config/db.js';
import { env } from '../config/env.js';
import { users, type UserRole } from '../db/schema.js';
import { HttpError } from '../middleware/errors.js';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface AuthResult {
  token: string;
  user: AuthUser;
}

const signupSchema = z.object({
  email: z.string().trim().email('Valid email is required').max(160),
  password: z.string().min(6, 'Password must be at least 6 characters').max(128),
  name: z.string().trim().min(1, 'Name is required').max(80),
});

const loginSchema = z.object({
  email: z.string().trim().email('Valid email is required'),
  password: z.string().min(1, 'Password is required'),
});

export function signToken(user: AuthUser): string {
  const options: SignOptions = {
    expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
  };
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    },
    env.JWT_SECRET,
    options
  );
}

export function verifyToken(token: string): AuthUser {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET) as {
      sub?: string;
      email?: string;
      name?: string;
      role?: UserRole;
    };
    if (!decoded.sub || !decoded.email || !decoded.name || !decoded.role) {
      throw new HttpError(401, 'Invalid authentication token');
    }
    return {
      id: decoded.sub,
      email: decoded.email,
      name: decoded.name,
      role: decoded.role,
    };
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(401, 'Invalid or expired authentication token');
  }
}

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code === '23505' || e.cause?.code === '23505';
}

export async function signupUser(rawInput: unknown): Promise<AuthResult> {
  const parsed = signupSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Invalid signup data');
  }

  const normalizedEmail = parsed.data.email.toLowerCase();

  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (existing.length > 0) {
    throw new HttpError(409, 'An account with this email already exists');
  }

  const passwordHash = await bcrypt.hash(parsed.data.password, 10);

  try {
    const [created] = await db
      .insert(users)
      .values({
        email: normalizedEmail,
        passwordHash,
        name: parsed.data.name,
        role: 'fan',
      })
      .returning({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
      });

    if (!created) {
      throw new HttpError(500, 'Failed to create user');
    }

    const token = signToken(created);
    return { token, user: created };
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      throw new HttpError(409, 'An account with this email already exists');
    }
    throw err;
  }
}

export async function loginUser(rawInput: unknown): Promise<AuthResult> {
  const parsed = loginSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Invalid login credentials');
  }

  const normalizedEmail = parsed.data.email.toLowerCase();

  const [found] = await db
    .select()
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (!found) {
    throw new HttpError(401, 'Invalid email or password');
  }

  const valid = await bcrypt.compare(parsed.data.password, found.passwordHash);
  if (!valid) {
    throw new HttpError(401, 'Invalid email or password');
  }

  const user: AuthUser = {
    id: found.id,
    email: found.email,
    name: found.name,
    role: found.role,
  };

  return { token: signToken(user), user };
}
