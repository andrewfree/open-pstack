import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { adapter, type Lane, type ParseResult } from "../registry/contract.ts";
import type { AccessMode } from "../types.ts";
import {
  BASE_ALLOWLIST,
  BASE_PREFIXES,
  boundedOutput,
  effortArgs,
  exactOrSuffixed,
  failedPreflight,
  finiteNumber,
  modelFromUsage,
  namedPreflightFailure,
  normalizedUsage,
  nullableString,
  object,
  type JsonObject,
} from "./shared.ts";

const ENVIRONMENT_PREFIXES = [...BASE_PREFIXES, "GROK_", "XAI_"];

const NO_IMPORTED_SERVERS_OR_HOOKS = {
  GROK_CLAUDE_MCPS_ENABLED: "false",
  GROK_CURSOR_MCPS_ENABLED: "false",
  GROK_CODEX_MCPS_ENABLED: "false",
  GROK_CLAUDE_HOOKS_ENABLED: "false",
  GROK_CURSOR_HOOKS_ENABLED: "false",
  GROK_CODEX_HOOKS_ENABLED: "false",
} as const;

const NO_TELEMETRY = {
  GROK_TELEMETRY_ENABLED: "false",
  GROK_TELEMETRY_TRACE_UPLOAD: "false",
  GROK_TELEMETRY_MIXPANEL_ENABLED: "false",
} as const;

const LOGIN = /\blogged in\b|\bYou are using XAI_API_KEY\.|\bYou are authenticated via deployment key\./i;

const CLAUDE_PLUGIN_MANIFEST = ".claude-plugin/plugin.json";
const PROJECT_PLUGIN_MANIFESTS = [CLAUDE_PLUGIN_MANIFEST, ".grok-plugin/plugin.json", "plugin.json"];
const USER_PLUGIN_DIRECTORY_EXCLUSIONS = ["cache", "marketplaces"];

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function manifestName(path: string): string | null {
  const name = object(readJson(path))?.name;
  return typeof name === "string" && name.trim().length > 0 ? name : null;
}

