/**
 * What a new password must be. Checked when a password is set (sign-up, and later a change or a
 * reset), never at sign-in, so accounts made under older rules keep working.
 *
 * Length matters most (NIST SP 800-63B): at least `minLength` characters (8 unless
 * PASSWORD_MIN_LENGTH says otherwise), at most 128. No composition rules (they push people to
 * predictable patterns); instead the most common passwords, the account's own email or name, and
 * one character repeated are refused.
 */

export const MAX_PASSWORD_LENGTH = 128;

export function minPasswordLength(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.PASSWORD_MIN_LENGTH);
  return Number.isInteger(n) && n >= 8 && n <= 64 ? n : 8;
}

/** Passwords that appear at the top of every leaked-password list, lower-cased. */
const COMMON = new Set(
  [
    // Common at 8 to 11 characters (the minimum is 8).
    "password", "password1", "password12", "password123", "passw0rd", "p@ssw0rd", "12345678", "123456789",
    "1234567890", "12345678910", "87654321", "11111111", "00000000", "qwertyui", "qwerty12", "qwerty123",
    "qwerty1234", "1q2w3e4r", "1qaz2wsx", "zaq12wsx", "qwer1234", "asdfghjk", "zxcvbnm1", "abc12345",
    "abcd1234", "iloveyou", "iloveyou1", "sunshine", "sunshine1", "princess", "princess1", "football",
    "football1", "baseball", "baseball1", "welcome1", "welcome123", "letmein1", "letmein123", "admin123",
    "admin1234", "monkey12", "monkey123", "dragon12", "dragon123", "trustno1", "master12",
    "changeme", "changeme1", "superman", "starwars", "whatever", "kalantra", "kalantra1", "tantra12",
    "123456789012", "1234567890123", "12345678901234", "qwertyuiop123", "qwertyuiopasdf", "1q2w3e4r5t6y",
    "1qaz2wsx3edc", "password1234", "password12345", "password123456", "passwordpassword", "iloveyou1234",
    "letmein12345", "welcome12345", "administrator", "administrator1", "adminadmin123", "changeme1234",
    "trustno112345", "football1234", "baseball1234", "superman1234", "starwars1234", "dragon123456",
    "monkey123456", "sunshine1234", "princess1234", "qwerty123456", "abc123456789", "abcdefghijkl",
    "abcdefghijklm", "aaaaaaaaaaaa", "zxcvbnm12345", "asdfghjkl123", "1234qwerasdf", "qwer1234asdf",
    "passw0rd1234", "p@ssw0rd1234", "p@ssword1234", "password!234", "welcome@1234", "kalantra1234",
    "kalantrastudio", "studio123456", "video1234567", "editor123456", "tantra123456",
  ].map((p) => p.toLowerCase()),
);

/** Why `password` cannot be used, or null when it can. */
export function passwordProblem(
  password: string,
  account: { email?: string; name?: string } = {},
  minLength = minPasswordLength(),
): string | null {
  if (password.length < minLength) return `Use at least ${minLength} characters`;
  if (password.length > MAX_PASSWORD_LENGTH) return `Use at most ${MAX_PASSWORD_LENGTH} characters`;
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) return "This password is too common";
  if (new Set(lower).size === 1) return "Use more than one repeated character";
  const email = account.email?.toLowerCase();
  const localPart = email?.split("@")[0];
  const name = account.name?.trim().toLowerCase();
  if ((email && lower === email) || (localPart && localPart.length >= 4 && lower.includes(localPart)) || (name && name.length >= 4 && lower.includes(name.replace(/\s+/g, "")))) {
    return "Do not use your email or name in the password";
  }
  return null;
}
