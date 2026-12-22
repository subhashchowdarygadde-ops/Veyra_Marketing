import { createHmac, randomBytes } from "node:crypto";
import { hashIp } from "../../../shared/identifiers.js";
import { LEGAL_VERSIONS } from "../../../shared/legal.js";
import type { Principal } from "../../../shared/context.js";
import { withoutTenant, isUniqueViolation, type Db, type Tx } from "../../../shared/db.js";
import { AppError, validation } from "../../../shared/errors.js";
import { hashToken, newId, newToken, safeEqual } from "../../../shared/ids.js";
import { enqueueSystemEmail } from "../../../shared/jobs.js";
import { HOUR, MINUTE, type Clock } from "../../../shared/clock.js";
import type { SecretBox } from "../../../shared/crypto.js";
import { checkPassword, type BreachedPasswordCheck } from "../domain/password-policy.js";
import { generateSecret, otpauthUrl, stepAt, verifyCode } from "../domain/totp.js";
import { dummyHash, hashPassword, verifyPassword } from "./passwords.js";

export interface IdentityConfig {
  sessionSecret: string;
  sessionTtlHours: number;
  sessionIdleMinutes: number;
  lockoutThreshold: number;
  lockoutMinutes: number;
  emailTokenTtlHours: number;
  passwordResetTtlMinutes: number;
  webPublicUrl: string;
}

const USER_DOCUMENTS = ["terms", "privacy"] as const;

export interface ClientInfo {
  ip: string | null;
  userAgent: string | null;
}

export interface IssuedSession {
  sessionId: string;
  userId: string;
  token: string;
  csrfToken: string;
  mfaRequired: boolean;
}

const GENERIC_LOGIN_ERROR = "Email or password is incorrect";
/** Wrong second-factor codes allowed in one sign-in before its session is revoked. */
export const MFA_MAX_FAILURES = 5;

/**
 * Local authentication provider (authentication-contract: AuthProvider). VEYRA Hub OIDC becomes a
 * second provider later; sessions stay app-local either way.
 */
