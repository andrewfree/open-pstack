import { afterEach, expect, test } from 'bun:test';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { save } from './io.ts';
import { capabilityRoutes, launcherScript, nativeMessages, T3App, t3Config, validateAppReply, validateAppTerminalReply, validateClaudeLaunch, validateClaudePrompt, type AppCase } from './t3-app.ts';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const request = { id: 'case-id', parentThreadId: 'parent', target: { providerInstanceId: 'candidate', model: 'claude-haiku-5-5' }, task: 'Apply the candidate skill to fixture A.', responsePath: '/private/evidence/response.json' };
const started = Date.parse('2026-10-14T00:00:00Z');
function reply() {
  return { requestId: request.id,
    status: { status: 'completed', workState: 'result_available', hasPendingChildRuns: false, providerInstanceId: 'candidate', model: request.target.model,
      childThreadId: 'child', childRunId: 'run', latestTerminalRunId: 'run', latestTerminalStatus: 'completed' },
    activity: { thread: { threadId: 'child', parentThreadId: 'parent', relationshipToParent: 'subagent', runCount: 1, activeRunId: null,
      status: 'completed', providerInstanceId: 'candidate', model: request.target.model, latestRunId: 'run' },
      recentRuns: [{ runId: 'run', status: 'completed', requestedAt: '2026-10-14T00:00:01Z', completedAt: '2026-10-14T00:00:02Z' }],
      items: [{ type: 'user_message', runId: 'run', text: `Act as the test sub-agent for this task.\n\n${request.task}` }] } };
}
test('binds the completed original child run to its case and parent', () => {
  expect(validateAppReply(request, reply(), started)).toEqual({ threadId: 'child', providerId: 'candidate', runId: 'run' });
});
for (const [label, mutate] of [
  ['stale case', (r: any) => { r.requestId = 'old'; }],
  ['waiting task', (r: any) => { r.status.status = 'running'; }],
  ['unfinished descendants', (r: any) => { r.status.hasPendingChildRuns = true; }],
  ['other provider', (r: any) => { r.status.providerInstanceId = 'daily'; }],
  ['other model', (r: any) => { r.status.model = 'different'; }],
  ['continued run', (r: any) => { r.status.latestTerminalRunId = 'later-run'; }],
  ['top-level thread', (r: any) => { r.activity.thread.relationshipToParent = null; }],
  ['other parent', (r: any) => { r.activity.thread.parentThreadId = 'different'; }],
  ['reused thread', (r: any) => { r.activity.thread.runCount = 2; }],
  ['stale execution', (r: any) => { r.activity.recentRuns[0].requestedAt = '2026-10-13T00:00:00Z'; }],
  ['summary instead of requested task', (r: any) => { r.activity.items = [{ type: 'assistant_message', runId: 'run', text: request.task }]; }],
] as const) test(`rejects ${label}`, () => {
  const r = reply(); mutate(r); expect(() => validateAppReply(request, r, started)).toThrow();
});
function native(providerId: string, threadId: string, at: string, payload: object, harness = 'claude') {
  return `[${at}] NTIVE: ${JSON.stringify({ provider: harness === 'claude' ? 'claudeAgent' : 'codex', protocol: harness === 'claude' ? 'claude-agent-sdk.query' : 'codex.app-server',
    providerSessionId: `provider-session:provider-instance:${providerId}:${harness === 'claude' ? `thread:${encodeURIComponent(threadId)}:session` : 'shared'}`,
    event: { direction: 'incoming', stage: 'decoded', payload } })}\n`;
}
test('extracts only exact app identity across colliding rotated log files in time order', async () => {
  const root = await mkdtemp(join(tmpdir(), 't3-evidence-')); roots.push(root);
  await writeFile(join(root, 'events.colliding.log'), native('candidate', 'child', '2026-10-14T00:00:03Z', { id: 2 })
    + native('other-provider', 'child', '2026-10-14T00:00:03Z', { id: 'wrong-provider' }));
  await writeFile(join(root, 'events.colliding.log.1'), native('candidate', 'child', '2026-10-14T00:00:02Z', { id: 1 }));
  const found = await nativeMessages(root, { providerId: 'candidate', threadId: 'child' }, started);
  expect(found.native.trim().split('\n').map(line => JSON.parse(line))).toEqual([{ id: 1 }, { id: 2 }]);
  expect(found.raw).not.toContain('wrong-');
});
test('Codex shared servers must match the complete unique provider identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 't3-codex-')); roots.push(root);
  await writeFile(join(root, 'events.colliding.log'), native('candidate', '', '2026-10-14T00:00:03Z', { id: 1 }, 'codex')
    + native('candidate_suffix', '', '2026-10-14T00:00:03Z', { id: 'other' }, 'codex'));
  const found = await nativeMessages(root, { providerId: 'candidate', threadId: 'child' }, started, 'codex');
  expect(found.native.trim()).toBe('{"id":1}');
});
test('rejects a case prompt that T3 truncated in the thread read', () => {
  const r: any = reply(); r.activity.items[0].textTruncated = true;
  expect(() => validateAppReply(request, r, started)).toThrow('maxCharsPerItem');
});
test('binds T3 delegated-task thread ids, whose session prefix is percent-encoded', async () => {
  const root = await mkdtemp(join(tmpdir(), 't3-delegated-')); roots.push(root);
  const threadId = 'thread:delegated-task:command%3Amcp%3Aparent%3Adelegate-task%3Acase';
  await writeFile(join(root, 'events.thread-delegated-task.log'), native('verify-claude', threadId, '2026-10-14T00:00:03Z', { type: 'system', subtype: 'init', session_id: 'sdk' })
    + native('verify-claude', 'thread:delegated-task:command%3Amcp%3Aother', '2026-10-14T00:00:03Z', { type: 'result', session_id: 'other' }));
  const found = await nativeMessages(root, { providerId: 'verify-claude', threadId }, started);
  expect(found.native.trim().split('\n').map(line => JSON.parse(line).session_id)).toEqual(['sdk']);
});
test('a truncated native Claude record fails the case after raw retention, while Codex passes truncated items to its parser', async () => {
  const root = await mkdtemp(join(tmpdir(), 't3-truncated-')); roots.push(root);
  const stub = (line: string) => line.replace('NTIVE: {', 'NTIVE: {"truncated":true,');
  await writeFile(join(root, 'events.claude.log'), native('candidate', 'child', '2026-10-14T00:00:02Z', { type: 'system', subtype: 'init' })
    + stub(native('candidate', 'child', '2026-10-14T00:00:03Z', { truncated: true })));
  const raw = join(root, 'raw.log'), output = join(root, 'native.jsonl');
  await expect(nativeMessages(root, { providerId: 'candidate', threadId: 'child' }, started, 'claude', { raw, native: output })).rejects.toThrow('truncated 1 native Claude record');
  expect(await readFile(raw, 'utf8')).toContain('"truncated":true');
  await writeFile(join(root, 'events.codex.log'), stub(native('verify-codex', '', '2026-10-14T00:00:03Z', { truncated: true, method: 'item/completed', params: { truncated: true } }, 'codex')));
  expect((await nativeMessages(root, { providerId: 'verify-codex', threadId: 'child' }, started, 'codex')).native).toContain('"method":"item/completed"');
});
test('fails closed when only summary or old native evidence exists', async () => {
  const root = await mkdtemp(join(tmpdir(), 't3-stale-')); roots.push(root);
  await writeFile(join(root, 'events.colliding.log'), 'The candidate worked.\n');
  await expect(nativeMessages(root, { providerId: 'candidate', threadId: 'child' }, started)).rejects.toThrow('unavailable');
  await writeFile(join(root, 'events.colliding.log'), native('candidate', 'child', '2026-10-13T00:00:00Z', { id: 1 }));
  await expect(nativeMessages(root, { providerId: 'candidate', threadId: 'child' }, started)).rejects.toThrow('unavailable');
});
test('a permanent Codex instance keeps only this case window and still rejects a second thread in it', async () => {
  const root = await mkdtemp(join(tmpdir(), 't3-window-')); roots.push(root);
  const codex = (thread: string, at: string, id: string, method = 'turn/started') => native('verify-codex', '', at, { id, method, params: { threadId: thread } }, 'codex');
  await writeFile(join(root, 'events.shared.log'), '[2026-10-13T23:58:00Z] NTIVE: {"providerSessionId":"provider-session:provider-instance:verify-codex:shared",truncated\n'
    + codex('earlier-case', '2026-10-13T23:59:00Z', 'old') + codex('this-case', '2026-10-14T00:00:03Z', 'new'));
  const found = await nativeMessages(root, { providerId: 'verify-codex', threadId: 'child' }, started, 'codex');
  expect(found.native.trim().split('\n').map(line => JSON.parse(line).id)).toEqual(['new']);
  expect(found.raw).not.toContain('earlier-case');
  await writeFile(join(root, 'events.shared.log'), codex('this-case', '2026-10-14T00:00:03Z', 'new') + codex('earlier-case', '2026-10-14T00:00:04Z', 'idle teardown', 'thread/status/changed')
    + native('verify-codex', '', '2026-10-14T00:00:05Z', { id: 'no thread', method: 'account/updated' }, 'codex'));
  expect((await nativeMessages(root, { providerId: 'verify-codex', threadId: 'child' }, started, 'codex')).native.trim().split('\n').map(line => JSON.parse(line).id)).toEqual(['new', 'no thread']);
  await writeFile(join(root, 'events.shared.log'), codex('this-case', '2026-10-14T00:00:03Z', 'new') + codex('intruder', '2026-10-14T00:00:04Z', 'other', 'thread/started'));
  await expect(nativeMessages(root, { providerId: 'verify-codex', threadId: 'child' }, started, 'codex')).rejects.toThrow('extra thread');
});
test('an earlier Claude thread torn down during the case is ignored, but a second opening still fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 't3-teardown-')); roots.push(root);
  const outgoing = (thread: string, payload: object) => `[2026-10-14T00:00:03Z] NTIVE: ${JSON.stringify({ provider: 'claudeAgent', protocol: 'claude-agent-sdk.query',
    providerSessionId: `provider-session:provider-instance:verify-claude:thread:${thread}:sdk`, event: { direction: 'outgoing', stage: 'decoded', payload } })}\n`;
  const opening = native('verify-claude', 'child', '2026-10-14T00:00:02Z', JSON.parse(init));
  await writeFile(join(root, 'events.claude.log'), opening + outgoing('earlier-case', { type: 'query.close' }));
  expect((await nativeMessages(root, { providerId: 'verify-claude', threadId: 'child' }, started)).native).toContain('sdk-session');
  await writeFile(join(root, 'events.claude.log'), opening + outgoing('intruder', { type: 'query.open', options: {} }));
  await expect(nativeMessages(root, { providerId: 'verify-claude', threadId: 'child' }, started)).rejects.toThrow('extra thread');
});
test('requires explicit app routes and discovered absolute state paths', () => {
  const config = { parentThreadId: 'parent', baseProviderId: 'claude', model: 'haiku', codexProviderId: 'codex', codexModel: 'luna', runnerClaudeModel: 'opus',
    verifyClaudeProviderId: 'verify-claude', verifyCodexProviderId: 'verify-codex', launcherDirectory: '/state/launchers', settingsPath: '/app/settings.json', logsDirectory: '/app/logs' };
  expect(t3Config(config)).toEqual(config);
  expect(() => t3Config({ ...config, settingsPath: 'relative' })).toThrow();
  expect(() => t3Config({ ...config, launcherDirectory: 'launchers' })).toThrow('launcherDirectory');
  expect(() => t3Config({ ...config, codexProviderId: '' })).toThrow();
  expect(() => t3Config({ ...config, verifyCodexProviderId: '' })).toThrow();
  expect(() => t3Config({ ...config, verifyClaudeProviderId: 'claude' })).toThrow('must differ');
  expect(() => t3Config({ ...config, verifyCodexProviderId: 'verify-claude' })).toThrow('must differ');
});

