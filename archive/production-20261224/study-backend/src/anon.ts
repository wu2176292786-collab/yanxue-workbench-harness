/**
 * Anonymous browser ownership key.
 *
 * The web client generates a random key per browser and persists it. Rows
 * created before login carry the key; at login the same key is sent once and
 * the server adopts those rows into the user's personal workspace. Without the
 * key no adoption happens — another anonymous browser's rows are never guessed.
 */
import type { FastifyRequest } from 'fastify';

export function anonKeyOf(req: FastifyRequest): string | null {
  const raw = req.headers['x-anon-key'];
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  if (!value || value.length < 8 || value.length > 128) return null;
  return value;
}
