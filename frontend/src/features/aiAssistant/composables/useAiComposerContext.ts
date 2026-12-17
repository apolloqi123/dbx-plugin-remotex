// 输入区上下文状态：`@` 文件附件、本地技能（SKILL.md）与 `/` 命令列表。
//
// 文件/技能正文只保存在当前面板的内存与历史会话里，发送时作为提示词上下文；
// 所有磁盘读取都经 sidecar（`ai/context/*`、`ai/skills/*`），面板不直接访问
// 本机文件系统。

import { computed, ref } from "vue";
import { clipHead } from "../lib/clip";
import type {
  AiAgentCommand,
  AiAgentCommandsResult,
  AiAttachment,
  AiPanelTarget,
  AiSkillEntry,
  AiSkillListResult,
} from "../lib/types";

const MAX_ATTACHMENT_CHARS = 16_000;
const MAX_ATTACHMENTS = 16;
/** Agent command names are slugs; anything else is dropped defensively. */
const AGENT_COMMAND_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

export interface AiComposerContextOptions {
  /** 每次读取：连接/目录切换后自动跟随。 */
  getTarget: () => AiPanelTarget | null;
  /** 当前本机规划器 agent id；内置 agent 为空。 */
  getAgentId: () => string;
}

export function useAiComposerContext(options: AiComposerContextOptions) {
  const attachments = ref<AiAttachment[]>([]);
  const filePickerOpen = ref(false);
  const filePickerQuery = ref("");
  const skillsOpen = ref(false);
  const skills = ref<AiSkillEntry[]>([]);
  const skillsLoading = ref(false);
  const skillsBusy = ref(false);
  const skillsError = ref<string | null>(null);
  const skillDuplicates = ref<string[]>([]);
  const agentCommands = ref<AiAgentCommand[]>([]);
  const commandsLoading = ref(false);
  const commandsError = ref<string | null>(null);
  let skillsLoaded = false;
  let skillsKey = "";
  let skillsRequest = 0;
  let commandsAgentId = "";
  let commandsLoaded = false;
  let commandsRequest = 0;
  let commandsPromise: Promise<void> | null = null;

  const hasAttachments = computed(() => attachments.value.length > 0);

  function targetCwd(): string | undefined {
    const target = options.getTarget();
    return target?.target === "local" ? target.cwd : undefined;
  }

  function openFiles(query = "") {
    filePickerQuery.value = query;
    filePickerOpen.value = true;
  }

  function closeFiles() {
    filePickerOpen.value = false;
  }

  function capContent(content: string): { content: string; truncated: boolean } {
    if (content.length <= MAX_ATTACHMENT_CHARS) {
      return { content, truncated: false };
    }
    const note = "\n… (truncated)";
    return {
      content: `${clipHead(content, MAX_ATTACHMENT_CHARS - note.length)}${note}`,
      truncated: true,
    };
  }

  function addAttachment(attachment: AiAttachment) {
    if (attachments.value.some((item) => item.kind === attachment.kind && item.path === attachment.path)) {
      return;
    }
    const capped = capContent(attachment.content);
    attachments.value.push({
      ...attachment,
      content: capped.content,
      truncated: attachment.truncated === true || capped.truncated,
    });
    if (attachments.value.length > MAX_ATTACHMENTS) attachments.value.shift();
  }

  function addFile(attachment: AiAttachment) {
    addAttachment({ ...attachment, kind: "file" });
    filePickerOpen.value = false;
  }

  function removeAttachment(attachment: AiAttachment) {
    attachments.value = attachments.value.filter(
      (item) => !(item.kind === attachment.kind && item.path === attachment.path),
    );
  }

  function clearAttachments() {
    attachments.value = [];
  }

  async function loadSkills(force = false): Promise<void> {
    const cwd = targetCwd() ?? "";
    if (!force && skillsLoaded && skillsKey === cwd) return;
    const request = ++skillsRequest;
    skillsLoading.value = true;
    skillsError.value = null;
    try {
      const result = await window.dbxPlugin.invoke<AiSkillListResult>("ai/skills/list", {
        ...(cwd ? { cwd } : {}),
      });
      if (request !== skillsRequest || (targetCwd() ?? "") !== cwd) return;
      skills.value = Array.isArray(result?.skills) ? result.skills : [];
      skillDuplicates.value = Array.isArray(result?.duplicates) ? result.duplicates : [];
      skillsKey = cwd;
      skillsLoaded = true;
    } catch (cause) {
      if (request !== skillsRequest) return;
      skillsError.value = errorText(cause);
    } finally {
      if (request === skillsRequest) skillsLoading.value = false;
    }
  }

  async function openSkills(): Promise<void> {
    skillsOpen.value = true;
    await loadSkills();
  }

  function closeSkills() {
    skillsOpen.value = false;
  }

  async function addSkills(paths: string[]): Promise<void> {
    if (!paths.length || skillsBusy.value) return;
    skillsBusy.value = true;
    skillsError.value = null;
    try {
      for (const path of paths) {
        const entry = skills.value.find((skill) => skill.path === path);
        if (!entry) continue;
        const read = await window.dbxPlugin.invoke<{ content: string; truncated?: boolean }>(
          "ai/skills/read",
          { path, ...(targetCwd() ? { cwd: targetCwd() } : {}) },
        );
        addAttachment({
          kind: "skill",
          name: entry.name,
          path: entry.path,
          content: typeof read?.content === "string" ? read.content : "",
          truncated: read?.truncated === true,
        });
      }
      skillsOpen.value = false;
    } catch (cause) {
      skillsError.value = errorText(cause);
    } finally {
      skillsBusy.value = false;
    }
  }

  function resetCommands() {
    commandsRequest += 1;
    commandsAgentId = "";
    commandsLoaded = false;
    commandsPromise = null;
    commandsLoading.value = false;
    commandsError.value = null;
    agentCommands.value = [];
  }

  async function ensureCommands(): Promise<void> {
    const agentId = options.getAgentId();
    if (!agentId) {
      resetCommands();
      return;
    }
    if (commandsLoaded && commandsAgentId === agentId) return;
    // Share the in-flight probe so callers that must wait (sending a `/`
    // command) see the loaded result instead of an empty list.
    if (commandsPromise && commandsAgentId === agentId) return commandsPromise;
    const request = ++commandsRequest;
    commandsAgentId = agentId;
    commandsLoading.value = true;
    commandsError.value = null;
    // Never show the previous agent's commands while this one loads.
    agentCommands.value = [];
    const task = (async () => {
      try {
        const result = await window.dbxPlugin.invoke<AiAgentCommandsResult>("ai/acp/commands", {
          agentId,
        });
        if (request !== commandsRequest || options.getAgentId() !== agentId) return;
        const commands = Array.isArray(result?.commands) ? result.commands : [];
        agentCommands.value = commands.filter((command) =>
          AGENT_COMMAND_NAME.test(command.name),
        );
        commandsLoaded = true;
      } catch (cause) {
        if (request !== commandsRequest) return;
        agentCommands.value = [];
        commandsError.value = errorText(cause);
        // Allow a retry on the next `/` open instead of caching the failure.
        commandsAgentId = "";
        commandsLoaded = false;
      } finally {
        if (request === commandsRequest) {
          commandsLoading.value = false;
          commandsPromise = null;
        }
      }
    })();
    commandsPromise = task;
    return task;
  }

  return {
    attachments,
    hasAttachments,
    filePickerOpen,
    filePickerQuery,
    skillsOpen,
    skills,
    skillsLoading,
    skillsBusy,
    skillsError,
    skillDuplicates,
    agentCommands,
    commandsLoading,
    commandsError,
    openFiles,
    closeFiles,
    addFile,
    removeAttachment,
    clearAttachments,
    loadSkills,
    openSkills,
    closeSkills,
    addSkills,
    ensureCommands,
    resetCommands,
  };
}

export type { AiFileListing } from "../lib/types";

function errorText(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  if (cause && typeof cause === "object" && "message" in cause) {
    const message = (cause as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(cause);
}