function capabilities() {
  return { ...reply(), capabilities: { capturedAt: '2026-10-14T00:00:00.500Z', result: { parentThreadId: 'parent', providers: [
    { providerInstanceId: 'candidate', canRunChildTask: true, models: [{ id: request.target.model, options: [{ id: 'effort', values: ['max'], default: 'medium' }] }] },
  ] } } };
}
test('binds live route selection to the coordinator before the delegated run', () => {
  expect(capabilityRoutes(request, capabilities(), started)).toEqual([{ ...request.target, efforts: ['max'] }]);
});
test('reuses the coordinator discovery for a later case without accepting an earlier child run', () => {
  const first = capabilities(), later = capabilities();
  first.capabilities.capturedAt = '2026-10-13T23:59:00Z';
  later.capabilities = first.capabilities;
  later.activity.recentRuns[0]!.requestedAt = '2026-10-14T00:02:01Z';
  later.activity.recentRuns[0]!.completedAt = '2026-10-14T00:02:02Z';
  const laterStarted = Date.parse('2026-10-14T00:02:00Z');
  expect(capabilityRoutes(request, first, started)).toEqual(capabilityRoutes(request, later, laterStarted));
  expect(validateAppReply(request, later, laterStarted)).toEqual({ threadId: 'child', providerId: 'candidate', runId: 'run' });
  expect(() => capabilityRoutes(request, first, laterStarted)).toThrow();
  expect(() => validateAppReply(request, first, laterStarted)).toThrow('predates this case');
});
for (const [name, mutate] of [
  ['invalid catalog timestamp', (r: any) => { r.capabilities.capturedAt = 'not-a-timestamp'; }],
  ['missing catalog timestamp', (r: any) => { delete r.capabilities.capturedAt; }],
  ['post-run catalog', (r: any) => { r.capabilities.capturedAt = '2026-10-14T00:00:02Z'; }],
  ['different coordinator', (r: any) => { r.capabilities.result.parentThreadId = 'other'; }],
  ['disabled provider', (r: any) => { r.capabilities.result.providers[0].canRunChildTask = false; }],
  ['missing model', (r: any) => { r.capabilities.result.providers[0].models = []; }],
] as const) test(`rejects ${name}`, () => {
  const r = capabilities(); mutate(r); expect(() => capabilityRoutes(request, r, started)).toThrow();
});
test('requires the nested runner target in the same live catalog', () => {
  expect(() => capabilityRoutes({ ...request, runnerTarget: { providerInstanceId: 'absent', model: 'opus' } }, capabilities(), started)).toThrow();
});
const init = JSON.stringify({ type: 'system', subtype: 'init', session_id: 'sdk-session', cwd: '/inherited' });
const launch = () => [{ type: 'query.open', options: { sessionId: 'sdk-session', cwd: '/inherited', model: 'haiku',
  pathToClaudeCodeExecutable: '/bin/claude', tools: { preset: 'claude_code' }, hasExtraArgs: true, hasEnvironment: true, hasMcpServers: true } }];
test('requires an app query launch matching the native init and selected binary/model', () => {
  expect(() => validateClaudeLaunch(init, launch(), 'haiku', '/bin/claude')).not.toThrow();
  expect(() => validateClaudeLaunch(init, [], 'haiku', '/bin/claude')).toThrow();
  expect(() => validateClaudeLaunch(init, [...launch(), ...launch()], 'haiku', '/bin/claude')).toThrow();
  expect(() => validateClaudeLaunch(init, launch(), 'other', '/bin/claude')).toThrow();
  expect(() => validateClaudeLaunch(init, launch(), 'haiku', '/bin/other')).toThrow();
  const wrong = launch(); wrong[0]!.options.cwd = '/candidate';
  expect(() => validateClaudeLaunch(init, wrong, 'haiku', '/bin/claude')).toThrow();
  const plain = launch(); plain[0]!.options.hasExtraArgs = false;
  expect(() => validateClaudeLaunch(init, plain, 'haiku', '/bin/claude')).not.toThrow();
});

