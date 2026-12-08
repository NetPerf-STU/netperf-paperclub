import * as net from "node:net";
import * as tls from "node:tls";
import {
  Client,
  InvalidCredentialsError,
  NoSuchObjectError,
  type Entry,
} from "ldapts";
import { HttpError } from "./errors.ts";

export interface LdapConfig {
  url: string;
  baseDN: string;
  plaintext?: boolean;
  /** PEM-encoded private CA(s); when absent, use Node's default trusted CAs. */
  ca?: string;
}
export interface LdapIdentity {
  subject: string;
  uid: string;
  displayName: string;
}

export function validateLdapUrl(input: string): URL {
  // Never echo the supplied URL: an operator may accidentally include a password.
  const error = () =>
    new Error(
      "LDAP_URL must be an ldap:// or ldaps:// hostname and optional port.",
    );
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw error();
  }
  if (
    !["ldaps:", "ldap:"].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname && url.pathname !== "/") ||
    Number(url.port || 389) <= 0
  )
    throw error();
  return url;
}

const denied = () =>
  new HttpError(401, "Incorrect directory username or password.");
const unavailable = () =>
  new HttpError(
    503,
    "Directory sign-in is unavailable. Contact the administrator or try again later.",
  );
const timeout = 5000;

function attr(entry: Entry, name: string): string {
  const key = Object.keys(entry).find(
    (key) => key.toLowerCase() === name.toLowerCase(),
  );
  const value = key ? entry[key] : undefined;
  return typeof value === "string" ? value.trim() : "";
}

export async function authenticateLdap(
  config: LdapConfig,
  username: string,
  password: string,
): Promise<LdapIdentity> {
  // This allowlist also excludes every metacharacter in LDAP DNs and filters.
  const uid = typeof username === "string" ? username.trim().toLowerCase() : "";
  if (
    !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(uid) ||
    typeof password !== "string" ||
    !password.length ||
    Buffer.byteLength(password) > 1024 ||
    password.includes("\0")
  )
    throw denied();
  const url = validateLdapUrl(config.url);
  const ldapSocket = url.protocol === "ldap:";
  const plaintext = ldapSocket && config.plaintext === true;
  const startTLS = ldapSocket && !plaintext;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = Number(url.port || (ldapSocket ? 389 : 636));
  const dn = `uid=${uid},${config.baseDN}`;
  let plain: net.Socket | undefined;
  let encrypted: tls.TLSSocket | undefined;
  const client = new Client({
    url: url.href,
    connectTimeout: timeout,
    timeout,
    autoRebind: false,
    // ldapts can reconnect if a socket disappears between operations. Allow at
    // most one transport per login so a reconnect can never downgrade StartTLS.
    createConnection() {
      if (!ldapSocket || plain) throw unavailable();
      plain = net.connect({ host, port });
      return plain;
    },
    createSecureConnection() {
      if (encrypted || (startTLS && (!plain || plain.destroyed)))
        throw unavailable();
      encrypted = tls.connect({
        host,
        port,
        ...(startTLS && { socket: plain }),
        minVersion: "TLSv1.2",
        rejectUnauthorized: true,
        ...(config.ca && { ca: config.ca }),
        ...(!net.isIP(host) && { servername: host }),
        checkServerIdentity: (_name, certificate) =>
          tls.checkServerIdentity(host, certificate),
      });
      // ldapts times out LDAP operations but not the upgraded TLS handshake.
      const socket = encrypted;
      const deadline = setTimeout(
        () => socket.destroy(new Error("TLS handshake timed out")),
        timeout,
      );
      socket.once("secureConnect", () => clearTimeout(deadline));
      socket.once("close", () => clearTimeout(deadline));
      return socket;
    },
  });
  try {
    if (startTLS) {
      await client.startTLS();
      if (!encrypted?.authorized || encrypted.destroyed) throw unavailable();
    }
    await client.bind(dn, password);
    if (!client.isBound || (!plaintext && !encrypted?.authorized))
      throw unavailable();
    // Only retrieve this authenticated user's entry, never enumerate members.
    const { searchEntries, searchReferences } = await client.search(dn, {
      scope: "base",
      filter: `(uid=${uid})`,
      sizeLimit: 1,
      timeLimit: 4,
      attributes: [
        "uid",
        "entryUUID",
        "uuid",
        "displayName",
        "first_name",
        "last_name",
        "cn",
      ],
    });
    if (searchReferences.length || searchEntries.length !== 1) throw denied();
    const entry = searchEntries[0];
    if (attr(entry, "uid").toLowerCase() !== uid) throw denied();
    const uuid = (
      attr(entry, "entryUUID") || attr(entry, "uuid")
    ).toLowerCase();
    // Never substitute the mutable/recyclable uid or a display name for identity.
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(uuid))
      throw unavailable();
    const displayName =
      attr(entry, "displayName") ||
      attr(entry, "cn") ||
      [attr(entry, "first_name"), attr(entry, "last_name")]
        .filter(Boolean)
        .join(" ") ||
      uid;
    return { subject: uuid, uid, displayName: displayName.slice(0, 80) };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (
      error instanceof InvalidCredentialsError ||
      error instanceof NoSuchObjectError
    )
      throw denied();
    throw unavailable();
  } finally {
    try {
      await client.unbind();
    } catch {
      /* A closed transport is already unbound. */
    }
    encrypted?.destroy();
    plain?.destroy();
  }
}
