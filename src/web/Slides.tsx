import { useRef, useState } from "react";
import type {
  Presentation,
  PresentationList,
  SlideAttachment,
} from "../shared/types.ts";
import {
  api,
  uploadSlides,
  useAction,
  useDebouncedValue,
  useResource,
} from "./api.ts";
import { ConfirmAction } from "./SharingActions.tsx";
import {
  acceptedFileTypes,
  formatLabel,
  validateAttachment,
} from "./attachmentFormats.ts";
import { PreviewButton } from "./FilePreview.tsx";
import { dateLabel } from "./sharing.tsx";
import { Loading, Modal, Notice } from "./ui.tsx";

type SlideOperation = "rename" | "move" | "replace" | "history" | "delete";
const fileSize = (size: number) =>
  size < 1024 * 1024
    ? `${Math.ceil(size / 1024)} KB`
    : `${(size / (1024 * 1024)).toFixed(1)} MB`;
function ManageSlide({
  presentation,
  slide,
  operation,
  onClose,
  onChanged,
  onDone,
}: {
  presentation: Presentation;
  slide: SlideAttachment;
  operation: SlideOperation;
  onClose: () => void;
  onChanged: () => void;
  onDone: (message: string, target?: Presentation) => void;
}) {
  const [name, setName] = useState(slide.name),
    [file, setFile] = useState<File | null>(null),
    [query, setQuery] = useState(""),
    [offset, setOffset] = useState(0),
    [target, setTarget] = useState<Presentation | null>(null);
  const settled = useDebouncedValue(query.trim());
  const targets = useResource<PresentationList>(
    operation === "move"
      ? `/presentations?${new URLSearchParams({ editable: "1", q: settled, offset: String(offset) })}`
      : null,
  );
  const searching = targets.pending || query.trim() !== settled;
  const action = useAction();
  const endpoint = `/presentations/${presentation.id}/slides/${slide.id}`;
  if (operation === "delete")
    return (
      <ConfirmAction
        title="Delete file?"
        confirmLabel="Move to trash"
        onClose={onClose}
        onRefresh={onChanged}
        onConfirm={async () => {
          await api<Presentation>(endpoint, "DELETE", {
            revision: presentation.revision,
          });
          onDone(`${slide.name} was moved to Deleted slides.`);
        }}
      >
        <p>
          Move <strong>{slide.name}</strong> to Deleted slides?
        </p>
        <p className="muted">
          The file and all of its versions can be restored from this
          presentation.
        </p>
      </ConfirmAction>
    );
  const title = {
    rename: "Rename file",
    move: "Move file",
    replace: "Replace file",
    history: "Version history",
  }[operation];
  return (
    <Modal
      title={title}
      wide={operation === "move" || operation === "history"}
      onClose={() => {
        if (!action.busy) onClose();
      }}
    >
      <p className="sharing-file-context">{slide.name}</p>
      <Notice>{action.error}</Notice>
      {action.errorStatus === 409 && (
        <button
          className="text-button"
          onClick={() => {
            onClose();
            onChanged();
          }}
        >
          Refresh and close
        </button>
      )}
      {operation === "history" ? (
        <>
          <p className="hint">
            Download any version. Restoring an earlier version keeps every
            version in the history.
          </p>
          <ol className="slide-version-list">
            {slide.versions.map((version) => (
              <li key={version.id}>
                <div>
                  <strong>
                    Version {version.version}
                    {version.version === slide.version ? " · Current" : ""}
                  </strong>
                  <a href={version.url} download={version.name}>
                    {version.name}
                  </a>
                  <small>
                    {fileSize(version.size)} ·{" "}
                    {new Date(version.createdAt).toLocaleString("en")}
                  </small>
                </div>
                <div className="sharing-inline-actions">
                  <a
                    href={version.url}
                    download={version.name}
                    aria-label={`Download version ${version.version}`}
                  >
                    Download
                  </a>
                  {presentation.canEdit &&
                    version.version !== slide.version && (
                      <button
                        disabled={action.busy}
                        onClick={() =>
                          void action.run(async () => {
                            await api<Presentation>(
                              `${endpoint}/versions/${version.id}/restore`,
                              "POST",
                              { revision: presentation.revision },
                            );
                            onDone(
                              `Version ${version.version} was restored. Previous versions are still available.`,
                            );
                          })
                        }
                      >
                        Restore version {version.version}
                      </button>
                    )}
                </div>
              </li>
            ))}
          </ol>
          <div className="modal-actions">
            <button disabled={action.busy} onClick={onClose}>
              Close
            </button>
            {action.busy && <span role="status">Restoring version…</span>}
          </div>
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void action.run(async () => {
              if (operation === "replace") {
                validateAttachment(file);
                await uploadSlides<Presentation>(
                  presentation.id,
                  presentation.revision,
                  file,
                  slide.id,
                );
                onDone(
                  `${slide.name} was replaced. Previous versions are still available.`,
                );
              } else if (operation === "rename") {
                await api(endpoint, "PATCH", {
                  revision: presentation.revision,
                  name: name.trim(),
                });
                onDone(`File renamed to ${name.trim()}.`);
              } else {
                if (!target)
                  throw new Error("Choose a destination presentation.");
                const moved = await api<{
                  source: Presentation;
                  target: Presentation;
                }>(endpoint, "PATCH", {
                  revision: presentation.revision,
                  targetPresentationId: target.id,
                  targetRevision: target.revision,
                });
                onDone(
                  `${slide.name} was moved to ${moved.target.title}.`,
                  moved.target,
                );
              }
            });
          }}
          aria-busy={action.busy}
        >
          <fieldset className="sharing-form-fields" disabled={action.busy}>
            {operation === "rename" && (
              <>
                <label className="field">
                  <span>File name</span>
                  <input
                    autoFocus
                    required
                    maxLength={240}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                <p className="hint">
                  Keep the file extension. A new name helps distinguish slides
                  without changing their contents.
                </p>
              </>
            )}
            {operation === "replace" && (
              <>
                <p>
                  Upload a corrected file.{" "}
                  <strong>Previous versions are kept.</strong>
                </p>
                <label className="field">
                  <span>Replacement slides</span>
                  <input
                    required
                    type="file"
                    accept={acceptedFileTypes}
                    onChange={(event) =>
                      setFile(event.target.files?.[0] || null)
                    }
                    aria-describedby="replacement-slides-hint"
                  />
                </label>
                <p className="hint" id="replacement-slides-hint">
                  {formatLabel} · Up to 50 MB
                </p>
              </>
            )}
            {operation === "move" && (
              <>
                <p>
                  Move this file and its complete version history to another
                  presentation you can edit.
                </p>
                <label className="field">
                  <span>Search presentations</span>
                  <input
                    autoFocus
                    type="search"
                    value={query}
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setOffset(0);
                    }}
                    placeholder="Search destination title, presenter, or topic…"
                  />
                </label>
                <Notice>{targets.error}</Notice>
                {searching ? (
                  <Loading />
                ) : (
                  <div className="slide-move-targets">
                    {targets.data?.presentations
                      .filter((item) => item.id !== presentation.id)
                      .map((item) => (
                        <label className="slide-move-choice" key={item.id}>
                          <input
                            type="radio"
                            name="slide-destination"
                            aria-label={item.title}
                            checked={target?.id === item.id}
                            onChange={() => setTarget(item)}
                          />
                          <span>
                            <strong>{item.title}</strong>
                            <small>
                              {dateLabel(item.date)} · {item.presenter}
                            </small>
                          </span>
                        </label>
                      ))}
                    {targets.data &&
                      !targets.data.presentations.some(
                        (item) => item.id !== presentation.id,
                      ) && (
                        <p className="muted">
                          No other editable presentations on this page. Try
                          another search or create the destination first.
                        </p>
                      )}
                  </div>
                )}
                {!!targets.data && targets.data.total > 50 && (
                  <div className="pagination">
                    <button
                      type="button"
                      disabled={searching || offset === 0}
                      onClick={() =>
                        setOffset((value) => Math.max(0, value - 50))
                      }
                    >
                      Previous
                    </button>
                    <span>Page {Math.floor(offset / 50) + 1}</span>
                    <button
                      type="button"
                      disabled={searching || offset + 50 >= targets.data.total}
                      onClick={() => setOffset((value) => value + 50)}
                    >
                      Next
                    </button>
                  </div>
                )}
                {target && (
                  <p className="hint" role="status">
                    Destination: <strong>{target.title}</strong>
                  </p>
                )}
              </>
            )}
            <div className="modal-actions">
              <button type="button" onClick={onClose}>
                Cancel
              </button>
              <button
                className="primary"
                disabled={
                  action.busy ||
                  (operation === "move" && (!target || searching)) ||
                  (operation === "replace" && !file)
                }
              >
                {action.busy
                  ? "Saving…"
                  : operation === "rename"
                    ? "Save name"
                    : operation === "replace"
                      ? "Replace file"
                      : "Move file"}
              </button>
            </div>
          </fieldset>
        </form>
      )}
    </Modal>
  );
}

