// Tests for route-hook.mjs. Jev is a local stub on 127.0.0.1. The helper below refuses to run a
// test without AGENT_BOARD_JEV_URL, so no test can reach the real service.
import test from 'node:test';
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK = join(dirname(fileURLToPath(import.meta.url)), 'route-hook.mjs');
const tmp = () => mkdtempSync(join(tmpdir(), 'route-hook-'));
const answer = (choice, confidence) => ({ status: 200, body: JSON.stringify({ answers: { tier: { type: 'choice', choice, probabilities: {}, confidence } } }) });

// reply(req) returns {status, body}, or undefined to never answer.
async function stub(reply = () => answer('sonnet', 0.9)) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ method: req.method, auth: req.headers.authorization, type: req.headers['content-type'], body: JSON.parse(raw) });
      const r = reply(seen.at(-1));
      if (r) res.writeHead(r.status).end(r.body);
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { seen, url: `http://127.0.0.1:${server.address().port}/api/v1/systemone`, close: () => (server.closeAllConnections(), server.close()) };
}

const spawnIn = (o = {}) => ({
  tool_name: 'Agent',
  tool_input: { description: 'd', prompt: 'find the hooks', subagent_type: 'general-purpose', ...o.input },
  tool_use_id: 'toolu_1',
  session_id: 's1',
  ...o.top,
});

// Runs the hook as a child process. stdin is a string or an object.
async function run(stdin, { url, key, dir = tmp(), cwd = tmp() } = {}) {
  assert.ok(url, 'every test must pass the stub url');
  const env = { ...process.env, AGENT_BOARD_JEV_URL: url, AGENT_BOARD_DIR: dir };
  delete env.OPENROUTER_API_KEY;
  if (key) env.OPENROUTER_API_KEY = key;
  const child = spawn(process.execPath, [HOOK], { env, cwd: tmp() });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => (stdout += c));
  child.stderr.on('data', (c) => (stderr += c));
  child.stdin.end(typeof stdin === 'string' ? stdin : JSON.stringify({ cwd, ...stdin }));
  const started = Date.now();
  const code = await new Promise((ok) => child.on('close', ok));
  const out = stdout === '' ? undefined : JSON.parse(stdout);
  return { code, stdout, stderr, out, ms: Date.now() - started, dir, records: records(dir) };
}

// Every record of every session, in file order.
function records(dir) {
  const d = join(dir, 'routes');
  return existsSync(d) ? readdirSync(d).sort().flatMap((f) => readFileSync(join(d, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l))) : [];
}

async function withStub(reply, fn) {
  const s = await stub(reply);
  try {
    return await fn(s);
  } finally {
    s.close();
  }
}

test('1. no model: Jev sonnet 0.9 sets the model and the record says why', () =>
  withStub(undefined, async (s) => {
    const input = spawnIn({ input: { run_in_background: true } });
    const r = await run(input, { url: s.url, key: 'k' });
    assert.strictEqual(r.code, 0);
    assert.deepStrictEqual(r.out, {
      hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { ...input.tool_input, model: 'sonnet' } },
    });
    assert.strictEqual(s.seen.length, 1);
    const q = s.seen[0];
    assert.strictEqual(q.method, 'POST');
    assert.strictEqual(q.auth, 'Bearer k');
    assert.strictEqual(q.type, 'application/json');
    assert.strictEqual(q.body.model, 'typesafe/jev-1.13');
    assert.deepStrictEqual(q.body.state, { agent_type: 'general-purpose', description: 'd', task: 'find the hooks' });
    assert.deepStrictEqual(Object.keys(q.body.questions.tier.criteria), ['haiku', 'sonnet', 'opus']);
    assert.strictEqual(q.body.questions.tier.type, 'choice');
    const [rec] = r.records;
    assert.deepStrictEqual(Object.keys(rec), ['v', 'at', 'sessionId', 'toolUseId', 'subagentType', 'model', 'star', 'reason']);
    assert.ok(Math.abs(rec.at - Date.now()) < 10000);
    assert.deepStrictEqual({ ...rec, at: 0 }, {
      v: 1, at: 0, sessionId: 's1', toolUseId: 'toolu_1', subagentType: 'general-purpose', model: 'sonnet', star: true, reason: 'jev sonnet at 0.90',
    });
  }));

