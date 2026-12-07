// 行尾元信息（文件大小 / 修改时间 / 权限码）的纯格式化层。
//
// 树列表每行在文件名右侧用「小字 + 低对比度」展示三项：大小、修改时间、
// 八进制权限码。这里只做 locale/单位无关的字符串生成，方便单测与详情卡共用；
// 渲染与宽度由 SftpTreeRow.vue 的 scoped 样式负责。

import { formatBytes } from "../../../../shared/lib/format";
import type { SftpSanitizedEntry } from "./sftpEntries";

const PLACEHOLDER = "—";

/** `sftp/list` 与 `sftp/stat` 的 mtime 是秒；宿主桥/测试数据可能是毫秒。 */
export function entryModifiedMs(modifiedAt: number | undefined): number | undefined {
  if (typeof modifiedAt !== "number" || !Number.isFinite(modifiedAt)) return undefined;
  const milliseconds =
    Math.abs(modifiedAt) < 1_000_000_000_000 ? modifiedAt * 1000 : modifiedAt;
  return Number.isFinite(milliseconds) ? milliseconds : undefined;
}

/** 行内大小：目录不显示合计（列宽恒定，用占位符对齐）；未知大小同样占位。 */
export function rowSizeText(entry: Pick<SftpSanitizedEntry, "kind" | "size">): string {
  if (entry.kind === "directory") return PLACEHOLDER;
  if (typeof entry.size !== "number" || !Number.isFinite(entry.size) || entry.size < 0) {
    return PLACEHOLDER;
  }
  return formatBytes(entry.size);
}

/** 行内权限码：sidecar 以八进制字符串返回（如 `0644`），缺失时占位。 */
export function rowPermissionsText(entry: Pick<SftpSanitizedEntry, "permissions">): string {
  const permissions = typeof entry.permissions === "string" ? entry.permissions.trim() : "";
  return permissions || PLACEHOLDER;
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function cachedFormatter(
  locale: string,
  options: Intl.DateTimeFormatOptions,
  cacheKey: string,
): Intl.DateTimeFormat {
  const key = `${locale}\u0000${cacheKey}`;
  const cached = dateFormatters.get(key);
  if (cached) return cached;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat(locale || undefined, options);
  } catch {
    // 宿主传入非法 locale 时退回系统默认，行内时间不应因此整块报错。
    formatter = new Intl.DateTimeFormat(undefined, options);
  }
  dateFormatters.set(key, formatter);
  return formatter;
}

function compactFormatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${options.year ?? ""}\u0000${options.month ?? ""}\u0000${options.day ?? ""}\u0000${options.hour ?? ""}\u0000${options.minute ?? ""}\u0000${options.hourCycle ?? ""}`;
  return cachedFormatter(locale, options, key);
}

/**
 * 行内修改时间（紧凑形态，仿 Finder）：今天只给时分；今年给月日 + 时分；
 * 更早给年月日。`now` 可注入，便于单测跨天/跨年边界。
 */
export function rowModifiedText(
  modifiedAt: number | undefined,
  locale: string,
  now: number = Date.now(),
): string {
  const milliseconds = entryModifiedMs(modifiedAt);
  if (milliseconds === undefined) return PLACEHOLDER;
  const date = new Date(milliseconds);
  if (Number.isNaN(date.getTime())) return PLACEHOLDER;
  const current = new Date(now);
  const sameDay =
    date.getFullYear() === current.getFullYear()
    && date.getMonth() === current.getMonth()
    && date.getDate() === current.getDate();
  // 行内固定 24 小时制：en-US 的 "2:00 PM" 在 10px 小字下太宽且抖动。
  // hourCycle h23 而不是 hour12:false——后者在部分 ICU locale 下会渲染 24:00。
  const options: Intl.DateTimeFormatOptions = sameDay
    ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }
    : date.getFullYear() === current.getFullYear()
      ? { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }
      : { year: "numeric", month: "numeric", day: "numeric" };
  return compactFormatter(locale, options).format(date);
}

/** 行内时间的悬停提示：完整日期时间（与详情卡同款中等长度格式）。 */
export function rowModifiedTitle(
  modifiedAt: number | undefined,
  locale: string,
): string | undefined {
  const milliseconds = entryModifiedMs(modifiedAt);
  if (milliseconds === undefined) return undefined;
  const date = new Date(milliseconds);
  if (Number.isNaN(date.getTime())) return undefined;
  const options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };
  return cachedFormatter(locale, options, "title").format(date);
}

/** 大小的悬停提示：精确字节数（行内是四舍五入后的单位值）。 */
export function rowSizeTitle(entry: Pick<SftpSanitizedEntry, "kind" | "size">): string | undefined {
  if (entry.kind === "directory") return undefined;
  if (typeof entry.size !== "number" || !Number.isFinite(entry.size) || entry.size < 0) {
    return undefined;
  }
  return `${entry.size} B`;
}
