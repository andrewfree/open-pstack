import { afterEach, expect, test } from 'bun:test';
import { chmod, mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertDailyState, captureDailyState, type DailyStatePaths } from './daily-state.ts';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture(): Promise<DailyStatePaths> {
  const home = await mkdtemp(join(tmpdir(), 'daily-state-')); roots.push(home);
  const settingsPath = join(home, 't3-settings.json');
  await writeFile(settingsPath, JSON.stringify({ providerInstances: {}, preference: 'kept' }));
  return { home, settingsPath, files: [settingsPath, join(home, 'config.toml')], directories: [join(home, 'projects')] };
}

test('captures hashes only and ignores settings key order and native session history', async () => {
  const paths = await fixture(), before = await captureDailyState(paths);
  await writeFile(paths.settingsPath!, '{ "preference":"kept", "providerInstances":{} }\n');
  await mkdir(join(paths.directories[0]!, 'project'), { recursive: true });
  await writeFile(join(paths.directories[0]!, 'project/session.jsonl'), 'native history');
  assertDailyState(before, await captureDailyState(paths));
  expect(JSON.stringify(before)).not.toContain('kept');
  expect(before[paths.files[1]!]).toBeNull();
});

test('detects an unrelated settings edit without restoring it', async () => {
  const paths = await fixture(), before = await captureDailyState(paths);
  await writeFile(paths.settingsPath!, '{"providerInstances":{},"preference":"operator changed"}');
  const after = await captureDailyState(paths);
  expect(() => assertDailyState(before, after)).toThrow('Daily state changed');
  expect(await readFile(paths.settingsPath!, 'utf8')).toContain('operator changed');
});

test('detects newly created memory and configuration and removed memory', async () => {
  const paths = await fixture(), before = await captureDailyState(paths);
  const memory = join(paths.directories[0]!, 'new-project/memory/MEMORY.md');
  await mkdir(join(memory, '..'), { recursive: true });
  await writeFile(memory, 'unexpected preference');
  const after = await captureDailyState(paths);
  expect(() => assertDailyState(before, after)).toThrow(memory);
  await rm(memory);
  expect(() => assertDailyState(after, before)).toThrow(memory);
  await writeFile(paths.files[1]!, '[features]\napps = true\n');
  const configChanged = await captureDailyState(paths);
  expect(() => assertDailyState(before, configChanged)).toThrow(paths.files[1]!);
});

test('ignores project-root files without changing them or ignoring project memory', async () => {
  const paths = await fixture(), projects = paths.directories[0]!;
  await mkdir(join(projects, 'project/memory'), { recursive: true });
  const finder = join(projects, '.DS_Store'), memory = join(projects, 'project/memory/MEMORY.md');
  await writeFile(finder, 'Finder metadata');
  await writeFile(memory, 'original memory');
  const before = await captureDailyState(paths);
  expect(before[memory]).toBeString();
  expect(before[finder]).toBeUndefined();
  expect(await readFile(finder, 'utf8')).toBe('Finder metadata');
  await writeFile(memory, 'changed memory');
  const after = await captureDailyState(paths);
  expect(() => assertDailyState(before, after)).toThrow(memory);
});

test('captures linked project memory while skipping links to files and absent targets', async () => {
  const paths = await fixture(), projects = paths.directories[0]!, target = join(paths.home, 'linked-project');
  await mkdir(join(target, 'memory'), { recursive: true });
  await mkdir(projects);
  await writeFile(join(target, 'memory/MEMORY.md'), 'linked memory');
  await writeFile(join(paths.home, 'metadata'), 'ordinary file');
  await symlink(target, join(projects, 'linked'));
  await symlink(join(paths.home, 'metadata'), join(projects, 'file-link'));
  await symlink(join(paths.home, 'absent'), join(projects, 'broken-link'));
  const before = await captureDailyState(paths);
  expect(before[join(projects, 'linked/memory/MEMORY.md')]).toBeString();
  await writeFile(join(target, 'memory/MEMORY.md'), 'changed linked memory');
  const after = await captureDailyState(paths);
  expect(() => assertDailyState(before, after)).toThrow('linked/memory/MEMORY.md');
});