test('failed and cancelled original tasks are bound before their status is reported', () => {
  for (const status of ['failed', 'cancelled', 'interrupted'] as const) {
    const r = reply(); r.status.status = status; r.status.latestTerminalStatus = status;
    r.activity.thread.status = status; r.activity.recentRuns[0]!.status = status;
    expect(validateAppTerminalReply(request, r, started)).toEqual({ threadId: 'child', providerId: 'candidate', runId: 'run' });
    expect(() => validateAppReply(request, r, started)).toThrow();
    r.status.hasPendingChildRuns = true;
    expect(() => validateAppTerminalReply(request, r, started)).toThrow();
  }
});
test('rejects extra T3 threads and preserves raw records before rejecting them', async () => {
  const root = await mkdtemp(join(tmpdir(), 't3-threads-')); roots.push(root);
  await writeFile(join(root, 'events.provider.log'), native('candidate', 'child', '2026-10-14T00:00:03Z', { id: 1, type: 'system', subtype: 'init' })
    + native('candidate', 'other-child', '2026-10-14T00:00:03Z', { id: 2, type: 'system', subtype: 'init' }));
  const raw = join(root, 'retained.log'), output = join(root, 'retained.jsonl');
  await expect(nativeMessages(root, { providerId: 'candidate', threadId: 'child' }, started, 'claude', { raw, native: output })).rejects.toThrow('extra thread');
  expect(await readFile(raw, 'utf8')).toContain('other-child');
  expect(await readFile(output, 'utf8')).toBe('{"id":1,"type":"system","subtype":"init"}\n');
});
test('requires exactly the logged native Claude user prompt, including the app test wrapper', () => {
  const offer = (text: unknown) => [{ type: 'prompt.offer', message: { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: text } } }];
  expect(() => validateClaudePrompt(offer(request.task), request.task)).not.toThrow();
  expect(() => validateClaudePrompt(offer(`Act as the test sub-agent for this task.\n\n${request.task}`), request.task)).not.toThrow();
  expect(() => validateClaudePrompt(offer([{ type: 'text', text: request.task }]), request.task)).not.toThrow();
  for (const offers of [[], offer('different task'), [...offer(request.task), ...offer(request.task)], offer(undefined)]) {
    expect(() => validateClaudePrompt(offers, request.task)).toThrow('exact case');
  }
  expect(() => validateClaudePrompt(offer(undefined), undefined)).toThrow();
});
test('keeps every eligible nested Claude model and effort from the coordinating catalog', () => {
  const r = capabilities();
  r.capabilities.result.providers.push({ providerInstanceId: 'child-provider', canRunChildTask: true, models: [
    { id: 'opus-current', options: [{ id: 'effort', values: ['max'], default: 'medium' }] },
    { id: 'haiku-current', options: [{ id: 'effort', values: ['low', 'max'], default: 'medium' }] },
  ] });
  expect(capabilityRoutes({ ...request, runnerTarget: { providerInstanceId: 'child-provider', model: 'opus-current' } }, r, started)).toEqual([
    { ...request.target, efforts: ['max'] },
    { providerInstanceId: 'child-provider', model: 'opus-current', efforts: ['max'] },
    { providerInstanceId: 'child-provider', model: 'haiku-current', efforts: ['low', 'max'] },
  ]);
});

test('a launcher records itself, exports the case environment and appends case arguments after T3 arguments', async () => {
  const root = await mkdtemp(join(tmpdir(), 't3-launcher-')); roots.push(root);
  const real = join(root, 'real'), launcher = join(root, 'launcher'), receipt = join(root, 'launches.log');
  await writeFile(real, `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(join(root, 'args'))}\nprintf '%s\\n' "$PSTACK_PROBE" > ${JSON.stringify(join(root, 'env'))}\n`, { mode: 0o700 });
  await writeFile(launcher, launcherScript({ real, env: { PSTACK_PROBE: "it's quoted" }, args: ['--setting-sources', '', '--plugin-dir', '/plugin dir'], receipt: { path: receipt, label: 'case claude' } }), { mode: 0o700 });
  const child = Bun.spawn([launcher, '--model', 'opus'], { stdout: 'ignore', stderr: 'ignore' });
  expect(await child.exited).toBe(0);
  expect(await readFile(join(root, 'args'), 'utf8')).toBe('--model\nopus\n--setting-sources\n\n--plugin-dir\n/plugin dir\n');
  expect(await readFile(join(root, 'env'), 'utf8')).toBe("it's quoted\n");
  expect(await readFile(receipt, 'utf8')).toBe(`case claude ${child.pid}\n`);
  expect(launcherScript({ real })).toBe(`#!/bin/sh\n# pstack-verify launcher\nexec '${real}' "$@"\n`);
  expect(() => launcherScript({ real, env: { 'BAD NAME': 'x' } })).toThrow('environment name');
});

const HOOK_CONTEXT = '<EXTREMELY_IMPORTANT>\nYou have pstack.\n</EXTREMELY_IMPORTANT>\n';
const candidateSession = (pluginRoot: string, model: string) => [
  { type: 'system', subtype: 'hook_started', hook_id: 'startup', hook_name: 'SessionStart:startup', hook_event: 'SessionStart' },
  { type: 'system', subtype: 'hook_response', hook_id: 'startup', hook_name: 'SessionStart:startup', hook_event: 'SessionStart', output: HOOK_CONTEXT, stdout: HOOK_CONTEXT, stderr: '', exit_code: 0, outcome: 'success' },
  { ...JSON.parse(init), model, claude_code_version: '2.1.310', analytics_disabled: true, agents: [], mcp_servers: [{ name: 't3-code', source: 'dynamic', status: 'connected' }],
    plugins: [{ name: 'pstack', path: pluginRoot, source: 'pstack@inline' }] },
  { type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', result: 'done' },
].map(event => ({ session_id: 'sdk-session', ...event }));
async function fakeApp(replace?: (from: string, to: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 't3-launchers-')); roots.push(root);
  const settingsPath = join(root, 'settings.json'), logsDirectory = join(root, 'logs'), launcherDirectory = join(root, 'launchers');
  await mkdir(logsDirectory);
  const settings = { uiPreference: 'original', providerInstances: {
    claude: { driver: 'claudeAgent', enabled: true, config: { binaryPath: '/usr/bin/true', homePath: '' }, environment: [] },
    codex: { driver: 'codex', enabled: true, config: { binaryPath: '/usr/bin/true', homePath: '' }, environment: [] },
    verify_claude: { driver: 'claudeAgent', enabled: true, config: { binaryPath: join(launcherDirectory, 'claude'), homePath: '' }, environment: [] },
    verify_codex: { driver: 'codex', enabled: true, config: { binaryPath: join(launcherDirectory, 'codex'), homePath: '' }, environment: [] },
  } };
  await writeFile(settingsPath, JSON.stringify(settings));
  const config = { parentThreadId: 'parent', baseProviderId: 'claude', model: 'haiku', codexProviderId: 'codex', codexModel: 'luna', runnerClaudeModel: 'opus',
    verifyClaudeProviderId: 'verify_claude', verifyCodexProviderId: 'verify_codex', launcherDirectory, settingsPath, logsDirectory };
  const app = new T3App(config, root, replace), pluginRoot = join(root, 'plugin');
  await mkdir(join(pluginRoot, 'hooks'), { recursive: true }); await mkdir(join(root, 'candidate'));
  await writeFile(join(pluginRoot, 'hooks/hooks.json'), JSON.stringify({ hooks: { SessionStart: [{ matcher: 'startup|clear|compact', hooks: [{ type: 'command', command: '"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd" session-start', async: false }] }] } }));
  await writeFile(join(pluginRoot, 'hooks/session-start-context.md'), HOOK_CONTEXT);
  const c: AppCase = { harness: 'claude', pluginRoot, workspace: join(root, 'candidate'), fixture: join(root, 'fixture'), prompt: 'Test a pinned candidate skill.',
    env: { HOME: root, USER: 'operator', LOGNAME: 'operator', CODEX_HOME: join(root, 'codex'), GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '' },
    stdout: join(root, 'stdout.jsonl'), stderr: join(root, 'stderr'), started, cliVersion: '2.1.310 (Claude Code)', writePolicy: { home: root, files: [], directories: [] } };
  return { root, settingsPath, logsDirectory, launcherDirectory, app, c, config };
}
async function preparedApp() {
  const a = await fakeApp(); await a.app.prepare(); return a;
}
async function json(path: string): Promise<any> { return JSON.parse(await readFile(path, 'utf8')); }
async function pending(root: string, previousId?: string): Promise<any> {
  for (let i = 0; i < 600; i++) {
    try { const value = await json(join(root, 't3-app', 'pending.json')); if (value.id !== previousId) return value; }
    catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error; }
    await Bun.sleep(5);
  }
  throw new Error('Test coordinator did not receive pending.json');
}
async function spawnLauncher(a: Awaited<ReturnType<typeof fakeApp>>, driver: 'claude' | 'codex') {
  expect(await Bun.spawn([join(a.launcherDirectory, driver), '--version'], { stdout: 'ignore', stderr: 'ignore' }).exited).toBe(0);
}
async function answerCase(a: Awaited<ReturnType<typeof fakeApp>>, { terminal = 'completed', validLaunch = true, launched = ['claude'] as ('claude' | 'codex')[], previousId = undefined as string | undefined,
  codexEvent = { id: 'codex-native-result' } as object, runnerCatalog = false } = {}) {
  const request = await pending(a.root, previousId);
  for (const driver of launched) await spawnLauncher(a, driver);
  const r = reply(); r.requestId = request.id;
  r.status.providerInstanceId = request.target.providerInstanceId; r.status.model = request.target.model;
  r.status.status = terminal; r.status.latestTerminalStatus = terminal;
  r.activity.thread.providerInstanceId = request.target.providerInstanceId; r.activity.thread.model = request.target.model; r.activity.thread.status = terminal;
  r.activity.recentRuns[0]!.status = terminal;
  r.activity.items[0]!.text = request.task;
  const outgoing = (payload: object) => `[2026-10-14T00:00:01Z] NTIVE: ${JSON.stringify({ provider: 'claudeAgent', protocol: 'claude-agent-sdk.query',
    providerSessionId: `provider-session:provider-instance:${request.target.providerInstanceId}:thread:child:sdk`, event: { direction: 'outgoing', stage: 'decoded', payload } })}\n`;
  const claudeLog = outgoing({ type: 'query.open', options: { ...launch()[0]!.options, pathToClaudeCodeExecutable: join(a.launcherDirectory, 'claude'), model: validLaunch ? request.target.model : 'wrong-model' } })
    + outgoing({ type: 'prompt.offer', message: { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: request.task } } })
    + candidateSession(a.c.pluginRoot, request.target.model).map(event => native(request.target.providerInstanceId, 'child', '2026-10-14T00:00:02Z', event)).join('');
  await writeFile(join(a.logsDirectory, 'events.case.log'), a.c.harness === 'claude' ? claudeLog : native(request.target.providerInstanceId, 'child', '2026-10-14T00:00:02Z', codexEvent, 'codex'));
  await save(request.responsePath, { ...r, capabilities: { capturedAt: '2026-10-14T00:00:00.500Z', result: { parentThreadId: 'parent', providers: [
    { providerInstanceId: request.target.providerInstanceId, canRunChildTask: true, models: [{ id: request.target.model, options: [] }] },
    ...runnerCatalog ? [{ providerInstanceId: 'verify_claude', canRunChildTask: true, models: [{ id: 'opus', options: [{ id: 'effort', values: ['max'], default: 'medium' }] }] }] : [],
  ] } } });
  return request;
}
const idle = (a: Awaited<ReturnType<typeof fakeApp>>) => Promise.all(['claude', 'codex'].map(driver => readFile(join(a.launcherDirectory, driver), 'utf8')));
const passThrough = [launcherScript({ real: '/usr/bin/true' }), launcherScript({ real: '/usr/bin/true' })];

