import { useState } from "react";
import type { PaperView, Presentation } from "../shared/types.ts";
import {
  acceptedFileTypes,
  formatLabel,
  validateAttachment,
} from "./attachmentFormats.ts";
import {
  api,
  ApiError,
  uploadSlides,
  useAction,
  useDebouncedValue,
  useResource,
} from "./api.ts";
import { paperHref } from "./navigation.ts";
import { PaperPresentations } from "./sharing.tsx";
import { Loading, Modal, Notice } from "./ui.tsx";

export function LinkedPaper({
  id,
  onRemove,
}: {
  id: string;
  onRemove?: () => void;
}) {
  const result = useResource<PaperView>(`/papers/${id}`);
  return (
    <li className="sharing-linked-paper">
      <div>
        {result.data ? (
          <a href={paperHref(id)}>{result.data.title}</a>
        ) : (
          <span>
            {result.error ? "Paper could not be loaded" : "Loading paper…"}
          </span>
        )}
        {result.data && (
          <small>
            {result.data.conference} {result.data.year}
          </small>
        )}
        <Notice>{result.error}</Notice>
        <PaperPresentations paperId={id} compact />
      </div>
      {onRemove && (
        <button
          type="button"
          className="text-button"
          onClick={onRemove}
          aria-label={`Remove ${result.data?.title || "paper"}`}
        >
          Remove
        </button>
      )}
    </li>
  );
}

