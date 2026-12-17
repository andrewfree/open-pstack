import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { assertAllowedWrite, forbiddenCommand, type NativeWritePolicy } from './command-policy.ts';
import { matchesT3Prompt } from './t3-prompt.ts';
import { matchesDelegatedNotification, validateDelegatedCompletion, type T3Completion, type T3NativeCall } from './t3-completion.ts';
import type { SessionRecord } from './types.ts';

type ObjectValue = Record<string, unknown>;
type ItemTiming = { start: number; end: number };
export interface CodexAppEvidenceOptions {
  pluginRoot: string; workspace: string; codexHome: string; started: number; prompt: string; parentThreadId: string; model?: string;
  writePolicy?: NativeWritePolicy;
  completion?: T3Completion;
}
/** Failed and unstructured native attempts retain their arguments with an empty result. */
export interface CodexAppTool { tool: string; arguments: ObjectValue; result: ObjectValue }
export interface CodexAppEvidence {
  session: SessionRecord; sessionId: string; turnId: string; rolloutPath: string; rollout: string; raw: string;
  skills: { name: string; path: string; sha256: string }[];
  /** Unmodified completed native items, including failed calls; callers decide what they prove. */
  items: ObjectValue[];
  toolCalls: CodexAppTool[];
}

function object(value: unknown): ObjectValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid Codex app evidence object');
  return value as ObjectValue;
}
function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`Missing Codex ${label}`);
  return value;
}
function parse(text: string): ObjectValue[] { return text.split('\n').filter(line => line.trim()).map(line => object(JSON.parse(line))); }
function one(values: ObjectValue[], label: string): ObjectValue {
  if (values.length !== 1) throw new Error(`Codex evidence requires exactly one ${label}`);
  return values[0]!;
}
function identity(value: unknown, expected: string, label: string): void {
  if (value !== expected) throw new Error(`Codex ${label} identity mismatch`);
}
async function inside(path: string, root: string): Promise<string> {
  if (!isAbsolute(path)) throw new Error('Codex evidence path must be absolute');
  const canonical = await realpath(path);
  if (!canonical.startsWith(root + sep)) throw new Error('Codex evidence path escaped isolated candidate');
  return canonical;
}
async function readRollout(path: string, home: string, sessionId: string, afterTurn: ObjectValue[]) {
  const sessions = await inside(join(home, 'sessions'), home);
  if (!isAbsolute(path)) throw new Error('Codex evidence path must be absolute');
  const name = basename(path);
  try {
    const active = await inside(path, sessions);
    if (basename(active) !== name || !name.endsWith(`-${sessionId}.jsonl`)) throw new Error('Codex rollout filename does not match native session');
    return { rolloutPath: active, rollout: await readFile(active, 'utf8') };
  } catch (error) {
    if (!missingFile(error)) throw error;
    const parent = await realpath(dirname(path));
    if (parent !== sessions && !parent.startsWith(sessions + sep)) throw new Error('Codex evidence path escaped isolated candidate');
    if (!name.endsWith(`-${sessionId}.jsonl`)) throw new Error('Codex rollout filename does not match native session');
    if ((await lstat(path).catch(cause => { if (!missingFile(cause)) throw cause; }))?.isSymbolicLink()) throw error;
    const archive = afterTurn.findIndex(event => event.method === 'thread/archive' && event.truncated !== true
      && (typeof event.id === 'number' || typeof event.id === 'string') && object(event.params).threadId === sessionId);
    if (archive < 0 || !afterTurn.slice(archive + 1).some(event => event.method === 'thread/archived'
      && event.truncated !== true && object(event.params).threadId === sessionId)) {
      throw new Error('Codex rollout missing without a matching native archive event', { cause: error });
    }
    const archives = await inside(join(home, 'archived_sessions'), home);
    const archived = await inside(join(archives, name), archives);
    if (archived !== join(archives, name)) throw new Error('Codex archived rollout filename does not match native session');
    return { rolloutPath: archived, rollout: await readFile(archived, 'utf8') };
  }
}
function missingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
function itemText(item: ObjectValue): string {
  if (!Array.isArray(item.content)) throw new Error('Missing Codex user message content');
  return item.content.map(value => {
    const part = object(value);
    if (part.type !== 'text') throw new Error('Unexpected Codex user message content');
    return string(part.text, 'user text');
  }).join('\n');
}
const allowedMcpTools = new Set(['orchestrator_capabilities', 'delegate_task', 'task_status', 't3_thread_read']);
export function isCodexT3McpServer(server: unknown): server is 't3-code' | 't3-code-direct' {
  return server === 't3-code' || server === 't3-code-direct';
}
function hasBoundT3DirectMcp(events: ObjectValue[], sessionId: string): boolean {
  const starts = events.filter(event => event.method === 'thread/start');
  const request = starts[0];
  if (starts.length !== 1 || !request || object(request.params).t3DirectMcp !== true
    || (typeof request.id !== 'number' && typeof request.id !== 'string')) return false;
  return events.slice(events.indexOf(request) + 1).some(event =>
    event.id === request.id && event.result !== undefined
    && object(event.result).thread !== undefined && object(object(event.result).thread).id === sessionId);
}
function nativeToolResult(item: ObjectValue): ObjectValue | undefined {
  if (item.type !== 'mcpToolCall' || !isCodexT3McpServer(item.server) || item.status !== 'completed' || item.error !== null || item.result == null) return;
  const result = object(item.result);
  if ((result.isError !== undefined && result.isError !== false) || result.structuredContent == null) return;
  return object(result.structuredContent);
}
function userPrompts(items: ObjectValue[], expected: Pick<CodexAppEvidenceOptions, 'prompt' | 'parentThreadId'>): string[] {
  const messages = items.filter(item => item.type === 'userMessage');
  if (!messages.length) throw new Error('Missing Codex native user request');
  const prompts = messages.map(itemText);
  if (!matchesT3Prompt(prompts[0]!, expected.prompt, expected.parentThreadId)) throw new Error('Codex native request does not match delegated prompt');
  const notified = new Set<string>();
  for (const message of messages.slice(1)) {
    const notification = itemText(message), position = items.indexOf(message);
    const matches: string[] = [];
    for (const [index, item] of items.entries()) {
      if (index >= position || item.tool !== 'delegate_task') continue;
      const dispatched = nativeToolResult(item);
      if (!dispatched) continue;
      const args = object(item.arguments), taskId = string(dispatched.taskId, 'delegated task');
      if (args.mode !== 'async') continue;
      const title = args.title === undefined ? undefined : string(args.title, 'delegate title');
      for (const terminal of items.slice(position + 1)) {
        if (terminal.tool !== 'task_status' || object(terminal.arguments).taskId !== taskId) continue;
        const result = nativeToolResult(terminal);
        if (!result || result.taskId !== taskId || result.status !== 'completed' || result.workState !== 'result_available'
          || result.hasPendingChildRuns !== false || result.hasPendingQuestion !== false || result.pendingApproval !== null
          || typeof result.summary !== 'string' || typeof dispatched.childRunId !== 'string' || !dispatched.childRunId
          || typeof dispatched.childThreadId !== 'string' || !dispatched.childThreadId
          || result.childRunId !== dispatched.childRunId || result.childThreadId !== dispatched.childThreadId
          || result.latestTerminalRunId !== dispatched.childRunId || result.latestTerminalStatus !== 'completed'
          || result.providerInstanceId !== dispatched.providerInstanceId || result.model !== dispatched.model) continue;
        if (matchesDelegatedNotification(notification, { taskId, title, childThreadId: dispatched.childThreadId, summary: result.summary }, 'codex')) matches.push(taskId);
      }
    }
    if (matches.length !== 1 || notified.has(matches[0]!)) throw new Error('Codex extra user message is not a bound delegated completion');
    notified.add(matches[0]!);
  }
  return prompts;
}