async function poolApp() {
  const a = await fakeApp(), wrapper = join(a.root, 'account-launcher');
  await writeFile(wrapper, `#!/bin/sh\nprintf '%s\\n' "$@" > '${join(a.root, 'pool-args')}'\nprintf '%s' "$ANTHROPIC_API_KEY" > '${join(a.root, 'pool-inherited-key')}'\n`, { mode: 0o700 });
  const environment = [
    { name: 'CLIPROXY_CLAUDE_ROUTE', value: 'shared-pool', sensitive: false },
    { name: 'CLIPROXY_ACCOUNT_PREFIX', value: '', sensitive: false },
    { name: 'CLIPROXY_BASE_URL', value: 'http://127.0.0.1:8317', sensitive: false },
    { name: 'CLIPROXY_CLAUDE_BINARY', value: '/usr/bin/true', sensitive: false },
    { name: 'ANTHROPIC_API_KEY', value: '', sensitive: true, valueRedacted: true },
    { name: 'ANTHROPIC_AUTH_TOKEN', value: '', sensitive: false },
    { name: 'CLAUDE_CODE_OAUTH_TOKEN', value: '', sensitive: false },
    { name: 'DO_NOT_TRACK', value: '1', sensitive: false },
  ];
  const settings = await json(a.settingsPath);
  settings.providerInstances.pool = { driver: 'claudeAgent', enabled: true, config: { binaryPath: wrapper }, environment };
  settings.providerInstances.verify_claude.environment = structuredClone(environment);
  await writeFile(a.settingsPath, JSON.stringify(settings));
  const config = { ...a.config, claudePoolProviderId: 'pool' };
  return { ...a, app: new T3App(config, a.root), config, wrapper };
}

test('managed Claude pool uses the dedicated launcher without serializing its inherited credential', async () => {
  const a = await poolApp(), before = await readFile(a.settingsPath, 'utf8');
  const wrapper = await realpath(a.wrapper);
  await a.app.prepare();
  expect(await a.app.claudeBinaryPath()).toBe('/usr/bin/true');
  const work = a.app.record(a.c);
  const request = await pending(a.root);
  const armed = await readFile(join(a.launcherDirectory, 'claude'), 'utf8');
  const child = Bun.spawn([join(a.launcherDirectory, 'claude'), '--model', 'haiku'], {
    env: { ...process.env, ANTHROPIC_API_KEY: 'synthetic-inherited-key' }, stdout: 'ignore', stderr: 'ignore',
  });
  expect(await child.exited).toBe(0);
  await answerCase(a, { launched: [] });
  const result = await work;
  const binding = await readFile(a.c.stdout + '.t3-binding.json', 'utf8');
  expect(armed).toContain(`exec '${wrapper}'`);
  expect(armed).not.toContain('ANTHROPIC_API_KEY');
  expect(armed).not.toContain('synthetic-inherited-key');
  expect(binding).not.toContain('synthetic-inherited-key');
  expect(binding).not.toContain('valueRedacted');
  expect(JSON.parse(binding).claudePool).toMatchObject({ providerInstanceId: 'pool', origin: 'http://127.0.0.1:8317', route: 'shared-pool' });
  expect(await readFile(join(a.root, 'pool-inherited-key'), 'utf8')).toBe('synthetic-inherited-key');
  expect(await readFile(join(a.root, 'pool-args'), 'utf8')).toContain(`--model\nhaiku\n--setting-sources\n\n--plugin-dir\n${a.c.pluginRoot}\n--strict-mcp-config\n`);
  expect(result.record.harness).toBe('claude');
  await a.app.cleanup();
  expect(await readFile(a.settingsPath, 'utf8')).toBe(before);
  expect((await idle(a))[0]).toBe(launcherScript({ real: wrapper }));
  expect((await readdir(a.launcherDirectory)).filter(name => name.endsWith('.blocked'))).toEqual([]);
  expect(request.target.providerInstanceId).toBe('verify_claude');
});

test('pool source, endpoint, binary and managed credential metadata must agree before arming', async () => {
  const a = await poolApp(), original = await json(a.settingsPath);
  for (const [name, edit] of [
    ['plaintext key', (s: any) => { s.providerInstances.verify_claude.environment[4].value = 'synthetic-plaintext'; }],
    ['unredacted key', (s: any) => { s.providerInstances.pool.environment[4].valueRedacted = false; }],
    ['extra field', (s: any) => { s.providerInstances.verify_claude.environment.push({ name: 'OTHER_KEY', value: '', sensitive: true }); }],
    ['named account', (s: any) => { s.providerInstances.pool.environment[1].value = 't3-gmail'; }],
    ['endpoint drift', (s: any) => { s.providerInstances.verify_claude.environment[2].value = 'http://other-host:8317'; }],
    ['embedded URL credential', (s: any) => { s.providerInstances.pool.environment[2].value = 'http://user:password@localhost:8317'; }],
    ['auth token override', (s: any) => { s.providerInstances.verify_claude.environment[5].value = 'synthetic-token'; }],
    ['OAuth override', (s: any) => { s.providerInstances.verify_claude.environment[6].value = 'synthetic-token'; }],
    ['different real binary', (s: any) => { s.providerInstances.pool.environment[3].value = '/usr/bin/false'; }],
    ['duplicate entry', (s: any) => { s.providerInstances.pool.environment.push(s.providerInstances.pool.environment[0]); }],
  ] as const) {
    const changed = structuredClone(original); edit(changed);
    await writeFile(a.settingsPath, JSON.stringify(changed));
    await expect(a.app.prepare()).rejects.toThrow('Claude pool');
    expect(await Bun.file(join(a.root, 't3-app', 'pending.json')).exists()).toBe(false);
  }
});

