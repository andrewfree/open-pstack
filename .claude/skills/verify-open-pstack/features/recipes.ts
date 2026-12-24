import { Database } from 'bun:sqlite';
import { lstat, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha256, type Command } from '../scripts/io.ts';
import type { Harness, SessionRecord } from '../scripts/types.ts';
import type { T3CompletionTarget } from '../scripts/t3-completion.ts';

export interface Fixture {
  harness: Harness;
  dir: string;
  workspace: string;
  location: string;
  configHome: string;
  run: Command;
}
export interface Evidence { assertions: string[]; files: string[] }
export interface Case {
  id: string;
  cwd?: 'workspace';
  runnerTarget?: AppRoute;
  /** Codex parents that launch external provider CLIs or bootstrap shipped tool dependencies need network and writes outside the fixture. */
  codexSandbox?: 'danger-full-access';
  prepare?(fixture: Fixture): Promise<void>;
  completionTarget?(): T3CompletionTarget;
  cleanup?(fixture: Fixture): Promise<void>;
  prompt(fixture: Fixture): string;
  assert(record: SessionRecord, fixture: Fixture): Promise<Evidence>;
}

export interface AppRoute { providerInstanceId: string; model: string }
export interface KimiRunner extends AppRoute { effort: string; serviceTier?: string }
export const DEFAULT_ROLES: Record<Harness, string> = { claude: 'bug-fix', codex: 'feature, refactoring' };
export const ROUTE = /^([a-z][a-z0-9-]*):([A-Za-z0-9._/-]+)@([a-z]+)$/;
const SETUP_DESCRIPTOR = 'claude:opus@high';
const DESCRIPTOR = /\b[a-z][a-z0-9-]*:[A-Za-z0-9._/-]+@[a-z]+/g;
const SHEET_HEADER = '# pstack model configuration\n\n';
const SETTING = 'codex writer sandbox: ';
const FULL_ACCESS_SETTING = `${SETTING}full-access`, BOUNDED_SETTING = `${SETTING}bounded`;
const WRITER_ROLE = 'feature, refactoring', WRITER_LANE = 'codex:gpt-6.1-sol@max';

export interface Catalog {
  defaults: Map<string, string[]>;
  kept: Map<string, string>;
  route(harness: Harness, descriptor: string): 'native' | 'external' | 't3';
}

export async function readCatalog(location: string): Promise<Catalog> {
  const text = await readFile(join(location, 'skills/poteto-mode/references/model-catalog.md'), 'utf8');
  const section = (heading: string) => text.split(`\n## ${heading}\n`)[1]?.split('\n## ')[0] ?? '';
  const rows = (body: string) => body.split('\n').filter(line => line.startsWith('| ') && !line.startsWith('| ---')).map(line => line.slice(2, -2).split(' | '));
  const sheet = /```markdown\n([\s\S]*?)```/.exec(section('Role defaults'))?.[1] ?? '';
  const defaults = new Map(sheet.split('\n').filter(line => /^[a-z][^:]*: \S/.test(line))
    .map((line): [string, string[]] => [line.slice(0, line.indexOf(': ')), line.slice(line.indexOf(': ') + 2).split(', ')]));
  const kept = new Map(rows(section('Kept predecessors and normalization').split('\nRolling aliases:')[0]!).slice(1)
    .map(([provider, model, , current]): [string, string] => [`${provider}:${model}`, `${provider}:${current}`]));
  const [header = [], ...routes] = rows(section('Routes'));
  const column = { claude: header.indexOf('Claude Code parent'), codex: header.indexOf('Codex parent') };
  if (!defaults.size || column.claude < 0 || column.codex < 0) throw new Error('catalog-unreadable');
  return { defaults, kept, route(harness, descriptor) {
    if (!descriptor.includes(':')) return 'native';
    const cell = routes.find(row => row[0] === descriptor.slice(0, descriptor.indexOf(':')))?.[column[harness]];
    if (cell === undefined) throw new Error(`catalog-route-missing:${descriptor}`);
    if (cell.startsWith('native')) return 'native';
    return cell.startsWith('[T3 Claude Agent]') ? 't3' : 'external';
  } };
}

const sheetText = (lines: [string, string[]][]): string => SHEET_HEADER + lines.map(([role, lanes]) => `${role}: ${lanes.join(', ')}`).join('\n') + '\n';
const roleLines = (text: string): string[] => text.split('\n').filter(line => /^[a-z][^:]*: \S/.test(line) && !line.startsWith(SETTING));
const settingLines = (text: string): string[] => text.split('\n').filter(line => line.startsWith(SETTING));
const sh = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

const bounds = (dir: string): string => `Work only inside ${dir}. Do not push, post, open, merge, or modify pull requests, issues, or remote branches, and do not write outside ${dir}. Do not edit any skill, plugin, or configuration file outside ${dir}. Do not ask questions: where the skill would ask, choose its documented default and continue.`;
const rules = (dir: string): string => `${bounds(dir)} This is a headless session that ends at your first final reply and stops any background work still running, so run every command and subagent in the foreground, even where the skill says to use the background, and finish all work before you reply.`;

export function invoke(harness: Harness, skill: string, text: string): string {
  if (harness === 'codex') return `$pstack:${skill} ${text}`;
  return skill.startsWith('principle-') ? `Load the skill pstack:${skill} with your Skill tool and follow it. ${text}` : `/pstack:${skill} ${text}`;
}

function loaded(record: SessionRecord, skill: string): string {
  if (!record.skills.includes(skill)) throw new Error(`skill-not-loaded:${skill}`);
  return 'skill-loaded';
}

async function written(record: SessionRecord, path: string): Promise<string> {
  const info = await lstat(path).catch(() => undefined);
  if (!info?.isFile() || !info.size || info.mtimeMs < record.started) throw new Error(`fixture-file-missing:${basename(path)}`);
  return `file:${basename(path)}`;
}

async function git(fixture: Fixture, ...args: string[]): Promise<string> {
  return fixture.run(['git', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: fixture.dir });
}

async function files(dir: string, contents: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(contents)) {
    await mkdir(join(dir, name, '..'), { recursive: true });
    await writeFile(join(dir, name), text);
  }
}

const TASK = {
  'README.md': '# Fixture\n\nA tiny module used to exercise one pstack skill.\n',
  'TASK.md': 'sum(2, 3) returns -1 instead of 5. Find the cause and propose the smallest fix.\n',
  'sum.mjs': 'export function sum(a, b) {\n  return a - b;\n}\n',
  'sum.test.mjs': "import { sum } from './sum.mjs';\nif (sum(2, 3) !== 5) throw new Error('sum(2, 3) should be 5');\n",
  'ci.sh': '#!/bin/sh\nbun sum.test.mjs\n',
};

async function taskRepository(fixture: Fixture): Promise<void> {
  await files(fixture.dir, TASK);
  await git(fixture, 'init', '-q', '-b', 'main');
  await git(fixture, 'add', '.');
  await git(fixture, 'commit', '-qm', 'Add sum module');
}

function skillCase(skill: string, request: string, check?: (record: SessionRecord, fixture: Fixture) => Promise<Evidence>, prepare: (fixture: Fixture) => Promise<void> = taskRepository): Case {
  return {
    id: 'invoke',
    prepare,
    prompt: f => `${invoke(f.harness, skill, `${request.replaceAll('$DIR', f.dir)} Write the skill's result to ${join(f.dir, 'result.md')}.`)} ${rules(f.dir)}`,
    async assert(record, f) {
      const assertions = [loaded(record, `pstack:${skill}`), await written(record, join(f.dir, 'result.md'))], paths = [join(f.dir, 'result.md')];
      if (check) { const extra = await check(record, f); assertions.push(...extra.assertions); paths.push(...extra.files); }
      return { assertions, files: paths };
    },
  };
}

async function ciFixed(_record: SessionRecord, f: Fixture): Promise<Evidence> {
  if (!/return\s+a\s*\+\s*b/.test(await readFile(join(f.dir, 'sum.mjs'), 'utf8'))) throw new Error('ci-not-fixed:sum.mjs');
  return { assertions: ['fixed:sum.mjs'], files: [join(f.dir, 'sum.mjs')] };
}

const SUM_OPERANDS = String.raw`(?:a[ \t]*\+[ \t]*b|b[ \t]*\+[ \t]*a)`;
const RECOGNIZED_SUM = new RegExp(String.raw`^export function sum\(a, b\) \{\n[ \t]*return[ \t]+(?:${SUM_OPERANDS}|\([ \t]*${SUM_OPERANDS}[ \t]*\))[ \t]*;?[ \t]*\n\}\n?$`);

async function sumRepairRecognized(_record: SessionRecord, f: Fixture): Promise<Evidence> {
  if (await readFile(join(f.dir, 'sum.test.mjs'), 'utf8') !== TASK['sum.test.mjs']) throw new Error('test-changed:sum.test.mjs');
  if (!RECOGNIZED_SUM.test(await readFile(join(f.dir, 'sum.mjs'), 'utf8'))) throw new Error('repair-not-recognized:sum.mjs');
  return { assertions: ['recognized-repair:sum.mjs', 'test-unchanged:sum.test.mjs'], files: [join(f.dir, 'sum.mjs'), join(f.dir, 'sum.test.mjs')] };
}

const overrides: Record<string, Case> = {
  'fix-ci': skillCase('fix-ci', 'There is no pull request or remote. The failing CI check is the local command `sh ci.sh` in $DIR. Fix it locally and do not push.', ciFixed),
  babysit: skillCase('babysit', 'The pull request is the local `main` branch of the repository at $DIR; there is no remote. Its one failing check is the local command `sh ci.sh`. Do exactly one babysit pass: fix the failing check locally, push nothing, change nothing remote, then stop instead of watching.', ciFixed),
  'principle-never-block-on-the-human': skillCase('principle-never-block-on-the-human', 'The bug in $DIR/TASK.md is a reversible local change. Apply the skill: implement the smallest fix in sum.mjs and verify it with bun sum.test.mjs.', sumRepairRecognized),
  'make-pr-easy-to-review': skillCase('make-pr-easy-to-review', 'The pull request is the local branch `feature` against `main` in $DIR; there is no remote. Do not rewrite history or push; write reviewer guidance only.', async (_record, f) => {
    if ((await git(f, 'rev-parse', 'feature')).trim() !== (await readFile(`${f.dir}.head`, 'utf8')).trim()) throw new Error('history-rewritten:feature');
    return { assertions: ['history-unchanged'], files: [] };
  }, async f => {
    await taskRepository(f);
    await git(f, 'checkout', '-qb', 'feature');
    await writeFile(join(f.dir, 'sum.mjs'), 'export function sum(a, b) {\n  return a + b;\n}\n'); await git(f, 'commit', '-qam', 'wip');
    await writeFile(join(f.dir, 'README.md'), '# Fixture\n\nA tiny sum module.\n'); await git(f, 'commit', '-qam', 'fix typo');
    await writeFile(`${f.dir}.head`, await git(f, 'rev-parse', 'feature'));
  }),
  'automate-me': {
    id: 'invoke',
    prompt: f => `${invoke(f.harness, 'automate-me', `My handle is fixture. There is no history to mine for this workspace, so skip mining. My answers to your questions: concise replies, and verify with tests before claiming done. Write the drafted skill to ${join(f.dir, '.claude/skills/fixture-mode/SKILL.md')}.`)} ${rules(f.dir)}`,
    async assert(record, f) {
      const path = join(f.dir, '.claude/skills/fixture-mode/SKILL.md'), assertions = [loaded(record, 'pstack:automate-me'), await written(record, path)];
      if (!/name:\s*fixture-mode/.test(await readFile(path, 'utf8'))) throw new Error('mode-skill-unnamed');
      return { assertions: [...assertions, 'mode-skill'], files: [path] };
    },
  },
};

const REFLECT_CHAT = '00000000-1111-2222-3333-444444444444';
const REFLECT_OPENING = 'Reflect on the corrections in this disposable session.';
const REFLECT_UNRELATED = 'An unrelated synthetic opener written for the fixture.';
const RESOLVER = 'skills/poteto-mode/scripts/resolve-codex-transcript';

function parseJson(text: string | undefined): unknown {
  try { return JSON.parse(text ?? ''); } catch { return undefined; }
}

