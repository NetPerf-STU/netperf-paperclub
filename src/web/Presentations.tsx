import { useEffect, useState } from "react";
import type {
  PaperView,
  Presentation,
  ResearchThreadDetail,
} from "../shared/types.ts";
import { navigate, useDebouncedValue, useResource } from "./api.ts";
import { routeParams, returnLabel, returnRoute } from "./navigation.ts";
import { LinkedPaper, PresentationForm } from "./PresentationForm.tsx";
import { ArchiveUpload } from "./ArchiveUpload.tsx";
import { Slides } from "./Slides.tsx";
import { DeletedRecord, DeleteSharingRecord } from "./SharingActions.tsx";
import {
  dateLabel,
  kindLabel,
  ArchiveRow,
  SharingNav,
  type PresentationList,
} from "./sharing.tsx";
import { Back, Empty, Loading, Notice } from "./ui.tsx";

export function PresentationsPage({
  defaultPresenter,
}: {
  defaultPresenter: string;
}) {
  const [params, setParams] = useState(() => routeParams()),
    [creating, setCreating] = useState(false),
    [moreFilters, setMoreFilters] = useState(false),
    [version, setVersion] = useState(0);
  const query = useDebouncedValue(params.get("q") || "");
  const presenter = useDebouncedValue(params.get("presenter") || "");
  const offset = Math.max(0, Number(params.get("offset")) || 0);
  const request = new URLSearchParams(params);
  request.set("q", query);
  request.set("presenter", presenter);
  request.set("offset", String(offset));
  const result = useResource<PresentationList>(
    `/presentations?${request}`,
    version,
    true,
  );
  const paper = useResource<PaperView>(
    params.get("paperId")
      ? `/papers/${encodeURIComponent(params.get("paperId")!)}`
      : null,
  );
  const pending =
    result.pending ||
    query !== (params.get("q") || "") ||
    presenter !== (params.get("presenter") || "");
  useEffect(() => {
    history.replaceState(
      null,
      "",
      `#presentations${params.size ? `?${params}` : ""}`,
    );
  }, [params]);
  useEffect(() => {
    const restore = () => {
      if (location.hash.slice(1).split("?")[0] === "presentations")
        setParams(routeParams());
    };
    window.addEventListener("hashchange", restore);
    return () => window.removeEventListener("hashchange", restore);
  }, []);
  function change(key: string, value: string) {
    setParams((old) => {
      const next = new URLSearchParams(old);
      value ? next.set(key, value) : next.delete(key);
      if (key !== "offset") next.delete("offset");
      return next;
    });
  }
  const filtered = [
    "q",
    "kind",
    "status",
    "presenter",
    "tag",
    "dateFrom",
    "dateTo",
    "paperId",
    "threadId",
  ].some((key) => params.get(key));
  const advancedCount = [
    "status",
    "tag",
    "presenter",
    "dateFrom",
    "dateTo",
  ].filter((key) => params.get(key)).length;
  const emptyArchive =
    !filtered && !pending && !result.error && result.data?.total === 0;
  return (
    <div className="sharing-page archive-page">
      <ArchiveUpload
        onNew={() => setCreating(true)}
        onUploaded={() => setVersion((v) => v + 1)}
      />
      <SharingNav />
      {!emptyArchive && (!result.loading || filtered) && (
        <>
          <div className="archive-toolbar">
            <label className="field sharing-search">
              <span>Search presentations</span>
              <input
                type="search"
                value={params.get("q") || ""}
                onChange={(e) => change("q", e.target.value)}
                placeholder="Topic, presenter, tag, or paper…"
              />
            </label>
            <label className="field">
              <span>Type</span>
              <select
                value={params.get("kind") || ""}
                onChange={(e) => change("kind", e.target.value)}
              >
                <option value="">All types</option>
                <option value="paper">Paper</option>
                <option value="technical">Technical</option>
                <option value="file">Files only</option>
              </select>
            </label>
            <button
              aria-expanded={moreFilters}
              aria-controls="archive-filters"
              onClick={() => setMoreFilters(!moreFilters)}
            >
              More filters{advancedCount ? ` (${advancedCount})` : ""}
            </button>
          </div>
          <div
            id="archive-filters"
            className="sharing-filters"
            hidden={!moreFilters}
          >
            <label className="field">
              <span>Status</span>
              <select
                value={params.get("status") || ""}
                onChange={(e) => change("status", e.target.value)}
              >
                <option value="">All statuses</option>
                <option value="planned">Planned</option>
                <option value="presented">Presented</option>
              </select>
            </label>
            <label className="field">
              <span>Tag</span>
              <select
                value={params.get("tag") || ""}
                onChange={(e) => change("tag", e.target.value)}
              >
                <option value="">All tags</option>
                {params.get("tag") &&
                  !result.data?.tags.includes(params.get("tag")!) && (
                    <option>{params.get("tag")}</option>
                  )}
                {result.data?.tags.map((tag) => (
                  <option key={tag}>{tag}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Presenter</span>
              <input
                type="search"
                value={params.get("presenter") || ""}
                onChange={(e) => change("presenter", e.target.value)}
                placeholder="Search by name"
              />
            </label>
            <label className="field">
              <span>From date</span>
              <input
                type="date"
                max={params.get("dateTo") || undefined}
                value={params.get("dateFrom") || ""}
                onChange={(e) => change("dateFrom", e.target.value)}
              />
            </label>
            <label className="field">
              <span>To date</span>
              <input
                type="date"
                min={params.get("dateFrom") || undefined}
                value={params.get("dateTo") || ""}
                onChange={(e) => change("dateTo", e.target.value)}
              />
            </label>
          </div>
          {params.get("paperId") && (
            <p className="hint">
              Linked to {paper.data?.title || "the selected paper"}.{" "}
              <button
                className="text-button"
                onClick={() => change("paperId", "")}
              >
                Clear paper filter
              </button>
            </p>
          )}
          <div className="sharing-results-bar">
            <span role="status">
              {result.data
                ? `${result.data.total} ${result.data.total === 1 ? "presentation" : "presentations"}`
                : "Loading…"}
              {pending && result.data ? " · Updating…" : ""}
            </span>
            {filtered && (
              <button
                className="text-button"
                onClick={() => setParams(new URLSearchParams())}
              >
                Reset filters
              </button>
            )}
            <button
              className="text-button"
              onClick={() => setVersion((value) => value + 1)}
              disabled={pending}
            >
              Refresh
            </button>
          </div>
        </>
      )}
      <Notice>{result.error}</Notice>
      {result.error && !result.data && (
        <button onClick={() => setVersion((v) => v + 1)}>Try again</button>
      )}
      <div aria-busy={pending}>
        {result.loading ? (
          <Loading />
        ) : result.data?.presentations.length ? (
          <div className="presentation-list">
            <div className="archive-columns" aria-hidden="true">
              <span>Date</span>
              <span>Topic / file</span>
              <span>Presenter</span>
              <span>Status</span>
            </div>
            {result.data.presentations.map((presentation) => (
              <ArchiveRow key={presentation.id} presentation={presentation} />
            ))}
          </div>
        ) : emptyArchive ? (
          <section className="archive-welcome">
            <div className="archive-icon" aria-hidden="true">
              <svg
                viewBox="0 0 48 48"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M5 12h13l4 4h20v22H5z" />
                <path d="M10 12V7h15l5 5h9v4M13 24h18m-18 6h11" />
              </svg>
            </div>
            <div>
              <div className="eyebrow">Weekly archive</div>
              <h2>No presentations yet</h2>
              <p>Choose New presentation to add a talk and attach its files.</p>
            </div>
          </section>
        ) : !result.error && !pending ? (
          <Empty title="No matching presentations">
            Try fewer filters or a different search.
          </Empty>
        ) : null}
      </div>
      {!!result.data && result.data.total > 50 && (
        <div className="pagination">
          <button
            disabled={pending || offset === 0}
            onClick={() => change("offset", String(Math.max(0, offset - 50)))}
          >
            Previous
          </button>
          <span>Page {Math.floor(offset / 50) + 1}</span>
          <button
            disabled={pending || offset + 50 >= result.data.total}
            onClick={() => change("offset", String(offset + 50))}
          >
            Next
          </button>
        </div>
      )}
      {creating && (
        <PresentationForm
          defaultPresenter={defaultPresenter}
          initialPaperId={params.get("paperId") || ""}
          initialThreadId={params.get("threadId") || ""}
          onClose={() => setCreating(false)}
          onSaved={(id) => navigate(`presentation/${id}`)}
        />
      )}
    </div>
  );
}

function PresentationTopic({ id }: { id: string }) {
  const result = useResource<ResearchThreadDetail>(`/research-threads/${id}`);
  return (
    <aside className="presentation-topic panel">
      <div className="eyebrow">Continue the topic</div>
      <Notice>{result.error}</Notice>
      {result.loading ? (
        <Loading />
      ) : result.data ? (
        <>
          <h2>
            <a href={`#research-thread/${id}`}>{result.data.title}</a>
          </h2>
          <span className={`badge sharing-status ${result.data.status}`}>
            {result.data.status}
          </span>
          <p className="sharing-prose">
            {result.data.progress ||
              result.data.description ||
              "Follow the linked presentations and add the next progress update."}
          </p>
          <a href={`#research-thread/${id}`}>
            View progress & open questions →
          </a>
        </>
      ) : null}
    </aside>
  );
}

export function PresentationPage({ id }: { id: string }) {
  const [version, setVersion] = useState(0),
    [editing, setEditing] = useState(false);
  const result = useResource<Presentation>(`/presentations/${id}`, version);
  const refresh = () => setVersion((value) => value + 1);
  const back = returnRoute("presentations");
  if (result.loading) return <Loading />;
  if (!result.data)
    return (
      <>
        <SharingNav />
        <Back to={back} label={returnLabel(back)} />
        <Notice>{result.error}</Notice>
        <button onClick={refresh}>Try again</button>
      </>
    );
  const presentation = result.data;
  if (presentation.deletedAt)
    return (
      <div className="sharing-detail">
        <SharingNav trash />
        <DeletedRecord
          kind="presentation"
          id={id}
          title={presentation.title}
          revision={presentation.revision}
          onRestored={refresh}
        />
      </div>
    );
  return (
    <div className="sharing-detail">
      <SharingNav />
      <Back to={back} label={returnLabel(back)} />
      <div className="page-heading presentation-detail-heading">
        <div>
          <div className="eyebrow">
            {presentation.fileOnly
              ? "Shared file"
              : kindLabel(presentation.kind) + " presentation"}
          </div>
          <h1>{presentation.title}</h1>
          <p>
            <time dateTime={presentation.date}>
              {dateLabel(presentation.date)}
            </time>{" "}
            · {presentation.presenter}
          </p>
        </div>
        <div className="sharing-heading-actions">
          <button onClick={refresh} disabled={result.pending}>
            Refresh
          </button>
          {presentation.canEdit && (
            <button onClick={() => setEditing(true)} disabled={result.pending}>
              {presentation.fileOnly
                ? "Add presentation details"
                : "Edit presentation"}
            </button>
          )}
          {presentation.canEdit && (
            <DeleteSharingRecord
              kind="presentation"
              id={id}
              title={presentation.title}
              revision={presentation.revision}
              disabled={result.pending}
              onRefresh={refresh}
            />
          )}
        </div>
      </div>
      <div className="chips">
        {!presentation.fileOnly && (
          <span className={`badge sharing-status ${presentation.status}`}>
            {presentation.status}
          </span>
        )}
        {presentation.tags.map((tag) => (
          <a
            className="chip"
            key={tag}
            href={`#presentations?${new URLSearchParams({ tag })}`}
          >
            {tag}
          </a>
        ))}
      </div>
      <Notice>{result.error}</Notice>
      <div
        className={`presentation-detail-grid ${presentation.threadId ? "has-topic" : ""}`}
      >
        <div>
          {presentation.summary && (
            <section className="sharing-section">
              <h2>Summary & takeaways</h2>
              <p className="sharing-prose">{presentation.summary}</p>
            </section>
          )}
          <Slides
            presentation={presentation}
            pending={result.pending}
            onChanged={refresh}
          />
          {(presentation.paperIds.length > 0 || presentation.referenceUrl) && (
            <section className="sharing-section">
              <h2>References</h2>
              {!!presentation.paperIds.length && (
                <ul className="sharing-linked-papers">
                  {presentation.paperIds.map((paperId) => (
                    <LinkedPaper key={paperId} id={paperId} />
                  ))}
                </ul>
              )}
              {presentation.referenceUrl && (
                <a
                  className="sharing-reference"
                  href={presentation.referenceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open reference ↗<span>{presentation.referenceUrl}</span>
                </a>
              )}
            </section>
          )}
        </div>
        {presentation.threadId && !presentation.threadDeleted && (
          <PresentationTopic id={presentation.threadId} />
        )}
        {presentation.threadId && presentation.threadDeleted && (
          <aside className="presentation-topic panel">
            <h2>Topic in Trash</h2>
            <p className="muted">
              The linked topic has been deleted. This presentation is still
              available. Restoring the topic will reconnect its history.
            </p>
            <a href="#sharing-trash">View Trash →</a>
          </aside>
        )}
      </div>
      {editing && (
        <PresentationForm
          presentation={presentation}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            refresh();
          }}
        />
      )}
    </div>
  );
}
