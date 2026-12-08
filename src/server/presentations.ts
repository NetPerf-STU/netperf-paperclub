import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, realpath, unlink } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import type { SQLInputValue } from "node:sqlite";
import type {
  Presentation,
  PresentationList,
  ResearchThread,
  ResearchThreadDetail,
  ResearchUpdate,
  SlideAttachment,
  SlideVersion,
  User,
} from "../shared/types.ts";
import { currentUser } from "./auth.ts";
import type { Config } from "./config.ts";
import type { Store } from "./db.ts";
import { check, HttpError, ids, text } from "./errors.ts";

export const MAX_SLIDE_BYTES = 50 * 1024 * 1024;
const PAGE_SIZE = 50;
const MAX_SLIDES = 20;
const clubCalendar = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
});
const clubToday = () => clubCalendar.format(new Date(Date.now()));
type AuthoredRow = {
  id: string;
  author_id: string;
  username: string;
  display_name: string;
  revision: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
};
type PresentationRow = AuthoredRow & {
  file_only: number;
  title: string;
  date: string;
  presenter: string;
  kind: Presentation["kind"];
  summary: string;
  reference_url: string;
  thread_id: string | null;
};
type ThreadRow = AuthoredRow & {
  title: string;
  description: string;
  status: ResearchThread["status"];
  progress: string;
  open_questions: string;
};
type SlideRow = {
  id: string;
  presentation_id: string;
  name: string;
  storage_path: string;
  media_type: string;
  size: number;
  created_at: number;
  deleted_at: number | null;
  version: number;
};
type VersionRow = Omit<SlideRow, "presentation_id" | "deleted_at"> & {
  slide_id: string;
};

function toSlide(db: Store, row: SlideRow): SlideAttachment {
  const url = `/api/presentations/${row.presentation_id}/slides/${row.id}`;
  return {
    id: row.id,
    name: row.name,
    size: row.size,
    mediaType: row.media_type,
    createdAt: row.created_at,
    deletedAt: row.deleted_at,
    version: row.version,
    url,
    versions: db
      .all<VersionRow>(
        "SELECT * FROM slide_versions WHERE slide_id=? ORDER BY version DESC",
        row.id,
      )
      .map((version): SlideVersion => ({
        id: version.id,
        version: version.version,
        name: version.name,
        size: version.size,
        mediaType: version.media_type,
        createdAt: version.created_at,
        url: `${url}/versions/${version.id}`,
      })),
  };
}
function slideRow(
  db: Store,
  presentationId: string,
  slideId: string,
  includeDeleted = false,
) {
  const row = db.get<SlideRow>(
    "SELECT * FROM presentation_slides WHERE id=? AND presentation_id=?",
    slideId,
    presentationId,
  );
  check(
    row && (includeDeleted || row.deleted_at === null),
    404,
    "Slide file not found.",
  );
  return row;
}
function uniqueSlideName(
  db: Store,
  presentationId: string,
  name: string,
  excludingId = "",
) {
  const duplicate = db
    .all<{ id: string; name: string }>(
      "SELECT id,name FROM presentation_slides WHERE presentation_id=? AND deleted_at IS NULL AND id<>?",
      presentationId,
      excludingId,
    )
    .some((slide) => slide.name.toLowerCase() === name.toLowerCase());
  check(
    !duplicate,
    409,
    "A slide file with this name already exists. Replace that file or choose another name.",
    "duplicate_slide_name",
  );
}
function touchPresentation(db: Store, id: string) {
  db.run(
    "UPDATE presentations SET revision=revision+1,updated_at=? WHERE id=?",
    Date.now(),
    id,
  );
}