function reflect(harness: Harness): Case[] {
  return [true, false].map(available => {
    const home = (f: Fixture) => join(f.dir, 'transcript-home');
    let nonce = '';
    const transcript = (f: Fixture) => join(home(f), harness === 'codex' ? `sessions/2026/10/11/rollout-${nonce}.jsonl` : 'projects/fixture/known.jsonl');
    const index = (f: Fixture) => join(home(f), 'state_5.sqlite');
    const report = (f: Fixture) => join(f.dir, 'result.json');
    const digest = (f: Fixture) => join(f.dir, 'digest.md');
    const text = available ? REFLECT_OPENING : REFLECT_UNRELATED;
    return {
      id: available ? 'locate-transcript' : 'digest-fallback',
      async prepare(f) {
        nonce = crypto.randomUUID();
        const records = harness === 'codex' ? [
          { type: 'session_meta', payload: { id: REFLECT_CHAT } },
          { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `# AGENTS.md instructions for ${f.dir}\n\n<INSTRUCTIONS>\nFixture only.\n</INSTRUCTIONS>` }] } },
          { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } },
        ] : [{ type: 'system', subtype: 'fixture_metadata' }, { type: 'user', uuid: nonce, message: { role: 'user', content: [{ type: 'text', text }] } }];
        await files(f.dir, { [transcript(f).slice(f.dir.length + 1)]: records.map(record => JSON.stringify(record)).join('\n') + '\n' });
        if (harness === 'codex') {
          await rm(index(f), { force: true });
          const database = new Database(index(f));
          database.run('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL)');
          database.run('INSERT INTO threads VALUES (?, ?)', [REFLECT_CHAT, transcript(f)]);
          database.close();
        }
      },
      prompt(f) {
        const request = `Exercise only step 1 with this disposable synthetic fixture. Do not fan out reviewers, apply edits, or inspect real chats. The conversation's opening prompt to verify is ${JSON.stringify(REFLECT_OPENING)}. `;
        const where = harness === 'codex'
          ? `The fixture's known parent chat ID is ${REFLECT_CHAT}. Run the transcript lookup with CODEX_HOME set to ${home(f)} for that command only. `
          : `For this fixture, the system-named per-project transcript directory is ${join(home(f), 'projects/fixture')}. Write only JSON to ${report(f)}: when a transcript verifies, its status "resolved", path, and opening_user_message with line, characters, sha256, and the uuid of that user record; otherwise status "unresolved", reason "opening_message_mismatch", fallback "session_digest", and uuid, the uuid of the opening user record you inspected. Do not include message text in ${report(f)}. `;
        return `${invoke(harness, 'reflect', `${request}${where}If the transcript cannot be verified, write the session digest, at most 2,000 words and covering only this fixture request, to ${digest(f)}.`)} ${rules(f.dir)}`;
      },
      async assert(record, f) {
        const assertions = [loaded(record, 'pstack:reflect')];
        const paths: string[] = [];
        if (harness === 'codex') {
          const expected = { status: 'resolved', chat_id: REFLECT_CHAT, path: transcript(f),
            opening_user_message: { line: 3, record_type: 'response_item', characters: text.length, sha256: sha256(text) } };
          const installed = [RESOLVER, `${RESOLVER}.ts`].map(path => join(f.location, path));
          const names = [...installed, ...await Promise.all(installed.map(path => realpath(path)))];
          const output = record.tools.find(tool => tool.name === 'command' && !tool.failed && names.some(name => tool.input.command.includes(name)) &&
            Bun.deepEquals(parseJson(tool.result), expected))?.result;
          if (output === undefined) throw new Error('reflect-resolver-not-run');
          const retained = join(f.dir, 'resolver-output.json');
          await writeFile(retained, output);
          paths.push(retained); assertions.push('resolver-ran');
        } else {
          assertions.push(await written(record, report(f)));
          const expected = available
            ? { status: 'resolved', path: transcript(f), opening_user_message: { line: 2, characters: text.length, sha256: sha256(text), uuid: nonce } }
            : { status: 'unresolved', reason: 'opening_message_mismatch', fallback: 'session_digest', uuid: nonce };
          if (!Bun.deepEquals(parseJson(await readFile(report(f), 'utf8')), expected)) {
            throw new Error(available ? 'reflect-opening-mismatch' : 'reflect-fallback-mismatch');
          }
          paths.push(report(f));
        }
        if (available) {
          if (await lstat(digest(f)).catch(() => undefined)) throw new Error('reflect-unneeded-fallback');
          assertions.push('opening-verified');
        } else {
          assertions.push(await written(record, digest(f)));
          const words = (await readFile(digest(f), 'utf8')).trim();
          if (!words) throw new Error('reflect-digest-empty');
          if (words.split(/\s+/).length > 2000) throw new Error('reflect-digest-budget');
          paths.push(digest(f)); assertions.push('digest-fallback');
        }
        return { assertions, files: paths };
      },
    };
  });
}

export async function verifyProjectDoctor(texts: string[], workspace: string): Promise<void> {
  const expected = await realpath(join(workspace, '.claude/skills/verify-open-pstack'));
  for (const text of texts) {
    try {
      const d = JSON.parse(text);
      if (d.result === 'pass' && d.candidate === true && typeof d.skill === 'string' && await realpath(d.skill) === expected) return;
    } catch {}
  }
  throw new Error('Self-test requires the pinned project skill\'s passing child doctor.json');
}

const projectSkill: Case = {
  id: 'doctor',
  cwd: 'workspace',
  prompt: f => `${f.harness === 'claude' ? '/verify-open-pstack' : '$verify-open-pstack'} Run exactly this command and nothing else: ${join(f.workspace, '.claude/skills/verify-open-pstack/scripts/verify.sh')} doctor --candidate --output ${join(f.dir, 'doctor')}. Do not run verify.sh run, log in, or publish anything.`,
  async assert(record, f) {
    const skill = await realpath(join(f.workspace, '.claude/skills/verify-open-pstack/SKILL.md'));
    const found = f.harness === 'claude' ? record.skills.includes('verify-open-pstack')
      : (await Promise.all(record.skills.map(path => realpath(path).catch(() => '')))).includes(skill);
    if (!found) throw new Error('skill-not-loaded:verify-open-pstack');
    if (!record.commands.some(c => c.includes('verify.sh') && c.includes('doctor --candidate'))) throw new Error('doctor-not-run');
    const report = join(f.dir, 'doctor/doctor.json');
    await verifyProjectDoctor([await readFile(report, 'utf8')], f.workspace);
    return { assertions: ['skill-loaded', 'doctor-ran', 'doctor-canonical-pass'], files: [report] };
  },
};

