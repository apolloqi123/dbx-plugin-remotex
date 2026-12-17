/** `@` 文件上下文与本地 skill 夹具（`ai/context/*`、`ai/skills/*`）。
 *  SSH 目录走共享内存文件树，本地 shell 与 skill 列表用固定家目录。 */

import { UNHANDLED, type Unhandled } from "./shared";
import { mockFileSystem } from "../mockFileSystem";

/** `@` 文件上下文夹具：SSH 走共享内存文件树，本地走一份固定的家目录。 */
const MOCK_LOCAL_HOME = "/Users/demo";
const MOCK_LOCAL_ENTRIES = [
  { name: "Documents", isDir: true, size: null },
  { name: "Projects", isDir: true, size: null },
  { name: "notes.txt", isDir: false, size: 1280 },
  { name: ".zshrc", isDir: false, size: 512 },
  { name: "deploy.sh", isDir: false, size: 2481 },
];

function posixParent(path: string): string | null {
  const trimmed = path.replace(/\/+$/, "");
  if (!trimmed) return null;
  const index = trimmed.lastIndexOf("/");
  if (index < 0) return null;
  return index === 0 ? "/" : trimmed.slice(0, index);
}

export function handleContext(method: string, input: Record<string, unknown>): unknown {
  const target = typeof input.target === "string" ? input.target : "ssh";
  if (method === "ai/context/list") {
    const path = typeof input.path === "string" && input.path.trim() ? input.path.trim() : "";
    const cwd =
      typeof input.cwd === "string" && input.cwd.trim().startsWith("/") ? input.cwd.trim() : "";
    if (target === "local") {
      const dir = path || cwd || MOCK_LOCAL_HOME;
      return {
        path: dir,
        parent: posixParent(dir),
        home: MOCK_LOCAL_HOME,
        entries: MOCK_LOCAL_ENTRIES.map((entry) => ({
          ...entry,
          path: `${dir.replace(/\/$/, "")}/${entry.name}`,
        })),
      };
    }
    const dir = path || cwd || "/home/demo";
    const entries = mockFileSystem.list(dir).map((entry) => ({
      name: entry.name,
      path: `${dir.replace(/\/$/, "")}/${entry.name}`,
      isDir: entry.kind === "directory",
      size: entry.kind === "file" ? entry.size : null,
    }));
    return { path: dir, parent: posixParent(dir), home: "/home/demo", entries };
  }
  if (method === "ai/context/read") {
    const path = typeof input.path === "string" ? input.path : "";
    if (!path) throw new Error("ai: path is required");
    const maxBytes =
      typeof input.maxBytes === "number" && input.maxBytes > 0 ? Math.floor(input.maxBytes) : 65536;
    if (target === "local") {
      return {
        content: `# ${path.split("/").pop()}\n\nMock local file content for the visual fixture.\n`,
        truncated: false,
        size: 68,
      };
    }
    const bytes = mockFileSystem.readContents(path);
    const content = bytes
      ? new TextDecoder().decode(bytes)
      : `# ${path.split("/").pop()}\n\nMock file content served by the visual fixture.\n`;
    const truncated = content.length > maxBytes;
    return {
      content: truncated ? content.slice(0, maxBytes) : content,
      truncated,
      size: content.length,
    };
  }
  return UNHANDLED;
}

/** 本地 skill 夹具：跨目录同名条目触发面板的重名警告。 */
const MOCK_SKILLS = [
  {
    name: "dogfood",
    description: "Exploratory QA of web apps: find bugs, evidence, reports.",
    source: "agents",
    path: "/Users/demo/.agents/skills/dogfood/SKILL.md",
  },
  {
    name: "systematic-debugging",
    description: "Use when encountering any bug or test failure, before proposing fixes.",
    source: "agents",
    path: "/Users/demo/.agents/skills/systematic-debugging/SKILL.md",
  },
  {
    name: "frontend-design",
    description: "Guidance for distinctive, intentional visual design when building new UI.",
    source: "opencode",
    path: "/Users/demo/.config/opencode/skills/frontend-design/SKILL.md",
  },
  {
    name: "report",
    description: "Report an OpenCode issue with standard diagnostics.",
    source: "opencode",
    path: "/Users/demo/.config/opencode/skills/report/SKILL.md",
  },
  {
    name: "dogfood",
    description: "Exploratory QA of web apps (Claude copy).",
    source: "claude",
    path: "/Users/demo/.claude/skills/dogfood/SKILL.md",
  },
  {
    name: "code-mate-qoder",
    description: "Run the Qoder CLI non-interactively with structured output.",
    source: "codex",
    path: "/Users/demo/.codex/skills/code-mate-qoder/SKILL.md",
  },
];

export function handleSkills(method: string, input: Record<string, unknown>): unknown {
  if (method === "ai/skills/list") {
    return {
      skills: MOCK_SKILLS,
      directories: [
        { label: "agents", path: "/Users/demo/.agents/skills" },
        { label: "opencode", path: "/Users/demo/.config/opencode/skills" },
        { label: "claude", path: "/Users/demo/.claude/skills" },
        { label: "codex", path: "/Users/demo/.codex/skills" },
      ],
      duplicates: ["dogfood"],
    };
  }
  if (method === "ai/skills/read") {
    const path = typeof input.path === "string" ? input.path : "";
    const entry = MOCK_SKILLS.find((skill) => skill.path === path);
    if (!entry) throw new Error("ai: skill path is outside the local skill directories");
    return {
      content: [
        "---",
        `name: ${entry.name}`,
        `description: ${entry.description}`,
        "---",
        `# ${entry.name}`,
        "",
        "Follow this skill when the user's request matches it.",
        "",
        "1. Inspect the current state.",
        "2. Make the smallest reversible change.",
        "3. Verify the result and report the evidence.",
      ].join("\n"),
      truncated: false,
    };
  }
  return UNHANDLED;
}

