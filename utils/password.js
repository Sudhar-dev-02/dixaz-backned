import { scrypt, scryptSync, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);

export function hashPassword(plain) {
  const password = String(plain || "").trim();
  if (password.length < 4) {
    throw new Error("Password must be at least 4 characters");
  }
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(plain, stored) {
  if (!plain || !stored || typeof stored !== "string") return false;
  if (!stored.startsWith("scrypt:")) return false;
  const parts = stored.split(":");
  if (parts.length !== 3) return false;
  const [, salt, hex] = parts;
  const derived = scryptSync(String(plain).trim(), salt, 64);
  const target = Buffer.from(hex, "hex");
  if (derived.length !== target.length) return false;
  return timingSafeEqual(derived, target);
}

export async function verifyPasswordAsync(plain, stored) {
  if (!plain || !stored || typeof stored !== "string") return false;
  if (!stored.startsWith("scrypt:")) return false;
  const parts = stored.split(":");
  if (parts.length !== 3) return false;
  const [, salt, hex] = parts;
  const derived = await scryptAsync(String(plain).trim(), salt, 64);
  const target = Buffer.from(hex, "hex");
  if (derived.length !== target.length) return false;
  return timingSafeEqual(derived, target);
}