test('2. named model opus: Jev is not asked, stdout empty, star false', () =>
  withStub(undefined, async (s) => {
    const r = await run(spawnIn({ input: { model: 'opus' } }), { url: s.url, key: 'k' });
    assert.strictEqual(r.code, 0);
    assert.strictEqual(s.seen.length, 0);
    assert.strictEqual(r.stdout, '');
    assert.strictEqual(r.records.length, 1);
    assert.strictEqual(r.records[0].model, 'opus');
    assert.strictEqual(r.records[0].star, false);
    assert.strictEqual(r.records[0].reason, null);
  }));

test('3. low confidence: general-purpose gets the lower of opus and the parent, Explore gets haiku', () =>
  withStub(() => answer('opus', 0.3), async (s) => {
    const g = await run(spawnIn(), { url: s.url, key: 'k' });
    assert.strictEqual(g.out.hookSpecificOutput.updatedInput.model, 'opus');
    assert.strictEqual(g.records[0].reason, 'opus, jev: opus at 0.30, low');
    assert.strictEqual(g.records[0].model, 'opus');
    assert.strictEqual(g.records[0].star, true);
    const e = await run(spawnIn({ input: { subagent_type: 'Explore' } }), { url: s.url, key: 'k' });
    assert.strictEqual(e.out.hookSpecificOutput.updatedInput.model, 'haiku');
    assert.strictEqual(e.records[0].reason, 'haiku, jev: opus at 0.30, low');
    assert.strictEqual(e.records[0].star, true);
  }));

test('4. HTTP 500: Explore gets haiku, general-purpose gets opus', () =>
  withStub(() => ({ status: 500, body: '' }), async (s) => {
    const e = await run(spawnIn({ input: { subagent_type: 'Explore' } }), { url: s.url, key: 'k' });
    assert.strictEqual(e.out.hookSpecificOutput.updatedInput.model, 'haiku');
    assert.strictEqual(e.records[0].reason, 'haiku, jev: http 500');
    const g = await run(spawnIn(), { url: s.url, key: 'k' });
    assert.strictEqual(g.out.hookSpecificOutput.updatedInput.model, 'opus');
    assert.strictEqual(g.records[0].reason, 'opus, jev: http 500');
  }));

test('5. status 200 with body "nope": bad answer', () =>
  withStub(() => ({ status: 200, body: 'nope' }), async (s) => {
    const r = await run(spawnIn(), { url: s.url, key: 'k' });
    assert.strictEqual(r.records[0].reason, 'opus, jev: bad answer');
  }));

test('5b. a choice outside the three tiers is a bad answer', () =>
  withStub(() => answer('toString', 0.9), async (s) => {
    const r = await run(spawnIn(), { url: s.url, key: 'k' });
    assert.strictEqual(r.records[0].reason, 'opus, jev: bad answer');
  }));

test('6. no key anywhere: Jev is not asked, reason ends "jev: no key"', () =>
  withStub(undefined, async (s) => {
    const r = await run(spawnIn({ input: { subagent_type: 'Explore' } }), { url: s.url });
    assert.strictEqual(s.seen.length, 0);
    assert.strictEqual(r.out.hookSpecificOutput.updatedInput.model, 'haiku');
    assert.strictEqual(r.records[0].reason, 'haiku, jev: no key');
  }));

test('7. key from .env in the stdin cwd, quoted and unquoted; the environment wins', () =>
  withStub(undefined, async (s) => {
    const cwd = tmp();
    writeFileSync(join(cwd, '.env'), 'FOO=1\nOPENROUTER_API_KEY="abc"\n');
    await run(spawnIn(), { url: s.url, cwd });
    writeFileSync(join(cwd, '.env'), "OPENROUTER_API_KEY='sq'\n");
    await run(spawnIn(), { url: s.url, cwd });
    writeFileSync(join(cwd, '.env'), 'OPENROUTER_API_KEY=xyz\nOPENROUTER_API_KEY=second\n');
    await run(spawnIn(), { url: s.url, cwd });
    await run(spawnIn(), { url: s.url, cwd, key: 'k' });
    assert.deepStrictEqual(s.seen.map((q) => q.auth), ['Bearer abc', 'Bearer sq', 'Bearer xyz', 'Bearer k']);
  }));

