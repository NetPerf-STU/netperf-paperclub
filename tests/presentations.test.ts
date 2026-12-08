import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/server/db.ts";
import { createApp } from "../src/server/app.ts";
import { insertUser, sessionCookie } from "../src/server/auth.ts";
import { loadCorpus, syncCorpus } from "../src/server/corpus.ts";
import {
  MAX_SLIDE_BYTES,
  readBoundedBody,
} from "../src/server/presentations.ts";
import type { Config } from "../src/server/config.ts";
import type {
  Presentation,
  ResearchThreadDetail,
} from "../src/shared/types.ts";

const papers = loadCorpus("corpus").slice(0, 3);
const pdf = Buffer.from("%PDF-1.7\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n");
let db: Store, app: ReturnType<typeof createApp>, config: Config, dir: string;
let owner: string, member: string, admin: string, ownerId: string;

function memberCookie(name: string, role = "member") {
  const user = insertUser(db, name, name);
  db.run("UPDATE users SET role=? WHERE id=?", role, user.id);
  return {
    id: user.id,
    cookie: sessionCookie(db, config, user.id).split(";")[0],
  };
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "paperclub-presentations-"));
  config = {
    origin: "http://127.0.0.1:3000",
    database: join(dir, "app.sqlite"),
    corpus: "corpus",
    web: "dist/web",
    secure: false,
    localAuth: true,
    registration: "open",
  };
  db = new Store(config.database).migrate();
  syncCorpus(db, papers);
  const author = memberCookie("author");
  owner = author.cookie;
  ownerId = author.id;
  member = memberCookie("reader").cookie;
  admin = memberCookie("administrator", "admin").cookie;
  app = createApp(db, config);
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
async function call(
  path: string,
  cookie = owner,
  method = "GET",
  body?: unknown,
) {
  const response = await app(
    new Request(`${config.origin}/api${path}`, {
      method,
      headers: {
        Cookie: cookie,
        ...(body === undefined
          ? {}
          : { Origin: config.origin, "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: response.status, data: await response.json() };
}
async function presentation(
  changes: Record<string, unknown> = {},
): Promise<Presentation> {
  const result = await call("/presentations", owner, "POST", {
    title: "Transport protocols",
    date: "2026-11-18",
    presenter: "Researcher",
    kind: "paper",
    ...changes,
  });
  expect(result.status).toBe(201);
  return result.data;
}
async function thread(
  changes: Record<string, unknown> = {},
): Promise<ResearchThreadDetail> {
  const result = await call("/research-threads", owner, "POST", {
    title: "Transport follow-up",
    ...changes,
  });
  expect(result.status).toBe(201);
  return result.data;
}
async function upload(
  item: Presentation,
  overrides: Record<string, string> = {},
  bytes: BodyInit = pdf,
) {
  return app(
    new Request(`${config.origin}/api/presentations/${item.id}/slides`, {
      method: "POST",
      headers: {
        Cookie: owner,
        Origin: config.origin,
        "Content-Type": "application/octet-stream",
        "X-File-Name": encodeURIComponent("研究进展.pdf"),
        "X-Revision": String(item.revision),
        ...overrides,
      },
      body: bytes,
    }),
  );
}
function archiveFiles() {
  try {
    return readdirSync(join(dir, "uploads"), { recursive: true }).filter(
      (name) => String(name).endsWith(".pdf"),
    );
  } catch {
    return [];
  }
}

describe("weekly presentation archive", () => {
  it("requires member access and allows only the author or an admin to edit", async () => {
    expect((await call("/presentations", "")).status).toBe(401);
    expect((await call("/research-threads", "")).status).toBe(401);
    const p = await presentation({
      author: { id: "spoofed" },
      tags: ["RDMA"],
      date: "2099-01-01",
    });
    expect(p.author.id).toBe(ownerId);
    expect(p.revision).toBe(1);
    expect(p.status).toBe("planned");
    expect(p.canEdit).toBe(true);
    expect((await call(`/presentations/${p.id}`, member)).data.canEdit).toBe(
      false,
    );
    expect(
      (
        await call(`/presentations/${p.id}`, member, "PATCH", {
          revision: 1,
          title: "Hijacked",
        })
      ).status,
    ).toBe(403);
    const edited = await call(`/presentations/${p.id}`, owner, "PATCH", {
      revision: 1,
      status: "presented",
      summary: "Reviewed pacing.",
    });
    expect(edited.status).toBe(200);
    expect(edited.data.tags).toEqual(["RDMA"]);
    expect(edited.data.revision).toBe(2);
    const stale = await call(`/presentations/${p.id}`, admin, "PATCH", {
      revision: 1,
      title: "Stale edit",
    });
    expect(stale.status).toBe(409);
    expect(stale.data.code).toBe("revision_conflict");
    expect(
      (
        await call(`/presentations/${p.id}`, admin, "PATCH", {
          revision: 2,
          title: "Corrected title",
        })
      ).status,
    ).toBe(200);
    db.run("UPDATE users SET require_password_change=1 WHERE id=?", ownerId);
    expect((await call("/presentations", owner)).status).toBe(403);
  });

  it("validates metadata and links atomically, without changing paper topic proposals", async () => {
    const base = {
      title: "Slides",
      date: "2026-11-18",
      presenter: "Researcher",
      kind: "paper",
    };
    for (const changes of [
      { date: "2026-02-30" },
      { date: "0000-01-01" },
      { kind: "other" },
      { status: "done" },
      { tags: ["RDMA", "rdma"] },
      { paperIds: ["unknown"] },
      { threadId: "unknown" },
      { referenceUrl: "javascript:alert(1)" },
      { referenceUrl: "https://user:password@example.org" },
      { title: "" },
    ])
      expect(
        (await call("/presentations", owner, "POST", { ...base, ...changes }))
          .status,
      ).toBe(400);
    expect((await call("/presentations")).data.total).toBe(0);
    const p = await presentation({
      paperIds: [papers[0].id],
      tags: ["RDMA"],
      referenceUrl: "https://example.org/paper",
    });
    expect(
      (
        await call(`/presentations/${p.id}`, owner, "PATCH", {
          revision: 1,
          tags: ["Changed"],
          paperIds: ["unknown"],
        })
      ).status,
    ).toBe(400);
    expect((await call(`/presentations/${p.id}`)).data.tags).toEqual(["RDMA"]);
    expect((await call(`/presentations/${p.id}`)).data.revision).toBe(1);
    expect(db.all("SELECT * FROM topic_proposals")).toHaveLength(0);
    expect(db.all("SELECT * FROM paper_topics")).toHaveLength(0);
  });

  it("switches a scheduled talk into paper history at Shanghai midnight without an edit", async () => {
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2026-03-01T15:59:59Z"));
    owner = memberCookie("clockmember").cookie;
    const t = await thread();
    const p = await presentation({
      date: "2026-03-02",
      status: "presented",
      threadId: t.id,
      paperIds: [papers[0].id],
      summary: "Existing notes",
      referenceUrl: "https://example.org/reference",
    });
    const history = () =>
      call(`/presentations?paperId=${papers[0].id}&status=presented`);
    expect(p.status).toBe("planned");
    expect((await history()).data.total).toBe(0);
    expect((await call("/presentations?status=planned")).data.total).toBe(1);

    clock.mockReturnValue(Date.parse("2026-03-01T16:00:00Z"));
    expect((await call(`/presentations/${p.id}`)).data.status).toBe(
      "presented",
    );
    expect((await history()).data.presentations[0].status).toBe("presented");
    expect((await call("/presentations?status=planned")).data.total).toBe(0);
    expect(
      (await call(`/research-threads/${t.id}`)).data.presentations[0].status,
    ).toBe("presented");

    const rescheduled = await call(`/presentations/${p.id}`, owner, "PATCH", {
      revision: p.revision,
      date: "2026-03-03",
    });
    expect(rescheduled.data).toMatchObject({
      status: "planned",
      summary: "Existing notes",
      referenceUrl: p.referenceUrl,
      threadId: t.id,
    });
    expect((await history()).data.total).toBe(0);
  });

  it("combines archive filters and searches tags, papers, and research topics", async () => {
    const t = await thread({ description: "Investigate network bottlenecks" });
    const first = await presentation({
      title: "First paper",
      date: "2006-11-04",
      status: "presented",
      tags: ["RDMA"],
      paperIds: [papers[0].id],
      threadId: t.id,
    });
    const second = await presentation({
      title: "Second paper",
      date: "2006-11-11",
      status: "presented",
      tags: ["QUIC"],
      paperIds: [papers[1].id],
    });
    const third = await presentation({
      title: "Packet capture",
      kind: "technical",
      date: "2006-11-18",
      presenter: "Another person",
      tags: ["RDMA"],
    });
    expect(
      (await call("/presentations")).data.presentations.map(
        (p: Presentation) => p.id,
      ),
    ).toEqual([third.id, second.id, first.id]);
    for (const query of [
      "kind=paper&tag=rdma&status=presented",
      `paperId=${papers[0].id}`,
      `threadId=${t.id}`,
      "dateFrom=2006-11-01&dateTo=2006-11-05&presenter=search",
      `q=${encodeURIComponent(papers[0].title)}`,
      `q=${encodeURIComponent(t.title)}`,
      "q=network%20bottlenecks&status=presented",
    ]) {
      const result = (await call(`/presentations?${query}`)).data;
      expect(result.presentations.map((p: Presentation) => p.id)).toEqual([
        first.id,
      ]);
      expect(result.total).toBe(1);
    }
    expect((await call("/presentations?q=rdma")).data.total).toBe(2);
    expect(
      (await call("/presentations?q=2006-11-11")).data.presentations[0].id,
    ).toBe(second.id);
    expect((await call("/presentations?kind=invalid")).status).toBe(400);
    expect((await call("/presentations?dateFrom=2006-13-01")).status).toBe(400);
    expect((await call("/presentations")).data.tags).toEqual(["QUIC", "RDMA"]);
  });

  it("paginates without losing records", async () => {
    for (let i = 0; i < 53; i++) await presentation({ title: `Session ${i}` });
    const first = (await call("/presentations")).data;
    const next = (await call("/presentations?offset=50")).data;
    expect(first.total).toBe(53);
    expect(first.presentations).toHaveLength(50);
    expect(next.presentations).toHaveLength(3);
    expect(
      new Set(
        [...first.presentations, ...next.presentations].map(
          (p: Presentation) => p.id,
        ),
      ).size,
    ).toBe(53);
  });

  it("archives a member's file atomically, independently of talk type and status", async () => {
    const send = (name: string, contents: BodyInit, cookie = owner) =>
      app(
        new Request(config.origin + "/api/presentations/upload-file", {
          method: "POST",
          headers: {
            Origin: config.origin,
            Cookie: cookie,
            "Content-Type": "application/octet-stream",
            "X-File-Name": encodeURIComponent(name),
          },
          body: contents,
        }),
      );
    expect((await send("notes.md", "# Hello", "")).status).toBe(401);
    expect((await send("notes.md", Buffer.from([0xff]))).status).toBe(415);
    expect((await send("notes.txt", "binary\0")).status).toBe(415);
    expect((await send("notes.docx", pdf)).status).toBe(415);
    expect((await send("notes.md", "")).status).toBe(400);
    expect((await call("/presentations")).data.total).toBe(0);
    const content = "# 组会记录\n";
    const response = await send("研读笔记.md", content);
    expect(response.status).toBe(201);
    const entry: Presentation = await response.json();
    expect(entry).toMatchObject({
      fileOnly: true,
      title: "研读笔记",
      presenter: "author",
      author: { id: ownerId },
      revision: 1,
      slides: [{ name: "研读笔记.md", version: 1 }],
    });
    for (const filter of [
      "kind=paper",
      "kind=technical",
      "status=presented",
      "status=planned",
    ]) {
      expect((await call(`/presentations?${filter}`)).data.total).toBe(0);
    }
    expect((await call("/presentations?kind=file")).data.total).toBe(1);
    const download = await app(
      new Request(config.origin + entry.slides[0].url, {
        headers: { Cookie: member },
      }),
    );
    expect(await download.text()).toBe(content);
    expect(download.headers.get("Content-Disposition")).toMatch(/^attachment;/);
    expect(download.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(
      (
        await call(`/presentations/${entry.id}`, owner, "PATCH", {
          revision: 1,
          title: "Meeting notes",
        })
      ).data.fileOnly,
    ).toBe(true);
    expect(
      (
        await call(`/presentations/${entry.id}`, owner, "PATCH", {
          revision: 2,
          kind: "paper",
          status: "presented",
        })
      ).data.fileOnly,
    ).toBe(false);
    expect(
      (await call("/presentations?kind=paper&status=presented")).data.total,
    ).toBe(1);
  });

  it("rolls back a new file entry and its staged file if the attachment cannot be committed", async () => {
    db.db.exec(
      "CREATE TRIGGER abort_first_version BEFORE INSERT ON slide_versions BEGIN SELECT RAISE(ABORT,'test'); END",
    );
    const req = new Request(config.origin + "/api/presentations/upload-file", {
      method: "POST",
      headers: {
        Cookie: owner,
        Origin: config.origin,
        "X-File-Name": "slides.pdf",
      },
      body: pdf,
    });
    expect((await app(req)).status).toBe(500);
    expect((await call("/presentations")).data.total).toBe(0);
    expect(archiveFiles()).toHaveLength(0);
  });

  it("stores slides durably outside the web root and requires a session to download", async () => {
    const p = await presentation();
    const uploaded = await upload(p, { "Content-Type": "text/html" });
    expect(uploaded.status).toBe(201);
    const updated: Presentation = await uploaded.json();
    expect(updated.revision).toBe(2);
    expect(updated.slides[0]).toMatchObject({
      name: "研究进展.pdf",
      size: pdf.length,
      mediaType: "application/pdf",
    });
    expect(archiveFiles()).toHaveLength(1);
    expect(JSON.stringify(updated)).not.toContain("storage_path");
    db.close();
    db = new Store(config.database).migrate();
    syncCorpus(db, papers.slice(1));
    app = createApp(db, config);
    const url = `${config.origin}${updated.slides[0].url}`;
    expect((await app(new Request(url))).status).toBe(401);
    const downloaded = await app(
      new Request(url, { headers: { Cookie: member } }),
    );
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get("Content-Type")).toBe("application/pdf");
    expect(downloaded.headers.get("Content-Disposition")).toContain(
      "attachment;",
    );
    expect(downloaded.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(pdf);
    expect((await call(`/presentations/${p.id}`)).data.slides).toHaveLength(1);
    const wrongParent = url.replace(p.id, "other");
    expect(
      (await app(new Request(wrongParent, { headers: { Cookie: member } })))
        .status,
    ).toBe(404);
  });

  it("rejects upload origin, permission, stale revision, unsafe filename, and oversized requests", async () => {
    const p = await presentation();
    for (const [headers, expected] of [
      [{ Cookie: "" }, 401],
      [{ Cookie: member }, 403],
      [{ Origin: "https://other.example" }, 403],
      [{ "Sec-Fetch-Site": "same-site" }, 403],
      [{ "X-Revision": "0" }, 409],
      [{ "X-Revision": "wrong" }, 400],
      [{ "X-File-Name": "..%2Foutside.pdf" }, 400],
      [{ "X-File-Name": "%0d%0aevil.pdf" }, 400],
      [{ "X-File-Name": "slides.html" }, 415],
      [{ "Content-Length": String(MAX_SLIDE_BYTES + 1) }, 413],
    ] as [Record<string, string>, number][])
      expect((await upload(p, headers)).status).toBe(expected);
    expect((await upload(p, {}, "<script>not a PDF</script>")).status).toBe(
      415,
    );
    expect(
      (
        await upload(
          p,
          { "X-File-Name": "slides.pptx" },
          "PK\u0003\u0004ordinary zip",
        )
      ).status,
    ).toBe(415);
    expect((await upload(p, {}, "")).status).toBe(400);
    expect(archiveFiles()).toHaveLength(0);
    expect((await call(`/presentations/${p.id}`)).data.revision).toBe(1);
    const result = await upload(p);
    expect(result.status).toBe(201);
    expect((await upload(p)).status).toBe(409);
    expect(archiveFiles()).toHaveLength(1);
  });

  it("checks upload authentication before consuming a request stream", async () => {
    const p = await presentation();
    for (const cookie of ["", member]) {
      let reads = 0;
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            reads++;
            controller.enqueue(pdf);
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      const request = new Request(
        `${config.origin}/api/presentations/${p.id}/slides`,
        {
          method: "POST",
          headers: {
            Cookie: cookie,
            Origin: config.origin,
            "X-Revision": "1",
            "X-File-Name": "slides.pdf",
          },
          body,
          duplex: "half",
        } as RequestInit & { duplex: "half" },
      );
      expect((await app(request)).status).toBe(cookie ? 403 : 401);
      expect(reads).toBe(0);
      expect(request.bodyUsed).toBe(false);
    }
    const oversized = new Request(config.origin, {
      method: "POST",
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(Buffer.alloc(4));
          controller.enqueue(Buffer.alloc(4));
          controller.close();
        },
      }),
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    await expect(readBoundedBody(oversized, 6)).rejects.toMatchObject({
      status: 413,
    });
  });

  it("cleans the staged file if the presentation changes while an upload is read", async () => {
    const p = await presentation();
    const request = new Request(
      `${config.origin}/api/presentations/${p.id}/slides`,
      {
        method: "POST",
        headers: {
          Cookie: owner,
          Origin: config.origin,
          "X-Revision": "1",
          "X-File-Name": "slides.pdf",
        },
        body: new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              db.run(
                "UPDATE presentations SET revision=revision+1 WHERE id=?",
                p.id,
              );
              controller.enqueue(pdf);
              controller.close();
            },
          },
          { highWaterMark: 0 },
        ),
        duplex: "half",
      } as RequestInit & { duplex: "half" },
    );
    expect((await app(request)).status).toBe(409);
    expect(archiveFiles()).toHaveLength(0);
    expect(db.all("SELECT * FROM presentation_slides")).toHaveLength(0);
  });
});

describe("research topic follow-up", () => {
  it("connects successive paper and technical talks with shared progress and open questions", async () => {
    const t = await thread({
      description: "Understand congestion",
      progress: "Read the first paper",
      openQuestions: "Does this generalize?",
    });
    const later = await presentation({
      threadId: t.id,
      date: "2026-11-25",
      kind: "technical",
      title: "Implementation experiments",
    });
    const first = await presentation({
      threadId: t.id,
      date: "2026-11-18",
      paperIds: [papers[0].id],
      status: "presented",
    });
    const update = await call(
      `/research-threads/${t.id}/updates`,
      member,
      "POST",
      { body: "Reproduced the baseline; next test a bursty workload." },
    );
    expect(update.status).toBe(201);
    expect(update.data.presentations.map((p: Presentation) => p.id)).toEqual([
      first.id,
      later.id,
    ]);
    expect(update.data.presentationCount).toBe(2);
    expect(update.data.updates[0].author.username).toBe("reader");
    expect(update.data.openQuestions).toBe("Does this generalize?");
    expect(update.data.revision).toBe(1);
    const changed = await call(`/research-threads/${t.id}`, owner, "PATCH", {
      revision: 1,
      progress: "Baseline reproduced",
      openQuestions: "Bursty workloads remain untested",
      status: "paused",
    });
    expect(changed.status).toBe(200);
    expect(changed.data.revision).toBe(2);
    expect(changed.data.updates).toHaveLength(1);
    expect(
      (await call("/research-threads", member)).data.threads[0],
    ).toMatchObject({
      id: t.id,
      canEdit: false,
      presentationCount: 2,
      status: "paused",
    });
    expect(
      (
        await call(`/presentations/${later.id}`, owner, "PATCH", {
          revision: 1,
          threadId: null,
        })
      ).status,
    ).toBe(200);
    expect(
      (await call(`/research-threads/${t.id}`)).data.presentationCount,
    ).toBe(1);
  });

  it("enforces ownership and optimistic revisions while allowing member updates", async () => {
    const t = await thread();
    expect(
      (
        await call(`/research-threads/${t.id}`, member, "PATCH", {
          revision: 1,
          progress: "Overwritten",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(`/research-threads/${t.id}`, admin, "PATCH", {
          revision: 1,
          status: "completed",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call(`/research-threads/${t.id}`, owner, "PATCH", {
          revision: 1,
          status: "active",
        })
      ).data.code,
    ).toBe("revision_conflict");
    expect(
      (
        await call(`/research-threads/${t.id}/updates`, "", "POST", {
          body: "Anonymous",
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await call(`/research-threads/${t.id}/updates`, member, "POST", {
          body: " ",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call("/research-threads/missing/updates", member, "POST", {
          body: "No thread",
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call(`/research-threads/${t.id}/updates`, member, "POST", {
          body: "A new result worth reopening",
        })
      ).status,
    ).toBe(201);
  });
});

async function download(url: string, cookie = owner) {
  return app(
    new Request(`${config.origin}${url}`, { headers: { Cookie: cookie } }),
  );
}
async function attached(p: Presentation, name = "deck.pdf", data = pdf) {
  const response = await upload(
    p,
    { "X-File-Name": encodeURIComponent(name) },
    data,
  );
  expect(response.status).toBe(201);
  return (await response.json()) as Presentation;
}
async function current(id: string) {
  return (await call(`/presentations/${id}`)).data as Presentation;
}

describe("presentation maintenance and history", () => {
  it("keeps immutable upload history with stable IDs and restores content as a new version", async () => {
    let p = await attached(await presentation());
    const slideId = p.slides[0].id,
      original = p.slides[0].versions[0];
    const ppt = Buffer.concat([
      Buffer.from("d0cf11e0a1b11ae1", "hex"),
      Buffer.from("a revised presentation"),
    ]);
    const replaced = await upload(
      p,
      { "X-File-Name": "revised.ppt", "X-Replace-Slide-Id": slideId },
      ppt,
    );
    expect(replaced.status).toBe(201);
    p = await replaced.json();
    expect(p.slides).toHaveLength(1);
    expect(p.slides[0]).toMatchObject({
      id: slideId,
      name: "revised.ppt",
      version: 2,
    });
    expect(p.slides[0].versions.map((v) => v.version)).toEqual([2, 1]);
    expect(
      Buffer.from(await (await download(p.slides[0].url)).arrayBuffer()),
    ).toEqual(ppt);
    const old = await download(original.url);
    expect(old.headers.get("Content-Type")).toBe("application/pdf");
    expect(old.headers.get("Content-Disposition")).toContain("deck.pdf");
    expect(Buffer.from(await old.arrayBuffer())).toEqual(pdf);
    const restored = await call(
      `${original.url.replace("/api", "")}/restore`,
      owner,
      "POST",
      { revision: p.revision },
    );
    expect(restored.status).toBe(200);
    p = restored.data;
    expect(p.slides[0]).toMatchObject({
      id: slideId,
      name: "deck.pdf",
      version: 3,
    });
    expect(p.slides[0].versions.map((v) => v.version)).toEqual([3, 2, 1]);
    expect(
      Buffer.from(await (await download(p.slides[0].url)).arrayBuffer()),
    ).toEqual(pdf);
    expect(
      Buffer.from(
        await (await download(p.slides[0].versions[1].url)).arrayBuffer(),
      ),
    ).toEqual(ppt);
    expect(
      (
        await call(
          `${original.url.replace("/api", "")}/restore`,
          owner,
          "POST",
          { revision: p.revision - 1 },
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await call(
          `${original.url.replace("/api", "")}/restore`,
          member,
          "POST",
          { revision: p.revision },
        )
      ).status,
    ).toBe(403);
  });

  it("renames and moves files atomically with both owners and revisions checked", async () => {
    let source = await attached(await presentation());
    const slideId = source.slides[0].id,
      oldUrl = source.slides[0].url,
      oldVersionUrl = source.slides[0].versions[0].url;
    const targetResult = await call("/presentations", member, "POST", {
      title: "Reader session",
      date: "2026-11-25",
      presenter: "Reader",
      kind: "technical",
    });
    let target: Presentation = targetResult.data;
    const path = `/presentations/${source.id}/slides/${slideId}`;
    const move = {
      revision: source.revision,
      targetPresentationId: target.id,
      targetRevision: target.revision,
    };
    expect((await call(path, owner, "PATCH", move)).status).toBe(403);
    expect((await call(path, member, "PATCH", move)).status).toBe(403);
    expect(
      (await call(path, admin, "PATCH", { ...move, targetRevision: 0 })).data
        .code,
    ).toBe("revision_conflict");
    expect((await current(source.id)).slides).toHaveLength(1);
    expect((await current(target.id)).slides).toHaveLength(0);
    expect(
      (await call(path, admin, "PATCH", { ...move, name: "../escape.pdf" }))
        .status,
    ).toBe(400);
    expect(
      (await call(path, admin, "PATCH", { ...move, name: "wrong.pptx" }))
        .status,
    ).toBe(400);
    const moved = await call(path, admin, "PATCH", {
      ...move,
      name: "corrected.pdf",
    });
    expect(moved.status).toBe(200);
    source = moved.data.source;
    target = moved.data.target;
    expect(source.slides).toHaveLength(0);
    expect(target.slides[0]).toMatchObject({
      id: slideId,
      name: "corrected.pdf",
      version: 1,
    });
    expect(source.revision).toBe(move.revision + 1);
    expect(target.revision).toBe(move.targetRevision + 1);
    expect((await download(oldUrl)).status).toBe(404);
    expect((await download(oldVersionUrl)).status).toBe(404);
    expect(
      (await download(target.slides[0].versions[0].url, member)).status,
    ).toBe(200);
    const targetPath = `/presentations/${target.id}/slides/${slideId}`;
    expect(
      (
        await call(targetPath, owner, "PATCH", {
          revision: target.revision,
          name: "lost-access.pdf",
        })
      ).status,
    ).toBe(403);
    const renamed = await call(targetPath, member, "PATCH", {
      revision: target.revision,
      name: "final.pdf",
    });
    expect(renamed.status).toBe(200);
    expect(renamed.data.source.id).toBe(target.id);
    expect(renamed.data.target.slides[0].name).toBe("final.pdf");
    expect(
      (await call("/presentations?editable=1", owner)).data.presentations.map(
        (p: Presentation) => p.id,
      ),
    ).toEqual([source.id]);
    expect(
      (await call("/presentations?editable=1", member)).data.presentations.map(
        (p: Presentation) => p.id,
      ),
    ).toEqual([target.id]);
  });

  it("keeps per-file trash separate from parent trash and rejects all deleted downloads", async () => {
    let p = await attached(await attached(await presentation()), "other.pdf");
    const first = p.slides.find((s) => s.name === "deck.pdf")!;
    const other = p.slides.find((s) => s.name === "other.pdf")!;
    const filePath = `/presentations/${p.id}/slides/${first.id}`;
    expect(
      (await call(filePath, member, "DELETE", { revision: p.revision })).status,
    ).toBe(403);
    p = (await call(filePath, owner, "DELETE", { revision: p.revision })).data;
    expect(p.slides).toHaveLength(1);
    expect(p.trashedSlides[0].id).toBe(first.id);
    expect(
      (await call(`/presentations/${p.id}`, member)).data.trashedSlides,
    ).toEqual([]);
    expect((await download(first.url)).status).toBe(404);
    expect((await download(first.versions[0].url)).status).toBe(404);
    const deleted = await call(`/presentations/${p.id}`, owner, "DELETE", {
      revision: p.revision,
    });
    expect(deleted.status).toBe(200);
    p = deleted.data;
    expect(p.deletedAt).toBeTypeOf("number");
    expect((await call(`/presentations/${p.id}`)).status).toBe(404);
    expect((await call("/presentations")).data.total).toBe(0);
    expect(
      (await call("/presentations?trash=1")).data.presentations[0].id,
    ).toBe(p.id);
    expect((await call("/presentations?trash=1", member)).data.total).toBe(0);
    expect((await call("/presentations?trash=1", admin)).data.total).toBe(1);
    expect((await download(other.url)).status).toBe(404);
    expect(
      (
        await call(`${filePath}/restore`, owner, "POST", {
          revision: p.revision,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call(`/presentations/${p.id}/restore`, member, "POST", {
          revision: p.revision,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(`/presentations/${p.id}/restore`, owner, "POST", {
          revision: p.revision - 1,
        })
      ).status,
    ).toBe(409);
    p = (
      await call(`/presentations/${p.id}/restore`, owner, "POST", {
        revision: p.revision,
      })
    ).data;
    expect(p.slides.map((s) => s.id)).toEqual([other.id]);
    expect(p.trashedSlides.map((s) => s.id)).toEqual([first.id]);
    expect((await download(first.url)).status).toBe(404);
    expect((await download(other.url)).status).toBe(200);
    p = (
      await call(`${filePath}/restore`, owner, "POST", { revision: p.revision })
    ).data;
    expect(p.slides).toHaveLength(2);
    expect((await download(first.url)).status).toBe(200);
    expect(archiveFiles()).toHaveLength(2);
  });

  it("rejects active duplicate names on upload, rename, move, and restore", async () => {
    let p = await attached(await presentation());
    const first = p.slides[0];
    expect((await upload(p, { "X-File-Name": "DECK.PDF" })).status).toBe(409);
    p = await attached(p, "other.pdf");
    const other = p.slides.find((s) => s.name === "other.pdf")!;
    expect(
      (
        await call(
          `/presentations/${p.id}/slides/${other.id}`,
          owner,
          "PATCH",
          { revision: p.revision, name: "Deck.pdf" },
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await upload(p, {
          "X-File-Name": "DECK.pdf",
          "X-Replace-Slide-Id": other.id,
        })
      ).status,
    ).toBe(409);
    const target = await attached(await presentation(), "deck.PDF");
    expect(
      (
        await call(
          `/presentations/${p.id}/slides/${first.id}`,
          owner,
          "PATCH",
          {
            revision: p.revision,
            targetPresentationId: target.id,
            targetRevision: target.revision,
          },
        )
      ).status,
    ).toBe(409);
    p = (
      await call(`/presentations/${p.id}/slides/${first.id}`, owner, "DELETE", {
        revision: p.revision,
      })
    ).data;
    p = await attached(p, "DECK.pdf");
    expect(
      (
        await call(
          `/presentations/${p.id}/slides/${first.id}/restore`,
          owner,
          "POST",
          { revision: p.revision },
        )
      ).data.code,
    ).toBe("duplicate_slide_name");
    expect(p.trashedSlides).toHaveLength(1);
  });

  it("counts only active files toward capacity and permits replacement at capacity", async () => {
    let p = await presentation();
    for (let i = 0; i < 20; i++) p = await attached(p, `deck-${i}.pdf`);
    expect((await upload(p, { "X-File-Name": "overflow.pdf" })).status).toBe(
      409,
    );
    const first = p.slides[0];
    const replaced = await upload(p, {
      "X-File-Name": first.name,
      "X-Replace-Slide-Id": first.id,
    });
    expect(replaced.status).toBe(201);
    p = await replaced.json();
    const source = await attached(await presentation());
    expect(
      (
        await call(
          `/presentations/${source.id}/slides/${source.slides[0].id}`,
          owner,
          "PATCH",
          {
            revision: source.revision,
            targetPresentationId: p.id,
            targetRevision: p.revision,
          },
        )
      ).status,
    ).toBe(409);
    p = (
      await call(`/presentations/${p.id}/slides/${first.id}`, owner, "DELETE", {
        revision: p.revision,
      })
    ).data;
    p = await attached(p, "newcomer.pdf");
    expect(
      (
        await call(
          `/presentations/${p.id}/slides/${first.id}/restore`,
          owner,
          "POST",
          { revision: p.revision },
        )
      ).status,
    ).toBe(409);
    expect((await current(p.id)).slides).toHaveLength(20);
  });

  it("retains the previous blob when replacement loses permission or races a move", async () => {
    let p = await attached(await presentation());
    const first = p.slides[0];
    const target = await presentation();
    for (const change of ["move", "disable"] as const) {
      let changed = false;
      const request = new Request(
        `${config.origin}/api/presentations/${p.id}/slides`,
        {
          method: "POST",
          headers: {
            Cookie: owner,
            Origin: config.origin,
            "X-Revision": String(p.revision),
            "X-File-Name": "new.pdf",
            "X-Replace-Slide-Id": first.id,
          },
          body: new ReadableStream<Uint8Array>(
            {
              async pull(controller) {
                changed = true;
                if (change === "move") {
                  const moved = await call(
                    `/presentations/${p.id}/slides/${first.id}`,
                    owner,
                    "PATCH",
                    {
                      revision: p.revision,
                      targetPresentationId: target.id,
                      targetRevision: target.revision,
                    },
                  );
                  expect(moved.status).toBe(200);
                } else
                  db.run("UPDATE users SET disabled=1 WHERE id=?", ownerId);
                controller.enqueue(pdf);
                controller.close();
              },
            },
            { highWaterMark: 0 },
          ),
          duplex: "half",
        } as RequestInit & { duplex: "half" },
      );
      expect((await app(request)).status).toBe(change === "move" ? 409 : 401);
      expect(changed).toBe(true);
      db.run("UPDATE users SET disabled=0 WHERE id=?", ownerId);
      expect(db.all("SELECT * FROM slide_versions")).toHaveLength(1);
      expect(archiveFiles()).toHaveLength(1);
      p = await current(target.id);
    }
    expect(
      Buffer.from(await (await download(p.slides[0].url)).arrayBuffer()),
    ).toEqual(pdf);
  });

  it("preserves thread relationships and individual update trash across parent restoration", async () => {
    let t = await thread();
    let p = await presentation({ threadId: t.id });
    const added = await call(
      `/research-threads/${t.id}/updates`,
      owner,
      "POST",
      { body: "Original investigation" },
    );
    const update = added.data.updates[0];
    t = (
      await call(
        `/research-threads/${t.id}/updates/${update.id}`,
        owner,
        "DELETE",
        { revision: update.revision },
      )
    ).data;
    const deleted = await call(`/research-threads/${t.id}`, owner, "DELETE", {
      revision: t.revision,
    });
    expect(deleted.status).toBe(200);
    t = deleted.data;
    expect((await call(`/research-threads/${t.id}`)).status).toBe(404);
    expect((await call("/research-threads")).data.threads).toEqual([]);
    expect((await call("/research-threads?trash=1")).data.threads[0].id).toBe(
      t.id,
    );
    expect(
      (await call("/research-threads?trash=1", member)).data.threads,
    ).toEqual([]);
    p = await current(p.id);
    expect(p.threadId).toBe(t.id);
    expect(p.threadDeleted).toBe(true);
    expect(
      (
        await call(`/presentations/${p.id}`, owner, "PATCH", {
          revision: p.revision,
          summary: "Retain the original topic link",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call("/presentations", owner, "POST", {
          title: "Invalid topic",
          date: "2026-11-18",
          presenter: "Owner",
          kind: "paper",
          threadId: t.id,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call(
          `/research-threads/${t.id}/updates/${update.id}/restore`,
          owner,
          "POST",
          { revision: 2 },
        )
      ).status,
    ).toBe(404);
    const restored = await call(
      `/research-threads/${t.id}/restore`,
      owner,
      "POST",
      { revision: t.revision },
    );
    expect(restored.status).toBe(200);
    expect(restored.data.presentations[0].id).toBe(p.id);
    expect(restored.data.updates).toHaveLength(0);
    expect(restored.data.trashedUpdates[0].id).toBe(update.id);
    expect((await current(p.id)).threadDeleted).toBe(false);
  });

  it("limits progress edits to the update author or admin, including restore and stale edits", async () => {
    const t = await thread();
    const added = await call(
      `/research-threads/${t.id}/updates`,
      member,
      "POST",
      { body: "Member result" },
    );
    const update = added.data.updates[0],
      path = `/research-threads/${t.id}/updates/${update.id}`;
    expect(update).toMatchObject({
      revision: 1,
      canEdit: true,
      deletedAt: null,
    });
    expect(update.updatedAt).toBe(update.createdAt);
    expect(
      (
        await call(path, owner, "PATCH", {
          revision: 1,
          body: "Owner overwrite",
        })
      ).status,
    ).toBe(403);
    expect((await call(path, owner, "DELETE", { revision: 1 })).status).toBe(
      403,
    );
    expect(
      (
        await call(path, member, "PATCH", {
          revision: 1,
          body: "Refined result",
        })
      ).data.updates[0].revision,
    ).toBe(2);
    expect(
      (await call(path, member, "PATCH", { revision: 1, body: "Stale result" }))
        .status,
    ).toBe(409);
    const deleted = await call(path, admin, "DELETE", { revision: 2 });
    expect(deleted.data.updates).toHaveLength(0);
    expect(deleted.data.trashedUpdates[0].revision).toBe(3);
    expect(
      (await call(`/research-threads/${t.id}`, owner)).data.trashedUpdates,
    ).toEqual([]);
    expect(
      (await call(`${path}/restore`, owner, "POST", { revision: 3 })).status,
    ).toBe(403);
    const restored = await call(`${path}/restore`, member, "POST", {
      revision: 3,
    });
    expect(restored.data.updates[0]).toMatchObject({
      body: "Refined result",
      revision: 4,
      deletedAt: null,
    });
    expect(
      (await call(path, member, "PATCH", { revision: 4, body: "" })).status,
    ).toBe(400);
    expect((await call(path, member, "DELETE", { revision: 3 })).status).toBe(
      409,
    );
  });

  it("migrates legacy same-name slides and progress without losing files or relationships", async () => {
    const legacyDir = join(dir, "legacy"),
      migrations = join(legacyDir, "migrations");
    mkdirSync(migrations, { recursive: true });
    for (const name of readdirSync("db/migrations").filter(
      (name) => name.endsWith(".sql") && name < "006",
    ))
      copyFileSync(join("db/migrations", name), join(migrations, name));
    const legacyConfig = { ...config, database: join(legacyDir, "app.sqlite") };
    const legacy = new Store(legacyConfig.database).migrate(migrations);
    try {
      const person = insertUser(legacy, "legacy", "Legacy user");
      legacy.run(
        "INSERT INTO research_threads(id,author_id,title,created_at,updated_at) VALUES (?,?,?,?,?)",
        "old-thread",
        person.id,
        "Original topic",
        100,
        100,
      );
      legacy.run(
        "INSERT INTO presentations(id,author_id,title,date,presenter,kind,thread_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
        "old-talk",
        person.id,
        "Original talk",
        "2025-12-01",
        "Legacy",
        "paper",
        "old-thread",
        100,
        100,
      );
      legacy.run(
        "INSERT INTO research_updates(id,thread_id,author_id,body,created_at) VALUES (?,?,?,?,?)",
        "old-update",
        "old-thread",
        person.id,
        "Earlier progress",
        150,
      );
      mkdirSync(join(legacyDir, "uploads"), { recursive: true });
      for (const id of ["old-a", "old-b"]) {
        legacy.run(
          "INSERT INTO presentation_slides(id,presentation_id,name,storage_path,media_type,size,created_at) VALUES (?,?,?,?,?,?,?)",
          id,
          "old-talk",
          "duplicate.pdf",
          `${id}.pdf`,
          "application/pdf",
          pdf.length,
          100,
        );
        writeFileSync(join(legacyDir, "uploads", `${id}.pdf`), pdf);
      }
      legacy.migrate();
      const legacyApp = createApp(legacy, legacyConfig),
        cookie = sessionCookie(legacy, legacyConfig, person.id).split(";")[0];
      const p: Presentation = await (
        await legacyApp(
          new Request(`${config.origin}/api/presentations/old-talk`, {
            headers: { Cookie: cookie },
          }),
        )
      ).json();
      expect(p.threadId).toBe("old-thread");
      expect(p.slides).toHaveLength(2);
      for (const slide of p.slides) {
        expect(slide.version).toBe(1);
        expect(slide.versions).toHaveLength(1);
        const response = await legacyApp(
          new Request(`${config.origin}${slide.versions[0].url}`, {
            headers: { Cookie: cookie },
          }),
        );
        expect(Buffer.from(await response.arrayBuffer())).toEqual(pdf);
      }
      const old = legacy.get<{ revision: number; updated_at: number }>(
        "SELECT revision,updated_at FROM research_updates WHERE id='old-update'",
      );
      expect(old).toEqual({ revision: 1, updated_at: 150 });
      legacy.run("DELETE FROM presentations WHERE id='old-talk'");
      expect(legacy.all("SELECT * FROM slide_versions")).toHaveLength(0);
    } finally {
      legacy.close();
    }
  });
});