export class IdentityService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly config: IdentityConfig,
    private readonly secrets: SecretBox,
    private readonly breachCheck: BreachedPasswordCheck,
  ) {}

  /** CSRF token bound to the session token (double-submit; nothing extra stored). */
  csrfFor(sessionToken: string): string {
    return createHmac("sha256", this.config.sessionSecret).update(`csrf:${sessionToken}`).digest("base64url");
  }

  checkCsrf(sessionToken: string, header: string | undefined): boolean {
    return !!header && safeEqual(header, this.csrfFor(sessionToken));
  }

  private async assertAcceptablePassword(password: string, email: string, field = "password") {
    const problem = checkPassword(password, email);
    if (problem) throw validation("Choose a different password", [{ field, ...problem }]);
    if (await this.breachCheck.isBreached(password))
      throw validation("Choose a different password", [
        { field, code: "breached", message: "This password appears in known data breaches" },
      ]);
  }

  // ------------------------------------------------------------------ sign-up and sign-in

  async signup(
    input: { name: string; email: string; password: string },
    client: ClientInfo,
  ): Promise<IssuedSession> {
    const email = input.email.trim().toLowerCase();
    await this.assertAcceptablePassword(input.password, email);
    const passwordHash = await hashPassword(input.password);
    const userId = newId();
    try {
      return await withoutTenant(this.db, async (tx) => {
        await tx
          .insertInto("users")
          .values({ id: userId, email, name: input.name.trim(), password_hash: passwordHash })
          .execute();
        await tx
          .insertInto("user_legal_acceptances")
          .values(
            (["terms", "privacy"] as const).map((document) => ({
              id: newId(),
              user_id: userId,
              document,
              version: LEGAL_VERSIONS[document],
              ip_hash: client.ip ? hashIp(userId, client.ip) : null,
              user_agent: client.userAgent?.slice(0, 500) ?? null,
            })),
          )
          .execute();
        await this.issueEmailVerification(tx, userId, email);
        return this.createSession(tx, userId, false, client);
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw new AppError("conflict", "An account with this email already exists. Sign in instead.", [
          { field: "email", code: "taken", message: "Already registered" },
        ]);
      throw err;
    }
  }

  async login(input: { email: string; password: string }, client: ClientInfo): Promise<IssuedSession> {
    const email = input.email.trim().toLowerCase();
    const now = this.clock.now();
    const user = await this.db
      .selectFrom("users")
      .select(["id", "password_hash", "status", "locked_until", "failed_login_count"])
      .where("email", "=", email)
      .executeTakeFirst();
    if (!user || !user.password_hash || user.status !== "active") {
      await verifyPassword(await dummyHash(), input.password); // equal timing for unknown accounts
      throw new AppError("unauthenticated", GENERIC_LOGIN_ERROR);
    }
    if (user.locked_until && user.locked_until > now)
      throw new AppError("rate_limited", "Too many failed attempts. Try again later or reset your password.");
    if (!(await verifyPassword(user.password_hash, input.password))) {
      const failures = user.failed_login_count + 1;
      const lock = failures >= this.config.lockoutThreshold;
      await this.db
        .updateTable("users")
        .set({
          failed_login_count: lock ? 0 : failures,
          locked_until: lock ? new Date(now.getTime() + this.config.lockoutMinutes * MINUTE) : null,
        })
        .where("id", "=", user.id)
        .execute();
      throw new AppError("unauthenticated", GENERIC_LOGIN_ERROR);
    }
    return withoutTenant(this.db, async (tx) => {
      await tx
        .updateTable("users")
        .set({ failed_login_count: 0, locked_until: null })
        .where("id", "=", user.id)
        .execute();
      const mfa = await tx
        .selectFrom("mfa_factors")
        .select("confirmed_at")
        .where("user_id", "=", user.id)
        .executeTakeFirst();
      return this.createSession(tx, user.id, !!mfa?.confirmed_at, client);
    });
  }

  private async createSession(
    tx: Tx,
    userId: string,
    mfaPending: boolean,
    client: ClientInfo,
  ): Promise<IssuedSession> {
    const token = newToken();
    const sessionId = newId();
    await tx
      .insertInto("sessions")
      .values({
        id: sessionId,
        user_id: userId,
        token_hash: hashToken(token),
        mfa_pending: mfaPending,
        ip: client.ip,
        user_agent: client.userAgent?.slice(0, 500) ?? null,
        created_at: this.clock.now(),
        last_seen_at: this.clock.now(),
        expires_at: new Date(this.clock.now().getTime() + this.config.sessionTtlHours * HOUR),
      })
      .execute();
    return { sessionId, userId, token, csrfToken: this.csrfFor(token), mfaRequired: mfaPending };
  }

  async logout(sessionId: string): Promise<void> {
    await this.db
      .updateTable("sessions")
      .set({ revoked_at: this.clock.now() })
      .where("id", "=", sessionId)
      .execute();
  }

  /** Resolve a session cookie to a principal. Enforces absolute and idle timeouts. */
  async authenticate(token: string): Promise<Principal | null> {
    const now = this.clock.now();
    const row = await this.db
      .selectFrom("sessions as s")
      .innerJoin("users as u", "u.id", "s.user_id")
      .select([
        "s.id",
        "s.user_id",
        "s.active_org_id",
        "s.mfa_pending",
        "s.expires_at",
        "s.revoked_at",
        "s.last_seen_at",
        "u.email",
        "u.name",
        "u.status",
        "u.email_verified_at",
      ])
      .where("s.token_hash", "=", hashToken(token))
      .executeTakeFirst();
    if (!row || row.revoked_at || row.expires_at <= now || row.status !== "active") return null;
    const idleLimit = row.last_seen_at.getTime() + this.config.sessionIdleMinutes * MINUTE;
    if (idleLimit <= now.getTime()) {
      await this.logout(row.id);
      return null;
    }
    if (now.getTime() - row.last_seen_at.getTime() > MINUTE)
      await this.db.updateTable("sessions").set({ last_seen_at: now }).where("id", "=", row.id).execute();
    return {
      principalType: "user",
      userId: row.user_id,
      sessionId: row.id,
      email: row.email,
      name: row.name,
      emailVerified: !!row.email_verified_at,
      orgId: row.active_org_id,
      mfaPending: row.mfa_pending,
    };
  }

  async setActiveOrganization(sessionId: string, orgId: string | null): Promise<void> {
    await this.db.updateTable("sessions").set({ active_org_id: orgId }).where("id", "=", sessionId).execute();
  }

  // ------------------------------------------------------------------ email verification

  private async issueEmailVerification(tx: Tx, userId: string, email: string) {
    const token = newToken();
    await tx
      .insertInto("user_tokens")
      .values({
        id: newId(),
        user_id: userId,
        purpose: "email_verification",
        token_hash: hashToken(token),
        expires_at: new Date(this.clock.now().getTime() + this.config.emailTokenTtlHours * HOUR),
      })
      .execute();
    await enqueueSystemEmail(tx, {
      to: email,
      template: "email_verification",
      subject: "Confirm your email for VEYRA Marketing",
      text: `Confirm your email address to finish setting up VEYRA Marketing:\n\n${this.config.webPublicUrl}/verify-email?token=${token}\n\nThe link works for ${this.config.emailTokenTtlHours} hours. If you did not sign up, ignore this email.`,
    });
  }

  async resendEmailVerification(userId: string): Promise<void> {
    await withoutTenant(this.db, async (tx) => {
      const user = await tx
        .selectFrom("users")
        .select(["email", "email_verified_at"])
        .where("id", "=", userId)
        .executeTakeFirstOrThrow();
      if (user.email_verified_at) return;
      await this.issueEmailVerification(tx, userId, user.email);
    });
  }

  async verifyEmail(token: string): Promise<void> {
    await withoutTenant(this.db, async (tx) => {
      const row = await this.consumeToken(tx, token, "email_verification");
      await tx
        .updateTable("users")
        .set({ email_verified_at: this.clock.now() })
        .where("id", "=", row.user_id)
        .execute();
    });
  }

  private async consumeToken(tx: Tx, token: string, purpose: "email_verification" | "password_reset") {
    const row = await tx
      .selectFrom("user_tokens")
      .select(["id", "user_id", "expires_at", "used_at"])
      .where("token_hash", "=", hashToken(token))
      .where("purpose", "=", purpose)
      .forUpdate()
      .executeTakeFirst();
    if (!row || row.used_at || row.expires_at <= this.clock.now())
      throw new AppError("validation_failed", "This link is invalid or has expired", [
        { field: "token", code: "invalid", message: "Request a new link" },
      ]);
    await tx.updateTable("user_tokens").set({ used_at: this.clock.now() }).where("id", "=", row.id).execute();
    return row;
  }

  // ------------------------------------------------------------------ password reset

  /** Always succeeds from the caller's point of view, so it cannot reveal which emails exist. */
  async requestPasswordReset(emailInput: string): Promise<void> {
    const email = emailInput.trim().toLowerCase();
    await withoutTenant(this.db, async (tx) => {
      const user = await tx
        .selectFrom("users")
        .select(["id", "status"])
        .where("email", "=", email)
        .executeTakeFirst();
      if (!user || user.status !== "active") return;
      const token = newToken();
      await tx
        .insertInto("user_tokens")
        .values({
          id: newId(),
          user_id: user.id,
          purpose: "password_reset",
          token_hash: hashToken(token),
          expires_at: new Date(this.clock.now().getTime() + this.config.passwordResetTtlMinutes * MINUTE),
        })
        .execute();
      await enqueueSystemEmail(tx, {
        to: email,
        template: "password_reset",
        subject: "Reset your VEYRA Marketing password",
        text: `Someone asked to reset the password for this account. To choose a new password, open:\n\n${this.config.webPublicUrl}/reset-password?token=${token}\n\nThe link works for ${this.config.passwordResetTtlMinutes} minutes and only once. If this wasn't you, ignore this email.`,
      });
    });
  }

  /** Sets the new password and signs every session of the account out. */
  async resetPassword(token: string, password: string): Promise<void> {
    await withoutTenant(this.db, async (tx) => {
      const row = await this.consumeToken(tx, token, "password_reset");
      const user = await tx
        .selectFrom("users")
        .select("email")
        .where("id", "=", row.user_id)
        .executeTakeFirstOrThrow();
      await this.assertAcceptablePassword(password, user.email);
      await tx
        .updateTable("users")
        .set({ password_hash: await hashPassword(password), failed_login_count: 0, locked_until: null })
        .where("id", "=", row.user_id)
        .execute();
      // Any other reset link still in a mailbox stops working too.
      await tx
        .updateTable("user_tokens")
        .set({ used_at: this.clock.now() })
        .where("user_id", "=", row.user_id)
        .where("purpose", "=", "password_reset")
        .where("used_at", "is", null)
        .execute();
      await tx
        .updateTable("sessions")
        .set({ revoked_at: this.clock.now() })
        .where("user_id", "=", row.user_id)
        .where("revoked_at", "is", null)
        .execute();
    });
  }

  // ------------------------------------------------------------------ account and sessions

  async me(userId: string) {
    const user = await this.db
      .selectFrom("users as u")
      .leftJoin("mfa_factors as m", "m.user_id", "u.id")
      .select([
        "u.id",
        "u.email",
        "u.name",
        "u.locale",
        "u.time_zone",
        "u.email_verified_at",
        "m.confirmed_at",
      ])
      .where("u.id", "=", userId)
      .executeTakeFirstOrThrow();
    const accepted = await this.db
      .selectFrom("user_legal_acceptances")
      .select(["document", "version"])
      .where("user_id", "=", userId)
      .execute();
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      locale: user.locale,
      time_zone: user.time_zone,
      email_verified: !!user.email_verified_at,
      mfa_enabled: !!user.confirmed_at,
      /** Documents whose current version the user has not accepted yet (new versions, older accounts). */
      legal_pending: USER_DOCUMENTS.filter(
        (d) => !accepted.some((a) => a.document === d && a.version === LEGAL_VERSIONS[d]),
      ),
    };
  }

  /** Records acceptance of the current version of the Terms and Privacy Policy. Idempotent. */
  async acceptLegal(userId: string, documents: readonly ("terms" | "privacy")[], client: ClientInfo) {
    await this.db
      .insertInto("user_legal_acceptances")
      .values(
        documents.map((document) => ({
          id: newId(),
          user_id: userId,
          document,
          version: LEGAL_VERSIONS[document],
          ip_hash: client.ip ? hashIp(userId, client.ip) : null,
          user_agent: client.userAgent?.slice(0, 500) ?? null,
        })),
      )
      .onConflict((oc) => oc.columns(["user_id", "document", "version"]).doNothing())
      .execute();
    return this.me(userId);
  }

  async updateProfile(
    userId: string,
    input: { name?: string; locale?: string | null; time_zone?: string | null },
  ) {
    await this.db
      .updateTable("users")
      .set({
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.locale !== undefined ? { locale: input.locale } : {}),
        ...(input.time_zone !== undefined ? { time_zone: input.time_zone } : {}),
      })
      .where("id", "=", userId)
      .execute();
    return this.me(userId);
  }

  async listSessions(userId: string, currentSessionId: string) {
    const rows = await this.db
      .selectFrom("sessions")
      .select(["id", "ip", "user_agent", "created_at", "last_seen_at", "expires_at"])
      .where("user_id", "=", userId)
      .where("revoked_at", "is", null)
      .where("expires_at", ">", this.clock.now())
      .orderBy("last_seen_at", "desc")
      .execute();
    return rows.map((r) => ({ ...r, current: r.id === currentSessionId }));
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const res = await this.db
      .updateTable("sessions")
      .set({ revoked_at: this.clock.now() })
      .where("id", "=", sessionId)
      .where("user_id", "=", userId)
      .where("revoked_at", "is", null)
      .executeTakeFirst();
    if (res.numUpdatedRows === 0n) throw new AppError("not_found", "Session not found");
  }

  // ------------------------------------------------------------------ MFA (TOTP)

  /** Starts (or restarts) enrolment. The factor is inactive until confirmed with a code. */
  async startMfaEnrolment(userId: string) {
    const user = await this.db
      .selectFrom("users")
      .select("email")
      .where("id", "=", userId)
      .executeTakeFirstOrThrow();
    const existing = await this.db
      .selectFrom("mfa_factors")
      .select("confirmed_at")
      .where("user_id", "=", userId)
      .executeTakeFirst();
    if (existing?.confirmed_at) throw new AppError("conflict", "Two-step verification is already on");
    const secret = generateSecret();
    await this.db
      .insertInto("mfa_factors")
      .values({ user_id: userId, secret_ciphertext: this.secrets.seal(secret) })
      .onConflict((oc) =>
        oc
          .column("user_id")
          .doUpdateSet({ secret_ciphertext: this.secrets.seal(secret), confirmed_at: null }),
      )
      .execute();
    return { secret, otpauth_url: otpauthUrl(secret, user.email) };
  }

  /** Confirms enrolment with a first code and returns one-time recovery codes (shown once). */
  async confirmMfaEnrolment(userId: string, code: string) {
    return withoutTenant(this.db, async (tx) => {
      const factor = await tx
        .selectFrom("mfa_factors")
        .select(["secret_ciphertext", "confirmed_at"])
        .where("user_id", "=", userId)
        .forUpdate()
        .executeTakeFirst();
      if (!factor) throw new AppError("invalid_state_transition", "Start two-step verification setup first");
      if (factor.confirmed_at) throw new AppError("conflict", "Two-step verification is already on");
      const step = verifyCode(this.secrets.open(factor.secret_ciphertext), code, this.clock.now(), null);
      if (step === null)
        throw validation("That code didn't match", [
          { field: "code", code: "invalid", message: "Try the current code" },
        ]);
      const recoveryCodes = Array.from({ length: 10 }, () => randomBytes(5).toString("hex"));
      await tx
        .updateTable("mfa_factors")
        .set({
          confirmed_at: this.clock.now(),
          last_used_step: step,
          recovery_code_hashes: recoveryCodes.map((c) => hashToken(c).toString("hex")),
        })
        .where("user_id", "=", userId)
        .execute();
      return { recovery_codes: recoveryCodes };
    });
  }

  /**
   * Completes sign-in for a session waiting on its second factor. Accepts a TOTP or recovery code.
   * On success the waiting session is replaced by a new one (new token), so a token seen before the
   * second factor is worthless afterwards. After MFA_MAX_FAILURES wrong codes the session is revoked
   * and the person has to sign in with the password again.
   */
  async completeMfa(
    sessionId: string,
    userId: string,
    code: string,
    client: ClientInfo,
  ): Promise<IssuedSession> {
    const outcome = await withoutTenant(this.db, async (tx) => {
      const session = await tx
        .selectFrom("sessions")
        .select(["mfa_failures", "active_org_id"])
        .where("id", "=", sessionId)
        .where("user_id", "=", userId)
        .where("revoked_at", "is", null)
        .forUpdate()
        .executeTakeFirst();
      if (!session) return { kind: "gone" as const };
      const factor = await tx
        .selectFrom("mfa_factors")
        .select(["secret_ciphertext", "confirmed_at", "last_used_step", "recovery_code_hashes"])
        .where("user_id", "=", userId)
        .forUpdate()
        .executeTakeFirst();
      if (!factor?.confirmed_at) return { kind: "not_enabled" as const };
      const trimmed = code.replace(/\s/g, "");
      const lastStep = factor.last_used_step === null ? null : Number(factor.last_used_step);
      const step = verifyCode(
        this.secrets.open(factor.secret_ciphertext),
        trimmed,
        this.clock.now(),
        lastStep,
      );
      const hashed = hashToken(trimmed.toLowerCase()).toString("hex");
      if (step !== null) {
        await tx
          .updateTable("mfa_factors")
          .set({ last_used_step: step })
          .where("user_id", "=", userId)
          .execute();
      } else if (factor.recovery_code_hashes.includes(hashed)) {
        await tx
          .updateTable("mfa_factors")
          .set({ recovery_code_hashes: factor.recovery_code_hashes.filter((h) => h !== hashed) })
          .where("user_id", "=", userId)
          .execute();
      } else {
        const failures = session.mfa_failures + 1;
        const revoke = failures >= MFA_MAX_FAILURES;
        await tx
          .updateTable("sessions")
          .set({ mfa_failures: failures, ...(revoke ? { revoked_at: this.clock.now() } : {}) })
          .where("id", "=", sessionId)
          .execute();
        return { kind: revoke ? ("locked" as const) : ("wrong" as const) };
      }
      await tx
        .updateTable("sessions")
        .set({ revoked_at: this.clock.now() })
        .where("id", "=", sessionId)
        .execute();
      const issued = await this.createSession(tx, userId, false, client);
      if (session.active_org_id)
        await tx
          .updateTable("sessions")
          .set({ active_org_id: session.active_org_id })
          .where("id", "=", issued.sessionId)
          .execute();
      return { kind: "ok" as const, issued };
    });
    switch (outcome.kind) {
      case "ok":
        return outcome.issued;
      case "gone":
        throw new AppError("unauthenticated", "Sign in to continue");
      case "not_enabled":
        throw new AppError("invalid_state_transition", "Two-step verification is not on");
      case "locked":
        throw new AppError("unauthenticated", "Too many wrong codes. Sign in again.");
      case "wrong":
        throw validation("That code didn't match", [
          { field: "code", code: "invalid", message: "Try again" },
        ]);
    }
  }

  /** Turning MFA off needs the current password (re-authentication for a sensitive change). */
  /** Re-checks the signed-in user's password before a sensitive step; validation error when wrong. */
  async confirmPassword(userId: string, password: string): Promise<void> {
    const user = await this.db
      .selectFrom("users")
      .select("password_hash")
      .where("id", "=", userId)
      .executeTakeFirstOrThrow();
    if (!user.password_hash || !(await verifyPassword(user.password_hash, password)))
      throw validation("Password is incorrect", [
        { field: "password", code: "invalid", message: "Password is incorrect" },
      ]);
  }

  async disableMfa(userId: string, password: string): Promise<void> {
    await this.confirmPassword(userId, password);
    await this.db.deleteFrom("mfa_factors").where("user_id", "=", userId).execute();
  }

  /** Deletes expired sessions and used/expired one-time tokens (worker maintenance task). */
  async purgeExpired(): Promise<{ sessions: number; tokens: number }> {
    const cutoff = new Date(this.clock.now().getTime() - 7 * 24 * HOUR);
    const s = await this.db
      .deleteFrom("sessions")
      .where((eb) => eb.or([eb("expires_at", "<", cutoff), eb("revoked_at", "<", cutoff)]))
      .executeTakeFirst();
    const t = await this.db
      .deleteFrom("user_tokens")
      .where((eb) => eb.or([eb("expires_at", "<", this.clock.now()), eb("used_at", "is not", null)]))
      .executeTakeFirst();
    return { sessions: Number(s.numDeletedRows), tokens: Number(t.numDeletedRows) };
  }

  /** Current server time step, exposed for tests that need to compute valid codes. */
  currentStep(): number {
    return stepAt(this.clock.now());
  }
}