test('8. a Jev that never answers: the hook ends in under 4 s with "jev: timeout"', () =>
  withStub(() => undefined, async (s) => {
    const r = await run(spawnIn({ input: { subagent_type: 'Explore' } }), { url: s.url, key: 'k' });
    assert.strictEqual(r.code, 0);
    assert.ok(r.ms < 4000, `took ${r.ms} ms`);
    assert.ok(r.ms >= 2900, `took ${r.ms} ms`);
    assert.strictEqual(r.records[0].reason, 'haiku, jev: timeout');
    assert.strictEqual(r.out.hookSpecificOutput.updatedInput.model, 'haiku');
  }));

test('9. a 10000 character prompt reaches Jev as 4000 characters', () =>
  withStub(undefined, async (s) => {
    await run(spawnIn({ input: { prompt: 'x'.repeat(10000) } }), { url: s.url, key: 'k' });
    assert.strictEqual(s.seen[0].body.state.task.length, 4000);
  }));

test('10. bad JSON, or another tool: empty stdout, exit 0, no record file', () =>
  withStub(undefined, async (s) => {
    for (const stdin of ['not json', '', 'null', { ...spawnIn(), tool_name: 'Bash' }]) {
      const dir = tmp();
      const r = await run(stdin, { url: s.url, key: 'k', dir });
      assert.strictEqual(r.code, 0);
      assert.strictEqual(r.stdout, '');
      assert.deepStrictEqual(readdirSync(dir), []);
    }
    assert.strictEqual(s.seen.length, 0);
  }));

test('11. an unwritable AGENT_BOARD_DIR does not block the spawn', () =>
  withStub(undefined, async (s) => {
    const blocker = join(tmp(), 'file');
    writeFileSync(blocker, '');
    const r = await run(spawnIn(), { url: s.url, key: 'k', dir: join(blocker, 'sub') });
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.out.hookSpecificOutput.updatedInput.model, 'sonnet');
  }));

test('12. two spawns of one session share a file, two sessions make two files', () =>
  withStub(undefined, async (s) => {
    const dir = tmp();
    mkdirSync(dir, { recursive: true });
    await run(spawnIn({ top: { tool_use_id: 'toolu_a' } }), { url: s.url, key: 'k', dir });
    await run(spawnIn({ top: { tool_use_id: 'toolu_b' } }), { url: s.url, key: 'k', dir });
    await run(spawnIn({ top: { session_id: 's2', tool_use_id: 'toolu_c' } }), { url: s.url, key: 'k', dir });
    assert.deepStrictEqual(readdirSync(join(dir, 'routes')).sort(), ['s1.jsonl', 's2.jsonl']);
    const lines = (f) => readFileSync(join(dir, 'routes', f), 'utf8').trim().split('\n').map((l) => JSON.parse(l).toolUseId);
    assert.deepStrictEqual(lines('s1.jsonl'), ['toolu_a', 'toolu_b']);
    assert.deepStrictEqual(lines('s2.jsonl'), ['toolu_c']);
  }));

test('a session id with a path separator stays inside routes/', () =>
  withStub(undefined, async (s) => {
    const dir = tmp();
    await run(spawnIn({ top: { session_id: '../../evil' } }), { url: s.url, key: 'k', dir });
    assert.deepStrictEqual(readdirSync(join(dir, 'routes')), ['.._.._evil.jsonl']);
  }));

// A transcript with assistant lines of the given model ids, in order. Returns the path.
const transcript = (...ids) => {
  const f = join(tmp(), 't.jsonl');
  writeFileSync(f, ids.map((m) => JSON.stringify(m === null ? { type: 'user', message: { role: 'user' } } : { type: 'assistant', message: { model: m, role: 'assistant' } })).join('\n') + '\n');
  return f;
};
const backup = (id, opts = {}) =>
  withStub(() => ({ status: 500, body: '' }), async (s) => {
    const top = id === undefined ? {} : { transcript_path: transcript(id) };
    return run(spawnIn({ top, ...opts }), { url: s.url, key: 'k' });
  });