export function PresentationForm({
  presentation,
  defaultPresenter = "",
  initialThreadId = "",
  initialPaperId = "",
  onClose,
  onSaved,
}: {
  presentation?: Presentation;
  defaultPresenter?: string;
  initialThreadId?: string;
  initialPaperId?: string;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const localDate = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const [title, setTitle] = useState(presentation?.title || ""),
    [date, setDate] = useState(presentation?.date || localDate),
    [presenter, setPresenter] = useState(
      presentation?.presenter || defaultPresenter,
    ),
    [kind, setKind] = useState<Presentation["kind"]>(
      presentation?.kind || "paper",
    ),
    [tags, setTags] = useState(presentation?.tags.join(", ") || ""),
    [files, setFiles] = useState<File[]>([]),
    [saved, setSaved] = useState<Presentation | null>(null),
    [uploaded, setUploaded] = useState(0),
    [unconfirmed, setUnconfirmed] = useState(false),
    [paperIds, setPaperIds] = useState<string[]>(
      presentation?.paperIds || (initialPaperId ? [initialPaperId] : []),
    ),
    [query, setQuery] = useState("");
  const settled = useDebouncedValue(query.trim());
  const found = useResource<{ papers: PaperView[]; total: number }>(
    settled
      ? `/papers?${new URLSearchParams({ q: settled, limit: "10" })}`
      : null,
  );
  const action = useAction();
  const searching = found.pending || settled !== query.trim();
  function close() {
    if (action.busy) return;
    if (saved) onSaved(saved.id);
    else onClose();
  }
  async function save() {
    let record = saved;
    if (!record) {
      if (files.length > 20)
        throw new Error("Choose up to 20 files per presentation.");
      for (const file of files) validateAttachment(file);
      if (
        new Set(files.map((file) => file.name.toLowerCase())).size !==
        files.length
      )
        throw new Error("Choose files with distinct names.");
      const cleanTags = [
        ...new Map(
          tags
            .split(/[,，]/)
            .map((tag) => tag.trim())
            .filter(Boolean)
            .map((tag) => [tag.toLocaleLowerCase(), tag]),
        ).values(),
      ];
      if (cleanTags.length > 12 || cleanTags.some((tag) => tag.length > 40))
        throw new Error(
          "Use up to 12 tags, with no more than 40 characters each.",
        );
      try {
        record = await api<Presentation>(
          presentation ? `/presentations/${presentation.id}` : "/presentations",
          presentation ? "PATCH" : "POST",
          {
            title: title.trim(),
            date,
            presenter: presenter.trim(),
            kind,
            tags: cleanTags,
            paperIds,
            ...(!presentation && initialThreadId
              ? { threadId: initialThreadId }
              : {}),
            ...(presentation ? { revision: presentation.revision } : {}),
          },
        );
      } catch (error) {
        if (
          !presentation &&
          (!(error instanceof ApiError) || error.status === 0)
        ) {
          setUnconfirmed(true);
          throw new Error(
            "Creation could not be confirmed. Check the archive before creating another presentation.",
          );
        }
        throw error;
      }
      setSaved(record);
    } else {
      record = await api<Presentation>(`/presentations/${record.id}`);
    }
    for (let i = uploaded; i < files.length; i++) {
      const file = files[i];
      if (
        record.slides.some(
          (slide) => slide.name.toLowerCase() === file.name.toLowerCase(),
        )
      )
        throw new Error(
          `“${file.name}” is already attached. Open the presentation to check its files.`,
        );
      try {
        record = await uploadSlides<Presentation>(
          record.id,
          record.revision,
          file,
        );
      } catch (error) {
        throw new Error(
          `“${file.name}”: ${error instanceof Error ? error.message : "Upload failed."}`,
        );
      }
      setSaved(record);
      setUploaded(i + 1);
    }
    onSaved(record.id);
  }
  return (
    <Modal
      title={presentation ? "Edit presentation" : "New presentation"}
      wide
      onClose={close}
    >
      {saved && files.length > 0 && (
        <p role="status">
          Presentation saved. {uploaded} of {files.length} files uploaded.
        </p>
      )}
      <Notice>{action.error}</Notice>
      {action.errorStatus === 409 && !saved && (
        <p className="hint">
          Close this form and refresh the presentation to see the latest
          changes.
        </p>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(save);
        }}
        aria-busy={action.busy}
      >
        <fieldset
          className="sharing-form-fields"
          disabled={action.busy || !!saved || unconfirmed}
        >
          {!presentation && (
            <label className="field">
              <span>Upload files</span>
              <input
                type="file"
                multiple
                accept={acceptedFileTypes}
                aria-describedby="presentation-file-hint"
                onChange={(event) => {
                  const selected = Array.from(event.target.files || []);
                  const suggest = (file?: File) =>
                    file?.name
                      .replace(/\.[^.]+$/, "")
                      .trim()
                      .slice(0, 200) || "";
                  if (!title.trim() || title === suggest(files[0]))
                    setTitle(suggest(selected[0]));
                  setFiles(selected);
                  action.clear();
                }}
              />
            </label>
          )}
          {!presentation && (
            <p className="hint" id="presentation-file-hint">
              Optional · {formatLabel} · 50 MB per file
            </p>
          )}
          <label className="field">
            <span>Topic</span>
            <input
              autoFocus
              required
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="What is this talk about?"
            />
          </label>
          <div className="sharing-form-grid">
            <label className="field">
              <span>Date</span>
              <input
                required
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Presenter</span>
              <input
                required
                maxLength={120}
                value={presenter}
                onChange={(e) => setPresenter(e.target.value)}
                placeholder="Name or names"
              />
            </label>
            <label className="field">
              <span>Type</span>
              <select
                value={kind}
                onChange={(e) =>
                  setKind(e.target.value as Presentation["kind"])
                }
              >
                <option value="paper">Paper</option>
                <option value="technical">Technical</option>
              </select>
            </label>
          </div>
          <label className="field">
            <span>Tags</span>
            <input
              maxLength={1000}
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="e.g. RDMA, congestion control, tutorial"
              aria-describedby="presentation-tags-hint"
            />
          </label>
          <p className="hint" id="presentation-tags-hint">
            Optional · Separate tags with commas.
          </p>
          <section
            className="sharing-paper-picker"
            aria-labelledby="presentation-papers-heading"
          >
            <h3 id="presentation-papers-heading">Linked papers</h3>
            <p className="hint">
              Find papers in the library. Their previous presentations will
              appear below.
            </p>
            {!!paperIds.length && (
              <ul className="sharing-linked-papers">
                {paperIds.map((id) => (
                  <LinkedPaper
                    key={id}
                    id={id}
                    onRemove={() =>
                      setPaperIds((ids) => ids.filter((item) => item !== id))
                    }
                  />
                ))}
              </ul>
            )}
            <label className="field">
              <span>Search papers</span>
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search title, author, or abstract…"
              />
            </label>
            <Notice>{found.error}</Notice>
            {searching ? (
              <Loading />
            ) : settled && found.data ? (
              <>
                <div
                  className="sharing-paper-results"
                  aria-label="Matching papers"
                >
                  {found.data.papers.map((paper) => (
                    <label key={paper.id} className="sharing-paper-choice">
                      <input
                        type="checkbox"
                        checked={paperIds.includes(paper.id)}
                        onChange={(e) =>
                          setPaperIds((ids) =>
                            e.target.checked
                              ? [...ids, paper.id]
                              : ids.filter((id) => id !== paper.id),
                          )
                        }
                      />
                      <span>
                        <strong>{paper.title}</strong>
                        <small>
                          {paper.conference} {paper.year}
                        </small>
                      </span>
                    </label>
                  ))}
                </div>
                <p className="hint" role="status">
                  {found.data.total === 0
                    ? "No papers match. Try another title."
                    : found.data.total > 10
                      ? "Showing 10 matches. Refine your search to find another paper."
                      : `${found.data.total} ${found.data.total === 1 ? "paper" : "papers"} found.`}
                </p>
              </>
            ) : null}
          </section>
        </fieldset>
        <div className="modal-actions">
          <button type="button" onClick={close} disabled={action.busy}>
            {saved ? "Open presentation" : unconfirmed ? "Close" : "Cancel"}
          </button>
          <button className="primary" disabled={action.busy || unconfirmed}>
            {action.busy
              ? saved
                ? `Uploading ${Math.min(uploaded + 1, files.length)} of ${files.length}…`
                : "Saving…"
              : saved
                ? "Retry remaining files"
                : presentation
                  ? "Save changes"
                  : "Create presentation"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