test('pool routing drift after preparation fails before a case is pending', async () => {
  const a = await poolApp(); await a.app.prepare();
  const settings = await json(a.settingsPath);
  for (const id of ['pool', 'verify_claude']) settings.providerInstances[id].environment[2].value = 'http://other-host:8317';
  await writeFile(a.settingsPath, JSON.stringify(settings));
  await expect(a.app.record(a.c)).rejects.toThrow('Claude pool changed');
  expect(await Bun.file(join(a.root, 't3-app', 'pending.json')).exists()).toBe(false);
  await a.app.cleanup();
});

test('pool changes during a case fail after disarming and before a binding is saved', async () => {
  const a = await poolApp(); await a.app.prepare();
  const work = a.app.record(a.c).catch((error: unknown) => error);
  await pending(a.root);
  const settings = await json(a.settingsPath);
  for (const id of ['pool', 'verify_claude']) settings.providerInstances[id].environment[2].value = 'http://other-host:8317';
  await writeFile(a.settingsPath, JSON.stringify(settings));
  await answerCase(a);
  const failure = await work;
  expect(failure).toBeInstanceOf(Error);
  if (failure instanceof Error) expect(failure.message).toContain('Claude pool changed');
  expect(await Bun.file(a.c.stdout + '.t3-binding.json').exists()).toBe(false);
  expect((await idle(a))[0]).toBe(launcherScript({ real: await realpath(a.wrapper) }));
  await a.app.cleanup();
});

test('an unprovisioned pool verification profile fails the binary preflight without reading credentials', async () => {
  const a = await poolApp(), settings = await json(a.settingsPath);
  settings.providerInstances.verify_claude.environment = [];
  await writeFile(a.settingsPath, JSON.stringify(settings));
  await expect(a.app.claudeBinaryPath()).rejects.toThrow('provisioned T3-managed redacted client key');
  expect(await Bun.file(join(a.root, 't3-app', 'pending.json')).exists()).toBe(false);
});