test('13. confidence 0.40 is accepted, 0.39 goes to the backup', async () => {
  await withStub(() => answer('haiku', 0.4), async (s) => {
    const r = await run(spawnIn(), { url: s.url, key: 'k' });
    assert.strictEqual(r.records[0].reason, 'jev haiku at 0.40');
    assert.strictEqual(r.out.hookSpecificOutput.updatedInput.model, 'haiku');
  });
  await withStub(() => answer('haiku', 0.39), async (s) => {
    const r = await run(spawnIn(), { url: s.url, key: 'k' });
    assert.strictEqual(r.records[0].reason, 'opus, jev: haiku at 0.39, low');
    assert.strictEqual(r.out.hookSpecificOutput.updatedInput.model, 'opus');
  });
});

for (const [parent, want] of [['claude-fable-5-2', 'opus'], ['claude-sonnet-5-5', 'sonnet'], ['claude-haiku-5-5', 'haiku'], ['claude-opus-5-5', 'opus'], ['claude-mythos-1', 'opus'], ['gpt-x', 'opus']]) {
  test(`14. backup with parent ${parent} gives ${want}`, async () => {
    const r = await backup(parent);
    assert.strictEqual(r.out.hookSpecificOutput.updatedInput.model, want);
    assert.strictEqual(r.records[0].model, want);
    assert.strictEqual(r.records[0].star, true);
    assert.strictEqual(r.records[0].reason, `${want}, jev: http 500`);
  });
}

test('15. backup with no transcript, a missing file or an empty file gives opus', async () => {
  for (const top of [{}, { transcript_path: join(tmp(), 'none.jsonl') }, { transcript_path: tmp() }]) {
    const r = await withStub(() => ({ status: 500, body: '' }), (s) => run(spawnIn({ top }), { url: s.url, key: 'k' }));
    assert.strictEqual(r.code, 0);
    assert.strictEqual(r.out.hookSpecificOutput.updatedInput.model, 'opus');
  }
  const r = await backup(null);
  assert.strictEqual(r.out.hookSpecificOutput.updatedInput.model, 'opus');
});

test('16. the parent is the LAST assistant line with a model, read from the tail of a big file', async () => {
  const f = join(tmp(), 'big.jsonl');
  const filler = JSON.stringify({ type: 'user', text: 'x'.repeat(1000) }) + '\n';
  writeFileSync(f, JSON.stringify({ type: 'assistant', message: { model: 'claude-haiku-5-5' } }) + '\n' + filler.repeat(300) +
    JSON.stringify({ type: 'assistant', message: { model: 'claude-sonnet-5-5' } }) + '\n' + filler.repeat(3));
  const r = await withStub(() => ({ status: 500, body: '' }), (s) => run(spawnIn({ top: { transcript_path: f } }), { url: s.url, key: 'k' }));
  assert.strictEqual(r.out.hookSpecificOutput.updatedInput.model, 'sonnet');
});

test('17. Explore backup is haiku whatever the parent', async () => {
  const r = await backup('claude-fable-5-2', { input: { subagent_type: 'Explore' } });
  assert.strictEqual(r.out.hookSpecificOutput.updatedInput.model, 'haiku');
  assert.strictEqual(r.records[0].reason, 'haiku, jev: http 500');
});

test('18. a spawn that names fable gets opus, Jev is not asked', () =>
  withStub(undefined, async (s) => {
    const r = await run(spawnIn({ input: { model: 'fable' } }), { url: s.url, key: 'k' });
    assert.strictEqual(s.seen.length, 0);
    assert.strictEqual(r.out.hookSpecificOutput.updatedInput.model, 'opus');
    assert.strictEqual(r.records[0].model, 'opus');
    assert.strictEqual(r.records[0].star, true);
    assert.strictEqual(r.records[0].reason, 'opus, named fable');
  }));

test('19. a spawn that names sonnet is untouched', () =>
  withStub(undefined, async (s) => {
    const r = await run(spawnIn({ input: { model: 'sonnet' } }), { url: s.url, key: 'k' });
    assert.strictEqual(r.stdout, '');
    assert.deepStrictEqual([r.records[0].model, r.records[0].star, r.records[0].reason], ['sonnet', false, null]);
  }));
