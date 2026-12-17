import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./markdown";

describe("AI markdown renderer", () => {
  it("escapes raw HTML/script completely", () => {
    const html = renderMarkdown('<script>alert("x")</script> **ok**');
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("<strong>ok</strong>");
  });

  it("renders fenced code blocks without processing markdown inside", () => {
    const html = renderMarkdown("before\n```bash\necho **not bold** <tag>\n```\nafter");
    expect(html).toContain('<div class="md-code">');
    expect(html).toContain('<div class="md-code-head">bash</div>');
    expect(html).toContain("<pre><code>echo **not bold** &lt;tag&gt;</code></pre>");
    expect(html).not.toContain("<strong>not bold</strong>");
  });

  it("renders inline code, bold, italic, strikethrough and safe links", () => {
    const html = renderMarkdown(
      "run `ls -la` with **bold** and *italic* ~~old~~ [docs](https://example.com/a?x=1&y=2)",
    );
    expect(html).toContain("<code>ls -la</code>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<del>old</del>");
    expect(html).toContain(
      '<a href="https://example.com/a?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">docs</a>',
    );
  });

  it("refuses unsafe link protocols and keeps them as text", () => {
    const html = renderMarkdown("[click](javascript:alert(1))");
    expect(html).not.toContain("<a ");
    expect(html).toContain("[click](javascript:alert(1))");
  });

  it("renders headings, lists, task items, blockquotes and rules", () => {
    const html = renderMarkdown(
      "## Summary\n\n- one\n- two\n  - nested\n\n1. first\n2. second\n\n- [x] done\n- [ ] todo\n\n> quoted\n\n---",
    );
    expect(html).toContain("<h2>Summary</h2>");
    expect(html).toContain("<ul><li>one</li><li>two<br/>nested</li></ul>");
    expect(html).toContain("<ol><li>first</li><li>second</li></ol>");
    expect(html).toContain("☑");
    expect(html).toContain("☐");
    expect(html).toContain("<blockquote><p>quoted</p></blockquote>");
    expect(html).toContain("<hr/>");
  });

  it("renders GFM tables", () => {
    const html = renderMarkdown(
      "| Name | Size |\n| --- | ---: |\n| / | 58G |\n| /srv | 71G |",
    );
    expect(html).toContain('<div class="md-table"><table>');
    expect(html).toContain("<th>Name</th>");
    expect(html).toContain('<th style="text-align:right">Size</th>');
    expect(html).toContain('<td style="text-align:right">58G</td>');
    expect(html).toContain("<td>/srv</td>");
  });

  it("keeps paragraph line breaks and skips empty input", () => {
    expect(renderMarkdown("line1\nline2")).toBe("<p>line1<br/>line2</p>");
    expect(renderMarkdown("   \n\n")).toBe("");
  });
});
