import { afterEach, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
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

const nestedLane = { providerInstanceId: 'codex_cliproxy', model: 'kimi-k3.1-pro' };
const delivery = { taskId: 'nested-task', title: 'owned probe', summary: 'PONG', target: nestedLane };
function deliveryReply(target: typeof request.target) {
  const r = reply();
  const run = { ...r.activity.recentRuns[0]!, ...target, executedModel: target.model, ordinal: 1 };
  const continued = { ...run, runId: 'delivery', ordinal: 2,
    requestedAt: '2026-10-14T00:00:03Z', completedAt: '2026-10-14T00:00:04Z' };
  const item = { sourceThreadId: 'child', status: 'completed', visibility: 'local', textTruncated: false };
  const child = { ...item, type: 'subagent', runId: 'run', subagentId: delivery.taskId, title: delivery.title, text: delivery.summary };
  const notice = { ...item, type: 'notification', runId: 'delivery', createdBy: null, creationSource: null,
    text: `Delegated task "${delivery.title}" finished` };
  const prompt = { ...item, ...r.activity.items[0]!, position: 0 };
  const assistant = { ...item, type: 'assistant_message', runId: 'delivery', text: 'Delivered.' };
  return { ...r, status: { ...r.status, ...target, executedModel: target.model, latestTerminalRunId: 'delivery',
    hasPendingQuestion: false, pendingApproval: null, waitTimedOut: false },
    activity: { thread: { ...r.activity.thread, ...target, latestRunId: 'delivery', runCount: 2, itemCount: 4,
      pendingRequestCount: 0, pendingBackgroundTasks: [] }, recentRuns: [continued, run],
      items: [prompt, { ...child, position: 1 }, { ...notice, position: 2 }, { ...assistant, position: 3 }] } };
}

type DeliveryReply = ReturnType<typeof deliveryReply>;
const completionCase = { ...request, completionTarget: nestedLane };
const runnerTarget = { providerInstanceId: 'runner', model: 'runner-model' };
const codexTarget = { providerInstanceId: 'verify-codex', model: 'codex-model' };
function addActivity(r: DeliveryReply, item: DeliveryReply['activity']['items'][number]) {
  r.activity.items.push({ ...item, position: r.activity.thread.itemCount++ });
}

test('binds full newest-first T3 activity to the original child of an opted-in case', () => {
  const r = deliveryReply(codexTarget);
  r.activity.items.reverse();
  expect(validateAppReply({ ...completionCase, target: codexTarget, runnerTarget }, r, started)).toEqual({
    threadId: 'child', providerId: codexTarget.providerInstanceId, runId: 'run', completion: delivery,
  });
});
test('binds selected Kimi delivery ahead of the ordinary runner completion lane', () => {
  const ordinaryCompletion = { providerInstanceId: runnerTarget.providerInstanceId, modelSelector: 'opus' };
  const probe = { ...request, target: codexTarget, runnerTarget, completionTarget: ordinaryCompletion, kimiTarget: nestedLane };
  expect(validateAppReply(probe, deliveryReply(codexTarget), started).completion).toEqual(delivery);
});
test('accepts a delivery whose thread read omits the empty background task list', () => {
  const r = deliveryReply(codexTarget);
  delete (r.activity.thread as { pendingBackgroundTasks?: unknown }).pendingBackgroundTasks;
  expect(validateAppReply({ ...completionCase, target: codexTarget, runnerTarget }, r, started).completion).toEqual(delivery);
});
test.each([['Claude', request], ['Codex with a runner baseline', { ...request, target: codexTarget, runnerTarget }]] as const)
  ('rejects a delivery for %s when the case does not designate a child', (_, probe) => {
    expect(() => validateAppReply(probe, deliveryReply(probe.target), started)).toThrow('did not designate a delegated child');
  });
test.each<[string, (r: DeliveryReply) => void, string]>([
  ['wrong run count', r => { r.activity.thread.runCount++; }, 'thread run count'],
  ['reported failure', r => {
    r.status.status = r.status.latestTerminalStatus = r.activity.thread.status = r.activity.recentRuns[1]!.status = 'failed';
  }, 'task status must be completed'],
  ['mismatching thread latest run', r => { r.activity.thread.latestRunId = 'unrelated'; }, 'activity route/run mismatch'],
  ['missing delivery run', r => { r.activity.recentRuns[0]!.runId = 'unrelated'; }, 'missing a distinct delivery run'],
  ['same run id twice', r => {
    r.status.latestTerminalRunId = r.activity.thread.latestRunId = 'run';
    r.activity.recentRuns[0]!.runId = 'unrelated';
  }, 'missing a distinct delivery run'],
  ['extra recent run', r => { r.activity.recentRuns.push({ ...r.activity.recentRuns[0]!, runId: 'third', ordinal: 3 }); }, 'recent run count'],
  ['new prompt', r => addActivity(r, { ...r.activity.items[0]!, runId: 'delivery', text: 'Do more work' }), 'one original user prompt'],
  ['wrong original ordinal', r => { r.activity.recentRuns[1]!.ordinal = 3; }, 'original run ordinal'],
  ['wrong delivery ordinal', r => { r.activity.recentRuns[0]!.ordinal = 3; }, 'delivery run ordinal'],
  ['pending delivery run', r => { r.activity.recentRuns[0]!.status = 'waiting'; }, 'delivery run status'],
  ['wrong original lane', r => { r.activity.recentRuns[1]!.model = 'foreign'; }, 'original run route'],
  ['wrong original provider', r => { r.activity.recentRuns[1]!.providerInstanceId = 'foreign'; }, 'original run route'],
  ['wrong delivery lane', r => { r.activity.recentRuns[0]!.model = 'foreign'; }, 'delivery run route'],
  ['wrong delivery provider', r => { r.activity.recentRuns[0]!.providerInstanceId = 'foreign'; }, 'delivery run route'],
  ['wrong executed model', r => { r.activity.recentRuns[0]!.executedModel = 'foreign'; }, 'delivery run route'],
  ['early delivery request', r => { r.activity.recentRuns[0]!.requestedAt = '2026-10-14T00:00:01Z'; }, 'requested before the original run completed'],
  ['early delivery completion', r => { r.activity.recentRuns[0]!.completedAt = '2026-10-14T00:00:02Z'; }, 'completed before it was requested'],
  ['pending question', r => { r.status.hasPendingQuestion = true; }, 'pending question'],
  ['pending approval', r => Object.assign(r.status, { pendingApproval: {} }), 'pending approval'],
  ['timed out wait', r => { r.status.waitTimedOut = true; }, 'wait did not report success'],
  ['missing wait state', r => Object.assign(r.status, { waitTimedOut: undefined }), 'wait did not report success'],
  ['pending request', r => { r.activity.thread.pendingRequestCount = 1; }, 'pending request'],
  ['pending background task', r => Object.assign(r.activity.thread, { pendingBackgroundTasks: [{ taskId: 'another-task' }] }), 'pending background task'],
  ['invalid background task list', r => Object.assign(r.activity.thread, { pendingBackgroundTasks: { length: 0 } }), 'pending background task'],
  ['null background task list', r => Object.assign(r.activity.thread, { pendingBackgroundTasks: null }), 'pending background task'],
  ['truncated activity list', r => { r.activity.items.pop(); }, 'complete activity list'],
  ['duplicate position', r => { r.activity.items[3]!.position = r.activity.items[2]!.position; }, 'unique activity positions'],
  ['negative activity position', r => { r.activity.items[3]!.position = -1; }, 'valid activity positions'],
  ['unreadable position', r => Object.assign(r.activity.items[3]!, { position: undefined }), 'valid activity positions'],
  ['another child', r => addActivity(r, { ...r.activity.items[1]! }), 'one delegated child item'],
  ['no notification', r => { r.activity.items[2]!.type = 'assistant_message'; }, 'one notification'],
  ['another notification', r => addActivity(r, { ...r.activity.items[2]! }), 'one notification'],
  ['late notification in ascending position', r => { r.activity.items[3]!.position = 2; r.activity.items[2]!.position = 3; }, 'notification must open run 2'],
  ['child in delivery run', r => { r.activity.items[1]!.runId = 'delivery'; }, 'child item must belong to run 1'],
  ['foreign child', r => { r.activity.items[1]!.sourceThreadId = 'foreign'; }, 'child item must be owned'],
  ['foreign notice', r => { r.activity.items[2]!.sourceThreadId = 'foreign'; }, 'notification must be owned'],
  ['inherited child', r => { r.activity.items[1]!.visibility = 'inherited'; }, 'child item must be owned'],
  ['unfinished notice', r => { r.activity.items[2]!.status = 'pending'; }, 'notification must be complete'],
  ['truncated child summary', r => { r.activity.items[1]!.textTruncated = true; }, 'child item must be complete'],
  ['missing child task id', r => Object.assign(r.activity.items[1]!, { subagentId: '' }), 'child task id'],
  ['missing child title', r => Object.assign(r.activity.items[1]!, { title: '' }), 'child title'],
  ['missing child summary', r => Object.assign(r.activity.items[1]!, { text: null }), 'child summary'],
  ['notice has an author', r => Object.assign(r.activity.items[2]!, { createdBy: 'agent' }), 'notification must be system-generated'],
  ['notice has a source', r => Object.assign(r.activity.items[2]!, { creationSource: 'mcp' }), 'notification must be system-generated'],
  ['different child notification', r => { r.activity.items[2]!.text = 'Delegated task "another probe" finished'; }, 'notification text does not match the child'],
])('rejects %s during T3 completion delivery', (_, mutate, reason) => {
  const r = deliveryReply(request.target);
  mutate(r);
  expect(() => validateAppReply(completionCase, r, started)).toThrow(reason);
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
function native(providerId: string, threadId: string, at: string, payload: object, harness = 'claude', direction = 'incoming') {
  return `[${at}] NTIVE: ${JSON.stringify({ provider: harness === 'claude' ? 'claudeAgent' : 'codex', protocol: harness === 'claude' ? 'claude-agent-sdk.query' : 'codex.app-server',
    providerSessionId: `provider-session:provider-instance:${providerId}:${harness === 'claude' ? `thread:${encodeURIComponent(threadId)}:session` : 'shared'}`,
    event: { direction, stage: 'decoded', payload } })}\n`;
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
test('retains the matching Codex archive request and confirmation from native logs', async () => {
  const root = await mkdtemp(join(tmpdir(), 't3-codex-archive-')); roots.push(root);
  const start = { method: 'thread/started', params: { thread: { id: 'session' } } };
  const request = { id: 15, method: 'thread/archive', params: { threadId: 'session' } };
  const confirmation = { method: 'thread/archived', params: { threadId: 'session' } };
  await writeFile(join(root, 'events.codex.log'), native('candidate', '', '2026-10-14T00:00:02Z', start, 'codex')
    + native('candidate', '', '2026-10-14T00:00:03Z', request, 'codex', 'outgoing')
    + native('candidate', '', '2026-10-14T00:00:04Z', confirmation, 'codex')
    + native('candidate', '', '2026-10-14T00:00:05Z', { ...request, params: { threadId: 'earlier-session' } }, 'codex', 'outgoing')
    + native('candidate', '', '2026-10-14T00:00:06Z', { ...confirmation, params: { threadId: 'earlier-session' } }, 'codex'));
  const found = await nativeMessages(root, { providerId: 'candidate', threadId: 'child' }, started, 'codex');
  expect(found.native.trim().split('\n').map(line => JSON.parse(line))).toEqual([start, request, confirmation]);
});
test.each(['valid', 'different endpoint', 'different tool split', 'exposed to Code Mode'])('records only the T3 Codex MCP registration proof (%s)', async shape => {
  const root = await mkdtemp(join(tmpdir(), 't3-codex-start-')); roots.push(root);
  const url = 'http://127.0.0.1:43123/mcp', directTools = ['t3_thread_wait', 'delegate_task'];
  const config = {
    'mcp_servers.t3-code': { url, disabled_tools: directTools, http_headers: { Authorization: 'synthetic-authorization' } },
    'mcp_servers.t3-code-direct': { url: shape === 'different endpoint' ? 'http://127.0.0.1:43124/mcp' : url,
      enabled_tools: shape === 'different tool split' ? ['delegate_task'] : directTools,
      omit_tools_from: shape === 'exposed to Code Mode' ? ['deferred'] : ['code_mode', 'deferred'] },
  };
  await writeFile(join(root, 'events.codex.log'), native('candidate', '', '2026-10-14T00:00:02Z', { id: 2, method: 'thread/start', params: { config } }, 'codex', 'outgoing')
    + native('candidate', '', '2026-10-14T00:00:03Z', { id: 2, result: { thread: { id: 'session' } } }, 'codex'));
  const found = await nativeMessages(root, { providerId: 'candidate', threadId: 'child' }, started, 'codex');
  expect(found.native.trim().split('\n').map(line => JSON.parse(line))).toEqual([
    { id: 2, method: 'thread/start', params: { t3DirectMcp: shape === 'valid' } },
    { id: 2, result: { thread: { id: 'session' } } },
  ]);
  expect(found.raw).toContain('thread/start');
  expect(found.raw).not.toContain('Authorization');
  expect(found.raw).not.toContain(url);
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
for (const [name, mutate] of [
  ['invalid capture time', (r: any) => { r.capabilities.capturedAt = 'invalid'; }],
  ['pre-case catalog', (r: any) => { r.capabilities.capturedAt = '2026-10-13T23:59:59.999Z'; }],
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
const offer = (text: unknown) => [{ type: 'prompt.offer', message: { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: text } } }];
const agentStamp = (sender: string) => `[T3 Code: the agent in T3 thread "${sender}" sent this message, not the user.]`;
const provenanceStamp = agentStamp(request.parentThreadId);
const wrappedTask = `Act as the test sub-agent for this task.\n\n${request.task}`;

test.each([
  ['bare', request.task],
  ['wrapped', wrappedTask],
])('accepts the parent-stamped %s Claude native prompt', (_kind, task) => {
  expect(() => validateClaudePrompt(offer(`${provenanceStamp}\n\n${task}`), request.task, request.parentThreadId)).not.toThrow();
});
test.each([
  ['another prefix', `Other prefix\n\n${request.task}`],
  ['another thread', `${provenanceStamp.replace('"parent"', '"other"')}\n\n${request.task}`],
  ['an empty thread', `${provenanceStamp.replace('"parent"', '""')}\n\n${request.task}`],
  ['two stamps', `${provenanceStamp}\n\n${provenanceStamp}\n\n${request.task}`],
  ['text after the stamp', `${provenanceStamp}\n\nExtra\n\n${request.task}`],
  ['an altered task', `${provenanceStamp}\n\n${request.task} Extra`],
  ['no blank line', `${provenanceStamp}\n${request.task}`],
  ['CRLF separators', `${provenanceStamp}\r\n\r\n${request.task}`],
  ['leading whitespace', ` ${provenanceStamp}\n\n${request.task}`],
  ['trailing whitespace', `${provenanceStamp}\n\n${request.task} `],
  ['two blank lines', `${provenanceStamp}\n\n\n${request.task}`],
  ['a full-width bracket', `［${provenanceStamp.slice(1)}\n\n${request.task}`],
  ['curly quotes', `${provenanceStamp.replace('"parent"', '“parent”')}\n\n${request.task}`],
  ['a nonbreaking space', `${provenanceStamp.replace('T3 Code', 'T3\u00a0Code')}\n\n${request.task}`],
  ['a zero-width space', `${provenanceStamp.replace('parent', 'par\u200bent')}\n\n${request.task}`],
  ['a case-changed thread id', `${provenanceStamp.replace('"parent"', '"PARENT"')}\n\n${request.task}`],
  ['a lowercased stamp', `${provenanceStamp.toLowerCase()}\n\n${request.task}`],
  ['a trailing newline', `${provenanceStamp}\n\n${request.task}\n`],
  ['a leading byte order mark', `\ufeff${provenanceStamp}\n\n${request.task}`],
  ['a tab for a space', `${provenanceStamp.replace('T3 Code', 'T3\tCode')}\n\n${request.task}`],
])('rejects a Claude native prompt with %s', (_kind, text) => {
  expect(() => validateClaudePrompt(offer(text), request.task, request.parentThreadId)).toThrow('exact case');
});
test('rejects a Claude stamp naming an empty expected thread id', () => {
  expect(() => validateClaudePrompt(offer(`${agentStamp('')}\n\n${request.task}`), request.task, '')).toThrow('exact case');
});
test('requires exactly the logged native Claude user prompt, including the app test wrapper', () => {
  expect(() => validateClaudePrompt(offer(request.task), request.task, request.parentThreadId)).not.toThrow();
  expect(() => validateClaudePrompt(offer(`Act as the test sub-agent for this task.\n\n${request.task}`), request.task, request.parentThreadId)).not.toThrow();
  expect(() => validateClaudePrompt(offer([{ type: 'text', text: request.task }]), request.task, request.parentThreadId)).not.toThrow();
  for (const offers of [[], offer('different task'), [...offer(request.task), ...offer(request.task)], offer(undefined)]) {
    expect(() => validateClaudePrompt(offers, request.task, request.parentThreadId)).toThrow('exact case');
  }
  expect(() => validateClaudePrompt(offer(undefined), undefined, request.parentThreadId)).toThrow();
});
test('keeps every eligible nested Claude model and effort from the fresh catalog', () => {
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
const candidateSession = (pluginRoot: string, model: string, result = 'done') => [
  { type: 'system', subtype: 'hook_started', hook_id: 'startup', hook_name: 'SessionStart:startup', hook_event: 'SessionStart' },
  { type: 'system', subtype: 'hook_response', hook_id: 'startup', hook_name: 'SessionStart:startup', hook_event: 'SessionStart', output: HOOK_CONTEXT, stdout: HOOK_CONTEXT, stderr: '', exit_code: 0, outcome: 'success' },
  { ...JSON.parse(init), model, claude_code_version: '2.1.310', analytics_disabled: true, agents: [], mcp_servers: [{ name: 't3-code', source: 'dynamic', status: 'connected' }],
    plugins: [{ name: 'pstack', path: pluginRoot, source: 'pstack@inline' }] },
  { type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', result },
].map(event => ({ session_id: 'sdk-session', ...event }));
async function fakeApp(harness: AppCase['harness'] = 'claude') {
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
  const codexHome = join(root, 'codex');
  const app = new T3App(config, root), pluginRoot = join(harness === 'codex' ? codexHome : root, 'plugin');
  await mkdir(join(pluginRoot, 'hooks'), { recursive: true }); await mkdir(join(root, 'candidate'));
  await writeFile(join(pluginRoot, 'hooks/hooks.json'), JSON.stringify({ hooks: { SessionStart: [{ matcher: 'startup|clear|compact', hooks: [{ type: 'command', command: '"${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.cmd" session-start', async: false }] }] } }));
  await writeFile(join(pluginRoot, 'hooks/session-start-context.md'), HOOK_CONTEXT);
  const c: AppCase = { harness, pluginRoot, workspace: join(root, 'candidate'), fixture: join(root, 'fixture'), prompt: 'Test a pinned candidate skill.',
    env: { HOME: root, USER: 'operator', LOGNAME: 'operator', CODEX_HOME: codexHome, GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '' },
    stdout: join(root, 'stdout.jsonl'), stderr: join(root, 'stderr'), started, cliVersion: '2.1.310 (Claude Code)', writePolicy: { home: root, files: [], directories: [] } };
  return { root, settingsPath, logsDirectory, launcherDirectory, app, c, config };
}
async function preparedApp(harness?: AppCase['harness']) {
  const a = await fakeApp(harness); await a.app.prepare(); return a;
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
function claudeCaseLog(a: Awaited<ReturnType<typeof fakeApp>>, provider: string, thread: string, model: string, prompt: string,
  { effort, validLaunch = true, result }: { effort?: string; validLaunch?: boolean; result?: string } = {}): string {
  const outgoing = (payload: object) => native(provider, thread, '2026-10-14T00:00:01Z', payload, 'claude', 'outgoing');
  return outgoing({ type: 'query.open', options: { ...launch()[0]!.options, pathToClaudeCodeExecutable: join(a.launcherDirectory, 'claude'),
    model: validLaunch ? model : 'wrong-model', effort } })
    + outgoing(offer(prompt)[0]!)
    + candidateSession(a.c.pluginRoot, model, result).map(event => native(provider, thread, '2026-10-14T00:00:02Z', event)).join('');
}
async function codexCaseLog(a: Awaited<ReturnType<typeof fakeApp>>, target: { providerInstanceId: string; model: string },
  prompt: string, nestedSender: string, resumed?: { model: string; executedModel: string | null }): Promise<string> {
  const sessionId = '01a13964-c4a5-71d2-8fd3-fde0382ef425', turnId = 'codex-turn', childThreadId = 'claude-child';
  const { providerInstanceId } = a.app.runnerRoute, model = resumed?.model ?? a.app.runnerRoute.model;
  const effort = 'max', childTask = 'Reply PONG.';
  const path = join(a.c.env.CODEX_HOME!, 'sessions', `rollout-${sessionId}.jsonl`);
  await mkdir(join(path, '..'), { recursive: true });
  const child = { childThreadId, providerInstanceId, model, childRunId: 'child-run', taskId: delivery.taskId };
  const next = 'delivery';
  const notice = `Delegated task ${delivery.taskId} (${delivery.title}) [completed]:\nPONG`;
  const rolloutEvent = (type: string, turn = turnId) => ({ type: 'event_msg', payload: { type, turn_id: turn } });
  const rolloutPrompt = (text: string, turn: string) => ({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }],
    internal_chat_message_metadata_passthrough: { turn_id: turn, content_item_kinds: ['user.text'] } } });
  await writeFile(path, [
    { type: 'session_meta', payload: { id: sessionId, session_id: sessionId, originator: 'T3 Code', timestamp: new Date(started).toISOString() } },
    rolloutEvent('task_started'), rolloutPrompt(prompt, turnId), rolloutEvent('task_complete'),
    ...resumed ? [rolloutEvent('task_started', next), rolloutPrompt(notice, next), rolloutEvent('task_complete', next)] : [],
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  const item = (item: object, turn = turnId) => ({ method: 'item/completed', params: { threadId: sessionId, turnId: turn, item } });
  const turn = (event: string, status: string, id = turnId) => ({ method: `turn/${event}`, params: { threadId: sessionId, turn: { id, status, error: null } } });
  const user = (id: string, text: string) => ({ type: 'userMessage', id, content: [{ type: 'text', text }] });
  const tool = (id: string, tool: string, args: object, result: object) => ({ type: 'mcpToolCall', id, server: 't3-code', tool,
    status: 'completed', error: null, arguments: args, result: { structuredContent: result } });
  const events = [
    { method: 'thread/started', params: { thread: { id: sessionId, sessionId, originator: 'T3 Code', forkedFromId: null, parentThreadId: null,
      turns: [], createdAt: started / 1000, path, cwd: a.c.workspace, model: target.model } } },
    ...['starting', 'ready'].map(status => ({ method: 'mcpServer/startupStatus/updated',
      params: { threadId: sessionId, name: 't3-code', status, error: null, failureReason: null } })),
    turn('started', 'inProgress'), item(user('request', prompt)),
    item(tool('delegate', 'delegate_task', { target: { providerInstanceId, model, options: { effort } }, task: childTask,
      ...(resumed ? { mode: 'async', title: delivery.title } : {}) }, child)),
    turn('completed', 'completed'),
  ];
  if (resumed) events.push(turn('started', 'inProgress', next), item(user('notification', notice), next),
    item(tool('status', 'task_status', { taskId: child.taskId }, { ...child, status: 'completed', workState: 'result_available',
      latestTerminalRunId: child.childRunId, latestTerminalStatus: 'completed', hasPendingChildRuns: false, hasPendingQuestion: false,
      pendingApproval: null, waitTimedOut: false, executedModel: resumed.executedModel, summary: delivery.summary }), next),
    turn('completed', 'completed', next));
  return events.map(event => native(target.providerInstanceId, sessionId, '2026-10-14T00:00:02Z', event, 'codex')).join('')
    + claudeCaseLog(a, providerInstanceId, childThreadId, model, `${agentStamp(nestedSender)}\n\n${childTask}`, { effort, result: 'PONG' });
}
async function answerCase(a: Awaited<ReturnType<typeof fakeApp>>, {
  terminal = 'completed', validLaunch = true, launched = ['claude'], previousId, codexEvent = { id: 'codex-native-result' },
  runnerCatalog = false, sender, nestedSender,
}: { terminal?: string; validLaunch?: boolean; launched?: AppCase['harness'][]; previousId?: string; codexEvent?: object;
  runnerCatalog?: boolean; sender?: string; nestedSender?: string } = {}) {
  const request = await pending(a.root, previousId);
  for (const driver of launched) await spawnLauncher(a, driver);
  const r = reply(); r.requestId = request.id;
  r.status.providerInstanceId = request.target.providerInstanceId; r.status.model = request.target.model;
  r.status.status = terminal; r.status.latestTerminalStatus = terminal;
  r.activity.thread.providerInstanceId = request.target.providerInstanceId; r.activity.thread.model = request.target.model; r.activity.thread.status = terminal;
  r.activity.recentRuns[0]!.status = terminal;
  r.activity.items[0]!.text = request.task;
  const { providerInstanceId, model } = request.target;
  const prompt = sender === undefined ? request.task : `${agentStamp(sender)}\n\n${request.task}`;
  const log = a.c.harness === 'claude' ? claudeCaseLog(a, providerInstanceId, r.status.childThreadId, model, prompt, { validLaunch })
    : nestedSender === undefined ? native(providerInstanceId, r.status.childThreadId, '2026-10-14T00:00:02Z', codexEvent, 'codex')
    : await codexCaseLog(a, request.target, prompt, nestedSender);
  await writeFile(join(a.logsDirectory, 'events.case.log'), log);
  await save(request.responsePath, { ...r, capabilities: { capturedAt: '2026-10-14T00:00:00.500Z', result: { parentThreadId: 'parent', providers: [
    { providerInstanceId: request.target.providerInstanceId, canRunChildTask: true, models: [{ id: request.target.model, options: [] }] },
    ...runnerCatalog ? [{ providerInstanceId: 'verify_claude', canRunChildTask: true, models: [{ id: 'opus', options: [{ id: 'effort', values: ['max'], default: 'medium' }] }] }] : [],
  ] } } });
  return request;
}
const idle = (a: Awaited<ReturnType<typeof fakeApp>>) => Promise.all(['claude', 'codex'].map(driver => readFile(join(a.launcherDirectory, driver), 'utf8')));
const passThrough = [launcherScript({ real: '/usr/bin/true' }), launcherScript({ real: '/usr/bin/true' })];

test.each([
  ['accepted', ''],
  ['another child', 'prompt does not match the delegated completion'],
  ['another lane', 'terminal route'],
  ['extra prompt', 'exactly two native prompts'],
  ['wrong original prompt', 'Claude native prompt does not match'],
  ['appended text', 'prompt does not match the delegated completion'],
  ['short notification', 'prompt does not match the delegated completion'],
  ['wrong executed model', 'executed model'],
  ['null executed model', 'executed model'],
  ['changed init', 'changed the native launch inventory'],
  ['failed second result', 'successful terminal result for each native turn'],
  ['overlapping turns', 'Claude terminal result precedes init'],
  ['unbound MCP call', 'Forbidden MCP tool'],
  ['dispatch repeated in run 2', 'Forbidden MCP tool'],
  ['status repeated in run 1', 'Forbidden MCP tool'],
  ['Bash result in run 2', 'Missing Claude tool result: before'],
  ['sidechain completion id', 'Forbidden MCP tool'],
  ['replayed completion id', 'Forbidden MCP tool'],
  ['message between turns', 'outside native session boundaries'],
  ['errored dispatch', 'no successful native delegate_task'],
  ['second dispatch in run 1', 'no successful native delegate_task'],
  ['replayed dispatch result', 'no successful native delegate_task'],
  ['sidechain dispatch result', 'no successful native delegate_task'],
  ['duplicate dispatch result', 'no successful native delegate_task'],
  ['replayed status result', 'no successful native task_status'],
  ['sidechain status result', 'no successful native task_status'],
  ['dispatch in run 2', 'no successful native delegate_task'],
  ['status in run 1', 'no successful native task_status'],
  ['early dispatch result', 'no successful native delegate_task'],
  ['shared tool id', 'distinct native tool ids'],
  ['second init cwd', 'query launch does not match'],
  ['missing completion lane from catalog', 'absent from the live capability catalog'],
  ['non-JSON status', 'task_status result is not JSON'],
  ['forbidden command', 'Forbidden command'],
])('Claude checks both native turns of a T3 completion delivery (%s)', async (shape, reason) => {
    const a = await preparedApp();
    const c = { ...a.c, completionTarget: nestedLane };
    const work = a.app.record(c).then(value => ({ value }), (error: Error) => ({ error }));
    const p = await pending(a.root);
    await spawnLauncher(a, 'claude');
    const r = deliveryReply(p.target);
    r.requestId = p.id;
    r.activity.items[0]!.text = p.task;
    const outgoing = (payload: object, at: string) => native(p.target.providerInstanceId, 'child', at, payload, 'claude', 'outgoing');
    const incoming = (payload: object, at: string) => native(p.target.providerInstanceId, 'child', at, { session_id: 'sdk-session', ...payload });
    const [hookStarted, hookResponse, init, terminal] = candidateSession(c.pluginRoot, p.target.model);
    const use = (id: string, name: string, input: object, at: string, origin: object = {}) =>
      incoming({ type: 'assistant', parent_tool_use_id: null, ...origin, message: { content: [{ type: 'tool_use', id, name, input }] } }, at);
    const toolResult = (id: string, name: string, result: object | string, at: string, error = false, origin: object = {}) =>
      incoming({ type: 'user', parent_tool_use_id: null, ...origin, ...(name === 'Bash' ? { tool_use_result: { interrupted: false } } : {}), message: { content: [{ type: 'tool_result', tool_use_id: id,
        content: typeof result === 'string' ? result : JSON.stringify(result), is_error: error }] } }, at);
    const tool = (id: string, name: string, input: object, result: object | string, at: string, error = false) =>
      use(id, name, input, at) + toolResult(id, name, result, at, error);
    const nested = { ...nestedLane, childThreadId: 'nested-thread', childRunId: 'nested-run', taskId: delivery.taskId };
    const status = { ...nested, status: 'completed', workState: 'result_available', latestTerminalRunId: nested.childRunId,
      latestTerminalStatus: 'completed', hasPendingChildRuns: false, hasPendingQuestion: false, pendingApproval: null,
      executedModel: nestedLane.model, waitTimedOut: false, summary: delivery.summary };
    let completionText = `Delegated task ${shape === 'another child' ? 'foreign' : nested.taskId} (${delivery.title})${shape === 'short notification' ? '' : ` in child thread ${nested.childThreadId}`} [completed]:\nPONG`;
    if (shape === 'appended text') completionText += '\nStart another task.';
    const observedStatus = { ...status, providerInstanceId: shape === 'another lane' ? 'foreign' : status.providerInstanceId,
      executedModel: shape === 'null executed model' ? null : shape === 'wrong executed model' ? 'foreign' : status.executedModel };
    const first = '2026-10-14T00:00:01.500Z', second = '2026-10-14T00:00:03.500Z';
    const dispatchName = 'mcp__t3-code__delegate_task', statusName = 'mcp__t3-code__task_status';
    const dispatchInput = { target: nestedLane, mode: 'async', title: delivery.title };
    const resultOrigin = (call: 'dispatch' | 'status') => shape === `replayed ${call} result` ? { isReplay: true }
      : shape === `sidechain ${call} result` ? { parent_tool_use_id: 'agent' } : {};
    const dispatch = (at: string) => use('delegate', dispatchName, dispatchInput, at)
      + toolResult('delegate', dispatchName, nested, at, shape === 'errored dispatch', resultOrigin('dispatch'));
    const statusCall = (at: string) => {
      const id = shape === 'shared tool id' ? 'delegate' : 'status';
      return use(id, statusName, { taskId: delivery.taskId }, at)
        + toolResult(id, statusName, shape === 'non-JSON status' ? 'Task already delivered' : observedStatus, at, false, resultOrigin('status'));
    };
    const betweenTurns = shape === 'message between turns' ? incoming({ type: 'assistant', message: { content: [] } }, second) : '';
    const nextInit = shape === 'changed init' ? { ...init!, model: 'foreign' }
      : shape === 'second init cwd' ? { ...init!, cwd: '/different' } : init!;
    let firstDispatch = shape === 'dispatch in run 2' ? '' : dispatch(first);
    if (shape === 'early dispatch result') {
      const [useLine, resultLine] = firstDispatch.trimEnd().split('\n');
      firstDispatch = `${resultLine}\n${useLine}\n`;
    }
    const log = outgoing({ type: 'query.open', options: { ...launch()[0]!.options, model: p.target.model, pathToClaudeCodeExecutable: join(a.launcherDirectory, 'claude') } }, first)
      + outgoing(offer(shape === 'wrong original prompt' ? 'A different task' : p.task)[0]!, first)
      + [hookStarted!, hookResponse!, init!].map(event => incoming(event, first)).join('')
      + use('before', 'Bash', { command: 'pwd' }, first)
      + (shape === 'Bash result in run 2' ? '' : toolResult('before', 'Bash', 'ok', first))
      + firstDispatch
      + (shape === 'duplicate dispatch result' ? toolResult('delegate', dispatchName, nested, first) : '')
      + (shape === 'second dispatch in run 1' ? tool('other-delegate', dispatchName, dispatchInput, nested, first) : '')
      + (shape === 'status in run 1' ? statusCall(first) : '')
      + (shape === 'status repeated in run 1' ? use('status', statusName, { taskId: delivery.taskId }, first) : '')
      + (shape === 'overlapping turns' ? '' : incoming(terminal!, first))
      + betweenTurns + outgoing(offer(completionText)[0]!, second)
      + (shape === 'extra prompt' ? outgoing(offer('Do more work')[0]!, second) : '')
      + incoming(nextInit, second)
      + (shape === 'overlapping turns' ? incoming(terminal!, second) : '')
      + (shape === 'dispatch in run 2' || shape === 'dispatch repeated in run 2' ? dispatch(second) : '')
      + (shape === 'Bash result in run 2' ? toolResult('before', 'Bash', 'ok', second) : '')
      + (shape === 'status in run 1' ? '' : statusCall(second))
      + (shape === 'unbound MCP call' ? use('extra', dispatchName, {}, second) : '')
      + (shape === 'sidechain completion id' ? use('delegate', dispatchName, {}, second, { parent_tool_use_id: 'agent' }) : '')
      + (shape === 'replayed completion id' ? use('delegate', dispatchName, {}, second, { isReplay: true }) : '')
      + tool('after', 'Bash', { command: shape === 'forbidden command' ? 'gh pr create' : 'ls' }, 'ok', second)
      + incoming(shape === 'failed second result' ? { ...terminal!, is_error: true } : terminal!, second);
    await writeFile(join(a.logsDirectory, 'events.case.log'), log);
    await save(p.responsePath, { ...r, capabilities: { capturedAt: '2026-10-14T00:00:00.500Z', result: { parentThreadId: 'parent',
      providers: [p.target, ...(shape === 'missing completion lane from catalog' ? [] : [nestedLane])].map(target => ({ providerInstanceId: target.providerInstanceId, canRunChildTask: true, models: [{ id: target.model }] })) } } });
    const result = await work;
    if (shape === 'accepted') expect(result).toMatchObject({ value: { record: { commands: ['pwd', 'ls'] } } });
    else expect(result).toMatchObject({ error: expect.objectContaining({ message: expect.stringContaining(reason) }) });
    await a.app.cleanup();
  });

test.each([
  ['resolved revision', 'claude-opus-5-6', 'claude-opus-5-6', ''],
  ['older dispatch', 'claude-opus-5-5', 'claude-opus-5-5', 'dispatch target route'],
  ['weaker executed revision', 'claude-opus-5-6', 'claude-opus-5-5', 'executed model'],
  ['runner baseline without a designated child', 'opus', 'opus', 'case did not designate a delegated child'],
])('Codex delivery requires a designated child on the recipe model (%s)', async (shape, dispatch, executedModel, error) => {
  const a = await preparedApp('codex');
  const { providerInstanceId } = a.app.runnerRoute;
  const completionTarget = shape === 'runner baseline without a designated child' ? undefined : { providerInstanceId, modelSelector: 'opus' };
  const work = a.app.record({ ...a.c, completionTarget }).then(value => ({ value }), (failure: Error) => ({ error: failure.message }));
  const p = await pending(a.root);
  if (completionTarget) expect(p.completionTarget).toEqual(completionTarget);
  await spawnLauncher(a, 'claude');
  await spawnLauncher(a, 'codex');
  const r = deliveryReply(p.target);
  r.activity.items[0]!.text = p.task;
  const log = await codexCaseLog(a, p.target, p.task, 'child', { model: dispatch, executedModel });
  await writeFile(join(a.logsDirectory, 'events.case.log'), log);
  const effort = [{ id: 'effort', values: ['max'] }];
  await save(p.responsePath, { ...r, requestId: p.id, capabilities: { capturedAt: '2026-10-14T00:00:00.500Z', result: {
    parentThreadId: 'parent', providers: [
      { providerInstanceId: p.target.providerInstanceId, canRunChildTask: true, models: [{ id: p.target.model }] },
      { providerInstanceId, canRunChildTask: true, models: [
        { id: a.app.runnerRoute.model, options: effort }, { id: 'claude-opus-5-5', options: effort }, { id: 'claude-opus-5-6', options: effort },
      ] },
    ],
  } } });
  if (error) expect(await work).toMatchObject({ error: expect.stringContaining(error) });
  else expect(await work).toMatchObject({ value: { record: { appTools: [expect.objectContaining({ tool: 'delegate_task' }), expect.objectContaining({ tool: 'task_status' })] } } });
  if (completionTarget) await a.app.cleanup();
  else await expect(a.app.cleanup()).rejects.toThrow('no validated terminal receipt');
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
    const work = a.app.record({ ...a.c, stdout: join(a.root, `stdout-${i}.jsonl`), stderr: join(a.root, `stderr-${i}`) });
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
test.each([
  ['parent', null],
  ['child', 'Claude native prompt does not match this exact case request'],
])('binds the top-level Claude stamp to the coordinator (sender %s)', async (sender, error) => {
  const a = await preparedApp(), work = a.app.record(a.c).then(result => result.record.harness, (failure: Error) => failure.message);
  await answerCase(a, { sender });
  const outcome = await work;
  if (error) expect(outcome).toContain(error);
  else expect(outcome).toBe('claude');
});
test.each([
  ['parent', 'child', null],
  ['child', 'child', 'Codex native request does not match delegated prompt'],
  ['parent', 'parent', 'Claude native prompt does not match this exact case request'],
])('binds Codex and nested Claude stamps to their respective delegators (senders %s and %s)', async (sender, nestedSender, error) => {
  const a = await preparedApp('codex');
  const work = a.app.record(a.c).then(result => result.record.harness, (failure: Error) => failure.message);
  await answerCase(a, { launched: ['claude', 'codex'], runnerCatalog: true, sender, nestedSender });
  const outcome = await work;
  if (error) expect(outcome).toContain(error);
  else expect(outcome).toBe('codex');
});
test('a Codex parent arms both launchers, delegates to the verification Claude instance and needs a Codex launch in this run', async () => {
  const a = await preparedApp(); a.c.harness = 'codex';
  expect(a.app.runnerRoute).toEqual({ providerInstanceId: 'verify_claude', model: 'opus' });
  const delegated = (providerInstanceId: string) => ({ method: 'item/completed', params: { threadId: 'codex-thread', item: { type: 'mcpToolCall', server: 't3-code-direct', tool: 'delegate_task',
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
