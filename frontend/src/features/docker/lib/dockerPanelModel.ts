// Docker 面板纯逻辑：RPC 载荷归一、状态徽标 class、「在终端打开」命令拼装、
// 动作文案 key 与超时/轮询常量、以及带相关度排序的资源搜索。与
// dockerActions/dockerRowMenu 同风格：无 Vue 依赖，面板/composable 共用。
import type { DockerActionName, DockerActionTarget } from "./dockerActions";

export interface DockerContainer {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: string;
  createdAt: string;
  command: string;
}

export interface DockerImage {
  id: string;
  repository: string;
  tag: string;
  size: string;
  createdAt: string;
}

export interface DockerVolume {
  name: string;
  driver: string;
  mountpoint: string;
  scope: string;
}

export interface DockerNetwork {
  id: string;
  name: string;
  driver: string;
  scope: string;
}

export type DockerListView = "containers" | "images" | "volumes" | "networks";

export interface DockerListData {
  available: boolean;
  needsSudo: boolean;
  containers: DockerContainer[];
  images: DockerImage[];
  volumes: DockerVolume[];
  networks: DockerNetwork[];
}

export interface DockerResourcesData {
  images: DockerImage[];
  volumes: DockerVolume[];
  networks: DockerNetwork[];
}

export interface DockerInspectSummary {
  id: string;
  name: string;
  image: string;
  status: string;
  running: boolean;
  startedAt: string;
  health: string | null;
  restartPolicy: string;
}

/** kill/rm 等破坏性动作的待确认目标（action 随目标一起带出）。 */
export type DockerConfirmTarget = DockerActionTarget & { action: DockerActionName };

// 动作动词 → 静态 i18n key（i18nKeyReferences.spec 只认字面量 key）。
export const ACTION_LABEL_KEYS: Record<DockerActionName, string> = {
  start: "docker.actionStart",
  stop: "docker.actionStop",
  restart: "docker.actionRestart",
  kill: "docker.actionKill",
  rm: "docker.actionRemove",
};

export const POLL_MS = 10_000;
export const POLL_MAX_FAILURES = 3;
export const LIST_TIMEOUT_MS = 20_000;
export const RESOURCES_TIMEOUT_MS = 30_000;
export const LOGS_TIMEOUT_MS = 35_000;
export const ACTION_TIMEOUT_MS = 70_000;
export const TAIL_OPTIONS = ["100", "200", "500", "1000"] as const;

function stringField(entry: Record<string, unknown>, key: string): string {
  return typeof entry[key] === "string" ? (entry[key] as string) : "";
}

function objectRows(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object");
}

function parseImages(raw: unknown): DockerImage[] {
  const images: DockerImage[] = [];
  for (const entry of objectRows(raw)) {
    const id = stringField(entry, "id");
    if (!id) continue;
    images.push({
      id,
      repository: stringField(entry, "repository"),
      tag: stringField(entry, "tag"),
      size: stringField(entry, "size"),
      createdAt: stringField(entry, "createdAt"),
    });
  }
  return images;
}

function parseVolumes(raw: unknown): DockerVolume[] {
  const volumes: DockerVolume[] = [];
  for (const entry of objectRows(raw)) {
    const name = stringField(entry, "name");
    if (!name) continue;
    volumes.push({
      name,
      driver: stringField(entry, "driver"),
      mountpoint: stringField(entry, "mountpoint"),
      scope: stringField(entry, "scope"),
    });
  }
  return volumes;
}

function parseNetworks(raw: unknown): DockerNetwork[] {
  const networks: DockerNetwork[] = [];
  for (const entry of objectRows(raw)) {
    const id = stringField(entry, "id");
    if (!id) continue;
    networks.push({
      id,
      name: stringField(entry, "name"),
      driver: stringField(entry, "driver"),
      scope: stringField(entry, "scope"),
    });
  }
  return networks;
}

export function dockerResourcesPayload(raw: unknown): DockerResourcesData {
  const record = (raw ?? {}) as Record<string, unknown>;
  return {
    images: parseImages(record.images),
    volumes: parseVolumes(record.volumes),
    networks: parseNetworks(record.networks),
  };
}

export function dockerListPayload(raw: unknown): DockerListData {
  const record = (raw ?? {}) as Record<string, unknown>;
  const containers: DockerContainer[] = [];
  for (const entry of objectRows(record.containers)) {
    const id = stringField(entry, "id");
    if (!id) continue;
    containers.push({
      id,
      name: stringField(entry, "name"),
      image: stringField(entry, "image"),
      state: stringField(entry, "state"),
      status: stringField(entry, "status"),
      ports: stringField(entry, "ports"),
      createdAt: stringField(entry, "createdAt"),
      command: stringField(entry, "command"),
    });
  }
  const resources = dockerResourcesPayload(record);
  return {
    available: record.available === true,
    needsSudo: record.needsSudo === true,
    containers,
    ...resources,
  };
}

