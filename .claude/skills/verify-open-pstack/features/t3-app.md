# T3 app transport

## Configuration

Pass `--t3-app <absolute-config-path>` to `verify.sh run`, and to the parent `verify.sh doctor`, when selected features need the app Agent surface: every Claude feature, the Codex `runner` feature, and `codex:kimi-cliproxy`. The JSON config requires these string fields:

```json
{
  "parentThreadId": "<current coordinating T3 thread id>",
  "baseProviderId": "<existing Claude provider instance id>",
  "model": "<Claude app model for skill cases>",
  "codexProviderId": "<existing Codex provider instance id>",
  "codexModel": "<Codex app model for runner cases>",
  "runnerClaudeModel": "<Claude model for the delegated runner child>",
  "verifyClaudeProviderId": "<permanent Claude verification instance id>",
  "verifyCodexProviderId": "<permanent Codex verification instance id>",
  "launcherDirectory": "<absolute stable directory holding the verification launchers>",
  "settingsPath": "<absolute T3 provider settings path>",
  "logsDirectory": "<absolute T3 native logs directory>"
}
```

Use the live T3 thread, provider ids, settings path, and log directory. Do not guess them or put secrets in this file. Keep it private with the run evidence. The selected daily Claude and Codex provider entries must be enabled, use the expected drivers, and have explicit binaries; the launchers execute those binaries. Providers with account-specific secret environment entries are rejected; use the normal app login arrangement without reading or copying credentials.

The coordinator's normal `HOME`, `USER`, and `LOGNAME` remain intact. Verification runs never edit T3 settings. Claude cases use the existing app login, and the armed launcher adds the arguments that load the exact candidate plugin. Plugin cases use `--setting-sources "" --plugin-dir <candidate-plugin> --strict-mcp-config`. Their fixture paths are absolute; these cases do not redirect T3's inherited starting directory. Run the bounded ordinary-plugin fixture probe after updating the transport and retain its native launch and fixture effects before claiming live readiness. The `project-skill` case alone uses `--setting-sources project --project-config-root <candidate-checkout> --add-dir <candidate-checkout> --strict-mcp-config` so candidate project instructions can load without inheriting the daily workspace's project settings. Probe the explicit binary from the selected Claude provider, rather than a different `claude` on `PATH`. Require the native session's CLI version to match that exact binary and validate native initialization, hooks, MCP inventory, and the candidate Skill root. Unexpected entries or missing native evidence fail closed; the version match alone does not establish compatibility.

For Codex, the T3 app is used for `app-route-1` and `app-route-kimi`. Its armed launcher sets the run-owned `CODEX_HOME`, whose config disables analytics, Apps, and the Data Analytics plugin's `data` MCP server. Disabling the remote catalog or the Data plugin itself does not stop that server on Codex 0.166.0; the run config uses `plugins."data-analytics@openai-curated-remote".mcp_servers.data.enabled = false`. The native Codex MCP inventory requires healthy `t3-code`. It also permits healthy `t3-code-direct` when T3's outgoing `thread/start` registers both names for the same HTTP MCP endpoint, splits out `t3_thread_wait` and `delegate_task` for direct dispatch, hides those direct tools from Code Mode and deferred discovery, and has a matching native reply for this thread. The retained outgoing record contains the request ID and registration check only. Other servers, including built-in connectors, fail verification. The app-route fixture reads installed reference files separately in byte ranges of at most 8192 bytes per shell command. The command must bound stdout itself; the tool output-token limit does not limit the native command record. This avoids T3 truncating a combined guide/catalog read while preserving the rejection of truncated command evidence. Codex recipes outside these two cases use `codex exec --json` from the exact-candidate checkout with the run-owned installation. The `app-route-1` case has the Codex parent dispatch the first T3 lane of the candidate's `judgment and prose` role default, or the `claude:` route given with `--runner-route`, to the Claude verification instance, which carries the same candidate arguments. `runnerClaudeModel` is the required baseline capability. The parent resolves the requested Claude family and effort from its own `orchestrator_capabilities` lookup, filtered to that instance so T3 does not truncate the result; the verifier checks the child's actual model and effort against the coordinator's fresh catalog.

## Selected Kimi route

To qualify the explicitly selected proxy route on the candidate head, run with `--self-test --feature codex:kimi-cliproxy --feature claude:kimi-cliproxy` and include this object in the private T3 config:

```json
{
  "kimiRunner": {
    "providerInstanceId": "<operator-selected existing proxy instance id>",
    "model": "<exact proxy model id>",
    "effort": "high"
  }
}
```

Supply `serviceTier` only if the operator explicitly selected it. Without that field the case expects the catalog default when a tier is advertised, and expects the option to be absent when the model advertises no tier. The case also checks the exact requested effort against the catalog. Configure only a route the operator has authorized. The external `--runner-route kimi:...` still exercises the direct CLI.

