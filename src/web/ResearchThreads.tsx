import { useState } from "react";
import type { ResearchThread, ResearchThreadDetail } from "../shared/types.ts";
import { api, navigate, useAction, useResource } from "./api.ts";
import { PresentationForm } from "./PresentationForm.tsx";
import { ResearchUpdates } from "./ResearchUpdates.tsx";
import { DeletedRecord, DeleteSharingRecord } from "./SharingActions.tsx";
import { PresentationCard, SharingNav } from "./sharing.tsx";
import { Back, Empty, Loading, Modal, Notice } from "./ui.tsx";

function ThreadForm({
  thread,
  onClose,
  onSaved,
}: {
  thread?: ResearchThread;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const [title, setTitle] = useState(thread?.title || ""),
    [description, setDescription] = useState(thread?.description || ""),
    [status, setStatus] = useState<ResearchThread["status"]>(
      thread?.status || "active",
    ),
    [progress, setProgress] = useState(thread?.progress || ""),
    [openQuestions, setOpenQuestions] = useState(thread?.openQuestions || "");
  const action = useAction();
  return (
    <Modal
      title={thread ? "Edit follow-up topic" : "New follow-up topic"}
      onClose={() => {
        if (!action.busy) onClose();
      }}
    >
      <Notice>{action.error}</Notice>
      {action.errorStatus === 409 && (
        <p className="hint">
          Your changes are still here. Close this form and refresh the topic to
          see the latest version before editing again.
        </p>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(async () => {
            const result = await api<ResearchThreadDetail>(
              thread ? `/research-threads/${thread.id}` : "/research-threads",
              thread ? "PATCH" : "POST",
              {
                title: title.trim(),
                description: description.trim(),
                status,
                progress: progress.trim(),
                openQuestions: openQuestions.trim(),
                ...(thread ? { revision: thread.revision } : {}),
              },
            );
            onSaved(result.id);
          });
        }}
        aria-busy={action.busy}
      >
        <fieldset className="sharing-form-fields" disabled={action.busy}>
          <label className="field">
            <span>Topic title</span>
            <input
              autoFocus
              required
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Low-latency RDMA transport"
            />
          </label>
          <label className="field">
            <span>Status</span>
            <select
              value={status}
              onChange={(e) =>
                setStatus(e.target.value as ResearchThread["status"])
              }
            >
              <option value="active">Active</option>
              <option value="paused">Paused</option>
              <option value="completed">Completed</option>
            </select>
          </label>
          <label className="field">
            <span>Description</span>
            <textarea
              maxLength={10000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What question or direction connects these presentations?"
            />
          </label>
          <label className="field">
            <span>Current progress</span>
            <textarea
              maxLength={10000}
              value={progress}
              onChange={(e) => setProgress(e.target.value)}
              placeholder="What do we know so far? What has been tried?"
            />
          </label>
          <label className="field">
            <span>Open questions</span>
            <textarea
              maxLength={10000}
              value={openQuestions}
              onChange={(e) => setOpenQuestions(e.target.value)}
              placeholder="What still needs investigation? What could someone pick up next?"
            />
          </label>
          <div className="modal-actions">
            <button type="button" onClick={onClose}>
              Cancel
            </button>
            <button className="primary" disabled={action.busy}>
              {action.busy
                ? "Saving…"
                : thread
                  ? "Save changes"
                  : "Create topic"}
            </button>
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}

export function ResearchThreadsPage() {
  const [creating, setCreating] = useState(false),
    [query, setQuery] = useState(""),
    [status, setStatus] = useState(""),
    [version, setVersion] = useState(0);
  const result = useResource<{ threads: ResearchThread[] }>(
    "/research-threads",
    version,
  );
  const matches = result.data?.threads.filter(
    (thread) =>
      (!status || thread.status === status) &&
      `${thread.title} ${thread.description} ${thread.progress} ${thread.openQuestions}`
        .toLocaleLowerCase()
        .includes(query.trim().toLocaleLowerCase()),
  );
  return (
    <div className="sharing-page">
      <div className="page-heading">
        <div>
          <h1>Topic follow-up</h1>
          <p>
            Connect presentations, keep track of progress, and leave a clear
            next step.
          </p>
        </div>
        <button className="primary" onClick={() => setCreating(true)}>
          New topic
        </button>
      </div>
      <SharingNav topics />
      <div className="thread-filters">
        <label className="field">
          <span>Search topics</span>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Topic, progress, or open question…"
          />
        </label>
        <label className="field">
          <span>Status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="paused">Paused</option>
            <option value="completed">Completed</option>
          </select>
        </label>
      </div>
      <div className="sharing-results-bar">
        <span role="status">
          {matches
            ? `${matches.length} ${matches.length === 1 ? "topic" : "topics"}`
            : "Loading…"}
        </span>
        {(query || status) && (
          <button
            className="text-button"
            onClick={() => {
              setQuery("");
              setStatus("");
            }}
          >
            Reset filters
          </button>
        )}
        <button
          className="text-button"
          disabled={result.pending}
          onClick={() => setVersion((value) => value + 1)}
        >
          Refresh
        </button>
      </div>
      <Notice>{result.error}</Notice>
      <div aria-busy={result.pending}>
        {result.loading ? (
          <Loading />
        ) : matches?.length ? (
          <div className="thread-list">
            {matches.map((thread) => (
              <article className="thread-card" key={thread.id}>
                <div className="split">
                  <span className={`badge sharing-status ${thread.status}`}>
                    {thread.status}
                  </span>
                  <span className="muted">
                    {thread.presentationCount}{" "}
                    {thread.presentationCount === 1
                      ? "presentation"
                      : "presentations"}
                  </span>
                </div>
                <h2>
                  <a href={`#research-thread/${thread.id}`}>{thread.title}</a>
                </h2>
                <p className="presentation-summary excerpt">
                  {thread.description ||
                    thread.progress ||
                    "Link related presentations and record what comes next."}
                </p>
                {thread.openQuestions && (
                  <div className="thread-next">
                    <strong>Open questions</strong>
                    <p className="excerpt">{thread.openQuestions}</p>
                  </div>
                )}
                <a href={`#research-thread/${thread.id}`}>
                  Continue this topic →
                </a>
              </article>
            ))}
          </div>
        ) : !result.error ? (
          <Empty
            title={
              query || status
                ? "No matching topics"
                : "Give a topic a place to continue"
            }
          >
            {query || status
              ? "Try a different search or status."
              : "Start a topic to connect related presentations, capture current progress, and keep open questions visible."}
          </Empty>
        ) : null}
      </div>
      {creating && (
        <ThreadForm
          onClose={() => setCreating(false)}
          onSaved={(id) => navigate(`research-thread/${id}`)}
        />
      )}
    </div>
  );
}

export function ResearchThreadPage({
  id,
  defaultPresenter,
}: {
  id: string;
  defaultPresenter: string;
}) {
  const [version, setVersion] = useState(0),
    [editing, setEditing] = useState(false),
    [creating, setCreating] = useState(false);
  const result = useResource<ResearchThreadDetail>(
    `/research-threads/${id}`,
    version,
  );
  const refresh = () => setVersion((value) => value + 1);
  if (result.loading) return <Loading />;
  if (!result.data)
    return (
      <>
        <SharingNav topics />
        <Back to="research-threads" label="Topic follow-up" />
        <Notice>{result.error}</Notice>
        <button onClick={refresh}>Try again</button>
      </>
    );
  const thread = result.data;
  if (thread.deletedAt)
    return (
      <div className="sharing-detail">
        <SharingNav trash />
        <DeletedRecord
          kind="topic"
          id={id}
          title={thread.title}
          revision={thread.revision}
          onRestored={refresh}
        />
      </div>
    );
  return (
    <div className="sharing-detail">
      <SharingNav topics />
      <Back to="research-threads" label="Topic follow-up" />
      <div className="page-heading presentation-detail-heading">
        <div>
          <div className="eyebrow">Topic follow-up</div>
          <h1>{thread.title}</h1>
          <span className={`badge sharing-status ${thread.status}`}>
            {thread.status}
          </span>
        </div>
        <div className="sharing-heading-actions">
          <button onClick={refresh} disabled={result.pending}>
            Refresh
          </button>
          {thread.canEdit && (
            <button onClick={() => setEditing(true)} disabled={result.pending}>
              Edit topic
            </button>
          )}
          {thread.canEdit && (
            <DeleteSharingRecord
              kind="topic"
              id={id}
              title={thread.title}
              revision={thread.revision}
              disabled={result.pending}
              onRefresh={refresh}
            />
          )}
        </div>
      </div>
      <Notice>{result.error}</Notice>
      {thread.description && (
        <p className="sharing-prose thread-description">{thread.description}</p>
      )}
      <div className="thread-overview">
        <section className="panel">
          <h2>Current progress</h2>
          <p className={`sharing-prose ${thread.progress ? "" : "muted"}`}>
            {thread.progress ||
              "No progress summary yet. Add an update below to share what you have learned."}
          </p>
        </section>
        <section className="panel">
          <h2>Open questions</h2>
          <p className={`sharing-prose ${thread.openQuestions ? "" : "muted"}`}>
            {thread.openQuestions || "No open questions recorded yet."}
          </p>
        </section>
      </div>
      <section
        className="sharing-section"
        aria-labelledby="topic-presentations-heading"
      >
        <div className="split">
          <h2 id="topic-presentations-heading">Presentation timeline</h2>
          <button onClick={() => setCreating(true)}>Add presentation</button>
        </div>
        {thread.presentations.length ? (
          <div className="presentation-timeline">
            {thread.presentations.map((presentation) => (
              <PresentationCard
                key={presentation.id}
                presentation={presentation}
              />
            ))}
          </div>
        ) : (
          <p className="muted">
            No presentations are linked yet. Add one here to include it in this
            timeline.
          </p>
        )}
      </section>
      <ResearchUpdates
        thread={thread}
        pending={result.pending}
        onChanged={refresh}
      />
      {editing && (
        <ThreadForm
          thread={thread}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            refresh();
          }}
        />
      )}
      {creating && (
        <PresentationForm
          defaultPresenter={defaultPresenter}
          initialThreadId={id}
          onClose={() => setCreating(false)}
          onSaved={(presentationId) =>
            navigate(`presentation/${presentationId}`)
          }
        />
      )}
    </div>
  );
}