function completionPrompts(first: ObjectValue[], second: ObjectValue[], expected: CodexAppEvidenceOptions, completion: T3Completion,
  timing: ReadonlyMap<ObjectValue, ItemTiming>): [string[], string[]] {
  const original = userPrompts(first, expected);
  if (original.length !== 1) throw new Error('Codex completion delivery requires exactly one original prompt');
  const messages = second.filter(item => item.type === 'userMessage');
  if (messages.length !== 1) throw new Error('Codex completion delivery requires exactly one delivery prompt');
  const call = (items: ObjectValue[], tool: string, prompt: ObjectValue): T3NativeCall | undefined => {
    const matches = items.filter(item => item.type === 'mcpToolCall' && item.tool === tool);
    if (matches.length !== 1) return;
    const item = matches[0]!;
    if (timing.get(item)!.start <= timing.get(prompt)!.end) return;
    const result = nativeToolResult(item);
    if (result) return { id: string(item.id, 'completion tool id'), arguments: object(item.arguments), result };
  };
  const dispatch = call(first, 'delegate_task', first.find(item => item.type === 'userMessage')!);
  if (!dispatch) throw new Error('Codex completion delivery requires one delegate_task in run 1 after the original prompt');
  const message = messages[0]!, terminal = call(second, 'task_status', message);
  if (!terminal) throw new Error('Codex completion delivery requires one task_status after the delivery prompt');
  const text = itemText(message);
  validateDelegatedCompletion(completion, dispatch, terminal, text, 'codex');
  return [original, [text]];
}
async function checkFileChanges(changes: unknown, cwd: unknown, policy?: NativeWritePolicy): Promise<void> {
  if (!Array.isArray(changes)) throw new Error('Missing Codex native file changes');
  for (const value of changes) {
    const change = object(value), directory = string(cwd, 'native cwd');
    await assertAllowedWrite(string(change.path, 'file change path'), directory, policy);
    const kind = object(change.kind);
    if (kind.move_path != null) await assertAllowedWrite(string(kind.move_path, 'file move path'), directory, policy);
  }
}

