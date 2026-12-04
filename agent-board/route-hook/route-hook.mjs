// Routing hook for the Claude Code Agent tool (port of the agent-board plugin model router).
// A spawn that names no model gets one from Jev (one paid OpenRouter call, 3 s limit).
// Fallback when Jev gives no usable answer: Explore gets haiku, every other spawn gets the LOWER of
// opus and the parent model (rank haiku < sonnet < opus < anything else, so Fable gives opus).
// Fable never runs as a subagent: a spawn that names model "fable" gets opus.
// The parent model comes from transcript_path in the stdin (the last assistant line with message.model,
// read from the last 64 KB). The stdin has no model field. A missing transcript gives opus.
// Each spawn adds one line to <dir>/routes/<session_id>.jsonl, where <dir> is env AGENT_BOARD_DIR
// or ~/.claude/agent-board. The board reads that file. live.json in <dir> belongs to the plugin.
//
// Record line (v 1), one JSON object per line:
//   {"v":1,"at":<epoch ms>,"sessionId":"...","toolUseId":"...","subagentType":"...",
//    "model":"haiku"|"sonnet"|"opus"|<a named model>|null,"star":true|false,"reason":"..."|null}
//   model  = the model this hook set, else the model the call named, else null.
//   star   = this hook set the model.
//   reason = null when the call named a model, except "opus, named fable". Else "jev <tier> at 0.93"
//            or "<set>, jev: <why>"
//            with why one of: no key, timeout, http <status>, bad answer, error <message>,
//            <tier> at <confidence>, low.
//   toolUseId equals the subagent meta.json toolUseId, so it joins a record to its subagent.
//
// Install (settings.json, "hooks" key; the bead "Switch-over" does this, not this file):
//   "PreToolUse":[{"matcher":"Agent","hooks":[{"type":"command","command":"node $HOME/dev/herdr-mods/agent-board/route-hook/route-hook.mjs","timeout":5}]}]
//   The timeout is 5 s because Jev gets 3 s.
//
// Env: OPENROUTER_API_KEY (else a .env in the stdin cwd), AGENT_BOARD_DIR, AGENT_BOARD_JEV_URL (tests).
// Always exits 0. Stdout holds only the updatedInput JSON, or nothing.
//
// Known gaps (do not solve here):
//   - A workflow script agent() call does not go through PreToolUse, so it is not routed.
//   - A hook that runs inside a subagent may carry another session_id. The record uses the one it gets.
//   - CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1 outranks this hook.
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const JEV_URL = process.env.AGENT_BOARD_JEV_URL || 'https://openrouter.ai/api/v1/systemone';
// Pinned, as in the plugin.
const JEV_MODEL = 'typesafe/jev-1.13';
// Under this confidence the fallback rule decides.
const MIN_CONFIDENCE = 0.4;
// Jev reads worse as unrelated state grows: the head of a prompt states the task.
const PROMPT_CHARS = 4000;
const TIMEOUT_MS = 3000;
const TAIL_BYTES = 64 * 1024;
// Lowest first. A model that is not in the list ranks above opus.
const RANK = ['haiku', 'sonnet', 'opus'];

// The tier name of the last assistant line that has a model in the tail of the transcript, else undefined.
function parentTier(path) {
  if (typeof path !== 'string' || path === '') return undefined;
  let fd;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      let m;
      try {
        const o = JSON.parse(lines[i]);
        m = o?.type === 'assistant' ? o.message?.model : undefined;
      } catch {
        continue;
      }
      if (typeof m === 'string' && m !== '' && m !== '<synthetic>') return RANK.find((t) => m.includes(t));
    }
  } catch {
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch {}
  }
  return undefined;
}

// The lower of opus and the parent model. Fable, unknown and missing give opus.
const backupTier = (path) => parentTier(path) ?? 'opus';

// "Model economy" in ~/.claude/CLAUDE.md, one rubric line per tier (copied from the plugin route.ts).
const TIERS = {
  haiku:
    'Read-heavy work where only the conclusion matters: look something up, list or search files, search the web, read logs or docs, run a fixed command and report. No design and no code edits.',
  sonnet:
    'Needs judgment: review or compare code, debug a failure, research with trade-offs, write or edit a contained piece of code, follow a written plan.',
  opus: 'Hard, open-ended reasoning: design an architecture, write a plan or a spec, build a large feature across many files, find a subtle root cause.',
};

function question(ti) {
  return {
    model: JEV_MODEL,
    state: { agent_type: ti.subagent_type, description: ti.description, task: String(ti.prompt ?? '').slice(0, PROMPT_CHARS) },
    questions: {
      tier: {
        type: 'choice',
        instructions: 'Which is the cheapest model tier that can do `task` well?',
        criteria: TIERS,
      },
    },
  };
}

// The tier Jev chose, or undefined for a reply that is not a usable answer.
function pick(body) {
  try {
    const a = JSON.parse(body)?.answers?.tier;
    return Object.keys(TIERS).includes(a?.choice) && typeof a.confidence === 'number' ? { tier: a.choice, confidence: a.confidence } : undefined;
  } catch {
    return undefined;
  }
}

function jevKey(cwd) {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  try {
    return readFileSync(join(cwd || '.', '.env'), 'utf8').match(/^OPENROUTER_API_KEY=["']?([^"'\s]+)/m)?.[1];
  } catch {
    return undefined;
  }
}

// Jev's pick, or the reason the fallback rule decides instead.
async function route(cwd, ti) {
  const key = jevKey(cwd);
  if (!key) return 'no key';
  try {
    const res = await fetch(JEV_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(question(ti)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return `http ${res.status}`;
    const p = pick(await res.text());
    if (!p) return 'bad answer';
    return p.confidence < MIN_CONFIDENCE ? `${p.tier} at ${p.confidence.toFixed(2)}, low` : p;
  } catch (err) {
    return err?.name === 'TimeoutError' ? 'timeout' : `error ${err?.message ?? err}`;
  }
}

async function main() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return;
  }
  if (input?.tool_name !== 'Agent') return;
  const ti = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
  const named = typeof ti.model === 'string' && ti.model !== '' ? ti.model : undefined;

  let set;
  let reason = null;
  if (named === undefined) {
    const jev = await route(input.cwd, ti);
    set = typeof jev === 'object' ? jev.tier : ti.subagent_type === 'Explore' ? 'haiku' : backupTier(input.transcript_path);
    reason = typeof jev === 'object' ? `jev ${jev.tier} at ${jev.confidence.toFixed(2)}` : `${set}, jev: ${jev}`;
  } else if (named.toLowerCase() === 'fable') {
    set = 'opus';
    reason = 'opus, named fable';
  }

  // A failed write must never block the spawn.
  try {
    const dir = join(process.env.AGENT_BOARD_DIR || join(homedir(), '.claude', 'agent-board'), 'routes');
    mkdirSync(dir, { recursive: true });
    const line = {
      v: 1,
      at: Date.now(),
      sessionId: input.session_id ?? null,
      toolUseId: input.tool_use_id ?? null,
      subagentType: ti.subagent_type ?? null,
      model: set ?? named ?? null,
      star: set !== undefined,
      reason,
    };
    // The session id names a file: keep it to one path segment.
    appendFileSync(join(dir, `${String(input.session_id ?? 'unknown').replace(/[^\w.-]/g, '_')}.jsonl`), JSON.stringify(line) + '\n');
  } catch {}

  if (set !== undefined) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { ...ti, model: set } } }));
  }
}

main()
  .catch(() => {})
  .finally(() => process.stdout.write('', () => process.exit(0)));
