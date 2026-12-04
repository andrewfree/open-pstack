export interface SetupAgentCall {
  prompt: string;
  model: string;
  effort: string;
  started: number;
  completed?: { at: number; output: string };
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function json(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string') return {};
  try { return object(JSON.parse(value)); } catch { return {}; }
}

export function codexSetupAgents(rollout: string): SetupAgentCall[] {
  const pending = new Map<string, { args: Record<string, unknown>; tool: string; at: number }>();
  const agents = new Map<string, SetupAgentCall>();
  for (const [at, line] of rollout.split('\n').entries()) {
    const event = json(line), item = object(event.payload);
    if (event.type !== 'response_item' || typeof item.call_id !== 'string') continue;
    if (item.type === 'function_call' && typeof item.name === 'string') {
      const tool = item.name.split('.').at(-1);
      if (tool === 'spawn_agent' || tool === 'wait_agent') pending.set(item.call_id, { args: json(item.arguments), tool, at });
      continue;
    }
    if (item.type !== 'function_call_output') continue;
    const call = pending.get(item.call_id);
    if (!call) continue;
    pending.delete(item.call_id);
    const output = typeof item.output === 'string' ? json(item.output) : object(item.output);
    if (call.tool === 'spawn_agent') {
      const prompt = call.args.message ?? call.args.prompt;
      const { model, reasoning_effort: effort, fork_context: fork } = call.args;
      if (typeof output.agent_id !== 'string' || typeof prompt !== 'string' || typeof model !== 'string' || typeof effort !== 'string' || fork === true) continue;
      if (agents.has(output.agent_id)) throw new Error('setup-guidance-native-trace: duplicate agent identity');
      agents.set(output.agent_id, { prompt, model, effort, started: call.at });
      continue;
    }
    const ids = call.args.ids ?? call.args.targets;
    for (const [id, status] of Object.entries(object(output.status))) {
      if (Array.isArray(ids) && !ids.includes(id)) continue;
      const agent = agents.get(id), answer = object(status).completed;
      if (agent && !agent.completed && call.at > agent.started && typeof answer === 'string') {
        agent.completed = { at, output: answer };
      }
    }
  }
  return [...agents.values()];
}
