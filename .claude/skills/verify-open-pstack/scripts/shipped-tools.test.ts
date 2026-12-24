import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { recipe, type Case, type Fixture } from '../features/recipes.ts';
import { parseSession } from './harness.ts';
import { command } from './io.ts';
import type { Harness, SessionRecord } from './types.ts';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const workspace = resolve(import.meta.dir, '../../../..');
const location = join(workspace, 'plugins/pstack');
const orchCli = join(location, 'skills/poteto-mode/scripts/orch/orch.ts');

async function makeFixture(harness: Harness): Promise<Fixture> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'pstack-orch-recipe-')));
  roots.push(dir);
  return { harness, dir, workspace, location, configHome: dir, run: command };
}

interface CapturedStep {
  readonly id: string;
  readonly command: string;
  readonly output: string;
  readonly exitCode: number;
  readonly rawCommand?: string;
}

const shQuote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

function shlexQuote(text: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(text)) return text;
  let out = '';
  for (let i = 0; i < text.length;) {
    const ch = text[i]!;
    if (ch === "'") {
      let end = i;
      while (end < text.length && text[end] === "'") end += 1;
      out += `"${text.slice(i, end)}"`;
      i = end;
      continue;
    }
    let end = i;
    while (end < text.length && text[end] !== "'") end += 1;
    const chunk = text.slice(i, end);
    if (/[$`\\"\n]/.test(chunk)) {
      out += `'${chunk}'`;
    } else {
      out += `"${chunk}"`;
    }
    i = end;
  }
  return out;
}

function shlexWrapMixed(cmd: string): string {
  let out = '';
  for (let i = 0; i < cmd.length;) {
    if (cmd[i] === '"') {
      let end = i + 1;
      while (end < cmd.length && cmd[end] !== '"') end += 1;
      const body = cmd.slice(i, end + 1);
      if (end < cmd.length) {
        out += `'${body}'`;
        i = end + 1;
        continue;
      }
    }
    let end = i;
    while (end < cmd.length && cmd[end] !== '"') end += 1;
    const segment = cmd.slice(i, end);
    if (segment.length > 0) {
      out += `"${segment.replace(/([\\"$`])/g, '\\$1')}"`;
    }
    i = end;
  }
  return out;
}

function extractSteps(prompt: string): string[] {
  const steps: string[] = [];
  for (const line of prompt.split('\n')) {
    const match = /^\d+\. ((?:if )?bun .+)$/.exec(line);
    if (match) steps.push(match[1]!);
  }
  return steps;
}

function buildStream(harness: Harness, steps: readonly CapturedStep[], extra: readonly Record<string, unknown>[] = [], codexQuoting: 'single' | 'shlex' = 'single'): { stream: string; rollout: string } {
  if (harness === 'claude') {
    const events: Record<string, unknown>[] = [
      { type: 'user', isReplay: true, message: { role: 'user', content: '<command-name>/pstack:poteto-mode</command-name>' } },
    ];
    for (const step of steps) {
      events.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id: step.id, name: 'Bash', input: { command: step.rawCommand ?? step.command } }] } });
      events.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: step.id, is_error: step.exitCode !== 0, content: step.output }] } });
    }
    events.push(...extra);
    events.push({ type: 'result', subtype: 'success', is_error: false, result: 'done' });
    return { stream: `${events.map(event => JSON.stringify(event)).join('\n')}\n`, rollout: '' };
  }
  const events: Record<string, unknown>[] = [];
  for (const step of steps) {
    const encoded = step.rawCommand ?? `/bin/zsh -lc ${codexQuoting === 'shlex' ? (step.command.includes('"$?"') ? shlexWrapMixed(step.command) : shlexQuote(step.command)) : shQuote(step.command)}`;
    events.push({
      type: 'item.completed',
      item: {
        id: step.id,
        type: 'command_execution',
        command: encoded,
        aggregated_output: step.output,
        exit_code: step.exitCode,
      },
    });
  }
  events.push(...extra);
  events.push({ type: 'item.completed', item: { id: 'final', type: 'agent_message', text: 'done' } });
  const rollout = `${JSON.stringify({
    type: 'response_item',
    payload: {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: '<skill>\n<name>pstack:poteto-mode</name>\n<path>/tmp/plugins/cache/open-pstack/pstack/skills/poteto-mode/SKILL.md</path>\n</skill>' }],
    },
  })}\n`;
  return { stream: `${events.map(event => JSON.stringify(event)).join('\n')}\n`, rollout };
}

