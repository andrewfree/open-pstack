import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { access } from "../registry/contract.ts";
import type { LaneRequest } from "../registry/index.ts";
import { adapterSuite, testLane } from "./adapter-suite.ts";
import { discoverDisabledPlugins, grok, renderGrokSidecarConfig, resolveGrokAuthPath } from "./grok.ts";

let scratch = "";
let inherited: NodeJS.ProcessEnv = {};

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "pstack-grok-test-"));
  inherited = {
    HOME: process.env.HOME,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
    GROK_HOME: process.env.GROK_HOME,
    GROK_AUTH_PATH: process.env.GROK_AUTH_PATH,
  };
  process.env.HOME = join(scratch, "user-home");
  delete process.env.CLAUDE_CONFIG_DIR;
  delete process.env.GROK_HOME;
  delete process.env.GROK_AUTH_PATH;
});

afterEach(() => {
  for (const name of ["HOME", "CLAUDE_CONFIG_DIR", "GROK_HOME", "GROK_AUTH_PATH"]) {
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

function longestSymlinkChain(target: string, prefix: string): string {
  let longest = target;
  for (let index = 0; ; index += 1) {
    const next = join(scratch, `${prefix}-${index}`);
    symlinkSync(longest, next);
    if (!existsSync(next)) return longest;
    longest = next;
  }
}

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
    expect(discoverDisabledPlugins(project(), env(), null, scratch))
      .toEqual(["@scoped/plugin", "bare-key", "missing", "nameless", "papercuts", "pstack", "pstack-renamed"]);
  });

  it("reads an installPath manifest through its canonical directory when the path as given exceeds the symlink limit", () => {
    const installed = join(scratch, "installed/linked");
    mkdirSync(installed, { recursive: true });
    writeJson(join(scratch, "manifests/plugin.json"), { name: "canonical-name" });
    symlinkSync(join(scratch, "manifests"), join(installed, ".claude-plugin"));
    const installPath = longestSymlinkChain(installed, "install-link");
    expect(existsSync(join(installed, ".claude-plugin/plugin.json"))).toBe(true);
    expect(existsSync(join(installPath, ".claude-plugin/plugin.json"))).toBe(false);
    writeJson(join(claudeHome(), "plugins/installed_plugins.json"), {
      plugins: { "linked@market": [{ installPath }] },
    });
    expect(discoverDisabledPlugins(project(), env(), null, scratch)).toEqual(["canonical-name", "linked"]);
  });

  it("reads CLAUDE_CONFIG_DIR through its canonical directory when the path as given exceeds the symlink limit", () => {
    const configDir = join(scratch, "linked-config");
    mkdirSync(configDir, { recursive: true });
    writeJson(join(scratch, "linked-settings.json"), { enabledPlugins: { "from-config@market": true } });
    symlinkSync(join(scratch, "linked-settings.json"), join(configDir, "settings.json"));
    const linkedConfigDir = longestSymlinkChain(configDir, "config-link");
    expect(existsSync(join(configDir, "settings.json"))).toBe(true);
    expect(existsSync(linkedConfigDir)).toBe(true);
    expect(existsSync(join(linkedConfigDir, "settings.json"))).toBe(false);
    expect(discoverDisabledPlugins(project(), { CLAUDE_CONFIG_DIR: linkedConfigDir, PATH: "/bin" }, null, scratch))
      .toEqual(["from-config"]);
  });

  it("reads HOME through its canonical directory when its .claude path as given exceeds the symlink limit", () => {
    const linkedHome = join(scratch, "linked-home");
    mkdirSync(linkedHome, { recursive: true });
    writeJson(join(scratch, "linked-claude/settings.json"), { enabledPlugins: { "from-home@market": true } });
    symlinkSync(join(scratch, "linked-claude"), join(linkedHome, ".claude"));
    const home = longestSymlinkChain(linkedHome, "home-link");
    expect(existsSync(join(linkedHome, ".claude"))).toBe(true);
    expect(existsSync(home)).toBe(true);
    expect(existsSync(join(home, ".claude"))).toBe(false);
    expect(discoverDisabledPlugins(project(), { HOME: home, PATH: "/bin" }, null, scratch)).toEqual(["from-home"]);
  });

  it("reads a top-level installed_plugins record when it has no plugins key", () => {
    writeJson(join(claudeHome(), "plugins/installed_plugins.json"), {
      "papercuts@papercuts": [{ installPath: join(scratch, "installed/papercuts") }],
      "bare": [],
    });
    expect(discoverDisabledPlugins(project(), env(), null, scratch)).toEqual(["bare", "papercuts"]);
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
    const found = discoverDisabledPlugins(project(), env(), null, scratch);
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
    const found = discoverDisabledPlugins(project(), env(), null, scratch);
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
    expect(discoverDisabledPlugins(project(), env(), null, scratch)).toEqual(["@scoped/plugin", "bare", "papercuts", "pstack"]);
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
    expect(discoverDisabledPlugins(project(), env(), null, scratch)).toEqual(["folder-name", "hooks-only", "nameless"]);
  });

  it("also reads CLAUDE_CONFIG_DIR as a Claude root, trimmed, and scans a root that equals HOME's once", () => {
    writeJson(join(claudeHome(), "settings.json"), { enabledPlugins: { "from-home": true } });
    const redirected = join(scratch, "redirected");
    writeJson(join(redirected, "settings.json"), { enabledPlugins: { "from-config-dir@market": true } });
    writeJson(join(redirected, "plugins/installed_plugins.json"), { plugins: { "installed@market": [] } });
    expect(discoverDisabledPlugins(project(), env({ CLAUDE_CONFIG_DIR: `  ${redirected}  ` }), null, scratch))
      .toEqual(["from-config-dir", "from-home", "installed"]);
    expect(discoverDisabledPlugins(project(), env({ CLAUDE_CONFIG_DIR: join(scratch, "user-home/.claude/") }), null, scratch))
      .toEqual(["from-home"]);
    expect(discoverDisabledPlugins(project(), env({ CLAUDE_CONFIG_DIR: "   " }), null, scratch)).toEqual(["from-home"]);
  });

  it("collects the project's Claude settings and the plugin folders under its .claude/plugins and .grok/plugins, walking ancestor directories", () => {
    const repo = project();
    const nested = join(repo, "sub/deep");
    mkdirSync(nested, { recursive: true });
    writeJson(join(repo, ".claude/settings.json"), { enabledPlugins: { "root-setting@market": true } });
    manifest(join(repo, ".claude/plugins/root-claude"), "root-claude-plugin");
    manifest(join(repo, ".grok/plugins/root-grok"), "root-grok-plugin", ".grok-plugin/plugin.json");
    writeJson(join(nested, ".claude/settings.json"), { enabledPlugins: { "project@market": true } });
    writeJson(join(nested, ".claude/settings.local.json"), { enabledPlugins: { "project-local": true } });
    manifest(join(nested, ".claude/plugins/claude-folder"), "claude-folder-name");
    manifest(join(nested, ".claude/plugins/grok-folder"), "grok-folder-name", ".grok-plugin/plugin.json");
    manifest(join(nested, ".grok/plugins/plain"), "plain-name", "plugin.json");
    manifest(join(nested, ".grok/plugins/nameless"), undefined, ".grok-plugin/plugin.json");
    writeJson(join(nested, ".grok/plugins/hooks-only/hooks/hooks.json"), { hooks: { Stop: [] } });
    expect(discoverDisabledPlugins(nested, env(), null, scratch)).toEqual([
      "claude-folder-name",
      "grok-folder-name",
      "hooks-only",
      "nameless",
      "plain-name",
      "project",
      "project-local",
      "root-claude-plugin",
      "root-grok-plugin",
      "root-setting",
    ]);
  });

  it("stops walking project ancestors at the provided projectStopRoot boundary", () => {
    const outer = join(scratch, "outer");
    const boundary = join(outer, "boundary");
    const nested = join(boundary, "repo/sub");
    mkdirSync(nested, { recursive: true });
    writeJson(join(outer, ".claude/settings.json"), { enabledPlugins: { "above-settings@market": true } });
    manifest(join(outer, ".claude/plugins/above-claude"), "above-claude");
    manifest(join(outer, ".grok/plugins/above-grok"), "above-grok");
    manifest(join(boundary, ".grok/plugins/at-boundary"), "at-boundary");
    writeJson(join(nested, ".claude/settings.json"), { enabledPlugins: { "at-nested@market": true } });

    expect(discoverDisabledPlugins(nested, env(), null, boundary)).toEqual(["at-boundary", "at-nested"]);
    expect(discoverDisabledPlugins(nested, env(), null, outer)).toEqual([
      "above-claude",
      "above-grok",
      "above-settings",
      "at-boundary",
      "at-nested",
    ]);
    expect(renderGrokSidecarConfig(lane({ cwd: nested }), env(), boundary))
      .toContain('disabled = ["at-boundary", "at-nested"]\n');

    const siblingWork = join(outer, "sibling/work");
    const escapeLink = join(boundary, "links/escape");
    mkdirSync(siblingWork, { recursive: true });
    mkdirSync(join(boundary, "links"), { recursive: true });
    symlinkSync(siblingWork, escapeLink);
    manifest(join(outer, "sibling/.grok/plugins/outside"), "outside");
    manifest(join(siblingWork, ".grok/plugins/outside-target"), "outside-target");
    manifest(join(boundary, "links/.grok/plugins/lexical"), "lexical");
    expect(discoverDisabledPlugins(escapeLink, env(), null, boundary)).toEqual(["at-boundary", "lexical"]);
    expect(discoverDisabledPlugins(siblingWork, env(), null, boundary)).toEqual([]);

    const backToBoundary = join(boundary, "links/back");
    symlinkSync(boundary, backToBoundary);
    expect(discoverDisabledPlugins(backToBoundary, env(), null, boundary)).toEqual(["at-boundary", "lexical"]);

    const toRoot = join(boundary, "links/to-root");
    symlinkSync("/", toRoot);
    expect(discoverDisabledPlugins(toRoot, env(), null, "/")).toEqual(discoverDisabledPlugins(toRoot, env(), null, null));
    expect(discoverDisabledPlugins(toRoot, env(), null, "/")).toContain("lexical");

    const extClaudeDir = join(outer, "ext-claude-dir");
    const extGrokPlugins = join(outer, "ext-grok-plugins");
    const extPluginDir = join(outer, "ext-plugin-dir");
    const extManifestFile = join(outer, "ext-manifest.json");
    writeJson(join(extClaudeDir, "settings.json"), { enabledPlugins: { "ext-claude-settings@market": true } });
    manifest(join(extClaudeDir, "plugins/p"), "ext-claude-plugin");
    manifest(join(extGrokPlugins, "p"), "ext-grok-dir");
    manifest(extPluginDir, "ext-plugin");
    writeJson(extManifestFile, { name: "ext-manifest-name" });

    const extRepo = join(boundary, "ext-dirs");
    mkdirSync(join(extRepo, ".grok"), { recursive: true });
    symlinkSync(extClaudeDir, join(extRepo, ".claude"));
    symlinkSync(extGrokPlugins, join(extRepo, ".grok/plugins"));
    expect(discoverDisabledPlugins(extRepo, env(), null, boundary)).toEqual(["at-boundary"]);
    expect(renderGrokSidecarConfig(lane({ cwd: extRepo }), env(), boundary))
      .toContain('disabled = ["at-boundary"]\n');
    expect(discoverDisabledPlugins(extRepo, env(), null, outer)).toEqual([
      "above-claude",
      "above-grok",
      "above-settings",
      "at-boundary",
      "ext-claude-plugin",
      "ext-claude-settings",
      "ext-grok-dir",
    ]);

    const entryRepo = join(boundary, "ext-entries");
    mkdirSync(join(entryRepo, ".claude"), { recursive: true });
    mkdirSync(join(entryRepo, ".grok/plugins/ext-manifest-plugin/.grok-plugin"), { recursive: true });
    symlinkSync(extManifestFile, join(entryRepo, ".grok/plugins/ext-manifest-plugin/.grok-plugin/plugin.json"));
    symlinkSync(extPluginDir, join(entryRepo, ".grok/plugins/ext-plugin"));
    writeJson(join(outer, "ext-settings.json"), { enabledPlugins: { "ext-settings-file@market": true } });
    symlinkSync(join(outer, "ext-settings.json"), join(entryRepo, ".claude/settings.json"));
    expect(discoverDisabledPlugins(entryRepo, env(), null, boundary)).toEqual(["at-boundary"]);
    expect(discoverDisabledPlugins(entryRepo, env(), null, outer)).toEqual([
      "above-claude",
      "above-grok",
      "above-settings",
      "at-boundary",
      "ext-manifest-name",
      "ext-plugin",
      "ext-settings-file",
    ]);

    const spaceBoundary = join(outer, " ");
    const spaceRepo = join(spaceBoundary, "repo");
    mkdirSync(join(spaceRepo, ".claude"), { recursive: true });
    symlinkSync(join(outer, "ext-settings.json"), join(spaceRepo, ".claude/settings.local.json"));
    manifest(join(spaceBoundary, ".grok/plugins/at-space"), "at-space");
    expect(discoverDisabledPlugins(spaceRepo, env(), null, spaceBoundary)).toEqual(["at-space"]);
    expect(renderGrokSidecarConfig(lane({ cwd: spaceRepo }), env(), spaceBoundary))
      .toContain('disabled = ["at-space"]\n');
  });

  it("walks both lexical and canonical cwd ancestor chains for symlinked directories and tolerates broken symlinks", () => {
    const boundary = join(scratch, "boundary");
    const physicalParent = join(boundary, "physical");
    const physicalTarget = join(physicalParent, "target");
    const lexicalParent = join(boundary, "links");
    const chainParent = join(boundary, "chain");
    const symlinkCwd = join(lexicalParent, "work");
    const chainLink = join(chainParent, "entry");
    const brokenCwd = join(lexicalParent, "broken-work");
    mkdirSync(physicalTarget, { recursive: true });
    mkdirSync(lexicalParent, { recursive: true });
    mkdirSync(chainParent, { recursive: true });
    symlinkSync(physicalTarget, symlinkCwd);
    symlinkSync(symlinkCwd, chainLink);
    symlinkSync(join(scratch, "does-not-exist"), brokenCwd);

    manifest(join(boundary, ".grok/plugins/shared"), "shared-ancestor");
    writeJson(join(physicalParent, ".claude/settings.json"), { enabledPlugins: { "physical-settings@market": true } });
    manifest(join(physicalParent, ".claude/plugins/phys-claude"), "physical-claude-plugin");
    manifest(join(physicalParent, ".grok/plugins/phys-grok"), "physical-grok-plugin");
    manifest(join(lexicalParent, ".grok/plugins/lex-grok"), "lexical-grok-plugin");
    manifest(join(chainParent, ".grok/plugins/chain-grok"), "chain-grok-plugin");
    manifest(join(physicalTarget, ".grok/plugins/target-leaf"), "target-leaf");

    expect(discoverDisabledPlugins(symlinkCwd, env(), null, boundary)).toEqual([
      "lexical-grok-plugin",
      "physical-claude-plugin",
      "physical-grok-plugin",
      "physical-settings",
      "shared-ancestor",
      "target-leaf",
    ]);
    expect(discoverDisabledPlugins(join(symlinkCwd, "missing-child"), env(), null, boundary)).toEqual([
      "lexical-grok-plugin",
      "physical-claude-plugin",
      "physical-grok-plugin",
      "physical-settings",
      "shared-ancestor",
      "target-leaf",
    ]);
    expect(discoverDisabledPlugins(chainLink, env(), null, boundary)).toEqual([
      "chain-grok-plugin",
      "physical-claude-plugin",
      "physical-grok-plugin",
      "physical-settings",
      "shared-ancestor",
      "target-leaf",
    ]);
    expect(discoverDisabledPlugins(brokenCwd, env(), null, boundary)).toEqual([
      "lexical-grok-plugin",
      "shared-ancestor",
    ]);

    const makePaddedDir = (rootDir: string, prefix: string): string => {
      let dir = join(realpathSync(rootDir), prefix);
      while (Buffer.byteLength(`${dir}/`) + 101 < 980) dir = join(dir, "a".repeat(100));
      dir = join(dir, "p".repeat(Math.max(1, 985 - Buffer.byteLength(`${dir}/`))));
      mkdirSync(dir, { recursive: true });
      return dir;
    };

    const longDir = makePaddedDir(boundary, "long");
    const longSymlink = join(longDir, "w");
    symlinkSync(physicalTarget, longSymlink);
    expect(discoverDisabledPlugins(longSymlink, env(), null, boundary)).toEqual([
      "physical-claude-plugin",
      "physical-grok-plugin",
      "physical-settings",
      "shared-ancestor",
      "target-leaf",
    ]);
    expect(renderGrokSidecarConfig(lane({ cwd: longSymlink }), env(), boundary))
      .toBe(renderGrokSidecarConfig(lane({ cwd: physicalTarget }), env(), boundary));
    expect(grok.launch.sidecar!.config!.content(lane({ cwd: longSymlink })))
      .toBe(grok.launch.sidecar!.config!.content(lane({ cwd: realpathSync(physicalTarget) })));

    const realHome = join(scratch, "real-home");
    const linkHome = join(scratch, "link-home");
    mkdirSync(join(realHome, "sub"), { recursive: true });
    symlinkSync(realHome, linkHome);
    writeJson(join(realHome, ".claude/settings.json"), { enabledPlugins: { "real-home-plugin": true } });
    manifest(join(realHome, ".claude/plugins/cache"), "should-not-leak-via-project-walk");
    expect(discoverDisabledPlugins(join(realHome, "sub"), { HOME: linkHome, PATH: "/bin" }, null, scratch))
      .toEqual(["real-home-plugin"]);
    expect(discoverDisabledPlugins(
      join(realHome, "sub"),
      { HOME: join(scratch, "other-home"), CLAUDE_CONFIG_DIR: join(linkHome, ".claude"), PATH: "/bin" },
      null,
      scratch
    )).toEqual(["real-home-plugin"]);
    expect(discoverDisabledPlugins(join(realHome, "sub"), { HOME: join(scratch, "unrelated-home"), PATH: "/bin" }, null, scratch))
      .toEqual(["real-home-plugin", "should-not-leak-via-project-walk"]);

    manifest(join(realHome, ".claude/plugins/legit"), "real-home-folder-plugin");
    const longHomeParent = makePaddedDir(scratch, "lh");
    const longHome = join(longHomeParent, "h");
    const longConfigDir = join(longHomeParent, "c");
    symlinkSync(realHome, longHome);
    symlinkSync(join(realHome, ".claude"), longConfigDir);
    expect(discoverDisabledPlugins(project(), { HOME: longHome, PATH: "/bin" }, null, scratch))
      .toEqual(["real-home-folder-plugin", "real-home-plugin"]);
    expect(discoverDisabledPlugins(
      project(),
      { HOME: join(scratch, "other-home"), CLAUDE_CONFIG_DIR: longConfigDir, PATH: "/bin" },
      null,
      scratch
    )).toEqual(["real-home-folder-plugin", "real-home-plugin"]);
    expect(renderGrokSidecarConfig(lane({ cwd: project() }), { HOME: longHome, PATH: "/bin" }, scratch))
      .toContain('disabled = ["real-home-folder-plugin", "real-home-plugin"]\n');

    const sharedProject = join(scratch, "shared-claude-project");
    const sharedConfig = join(scratch, "shared-claude-config");
    mkdirSync(sharedProject, { recursive: true });
    symlinkSync(sharedConfig, join(sharedProject, ".claude"));
    manifest(join(sharedConfig, "plugins/grok-pkg"), "grok-declared", ".grok-plugin/plugin.json");
    manifest(join(sharedConfig, "plugins/plain-pkg"), "plain-declared", "plugin.json");
    manifest(join(sharedConfig, "plugins/cache"), "should-not-leak-cache");
    expect(discoverDisabledPlugins(sharedProject, { HOME: join(scratch, "other-home"), CLAUDE_CONFIG_DIR: sharedConfig, PATH: "/bin" }, null, scratch))
      .toEqual(["grok-declared", "plain-declared"]);
    expect(renderGrokSidecarConfig(
      lane({ cwd: sharedProject }),
      { HOME: join(scratch, "other-home"), CLAUDE_CONFIG_DIR: sharedConfig, PATH: "/bin" },
      scratch
    )).toContain('disabled = ["grok-declared", "plain-declared"]\n');
  });

  it("falls back to the provided account home when HOME is unset, and resolves relative HOME and CLAUDE_CONFIG_DIR against cwd", () => {
    const fallbackHome = join(scratch, "fallback-home");
    writeJson(join(fallbackHome, ".claude/settings.json"), { enabledPlugins: { "from-fallback@market": true } });
    expect(discoverDisabledPlugins(project(), { PATH: "/bin" }, fallbackHome, scratch)).toEqual(["from-fallback"]);
    expect(discoverDisabledPlugins(project(), { PATH: "/bin" }, null, scratch)).toEqual([]);

    const laneCwd = join(scratch, "lane-cwd");
    mkdirSync(laneCwd, { recursive: true });
    writeJson(join(laneCwd, ".rel-home/.claude/settings.json"), { enabledPlugins: { "from-rel-home": true } });
    writeJson(join(laneCwd, ".rel-claude/settings.json"), { enabledPlugins: { "from-rel-cfg": true } });
    expect(existsSync(join(process.cwd(), ".rel-home"))).toBe(false);
    expect(existsSync(join(process.cwd(), ".rel-claude"))).toBe(false);
    expect(discoverDisabledPlugins(laneCwd, { HOME: ".rel-home", CLAUDE_CONFIG_DIR: "  .rel-claude  " }, null, scratch))
      .toEqual(["from-rel-cfg", "from-rel-home"]);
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
    expect(discoverDisabledPlugins(join(scratch, "missing-project"), env(), null, scratch)).toEqual(["broken", "sound"]);
    expect(discoverDisabledPlugins(project(), { PATH: "/bin" }, null, scratch)).toEqual([]);
  });

  it("renders sorted unique names as TOML strings, escaping quotes and backslashes", () => {
    writeJson(join(claudeHome(), "settings.json"), {
      enabledPlugins: { 'quoted"plugin@market': true, "back\\slash": true, "dup@one": true, "dup@two": true, plain: true },
    });
    manifest(join(project(), ".grok/plugins/dup"), "dup");
    const expectedPrefix = "[features]\ntelemetry = false\n\n[telemetry]\ntrace_upload = false\nmixpanel_enabled = false\n\n[plugins]\n";
    expect(renderGrokSidecarConfig(lane({ cwd: project() }), env(), scratch))
      .toBe(`${expectedPrefix}disabled = ["back\\\\slash", "dup", "plain", "quoted\\"plugin"]\n`);
    expect(renderGrokSidecarConfig(lane({ cwd: join(scratch, "missing") }), env({ HOME: join(scratch, "nobody") }), scratch))
      .toBe(`${expectedPrefix}disabled = []\n`);
  });
});

