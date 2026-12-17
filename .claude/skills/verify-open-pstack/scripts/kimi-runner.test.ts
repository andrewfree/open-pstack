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

test('the Kimi route provides the exact lane record template in its own dispatch instructions', async () => {
  const dispatch = await Bun.file(join(root, 'plugins/pstack/skills/poteto-mode/references/provider-dispatch.md')).text();
  const kimi = dispatch.split('## The selected T3 Kimi CLIProxy route')[1]?.split('## External lanes')[0];
  const template = kimi?.match(/```json\n([\s\S]+?)\n[ \t]*```/)?.[1];
  expect(template).toBeDefined();
  expect(JSON.parse(template ?? '{}')).toEqual({
    route: 't3-kimi-cliproxy', descriptor: null, providerInstanceId: null, model: null, effort: null,
    clientRequestId: null, taskId: null, childThreadId: null, status: null, dropoutReason: null,
  });
  expect(kimi).toContain('no other keys');
});

test.each([
  ['The selected T3 Kimi CLIProxy route', 'External lanes', 3],
  ['The T3 Claude Agent route', 'The selected T3 Kimi CLIProxy route', 4],
] as const)('%s resolves the exact live route before refusing a writer', async (heading, nextHeading, lastResolutionStep) => {
  const dispatch = await Bun.file(join(root, 'plugins/pstack/skills/poteto-mode/references/provider-dispatch.md')).text();
  const section = dispatch.split(`## ${heading}\n`)[1]?.split(`## ${nextHeading}\n`)[0] ?? '';
  expect(section).toContain('one live catalog lookup');
  const writerStep = section.split(`\n${lastResolutionStep + 1}. `)[1]?.split(/\n\d+\. /)[0];
  expect(writerStep).toContain(`Run steps 1–${lastResolutionStep} for every lane, including \`isolated-write\``);
  expect(writerStep).toContain('use that step’s dropout');
  expect(writerStep).toContain('Only then record `no-isolated-worktree`');
});

test('setup step 5 looks up the live route even for a writer-only assignment', async () => {
  const setup = await Bun.file(join(root, 'plugins/pstack/skills/setup-pstack/SKILL.md')).text();
  const probe = setup.split('### 5. Probe the requested pairs')[1]?.split('### 6.')[0] ?? '';
  expect(probe).toContain('including an assignment that only needs isolated writes');
  expect(probe).toContain('one live `orchestrator_capabilities` lookup');
  expect(probe).toContain('resolve the exact instance, model, and effort before checking writer eligibility');
  expect(probe).toContain('report that dropout first');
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
  expect(probe).toContain('exact JSON keys');
  expect(probe).toContain('`descriptor`');
  expect(probe).toContain('`dropoutReason`');
});

test('the verifier selects Kimi coverage only for relevant source and requires the selected app route', async () => {
  const registry = validateRegistry(await Bun.file(join(import.meta.dir, '../features/registry.json')).json());
  expect(classify([{ filename: 'plugins/pstack/skills/poteto-mode/references/provider-dispatch.md' }], registry).features).toContain('codex:kimi-cliproxy');
  expect(classify([{ filename: 'plugins/pstack/skills/poteto-mode/references/provider-dispatch.md' }], registry).features).toContain('claude:kimi-cliproxy');
  expect(classify([{ filename: 'README.md' }], registry).features).not.toContain('codex:kimi-cliproxy');
  for (const feature of ['claude:kimi-cliproxy', 'codex:kimi-cliproxy']) {
    expect(classify([{ filename: '.claude/skills/verify-open-pstack/features/recipes.ts' }], registry).features).toContain(feature);
  }
  const [unconfigured] = recipe('kimi-cliproxy', 'codex');
  const fixture: Fixture = { harness: 'codex', dir: root, workspace: root, location: join(root, 'plugins/pstack'), configHome: root,
    run: async () => { throw new Error('No shell dispatch expected'); } };
  await expect(unconfigured!.prepare!(fixture)).rejects.toThrow('needs --t3-app with kimiRunner');
});

