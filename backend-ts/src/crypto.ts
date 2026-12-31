import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, keyHex] = stored.split(":");
  if (!salt || !keyHex) return false;
  const derived = scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, "hex");
  if (derived.length !== storedBuf.length) return false;
  return timingSafeEqual(derived, storedBuf);
}

/** SHA-256 hex digest for storing session tokens safely without plain text. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function makeToken(): string {
  return randomBytes(32).toString("hex");
}

export function makeId(): string {
  return randomBytes(16).toString("hex");
}
