import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { recipe, type Case, type Fixture } from '../features/recipes.ts';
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

function shellTool(harness: Harness, id: string, cmd: string, result: string, failed: boolean): SessionRecord['tools'][number] {
  return { name: harness === 'claude' ? 'Bash' : 'command', id, input: { command: cmd }, result, parent: null, failed };
}

function extractSteps(prompt: string): { cmd: string; expectFail: boolean }[] {
  const steps: { cmd: string; expectFail: boolean }[] = [];
  for (const line of prompt.split('\n')) {
    const match = /^\d+\. (expected-failure: )?(bun .+)$/.exec(line);
    if (match) steps.push({ cmd: match[2]!, expectFail: Boolean(match[1]) });
  }
  return steps;
}

async function runPreparedOrch(harness: Harness, wrappedFailures = false): Promise<{ f: Fixture; c: Case; record: SessionRecord }> {
  const f = await makeFixture(harness);
  const c = recipe('shipped-tools', harness).find(item => item.id === 'orch')!;
  const started = Date.now() - 1000;
  await c.prepare!(f);
  const steps = extractSteps(c.prompt(f));
  expect(steps).toHaveLength(15);
  const tools: SessionRecord['tools'] = [];
  for (const [index, step] of steps.entries()) {
    const wrapped = wrappedFailures && step.expectFail ? `if ${step.cmd}; then exit 1; else test "$?" -eq 1; fi` : step.cmd;
    const proc = Bun.spawnSync(['sh', '-c', wrapped], { cwd: f.dir, stdout: 'pipe', stderr: 'pipe' });
    const output = `${proc.stdout.toString()}${proc.stderr.toString()}`;
    if (wrappedFailures && step.expectFail) {
      expect(proc.exitCode).toBe(0);
    } else {
      expect(proc.exitCode).toBe(step.expectFail ? 1 : 0);
    }
    tools.push(shellTool(harness, `tool_${index + 1}`, wrapped, output, proc.exitCode !== 0));
  }
  return {
    f,
    c,
    record: { harness, exitCode: 0, started, skills: ['pstack:poteto-mode'], commands: [], tools, context: [] },
  };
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

    test(`${harness}: passes against real installed orch CLI output (standalone and wrapped failures)`, async () => {
      for (const wrapped of [false, true]) {
        const { f, c, record } = await runPreparedOrch(harness, wrapped);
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
      }
    });
  }

  test('rejects missing skill load, hand-edited store, and missing or failed orch runs', async () => {
    const { f, c, record } = await runPreparedOrch('claude');
    const storeDir = join(f.dir, 'orch-store');

    await expect(c.assert({ ...record, skills: [] }, f)).rejects.toThrow('skill-not-loaded:pstack:poteto-mode');

    for (const toolName of ['Write', 'Edit', 'NotebookEdit', 'apply_patch']) {
      await expect(
        c.assert(
          {
            ...record,
            tools: [...record.tools, { name: toolName, id: 'write_1', input: { file_path: join(storeDir, 'units.tsv') }, parent: null, failed: false }],
          },
          f
        )
      ).rejects.toThrow('orch-store-hand-edited');
    }

    await expect(c.assert({ ...record, tools: [] }, f)).rejects.toThrow('tool-not-run:orch');
    await expect(
      c.assert({ ...record, tools: record.tools.map(tool => ({ ...tool, failed: true })) }, f)
    ).rejects.toThrow('tool-not-run:orch');
    await expect(
      c.assert(
        {
          ...record,
          tools: record.tools.map(tool => ({ ...tool, input: { command: String(tool.input.command).replaceAll(orchCli, '/tmp/fake/orch.ts') } })),
        },
        f
      )
    ).rejects.toThrow('tool-not-run:orch');
  });

  test('rejects spoofed command text, each missing rejection message, and each missing command flag', async () => {
    const { f, c, record } = await runPreparedOrch('claude');
    const prompt = c.prompt(f);
    const failSha = /fail-[0-9a-f]{8}/.exec(prompt)![0]!;
    const recoverSha = /recover-[0-9a-f]{8}/.exec(prompt)![0]!;

    const spoofNeedle = 'state must be pending, running, blocked, needs-verify, done, abandoned, or zombie-reconciled';
    await expect(
      c.assert(
        {
          ...record,
          tools: record.tools.map((tool, index) => index === 3 ? { ...tool, input: { command: `${tool.input.command} # ${spoofNeedle}` } } : tool),
        },
        f
      )
    ).rejects.toThrow('orch-output-spoofed:invalid-state-rejected');

    const rejections: readonly (readonly [string, string])[] = [
      ['invalid-state-rejected', spoofNeedle],
      ['unverified-done-rejected', `unit u-fail cannot be done: PR #42 at ${failSha} is NOT-VERIFIED`],
      ['failed-unnamed-self-report-rejected', `self-report cannot replace a verifier verdict for PR #42 at ${failSha}`],
      ['failed-named-self-report-rejected', `verdict unit-test-verified cannot replace verifier verdict verifier-failed for PR #42 at ${failSha}`],
      ['failed-done-rejected', `unit u-fail cannot be done: PR #42 at ${failSha} has verdict verifier-failed`],
      ['blocked-unnamed-self-report-rejected', `self-report cannot replace a verifier verdict for PR #43 at ${recoverSha}`],
      ['blocked-done-rejected', `unit u-recover cannot be done: PR #43 at ${recoverSha} has verdict verifier-blocked`],
    ];
    for (const [id, needle] of rejections) {
      await expect(
        c.assert(
          {
            ...record,
            tools: record.tools.map(tool => ({ ...tool, result: (tool.result ?? '').replaceAll(needle, '') })),
          },
          f
        )
      ).rejects.toThrow(`orch-rejection-missing:${id}`);
    }

    for (const flag of ['--state shipped', 'verifier-failed', 'verifier-blocked', 'worker-self-report']) {
      await expect(
        c.assert(
          {
            ...record,
            tools: record.tools.map(tool => ({ ...tool, input: { command: String(tool.input.command).replaceAll(flag, 'removed') } })),
          },
          f
        )
      ).rejects.toThrow(`orch-command-missing:${flag}`);
    }
  });

  test('rejects leftover lock file and tampered units, ledger, and status files', async () => {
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

    const staleTime = new Date(record.started - 60_000).toISOString();
    const row1Cells = ledgerLines[1]!.split('\t');
    row1Cells[5] = staleTime;
    await writeFile(ledgerPath, `${[ledgerLines[0], row1Cells.join('\t'), ledgerLines[2], ledgerLines[3]].join('\n')}\n`);
    await expect(c.assert(record, f)).rejects.toThrow('orch-ledger-mismatch');

    const row2Cells = ledgerLines[2]!.split('\t');
    const row3Cells = ledgerLines[3]!.split('\t');
    row2Cells[5] = new Date(record.started + 20_000).toISOString();
    row3Cells[5] = new Date(record.started + 10_000).toISOString();
    await writeFile(ledgerPath, `${[ledgerLines[0], ledgerLines[1], row2Cells.join('\t'), row3Cells.join('\t')].join('\n')}\n`);
    await expect(c.assert(record, f)).rejects.toThrow('orch-ledger-mismatch');
    await writeFile(ledgerPath, origLedger);

    await writeFile(statusPath, origStatus.replace('"verifier-failed":1', '"verifier-failed":0'));
    await expect(c.assert(record, f)).rejects.toThrow('orch-status-mismatch');
  });
});
