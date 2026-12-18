import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { access } from "../registry/contract.ts";
import type { LaneRequest } from "../registry/index.ts";
import { adapterSuite, testLane } from "./adapter-suite.ts";
import { discoverDisabledPlugins, grok, prepareGrokHome, renderGrokSidecarConfig } from "./grok.ts";

let scratch = "";
let inherited: NodeJS.ProcessEnv = {};

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "pstack-grok-test-"));
  inherited = { HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, GROK_HOME: process.env.GROK_HOME };
  process.env.HOME = join(scratch, "user-home");
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.GROK_HOME;
});

afterEach(() => {
  for (const name of ["HOME", "CLAUDE_CONFIG_DIR", "GROK_HOME"]) {
    if (inherited[name] === undefined) delete process.env[name];
    else process.env[name] = inherited[name];
  }
  rmSync(scratch, { recursive: true, force: true });
});

adapterSuite(grok);

const lane = (request: Partial<LaneRequest> = {}) =>
  testLane({ provider: "grok", model: "grok-4.6", ...request });
const project = (): string => join(scratch, "project");
const env = (overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ HOME: join(scratch, "user-home"), PATH: "/bin", ...overrides });
const argv = (request: Partial<LaneRequest> = {}) => grok.launch.argv(lane(request), { sharedGitDir: null, gitProjectRoot: null, providerSidecar: null });
const parse = (stdout: string) => grok.parse({ exitCode: 0, stdout, stderr: "", sidecar: null }, lane());

describe("grok launch", () => {
  it("limits Grok to the assigned cwd and disables recursive agents", () => {
    expect(grok.executable).toBe("grok");
    expect(grok.launch.prompt).toBe("file");
    expect(argv({ effort: "xhigh" })).toEqual([
      "--prompt-file",
      "/tmp/prompt.md",
      "--model",
      "grok-4.6",
      "--reasoning-effort",
      "xhigh",
      "--permission-mode",
      "auto",
      "--sandbox",
      "read-only",
      "--tools",
      "read_file,grep,list_dir,run_terminal_cmd",
      "--disallowed-tools",
      "Agent,search_tool,use_tool",
      "--deny",
      "MCPTool(*)",
      "--output-format",
      "streaming-messages-json",
      "--cwd",
      "/tmp/worktree",
      "--no-subagents",
      "--disable-web-search",
      "--verbatim",
    ]);
  });

  it("uses a bounded write mode without blanket bypasses", () => {
    const args = argv({ mode: "isolated-write" });
    expect(args).toEqual(
      expect.arrayContaining([
        "--permission-mode",
        "auto",
        "--sandbox",
        "workspace",
        "--tools",
        "read_file,grep,list_dir,run_terminal_cmd,search_replace",
      ])
    );
    expect(args).not.toContain("--always-approve");
  });

  it("keeps imported MCP servers, configured MCP servers and imported hooks out of both Grok modes", () => {
    for (const mode of ["read-only", "isolated-write"] as const) {
      const args = argv({ mode });
      expect(args[args.indexOf("--deny") + 1]).toBe("MCPTool(*)");
      expect(grok.environment(access(mode), "/tmp/receipt.json.provider")).toMatchObject({
        kind: "allowlist",
        set: {
          GROK_HOME: "/tmp/receipt.json.provider",
          GROK_CLAUDE_MCPS_ENABLED: "false",
          GROK_CURSOR_MCPS_ENABLED: "false",
          GROK_CODEX_MCPS_ENABLED: "false",
          GROK_CLAUDE_HOOKS_ENABLED: "false",
          GROK_CURSOR_HOOKS_ENABLED: "false",
          GROK_CODEX_HOOKS_ENABLED: "false",
          GROK_TELEMETRY_ENABLED: "false",
          GROK_TELEMETRY_TRACE_UPLOAD: "false",
          GROK_TELEMETRY_MIXPANEL_ENABLED: "false",
        },
      });
    }
  });

  it("covers low, medium, and high", () => {
    for (const effort of ["low", "medium", "high"] as const) {
      expect(argv({ effort })).toEqual(expect.arrayContaining(["--reasoning-effort", effort]));
    }
  });
});