/** Validates the fresh T3 Codex thread and the rollout reported by its native thread event. */
export async function parseCodexAppEvidence(text: string, expected: CodexAppEvidenceOptions): Promise<CodexAppEvidence> {
  if (!Number.isFinite(expected.started) || expected.started <= 0 || !expected.prompt) throw new Error('Invalid Codex evidence request');
  const events = parse(text);
  const started = one(events.filter(event => event.method === 'thread/started'), 'native thread start');
  const thread = object(object(started.params).thread), sessionId = string(thread.id, 'thread id');
  if (expected.model !== undefined) identity(thread.model, expected.model, 'native model');
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(sessionId)) throw new Error('Invalid Codex native thread UUID');
  identity(thread.sessionId, sessionId, 'native session');
  if (thread.originator !== 'T3 Code' || thread.forkedFromId !== null || thread.parentThreadId !== null || !Array.isArray(thread.turns) || thread.turns.length) {
    throw new Error('Codex evidence requires a fresh T3 Code thread');
  }
  if (typeof thread.createdAt !== 'number' || !Number.isFinite(thread.createdAt) || thread.createdAt < Math.floor(expected.started / 1000)) throw new Error('Codex thread predates requested session');
  const starts = events.filter(event => event.method === 'turn/started'), ends = events.filter(event => event.method === 'turn/completed');
  if (starts.length !== (expected.completion ? 2 : 1) || ends.length !== starts.length) throw new Error('Unexpected Codex native turn count');
  const turns = starts.map((event, index) => {
    const turn = object(object(event.params).turn), terminal = object(object(ends[index]!.params).turn);
    const id = string(turn.id, 'turn id');
    identity(terminal.id, id, 'terminal turn');
    if (turn.status !== 'inProgress' || turn.error !== null || terminal.status !== 'completed' || terminal.error !== null) throw new Error('Codex native turn did not complete successfully');
    return { id, start: events.indexOf(event), end: events.indexOf(ends[index]!) };
  });
  if (new Set(turns.map(turn => turn.id)).size !== turns.length
    || turns.some((turn, i) => (turns[i - 1]?.end ?? events.indexOf(started)) >= turn.start || turn.start >= turn.end)) throw new Error('Codex native lifecycle is out of order');
  const firstTurn = turns[0]!, turnId = firstTurn.id;
  const checkTurn = (value: unknown, active: string | undefined, label: string) => {
    if (active !== undefined) identity(value, active, label);
    else if (!turns.some(turn => turn.id === value)) throw new Error(`Codex ${label} identity mismatch`);
  };
  const inventory = events.filter(event => event.method === 'mcpServer/startupStatus/updated');
  const mcpStarting = new Set<string>(), mcpReady = new Set<string>();
  for (const event of inventory) {
    const params = object(event.params), name = params.name;
    identity(params.threadId, sessionId, 'MCP inventory thread');
    const index = events.indexOf(event);
    if (event.truncated === true || params.truncated === true || !isCodexT3McpServer(name)
      || params.error !== null || params.failureReason !== null || params.status !== 'starting' && params.status !== 'ready'
      || index <= events.indexOf(started) || index >= turns.at(-1)!.end) throw new Error('Codex MCP inventory must contain only healthy T3 servers');
    if (index >= firstTurn.end && !mcpReady.has(name)) throw new Error('Missing Codex MCP startup inventory');
    if (params.status === 'starting') mcpStarting.add(name);
    else {
      if (!mcpStarting.has(name)) throw new Error('Codex MCP inventory is out of order');
      mcpReady.add(name);
    }
  }
  const directConfigured = hasBoundT3DirectMcp(events.slice(0, firstTurn.start), sessionId);
  if (!mcpReady.has('t3-code') || mcpStarting.size !== mcpReady.size || directConfigured && !mcpReady.has('t3-code-direct')) {
    throw new Error('Missing Codex MCP startup inventory');
  }
  if (mcpReady.has('t3-code-direct') && !directConfigured) {
    throw new Error('Codex T3 MCP startup request does not bind the direct registration to this thread');
  }
  const items: ObjectValue[] = [], secondItems: ObjectValue[] = [], itemIds = new Set<string>();
  const pending = new Map<string, { item: ObjectValue; index: number }>(), timing = new Map<ObjectValue, ItemTiming>();
  for (const [index, event] of events.entries()) {
    const active = turns.find(turn => index >= turn.start && index <= turn.end);
    const activeId = expected.completion ? active?.id : turnId;
    if (expected.completion && active?.end === index && pending.size) throw new Error('Pending Codex items at native turn completion');
    if (event.params !== undefined) {
      const params = object(event.params);
      if (params.threadId !== undefined) identity(params.threadId, sessionId, 'native thread');
      if (params.turnId !== undefined) checkTurn(params.turnId, activeId, 'native turn');
      if (params.turn !== undefined) {
        const value = object(params.turn); checkTurn(value.id, activeId, 'native turn');
        if (value.rootTurnId !== undefined) identity(value.rootTurnId, string(value.id, 'native turn id'), 'native root turn');
      }
      if (typeof event.method === 'string' && /^(item|turn)\//.test(event.method)) {
        identity(params.threadId, sessionId, 'native event thread');
        if (event.method.startsWith('item/')) checkTurn(params.turnId, activeId, 'native event turn');
      }
      if (event.method === 'item/fileChange/patchUpdated') {
        if (event.truncated === true || params.truncated === true || !active || index <= active.start || index >= active.end) throw new Error('Incomplete Codex native file change evidence');
        await checkFileChanges(params.changes, thread.cwd, expected.writePolicy);
      }
      if (event.method === 'item/started' || event.method === 'item/completed') {
        if (!active || index <= active.start || index >= active.end) throw new Error('Codex item outside native turn');
        if (event.truncated === true || params.truncated === true) {
          if (event.method === 'item/started') throw new Error('Truncated Codex native item start');
          const id = params.item === undefined ? undefined : object(params.item).id;
          const candidates = id === undefined ? [...pending.values()] : typeof id === 'string' && pending.has(id) ? [pending.get(id)!] : [];
          if (candidates.length !== 1) throw new Error('Ambiguous truncated Codex item completion');
          const { item: candidate } = candidates[0]!;
          if (candidate.type !== 'mcpToolCall' || candidate.tool !== 'orchestrator_capabilities') throw new Error('Truncated Codex item may hide delegation evidence');
          const candidateId = string(candidate.id, 'truncated item id');
          pending.delete(candidateId); itemIds.add(candidateId); continue;
        }
        const item = object(params.item), id = string(item.id, 'item id');
        if (item.type === 'commandExecution' && forbiddenCommand(string(item.command, 'native command'))) throw new Error('Forbidden command in Codex candidate session');
        if (item.type === 'mcpToolCall' && (!isCodexT3McpServer(item.server) || !mcpReady.has(item.server) || !allowedMcpTools.has(string(item.tool, 'MCP tool name')))) throw new Error('Forbidden MCP tool in Codex candidate session');
        if (active !== firstTurn && item.type === 'mcpToolCall' && item.tool !== 'task_status') throw new Error('Forbidden MCP tool in Codex completion delivery');
        if (item.type === 'fileChange') await checkFileChanges(item.changes, thread.cwd, expected.writePolicy);
        if (itemIds.has(id)) throw new Error('Duplicate Codex completed item');
        if (event.method === 'item/started') {
          if (pending.has(id)) throw new Error('Duplicate Codex item start');
          pending.set(id, { item, index }); continue;
        }
        const start = pending.get(id), prior = start?.item;
        if (prior && (prior.type !== item.type || prior.type === 'mcpToolCall' && (prior.server !== item.server || prior.tool !== item.tool || !isDeepStrictEqual(prior.arguments, item.arguments)))) throw new Error('Codex native tool changed between start and completion');
        pending.delete(id);
        timing.set(item, { start: start?.index ?? index, end: index });
        itemIds.add(id); items.push(item);
        if (active !== firstTurn) secondItems.push(item);
      }
    }
    if (event.result !== undefined) {
      const result = object(event.result);
      if (result.thread !== undefined) identity(object(result.thread).id, sessionId, 'response thread');
      if (result.turn !== undefined) checkTurn(object(result.turn).id, activeId, 'response turn');
    }
  }
  if ([...pending.values()].some(({ item }) => item.type === 'mcpToolCall' && item.tool === 'delegate_task')) throw new Error('Missing Codex delegate_task completion');
  const nativePrompts = expected.completion
    ? completionPrompts(items.slice(0, items.length - secondItems.length), secondItems, expected, expected.completion, timing)
    : [userPrompts(items, expected)];
  const codexHome = await realpath(expected.codexHome);
  const homeReplies = events.filter(event => event.result !== undefined && object(event.result).codexHome !== undefined);
  if (homeReplies.length) {
    const homeReply = object(one(homeReplies, 'native Codex home response').result);
    if (await realpath(string(homeReply.codexHome, 'home')) !== codexHome) throw new Error('Codex native home differs from isolated home');
  }
  const { rolloutPath, rollout } = await readRollout(string(thread.path, 'rollout path'), codexHome, sessionId, events.slice(turns.at(-1)!.end + 1));
  const rows = parse(rollout);
  const meta = object(one(rows.filter(row => row.type === 'session_meta'), 'rollout session metadata').payload);
  identity(meta.id, sessionId, 'rollout session'); identity(meta.session_id, sessionId, 'rollout session');
  if (meta.originator !== 'T3 Code' || typeof meta.timestamp !== 'string' || !Number.isFinite(Date.parse(meta.timestamp)) || Date.parse(meta.timestamp) < Math.floor(expected.started / 1000) * 1000) {
    throw new Error('Codex rollout is not from the fresh T3 Code session');
  }
  const taskRows = (type: string) => rows.filter(row => row.type === 'event_msg' && object(row.payload).type === type);
  const taskStarts = taskRows('task_started'), taskEnds = taskRows('task_complete');
  if (taskStarts.length !== turns.length || taskEnds.length !== turns.length) throw new Error('Unexpected Codex rollout task count');
  const rolloutTurns = turns.map(({ id }, index) => {
    const start = taskStarts[index]!, end = taskEnds[index]!;
    for (const task of [start, end]) identity(object(task.payload).turn_id, id, 'rollout task turn');
    return { id, start: rows.indexOf(start), end: rows.indexOf(end) };
  });
  if (rolloutTurns.some((turn, i) => (rolloutTurns[i - 1]?.end ?? -1) >= turn.start || turn.start >= turn.end)) throw new Error('Codex rollout lifecycle is out of order');
  const pluginRoot = await inside(expected.pluginRoot, codexHome), workspace = await realpath(expected.workspace);
  const prompts = new Map<string, string[]>(turns.map(({ id }) => [id, []]));
  const skills: CodexAppEvidence['skills'] = [];
  for (const [index, row] of rows.entries()) {
    const active = rolloutTurns.find(turn => index >= turn.start && index <= turn.end);
    const activeId = expected.completion ? active?.id : turnId;
    const payload = object(row.payload);
    if (expected.model !== undefined && row.type === 'turn_context' && payload.model !== undefined) identity(payload.model, expected.model, 'rollout model');
    for (const [key, value] of Object.entries(payload)) {
      if (key === 'turn_id' || key === 'root_turn_id') checkTurn(value, activeId, 'rollout turn');
      if (key === 'thread_id') identity(value, sessionId, 'rollout thread');
    }
    const metadata = payload.internal_chat_message_metadata_passthrough === undefined ? undefined : object(payload.internal_chat_message_metadata_passthrough);
    if (metadata?.turn_id !== undefined) checkTurn(metadata.turn_id, activeId, 'rollout message turn');
    if (row.type !== 'response_item' || payload.type !== 'message' || payload.role !== 'user' || !Array.isArray(payload.content)) continue;
    const kinds = metadata?.content_item_kinds;
    if (!Array.isArray(kinds)) continue;
    if (kinds.length !== payload.content.length) throw new Error('Codex rollout content metadata mismatch');
    for (const [index, part] of payload.content.entries()) {
      const kind = kinds[index];
      if (kind !== 'user.text' && kind !== 'skills.selected_skill_instructions') continue;
      if (activeId === undefined) throw new Error('Codex rollout evidence outside a native turn');
      identity(metadata?.turn_id, activeId, 'rollout evidence turn');
      const content = object(part), body = string(content.text, 'rollout message text');
      if (kind === 'user.text') { prompts.get(activeId)!.push(body); continue; }
      const match = /^<skill>\n<name>([^<>\n]+)<\/name>\n<path>([^<>\n]+)<\/path>\n([\s\S]*)\n<\/skill>$/.exec(body);
      if (!match) throw new Error('Invalid Codex native skill injection');
      const [, name, path, injected] = match;
      let source: string;
      const pluginSkill = /^pstack:([a-z][a-z0-9-]*)$/.exec(name!);
      if (pluginSkill) source = await inside(join(pluginRoot, 'skills', pluginSkill[1]!, 'SKILL.md'), pluginRoot);
      else if (name === 'verify-open-pstack') source = await inside(join(workspace, '.claude/skills/verify-open-pstack/SKILL.md'), workspace);
      else throw new Error(`Unexpected Codex skill outside candidate: ${name}`);
      if (!isAbsolute(path!) || await realpath(path!) !== source) throw new Error('Codex skill path differs from installed candidate');
      const contents = await readFile(source, 'utf8');
      if (injected!.trimEnd() !== contents.trimEnd()) throw new Error('Codex skill body differs from installed candidate');
      skills.push({ name: name!, path: source, sha256: createHash('sha256').update(contents).digest('hex') });
    }
  }
  if (rolloutTurns.some(({ id }, index) => !isDeepStrictEqual(prompts.get(id), nativePrompts[index]))) {
    throw new Error('Codex rollout request differs from native request');
  }
  const toolCalls: CodexAppTool[] = [];
  for (const item of items) {
    if (item.type !== 'mcpToolCall' || !isCodexT3McpServer(item.server)) continue;
    toolCalls.push({ tool: string(item.tool, 'MCP tool name'), arguments: object(item.arguments), result: nativeToolResult(item) ?? {} });
  }
  const commands = items.filter(item => item.type === 'commandExecution' && typeof item.command === 'string');
  const context = rows.map(row => object(row.payload)).filter(payload => payload.type === 'message' && payload.role === 'developer' && Array.isArray(payload.content))
    .flatMap(payload => (payload.content as unknown[]).map(part => String(object(part).text ?? '')));
  return { session: { harness: 'codex', exitCode: 0, started: expected.started,
    skills: skills.map(skill => skill.name.startsWith('pstack:') ? skill.name : skill.path),
    commands: commands.filter(item => item.status === 'completed' && item.exitCode === 0).map(item => string(item.command, 'completed command')),
    tools: commands.map(item => ({ name: 'command', id: string(item.id, 'command id'), input: { command: item.command as string },
      result: typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : undefined, parent: null, failed: item.exitCode !== 0 })),
    context },
    sessionId, turnId, rolloutPath, rollout, raw: text, skills, items, toolCalls };
}