/** 「在终端打开」命令：先检测可用 shell，再 exec；非零退出不触发其他 shell。
 *  CLI 跟随引擎设置（podman 等自定义命令同样可进终端 exec）。 */
export function dockerExecCommand(cli: string, containerId: string): string {
  return `${cli || "docker"} exec -it ${containerId} sh -lc 'for shell in bash zsh fish ash; do if command -v "$shell" >/dev/null 2>&1; then exec "$shell"; fi; done; exec sh'`;
}

/** 状态徽标 class：已知状态着色，未知状态走中性灰。 */
export function dockerStateClass(state: string): string {
  const known = ["running", "exited", "paused", "created", "restarting", "dead", "removing"];
  return known.includes(state) ? `docker-state-${state}` : "docker-state-unknown";
}

export function isDockerContainerRunning(container: Pick<DockerContainer, "state">): boolean {
  return container.state === "running";
}

export function shortDockerId(id: string): string {
  return id.replace(/^sha256:/, "").slice(0, 12);
}

export function dockerImageDisplayName(image: Pick<DockerImage, "repository" | "tag">, danglingLabel: string): string {
  const repository = image.repository.trim();
  const tag = image.tag.trim();
  const hasRepository = repository !== "" && repository !== "<none>";
  const hasTag = tag !== "" && tag !== "<none>";
  if (!hasRepository) return hasTag ? tag : danglingLabel;
  return hasTag ? `${repository}:${tag}` : repository;
}

/**
 * Parse "stopped X ago" from Docker status text and return minutes since stop.
 * Returns null if the status doesn't indicate a stopped container or the time
 * can't be parsed.
 *
 * Examples:
 *   "Exited (0) 2 minutes ago" → 2
 *   "Exited (137) 5 hours ago" → 300
 *   "Up 3 hours" → null (still running)
 */
export function parseStoppedMinutesAgo(status: string): number | null {
  const match = status.match(/Exited\s+\([^)]+\)\s+(\d+)\s+(second|minute|hour|day)s?\s+ago/i);
  if (!match) return null;
  const value = parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  if (unit === "second") return value / 60;
  if (unit === "minute") return value;
  if (unit === "hour") return value * 60;
  if (unit === "day") return value * 24 * 60;
  return null;
}

/** Filter containers by state. "recent" = running + stopped within 5 minutes. */
export type ContainerFilter = "all" | "running" | "recent" | "stopped";

export function filterContainers(containers: DockerContainer[], filter: ContainerFilter): DockerContainer[] {
  if (filter === "all") return containers;
  if (filter === "running") return containers.filter((c) => c.state === "running");
  if (filter === "stopped") return containers.filter((c) => c.state !== "running");
  // "recent": running + stopped within 5 minutes
  return containers.filter((c) => {
    if (c.state === "running") return true;
    const minutes = parseStoppedMinutesAgo(c.status);
    return minutes !== null && minutes <= 5;
  });
}

/** 字符子序列匹配（模糊搜索兜底）：`wng` 命中 `web-nginx`。 */
function isSubsequence(haystack: string, needle: string): boolean {
  let cursor = 0;
  for (const char of needle) {
    cursor = haystack.indexOf(char, cursor);
    if (cursor === -1) return false;
    cursor += 1;
  }
  return true;
}

interface SearchField {
  value: string;
  /** 字段优先级基数：同一种命中形态下，名字 > 镜像 > 命令 > 状态。 */
  base: number;
  fuzzy?: boolean;
}

const TOKEN_BOUNDARY = /[-_.:/@\s|,]/;

/** 词首命中：`nacos` 命中 `my-nacos`/`nacos-server`，但不把任意中段当高优先。 */
function hasTokenBoundaryMatch(value: string, term: string): boolean {
  let index = value.indexOf(term);
  while (index !== -1) {
    if (index === 0 || TOKEN_BOUNDARY.test(value[index - 1] ?? "")) return true;
    index = value.indexOf(term, index + 1);
  }
  return false;
}

/**
 * 非模糊命中按字段优先级分带：base*10 + 形态分（精确 > 前缀 > 词首 > 子串），
 * 所以名字的连续命中高于镜像/ID/命令的任意连续命中；模糊子序列只是兜底，
 * 仅记 base+1，不越过其它字段的精确/子串命中。
 */
function scoreValue(raw: string, term: string, base: number, fuzzy: boolean): number {
  if (!raw) return 0;
  const value = raw.toLowerCase();
  const prioritized = base * 10;
  if (value === term) return prioritized + 10;
  if (value.startsWith(term)) return prioritized + 8;
  if (hasTokenBoundaryMatch(value, term)) return prioritized + 7;
  if (value.includes(term)) return prioritized + 5;
  if (fuzzy && isSubsequence(value, term)) return base + 1;
  return 0;
}

