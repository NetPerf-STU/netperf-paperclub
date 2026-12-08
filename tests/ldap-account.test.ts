import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { configFromEnv, type Config } from "../src/server/config.ts";
import { Store } from "../src/server/db.ts";
import { createApp } from "../src/server/app.ts";
import { hashPassword, insertUser, sessionCookie } from "../src/server/auth.ts";
import { HttpError } from "../src/server/errors.ts";

const config: Config = {
  origin: "https://paperclub.test",
  database: ":memory:",
  uploadsPath: undefined,
  corpus: "corpus",
  web: "dist/web",
  secure: true,
  registration: "closed",
  localAuth: true,
  ldap: {
    sourceId: "directory-a",
    url: "ldap://directory.test:389",
    baseDN: "ou=people,dc=directory,dc=test",
  },
};
const verify = vi.fn(
  async (_config: unknown, username: string, password: string) => {
    if (password !== "test LDAP proof")
      throw new HttpError(401, "Invalid directory credentials.");
    return {
      uid: username,
      displayName: "Directory Member",
      subject: "entryUUID:" + username,
    };
  },
);
let db: Store;
let app: ReturnType<typeof createApp>;
beforeEach(() => {
  db = new Store(":memory:").migrate();
  verify.mockClear();
  app = createApp(db, config, undefined, verify);
});
afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
});
async function call(
  path: string,
  body?: unknown,
  cookie = "",
  origin = config.origin,
) {
  const response = await app(
    new Request(config.origin + "/api" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        Cookie: cookie,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return {
    status: response.status,
    body: await response.json(),
    cookie: response.headers.get("set-cookie")?.split(";")[0] || "",
  };
}
const valid = { username: "reader", password: "test LDAP proof" };
it("provisions members only from verified LDAP, independent of closed registration or same-named local accounts", async () => {
  const local = insertUser(db, "reader", "Original Member");
  db.run("UPDATE users SET role='admin' WHERE id=?", local.id);
  expect(
    (await call("/auth/register", { ...valid, displayName: "Local" })).status,
  ).toBe(403);
  expect(
    (await call("/auth/ldap", valid, "", "https://unrelated.test")).status,
  ).toBe(403);
  expect((await call("/auth/ldap", { ...valid, password: "" })).status).toBe(
    400,
  );
  expect(verify).not.toHaveBeenCalled();
  expect(
    (await call("/auth/ldap", { ...valid, password: "wrong" })).status,
  ).toBe(401);
  expect(db.all("SELECT * FROM identities")).toHaveLength(0);
  const first = await call("/auth/ldap", valid);
  expect(first.status).toBe(200);
  expect(first.body.user.role).toBe("member");
  expect(first.body.user.id).not.toBe(local.id);
  expect(first.body.user.username).not.toBe("reader");
  expect(db.all("SELECT * FROM local_credentials")).toHaveLength(0);
  db.run(
    "UPDATE users SET display_name='Preferred name' WHERE id=?",
    first.body.user.id,
  );
  expect((await call("/auth/ldap", valid)).body.user).toMatchObject({
    id: first.body.user.id,
    displayName: "Preferred name",
  });
  expect((await call("/auth", undefined, first.cookie)).body).toMatchObject({
    ldap: true,
    ldapLinked: true,
    hasLocalPassword: false,
  });
  db.run("UPDATE users SET disabled=1 WHERE id=?", first.body.user.id);
  expect((await call("/auth/ldap", valid)).status).toBe(403);
  expect((await call("/auth", undefined, first.cookie)).body.user).toBeNull();
  expect(db.all("SELECT * FROM users")).toHaveLength(2);
});
it("retains the original role and ID only after authenticating both the existing account and the directory", async () => {
  const local = insertUser(db, "admin", "Administrator");
  db.run("UPDATE users SET role='admin' WHERE id=?", local.id);
  db.run(
    "INSERT INTO local_credentials VALUES (?,?)",
    local.id,
    await hashPassword("test local proof"),
  );
  const cookie = sessionCookie(db, config, local.id).split(";")[0];
  expect(
    (
      await call("/account/link-ldap", {
        ...valid,
        currentPassword: "test local proof",
      })
    ).status,
  ).toBe(401);
  expect(
    (
      await call(
        "/account/link-ldap",
        { ...valid, currentPassword: "wrong" },
        cookie,
      )
    ).status,
  ).toBe(403);
  expect(verify).not.toHaveBeenCalled();
  expect(
    (
      await call(
        "/account/link-ldap",
        { ...valid, password: "wrong", currentPassword: "test local proof" },
        cookie,
      )
    ).status,
  ).toBe(401);
  expect(db.all("SELECT * FROM identities")).toHaveLength(0);
  expect(
    (
      await call(
        "/account/link-ldap",
        { ...valid, currentPassword: "test local proof" },
        cookie,
      )
    ).status,
  ).toBe(200);
  const res = await call("/auth/ldap", valid);
  expect(res.body.user).toMatchObject({
    id: local.id,
    username: "admin",
    role: "admin",
  });
  expect((await call("/auth", undefined, res.cookie)).body).toMatchObject({
    hasLocalPassword: true,
    ldapLinked: true,
  });
  expect(
    (
      await call(
        "/account/link-ldap",
        { ...valid, username: "another", currentPassword: "test local proof" },
        cookie,
      )
    ).status,
  ).toBe(409);
  db.run("UPDATE users SET require_password_change=1 WHERE id=?", local.id);
  expect((await call("/auth/ldap", valid)).status).toBe(403);
});
it("never lets a second account claim an LDAP identity, and rolls back linking when the local session is revoked during the bind", async () => {
  const local = insertUser(db, "local-user", "Local");
  db.run(
    "INSERT INTO local_credentials VALUES (?,?)",
    local.id,
    await hashPassword("test local proof"),
  );
  const cookie = sessionCookie(db, config, local.id).split(";")[0];
  expect((await call("/auth/ldap", valid)).status).toBe(200);
  expect(
    (
      await call(
        "/account/link-ldap",
        { ...valid, currentPassword: "test local proof" },
        cookie,
      )
    ).status,
  ).toBe(409);
  verify.mockImplementationOnce(async (_cfg, user, _pass) => {
    db.run("DELETE FROM sessions WHERE user_id=?", local.id);
    return { uid: user, subject: "entryUUID:" + user, displayName: user };
  });
  expect(
    (
      await call(
        "/account/link-ldap",
        {
          username: "another",
          password: valid.password,
          currentPassword: "test local proof",
        },
        cookie,
      )
    ).status,
  ).toBe(401);
  expect(db.all("SELECT * FROM identities")).toHaveLength(1);
});
it("uses stable source + verified subject instead of UID for repeat logins", async () => {
  const first = await call("/auth/ldap", valid);
  verify.mockResolvedValueOnce({
    uid: "renamed",
    subject: "entryUUID:reader",
    displayName: "Renamed",
  });
  expect(
    (await call("/auth/ldap", { ...valid, username: "renamed" })).body.user.id,
  ).toBe(first.body.user.id);
  app = createApp(
    db,
    { ...config, ldap: { ...config.ldap!, sourceId: "directory-b" } },
    undefined,
    verify,
  );
  expect((await call("/auth/ldap", valid)).body.user.id).not.toBe(
    first.body.user.id,
  );
});
it("checks the sign-in limiter before contacting the directory", async () => {
  for (let i = 0; i < 12; i++)
    expect(
      (await call("/auth/ldap", { ...valid, password: "bad" })).status,
    ).toBe(401);
  expect((await call("/auth/ldap", valid)).status).toBe(429);
  expect(verify).toHaveBeenCalledTimes(12);
});
it("permits LDAP as the sole configured sign-in method, without opening registration", () => {
  vi.stubEnv("LOCAL_AUTH", "false");
  vi.stubEnv("REGISTRATION", "closed");
  vi.stubEnv("OIDC_ISSUER", "");
  vi.stubEnv("LDAP_URL", "ldap://directory.test:389");
  vi.stubEnv("LDAP_SOURCE_ID", "test-directory");
  vi.stubEnv("LDAP_BASE_DN", "ou=people,dc=example,dc=org");
  vi.stubEnv("LDAP_CA_FILE", "");
  expect(configFromEnv()).toMatchObject({
    ldap: { sourceId: "test-directory" },
    localAuth: false,
    registration: "closed",
  });
  vi.stubEnv("LDAP_SOURCE_ID", "");
  expect(() => configFromEnv()).toThrow("LDAP_SOURCE_ID");
  vi.stubEnv("LDAP_URL", "");
  expect(() => configFromEnv()).toThrow("sign-in method");
});

it("accepts a dedicated plaintext LDAP endpoint and rejects conflicting transports", () => {
  vi.stubEnv("LDAP_SOURCE_ID", "test-directory");
  vi.stubEnv("LDAP_BASE_DN", "ou=people,dc=example,dc=org");
  vi.stubEnv("LDAP_PLAINTEXT_URL", "ldap://directory.test:389");
  vi.stubEnv("LDAP_URL", "");
  expect(configFromEnv().ldap).toMatchObject({
    url: "ldap://directory.test:389",
    plaintext: true,
  });
  vi.stubEnv("LDAP_URL", "ldaps://secure.test");
  expect(() => configFromEnv()).toThrow("LDAP_PLAINTEXT_URL");
  vi.stubEnv("LDAP_URL", "");
  vi.stubEnv("LDAP_PLAINTEXT_URL", "ldaps://secure.test");
  expect(() => configFromEnv()).toThrow("LDAP_PLAINTEXT_URL");
});
