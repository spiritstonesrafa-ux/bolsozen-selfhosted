import { memo, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export type MessageResponseProps = {
  children: string;
  className?: string;
  isAnimating?: boolean;
};

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;
    if (token.startsWith("`")) {
      nodes.push(
        <code key={key} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    }
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function renderBlocks(source: string): ReactNode[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!line.trim()) {
      i += 1;
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: ReactNode[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i] ?? "")) {
        const text = (lines[i] ?? "").replace(/^\s*[-*]\s+/, "");
        items.push(<li key={items.length}>{renderInline(text, `ul-${key}-${items.length}`)}</li>);
        i += 1;
      }
      blocks.push(
        <ul key={key++} className="list-disc space-y-1 pl-5">
          {items}
        </ul>,
      );
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: ReactNode[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i] ?? "")) {
        const text = (lines[i] ?? "").replace(/^\s*\d+\.\s+/, "");
        items.push(<li key={items.length}>{renderInline(text, `ol-${key}-${items.length}`)}</li>);
        i += 1;
      }
      blocks.push(
        <ol key={key++} className="list-decimal space-y-1 pl-5">
          {items}
        </ol>,
      );
      continue;
    }

    const paragraphLines: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? "").trim() &&
      !/^\s*([-*]|\d+\.)\s+/.test(lines[i] ?? "")
    ) {
      paragraphLines.push(lines[i] ?? "");
      i += 1;
    }
    const content: ReactNode[] = [];
    paragraphLines.forEach((pLine, lineIdx) => {
      if (lineIdx > 0) content.push(<br key={`br-${key}-${lineIdx}`} />);
      content.push(...renderInline(pLine, `p-${key}-${lineIdx}`));
    });
    blocks.push(
      <p key={key++} className="whitespace-pre-wrap break-words">
        {content}
      </p>,
    );
  }

  return blocks;
}

export const MessageResponse = memo(
  ({ children, className }: MessageResponseProps) => (
    <div
      className={cn("size-full space-y-2 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0", className)}
    >
      {renderBlocks(children)}
    </div>
  ),
  (prevProps, nextProps) =>
    prevProps.children === nextProps.children && prevProps.isAnimating === nextProps.isAnimating,
);

MessageResponse.displayName = "MessageResponse";

export default MessageResponse;
