import * as net from "node:net";
import * as tls from "node:tls";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { BerReader, BerWriter } from "ldapts";
import { beforeAll, afterAll, it, expect } from "vitest";
import { authenticateLdap, validateLdapUrl } from "../src/server/ldap.ts";

const baseDN = "ou=people,dc=example,dc=test";
const dn = `uid=reader,${baseDN}`;
const password = "test-directory-password";
const uuid = "8ae00753-20e8-4661-8805-7d4996c5a4c3";
let dir: string, key: string, ca: string;
beforeAll(() => {
  // Ephemeral trust root and key for the loopback-only mock; no private key fixture.
  dir = mkdtempSync(join(tmpdir(), "paperclub-test-ldap-"));
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost",
      "-keyout",
      join(dir, "test.key"),
      "-out",
      join(dir, "test.pem"),
    ],
    { stdio: "ignore" },
  );
  key = readFileSync(join(dir, "test.key"), "utf8");
  ca = readFileSync(join(dir, "test.pem"), "utf8");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function packet(id: number, op: number, write: (w: BerWriter) => void) {
  const w = new BerWriter();
  w.startSequence();
  w.writeInt(id);
  w.startSequence(op);
  write(w);
  w.endSequence();
  w.endSequence();
  return w.buffer;
}
function status(id: number, op: number, code: number) {
  return packet(id, op, (w) => {
    w.writeEnumeration(code);
    w.writeString("");
    w.writeString("");
  });
}

async function directory(
  mode: "ldaps" | "starttls" | "withoutTLS" | "plain",
  task: (url: string, binds: string[]) => Promise<void>,
  idAttribute: "entryUUID" | "uuid" | "missing" = "entryUUID",
) {
  const binds: string[] = [];
  function authenticatedTransport(socket: net.Socket) {
    socket.on("error", () => {});
    socket.on("data", (data: Buffer) => {
      const r = new BerReader(data);
      r.readSequence();
      const id = r.readInt()!;
      switch (r.readSequence()) {
        case 0x60: {
          r.readInt();
          const userDN = r.readString()!;
          binds.push(userDN);
          const ok = userDN === dn && r.readString(0x80) === password;
          socket.write(status(id, 0x61, ok ? 0 : 49));
          break;
        }
        case 0x63: {
          const base = r.readString(),
            scope = r.readEnumeration();
          if (base !== dn || scope !== 0) {
            socket.write(status(id, 0x65, 32));
            break;
          }
          const row = packet(id, 0x64, (w) => {
            w.writeString(dn);
            w.startSequence();
            for (const [name, value] of [
              ["uid", "reader"],
              ["displayname", "张同学"],
              ...(idAttribute === "missing" ? [] : [[idAttribute, uuid]]),
            ]) {
              w.startSequence();
              w.writeString(name);
              w.startSequence(0x31);
              w.writeString(value);
              w.endSequence();
              w.endSequence();
            }
            w.endSequence();
          });
          socket.write(Buffer.concat([row, status(id, 0x65, 0)]));
          break;
        }
        case 0x42:
          socket.end();
          break;
        default:
          socket.destroy();
      }
    });
  }
  const server =
    mode === "ldaps"
      ? tls.createServer({ key, cert: ca }, authenticatedTransport)
      : net.createServer((socket) => {
          if (mode === "plain") return authenticatedTransport(socket);
          socket.on("error", () => {});
          socket.once("data", (data: Buffer) => {
            const r = new BerReader(data);
            r.readSequence();
            const id = r.readInt()!;
            if (
              r.readSequence() !== 0x77 ||
              r.readString(0x80) !== "1.3.6.1.4.1.1466.20037"
            ) {
              binds.push("unexpected cleartext operation");
              socket.destroy();
              return;
            }
            if (mode === "withoutTLS") {
              socket.end(status(id, 0x78, 2));
              return;
            }
            socket.write(status(id, 0x78, 0), () =>
              authenticatedTransport(
                new tls.TLSSocket(socket, {
                  isServer: true,
                  secureContext: tls.createSecureContext({ key, cert: ca }),
                }),
              ),
            );
          });
        });
  const sockets = new Set<net.Socket>();
  server.on("connection", (s) => {
    sockets.add(s);
    s.once("close", () => sockets.delete(s));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as net.AddressInfo).port;
  try {
    await task(
      `${mode === "ldaps" ? "ldaps" : "ldap"}://localhost:${port}`,
      binds,
    );
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise<void>((r) => server.close(() => r()));
  }
}

it.each(["ldaps", "starttls"] as const)(
  "authenticates over %s with certificate and hostname verification",
  async (mode) => {
    await directory(
      mode,
      async (url, binds) => {
        expect(
          await authenticateLdap({ url, baseDN, ca }, "Reader", password),
        ).toEqual({ uid: "reader", subject: uuid, displayName: "张同学" });
        expect(binds).toEqual([dn]);
        await expect(
          authenticateLdap({ url, baseDN, ca }, "reader", "wrong-password"),
        ).rejects.toMatchObject({ status: 401 });
        const afterBadPassword = binds.length;
        await expect(
          authenticateLdap({ url, baseDN }, "reader", password),
        ).rejects.toMatchObject({ status: 503 });
        await expect(
          authenticateLdap(
            { url: url.replace("localhost", "127.0.0.1"), baseDN, ca },
            "reader",
            password,
          ),
        ).rejects.toMatchObject({ status: 503 });
        expect(binds).toHaveLength(afterBadPassword);
      },
      mode === "ldaps" ? "entryUUID" : "uuid",
    );
  },
);

it("requires TLS by default and refuses empty passwords or malformed UIDs", async () => {
  await directory("withoutTLS", async (url, binds) => {
    await expect(
      authenticateLdap({ url, baseDN, ca }, "reader", password),
    ).rejects.toMatchObject({ status: 503 });
    await expect(
      authenticateLdap({ url, baseDN, ca }, "reader", ""),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      authenticateLdap({ url, baseDN, ca }, "x,y", password),
    ).rejects.toMatchObject({ status: 401 });
    expect(binds).toHaveLength(0);
  });
});

it("supports a simple bind on an explicitly configured plaintext directory", async () => {
  await directory("plain", async (url, binds) => {
    const config = { url, baseDN, plaintext: true };
    await expect(authenticateLdap(config, "reader", password)).resolves.toEqual(
      {
        uid: "reader",
        subject: uuid,
        displayName: "张同学",
      },
    );
    await expect(
      authenticateLdap(config, "reader", "bad"),
    ).rejects.toMatchObject({ status: 401 });
    expect(binds).toEqual([dn, dn]);
  });
});

it("does not provision by UID when a directory UUID cannot be read", async () => {
  await directory(
    "ldaps",
    async (url) => {
      await expect(
        authenticateLdap({ url, baseDN, ca }, "reader", password),
      ).rejects.toMatchObject({ status: 503 });
    },
    "missing",
  );
});

it("does not accept credentials or a DN in a server URL", () => {
  for (const url of [
    "http://localhost",
    "ldap://:pw@localhost",
    "ldaps://localhost/dc=net",
    "ldap:///?base=dc%3Dexample",
  ])
    expect(() => validateLdapUrl(url)).toThrow();
});
