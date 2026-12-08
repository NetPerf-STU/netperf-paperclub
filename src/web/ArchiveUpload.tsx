import { useEffect, useRef, useState } from "react";
import type { Presentation } from "../shared/types.ts";
import { ApiError, uploadFile } from "./api.ts";
import { acceptedFileTypes, validateAttachment } from "./attachmentFormats.ts";

interface UploadItem {
  name: string;
  file?: File;
  state: "ready" | "sending" | "saved" | "failed";
  id?: string;
  error?: string;
  retry?: boolean;
}

export function ArchiveUpload({
  onNew,
  onUploaded,
}: {
  onNew: () => void;
  onUploaded: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const active = useRef(false);
  const mounted = useRef(true);
  const [items, setItems] = useState<UploadItem[]>([]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const busy = items.some(
    (item) => item.state === "ready" || item.state === "sending",
  );
  const completed = items.filter((item) => item.state === "saved").length;

  async function send(batch: UploadItem[]) {
    if (active.current) return;
    active.current = true;
    const update = () => {
      if (mounted.current) setItems([...batch]);
    };
    update();
    try {
      for (const item of batch) {
        if (!mounted.current || item.state !== "ready" || !item.file) continue;
        item.state = "sending";
        update();
        try {
          validateAttachment(item.file);
        } catch (error) {
          item.state = "failed";
          item.error = (error as Error).message;
          item.retry = false;
          item.file = undefined;
          update();
          continue;
        }
        try {
          const saved = await uploadFile<Presentation>(
            "/presentations/upload-file",
            item.file,
          );
          item.state = "saved";
          item.id = saved.id;
          item.file = undefined;
        } catch (error) {
          item.state = "failed";
          const unknown = !(error instanceof ApiError) || error.status === 0;
          item.error = unknown
            ? "Upload not confirmed. Check the archive before choosing this file again."
            : error.message;
          item.retry =
            !unknown && (error.status === 429 || error.status >= 500);
          if (!item.retry) item.file = undefined;
        }
        update();
      }
    } finally {
      active.current = false;
      if (mounted.current) onUploaded();
    }
  }
  return (
    <>
      <div className="page-heading archive-upload-heading">
        <div>
          <h1>Presentations</h1>
          <p id="archive-upload-hint">
            Add a weekly talk with its slides, or share a file on its own.
          </p>
        </div>
        <div className="archive-upload-actions">
          <input
            hidden
            type="file"
            multiple
            accept={acceptedFileTypes}
            aria-label="Choose files to upload"
            ref={input}
            onChange={(event) => {
              const files = Array.from(event.target.files || []);
              event.target.value = "";
              if (files.length)
                void send(
                  files.map((file) => ({
                    name: file.name,
                    file,
                    state: "ready",
                  })),
                );
            }}
          />
          <button className="primary" onClick={onNew}>
            New presentation
          </button>
          <button
            title="Upload standalone files without creating a presentation"
            disabled={busy}
            onClick={() => input.current?.click()}
            aria-describedby="archive-upload-hint"
          >
            Upload files
          </button>
        </div>
      </div>
      {items.length > 0 && (
        <section className="archive-upload-report" aria-label="File uploads">
          <div className="archive-upload-summary">
            <strong role="status">
              {busy ? "Uploading" : "Uploaded"} {completed} of {items.length}
            </strong>
            {!busy && (
              <button className="text-button" onClick={() => setItems([])}>
                Dismiss
              </button>
            )}
          </div>
          <ul>
            {items.map((item, index) => (
              <li key={index}>
                {item.id ? (
                  <a href={`#presentation/${item.id}`}>{item.name}</a>
                ) : (
                  <span>{item.name}</span>
                )}
                <span className={item.error ? "danger" : "muted"}>
                  {item.error ||
                    {
                      ready: "Queued",
                      sending: "Uploading…",
                      saved: "Uploaded",
                      failed: "Failed",
                    }[item.state]}
                </span>
                {item.retry && !busy && (
                  <button
                    className="text-button"
                    aria-label={`Retry ${item.name}`}
                    onClick={() => {
                      void send(
                        items.map((entry, i) =>
                          i === index
                            ? {
                                ...entry,
                                state: "ready",
                                error: undefined,
                                retry: false,
                              }
                            : { ...entry },
                        ),
                      );
                    }}
                  >
                    Retry
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
