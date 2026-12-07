import { ref, type Ref } from "vue";
import { type FolderUploadProgress, advanceFolderUploadDirectories, buildFolderUploadPlan, createFolderUploadProgress, folderUploadOutcome, settleFolderUploadFile } from "../../lib/transfer/folderUpload";
import { folderOverwriteTarget, folderUploadRootPath, folderUploadRootPaths } from "../../lib/transfer/folderOverwrite";
import { createTarChunkSource, shouldFolderArchive } from "../../lib/transfer/folderArchive";
import { reserveUploadName } from "../../../transfers/lib/uploadNames";
import { isTransferCancelledCause, runTransfers } from "../../../transfers/lib/transferQueue";
import { rpc } from "../../../../shared/lib/rpc";

interface FolderUploadEntry {
  name: string;
  relativePath: string;
  size: number;
  readChunk: (offset: number, length: number) => Promise<Uint8Array>;
}

/** 上传源形状：与本包 useUploadChain 选项的 uploadSource 同构（此处按消费
 * 字段收敛，避免 composable 之间循环引用）。 */
type UploadSource = (
  name: string,
  size: number,
  readChunk: (offset: number, length: number) => Promise<Uint8Array>,
  resume?: { taskId: string; remotePath: string },
  targetDir?: string,
  options?: { duplicatePreCheckedAbsent?: boolean; batchId?: string; displayName?: string; displayFolder?: boolean; reserved?: Set<string>; forceAskDuplicates?: boolean; batchToken?: number },
) => Promise<boolean>;

/** 同名根目录的处理：覆盖（删除后上传）/ 重命名（新名字上传）/ 跳过。 */
export type FolderConflictChoice = "overwrite" | "rename" | undefined;

/** 文件夹上传（issue #78）：webkitdirectory 选择器 + 纯前端编排，复用既有
 * sftp/upload 管线。重复裁决（resolveUploadDuplicateName）与批次决策槽由
 * useUploadDuplicates 单实例提供（文件夹根覆盖询问复用同一弹窗与「应用到
 * 本批」勾选框）。 */