Use a Kimi K3 setup effort (`low`, `high` or `max`). Each parent invokes the installed setup skill twice: a read-only role completes one step 5 probe and a writer role is refused before probing. The native trace must show the candidate’s exact Kimi lookup and, for the read-only role, one async plan dispatch with a matching terminal result. The writer case records its refusal and permits no dispatch. Both stop before configuration writes.

For each case, capture a fresh coordinating catalog that includes the verification parent and the selected Kimi instance and exact model. If the unfiltered catalog omits a required model, use a catalog query that includes it. Each candidate runs its own single lookup in its fresh thread.

## Verification instances and launchers

Add two provider instances once in T3 Settings and put their ids in the config: a `claudeAgent` instance and a `codex` instance, each enabled, with binary `<launcherDirectory>/claude` or `<launcherDirectory>/codex`, no launch arguments, and no environment entries. Their ids must differ from the daily providers'. A Claude instance home must be empty or the setup snapshot's config home. Do not select either instance for T3 text generation; while a case is armed, T3 would run `claude -p` with the candidate plugin.

`launcherDirectory` must be a real directory owned by the operator, not group- or world-writable, and used only for these launchers. Write it, and every path in the config, as an absolute path; `~` is not expanded. The verifier checks both launcher names before writing either and refuses to replace a file that lacks its launcher marker. Each daily binary must be an absolute path whose resolved location is outside that directory. Every run takes `lock.json` there, so one run at a time uses the launchers; a lock whose process has exited is taken over. If a reused process id keeps a stale lock alive, or the lock is unreadable, delete `lock.json` once no verification run is active. The run then writes both launchers and checks the instance entries; a missing or changed entry stops it with the exact expected values. The first run on a new machine therefore stops after writing the launchers, so T3 can accept their paths.

A launcher is a generated shell script. Between cases it executes the daily provider's binary unchanged, so T3's background probes and any stray use see an ordinary CLI. For a case, the verifier atomically replaces it with a script that appends `<case id> <driver> <pid>` to the run's private `t3-app/launches.log`, exports the case environment, and executes the real binary with T3's arguments followed by the case arguments. While armed, every T3 launch of that instance gets the case arguments and environment, including T3's own status and capability probes. The verifier restores the pass-through scripts from the binaries it captured at the start of the run as soon as the task reply arrives or the case fails, so a settings change mid-case cannot leave one armed.