export function Slides({
  presentation,
  pending = false,
  onChanged,
}: {
  presentation: Presentation;
  pending?: boolean;
  onChanged: () => void;
}) {
  const [file, setFile] = useState<File | null>(null),
    [success, setSuccess] = useState(""),
    [destination, setDestination] = useState<Presentation | null>(null),
    [managing, setManaging] = useState<{
      id: string;
      operation: SlideOperation;
    } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const action = useAction();
  const busy = action.busy || pending;
  const selected = presentation.slides.find(
    (slide) => slide.id === managing?.id,
  );
  function done(message: string, target?: Presentation) {
    setSuccess(message);
    setDestination(target || null);
    setManaging(null);
    onChanged();
  }
  return (
    <section className="sharing-section" aria-labelledby="slides-heading">
      <h2 id="slides-heading">
        {presentation.fileOnly ? "Files" : "Slides & documents"}
      </h2>
      {presentation.slides.length ? (
        <ul className="slide-files">
          {presentation.slides.map((slide) => (
            <li key={slide.id} aria-label={slide.name}>
              <div className="slide-file-summary">
                <div>
                  <a href={slide.url} download={slide.name}>
                    {slide.name}
                  </a>
                  <small>
                    {fileSize(slide.size)} · Version {slide.version}
                  </small>
                </div>
                <a
                  href={slide.url}
                  download={slide.name}
                  aria-label={`Download ${slide.name}`}
                >
                  Download ↓
                </a>
              </div>
              <div className="slide-file-actions">
                <PreviewButton file={slide} />
                {presentation.canEdit &&
                  (
                    [
                      ["rename", "Rename"],
                      ["move", "Move"],
                      ["replace", "Replace"],
                    ] as const
                  ).map(([operation, label]) => (
                    <button
                      key={operation}
                      disabled={busy}
                      onClick={() => {
                        action.clear();
                        setManaging({ id: slide.id, operation });
                      }}
                    >
                      {label}
                    </button>
                  ))}
                <button
                  disabled={busy}
                  onClick={() =>
                    setManaging({ id: slide.id, operation: "history" })
                  }
                >
                  Version history
                </button>
                {presentation.canEdit && (
                  <button
                    className="danger"
                    disabled={busy}
                    onClick={() =>
                      setManaging({ id: slide.id, operation: "delete" })
                    }
                  >
                    Delete file
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No slides have been added yet.</p>
      )}
      {presentation.canEdit && presentation.slides.length < 20 && (
        <form
          className="slides-upload"
          onSubmit={(event) => {
            event.preventDefault();
            void action.run(async () => {
              setSuccess("");
              setDestination(null);
              validateAttachment(file);
              await uploadSlides<Presentation>(
                presentation.id,
                presentation.revision,
                file,
              );
              setSuccess(`${file.name} was uploaded.`);
              setFile(null);
              if (input.current) input.current.value = "";
              onChanged();
            });
          }}
          aria-busy={busy}
        >
          <label className="field">
            <span>{presentation.fileOnly ? "Add files" : "Add slides"}</span>
            <input
              ref={input}
              type="file"
              accept={acceptedFileTypes}
              disabled={busy}
              onChange={(event) => {
                setFile(event.target.files?.[0] || null);
                setSuccess("");
                action.clear();
              }}
              aria-describedby="slides-file-hint"
            />
          </label>
          <p className="hint" id="slides-file-hint">
            {formatLabel} · Up to 50 MB per file. To correct an existing file,
            choose Replace to keep its history.
          </p>
          <button className="primary" disabled={!file || busy}>
            {action.busy ? "Uploading…" : "Upload slides"}
          </button>
        </form>
      )}
      <Notice>{action.error}</Notice>
      {action.errorStatus === 409 && (
        <button
          className="text-button"
          onClick={() => {
            action.clear();
            onChanged();
          }}
        >
          Refresh presentation
        </button>
      )}
      {success && (
        <p className="success" role="status">
          {success}
          {destination && (
            <>
              {" "}
              <a href={`#presentation/${destination.id}`}>Open destination →</a>
            </>
          )}
        </p>
      )}
      {presentation.canEdit && !!presentation.trashedSlides.length && (
        <details className="sharing-deleted-items">
          <summary>
            Deleted slides ({presentation.trashedSlides.length})
          </summary>
          <p className="hint">
            Restore a file together with its previous versions.
          </p>
          <ul className="slide-files">
            {presentation.trashedSlides.map((slide) => (
              <li key={slide.id} aria-label={slide.name}>
                <div className="slide-file-summary">
                  <div>
                    <strong>{slide.name}</strong>
                    <small>
                      {fileSize(slide.size)} · {slide.versions.length}{" "}
                      {slide.versions.length === 1 ? "version" : "versions"}
                    </small>
                  </div>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void action.run(async () => {
                        await api<Presentation>(
                          `/presentations/${presentation.id}/slides/${slide.id}/restore`,
                          "POST",
                          { revision: presentation.revision },
                        );
                        done(`${slide.name} was restored.`);
                      })
                    }
                  >
                    Restore file
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </details>
      )}
      {managing && selected && (
        <ManageSlide
          presentation={presentation}
          slide={selected}
          operation={managing.operation}
          onClose={() => setManaging(null)}
          onChanged={onChanged}
          onDone={done}
        />
      )}
    </section>
  );
}
