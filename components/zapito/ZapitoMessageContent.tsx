"use client";

import type { ReactNode } from "react";
import Link from "next/link";

import { cn } from "@/lib/utils";

type TextAlign = "left" | "center" | "right";

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseTableAlignments(line: string): TextAlign[] {
  return splitTableRow(line.trim()).map((c) => {
    if (c.startsWith(":") && c.endsWith(":")) return "center";
    if (c.endsWith(":")) return "right";
    return "left";
  });
}

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

function isBulletLine(line: string): { indent: number; text: string } | null {
  const m = line.match(/^(\s*)(?:[-*•])\s+(.+)$/);
  if (!m) return null;
  return { indent: (m[1] ?? "").length, text: m[2] ?? "" };
}

function isOrderedLine(line: string): { indent: number; num: string; text: string } | null {
  const m = line.match(/^(\s*)(\d+)\.\s+(.+)$/);
  if (!m) return null;
  return { indent: (m[1] ?? "").length, num: m[2] ?? "", text: m[3] ?? "" };
}

function isHeadingLine(line: string): { level: number; text: string } | null {
  const m = line.match(/^(#{1,4})\s+(.+)$/);
  if (!m) return null;
  return { level: (m[1] ?? "").length, text: m[2] ?? "" };
}

function isHrLine(line: string): boolean {
  return /^(?:-{3,}|\*{3,}|_{3,})$/.test(line.trim());
}

function isBlockquoteLine(line: string): string | null {
  const m = line.match(/^>\s?(.*)$/);
  return m ? (m[1] ?? "") : null;
}

const INLINE_TOKEN_SOURCE =
  "(`[^`\\n]+`)|(\\[[^\\]]+\\]\\(\\/app\\/[^\\s)]+\\))|(<u>[\\s\\S]+?<\\/u>)|(\\*\\*\\*[^*\\n]+?\\*\\*\\*)|(\\*\\*[^*\\n]+?\\*\\*)|(__[^_\\n]+?__)|(~~[^~\\n]+?~~)|(\\*[^*\\s][^*\\n]*?\\*|\\*[^*\\s]\\*)|((?:^|(?<=[^\\p{L}\\p{N}_]))_[^_\\s][^_\\n]*?_(?=[^\\p{L}\\p{N}_]|$))";

function renderInline(text: string, depth = 0): ReactNode {
  if (!text || depth > 5) return text;

  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;

  const tokenRegex = new RegExp(INLINE_TOKEN_SOURCE, "gu");
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const full = match[0];

    if (match[1]) {
      // Inline code
      nodes.push(
        <code
          key={key++}
          className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground"
        >
          {full.slice(1, -1)}
        </code>,
      );
    } else if (match[2]) {
      // Internal /app/... link
      const linkMatch = full.match(/^\[([^\]]+)\]\((\/app\/[^\s)]+)\)$/);
      const label = linkMatch?.[1];
      const href = linkMatch?.[2];
      if (label !== undefined && href !== undefined) {
        nodes.push(
          <Link
            key={key++}
            href={href}
            className="font-medium text-primary underline decoration-primary/50 underline-offset-2 transition hover:decoration-primary"
          >
            {renderInline(label, depth + 1)}
          </Link>,
        );
      } else {
        nodes.push(full);
      }
    } else if (match[3]) {
      // <u>sublinhado</u>
      const inner = full.slice(3, -4);
      nodes.push(
        <u key={key++} className="underline decoration-primary/70 underline-offset-2">
          {renderInline(inner, depth + 1)}
        </u>,
      );
    } else if (match[4]) {
      // ***negrito e itálico***
      const inner = full.slice(3, -3);
      nodes.push(
        <strong key={key++} className="font-semibold text-foreground">
          <em className="italic">{renderInline(inner, depth + 1)}</em>
        </strong>,
      );
    } else if (match[5]) {
      // **negrito**
      const inner = full.slice(2, -2);
      nodes.push(
        <strong key={key++} className="font-semibold text-foreground">
          {renderInline(inner, depth + 1)}
        </strong>,
      );
    } else if (match[6]) {
      // __sublinhado__
      const inner = full.slice(2, -2);
      nodes.push(
        <u key={key++} className="underline decoration-primary/70 underline-offset-2">
          {renderInline(inner, depth + 1)}
        </u>,
      );
    } else if (match[7]) {
      // ~~tachado~~
      const inner = full.slice(2, -2);
      nodes.push(
        <del key={key++} className="text-muted-foreground line-through">
          {renderInline(inner, depth + 1)}
        </del>,
      );
    } else if (match[8] || match[9]) {
      // *itálico* ou _itálico_
      const inner = full.slice(1, -1);
      nodes.push(
        <em key={key++} className="italic text-foreground/90">
          {renderInline(inner, depth + 1)}
        </em>,
      );
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes.length === 1 ? nodes[0] : nodes;
}

export function ZapitoMessageContent({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";

    if (line.trim() === "") {
      i++;
      continue;
    }

    // 1. Bloco de código ```
    if (line.trim().startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const cur = lines[i] ?? "";
        if (cur.trim().startsWith("```")) break;
        codeLines.push(cur);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        <pre
          key={blockKey++}
          className="overflow-x-auto rounded-xl border bg-muted/60 px-3 py-2 font-mono text-[11px] leading-relaxed text-foreground"
        >
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    // 2. Tabela Markdown (cabeçalho + separador |---|)
    const nextLine = lines[i + 1];
    if (line.includes("|") && nextLine !== undefined && isTableSeparatorLine(nextLine)) {
      const headers = splitTableRow(line);
      const alignments = parseTableAlignments(nextLine);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const cur = lines[i] ?? "";
        if (cur.trim() === "" || !cur.includes("|") || isHrLine(cur)) break;
        rows.push(splitTableRow(cur));
        i++;
      }

      blocks.push(
        <div
          key={blockKey++}
          className="overflow-x-auto rounded-xl border border-border/70 bg-background/50"
        >
          <table className="w-full border-collapse text-[11.5px]">
            <thead>
              <tr className="border-b border-border/70 bg-muted/50">
                {headers.map((h, colIdx) => (
                  <th
                    key={colIdx}
                    className={cn(
                      "px-3 py-2 font-semibold text-foreground",
                      alignments[colIdx] === "right"
                        ? "text-right"
                        : alignments[colIdx] === "center"
                          ? "text-center"
                          : "text-left",
                    )}
                  >
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIdx) => (
                <tr
                  key={rowIdx}
                  className="border-b border-border/40 last:border-b-0 odd:bg-transparent even:bg-muted/20"
                >
                  {headers.map((_, colIdx) => (
                    <td
                      key={colIdx}
                      className={cn(
                        "px-3 py-1.5 text-foreground/90",
                        alignments[colIdx] === "right"
                          ? "text-right font-medium tabular-nums"
                          : alignments[colIdx] === "center"
                            ? "text-center"
                            : "text-left",
                      )}
                    >
                      {renderInline(row[colIdx] ?? "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // 3. Divisor horizontal
    if (isHrLine(line)) {
      blocks.push(<hr key={blockKey++} className="my-1.5 border-border/60" />);
      i++;
      continue;
    }

    // 4. Título (# .. ####)
    const heading = isHeadingLine(line);
    if (heading) {
      blocks.push(
        <h4
          key={blockKey++}
          className={cn(
            "font-semibold tracking-tight text-foreground",
            heading.level <= 2 ? "pt-1 text-[13px]" : "pt-0.5 text-xs",
          )}
        >
          {renderInline(heading.text)}
        </h4>,
      );
      i++;
      continue;
    }

    // 5. Citação / destaque (> )
    if (isBlockquoteLine(line) !== null) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const q = isBlockquoteLine(lines[i] ?? "");
        if (q === null) break;
        quoteLines.push(q);
        i++;
      }
      blocks.push(
        <blockquote
          key={blockKey++}
          className="space-y-1 rounded-r-xl border-l-2 border-primary/70 bg-primary/5 px-3 py-2 text-xs leading-relaxed text-foreground/95"
        >
          {quoteLines.map((ql, idx) => (
            <p key={idx}>{renderInline(ql)}</p>
          ))}
        </blockquote>,
      );
      continue;
    }

    // 6. Lista com bullets (- / * / •) com recuo por nível
    if (isBulletLine(line)) {
      const items: Array<{ indent: number; text: string }> = [];
      while (i < lines.length) {
        const b = isBulletLine(lines[i] ?? "");
        if (!b) break;
        items.push(b);
        i++;
      }
      blocks.push(
        <ul key={blockKey++} className="space-y-1.5 pl-0.5">
          {items.map((item, idx) => {
            const level = Math.min(Math.floor(item.indent / 2), 2);
            return (
              <li
                key={idx}
                className={cn(
                  "flex items-start gap-2 leading-relaxed",
                  level === 1 && "ml-4",
                  level >= 2 && "ml-8",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-1.5 shrink-0 rounded-full",
                    level === 0
                      ? "h-1.5 w-1.5 bg-primary"
                      : "h-1.5 w-1.5 border border-primary/70 bg-transparent",
                  )}
                />
                <span className="min-w-0 flex-1">{renderInline(item.text)}</span>
              </li>
            );
          })}
        </ul>,
      );
      continue;
    }

    // 7. Lista numerada (1. / 2.) com recuo por nível e suporte a continuação
    if (isOrderedLine(line)) {
      const items: Array<{ indent: number; num: string; text: string; bullets: string[] }> = [];
      while (i < lines.length) {
        const cur = lines[i] ?? "";
        const o = isOrderedLine(cur);
        if (o) {
          items.push({ ...o, bullets: [] });
          i++;
          continue;
        }
        const subBullet = isBulletLine(cur);
        const lastItem = items[items.length - 1];
        if (subBullet && subBullet.indent >= 2 && lastItem) {
          lastItem.bullets.push(subBullet.text);
          i++;
          continue;
        }
        break;
      }
      blocks.push(
        <ol key={blockKey++} className="space-y-2 pl-0.5">
          {items.map((item, idx) => {
            const level = Math.min(Math.floor(item.indent / 2), 2);
            return (
              <li
                key={idx}
                className={cn(
                  "space-y-1 leading-relaxed",
                  level === 1 && "ml-4",
                  level >= 2 && "ml-8",
                )}
              >
                <div className="flex items-start gap-2">
                  <span className="min-w-[1.25rem] shrink-0 font-semibold text-primary tabular-nums">
                    {item.num}.
                  </span>
                  <span className="min-w-0 flex-1">{renderInline(item.text)}</span>
                </div>
                {item.bullets.length > 0 && (
                  <ul className="ml-6 space-y-1">
                    {item.bullets.map((sb, sbIdx) => (
                      <li key={sbIdx} className="flex items-start gap-2 text-foreground/90">
                        <span
                          aria-hidden="true"
                          className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full border border-primary/70"
                        />
                        <span className="min-w-0 flex-1">{renderInline(sb)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ol>,
      );
      continue;
    }

    // 8. Parágrafo comum (até linha vazia ou próximo bloco)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? "";
      const ahead = lines[i + 1];
      if (
        cur.trim() === "" ||
        cur.trim().startsWith("```") ||
        isHrLine(cur) ||
        isHeadingLine(cur) ||
        isBlockquoteLine(cur) !== null ||
        isBulletLine(cur) ||
        isOrderedLine(cur) ||
        (cur.includes("|") && ahead !== undefined && isTableSeparatorLine(ahead))
      ) {
        break;
      }
      paraLines.push(cur.trim());
      i++;
    }

    if (paraLines.length > 0) {
      blocks.push(
        <p key={blockKey++} className="leading-relaxed">
          {paraLines.map((pl, idx) => (
            <span key={idx}>
              {idx > 0 && <br />}
              {renderInline(pl)}
            </span>
          ))}
        </p>,
      );
    }
  }

  return <div className="space-y-2.5 text-xs text-foreground">{blocks}</div>;
}
