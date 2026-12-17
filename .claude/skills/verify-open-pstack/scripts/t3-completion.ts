type EvidenceObject = Record<string, unknown>;
export interface T3Lane { providerInstanceId: string; model: string }
export type T3CompletionTarget = T3Lane | { providerInstanceId: string; modelSelector: string };
export interface T3Completion<Target = T3Lane> { taskId: string; title: string; summary: string; target: Target }
export interface T3NativeCall { id: string; arguments: EvidenceObject; result: EvidenceObject }

export function evidenceObject(value: unknown): EvidenceObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? { ...value } : undefined;
}

export function matchesDelegatedNotification(prompt: string | undefined,
  expected: { taskId: string; title?: string; childThreadId: string; summary: string }, harness: 'claude' | 'codex'): boolean {
  const label = expected.title === undefined ? '' : ` (${expected.title})`;
  const notification = `Delegated task ${expected.taskId}${label}`, suffix = ` [completed]:\n${expected.summary}`;
  return prompt === `${notification} in child thread ${expected.childThreadId}${suffix}`
    || (harness === 'codex' && prompt === notification + suffix);
}

export function validateDelegatedCompletion(expected: T3Completion, dispatched: T3NativeCall, terminal: T3NativeCall,
  prompt: string | undefined, harness: 'claude' | 'codex'): void {
  const { taskId, title, summary, target } = expected;
  const launch = dispatched.result, result = terminal.result;
  const lane = evidenceObject(dispatched.arguments.target);
  const sameLane = (entry: EvidenceObject | undefined) => entry?.providerInstanceId === target.providerInstanceId && entry.model === target.model;
  if (dispatched.arguments.mode !== 'async') throw new Error('Delegated completion dispatch mode must be async');
  if (dispatched.arguments.title !== title) throw new Error('Delegated completion dispatch title mismatch');
  if (!sameLane(lane)) throw new Error('Delegated completion dispatch target route mismatch');
  if (!sameLane(launch)) throw new Error('Delegated completion dispatch result route mismatch');
  if (!sameLane(result)) throw new Error('Delegated completion terminal route mismatch');
  if (result.executedModel !== target.model) throw new Error('Delegated completion executed model must match the selected model');
  if (launch.taskId !== taskId) throw new Error('Delegated completion dispatch result task id mismatch');
  if (terminal.arguments.taskId !== taskId) throw new Error('Delegated completion status request task id mismatch');
  if (result.taskId !== taskId) throw new Error('Delegated completion status result task id mismatch');
  if (typeof launch.childRunId !== 'string' || !launch.childRunId) throw new Error('Delegated completion missing dispatched child run id');
  if (result.childRunId !== launch.childRunId) throw new Error('Delegated completion status result child run id mismatch');
  if (typeof launch.childThreadId !== 'string' || !launch.childThreadId) throw new Error('Delegated completion missing dispatched child thread id');
  if (result.childThreadId !== launch.childThreadId) throw new Error('Delegated completion status result child thread id mismatch');
  if (result.latestTerminalRunId !== launch.childRunId) throw new Error('Delegated completion latest terminal run id mismatch');
  if (result.status !== 'completed') throw new Error('Delegated completion status result must be completed');
  if (result.latestTerminalStatus !== 'completed') throw new Error('Delegated completion latest terminal status must be completed');
  if (result.workState !== 'result_available') throw new Error('Delegated completion work state does not have a result');
  if (result.hasPendingChildRuns !== false) throw new Error('Delegated completion status reports pending child runs');
  if (result.hasPendingQuestion !== false) throw new Error('Delegated completion status reports a pending question');
  if (result.pendingApproval !== null) throw new Error('Delegated completion status reports a pending approval');
  if (result.waitTimedOut !== false) throw new Error('Delegated completion wait did not report success');
  if (result.summary !== summary) throw new Error('Delegated completion status result summary mismatch');

  if (!matchesDelegatedNotification(prompt, { taskId, title, childThreadId: launch.childThreadId, summary }, harness)) {
    throw new Error('Native prompt does not match the delegated completion');
  }
}
