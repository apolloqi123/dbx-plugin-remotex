// 轻量、安全的 Markdown 渲染（助手回复的流式/最终文本展示）。
//
// 不依赖第三方库：先转义全部 HTML，再仅生成受控标签；链接只允许
// http/https/mailto，因此模型输出中的原始 HTML/脚本不会被执行。
// 支持：围栏代码块、标题、行内代码、粗体/斜体/删除线、链接、无序/有序列表、
// 引用、分隔线、表格、复选框项与段落换行。

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((cell) => cell.trim());
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index] ?? "";
  if (/^\s*```/.test(line)) return true;
  if (/^(#{1,6})\s+/.test(line)) return true;
  if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return true;
  if (/^\s*>\s?/.test(line)) return true;
  if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) return true;
  if (line.includes("|") && index + 1 < lines.length && isTableSeparator(lines[index + 1])) {
    return true;
  }
  return false;
}

export function renderMarkdown(source: string): string {
  const clean = String(source ?? "").replace(/\u0000/g, "").replace(/\r\n?/g, "\n");
  return renderBlocks(clean.split("\n"));
}

function renderBlocks(lines: string[]): string {
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = /^\s*```\s*([A-Za-z0-9_+.-]*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[1];
      index += 1;
      const buffer: string[] = [];
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
        buffer.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      out.push(
        `<div class="md-code"><div class="md-code-head">${escapeHtml(lang || "code")}</div><pre><code>${escapeHtml(buffer.join("\n"))}</code></pre></div>`,
      );
      continue;
    }

    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = Math.min(heading[1].length, 4);
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      index += 1;
      continue;
    }

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push("<hr/>");
      index += 1;
      continue;
    }

    if (
      line.includes("|") &&
      index + 1 < lines.length &&
      isTableSeparator(lines[index + 1])
    ) {
      const header = splitTableRow(line);
      const aligns = splitTableRow(lines[index + 1]).map((cell) =>
        cell.startsWith(":") && cell.endsWith(":")
          ? "center"
          : cell.endsWith(":")
            ? "right"
            : cell.startsWith(":")
              ? "left"
              : "",
      );
      index += 2;
      const rows: string[][] = [];
      while (
        index < lines.length &&
        lines[index].trim() &&
        lines[index].includes("|") &&
        !/^\s*```/.test(lines[index]) &&
        !/^\s*#{1,6}\s+/.test(lines[index])
      ) {
        rows.push(splitTableRow(lines[index]));
        index += 1;
      }
      const headCells = header
        .map(
          (cell, cellIndex) =>
            `<th${aligns[cellIndex] ? ` style="text-align:${aligns[cellIndex]}"` : ""}>${renderInline(cell)}</th>`,
        )
        .join("");
      const bodyRows = rows
        .map(
          (row) =>
            `<tr>${header
              .map(
                (_cell, cellIndex) =>
                  `<td${aligns[cellIndex] ? ` style="text-align:${aligns[cellIndex]}"` : ""}>${renderInline(row[cellIndex] ?? "")}</td>`,
              )
              .join("")}</tr>`,
        )
        .join("");
      out.push(
        `<div class="md-table"><table><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table></div>`,
      );
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        quoted.push(lines[index].replace(/^\s*>\s?/, ""));
        index += 1;
      }
      out.push(`<blockquote>${renderBlocks(quoted)}</blockquote>`);
      continue;
    }

    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const result = renderList(lines, index);
      out.push(result.html);
      index = result.next;
      continue;
    }

    const paragraph: string[] = [];
    while (
      index < lines.length &&
      lines[index].trim() &&
      !(paragraph.length > 0 && isBlockStart(lines, index))
    ) {
      paragraph.push(lines[index]);
      index += 1;
    }
    if (paragraph.length > 0) {
      out.push(`<p>${paragraph.map((part) => renderInline(part)).join("<br/>")}</p>`);
    } else {
      out.push(`<p>${renderInline(lines[index])}</p>`);
      index += 1;
    }
  }
  return out.join("\n");
}

function renderList(lines: string[], start: number): { html: string; next: number } {
  let index = start;
  const items: Array<{ ordered: boolean; html: string }> = [];
  while (index < lines.length) {
    const match = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[index]);
    if (!match) {
      if (lines[index].trim() && /^\s{2,}\S/.test(lines[index]) && items.length) {
        const last = items[items.length - 1];
        last.html += `<br/>${renderInline(lines[index].trim())}`;
        index += 1;
        continue;
      }
      break;
    }
    if (match[1].length > 0 && items.length) {
      // Nested list level: keep it flat but readable inside the previous item.
      const last = items[items.length - 1];
      last.html += `<br/>${renderInline(match[3])}`;
      index += 1;
      continue;
    }
    const ordered = /\d/.test(match[2]);
    const task = /^\[([ xX])\]\s+(.*)$/.exec(match[3]);
    const html = task
      ? `<span class="md-task">${task[1].toLowerCase() === "x" ? "☑" : "☐"}</span> ${renderInline(task[2])}`
      : renderInline(match[3]);
    items.push({ ordered, html });
    index += 1;
  }

  const parts: string[] = [];
  let currentType: "ul" | "ol" | null = null;
  for (const item of items) {
    const type = item.ordered ? "ol" : "ul";
    if (!currentType) {
      parts.push(`<${type}>`);
      currentType = type;
    } else if (currentType !== type) {
      parts.push(`</${currentType}><${type}>`);
      currentType = type;
    }
    parts.push(`<li>${item.html}</li>`);
  }
  if (currentType) parts.push(`</${currentType}>`);
  return { html: parts.join(""), next: index };
}

function renderInline(raw: string): string {
  const tokens: string[] = [];
  const stash = (html: string): string => {
    const key = `\u0000${tokens.length}\u0000`;
    tokens.push(html);
    return key;
  };

  let text = raw.replace(/`([^`\n]+)`/g, (_match, code: string) =>
    stash(`<code>${escapeHtml(code)}</code>`),
  );
  text = escapeHtml(text);
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label: string, url: string) => {
    if (!/^(https?:\/\/|mailto:)/i.test(url)) return match;
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
  text = text.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  return text.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => tokens[Number(index)] ?? "");
}
