export const acceptedFileTypes = ".pdf,.ppt,.pptx,.md,.txt,.docx";
export const formatLabel = "PDF, PPT, PPTX, MD, TXT, DOCX";
export function validateAttachment(file: File | null): asserts file is File {
  if (!file) throw new Error("Choose a file first.");
  if (!/\.(pdf|ppt|pptx|md|txt|docx)$/i.test(file.name))
    throw new Error("Choose a supported file: " + formatLabel + ".");
  if (!file.size) throw new Error("This file is empty. Choose another file.");
  if (file.size > 50 * 1024 * 1024)
    throw new Error("Files must be 50 MB or smaller.");
}
