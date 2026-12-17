/**
 * Password rules (SECURITY.md §2). Length over complexity, per current NIST guidance: 10–128
 * characters, not built from the account's email, not a commonly used password. A breached-password
 * check (HIBP k-anonymity) plugs in behind BreachedPasswordCheck when network access is configured.
 */
const COMMON = new Set([
  "password123",
  "1234567890",
  "qwertyuiop",
  "password1!",
  "iloveyou12",
  "letmein123",
  "welcome123",
  "administrator",
  "passw0rd123",
  "1q2w3e4r5t",
  "abcdefghij",
  "0987654321",
]);

export interface PasswordProblem {
  code: "too_short" | "too_long" | "contains_email" | "too_common";
  message: string;
}

export function checkPassword(password: string, email: string): PasswordProblem | null {
  if (password.length < 10) return { code: "too_short", message: "Use at least 10 characters" };
  if (password.length > 128) return { code: "too_long", message: "Use at most 128 characters" };
  const local = email.split("@")[0]?.toLowerCase() ?? "";
  if (local.length >= 4 && password.toLowerCase().includes(local))
    return { code: "contains_email", message: "Don't use your email address in your password" };
  if (COMMON.has(password.toLowerCase()))
    return { code: "too_common", message: "This password is too common" };
  return null;
}

export interface BreachedPasswordCheck {
  isBreached(password: string): Promise<boolean>;
}

export const noBreachCheck: BreachedPasswordCheck = { isBreached: async () => false };
