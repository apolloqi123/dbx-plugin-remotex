import { describe, expect, it } from "vitest";
import {
  entryModifiedMs,
  rowModifiedText,
  rowModifiedTitle,
  rowPermissionsText,
  rowSizeText,
  rowSizeTitle,
} from "./sftpRowMeta";

describe("sftpRowMeta", () => {
  it("formats file sizes and uses a placeholder for directories/unknown sizes", () => {
    expect(rowSizeText({ kind: "file", size: 1536 })).toBe("1.5 KiB");
    expect(rowSizeText({ kind: "file", size: 0 })).toBe("0 B");
    expect(rowSizeText({ kind: "file" })).toBe("—");
    expect(rowSizeText({ kind: "directory", size: 4096 })).toBe("—");
    expect(rowSizeText({ kind: "file", size: -1 })).toBe("—");
    expect(rowSizeTitle({ kind: "file", size: 1536 })).toBe("1536 B");
    expect(rowSizeTitle({ kind: "directory", size: 4096 })).toBeUndefined();
    expect(rowSizeTitle({ kind: "file" })).toBeUndefined();
  });

  it("shows the octal permission code from the sidecar", () => {
    expect(rowPermissionsText({ permissions: "0644" })).toBe("0644");
    expect(rowPermissionsText({ permissions: " 0755 " })).toBe("0755");
    expect(rowPermissionsText({ permissions: "   " })).toBe("—");
    expect(rowPermissionsText({})).toBe("—");
  });

  it("accepts both second and millisecond mtimes", () => {
    expect(entryModifiedMs(1_700_000_000)).toBe(1_700_000_000_000);
    expect(entryModifiedMs(1_700_000_000_000)).toBe(1_700_000_000_000);
    expect(entryModifiedMs(Number.NaN)).toBeUndefined();
    expect(entryModifiedMs(undefined)).toBeUndefined();
  });

  it("picks the compact mtime shape by day / year", () => {
    const now = new Date(2026, 11, 6, 12, 0).getTime();
    const sameDay = Math.floor(new Date(2026, 11, 6, 9, 30).getTime() / 1000);
    const thisYear = Math.floor(new Date(2026, 1, 3, 9, 5).getTime() / 1000);
    const older = Math.floor(new Date(2024, 4, 17, 12, 0).getTime() / 1000);
    const expected = (milliseconds: number, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat("en-US", options).format(milliseconds);

    expect(rowModifiedText(sameDay, "en-US", now)).toBe(
      expected(sameDay * 1000, { hour: "2-digit", minute: "2-digit", hour12: false }),
    );
    expect(rowModifiedText(thisYear, "en-US", now)).toBe(
      expected(thisYear * 1000, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }),
    );
    expect(rowModifiedText(older, "en-US", now)).toBe(
      expected(older * 1000, { year: "numeric", month: "numeric", day: "numeric" }),
    );
    expect(rowModifiedText(undefined, "en-US", now)).toBe("—");
    expect(rowModifiedTitle(undefined, "en-US")).toBeUndefined();
    expect(rowModifiedTitle(older, "en-US")).toBe(
      expected(older * 1000, { dateStyle: "medium", timeStyle: "short" }),
    );
  });
});