describe("grok parse", () => {
  it("accepts Grok's reported build suffix", () => {
    const parsed = parse([
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "text", text: "progress" }] },
      }),
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "GROK_OK",
        session_id: "grok-session",
        usage: {
          input_tokens: 30,
          cache_read_input_tokens: 6,
          output_tokens: 7,
          reasoning_tokens: 3,
          total_tokens: 43,
        },
        total_cost_usd: 0.02,
        modelUsage: { "grok-4.6-build": {} },
      }),
    ].join("\n"));
    expect(parsed).toMatchObject({ kind: "complete", text: "GROK_OK", metadata: { reportedModel: "grok-4.6-build" } });
    expect(grok.proof.matches(lane(), "grok-4.6-build")).toBe(true);
  });

  for (const [stopReason, expectedStatus] of [
    ["cancelled", "cancelled"], ["canceled", "cancelled"], ["end_turn", "child-failed"],
  ] as const) {
    it(`issue78 retains terminal metadata for ${stopReason}`, () => {
      expect(parse(JSON.stringify({
        type: "result", subtype: "error_during_execution", is_error: true,
        stop_reason: stopReason, errors: ["Exact provider reason"],
        session_id: "terminal-session", modelUsage: { "grok-4.6-build": {} },
        usage: { input_tokens: 30, output_tokens: 4 }, total_cost_usd: 0.02,
      }))).toEqual({
        kind: "provider-failure",
        message: "Exact provider reason", status: expectedStatus,
        metadata: {
          reportedModel: "grok-4.6-build", sessionId: "terminal-session",
          usage: { inputTokens: 30, outputTokens: 4 }, costUsd: 0.02,
        },
      });
    });
  }

  it("keeps the provider's own Grok error text and classifies cancelled subtypes", () => {
    const denied = "run_terminal_command was denied by the headless approval policy";
    expect(parse(JSON.stringify({ type: "result", subtype: "cancelled", is_error: true, result: denied })))
      .toMatchObject({ kind: "provider-failure", status: "cancelled", message: denied });
    expect(parse(JSON.stringify({
      type: "result", subtype: "error_during_execution", is_error: true,
      error: { message: "upstream refused the request" },
    }))).toMatchObject({ kind: "provider-failure", status: "child-failed", message: "upstream refused the request" });
  });

  it("issue78 rejects incomplete terminal status", () => {
    for (const terminal of [
      { type: "result", result: "text" },
      { type: "result", subtype: "success", result: "text" },
      { type: "result", subtype: "", is_error: true },
      { type: "result", subtype: "api_error", is_error: "true" },
    ]) {
      expect(parse(JSON.stringify(terminal)))
        .toEqual({ kind: "malformed", message: "grok result did not contain a valid terminal status" });
    }
    expect(parse("not-json")).toEqual({ kind: "malformed", message: "grok emitted a non-JSON event" });
    expect(parse('{"type":"assistant"}'))
      .toEqual({ kind: "malformed", message: "grok result did not contain a terminal event" });
  });
});

