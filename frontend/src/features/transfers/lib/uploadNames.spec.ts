import { describe, expect, it } from "vitest";
import { reserveUploadName } from "./uploadNames";

describe("reserveUploadName", () => {
  it("keeps the first occurrence and suffixes later duplicates", () => {
    const reserved = new Set<string>();
    expect(reserveUploadName("report.txt", reserved)).toBe("report.txt");
    expect(reserveUploadName("report.txt", reserved)).toBe("report (1).txt");
    expect(reserveUploadName("report.txt", reserved)).toBe("report (2).txt");
    expect(reserved.size).toBe(3);
  });

  it("suffixes extensionless names and nested archive members", () => {
    const reserved = new Set<string>();
    expect(reserveUploadName("Makefile", reserved)).toBe("Makefile");
    expect(reserveUploadName("Makefile", reserved)).toBe("Makefile (1)");
    expect(reserveUploadName("root/a.txt", reserved)).toBe("root/a.txt");
    expect(reserveUploadName("root/a.txt", reserved)).toBe("root/a (1).txt");
  });

  it("only treats a dot in the final segment as an extension", () => {
    const reserved = new Set<string>();
    expect(reserveUploadName("a.b/file", reserved)).toBe("a.b/file");
    expect(reserveUploadName("a.b/file", reserved)).toBe("a.b/file (1)");
  });

  it("is a no-op without a reservation set", () => {
    expect(reserveUploadName("a.txt")).toBe("a.txt");
    expect(reserveUploadName("a (1).txt", new Set(["a (1).txt"]))).toBe("a (1) (1).txt");
  });
});
