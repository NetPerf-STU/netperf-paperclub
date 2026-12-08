import { readFileSync } from "node:fs";
import { validateLdapUrl, type LdapConfig } from "./ldap.ts";
import { resolve } from "node:path";
export interface Config {
  origin: string;
  database: string;
  uploadsPath?: string;
  corpus: string;
  web: string;
  secure: boolean;
  registration: "invite" | "open" | "closed";
  localAuth: boolean;
  ldap?: LdapConfig & { sourceId: string };
  oidc?: {
    issuer: string;
    clientId: string;
    clientSecret?: string;
    label: string;
  };
}
export function configFromEnv(): Config {
  const origin = process.env.APP_ORIGIN || "http://127.0.0.1:3000";
  const url = new URL(origin);
  if (url.origin !== origin || url.username || url.password)
    throw new Error(
      "APP_ORIGIN must be an exact origin without a trailing slash.",
    );
  if (
    url.protocol !== "https:" &&
    !(
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    )
  )
    throw new Error("Use HTTPS for a non-loopback APP_ORIGIN.");
  const registration = process.env.REGISTRATION || "invite";
  if (!["invite", "open", "closed"].includes(registration))
    throw new Error("Invalid REGISTRATION mode.");
  const localAuth = process.env.LOCAL_AUTH !== "false";
  const issuer = process.env.OIDC_ISSUER;
  const plaintextUrl = process.env.LDAP_PLAINTEXT_URL;
  const ldapUrl = process.env.LDAP_URL || plaintextUrl;
  let ldap: Config["ldap"];
  if (ldapUrl) {
    const endpoint = validateLdapUrl(ldapUrl);
    if (plaintextUrl && (process.env.LDAP_URL || endpoint.protocol !== "ldap:"))
      throw new Error(
        "Set LDAP_PLAINTEXT_URL alone, with an ldap:// endpoint.",
      );
    const sourceId = process.env.LDAP_SOURCE_ID;
    const baseDN = process.env.LDAP_BASE_DN?.trim();
    if (
      !sourceId ||
      !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(sourceId) ||
      !baseDN ||
      /[\r\n\0]/.test(baseDN)
    ) {
      throw new Error(
        "LDAP requires a stable LDAP_SOURCE_ID and LDAP_BASE_DN.",
      );
    }
    ldap = {
      url: ldapUrl,
      sourceId,
      baseDN,
      ...(plaintextUrl && { plaintext: true }),
      ...(process.env.LDAP_CA_FILE && {
        ca: readFileSync(process.env.LDAP_CA_FILE, "utf8"),
      }),
    };
  }
  if (!localAuth && !issuer && !ldap)
    throw new Error("Enable at least one sign-in method.");
  if (issuer && (!issuer.startsWith("https://") || !process.env.OIDC_CLIENT_ID))
    throw new Error("OIDC requires an HTTPS issuer and client ID.");
  return {
    origin,
    secure: url.protocol === "https:",
    registration: registration as Config["registration"],
    localAuth,
    ldap,
    database: resolve(process.env.DATABASE_PATH || "var/paperclub.sqlite"),
    uploadsPath: process.env.UPLOADS_PATH
      ? resolve(process.env.UPLOADS_PATH)
      : undefined,
    corpus: resolve(process.env.CORPUS_PATH || "corpus"),
    web: resolve("dist/web"),
    oidc: issuer
      ? {
          issuer,
          clientId: process.env.OIDC_CLIENT_ID!,
          clientSecret: process.env.OIDC_CLIENT_SECRET,
          label: process.env.OIDC_LABEL || "Organization sign-in",
        }
      : undefined,
  };
}
