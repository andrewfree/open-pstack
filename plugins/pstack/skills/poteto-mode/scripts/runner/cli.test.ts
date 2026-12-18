import { describe, expect, it } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, parseArgs } from "./cli.ts";
import { access } from "./registry/contract.ts";

function argv(extra: readonly string[] = []): string[] {
  return [
    "--parent",
    "claude",
    "--provider",
    "codex",
    "--model",
    "gpt-5.6-sol",
    "--effort",
    "max",
    "--mode",
    "read-only",
    "--prompt",
    join(process.cwd(), "prompt.md"),
    "--cwd",
    process.cwd(),
    "--output",
    join(process.cwd(), "output.md"),
    "--receipt",
    join(process.cwd(), "receipt.json"),
    ...extra,
  ];
}

describe("runner CLI parsing", () => {
  it("does not invent a timeout", () => {
    expect(parseArgs(argv())?.timeoutMs).toBeNull();
  });

  it("honors an explicit positive timeout", () => {
    expect(parseArgs(argv(["--timeout", "5400"]))?.timeoutMs).toBe(5_400_000);
  });

  it("rejects a non-positive timeout", () => {
    expect(() => parseArgs(argv(["--timeout", "0"]))).toThrow(
      "greater than zero"
    );
  });

  it("defaults a writer to the bounded sandbox and passes an explicit full-access opt-in", () => {
    const writer = argv().map((value) => (value === "read-only" ? "isolated-write" : value));
    expect(parseArgs(writer)?.access).toEqual(access("isolated-write"));
    expect(parseArgs([...writer, "--writer-sandbox", "full-access"])?.access)
      .toEqual(access("isolated-write", "full-access"));
    expect(() => parseArgs(argv(["--writer-sandbox", "full-access"])))
      .toThrow("writer sandbox full-access requires mode isolated-write");
  });

  it("names the writer sandbox flag and its default in the help text", async () => {
    let stdout = "";
    await main(["--help"], Date.now(), { stdout: (value) => { stdout += value; }, stderr: () => {} });
    expect(stdout).toContain("[--writer-sandbox <bounded|full-access>]");
    expect(stdout).toContain("--writer-sandbox\ndefaults to bounded");
  });

  it("accepts the ultra effort", () => {
    const args = argv().map((value) => (value === "max" ? "ultra" : value));
    expect(parseArgs(args)?.effort).toBe("ultra");
  });

  it("rejects an effort the registered family does not list", () => {
    const args = argv().map((value) => (value === "max" ? "default" : value));
    expect(() => parseArgs(args)).toThrow("effort default is not offered for codex:gpt-5.6-sol");
  });

  it("accepts the default effort for an unregistered pair", () => {
    const args = argv().map((value) =>
      value === "max" ? "default" : value === "gpt-5.6-sol" ? "gpt-7-preview" : value
    );
    expect(parseArgs(args)).toMatchObject({ model: "gpt-7-preview", effort: "default", family: null });
  });

  it("lists every registered provider in the help text", async () => {
    let stdout = "";
    expect(await main(["--help"], Date.now(), { stdout: (value) => { stdout += value; }, stderr: () => {} })).toBe(0);
    expect(stdout).toStartWith(
      "Usage: pstack-runner --parent <claude|codex> --provider <claude|codex|grok|devin|opencode|dsh|amp|agy|cursor|kimi> \\\n"
    );
  });

  it("refuses a Cursor Gemini lane with a usage error before launch", async () => {
    let stderr = "";
    const args = argv().map((value) =>
      value === "codex" ? "cursor" : value === "gpt-5.6-sol" ? "gemini-3.7-flash" : value === "max" ? "high" : value
    );
    expect(await main(args, Date.now(), { stdout: () => {}, stderr: (value) => { stderr += value; } })).toBe(64);
    expect(stderr).toStartWith("error: cursor:gemini-3.7-flash is refused: Gemini runs on the operator's Google plan through Antigravity");
  });

  it("refuses Antigravity Flash with a usage error and writes no receipt", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "pstack-cli-test-"));
    try {
      const prompt = join(cwd, "prompt.md");
      writeFileSync(prompt, "Reply with PONG.\n");
      const receipt = join(cwd, "receipt.json");
      let stderr = "";
      const args = [
        "--parent", "claude", "--provider", "agy", "--model", "gemini-3.8-flash", "--effort", "high",
        "--mode", "read-only", "--prompt", prompt, "--cwd", cwd,
        "--output", join(cwd, "output.md"), "--receipt", receipt,
      ];
      expect(await main(args, Date.now(), { stdout: () => {}, stderr: (value) => { stderr += value; } })).toBe(64);
      expect(stderr).toStartWith(
        "error: agy:gemini-3.8-flash is refused: Antigravity CLI no longer lists gemini-3.8-flash in agy models (checked 1.5.27 through 1.6.0); use agy:gemini-4-neon\n"
      );
      expect(readdirSync(cwd)).toEqual(["prompt.md"]);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("refuses an unnormalized Claude revision with a usage error", async () => {
    let stderr = "";
    const args = argv().map((value) =>
      value === "claude" ? "codex" : value === "codex" ? "claude" : value === "gpt-5.6-sol" ? "claude-opus-5-6" : value
    );
    expect(await main(args, Date.now(), { stdout: () => {}, stderr: (value) => { stderr += value; } })).toBe(64);
    expect(stderr).toStartWith(
      "error: Claude model claude-opus-5-6 is a version pin; normalize it to opus before invoking the runner\n"
    );
  });
});
