export function matchesT3Prompt(text: string, task: string, parentThreadId: string): boolean {
  const wrapped = `Act as the test sub-agent for this task.\n\n${task}`;
  if (text === task || text === wrapped) return true;
  const stamp = `[T3 Code: the agent in T3 thread "${parentThreadId}" sent this message, not the user.]\n\n`;
  return parentThreadId.length > 0 && (text === stamp + task || text === stamp + wrapped);
}