const officialMarketplace = {
  source: { source: 'github', repo: 'example/official' }, lastUpdated: '2026-12-05T00:00:00.000Z',
};
const otherMarketplace = {
  source: { source: 'url', url: 'https://example.test/market' }, lastUpdated: '2026-12-05T00:00:00.000Z',
};
const marketplaceRegistry = { 'claude-plugins-official': officialMarketplace, other: otherMarketplace };
const refreshedOfficial = { ...officialMarketplace, lastUpdated: '2026-12-06T00:00:00.000Z' };
async function marketplaceFixture(original = JSON.stringify(marketplaceRegistry)) {
  const defaults = await fixture(), directory = join(defaults.home, '.claude/plugins');
  const path = join(directory, 'known_marketplaces.json');
  await mkdir(directory, { recursive: true });
  const paths = { ...defaults, files: [...defaults.files, path] };
  await writeFile(path, original);
  return { path, paths, before: await captureDailyState(paths) };
}

test('records a timestamp-only official refresh after the registry is atomically replaced', async () => {
  const { path, paths, before } = await marketplaceFixture();
  const replacement = JSON.stringify({ other: otherMarketplace, 'claude-plugins-official': refreshedOfficial }, null, 2);
  await writeFile(path + '.new', replacement);
  await rename(path + '.new', path);
  expect(assertDailyState(before, await captureDailyState(paths))).toEqual([path]);
  expect(await readFile(path, 'utf8')).toBe(replacement);
  expect(JSON.stringify(before)).not.toContain('example');
});

test.each([
  ['another timestamp', { ...marketplaceRegistry, other: { ...otherMarketplace, lastUpdated: refreshedOfficial.lastUpdated } }],
  ['an official source', { ...marketplaceRegistry, 'claude-plugins-official': { ...refreshedOfficial, source: { source: 'git' } } }],
  ['another URL', { ...marketplaceRegistry, 'claude-plugins-official': refreshedOfficial, other: { ...otherMarketplace, source: { source: 'url', url: 'https://example.test/changed' } } }],
  ['a new marketplace', { ...marketplaceRegistry, 'claude-plugins-official': refreshedOfficial, added: otherMarketplace }],
  ['a removed marketplace', { 'claude-plugins-official': refreshedOfficial }],
  ['a removed official timestamp', { ...marketplaceRegistry, 'claude-plugins-official': { source: officialMarketplace.source } }],
  ['an added official timestamp', marketplaceRegistry],
  ['formatting alone', marketplaceRegistry],
  ['unparsable JSON after', null],
  ['unparsable JSON before', marketplaceRegistry],
] as const)('fails on registry changes involving %s', async (kind, afterValue) => {
  const original = kind === 'unparsable JSON before' ? '{ broken:'
    : kind === 'an added official timestamp'
    ? JSON.stringify({ ...marketplaceRegistry, 'claude-plugins-official': { source: officialMarketplace.source } })
    : undefined;
  const { path, paths, before } = await marketplaceFixture(original);
  await writeFile(path, afterValue ? JSON.stringify(afterValue, null, 2) : '{ broken:');
  const after = await captureDailyState(paths);
  expect(() => assertDailyState(before, after)).toThrow(path);
});

test('fails on a registry mode change even with an official refresh', async () => {
  const { path, paths, before } = await marketplaceFixture();
  await writeFile(path, JSON.stringify({ ...marketplaceRegistry, 'claude-plugins-official': refreshedOfficial }));
  await chmod(path, 0o400);
  const after = await captureDailyState(paths);
  expect(() => assertDailyState(before, after)).toThrow(path);
});