export function useFolderUpload(options: {
  t: (key: string, values?: Record<string, string | number>) => string;
  showNotice: (message: string) => void;
  showError: (cause: unknown, target?: "terminal" | "sftp") => void;
  connected: Ref<boolean>;
  canWrite: Ref<boolean>;
  session: Ref<{ sessionId?: string } | undefined>;
  currentPath: Ref<string>;
  sftpNameEncodingState: Ref<string>;
  openTransferPanel: () => void;
  uploadSource: UploadSource;
  joinRemote: (parent: string, name: string) => string;
  sudoUpload: () => boolean;
  loadTransferDuplicatePolicy: () => "rename" | "ask" | "overwrite";
  batchTransferLimit: () => number;
  resolveUploadDuplicateName: (name: string, targetDir: string, options?: { forceAskDuplicates?: boolean; batchToken?: number }) => Promise<{ name: string; proceed: boolean; prechecked?: boolean }>;
  /** 文件夹根冲突询问（覆盖/重命名/取消 + 应用到本批，同一弹窗）。 */
  askFolderConflict: (name: string, path: string, batchToken?: number) => Promise<FolderConflictChoice>;
  /** 批次入口：推进并返回本批 token（决策槽按 token 隔离）。 */
  resetUploadDuplicateBatchDecision: () => number;
  refreshUploadedTarget: (targetDir?: string) => Promise<void>;
}) {
  const { t, showNotice, showError, connected, canWrite, session, currentPath, sftpNameEncodingState, openTransferPanel, uploadSource, joinRemote, sudoUpload, loadTransferDuplicatePolicy, batchTransferLimit, resolveUploadDuplicateName, askFolderConflict, resetUploadDuplicateBatchDecision, refreshUploadedTarget } = options;

// 文件夹上传（issue #78）：webkitdirectory 选择器 + 能力探测（缺失时入口隐藏）。
const folderUploadInput = ref<HTMLInputElement>();
const folderUploadSupported = ref(false);
const pendingFolderUploadTargetDir = ref<string>();
// 文件夹批量上传的聚合进度（复用传输面板展示；目录 X/Y · 文件 N/M）。
const folderUploadProgress = ref<FolderUploadProgress>();

function chooseFolderUpload(targetDir?: string) {
  if (!connected.value || !canWrite.value || !folderUploadSupported.value) return;
  openTransferPanel();
  pendingFolderUploadTargetDir.value = targetDir;
  folderUploadInput.value?.click();
}

function onFolderUploadInput(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  input.value = "";
  const targetDir = pendingFolderUploadTargetDir.value;
  pendingFolderUploadTargetDir.value = undefined;
  if (!files.length) return;
  void uploadFolderFiles(files.map((file) => ({
    name: file.name,
    relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || "",
    size: file.size,
    readChunk: (offset: number, length: number) => file.slice(offset, offset + length).arrayBuffer().then((buffer) => new Uint8Array(buffer)),
  })), targetDir).catch(showError);
}

/** 根目录改名后的相对路径：只替换第一段（根），其余结构保持不变。 */
function rewriteRootPath(relativePath: string, renamed: Map<string, string>): string {
  const root = folderUploadRootPath(relativePath);
  if (!root) return relativePath;
  const target = renamed.get(root);
  return target ? `${target}/${relativePath.slice(root.length + 1)}` : relativePath;
}

/** 批次内每个顶层根目录的存在性预检 + 冲突裁决（覆盖/重命名/跳过）。
 *
 * 同一弹窗（useUploadDuplicates）带「应用到本批」勾选框：多个同名文件夹只问
 * 一次，后续沿用同一选择。覆盖 = 递归删除旧目录后上传；重命名 = 用
 * sftp/rename-unique 的远端唯一名上传（不删除旧目录）；取消 = 整根跳过。
 * 根不合法、预检失败、删除/改名失败都失败关闭（blocked），其下条目全跳过。 */
async function resolveFolderRoots(
  roots: readonly string[],
  base: string,
  sessionId: string,
  batchToken: number,
): Promise<{ blocked: Set<string>; overwritten: Set<string>; renamed: Map<string, string> }> {
  const blocked = new Set<string>();
  const overwritten = new Set<string>();
  const renamed = new Map<string, string>();
  // 批量改名候选彼此也可能撞名（同批两个 photos 都改名成 photos (1)）。
  const usedRootNames = new Set(roots);
  for (const root of roots) {
    const targetPath = folderOverwriteTarget(base, root, joinRemote);
    if (!targetPath) {
      // 非法根（空/dot/dotdot/绝对/多段）绝不拼路径删除；整根跳过。
      blocked.add(root);
      continue;
    }
    let exists = false;
    try {
      // sudo 车道预检换 sudo/exists（目标目录对登录用户不可读时 sftp/exists 恒 false）。
      const existsMethod = sudoUpload() ? "sudo/exists" : "sftp/exists";
      const probe = await rpc<{ exists: boolean }>(existsMethod, { sessionId, path: targetPath });
      exists = probe.exists === true;
    } catch (cause) {
      // 无法确认目标是否存在时不能静默按「不存在」继续——归档解包恒覆盖，
      // 会把未知的既有目录内容盖掉。失败关闭：该根跳过并明确报错。
      showError(cause, "sftp");
      blocked.add(root);
      continue;
    }
    if (!exists) continue;
    const choice = await askFolderConflict(root, targetPath, batchToken);
    if (!choice) {
      blocked.add(root);
      continue;
    }
    if (choice === "overwrite") {
      try {
        // 覆盖 = 整目录删除后再上传：保留旧目录里的残留文件会让「覆盖文件夹」
        // 名不副实（解包/逐文件只覆盖同名项）。
        if (sudoUpload()) await rpc("sudo/removeAll", { sessionId, path: targetPath });
        else await rpc("sftp/delete", { sessionId, path: targetPath, recursive: true });
        overwritten.add(root);
      } catch (cause) {
        showError(cause, "sftp");
        blocked.add(root);
      }
      continue;
    }
    // rename：远端唯一名（不与旧目录冲突，也不与本批其他根撞名）。
    try {
      const result = await rpc<{ name: string }>("sftp/rename-unique", { sessionId, dir: base, name: root, sudo: sudoUpload() });
      const unique = reserveUploadName(result.name || root, usedRootNames);
      if (unique !== root) renamed.set(root, unique);
    } catch (cause) {
      // 改名探测失败不能回落原名覆盖已存在的根目录。
      showError(cause, "sftp");
      blocked.add(root);
    }
  }
  return { blocked, overwritten, renamed };
}

async function uploadFolderFiles(entries: readonly FolderUploadEntry[], baseDir?: string, options?: { forceAskDuplicates?: boolean }) {
  if (!session.value?.sessionId || !canWrite.value) return;
  // 并发 run 闭包里不能用 session.value（TS 无法跨异步闭包收窄）：守卫后
  // 捕获一次。
  const sessionId = session.value.sessionId;
  // 批量决策是「每批次开头清 undefined」的契约：文件夹入口同样要清，否则
  // 上一批的「应用到全部=覆盖」残留会让本批撞名时静默放行（解包恒覆盖，
  // 属破坏性结果）。
  const batchToken = resetUploadDuplicateBatchDecision();
  // baseDir：终端/树行/宿主桥拖入的自定义落点；缺省仍是 SFTP 当前目录。
  const base = baseDir ?? currentPath.value;
  const plan = buildFolderUploadPlan(entries);
  if (!plan.files.length) {
    showNotice(t("folderUpload.empty"));
    return;
  }
  // 整文件夹冲突裁决（多根逐个确认/沿用批量选择）必须在归档/逐文件之前。
  const roots = folderUploadRootPaths(plan.files);
  const { blocked, overwritten, renamed } = await resolveFolderRoots(roots, base, sessionId, batchToken);
  const uploadFiles = plan.files
    .filter((file) => {
      const root = folderUploadRootPath(file.relativePath);
      return !root || !blocked.has(root);
    })
    .map((file) => ({ ...file, relativePath: rewriteRootPath(file.relativePath, renamed) }));
  if (!uploadFiles.length) return;
  // 路径重写（根改名）后重建计划：目录集与相对路径一起更新。
  const uploadPlan = buildFolderUploadPlan(uploadFiles.map((file) => ({
    name: file.name,
    relativePath: file.relativePath,
    size: file.size,
    readChunk: file.source.readChunk,
  })));

  openTransferPanel();
  let progress = createFolderUploadProgress(uploadPlan);
  const publish = (currentFile = "") => {
    folderUploadProgress.value = { ...progress, currentFile };
  };
  publish();

  let skipped = 0;
  let failed = 0;
  // 归档车道按根目录逐个上传（每个文件夹一条传输任务），裸文件（混合拖入的
  // 单个文件）没有根段，交给下方逐文件车道按同名策略处理。
  const rootedFiles = uploadPlan.files.filter((file) => folderUploadRootPath(file.relativePath));
  const bareFiles = uploadPlan.files.filter((file) => !folderUploadRootPath(file.relativePath));
  let perFileFiles = [...bareFiles];
  let cancelNoticed = false;
  let cancelledFiles = 0;
  // 未成功落地的根（失败/取消/会话丢失）：目录进度不把它们算作完成。
  const unresolvedRoots = new Set<string>();

  if (sftpNameEncodingState.value !== "latin-1" && shouldFolderArchive(rootedFiles.length)) {
    const groups = new Map<string, typeof uploadPlan.files>();
    for (const file of rootedFiles) {
      const root = folderUploadRootPath(file.relativePath) as string;
      groups.set(root, [...(groups.get(root) ?? []), file]);
    }
    const prepared: Array<{ root: string; files: typeof uploadPlan.files; archiveName: string; source: NonNullable<ReturnType<typeof createTarChunkSource>> }> = [];
    let tooLarge = false;
    for (const [root, files] of groups) {
      const memberPaths = new Set<string>();
      const archiveEntries = files.map((file) => ({
        relativePath: reserveUploadName(file.relativePath, memberPaths),
        size: file.size,
        readChunk: file.source.readChunk,
      }));
      const uniqueSuffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const safeStem = root.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "folder";
      const archiveName = `.sshx-upload-${safeStem}-${uniqueSuffix}.tar`;
      const source = createTarChunkSource(archiveEntries, archiveName);
      if (!source) {
        tooLarge = true;
        break;
      }
      prepared.push({ root, files, archiveName, source });
    }
    if (tooLarge) {
      // 任一整包超过 16 GiB：全部回退逐文件（与旧行为一致，不半途换道）。
      showNotice(t("folderArchive.tooLarge"));
      perFileFiles = [...uploadPlan.files];
    } else {
      for (const group of prepared) {
        progress.currentFile = group.root;
        publish(group.root);
        const archivePath = joinRemote(base, group.archiveName);
        try {
          // displayName 用根目录名：每个文件夹在传输面板各自一条任务卡。
          const uploaded = await uploadSource(group.archiveName, group.source.size, group.source.readChunk, undefined, base, {
            duplicatePreCheckedAbsent: true,
            displayName: group.root,
            displayFolder: true,
            batchToken,
          });
          if (!uploaded) {
            unresolvedRoots.add(group.root);
            if (session.value?.sessionId) skipped += group.files.length;
            else failed += group.files.length;
            for (const file of group.files) {
              progress = settleFolderUploadFile(progress, { file, ok: false });
            }
            continue;
          }
          await rpc("sftp/extract", { sessionId, archivePath, destinationPath: base, overwrite: true, sudo: sudoUpload() }, { timeoutMs: 10 * 60 * 1000 });
          // 归档是传输载体：解包成功即清理（sudo 车道 sudo/remove）。
          await rpc(sudoUpload() ? "sudo/remove" : "sftp/delete", { sessionId, path: archivePath }).catch(() => undefined);
          for (const file of group.files) {
            progress = settleFolderUploadFile(progress, { file, ok: true });
          }
        } catch (cause) {
          if (isTransferCancelledCause(cause)) {
            // 每个根是独立任务：取消只收当前文件夹，其余继续（与
            // runTransfers 的「取消当前项、继续派发」语义一致）。
            await rpc(sudoUpload() ? "sudo/remove" : "sftp/delete", { sessionId, path: archivePath }).catch(() => undefined);
            unresolvedRoots.add(group.root);
            if (!cancelNoticed) {
              showNotice(t("transferStatus.cancelled"));
              cancelNoticed = true;
            }
            skipped += group.files.length;
            cancelledFiles += group.files.length;
            for (const file of group.files) {
              progress = settleFolderUploadFile(progress, { file, ok: false });
            }
            publish();
            continue;
          }
          failed += group.files.length;
          unresolvedRoots.add(group.root);
          showError(cause, "sftp");
          for (const file of group.files) {
            progress = settleFolderUploadFile(progress, { file, ok: false });
          }
        }
        publish();
      }
      // 目录进度按“成功落地的根”计数（失败/取消的根不冒充已完成）。
      const archivedDirs = uploadPlan.directories.filter((directory) => {
        const root = folderUploadRootPath(`${directory}/file`);
        return !!root && !unresolvedRoots.has(root);
      }).length;
      progress = { ...progress, directoriesDone: archivedDirs };
    }
  } else {
    perFileFiles = [...uploadPlan.files];
  }

  if (perFileFiles.length) {
    const perFilePlan = buildFolderUploadPlan(perFileFiles.map((file) => ({
      name: file.name,
      relativePath: file.relativePath,
      size: file.size,
      readChunk: file.source.readChunk,
    })));
    // 逐目录 ensure：集合已去重且父先于子；单目录失败不阻断（文件上传会
    // 因目录缺失自然失败并计入 failed），创建失败只降级提示。
    for (const relative of perFilePlan.directories) {
      const remotePath = joinRemote(base, relative);
      let created = false;
      try {
        const mkdirMethod = sudoUpload() ? "sudo/mkdir" : "sftp/createDirectory";
        await rpc(mkdirMethod, { sessionId, path: remotePath });
        created = true;
      } catch {
        // 已存在/权限不足等：由后续文件上传结果兜底，这里不中止整批；
        // 失败目录不计入“已完成”（避免目录 100% 而文件失败的自相矛盾）。
      }
      if (created) progress = advanceFolderUploadDirectories(progress);
      publish();
    }
    // 逐文件车道（latin-1 / 整包过大 / 裸文件）也可能遇到批内同名：按目录预留名字。
    const reservedByDir = new Map<string, Set<string>>();
    let fileError: unknown;
    await runTransfers(perFilePlan.files.map((file, index) => ({ file, index })), batchTransferLimit(), {
      id: (item) => `folder-${item.index}`,
      run: async (item) => {
        const { file } = item;
        progress.currentFile = file.relativePath;
        publish(file.relativePath);
        const segments = file.relativePath.split("/");
        const dirSegments = segments.slice(0, -1);
        const fileName = segments[segments.length - 1];
        const targetDir = dirSegments.length ? joinRemote(base, dirSegments.join("/")) : base;
        const reserved = reservedByDir.get(targetDir) ?? new Set<string>();
        reservedByDir.set(targetDir, reserved);
        const root = folderUploadRootPath(file.relativePath);
        // uploadSource 的 false = 用户放弃 / 会话丢失（不是成功）：必须按
        // skipped/failed 记账，否则完成提示会把未上传的文件算作已上传。
        const delivered = (ok: boolean): "uploaded" | "skipped" | "failed" =>
          ok ? "uploaded" : session.value?.sessionId ? "skipped" : "failed";
        try {
          const outcome = await (async (): Promise<"uploaded" | "skipped" | "failed"> => {
            if (root && overwritten.has(root)) {
              // 根目录已确认覆盖并递归删除：不再做逐文件 exists 预检/弹窗
              //（同一文件夹只在根级问一次）。
              return delivered(await uploadSource(fileName, file.size, file.source.readChunk, undefined, targetDir, { duplicatePreCheckedAbsent: true, reserved, batchToken }));
            }
            if (options?.forceAskDuplicates) {
              // 拖拽批次的逐文件回退：同名必问，且失败关闭（预检失败交回
              // uploadSource 的常规策略，不静默覆盖）。
              const resolved = await resolveUploadDuplicateName(fileName, targetDir, { forceAskDuplicates: true, batchToken });
              if (!resolved.proceed) return "skipped";
              return delivered(await uploadSource(resolved.name, file.size, file.source.readChunk, undefined, targetDir, { duplicatePreCheckedAbsent: resolved.prechecked === true, reserved, forceAskDuplicates: true, batchToken }));
            }
            if (loadTransferDuplicatePolicy() === "ask") {
              // ask 模式批量降级：预检已存在则跳过；不存在则带 preCheckedAbsent
              // 上传，免去 uploadSource 内的第二次 exists（评审 M-4）。
              const existsMethod = sudoUpload() ? "sudo/exists" : "sftp/exists";
              let probed = false;
              let exists = false;
              try {
                const probe = await rpc<{ exists: boolean }>(existsMethod, { sessionId, path: joinRemote(targetDir, fileName) });
                exists = probe.exists === true;
                probed = true;
              } catch {
                // 预检失败不能当成「不存在」：那会用 duplicatePreCheckedAbsent
                // 跳过 uploadSource 的常规策略、静默覆盖远端同名文件。
              }
              if (probed && exists) return "skipped";
              return delivered(await uploadSource(fileName, file.size, file.source.readChunk, undefined, targetDir, { duplicatePreCheckedAbsent: probed, reserved, batchToken }));
            }
            return delivered(await uploadSource(fileName, file.size, file.source.readChunk, undefined, targetDir, { reserved, batchToken }));
          })();
          if (outcome === "skipped") skipped += 1;
          else if (outcome === "failed") failed += 1;
          progress = settleFolderUploadFile(progress, { file, ok: outcome === "uploaded" });
        } catch (cause) {
          if (isTransferCancelledCause(cause)) {
            // 取消不是失败：计跳过并给一次取消提示（与归档车道一致）。
            skipped += 1;
            cancelledFiles += 1;
            if (!cancelNoticed) {
              showNotice(t("transferStatus.cancelled"));
              cancelNoticed = true;
            }
          } else {
            failed += 1;
            fileError ??= cause;
          }
          progress = settleFolderUploadFile(progress, { file, ok: false });
        }
        publish();
      },
    });
    if (fileError) showError(fileError, "sftp");
  }

  const outcome = folderUploadOutcome(progress, skipped, failed);
  folderUploadProgress.value = undefined;
  if (cancelNoticed && !outcome.uploaded && outcome.failed === 0) {
    // 全部取消/跳过：取消提示已经说明结果，不再追加“完成 0 个文件”；
    // 但用户主动放弃的重复项仍要给出跳过计数。
    const declined = Math.max(0, skipped - cancelledFiles);
    if (declined) showNotice(t("folderUpload.skippedNote", { count: declined }));
    return;
  }
  if (outcome.uploaded) await refreshUploadedTarget(base);
  let message: string;
  if (outcome.failed) {
    message = t("folderUpload.completedWithFailures", { count: outcome.failed, total: outcome.fileCount });
  } else {
    message = t("folderUpload.completed", { count: outcome.uploaded });
  }
  const declined = Math.max(0, outcome.skipped - cancelledFiles);
  if (declined) message += t("folderUpload.skippedNote", { count: declined });
  showNotice(message);
}

  return {
    folderUploadInput,
    folderUploadSupported,
    folderUploadProgress,
    chooseFolderUpload,
    onFolderUploadInput,
    uploadFolderFiles,
  };
}
