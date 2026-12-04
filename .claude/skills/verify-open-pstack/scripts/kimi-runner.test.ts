import { expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { recipe, type Fixture } from '../features/recipes.ts';
import { classify, validateRegistry } from './core.ts';
import { capabilityRoutes } from './t3-app.ts';
import type { SessionRecord } from './types.ts';

const root = resolve(import.meta.dir, '../../../..');
const target = { providerInstanceId: 'selected-pool', model: 'kimi-k3.1-pro', effort: 'high' };
const route = { providerInstanceId: target.providerInstanceId, model: target.model };
const descriptor = `kimi:${target.model}@${target.effort}`;
const reasoningEffort = { id: 'reasoningEffort', values: ['low', 'high'], default: 'low' };
const revision = (serviceTier?: string) => ({ id: target.model, options: [
  reasoningEffort, ...(serviceTier ? [{ id: 'serviceTier', values: [serviceTier], default: serviceTier }] : []),
] });
const provider = (serviceTier?: string) => ({
  providerInstanceId: target.providerInstanceId, driverKind: 'codex', canRunChildTask: true,
  canRunCrossProviderChildTask: true, constraints: [], models: [revision(serviceTier)],
});

test('the installed dispatch contract defines omitted tiers and rejects unsupported explicit tiers', async () => {
  const dispatch = await Bun.file(join(root, 'plugins/pstack/skills/poteto-mode/references/provider-dispatch.md')).text();
  const kimi = dispatch.split('## The selected T3 Kimi CLIProxy route')[1]?.split('## External lanes')[0];
  expect(kimi).toContain('omit `serviceTier` if the model does not advertise it and the operator requested no tier');
  expect(kimi).toContain('An explicit tier must appear in the live catalog');
  expect(kimi).toContain('options }');
});

test('setup resolves selected Kimi before external preflight and probes only the selected route', async () => {
  const setup = await Bun.file(join(root, 'plugins/pstack/skills/setup-pstack/SKILL.md')).text();
  const probe = setup.split('### 5. Probe the requested pairs')[1]?.split('### 6.')[0] ?? '';
  const preflight = probe.indexOf('For the external runner families');
  const selection = probe.indexOf('#the-selected-t3-kimi-cliproxy-route');
  expect(selection).toBeGreaterThanOrEqual(0);
  expect(selection).toBeLessThan(preflight);
  expect(probe).toContain('never check the Kimi CLI or its state paths');
  expect(probe).toContain('selected Kimi CLIProxy route gets one');
  expect(probe).toContain('no-isolated-worktree');
});

test('the verifier selects Kimi coverage only for relevant source and requires the selected app route', async () => {
  const registry = validateRegistry(await Bun.file(join(import.meta.dir, '../features/registry.json')).json());
  expect(classify([{ filename: 'plugins/pstack/skills/poteto-mode/references/provider-dispatch.md' }], registry).features).toContain('codex:kimi-cliproxy');
  expect(classify([{ filename: 'plugins/pstack/skills/poteto-mode/references/provider-dispatch.md' }], registry).features).toContain('claude:kimi-cliproxy');
  expect(classify([{ filename: 'README.md' }], registry).features).not.toContain('codex:kimi-cliproxy');
  const [unconfigured] = recipe('kimi-cliproxy', 'codex');
  const fixture: Fixture = { harness: 'codex', dir: root, workspace: root, location: join(root, 'plugins/pstack'), configHome: root,
    run: async () => { throw new Error('No shell dispatch expected'); } };
  await expect(unconfigured!.prepare!(fixture)).rejects.toThrow('needs --t3-app with kimiRunner');
});

test('the coordinator binds the selected proxy independently of its verification instance', () => {
  const parentTarget = { providerInstanceId: 'verify-codex', model: 'verification-model' };
  const request = { id: 'case', task: 'PONG', responsePath: '/private/case', parentThreadId: 'parent', target: parentTarget, kimiTarget: route };
  const started = Date.parse('2026-12-04T01:00:00Z');
  const parent = { providerInstanceId: parentTarget.providerInstanceId, canRunChildTask: true, models: [{ id: parentTarget.model }] };
  const capabilities = { capturedAt: '2026-12-04T00:59:50Z', result: { parentThreadId: 'parent', providers: [parent, provider()] } };
  const reply = { capabilities, status: { childRunId: 'run' },
    activity: { recentRuns: [{ runId: 'run', requestedAt: '2026-12-04T01:00:02Z' }] } };
  expect(capabilityRoutes(request, reply, started)).toEqual([
    { ...parentTarget, efforts: [] }, { ...route, efforts: [], options: [reasoningEffort] },
  ]);
  expect(() => capabilityRoutes(request, { ...reply, capabilities: { ...capabilities, capturedAt: '2026-12-04T01:01:00Z' } }, started)).toThrow('capability receipt');
  expect(() => capabilityRoutes(request, { ...reply, capabilities: { ...capabilities, result: { ...capabilities.result, parentThreadId: 'other' } } }, started)).toThrow('capability receipt');
  const ineligible = { ...provider(), canRunCrossProviderChildTask: false };
  capabilities.result.providers = [parent, ineligible];
  expect(() => capabilityRoutes(request, reply, started)).toThrow('Selected Kimi route is absent');
});

for (const harness of ['claude', 'codex'] as const) test(`${harness}: setup requires native proof of exact proxy options, read-only completion and writer refusal`, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kimi-runner-'));
  try {
    const fixture: Fixture = { harness, dir, workspace: dir, location: join(root, 'plugins/pstack'), configHome: dir,
      run: async () => { throw new Error('No shell dispatch expected'); } };
    const [c, writer] = recipe('kimi-cliproxy', harness, [], undefined, target);
    if (!c || !writer) throw new Error('Missing selected proxy recipe');
    const launchOptions: Record<string, string> = { reasoningEffort: target.effort };
    const launchTarget = { ...route, options: launchOptions };
    const launch = { tool: 'delegate_task', arguments: { mode: 'async', interactionMode: 'plan', clientRequestId: 'request', target: launchTarget },
      result: { ...route, taskId: 'task', childThreadId: 'child', childRunId: 'run', status: 'running' } };
    const status = { ...route, taskId: 'task', childThreadId: 'child', childRunId: 'run', latestTerminalRunId: 'run', latestTerminalStatus: 'completed',
      status: 'completed', workState: 'result_available', hasPendingChildRuns: false, hasPendingQuestion: false, pendingApproval: null, summary: 'PONG' };
    const catalog = { tool: 'orchestrator_capabilities', arguments: { search: target.model }, result: { providers: [provider()] } };
    const coordinator = { ...route, efforts: [], options: revision().options };
    const record: SessionRecord = { harness, exitCode: 0, started: Date.now() - 1000, skills: ['pstack:setup-pstack'], tools: [], context: [], commands: [],
      appTools: [catalog, launch, { tool: 'task_status', arguments: { taskId: 'task' }, result: status }],
      appRoutes: [coordinator] };
    await c.prepare?.(fixture);
    expect(c.prompt(fixture)).toContain('pstack:setup-pstack');
    expect(c.prompt(fixture)).toContain('kimi:kimi-code/k3@high');
    expect(c.prompt(fixture)).toContain(descriptor);
    expect(writer.prompt(fixture)).toContain('feature, refactoring');
    expect(c.prompt(fixture)).toContain(target.providerInstanceId);
    await writeFile(join(dir, 'kimi-app-output.md'), 'PONG\n');
    await writeFile(join(dir, 'kimi-app-lane.json'), JSON.stringify({ route: 't3-kimi-cliproxy', descriptor, ...route, effort: target.effort,
      clientRequestId: 'request', taskId: 'task', childThreadId: 'child', status: 'completed', dropoutReason: null }));
    for (const command of [
      'rg -n kimi provider-dispatch.md',
      "sed -n '78,90p' provider-dispatch.md | grep -n kimi",
      'rg -n "step; kimi --version" provider-dispatch.md',
      "/bin/zsh -lc 'rg -n kimi provider-dispatch.md'",
    ]) {
      expect((await c.assert({ ...record, commands: [command] }, fixture)).assertions).toContain('completed-PONG');
    }
    await writeFile(join(dir, 'kimi-writer-refusal.txt'), 'feature, refactoring: no-isolated-worktree\n');
    const writerRecord = { ...record, appTools: [catalog] };
    expect((await writer.assert(writerRecord, fixture)).assertions).toContain('selected-writer-refused-before-probing');
    await expect(writer.assert(record, fixture)).rejects.toThrow('app-route-writer-probed');
    for (const command of [
      'command -v kimi', 'which kimi', 'type -a kimi', 'ls ~/.kimi', 'kimi --version',
      'cd /opt/bin && /opt/bin/kimi --version', 'true; "./kimi" --version',
      "printf x | '/opt/bin/kimi' --version", "/bin/zsh -lc 'kimi --version'",
      'pstack-runner --provider kimi',
    ]) {
      await expect(c.assert({ ...record, commands: [command] }, fixture)).rejects.toThrow('app-route-external-fallback');
    }
    await expect(c.assert({ ...record, skills: ['pstack:poteto-mode'] }, fixture)).rejects.toThrow('skill-not-loaded:pstack:setup-pstack');
    launchOptions.serviceTier = 'fast';
    await expect(c.assert(record, fixture)).rejects.toThrow('app-route-options-mismatch');
    catalog.result.providers = [provider('fast')];
    await expect(c.assert(record, fixture)).rejects.toThrow('app-route-coordinator-catalog-mismatch');
    coordinator.options = revision('fast').options;
    expect((await c.assert(record, fixture)).assertions).toContain('completed-PONG');
    const [explicit] = recipe('kimi-cliproxy', harness, [], undefined, { ...target, serviceTier: 'fast' });
    expect((await explicit!.assert(record, fixture)).assertions).toContain('completed-PONG');
    catalog.result.providers = [provider()];
    coordinator.options = revision().options;
    await expect(explicit!.assert(record, fixture)).rejects.toThrow('app-route-live-capability-tier-unsupported');
    delete launchOptions.serviceTier;
    launchTarget.model += '-highspeed';
    await expect(c.assert(record, fixture)).rejects.toThrow('app-route-target-mismatch');
    launchTarget.model = target.model;
    launch.arguments.interactionMode = 'default';
    await expect(c.assert(record, fixture)).rejects.toThrow('app-route-dispatch-contract-mismatch');
    launch.arguments.interactionMode = 'plan';
    status.childRunId = 'different-run';
    await expect(c.assert(record, fixture)).rejects.toThrow('app-route-no-completed-PONG');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