test('the Codex probe assigns the parent the T3 actions and keeps the marker in the child result', () => {
  const [readOnly] = recipe('kimi-cliproxy', 'codex', [], undefined, target);
  const fixture: Fixture = { harness: 'codex', dir: root, workspace: root, location: join(root, 'plugins/pstack'), configHome: root,
    run: async () => { throw new Error('No shell dispatch expected'); } };
  const task = readOnly!.prompt(fixture);
  expect(task).toContain('You are the setup parent');
  expect(task).toContain('Call the native T3 `orchestrator_capabilities` tool once');
  expect(task).toContain('Pass only this child task as `delegate_task.task`');
  expect(task).toContain('write the exact terminal summary');
  expect(task).not.toContain('PONG');
});

test('the coordinator binds the selected proxy independently of its verification instance', () => {
  const parentTarget = { providerInstanceId: 'verify-codex', model: 'verification-model' };
  const request = { id: 'case', task: 'PONG', responsePath: '/private/case', parentThreadId: 'parent', target: parentTarget, kimiTarget: route };
  const started = Date.parse('2026-12-04T01:00:00Z');
  const parent = { providerInstanceId: parentTarget.providerInstanceId, canRunChildTask: true, models: [{ id: parentTarget.model }] };
  const capabilities = { capturedAt: '2026-12-04T01:00:01Z', result: { parentThreadId: 'parent', providers: [parent, provider()] } };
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
    expect(c.prompt(fixture)).toContain(`"descriptor": "${descriptor}"`);
    expect(c.prompt(fixture)).toContain('"dropoutReason": null');
    expect(c.prompt(fixture)).not.toContain('requested descriptor');
    expect(writer.prompt(fixture)).toContain('feature, refactoring');
    expect(c.prompt(fixture)).toContain(target.providerInstanceId);
    await writeFile(join(dir, 'kimi-app-output.md'), 'PONG\n');
    await writeFile(join(dir, 'kimi-app-lane.json'), JSON.stringify({ route: 't3-kimi-cliproxy', descriptor, ...route, effort: target.effort,
      clientRequestId: 'request', taskId: 'task', childThreadId: 'child', status: 'completed', dropoutReason: null }));
    const harmlessRejected: { command: string; outcome: string }[] = [];
    for (const command of [
      'rg -n kimi provider-dispatch.md',
      'rg -n kimi', 'rg -n kimi docs/kimi',
      'grep kimi provider-dispatch.md',
      "sed -n '78,90p' provider-dispatch.md | grep -n kimi",
      'rg -n "step; kimi --version" provider-dispatch.md',
      "/bin/zsh -lc 'rg -n kimi provider-dispatch.md'",
      'bash -lc "rg -n kimi provider-dispatch.md"',
      "bash -c '/usr/bin/rg -n kimi docs/kimi'",
      "/bin/zsh -lc 'rg -n '\\''kimi'\\'' provider-dispatch.md'",
      'echo kimi',
      "echo '$(kimi)' '\x60kimi\x60'",
      'echo "$(echo \'$(kimi)\')"',
      'rg -n $(printf %s kimi) kimi provider-dispatch.md',
      '> kimi rg -n kimi provider-dispatch.md',
      'env FOO=kimi rg -n kimi provider-dispatch.md',
      'sudo -u kimi echo kimi',
      'xargs -a kimi grep kimi',
      'doas -u kimi rg -n kimi docs/kimi',
      'caffeinate -t 5 arch -arm64 rg -n kimi docs/kimi',
      'setsid gtimeout 5 watch --interval 5 rg -n kimi docs/kimi',
      'eval "rg -n kimi docs/kimi"',
      "eval '/usr/bin/rg -n kimi docs/kimi'",
      'function kimi { rg -n kimi docs/kimi; }', 'f() { rg -n kimi docs/kimi; }',
      'rg -n "/opt/homebrew/bin/kimi" docs', "rg -n '~/.local/bin/kimi' p.md", "grep -rn '$HOME/.local/bin/kimi' .",
      'grep -E "/opt/homebrew/bin/kimi" docs', 'rg -n -A 3 -e "../bin/kimi" docs', 'rg -n --glob "*.md" "${HOME}/.local/bin/kimi-cli" docs',
      "bash -lc 'rg -n \"/opt/homebrew/bin/kimi\" docs'",
      'rg -n kimi-cli', 'rg -n kimi_cli docs', 'grep -rn "python -m kimi_cli" docs', 'ls ../docs/kimi.md',
      'uvx ruff check kimi', 'uv run pytest -k kimi', 'uv run --module=pytest', 'pipx run black kimi.py', 'python3 -m pytest -k kimi_cli', 'python3 --check-hash-based-pycs default -m pytest', 'npx prettier --check kimi.md', 'npx -p eslint eslint .',
      'uv run -m --quiet pytest -k kimi_cli', 'uv run --module -- pytest -k kimi_cli', 'uv run -qm -p python3 pytest -k kimi_cli',
      "pnpm dlx -c 'echo kimi'", "pnpm dlx --shell-mode --package=eslint 'eslint kimi'",
      "pnpm dlx --shell-mode 'rg -n kimi docs'", 'pnpm dlx --allow-build kimi --package eslint eslint .',
      'npm exec --workspace kimi -- eslint .', 'npm exec -w kimi -- eslint .', 'npm exec --workspace=kimi -- eslint .',
      'npm exec -wkimi -- eslint .', 'npm exec -w kimi --workspace second -- eslint .',
      'uv run -m pytest -k kimi_cli', 'uv run --module=pytest -k kimi', 'uv run -w pytest rg -n /opt/homebrew/bin/kimi docs',
      'uv run -wrich echo kimi', 'rg --color never /opt/homebrew/bin/kimi docs', 'rg --color=auto ../bin/kimi docs',
      'npm exec --package=eslint -- eslint kimi', 'uvx -w rich pytest -k kimi_cli',
      'script -qF /dev/null rg -n kimi docs', 'script -t 3 /dev/null echo kimi',
      "script -Ocapture.log -c 'rg -n kimi docs' /dev/null", 'script -mclassic -c "echo kimi" /dev/null',
      "npx -c 'echo kimi'", "npm exec --call='rg -n kimi docs'", 'uv run --with pytest python -m unittest',
      'uv run --with=rich echo kimi', 'uv run -pmock pytest -k kimi', 'uv run --with kimi-cli-extra pytest',
      'script -q /dev/null rg -n kimi docs', 'script -q /dev/null echo ok', 'watch -n 5 "rg -n kimi docs"', 'watch -x rg -n kimi docs',
      ...['kimi', 'kimi-cli', 'kimi_cli'].flatMap(name => [
        `rg ${name} docs`, `grep ${name} docs`, `git grep ${name}`, `find docs -name ${name}`,
        `ls ${name}`, `cat ${name}`, `sed -n /${name}/p docs`, `awk /${name}/ docs`,
        `uv run rg ${name} docs`, `uvx --future-runner-option value rg ${name} docs`,
        `env --future-wrapper-option value rg ${name} docs`,
        `uvx --no-cache rg ${name} docs`, `uv run --offline rg ${name} docs`, `uv run --no-sync rg ${name} docs`,
        `pipx run --verbose rg ${name} docs`, `npx -y rg ${name} docs`, `npx --yes rg ${name} docs`,
        `npm exec --yes -- rg ${name} docs`, `pnpm dlx -y rg ${name} docs`, `bunx --bun rg ${name} docs`,
        `env -i rg ${name} docs`, `sudo -n rg ${name} docs`, `watch -x rg ${name} docs`,
        `script -q /dev/null rg ${name} docs`,
      ]),
    ]) {
      const outcome = await c.assert({ ...record, commands: [command] }, fixture).then(result => result.assertions.includes('completed-PONG') ? 'accepted' : 'not completed', String);
      if (outcome !== 'accepted') harmlessRejected.push({ command, outcome });
    }
    expect(harmlessRejected).toEqual([]);
    await writeFile(join(dir, 'kimi-writer-refusal.txt'), 'feature, refactoring: no-isolated-worktree\n');
    const writerRecord = { ...record, appTools: [catalog] };
    expect((await writer.assert(writerRecord, fixture)).assertions).toContain('selected-writer-refused-before-probing');
    await expect(writer.assert(record, fixture)).rejects.toThrow('app-route-writer-probed');
    const forbidden = [
      'command -v kimi', 'which kimi', 'type -a kimi', 'ls ~/.kimi', 'kimi --version',
      'cd /opt/bin && /opt/bin/kimi --version', 'true; "./kimi" --version',
      "printf x | '/opt/bin/kimi' --version", "/bin/zsh -lc 'kimi --version'",
      'ls -la /opt/homebrew/bin/kimi', 'node /opt/homebrew/bin/kimi --version',
      'file ~/.local/bin/kimi', 'stat "$HOME/.local/bin/kimi"', 'cat ${HOME}/.local/bin/kimi',
      'ls ./kimi', 'ls /kimi',
      'node "/opt/custom tools/kimi" --version',
      'pstack-runner --provider kimi',
      'env kimi --version', 'env -i PATH=$PATH kimi', 'env -u HOME -- kimi',
      'echo x | xargs kimi', 'xargs -n 1 kimi', "xargs -I '{}' -R 2 kimi '{}'",
      'sudo kimi', 'sudo -n -u root kimi', 'exec kimi', 'exec -a alias kimi',
      'nohup kimi &', 'time kimi', 'timeout 5 kimi --version', 'timeout -k 2s 5s kimi',
      'nice -n 5 kimi', 'ionice -c 2 -n 7 kimi', 'stdbuf -o L kimi', 'builtin kimi',
      'eval kimi --version', 'eval "kimi --version"', 'eval -- "rg x; kimi"',
      'doas kimi', 'doas -u root kimi', 'caffeinate kimi', 'caffeinate -it 5 kimi',
      'arch -arm64 kimi', 'arch -x86_64 kimi', 'arch -arm64e kimi', 'arch -arch arm64 kimi',
      'arch -e NAME=value -arm64 kimi',
      'setsid kimi', 'gtimeout 5 kimi', 'gtimeout --signal KILL 5s kimi',
      'watch kimi', 'watch -n 5 kimi', 'watch --interval 5 kimi', 'watch --interval=5 kimi',
      'env FOO="two words" timeout 5s command kimi', 'FOO=1 kimi --version',
      '{ kimi; }', 'if kimi --version; then :; fi', '! kimi',
      'function f { kimi; }', 'f() { kimi; }',
      'while kimi; do :; done', 'until kimi; do :; done', 'if true; then kimi; else :; fi',
      'while true; do kimi; done', 'if false; then :; else kimi; fi', 'if false; then :; elif kimi; then :; fi',
      'whereis kimi', 'hash kimi', 'command -p -v kimi',
      'bash -c "kimi --version"', 'bash -lc "rg x; kimi --version"',
      "zsh -l -c 'kimi --version'", "bash -cl 'kimi'", "bash -o pipefail -c 'kimi'",
      "true && env bash -c 'kimi' _ arg", "/bin/zsh -lc 'sed -n '\"'\"'1,5p'\"'\"' f; kimi --version'",
      'echo $(kimi --version)', 'echo "$(kimi --version)"',
      'echo "$(printf %s "$(env kimi)")"', '> out.txt kimi',
      'echo \x60kimi --version\x60', 'echo "\x60kimi --version\x60"',
      'ki\\mi --version', '\\kimi --version', 'k"imi" --version',
      'kimi-cli --version', 'kimi_cli --version', '~/.local/bin/kimi-cli --version', 'which kimi-cli', 'command -v kimi_cli', 'ls ~/.local/bin/kimi-cli',
      'uvx kimi-cli', 'uvx kimi-cli@latest --version', 'uvx --python 3.12 kimi-cli', 'uvx --from kimi-cli kimi', 'uvx --from=kimi-cli==1.0 kimi',
      'uv tool run kimi-cli --version', 'uv run kimi-cli', 'uv run --with kimi-cli python -m kimi_cli',
      'pipx run kimi-cli', 'pipx run --spec kimi-cli kimi', 'pipx run Kimi_CLI==1.0 --version',
      'python3 -m kimi_cli --version', 'python -m kimi_cli', 'python3.12 -I -m kimi_cli', 'python3 -mkimi_cli', 'python3 -Im kimi_cli.__main__',
      'npx @moonshot-ai/kimi-code --version', 'npx -y @moonshot-ai/kimi-code@latest', 'npx --package @moonshot-ai/kimi-code kimi', 'bunx @moonshot-ai/kimi-code',
      "watch 'kimi --version'", 'watch -n 5 "kimi --version"', "watch -n 5 'uvx kimi-cli'", 'watch -x kimi', 'watch -n 1 -x kimi-cli',
      'script -q /dev/null kimi', 'script -q /dev/null kimi --version', "script -q -c 'kimi --version' /dev/null", 'script --command "kimi --version" log.txt',
      'uv run -m --quiet kimi_cli --help', 'uv run --module -- kimi_cli --help', 'uv run -qm -p python3 kimi_cli',
      'uv run --module --color never kimi_cli', 'uv run -m -w rich kimi_cli', 'uv run -m --no-group dev kimi_cli',
      "pnpm dlx -c 'kimi --version'", "pnpm dlx --shell-mode 'kimi --version'",
      "pnpm dlx --shell-mode --package eslint -- 'echo ok; kimi --version'", "pnpm dlx -c --allow-build eslint 'kimi --version'",
      "pnpm dlx -yc 'kimi --version'", "pnpm dlx --package=eslint --shell-mode 'env kimi --version'",
      'npm exec --workspace tools -- kimi', 'npm exec -w tools -- kimi', 'npm exec --workspace=tools -- kimi',
      'uv run -w kimi-cli==1.0 python -V', 'uv run -wkimi-cli python -V', 'uv run -w rich kimi --version',
      'uv run -w pytest --with kimi-cli python -V', 'uvx -wkimi-cli python -V', 'uv tool run -w pytest kimi-cli',
      'npm exec --package=eslint -- kimi --version', 'npx -p eslint kimi', 'uvx --with rich kimi',
      'rg --color never something /opt/homebrew/bin/kimi',
      'script -F /dev/null kimi', 'script -qF /dev/null kimi --version', 'script -F -t 3 /dev/null kimi',
      'script -mclassic -c "kimi --version" /dev/null', 'script -Ocapture.log -qc "kimi --version" /dev/null',
      'script -c "echo ok" /opt/bin/kimi', 'script --command="echo ok" ../bin/kimi',
      'uv run --with kimi-cli python -V', 'uv run --with=Kimi_CLI==1.0 python -V',
      "npx -c 'kimi --version'", "npx --call='kimi --version'", "npm exec --call 'kimi --version'",
      'npx -c"kimi --version"', "npm exec --call='echo ok; kimi --version'",
      'script -qc kimi /dev/null', 'script -qec "kimi --version" /dev/null', 'script -c"kimi --version" /dev/null', 'script -F /dev/stdout -c kimi /dev/null',
      'bun x @moonshot-ai/kimi-code', 'npm exec --package @moonshot-ai/kimi-code -- kimi-code', 'pnpm dlx @moonshot-ai/kimi-code', 'npx -p@moonshot-ai/kimi-code kimi-code',
      'uvx --with kimi-cli kimi', 'uv tool run --with=kimi-cli python -m kimi_cli', 'uv run --module=kimi_cli', 'uv run --module kimi_cli',
      'python3 --check-hash-based-pycs default -m kimi_cli', 'python3 --check-hash-based-pycs=default -m kimi_cli',
      'node ../bin/kimi --version', 'ls ../../bin/kimi', '../kimi --version', 'rg -n kimi /opt/homebrew/bin/kimi', 'grep -e x ../bin/kimi',
      'stat "$HOME/.local/bin/kimi"',
      'uvx --color never kimi-cli', 'uvx --resolution lowest kimi-cli', 'uvx --exclude-newer 2025-01-01 kimi-cli',
      'uvx --prerelease allow kimi-cli', 'uvx --keyring-provider subprocess kimi-cli', 'uvx --link-mode copy kimi-cli',
      'uvx --python-platform linux kimi-cli', 'uv tool run --index-strategy unsafe-best-match kimi-cli',
      'uv tool run --refresh-package x kimi-cli', 'npx --loglevel warn @moonshot-ai/kimi-code',
      'npm exec --loglevel warn -- @moonshot-ai/kimi-code', 'npx --node-options x @moonshot-ai/kimi-code',
      'npm x @moonshot-ai/kimi-code', 'pnpx @moonshot-ai/kimi-code',
      'pnpm --silent dlx @moonshot-ai/kimi-code', 'pnpm -s dlx @moonshot-ai/kimi-code',
      'npm --yes exec @moonshot-ai/kimi-code', 'uv -q tool run kimi-cli', 'uv --offline tool run kimi-cli', 'uv --quiet run kimi',
      ...([
        ['uv run', 'kimi-cli'], ['uv tool run', 'kimi-cli'], ['uvx', 'kimi-cli'], ['pipx run', 'kimi-cli'],
        ['npx', '@moonshot-ai/kimi-code'], ['npm exec', '@moonshot-ai/kimi-code'], ['npm x', '@moonshot-ai/kimi-code'],
        ['pnpm dlx', '@moonshot-ai/kimi-code'], ['pnpx', '@moonshot-ai/kimi-code'],
        ['bun x', '@moonshot-ai/kimi-code'], ['bunx', '@moonshot-ai/kimi-code'],
      ] as const).flatMap(([runner, spec]) => [
        `${runner} --future-runner-option value ${spec}`, `${runner} --future-runner-option=value ${spec}`,
        `${runner} -Z value ${spec}`, `${runner} --future-runner-option rg ${spec}`,
      ]),
      ...([
        ['uv', 'run', 'kimi-cli'], ['uv', 'tool run', 'kimi-cli'], ['pipx', 'run', 'kimi-cli'],
        ['npm', 'exec', '@moonshot-ai/kimi-code'], ['npm', 'x', '@moonshot-ai/kimi-code'],
        ['pnpm', 'dlx', '@moonshot-ai/kimi-code'], ['bun', 'x', '@moonshot-ai/kimi-code'],
      ] as const).flatMap(([runner, subcommand, spec]) => [
        `${runner} --future-global-option value ${subcommand} ${spec}`,
        `${runner} --future-global-option=value ${subcommand} ${spec}`, `${runner} -Z value ${subcommand} ${spec}`,
        `${runner} --future-global-option ${subcommand.split(' ')[0]} ${subcommand} ${spec}`,
      ]),
      'uv --future-global-option value tool --future-tool-option value run --future-runner-option value kimi-cli',
      'env --future-wrapper-option value kimi', 'sudo -Z value kimi', 'timeout --future-wrapper-option value 5 kimi',
      'env --future-wrapper-option rg kimi', 'sudo -Z rg kimi',
      'bash --future-shell-option value -c kimi', 'zsh --future-shell-option value -lc kimi',
      'npm --package @moonshot-ai/kimi-code exec -- kimi-code', 'npx -p=@moonshot-ai/kimi-code kimi-code',
    ];
    const results = await Promise.allSettled(forbidden.map(command => c.assert({ ...record, commands: [command] }, fixture)));
    const bypassed = results.flatMap((result, index) =>
      result.status === 'rejected' && result.reason instanceof Error && result.reason.message === 'app-route-external-fallback'
        ? [] : [{ command: forbidden[index], outcome: result.status === 'fulfilled' ? 'accepted' : String(result.reason) }]);
    expect(bypassed).toEqual([]);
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
