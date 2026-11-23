import test from 'node:test';
import assert from 'node:assert/strict';
import { startTestAgent } from './helpers.js';
import { spentOf } from '../src/routes/manage.js';

/** Manage → Chat: tokens each conversation has spent (D460). */

test('spent is every reply\'s spend over the whole archive; a local model\'s is how far it moved; none is null', () => {
  assert.deepEqual(spentOf({
    messages: [
      { role: 'user', content: 'q' },
      { role: 'assistant', content: 'a', spend: { in: 1_000, out: 200, moved: 0, rounds: 2 } },
      { role: 'assistant', content: 'b', spend: { in: 3_000, out: 50, rounds: 1 } },
      { role: 'assistant', content: 'c', spend: { moved: 700 } },
      { role: 'assistant', content: 'd', spend: { in: 0, out: 0 } },
      { role: 'assistant', content: 'e', spend: 'junk' },
    ],
  }), { in: 4_000, out: 250, total: 4_950, replies: 3 });
  assert.equal(spentOf({ messages: [{ role: 'assistant', content: 'x' }] }), null);
  assert.equal(spentOf(null), null);
});

test('/manage carries it on each conversation, compacted lines included', async (t) => {
  const agent = await startTestAgent();
  t.after(() => agent.close());
  const s = agent.ctx.sessions.create({ title: 'Spender' });
  agent.ctx.sessions.update(s.id, {
    messages: [
      { id: 'm-1', role: 'user', content: 'q' },
      { id: 'm-2', role: 'assistant', content: 'a', spend: { in: 500, out: 20, rounds: 1 } },
      { id: 'm-3', role: 'user', content: 'q2' },
      { id: 'm-4', role: 'assistant', content: 'b', spend: { in: 900, out: 40, rounds: 3 } },
    ],
    compactions: [{ id: 'k-1', at: 1, covers: ['m-1', 'm-2'], previous: null, summary: 's', provider: 'x' }],
  });
  const res = await agent.fetch('/manage', { headers: { authorization: `Bearer ${agent.token}` } });
  const row = (await res.json()).sessions.find((x) => x.id === s.id);
  assert.deepEqual(row.spent, { in: 1_400, out: 60, total: 1_460, replies: 2 });
});