describe("grok plugin discovery", () => {
  const claudeHome = (): string => join(scratch, "user-home/.claude");

  function writeJson(path: string, value: unknown): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(value));
  }

  function manifest(path: string, name: unknown, file = ".claude-plugin/plugin.json"): void {
    writeJson(join(path, file), name === undefined ? {} : { name });
  }

  it("collects installed plugin keys and the names their installPath manifests declare", () => {
    manifest(join(scratch, "installed/papercuts"), "papercuts");
    manifest(join(scratch, "installed/pstack"), "pstack-renamed");
    manifest(join(scratch, "installed/nameless"), undefined);
    writeJson(join(claudeHome(), "plugins/installed_plugins.json"), {
      version: 3,
      plugins: {
        "papercuts@papercuts": [{ scope: "user", installPath: join(scratch, "installed/papercuts") }],
        "pstack@open-pstack": { scope: "user", installPath: join(scratch, "installed/pstack") },
        "nameless@market": [{ installPath: join(scratch, "installed/nameless") }],
        "missing@market": [{ installPath: join(scratch, "installed/absent") }, { scope: "user" }],
        "bare-key": [{ scope: "user" }],
        "@scoped/plugin": [{ scope: "user" }],
      },
    });
    expect(discoverDisabledPlugins(project(), env()))
      .toEqual(["@scoped/plugin", "bare-key", "missing", "nameless", "papercuts", "pstack", "pstack-renamed"]);
  });

  it("reads a top-level installed_plugins record when it has no plugins key", () => {
    writeJson(join(claudeHome(), "plugins/installed_plugins.json"), {
      "papercuts@papercuts": [{ installPath: join(scratch, "installed/papercuts") }],
      "bare": [],
    });
    expect(discoverDisabledPlugins(project(), env())).toEqual(["bare", "papercuts"]);
  });

  it("collects every plugin a known marketplace indexes, sources or holds, and refuses a source that escapes it", () => {
    const official = join(scratch, "marketplaces/official");
    const nested = join(scratch, "marketplaces/nested");
    manifest(join(official, "plugins/sourced"), "sourced-renamed");
    manifest(join(official, "plugins/loose"), "loose");
    manifest(official, "root-plugin");
    manifest(join(nested, "plugins/from-dict"), "from-dict");
    manifest(join(scratch, "outside"), "escaped");
    writeJson(join(official, ".claude-plugin/marketplace.json"), {
      name: "official",
      plugins: [
        { name: "indexed-only" },
        { name: "sourced", source: "./plugins/sourced" },
        { name: "escaping", source: "../../outside" },
        { name: "" },
        { name: 7 },
        { source: "./plugins/sourced" },
      ],
    });
    writeJson(join(nested, ".claude-plugin/marketplace.json"), { plugins: { "from-dict": { source: "./plugins/from-dict" } } });
    writeJson(join(claudeHome(), "plugins/known_marketplaces.json"), {
      official: { source: { source: "github", repo: "owner/repo" }, installLocation: official },
      nested: { installLocation: nested },
      broken: { installLocation: join(scratch, "marketplaces/missing") },
      locationless: { source: "./somewhere" },
    });
    const found = discoverDisabledPlugins(project(), env());
    expect(found).toEqual(["escaping", "from-dict", "indexed-only", "loose", "root-plugin", "sourced", "sourced-renamed"]);
    expect(found).not.toContain("escaped");
  });

  it("rejects marketplace directory and manifest symlinks that escape the marketplace root, and skips broken symlinks", () => {
    const official = join(scratch, "marketplaces/symlink-test");
    const outsideDir = join(scratch, "outside-plugin-dir");
    const outsideFile = join(scratch, "outside-plugin.json");
    manifest(outsideDir, "escaped-dir");
    writeFileSync(outsideFile, JSON.stringify({ name: "escaped-manifest" }));
    mkdirSync(join(official, "plugins/real-plugin/.claude-plugin"), { recursive: true });
    writeFileSync(join(official, "plugins/real-plugin/.claude-plugin/plugin.json"), JSON.stringify({ name: "real-plugin" }));
    mkdirSync(join(official, "plugins/symlink-manifest/.claude-plugin"), { recursive: true });
    symlinkSync(outsideFile, join(official, "plugins/symlink-manifest/.claude-plugin/plugin.json"));
    symlinkSync(outsideDir, join(official, "plugins/symlink-dir"));
    symlinkSync(join(scratch, "does-not-exist"), join(official, "plugins/broken-dir"));
    symlinkSync(outsideDir, join(official, "sourced-symlink-dir"));
    mkdirSync(join(official, "sourced-symlink-file/.claude-plugin"), { recursive: true });
    symlinkSync(outsideFile, join(official, "sourced-symlink-file/.claude-plugin/plugin.json"));
    writeJson(join(official, ".claude-plugin/marketplace.json"), {
      plugins: [
        { name: "listed-dir", source: "./sourced-symlink-dir" },
        { name: "listed-file", source: "./sourced-symlink-file" },
      ],
    });
    writeJson(join(claudeHome(), "plugins/known_marketplaces.json"), {
      official: { installLocation: official },
    });
    const found = discoverDisabledPlugins(project(), env());
    expect(found).toEqual(["listed-dir", "listed-file", "real-plugin"]);
    expect(found).not.toContain("escaped-dir");
    expect(found).not.toContain("escaped-manifest");
    expect(found).not.toContain("broken-dir");
  });

  it("collects enabledPlugins keys from the user settings files, before the @", () => {
    writeJson(join(claudeHome(), "settings.json"), {
      enabledPlugins: { "papercuts@papercuts": true, "pstack@open-pstack": true, "": true, "   ": true, "  @market": true },
    });
    writeJson(join(claudeHome(), "settings.local.json"), { enabledPlugins: { bare: true, "@scoped/plugin": true } });
    expect(discoverDisabledPlugins(project(), env())).toEqual(["@scoped/plugin", "bare", "papercuts", "pstack"]);
  });

  it("collects plugin folders directly under the Claude plugins directory except cache and marketplaces", () => {
    const plugins = join(claudeHome(), "plugins");
    manifest(join(plugins, "named"), "folder-name");
    manifest(join(plugins, "nameless"), undefined);
    writeJson(join(plugins, "hooks-only/hooks/hooks.json"), { hooks: { Stop: [] } });
    manifest(join(plugins, "cache"), "cached");
    manifest(join(plugins, "cache/nested"), "nested-cache");
    manifest(join(plugins, "marketplaces"), "listed");
    mkdirSync(join(plugins, "empty"));
    writeFileSync(join(plugins, "notes.txt"), "not a plugin");
    expect(discoverDisabledPlugins(project(), env())).toEqual(["folder-name", "hooks-only", "nameless"]);
  });

  it("also reads CLAUDE_CONFIG_DIR as a Claude root, trimmed, and scans a root that equals HOME's once", () => {
    writeJson(join(claudeHome(), "settings.json"), { enabledPlugins: { "from-home": true } });
    const redirected = join(scratch, "redirected");
    writeJson(join(redirected, "settings.json"), { enabledPlugins: { "from-config-dir@market": true } });
    writeJson(join(redirected, "plugins/installed_plugins.json"), { plugins: { "installed@market": [] } });
    expect(discoverDisabledPlugins(project(), env({ CLAUDE_CONFIG_DIR: `  ${redirected}  ` })))
      .toEqual(["from-config-dir", "from-home", "installed"]);
    expect(discoverDisabledPlugins(project(), env({ CLAUDE_CONFIG_DIR: join(scratch, "user-home/.claude/") })))
      .toEqual(["from-home"]);
    expect(discoverDisabledPlugins(project(), env({ CLAUDE_CONFIG_DIR: "   " }))).toEqual(["from-home"]);
  });

  it("collects the project's Claude settings and the plugin folders under its .claude/plugins and .grok/plugins", () => {
    const cwd = project();
    writeJson(join(cwd, ".claude/settings.json"), { enabledPlugins: { "project@market": true } });
    writeJson(join(cwd, ".claude/settings.local.json"), { enabledPlugins: { "project-local": true } });
    manifest(join(cwd, ".claude/plugins/claude-folder"), "claude-folder-name");
    manifest(join(cwd, ".claude/plugins/grok-folder"), "grok-folder-name", ".grok-plugin/plugin.json");
    manifest(join(cwd, ".grok/plugins/plain"), "plain-name", "plugin.json");
    manifest(join(cwd, ".grok/plugins/nameless"), undefined, ".grok-plugin/plugin.json");
    writeJson(join(cwd, ".grok/plugins/hooks-only/hooks/hooks.json"), { hooks: { Stop: [] } });
    expect(discoverDisabledPlugins(cwd, env())).toEqual([
      "claude-folder-name", "grok-folder-name", "hooks-only", "nameless", "plain-name", "project", "project-local",
    ]);
  });

  it("tolerates a missing home, missing files, malformed JSON, wrong shapes and unreadable paths", () => {
    mkdirSync(claudeHome(), { recursive: true });
    writeFileSync(join(claudeHome(), "settings.json"), "{not json");
    writeJson(join(claudeHome(), "settings.local.json"), { enabledPlugins: [] });
    mkdirSync(join(claudeHome(), "plugins/installed_plugins.json"), { recursive: true });
    writeFileSync(join(claudeHome(), "plugins/known_marketplaces.json"), "{");
    mkdirSync(join(claudeHome(), "plugins/broken/.claude-plugin"), { recursive: true });
    writeFileSync(join(claudeHome(), "plugins/broken/.claude-plugin/plugin.json"), "{");
    manifest(join(claudeHome(), "plugins/sound"), "sound");
    expect(discoverDisabledPlugins(join(scratch, "missing-project"), env())).toEqual(["broken", "sound"]);
    expect(discoverDisabledPlugins(project(), { PATH: "/bin" })).toEqual([]);
  });

  it("renders sorted unique names as TOML strings, escaping quotes and backslashes", () => {
    writeJson(join(claudeHome(), "settings.json"), {
      enabledPlugins: { 'quoted"plugin@market': true, "back\\slash": true, "dup@one": true, "dup@two": true, plain: true },
    });
    manifest(join(project(), ".grok/plugins/dup"), "dup");
    const expectedPrefix = "[features]\ntelemetry = false\n\n[telemetry]\ntrace_upload = false\nmixpanel_enabled = false\n\n[plugins]\n";
    expect(renderGrokSidecarConfig(lane({ cwd: project() }), env()))
      .toBe(`${expectedPrefix}disabled = ["back\\\\slash", "dup", "plain", "quoted\\"plugin"]\n`);
    expect(renderGrokSidecarConfig(lane({ cwd: join(scratch, "missing") }), env({ HOME: join(scratch, "nobody") })))
      .toBe(`${expectedPrefix}disabled = []\n`);
  });
});