function nonBlank(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function pluginPrefix(key: string): string | null {
  const at = key.indexOf("@");
  return nonBlank(at > 0 ? key.slice(0, at) : key);
}

function realPath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

function within(root: string, path: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

function inStopRoots(candidate: string, stopRoots: readonly string[]): boolean {
  return stopRoots.length === 0 || stopRoots.some((root) => within(root, candidate));
}

function containedPath(realRoot: string | null, candidate: string): string | null {
  if (realRoot === null) return candidate;
  const canonical = realPath(candidate);
  return canonical !== null && within(realRoot, canonical) ? canonical : null;
}

function addPluginNames(names: Set<string>, values: readonly (string | null)[]): void {
  for (const value of values) if (value !== null) names.add(value);
}

function enabledPluginNames(settings: unknown, names: Set<string>): void {
  const enabled = object(object(settings)?.enabledPlugins);
  if (enabled !== null) addPluginNames(names, Object.keys(enabled).map(pluginPrefix));
}

function directoryPluginNames(
  directory: string,
  manifests: readonly string[],
  exclusions: readonly string[],
  names: Set<string>,
  confinedRoot?: string
): void {
  const realRoot = confinedRoot === undefined ? null : realPath(confinedRoot);
  if (confinedRoot !== undefined && (realRoot === null || containedPath(realRoot, directory) === null)) return;
  let entries: string[];
  try {
    entries = readdirSync(directory);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (exclusions.includes(entry)) continue;
    const plugin = join(directory, entry);
    if (containedPath(realRoot, plugin) === null) continue;
    const validManifests = manifests
      .map((manifest) => containedPath(realRoot, join(plugin, manifest)))
      .filter((path): path is string => path !== null && existsSync(path));
    const declared = validManifests.map((path) => manifestName(path)).find((name) => name !== null) ?? null;
    if (declared !== null) {
      names.add(declared);
    } else {
      const hooksPath = containedPath(realRoot, join(plugin, "hooks/hooks.json"));
      if (validManifests.length > 0 || (hooksPath !== null && existsSync(hooksPath))) {
        names.add(entry);
      }
    }
  }
}

function marketplacePluginNames(root: string, names: Set<string>): void {
  const realRoot = realPath(root);
  if (realRoot === null) return;
  const indexPath = containedPath(realRoot, join(realRoot, ".claude-plugin/marketplace.json"));
  const index = indexPath === null ? null : object(readJson(indexPath));
  const plugins = index?.plugins;
  const byName = Array.isArray(plugins) ? null : object(plugins);
  const listed: readonly JsonObject[] = Array.isArray(plugins)
    ? plugins.map(object).filter((plugin): plugin is JsonObject => plugin !== null)
    : byName === null
      ? []
      : Object.entries(byName).map(([name, value]) => ({ name, ...object(value) }));
  for (const plugin of listed) {
    addPluginNames(names, [nonBlank(plugin.name)]);
    const source = nonBlank(plugin.source);
    if (source !== null) {
      const resolvedSource = containedPath(realRoot, resolve(realRoot, source));
      const manifest = resolvedSource === null
        ? null
        : containedPath(realRoot, join(resolvedSource, CLAUDE_PLUGIN_MANIFEST));
      if (manifest !== null) addPluginNames(names, [manifestName(manifest)]);
    }
  }
  const rootManifest = containedPath(realRoot, join(realRoot, CLAUDE_PLUGIN_MANIFEST));
  if (rootManifest !== null) addPluginNames(names, [manifestName(rootManifest)]);
  directoryPluginNames(join(realRoot, "plugins"), [CLAUDE_PLUGIN_MANIFEST], [], names, realRoot);
}

function claudeRootPluginNames(root: string, resolvedCwd: string, names: Set<string>): void {
  const installed = object(readJson(join(root, "plugins/installed_plugins.json")));
  const plugins = object(installed?.plugins) ?? (installed !== null && !("plugins" in installed) ? installed : null);
  if (plugins !== null) {
    for (const [key, value] of Object.entries(plugins)) {
      addPluginNames(names, [pluginPrefix(key)]);
      for (const entry of Array.isArray(value) ? value : [value]) {
        const installPath = nonBlank(object(entry)?.installPath);
        if (installPath !== null) {
          const resolvedInstall = resolve(resolvedCwd, installPath);
          addPluginNames(names, [manifestName(join(realPath(resolvedInstall) ?? resolvedInstall, CLAUDE_PLUGIN_MANIFEST))]);
        }
      }
    }
  }
  const marketplaces = object(readJson(join(root, "plugins/known_marketplaces.json")));
  if (marketplaces !== null) {
    for (const entry of Object.values(marketplaces)) {
      const location = nonBlank(object(entry)?.installLocation);
      if (location !== null) marketplacePluginNames(resolve(resolvedCwd, location), names);
    }
  }
  for (const settings of ["settings.json", "settings.local.json"]) enabledPluginNames(readJson(join(root, settings)), names);
  directoryPluginNames(join(root, "plugins"), [CLAUDE_PLUGIN_MANIFEST], USER_PLUGIN_DIRECTORY_EXCLUSIONS, names);
}

function isVisitedClaudeRoot(projectClaude: string, visitedClaudeRoots: ReadonlySet<string>): boolean {
  if (visitedClaudeRoots.has(projectClaude)) return true;
  const realProjectClaude = realPath(projectClaude);
  return realProjectClaude !== null && visitedClaudeRoots.has(realProjectClaude);
}

function projectPluginNames(
  resolvedCwd: string,
  visitedClaudeRoots: ReadonlySet<string>,
  resolvedStopRoot: string | null,
  stopRoots: readonly string[],
  names: Set<string>
): void {
  const stopRootSet = new Set(stopRoots);
  const confinedRoot = resolvedStopRoot ?? undefined;
  const realStopRoot = resolvedStopRoot === null ? null : realPath(resolvedStopRoot);
  const visitedDirs = new Set<string>();
  const queued = new Set<string>([resolvedCwd]);
  const queue = [resolvedCwd];
  const enqueue = (candidate: string): void => {
    if (!queued.has(candidate)) {
      queued.add(candidate);
      queue.push(candidate);
    }
  };

  while (queue.length > 0) {
    const current = queue.shift()!;
    const realCurrent = realPath(current);
    const lexicalInBounds = inStopRoots(current, stopRoots);
    const canonicalInBounds = realCurrent !== null && inStopRoots(realCurrent, stopRoots);
    if (!lexicalInBounds && !canonicalInBounds) continue;
    const canonicalEscaped = realCurrent !== null && !canonicalInBounds;
    const dirKey = realCurrent ?? current;
    if (!canonicalEscaped && !visitedDirs.has(dirKey)) {
      visitedDirs.add(dirKey);
      const projectClaude = resolve(dirKey, ".claude");
      const visitedUserRoot = isVisitedClaudeRoot(projectClaude, visitedClaudeRoots);
      if (!visitedUserRoot) {
        for (const settings of ["settings.json", "settings.local.json"]) {
          const rawPath = join(projectClaude, settings);
          const settingsPath = resolvedStopRoot === null
            ? rawPath
            : realStopRoot === null
              ? null
              : containedPath(realStopRoot, rawPath);
          if (settingsPath !== null) enabledPluginNames(readJson(settingsPath), names);
        }
      }
      directoryPluginNames(
        join(projectClaude, "plugins"),
        PROJECT_PLUGIN_MANIFESTS,
        visitedUserRoot ? USER_PLUGIN_DIRECTORY_EXCLUSIONS : [],
        names,
        confinedRoot
      );
      directoryPluginNames(join(dirKey, ".grok/plugins"), PROJECT_PLUGIN_MANIFESTS, [], names, confinedRoot);
    }
    if (realCurrent !== null && canonicalInBounds && realCurrent !== current && !stopRootSet.has(realCurrent)) {
      enqueue(realCurrent);
    }
    if (lexicalInBounds && !stopRootSet.has(current)) {
      const parent = dirname(current);
      if (parent !== current && inStopRoots(parent, stopRoots)) enqueue(parent);
    }
  }
}

export function discoverDisabledPlugins(
  cwd: string,
  sourceEnv: NodeJS.ProcessEnv = process.env,
  fallbackHome: string | null = homedir(),
  projectStopRoot: string | null = null
): readonly string[] {
  const names = new Set<string>();
  const resolvedCwd = resolve(cwd);
  const home = nonBlank(sourceEnv.HOME)?.trim() ?? fallbackHome;
  const resolvedHome = home === null ? null : resolve(resolvedCwd, home);
  const canonicalHome = resolvedHome === null ? null : realPath(resolvedHome);
  const configDir = nonBlank(sourceEnv.CLAUDE_CONFIG_DIR)?.trim() ?? null;
  const resolvedConfigDir = configDir === null ? null : resolve(resolvedCwd, configDir);
  const rootEntries: Array<{ lexical: string; target: string }> = [];
  if (resolvedHome !== null) {
    rootEntries.push({
      lexical: resolve(join(resolvedHome, ".claude")),
      target: resolve(join(canonicalHome ?? resolvedHome, ".claude")),
    });
  }
  if (resolvedConfigDir !== null) {
    rootEntries.push({ lexical: resolvedConfigDir, target: resolvedConfigDir });
  }
  const visitedClaudeRoots = new Set<string>();
  const scannedRoots = new Set<string>();
  for (const { lexical, target } of rootEntries) {
    visitedClaudeRoots.add(lexical);
    visitedClaudeRoots.add(target);
    const canonicalRoot = realPath(target);
    if (canonicalRoot !== null) visitedClaudeRoots.add(canonicalRoot);
    const scanRoot = canonicalRoot ?? target;
    if (!scannedRoots.has(scanRoot)) {
      scannedRoots.add(scanRoot);
      claudeRootPluginNames(scanRoot, resolvedCwd, names);
    }
  }
  const resolvedStopRoot = projectStopRoot === null ? null : resolve(resolvedCwd, projectStopRoot);
  const stopRoots = Array.from(new Set(
    resolvedStopRoot === null
      ? []
      : [resolvedStopRoot, realPath(resolvedStopRoot)].filter((root): root is string => root !== null)
  ));
  projectPluginNames(resolvedCwd, visitedClaudeRoots, resolvedStopRoot, stopRoots, names);
  return Array.from(names).sort();
}

export function renderGrokSidecarConfig(
  lane: Lane,
  sourceEnv: NodeJS.ProcessEnv = process.env,
  projectStopRoot: string | null = null
): string {
  const disabled = discoverDisabledPlugins(lane.cwd, sourceEnv, homedir(), projectStopRoot);
  return [
    "[features]",
    "telemetry = false",
    "",
    "[telemetry]",
    "trace_upload = false",
    "mixpanel_enabled = false",
    "",
    "[plugins]",
    `disabled = [${disabled.map((name) => JSON.stringify(name)).join(", ")}]`,
    "",
  ].join("\n");
}

export function resolveGrokAuthPath(
  cwd: string,
  sourceEnv: NodeJS.ProcessEnv = process.env,
  fallbackHome: string | null = homedir()
): string | null {
  const resolvedCwd = resolve(cwd);
  const explicitAuth = nonBlank(sourceEnv.GROK_AUTH_PATH)?.trim() ?? null;
  if (explicitAuth !== null) return resolve(resolvedCwd, explicitAuth);
  const explicitHome = nonBlank(sourceEnv.GROK_HOME)?.trim() ?? null;
  const baseHome = nonBlank(sourceEnv.HOME)?.trim() ?? fallbackHome;
  const sourceHome = explicitHome !== null
    ? resolve(resolvedCwd, explicitHome)
    : baseHome !== null
      ? join(resolve(resolvedCwd, baseHome), ".grok")
      : null;
  if (sourceHome === null) return null;
  const sourceAuth = join(sourceHome, "auth.json");
  return existsSync(sourceAuth) ? sourceAuth : null;
}

// grok names its configured default above the list even when the account cannot use it,
// so only the lines under the header count.
function modelAvailable(value: string, model: string): boolean {
  const lines = value.split("\n");
  const header = lines.findIndex((line) => /^\s*Available models:/.test(line));
  if (header < 0) return false;
  const escaped = model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const listed = new RegExp(`(^|[^A-Za-z0-9_.-])${escaped}($|[^A-Za-z0-9_.-])`);
  return lines.slice(header + 1).some((line) => listed.test(line));
}

function sandbox(mode: AccessMode): string {
  return mode === "read-only" ? "read-only" : "workspace";
}

function tools(mode: AccessMode): string {
  const readonly = ["read_file", "grep", "list_dir", "run_terminal_cmd"];
  return [...readonly, ...(mode === "isolated-write" ? ["search_replace"] : [])].join(",");
}

function parse(stdout: string, lane: Lane): ParseResult {
  let result: JsonObject | null = null;
  for (const line of stdout.split("\n")) {
    if (line.trim().length === 0) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      return { kind: "malformed", message: "grok emitted a non-JSON event" };
    }
    const event = object(raw);
    if (event?.type === "result") result = event;
  }

  if (result === null) return { kind: "malformed", message: "grok result did not contain a terminal event" };
  if (nullableString(result.subtype) === null || typeof result.is_error !== "boolean") {
    return { kind: "malformed", message: "grok result did not contain a valid terminal status" };
  }
  const metadata = {
    reportedModel: modelFromUsage(result.modelUsage, lane, exactOrSuffixed),
    sessionId: nullableString(result.session_id),
    usage: normalizedUsage(result.usage),
    costUsd: finiteNumber(result.total_cost_usd) ?? null,
  };
  if (result.is_error || result.subtype !== "success") {
    const errors = Array.isArray(result.errors)
      ? result.errors.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
      : [];
    const message = errors.join("\n") || nullableString(result.error)
      || nullableString(object(result.error)?.message) || nullableString(result.result)
      || `grok reported ${result.subtype}`;
    const cancelled = result.stop_reason === "cancelled" || result.stop_reason === "canceled"
      || result.subtype === "cancelled" || result.subtype === "canceled"
      || /^(?:User cancel(?:led|ed) the execution|PermissionCancelled)/i.test(message);
    return { kind: "provider-failure", status: cancelled ? "cancelled" : "child-failed", message, metadata };
  }
  const text = nullableString(result.result);
  if (text === null) return { kind: "malformed", message: "grok result did not contain final text" };

  return { kind: "complete", text, metadata };
}

export const grok = adapter({
  id: "grok",
  executable: "grok",
  effortIn: "flag",
  preflight: {
    argv: () => ["models"],
    retryAfterUnauthenticatedMs: 5_000,
    classify(run, lane) {
      const combined = `${run.stdout}\n${run.stderr}`;
      if (run.exitCode === 0 && namedPreflightFailure(combined) === null && LOGIN.test(combined)
          && modelAvailable(combined, lane.model)) {
        return { kind: "passed", evidence: `authenticated; model ${lane.model} available` };
      }
      return failedPreflight(
        run,
        modelAvailable(boundedOutput(run), lane.model) ? "unauthenticated" : "unavailable-model"
      );
    },
  },
  launch: {
    prompt: "file",
    sidecar: {
      output: null,
      config: { name: "config.toml", content: (lane) => renderGrokSidecarConfig(lane) },
    },
    supports: ["read-only", "isolated-write"],
    needsSharedGitDir: () => false,
    argv: (lane) => [
      "--prompt-file",
      lane.promptPath,
      "--model",
      lane.model,
      ...effortArgs(lane, ["--reasoning-effort", lane.effort]),
      // Headless Grok cancels the whole turn on a permission prompt, in both access modes.
      // Auto mode reports a blocked call to the model instead; the sandbox still confines
      // writes (read-only, or workspace for isolated-write).
      "--permission-mode",
      "auto",
      "--sandbox",
      sandbox(lane.access.mode),
      "--tools",
      tools(lane.access.mode),
      "--disallowed-tools",
      "Agent,search_tool,use_tool",
      "--deny",
      "MCPTool(*)",
      "--output-format",
      "streaming-messages-json",
      "--cwd",
      lane.cwd,
      "--no-subagents",
      "--disable-web-search",
      "--verbatim",
    ],
  },
  parse: (run, lane) => parse(run.stdout, lane),
  proof: { report: "required", matches: exactOrSuffixed },
  environment: (_access, sidecarDir, context) => {
    const authPath = sidecarDir !== null && context !== undefined
      ? resolveGrokAuthPath(context.cwd, context.sourceEnv)
      : null;
    return {
      kind: "allowlist",
      names: BASE_ALLOWLIST,
      prefixes: ENVIRONMENT_PREFIXES,
      set: {
        ...NO_IMPORTED_SERVERS_OR_HOOKS,
        ...NO_TELEMETRY,
        ...(sidecarDir !== null ? { GROK_HOME: sidecarDir } : {}),
        ...(authPath !== null ? { GROK_AUTH_PATH: authPath } : {}),
      },
    };
  },
  docs: {
    name: "Grok Build CLI",
    hostPrerequisites: ["Linux: Landlock and `bwrap`"],
    statePaths: [
      "`~/.grok/`, whose `config.toml` and `trusted_folders.toml` the lane neither reads nor changes; `auth.json` is passed directly via `GROK_AUTH_PATH` when present without copying or symlinking",
      "`<receipt>.provider/`, the run-owned `GROK_HOME`, where the runner writes `config.toml` (0600) before the preflight and the CLI writes its extracted docs, caches and session state; removing the directory leaves `~/.grok/auth.json` untouched",
    ],
    notes: [
      "`fast` is part of Cursor's Grok selector, not a Grok Build CLI model or effort flag.",
      "The preflight passes when `grok models` reports a login (`logged in`, `You are using XAI_API_KEY.`, or `You are authenticated via deployment key.`) and lists the lane's model on a line under `Available models:`. A model named only above that header, such as on the `Default model:` line, or output without the header, is `unavailable-model`/69.",
      "The authentication preflight has one bounded retry. If the first `grok models` result would be classified as unauthenticated, the runner waits five seconds and tries the same preflight once more. A second failure is terminal. The delay and second attempt share the runner's absolute deadline and cancellation latch, and the receipt keeps evidence from both attempts. Model execution is never retried.",
      "Grok's `--tools` allowlist names the shell `run_terminal_cmd`. Grok's stream and error text call the same tool `run_terminal_command`, but Grok 1.0.46 drops the whole allowlist when `--tools` carries a name it does not recognize, such as `run_terminal_command`. After a Grok CLI upgrade, check the tool list in the init event.",
      "Grok imports MCP servers from Claude, Cursor, and Codex config, and `--tools` does not filter their tools. A Grok lane sets `GROK_CLAUDE_MCPS_ENABLED`, `GROK_CURSOR_MCPS_ENABLED`, and `GROK_CODEX_MCPS_ENABLED` to `false` so that none of the imported servers start, and passes `--deny 'MCPTool(*)'` so that it cannot call a tool from a server that a project's `.grok/config.toml` (if trusted) still starts. The init event's `mcp_servers` list shows what loaded.",
      "Grok also runs hooks it finds in Claude and Cursor config, so a lane would run the user's Claude Stop hooks at turn end. A Grok lane sets `GROK_CLAUDE_HOOKS_ENABLED`, `GROK_CURSOR_HOOKS_ENABLED` and `GROK_CODEX_HOOKS_ENABLED` to `false`. Grok 1.0.112 imports no Codex hooks; the switch keeps a later release from starting them.",
      "Without a private Grok home, hooks from Claude plugins that Claude's `enabledPlugins` turns on would still load in a lane, including any plugin Stop hook, because Grok 1.0.112 has no per-run switch for them and `GROK_CONFIG` does not apply `plugins.disabled`. Each Grok lane therefore sets `GROK_HOME` to its private `<receipt>.provider/` directory (0700) in both access modes, overriding an inherited `GROK_HOME`, so `~/.grok/config.toml` is neither read nor changed. Because the private home omits `trusted_folders.toml`, headless lanes intentionally start untrusted and do not auto-load project `AGENTS.md`, project skills, `.grok/config.toml`, or project permission rules unless explicitly trusted. Because Grok 1.0.112 ignores `DO_NOT_TRACK` and relocating `GROK_HOME` bypasses telemetry settings in `~/.grok/config.toml`, every Grok lane also sets `GROK_TELEMETRY_ENABLED`, `GROK_TELEMETRY_TRACE_UPLOAD`, and `GROK_TELEMETRY_MIXPANEL_ENABLED` to `false`, and writes `[features] telemetry = false`, `[telemetry] trace_upload = false`, `mixpanel_enabled = false`, plus `[plugins] disabled` into the sidecar `config.toml` before the preflight. The `disabled` list covers user Claude roots (`HOME`, falling back to `homedir()` when unset just as Grok 1.0.112 does, plus `CLAUDE_CONFIG_DIR` as defensive over-coverage even though Grok 1.0.112 does not read it), `installed_plugins.json`, `known_marketplaces.json` (canonicalized inside each marketplace root), `enabledPlugins` in settings files, `~/.claude/plugins/` (excluding `cache` and `marketplaces`), and project `.claude` settings, `.claude/plugins/`, and `.grok/plugins/` in every ancestor directory up to the filesystem root, following both `lane.cwd` as given and its canonical (`realpathSync`) path, because Grok 1.0.112 canonicalizes `--cwd` before its repo-root scan. When a project `.claude` is one of the user Claude roots, the project walk does not read its settings again, but still scans its `plugins/` (excluding `cache` and `marketplaces`) for the project manifests `.claude-plugin/plugin.json`, `.grok-plugin/plugin.json`, and `plugin.json`, and lists a plugin folder that has only `hooks/hooks.json` by its folder name. Missing, unresolvable or malformed entries are skipped. When `auth.json` exists in the resolved source home (from `GROK_AUTH_PATH`, `GROK_HOME`, or `HOME`/`homedir()` `.grok`), the runner passes `GROK_AUTH_PATH` pointing directly to that file instead of symlinking or copying into `<receipt>.provider/` so Grok's lock and token refresh keep targeting the stored login directly; `XAI_API_KEY` works without `auth.json`.",
    ],
  },
});
