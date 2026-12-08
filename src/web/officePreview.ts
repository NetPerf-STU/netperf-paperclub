// Read only the Office XML parts needed for a plain-text preview. Never
// resolve relationships, fetch external resources, or render document markup.
const MiB = 1024 * 1024;
const maxPart = 2 * MiB;
const maxTotal = 8 * MiB;
const maxCharacters = 64_000;
const maxSlides = 100;
const decode = new TextDecoder();
const invalid = () => new Error("This Office document could not be read.");
const tooLarge = () =>
  new Error("This document is too large to preview. Download it instead.");

interface Part {
  name: string;
  offset: number;
  compressed: number;
  size: number;
  method: number;
}

async function directory(file: Blob, ext: "docx" | "pptx") {
  const tail = new DataView(await file.slice(-65557).arrayBuffer());
  let end = tail.byteLength - 22;
  for (; end >= 0; end--)
    if (
      tail.getUint32(end, true) === 0x06054b50 &&
      end + 22 + tail.getUint16(end + 20, true) === tail.byteLength
    )
      break;
  if (end < 0 || tail.getUint32(end + 4, true) !== 0) throw invalid();
  const count = tail.getUint16(end + 10, true);
  const bytes = tail.getUint32(end + 12, true);
  const start = tail.getUint32(end + 16, true);
  if (count > 4096 || bytes > MiB) throw tooLarge();
  if (start + bytes > file.size - tail.byteLength + end) throw invalid();
  const data = new DataView(
    await file.slice(start, start + bytes).arrayBuffer(),
  );
  const parts = new Map<string, Part>();
  let pos = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > data.byteLength || data.getUint32(pos, true) !== 0x02014b50)
      throw invalid();
    const nameLen = data.getUint16(pos + 28, true);
    const next =
      pos +
      46 +
      nameLen +
      data.getUint16(pos + 30, true) +
      data.getUint16(pos + 32, true);
    if (next > data.byteLength) throw invalid();
    const name = decode.decode(new Uint8Array(data.buffer, pos + 46, nameLen));
    if (
      ext === "docx"
        ? name === "word/document.xml"
        : /^ppt\/slides\/slide[1-9]\d{0,8}\.xml$/.test(name)
    ) {
      if (parts.has(name) || data.getUint16(pos + 8, true) & 1) throw invalid();
      parts.set(name, {
        name,
        offset: data.getUint32(pos + 42, true),
        compressed: data.getUint32(pos + 20, true),
        size: data.getUint32(pos + 24, true),
        method: data.getUint16(pos + 10, true),
      });
    }
    pos = next;
  }
  if (!parts.size) throw invalid();
  return { parts: [...parts.values()], directoryStart: start };
}

async function readPart(file: Blob, p: Part, limit: number) {
  if (p.size > maxPart || p.compressed > maxPart) throw tooLarge();
  if (p.offset + 30 > limit) throw invalid();
  const local = new DataView(
    await file.slice(p.offset, p.offset + 30).arrayBuffer(),
  );
  if (
    local.getUint32(0, true) !== 0x04034b50 ||
    local.getUint16(8, true) !== p.method
  )
    throw invalid();
  const nameLength = local.getUint16(26, true);
  const start = p.offset + 30 + nameLength + local.getUint16(28, true);
  if (
    start + p.compressed > limit ||
    nameLength !== p.name.length ||
    (await file.slice(p.offset + 30, p.offset + 30 + nameLength).text()) !==
      p.name
  )
    throw invalid();
  const part = file.slice(start, start + p.compressed);
  if (p.method === 0) {
    if (p.size !== p.compressed) throw invalid();
    return part.text();
  }
  if (p.method !== 8) throw invalid();
  const reader = part
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"))
    .getReader();
  const out = new Uint8Array(p.size);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > p.size) {
        await reader.cancel();
        throw tooLarge();
      }
      out.set(value, size);
      size += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  if (size !== p.size) throw invalid();
  return decode.decode(out);
}

function textOfPart(xml: string, remaining: number) {
  // Office XML needs no DTDs. Reject them before parsing, including internal
  // entity definitions. Limit nodes as well as bytes for very dense XML.
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw invalid();
  let tags = 0;
  for (let i = xml.indexOf("<"); i !== -1; i = xml.indexOf("<", i + 1))
    if (++tags > 100_000) throw tooLarge();
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw invalid();
  const walker = doc.createTreeWalker(
    doc,
    NodeFilter.SHOW_ELEMENT |
      NodeFilter.SHOW_TEXT |
      NodeFilter.SHOW_CDATA_SECTION,
  );
  let text = "";
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      const tag = (n as Element).localName;
      if (tag === "p" || tag === "br") text += "\n";
      if (tag === "tab") text += "\t";
    } else if (n.parentElement?.localName === "t") text += n.nodeValue || "";
    if (text.length > remaining) break;
  }
  return text;
}

export async function officePreview(
  file: Blob,
  ext: "docx" | "pptx",
): Promise<string> {
  const { parts, directoryStart } = await directory(file, ext);
  const number = (part: Part) =>
    Number(part.name.match(/slide(\d+)\.xml$/)?.[1] || 0);
  parts.sort((a, b) => number(a) - number(b));
  let total = 0,
    output = "",
    hasText = false;
  for (const [index, part] of parts.entries()) {
    if (index >= maxSlides) return output.trim() + "\n\n[Preview truncated]";
    total += part.size;
    if (total > maxTotal) throw tooLarge();
    const xml = await readPart(file, part, directoryStart);
    const raw = textOfPart(xml, maxCharacters - output.length);
    const content = raw.trim();
    if (content) hasText = true;
    if (ext === "pptx") output += `Slide ${number(part)}\n`;
    output += (content || "[No extractable text]") + "\n\n";
    if (output.length > maxCharacters)
      return (
        output.slice(0, maxCharacters).trimEnd() + "\n\n[Preview truncated]"
      );
  }
  if (!hasText)
    throw new Error(
      "No text could be extracted. Download the original to see images and layout.",
    );
  return output.trim();
}
