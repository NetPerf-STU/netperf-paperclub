import type { ReactNode } from "react";

// A reading view for meeting notes: never inject HTML or load remote images.
export function MarkdownExcerpt({ source }: { source: string }) {
  const lines = source.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  const limit = Math.min(lines.length, 1500);
  let i = 0;
  while (i < limit) {
    const line = lines[i++];
    if (!line.trim()) continue;
    const key = i;
    const fence = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const code = [];
      while (i < limit && !lines[i].trimStart().startsWith(fence[1]))
        code.push(lines[i++]);
      if (i < limit) i++;
      blocks.push(
        <pre key={key}>
          <code>{code.join("\n")}</code>
        </pre>,
      );
    } else if (/^#{1,6}\s/.test(line)) {
      blocks.push(<h3 key={key}>{line.replace(/^#{1,6}\s+/, "")}</h3>);
    } else if (/^\s*[-*+]\s/.test(line)) {
      const items = [line];
      while (i < limit && /^\s*[-*+]\s/.test(lines[i])) items.push(lines[i++]);
      blocks.push(
        <ul key={key}>
          {items.map((item, j) => (
            <li key={j}>{item.replace(/^\s*[-*+]\s+/, "")}</li>
          ))}
        </ul>,
      );
    } else {
      blocks.push(<p key={key}>{line}</p>);
    }
  }
  return (
    <div className="file-preview-markdown">
      {blocks}
      {lines.length > limit && <p>[Preview truncated]</p>}
    </div>
  );
}