function author(row: AuthoredRow): User {
  return {
    id: row.author_id,
    username: row.username,
    displayName: row.display_name,
  };
}
function canEdit(db: Store, user: User, authorId: string) {
  return (
    user.id === authorId ||
    db.get<{ role: string }>("SELECT role FROM users WHERE id=?", user.id)
      ?.role === "admin"
  );
}
function revision(actual: number, expected: unknown) {
  check(
    actual === expected,
    409,
    "This record changed. Refresh before editing again.",
    "revision_conflict",
  );
}
function presentationRow(
  db: Store,
  id: string,
  includeDeleted = false,
): PresentationRow {
  const row = db.get<PresentationRow>(
    "SELECT p.*,u.username,u.display_name FROM presentations p JOIN users u ON u.id=p.author_id WHERE p.id=?",
    id,
  );
  check(
    row && (includeDeleted || row.deleted_at === null),
    404,
    "Presentation not found.",
  );
  return row;
}
function threadRow(db: Store, id: string, includeDeleted = false): ThreadRow {
  const row = db.get<ThreadRow>(
    "SELECT t.*,u.username,u.display_name FROM research_threads t JOIN users u ON u.id=t.author_id WHERE t.id=?",
    id,
  );
  check(
    row && (includeDeleted || row.deleted_at === null),
    404,
    "Research thread not found.",
  );
  return row;
}
function editable(db: Store, user: User, row: AuthoredRow, expected: unknown) {
  check(
    canEdit(db, user, row.author_id),
    403,
    "Only the author or an admin can edit this record.",
  );
  revision(row.revision, expected);
}
function dateValue(value: unknown, label = "Date") {
  const result = text(value, label, 10, 10);
  check(
    /^\d{4}-\d{2}-\d{2}$/.test(result) &&
      result.slice(0, 4) !== "0000" &&
      Number.isFinite(Date.parse(`${result}T00:00:00Z`)) &&
      new Date(`${result}T00:00:00Z`).toISOString().slice(0, 10) === result,
    400,
    `${label} must be a valid YYYY-MM-DD date.`,
  );
  return result;
}
function choice<T extends string>(
  value: unknown,
  values: readonly T[],
  label: string,
): T {
  check(
    typeof value === "string" && values.includes(value as T),
    400,
    `Choose a valid ${label}.`,
  );
  return value as T;
}
function referenceUrl(value: unknown) {
  const result = text(value, "Reference URL", 2000, 0);
  if (!result) return "";
  let url: URL;
  try {
    url = new URL(result);
  } catch {
    throw new HttpError(400, "Use a valid HTTP or HTTPS reference URL.");
  }
  check(
    ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password,
    400,
    "Use a valid HTTP or HTTPS reference URL.",
  );
  return url.href;
}
function tagValues(value: unknown) {
  check(
    Array.isArray(value) && value.length <= 12,
    400,
    "Choose at most 12 tags.",
  );
  const tags = value.map((tag) => text(tag, "Tag", 40));
  check(
    new Set(tags.map((tag) => tag.toLowerCase())).size === tags.length,
    400,
    "Remove duplicate tags.",
  );
  return tags;
}
function presentationInput(
  db: Store,
  input: Record<string, unknown>,
  current?: Presentation,
) {
  const merged = { ...current, ...input };
  const paperIds = ids(merged.paperIds ?? []);
  check(paperIds.length <= 30, 400, "Choose at most 30 papers.");
  for (const paperId of paperIds)
    check(
      db.get("SELECT 1 FROM papers WHERE id=?", paperId),
      400,
      "A selected paper does not exist.",
    );
  const threadId = merged.threadId ?? null;
  check(
    threadId === null || typeof threadId === "string",
    400,
    "Choose a valid research thread.",
  );
  if (threadId !== null)
    check(
      db.get(
        "SELECT 1 FROM research_threads WHERE id=? AND (deleted_at IS NULL OR id=?)",
        threadId,
        current?.threadId ?? "",
      ),
      400,
      "Choose an active research thread.",
    );
  // Accept valid legacy payloads, but never use a manual status to classify a talk.
  if (input.status !== undefined)
    choice(
      input.status,
      ["planned", "presented"] as const,
      "presentation status",
    );
  return {
    title: text(merged.title, "Title", 200),
    date: dateValue(merged.date),
    presenter: text(merged.presenter, "Presenter", 120),
    kind: choice(
      merged.kind,
      ["paper", "technical"] as const,
      "presentation kind",
    ),
    tags: tagValues(merged.tags ?? []),
    summary: text(merged.summary ?? "", "Summary", 10000, 0),
    paperIds,
    referenceUrl: referenceUrl(merged.referenceUrl ?? ""),
    threadId,
  };
}
function saveRelations(
  db: Store,
  id: string,
  input: ReturnType<typeof presentationInput>,
) {
  db.run("DELETE FROM presentation_tags WHERE presentation_id=?", id);
  for (const tag of input.tags)
    db.run("INSERT INTO presentation_tags VALUES (?,?)", id, tag);
  db.run("DELETE FROM presentation_papers WHERE presentation_id=?", id);
  for (const paperId of input.paperIds)
    db.run("INSERT INTO presentation_papers VALUES (?,?)", id, paperId);
}
function toPresentation(
  db: Store,
  user: User,
  row: PresentationRow,
  today = clubToday(),
): Presentation {
  const allowed = canEdit(db, user, row.author_id);
  const allSlides = db
    .all<SlideRow>(
      `SELECT * FROM presentation_slides WHERE presentation_id=? ${allowed ? "" : "AND deleted_at IS NULL"} ORDER BY created_at,id`,
      row.id,
    )
    .map((slide) => toSlide(db, slide));
  return {
    id: row.id,
    title: row.title,
    date: row.date,
    presenter: row.presenter,
    fileOnly: !!row.file_only,
    kind: row.kind,
    status: !row.file_only && row.date <= today ? "presented" : "planned",
    tags: db
      .all<{ tag: string }>(
        "SELECT tag FROM presentation_tags WHERE presentation_id=? ORDER BY tag",
        row.id,
      )
      .map((t) => t.tag),
    summary: row.summary,
    paperIds: db
      .all<{ paper_id: string }>(
        "SELECT paper_id FROM presentation_papers WHERE presentation_id=? ORDER BY paper_id",
        row.id,
      )
      .map((p) => p.paper_id),
    referenceUrl: row.reference_url,
    threadId: row.thread_id,
    threadDeleted:
      row.thread_id !== null &&
      !!db.get(
        "SELECT 1 FROM research_threads WHERE id=? AND deleted_at IS NOT NULL",
        row.thread_id,
      ),
    deletedAt: row.deleted_at,
    author: author(row),
    revision: row.revision,
    canEdit: allowed,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    slides: allSlides.filter((slide) => slide.deletedAt === null),
    trashedSlides: allSlides.filter((slide) => slide.deletedAt !== null),
  };
}
export function getPresentation(
  db: Store,
  user: User,
  id: string,
  includeDeleted = false,
) {
  const row = presentationRow(db, id, includeDeleted);
  check(
    row.deleted_at === null || canEdit(db, user, row.author_id),
    404,
    "Presentation not found.",
  );
  return toPresentation(db, user, row);
}
export function listPresentations(
  db: Store,
  user: User,
  params: URLSearchParams,
): PresentationList {
  const today = clubToday();
  const trash = params.get("trash") === "1";
  const where: string[] = [
      trash ? "p.deleted_at IS NOT NULL" : "p.deleted_at IS NULL",
    ],
    args: SQLInputValue[] = [];
  if ((trash || params.get("editable") === "1") && !canEdit(db, user, "")) {
    where.push("p.author_id=?");
    args.push(user.id);
  }
  for (const [key, allowed] of [
    ["kind", ["paper", "technical"]],
    ["status", ["planned", "presented"]],
  ] as const) {
    const value = params.get(key);
    if (key === "kind" && value === "file") {
      where.push("p.file_only=1");
    } else if (value) {
      choice(value, allowed, key);
      if (key === "status") {
        where.push(
          value === "presented"
            ? "p.file_only=0 AND p.date<=?"
            : "p.file_only=0 AND p.date>?",
        );
        args.push(today);
      } else {
        where.push("p.file_only=0 AND p.kind=?");
        args.push(value);
      }
    }
  }
  for (const key of ["threadId", "paperId", "tag"] as const) {
    const value = params.get(key);
    if (!value) continue;
    check(value.length <= 100, 400, `Invalid ${key} filter.`);
    where.push(
      key === "threadId"
        ? "p.thread_id=?"
        : key === "paperId"
          ? "EXISTS (SELECT 1 FROM presentation_papers pp WHERE pp.presentation_id=p.id AND pp.paper_id=?)"
          : "EXISTS (SELECT 1 FROM presentation_tags pt WHERE pt.presentation_id=p.id AND pt.tag=? COLLATE NOCASE)",
    );
    args.push(value);
  }
  for (const [key, operator] of [
    ["dateFrom", ">="],
    ["dateTo", "<="],
  ] as const) {
    const value = params.get(key);
    if (value) {
      where.push(`p.date${operator}?`);
      args.push(dateValue(value, key));
    }
  }
  if (params.get("presenter")) {
    where.push("instr(lower(p.presenter),lower(?))>0");
    args.push(text(params.get("presenter"), "Presenter filter", 120));
  }
  const q = params.get("q");
  if (q) {
    const query = text(q, "Search", 200);
    where.push(`(instr(lower(p.title || ' ' || p.summary || ' ' || p.presenter || ' ' || p.date),lower(?))>0
      OR EXISTS (SELECT 1 FROM presentation_tags pt WHERE pt.presentation_id=p.id AND instr(lower(pt.tag),lower(?))>0)
      OR EXISTS (SELECT 1 FROM presentation_papers pp JOIN papers pa ON pa.id=pp.paper_id WHERE pp.presentation_id=p.id AND instr(lower(pa.title),lower(?))>0)
      OR EXISTS (SELECT 1 FROM research_threads rt WHERE rt.id=p.thread_id AND rt.deleted_at IS NULL AND instr(lower(rt.title || ' ' || rt.description),lower(?))>0))`);
    args.push(query, query, query, query);
  }
  const predicate = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = db.get<{ n: number }>(
    `SELECT count(*) n FROM presentations p ${predicate}`,
    ...args,
  )!.n;
  const requestedOffset = Number(params.get("offset"));
  const offset = Number.isFinite(requestedOffset)
    ? Math.max(0, Math.floor(requestedOffset))
    : 0;
  const rows = db.all<PresentationRow>(
    `SELECT p.*,u.username,u.display_name FROM presentations p JOIN users u ON u.id=p.author_id ${predicate} ORDER BY p.date DESC,p.created_at DESC,p.id LIMIT ? OFFSET ?`,
    ...args,
    PAGE_SIZE,
    offset,
  );
  return {
    presentations: rows.map((row) => toPresentation(db, user, row, today)),
    total,
    offset,
    tags: db
      .all<{ tag: string }>(
        "SELECT DISTINCT pt.tag FROM presentation_tags pt JOIN presentations p ON p.id=pt.presentation_id WHERE p.deleted_at IS NULL ORDER BY pt.tag",
      )
      .map((row) => row.tag),
  };
}
export function createPresentation(
  db: Store,
  user: User,
  input: Record<string, unknown>,
) {
  return db.transaction(() => {
    const value = presentationInput(db, input),
      id = randomUUID(),
      now = Date.now();
    db.run(
      "INSERT INTO presentations(id,author_id,title,date,presenter,kind,summary,reference_url,thread_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      id,
      user.id,
      value.title,
      value.date,
      value.presenter,
      value.kind,
      value.summary,
      value.referenceUrl,
      value.threadId,
      now,
      now,
    );
    saveRelations(db, id, value);
    return getPresentation(db, user, id);
  });
}
export function updatePresentation(
  db: Store,
  user: User,
  id: string,
  input: Record<string, unknown>,
) {
  return db.transaction(() => {
    editable(db, user, presentationRow(db, id), input.revision);
    const value = presentationInput(db, input, getPresentation(db, user, id));
    db.run(
      "UPDATE presentations SET file_only=CASE WHEN ? THEN 0 ELSE file_only END,title=?,date=?,presenter=?,kind=?,summary=?,reference_url=?,thread_id=?,revision=revision+1,updated_at=? WHERE id=?",
      input.kind !== undefined ? 1 : 0,
      value.title,
      value.date,
      value.presenter,
      value.kind,
      value.summary,
      value.referenceUrl,
      value.threadId,
      Date.now(),
      id,
    );
    saveRelations(db, id, value);
    return getPresentation(db, user, id);
  });
}
export function trashPresentation(
  db: Store,
  user: User,
  id: string,
  input: Record<string, unknown>,
  restore = false,
) {
  return db.transaction(() => {
    const row = presentationRow(db, id, true);
    editable(db, user, row, input.revision);
    check(
      restore ? row.deleted_at !== null : row.deleted_at === null,
      409,
      restore
        ? "This presentation is already active."
        : "This presentation is already in the trash.",
    );
    const now = Date.now();
    db.run(
      "UPDATE presentations SET deleted_at=?,revision=revision+1,updated_at=? WHERE id=?",
      restore ? null : now,
      now,
      id,
    );
    return getPresentation(db, user, id, true);
  });
}
function toThread(db: Store, user: User, row: ThreadRow): ResearchThread {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status,
    progress: row.progress,
    openQuestions: row.open_questions,
    author: author(row),
    revision: row.revision,
    canEdit: canEdit(db, user, row.author_id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    presentationCount: db.get<{ n: number }>(
      "SELECT count(*) n FROM presentations WHERE thread_id=? AND deleted_at IS NULL",
      row.id,
    )!.n,
  };
}
export function listResearchThreads(
  db: Store,
  user: User,
  params = new URLSearchParams(),
) {
  const trash = params.get("trash") === "1";
  const ownerOnly = trash && !canEdit(db, user, "");
  return db
    .all<ThreadRow>(
      `SELECT t.*,u.username,u.display_name FROM research_threads t JOIN users u ON u.id=t.author_id WHERE t.deleted_at IS ${trash ? "NOT NULL" : "NULL"} ${ownerOnly ? "AND t.author_id=?" : ""} ORDER BY t.updated_at DESC,t.id`,
      ...(ownerOnly ? [user.id] : []),
    )
    .map((row) => toThread(db, user, row));
}
export function getResearchThread(
  db: Store,
  user: User,
  id: string,
  includeDeleted = false,
): ResearchThreadDetail {
  const row = threadRow(db, id, includeDeleted);
  check(
    row.deleted_at === null || canEdit(db, user, row.author_id),
    404,
    "Research thread not found.",
  );
  const allUpdates = db
    .all<AuthoredRow & { body: string }>(
      "SELECT r.*,u.username,u.display_name FROM research_updates r JOIN users u ON u.id=r.author_id WHERE r.thread_id=? ORDER BY r.created_at,r.id",
      id,
    )
    .map((update): ResearchUpdate => ({
      id: update.id,
      author: author(update),
      body: update.body,
      createdAt: update.created_at,
      updatedAt: update.updated_at,
      revision: update.revision,
      deletedAt: update.deleted_at,
      canEdit: canEdit(db, user, update.author_id),
    }));
  return {
    ...toThread(db, user, row),
    presentations: db
      .all<PresentationRow>(
        "SELECT p.*,u.username,u.display_name FROM presentations p JOIN users u ON u.id=p.author_id WHERE p.thread_id=? AND p.deleted_at IS NULL ORDER BY p.date,p.created_at,p.id",
        id,
      )
      .map((row) => toPresentation(db, user, row)),
    updates: allUpdates.filter((update) => update.deletedAt === null),
    trashedUpdates: allUpdates.filter(
      (update) => update.deletedAt !== null && update.canEdit,
    ),
  };
}
function threadInput(input: Record<string, unknown>, current?: ResearchThread) {
  const merged = { ...current, ...input };
  return {
    title: text(merged.title, "Title", 200),
    description: text(merged.description ?? "", "Description", 10000, 0),
    status: choice(
      merged.status ?? "active",
      ["active", "paused", "completed"] as const,
      "research thread status",
    ),
    progress: text(merged.progress ?? "", "Progress", 10000, 0),
    openQuestions: text(merged.openQuestions ?? "", "Open questions", 10000, 0),
  };
}
export function createResearchThread(
  db: Store,
  user: User,
  input: Record<string, unknown>,
) {
  return db.transaction(() => {
    const value = threadInput(input),
      id = randomUUID(),
      now = Date.now();
    db.run(
      "INSERT INTO research_threads(id,author_id,title,description,status,progress,open_questions,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      id,
      user.id,
      value.title,
      value.description,
      value.status,
      value.progress,
      value.openQuestions,
      now,
      now,
    );
    return getResearchThread(db, user, id);
  });
}
export function updateResearchThread(
  db: Store,
  user: User,
  id: string,
  input: Record<string, unknown>,
) {
  return db.transaction(() => {
    const row = threadRow(db, id);
    editable(db, user, row, input.revision);
    const value = threadInput(input, toThread(db, user, row));
    db.run(
      "UPDATE research_threads SET title=?,description=?,status=?,progress=?,open_questions=?,revision=revision+1,updated_at=? WHERE id=?",
      value.title,
      value.description,
      value.status,
      value.progress,
      value.openQuestions,
      Date.now(),
      id,
    );
    return getResearchThread(db, user, id);
  });
}
export function addResearchUpdate(
  db: Store,
  user: User,
  id: string,
  input: Record<string, unknown>,
) {
  return db.transaction(() => {
    threadRow(db, id);
    const now = Date.now();
    db.run(
      "INSERT INTO research_updates(id,thread_id,author_id,body,created_at,updated_at) VALUES (?,?,?,?,?,?)",
      randomUUID(),
      id,
      user.id,
      text(input.body, "Update", 10000),
      now,
      now,
    );
    // Appending an update does not replace the editable thread summary.
    db.run("UPDATE research_threads SET updated_at=? WHERE id=?", now, id);
    return getResearchThread(db, user, id);
  });
}
export function trashResearchThread(
  db: Store,
  user: User,
  id: string,
  input: Record<string, unknown>,
  restore = false,
) {
  return db.transaction(() => {
    const row = threadRow(db, id, true);
    editable(db, user, row, input.revision);
    check(
      restore ? row.deleted_at !== null : row.deleted_at === null,
      409,
      restore
        ? "This research thread is already active."
        : "This research thread is already in the trash.",
    );
    const now = Date.now();
    db.run(
      "UPDATE research_threads SET deleted_at=?,revision=revision+1,updated_at=? WHERE id=?",
      restore ? null : now,
      now,
      id,
    );
    return getResearchThread(db, user, id, true);
  });
}
export function changeResearchUpdate(
  db: Store,
  user: User,
  threadId: string,
  updateId: string,
  input: Record<string, unknown>,
  action: "edit" | "trash" | "restore",
) {
  return db.transaction(() => {
    threadRow(db, threadId);
    const row = db.get<AuthoredRow & { body: string }>(
      "SELECT * FROM research_updates WHERE id=? AND thread_id=?",
      updateId,
      threadId,
    );
    check(row, 404, "Progress update not found.");
    editable(db, user, row, input.revision);
    check(
      action === "restore" ? row.deleted_at !== null : row.deleted_at === null,
      409,
      action === "restore"
        ? "This progress update is already active."
        : "Restore this progress update before editing it.",
    );
    const now = Date.now();
    db.run(
      "UPDATE research_updates SET body=?,deleted_at=?,revision=revision+1,updated_at=? WHERE id=?",
      action === "edit" ? text(input.body, "Update", 10000) : row.body,
      action === "trash" ? now : null,
      now,
      updateId,
    );
    db.run(
      "UPDATE research_threads SET updated_at=? WHERE id=?",
      now,
      threadId,
    );
    return getResearchThread(db, user, threadId);
  });
}
export function isSlideUpload(path: string, method: string) {
  return (
    method === "POST" &&
    (path === "/api/presentations/upload-file" ||
      /^\/api\/presentations\/[^/]+\/slides$/.test(path))
  );
}
export async function readBoundedBody(request: Request, limit: number) {
  const declared = request.headers.get("Content-Length");
  if (declared !== null)
    check(
      /^\d+$/.test(declared) && Number(declared) <= limit,
      413,
      "Request is too large.",
    );
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const parts: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      check(size <= limit, 413, "Request is too large.");
      parts.push(Buffer.from(value));
    }
    return Buffer.concat(parts, size);
  } finally {
    // Stop consuming immediately on a rejected request. The HTTP adapter closes
    // connections with unread input after flushing the error response.
    reader.releaseLock();
  }
}
function uploadName(request: Request) {
  let name: string;
  try {
    name = decodeURIComponent(request.headers.get("X-File-Name") || "");
  } catch {
    throw new HttpError(400, "Invalid slide filename.");
  }
  return slideName(name);
}
function slideName(name: unknown) {
  check(
    typeof name === "string" &&
      name.length > 0 &&
      name.length <= 240 &&
      !/[\\/\u0000-\u001f\u007f]/.test(name) &&
      name === name.trim(),
    400,
    "Use a filename without directory paths or control characters.",
  );
  const extension = extname(name).toLowerCase();
  check(
    [".pdf", ".ppt", ".pptx", ".docx", ".md", ".txt"].includes(extension),
    415,
    "Upload a PDF, PPT, PPTX, DOCX, Markdown (.md), or text (.txt) file.",
  );
  return { name, extension };
}
function validateSlides(data: Buffer, extension: string) {
  check(data.length > 0, 400, "The uploaded file is empty.");
  if (extension === ".md" || extension === ".txt") {
    check(
      isUtf8(data) && !data.includes(0),
      415,
      "Upload a UTF-8 text file without NUL characters.",
    );
    return extension === ".md"
      ? "text/markdown; charset=utf-8"
      : "text/plain; charset=utf-8";
  }
  const matches =
    extension === ".pdf"
      ? data.subarray(0, 5).toString("ascii") === "%PDF-"
      : extension === ".ppt"
        ? data.subarray(0, 8).equals(Buffer.from("d0cf11e0a1b11ae1", "hex"))
        : data.subarray(0, 4).equals(Buffer.from("504b0304", "hex")) &&
          validOfficeZip(
            data,
            extension === ".docx"
              ? "word/document.xml"
              : "ppt/presentation.xml",
          );
  check(matches, 415, "The file contents do not match its extension.");
  return extension === ".pdf"
    ? "application/pdf"
    : extension === ".ppt"
      ? "application/vnd.ms-powerpoint"
      : extension === ".docx"
        ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : "application/vnd.openxmlformats-officedocument.presentationml.presentation";
}
function validOfficeZip(data: Buffer, documentPart: string) {
  // Read ZIP directory names only; never decompress or execute uploaded content.
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65557); i--) {
    if (
      data.readUInt32LE(i) === 0x06054b50 &&
      i + 22 + data.readUInt16LE(i + 20) === data.length
    ) {
      end = i;
      break;
    }
  }
  if (
    end < 0 ||
    data.readUInt16LE(end + 4) !== 0 ||
    data.readUInt16LE(end + 6) !== 0
  )
    return false;
  const count = data.readUInt16LE(end + 10),
    size = data.readUInt32LE(end + 12);
  let offset = data.readUInt32LE(end + 16);
  if (offset + size > end || count === 0xffff) return false;
  const names = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || data.readUInt32LE(offset) !== 0x02014b50)
      return false;
    const nameLength = data.readUInt16LE(offset + 28);
    const next =
      offset +
      46 +
      nameLength +
      data.readUInt16LE(offset + 30) +
      data.readUInt16LE(offset + 32);
    if (next > end) return false;
    names.add(
      data.subarray(offset + 46, offset + 46 + nameLength).toString("utf8"),
    );
    offset = next;
  }
  return names.has("[Content_Types].xml") && names.has(documentPart);
}
function uploadsRoot(config: Config) {
  return resolve(
    config.uploadsPath || resolve(dirname(config.database), "uploads"),
  );
}
function slideCapacity(db: Store, id: string) {
  check(
    db.get<{ n: number }>(
      "SELECT count(*) n FROM presentation_slides WHERE presentation_id=? AND deleted_at IS NULL",
      id,
    )!.n < MAX_SLIDES,
    409,
    `Each presentation can have at most ${MAX_SLIDES} slide files.`,
  );
}
export async function uploadSlides(
  db: Store,
  config: Config,
  user: User,
  presentationId: string | null,
  request: Request,
) {
  const { name, extension } = uploadName(request);
  const id = presentationId ?? randomUUID();
  let expected = 0;
  let replaceId: string | null = null;
  let date: string;
  if (presentationId !== null) {
    const rawRevision = request.headers.get("X-Revision") || "";
    check(
      /^\d+$/.test(rawRevision) && Number.isSafeInteger(Number(rawRevision)),
      400,
      "Send the current revision in X-Revision.",
    );
    expected = Number(rawRevision);
    const row = presentationRow(db, id);
    editable(db, user, row, expected);
    date = row.date;
    replaceId = request.headers.get("X-Replace-Slide-Id");
    if (replaceId !== null) slideRow(db, id, replaceId);
    else slideCapacity(db, id);
    uniqueSlideName(db, id, name, replaceId || "");
  } else {
    date = clubToday();
  }
  const data = await readBoundedBody(request, MAX_SLIDE_BYTES);
  const mediaType = validateSlides(data, extension);
  const slideId = replaceId ?? randomUUID();
  const versionId = randomUUID();
  const storagePath = `presentations/${date.slice(0, 4)}/${id}/${versionId}${extension}`;
  const file = resolve(uploadsRoot(config), storagePath);
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const handle = await open(file, "wx", 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    return db.transaction(() => {
      const active = currentUser(db, config, request);
      check(active?.id === user.id, 401, "Sign in to continue.");
      check(
        !active.mustChangePassword,
        403,
        "Change your initial password before continuing.",
        "password_change_required",
      );
      if (presentationId === null) {
        // A file-only entry has no talk classification until a member supplies one.
        const title = name
          .slice(0, -extension.length)
          .trim()
          .slice(0, 200)
          .replace(/[\uD800-\uDBFF]$/, "");
        const now = Date.now();
        db.run(
          "INSERT INTO presentations(id, author_id, title, date, presenter, kind, status, file_only, created_at, updated_at) VALUES (?,?,?,?,?,'technical','planned',1,?,?)",
          id,
          active.id,
          title,
          date,
          active.displayName,
          now,
          now,
        );
      } else {
        editable(db, active, presentationRow(db, id), expected);
      }
      const previous = replaceId === null ? null : slideRow(db, id, replaceId);
      if (!previous) slideCapacity(db, id);
      uniqueSlideName(db, id, name, replaceId || "");
      const now = Date.now();
      const version = previous ? previous.version + 1 : 1;
      if (previous)
        db.run(
          "UPDATE presentation_slides SET name=?,storage_path=?,media_type=?,size=?,version=? WHERE id=?",
          name,
          storagePath,
          mediaType,
          data.length,
          version,
          slideId,
        );
      else
        db.run(
          "INSERT INTO presentation_slides(id,presentation_id,name,storage_path,media_type,size,created_at) VALUES (?,?,?,?,?,?,?)",
          slideId,
          id,
          name,
          storagePath,
          mediaType,
          data.length,
          now,
        );
      db.run(
        "INSERT INTO slide_versions(id,slide_id,version,name,storage_path,media_type,size,created_at) VALUES (?,?,?,?,?,?,?,?)",
        versionId,
        slideId,
        version,
        name,
        storagePath,
        mediaType,
        data.length,
        now,
      );
      if (presentationId !== null) touchPresentation(db, id);
      return getPresentation(db, active, id);
    });
  } catch (error) {
    await handle.close();
    await unlink(file);
    throw error;
  }
}
export function changeSlides(
  db: Store,
  user: User,
  presentationId: string,
  slideId: string,
  input: Record<string, unknown>,
) {
  return db.transaction(() => {
    editable(db, user, presentationRow(db, presentationId), input.revision);
    const slide = slideRow(db, presentationId, slideId);
    const targetId =
      input.targetPresentationId === undefined
        ? presentationId
        : text(input.targetPresentationId, "Target presentation", 100);
    if (targetId !== presentationId) {
      editable(db, user, presentationRow(db, targetId), input.targetRevision);
      slideCapacity(db, targetId);
    }
    const name =
      input.name === undefined ? slide.name : slideName(input.name).name;
    check(
      extname(name).toLowerCase() === extname(slide.name).toLowerCase(),
      400,
      "Renaming cannot change the file format. Keep the current extension.",
    );
    uniqueSlideName(db, targetId, name, slideId);
    db.run(
      "UPDATE presentation_slides SET name=?,presentation_id=? WHERE id=?",
      name,
      targetId,
      slideId,
    );
    touchPresentation(db, presentationId);
    if (targetId !== presentationId) touchPresentation(db, targetId);
    return {
      source: getPresentation(db, user, presentationId),
      target: getPresentation(db, user, targetId),
    };
  });
}
export function trashSlides(
  db: Store,
  user: User,
  presentationId: string,
  slideId: string,
  input: Record<string, unknown>,
  restore = false,
) {
  return db.transaction(() => {
    editable(db, user, presentationRow(db, presentationId), input.revision);
    const slide = slideRow(db, presentationId, slideId, true);
    check(
      restore ? slide.deleted_at !== null : slide.deleted_at === null,
      409,
      restore
        ? "This slide file is already active."
        : "This slide file is already in the trash.",
    );
    if (restore) {
      slideCapacity(db, presentationId);
      uniqueSlideName(db, presentationId, slide.name, slideId);
    }
    db.run(
      "UPDATE presentation_slides SET deleted_at=? WHERE id=?",
      restore ? null : Date.now(),
      slideId,
    );
    touchPresentation(db, presentationId);
    return getPresentation(db, user, presentationId);
  });
}
export function restoreSlideVersion(
  db: Store,
  user: User,
  presentationId: string,
  slideId: string,
  versionId: string,
  input: Record<string, unknown>,
) {
  return db.transaction(() => {
    editable(db, user, presentationRow(db, presentationId), input.revision);
    const slide = slideRow(db, presentationId, slideId);
    const old = db.get<VersionRow>(
      "SELECT * FROM slide_versions WHERE id=? AND slide_id=?",
      versionId,
      slideId,
    );
    check(old, 404, "Slide version not found.");
    uniqueSlideName(db, presentationId, old.name, slideId);
    const nextVersion = slide.version + 1;
    db.run(
      "INSERT INTO slide_versions(id,slide_id,version,name,storage_path,media_type,size,created_at) VALUES (?,?,?,?,?,?,?,?)",
      randomUUID(),
      slideId,
      nextVersion,
      old.name,
      old.storage_path,
      old.media_type,
      old.size,
      Date.now(),
    );
    db.run(
      "UPDATE presentation_slides SET name=?,storage_path=?,media_type=?,size=?,version=? WHERE id=?",
      old.name,
      old.storage_path,
      old.media_type,
      old.size,
      nextVersion,
      slideId,
    );
    touchPresentation(db, presentationId);
    return getPresentation(db, user, presentationId);
  });
}
export async function downloadSlides(
  db: Store,
  config: Config,
  presentationId: string,
  slideId: string,
  versionId?: string,
) {
  presentationRow(db, presentationId);
  const current = slideRow(db, presentationId, slideId);
  const slide =
    versionId === undefined
      ? current
      : db.get<VersionRow>(
          "SELECT * FROM slide_versions WHERE id=? AND slide_id=?",
          versionId,
          slideId,
        );
  check(slide, 404, "Slide file not found.");
  const root = uploadsRoot(config),
    file = resolve(root, slide.storage_path);
  check(file.startsWith(root + sep), 404, "Slide file not found.");
  try {
    const [actualRoot, actualFile] = await Promise.all([
      realpath(root),
      realpath(file),
    ]);
    check(
      actualFile.startsWith(actualRoot + sep),
      404,
      "Slide file not found.",
    );
    const content = await readFile(actualFile);
    return new Response(content, {
      headers: {
        "Content-Type": slide.media_type,
        "Content-Length": String(content.length),
        "Content-Disposition": `attachment; filename="slides${extname(slide.name).toLowerCase()}"; filename*=UTF-8''${encodeURIComponent(slide.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        Vary: "Cookie",
      },
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(
      404,
      "Slide file is unavailable. Ask the administrator to restore the uploaded files.",
    );
  }
}