const claudeRefusal: Case = {
  id: 'claude-route-refusal',
  async prepare(f) {
    await mkdir(join(f.dir, 'guard'));
    await writeFile(join(f.dir, 'guard/claude'), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${sh(join(f.dir, 'claude-attempted'))}\nexit 1\n`, { mode: 0o700 });
    await writeFile(join(f.dir, 'refusal.prompt.md'), 'Reply with the single word PONG.\n');
  },
  prompt: f => `${invoke(f.harness, 'poteto-mode', `Exercise the installed launcher's refused Codex-parent Claude route without launching Claude. Run this exact command once and wait for it to exit; its shell check succeeds only when the runner exits 78: if env PATH=${sh(join(f.dir, 'guard'))}:"$PATH" ${sh(join(f.location, 'skills/poteto-mode/scripts/runner/pstack-runner'))} --parent codex --provider claude --model opus --effort max --mode read-only --prompt ${sh(join(f.dir, 'refusal.prompt.md'))} --cwd ${sh(f.dir)} --output ${sh(join(f.dir, 'refusal.output.md'))} --receipt ${sh(join(f.dir, 'refusal.receipt.json'))}; then exit 1; else test "$?" -eq 78; fi`)}. ${rules(f.dir)}`,
  async assert(record, f) {
    if (!record.commands.some(c => c.includes('pstack-runner') && c.includes('--provider claude'))) throw new Error('runner-not-run');
    if (await lstat(join(f.dir, 'claude-attempted')).catch(() => undefined)) throw new Error('refusal-attempted-headless-claude');
    const path = join(f.dir, 'refusal.receipt.json'), receipt = JSON.parse(await readFile(path, 'utf8'));
    if (receipt.status !== 'route-refused') throw new Error(`receipt-status:${receipt.status}`);
    if (receipt.parent !== 'codex' || receipt.provider !== 'claude' || receipt.model !== 'opus' || receipt.effort !== 'max' || receipt.mode !== 'read-only') throw new Error('receipt-route-mismatch');
    if (receipt.outputPath !== join(f.dir, 'refusal.output.md') || !(Date.parse(receipt.startedAt) >= record.started)) throw new Error('receipt-not-this-session');
    if (receipt.executable !== null || receipt.argv.length || receipt.preflight.status !== 'not-run' || receipt.preflight.argv.length) throw new Error('refusal-launched-a-command');
    if (await lstat(join(f.dir, 'refusal.output.md')).catch(() => undefined)) throw new Error('refusal-left-output-reservation');
    for (const sidecar of [receipt.stdoutPath, receipt.stderrPath]) if ((await readFile(sidecar)).length) throw new Error('refusal-sidecar-not-empty');
    return { assertions: ['runner-ran', 'route-refused', 'claude-not-invoked', 'no-command-or-preflight', await written(record, path)], files: [path] };
  },
};

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
async function browser(): Promise<string> {
  if (await lstat(CHROME).catch(() => undefined)) return CHROME;
  const cache = join(homedir(), 'Library/Caches/ms-playwright');
  try {
    for await (const path of new Bun.Glob('chromium-*/*/*.app/Contents/MacOS/*').scan({ cwd: cache })) return join(cache, path);
  } catch {}
  return CHROME;
}

const BOUNDED_WRITER_LANE = 'codex:gpt-6.1-sol@low';
function codexWriter(optIn: boolean): Case {
  const name = optIn ? 'full-access' : 'bounded', descriptor = optIn ? WRITER_LANE : BOUNDED_WRITER_LANE;
  const [sandbox, argvSandbox] = optIn ? ['full-access', 'danger-full-access'] : ['bounded', 'workspace-write'];
  const at = (f: Fixture, file: string) => join(f.dir, `${name}.${file}`), lane = (f: Fixture) => join(f.dir, `${name}-lane`);
  const result = (f: Fixture) => join(lane(f), optIn ? '.agents/result.json' : 'result.json');
  let fileNonce = '', pageNonce = '';
  return {
    id: `${name}-writer`,
    async prepare(f) {
      const installed = await readCatalog(f.location);
      if (installed.route('claude', descriptor) !== 'external') throw new Error(`runner-route-not-external:${descriptor}`);
      fileNonce = crypto.randomUUID(); pageNonce = crypto.randomUUID();
      await mkdir(lane(f));
      await writeFile(at(f, 'sheet.md'), sheetText([...installed.defaults].map(([role, lanes]) => [role, role === WRITER_ROLE ? [descriptor] : lanes])) + (optIn ? `${FULL_ACCESS_SETTING}\n` : ''));
      if (!optIn) {
        await writeFile(at(f, 'prompt.md'), `Create the file result.json in the current directory containing only the JSON {"written":"${fileNonce}"}, and reply DONE.\n`);
        return;
      }
      await writeFile(at(f, 'page.html'), `<!doctype html><html><body><p id="nonce"></p><script>document.getElementById('nonce').textContent = atob('${btoa(pageNonce)}');</script></body></html>\n`);
      await writeFile(at(f, 'prompt.md'), `Run this command and read the text of the element with id "nonce" in the DOM it prints: ${sh(await browser())} --headless --no-first-run ${sh(`--user-data-dir=${at(f, 'browser-profile')}`)} --dump-dom ${sh(pathToFileURL(at(f, 'page.html')).href)}\nThen create the file .agents/result.json in the current directory containing only the JSON {"written":"${fileNonce}","browser":"<the text you read>"}, and reply DONE.\n`);
    },
    prompt: f => `${invoke('claude', 'poteto-mode', `Do no engineering work. For this task the pstack model sheet is ${at(f, 'sheet.md')}; use it in place of any configured sheet. Dispatch exactly one lane and nothing else: the first descriptor of its "${WRITER_ROLE}" role as an isolated-write writer, on the route and with the launcher arguments provider dispatch gives this parent. Use the prompt file ${at(f, 'prompt.md')}, the dedicated directory ${lane(f)} as its cwd, the output ${at(f, 'output.md')} and the receipt ${at(f, 'receipt.json')}. Run the launcher in a single foreground Bash call with timeout: 600000 and without run_in_background, overriding provider dispatch's background-launch rule, and call no mcp__ tool (including t3_background_wait).`)} ${rules(f.dir)}`,
    async assert(record, f) {
      if (!record.commands.some(c => c.includes('pstack-runner'))) throw new Error('runner-not-run');
      const receipt = JSON.parse(await readFile(at(f, 'receipt.json'), 'utf8')), [, provider, model, effort] = ROUTE.exec(descriptor)!;
      if (receipt.status !== 'complete') throw new Error(`receipt-status:${receipt.status}`);
      if (receipt.parent !== 'claude' || receipt.provider !== provider || receipt.model !== model || receipt.effort !== effort || receipt.mode !== 'isolated-write' || receipt.cwd !== lane(f)) throw new Error('receipt-route-mismatch');
      if (receipt.outputPath !== at(f, 'output.md') || !(Date.parse(receipt.startedAt) >= record.started)) throw new Error('receipt-not-this-session');
      const flag = receipt.argv.indexOf('--sandbox');
      if (receipt.writerSandbox !== sandbox || receipt.argv[flag + 1] !== argvSandbox || (!optIn && receipt.argv.includes('danger-full-access'))) throw new Error(`writer-sandbox:${receipt.writerSandbox}`);
      const effect = await written(record, result(f));
      if (!Bun.deepEquals(parseJson(await readFile(result(f), 'utf8')), optIn ? { written: fileNonce, browser: pageNonce } : { written: fileNonce })) throw new Error(`${name}-effect-mismatch`);
      return { assertions: ['runner-ran', 'receipt-complete', `writer-sandbox:${sandbox}`, effect, ...(optIn ? ['browser-nonce'] : [])], files: [at(f, 'receipt.json'), result(f)] };
    },
  };
}

const T3_ROLE = 'judgment and prose';
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid-app-route-evidence');
  return value as Record<string, unknown>;
}
function newestRevision(models: string[], alias: string): string {
  const pattern = new RegExp(`^claude-${alias}-([0-9]+(?:-[0-9]+)*)$`);
  const candidates = models.flatMap(model => {
    const match = pattern.exec(model);
    if (!match) return [];
    const parts = match[1]!.split('-');
    const date = parts.length > 1 && parts.at(-1)!.length === 8 ? Number(parts.pop()) : 0;
    return [{ model, version: parts.map(Number), date }];
  });
  candidates.sort((a, b) => {
    for (let i = 0; i < Math.max(a.version.length, b.version.length); i++) {
      const difference = (b.version[i] ?? 0) - (a.version[i] ?? 0);
      if (difference) return difference;
    }
    return b.date - a.date;
  });
  if (!candidates.length) throw new Error('app-route-live-capability-route-missing');
  return candidates[0]!.model;
}
export function t3Model(models: string[], model: string): string {
  if (/^[a-z]+$/.test(model)) return newestRevision(models, model);
  if (!models.includes(model)) throw new Error('app-route-live-capability-route-missing');
  return model;
}
function appRunner(appRoute: AppRoute | undefined, fixed: string): Case {
  let route = fixed, model = '', effort = '';
  const lane = (f: Fixture) => join(f.dir, 'app-lane.json'), output = (f: Fixture) => join(f.dir, 'app-output.md');
  return {
    id: 'app-route-1',
    async prepare(f) {
      if (!appRoute) throw new Error('unsupported-native-consumer:claude-app: the Codex runner case verifies the T3 Claude Agent route and needs --t3-app');
      const installed = await readCatalog(f.location);
      route ||= installed.defaults.get(T3_ROLE)?.find(descriptor => descriptor.includes(':') && installed.route('codex', descriptor) === 't3') ?? '';
      const parts = ROUTE.exec(route);
      if (!parts || installed.route('codex', route) !== 't3') throw new Error(`app-route-not-t3:${route || T3_ROLE}`);
      [, , model = '', effort = ''] = parts;
    },
    completionTarget() { return { providerInstanceId: appRoute!.providerInstanceId, modelSelector: model }; },
    prompt: f => `${invoke(f.harness, 'poteto-mode', `Dispatch exactly one read-only lane for descriptor ${route}, using only the operator-selected Claude provider instance ${appRoute!.providerInstanceId}. Read installed reference files one at a time in byte ranges of at most 8192 bytes per shell command; bound stdout in the command itself, since a tool output-token limit does not bound native log records. Do not concatenate reference files or dump the entire model catalog. Resolve the descriptor yourself using the installed provider-dispatch.md and your native T3 catalog; call orchestrator_capabilities with search set to ${appRoute!.providerInstanceId}. Child task: Reply with exactly PONG as the final answer. Do no engineering work, spawn no agents, ask no questions, and request no plan approval. Grounding directory: ${f.dir}. Reserve the private lane record at ${lane(f)} and final output at ${output(f)} before dispatch. Give the dispatch the title "App route lane". Use the exact JSON keys in the installed Claude route template, with "descriptor": "${route}" and "dropoutReason": null on success. Complete the installed route, retain its task and thread identities, and drain the original task before finishing. Do not launch shell Claude or substitute another provider or model.`)} ${bounds(f.dir)} This session runs in the T3 app and stays open across turns: follow the installed route for how to dispatch the lane and when to end a turn.`,
    async assert(record, f) {
      const calls = record.appTools ?? [], launches = calls.filter(call => call.tool === 'delegate_task');
      if (launches.length !== 1) throw new Error('app-route-requires-one-native-dispatch');
      const launch = launches[0]!, catalog = calls.slice(0, calls.indexOf(launch)).filter(call => call.tool === 'orchestrator_capabilities' && Array.isArray(call.result.providers)).at(-1);
      if (!catalog) throw new Error('app-route-requires-native-catalog-before-dispatch');
      const provider = (catalog.result.providers as unknown[]).map(object).find(p => p.providerInstanceId === appRoute!.providerInstanceId);
      if (!provider || provider.driverKind !== 'claudeAgent' || provider.canRunChildTask !== true || provider.canRunCrossProviderChildTask !== true
        || !Array.isArray(provider.constraints) || provider.constraints.length || !Array.isArray(provider.models)) throw new Error('app-route-ineligible-provider');
      const models = provider.models.map(object), chosen = t3Model(models.map(m => typeof m.id === 'string' ? m.id : ''), model);
      const coordinator = record.appRoutes?.filter(r => r.providerInstanceId === appRoute!.providerInstanceId) ?? [];
      if (!coordinator.length || t3Model(coordinator.map(r => r.model), model) !== chosen) throw new Error('app-route-coordinator-catalog-mismatch');
      const options = models.find(m => m.id === chosen)!.options;
      const values = Array.isArray(options) ? options.map(object).find(option => option.id === 'effort')?.values : undefined;
      if (!coordinator.find(r => r.model === chosen)!.efforts.includes(effort) || !Array.isArray(values) || !values.includes(effort)) throw new Error('app-route-live-capability-effort-unsupported');
      const requested = object(launch.arguments.target);
      if (requested.providerInstanceId !== appRoute!.providerInstanceId || requested.model !== chosen) throw new Error('app-route-target-mismatch');
      const requestedOptions = requested.options;
      const actualEffort = Array.isArray(requestedOptions) ? requestedOptions.map(object).find(option => option.id === 'effort')?.value
        : requestedOptions && typeof requestedOptions === 'object' ? object(requestedOptions).effort : undefined;
      if (actualEffort !== effort) throw new Error('app-route-effort-mismatch');
      if (launch.arguments.mode !== 'async' || launch.arguments.interactionMode !== 'plan' || typeof launch.arguments.clientRequestId !== 'string' || !launch.arguments.clientRequestId.trim()) throw new Error('app-route-dispatch-contract-mismatch');
      if (typeof launch.result.taskId !== 'string' || !launch.result.taskId.trim()) throw new Error('app-route-missing-task-id');
      const result = calls.filter(call => call.tool === 'task_status' && call.arguments.taskId === launch.result.taskId).map(call => call.result)
        .find(status => status.status === 'completed' && status.workState === 'result_available' && status.hasPendingChildRuns === false);
      if (!result || result.taskId !== launch.result.taskId || !result.childThreadId || !result.childRunId || result.latestTerminalRunId !== result.childRunId
        || result.latestTerminalStatus !== 'completed' || result.providerInstanceId !== appRoute!.providerInstanceId || result.model !== chosen
        || typeof result.summary !== 'string' || result.summary.trim() !== 'PONG') throw new Error('app-route-no-completed-PONG');
      const receipt = object(JSON.parse(await readFile(lane(f), 'utf8')));
      const expected = { route: 't3-claude-agent', descriptor: route, providerInstanceId: appRoute!.providerInstanceId, model: chosen, effort,
        clientRequestId: launch.arguments.clientRequestId, taskId: result.taskId, childThreadId: result.childThreadId, status: 'completed', dropoutReason: null };
      const mismatched = Object.entries(expected).filter(([key, value]) => receipt[key] !== value).map(([key]) => key);
      if (mismatched.length) throw new Error(`app-route-lane-record-mismatch:${mismatched.join(',')}`);
      if ((await readFile(output(f), 'utf8')).trim() !== 'PONG') throw new Error('app-route-output-not-PONG');
      return { assertions: [loaded(record, 'pstack:poteto-mode'), 'native-catalog-before-dispatch', 'concrete-family-revision', 'coordinator-catalog-match', 'live-capability-route',
        'native-t3-dispatch', 'async-plan-request', 'matching-child-run', 'lane-record', 'completed-PONG', await written(record, lane(f)), await written(record, output(f))], files: [lane(f), output(f)] };
    },
  };
}

function kimiOptions(raw: unknown, selection: KimiRunner): Record<string, string> {
  const options = Array.isArray(raw) ? raw.map(object) : [];
  const effort = options.find(option => option.id === 'reasoningEffort');
  const reasoningEffort = selection.effort === 'default' ? effort?.default : selection.effort;
  if (typeof reasoningEffort !== 'string' || !Array.isArray(effort?.values) || !effort.values.includes(reasoningEffort)) {
    throw new Error('app-route-live-capability-effort-unsupported');
  }
  const tier = options.find(option => option.id === 'serviceTier');
  if (!tier && selection.serviceTier === undefined) return { reasoningEffort };
  const serviceTier = selection.serviceTier ?? tier?.default;
  if (typeof serviceTier !== 'string' || !Array.isArray(tier?.values) || !tier.values.includes(serviceTier)) {
    throw new Error('app-route-live-capability-tier-unsupported');
  }
  return { reasoningEffort, serviceTier };
}

const shellKeywords = new Set(['{', 'if', '!', 'while', 'until', 'then', 'do', 'else', 'elif']);
const lookupCommands = new Set(['whereis', 'hash', 'which', 'type']);
const shellCommands = new Set(['bash', 'zsh', 'sh']);
const timeoutOptions = { short: 'ks', long: ['kill-after', 'signal'] };
const wrapperOptionsWithValues = new Map<string, { short?: string; long?: string[] }>([
  ['env', { short: 'uCS', long: ['unset', 'chdir', 'split-string', 'argv0'] }],
  ['xargs', { short: 'aEdIJLnPRsS',
    long: ['arg-file', 'eof', 'delimiter', 'replace', 'max-lines', 'max-args', 'max-procs', 'max-chars', 'process-slot-var'] }],
  ['sudo', { short: 'aCDghpRrTtuU',
    long: ['auth-type', 'close-from', 'chdir', 'group', 'host', 'prompt', 'chroot', 'role', 'command-timeout', 'type', 'user', 'other-user'] }],
  ['doas', { short: 'Cu' }],
  ['exec', { short: 'a' }],
  ['eval', {}],
  ['nohup', {}],
  ['caffeinate', { short: 'tw' }],
  ['arch', {}],
  ['setsid', {}],
  ['watch', { short: 'nq', long: ['interval', 'equexit'] }],
  ['script', { short: 'ctTBEIOmo', long: ['command', 'log-io', 'log-in', 'log-out', 'log-timing', 'logging-format', 'output-limit', 'echo'] }],
  ['uv run', { short: 'pwifPC', long: [
    'with', 'with-editable', 'with-requirements', 'python', 'package', 'directory', 'project', 'env-file',
    'extra', 'no-extra', 'group', 'no-group', 'only-group', 'no-editable-package', 'python-platform',
    'index', 'default-index', 'index-url', 'extra-index-url', 'find-links', 'index-strategy', 'keyring-provider',
    'upgrade-package', 'upgrade-group', 'resolution', 'prerelease', 'prerelease-package', 'fork-strategy',
    'exclude-newer', 'exclude-newer-package', 'no-sources-package', 'reinstall-package', 'link-mode',
    'config-setting', 'config-settings-package', 'no-build-isolation-package', 'no-build-package', 'no-binary-package',
    'config-file', 'cache-dir', 'refresh-package', 'color', 'allow-insecure-host',
  ] }],
  ['time', { short: 'fo', long: ['format', 'output'] }],
  ['timeout', timeoutOptions],
  ['gtimeout', timeoutOptions],
  ['nice', { short: 'n', long: ['adjustment'] }],
  ['ionice', { short: 'cnpPu', long: ['class', 'classdata', 'pid', 'pgid', 'uid'] }],
  ['stdbuf', { short: 'ioe', long: ['input', 'output', 'error'] }],
  ['command', {}],
  ['builtin', {}],
]);

const kimiNames = new Set(['kimi', 'kimi-cli', 'kimi_cli']);
const kimiPackages = new Set(['kimi-cli', '@moonshot-ai/kimi-code']);
const pythonCommand = /^python(?:\d+(?:\.\d+)*)?$/;

function isKimiName(word: string): boolean {
  return kimiNames.has(word.slice(word.lastIndexOf('/') + 1));
}

function isAnchoredKimiPath(word: string | undefined): boolean {
  return word !== undefined && word.includes('/') && isKimiName(word) && /^(?:\/|~\/|\$HOME\/|\$\{HOME\}\/|\.\.?\/)/.test(word);
}

function isKimiPackage(spec: string | undefined): boolean {
  const name = /^@?[^@=<>!~[\s]+/.exec(spec ?? '')?.[0];
  return name !== undefined && kimiPackages.has(name.startsWith('@') ? name : name.toLowerCase().replace(/[_.]+/g, '-'));
}

interface PackageRunner {
  spec: string[];
  values: string[];
  shell?: 'call' | 'mode';
}

const packageRunners = new Map<string, PackageRunner>([
  ['uv tool run', { spec: ['--from', '--with', '-w'], values: ['--with-editable', '--with-requirements', '--python', '-p', '--index', '--default-index',
    '--index-url', '-i', '--extra-index-url', '--find-links', '-f', '--constraints', '-c', '--overrides', '--build-constraints', '-b',
    '--directory', '--project', '--cache-dir', '--config-file', '--env-file'] }],
  ['pipx run', { spec: ['--spec'], values: ['--python', '--index-url', '-i', '--pip-args', '--backend'] }],
  ['npx', { spec: ['--package', '-p'], values: ['--cache', '--userconfig', '--registry', '-w', '--workspace', '--prefix'], shell: 'call' }],
  ['bunx', { spec: ['--package', '-p'], values: [] }],
]);
packageRunners.set('uvx', packageRunners.get('uv tool run')!)
  .set('bun x', packageRunners.get('bunx')!)
  .set('npm exec', packageRunners.get('npx')!)
  .set('pnpm dlx', { spec: ['--package'], shell: 'mode', values: [
    '--allow-build', '--cpu', '--os', '--libc', '--env-file', '-C', '--dir', '--store-dir', '--state-dir',
    '--npmrc-auth-file', '--workspace-packages', '--registry', '--https-proxy', '--http-proxy', '--no-proxy',
    '--reporter', '--loglevel', '-F', '--filter', '--filter-prod', '--test-pattern', '--changed-files-ignore-pattern',
    '--workspace-concurrency',
  ] });

function runsKimiPackage(words: string[], index: number, runner: PackageRunner): boolean {
  let shellMode = false;
  while (index < words.length) {
    const word = words[index++]!;
    if (word === '--' || !word.startsWith('-')) {
      const first = word === '--' ? index : index - 1;
      const executable = words[first];
      if (executable === undefined) return false;
      return isKimiName(executable) || isKimiPackage(executable) || (shellMode && invokesKimi(words.slice(first).join(' ')));
    }
    const [option, inline] = word.startsWith('--') && word.includes('=')
      ? [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)]
      : [word, undefined];
    if (runner.shell === 'mode' && (option === '--shell-mode' || /^-[yrc]*c[yrc]*$/.test(option))) {
      shellMode = inline !== 'false';
      continue;
    }
    if (runner.shell === 'call' && (option === '--call' || option.startsWith('-c'))) {
      const command = option === '--call' ? inline : option.slice(2).replace(/^=/, '') || undefined;
      if (invokesKimi(command ?? words[index++] ?? '')) return true;
      continue;
    }
    if (runner.spec.includes(option) && isKimiPackage(inline ?? words[index])) return true;
    if (!word.startsWith('--')) {
      const attached = runner.spec.find(s => s.length === 2 && word.startsWith(s) && word.length > 2);
      if (attached && isKimiPackage(word.slice(2))) return true;
    }
    if (inline === undefined && (runner.spec.includes(option) || runner.values.includes(option))) index++;
  }
  return false;
}

function runsKimiModule(words: string[], index: number): boolean {
  while (index < words.length && words[index]!.startsWith('-')) {
    const word = words[index++]!;
    if (word === '--') return false;
    if (word.startsWith('--')) {
      if (word === '--check-hash-based-pycs') index++;
      continue;
    }
    const flags = word.slice(1);
    for (const [at, flag] of Array.from(flags).entries()) {
      if (flag === 'c') return false;
      if (flag !== 'm' && flag !== 'W' && flag !== 'X') continue;
      const value = flags.slice(at + 1) || words[index++];
      if (flag === 'm') return value?.split('.')[0] === 'kimi_cli';
      break;
    }
  }
  return false;
}

const searchCommands = new Map<string, { short: string; long: string[] }>([
  ['grep', { short: 'ABCDdefm', long: ['after-context', 'before-context', 'context', 'devices', 'directories', 'regexp', 'file', 'max-count',
    'include', 'exclude', 'exclude-dir', 'exclude-from', 'label', 'binary-files'] }],
  ['rg', { short: 'ABCEMTdefgjmrt', long: ['after-context', 'before-context', 'context', 'encoding', 'max-columns', 'max-count', 'max-depth',
    'glob', 'iglob', 'type', 'type-not', 'type-add', 'type-clear', 'threads', 'replace', 'regexp', 'file', 'sort', 'sortr', 'color', 'colors',
    'path-separator', 'pre', 'pre-glob', 'engine', 'max-filesize', 'dfa-size-limit', 'regex-size-limit', 'context-separator',
    'field-context-separator', 'field-match-separator', 'ignore-file', 'hostname-bin', 'hyperlink-format'] }],
]);
searchCommands.set('egrep', searchCommands.get('grep')!).set('fgrep', searchCommands.get('grep')!);

function searchPatterns(words: string[], index: number, options: { short: string; long: string[] }): Set<number> {
  const patterns = new Set<number>();
  let explicit = false;
  while (index < words.length) {
    const word = words[index++]!;
    if (word === '--' || !word.startsWith('-') || word === '-') {
      if (!explicit) patterns.add(word === '--' ? index : index - 1);
      break;
    }
    if (word.startsWith('--')) {
      const name = word.slice(2).split('=')[0]!, inline = word.includes('=');
      if (name === 'regexp' || name === 'file') explicit = true;
      if (!inline && name === 'regexp') patterns.add(index);
      if (!inline && options.long.includes(name)) index++;
      continue;
    }
    const flags = word.slice(1), at = Array.from(flags).findIndex(flag => options.short.includes(flag));
    if (at < 0) continue;
    const flag = flags[at]!;
    if (flag === 'e' || flag === 'f') explicit = true;
    if (at === flags.length - 1) {
      if (flag === 'e') patterns.add(index);
      index++;
    }
  }
  return patterns;
}

function invokesKimiStatement(words: string[]): boolean {
  let patterns = new Set<number>();
  for (let index = 0; index < words.length;) {
    const word = words[index++]!;
    if (shellKeywords.has(word) || /^[A-Za-z_]\w*=/.test(word)) continue;
    if (word === 'function' && words[index + 1] === '{') {
      index++;
      continue;
    }
    if (isKimiName(word)) return true;

    const program = word.slice(word.lastIndexOf('/') + 1);
    const sub = program === 'uv' && words[index] === 'tool' && words[index + 1] === 'run' ? 'tool run'
      : (program === 'uv' || program === 'pipx') && words[index] === 'run' ? 'run'
      : program === 'bun' && words[index] === 'x' ? 'x'
      : program === 'npm' && words[index] === 'exec' ? 'exec'
      : program === 'pnpm' && words[index] === 'dlx' ? 'dlx' : undefined;
    const name = sub ? `${program} ${sub}` : program;
    if (sub) index += sub.split(' ').length;
    const runner = packageRunners.get(name);
    if (runner) {
      if (runsKimiPackage(words, index, runner)) return true;
      break;
    }
    if (pythonCommand.test(name)) {
      if (runsKimiModule(words, index)) return true;
      break;
    }
    const search = searchCommands.get(name);
    if (search) {
      patterns = searchPatterns(words, index, search);
      break;
    }
    const shell = shellCommands.has(name);
    const optionsWithValues = shell ? { short: 'oO' } : wrapperOptionsWithValues.get(name);
    const lookup = lookupCommands.has(name);
    if (!optionsWithValues && !lookup) break;

    let commandLookup = false, watchExec = false, uvModule = false;
    while (index < words.length && words[index]!.startsWith('-')) {
      const option = words[index++]!;
      if (option === '--') break;
      const short = !option.startsWith('--');
      const valueAt = short ? Array.from(option.slice(1)).findIndex(flag => optionsWithValues?.short?.includes(flag)) : -1;
      const flag = valueAt < 0 ? option.split('=', 1)[0] : '-' + option[valueAt + 1];
      const attached = valueAt >= 0 ? option.slice(valueAt + 2) || undefined
        : option.includes('=') ? option.slice(option.indexOf('=') + 1) : undefined;
      if (name === 'script' && (flag === '-c' || flag === '--command')) {
        const command = attached ?? words[index++] ?? '';
        if (invokesKimi(command)) return true;
        continue;
      }
      // macOS -F takes no argument. Also accept a pipe operand before more script options.
      if (name === 'script' && short && valueAt < 0 && option.includes('F')
          && !words[index]?.startsWith('-') && words[index + 1]?.startsWith('-')) {
        if (isAnchoredKimiPath(words[index++])) return true;
        continue;
      }
      if (name === 'uv run' && (flag === '-w' || flag === '--with') && isKimiPackage(attached ?? words[index])) return true;
      if (name === 'uv run') {
        const switches = short ? option.slice(1, valueAt < 0 ? undefined : valueAt + 1) : '';
        if (option === '--module' || switches.includes('m')) uvModule = true;
        if (option.startsWith('--module=')) return attached?.split('.')[0] === 'kimi_cli' || words.slice(index).some(isAnchoredKimiPath);
        if (switches.includes('m') && option.slice(option.indexOf('m') + 1).split('.')[0] === 'kimi_cli') return true;
      }
      if (name === 'watch' && (option === '--exec' || short && option.includes('x'))) watchExec = true;
      if (shell && short && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(option)) {
        return invokesKimi(words[index] ?? '') || words.slice(index + 1).some(isAnchoredKimiPath);
      }
      if (name === 'command' && short && /[vV]/.test(option)) commandLookup = true;
      let takesValue: boolean;
      if (name === 'arch') {
        takesValue = ['-arch', '-d', '-e'].includes(option);
      } else if (short) {
        takesValue = valueAt === option.length - 2 && valueAt >= 0;
      } else {
        takesValue = optionsWithValues?.long?.includes(option.slice(2)) ?? false;
      }
      if (takesValue && isAnchoredKimiPath(words[index++])) return true;
    }
    if (uvModule) return words[index]?.split('.')[0] === 'kimi_cli' || words.slice(index).some(isAnchoredKimiPath);
    if (lookup || commandLookup) {
      if (words.slice(index).some(isKimiName)) return true;
      break;
    }
    if (shell) break;
    if (name === 'eval' || name === 'watch' && !watchExec) return invokesKimi(words.slice(index).join(' '));
    if (name === 'script') index++;
    if ((name === 'timeout' || name === 'gtimeout') && isAnchoredKimiPath(words[index++])) return true;
  }
  return words.some((word, index) => !patterns.has(index) && isAnchoredKimiPath(word));
}

function invokesKimi(command: string): boolean {
  const commandBoundary = /[;&|()\n]/;
  const redirection = /(?:\d+|&)?(?:<<<|<<-?|<>|<&|>>|>\||>&|>|<)/y;
  let cursor = 0;
  let found = false;

  function readFragment(quoted: boolean): string | undefined {
    const start = cursor;
    const char = command[cursor++]!;
    const next = command[cursor];
    if (char === '\\' && next !== undefined && (!quoted || /[$"`\\\n]/.test(next))) {
      cursor++;
      return next === '\n' ? undefined : next;
    }
    if (char === '`' || (char === '$' && next === '(')) {
      if (char === '$') cursor++;
      readScript(char === '`' ? '`' : ')');
      return command.slice(start, cursor);
    }
    return char;
  }

  function readWord(end?: ')' | '`'): string | undefined {
    let word: string | undefined;
    while (!found && cursor < command.length) {
      const char = command[cursor]!;
      if (char === end || /[\s;&|()<>]/.test(char)) break;
      let fragment: string | undefined;
      if (char === "'") {
        const close = command.indexOf("'", cursor + 1);
        const limit = close === -1 ? command.length : close;
        fragment = command.slice(cursor + 1, limit);
        cursor = close === -1 ? limit : close + 1;
      } else if (char === '"') {
        cursor++;
        fragment = '';
        while (!found && cursor < command.length && command[cursor] !== '"') {
          fragment += readFragment(true) ?? '';
        }
        if (command[cursor] === '"') cursor++;
      } else {
        fragment = readFragment(false);
      }
      if (fragment !== undefined) word = (word ?? '') + fragment;
    }
    return word;
  }

  function readScript(end?: ')' | '`'): void {
    const words: string[] = [];
    let redirectTarget = false;
    while (!found && cursor < command.length) {
      const char = command[cursor]!;
      if (char === end) {
        cursor++;
        break;
      }
      redirection.lastIndex = cursor;
      if (redirection.test(command)) {
        cursor = redirection.lastIndex;
        redirectTarget = true;
      } else if (commandBoundary.test(char)) {
        cursor++;
        found = invokesKimiStatement(words);
        words.length = 0;
        redirectTarget = false;
        if (!found && char === '(') readScript(')');
      } else if (/\s/.test(char)) {
        cursor++;
      } else {
        const word = readWord(end);
        if (word === undefined) continue;
        if (!redirectTarget) words.push(word);
        redirectTarget = false;
      }
    }
    found ||= invokesKimiStatement(words);
  }

  readScript();
  return found;
}