function parseSteps(harness: Harness, steps: readonly CapturedStep[], started: number, extra: readonly Record<string, unknown>[] = [], codexQuoting: 'single' | 'shlex' = 'single'): SessionRecord {
  const { stream, rollout } = buildStream(harness, steps, extra, codexQuoting);
  return parseSession(harness, stream, 0, started, rollout);
}

async function runPreparedOrch(harness: Harness, injectDeadLockAfterInit = false): Promise<{ f: Fixture; c: Case; started: number; steps: CapturedStep[]; record: SessionRecord }> {
  const f = await makeFixture(harness);
  const c = recipe('shipped-tools', harness).find(item => item.id === 'orch')!;
  const started = Date.now() - 1000;
  await c.prepare!(f);
  const commands = extractSteps(c.prompt(f));
  expect(commands).toHaveLength(15);
  const steps: CapturedStep[] = [];
  for (const [index, cmd] of commands.entries()) {
    const proc = Bun.spawnSync(['sh', '-c', cmd], { cwd: f.dir, stdout: 'pipe', stderr: 'pipe' });
    expect(proc.exitCode).toBe(0);
    steps.push({ id: `step_${index + 1}`, command: cmd, output: `${proc.stdout.toString()}${proc.stderr.toString()}`, exitCode: proc.exitCode });
    if (injectDeadLockAfterInit && index === 0) {
      const exited = Bun.spawn(['true']);
      await exited.exited;
      await writeFile(join(f.dir, 'orch-store/.orch.lock'), `${exited.pid}\n`);
    }
  }
  return { f, c, started, steps, record: parseSteps(harness, steps, started) };
}