function searchTerms(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function scoreFields(fields: SearchField[], terms: string[]): number {
  let total = 0;
  for (const term of terms) {
    let best = 0;
    for (const field of fields) {
      const score = scoreValue(field.value, term, field.base, field.fuzzy === true);
      if (score > best) best = score;
    }
    if (best === 0) return 0;
    total += best;
  }
  return total;
}

/** 按相关度降序排序；同分保持服务端返回顺序，结果稳定。 */
function rankedSearch<T>(rows: T[], query: string, fieldsOf: (row: T) => SearchField[]): T[] {
  const terms = searchTerms(query);
  if (!terms.length) return rows;
  const scored: { row: T; index: number; score: number }[] = [];
  rows.forEach((row, index) => {
    const score = scoreFields(fieldsOf(row), terms);
    if (score > 0) scored.push({ row, index, score });
  });
  scored.sort((left, right) => right.score - left.score || left.index - right.index);
  return scored.map((entry) => entry.row);
}

function containerFields(container: DockerContainer): SearchField[] {
  return [
    { value: container.name, base: 100, fuzzy: true },
    { value: container.image, base: 60, fuzzy: true },
    { value: container.id, base: 50, fuzzy: true },
    { value: container.command, base: 35 },
    { value: container.ports, base: 20 },
    { value: container.state, base: 20 },
    { value: container.status, base: 15 },
  ];
}

function containerScore(container: DockerContainer, query: string): number {
  const terms = searchTerms(query);
  if (!terms.length) return 1;
  return scoreFields(containerFields(container), terms);
}

/**
 * 容器搜索：空白分隔词按 AND；名字/镜像/ID/启动命令/端口/状态都参与匹配，
 * 但按名字精确、前缀、词首、子串、镜像、命令、状态的优先级打分排序——
 * 搜索 `nacos` 时名叫 `nacos` 的容器一定排在只有命令含 `nacos` 的容器前面。
 */
export function containerMatchesQuery(container: DockerContainer, query: string): boolean {
  return containerScore(container, query) > 0;
}

/**
 * 列表载荷签名（可用性 + 每行身份字段）。10s 轮询结果没变时复用旧数组，
 * 避免整块列表/详情每轮无谓重渲染（容器多时尤其明显）。
 */
export function dockerListSignature(
  available: boolean,
  needsSudo: boolean,
  containers: DockerContainer[],
  images: DockerImage[] = [],
  volumes: DockerVolume[] = [],
  networks: DockerNetwork[] = [],
): string {
  const rows = containers.map((container) =>
    [
      container.id,
      container.name,
      container.image,
      container.state,
      container.status,
      container.ports,
      container.createdAt,
      container.command,
    ].join("\u0000"),
  );
  const imageRows = images.map((image) =>
    [image.id, image.repository, image.tag, image.size, image.createdAt].join("\u0000"),
  );
  const volumeRows = volumes.map((volume) =>
    [volume.name, volume.driver, volume.mountpoint, volume.scope].join("\u0000"),
  );
  const networkRows = networks.map((network) =>
    [network.id, network.name, network.driver, network.scope].join("\u0000"),
  );
  return [
    available ? 1 : 0,
    needsSudo ? 1 : 0,
    rows.join("\u0001"),
    imageRows.join("\u0001"),
    volumeRows.join("\u0001"),
    networkRows.join("\u0001"),
  ].join("\u0002");
}

/** 在已按状态筛出的列表上叠加搜索；空查询原样返回（同一引用）。 */
export function searchContainers(containers: DockerContainer[], query: string): DockerContainer[] {
  return rankedSearch(containers, query, containerFields);
}

export function searchImages(images: DockerImage[], query: string): DockerImage[] {
  return rankedSearch(images, query, (image) => [
    { value: `${image.repository}:${image.tag}`, base: 100, fuzzy: true },
    { value: image.repository, base: 95, fuzzy: true },
    { value: image.tag, base: 80 },
    { value: image.id, base: 60, fuzzy: true },
    { value: image.size, base: 20 },
    { value: image.createdAt, base: 10 },
  ]);
}

export function searchVolumes(volumes: DockerVolume[], query: string): DockerVolume[] {
  return rankedSearch(volumes, query, (volume) => [
    { value: volume.name, base: 100, fuzzy: true },
    { value: volume.mountpoint, base: 45 },
    { value: volume.driver, base: 25 },
    { value: volume.scope, base: 15 },
  ]);
}

export function searchNetworks(networks: DockerNetwork[], query: string): DockerNetwork[] {
  return rankedSearch(networks, query, (network) => [
    { value: network.name, base: 100, fuzzy: true },
    { value: network.id, base: 60, fuzzy: true },
    { value: network.driver, base: 25 },
    { value: network.scope, base: 15 },
  ]);
}
