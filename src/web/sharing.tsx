import type { Presentation } from "../shared/types.ts";
import { useResource } from "./api.ts";
import { PreviewButton } from "./FilePreview.tsx";
import { Notice } from "./ui.tsx";
import { withReturn } from "./navigation.ts";

export type { PresentationList } from "../shared/types.ts";
import type { PresentationList } from "../shared/types.ts";

export const kindLabel = (kind: Presentation["kind"]) =>
  kind === "paper" ? "Paper" : "Technical";

export function dateLabel(date: string) {
  return new Date(`${date}T12:00:00`).toLocaleDateString("en", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function SharingNav({
  topics = false,
  trash = false,
}: {
  topics?: boolean;
  trash?: boolean;
}) {
  return (
    <nav className="tabs sharing-tabs" aria-label="Presentation navigation">
      <a
        href="#presentations"
        className={!topics && !trash ? "active" : ""}
        aria-current={!topics && !trash ? "page" : undefined}
      >
        Archive
      </a>
      <a
        href="#research-threads"
        className={topics && !trash ? "active" : ""}
        aria-current={topics && !trash ? "page" : undefined}
      >
        Topic follow-up
      </a>
      <a
        href="#sharing-trash"
        className={trash ? "active" : ""}
        aria-current={trash ? "page" : undefined}
      >
        Trash
      </a>
    </nav>
  );
}

function PresentationLinks({ presentation }: { presentation: Presentation }) {
  return (
    <>
      {presentation.slides.length === 1 ? (
        <>
          <PreviewButton file={presentation.slides[0]} />
          <a
            download={presentation.slides[0].name}
            href={presentation.slides[0].url}
          >
            {presentation.fileOnly ? "Download ↓" : "Download slides ↓"}
          </a>
        </>
      ) : (
        presentation.slides.length > 1 && (
          <span>
            {presentation.slides.length}{" "}
            {presentation.slides.length === 1 ? "slide file" : "slide files"}
          </span>
        )
      )}
      {presentation.threadId && !presentation.threadDeleted && (
        <a href={`#research-thread/${presentation.threadId}`}>Follow topic →</a>
      )}
      {presentation.threadId && presentation.threadDeleted && (
        <span>Linked topic is in Trash</span>
      )}
    </>
  );
}

export function ArchiveRow({
  presentation: p,
}: {
  presentation: Presentation;
}) {
  return (
    <article className="archive-row">
      <time dateTime={p.date}>{dateLabel(p.date)}</time>
      <div className="archive-row-main">
        <h2>
          <a href={`#${withReturn(`presentation/${p.id}`)}`}>{p.title}</a>
        </h2>
        <div className="archive-row-meta">
          {!p.fileOnly && <span>{kindLabel(p.kind)}</span>}
          {p.tags.slice(0, 2).map((tag) => (
            <span className="archive-row-tag" key={tag}>
              #{tag}
            </span>
          ))}
          {p.tags.length > 2 && <span>+{p.tags.length - 2} tags</span>}
          <PresentationLinks presentation={p} />
        </div>
      </div>
      <div className="archive-speaker">
        <span
          className={
            p.fileOnly ? "archive-uploader-label" : "archive-presenter-label"
          }
        >
          {p.fileOnly ? "Uploaded by" : "Presenter"}
        </span>
        <strong>{p.fileOnly ? p.author.displayName : p.presenter}</strong>
      </div>
      <span className={`badge sharing-status ${p.fileOnly ? "" : p.status}`}>
        {p.fileOnly ? "File" : p.status}
      </span>
    </article>
  );
}

export function PresentationCard({
  presentation,
}: {
  presentation: Presentation;
}) {
  return (
    <article className="presentation-card">
      <div className="presentation-date">
        <time dateTime={presentation.date}>{dateLabel(presentation.date)}</time>
        <span className={`badge sharing-status ${presentation.status}`}>
          {presentation.status}
        </span>
      </div>
      <div className="presentation-copy">
        <div className="eyebrow">
          {kindLabel(presentation.kind)} · {presentation.presenter}
        </div>
        <h2>
          <a href={`#${withReturn(`presentation/${presentation.id}`)}`}>
            {presentation.title}
          </a>
        </h2>
        {presentation.summary && (
          <p className="presentation-summary excerpt">{presentation.summary}</p>
        )}
        <div className="chips">
          {presentation.tags.map((tag) => (
            <span className="chip" key={tag}>
              {tag}
            </span>
          ))}
        </div>
        <div className="sharing-card-links">
          <a href={`#${withReturn(`presentation/${presentation.id}`)}`}>
            View presentation →
          </a>
          <PresentationLinks presentation={presentation} />
        </div>
      </div>
    </article>
  );
}

export function PaperPresentations({
  paperId,
  compact = false,
}: {
  paperId: string;
  compact?: boolean;
}) {
  const result = useResource<PresentationList>(
    `/presentations?paperId=${encodeURIComponent(paperId)}&status=presented`,
  );
  if (compact && !result.data?.presentations.length && !result.error)
    return null;
  return (
    <section
      className={compact ? "paper-sharing-compact" : "paper-sharing"}
      aria-label="Past presentations"
    >
      {!compact && <h2>Previously presented</h2>}
      <Notice>{result.error}</Notice>
      {result.loading && !compact ? (
        <p className="muted" role="status">
          Loading presentations…
        </p>
      ) : result.data?.presentations.length ? (
        <ul className="sharing-link-list">
          {result.data.presentations.map((presentation) => (
            <li key={presentation.id}>
              <a href={`#presentation/${presentation.id}`}>
                {presentation.title}
              </a>
              <span>
                {dateLabel(presentation.date)} · {presentation.presenter}
              </span>
            </li>
          ))}
        </ul>
      ) : !compact && !result.error ? (
        <p className="muted">
          No presentations have been recorded for this paper yet.
        </p>
      ) : null}
      {!compact && (
        <a href={`#presentations?paperId=${encodeURIComponent(paperId)}`}>
          View all linked presentations →
        </a>
      )}
    </section>
  );
}