test('case environments cannot override a managed pool route or credential', async () => {
  const a = await poolApp(); await a.app.prepare();
  for (const name of ['CLIPROXY_BASE_URL', 'CLIPROXY_CLAUDE_ROUTE', 'CLIPROXY_ACCOUNT_PREFIX',
    'CLIPROXY_CLAUDE_BINARY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) {
    await expect(a.app.record({ ...a.c, env: { ...a.c.env, [name]: '' } })).rejects.toThrow('must come from T3');
    expect(await Bun.file(join(a.root, 't3-app', 'pending.json')).exists()).toBe(false);
  }
  await a.app.cleanup();
});

test('optional pool provider ID is nonempty and distinct from all harness providers', async () => {
  const a = await fakeApp();
  for (const id of ['', 4, a.config.baseProviderId, a.config.verifyClaudeProviderId]) {
    expect(() => t3Config({ ...a.config, claudePoolProviderId: id })).toThrow();
  }
});

test('verification child disables background updates without changing provider settings or its caller', async () => {
  const a = await fakeApp(), real = join(a.root, 'claude-probe');
  await writeFile(real, '#!/bin/sh\nprintf \'%s\\n\' "$DISABLE_AUTOUPDATER" "${FORCE_AUTOUPDATE_PLUGINS-unset}"\n', { mode: 0o700 });
  const settings = await json(a.settingsPath);
  settings.providerInstances.claude.config.binaryPath = real;
  await writeFile(a.settingsPath, JSON.stringify(settings));
  const before = await readFile(a.settingsPath, 'utf8');
  const caller = { ...process.env, DISABLE_AUTOUPDATER: '0', FORCE_AUTOUPDATE_PLUGINS: '1' };
  a.c.env = { ...a.c.env, DISABLE_AUTOUPDATER: '0', FORCE_AUTOUPDATE_PLUGINS: '1' };
  await a.app.prepare();
  const work = a.app.record(a.c);
  await pending(a.root);
  const child = Bun.spawn([join(a.launcherDirectory, 'claude')], { env: caller, stdout: 'pipe', stderr: 'pipe' });
  const output = await new Response(child.stdout).text(), exitCode = await child.exited;
  await answerCase(a, { launched: [] });
  await work;
  await a.app.cleanup();
  expect(exitCode).toBe(0);
  expect(output).toBe('1\n\n');
  expect(caller.DISABLE_AUTOUPDATER).toBe('0');
  expect(caller.FORCE_AUTOUPDATE_PLUGINS).toBe('1');
  expect(await readFile(a.settingsPath, 'utf8')).toBe(before);
  expect(await readFile(join(a.launcherDirectory, 'claude'), 'utf8')).toBe(launcherScript({ real }));
});

test('sequential cases arm candidate launchers and restore pass-through without editing T3 settings', async () => {
  const a = await fakeApp(), before = await readFile(a.settingsPath, 'utf8');
  await expect(a.app.record(a.c)).rejects.toThrow('Prepare the T3 verification launchers');
  await a.app.prepare();
  expect(await idle(a)).toEqual(passThrough);
  const evidence: Record<string, string> = {};
  expect(a.app.settingsPath).toBe(a.settingsPath);
  expect(await a.app.claudeBinaryPath()).toBe('/usr/bin/true');
  let previous: string | undefined;
  for (let i = 0; i < 2; i++) {
    const work = a.app.record({ ...a.c, started: started + i * 750, stdout: join(a.root, `stdout-${i}.jsonl`), stderr: join(a.root, `stderr-${i}`) });
    const request = await pending(a.root, previous);
    expect(request.target.providerInstanceId).toBe('verify_claude');
    const armed = await readFile(join(a.launcherDirectory, 'claude'), 'utf8');
    for (const part of [`'--plugin-dir' '${a.c.pluginRoot}' '--strict-mcp-config'`, `'${request.id} claude'`, "export CLAUDE_CODE_DISABLE_AUTO_MEMORY='1'", "export GH_TOKEN=''", "export DO_NOT_TRACK='1'"]) expect(armed).toContain(part);
    expect(await json(join(a.root, 't3-app', 'state.json'))).toEqual({ pendingCase: request.id, armedLaunchers: true });
    await answerCase(a, { previousId: previous });
    const result = await work;
    expect(result.record).toMatchObject({ harness: 'claude', skills: [], commands: [], tools: [], context: [HOOK_CONTEXT] });
    expect(result.evidence.some(path => path.endsWith('launches.log') && !path.endsWith('.jsonl.launches.log'))).toBe(false);
    for (const path of result.evidence) evidence[path] = await readFile(path, 'utf8');
    expect(await idle(a)).toEqual(passThrough);
    previous = request.id;
  }
  for (const [path, bytes] of Object.entries(evidence)) expect(await readFile(path, 'utf8')).toBe(bytes);
  expect(await readdir(a.launcherDirectory)).toContain('lock.json');
  await a.app.cleanup();
  expect(await readdir(a.launcherDirectory)).not.toContain('lock.json');
  expect(await readFile(a.settingsPath, 'utf8')).toBe(before);
  expect((await readFile(join(a.root, 't3-app', 'launches.log'), 'utf8')).trim().split('\n')).toHaveLength(2);
  expect(await json(join(a.root, 't3-app', 'state.json'))).toEqual({ pendingCase: null, armedLaunchers: false });
}, 15000);
test('a session that bypassed the armed launcher fails after native evidence is retained', async () => {
  const a = await preparedApp(); const result = a.app.record(a.c).catch(error => error);
  await answerCase(a, { launched: [] });
  expect((await result).message).toContain("No Claude CLI started through this case's launcher");
  expect(await readFile(a.c.stdout, 'utf8')).toContain('sdk-session');
  expect(await idle(a)).toEqual(passThrough);
});
test('missing or edited verification instances and credential environment fail before any launcher is armed', async () => {
  const a = await fakeApp(), settings = await json(a.settingsPath);
  for (const edit of [(s: any) => { delete s.providerInstances.verify_codex; }, (s: any) => { s.providerInstances.verify_claude.config.launchArgs = '--plugin-dir /daily'; },
    (s: any) => { s.providerInstances.verify_claude.config.binaryPath = '/usr/bin/true'; }, (s: any) => { s.providerInstances.verify_codex.environment = [{ name: 'OPENAI_API_KEY', value: 'x' }]; },
    (s: any) => { s.providerInstances.verify_claude.environment = [{ name: 'CLAUDE_CONFIG_DIR', value: '/elsewhere', sensitive: false }]; }]) {
    const changed = structuredClone(settings); edit(changed); await writeFile(a.settingsPath, JSON.stringify(changed));
    await expect(a.app.prepare()).rejects.toThrow('Add T3 provider instance');
    expect(await idle(a)).toEqual(passThrough);
    await expect(a.app.record(a.c)).rejects.toThrow('Add T3 provider instance');
  }
  await writeFile(a.settingsPath, JSON.stringify(settings));
  await a.app.prepare();
  await expect(a.app.record({ ...a.c, env: { ...a.c.env, PRIVATE_TOKEN: 'never-written' } })).rejects.toThrow('credential values');
  expect(await readdir(join(a.root, 't3-app'))).not.toContain('pending.json');
  expect(await idle(a)).toEqual(passThrough);
});
test('unbound task replies keep the case pending guard but disarm the launchers', async () => {
  const a = await preparedApp(); const result = a.app.record(a.c).catch(error => error);
  const request = await pending(a.root);
  await writeFile(request.responsePath, JSON.stringify({ requestId: 'other-case' }));
  expect((await result).message).toContain('did not complete');
  expect(await idle(a)).toEqual(passThrough);
  await expect(a.app.cleanup()).rejects.toThrow('no validated terminal receipt');
});
test('failed original tasks disarm and report their bound terminal status', async () => {
  const a = await preparedApp(); const result = a.app.record(a.c).catch(error => error);
  await answerCase(a, { terminal: 'failed' });
  expect((await result).message).toContain('ended failed');
  expect(await idle(a)).toEqual(passThrough);
  await a.app.cleanup();
});
test('launch validation failure preserves native JSONL and raw logs', async () => {
  const a = await preparedApp(); const result = a.app.record(a.c).catch(error => error);
  await answerCase(a, { validLaunch: false });
  expect((await result).message).toContain('query launch');
  expect(await readFile(a.c.stdout, 'utf8')).toContain('sdk-session');
  expect(await readFile(a.c.stdout + '.t3-native.log', 'utf8')).toContain('wrong-model');
});
test('a Codex parent arms both launchers, delegates to the verification Claude instance and needs a Codex launch in this run', async () => {
  const a = await preparedApp(); a.c.harness = 'codex';
  expect(a.app.runnerRoute).toEqual({ providerInstanceId: 'verify_claude', model: 'opus' });
  const delegated = (providerInstanceId: string) => ({ method: 'item/completed', params: { threadId: 'codex-thread', item: { type: 'mcpToolCall', server: 't3-code', tool: 'delegate_task',
    arguments: { target: { model: 'opus', options: { effort: 'max' } }, task: 'Reply PONG.' }, result: { structuredContent: { childThreadId: 'claude-child', providerInstanceId, model: 'opus' } } } } });
  let previousId: string | undefined;
  for (const [launched, child, error] of [[['claude'], 'verify_claude', 'No Codex app-server started'], [['claude', 'codex'], 'claude', 'lacks one matching Claude child'],
    [['claude', 'codex'], 'verify_claude', 'native evidence unavailable']] as const) {
    const work = a.app.record({ ...a.c, stdout: join(a.root, `stdout-${child}-${launched.length}.jsonl`), stderr: join(a.root, `stderr-${child}-${launched.length}`) }).catch(e => e);
    const request = await pending(a.root, previousId);
    expect(request.target.providerInstanceId).toBe('verify_codex'); expect(request.runnerTarget).toEqual(a.app.runnerRoute);
    expect(await readFile(join(a.launcherDirectory, 'codex'), 'utf8')).toContain(`export CODEX_HOME='${a.c.env.CODEX_HOME}'`);
    await answerCase(a, { launched: [...launched], codexEvent: delegated(child), runnerCatalog: true, previousId });
    expect((await work).message).toContain(error);
    expect(await idle(a)).toEqual(passThrough);
    previousId = request.id;
  }
}, 15000);
test('a mid-case settings change cannot leave a launcher armed or hide the case error', async () => {
  const a = await preparedApp(); a.c.harness = 'codex';
  const result = a.app.record(a.c).catch(error => error);
  const request = await pending(a.root);
  const settings = await json(a.settingsPath); settings.providerInstances.codex.enabled = false; await writeFile(a.settingsPath, JSON.stringify(settings));
  await writeFile(request.responsePath, JSON.stringify({ requestId: 'other-case' }));
  expect((await result).message).toContain('did not complete');
  expect(await idle(a)).toEqual(passThrough);
});
test('the launcher directory never replaces an operator file, follows a daily binary into itself, or accepts shared write access', async () => {
  const a = await fakeApp();
  await mkdir(a.launcherDirectory, { mode: 0o700 });
  await writeFile(join(a.launcherDirectory, 'claude'), 'operator binary\n', { mode: 0o755 });
  await expect(a.app.prepare()).rejects.toThrow('not a pstack verification launcher');
  expect(await readFile(join(a.launcherDirectory, 'claude'), 'utf8')).toBe('operator binary\n');
  expect(await readdir(a.launcherDirectory)).toEqual(['claude']);
  await rm(join(a.launcherDirectory, 'claude'));
  const settings = await json(a.settingsPath);
  settings.providerInstances.claude.config.binaryPath = join(a.launcherDirectory, 'codex'); await writeFile(join(a.launcherDirectory, 'codex'), launcherScript({ real: '/usr/bin/true' }), { mode: 0o700 });
  await writeFile(a.settingsPath, JSON.stringify(settings));
  await expect(a.app.prepare()).rejects.toThrow('resolves into the launcher directory');
  settings.providerInstances.claude.config.binaryPath = 'claude'; await writeFile(a.settingsPath, JSON.stringify(settings));
  await expect(a.app.prepare()).rejects.toThrow('absolute path');
  await chmod(a.launcherDirectory, 0o770);
  await expect(a.app.prepare()).rejects.toThrow('not group- or world-writable');
});
test('one run at a time holds the launchers, and a stale lock is taken over', async () => {
  const a = await preparedApp(), other = new T3App(a.config, join(a.root, 'other-run'));
  await expect(other.prepare()).rejects.toThrow('holds the launchers');
  await a.app.cleanup();
  await other.prepare(); await other.cleanup();
  await writeFile(join(a.launcherDirectory, 'lock.json'), JSON.stringify({ pid: 2 ** 22 + 12345, root: '/gone' }));
  await other.prepare();
  expect((await json(join(a.launcherDirectory, 'lock.json'))).root).toBe(join(a.root, 'other-run'));
  await other.cleanup();
  await writeFile(join(a.launcherDirectory, 'lock.json'), '');
  await expect(other.prepare()).rejects.toThrow('lock.json is unreadable');
});
for (const stage of ['claudeBinaryPath', 'prepare'] as const) {
  test(`stale candidate launchers are disabled before invalid pool ${stage} fails`, async () => {
    const a = await poolApp(); await a.app.prepare();
    const armed = launcherScript({ real: '/usr/bin/true', args: ['--plugin-dir', '/old-candidate'], env: { OLD_CASE_ENV: 'old-case-value' } });
    for (const driver of ['claude', 'codex']) await writeFile(join(a.launcherDirectory, driver), armed, { mode: 0o700 });
    await writeFile(join(a.launcherDirectory, 'lock.json'), JSON.stringify({ pid: 2 ** 22 + 12345, root: a.root }));
    const settings = await json(a.settingsPath);
    settings.providerInstances.pool.environment[1].value = 'pinned-old-account';
    const before = JSON.stringify(settings); await writeFile(a.settingsPath, before);
    const next = new T3App(a.config, join(a.root, 'recovery'));
    await expect(next[stage]()).rejects.toThrow('Claude pool');
    for (const driver of ['claude', 'codex']) {
      const script = await readFile(join(a.launcherDirectory, driver), 'utf8');
      expect(script).not.toContain('/old-candidate');
      expect(script).not.toContain('OLD_CASE_ENV');
      const child = Bun.spawn([join(a.launcherDirectory, driver)], { stdout: 'pipe', stderr: 'pipe' });
      expect(await child.exited).toBe(78);
      expect(await new Response(child.stderr).text()).toContain('preflight');
    }
    expect(await readFile(a.settingsPath, 'utf8')).toBe(before);
    await next.cleanup();
    expect(await readdir(a.launcherDirectory)).not.toContain('lock.json');
    settings.providerInstances.pool.environment[1].value = '';
    await writeFile(a.settingsPath, JSON.stringify(settings));
    await next.prepare();
    expect((await idle(a))[0]).toBe(launcherScript({ real: await realpath(a.wrapper) }));
    expect((await idle(a))[1]).toBe(passThrough[1]);
    await next.cleanup();
  });
}
test('invalid pool recovery never changes launchers held by another active run', async () => {
  const a = await poolApp(); await a.app.prepare();
  const armed = launcherScript({ real: '/usr/bin/true', args: ['--plugin-dir', '/active-candidate'] });
  for (const driver of ['claude', 'codex']) await writeFile(join(a.launcherDirectory, driver), armed, { mode: 0o700 });
  const settings = await json(a.settingsPath); settings.providerInstances.verify_claude.environment = [];
  await writeFile(a.settingsPath, JSON.stringify(settings));
  const next = new T3App(a.config, join(a.root, 'other-run'));
  await expect(next.claudeBinaryPath()).rejects.toThrow('holds the launchers');
  await expect(next.prepare()).rejects.toThrow('holds the launchers');
  expect(await idle(a)).toEqual([armed, armed]);
  await next.cleanup();
  expect((await json(join(a.launcherDirectory, 'lock.json'))).root).toBe(a.root);
  await a.app.cleanup();
});
test('standalone binary preflight releases recovery ownership on success and failure', async () => {
  const a = await poolApp();
  expect(await a.app.claudeBinaryPath()).toBe('/usr/bin/true');
  expect(await readdir(a.launcherDirectory)).not.toContain('lock.json');
  for (const binary of ['claude', 'codex']) expect(await Bun.spawn([join(a.launcherDirectory, binary)], { stderr: 'ignore' }).exited).toBe(0);
  const settings = await json(a.settingsPath); settings.providerInstances.verify_claude.environment = [];
  await writeFile(a.settingsPath, JSON.stringify(settings));
  await expect(a.app.claudeBinaryPath()).rejects.toThrow('Claude pool');
  expect(await readdir(a.launcherDirectory)).not.toContain('lock.json');
  for (const binary of ['claude', 'codex']) expect(await Bun.spawn([join(a.launcherDirectory, binary)], { stderr: 'ignore' }).exited).toBe(78);
});
test('a Codex app-server still running from a run keeps the next run out, and its kept home is removed once it exits', async () => {
  const a = await preparedApp(), saved = process.env.CODEX_HOME;
  const root = await realpath(a.root), daily = join(root, 'daily-codex'), home = join(root, 'run-home');
  await mkdir(daily); await writeFile(join(daily, 'auth.json'), 'opaque login');
  await mkdir(join(home, '.codex'), { recursive: true }); await symlink(join(daily, 'auth.json'), join(home, '.codex/auth.json'));
  const server = Bun.spawn(['sh', '-c', 'sleep 30; exit 0', 'codex-app-server-stand-in'], { stdout: 'ignore', stderr: 'ignore' });
  const shell = Bun.spawn(['sh', '-c', 'sleep 30; exit 0', 'codex-agent-shell'], { stdout: 'ignore', stderr: 'ignore' });
  process.env.CODEX_HOME = daily;
  try {
    await writeFile(join(a.root, 't3-app', 'launches.log'), `case codex ${server.pid}\ncase codex ${shell.pid}\n`);
    expect(await a.app.liveCodexServers()).toEqual([server.pid]);
    await a.app.cleanup();
    await a.app.keepCodexHomes([home], [server.pid, shell.pid]);
    const next = new T3App(a.config, join(a.root, 'next-run'));
    await expect(next.prepare()).rejects.toThrow(`Codex verification app-server (pid ${server.pid})`);
    server.kill(); await server.exited;
    await next.prepare();
    expect(await readdir(a.launcherDirectory)).not.toContain('codex-servers.json');
    expect(await readdir(home)).toEqual([]);
    expect(await readFile(join(daily, 'auth.json'), 'utf8')).toBe('opaque login');
    await next.cleanup();
    await writeFile(join(a.launcherDirectory, 'codex-servers.json'), '{');
    await expect(new T3App(a.config, join(a.root, 'third-run')).prepare()).rejects.toThrow('codex-servers.json is unreadable');
  } finally { server.kill(); shell.kill(); if (saved === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = saved; }
});
test('a case whose launcher cannot be armed reports that failure, not a pending task', async () => {
  const a = await preparedApp();
  await rm(join(a.launcherDirectory, 'claude')); await writeFile(join(a.launcherDirectory, 'claude'), 'operator file\n', { mode: 0o755 });
  await expect(a.app.record(a.c)).rejects.toThrow('not a pstack verification launcher');
  expect(await readdir(join(a.root, 't3-app'))).not.toContain('pending.json');
  const cleanup = await a.app.cleanup().catch(error => error);
  expect(cleanup.message).toContain('not a pstack verification launcher');
  expect(cleanup.message).not.toContain('no validated terminal receipt');
});

function renameFault(fails: (from: string, to: string) => boolean | Promise<boolean>) {
  return async (from: string, to: string) => {
    if (await fails(from, to)) throw new Error(`injected launcher rename failure: ${to}`);
    await rename(from, to);
  };
}

async function configuredLaunch(a: Awaited<ReturnType<typeof fakeApp>>, driver: 'claude' | 'codex', shell: boolean) {
  const settings = await json(a.settingsPath), binary = settings.providerInstances[`verify_${driver}`].config.binaryPath;
  try {
    return await Bun.spawn(shell ? ['/bin/sh', binary] : [binary], { stdout: 'ignore', stderr: 'ignore' }).exited;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

async function staleLaunchers(a: Awaited<ReturnType<typeof fakeApp>>, legacy: boolean) {
  await mkdir(a.launcherDirectory, { mode: 0o700 });
  const trace = join(a.root, 'stale-executions'), probe = join(a.root, 'stale-probe');
  await writeFile(probe, `#!/bin/sh\nprintf 'ran\\n' >> '${trace}'\n`, { mode: 0o700 });
  const script = legacy ? `#!/bin/sh\n# pstack-verify launcher\nexec '${probe}' "$@" --plugin-dir /old-candidate\n`
    : launcherScript({ real: probe, args: ['--plugin-dir', '/old-candidate'], env: { OLD_CASE_ENV: 'old-value' } });
  for (const driver of ['claude', 'codex'] as const) {
    await writeFile(join(a.launcherDirectory, driver), script, { mode: 0o700 });
    for (const shell of [false, true]) expect(await configuredLaunch(a, driver, shell)).toBe(0);
  }
  expect(await readFile(trace, 'utf8')).toBe('ran\n'.repeat(4));
  await rm(trace);
  await writeFile(join(a.launcherDirectory, 'lock.json'), JSON.stringify({ pid: 2 ** 22 + 12345, root: '/interrupted-run' }));
  return { trace, script };
}

for (const stage of ['claudeBinaryPath', 'prepare'] as const) for (const driver of ['claude', 'codex'] as const) for (const legacy of [false, true]) {
  test(`launcher fault quarantines ${legacy ? 'legacy' : 'current'} stale ${driver} before ${stage} returns`, async () => {
    let slot = '';
    const a = await fakeApp(renameFault((_from, to) => to === slot));
    slot = join(a.launcherDirectory, driver);
    const before = await readFile(a.settingsPath, 'utf8'), { trace, script } = await staleLaunchers(a, legacy);
    await expect(a.app[stage]()).rejects.toThrow('could not be disabled');
    await a.app.cleanup();
    expect(await Bun.file(slot).exists()).toBe(false);
    for (const shell of [false, true]) {
      const exit = await configuredLaunch(a, driver, shell);
      if (shell) expect(exit).not.toBe(0); else expect(exit).toBeNull();
      expect(await configuredLaunch(a, driver === 'claude' ? 'codex' : 'claude', shell)).toBe(78);
    }
    expect(await Bun.file(trace).exists()).toBe(false);
    const blocked = (await readdir(a.launcherDirectory)).filter(name => name.endsWith('.blocked'));
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).toStartWith(driver + '.');
    expect(await readFile(join(a.launcherDirectory, blocked[0]!), 'utf8')).toBe(script);
    expect(await readdir(a.launcherDirectory)).not.toContain('lock.json');
    const recovery = new T3App(a.config, join(a.root, 'recovery'));
    await recovery.prepare();
    for (const recovered of ['claude', 'codex'] as const) for (const shell of [false, true]) expect(await configuredLaunch(a, recovered, shell)).toBe(0);
    await recovery.cleanup();
    expect(await Bun.file(trace).exists()).toBe(false);
    expect(await readFile(join(a.launcherDirectory, blocked[0]!), 'utf8')).toBe(script);
    expect(await readFile(a.settingsPath, 'utf8')).toBe(before);
    expect((await readdir(a.launcherDirectory)).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });
}

for (const stage of ['claudeBinaryPath', 'prepare'] as const) for (const driver of ['claude', 'codex'] as const) {
  test(`launcher fault retains ownership when stale ${driver} cannot be replaced or quarantined in ${stage}`, async () => {
    let slot = '';
    const a = await fakeApp(renameFault((from, to) => from === slot || to === slot));
    slot = join(a.launcherDirectory, driver);
    const { trace } = await staleLaunchers(a, true);
    const error = await a.app[stage]().catch(error => error);
    expect(error.message).toContain('injected launcher rename failure');
    if (stage === 'claudeBinaryPath') expect(error.message).toContain('may still start a candidate');
    await expect(a.app.cleanup()).rejects.toThrow('may still start a candidate');
    expect((await json(join(a.launcherDirectory, 'lock.json'))).root).toBe(a.root);
    for (const shell of [false, true]) expect(await configuredLaunch(a, driver, shell)).toBe(0);
    expect(await readFile(trace, 'utf8')).toBe('ran\nran\n');
    await writeFile(join(a.launcherDirectory, 'lock.json'), JSON.stringify({ pid: 2 ** 22 + 12345, root: a.root }));
    const recovery = new T3App(a.config, join(a.root, 'recovery'));
    await recovery.prepare(); await recovery.cleanup();
    for (const shell of [false, true]) expect(await configuredLaunch(a, driver, shell)).toBe(0);
    expect(await readFile(trace, 'utf8')).toBe('ran\nran\n');
  });
}

for (const [harness, driver] of [['claude', 'claude'], ['codex', 'claude'], ['codex', 'codex']] as const) for (const quarantineFails of [false, true]) {
  test(`launcher fault ${quarantineFails ? 'retains ownership for' : 'quarantines'} armed ${driver} after ${harness} case`, async () => {
    let fault = false, slot = '';
    const a = await fakeApp(renameFault((from, to) => fault && (to === slot || quarantineFails && from === slot)));
    a.c.harness = harness; slot = join(a.launcherDirectory, driver);
    await a.app.prepare();
    const work = a.app.record(a.c).catch(error => error), request = await pending(a.root);
    const armed = await readFile(slot, 'utf8');
    expect(armed).toContain(request.id);
    const launches = join(a.root, 't3-app', 'launches.log');
    for (const shell of [false, true]) expect(await configuredLaunch(a, driver, shell)).toBe(0);
    const before = await readFile(launches, 'utf8');
    fault = true;
    await answerCase(a, { launched: [], runnerCatalog: harness === 'codex' });
    expect((await work).message).toContain('Pass-through launchers were not restored');
    const cleanup = await a.app.cleanup().catch(error => error);
    if (quarantineFails) {
      expect(cleanup.message).toContain('may still start a candidate');
      expect((await json(join(a.launcherDirectory, 'lock.json'))).root).toBe(a.root);
      expect((await json(join(a.root, 't3-app', 'state.json'))).armedLaunchers).toBe(true);
    } else {
      expect(cleanup.message).toContain('Pass-through launchers were not restored');
      expect(await readdir(a.launcherDirectory)).not.toContain('lock.json');
      expect(await Bun.file(slot).exists()).toBe(false);
      for (const shell of [false, true]) {
        const exit = await configuredLaunch(a, driver, shell);
        if (shell) expect(exit).not.toBe(0); else expect(exit).toBeNull();
      }
      expect(await readFile(launches, 'utf8')).toBe(before);
      const blocked = (await readdir(a.launcherDirectory)).filter(name => name.startsWith(driver + '.') && name.endsWith('.blocked'));
      expect(blocked).toHaveLength(1);
      expect(await readFile(join(a.launcherDirectory, blocked[0]!), 'utf8')).toBe(armed);
    }
    fault = false;
    await a.app.cleanup();
  });
}

for (const driver of ['claude', 'codex'] as const) {
  test(`launcher fault preserves the disabled ${driver} when prepare cannot restore pass-through`, async () => {
    let slot = '';
    const a = await fakeApp(renameFault(async (from, to) => to === slot && (await readFile(from, 'utf8')).includes("exec '")));
    slot = join(a.launcherDirectory, driver);
    await expect(a.app.prepare()).rejects.toThrow('Pass-through launchers were not restored');
    for (const shell of [false, true]) expect(await configuredLaunch(a, driver, shell)).toBe(78);
    expect((await readdir(a.launcherDirectory)).filter(name => name.endsWith('.blocked'))).toEqual([]);
    await a.app.cleanup();
    expect(await readdir(a.launcherDirectory)).not.toContain('lock.json');
  });
}

for (const operator of ['file', 'symlink'] as const) test(`launcher fault never quarantines an operator ${operator} installed before arming`, async () => {
  const a = await fakeApp(renameFault(() => false)); await a.app.prepare();
  const slot = join(a.launcherDirectory, 'claude');
  await rm(slot);
  const target = join(a.root, 'operator-binary');
  await writeFile(target, 'operator file\n', { mode: 0o700 });
  if (operator === 'symlink') await symlink(target, slot); else await writeFile(slot, 'operator file\n', { mode: 0o700 });
  const mode = (await lstat(slot)).mode;
  await expect(a.app.record(a.c)).rejects.toThrow('not a pstack verification launcher');
  await expect(a.app.cleanup()).rejects.toThrow('not a pstack verification launcher');
  expect(await readFile(slot, 'utf8')).toBe('operator file\n');
  expect(await readFile(target, 'utf8')).toBe('operator file\n');
  expect((await lstat(slot)).isSymbolicLink()).toBe(operator === 'symlink');
  expect((await lstat(slot)).mode).toBe(mode);
  expect((await readdir(a.launcherDirectory)).filter(name => name.endsWith('.blocked'))).toEqual([]);
  expect(await readdir(a.launcherDirectory)).not.toContain('lock.json');
});

test('launcher fault cannot move another active owners slots', async () => {
  const a = await preparedApp(), before = await idle(a);
  const other = new T3App(a.config, join(a.root, 'other-run'), renameFault(() => true));
  await expect(other.prepare()).rejects.toThrow('holds the launchers');
  await other.cleanup();
  expect(await idle(a)).toEqual(before);
  expect((await readdir(a.launcherDirectory)).filter(name => name.endsWith('.blocked'))).toEqual([]);
  expect((await json(join(a.launcherDirectory, 'lock.json'))).root).toBe(a.root);
  await a.app.cleanup();
});
