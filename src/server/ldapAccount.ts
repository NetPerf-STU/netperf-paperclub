import { randomUUID } from "node:crypto";
import type { SessionUser } from "../shared/types.ts";
import {
  currentUser,
  insertUser,
  sessionCookie,
  verifyPassword,
} from "./auth.ts";
import type { Config } from "./config.ts";
import type { Store } from "./db.ts";
import { check } from "./errors.ts";
import { authenticateLdap } from "./ldap.ts";
import { evaluateProposals } from "./topics.ts";

const ldapNamespace = "urn:paperclub:ldap:";
export function linkedToCurrentDirectory(
  db: Store,
  config: Config,
  userId: string,
) {
  return (
    !!config.ldap &&
    !!db.get(
      "SELECT 1 FROM identities WHERE user_id=? AND issuer=?",
      userId,
      ldapNamespace + config.ldap.sourceId,
    )
  );
}

async function verifyDirectory(
  config: Config,
  input: Record<string, unknown>,
  verify: typeof authenticateLdap,
) {
  check(config.ldap, 404, "LDAP sign-in is not configured.");
  const { username, password } = input;
  check(
    typeof username === "string" &&
      typeof password === "string" &&
      password.length > 0 &&
      password.length <= 1024,
    400,
    "Enter your directory username and password.",
  );
  return verify(config.ldap, username.trim(), password);
}

export async function linkLdap(
  db: Store,
  config: Config,
  request: Request,
  input: Record<string, unknown>,
  verify = authenticateLdap,
) {
  check(
    config.ldap && config.localAuth,
    404,
    "LDAP account linking is not configured.",
  );
  const user = currentUser(db, config, request);
  check(user, 401, "Sign in to link your account.");
  check(
    !user.mustChangePassword,
    403,
    "Change your initial password before continuing.",
  );
  check(
    typeof input.currentPassword === "string" &&
      input.currentPassword.length > 0 &&
      input.currentPassword.length <= 512,
    400,
    "Enter your current Paperclub password.",
  );
  const credential = db.get<{ password_hash: string }>(
    "SELECT password_hash FROM local_credentials WHERE user_id=?",
    user.id,
  );
  check(credential, 403, "Sign in with a local Paperclub account first.");
  check(
    await verifyPassword(input.currentPassword, credential.password_hash),
    403,
    "Current Paperclub password is incorrect.",
  );
  const identity = await verifyDirectory(config, input, verify);
  const issuer = ldapNamespace + config.ldap.sourceId;
  return db.transaction(() => {
    const active = currentUser(db, config, request);
    check(
      active?.id === user.id &&
        !active.mustChangePassword &&
        db.get(
          "SELECT 1 FROM local_credentials WHERE user_id=? AND password_hash=?",
          user.id,
          credential.password_hash,
        ),
      401,
      "Account changed. Sign in again before linking.",
    );
    const linked = db.get<{ user_id: string }>(
      "SELECT user_id FROM identities WHERE issuer=? AND subject=?",
      issuer,
      identity.subject,
    );
    check(
      !linked || linked.user_id === user.id,
      409,
      "This directory identity is already linked to another account.",
    );
    if (!linked) {
      check(
        !db.get(
          "SELECT 1 FROM identities WHERE user_id=? AND issuer LIKE ?",
          user.id,
          ldapNamespace + "%",
        ),
        409,
        "Your Paperclub account already has a directory identity.",
      );
      db.run(
        "INSERT INTO identities(issuer,subject,user_id) VALUES (?,?,?)",
        issuer,
        identity.subject,
        user.id,
      );
    }
    return { ok: true };
  });
}
export async function ldapLogin(
  db: Store,
  config: Config,
  input: Record<string, unknown>,
  verify = authenticateLdap,
) {
  check(config.ldap, 404, "LDAP sign-in is not configured.");
  const identity = await verifyDirectory(config, input, verify);
  const issuer = ldapNamespace + config.ldap.sourceId;
  return db.transaction(() => {
    // Only this issuer and the verified directory subject identify an account.
    // In particular, a matching UID, display name or email cannot transfer
    // ownership of an existing local (or OIDC) user's data or role.
    let user = db.get<SessionUser & { disabled: number }>(
      "SELECT u.id,u.username,u.display_name AS displayName,u.role,u.disabled,u.require_password_change AS mustChangePassword FROM identities i JOIN users u ON u.id=i.user_id WHERE i.issuer=? AND i.subject=?",
      issuer,
      identity.subject,
    );
    if (!user) {
      const preferred = identity.uid.toLowerCase();
      const available =
        /^[a-z0-9][a-z0-9_-]{2,31}$/.test(preferred) &&
        preferred !== "admin" &&
        !db.get("SELECT 1 FROM users WHERE username=?", preferred);
      const created = insertUser(
        db,
        available ? preferred : `member-${randomUUID().slice(0, 12)}`,
        (identity.displayName || identity.uid).slice(0, 80),
      );
      db.run(
        "INSERT INTO identities(issuer,subject,user_id) VALUES (?,?,?)",
        issuer,
        identity.subject,
        created.id,
      );
      evaluateProposals(db);
      user = {
        ...created,
        role: "member",
        disabled: 0,
        mustChangePassword: false,
      };
    }
    check(!user.disabled, 403, "This account is disabled.");
    check(
      !user.mustChangePassword,
      403,
      "Change your initial password before using LDAP sign-in.",
      "password_change_required",
    );
    return {
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
        mustChangePassword: false,
      },
      cookie: sessionCookie(db, config, user.id),
    };
  });
}
