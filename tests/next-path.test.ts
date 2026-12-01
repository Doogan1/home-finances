import { describe, expect, it } from "vitest";
import { decideEntry, safeNextPath } from "@/lib/auth/next-path";

describe("safeNextPath", () => {
  it.each(["/", "/bills", "/bills?x=1", "/forecast/2026-12?view=chart#top"])("keeps the same-origin path %s", (path) => {
    expect(safeNextPath(path)).toBe(path);
  });

  it.each([
    ["a protocol-relative URL", "//evil.example"],
    ["an absolute URL", "https://evil.example"],
    ["a scheme", "javascript:alert(1)"],
    ["a backslash browsers read as a slash", "/\\evil.example"],
    ["a backslash later in the path", "/bills\\..\\x"],
    ["a tab browsers strip into //", "/\t/evil.example"],
    ["a newline", "/\n/evil.example"],
    ["a relative path", "bills"],
    ["an empty value", ""],
    ["no value", null],
  ])("falls back to / for %s", (_label, value) => {
    expect(safeNextPath(value)).toBe("/");
  });
});

describe("decideEntry", () => {
  it.each([
    [{ hasSession: true, oidcEnabled: true, manual: false }, "pass"],
    [{ hasSession: true, oidcEnabled: true, manual: true }, "pass"],
    [{ hasSession: true, oidcEnabled: false, manual: false }, "pass"],
    [{ hasSession: true, oidcEnabled: false, manual: true }, "pass"],
    [{ hasSession: false, oidcEnabled: true, manual: false }, "auto"],
    [{ hasSession: false, oidcEnabled: true, manual: true }, "login"],
    [{ hasSession: false, oidcEnabled: false, manual: false }, "login"],
    [{ hasSession: false, oidcEnabled: false, manual: true }, "login"],
  ] as const)("%o -> %s", (input, expected) => {
    expect(decideEntry(input)).toBe(expected);
  });
});