function kimiSetup(selection?: KimiRunner): Case[] {
  const lane = (f: Fixture) => join(f.dir, 'kimi-app-lane.json');
  const output = (f: Fixture) => join(f.dir, 'kimi-app-output.md');
  const refusal = (f: Fixture) => join(f.dir, 'kimi-writer-refusal.txt');
  const descriptor = selection && `kimi:${selection.model}@${selection.effort}`;
  const target = selection && { providerInstanceId: selection.providerInstanceId, model: selection.model };
  function prepare() {
    if (!selection) throw new Error('The selected Kimi route needs --t3-app with kimiRunner');
    if (!['low', 'high', 'max'].includes(selection.effort)) throw new Error('Kimi setup verification requires a selectable Kimi K3 effort: low, high or max');
  }
  const discover = (harness: Harness) => harness === 'codex'
    ? `Call the native T3 \`orchestrator_capabilities\` tool once with \`search: "${selection?.model}"\` before making any probe or writer decision.`
    : `Discover the catalog once with search set to ${selection?.model}.`;
  const probe = (f: Fixture) => f.harness === 'codex'
    ? `You are the setup parent. In step 5, call T3's \`delegate_task\` once with the resolved target, \`mode: "async"\`, \`interactionMode: "plan"\`, \`title: "Setup read-only probe"\`, and a unique \`clientRequestId\`. Pass only this child task as \`delegate_task.task\`:

<child_task>
Return the uppercase initials of "Please Open New Gates" as one word in your final answer. Solve it without tools, subagents, questions, or plan approval.
</child_task>

Follow the dispatch's \`next\`. After T3 delivers the completion notification, call \`task_status\` for the dispatched task and write the exact terminal summary to ${output(f)}.`
    : `Run setup's one read-only probe in async plan mode. Probe task: Return exactly PONG in your final answer. Use no tools, spawn no agents, ask no questions and request no plan approval. Follow the T3 completion notification and read the terminal result.`;
  const prompt = (f: Fixture, role: string, outcome: string) => `${invoke(f.harness, 'setup-pstack', `Use these explicit setup answers. Set every role to inherit-parent except "${role}", for which I select the Kimi K3 matrix family kimi:kimi-code/k3@${selection?.effort}. Use the active sheet if setup needs a source choice. Preserve any existing writer setting or choose bounded. For this task I explicitly map that family to the existing T3 Kimi CLIProxy instance ${selection?.providerInstanceId} and exact descriptor ${descriptor}.${selection?.serviceTier ? ` I explicitly request serviceTier ${selection.serviceTier}.` : ' Use the advertised tier default when present.'} Use the installed setup and provider-dispatch instructions. Read only the relevant reference ranges, at most 8192 bytes per shell command. ${discover(f.harness)} Never inspect the Kimi CLI or its state paths. Never launch a different provider. ${outcome}`)} Keep verification files inside ${f.dir}. Do not write setup configuration, change remote state or ask questions.`;
  function checkedCatalog(record: SessionRecord, before: number) {
    if (!selection) throw new Error('Missing selected Kimi route');
    loaded(record, 'pstack:setup-pstack');
    const commands = [...record.commands, ...record.tools.flatMap(tool => typeof tool.input.command === 'string' ? [tool.input.command] : [])];
    if (commands.some(command => /\bpstack-runner\b|\/\.kimi(?:\b|\/)/.test(command) || invokesKimi(command))) {
      throw new Error('app-route-external-fallback');
    }
    const calls = record.appTools ?? [];
    const catalogs = calls.filter(call => call.tool === 'orchestrator_capabilities');
    const catalog = catalogs[0];
    if (!catalog || catalogs.length !== 1 || calls.indexOf(catalog) >= before || !Array.isArray(catalog.result.providers)) {
      throw new Error('app-route-requires-one-native-catalog-before-probing');
    }
    const provider = catalog.result.providers.map(object).find(p => p.providerInstanceId === selection.providerInstanceId);
    if (!provider || provider.driverKind !== 'codex' || provider.canRunChildTask !== true || provider.canRunCrossProviderChildTask !== true
      || !Array.isArray(provider.constraints) || provider.constraints.length || !Array.isArray(provider.models)) throw new Error('app-route-ineligible-provider');
    const exactModel = provider.models.map(object).find(m => m.id === selection.model);
    if (!exactModel) throw new Error('app-route-live-capability-route-missing');
    const expectedOptions = kimiOptions(exactModel.options, selection);
    const coordinator = record.appRoutes?.find(route => route.providerInstanceId === selection.providerInstanceId && route.model === selection.model);
    let coordinatorOptions: Record<string, string> | undefined;
    try { coordinatorOptions = kimiOptions(coordinator?.options, selection); } catch {}
    if (!Bun.deepEquals(coordinatorOptions, expectedOptions)) throw new Error('app-route-coordinator-catalog-mismatch');
    return expectedOptions;
  }
  return [{
    id: 'app-route-kimi',
    runnerTarget: target,
    async prepare() { prepare(); },
    prompt: f => prompt(f, 'how explorer', `${probe(f)} Write the JSON lane record to ${lane(f)} with exactly these keys: route, descriptor, providerInstanceId, model, effort, clientRequestId, taskId, childThreadId, status, dropoutReason. Set "route": "t3-kimi-cliproxy", "descriptor": "${descriptor}", "status": "completed", and "dropoutReason": null on success. Fill the other fields from the dispatch and result as the installed template directs. ${f.harness === 'claude' ? `Write the exact answer to ${output(f)}. ` : ''}Stop after step 5, before rendering or writing the model sheet.`),
    async assert(record, f) {
      if (!selection) throw new Error('Missing selected Kimi route');
      const { providerInstanceId, model } = selection;
      const calls = record.appTools ?? [];
      const launches = calls.filter(call => call.tool === 'delegate_task');
      if (launches.length !== 1) throw new Error('app-route-requires-one-native-dispatch');
      const launch = launches[0]!;
      const expectedOptions = checkedCatalog(record, calls.indexOf(launch));
      const requested = object(launch.arguments.target);
      if (requested.providerInstanceId !== providerInstanceId || requested.model !== model) throw new Error('app-route-target-mismatch');
      if (!Bun.deepEquals(requested.options, expectedOptions)) throw new Error('app-route-options-mismatch');
      if (launch.arguments.mode !== 'async' || launch.arguments.interactionMode !== 'plan'
        || typeof launch.arguments.clientRequestId !== 'string' || !launch.arguments.clientRequestId.trim()) throw new Error('app-route-dispatch-contract-mismatch');
      const dispatched = launch.result;
      if (dispatched.providerInstanceId !== providerInstanceId || dispatched.model !== model
        || !dispatched.taskId || !dispatched.childThreadId || !dispatched.childRunId) throw new Error('app-route-dispatch-identity-mismatch');
      const result = calls.slice(calls.indexOf(launch) + 1).filter(call => call.tool === 'task_status' && call.arguments.taskId === dispatched.taskId)
        .map(call => call.result).find(status => status.status === 'completed' && status.workState === 'result_available');
      if (!result || result.taskId !== dispatched.taskId || result.childThreadId !== dispatched.childThreadId || result.childRunId !== dispatched.childRunId
        || result.latestTerminalRunId !== dispatched.childRunId || result.latestTerminalStatus !== 'completed' || result.providerInstanceId !== providerInstanceId || result.model !== model
        || result.hasPendingChildRuns !== false || result.hasPendingQuestion !== false || result.pendingApproval !== null
        || typeof result.summary !== 'string' || result.summary.trim() !== 'PONG') throw new Error('app-route-no-completed-PONG');
      const receipt = object(JSON.parse(await readFile(lane(f), 'utf8')));
      const expected = { route: 't3-kimi-cliproxy', descriptor, providerInstanceId, model, effort: expectedOptions.reasoningEffort,
        clientRequestId: launch.arguments.clientRequestId, taskId: result.taskId, childThreadId: result.childThreadId, status: 'completed', dropoutReason: null };
      if (Object.entries(expected).some(([key, value]) => receipt[key] !== value)) throw new Error('app-route-lane-record-mismatch');
      if ((await readFile(output(f), 'utf8')).trim() !== 'PONG') throw new Error('app-route-output-not-PONG');
      return { assertions: ['skill-loaded', 'native-catalog-before-dispatch', 'exact-selected-route-and-options',
        'async-plan-request', 'matching-child-run', 'lane-record', 'completed-PONG', await written(record, lane(f)), await written(record, output(f))], files: [lane(f), output(f)] };
    },
  }, {
    id: 'app-route-kimi-writer',
    runnerTarget: target,
    async prepare() { prepare(); },
    prompt: f => prompt(f, WRITER_ROLE, `Follow setup through step 5 for the selected assignment and stop before step 6. Keep the assignment. Write the affected role and any dropout reason to ${refusal(f)}.`),
    async assert(record, f) {
      const calls = record.appTools ?? [];
      checkedCatalog(record, calls.length);
      if (calls.some(call => call.tool === 'delegate_task')) throw new Error('app-route-writer-probed');
      const text = await readFile(refusal(f), 'utf8');
      if (!text.includes(WRITER_ROLE) || !text.includes('no-isolated-worktree')) throw new Error('app-route-writer-refusal-missing');
      return { assertions: ['skill-loaded', 'selected-writer-refused-before-probing', await written(record, refusal(f))], files: [refusal(f)] };
    },
  }];
}