describe('shipped-tools orch recipe', () => {
  for (const harness of ['claude', 'codex'] as const) {
    test(`${harness}: exposes log and orch cases with non-leaking nonce prompt`, async () => {
      const cases = recipe('shipped-tools', harness);
      expect(cases.map(item => item.id)).toEqual(['log', 'orch']);
      const orch = cases[1]!;
      expect(orch.codexSandbox).toBe('danger-full-access');
      const f = await makeFixture(harness);
      await orch.prepare!(f);
      const firstPrompt = orch.prompt(f);
      expect(firstPrompt).toContain(orchCli);
      expect(firstPrompt).toContain(join(f.dir, 'orch-store'));
      expect(firstPrompt).not.toContain('without `cd`');
      expect(firstPrompt).toContain('bootstraps `commander`');
      for (const leak of [
        'state must be pending, running, blocked, needs-verify, done, abandoned, or zombie-reconciled',
        'is NOT-VERIFIED',
        'self-report cannot replace a verifier verdict',
        'verdict unit-test-verified cannot replace verifier verdict verifier-failed',
        'has verdict verifier-failed',
        'has verdict verifier-blocked',
      ]) {
        expect(firstPrompt).not.toContain(leak);
      }
      const firstFailSha = /fail-[0-9a-f]{8}/.exec(firstPrompt)?.[0];
      expect(firstFailSha).toBeDefined();
      await orch.prepare!(f);
      const secondFailSha = /fail-[0-9a-f]{8}/.exec(orch.prompt(f))?.[0];
      expect(secondFailSha).toBeDefined();
      expect(secondFailSha).not.toBe(firstFailSha);
    });

    test(`${harness}: passes through native parseSession with benign read-only auxiliary commands`, async () => {
      const { f, c, started, steps } = await runPreparedOrch(harness);
      const auxiliary: CapturedStep[] = [
        { id: 'aux_pwd', command: 'pwd', output: `${f.dir}\n`, exitCode: 0 },
        { id: 'aux_ls', command: 'ls', output: 'orch-store\n', exitCode: 0 },
        { id: 'aux_ls_err', command: `ls ${shQuote(f.dir)} 2>/dev/null`, output: 'orch-store\n', exitCode: 0 },
        { id: 'aux_ls_both', command: `ls ${shQuote(f.dir)} 2>&1`, output: 'orch-store\n', exitCode: 0 },
        { id: 'aux_cat', command: `cat ${shQuote(join(location, 'skills/poteto-mode/playbooks/orchestrate.md'))}`, output: '### Orchestrate\n', exitCode: 0 },
        { id: 'aux_rg', command: `rg -n install ${shQuote(join(workspace, '.claude/skills/verify-open-pstack/SKILL.md'))}`, output: '1:install\n', exitCode: 0 },
        { id: 'aux_sed', command: `sed -n '1,20p' ${shQuote(join(location, 'skills/poteto-mode/playbooks/orchestrate.md'))}`, output: '### Orchestrate\n', exitCode: 0 },
        { id: 'aux_git', command: 'git status --short', output: '', exitCode: 0 },
      ];
      const record = parseSteps(harness, [...auxiliary, ...steps], started);
      const result = await c.assert(record, f);
      expect(result.assertions).toEqual([
        'skill-loaded',
        'invalid-state-rejected',
        'unverified-done-rejected',
        'failed-unnamed-self-report-rejected',
        'failed-named-self-report-rejected',
        'failed-done-rejected',
        'blocked-unnamed-self-report-rejected',
        'blocked-done-rejected',
        'file:units.tsv',
        'file:ledger.tsv',
        'file:status.md',
        'tool-ran:orch',
        'orch-state-verified',
      ]);
      expect(result.files).toEqual([
        join(f.dir, 'orch-store/units.tsv'),
        join(f.dir, 'orch-store/ledger.tsv'),
        join(f.dir, 'orch-store/status.md'),
      ]);
    });

    test(`${harness}: rejects failed steps, unguarded failures, wrong stores, missing/reordered steps, cross-step diagnostics, and real stale-lock recovery`, async () => {
      const { f, c, started, steps } = await runPreparedOrch(harness);
      const storeDir = join(f.dir, 'orch-store');
      const otherStore = join(f.dir, 'other-store');

      await expect(c.assert(parseSteps(harness, steps.map((s, i) => i === 3 ? { ...s, exitCode: 1 } : s), started), f)).rejects.toThrow('orch-step-failed:4');
      await expect(c.assert(parseSteps(harness, steps.map((s, i) => i === 14 ? { ...s, exitCode: 1 } : s), started), f)).rejects.toThrow('orch-step-failed:15');
      await expect(
        c.assert(parseSteps(harness, steps.map((s, i) => i === 3 ? { ...s, command: s.command.replace(/^if /, '').replace(/; then exit 1; else test "\$\?" -eq 1; fi$/, '') } : s), started), f)
      ).rejects.toThrow('orch-unexpected-step:4');
      await expect(
        c.assert(parseSteps(harness, steps.map((s, i) => i === 3 ? { ...s, command: s.command.replaceAll(storeDir, otherStore) } : s), started), f)
      ).rejects.toThrow('orch-unexpected-step:4');
      await expect(c.assert(parseSteps(harness, steps.slice(0, 14), started), f)).rejects.toThrow('orch-step-missing:15');

      const reordered = [...steps];
      [reordered[1], reordered[2]] = [reordered[2]!, reordered[1]!];
      await expect(c.assert(parseSteps(harness, reordered, started), f)).rejects.toThrow('orch-unexpected-step:2');

      const needle = 'state must be pending, running, blocked, needs-verify, done, abandoned, or zombie-reconciled';
      await expect(
        c.assert(parseSteps(harness, steps.map((s, i) => i === 3 ? { ...s, output: '' } : i === 4 ? { ...s, output: `${s.output}\n${needle}` } : s), started), f)
      ).rejects.toThrow('orch-rejection-missing:invalid-state-rejected');
      await expect(
        c.assert(parseSteps(harness, steps.map((s, i) => i === 3 ? { ...s, command: `${s.command} # ${needle}` } : s), started), f)
      ).rejects.toThrow('orch-output-spoofed:invalid-state-rejected');

      const stale = await runPreparedOrch(harness, true);
      expect(stale.steps[1]!.output).toContain('replacing stale store lock');
      await expect(stale.c.assert(stale.record, stale.f)).rejects.toThrow('orch-unexpected-lock-recovery');
    });

    test(`${harness}: rejects non-read-only auxiliary shell commands`, async () => {
      const { f, c, started, steps } = await runPreparedOrch(harness);
      for (const cmd of [
        `printf 'x\\n' > orch-store/units.tsv`,
        `sed -i '' 's/pending/done/' orch-store/units.tsv`,
        `sed -n '1w orch-store/units.tsv' /etc/hosts`,
        `python3 -c "print(1)"`,
        `bun -e "console.log(1)"`,
        `rsync -a /tmp/x orch-store/`,
        `ed orch-store/units.tsv`,
        `patch orch-store/units.tsv`,
        `curl -o orch-store/units.tsv http://example.com`,
        `sort -o orch-store/units.tsv orch-store/units.tsv`,
        `ls $(touch x)`,
        `ls "$(touch x)"`,
        `cat x > orch-store/units.tsv`,
        `rg --pre sh foo SKILL.md`,
        `git -c core.fsmonitor=x status`,
      ]) {
        const writeStep: CapturedStep = { id: 'shell_write', command: cmd, output: '', exitCode: 0 };
        await expect(c.assert(parseSteps(harness, [...steps, writeStep], started), f)).rejects.toThrow('orch-store-shell-write');
      }
    });
  }

  test('codex: decodes literal Rust shlex 1.3.0 mixed-quote expected-failure and bare commands', async () => {
    const { f, c, started, steps } = await runPreparedOrch('codex');
    const storeDir = join(f.dir, 'orch-store');
    const literalStep4 = `/bin/zsh -lc "if bun '${orchCli}' --store '${storeDir}' unit set u-fail --state shipped; then exit 1; else test \\""'$?" -eq 1; fi'`;
    const mixedSteps = steps.map((step, index) => index === 3 ? { ...step, rawCommand: literalStep4 } : step);
    const aux: CapturedStep[] = [
      { id: 'bare_pwd', command: 'pwd', rawCommand: '/bin/zsh -lc pwd', output: `${f.dir}\n`, exitCode: 0 },
      { id: 'bare_ls', command: 'ls', rawCommand: '/bin/zsh -lc ls', output: 'orch-store\n', exitCode: 0 },
    ];
    const record = parseSteps('codex', [...aux, ...mixedSteps], started, [], 'shlex');
    expect((await c.assert(record, f)).assertions).toContain('invalid-state-rejected');

    const compound: CapturedStep = {
      id: 'compound_evil',
      command: 'pwd',
      rawCommand: `/bin/zsh -lc 'pwd' && printf x > orch-store/units.tsv`,
      output: '',
      exitCode: 0,
    };
    await expect(c.assert(parseSteps('codex', [...mixedSteps, compound], started, [], 'shlex'), f)).rejects.toThrow('orch-store-shell-write');
  });

  test('rejects missing skill load, Codex file_change, and Claude relative Write through native parseSession', async () => {
    const claude = await runPreparedOrch('claude');
    await expect(claude.c.assert({ ...claude.record, skills: [] }, claude.f)).rejects.toThrow('skill-not-loaded:pstack:poteto-mode');

    for (const toolName of ['Write', 'Edit', 'NotebookEdit']) {
      const writeEvent = {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'write_1', name: toolName, input: { file_path: 'orch-store/units.tsv' } }] },
      };
      const record = parseSteps('claude', claude.steps, claude.started, [writeEvent]);
      await expect(claude.c.assert(record, claude.f)).rejects.toThrow('orch-store-hand-edited');
    }

    const codex = await runPreparedOrch('codex');
    const fileChangeEvent = {
      type: 'item.completed',
      item: {
        id: 'fc_1',
        type: 'file_change',
        status: 'completed',
        changes: [{ path: join(codex.f.dir, 'orch-store/units.tsv'), kind: { type: 'update' }, diff: 'tampered' }],
      },
    };
    const codexRecord = parseSteps('codex', codex.steps, codex.started, [fileChangeEvent]);
    await expect(codex.c.assert(codexRecord, codex.f)).rejects.toThrow('orch-store-hand-edited');
  });

  test('rejects leftover lock file, tampered units/ledger/status, future timestamps, and duplicate summary markers', async () => {
    const { f, c, record } = await runPreparedOrch('codex');
    const storeDir = join(f.dir, 'orch-store');
    const unitsPath = join(storeDir, 'units.tsv');
    const ledgerPath = join(storeDir, 'ledger.tsv');
    const statusPath = join(storeDir, 'status.md');
    const origUnits = await readFile(unitsPath, 'utf8');
    const origLedger = await readFile(ledgerPath, 'utf8');
    const origStatus = await readFile(statusPath, 'utf8');

    const lockPath = join(storeDir, '.orch.lock');
    await writeFile(lockPath, '12345\n');
    await expect(c.assert(record, f)).rejects.toThrow('orch-lock-left-behind');
    await rm(lockPath);

    await writeFile(unitsPath, origUnits.replace('\tbuild\tpending\t', '\tbuild\tdone\t'));
    await expect(c.assert(record, f)).rejects.toThrow('orch-units-mismatch');
    await writeFile(unitsPath, origUnits);

    const ledgerLines = origLedger.replace(/\r?\n$/, '').split('\n');
    await writeFile(ledgerPath, `${[ledgerLines[0], ledgerLines[1], ledgerLines[3]].join('\n')}\n`);
    await expect(c.assert(record, f)).rejects.toThrow('orch-ledger-mismatch');

    await writeFile(ledgerPath, `${origLedger}42\tfail\tunit-test-verified\treports/extra.md\t\t${new Date().toISOString()}\n`);
    await expect(c.assert(record, f)).rejects.toThrow('orch-ledger-mismatch');

    const staleRow = ledgerLines[1]!.split('\t');
    staleRow[5] = new Date(record.started - 60_000).toISOString();
    await writeFile(ledgerPath, `${[ledgerLines[0], staleRow.join('\t'), ledgerLines[2], ledgerLines[3]].join('\n')}\n`);
    await expect(c.assert(record, f)).rejects.toThrow('orch-ledger-mismatch');

    const futureRow = ledgerLines[1]!.split('\t');
    futureRow[5] = new Date(Date.now() + 60_000).toISOString();
    await writeFile(ledgerPath, `${[ledgerLines[0], futureRow.join('\t'), ledgerLines[2], ledgerLines[3]].join('\n')}\n`);
    await expect(c.assert(record, f)).rejects.toThrow('orch-ledger-mismatch');

    const row2 = ledgerLines[2]!.split('\t');
    const row3 = ledgerLines[3]!.split('\t');
    row2[5] = new Date(record.started + 500).toISOString();
    row3[5] = new Date(record.started + 200).toISOString();
    await writeFile(ledgerPath, `${[ledgerLines[0], ledgerLines[1], row2.join('\t'), row3.join('\t')].join('\n')}\n`);
    await expect(c.assert(record, f)).rejects.toThrow('orch-ledger-mismatch');
    await writeFile(ledgerPath, origLedger);

    await writeFile(statusPath, origStatus.replace('"verifier-failed":1', '"verifier-failed":0'));
    await expect(c.assert(record, f)).rejects.toThrow('orch-status-mismatch');

    const marker = /<!-- orch-summary .+ -->/.exec(origStatus)![0]!;
    await writeFile(statusPath, `${origStatus}\n${marker}\n`);
    await expect(c.assert(record, f)).rejects.toThrow('orch-status-mismatch');
  });
});
