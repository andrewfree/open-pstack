import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelRun } from "../registry/contract.ts";
import type { LaneRequest } from "../registry/index.ts";
import { adapterSuite, testFacts, testLane } from "./adapter-suite.ts";
import { agy } from "./agy.ts";

adapterSuite(agy);

const fixture = (name: string): string => readFileSync(join(import.meta.dir, "fixtures/agy", name), "utf8");

const lane = (request: Partial<LaneRequest> = {}) => testLane({ provider: "agy", model: "gemini-4-neon", effort: "medium", ...request });
const run = (overrides: Partial<ModelRun>): ModelRun => ({ exitCode: 0, stdout: "", stderr: "", sidecar: null, ...overrides });
const preflight = (exitCode: number, stdout: string, stderr = "", request: Partial<LaneRequest> = {}) =>
  agy.preflight.classify({ exitCode, stdout, stderr }, lane(request));

describe("agy launch", () => {
  it("runs the effort's variant ID in stream-json with the run-owned agent and no mode, sandbox or effort flag", () => {
    expect(agy.launch.argv(lane({ effort: "high" }), testFacts(agy))).toEqual([
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--model",
      "gemini-4-neon-high",
      "--add-dir",
      "/tmp/receipt.json.provider",
      "--agent",
      "pstack-read-only",
    ]);
    for (const flag of ["-p", "--mode", "--sandbox", "--effort", "--dangerously-skip-permissions"]) {
      expect(agy.launch.argv(lane(), testFacts(agy))).not.toContain(flag);
    }
  });

  it("refuses an isolated-write lane", () => {
    expect(() => lane({ mode: "isolated-write" }))
      .toThrow("provider agy does not support isolated-write; it supports only: read-only");
  });

  it("refuses Gemini 3.8 Flash and its high variant with the Neon replacement", () => {
    for (const model of ["gemini-3.8-flash", "gemini-3.8-flash-high"]) {
      expect(() => lane({ model })).toThrow(/^agy:gemini-3\.8-flash(?:-high)? is refused: .*use agy:gemini-4-neon$/);
    }
  });

  it("leaves Gemini 3.7 Flash unregistered", () => {
    const unregistered = lane({ model: "gemini-3.7-flash", effort: "default" });
    expect([unregistered.family, unregistered.cliModel]).toEqual([null, "gemini-3.7-flash"]);
  });

  it("maps each Gemini 4 Neon effort to its listed variant ID and refuses max", () => {
    for (const effort of ["low", "medium", "high", "xhigh"] as const) {
      expect(lane({ effort }).cliModel).toBe(`gemini-4-neon-${effort}`);
    }
    expect(() => lane({ effort: "max" }))
      .toThrow("effort max is not offered for agy:gemini-4-neon; choose one of: low, medium, high, xhigh");
  });

  it("wraps the prompt in one stream-json user line", () => {
    const line = agy.launch.stdinEnvelope!("Read \"marker.txt\".\nReply exactly.\n");
    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toContain("\n");
    expect(JSON.parse(line)).toEqual({ event: "user", message: { role: "user", content: "Read \"marker.txt\".\nReply exactly.\n" } });
  });

  it("writes a run-owned agent with view_file only, no MCP servers and no skills, and refuses the four project directories", () => {
    const config = agy.launch.sidecar!.config!;
    expect(agy.launch.sidecar!.output).toBeNull();
    expect(config.name).toBe(".agents/agents/pstack-read-only.md");
    const front = config.content(lane()).split("---\n")[1];
    expect(front).toBe([
      "name: pstack-read-only",
      "description: Read-only pstack lane with one file-reading tool.",
      "tools:",
      "  - view_file",
      "mainAgent: true",
      "subagent: false",
      "mcpServers: []",
      "skills: []",
      "",
    ].join("\n"));
  });
});