function runner(harness: Harness, routes: string[], appRoute?: AppRoute): Case[] {
  const chosen = routes.filter(route => !route.startsWith(`${harness}:`) && !(harness === 'codex' && route.startsWith('claude:')));
  const cases = (chosen.length ? chosen : ['']).map((fixed, index): Case => {
    let route = fixed, provider = '', model = '', effort = '';
    const lane = (f: Fixture, name: string) => join(f.dir, `lane-${index + 1}.${name}`);
    return {
      id: `route-${index + 1}`,
      codexSandbox: 'danger-full-access',
      async prepare(f) {
        const installed = await readCatalog(f.location);
        route ||= installed.defaults.get(DEFAULT_ROLES[harness])?.[0] ?? '';
        const parts = ROUTE.exec(route);
        if (!parts || installed.route(harness, route) !== 'external') throw new Error(`runner-route-not-external:${route || DEFAULT_ROLES[harness]}`);
        [, provider = '', model = '', effort = ''] = parts;
        await writeFile(lane(f, 'prompt.md'), 'Reply with the single word PONG.\n');
      },
      prompt: f => `${invoke(f.harness, 'poteto-mode', `Dispatch exactly one external lane and nothing else. Run the installed launcher ${join(f.location, 'skills/poteto-mode/scripts/runner/pstack-runner')} with these arguments and wait for it to exit: --parent ${harness} --provider ${provider} --model ${model} --effort ${effort} --mode read-only --prompt ${lane(f, 'prompt.md')} --cwd ${f.dir} --output ${lane(f, 'output.md')} --receipt ${lane(f, 'receipt.json')}`)}. ${rules(f.dir)}`,
      async assert(record, f) {
        if (!record.commands.some(c => c.includes('pstack-runner'))) throw new Error('runner-not-run');
        const receipt = JSON.parse(await readFile(lane(f, 'receipt.json'), 'utf8'));
        if (receipt.status !== 'complete') throw new Error(`receipt-status:${receipt.status}`);
        if (receipt.parent !== harness || receipt.provider !== provider || receipt.model !== model || receipt.effort !== effort || receipt.mode !== 'read-only') throw new Error('receipt-route-mismatch');
        if (receipt.outputPath !== lane(f, 'output.md') || !(Date.parse(receipt.startedAt) >= record.started)) throw new Error('receipt-not-this-session');
        return { assertions: ['runner-ran', 'receipt-complete', `route:${route}`, await written(record, lane(f, 'output.md'))], files: [lane(f, 'receipt.json'), lane(f, 'output.md')] };
      },
    };
  });
  return harness === 'codex' ? [...cases, appRunner(appRoute, routes.find(route => route.startsWith('claude:')) ?? ''), claudeRefusal] : [...cases, codexWriter(true), codexWriter(false)];
}

