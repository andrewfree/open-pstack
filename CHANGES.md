# CHANGES — applied substitutions

Open Pstack lands on green: Mergify merges a ready PR to main once verify and exact-head live-gate pass and no review thread is unresolved, and a workflow resolves Unfret's own threads. A PR that touches `.github/` or the Mergify config also waits for Unfret, and workflow changes require operator queueing.
This port applies the Cursor → Claude Code substitutions in skill bodies. Earlier drafts left them flagged; this revision resolves them. A later pass added a Codex build that shares the same skills; see [Codex port](#codex-port) below.

## Unreleased

- `poteto-mode` runner (Grok): walk both lexical and canonical (`realpathSync`) project ancestor chains during plugin discovery so symlinked lane directories catch physical-ancestor plugins, read user Claude roots and `installPath` manifests through their canonical paths, scan the `plugins/` folder of a project `.claude` that is also a user Claude root for project manifests (`.claude-plugin/plugin.json`, `.grok-plugin/plugin.json`, `plugin.json`) and for folders that have only `hooks/hooks.json`, while still excluding `cache` and `marketplaces`, and accept an optional `projectStopRoot` boundary so unit tests stay hermetic above temporary directories (`#26`, `#27`).

## 1.16.1-local.3 isolates Grok hooks, registers Gemini 4 Neon, and updates the verifier

- Antigravity no longer lists `gemini-3.8-flash`. The runner keeps the released pair registered and refuses it and its effort variants before launch with exit 64, no receipt, and a message pointing to `agy:gemini-4-neon`.

- Grok lanes also set `GROK_CLAUDE_HOOKS_ENABLED`, `GROK_CURSOR_HOOKS_ENABLED` and `GROK_CODEX_HOOKS_ENABLED` to `false` in both access modes, so a lane no longer runs the hooks Grok imports from Claude and Cursor settings, such as the user's Claude Stop hooks at turn end. Grok 1.0.112 imports no Codex hooks; the switch keeps a later release from starting them. At that commit, hooks from Claude plugins enabled by Claude's `enabledPlugins` still loaded because Grok 1.0.112 had no per-run switch for them; the private `GROK_HOME` entry below now disables them in a lane.

- Grok lanes run each run in a private `GROK_HOME`, the run-owned `<receipt>.provider/`, so the Claude-enabled and project plugins Grok 1.0.112 imports, with their hooks, stay out of a lane and the operator's `~/.grok/config.toml` and `trusted_folders.toml` are neither read nor changed (headless lanes therefore intentionally run untrusted and skip auto-loading project `AGENTS.md`, project skills, and `.grok/config.toml`). Because Grok 1.0.112 ignores `DO_NOT_TRACK` and relocating `GROK_HOME` bypasses telemetry opt-outs in `~/.grok/config.toml`, each lane sets `GROK_TELEMETRY_ENABLED`, `GROK_TELEMETRY_TRACE_UPLOAD`, and `GROK_TELEMETRY_MIXPANEL_ENABLED` to `false` and writes `[features] telemetry = false`, `[telemetry] trace_upload = false`, and `mixpanel_enabled = false` before `[plugins] disabled` in the generated `config.toml`, listing every plugin discovered from Claude's `installed_plugins.json`, `known_marketplaces.json` (canonicalized inside the marketplace root), `settings.json`, `settings.local.json` and `plugins/*` folders under `HOME` (falling back to `homedir()` when unset, plus `CLAUDE_CONFIG_DIR` defensively), and from `.claude` settings and `.claude/plugins` / `.grok/plugins` folders walking ancestors from `lane.cwd` up to the filesystem root (relative paths resolve against `lane.cwd`). The runner passes `GROK_AUTH_PATH` pointing directly to the source home's `auth.json` when present (no sidecar symlink or credential copy), so `grok models` and token refresh keep targeting the stored login while `XAI_API_KEY` needs none. Closes #18.

- The runner registers Gemini 4 Neon on the Antigravity CLI (`agy:gemini-4-neon` at `low`, `medium`, `high` or `xhigh`, default `high`). It refuses every Cursor model whose ID starts with `gemini-` before launch, with a usage error (exit 64), no receipt, and a message pointing to `agy:gemini-4-neon`: Gemini runs on the operator's Google plan through Antigravity, never through Cursor's metered pool. `cursor:gemini-3.7-flash` stays a registered, released pair, so a sheet naming it gets that refusal rather than an unknown-model error. The catalog lists refused routes and marks a refused family `refused`.

- Parent dispatch honors an existing T3 Kimi CLIProxy route only when the operator or applicable standing instructions explicitly select it. The guide keeps Kimi CLI as the default, requires live instance/model/effort discovery and retained completion records, and refuses unavailable or ambiguous targets without silent substitution. The conditional route is read-only; the runner, registry, generated catalog and Claude route guards are unchanged.

- `AGENTS.md`'s merge policy and `.agents/run-these.md` say that Mergify and Unfret do not run on this fork, so an operator merges by hand once `local-ci` and `live-gate` pass on the head and no review thread is unresolved. Upstream's merge paragraph is kept as written for upstream. Agents had waited for a Mergify merge that never comes.
- The Codex Claude-route refusal fixture runs a shell check that succeeds only when the installed runner exits 78. This lets the existing successful-command parser observe the expected refusal without accepting arbitrary failed commands. Regression tests use real shell results through that parser and reject unexpected runner exit codes; receipt and guard assertions are unchanged.

- The T3 dispatch guide gives an explicit lane-record JSON shape and places the concrete target ID under `model`. The verifier still rejects renamed or mismatched fields and now names those fields in its private failure reason without printing their values.

- The Codex app-route fixture reads installed references separately in byte ranges of at most 8192 bytes per shell command. This works around T3 truncating the native completion record when the dispatch guide and generated catalog are printed together; truncated command evidence still fails verification.

- The verifier skips non-directory entries such as Finder metadata when enumerating Claude project memory, while continuing to track linked project directories. Its run-owned Codex config disables Apps and the Data Analytics plugin's MCP server, preserving the existing T3-only MCP inventory rule. Claude fixture plugin caches and marketplace metadata use a run-owned directory with the normal app login. The native Codex parser binds async child-completion notifications to the recorded delegate and terminal status, and requires the same message sequence in the rollout. Daily-state comparisons and MCP assertions remain unchanged.

- The T3 Claude dispatch guide reads requested effort from the live catalog's `values`, acknowledges T3's worktree isolation while keeping writer lanes unqualified, and reads task status only after a completion notification. Read-only lanes retain async dispatch and plan mode.

## 1.16.1-local.2 routes Codex-parent Claude lanes through T3

Re-ports the open work of andrewfree/open-pstack PR #1 (`fix/t3-claude-dispatch`) onto the registry runner. PR #1's Kimi fixes already landed in 1.16.1-local.1.

- Codex-parent Claude lanes use T3's Claude Agent through `delegate_task`, resolved by the parent from its live provider catalog (`provider-dispatch.md#the-t3-claude-agent-route`). The parent picks an eligible `claudeAgent` instance, resolves a rolling alias such as `opus` or `fable` to the newest concrete `claude-<family>-<revision>` ID that the instance lists, and passes the requested effort exactly. T3 rejects the bare aliases that the dispatch guide recommends for native Claude (CodeOne papercut #3475), so the alias never reaches `target.model`. Missing T3 capabilities, an unavailable or ambiguous instance, an unlisted model, an unsupported effort, and every `isolated-write` lane are named dropouts. Claude-parent `Agent` lanes and every other route are unchanged.
- The runner refuses a Codex-parent Claude lane with a new `route-refused` receipt status and wrapper exit 78, after the exclusive output, receipt and stream reservations and before executable lookup, authentication or model invocation. Validation and path collisions still fail first without overwriting anything. A new local `registry/app-routes.ts` names the app route; `render.ts` prints it in the catalog's Codex-parent cell, and `runLane` refuses it. Generic lifecycle tests that used the Claude fake now use the Grok fake, the shared git refusal test uses a Grok lane with a shared git requirement, and `app-route.test.ts` covers the refusal.
- Routed skills (arena, how, interrogate, swarm, poteto-mode, the multi-phase plan) and `codex-tools.md` name the T3 route and its completion rule, and setup probes Codex-parent Claude families through one `delegate_task` call, never the Claude CLI, and lists the Claude writer roles that drop out before it writes.
- The repository verifier reads the catalog's T3 cell as a third route, `t3`, which the catalog case now asks a parent to report. The Codex runner case takes its default route from the `feature, refactoring` role, because `judgment and prose` now routes through T3 from Codex. The Codex `linked-worktree-writer` case is replaced by `claude-route-refusal`, which runs the installed launcher for a Codex-parent Claude lane behind a recording `claude` guard and requires a `route-refused` receipt with no command, preflight or output. The Claude writer's shared `.git` denial keeps its unit tests but has no live consumer.
- The repository verifier keeps telemetry off, as PR #1 did: before any Codex command it writes `[analytics] enabled = false` to the run-owned Codex home's `config.toml`, which does not inherit the operator's daily `[analytics]` setting, and every candidate process gets `DO_NOT_TRACK=1`.
- `verify.sh run` requires `--repo OWNER/REPO`, from PR #1's `968f09d`. The verifier hard-coded `ericlitman/open-pstack`, so a fork PR number resolved, cloned and published against the upstream PR of that number. The value binds GitHub API reads, both candidate clones, the receipt, the evidence comment and the status, and the PR head repository must match it on every recheck. Matching ignores case, as GitHub's owner and repository names do, from PR #1's `9ae17f6`: the receipt and API paths use the lowercase name, and the evidence comment keeps GitHub's own URL.
- `.mergify.yml` requires the `local-ci` status in place of `verify`, from PR #1's `8de9404`. GitHub Actions does not run on this fork, so `verify` never reports; local-ci runs that workflow and posts `local-ci`. Mergify is not active on the fork today, and the configuration stays correct if it is turned on.
- Every route's completion now requires the parent to check the answer against the source before synthesis, from PR #1's `a9de225`. Its Haiku and Luna families are not ported: 1.16.0 registers `claude-haiku-5-5` and `gpt-6-luna`, and deliberately registers no `haiku` alias.
- The repository verifier runs Claude cases through PR #1's T3 app transport (`a7035f1`, `4e1380e`, `2b65516`) instead of headless `claude -p`. Each Claude case is a T3 `claudeAgent` child on a permanent verification instance whose launcher binary the verifier arms per case with the exact candidate plugin (`--setting-sources '' --plugin-dir <installed candidate> --strict-mcp-config`), the run-owned environment and telemetry opt-outs, then restores to pass-through. The coordinating T3 agent answers each `t3-app/pending.json` request with `delegate_task`, `task_status` and `t3_thread_read`. The verifier binds the reply and T3's own provider log to that fresh child, and accepts a skill load only when the injected body matches the candidate `SKILL.md`. Runs never edit T3 settings. They prove the daily Claude, Codex and T3 settings and memory unchanged, and keep a run-owned Codex home while T3's app-server from the run still uses it. `verify.sh run` and the parent doctor take `--t3-app CONFIG`; without it, a Claude feature or the Codex runner feature stops before any command, install or GitHub write. The Codex runner feature adds `app-route-1`, a T3 Codex parent that dispatches the T3 Claude Agent route itself and must resolve the alias to a concrete revision. The doctor probes the T3 Claude provider's binary. App cases report `terminal-success`, not `exit-0`. `tests/skill-collision-repro.sh` no longer has a headless Claude behavioral mode and refuses a nonstatic run (`968f09d`).
- The transport was rechecked against T3 Code 0.1.6-nightly.20261031, Claude Code 2.1.310 and Codex 0.166.0. `orchestrator_capabilities` lists efforts as an `effort` option's `values`. `t3_thread_read` can shorten item text, and a truncated case prompt fails with how to re-read it. T3 replaces a native record above about 64 KB with a `truncated` stub, which fails a Claude case after the raw log is kept. Delegated-task thread ids are percent-encoded in the provider session prefix. Claude still accepts the hidden `--project-config-root` flag. Codex still labels injected skills `skills.selected_skill_instructions`.
- Not ported from PR #1: its Kimi live cases (`040cf7b`, `bd70a0d`), which target kimi-code 2.1.1's stream format and the pre-1.16 agent-file path; the installed Kimi is 2.3.1. Also not ported: the runner deadline-test rework (`2e4154e`), which the 1.16.0 tests do not need.

## 1.16.1-local.1 merges upstream Open Pstack 1.16.0 into the local build

- Merges ericlitman/open-pstack main `b4c5e3d` (Open Pstack 1.16.0, Cursor pstack 0.15.29) into the local 1.5.1-local.10 build. Upstream's 0.15.29 sync supersedes the local Cursor pstack 0.15.9 import.
- `correct` keeps upstream's `disable-model-invocation: true` (typed only). The autopilot-full trunk-move rule and the built-in PR tool paragraph stay dropped, per upstream's exclusions.
- Kept local: the seven-day `/loop` re-arm rule in autopilot-full and the multi-phase plan, `benchmark-checklist` in the routed-skill invariant, and an ignore rule that also matches a symlinked `scripts/node_modules`.
- The local Cursor lane is retired in favor of upstream's read-only Cursor CLI provider. Upstream refuses Cursor writer lanes because no Cursor mode bounds writes to the lane directory.
- Failure and `malformed-output` receipts keep the start and the end of the captured output within the 4000-character evidence limit, joined by a `[truncated N characters]` marker that counts against the limit, so a long Grok init line no longer pushes the terminal event out of `error.evidence`. Preflight evidence, shared git directory refusals and post-reservation launcher failures use the same bound, and a retried Grok preflight keeps both ends of each attempt within its half of the limit.
- Grok lanes set `GROK_CLAUDE_MCPS_ENABLED`, `GROK_CURSOR_MCPS_ENABLED` and `GROK_CODEX_MCPS_ENABLED` to `false` and pass `--deny 'MCPTool(*)'` in both access modes, so a lane starts none of the MCP servers Grok imports from Claude, Cursor or Codex config and cannot call a tool from a server that Grok's own config still starts. The Grok catalog notes now say why `--tools` names the shell `run_terminal_cmd`.
- Every Codex lane, read-only or writer, passes `--disable apps`, caps `features.multi_agent_v2` at one thread so v2 models cannot spawn subagents, and switches off each MCP server named in the user's `config.toml` (an empty `CODEX_HOME` counts as unset) or in a `.codex/config.toml` from the lane directory up to `/` and a linked worktree's main checkout, the project ones with a dead transport. A server name that `--config` cannot address stops the lane before launch with a `child-failed` receipt whose error message names the server, its config file and the reason. After the model run the runner removes an exact trusted project table that the lane added to the user's `config.toml`, through a new optional `launch.guardHostState` adapter hook. The runner, not the adapter, finds the main checkout with `git rev-parse --git-common-dir` under the lane deadline and cancellation, and passes it to `launch.argv` and `launch.guardHostState` as the new `LaunchFacts.gitProjectRoot` when the adapter opts in through the optional `launch.needsGitProjectRoot`; a test keeps every process spawn out of `providers/`.
- The local Kimi Code CLI lane returns as a `kimi` registry adapter with an optional `kimi-k3` family (`kimi-code/k3`, efforts `low`, `high` and `max`). It still runs under `sandbox-exec` (writes only to the Kimi home, the temporary directories and, for a writer, its directory), refuses a host without `sandbox-exec` as `unavailable-cli`, sends the prompt as `--prompt=<contents>` with `--prompt=<contents of PATH>` in receipts, and names nested Seatbelt (exit 71) in a `child-failed` receipt. Three optional contract fields carry it: `effortEnv` for an effort set in an environment variable, `launch.promptArgv` for a prompt passed as an argument, and `launch.wrapper` for a confining command around the model call only. Differences from the local lane: the agent file is the run-owned `<receipt>.provider/agent.md`, effort `default` omits `KIMI_MODEL_THINKING_EFFORT` and checks only that the alias exists, the environment is an allowlist (the base names plus `KIMI_CODE_HOME`), and a refused effort, a missing alias or exit-0 output that is not a JSON listing records the raw `kimi provider list --json` output as preflight evidence. A refused effort and a missing alias are `unavailable-model`/69, as in the local lane, unless the first stderr `error: ` line classifies the failure, as PR #1 did. Exit-0 output that is not a JSON listing is also `unavailable-model`/69 unless stderr carries a recognized Kimi authentication diagnostic, which makes it `unauthenticated`/77, and a non-zero exit is `child-failed`/70 unless stderr carries a recognized authentication or model diagnostic; the next bullet defines both. The repository verifier's catalog case puts the writer role `perf-issue` on `kimi:kimi-code/k3@max` and expects an external route from both parents, and its runner recipe accepts `--runner-route kimi:kimi-code/k3@max`.
- Ports two Kimi fixes from andrewfree/open-pstack PR #1 (commit `3f10f78`, with the `9ae17f6` refinements) onto the registry adapter. Kimi agent files allowlist `ReadMediaFile`, Kimi's read-only media reader, so Kimi lanes can read screenshots (CodeOne #2474). Kimi failures are classified from the first `error: ` line of stderr only, after terminal escape sequences are removed, never from stdout, which carries reviewed source, tool results and assistant text (CodeOne #2794). `provider.auth_error` and the `auth.login_required`, `auth.provisioning_required`, `auth.token_missing` and `auth.token_unauthorized` codes, or their titles, are `unauthenticated`/77, except a `provider.auth_error` whose detail starts with `403`, such as Kimi 2.1.1's 5-hour usage limit, which stays `child-failed`/70. `model.not_found`, `model.not_configured`, `model.config_invalid` and `auth.model_not_resolved`, or their titles, are `unavailable-model`/69, and anything else is `child-failed`/70. The preflight and a failed model call read stderr the same way; before this, a failed Kimi model call was classified by model keywords over both streams and could never be `unauthenticated`. A new optional `failureStatus` contract hook carries the model-call mapping, and other providers keep the shared keyword classifier.

## 1.16.0 syncs to Cursor pstack 0.15.29

Open Pstack 1.16.0 tracks Cursor pstack 0.15.29 at `88d47514b82e7c44f00f2b2a72ff6dd12158038c`. Sixteen upstream commits since 0.15.25 touch pstack. Nine change skill content, and all nine are applied with the port adaptations below. `a968159` names two skills after their folders: the port's `poteto-mode` already complies, and `make-bot-ui` stays out. Three add upstream's own Claude Code install and a docs check, which stay out apart from their README text. Three bump only the Cursor manifests and guide, which stay out. The release also fixes #46 and #235, and ships Claude Haiku 5.5 lanes (#223), foreground waits on Claude Code (#232, #233) and the comment sweep (#218), all merged after 1.15.0. Default roles and panels are unchanged.

**Claude Haiku 5.5 lanes.** The model catalog registers `claude:claude-haiku-5-5` as an exact pin, with five native agents, `pstack-haiku-5-5-low` to `pstack-haiku-5-5-max`, and efforts `low` to `max`. On a Claude Code parent an unregistered Claude model is a dropout, so this is the first way to run Haiku lanes there. The pin is optional; no role default changes. The catalog registers no `haiku` alias, because Claude Code resolves that alias to Haiku 4.5, which has no effort setting, on Bedrock, Vertex and Foundry (#223, by @jwerby).

**Claude Code subagents wait in the foreground.** The generated `pstack-<family>-<effort>` agents no longer set `background: true`, which Claude Code honored over a caller's `run_in_background: false` (#233). `references/codex-tools.md` has a Waits on Claude Code section: the main session runs long commands and fan-outs in the background, and a subagent dispatches the lanes it needs in the foreground, runs `watch-pr` in the foreground with `--timeout 240` instead of `/loop`, and waits on a background task in one bounded foreground call (#232). Provider dispatch, poteto-mode, babysit step 6 and `docs/reference.md` point to that section.

**`/recall` in worktree sessions (#235).** `recall`, `automate-me` and the session-pickup playbook now encode each `/` and each `.` of the workspace path as `-`, as Claude Code does. Before this, every session under `.claude/worktrees/` looked for a transcript folder that does not exist.

**New skills.** `/create-formal-verification-skill` generates a project-local skill that formally verifies the code where a bug costs the most and tests reach the least, with TLA+ as the default tool and a fallback when no verifier fits. `/maintain-formal-verification-skill` finds the commits that touched verified code, brings the model and properties back in line, reruns them, and says whether each failure is drift or a bug. It runs only when typed.

**Setup offers.** After its smoke test, setup offers once each to generate a verification skill and a formal verification skill, unless the project already has one.

**Quiet setup reruns (#46).** On a rerun whose sheet loads with one valid setting line, with no change named and no inconsistency or kept-predecessor choice, setup no longer asks to keep the roles, asks no effort per family, and writes without a confirmation when every probe passes. It prints the kept roles, efforts and table, and mentions each verification offer in one line. Validation, permission checks, snapshots, readback and the smoke test still run, and a failed probe still stops without writing. A first run, an invalid sheet, a kept-predecessor proposal or a named change still asks.

**Changed behavior.** `/sharpen` now returns a rewritten prompt and does not do the task: it says what a top professional would add, their raw material, methods and an outside check, then rewrites the prompt to ask for that. `/ketchup` lists every item waiting on the user, so each call is decidable from the reply, and never cuts items to stay under a word count. `typescript-best-practices` makes a brand with a type guard instead of `as`. `poteto-help` routes to the two formal verification skills and adds recipes for them and `/ketchup`.

**Comments sweep (#218).** Code this repository owns drops comments outside the keep-list in `AGENTS.md`, across the runner, the Codex transcript resolver, the startup hook, the verifier, tests and repository config. A test keeps every model pair released by 1.15.0 in place.

**Port adaptations.** `create-formal-verification-skill` drops `disable-model-invocation: true`, because setup's offer invokes it. The port's setup never had upstream's step 7 verification offer, so this sync restores it as step 10 and adds the formal offer as step 11, after the port's step 9. `poteto-help` keeps the port's install lines and harness paragraph. The verifier registers both new skills.

**Not applied.** See `UPSTREAM.md`: upstream's generated Claude Code tree, its adapter, generator, plugin validator and root marketplace entry, the docs-vs-tree check, the two `poteto-help` harness paragraphs, `make-bot-ui`, and the 0.15.26 to 0.15.29 manifests and guide. Cursor's pstack now installs in Claude Code as `pstack@cursor-plugins`, with Claude models only and no Codex. Install one of the two, because both use the `pstack:` prefix. `README-UPSTREAM.md` is the verbatim upstream README.

## 1.15.0 runs Devin, agy and dsh lanes in any repository

Open Pstack 1.15.0 keeps the Cursor pstack 0.15.25 sync. It ships PR #215, merged after 1.14.0. Default roles and panels are unchanged.

**No repository refusals.** A read-only lane means the read-only settings pstack passes to each CLI; the operator's host, account, repository and organization configuration applies as they set it up, and the runner adds no refusal, guard or account check because of it (#203). The runner no longer refuses a Devin lane in a repository holding `.devin/`, an agy lane in one holding `.agents/`, `.agent/`, `_agents/` or `_agent/`, or a dsh lane whose working directory holds `.env`, and the home-directory rule that came with those checks is gone. Every provider now runs in any directory (#204).

**What still loads.** The catalog notes say what each CLI loads from the working directory and its parents up to the git root, or up to `/` outside a repository: Devin's `.devin/` hooks, permissions and MCP servers; agy's hooks, MCP servers, rules and skills in its four directories, with no trust check; dsh's working-directory `.env`, whose values other than dsh's own bootstrap names reach its bash tool. Outside a repository under the home directory, Devin and agy also load the home directory's own `~/.devin/` and `~/.agents/`. dsh still refuses any version except the measured `0.2.0-rc.2`, because dsh ignores a patch row it does not have.

## 1.14.0 adds a read-only Cursor CLI provider

Open Pstack 1.14.0 keeps the Cursor pstack 0.15.25 sync. It ships PR #211, merged after 1.13.0. Default roles and panels are unchanged. No role uses the new provider by default, and setup refuses it for every role that writes files.

**Read-only Cursor CLI provider.** The runner dispatches `cursor:composer-2.5` at the `default` effort and `cursor:gemini-3.7-flash` at `low`, `medium` or `high` through the signed-in `cursor-agent` CLI from either parent; `high` is Gemini's default, and the effort selects the CLI model ID, such as `gemini-3.7-flash-high`. Gemini 3.7 Flash is the model #37 asked for, which Antigravity did not serve for the measured account. Each lane runs `cursor-agent -p --mode ask --sandbox enabled --trust` with a run-owned `CURSOR_CONFIG_DIR` whose config denies writes, shell commands and every MCP call, and approves no web tool. The login check is `cursor-agent models`, never `cursor-agent status`, and empty output is inconclusive, never unauthenticated (#94). Cursor reports only a display label for the model, so receipts record `pinned-argv` evidence. Sign in with `env -u CURSOR_API_KEY cursor-agent login`: a login made while `CURSOR_API_KEY` was set could not make model calls on the measured Mac (#71).

**Read-only means pstack's own settings.** The runner refuses no repository and adds no pre-launch check because of the operator's own Cursor configuration (#203). Every turn starts Cursor's language-server worker, which runs `npx -y typescript-language-server --stdio` in the workspace and uses a repository's own copy when it has one; the worker stays running for a few idle minutes after the turn. Enterprise, team, user and repository hooks run unsandboxed in every lane, and a repository's `.cursor/cli.json` replaces the run-owned deny list. A lane can start a Task subagent, which ran on the lane's own model under the same limits; Cursor's CLI has no setting that removes Task (#212). The catalog's Cursor notes say what each was measured to do.

## 1.13.0 adds a read-only Amp provider

Open Pstack 1.13.0 keeps the Cursor pstack 0.15.25 sync. It ships PR #208, merged after 1.12.0. Default roles and panels are unchanged. No role uses the new provider by default, and setup refuses it for every role that writes files.

**Read-only Amp provider.** The runner dispatches `amp:deepseek-v4.1-flash`, Amp's official DeepSeek V4.1 Flash mode, at the `default` effort through the signed-in Amp CLI from either parent. Each lane passes Amp a run-owned settings file that enables only the `Read` tool and rejects every other tool, and turns off MCP servers, Claude Code and `~/.agents` skills, updates and notifications. The lane ignores `AGENTS.md` guidance files, runs as a private ampcode.com thread labelled `pstack-runner`, and spends Amp credits. `amp usage` is the login check. Failures and cancellations can exit 0, so the stream's `result` event decides the outcome. Amp's stream never names the served model, so receipts record `pinned-argv` evidence (#158).

**Read-only means pstack's own settings.** The runner refuses no repository and adds no pre-launch check because of the operator's own Amp configuration (#203). Amp's own `official-modes` plugin, system plugins, personal and workspace plugins, machine and workspace managed settings, and a repository's `.amp/` settings and plugins still load in every lane, and they can enable tools, change modes or run code. The catalog's Amp notes say what each was measured to do.

## 1.12.0 adds a read-only OpenCode provider

Open Pstack 1.12.0 keeps the Cursor pstack 0.15.25 sync. It ships PR #202, merged after 1.11.0. Default roles and panels are unchanged. No role uses the new provider by default, and setup refuses it for every role that writes files.

**Read-only OpenCode provider.** The runner dispatches `opencode:opencode/deepseek-v4.1-flash-free`, OpenCode Zen's free DeepSeek V4.1 Flash, which needs no key, at `low`, `high` or `max` through the OpenCode CLI from either parent. `max` is the default. Other OpenCode models run unchanged as unregistered pairs and authenticate through OpenCode's stored logins. Each lane runs OpenCode's `build` agent with a run-owned config whose permissions allow only `read`, `glob`, `grep`, `list` and `todowrite`, with `--pure`, a fixed session title, and OpenCode's switches that turn off project config, Claude Code files and external skills. A turn that ends on a rejected tool call is `child-failed`. Neither the event stream nor any other OpenCode output names the served model, so receipts record `pinned-argv` evidence (#68).

**Read-only means pstack's own settings.** The runner refuses no repository and adds no pre-launch check because of the operator's own OpenCode configuration (#203). A managed config, the macOS managed-preferences profile, remote config from a stored well-known login or console organization, and a repository's `.opencode/plugins/` still load in every lane, and they can add MCP servers, language servers, plugins, provider routing or agent changes. The catalog's OpenCode notes say what each was measured to do with OpenCode 1.19.1.

## 1.11.0 adds read-only DeepSeek Harness and Antigravity providers

Open Pstack 1.11.0 keeps the Cursor pstack 0.15.25 sync. It ships PR #196, merged after 1.10.0. Default roles and panels are unchanged. No role uses the new providers by default, and setup refuses both for every role that writes files.

**Read-only DeepSeek Harness provider.** The runner dispatches `dsh:deepseek-flash` and `dsh:deepseek-v4-pro`, each at `low`, `high` or `max`, through the signed-in DeepSeek Harness CLI from either parent. `max` is the default. Each lane runs dsh with its own `DSH_HOME`, the lane's private 0700 provider directory, so the operator's dsh profile does not load. A run-owned `--patch` file pins the model, the effort, a read-only sandbox rooted at the lane's working directory and approval `ask`. It reads the stored login in place and turns off host and project rule files, skills, the web, subagent and workflow tools, the plugin inventory, the session-title call and the session-log upload. In read-only mode dsh's bash tool keeps network access, and its `read` tool is not confined to the working directory; the catalog says so. The runner checks `dsh --version` before launch and refuses any version except the measured `0.2.0-rc.2` as `unavailable-cli`, because dsh ignores a patch row it does not have. It refuses a lane whose working directory holds a `.env` file, because dsh loads that file into its bash tool at boot. The preflight proves only that a key is stored or exported, not that the key works. A key kept only in the operator's dsh `.env` does not authenticate a lane: store it with dsh or export `DEEPSEEK_API_KEY` (#159).

**Read-only Antigravity provider.** The runner dispatches `agy:gemini-3.8-flash` at `low`, `medium` or `high` through the signed-in Antigravity CLI from either parent. `high` is the default, and the effort selects the model ID, such as `gemini-3.8-flash-high`. The prompt goes to agy as one JSON line on stdin. Each lane runs a run-owned agent that allows only `view_file`, so the lane has no web search, URL reads, subagents, scheduling, messaging or browser. A turn that ends on a denied tool is `child-failed`, even after a reply preamble. The runner refuses a lane whose working directory, or any parent up to the git root, holds `.agents/`, `.agent/`, `_agents/` or `_agent/`, because agy runs the hooks and MCP servers there with no trust check. The operator's own `~/.gemini/GEMINI.md`, host skills and agy plugin hooks still load in every lane, and no flag turns them off. Plugin hooks the operator installs are trusted operator configuration (#197). Issue #37 asked for Gemini 3.7 Flash, which Antigravity did not list for the measured account. The runner registers Gemini 3.8 Flash and never maps a 3.7 request to it (#37).

**Model proof.** Neither CLI reports the model it served, so both receipts record `pinned-argv` evidence. `provider-dispatch.md` now accepts pinned-argv evidence for any provider whose catalog Model proof cell says so, not only for Codex.

**Home-directory rule.** The runner refuses a DeepSeek Harness, Antigravity or Devin lane whose project-config walk would reach the home directory. That covers a working directory under the home outside any git repository, a repository rooted at the home, and the home itself. Inside a repository below the home, the walk stops at the repository root. Claude, Codex and Grok lanes are unchanged.

## 1.10.0 syncs to Cursor pstack 0.15.25

Open Pstack 1.10.0 tracks Cursor pstack 0.15.25 at `99743e9c151c8537cbbf1f98bb38f34ef3368453`. Seventeen upstream commits since 0.15.20 touch pstack. Thirteen change content, and all thirteen are applied with the port adaptations below. The other four bump only the Cursor manifests, which stay out.

**New skills.** `/in-your-own-words` restates the user's goal and the problem before work starts. `/sharpen` approaches a task the way a top expert would, aimed at what the user is really after, without overspecifying it. Both run only when typed. soulmachine ported them in PR #188, and this release carries that work (#187).

**Effort per spawn.** Before each subagent starts, poteto-mode and the skills it routes to start from the role's configured effort and move it for the job: one step up, never past `max`, for the hardest work, one step down for judgment, and two or more steps down for routine work. Verification lanes keep the `swarm workers` descriptor. The provider and model stay as configured, so a panel keeps its three providers. An effort the model's catalog row does not list moves to the nearest one it lists, and a configured `ultra` stays `ultra`. If a route rejects the adjusted effort, the lane runs on the configured descriptor and says so. Any other failure is a dropout, as before.

**Changed behavior.** Autopilot-full, Autopilot-stack and the multi-phase plan run one full swarm at the code-ready head, and a rebase, a conflict fix or a minor fix gets one verifier at the new head. A defect that trunk shows without the PR does not gate the PR. Loosening a gate needs a verifier's proof and the root's countersign, and a disabled or soft-failed check always comes out. Autopilot owners run off trunk and never hold a private stack, and they stop and report a push they did not make. Autopilot-stack owners branch from the branch of the item they depend on. An audit tick or a reply that changed something catches the operator up through `/ketchup`. Orchestrate's `orch frontier set` reads the pull request base chain through `gh`, or through Origin with `--forge origin`, instead of Graphite. `watch-pr` treats a Code Review Gate that waits on an owner approval as the gate, not a failed check. `worktree-audit.sh` reads Origin pull requests when Origin can read the repository, and a draft pull request holds its worktree. `/ketchup` keeps its reply under 150 words in `/bro`'s voice, shows screenshots, videos and diagrams where a picture explains better, and lists action items as plain bullets. `principle-fix-root-causes` proposes a cheap always-on signal after a deep debugging dig. poteto-mode tells delegates where bundled skills live and passes its own path to each `poteto-agent`.

**Restated principles.** `principle-test-behavior-not-implementation`, `principle-fix-root-causes`, `principle-attack-the-premise` and `principle-make-operations-idempotent` now state the reasoning instead of naming matchers, guards, a census or locks. `correct` step 3 asks whether a test fails when the behavior breaks and passes when only the internals change. These rewrites keep absence assertions that a contract promises, relational invariants and compile-time checks, so the port's 0.15.0 local corrections and the `00b14f1` and `9511e60` exclusions retire.

**Shorter prompts.** Upstream cuts sections from Interrogate's lead-judgment reference, Swarm, and the type-system and migrate-callers principles.

**Port adaptations.** The effort rule drops upstream's fast and standard speed sentences, because the port's descriptors carry no speed selector, and reads its starting effort from the model sheet or role default instead of the excluded setup budget. Arena, Interrogate and the other routed skills keep their dispatch contracts and dropout rule, without upstream's `cursor-grok-*` and `composer-*` fallback. Shipping keeps its nine landing steps and takes upstream's new rules and reasons. Autopilot-full takes upstream's seven steps, with the guarded rebase and push in step 2. Autopilot-stack takes upstream's four steps, with the fork and topology rules in step 2. The landing invariants follow the moved text. `poteto-agent` keeps the `pstack:poteto-mode` preload and takes the parent's path instead of searching `~/.cursor/plugins/`. `/ketchup` draws charts with the harness's own renderer instead of Cursor's `/visualize`. `docs/reference.md` and `codex-tools.md` no longer list Graphite as a requirement.

**Not applied.** See `UPSTREAM.md`: Autopilot-full step 5's trunk-move rule as `ce649c0` revised it, the stuck-after runtime and first-tick stuck test, the `composer-*` fallback, the Cursor plugin search in `poteto-agent`, and the Cursor manifests and `docs/guide/`. `README-UPSTREAM.md` is the verbatim upstream README.
## 1.9.0 adds Luna, Sonnet, an exact Opus 5.5 pin, a read-only Devin provider and full-access Codex writers

Open Pstack 1.9.0 keeps the Cursor pstack 0.15.20 sync. It ships registry units U4 to U7, merged after 1.8.0. Default roles and panels are unchanged.

**New model families.** `codex:gpt-6-luna`, `claude:sonnet` and `claude:claude-opus-5-5` are registry entries. Luna takes `low` to `max` and defaults to `max`. Sonnet is Claude's rolling Sonnet alias. `claude-opus-5-5` is an exact pin that keeps Opus 5.5 when the `opus` alias moves. The model catalog lists all three, and Claude Code gets native `pstack-sonnet-<effort>` and `pstack-opus-5-5-<effort>` agents. Luna and Sonnet reject `ultra`, which stays on Sol only. Setup probes a new family only when one of your roles uses it. `gpt-5.6-luna` and `gpt-5.6-terra` get no entries, because Codex describes both as older and no released sheet used them (#54).

**Model matching order.** Setup and dispatch now match a descriptor against an exact catalog row first, then a kept predecessor, then a rolling alias's revision. Before this release they normalized every versioned Fable and Opus descriptor to its alias first, which would have turned the pin into `opus`. An older versioned Opus, such as `claude:claude-opus-5`, still normalizes to `opus`, and a versioned Sonnet, such as `claude:claude-sonnet-5-5`, normalizes to `sonnet`. A setup rerun writes those migrations to the sheet and keeps Luna and the pin. The runner rejects an external Claude lane whose provider report names another model: the pin accepts only `claude-opus-5-5`, and Sonnet only a Sonnet revision (#54).

**Read-only Devin provider.** The runner dispatches `devin:swe-2@<medium|high|max>` and `devin:swe-1.6@default` through the signed-in Devin CLI from either parent. The effort selects the Devin model ID, such as `swe-2-medium`. The reply and the model proof come from Devin's `--export` file, not stdout. Devin lanes are read-only: a lane runs `--permission-mode auto` without `--sandbox`, because Devin's `--sandbox` lets shell commands write in the working directory. The runner refuses an `isolated-write` Devin lane before launch. Setup refuses Devin for every role that writes files: `feature, refactoring`, `bug-fix`, `perf-issue`, `hillclimb`, `hardest tasks`, `arena runners`, `architect runners` and `swarm workers`. Each lane gets a run-owned `--config` file in a private 0700 directory. That file turns off subagents, host rule files such as `CLAUDE.md` and MCP tools, and denies web search and the fetch tools. The runner refuses a Devin lane whose working directory, or any parent up to the git root, holds `.devin/`, because Devin would load that repository's hooks, permissions and MCP servers. Devin gets the shared environment allowlist, without `DEVIN_PERMISSION_MODE`, `DEVIN_SANDBOX`, `DEVIN_MODEL` or `DEVIN_REFUSAL_FALLBACK`. No role uses Devin by default. Network isolation for a Devin lane is not established, and the catalog says so (#69).

**Full access for Codex writer lanes.** The model sheet line `codex writer sandbox: full-access` runs Codex `isolated-write` lanes that the external runner launches with `--sandbox danger-full-access`. Such a writer can launch a browser and write dot-folders such as `.agents/`. Full access removes every Codex sandbox limit, including confinement to the worktree. Without the line, or with `codex writer sandbox: bounded`, writers keep `workspace-write`. Setup asks once, says what full access removes, writes `bounded` on a decline and keeps the line on reruns. The receipt records `writerSandbox` as `bounded` or `full-access`, and as null for a read-only lane. The runner refuses `--writer-sandbox full-access` on a read-only lane and on Claude, Grok and Devin. Native writers are unchanged: a Claude `Agent` writer stays native, and a Codex parent's `spawn_agent` writer keeps the parent's sandbox. Nothing turns full access on after a sandbox failure (#80).

**Repository checks.** A root `package.json` runs CI's checks as `bun run test`, `bun run typecheck` and `bun run static`, so CI and reviewers run one definition. The plugin is unchanged (#185).

## 1.8.0 adds a generated model catalog and fixes the Windows SessionStart hook

Open Pstack 1.8.0 keeps the Cursor pstack 0.15.20 sync. It ships registry units U2 and U3 and the Windows hook fix, merged after 1.7.0, and adds the note for registry unit U1, which shipped in 1.7.0.

**Model catalog.** Model facts live in the runner registry, `skills/poteto-mode/scripts/runner/registry/`. Its `render.ts` generates `references/model-catalog.md` and the Claude-native `pstack-<family>-<effort>` agents. The catalog holds the model matrix, kept predecessors and rolling aliases, each provider's route from each parent, provider notes and the role defaults. `provider-dispatch.md` keeps the hand-written dispatch rules and links to the catalog. A hand edit of a generated file fails the tests and prints the write command (#156).

**Role pointers.** Arena, Architect, How, Interrogate, Swarm, poteto-mode and the bug-fix, feature, hillclimb, perf-issue and refactoring playbooks point at the catalog's role defaults instead of naming models, so a default-model change edits no Cursor-derived file. Interrogate's reviewer table is gone. A sheet that lacks a role uses that role's default from the catalog (#157).

**Setup reads the catalog.** `setup-pstack` seeds a first run from the catalog's role defaults. On a rerun it treats every kept predecessor the way it treated the earlier Sol default: it proposes the family's current model at the same effort, and keeps the old one if you decline. `grok:grok-4.6` is now a kept predecessor of Grok 4.7. Setup probes a native route with a one-turn native probe and an external route with one `pstack-runner` call (#156, #157).

**Provider adapter contract.** Claude, Codex and Grok each run behind one adapter module in the registry, and the runner's per-provider switches are gone. Argv, receipts and behavior for a valid model sheet are unchanged. This shipped in 1.7.0 without a note (#155).

**Windows SessionStart hook in Codex.** Codex on Windows runs a plugin hook through the session's shell, usually PowerShell. The hook's `commandWindows` now starts `C:\Windows\System32\cmd.exe` by full path with delayed expansion, so the same command works in PowerShell and cmd, and a plugin path with a space, `&`, `%` or `!` stays intact. Before this release, Windows Codex sessions got no pstack context. `hooks/run-hook.cmd` is superpowers 7.0.0's wrapper, which finds Git for Windows' Bash in its system-wide and per-user locations and on `PATH`. `docs/reference.md` lists Bash and a Windows installed in `C:\Windows` as requirements. Coldsun1 reported the failure and confirmed the fix in the Codex desktop app and CLI (#127).

**README.** The README now opens with what Open Pstack adds beyond Lauren's pstack, each item linked to its source (#167).

## 1.7.0 syncs to Cursor pstack 0.15.20

Open Pstack 1.7.0 tracks Cursor pstack 0.15.20 at `1b6d44ff26d4e242f4e8f68c391e6d2f7ca16def`. Eleven upstream commits since 0.15.17 touch pstack. Nine are applied, four of them with port adaptations. Two are excluded: the root Agent Plugins v1 manifest and the version bump that touches only manifests.

**Changed behavior.** `ketchup` shows each action item as a before and after, side by side, and makes a visual from what it already has or says plainly that none exists. The chat that receives `/poteto-mode` runs the playbook and never spawns a `poteto-agent` to run it, and `poteto-agent` is described as a delegate for code-writing and helper tasks during a run. `create-verification-skill` defines ready as usable from an empty data dir, makes a journey that the seed data cannot satisfy report a failure, and keeps setup that a stand-in did unverified until a run on the real target covers it. The plan checker treats fences by CommonMark rules: indented openers up to three spaces, backtick and tilde fences, closers of the same character and at least the opening length, and no backtick in a backtick info string. `watch-pr` reads every page of review threads, so an unresolved thread past the first 100 blocks readiness, and it counts Bugbot passes across all pages. `worktree-audit.sh` takes `-b <ref>` for the `MERGED` column, falls back to `origin/HEAD`, then `origin/main`, then `origin/master`, and prints the base it used. The `unslop` description drops "Must always apply."

**Shorter prompts.** Upstream's cuts remove restated rules, generic search steps and return-format blocks from the `how` explorer prompt, the `why` source references, the Babysit playbook's Reply block, the Worktree cleanup introduction, and the `principle-encode-lessons-in-structure`, `principle-laziness-protocol`, `principle-exhaust-the-design-space` and `principle-guard-the-context-window` leaves.

**Port adaptations.** `poteto-agent` keeps `general-purpose`, the `Agent` tool name and the `pstack:poteto-mode` preload. Poteto-mode's Subagents line keeps the provider-dispatch routing and adds upstream's runner rule. Babysit keeps the port's merge-safety paragraph with explicit repository arguments. Worktree cleanup runs the audit from the installed plugin with the new `-b` argument and keeps the session-list wording, and `worktree-audit.sh` keeps the Claude transcript directory. `create-verification-skill` keeps `.claude/skills/` paths. The plan checker's fence handling lives in the port's typed `toLines`, and the port's suite adds upstream's fence cases against the extracted plan skeleton. `no-comments` already spawned `comment-sicko` through `Agent`, so the agent rename needs no port change. `package.json` keeps the port's test and typecheck lists, which already run the checker tests and its strict typecheck.

**Not applied.** See the 0.15.20 rows in `UPSTREAM.md`: the `is_background` field on `poteto-agent`, the root Agent Plugins v1 `plugin.json` (revisited with #13), and the `disable-model-invocation` line that `unslop` and the principle leaves still carry upstream. The Cursor manifest stays out. `README-UPSTREAM.md` is the verbatim upstream README.

## 1.6.2 ships the runner and Reflect fixes merged after 1.6.1

Open Pstack 1.6.2 keeps the Cursor pstack 0.15.17 sync. It ships the runner and Reflect fixes that merged after 1.6.1 was tagged.

**Claude write lanes run in the Bash sandbox.** A Claude `isolated-write` lane now runs with `acceptEdits` and the Claude Code Bash sandbox enabled, with unsandboxed commands disallowed. Its shell commands run without prompts, and its writes stay inside the cwd and the per-user temp directory. The lane refuses to start when the sandbox is unavailable. In a linked worktree, the runner asks `git rev-parse --git-common-dir` for the shared `.git` and adds its literal path to the sandbox's write denials. If git fails, the cwd lies inside the shared directory, or the path contains a glob or control character, the runner refuses the lane with a `child-failed` receipt before any provider process starts. Claude writer children no longer inherit `GIT_*` variables. The denial also blocks `git add` and `git commit` in a linked worktree. Read-only Claude lanes, Grok and Codex lanes, and Claude Code parents are unchanged (#118).

**Grok environment allowlist.** A Grok lane inherits only an allowlisted environment, in both modes and for both the preflight and the model call. The allowlist holds `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `LANG`, `TERM`, `COLORTERM`, `TZ`, the proxy variables in both cases, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `NODE_EXTRA_CA_CERTS`, `LC_*`, `XDG_*`, `GROK_*` and `XAI_*`. Before this change, a Grok lane with a shell inherited the parent's full environment, secrets included. A Grok setup that needs another variable now fails with a receipt-bearing dropout (#141).

**Authentication from the preflight only.** The runner classifies a lane as `unauthenticated` only from the preflight probe. A nonzero exit after the model call, without a provider-reported reason, is `child-failed`/70, or `unavailable-model`/69 when the model-error text matches, even when the child's output mentions authentication. A provider-reported cancellation stays `cancelled` (#142).

**Grok login and model listing.** Grok preflight accepts a deployment-key login. It accepts a model only when the model appears on a line under `Available models:` in `grok models` output (#131).

**Invalid Grok terminal data.** `provider-dispatch.md` now states that invalid or incomplete Grok terminal data is `malformed-output`/65 only after a zero exit. After a nonzero exit, it takes the ordinary failure classification (#132).

**Git 2.25 or later.** `docs/reference.md` now names git 2.25 or later as a requirement. The runner reads `git rev-parse --git-common-dir`, and `worktree-audit.sh` reads `git worktree list --porcelain` (#153).

**Reflect finds Codex transcripts.** Reflect step 1 resolves and verifies the current conversation's transcript through the active-transcript mapping in `codex-tools.md`, or passes a session digest of at most 2,000 words. On Codex, `resolve-codex-transcript.ts` looks up a known chat in the Codex state index, read-only and within fixed limits, and prints bounded metadata, never message text. On Claude, the lookup stays in the per-project transcript directory. Neither harness searches wider (#140).

## 1.6.1 adds a release script

Open Pstack 1.6.1 keeps the Cursor pstack 0.15.17 sync and changes no skill.

**Release script.** `python3 scripts/release.py notes` prints the release body for the manifest version: its `CHANGES.md` section and a link to that section at the tag. `python3 scripts/release.py publish` tags the PR head whose live gate passed, pushes the tag, and creates the GitHub release with that body. The tag goes on that PR head, not on the merge commit, because merge commits never carry a `live-gate` status. Before it writes anything, it refuses on a dirty checkout, a `HEAD` other than `origin/main`, an `Unreleased` section, a missing or empty version section, or an existing tag. It also refuses unless `HEAD` is a merge commit whose PR head has `live-gate` success and the same tree. It runs on Python 3.9 and later, including macOS's `/usr/bin/python3`. The static invariants run its tests and build the notes for the current version (#147).

## 1.6.0 syncs to Cursor pstack 0.15.17

Open Pstack 1.6.0 tracks Cursor pstack 0.15.17 at `978ca6e9c0e012047cd5058b8e829240336e704e`. Eleven upstream commits since 0.15.5 touch skill content. Ten are applied with the usual substitutions, and one is excluded.

**New skills.** `benchmark-checklist` vets a measured performance number before an agent reports or acts on it, and poteto-mode, Perf issue, and Hillclimb route to it. `principle-explain-the-number` joins the Verification principles. `correct` turns mistakes that agents keep repeating into checks that make them impossible. `ketchup` catches the user up on everything since their last message. `poteto-help` answers questions about pstack and routes them to the right skill, playbook, or principle. `correct`, `ketchup`, and `poteto-help` run only when typed.

**Changed behavior.** Poteto-mode gives new work to a fresh subagent by default and resumes one only when the work needs state that lives in that agent. A full-autonomy default now says in plain words what the operator could ask for instead, never a shorthand token. Autopilot-full, Autopilot-stack, and the Multi-phase plan program arm an hourly audit tick, which is `/loop 1h` on Claude Code. Owners push after every verifiable unit. A fresh owner takes each next queue item. Opening a PR puts each body section under a `##` heading and adds `## What changed`. Perf issue step 2 lists the performance mantras in place of the eight strategy families. Architect judges each candidate by how an agent contributor would change it, and its red flags add split ownership, two ways to do one thing, importable internals, and hand-synced lists. TypeScript best practices uses a schema-first Zod example.

**Shorter prompts.** Upstream's distillation pass shortens most skills. Poteto-mode's principle and playbook index entries now omit the slug and file path and give one kebab-case naming rule instead; every one of the 47 entries resolves to an existing skill or playbook. How, Why, Interrogate, Arena, and Reflect keep the provider-dispatch contract, the configured descriptors, and the no-fallback dropout rule in place of upstream's Task-tool model lines.

**Port adaptations.** The poteto-agent preload stays. The Claude Code tool names, the `run` and `verify` drivers, the bundled `babysit` skill, `plugin-dev:skill-development`, and the Claude transcript paths replace their Cursor counterparts as before. The audit ticks reread the playbook from the installed plugin rather than `git show origin/main:pstack/...`, and stand a lane down only on affirmative failure evidence. The removed `/goal` step also removes the standing-objective substitute the port used for it. The plan checker now requires `hourly` and no longer requires `standing orders` or `30-minute`, and the copied plan skeleton still contains no `/loop`. `poteto-help` uses Claude Code and Codex install steps, the model sheet in the active harness's config home, the requested-effort setup, and absolute links to the upstream guide, and it drops the Cursor Custom Mode, cloud-agent, and `make-bot-ui` advice. `correct` sends its test step to `principle-test-behavior-not-implementation`, so it keeps the useful negative-path tests that the port's test principle keeps.

**Not applied.** See the 0.15.17 rows in `UPSTREAM.md`. In short: the `df58112` Sol removal, the `disable-model-invocation` flag on principle leaves, `figure-it-out`, and `benchmark-checklist`, the Cursor built-in PR tool, the shorter test principle, the 40-line squash-body cutoff, and Autopilot-full's merge without a rebase after trunk moves. `docs/guide/` and the Cursor manifest stay out. `README-UPSTREAM.md` is the verbatim upstream README.

**Other changes since 1.5.0.** These landed on `main` after the 1.5.0 release and first ship in 1.6.0, together with the config-home port correction (#120) below.

**Claude poteto-agent preload.** The Claude Code agent definition preloads `pstack:poteto-mode` through its `skills` frontmatter. Claude subagents start with isolated context, so the upstream prompt alone exposed the skill name but not its body. The shared skill tree and the Codex path are unchanged. The static invariants preserve the binding, and the behavioral check proves that the packaged agent can read a named principle without invoking `Skill` or reading a file.

**GPT-6.1 Sol default and the `ultra` effort.** The Sol row now uses `gpt-6.1-sol`, so the first-run `bug-fix`, `perf-issue`, and `hillclimb` roles and the arena, architect, and interrogate panels name `codex:gpt-6.1-sol@max`. The effort universe adds `ultra`. A row offers it only when its CLI's model entry lists it: Codex lists `ultra` for `gpt-6.1-sol` but not for the Luna models, so only the Sol row offers it. Setup rejects `ultra` on any other row, and the runner passes it to Codex unchanged. An existing sheet that names `codex:gpt-5.6-sol@<effort>` keeps running that model. `/setup-pstack` proposes `gpt-6.1-sol` on the next rerun and keeps the old model if the operator declines. `UPSTREAM.md` keeps the exclusion that leaves these three roles on Sol.

The shipped `pstack-runner` no longer loads the caller project's environment files or `bunfig.toml` at startup. Its POSIX shell launcher clears inherited `BUN_OPTIONS` and `NODE_OPTIONS`, then executes Bun with env-file loading disabled and project Bun configuration ignored while preserving ordinary parent-provided environment variables. It needs no `env -S` or directory-resolution helpers. The TypeScript entry keeps the first-statement deadline capture, and `exec` preserves signal behavior. Direct-executable regressions cover startup isolation, inherited environment, and preflight cancellation.

- Document Linux Landlock and bubblewrap prerequisites for bounded Grok lanes, including affected Claude Code cloud hosts, and link setup failures to the shared host and parent prerequisites without changing runner behavior (#56).

## 1.5.1-local.10 imports Cursor pstack 0.15.9

Open Pstack 1.5.1-local.10 imports Cursor pstack 0.15.6 through 0.15.9 at `e43c7ee26e0038c6c1fa8380dd34ce86ff94cb2a`, ahead of upstream Open Pstack's own port (#128). It adds three skills: `/correct` (fix repeated agent mistakes at the highest level that works, from architecture down to docs), `/benchmark-checklist` (vet a measured speedup or regression before reporting it), and the `principle-explain-the-number` leaf. `correct` and `benchmark-checklist` drop upstream's `disable-model-invocation: true`, as every ported user-facing skill does, because the flag makes the Skill tool refuse the skill; poteto-mode, perf-issue, and hillclimb invoke `benchmark-checklist` by name, and the static invariant now guards it. `principle-explain-the-number` carries `user-invocable: false` like every local `principle-*` leaf. `benchmark-checklist` keeps upstream's Linux commands (`nproc`, `pidstat`, `strace -c`).

Poteto-mode gives new work to fresh subagents by default, asks for alternatives in plain words instead of a token to type back, and routes measured numbers to `benchmark-checklist` and `principle-explain-the-number`. The `poteto-agent` description now asks for a fresh agent per piece of work. Architect judges candidates by how an agent contributor would change them and gains design red flags. Autopilot owners push after every verifiable unit, and PR bodies use `##` headings with a What changed section and a Scope that names what is left out. Swarm, technical-writing, and the TypeScript patterns take upstream's edits. Perf-issue and hillclimb vet their harness with `benchmark-checklist` and order work by bare performance mantras; their default-model hunks stay excluded.

Upstream dropped Cursor's `/goal` in 0.15.6, so the autopilots and the multi-phase plan no longer write a stand-in objective into the standing orders. Their audit tick is now an hourly `/loop 1h` armed on the operator's go, re-reading the playbook from the installed plugin. On Claude Code a recurring `/loop` lasts at most seven days and ends with the session, so autopilot-full and the multi-phase plan add a re-arm rule, which autopilot-stack cites. The plan skeleton names the cadence as "hourly" because the fence stays free of `/loop` for Codex, and `check-plan.mjs` checks for that word. In autopilot-full, a later trunk move no longer forces a rebase once the merge-prep head is green and its patch ID matches; right before the merge the owner checks that `git merge-tree` against current trunk is clean and that trunk has not changed the PR's paths or CI config, and rebases again only if either check fails. Opening-a-pr and the multi-phase plan use the run's built-in PR tool when the harness provides one, where a third-party MCP server's pull request call does not count, and PRs stay ready by default unless repository instructions require a draft.

Not applied: upstream's `docs/guide/` and Cursor manifest, as before. The verify skill's file map lists the three new skills, and `docs/reference.md` lists `/correct` and `/benchmark-checklist`.

## 1.5.1-local.9 merges upstream #123

Open Pstack 1.5.1-local.9 merges upstream Open Pstack main at `e46bc891b81b356736f3ee7f312f175984d277af` into 1.5.1-local.8. Upstream #123 (issue #120) makes `/setup-pstack` read and write its model sheet and integration in the active harness's config home: a nonempty `CLAUDE_CONFIG_DIR` or `CODEX_HOME`, otherwise `~/.claude` or `~/.codex`. It is described under "Config-home port correction (#120)" below. At the default homes setup keeps the same files, the same `@~/.claude/pstack-models.md` import, and the same Codex block, but it now behaves differently in three cases. On Codex it recovers the `AGENTS.md` block when the sheet is missing. When the sheet and its integration disagree, it shows both and asks which to use before any probe. It stops before writing when `CLAUDE.md` holds more than one `pstack-models.md` import. Confirmation also names the source and destination files.

The runner now follows the same rule for its own homes: an empty `CODEX_HOME` or `KIMI_CODE_HOME` means the default home. Before, an empty `CODEX_HOME` made the Codex MCP switch-off and trust cleanup read `./config.toml` in the runner's directory. An empty `KIMI_CODE_HOME` made Seatbelt refuse the Kimi profile.

## 1.5.1-local.8 merges upstream #130

Open Pstack 1.5.1-local.8 merges upstream Open Pstack main at `c3a177dccc2c54f0fe51caadde20ca269fb008d0` into 1.5.1-local.7. Upstream #130 (issue #58) lets the Claude parser read a `--output-format json` result that arrives as an array of events, using its last `result` event, and checks `is_error` before the result text. Grok preflight now also passes for an `XAI_API_KEY` login, matches the requested model as a whole token instead of any substring, and fails when the listing also carries an authentication or model error. "not authenticated" now counts as `unauthenticated`. The Kimi and Cursor preflight checks are unchanged.

## 1.5.1-local.7 merges upstream main after 1.5.0

Open Pstack 1.5.1-local.7 merges upstream Open Pstack main at `cd43478bd6c9fa38d884f45b36a4202191a3b188` into 1.5.1-local.6. Upstream's Unreleased section below covers two of its four changes: the POSIX shell launcher that ignores the caller project's `.env`, `bunfig.toml`, `BUN_OPTIONS`, and `NODE_OPTIONS` (#25), and the Grok host prerequisite docs (#56). The other two have no upstream entry yet. #78 keeps private `<receipt>.stdout` and `<receipt>.stderr` copies of the model's raw output and lets Grok terminal failures keep their status, reason, model, session, usage, and cost. #124 makes setup check a Codex parent's permissions before any probe or write, and adds a hint to a plain `child-failed` receipt when a Codex parent has network disabled. The Cursor sync point stays 0.15.5.

Upstream's Grok failure handling replaces the local one from 1.5.1-local.1. A well-formed Grok error result is now `child-failed` or `cancelled` with the provider's own text as `error.message`, instead of `malformed-output` with the subtype in front of that text. Cursor error results keep the local message. Failure evidence still keeps both ends of the output within 4000 characters, now with the provider's reason first. The Kimi, Cursor, and Codex lane changes from 1.5.1-local.1 through 1.5.1-local.6 are unchanged.

Kimi lanes now name the real cause when their sandbox cannot start. Seatbelt profiles do not nest, so under a sandboxed parent `sandbox-exec` exits 71 before Kimi runs, and upstream's hint would blame the network for that under a Codex parent. The receipt now says the profiles do not nest. The runner tests no longer read the developer's `~/.codex/config.toml` or the shell's `CODEX_SANDBOX_NETWORK_DISABLED`. A new test keeps both ends of long `malformed-output` evidence covered, which the merge's Grok test rewrite had left untested.

## 1.5.1-local.6 keeps a repository's own MCP servers out of Codex lanes

A `workspace-write` Codex session trusts its project when it starts and then loads the project's `.codex/config.toml`. A 1.5.1-local.5 writer lane on a repository that declared an MCP server in that file started the server's command. The runner now reads every `.codex/config.toml` from the lane directory up to the filesystem root, plus the main checkout of a linked worktree, and switches each declared server off. Because Codex rejects an override for a server no loaded layer defines, each override also carries a dead transport of the same kind, which keeps read-only lanes on untrusted repositories valid.

## 1.5.1-local.5 undoes the project trust Codex writer lanes record

A `codex exec` session with a `workspace-write` sandbox writes `trust_level = "trusted"` for its git project into `$CODEX_HOME/config.toml`, keyed by the main checkout for a linked worktree. A trusted project's own `.codex/config.toml`, including its MCP servers and hooks, then loads in later sessions. No flag, `--config` override, `--ignore-user-config`, or approval policy stops the write; a persisted `untrusted` entry is the only thing Codex leaves alone. The runner now records the project's trust entries before each Codex lane and afterwards removes an exact trusted table that first appeared during the lane, rereading the file if another writer changed it. This is a workaround for Codex behavior, not a Codex setting.

## 1.5.1-local.4 stops Codex lanes from spawning subagents

Codex lanes pass `--disable multi_agent`, but models whose catalog entry declares `multi_agent_version` v2 keep their `collaboration` tools anyway. That includes `gpt-5.6-sol`, the default Sol lane, and the GPT-6 family. A 1.5.1-local.3 read-only lane on either model spawned a real subagent thread. Disabling `multi_agent_v2`, `agents.max_depth = 0`, and code-mode namespace exclusion did not stop it. Codex lanes now pass `--config 'features.multi_agent_v2={enabled=false, max_concurrent_threads_per_session=1}'`, and Codex refuses every spawn with `agent thread limit reached`.

## 1.5.1-local.3 keeps MCP tools out of Codex lanes

Codex starts every `[mcp_servers]` entry in the user's config in every `codex exec` session, and its ChatGPT apps feature adds connector tools. A 1.5.1-local.2 read-only Codex lane started nine local MCP servers and could reach 446 code-mode tools, 310 of them ChatGPT app connectors. `--config mcp_servers={}` does not help, because `--config` merges into the table. Codex lanes now pass `--disable apps` and `--config mcp_servers.<name>.enabled=false` for each server in `$CODEX_HOME/config.toml`, and the runner refuses a lane when a server name cannot be written that way.

## 1.5.1-local.2 keeps MCP tools out of Grok lanes

Grok imports MCP servers from Claude, Cursor, and Codex config by default, and its `--tools` allowlist does not filter their tools. Every 1.5.1-local.1 Grok lane started the user's Claude MCP servers, and one read-only lane listed 220 MCP tools, including Forgejo write and merge tools. Grok lanes now set `GROK_CLAUDE_MCPS_ENABLED`, `GROK_CURSOR_MCPS_ENABLED`, and `GROK_CODEX_MCPS_ENABLED` to `false` and pass `--deny 'MCPTool(*)'` for any server Grok's own or a trusted project's config still starts.

## 1.5.1-local.1 merges upstream Grok auto mode into the local build

Open Pstack 1.5.1-local.1 is a local build. It merges upstream Open Pstack main at `be66d68e33fd7aeb4d8fe5aa39b4838bab3f208c` into the 1.4.4 line. That main holds the 0.15.5 sync and PR #116, which the `v1.5.0` tag predates. The Cursor sync point stays 0.15.5.

Grok lanes pass `--permission-mode auto` in both access modes, from PR #116. This replaces the `bypassPermissions` that 1.4.3 gave writers and the plan mode that read-only lanes used. Read-only Grok lanes carry the shell tool again. The `read-only` and `workspace` sandboxes still confine writes. The allowlist names the shell `run_terminal_cmd` again, which reverts 1.4.2. Grok 1.0.46 drops the whole `--tools` allowlist when it carries an unrecognized name, and `run_terminal_command` is one, so 1.4.2 through 1.4.4 ran Grok with its full default tool set.

Failure evidence keeps both ends of the output within 4000 characters, and the truncation marker now counts against that limit. Malformed-output receipts use the same rule instead of PR #116's tail-only evidence, so the start of stderr survives along with the terminal event. A Grok error result's `errors` text now follows its subtype in `error.message`. The Cursor provider route is unchanged, except that its model-name check now ignores the zero-width spaces Cursor's listing appends to Grok 4.7 Fast names.

The external runner adds a `kimi` provider for Moonshot's Kimi Code CLI, such as `kimi:kimi-code/k3@high` for Kimi K3. Kimi has no sandbox and its prompt mode approves every tool call, so the runner launches it under macOS Seatbelt. Both modes may write only Kimi's home and the temporary directories, and `isolated-write` may also write its assigned directory. A runner agent file limits Kimi to read, search, and shell tools, plus write and edit for writers, with no subagents. Preflight reads `kimi provider list --json` and refuses an effort the alias does not accept. Kimi reports no served model, so its receipts use `pinned-argv` like Codex. No model-matrix family routes through Kimi yet.
## Config-home port correction (#120)

Setup resolves the active harness's config home through `poteto-mode/references/codex-tools.md`: nonempty `CLAUDE_CONFIG_DIR` or `CODEX_HOME`, falling back to `$HOME/.claude` or `$HOME/.codex` for unset or empty values. The model sheet, global instruction integration, current-state reads, snapshots, restoration, and readback all use that directory. Claude keeps the literal `@~/.claude/pstack-models.md` import at the default home and renders exactly `@./pstack-models.md` for a redirected home, keeping spaces and `#` in the config-directory name out of the import line. It identifies the existing import by the target basename `pstack-models.md`, replaces one matching line in place, appends when none exist, and stops before writing if more than one exists. Codex retains its exact-byte bounded block. Default-home behavior, role defaults, probes, and confirmation are unchanged.

This is an intentional Claude Code/Codex port divergence from Cursor's `~/.cursor/rules/` destination, recorded in `UPSTREAM.md` for the port-patch ledger (#105). The named config-home invariant in `tests/skill-collision-repro.sh` rejects literal default-home destinations outside the legacy import, requires the literal default-home rendering and zero/one/many import rules, and checks unset, empty, and space-containing resolution without writing daily files. `tests/setup-config-home-repro.sh` prepares private redirected directories while preserving real `HOME` and `USER`, and checks artifacts and unchanged daily targets; it does not substitute for installed-harness invocation, receipts, or fresh-session loading proof. The operator supplies that evidence on the final PR head and posts the live gate.

## 1.5.0 syncs to Cursor pstack 0.15.5

Open Pstack 1.5.0 tracks Cursor pstack 0.15.5 at `12d587dfb20741cafc376c42c696c5f6e2a64487`. The first-run panel is now three models: `claude:opus@max`, `codex:gpt-5.6-sol@max`, and `grok:grok-4.7@xhigh`. Opus max takes judgment and prose, hardest tasks, and the How explainer. Grok 4.7 xhigh takes feature and refactoring work, the How explorer, and Swarm workers. Bug-fix, perf-issue, and hillclimb stay on Sol max. Why and Reflect stay on `inherit-parent`. Fable stays in the model matrix with its native agents, but no first-run role uses it. Setup asks about roles first, then asks efforts for and probes only the assigned families (the ordering follows PR #73 by @arjitj2). It drops and lists retired-role rows such as `how critics`.

Imported: the operator-neutral wording, tick status only on change, code-ready rounds with two or more audit lanes and one fix-forward, rebases at the code-ready report and at merge prep, `children.tsv`, the owner Babysit exception, countersign as approval, Architect reading `architect runners`, Swarm SHA and method briefs, Shipping build-noise lane reuse, decision-trail `start` rows and supersede-only corrections, the non-truncating `log.sh`, and the #419 cuts. Not applied: the five exclusions listed in `UPSTREAM.md`, the Cursor manifest, and `docs/guide/`. Existing sheets are not rewritten. Delete role lines and rerun setup to take the new defaults. A `grok:grok-4.6` row keeps running until setup asks for its replacement. With no sheet, the new defaults apply on update.

## 1.4.4 accepts Cursor context-tier model names

Open Pstack 1.4.4 keeps the 0.15.1 sync point. The external runner now ignores context-tier tokens such as `1M` and `300K` and the mode word `thinking` when it checks the model Cursor reports, so Claude and GPT slugs served at a different tier than the listing names are accepted. `fast` still marks a different model.

## 1.4.3 runs Grok writers under bypassPermissions

Open Pstack 1.4.3 keeps the 0.15.1 sync point. Isolated-write Grok lanes now pass `--permission-mode bypassPermissions` instead of `acceptEdits`, because Grok's acceptEdits still sends multi-line shell commands to an approver that a headless run cannot answer. The `workspace` sandbox is unchanged and remains the confinement for a Grok writer. Read-only Grok lanes keep plan mode.

## 1.4.2 fixes the Grok shell tool name

Open Pstack 1.4.2 keeps the 0.15.1 sync point. The external runner now allowlists Grok's shell tool as `run_terminal_command`, the name Grok CLI 1.0.41 uses. The old name `run_terminal_cmd` sent every isolated-write Grok shell call to the headless approver, which cancelled the lane on its first command. The dispatch reference and the runner tests use the new name.

## 1.4.1 syncs to Cursor pstack 0.15.1

Open Pstack 1.4.1 tracks Cursor pstack 0.15.1 at `f8abeddd1862dc73704e3d719dd73df0d51b8c71`. Poteto-mode now requires each claim to include its evidence or a measured, inferred, or guess label in the same sentence. Agents also run any check they can run themselves instead of handing that check to the user. No playbook, model, runtime, or dependency changed.

## 1.4.0 syncs to Cursor pstack 0.15.0

Open Pstack tracks Cursor pstack 0.15.0 at `71ed0d1076fec562c1b74ee353121a8d00f75382`. The shared catalog contains 54 skills, including 23 principles. This sync imports the skill density and punctuation passes, the 361,140-byte logo, and the verbatim upstream README. How, Why, and Teach take the shorter explanation guidance. Reflect runs only on explicit invocation. Poteto-mode no longer requires reading the whole principle index as the first todo, but still requires reading any applied leaf and citing it truthfully. Unslop adds the mannered-prose and over-compression rules, preserving stable rule numbers. Technical-writing proposes new abstract-metaphor offenders and replacements without editing Unslop automatically.

How's critique mode and `how critics` role are retired, and its two review references are deleted. Architect and Investigation use explain-only How. Setup now renders 15 role rows. An old 16-row sheet's `how critics` row has no consumer in ordinary dispatch. Setup reports it as an unknown role before any probe or write. Remove that row before rerunning the normal validated setup flow. On Codex, the editable sheet and bounded AGENTS block must agree. Invalid state or a failed probe leaves both unchanged.

Two new leaves carry narrow local correctness corrections, also reflected in their descriptions and Poteto-mode's index. `principle-test-behavior-not-implementation` warns conditionally about assertions that miss relevant behavior. `toBeDefined`, `toBeTruthy`, `toBeInstanceOf`, and `toBeGreaterThan(0)` do fail on `undefined`, and useful negative-path, prompt/configuration, and relational contract checks remain valid. `principle-attack-the-premise` limits the actor census and reassignment prescription to imbalance problems. An even census is evidence against an asymmetry hypothesis, not proof that a shared premise is correct. Later syncs take upstream's equivalent corrections if they land.

Opening a PR adopts the "briefing, not the lab notebook" guidance and links detailed evidence. The "about 40 lines" squash-body cutoff is omitted. The port's required installed-version, user-action, and observed-result evidence sections remain unchanged. The PR 44 shipping rules, parent-owned provider dispatch, Sol defaults for bug-fix, perf-issue, and hillclimb, and no-fallback/no-implicit-timeout contracts remain in place. The Autopilot chooser and Multi-phase plan reference remain intact.

Existing exclusions remain: `make-bot-ui`, Benny automations, Cursor-only guide and sticky-mode content, Cursor-only solo-model defaults, invocation-blocking flags on How, Why, Unslop, and TypeScript best practices, and the unsupported Claude manifest logo field. Those four skills stay user-invocable and model-invocable. The principle leaves keep `user-invocable: false`, which hides them from the slash menu but leaves model invocation open. The Cursor manifest is not imported. Watcher and orchestrator directories, package metadata, and lockfile have no upstream changes in this range. The unrelated Grok Voice plugin remains outside this sync.

## 1.3.0 syncs to Cursor pstack 0.14.7

Open Pstack now tracks Cursor pstack 0.14.7 at `efa2a531985e0a8084d36ff3cf87233be8a9f34b`.

**Forge-neutral pull request playbooks.** Shipping, Babysit, Autopilot-full, Autopilot-stack, Opening a PR, and Multi-phase plan use GitHub CLI by default and Origin when its CLI can resolve the repository. Same-repository base chains and fork stacks land from the bottom one pull request at a time. Stable patch IDs decide when a rewritten head needs a new code verdict. Owners open pull requests early, follow repository draft rules until required evidence exists, keep an uncommitted decision trail, and compare load-bearing behavior and performance at trunk and head. Graphite remains only in the unchanged Orchestrate frontier tooling.

Factory panel review hardened the upstream landing flow. Shipping freezes the stack and clears every pre-existing auto-merge request and native merge-queue entry before verification. On GitHub, it confirms that both `autoMergeRequest` and the separate `mergeQueueEntry` are null. It repeats the check for the current bottom pull request and every descendant before any branch or base mutation. Both autopilots apply the same rule before rewriting an existing pull request, and Opening a PR applies it before an existing child is rebased, force-pushed, or retargeted. Autopilot-stack delivers each bottom pull request through Shipping instead of offering merge-when-ready for descendants. Same-repository heads use a base-branch chain. Fork heads keep local parent ancestry, target trunk in the base repository, and use a frozen bottom-to-top list because a fork-only parent branch cannot be a pull request base. Autopilot-full preserves the same parent ancestry in its short private-stack exception. Owners open pull requests early but leave them draft when repository instructions require live evidence before readiness.

Fork-safe rebases resolve the base fetch remote separately from the head push remote. The playbooks resolve the head push URL before fetching stack parents, worktree refreshes, and live-lane heads. Rebase and publish steps use that exact URL, binding an explicit force-with-lease to the SHA captured before the rewrite. Each verdict records its head, patch base, and stable patch ID separately from the current landing head and base. A patch-equivalent rewrite keeps the verdict, but every merge guard uses the current landing head. After a parent is squash-merged, an explicit `git rebase --onto` moves only the child's commits from its recorded old parent to current trunk. The rebase command terminates option parsing before passing the short branch name. Git then updates the branch instead of leaving a detached HEAD. Fork pull requests use GitHub's pull-request API with the validated head repository name, which also supports organization-owned forks. Every GitHub pull request command names the canonical base repository. The installed-plugin watcher receives its owner, repository, and pull request number explicitly.

Values returned by the forge or repository stay shell data. The imported pull request playbooks pass them as quoted arguments instead of pasting contributor-controlled branch names or other forge values into shell source.

Immediate merges require a server-enforced expected-head guard. The playbook verifies `baseRefName` immediately before the GitHub merge and monitors it until merge. GitHub has no expected-base guard, so Shipping uses the supported head guard and reports a safety failure if the pull request lands in another base. Server-side auto-merge also requires a SHA-scoped independent-verdict check. Without that check, the agent watches until it can issue the guarded immediate merge. Every observed head or base change disarms every pending request and returns to verification. An unarmed frontier returns to the merge step when it becomes ready. Every terminal non-passing required check ends the watch while auto-merge or a merge-queue entry is pending. `UNSTABLE` remains nonterminal by itself. A stale or conflicted frontier returns to the guarded rebase flow.

Origin merge commands omit GitHub's unsupported `--squash` flag and stop when Origin cannot provide atomic expected-head and expected-base guards. Both autopilot playbooks use the same captured-SHA lease rule. Autopilot-full routes owner merges through Shipping's current-head flow.

**TypeScript boundary guidance.** The TypeScript skill scopes Claude Code automatic loading to `.ts` and `.tsx` files, prefers repository-owned runtime schemas over hand-written property guards, and derives types from those schemas with helpers such as `z.infer`. Codex continues to invoke the same shared skill by name.

**Codex presentation.** The exact upstream `assets/logo.png` now ships in the shared plugin. The Codex manifest exposes it through `interface.logo`. The Claude manifest does not add a logo field because Claude Code has no schema for it.

**No-op upstream revisions.** Upstream moved several Fable references to a newer revision slug. Open Pstack already stores rolling `claude:fable` and `claude:opus` aliases, so those edits require no port change.

**Upstream-only exclusions.** `make-bot-ui` from `799151d` and `6fecddb` is not ported because it is built entirely from Cursor routine, webhook, and UI primitives. The `disable-model-invocation` additions from `73f8be4` are not applied to `how`, `why`, `unslop`, or `typescript-best-practices`; the flag would break poteto-mode's named invocation path on Claude Code. The `23a56e2` defaults that move `bug-fix`, `perf-issue`, and `hillclimb` from Sol to Fable are not applied because Fable costs much more for these frequent delegated code roles; all three stay on `codex:gpt-5.6-sol@max`. The Claude manifest logo field from `efa2a53` is also omitted because Claude Code has no schema for it.

## 1.2.1 keeps Fable and Opus on their latest Claude revisions

Open Pstack now stores `claude:fable@<effort>` and `claude:opus@<effort>` in its model matrix, role defaults, and generated setup sheets. Claude Code resolves those aliases to the latest family revision. Native Claude agents and external runner calls pass the same aliases.

Runtime dispatch normalizes the provider-qualified versioned Fable and Opus descriptors written by earlier releases before it chooses a route, so an installed sheet stops pinning as soon as the plugin updates. It does not write user files and reports that setup should persist the migration. `setup-pstack` applies the same rule before validation, preserves roles, lane order, and effort selections, and writes only after the existing probes and confirmation. The runner rejects any version pin that reaches its boundary, records both the requested alias and Claude's concrete reported revision, and verifies that the report belongs to the requested family. Static checks reject new active version pins.

## 1.2.0 adds verified multi-PR plans, earlier runtime diagnostics, and shared review-bot triage

Plans with several stages now use one checklist instead of an overview and separate files for each stage. It has one ordered section for every pull request and keeps all ten ways of testing the real product, unit tests, live and performance proof, checks for how changes work together, merge rules, and supporting details in one place. A Node-based checker with no extra dependencies rejects missing or out-of-order sections, fake screenshots, empty definitions of success, incomplete performance proof, incorrectly written review checks, unsupported punctuation, and incorrect command use. Claude Code and Codex use the same installed skill and checker through their existing parent-controlled setup. If a provider fails, it is identified by name and treated as a dropout. No backup provider or hidden time limit was added.

The shared startup script now checks for Node before using features that only Bun provides. If the startup script or watcher is run with Node, it prints one clear message and exits cleanly instead of failing later because `Bun` does not exist. The normal Bun behavior and every existing test for runners, watchers, and orchestrators are unchanged. CI uses Node 22.23.2 so this behavior is always checked against the same known version.

The separate Babysit skill now follows the same three-choice rule as poteto-mode Babysit: fix the problem, dismiss it, or ask what to do. Both versions point to one official Bugbot policy. A check of the packaged files confirms that both links work, only one copy of the policy exists, all three choices are present, and the listed situations default to asking, so the two versions cannot quietly become different.

## 1.1.0 adds selectable requested effort to setup-pstack

`setup-pstack` asks one requested effort per frontier family (`low`, `medium`, `high`, `xhigh`, `max`) instead of probing a fixed default quartet. `provider-dispatch.md` owns the model matrix: family, upstream choice, provider, model, first-run default effort, selectable efforts, and Claude-native agent stem. Setup loads the current sheet first, folds mixed per-family efforts with an explicit operator choice, probes only the four requested pairs, and writes nothing on a failed probe. A rerun rewrites that family's `@effort` suffix on every assigned role and leaves customized role-to-family lanes in place. First-run defaults remain Fable `max`, Sol `max`, Grok `xhigh`, and Opus `xhigh`.

Claude-native dispatch ships Fable and Opus agents at all five efforts. Names are `pstack-<stem>-<effort>`. `pstack-fable-max` and `pstack-opus-xhigh` stay. The runner already mapped all five efforts; tests now cover `low`, `medium`, and `high` for each provider. Evidence remains requested effort and route. There is no runtime resolver, same-provider external fallback, implicit timeout, or second configuration source.

## 1.0.2 retries transient Grok authentication preflights

`pstack-runner` now waits five seconds and retries `grok models` once when Grok's first preflight would be classified as unauthenticated. This handles the CLI's brief contradictory output during self-update, when it can print an unauthenticated banner while exiting 0 and listing the requested model. A second failure remains terminal with exit 77. The retry shares the existing absolute deadline and cancellation latch, the receipt keeps evidence from both attempts, and model execution still runs at most once.

## 1.0.1 removes duplicate workflow entries

Claude Code and Codex both load the native `plugins/pstack/skills/` tree. Codex 0.149.0 also converts each `plugins/pstack/commands/*.md` file into a generated `.codex-plugin/migrated-command-skills/source-command-*/SKILL.md`. The 31 same-named command trampolines therefore doubled Codex's workflow inventory. Claude's component inventory also registered both layers, although Claude Desktop visually merged the duplicate names.

This release deletes all 31 command trampolines. The native skill tree is now the only workflow source. Claude Code still supports both model-initiated `Skill` tool calls and user `/pstack:<name>` invocations through each native `SKILL.md`. Codex loads that same tree without generated source-command copies. The 21 `principle-*` leaves declare `user-invocable: false`; Claude hides them, while Codex 0.149.0 currently ignores that picker metadata ([#8](https://github.com/ericlitman/open-pstack/issues/8)).

`tests/skill-collision-repro.sh` rejects any legacy command layer, checks the requested principle visibility metadata, compares the version across `UPSTREAM.md` and the three manifests, and preserves the default model-quad check. Its behavioral mode builds a one-skill Claude fixture and proves that both a model-initiated `Skill` tool call and a user `/testplug:foo` invocation reach `SKILL-RAN`.

## 1.0.0 — establish open-pstack

`ericlitman/open-pstack` becomes the canonical cross-harness distribution. Its imported baseline is `053ed78732e3b71826933170eafe7f7782dda844`, synchronized to Cursor pstack v0.14.2 at `46125561306434d8a1d7745d540d8932ab0cd2a2`. The repository preserves the existing history and attribution while moving marketplace identity, links, and the private tooling package to open-pstack.

Claude Code and Codex continue to share one skill tree. The parent-owned Claude/Codex/Grok provider dispatch, explicit failure receipts, no-fallback rule, and lack of an implicit runtime timeout are unchanged. `UPSTREAM.md` records the review-first sync procedure, and ordinary pull requests run the Bun tests, typecheck, manifest parse, and static maintenance invariants in GitHub Actions. Live provider behavior remains a release gate because CI cannot substitute for subscribed CLI execution.

## 0.9.12 — restore the upstream frontier panel across Claude Code and Codex

The v0.14.2 sync kept pstack's workflow structure but replaced upstream's Fable 5 / GPT-5.6 Sol / Grok 4.6 / Opus 5 panel with Claude-only choices. This release restores the upstream frontier panel from either supported parent harness without adding another orchestrator.

**Parent-owned dispatch.** Model configuration now uses explicit `<provider>:<model>@<effort>` descriptors. Claude Code keeps Fable and Opus native and launches Sol and Grok externally. Codex keeps Sol native and launches Fable, Opus, and Grok externally. The top-level parent resolves that table once; children do not inspect inherited environment markers, select providers, or reroute themselves. Same-provider external calls are rejected.

**Deterministic external runner.** `skills/poteto-mode/scripts/runner/pstack-runner` accepts an already-resolved parent, provider, model, effort, access mode, prompt file, cwd, output file, receipt file, and optional timeout. It preflights the assigned subscribed CLI, invokes it once with provider-native read-only or isolated-write controls, disables nested agent orchestration, restricts provider tools, reserves concurrent outputs exclusively, and writes a structured receipt with model proof, elapsed time, usage, cost when exposed, and bounded failure evidence. Claude uses project-only settings and an explicit tool list. Grok uses its kernel sandbox and an explicit tool list, and its terminal Messages result is persisted without progress narration. Codex receipts distinguish a provider report from an exact pinned argv instead of fabricating a reported model. Missing CLIs, authentication failures, unavailable models, explicit timeouts, cancellations, catchable post-reservation failures, non-zero exits, malformed output, and model mismatches are loud dropouts. There is no fallback. Parent harnesses launch it as resumable background work because Claude's foreground Bash path has a ten-minute ceiling. The runner and preflight impose no arbitrary default deadline; `--timeout` is opt-in only when the user or task provides a real external bound, and that bound starts at wrapper entry, remains one end-to-end deadline rather than a fresh allowance per child, and is armed in runtime-safe chunks without shortening long bounds. The runner is self-contained and does not enter the shared script bootstrap/re-exec path. A run-scoped cancellation latch owns SIGINT and SIGTERM from reservation through the terminal receipt, wakes the active direct child wait to send the first signal once, tolerates repeated delivery while reaping it, cancels inherited-pipe reads after child exit, keeps child exit codes distinct from launcher exit status, records only signals it actually sent to the child, clears losing timers, removes the empty output reservation, and preserves a durable terminal receipt; retries use fresh attempt paths.

**Native Claude effort.** `pstack-fable-max` and `pstack-opus-xhigh` agent definitions pin model plus effort for Claude-native lanes and mechanically deny nested Agent/Task dispatch. Codex passes model and `reasoning_effort` directly to `spawn_agent`.

**Workflow integration.** One `provider-dispatch.md` reference owns the route contract. `setup-pstack`, poteto-mode, every code-writing playbook, and the How, Why, Reflect, Arena, Swarm, Architect, and Interrogate skills resolve configured roles through it. The default code roles and four-provider panel match upstream v0.14.2. MCP-dependent Why and Reflect roles stay native through `inherit-parent`, because an external provider process does not inherit the parent's live MCP tool surface. The Codex mapping treats an unavailable native lane as a named dropout instead of collapsing the panel, and the README documents the external CLI requirements.

**Tests.** The vendored Bun suite covers exact command construction, terminal provider output parsing, multi-model usage envelopes, auth/model preflight, honest provider-report versus pinned-argv proof, missing CLI, unavailable model, authentication/model classification, wrapper-entry and shared explicit deadlines, no-timeout delayed work, runtime-safe very-long deadlines, no-spawn after preflight exhaustion, inherited-pipe deadline/cancellation, truthful receipts for post-exit and externally signalled children, bootstrap-free isolated launch, terminal post-reservation failures, prompt retained-handle exit after a losing long timer, preflight and model cancellation, repeated-signal child reaping with a race-free fixture handshake, fresh-path retry, same-provider rejection, identity cleanup, exclusive paths, and simultaneous same-provider lanes. `tests/skill-collision-repro.sh` compares the provider-qualified panel descriptors across the setup sheet, four panel skills, and canonical dispatch reference. Live Claude-parent and Codex-parent behavioral probes are a release gate; unit tests alone are insufficient.

## 0.9.11 — sync to upstream v0.14.2

Catches the port up with upstream `cursor/plugins/pstack` from `3fe2823` (v0.11.3) to `4612556` (v0.14.2). Skills 48 → 52, commands 27 → 31, subagents 1 → 2, plus a vendored `scripts/` tree under `poteto-mode/`.

**New skills.**

- `swarm` (upstream `b79f8ca`, `91dd7b7`): fan out N parallel workers over slices or races, drain them, return one report. Upstream spawns Cursor cloud agents; Claude Code has no remote worker environment, so the port spawns local background subagents and takes isolation from a worktree or a per-worker output directory. The worker default follows the port's single-role default (`claude-opus-4-8`) and reads `swarm workers` from `~/.claude/pstack-models.md`.
- `no-comments` plus the `comment-sicko` subagent (#185): a comment-stripping review pass. `Task` → `Agent`, and upstream's agent name `Comment Sicko` becomes `comment-sicko` because a `subagent_type` with a space is not addressable.
- `technical-writing` (#185): the layered Diátaxis / Google developer style / STE / Global English standard. No Cursor primitives, copied as-is.
- `bro` (#187): restate the last message in plain language. Copied as-is.

Per the 0.9.8 invariant, all four drop upstream's skill-side `disable-model-invocation: true` and get command trampolines that carry it instead.

**New playbooks** (#185, #187), under `poteto-mode/playbooks/`: `babysit` (drive a PR or stack to merge-ready), `shipping` (verify each PR independently, then land the contiguous verified run), `orchestrate` (a standing multi-day program under one coordinator), `autopilot-full` and `autopilot-stack` (one owner per PR, swarm-verified), and `worktree-cleanup` (safety-gated disk reclamation). They share the new `references/bugbot-triage.md` rubric, which the poteto-mode review-bot trigger now points at.

Substitutions in the six: Cursor cloud agents become local background subagents isolated by worktree; `control-cli` / `control-ui` become the `run` / `verify` built-ins; `Task` becomes `Agent`; `AskQuestion` becomes `AskUserQuestion`; the Cursor agent store becomes `~/.claude/orchestrate/<slug>/`, which outlives the session the way a multi-day program's store has to; a Cursor restart becomes a session restart; the Cursor dashboard becomes the background task list. Cursor's `/goal` has no Claude Code equivalent, so the autopilots keep the program objective in the standing orders and the todolist, and their audit tick re-reads the playbook from the installed plugin instead of `git show origin/main:pstack/...`. Graphite (`gt`) is not Cursor-specific and stays.

**Babysit, skill versus playbook.** Upstream v0.14.0 stopped routing PR-status requests to Cursor's built-in babysit and gave poteto-mode its own playbook. The port's bundled `babysit` skill (the 0.9.2 analog of that built-in) stays as the standalone `/babysit` entry point; inside poteto-mode the playbook supersedes it, and both files say so.

**Vendored scripts.** `poteto-mode/scripts/` carries upstream's `watch-pr` (the PR watcher the Babysit and Shipping playbooks poll), `orch` (the orchestrate store CLI), `worktree-audit.sh`, and the bun bootstrap. Three edits: `worktree-audit.sh` reads `~/.claude/projects/` — scanning the whole projects tree, since a session run inside a worktree gets its own encoded directory — instead of `~/.cursor/projects/<slug>/agent-transcripts`; it warns when `jq` or `rg` is missing, because their absence silently blanks the PR and LAST_CHAT columns and downgrades an in-use worktree to `safe` in the one playbook that deletes user state; and the private workspace package is renamed `@pstack-claude/poteto-mode-tools` in `package.json` and `bun.lock`. `bun` joins `gh` as a documented system dependency, `gt` only for the stack playbooks and `jq`/`rg` only for the worktree audit. `node_modules/` under the scripts dir is gitignored.

**Content refinements over the port's existing translation.** `architect` gains design-it-twice, the `design-red-flags.md` screen, and the interface-depth comparison (#175), with the matching rationale-template and runner-prompt edits. Nine `principle-*` leaves, `unslop`, `typescript-best-practices` (plus 69 new lines of `references/patterns.md`), and `lead-judgment.md` take upstream's HEAD bodies verbatim; their bodies were byte-identical to upstream `3fe2823` beforehand, so the port keeps only its own frontmatter. `interrogate` moves its reviewer defaults into a labelled A/B/C/D table (#167). `create-verification-skill` points at the new `feature-map-example/` and names the four required H2s (#178). `automate-me` learns that mode skills can live in a personal category directory (#187). `opening-a-pr` takes upstream's title, description, readiness, and babysit rewrite (#185, #238), and `autonomous-run` takes mid-run-discovery ownership (#170).

**Model configuration.** Upstream's slug bumps (#165, #166, #169, #210: fable / sol / grok / Opus 5) are not ported — the port keeps its own Claude quad (`claude-opus-5`, `claude-fable-5`, `claude-opus-4-6`, `claude-sonnet-5`) and its `claude-opus-4-8` single-role default. What is ported is the structure: the `inherit-parent` / `auto` aliases (#163), which on Claude Code mean omitting `model` on the `Agent` call so the role runs on the parent session's model, and the config-source-first phrasing (#167) in `arena`, `interrogate`, and `swarm`. `setup-pstack` gains the aliases, the `swarm workers` row, and the alias-aware validation rules.

**Deliberately not ported.** `docs/guide/` (the ten-chapter tutorial and its six screenshots, 2.3 MB) teaches pstack through Cursor's UI, sticky mode, and cloud agents, and ships no skill content; README links it upstream. `is_background: true` on `poteto-agent` is Cursor agent frontmatter with no Claude Code key. Sticky mode and Benny remain out, unchanged from the earlier reviews.

**Test fix.** The quad invariant in `tests/skill-collision-repro.sh` had been searching the panel skills for `claude-sonnet-4-6`, a slug the 0.9.10 panel swap removed, so the check failed on `main` for every skill. It now derives the anchor slug from the canonical `arena runners` row and reads `interrogate`'s quad from its new reviewer table.

**Verified.** 52 skills / 31 commands / 2 subagents; three manifests parse at 0.9.11. Static invariants pass, including the repaired quad check. The vendored scripts pass `bun install --frozen-lockfile`, `bun test orch watch-pr` (52 tests), and `bun run typecheck` from their ported location. Not yet live-verified in a Claude Code or Codex session.

## 0.9.10 — sync to upstream v0.11.3

Catches the port up with upstream `cursor/plugins/pstack` from `0452e08` (v0.10.0) to `3fe2823` (v0.11.3). Skill count 44 → 48, commands 24 → 27.

**New skills.**

- `teach` (#153): composes the `how` and `why` skills into one plain explanation. Command-paired public skill; platform note for the parallel dispatch and image-gen tool.
- `principle-model-the-domain` (#147): encode the domain in a structure instead of scattered conditionals. Verbatim upstream prose, `user-invocable: false` per the 0.9.9 principle convention, woven into `poteto-mode`'s data-shape trigger and Architecture index, and into the `feature` and `refactoring` playbooks.
- `create-verification-skill` and `maintain-verification-skill` (#150, #151): generate and maintain a persistent, repo-tailored project verification skill plus feature map. A different layer from Claude's built-in `run`/`verify` per-session drivers, which they complement. Translation: `.cursor/skills/` → `.claude/skills/`, drop `disable-model-invocation` (command-paired), add command trampolines and platform notes.

**Content refinements (#155, #156), applied over the port's existing Cursor→Claude translation.** The perf playbook's eight strategy families; `interrogate` "four-model" → "multi-model"; the `hillclimb` ground-the-workload-first rewrite; rationale one-liners across five playbooks; `typescript-best-practices` real-tests and structured-telemetry rows; the `why` databricks source `SHOW TABLES` note.

**Model strategy (#143, #156).** `poteto-mode` now tiers code delegates by difficulty — hardest changes to the strongest judgment model (`claude-fable-5`) or the strongest instruction follower, trivial edits to a fast code model, everything else `claude-opus-4-8`. `setup-pstack` gains the configurable `arena cross-judge pool` row. The upstream `grok`/`gpt` slugs stay substituted with `claude-*`.

**Deliberately not ported.** Sticky mode (#144) is Cursor-only frontmatter (`mode`/`icon`/`color`/`reminder`) with no Claude Code equivalent; the port's 0.9.5 SessionStart hook already auto-fires `poteto-mode` with the same non-trivial/trivial/opt-out logic. Benny (#137) remains out, per the earlier review.

## 0.9.9 — principle leaves hide from the slash menu

0.9.8 kept `disable-model-invocation: true` on the 20 `principle-*` leaves, on the reasoning that they have no command and are read by path from `poteto-mode`. But that flag only blocks *model* invocation. It does not hide a skill from the user `/` menu, so all 20 surfaced as bare `/principle-*` slash commands in every session (confirmed across projects on the desktop app). They are internal references; users should never invoke them.

Fix: swap the flag for `user-invocable: false` on all 20 leaves. Per the [Claude Code skills docs](https://code.claude.com/docs/en/skills.md), `user-invocable: false` hides a skill from the `/` menu and controls menu visibility only, not Skill-tool or file access — so `poteto-mode` reading each leaf by path (`../principle-<name>/SKILL.md`, the mechanism the leaves have always used) is untouched. The two flags are mutually exclusive: setting both leaves a skill neither user- nor model-invocable, so this is a swap, not an addition. The visible consequence is that the leaves become model-auto-invocable on description match — the same standing the 12 command-paired skills took in 0.9.8, and immaterial to the by-path reference the leaves actually rely on. The invariant is now: every command carries `disable-model-invocation: true`, no command-paired skill carries it, and every `principle-*` leaf carries `user-invocable: false`.

## 0.9.8 — command-paired skills drop `disable-model-invocation`

The 0.9.7 fix put `disable-model-invocation: true` on all 24 command trampolines so the Skill tool resolves a colliding name to the skill. But 12 of those skills carried the same flag in their own frontmatter (present since the initial port), and the flag on a **skill** makes the Skill tool refuse the invocation outright. Net effect: the 0.9.5 SessionStart mandate ("invoke `pstack:poteto-mode` with the Skill tool") was refused every session, five of the six direct-entry skills it lists (`poteto-mode`, `tdd`, `architect`, `arena`, `interrogate`; only `how` and `why` were unflagged) were model-unreachable, and every user-typed `/pstack:<name>` for a flagged skill expanded to a trampoline body the model then couldn't follow. 0.9.7 didn't cause the skill-side flags, but it surfaced them: before it, the same calls died in the trampoline loop instead.

Fix: remove the flag from the 12 command-paired skills that carried it (`architect`, `arena`, `automate-me`, `blast-radius`, `figure-it-out`, `interrogate`, `poteto-mode`, `recall`, `reflect`, `show-me-your-work`, `tdd`, `thermo-nuclear-code-quality-review`). The resulting invariant is symmetric: every command carries the flag, no command-paired skill does. The `principle-*` leaves keep it — they have no commands and are deliberately read by path from `poteto-mode`. Model auto-invocation on description match is now possible for the 12; that is the 0.9.5 design intent, and the same standing the other 12 always-unflagged skills (`how`, `why`, `babysit`, `deslop`, …) already had.

`tests/skill-collision-repro.sh` gains the mirrored static invariant (no skill with a same-named command may carry the flag) and a fourth behavioral leg preserving the repro: with the flag on the skill, the Skill tool refuses the invocation even though the command no longer shadows it.

## 0.9.7 — command trampolines no longer shadow their skills

Every user-facing skill ships with a same-named `commands/<name>.md` trampoline whose body is "Invoke the `<name>` skill and follow it." On Claude Code, the Skill tool resolves a colliding name to the **command**, not the skill — so a model-initiated invoke of `pstack:<name>` got the trampoline back, which told it to invoke the skill, which resolved to the trampoline again. Mutual recursion; the real `SKILL.md` never loaded. This hit every model-side entry path, including the 0.9.5 SessionStart mandate (whose whole job is telling the model to invoke `pstack:poteto-mode`), and it made each name appear twice in the model's skill list. Observed in desktop-app sessions (inline `--plugin-dir` loading, same path as the 0.9.3 entry); reproduced on CLI 2.1.195 with a minimal two-artifact plugin.

Fix: all 24 command files now carry `disable-model-invocation: true` — the flag the `principle-*` leaf skills already use. Verified on 2.1.195 with the same minimal plugin: the Skill tool then resolves the colliding name to the skill (its `SKILL.md` is what gets injected), while a user-typed `/plugin:<name>` still runs the command trampoline, whose "invoke the skill" body now lands on the skill instead of looping. Command bodies are unchanged, so the Codex prompts path (which reads `description` frontmatter and the filename, and ignores keys it doesn't know — the established `name`-key precedent) is untouched. Whether a full Codex plugin install still surfaces the stubs in its picker with the flag present is unverified; if it hides them, the skills themselves remain the primary Codex surface and are invocable by name. Incidental finding from the same repro, recorded for future use: `${CLAUDE_PLUGIN_ROOT}` **is** substituted inside command markdown bodies on 2.1.195, not just in hooks and MCP configs.

The repro is preserved as `tests/skill-collision-repro.sh` (manual; needs the `claude` CLI, makes three haiku calls). It checks the static invariant (every command carries the flag) and the three behavioral legs: command wins the collision without the flag, skill wins with it, user-typed `/command` still runs. The first leg is a precedence detector — if it ever fails, upstream changed the undocumented resolution order and the flag should be re-evaluated, not the fix declared broken.

## 0.9.6 — hook hardening and duplication trims (thermo-nuclear review)

A strict maintainability review of the 0.9.3–0.9.5 range drove these:

- `hooks/session-start` collapsed from 43 lines to 3: SessionStart hook stdout reaches context directly (per the hooks docs; verified end-to-end on 2.1.197), so the JSON envelope, the `escape_for_json` pass, and the Cursor/Copilot platform branches — dead code here, since `hooks.json` is the only registration — are gone. This also removes a verified failure-path bug: the old `cat ... 2>&1 || echo` fallback was additive, silently injecting raw `cat` stderr plus the fallback string into session context when the context file was unreadable; now a missing file fails the hook cleanly and injects nothing. The script is no longer adapted from superpowers (NOTICE updated; `run-hook.cmd` remains near-verbatim and attributed).
- Panel-quad enumeration trimmed from the `poteto-mode` meta-files (`SKILL.md`, `references/plan.md`, `references/codex-tools.md`) — the slugs now live only in the four panel skills and the `setup-pstack` sheet, with a grep-identical rule added to Maintenance. This drift class already bit once (0.9.4 fixed a three-reviewers-vs-"four different models" mismatch).
- README's desktop-app `dependency-unsatisfied` narrative deduplicated to a two-sentence summary linking the CHANGES 0.9.3 entry.

## Upstream review through `0452e08` (v0.10.0), 2026-07-01

One upstream pstack commit landed after the `e46364b` sync: `0452e08` adds the dormant `automations/benny/` pack (Slack issue triage plus reproduce-and-fix, built on Cursor's event-triggered automations) and bumps upstream to 0.10.0. Deliberately not ported — rationale and revisit criteria in README → What's deliberately not ported. `cursor-team-kit` has no commits since the sync point (its latest, `679fdaf`, 2026-05-28, predates `e46364b`). The port's skill tree was current with upstream HEAD as of this note; the later 0.9.10 sync carries it forward to v0.11.3 (see above).

## 0.9.5 — poteto-mode auto-fires via SessionStart hook

`plugins/pstack/hooks/` is new. `hooks.json` registers a `SessionStart` hook (matcher `startup|clear|compact`) that injects `hooks/session-start-context.md` (~0.3k tokens) as additional context — the same mechanism superpowers uses to auto-load its skill-use mandate. The injected block routes any non-trivial engineering task into `pstack:poteto-mode` before the first response, lists the direct-entry skills, tells dispatched subagents to ignore it, and defers to explicit user instructions. The full poteto-mode skill still loads only on invoke. `run-hook.cmd` (cross-platform polyglot) and the JSON-emission pattern in `session-start` are adapted from superpowers (MIT; see NOTICE.md and LICENSE-superpowers). Codex is unaffected — it has no plugin hook runtime; invoke poteto-mode by name there.

## 0.9.4 — Sonnet 5 joins the default panels

The multi-model panels (`arena` runners, `architect` runners, `interrogate` reviewers, `how` critics) grow from a triple to a quad: `claude-opus-4-8`, `claude-sonnet-5`, `claude-opus-4-6`, `claude-sonnet-4-6` — both generations in each of two tiers. This also restores upstream's four-way `interrogate` split; the port had been running three reviewers under a "four different models" description. `setup-pstack` adds Sonnet 5 (`claude-sonnet-5`) to the available-family enumeration and to the four panel rows of its default sheet. Single-model delegation defaults stay `claude-opus-4-8`. Touched: `arena`, `architect`, `interrogate`, `how`, `setup-pstack`, `poteto-mode` (`SKILL.md`, `references/plan.md`, `references/codex-tools.md`), and the README substitution-table panel row. The historical Cursor→Claude mapping rows (`composer-2.5-fast`, `gpt-5.x`) are unchanged — they record what the 0.9.2 sync substituted, not current defaults.

## 0.9.3 — dependency declaration removed

`plugin.json` no longer declares `dependencies: [{ "name": "plugin-dev", "marketplace": "claude-plugins-official" }]`, and `marketplace.json` drops the matching `allowCrossMarketplaceDependenciesOn`. The Claude Code desktop app passes every enabled plugin to the CLI as a session-only `--plugin-dir`, which strips marketplace identity (`pstack@inline`); a cross-marketplace dependency can never resolve in that mode, and the loader disables the entire plugin with `dependency-unsatisfied`. Result: pstack loaded in the CLI and the VS Code extension but silently vanished from desktop-app sessions. `optional: true` on a dependency entry passes `claude plugin validate` but is not honored by the loader (tested on 2.1.197). `plugin-dev` is now a documented manual install (README → Dependencies); skill bodies still route skill-authoring to `plugin-dev:skill-development` when it is present.

## Codex port

pstack also ships as a Codex plugin. The skill bodies are not forked or regenerated. The same `skills/` tree serves both runtimes. One mapping file does the Claude-to-Codex translation. That single-mapping-file spine is the same one the official `superpowers` plugin ships for Codex.

pstack diverges from superpowers in one respect, and it is deliberate. superpowers writes its skill prose in tool-neutral language ("dispatch a subagent"), so no skill names a runtime tool and no per-skill note is needed. pstack instead keeps the upstream Claude-native prose intact, to stay in lockstep with upstream sync, and adds a one-line Platform note to each skill that names a Claude primitive. The note points at the mapping. Rewriting 44 upstream skills into neutral language would fork them from upstream and was rejected for that reason.

**Added.**

- `plugins/pstack/.codex-plugin/plugin.json` is the Codex plugin manifest (`skills: ./skills/`), with key-parity to the `superpowers` Codex manifest.
- `.agents/plugins/marketplace.json` is the Codex marketplace manifest at the repo root, sourcing `./plugins/pstack` the way the Claude `.claude-plugin/marketplace.json` does.
- `plugins/pstack/skills/poteto-mode/references/codex-tools.md` is the single Claude to Codex map. It covers tool actions (`Agent` becomes `spawn_agent` / `wait_agent` / `close_agent`, `AskUserQuestion` becomes plain text, the todolist becomes `update_plan`), the `multi_agent` config flag, subagent policy (Codex has no `poteto-agent` type, so dispatch a `spawn_agent` told to read `poteto-mode` first), model slugs (`claude-*` becomes your configured Codex models), the Claude built-ins pstack names (`run`, `verify`, `loop`, `plugin-dev:skill-development`), and the instructions file (`AGENTS.md`).

**Platform notes (pointer-only edits).**

- `skills/poteto-mode/SKILL.md` gained a "Platform Adaptation" section pointing at the mapping.
- `skills/{architect,arena,automate-me,babysit,how,interrogate,reflect,why}/SKILL.md` each gained a one-line Platform note, since each names a Claude tool, a `claude-*` slug, or a Claude built-in. The pure-prose skills (the `principle-*` set, `tdd`, `figure-it-out`, and the cursor-team-kit imports) needed nothing.
- `skills/setup-pstack/SKILL.md` gained a Codex branch. It writes `~/.codex/pstack-models.md` referenced from `~/.codex/AGENTS.md`, using Codex slugs instead of `claude-*`.

**Commands.** The 24 `commands/*.md` files are Codex-compatible as written, no rewrite needed. Codex command discovery reads the `description` frontmatter and the filename and ignores the extra `name` key, and each body (`Invoke the <skill> skill and follow it`) is a valid Codex prompt. They surface as slash commands once the full plugin is installed in Codex. For the symlink-based install, drop the same files into `~/.codex/prompts/` for loose `/name` shortcuts alongside the symlinked skills.

**Deliberately not ported.**

- `agents/poteto-agent.md`. Codex has no `subagent_type`, so ad-hoc subagents are dispatched via `spawn_agent` told to read `poteto-mode` first. The mapping covers this.

**Verified.** Codex discovers the skills and namespaces them under `pstack` (`pstack:poteto-mode` and so on) in a live session. Mapping resolution mid-task and `spawn_agent` fan-out follow the `superpowers` pattern and are worth confirming per session.

**Maintenance.** The open-pstack version string lives in `plugins/pstack/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `plugins/pstack/.codex-plugin/plugin.json`, and the current-version row in `UPSTREAM.md`. A version bump must update all four. `tests/skill-collision-repro.sh` checks that they match. A version bump also needs a `CHANGES.md` section that starts with the version, and the release moves any `Unreleased` entries into it. `scripts/release.py publish` builds the release notes from that section. `.agents/plugins/marketplace.json` carries no version field. The canonical default panel is the `arena runners` row of the setup-pstack first-run sheet. It is copied into the other three panel rows and into `arena`, `architect`, and `interrogate`. Keep those copies grep-identical when models change. The static test reads the panel from that row, and `model-matrix.test.ts` pins its families and checks each effort against the matrix. After a sync that touches `skills/poteto-mode/scripts/`, run `bun install --frozen-lockfile`, `bun run test`, and `bun run typecheck` from that directory. `hooks/session-start-context.md` restates skill one-liners. Re-verify it whenever skill names or descriptions change. The package must not contain a `commands/` layer. Claude Code and Codex load the native `skills/` tree directly, and a command layer duplicates that inventory. The 24 `principle-*` leaves carry `user-invocable: false` to request exclusion from the user picker while `poteto-mode` reads them by path. Claude honors the metadata; Codex 0.149.0 currently does not ([#8](https://github.com/ericlitman/open-pstack/issues/8)). They must not carry `disable-model-invocation`, which would make them unreachable to the model. Re-run the behavioral mode of `tests/skill-collision-repro.sh` after Claude Code upgrades to check both model-initiated and user-initiated native skill invocation.

## 0.9.2 sync (against upstream `e46364b`)

Upstream pstack jumped from `0.1.0` → `0.9.2` between syncs. 30+ commits, including 11 new files.

**New pstack-native skills/playbooks pulled in (Cursor refs in them re-substituted on the way in):**

- `skills/blast-radius/` — find what a change could break beyond the diff.
- `skills/recall/` — reconstruct recent working context. Cursor transcript path (`~/.cursor/projects/<slug>/agent-transcripts/<uuid>/<uuid>.jsonl`) rewritten to Claude Code path (`~/.claude/projects/<encoded-cwd>/<uuid>.jsonl`).
- `skills/setup-pstack/` — model-per-role configuration. Substantially rewritten: original wrote `~/.cursor/rules/pstack-models.mdc` (Cursor's `.mdc` always-applied-rule feature, no Claude Code analog). Replacement writes `~/.claude/pstack-models.md` and instructs the user to add an `@~/.claude/pstack-models.md` include to `~/.claude/CLAUDE.md` so the override sheet loads each session.
- `skills/principle-build-the-lever/`, `skills/principle-sequence-verifiable-units/` — new principles.
- `skills/poteto-mode/playbooks/{hillclimb,pause-safely,refactoring,session-pickup,trace-forensics}.md` — new playbooks.
- `skills/interrogate/references/code-quality-review.md` — new interrogate reference.

**Re-applied substitutions across changed + new content:**

- Bulk pass through 28 files via Python regex covering all entries in the substitution table above.
- Targeted fixes for variants the bulk pass missed:
  - `recall/SKILL.md` line 15 — Cursor transcript path rewrite.
  - `why/SKILL.md` line 100 — MCP discovery wording variant.
  - `poteto-mode/SKILL.md` lines 22–25 — `cursor-team-kit` qualifiers removed; Bugbot triage refs to `babysit`.
  - `reflect/SKILL.md` lines 37, 45, 49 — readonly/agent-mode language; `Task` → `Agent`.
  - `poteto-mode/playbooks/session-pickup.md` line 7 — `agent-transcripts/` path.
  - `poteto-agent.md` description — `generalPurpose` → `general-purpose`.
- Bumped Opus references from `claude-opus-4-7` to `claude-opus-4-8` (current Claude family head).
- Multi-model panels (`arena`, `architect`, `interrogate`, `how` critics, and the `setup-pstack` defaults) had a duplicate `claude-sonnet-4-6` in the third slot. Replaced one with `claude-opus-4-6` so the panel runs three distinct models (`claude-opus-4-8`, `claude-opus-4-6`, `claude-sonnet-4-6`) instead of two — cross-generation diversity inside the opus tier where cross-vendor diversity isn't available.
- All single-subagent delegation defaults bumped from `claude-sonnet-4-6` to `claude-opus-4-8`: `bug-fix`, `feature`, `perf-issue`, `refactoring`, `hillclimb` (the five poteto-mode code-writing playbooks); `how-explorer`, `why-investigators`, `reflect-tooling` (the three multi-subagent dispatches that run the same model in parallel rather than a diverse panel). Setup-pstack override sheet updated to match. Meta-defaults in `poteto-mode/SKILL.md` and `plan.md` rephrased: "default `claude-opus-4-8` for code-writing delegations" replaces the old "claude-sonnet-4-6 for code" wording. Sonnet now appears only in the diverse 3-model panels.

**Command stubs added:** `commands/blast-radius.md`, `commands/recall.md`, `commands/setup-pstack.md`.

**Manifest changes:**

- `plugins/pstack/.claude-plugin/plugin.json` — version `0.1.0` → `0.9.2`; added `displayName: "pstack (Claude Code port)"`.
- `.claude-plugin/marketplace.json` — plugin entry version bumped to `0.9.2`.

**Team-kit imports:** unchanged. The upstream diff showed only `verify-this` (which we didn't import) changed in `cursor-team-kit/skills/`.

**`babysit` skill:** unchanged. Locally authored; not affected by upstream sync.

---

## Substitution table

| Cursor primitive | Replaced with | Notes |
| --- | --- | --- |
| `Task` tool | `Agent` tool | Claude Code's `Agent` tool is the equivalent. |
| `subagent_type: generalPurpose` | `subagent_type: "general-purpose"` | Kebab-case in Claude Code. |
| `subagent_type: "poteto-agent"` | `subagent_type: "poteto-agent"` | Unchanged — this plugin ships that agent. |
| `readonly: true` / `readonly: false` | (dropped; rewritten as "pick a subagent_type that retains MCP access") | Claude Code controls tool/MCP access via subagent_type, not a per-call readonly flag. |
| `AskQuestion` | `AskUserQuestion` | Tool rename; semantics match. |
| Cursor `/loop` (built-in) | Claude Code `loop` skill | 1:1 replacement; available as a built-in skill. |
| Cursor `/babysit` (built-in) | This plugin's `babysit` skill | New Claude Code analog at `skills/babysit/` wrapping `gh` + `loop`. |
| Cursor `/create-skill` (built-in) | `plugin-dev:skill-development` skill | Claude Code's authoring guidance for SKILL.md. |
| `cursor-team-kit` `/deslop` | This plugin's `deslop` skill | Ported in (only team-kit skill imported). |
| `cursor-team-kit` `control-cli` | `run` skill (Claude Code built-in) | Drives CLIs/TUIs. |
| `cursor-team-kit` `control-ui` | `verify` skill (Claude Code built-in, VS Code extension) | Drives UIs (browser/Electron). |
| `~/.cursor/projects/*/` transcripts | `~/.claude/projects/<encoded-cwd>/*.jsonl` | `<encoded-cwd>` is the workspace's working directory with `/` → `-`. |
| Cursor `agent-transcripts/` dir | `~/.claude/projects/<encoded-cwd>/` | Same as above. |
| `.cursor/skills/`, `~/.cursor/skills/`, `~/.cursor/plugins/` | `.claude/skills/`, `~/.claude/skills/`, `~/.claude/plugins/` | Path-only translation. |
| Cursor `mcps/` directory | Tool list at top of system prompt (`mcp__<server>__<name>` prefixed entries), or `.mcp.json`, or `claude mcp list` | Discovery surface differs. |
| Model: `composer-2.5-fast` | `claude-sonnet-4-6` | Fast workhorse Claude. |
| Model: `claude-opus-4-X-thinking-xhigh` | `claude-opus-4-8` (with note "extended thinking" where it appeared in a table) | Claude Code uses model IDs without the Cursor UI suffix; extended thinking is a separate knob. Originally substituted to `4-7`, then bumped to `4-8` to match the current Claude family. |
| Model: `gpt-5.3-codex-high-fast`, `gpt-5.5-high-fast` | `claude-sonnet-4-6`, `claude-haiku-4-5` | Within Claude Code, cross-vendor diversity isn't native. Skills that need a harsher pass now route to the bundled `thermo-nuclear-code-quality-review` skill (imported from cursor-team-kit) as the escape hatch. Different style of pressure (strict maintainability rubric), not vendor diversity. |

## New / imported files

- `skills/babysit/SKILL.md` — Claude Code analog of Cursor's `/babysit`. Wraps `gh pr view` / `gh pr checks` / `gh run view --log-failed` plus the `loop` skill for pacing. Provenance: independently authored; workflow informed by Cursor's public `/babysit` behavior. Not a copy of Cursor's closed-source implementation.
- `commands/babysit.md` — slash command routing to the babysit skill.
- `skills/thermo-nuclear-code-quality-review/SKILL.md` — imported verbatim from `cursor-team-kit`. Used as the harsher-critique escape hatch in `arena`, `interrogate`, `architect`, and `how` (replaces the Cursor-original cross-vendor bridge).
- `commands/thermo-nuclear-code-quality-review.md` — slash command stub.
- `skills/make-pr-easy-to-review/`, `skills/fix-ci/`, `skills/fix-merge-conflicts/`, `skills/get-pr-comments/`, `skills/what-did-i-get-done/` — five more skills imported verbatim from `cursor-team-kit`. Audited for Cursor-specific refs; none found, so no rewiring needed. They use only `gh` and `git` primitives.
- `commands/make-pr-easy-to-review.md`, `commands/fix-ci.md`, `commands/fix-merge-conflicts.md`, `commands/get-pr-comments.md`, `commands/what-did-i-get-done.md` — slash command stubs.
- `.claude-plugin/marketplace.json` — marketplace manifest so the repo is installable via `/plugin marketplace add michael-denyer/pstack-claude`. Declares `allowCrossMarketplaceDependenciesOn: ["claude-plugins-official"]` so the cross-marketplace dependency on `plugin-dev` resolves at install time.
- `plugin.json` `dependencies` — declares `plugin-dev` (from `claude-plugins-official` marketplace) as a required dependency, since the rewiring routes skill-authoring tasks to `plugin-dev:skill-development`.

## Per-skill changes applied

### `skills/poteto-mode/SKILL.md`

- Triggers section: `create-skill` → `plugin-dev:skill-development`; `deslop` "from `cursor-team-kit`" qualifier dropped; `control-cli`/`control-ui` line replaced with `run`/`verify` driver guidance; `Cursor's built-in **babysit**` → this plugin's `babysit`.
- Subagents section: `Task` → `Agent`; `composer-2.5-fast` → `claude-sonnet-4-6`; `claude-opus-4-8-thinking-xhigh` → `claude-opus-4-8`; "agent mode (readonly strips MCP)" → "full tool access (do not pick a subagent_type that strips MCP)".

### `skills/poteto-mode/references/plan.md`

- `AskQuestion` → `AskUserQuestion`.
- `generalPurpose` → `"general-purpose"`; built-in `plan` subagent_type → Claude Code's built-in `Plan` agent; both model slugs updated.
- `create-skill` → `plugin-dev:skill-development`.
- `control-ui` / `control-cli` lines replaced with `verify` / `run` driver skills.
- "Cursor's built-in **babysit** skill" → "the **babysit** skill".

### `skills/poteto-mode/playbooks/`

- `authoring-a-skill.md`: `create-skill` → `plugin-dev:skill-development`.
- `autonomous-run.md`: "Cursor's `/loop` command (a built-in, not a pstack skill)" → "Claude Code's `loop` skill (built-in)".
- `bug-fix.md`, `feature.md`, `perf-issue.md`: `composer-2.5-fast` → `claude-sonnet-4-6`; "control skill" → "driver skill (`run` for CLIs/TUIs, `verify` for UIs)".
- `eval.md`: `agent-transcripts/` + `~/.cursor/projects/*/` → `~/.claude/projects/<encoded-cwd>/*.jsonl`.
- `opening-a-pr.md`: `Task` → `Agent`; "Cursor's built-in **babysit** skill" → "the **babysit** skill".
- `prototype.md`, `runtime-forensics.md`, `visual-parity.md`: "control skill" → "driver skill" with `run`/`verify` explicit.

### `skills/automate-me/SKILL.md`

- Description and body: `create-skill` (6 places) → `plugin-dev:skill-development`.
- `AskQuestion` (2 places) → `AskUserQuestion`.
- `.cursor/skills/` / `~/.cursor/skills/` → `.claude/skills/` / `~/.claude/skills/`.
- `agent-transcripts/` + `~/.cursor/projects/*/` → `~/.claude/projects/<encoded-cwd>/*.jsonl`.

### `skills/reflect/SKILL.md` + `references/*.md`

- Transcript paths → `~/.claude/projects/<encoded-cwd>/*.jsonl`.
- `Task` → `Agent` (in SKILL.md and all three reviewer references).
- `generalPurpose` → `"general-purpose"`; `readonly: false` + "agent mode" → "pick a subagent_type that retains MCP access".
- Model slugs updated (`composer-2.5-fast` → `claude-sonnet-4-6`; `claude-opus-4-8-thinking-xhigh` → `claude-opus-4-8`).
- `create-skill` (3 routing rules) → `plugin-dev:skill-development`.
- Reference files: `.cursor/skills/`, `~/.cursor/skills/`, `~/.cursor/plugins/` → `.claude/...`, `~/.claude/...`.

### `skills/why/SKILL.md`

- MCP discovery: Cursor environment / `mcps/` directory → Claude Code tool list / `.mcp.json` / `claude mcp list`.
- `generalPurpose` → `"general-purpose"`; readonly/agent-mode language → "pick a subagent_type that retains MCP access".
- Model slugs updated.

### `skills/how/SKILL.md`

- `generalPurpose` → `"general-purpose"` (all 4 occurrences).
- `composer-2.5-fast` → `claude-sonnet-4-6` (replace_all).
- `claude-opus-4-8-thinking-xhigh` → `claude-opus-4-8` (replace_all for inline; table cell updated separately).
- Critic model table: GPT slugs → Claude family; added note about bridging to `/gsd-review` for cross-vendor critique.
- `readonly: true` lines dropped from subagent config blocks.

### `skills/interrogate/SKILL.md`

- `Task tool` → `Agent` tool.
- Reviewer model table: `claude-opus-4-8-thinking-xhigh` / `gpt-5.3-codex-high-fast` / `gpt-5.5-high-fast` / `composer-2.5-fast` → Claude family variants.
- `generalPurpose` → `"general-purpose"`; `readonly: true` dropped.
- Added cross-vendor-bridge note (`/gsd-review`).

### `skills/arena/SKILL.md`

- Default 3 runners: GPT/composer slugs → Claude family. Added cross-vendor-bridge note.

### `skills/architect/SKILL.md`

- Phase B runner slugs: GPT/composer → Claude family. Added cross-vendor-bridge note.

### `skills/show-me-your-work/SKILL.md`

- Transcript audit path: `agent-transcripts/` + `~/.cursor/projects/*/` → `~/.claude/projects/<encoded-cwd>/*.jsonl`.

## Deliberately not changed

- **`claude-opus-4-8` model ID.** Already a valid Claude model; no edit needed beyond stripping the Cursor `-thinking-xhigh` UI suffix. Extended thinking is configured separately, not as a model variant.
- **`/loop`, `/deslop`, `/babysit` slash references.** These all resolve in Claude Code now (`loop` is a built-in skill; `deslop` and `babysit` ship in this plugin).
- **`run_in_background: true`.** Claude Code's `Agent` tool supports this — kept as-is.
- **"currently open files, recent edits, the cursor location"** in `why/SKILL.md` (line 59). "Cursor location" here means editor cursor (caret position), not the IDE; generic phrasing, no edit.
- **`poteto-agent` subagent ID.** Plugin ships this agent; references stay.
- **Cursor's `/create-skill` writing style guidance referenced indirectly.** Pointed at `plugin-dev:skill-development` which covers the same ground in Claude Code. If you want stricter parity, also install Anthropic's `superpowers:writing-skills` skill.

## Forking note

This port now diverges from upstream pstack content. To track upstream:

```bash
# diff against the pinned commit
diff -ru /tmp/pstack-src/pstack/skills/ skills/  # caveats: ignores the babysit/ and deslop/ dirs
```

If you want a clean re-port (e.g. when upstream releases v0.2.0), the rebuild recipe is:

1. Copy upstream skills verbatim.
2. Re-apply the substitution table above (most of it is mechanical find/replace).
3. Re-add `skills/babysit/`, `commands/babysit.md`, and the cursor-team-kit `deslop` import.

## Provenance

- Upstream pstack: [cursor/plugins/pstack @ e46364b](https://github.com/cursor/plugins/tree/e46364b8be46000b7df0f260550cd712afbb8d36/pstack) — MIT, (c) 2026 Lauren Tan.
- Upstream deslop: [cursor/plugins/cursor-team-kit/skills/deslop @ e46364b](https://github.com/cursor/plugins/tree/e46364b8be46000b7df0f260550cd712afbb8d36/cursor-team-kit/skills/deslop) — MIT, (c) 2026 Cursor.
- babysit: independently authored; workflow informed by Cursor's public `/babysit` behavior — no code or prose copied.
- Inspected for prior-art decisions: [v1truv1us/ai-eng-system](https://github.com/v1truv1us/ai-eng-system) (namespaces pstack under `pstack/` but keeps Cursor refs intact); [Evan-Kim2028/agent-fleet](https://github.com/Evan-Kim2028/agent-fleet) (vendors pstack under `base-kit/pstack/`, same posture).
