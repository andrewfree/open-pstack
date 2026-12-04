import { expect, test } from 'bun:test';
import { codexSetupAgents } from './setup-agent-trace.ts';

const event = (payload: Record<string, unknown>) => JSON.stringify({ type: 'response_item', payload });
const use = (id: string, name: string, args: object) => event({ type: 'function_call', name, call_id: id, arguments: JSON.stringify(args) });
const result = (id: string, output: object) => event({ type: 'function_call_output', call_id: id, output: JSON.stringify(output) });

test('native Codex wait binds completion to the concrete spawn handle', () => {
  const before = [
    use('launch', 'collab.spawn_agent', { model: 'gpt-6-luna', reasoning_effort: 'high', message: 'probe' }),
    result('launch', { agent_id: 'reader' }),
    event({ type: 'message', role: 'user', content: [{ text: 'reader completed the probe' }] }),
    use('wait', 'collab.wait_agent', { ids: ['reader'] }),
    result('wait', { status: { other: { completed: 'probe' } }, timed_out: true }),
  ];
  expect(codexSetupAgents(before.join('\n'))).toEqual([{ model: 'gpt-6-luna', effort: 'high', prompt: 'probe', started: 0 }]);
  const finished = [...before, use('again', 'collab.wait_agent', { ids: ['reader'] }),
    result('again', { status: { reader: { completed: 'probe' } }, timed_out: false })];
  expect(codexSetupAgents(finished.join('\n'))[0]?.completed).toEqual({ at: 6, output: 'probe' });
});