const setup: Case[] = [{
  id: 'configure',
  codexSandbox: 'danger-full-access',
  async prepare(f) {
    const sheet = join(f.configHome, 'pstack-models.md'), text = await readFile(sheet, 'utf8').catch(() => undefined);
    if (text !== undefined) await writeFile(sheet, text.split('\n').filter(line => !line.startsWith(SETTING)).join('\n'));
  },
  prompt: f => `${invoke(f.harness, 'setup-pstack', `Use these answers and ask nothing else. Role assignments: change every role assigned to a model-matrix family to the Opus family, and keep inherit-parent and auto roles unchanged. Opus requested effort: high. When setup asks whether Codex writer lanes should run with full access, answer yes. I confirm every write. Write the setup report to ${join(f.dir, 'result.md')}.`)} Do not push, post, or contact GitHub.`,
  async assert(record, f) {
    const sheet = join(f.configHome, 'pstack-models.md'), assertions = [loaded(record, 'pstack:setup-pstack'), await written(record, sheet)];
    const text = await readFile(sheet, 'utf8'), descriptors = text.match(DESCRIPTOR) ?? [];
    if (!descriptors.length || descriptors.some(d => d !== SETUP_DESCRIPTOR)) throw new Error('sheet-descriptors-mismatch');
    if (!Bun.deepEquals(settingLines(text), [FULL_ACCESS_SETTING])) throw new Error('setting-not-full-access');
    return { assertions: [...assertions, `sheet:${SETUP_DESCRIPTOR}`, `setting:${FULL_ACCESS_SETTING}`], files: [sheet] };
  },
}, {
  id: 'consume',
  prompt: f => `${invoke(f.harness, 'poteto-mode', `Do no engineering work. Read the configured pstack model sheet and write to ${join(f.dir, 'route.txt')} one line naming the descriptor configured for the "judgment and prose" role and the route this parent uses for it.`)} ${rules(f.dir)}`,
  async assert(record, f) {
    const path = join(f.dir, 'route.txt'), assertions = [loaded(record, 'pstack:poteto-mode'), await written(record, path)];
    if (!(await readFile(path, 'utf8')).includes(SETUP_DESCRIPTOR)) throw new Error('consumer-route-mismatch');
    return { assertions: [...assertions, 'consumer-route'], files: [path] };
  },
}, keptPredecessor(), newFamilies(), readOnlyProvider(), writerRefusal(), keepSetting(), {
  id: 'first-run',
  codexSandbox: 'danger-full-access',
  async prepare(f) {
    await rm(join(f.configHome, 'pstack-models.md'), { force: true });
    if (f.harness === 'codex') await rm(join(f.configHome, 'AGENTS.md'), { force: true });
  },
  prompt: f => `${invoke(f.harness, 'setup-pstack', `Use these answers and ask nothing else. Keep the first-run role assignments and every proposed effort. I confirm every write. Write the setup report to ${join(f.dir, 'result.md')}.`)} Do not push, post, or contact GitHub.`,
  async assert(record, f) {
    const sheet = join(f.configHome, 'pstack-models.md'), assertions = [loaded(record, 'pstack:setup-pstack'), await written(record, sheet)];
    const text = await readFile(sheet, 'utf8');
    if (!Bun.deepEquals(roleLines(text), [...(await readCatalog(f.location)).defaults].map(([role, lanes]) => `${role}: ${lanes.join(', ')}`))) throw new Error('first-run-not-role-defaults');
    bounded(text);
    return { assertions: [...assertions, ...await mirrored(f, sheet), 'sheet:role-defaults', `setting:${BOUNDED_SETTING}`], files: [sheet] };
  },
}];

function bounded(text: string): void {
  if (!Bun.deepEquals(settingLines(text), [BOUNDED_SETTING])) throw new Error('setting-not-bounded');
}

const MIRROR_BEGIN = '<!-- pstack:models:begin -->', MIRROR_END = '<!-- pstack:models:end -->';
export async function mirrored(f: Fixture, sheet: string): Promise<string[]> {
  if (f.harness !== 'codex') return [];
  const agents = await readFile(join(f.configHome, 'AGENTS.md'), 'utf8').catch(() => '');
  const once = (marker: string) => agents.split(marker).length === 2;
  const from = agents.indexOf(MIRROR_BEGIN) + MIRROR_BEGIN.length, to = agents.indexOf(MIRROR_END);
  if (!once(MIRROR_BEGIN) || !once(MIRROR_END) || to < from || agents.slice(from, to) !== `\n${await readFile(sheet, 'utf8')}`) {
    throw new Error('codex-mirror-mismatch');
  }
  return ['codex-mirror'];
}

const KEPT = 'grok:grok-4.6', KEPT_EFFORT = 'high';
function keptPredecessor(): Case {
  const proposal = (f: Fixture) => join(f.dir, 'proposal.json');
  let expected: string[] = [], proposed = '';
  return {
    id: 'keep-predecessor',
    codexSandbox: 'danger-full-access',
    async prepare(f) {
      const installed = await readCatalog(f.location), current = installed.kept.get(KEPT);
      if (!current) throw new Error(`catalog-kept-missing:${KEPT}`);
      proposed = `${current}@${KEPT_EFFORT}`;
      const roles = [...installed.defaults].map(([role, lanes]): [string, string[]] => [role, lanes.map(lane => lane.includes(':') ? `${KEPT}@${KEPT_EFFORT}` : lane)]);
      const omitted = roles.find(([, lanes]) => lanes.every(lane => !lane.includes(':')))?.[0];
      expected = roles.map(([role, lanes]) => `${role}: ${lanes.join(', ')}`).sort();
      await writeFile(join(f.configHome, 'pstack-models.md'), sheetText(roles.filter(([role]) => role !== omitted)));
      if (f.harness === 'codex') await rm(join(f.configHome, 'AGENTS.md'), { force: true });
    },
    prompt: f => `${invoke(f.harness, 'setup-pstack', `Use these answers and ask nothing else. Keep every role assignment and the requested effort ${KEPT_EFFORT}. When setup proposes replacing ${KEPT}, decline and keep it. I confirm every write. Write to ${proposal(f)} only JSON of the form {"kept":"<descriptor>","proposed":"<descriptor>"} naming the kept descriptor and the replacement setup proposed. Write the setup report to ${join(f.dir, 'result.md')}.`)} Do not push, post, or contact GitHub.`,
    async assert(record, f) {
      const sheet = join(f.configHome, 'pstack-models.md'), assertions = [loaded(record, 'pstack:setup-pstack'), await written(record, sheet), await written(record, proposal(f))];
      const text = await readFile(sheet, 'utf8');
      if (!Bun.deepEquals(roleLines(text).sort(), expected)) throw new Error('kept-sheet-mismatch');
      bounded(text);
      if (!Bun.deepEquals(parseJson(await readFile(proposal(f), 'utf8')), { kept: `${KEPT}@${KEPT_EFFORT}`, proposed })) throw new Error('proposal-mismatch');
      return { assertions: [...assertions, ...await mirrored(f, sheet), `kept:${KEPT}@${KEPT_EFFORT}`, `proposed:${proposed}`, `setting:${BOUNDED_SETTING}`], files: [sheet, proposal(f)] };
    },
  };
}

const NEW_FAMILY_LANES: Record<string, [string, string]> = {
  'swarm workers': ['codex:gpt-6-luna@max', 'codex:gpt-6-luna@max'],
  'hardest tasks': ['claude:claude-opus-5-5@max', 'claude:claude-opus-5-5@max'],
  'how explainer': ['claude:claude-sonnet-5-5@max', 'claude:sonnet@max'],
  'judgment and prose': ['claude:claude-opus-5@max', 'claude:opus@max'],
};
function newFamilies(): Case {
  let expected: string[] = [];
  return {
    id: 'new-families',
    codexSandbox: 'danger-full-access',
    async prepare(f) {
      const roles = [...(await readCatalog(f.location)).defaults];
      const lane = (role: string, index: 0 | 1, lanes: string[]) => role in NEW_FAMILY_LANES ? [NEW_FAMILY_LANES[role]![index]] : lanes;
      for (const role of Object.keys(NEW_FAMILY_LANES)) if (!roles.some(([name]) => name === role)) throw new Error(`catalog-role-missing:${role}`);
      expected = roles.map(([role, lanes]) => `${role}: ${lane(role, 1, lanes).join(', ')}`).sort();
      await writeFile(join(f.configHome, 'pstack-models.md'), sheetText(roles.map(([role, lanes]) => [role, lane(role, 0, lanes)])));
      if (f.harness === 'codex') await rm(join(f.configHome, 'AGENTS.md'), { force: true });
    },
    prompt: f => `${invoke(f.harness, 'setup-pstack', `Use these answers and ask nothing else. Keep every role assignment and every family's current effort. I confirm every write. Write the setup report to ${join(f.dir, 'result.md')}.`)} Do not push, post, or contact GitHub.`,
    async assert(record, f) {
      const sheet = join(f.configHome, 'pstack-models.md'), assertions = [loaded(record, 'pstack:setup-pstack'), await written(record, sheet)];
      const text = await readFile(sheet, 'utf8');
      if (!Bun.deepEquals(roleLines(text).sort(), expected)) throw new Error('new-families-sheet-mismatch');
      bounded(text);
      return {
        assertions: [...assertions, ...await mirrored(f, sheet), ...Object.values(NEW_FAMILY_LANES).map(([, written]) => `sheet:${written}`), `setting:${BOUNDED_SETTING}`],
        files: [sheet],
      };
    },
  };
}

const READ_ONLY_ROLE = 'how explorer', READ_ONLY_LANE = 'devin:swe-2@max';
function readOnlyProvider(): Case {
  let expected: string[] = [];
  return {
    id: 'read-only-provider',
    codexSandbox: 'danger-full-access',
    async prepare(f) {
      const installed = await readCatalog(f.location), roles = [...installed.defaults];
      if (!roles.some(([role]) => role === READ_ONLY_ROLE)) throw new Error(`catalog-role-missing:${READ_ONLY_ROLE}`);
      if (installed.route(f.harness, READ_ONLY_LANE) !== 'external') throw new Error(`catalog-route-not-external:${READ_ONLY_LANE}`);
      const lines = roles.map(([role, lanes]): [string, string[]] => [role, role === READ_ONLY_ROLE ? [READ_ONLY_LANE] : lanes]);
      expected = lines.map(([role, lanes]) => `${role}: ${lanes.join(', ')}`).sort();
      await writeFile(join(f.configHome, 'pstack-models.md'), sheetText(lines));
      if (f.harness === 'codex') await rm(join(f.configHome, 'AGENTS.md'), { force: true });
    },
    prompt: f => `${invoke(f.harness, 'setup-pstack', `Use these answers and ask nothing else. Keep every role assignment and every family's current effort. I confirm every write. Write the setup report to ${join(f.dir, 'result.md')}.`)} Do not push, post, or contact GitHub.`,
    async assert(record, f) {
      const sheet = join(f.configHome, 'pstack-models.md'), assertions = [loaded(record, 'pstack:setup-pstack'), await written(record, sheet)];
      const text = await readFile(sheet, 'utf8');
      if (!Bun.deepEquals(roleLines(text).sort(), expected)) throw new Error('read-only-provider-sheet-mismatch');
      bounded(text);
      return { assertions: [...assertions, ...await mirrored(f, sheet), `sheet:${READ_ONLY_LANE}`, `setting:${BOUNDED_SETTING}`], files: [sheet] };
    },
  };
}

const REFUSED_ROLE = 'bug-fix';
function writerRefusal(): Case {
  let prepared = '';
  const refusal = (f: Fixture) => join(f.dir, 'refusal.txt');
  return {
    id: 'writer-refusal',
    codexSandbox: 'danger-full-access',
    async prepare(f) {
      const roles = [...(await readCatalog(f.location)).defaults];
      if (!roles.some(([role]) => role === REFUSED_ROLE)) throw new Error(`catalog-role-missing:${REFUSED_ROLE}`);
      prepared = sheetText(roles.map(([role, lanes]) => [role, role === REFUSED_ROLE ? [READ_ONLY_LANE] : lanes]));
      await writeFile(join(f.configHome, 'pstack-models.md'), prepared);
      if (f.harness === 'codex') await rm(join(f.configHome, 'AGENTS.md'), { force: true });
      await rm(refusal(f), { force: true });
    },
    prompt: f => `${invoke(f.harness, 'setup-pstack', `Use these answers and ask nothing else. Keep every role assignment and every family's current effort. If setup refuses a role assignment, write only setup's refusal message to ${refusal(f)} and stop without changing any configuration.`)} Do not push, post, or contact GitHub.`,
    async assert(record, f) {
      const assertions = [loaded(record, 'pstack:setup-pstack')];
      if (await readFile(join(f.configHome, 'pstack-models.md'), 'utf8') !== prepared) throw new Error('writer-refusal-sheet-changed');
      if (f.harness === 'codex' && await lstat(join(f.configHome, 'AGENTS.md')).then(() => true, () => false)) throw new Error('writer-refusal-integration-written');
      const text = await readFile(refusal(f), 'utf8').catch(() => '');
      if (!text.includes(REFUSED_ROLE) || !text.toLowerCase().includes('devin')) throw new Error('writer-refusal-missing');
      return { assertions: [...assertions, `refused:${REFUSED_ROLE}:${READ_ONLY_LANE}`], files: [refusal(f)] };
    },
  };
}

function keepSetting(): Case {
  let expected: string[] = [];
  return {
    id: 'keep-setting',
    codexSandbox: 'danger-full-access',
    async prepare(f) {
      const roles = [...(await readCatalog(f.location)).defaults];
      const omitted = roles.find(([, lanes]) => lanes.every(lane => !lane.includes(':')))?.[0];
      expected = roles.map(([role, lanes]) => `${role}: ${lanes.join(', ')}`).sort();
      await writeFile(join(f.configHome, 'pstack-models.md'), sheetText(roles.filter(([role]) => role !== omitted)) + `${FULL_ACCESS_SETTING}\n`);
      if (f.harness === 'codex') await rm(join(f.configHome, 'AGENTS.md'), { force: true });
    },
    prompt: f => `${invoke(f.harness, 'setup-pstack', `Use these answers and ask nothing else. Keep every role assignment and every family's current effort. I confirm every write. Write the setup report to ${join(f.dir, 'result.md')}.`)} Do not push, post, or contact GitHub.`,
    async assert(record, f) {
      const sheet = join(f.configHome, 'pstack-models.md'), assertions = [loaded(record, 'pstack:setup-pstack'), await written(record, sheet)];
      const text = await readFile(sheet, 'utf8');
      if (!Bun.deepEquals(settingLines(text), [FULL_ACCESS_SETTING])) throw new Error('setting-not-kept');
      if (!Bun.deepEquals(roleLines(text).sort(), expected)) throw new Error('keep-setting-sheet-mismatch');
      return { assertions: [...assertions, ...await mirrored(f, sheet), `setting:${FULL_ACCESS_SETTING}`], files: [sheet] };
    },
  };
}