The case environment sets `CLAUDE_CODE_PLUGIN_CACHE_DIR` to the run-owned `claude-plugins` directory while keeping the normal app login and `CLAUDE_CONFIG_DIR`. It uses the run-owned isolation environment plus `DO_NOT_TRACK=1`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, the other telemetry opt-outs, and empty `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, and `GITHUB_ENTERPRISE_TOKEN` overrides. Nonempty credential values are rejected before a launcher is armed. The native memory inventory must still pass validation.

Each case retains `<case>.jsonl.launches.log`, an immutable copy of its launch lines. A Claude case and the Codex case with a Claude child need a Claude line with the case id. A Codex case needs a Codex line from this run. These are supporting records only, because T3's probes also launch while a case is armed. The binding is the Claude init plugin inventory and the Codex rollout and skill paths inside this run's `CODEX_HOME`, which only the armed launcher supplies.

T3 keeps an idle Codex app-server, with the home it started with, for about 30 minutes. Cleanup always checks that each run-owned Codex home's `auth.json` is still the symlink to the operator login; a replaced link forbids publication. When this run's app-server is still running, cleanup keeps the home, so token refreshes keep writing through that link, records the process ids and homes in `codex-servers.json` in the launcher directory, and the receipt says the home was kept. The next run refuses to start until that app-server has exited, then removes the kept homes after checking their links again. Wait for T3's idle release, or restart T3. A Codex case served by an older app-server fails with a hint to do the same.

## Agent rendezvous

When the verifier prints that a case awaits `delegate_task`, read `t3-app/pending.json` from the private run root. For each request:

1. Call native `orchestrator_capabilities` after the case starts and before dispatch. Retain its `structuredContent` and capture timestamp for this case. The catalog must identify this coordinating `parentThreadId` and advertise every route named in the request. T3 lists a Claude model’s efforts in the `values` of its `effort` option.
2. Call native `delegate_task` with the request's exact `target` and task text, `clientRequestId: request.id`, `role: "test"`, `mode: "async"`, and `interactionMode: "default"`. Retain its task id. Do not substitute the daily plugin, another provider, or another model.
3. Read `task_status` on completion notification using that task id. Require a terminal result with no pending child runs. A completed result is required for a passing case; failed, cancelled, or interrupted originals are reported only after the same exact request binding succeeds. Then call `t3_thread_read` on that task's child thread with `maxCharsPerItem` above the task's length, and retain its original user request and completed result. For a second run, read activity from `afterPosition: -1` and advance with `nextPosition` until you have `thread.itemCount` distinct items. Keep every item's original position. Either list order is accepted. T3 marks a shortened item `textTruncated`, and a truncated case prompt fails the binding. A summary without native runtime events does not pass.
4. Write the structured reply to a private temporary file beside the exact `responsePath`, then rename it atomically to that path. Include:
   - `requestId` and `capabilities` with the coordinator's capture time in `capturedAt` and `orchestrator_capabilities.structuredContent` in `result`. The receipt must identify this parent, precede the child request, and advertise the selected routes.
     Capture capabilities after the case starts.
   - `status` with `status`, `workState`, `hasPendingChildRuns`, `providerInstanceId`, `model`, `childThreadId`, `childRunId`, `latestTerminalRunId`, and `latestTerminalStatus`.
   - `activity` with the child `thread`, matching `recentRuns`, and the original `user_message` containing the exact task text, with or without T3's standard test-sub-agent prefix.
   - For a delivery, retain both runs with their ordinals, route, timestamps, and statuses. Include the thread's `runCount`, `itemCount`, `pendingRequestCount`, and `pendingBackgroundTasks`, which T3 omits when the list is empty, plus the task's `hasPendingQuestion`, `pendingApproval`, and `waitTimedOut`. Include every activity item with its `position` and `runId`. Preserve the first run's `subagent` item and the second run's `notification`, including their source thread, visibility, status, truncation flag, and text. Keep the child item's `subagentId` and `title` and the notification's `createdBy` and `creationSource`.

Pass through the tool fields as returned. The verifier binds the reply to the exact request and independently collects T3's native provider log.

The recipe must designate a delegated child to accept a delivery run. Both runs must complete on the original verification lane. The lowest position in run 2 must belong to T3's notification for the original run's child. The native dispatch, terminal tool result, exact executed model, and delivery prompt must all identify that child. Run 2 permits only the bound `task_status` call. In a selected Kimi case, Claude may use `orchestrator_capabilities`, `delegate_task`, `task_status`, and `t3_thread_read` in run 1. The verifier checks both native turns before evaluating the fixture assertions.

## Evidence binding

Claude native records must match the exact verification instance id, fresh child thread, `claudeAgent` driver, `claude-agent-sdk.query` protocol, and decoded incoming event timestamps at or after the case start. Codex app records must match the exact instance id, `codex` driver, and `codex.app-server` protocol. The instances are permanent, so records before the case start are excluded from the case evidence rather than rejected. Rotated log files are searched by complete identity, not filename alone. Delegated-task thread ids contain colons and percent escapes; the provider session prefix carries them percent-encoded. T3 replaces a record above about 64 KB with a `truncated` stub. A stub on the Claude case fails it after the raw log is retained; Codex stubs reach the Codex parser, which accepts only a truncated capability listing. The verifier writes raw native records and JSONL before launch, prompt, or parser checks so rejected evidence survives. It retains a binding artifact containing request, structured reply, launcher directory, and session identity, plus the case's launch lines. Invalid timestamps fail closed, as does a second thread that opens or prompts on a verification instance during the case. T3 tears down earlier threads' idle sessions with records such as `query.close` or `thread/unsubscribe`; those do not count, and other threads' records are dropped from the Codex case evidence. The Claude launch must name the launcher as its executable. Claude SDK subagent sessions within the same T3 thread are not additional T3 threads.

Claude's outgoing `prompt.offer` and Codex's first native user message must equal the request task or T3's standard test-sub-agent wrapper. Either form can start with T3's agent provenance stamp followed by exactly one blank line. The stamp must name the coordinating T3 thread or, for the runner's nested Claude session, the Codex thread that delegated it. Claude's native init event must show the pinned candidate plugin path and only that non-builtin plugin. Native Skill evidence must resolve to the exact candidate skill source/body. The native hook and MCP inventories must match the case's permitted configuration. Codex app evidence additionally binds its rollout and native tool calls. If the active rollout is gone, the verifier requires a native archive request and confirmation for the same session after its last completed turn. It then checks the exact filename in the run-owned `archived_sessions` directory and validates the session metadata and turns as usual. An extra native user message is accepted only when it exactly matches a prior async delegate's task id and title plus a later completed `task_status` result for that same child thread, run, provider, model and summary, with no pending question, approval or child. Duplicate or unrelated completion messages fail. The rollout must contain the same ordered user messages, including the completion notification. Fixture assertions remain required. A `task_status` result, completed user item, or assistant summary without these native records and effects is insufficient.

## Cleanup and interruption

Normal completion restores the pass-through launchers before it collects the native log and binding. Cleanup restores them again if a case left them armed. Neither step touches T3 settings.

If the coordinator is interrupted after dispatch, retain the request id and returned task id. Check, wait for, or cancel only that task. The pending-request guard makes cleanup fail until a validated terminal receipt exists, so the run cannot pass. Restoring the launchers leaves already started processes running with the case arguments; anything the task starts afterwards, such as a late Claude child, runs pass-through with daily settings and cannot pass as evidence. Do not remove the run-owned Codex home until the task is terminal. Never cancel unrelated or pre-existing tasks. Keep request, task/thread result, binding, launch lines, native logs, and fixture artifacts for failed or interrupted cases. There is no automatic runtime timeout or task cancellation.