describe("agy preflight", () => {
  it("passes each Gemini 4 Neon variant against agy 1.5.27's model list", () => {
    for (const effort of ["low", "medium", "high", "xhigh"] as const) {
      expect(preflight(0, fixture("models-logged-in-1.5.27.txt"), "Fetching available models...\n", { effort }))
        .toEqual({ kind: "passed", evidence: `model gemini-4-neon-${effort} listed` });
    }
  });

  it("records gemini-3.8-flash in the 1.3.6 fixture and its absence in the 1.5.27 fixture", () => {
    expect(fixture("models-logged-in.txt")).toContain("gemini-3.8-flash-high");
    expect(fixture("models-logged-in-1.5.27.txt")).not.toContain("gemini-3.8-flash");
  });

  it("reads exit 0 without the variant as an unavailable model", () => {
    expect(preflight(0, fixture("models-logged-in-1.5.27.txt"), "", { model: "gemini-3.7-flash", effort: "default" }))
      .toEqual({ kind: "unavailable-model" });
    expect(preflight(0, "gemini-4-neon-medium-preview\tGemini\nother\tgemini-4-neon-medium\n")).toEqual({ kind: "unavailable-model" });
    expect(preflight(0, "")).toEqual({ kind: "unavailable-model" });
  });

  it("reads exit 1 with the sign-in message as unauthenticated and anything else as inconclusive", () => {
    expect(preflight(1, "", fixture("models-logged-out.stderr.txt"))).toEqual({ kind: "unauthenticated" });
    expect(preflight(2, "", fixture("models-logged-out.stderr.txt"))).toEqual({ kind: "inconclusive" });
    expect(preflight(1, "", "Error: network unreachable")).toEqual({ kind: "inconclusive" });
    expect(preflight(1, fixture("models-logged-in-1.5.27.txt"))).toEqual({ kind: "inconclusive" });
  });
});

describe("agy parse", () => {
  it("takes the reply from the result event, without its trailing newline, with session and usage", () => {
    expect(agy.parse(run({ stdout: fixture("stream-complete.jsonl") }), lane())).toEqual({
      kind: "complete",
      text: "00000000-0000-0000-0000-000000000000",
      metadata: {
        reportedModel: null,
        sessionId: "00000000-0000-0000-0000-000000000000",
        usage: { inputTokens: 25048, cachedInputTokens: 0, outputTokens: 310, reasoningTokens: 221, totalTokens: 25358 },
        costUsd: null,
      },
    });
    expect(agy.proof).toMatchObject({ report: "absent" });
    expect(agy.proof.matches(lane(), "gemini-4-neon-medium")).toBe(false);
  });

  it("reads an exit-0 denial as a failure, with or without a preamble", () => {
    expect(agy.parse(run({ stdout: fixture("stream-denied-shell.jsonl"), stderr: fixture("stream-denied-shell.stderr.txt") }), lane()))
      .toMatchObject({ kind: "provider-failure", status: "child-failed", message: "agy denied a tool that needed approval", metadata: { usage: { outputTokens: 215 } } });
    const result = (body: object) => `${JSON.stringify({ event: "result", result: body })}\n`;
    expect(agy.parse(run({ stdout: result({ response: "Let me check.\n", denied_actions: [{ action: "command" }] }) }), lane()))
      .toMatchObject({ kind: "provider-failure", status: "child-failed", message: "agy denied a tool that needed approval" });
  });

  it("reads the interrupted result as cancelled", () => {
    expect(agy.parse(run({ exitCode: 1, stdout: fixture("stream-sigint.jsonl"), stderr: "error: interrupted\n" }), lane()))
      .toMatchObject({ kind: "provider-failure", status: "cancelled", message: "agy reported the turn was interrupted" });
  });

  it("leaves an error result, an empty response and unreadable output to the runner", () => {
    expect(agy.parse(run({ exitCode: 1, stdout: fixture("stream-unknown-model.jsonl"), stderr: fixture("stream-unknown-model.stderr.txt") }), lane()))
      .toEqual({ kind: "malformed", message: "agy result reported an error" });
    const result = (body: object) => `${JSON.stringify({ event: "result", result: body })}\n`;
    expect(agy.parse(run({ stdout: result({ status: "SUCCESS", response: "\n" }) }), lane()))
      .toEqual({ kind: "malformed", message: "agy result has an empty response" });
    expect(agy.parse(run({ stdout: "" }), lane())).toEqual({ kind: "malformed", message: "agy wrote no result event" });
    expect(agy.parse(run({ stdout: "PINEAPPLE\n" }), lane())).toEqual({ kind: "malformed", message: "agy emitted a non-JSON event" });
  });
});
