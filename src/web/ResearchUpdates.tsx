import { useState } from "react";
import type { ResearchThreadDetail, ResearchUpdate } from "../shared/types.ts";
import { api, useAction } from "./api.ts";
import { ConfirmAction } from "./SharingActions.tsx";
import { Modal, Notice } from "./ui.tsx";

function EditUpdate({
  threadId,
  update,
  onClose,
  onChanged,
  onRefresh,
}: {
  threadId: string;
  update: ResearchUpdate;
  onClose: () => void;
  onChanged: () => void;
  onRefresh: () => void;
}) {
  const [body, setBody] = useState(update.body);
  const action = useAction();
  return (
    <Modal
      title="Edit update"
      onClose={() => {
        if (!action.busy) onClose();
      }}
    >
      <Notice>{action.error}</Notice>
      {action.errorStatus === 409 && (
        <button
          className="text-button"
          onClick={() => {
            onClose();
            onRefresh();
          }}
        >
          Refresh and close
        </button>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(async () => {
            await api<ResearchThreadDetail>(
              `/research-threads/${threadId}/updates/${update.id}`,
              "PATCH",
              { revision: update.revision, body: body.trim() },
            );
            onClose();
            onChanged();
          });
        }}
        aria-busy={action.busy}
      >
        <label className="field">
          <span>Update text</span>
          <textarea
            autoFocus
            required
            maxLength={10000}
            disabled={action.busy}
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
        </label>
        <div className="modal-actions">
          <button type="button" disabled={action.busy} onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={action.busy || !body.trim()}>
            {action.busy ? "Saving…" : "Save changes"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function UpdateMeta({ update }: { update: ResearchUpdate }) {
  return (
    <div className="activity-meta">
      <strong>{update.author.displayName}</strong>
      <time dateTime={new Date(update.createdAt).toISOString()}>
        {new Date(update.createdAt).toLocaleString("en", {
          year: "numeric",
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })}
      </time>
      {update.updatedAt > update.createdAt && (
        <span>
          Updated {new Date(update.updatedAt).toLocaleDateString("en")}
        </span>
      )}
    </div>
  );
}

export function ResearchUpdates({
  thread,
  pending = false,
  onChanged,
}: {
  thread: ResearchThreadDetail;
  pending?: boolean;
  onChanged: () => void;
}) {
  const [body, setBody] = useState(""),
    [success, setSuccess] = useState(""),
    [editing, setEditing] = useState<ResearchUpdate | null>(null),
    [deleting, setDeleting] = useState<ResearchUpdate | null>(null);
  const action = useAction();
  const busy = action.busy || pending;
  return (
    <section
      className="sharing-section"
      aria-labelledby="topic-updates-heading"
    >
      <h2 id="topic-updates-heading">Progress updates</h2>
      <p className="hint">
        Record an experiment, a useful reference, or a next step. You can
        correct your own updates or move them to Deleted updates.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(async () => {
            await api<ResearchThreadDetail>(
              `/research-threads/${thread.id}/updates`,
              "POST",
              { body: body.trim() },
            );
            setBody("");
            setSuccess("Update added to the topic history.");
            onChanged();
          });
        }}
        aria-busy={busy}
      >
        <label className="field">
          <span>Add an update</span>
          <textarea
            required
            maxLength={10000}
            disabled={busy}
            value={body}
            onChange={(event) => {
              setBody(event.target.value);
              setSuccess("");
            }}
            placeholder="What changed? What should the next person follow up on?"
          />
        </label>
        <button className="primary" disabled={busy || !body.trim()}>
          {action.busy ? "Posting…" : "Post update"}
        </button>
      </form>
      <Notice>{action.error}</Notice>
      {action.errorStatus === 409 && (
        <button
          className="text-button"
          onClick={() => {
            action.clear();
            onChanged();
          }}
        >
          Refresh updates
        </button>
      )}
      {success && (
        <p className="success" role="status">
          {success}
        </p>
      )}
      {thread.updates.length ? (
        <ol className="research-updates">
          {[...thread.updates].reverse().map((update) => (
            <li key={update.id}>
              <UpdateMeta update={update} />
              <p className="sharing-prose">{update.body}</p>
              {update.canEdit && (
                <div className="sharing-inline-actions">
                  <button disabled={busy} onClick={() => setEditing(update)}>
                    Edit update
                  </button>
                  <button
                    className="danger"
                    disabled={busy}
                    onClick={() => setDeleting(update)}
                  >
                    Delete update
                  </button>
                </div>
              )}
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted sharing-no-updates">
          No updates yet. Share the first next step.
        </p>
      )}
      {!!thread.trashedUpdates.length && (
        <details className="sharing-deleted-items">
          <summary>Deleted updates ({thread.trashedUpdates.length})</summary>
          <ol className="research-updates">
            {[...thread.trashedUpdates].reverse().map((update) => (
              <li key={update.id}>
                <UpdateMeta update={update} />
                <p className="sharing-prose">{update.body}</p>
                {update.canEdit && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      void action.run(async () => {
                        await api<ResearchThreadDetail>(
                          `/research-threads/${thread.id}/updates/${update.id}/restore`,
                          "POST",
                          { revision: update.revision },
                        );
                        setSuccess("Update restored to the topic history.");
                        onChanged();
                      })
                    }
                  >
                    Restore update
                  </button>
                )}
              </li>
            ))}
          </ol>
        </details>
      )}
      {editing && (
        <EditUpdate
          threadId={thread.id}
          update={editing}
          onClose={() => setEditing(null)}
          onRefresh={onChanged}
          onChanged={() => {
            setSuccess("Update saved.");
            onChanged();
          }}
        />
      )}
      {deleting && (
        <ConfirmAction
          title="Delete update?"
          confirmLabel="Move to trash"
          onClose={() => setDeleting(null)}
          onRefresh={onChanged}
          onConfirm={async () => {
            await api<ResearchThreadDetail>(
              `/research-threads/${thread.id}/updates/${deleting.id}`,
              "DELETE",
              { revision: deleting.revision },
            );
            setDeleting(null);
            setSuccess("Update moved to Deleted updates.");
            onChanged();
          }}
        >
          <p>Move this progress update to Deleted updates?</p>
          <blockquote className="sharing-update-preview">
            {deleting.body}
          </blockquote>
          <p className="muted">You can restore it from this topic later.</p>
        </ConfirmAction>
      )}
    </section>
  );
}