describe("grok sidecar home", () => {
  function writeText(path: string, text: string): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }

  it("declares the run-owned config.toml, GROK_HOME, and resolved GROK_AUTH_PATH in both modes", () => {
    const sidecar = grok.launch.sidecar!;
    expect(sidecar.output).toBeNull();
    expect(sidecar.config!.name).toBe("config.toml");
    expect(renderGrokSidecarConfig(lane({ cwd: join(scratch, "missing") }), env(), scratch)).toBe(
      "[features]\ntelemetry = false\n\n[telemetry]\ntrace_upload = false\nmixpanel_enabled = false\n\n[plugins]\ndisabled = []\n"
    );
    mkdirSync(join(project(), ".grok/plugins/wired-plugin/.grok-plugin"), { recursive: true });
    writeFileSync(join(project(), ".grok/plugins/wired-plugin/.grok-plugin/plugin.json"), JSON.stringify({ name: "wired-plugin" }));
    const wiredLane = lane({ cwd: project() });
    const wiredConfig = sidecar.config!.content(wiredLane);
    expect(wiredConfig).toBe(renderGrokSidecarConfig(wiredLane));
    expect(wiredConfig).toContain('"wired-plugin"');
    const sourceHome = join(scratch, "source-grok");
    writeText(join(sourceHome, "auth.json"), '{"sentinel":"login"}\n');
    for (const mode of ["read-only", "isolated-write"] as const) {
      expect(grok.environment(access(mode), "/tmp/receipt.json.provider", {
        cwd: project(),
        sourceEnv: env({ GROK_HOME: sourceHome }),
      })).toMatchObject({
        kind: "allowlist",
        set: {
          GROK_HOME: "/tmp/receipt.json.provider",
          GROK_AUTH_PATH: join(sourceHome, "auth.json"),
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
    expect(inheritedPolicy.set).not.toHaveProperty("GROK_AUTH_PATH");
  });

  it("resolves GROK_AUTH_PATH from GROK_HOME, HOME, or fallbackHome against cwd without touching source auth.json", () => {
    const source = join(scratch, "source-grok");
    const stored = '{"sentinel":"stored-login"}\n';
    writeText(join(source, "auth.json"), stored);
    expect(resolveGrokAuthPath(project(), env({ GROK_HOME: `  ${source}  ` }), null)).toBe(join(source, "auth.json"));

    writeText(join(scratch, "user-home/.grok/auth.json"), "{}");
    expect(resolveGrokAuthPath(project(), env({ GROK_HOME: "   " }), null))
      .toBe(join(scratch, "user-home/.grok/auth.json"));

    const explicitAuth = join(scratch, "explicit-auth.json");
    expect(resolveGrokAuthPath(project(), env({ GROK_AUTH_PATH: ` ${explicitAuth} ` }), null)).toBe(explicitAuth);

    const laneCwd = join(scratch, "lane-cwd");
    const relGrokAuth = join(laneCwd, ".rel-grok/auth.json");
    writeText(relGrokAuth, '{"sentinel":"lane-login"}\n');
    expect(existsSync(join(process.cwd(), ".rel-grok"))).toBe(false);
    const resolvedGrok = resolveGrokAuthPath(laneCwd, { GROK_HOME: ".rel-grok" }, null);
    expect(resolvedGrok).toBe(relGrokAuth);
    expect(isAbsolute(resolvedGrok!)).toBe(true);

    const relHomeAuth = join(laneCwd, ".rel-home/.grok/auth.json");
    writeText(relHomeAuth, '{"sentinel":"home-login"}\n');
    expect(existsSync(join(process.cwd(), ".rel-home"))).toBe(false);
    expect(resolveGrokAuthPath(laneCwd, { HOME: ".rel-home" }, null)).toBe(relHomeAuth);

    const emptyHome = join(scratch, "empty-source-grok");
    mkdirSync(emptyHome);
    expect(resolveGrokAuthPath(project(), env({ GROK_HOME: emptyHome }), null)).toBeNull();

    const fallbackHome = join(scratch, "fallback-home");
    writeText(join(fallbackHome, ".grok/auth.json"), "{}");
    expect(resolveGrokAuthPath(project(), { PATH: "/bin" }, fallbackHome)).toBe(join(fallbackHome, ".grok/auth.json"));
    expect(resolveGrokAuthPath(project(), { PATH: "/bin" }, null)).toBeNull();
  });
});
