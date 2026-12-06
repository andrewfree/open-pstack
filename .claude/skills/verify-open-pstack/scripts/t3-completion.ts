type EvidenceObject = Record<string, unknown>;
export interface T3Lane { providerInstanceId: string; model: string }
export interface T3Completion { taskId: string; title: string; summary: string; target: T3Lane }
export interface T3NativeCall { id: string; arguments: EvidenceObject; result: EvidenceObject }

export function evidenceObject(value: unknown): EvidenceObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? { ...value } : undefined;
}

export function bindsDelegatedCompletion(expected: T3Completion, dispatched: T3NativeCall, terminal: T3NativeCall,
  prompt: string | undefined, harness: 'claude' | 'codex'): boolean {
  const { taskId, title, summary, target } = expected;
  const launch = dispatched.result, result = terminal.result;
  const lane = evidenceObject(dispatched.arguments.target);
  const sameLane = (entry: EvidenceObject | undefined) => entry?.providerInstanceId === target.providerInstanceId && entry.model === target.model;
  if (dispatched.arguments.mode !== 'async' || dispatched.arguments.title !== title || !sameLane(lane)
    || !sameLane(launch) || !sameLane(result) || result.executedModel != null && result.executedModel !== target.model
    || launch.taskId !== taskId || terminal.arguments.taskId !== taskId || result.taskId !== taskId
    || typeof launch.childRunId !== 'string' || !launch.childRunId || result.childRunId !== launch.childRunId
    || typeof launch.childThreadId !== 'string' || !launch.childThreadId || result.childThreadId !== launch.childThreadId
    || result.latestTerminalRunId !== launch.childRunId || result.status !== 'completed' || result.latestTerminalStatus !== 'completed'
    || result.workState !== 'result_available' || result.hasPendingChildRuns !== false || result.hasPendingQuestion !== false
    || result.pendingApproval !== null || result.waitTimedOut === true || result.summary !== summary) return false;
  const notification = `Delegated task ${taskId} (${title})`, suffix = ` [completed]:\n${summary}`;
  return prompt === `${notification} in child thread ${launch.childThreadId}${suffix}`
    || harness === 'codex' && prompt === notification + suffix;
}