describe("grok sidecar home", () => {
  function writeText(path: string, text: string): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }

  it("declares the run-owned config.toml, the prepare hook and GROK_HOME in both modes", () => {
    const sidecar = grok.launch.sidecar!;
    expect(sidecar.output).toBeNull();
    expect(sidecar.config!.name).toBe("config.toml");
    expect(sidecar.config!.content(lane({ cwd: join(scratch, "missing") }))).toBe(
      "[features]\ntelemetry = false\n\n[telemetry]\ntrace_upload = false\nmixpanel_enabled = false\n\n[plugins]\ndisabled = []\n"
    );
    expect(sidecar.prepare).toBe(prepareGrokHome);
    for (const mode of ["read-only", "isolated-write"] as const) {
      expect(grok.environment(access(mode), "/tmp/receipt.json.provider")).toMatchObject({
        kind: "allowlist",
        set: {
          GROK_HOME: "/tmp/receipt.json.provider",
          GROK_CLAUDE_HOOKS_ENABLED: "false",
          GROK_TELEMETRY_ENABLED: "false",
          GROK_TELEMETRY_TRACE_UPLOAD: "false",
          GROK_TELEMETRY_MIXPANEL_ENABLED: "false",
        },
      });
    }
    const inheritedPolicy = grok.environment(access("read-only"), null);
    if (inheritedPolicy.kind !== "allowlist") throw new Error("expected an allowlist");
    expect(inheritedPolicy.set).not.toHaveProperty("GROK_HOME");
  });

  it("links the source home's auth.json into the run-owned home without copying or changing it", () => {
    const source = join(scratch, "source-grok");
    const stored = '{"sentinel":"stored-login"}\n';
    writeText(join(source, "auth.json"), stored);
    const sidecar = join(scratch, "receipt.json.provider");
    mkdirSync(sidecar);
    prepareGrokHome(sidecar, lane(), env({ GROK_HOME: `  ${source}  ` }));
    const link = join(sidecar, "auth.json");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(realpathSync(link)).toBe(realpathSync(join(source, "auth.json")));
    expect(readFileSync(link, "utf8")).toBe(stored);
    expect(readFileSync(join(source, "auth.json"), "utf8")).toBe(stored);
    expect(readdirSync(sidecar)).toEqual(["auth.json"]);
  });

  it("uses HOME/.grok when GROK_HOME is unset or blank", () => {
    writeText(join(scratch, "user-home/.grok/auth.json"), "{}");
    const sidecar = join(scratch, "sidecar");
    mkdirSync(sidecar);
    prepareGrokHome(sidecar, lane(), env({ GROK_HOME: "   " }));
    expect(realpathSync(join(sidecar, "auth.json"))).toBe(realpathSync(join(scratch, "user-home/.grok/auth.json")));
  });

  it("resolves a relative GROK_HOME against lane.cwd rather than process.cwd() so the auth.json symlink target stays accurate and absolute", () => {
    const laneCwd = join(scratch, "lane-cwd");
    const laneSource = join(laneCwd, ".rel-grok");
    writeText(join(laneSource, "auth.json"), '{"sentinel":"lane-login"}\n');
    const runnerRelativeSentinel = join(process.cwd(), ".rel-grok");
    expect(existsSync(runnerRelativeSentinel)).toBe(false);
    const sidecar = join(scratch, "sidecar-rel");
    mkdirSync(sidecar);
    prepareGrokHome(sidecar, lane({ cwd: laneCwd }), env({ GROK_HOME: ".rel-grok" }));
    const link = join(sidecar, "auth.json");
    expect(isAbsolute(readlinkSync(link))).toBe(true);
    expect(realpathSync(link)).toBe(realpathSync(join(laneSource, "auth.json")));
    expect(readFileSync(link, "utf8")).toBe('{"sentinel":"lane-login"}\n');
  });

  it("skips a missing auth.json and leaves the run-owned home as it was", () => {
    const source = join(scratch, "source-grok");
    mkdirSync(source);
    const sidecar = join(scratch, "sidecar");
    mkdirSync(sidecar);
    expect(() => prepareGrokHome(sidecar, lane(), env({ GROK_HOME: source }))).not.toThrow();
    expect(readdirSync(sidecar)).toEqual([]);
    expect(existsSync(join(source, "auth.json"))).toBe(false);
  });

  it("does nothing when the run-owned home is the source home", () => {
    const sidecar = join(scratch, "user-home/.grok");
    writeText(join(sidecar, "auth.json"), "regular");
    prepareGrokHome(sidecar, lane(), env());
    prepareGrokHome(`${sidecar}/`, lane(), env({ GROK_HOME: sidecar }));
    expect(lstatSync(join(sidecar, "auth.json")).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(sidecar, "auth.json"), "utf8")).toBe("regular");
  });

  it("keeps an auth.json the run-owned home already holds", () => {
    const source = join(scratch, "source-grok");
    writeText(join(source, "auth.json"), "source");
    const sidecar = join(scratch, "sidecar");
    writeText(join(sidecar, "auth.json"), "existing");
    prepareGrokHome(sidecar, lane(), env({ GROK_HOME: source }));
    expect(lstatSync(join(sidecar, "auth.json")).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(sidecar, "auth.json"), "utf8")).toBe("existing");
  });
});