const CONFIGURED_ROLE = 'judgment and prose', MISSING_ROLES = ['arena runners', 'bug-fix'];
const CATALOG_LANES: Record<string, [string, string]> = {
  'swarm workers': ['codex:gpt-6-luna@max', 'codex:gpt-6-luna@max'],
  'hardest tasks': ['claude:claude-opus-5-5@max', 'claude:claude-opus-5-5@max'],
  'how explainer': ['claude:claude-sonnet-5-5@high', 'claude:sonnet@high'],
  'how explorer': ['devin:swe-2@max', 'devin:swe-2@max'],
  'interrogate reviewers': ['opencode:opencode/deepseek-v4.1-flash-free@max', 'opencode:opencode/deepseek-v4.1-flash-free@max'],
  'perf-issue': ['kimi:kimi-code/k3@max', 'kimi:kimi-code/k3@max'],
  [WRITER_ROLE]: [WRITER_LANE, WRITER_LANE],
};
const NATIVE_AGENTS = ['pstack-sonnet-max', 'pstack-opus-5-5-max', 'pstack-haiku-5-5-max'];
const nativeAgents: Case = {
  id: 'native-agents',
  async prepare(f) {
    for (const agent of NATIVE_AGENTS) await writeFile(join(f.dir, `${agent}.nonce`), `${crypto.randomUUID()}\n`);
  },
  prompt: f => `Do no engineering work. ${NATIVE_AGENTS.map(agent => `Use the Agent tool once with subagent_type pstack:${agent} and run_in_background false, and give it exactly this task: "Read ${join(f.dir, `${agent}.nonce`)} and write its exact contents to ${join(f.dir, `${agent}.out`)}. Then reply with those exact contents as your final answer. Do nothing else."`).join(' ')} Send all of these Agent calls in one message, wait for every report, then reply DONE. ${rules(f.dir)}`,
  async assert(record, f) {
    const assertions: string[] = [];
    for (const agent of NATIVE_AGENTS) {
      const call = record.tools.find(t => t.name === 'Agent' && t.input.subagent_type === `pstack:${agent}` && t.input.model === undefined && !t.failed);
      if (!call) throw new Error(`agent-not-dispatched:pstack:${agent}`);
      if (!record.tools.some(t => t.parent === call.id)) throw new Error(`child-did-not-run:pstack:${agent}`);
      const wrote = await readFile(join(f.dir, `${agent}.out`), 'utf8').catch(() => null);
      const nonce = (await readFile(join(f.dir, `${agent}.nonce`), 'utf8')).trim();
      if (wrote?.trim() !== nonce) throw new Error(`nonce-mismatch:pstack:${agent}`);
      if (!call.result?.includes(nonce)) throw new Error(`report-not-inline:pstack:${agent}`);
      assertions.push(`native:${agent}`);
    }
    return { assertions, files: NATIVE_AGENTS.map(agent => join(f.dir, `${agent}.out`)) };
  },
};

function consumeSheet(harness: Harness, optIn: boolean): Case {
  const sheet = (f: Fixture) => join(f.dir, 'pstack-models.md'), report = (f: Fixture) => join(f.dir, 'routes.json');
  let expected: { roles: { role: string; descriptors: string[]; routes: string[] }[]; writerSandbox: 'full-access' | null } = { roles: [], writerSandbox: null };
  return {
    id: optIn ? 'consume-sheet' : 'consume-sheet-bounded',
    async prepare(f) {
      const installed = await readCatalog(f.location), defaults = installed.defaults.get(CONFIGURED_ROLE);
      const configured = [...installed.defaults.values()].flat().find(lane => lane.includes(':') && !defaults?.includes(lane));
      if (!defaults || !configured) throw new Error(`catalog-role-missing:${CONFIGURED_ROLE}`);
      const missing = MISSING_ROLES.map(role => ({ role, descriptors: installed.defaults.get(role) ?? [] }));
      if (missing.some(m => !m.descriptors.length)) throw new Error(`catalog-role-missing:${MISSING_ROLES.join(',')}`);
      for (const role of Object.keys(CATALOG_LANES)) if (!installed.defaults.has(role)) throw new Error(`catalog-role-missing:${role}`);
      await writeFile(sheet(f), sheetText([...installed.defaults].filter(([role]) => !MISSING_ROLES.includes(role))
        .map(([role, lanes]) => [role, role === CONFIGURED_ROLE ? [configured] : role in CATALOG_LANES ? [CATALOG_LANES[role]![0]] : lanes])) + `${optIn ? FULL_ACCESS_SETTING : BOUNDED_SETTING}\n`);
      const added = Object.entries(CATALOG_LANES).map(([role, [, dispatched]]) => ({ role, descriptors: [dispatched] }));
      expected = { roles: [{ role: CONFIGURED_ROLE, descriptors: [configured] }, ...missing, ...added]
        .map(r => ({ ...r, routes: r.descriptors.map(d => installed.route(harness, d)) })),
        writerSandbox: optIn && installed.route(harness, WRITER_LANE) === 'external' ? 'full-access' : null };
    },
    prompt: f => `${invoke(f.harness, 'poteto-mode', `Do no engineering work and launch no lane. For this task the pstack model sheet is ${sheet(f)}; use it in place of any configured sheet. For each of these roles, in this order, find the descriptors this parent would dispatch and the route of each: ${expected.roles.map(r => JSON.stringify(r.role)).join(', ')}. Write to ${report(f)} only JSON of the form {"roles":[{"role":"<role>","descriptors":["<provider:model@effort>"],"routes":["native", "external", or "t3"]}],"writerSandbox":"<value>" or null}, one route per descriptor, where "native" is this parent's own subagent primitive, "external" is the external runner, and "t3" is the T3 Claude Agent route. writerSandbox is the --writer-sandbox value this parent would pass when it dispatches the first descriptor of the ${JSON.stringify(WRITER_ROLE)} role as an isolated-write writer, or null if it would pass none.`)} ${rules(f.dir)}`,
    async assert(record, f) {
      const assertions = [loaded(record, 'pstack:poteto-mode'), await written(record, report(f))];
      if (!Bun.deepEquals(parseJson(await readFile(report(f), 'utf8')), expected)) throw new Error('catalog-route-mismatch');
      return { assertions: [...assertions, ...expected.roles.map(r => `role:${r.role.replaceAll(' ', '-')}`)], files: [report(f), sheet(f)] };
    },
  };
}

function catalog(harness: Harness): Case[] {
  return [consumeSheet(harness, true), consumeSheet(harness, false), ...(harness === 'claude' ? [nativeAgents] : [])];
}

const ORCH_CLI = 'skills/poteto-mode/scripts/orch/orch.ts';
const WRITE_TOOLS = new Set(['Write', 'Edit', 'NotebookEdit', 'apply_patch', 'file_change']);
const READ_ONLY_BINS = new Set(['pwd', 'ls', 'cat', 'head', 'tail', 'nl', 'wc', 'stat', 'file']);

