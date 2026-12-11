import { ApiError } from '@/api/client';
import { AuthError } from '@/backend/types';

/** Turns a failed sign-in step into a message the user can act on. */
export function loginErrorMessage(e: unknown): string {
  if (e instanceof AuthError) return e.message;
  if (e instanceof ApiError) {
    // Deactivated account, field errors, "Too many login attempts", network/timeout/server problems:
    // the client already holds a readable message.
    return e.message;
  }
  return 'Something went wrong. Try again.';
}

/** Groups an authenticator key for reading and typing: "ABCD EFGH IJKL ...". */
export function groupSecret(secret: string): string {
  return secret.replace(/\s+/g, '').replace(/(.{4})/g, '$1 ').trim();
}
