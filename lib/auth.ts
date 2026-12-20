import type { VercelRequest } from '@vercel/node';
import { createHash, timingSafeEqual } from 'node:crypto';
import { getSupabase } from './supabase';

export interface AuthResult {
  authenticated: boolean;
  userId: string | null;
}

export const MIN_BEARER_TOKEN_LENGTH = 32;

type Env = Record<string, string | undefined>;

function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/**
 * Whether the Authorization header carries the admin bearer token
 * (SYNC_BEARER_TOKEN). Admin callers bypass per-user scoping, so this path is
 * for tests only: it is refused in production, and disabled unless a token of
 * at least MIN_BEARER_TOKEN_LENGTH characters is configured.
 */
export function isAdminBearer(authHeader: string, env: Env = process.env): boolean {
  if (env.VERCEL_ENV === 'production') return false;
  const token = env.SYNC_BEARER_TOKEN;
  if (!token || token.length < MIN_BEARER_TOKEN_LENGTH) return false;
  // Hash both sides so the comparison is constant-time and length-independent.
  return timingSafeEqual(sha256(authHeader), sha256(`Bearer ${token}`));
}

/**
 * Dual auth: checks the admin bearer token first (tests, non-production only),
 * then falls back to Supabase JWT validation (browser users).
 */
export async function getAuthResult(req: VercelRequest): Promise<AuthResult> {
  const auth = req.headers.authorization;
  if (!auth) return { authenticated: false, userId: null };

  // Admin bearer token — service_role key bypasses RLS
  if (isAdminBearer(auth)) {
    return { authenticated: true, userId: null };
  }

  // JWT auth (browser users)
  const token = auth.replace('Bearer ', '');
  try {
    const supabase = getSupabase();
    const { data: { user }, error } = await supabase.auth.getUser(token);
    if (error || !user) return { authenticated: false, userId: null };
    return { authenticated: true, userId: user.id };
  } catch {
    return { authenticated: false, userId: null };
  }
}