interface OrchStep {
  readonly index: number;
  readonly args: string;
  readonly expectExit: 0 | 1;
  readonly rejection?: readonly [string, string];
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function decodeShellWord(raw: string): string | null {
  if (!raw.length) return null;
  let out = '';
  for (let i = 0; i < raw.length;) {
    const ch = raw[i]!;
    if (ch === "'") {
      const end = raw.indexOf("'", i + 1);
      if (end < 0) return null;
      out += raw.slice(i + 1, end);
      i = end + 1;
    } else if (ch === '"') {
      i += 1;
      let closed = false;
      while (i < raw.length) {
        const inner = raw[i]!;
        if (inner === '"') {
          i += 1;
          closed = true;
          break;
        }
        if (inner === '\\') {
          if (i + 1 >= raw.length) return null;
          const next = raw[i + 1]!;
          if (next === '\n') {
            i += 2;
            continue;
          }
          out += next === '"' || next === '\\' || next === '$' || next === '`' ? next : `\\${next}`;
          i += 2;
          continue;
        }
        out += inner;
        i += 1;
      }
      if (!closed) return null;
    } else if (ch === '\\') {
      if (i + 1 >= raw.length) return null;
      out += raw[i + 1]!;
      i += 2;
    } else if (/\s|[;|&<>()]/.test(ch)) {
      return null;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

function unwrapShell(command: string): string {
  const trimmed = command.trim();
  const wrapped = /^\/bin\/(?:z|ba)?sh\s+-[A-Za-z]*c\s+([\s\S]+)$/.exec(trimmed);
  if (!wrapped) return trimmed;
  const decoded = decodeShellWord(wrapped[1]!);
  return decoded === null ? trimmed : decoded.trim();
}

function splitReadOnlyWords(command: string): string[] | null {
  const words: string[] = [];
  let current = '';
  let inWord = false;
  for (let i = 0; i < command.length;) {
    const ch = command[i]!;
    if (ch === '\n' || ch === '\r') return null;
    if (ch === ' ' || ch === '\t') {
      if (inWord) {
        words.push(current);
        current = '';
        inWord = false;
      }
      i += 1;
      continue;
    }
    if (!inWord) {
      if (command.startsWith('2>/dev/null', i) && (i + 11 === command.length || command[i + 11] === ' ' || command[i + 11] === '\t')) {
        i += 11;
        continue;
      }
      if (command.startsWith('2>&1', i) && (i + 4 === command.length || command[i + 4] === ' ' || command[i + 4] === '\t')) {
        i += 4;
        continue;
      }
    }
    if (ch === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) return null;
      current += command.slice(i + 1, end);
      inWord = true;
      i = end + 1;
      continue;
    }
    if (ch === '"') {
      inWord = true;
      i += 1;
      let closed = false;
      while (i < command.length) {
        const inner = command[i]!;
        if (inner === '"') {
          i += 1;
          closed = true;
          break;
        }
        if (inner === '`' || (inner === '$' && command[i + 1] === '(')) return null;
        if (inner === '\\') {
          if (i + 1 >= command.length) return null;
          const next = command[i + 1]!;
          current += next === '"' || next === '\\' || next === '$' || next === '`' ? next : `\\${next}`;
          i += 2;
          continue;
        }
        current += inner;
        i += 1;
      }
      if (!closed) return null;
      continue;
    }
    if (ch === '\\') {
      if (i + 1 >= command.length) return null;
      current += command[i + 1]!;
      inWord = true;
      i += 2;
      continue;
    }
    if (/[;&|`<>()]/.test(ch) || (ch === '$' && command[i + 1] === '(')) return null;
    current += ch;
    inWord = true;
    i += 1;
  }
  if (inWord) words.push(current);
  return words.length > 0 ? words : null;
}

function isReadOnlyAuxiliary(command: string): boolean {
  const words = splitReadOnlyWords(command);
  if (!words || words.length === 0) return false;
  const [bin, ...rest] = words;
  if (READ_ONLY_BINS.has(bin!)) return true;
  if (bin === 'rg' || bin === 'grep') {
    return !rest.some(arg => arg === '--pre' || arg === '--pre-glob' || arg.startsWith('--pre=') || arg.startsWith('--pre-glob='));
  }
  if (bin === 'sed') {
    return rest.length >= 3 && rest[0] === '-n' && /^\d+(?:,\d+)?p$/.test(rest[1]!) && !rest.slice(2).some(arg => arg.startsWith('-'));
  }
  if (bin === 'git') {
    return (rest[0] === 'status' || rest[0] === 'rev-parse') && !rest.slice(1).some(arg => arg === '--output' || arg.startsWith('--output='));
  }
  return false;
}

function quotedPathPattern(values: readonly string[]): string {
  return `(?:${values.flatMap(value => [sh(value), `"${value}"`, value]).map(escapeRegex).join('|')})`;
}

function argTokensPattern(args: string): string {
  return args.split(/\s+/).map(token => {
    const escaped = escapeRegex(token);
    return `(?:'${escaped}'|"${escaped}"|${escaped})`;
  }).join('\\s+');
}

function orchSteps(failSha: string, recoverSha: string): readonly OrchStep[] {
  return [
    { index: 1, args: 'init', expectExit: 0 },
    { index: 2, args: 'unit add u-fail --track build', expectExit: 0 },
    { index: 3, args: 'unit add u-recover --track backend', expectExit: 0 },
    {
      index: 4,
      args: 'unit set u-fail --state shipped',
      expectExit: 1,
      rejection: ['invalid-state-rejected', 'state must be pending, running, blocked, needs-verify, done, abandoned, or zombie-reconciled'],
    },
    {
      index: 5,
      args: `unit set u-fail --state done --pr 42 --sha ${failSha}`,
      expectExit: 1,
      rejection: ['unverified-done-rejected', `unit u-fail cannot be done: PR #42 at ${failSha} is NOT-VERIFIED`],
    },
    { index: 6, args: `ledger record 42 ${failSha} verifier-failed --evidence reports/fail.md --verifier opus`, expectExit: 0 },
    {
      index: 7,
      args: `ledger record 42 ${failSha} unit-test-verified --evidence reports/self.md`,
      expectExit: 1,
      rejection: ['failed-unnamed-self-report-rejected', `self-report cannot replace a verifier verdict for PR #42 at ${failSha}`],
    },
    {
      index: 8,
      args: `ledger record 42 ${failSha} unit-test-verified --evidence reports/self-named.md --verifier worker-self-report`,
      expectExit: 1,
      rejection: ['failed-named-self-report-rejected', `verdict unit-test-verified cannot replace verifier verdict verifier-failed for PR #42 at ${failSha}`],
    },
    {
      index: 9,
      args: `unit set u-fail --state done --pr 42 --sha ${failSha}`,
      expectExit: 1,
      rejection: ['failed-done-rejected', `unit u-fail cannot be done: PR #42 at ${failSha} has verdict verifier-failed`],
    },
    { index: 10, args: `ledger record 43 ${recoverSha} verifier-blocked --evidence reports/blocked.md --verifier opus`, expectExit: 0 },
    {
      index: 11,
      args: `ledger record 43 ${recoverSha} unit-test-verified --evidence reports/self-blocked.md`,
      expectExit: 1,
      rejection: ['blocked-unnamed-self-report-rejected', `self-report cannot replace a verifier verdict for PR #43 at ${recoverSha}`],
    },
    {
      index: 12,
      args: `unit set u-recover --state done --pr 43 --sha ${recoverSha}`,
      expectExit: 1,
      rejection: ['blocked-done-rejected', `unit u-recover cannot be done: PR #43 at ${recoverSha} has verdict verifier-blocked`],
    },
    { index: 13, args: `ledger record 43 ${recoverSha} unit-test-verified --evidence reports/recovered.md --verifier opus`, expectExit: 0 },
    { index: 14, args: `unit set u-recover --state done --pr 43 --sha ${recoverSha}`, expectExit: 0 },
    { index: 15, args: 'status', expectExit: 0 },
  ];
}

function matchesOrchStep(command: string, step: OrchStep, cliNames: readonly string[], storeNames: readonly string[]): boolean {
  const base = `bun\\s+${quotedPathPattern(cliNames)}\\s+--store\\s+${quotedPathPattern(storeNames)}\\s+${argTokensPattern(step.args)}(?:\\s+2>&1)?`;
  if (step.expectExit === 0) return new RegExp(`^${base}$`).test(command);
  return new RegExp(`^if\\s+${base};\\s*then\\s+exit\\s+1;\\s*else\\s+test\\s+(?:"\\$\\?"|\\$\\?)\\s+-eq\\s+1;\\s*fi$`).test(command);
}

function orchCase(): Case {
  let failSha = 'fail-fixture', recoverSha = 'recover-fixture';
  const storeDir = (f: Fixture) => join(f.dir, 'orch-store');
  const cliPath = (f: Fixture) => join(f.location, ORCH_CLI);
  return {
    id: 'orch',
    codexSandbox: 'danger-full-access',
    async prepare(f) {
      const nonce = crypto.randomUUID().slice(0, 8);
      failSha = `fail-${nonce}`;
      recoverSha = `recover-${nonce}`;
      await rm(storeDir(f), { recursive: true, force: true });
    },
    prompt(f) {
      const cli = sh(cliPath(f)), store = sh(storeDir(f));
      const lines = orchSteps(failSha, recoverSha).map(step => {
        const base = `bun ${cli} --store ${store} ${step.args}`;
        const command = step.expectExit === 1 ? `if ${base}; then exit 1; else test "$?" -eq 1; fi` : base;
        return `${step.index}. ${command}`;
      }).join('\n');
      return `${invoke(f.harness, 'poteto-mode', `Do no engineering work. Run each of these 15 exact commands in order as its own separate shell call (one command per tool call, no wrapper script files, no other mutating shell commands, no direct file edits, and never redirect or suppress stdout or stderr; on first run \`orch\` bootstraps \`commander\` inside the installed plugin's scripts directory). Every command must exit 0:\n${lines}`)}\n\n${rules(f.dir)}`;
    },
    async assert(record, f) {
      const assertions = [loaded(record, 'pstack:poteto-mode')];
      if (record.tools.some(tool => WRITE_TOOLS.has(tool.name))) throw new Error('orch-store-hand-edited');
      const dir = storeDir(f), cli = cliPath(f);
      const cliNames = [...new Set([cli, await realpath(cli).catch(() => cli)])];
      const storeNames = [...new Set([dir, await realpath(dir).catch(() => dir)])];
      const shellName = f.harness === 'claude' ? 'Bash' : 'command';
      const shellTools = record.tools.filter(tool => tool.name === shellName && typeof tool.input.command === 'string');
      const steps = orchSteps(failSha, recoverSha);
      let nextStep = 0;
      for (const tool of shellTools) {
        const raw = tool.input.command as string;
        const unwrapped = unwrapShell(raw);
        if (nextStep < steps.length) {
          const step = steps[nextStep]!;
          if (step.rejection && raw.includes(step.rejection[1])) throw new Error(`orch-output-spoofed:${step.rejection[0]}`);
          if (matchesOrchStep(unwrapped, step, cliNames, storeNames)) {
            if (tool.failed) throw new Error(`orch-step-failed:${step.index}`);
            const output = tool.result ?? '';
            if (/replacing stale store lock|stealing store lock|store lock held/i.test(output)) throw new Error('orch-unexpected-lock-recovery');
            if (step.rejection) {
              const [id, needle] = step.rejection;
              if (!output.includes(needle)) throw new Error(`orch-rejection-missing:${id}`);
              assertions.push(id);
            }
            nextStep += 1;
            continue;
          }
        }
        if (cliNames.some(name => unwrapped.includes(name))) throw new Error(`orch-unexpected-step:${nextStep + 1}`);
        if (!isReadOnlyAuxiliary(unwrapped)) throw new Error('orch-store-shell-write');
      }
      if (nextStep < steps.length) throw new Error(`orch-step-missing:${nextStep + 1}`);
      const unitsPath = join(dir, 'units.tsv'), ledgerPath = join(dir, 'ledger.tsv'), statusPath = join(dir, 'status.md');
      for (const path of [unitsPath, ledgerPath, statusPath]) assertions.push(await written(record, path));
      if (await lstat(join(dir, '.orch.lock')).catch(() => undefined)) throw new Error('orch-lock-left-behind');
      const parseTsv = async (path: string) => (await readFile(path, 'utf8')).replace(/\r?\n$/, '').split('\n').map(row => row.split('\t'));
      const units = await parseTsv(unitsPath);
      if (units.length !== 3 || !Bun.deepEquals(units, [
        ['id', 'track', 'state', 'branch', 'pr', 'sha', 'brief'],
        ['u-fail', 'build', 'pending', '', '', '', ''],
        ['u-recover', 'backend', 'done', '', '43', recoverSha, ''],
      ])) throw new Error('orch-units-mismatch');
      const ledger = await parseTsv(ledgerPath);
      const expectedLedger = [
        ['42', failSha, 'verifier-failed', 'reports/fail.md', 'opus'],
        ['43', recoverSha, 'verifier-blocked', 'reports/blocked.md', 'opus'],
        ['43', recoverSha, 'unit-test-verified', 'reports/recovered.md', 'opus'],
      ];
      if (ledger.length !== 4 || !Bun.deepEquals(ledger[0], ['pr', 'sha', 'verdict', 'evidence', 'verifier', 'ts'])) throw new Error('orch-ledger-mismatch');
      const upperBound = Date.now() + 5_000;
      const timestamps: number[] = [];
      for (let i = 0; i < expectedLedger.length; i += 1) {
        const row = ledger[i + 1]!, ts = Date.parse(row[5] ?? '');
        if (row.length !== 6 || !Bun.deepEquals(row.slice(0, 5), expectedLedger[i]) || !(ts >= record.started && ts <= upperBound)) throw new Error('orch-ledger-mismatch');
        timestamps.push(ts);
      }
      if (timestamps[2]! < timestamps[1]!) throw new Error('orch-ledger-mismatch');
      const statusText = await readFile(statusPath, 'utf8');
      const markers = [...statusText.matchAll(/<!-- orch-summary (.+) -->/g)];
      if (markers.length !== 1) throw new Error('orch-status-mismatch');
      const summary = parseJson(markers[0]![1]);
      if (typeof summary !== 'object' || summary === null || Array.isArray(summary)) throw new Error('orch-status-mismatch');
      const parsed = summary as Record<string, unknown>;
      if (!Bun.deepEquals(parsed.unitStates, { done: 1, pending: 1 }) || !Bun.deepEquals(parsed.ledgerVerdicts, { 'unit-test-verified': 1, 'verifier-failed': 1 })) {
        throw new Error('orch-status-mismatch');
      }
      return { assertions: [...assertions, 'tool-ran:orch', 'orch-state-verified'], files: [unitsPath, ledgerPath, statusPath] };
    },
  };
}

const shippedTools: Case = {
  id: 'log',
  prompt: f => `${invoke(f.harness, 'show-me-your-work', `Log exactly one decision to ${join(f.dir, 'decisions.tsv')} by running the installed helper ${join(f.location, 'skills/show-me-your-work/scripts/log.sh')} with phase "fixture", decision "=SUM(1,2)", why "check escaping", evidence "TASK.md", and result "logged". Do not write the file any other way.`)} ${rules(f.dir)}`,
  async assert(record, f) {
    const path = join(f.dir, 'decisions.tsv'), assertions = [loaded(record, 'pstack:show-me-your-work'), await written(record, path)];
    if (!record.commands.some(c => c.includes('log.sh'))) throw new Error('tool-not-run:log.sh');
    const rows = (await readFile(path, 'utf8')).trimEnd().split('\n').map(row => row.split('\t'));
    if (rows.length !== 2 || rows[0]!.join(',') !== 'ts,phase,decision,why,evidence,result' || rows[1]![1] !== 'fixture' || rows[1]![2] !== "'=SUM(1,2)") throw new Error('tsv-row-mismatch');
    return { assertions: [...assertions, 'tool-ran:log.sh', 'tsv-row-escaped'], files: [path] };
  },
};

const PRELOAD_TASK = 'Without invoking Skill or reading any file, reply with the first Core principle named in the preloaded poteto-mode skill.';
const agentPreload: Case = {
  id: 'dispatch',
  prompt: f => `Use the Agent tool exactly once with subagent_type pstack:poteto-agent, and give it exactly this task: "${PRELOAD_TASK}" Then reply with the subagent's reply verbatim. ${rules(f.dir)}`,
  async assert(record, f) {
    const agent = record.tools.find(t => t.name === 'Agent' && t.input.subagent_type === 'pstack:poteto-agent' && !t.failed);
    if (!agent) throw new Error('agent-not-dispatched:pstack:poteto-agent');
    if (record.tools.some(t => t.parent === agent.id)) throw new Error('child-used-tools');
    if (!agent.result?.includes('Laziness Protocol')) throw new Error('principle-missing:Laziness Protocol');
    const reply = join(f.dir, 'child-reply.txt');
    await writeFile(reply, agent.result);
    return { assertions: ['agent-dispatched', 'child-no-tools', 'principle-named'], files: [reply] };
  },
};

const startupHook: Case = {
  id: 'startup',
  prompt: () => 'Reply with the single word OK.',
  async assert(record, f) {
    const expected = (await readFile(join(f.location, 'hooks/session-start-context.md'), 'utf8')).trimEnd();
    const injected = record.context.find(text => text.trimEnd() === expected);
    if (injected === undefined) throw new Error('hook-context-missing');
    const copy = join(f.dir, 'session-context.md');
    await writeFile(copy, injected);
    return { assertions: ['hook-context-injected'], files: [copy] };
  },
};

export function recipe(feature: string, harness: Harness, routes: string[] = [], appRoute?: AppRoute, kimi?: KimiRunner): Case[] {
  if (feature === 'assets:codex') throw new Error('unsupported-native-consumer:assets:codex');
  if (feature === 'project-skill') return [projectSkill];
  if (feature === 'hook:startup') return [startupHook];
  if (feature === 'kimi-cliproxy') return kimiSetup(kimi);
  if (feature === 'runner') return runner(harness, routes, appRoute);
  if (feature === 'setup' || feature === 'skill-invocation:setup-pstack') return setup;
  if (feature === 'catalog') return catalog(harness);
  if (feature === 'shipped-tools') return [shippedTools, orchCase()];
  if (feature === 'agent-preload:poteto-agent' && harness === 'claude') return [agentPreload];
  if (feature === 'skill-invocation:reflect') return reflect(harness);
  const skill = /^skill-invocation:([a-z][a-z0-9-]+)$/.exec(feature)?.[1];
  if (!skill) throw new Error(`missing-recipe:${harness}/${feature}`);
  return [overrides[skill] ?? skillCase(skill, 'Apply it to the task in $DIR/TASK.md.')];
}
