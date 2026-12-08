import { useEffect, useState } from "react";
import type { SlideVersion } from "../shared/types.ts";
import { MarkdownExcerpt } from "./MarkdownExcerpt.tsx";
import { Modal, Loading, Notice } from "./ui.tsx";

const textLimit = 256 * 1024;

// Stop downloading large text documents as soon as the preview is full.
async function readExcerpt(response: Response) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = "",
    remaining = textLimit;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      text += decoder.decode(value.subarray(0, remaining), { stream: true });
      remaining -= Math.min(value.length, remaining);
      if (remaining === 0) {
        await reader.cancel();
        return text + decoder.decode() + "\n\n[Preview limited to 256 KiB]";
      }
    }
  } finally {
    reader.releaseLock();
  }
}

type Preview = { text: string } | { pdf: string } | { error: string };
function Viewer({
  file,
  onClose,
}: {
  file: SlideVersion;
  onClose: () => void;
}) {
  const ext = file.name.split(".").pop()!.toLowerCase();
  const [content, setContent] = useState<Preview | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = "";
    async function load(): Promise<Preview> {
      const response = await fetch(file.url, {
        signal: controller.signal,
        credentials: "same-origin",
      });
      if (!response.ok)
        throw new Error(
          "This file is no longer available. Refresh the archive and try again.",
        );
      if (ext === "md" || ext === "txt")
        return { text: await readExcerpt(response) };
      const blob = await response.blob();
      controller.signal.throwIfAborted();
      if (ext === "pdf") {
        objectUrl = URL.createObjectURL(
          new Blob([blob], { type: "application/pdf" }),
        );
        return { pdf: objectUrl };
      }
      const { officePreview } = await import("./officePreview.ts");
      return {
        text: await officePreview(blob, ext === "pptx" ? "pptx" : "docx"),
      };
    }
    load()
      .then((v) => {
        if (!controller.signal.aborted) setContent(v);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setContent({
            error:
              "Preview unavailable. Download the original file to open it.",
          });
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [file.url, ext]);
  return (
    <Modal wide title={file.name} onClose={onClose}>
      <div className="file-preview-bar">
        <span>
          {ext === "pptx" || ext === "docx"
            ? "Text preview · download for the original layout"
            : ext === "md"
              ? "Markdown preview"
              : "File preview"}
        </span>
        <a href={file.url} download={file.name}>
          Download original
        </a>
      </div>
      {!content ? (
        <Loading />
      ) : "error" in content ? (
        <Notice>{content.error}</Notice>
      ) : "pdf" in content ? (
        <iframe
          className="file-preview-pdf"
          title={file.name}
          src={content.pdf}
          referrerPolicy="no-referrer"
        />
      ) : ext === "md" ? (
        <MarkdownExcerpt source={content.text} />
      ) : (
        <pre className="file-preview-text">
          {content.text || "No text to preview."}
        </pre>
      )}
    </Modal>
  );
}

export function PreviewButton({ file }: { file: SlideVersion }) {
  const [open, setOpen] = useState(false);
  if (!/\.(pdf|md|txt|docx|pptx)$/i.test(file.name)) return null;
  return (
    <>
      <button
        className="text-button preview-link"
        onClick={() => setOpen(true)}
      >
        Preview
      </button>
      {open && (
        <Viewer key={file.url} file={file} onClose={() => setOpen(false)} />
      )}
    </>
  );
}
