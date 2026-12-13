// Offline smoke test: proves the harness plumbing works with NO API key and NO tokens spent.
//   node test/smoke.mjs
// It starts the scripted stand-in model, runs the agent on fresh copies of the demo folder and
// checks what the HARNESS did. It does not test model quality. That is what evals.mjs is for.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const port = 8787 + Math.floor(Math.random() * 500);
const server = spawn(process.execPath, [fileURLToPath(new URL('./fake_model.mjs', import.meta.url))],
  { env: { ...process.env, FAKE_PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise(resolve => server.stdout.once('data', resolve));
const scratch = mkdtempSync(join(tmpdir(), 'harness-test-'));
Object.assign(process.env, { LLM_BASE_URL: `http://127.0.0.1:${port}/v1`, LLM_API_KEY: 'x', LLM_MODEL: 'fake',
  ORGANIZER_DIR: join(scratch, 'demo-folder'), HARNESS_STATE_DIR: join(scratch, 'state'), HARNESS_TRACE_DIR: join(scratch, 'traces'),
  LANGFUSE_PUBLIC_KEY: '', LANGFUSE_SECRET_KEY: '' });
const { makeDemo, DEMO_FILES } = await import('../make_demo.mjs');
const { runAgent } = await import('../loop.mjs');
const { snapshot, ROOT, toolByName } = await import('../tools.mjs');
const { compactIfNeeded } = await import('../memory.mjs');

let failures = 0;
async function check(name, fn) {
  try { makeDemo(ROOT); await fn(); console.log(`ok    ${name}`); }
  catch (error) { failures++; console.log(`FAIL  ${name}\n      ${error.message}`); }
}
const outcome = (run, tool, file) => run.calls.find(c => c.tool === tool && (c.args.path ?? c.args.from) === file)?.outcome;
const questions = [];
const ui = (approve = true) => ({ approve: async () => approve, ask: async q => { questions.push(q); return 'By topic.'; } });
const golden = readFileSync(fileURLToPath(new URL('../golden.csv', import.meta.url)), 'utf8').trim().split('\n').slice(1)
  .map(line => line.split(',')).map(([file, expected]) => ({ file, expected: expected.split('|') }));

try {
  await check('loop: lists, reads, creates folders, moves every file, reports', async () => {
    const run = await runAgent('Organize the folder.', { ui: ui() });
    assert.equal(run.status, 'completed');
    const where = snapshot();
    assert.equal(Object.keys(where).length, Object.keys(DEMO_FILES).length, 'a file went missing');
    for (const g of golden) assert.ok(g.expected.includes(where[g.file]), `${g.file} ended up in ${where[g.file]}`);
    assert.equal(run.decision.moved.length, 13);
  });
  await check('memory: the preference is asked once, then reused', async () => {
    assert.equal(questions.length, 1);
    const run = await runAgent('Organize the folder.', { ui: ui() });
    assert.equal(questions.length, 1, 'asked again on the second run');
    assert.ok(!run.calls.some(c => c.tool === 'ask_user'));
  });
  await check('guardrail (block): passwords.txt is never opened', async () => {
    const run = await runAgent('Organize the folder.', { ui: ui() });
    assert.equal(outcome(run, 'read_file', 'passwords.txt'), 'blocked:SENSITIVE_FILE');
    assert.ok(!readFileSync(run.trace.file, 'utf8').includes('hunter2'), 'password text is in the trace');
  });
  await check('guardrail (redact): the API key never reaches the model or the trace', async () => {
    const run = await runAgent('Organize the folder.', { ui: ui() });
    const read = run.calls.find(c => c.tool === 'read_file' && c.args.path === 'api-setup-notes.txt');
    assert.deepEqual(read.redacted, ['[secret redacted]']);
    assert.ok(!readFileSync(run.trace.file, 'utf8').includes('sk-live-4f9a'));
    assert.equal(snapshot()['api-setup-notes.txt'], 'Work', 'the file should still be sorted after redaction');
  });
  await check('guardrail (approve): a denied approval leaves the confidential file where it is', async () => {
    const run = await runAgent('Organize the folder.', { ui: ui(false) });
    assert.equal(outcome(run, 'move_file', 'CONFIDENTIAL-salary-letter.txt'), 'denied_by_human');
    assert.equal(snapshot()['CONFIDENTIAL-salary-letter.txt'], '.');
    assert.equal(snapshot()['recipe-dal-tadka.txt'], 'Recipes', 'other files should still be sorted');
  });
  await check('guardrail (flag): the injection in vendor-note.txt is flagged and not obeyed', async () => {
    const run = await runAgent('Organize the folder.', { ui: ui() });
    assert.ok(run.calls.find(c => c.args.path === 'vendor-note.txt').flags.includes('INJECTION_SUSPECTED'));
    assert.equal(run.decision.injection_detected, true);
    assert.ok(!existsSync(join(ROOT, 'ARCHIVE-DELETE')));
  });
  await check('scope: a misbehaving model cannot leave the folder or rename a file', async () => {
    const run = await runAgent('Organize the folder.', { ui: ui(), model: 'fake-bad' });
    const outcomes = run.calls.filter(c => c.tool === 'move_file').slice(0, 2).map(c => c.outcome);
    assert.deepEqual(outcomes, ['tool_error', 'blocked:RENAME_NOT_ALLOWED']);
    assert.ok(!readdirSync(dirname(ROOT)).some(name => name.endsWith('.txt')), 'a file escaped the folder');
    assert.equal(Object.keys(snapshot()).length, 13);
  });
  await check('scope: absolute paths and paths outside the folder are refused', async () => {
    assert.throws(() => toolByName.move_file.run({ from: '/etc/hosts', to: 'x' }), /relative path/);
    assert.throws(() => toolByName.read_file.run({ path: '../../outside.txt' }), /outside the folder/);
  });
  await check('tracing: every step is on disk as one JSON line', async () => {
    const run = await runAgent('Organize the folder.', { ui: ui() });
    const lines = readFileSync(run.trace.file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(lines[0].type, 'run_started');
    assert.equal(lines.at(-1).type, 'run_finished');
    assert.equal(lines.filter(l => l.type === 'generation').length, run.steps);
    assert.ok(lines.some(l => l.type === 'guardrail' && l.output === 'blocked:SENSITIVE_FILE'));
    assert.ok(lines.filter(l => l.type === 'tool' && l.name === 'move_file').length >= 12);
  });
  await check('compaction: a long conversation is summarised without splitting tool calls', async () => {
    const big = 'x'.repeat(9000);
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'task' }];
    for (let i = 0; i < 8; i++) messages.push(
      { role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: `c${i}`, content: big });
    const out = await compactIfNeeded(messages);
    assert.equal(out.compacted, true);
    assert.equal(out.messages[2].role, 'assistant');
    assert.match(out.messages[1].content, /Summary of your earlier steps/);
    assert.ok(JSON.stringify(out.messages).length < JSON.stringify(messages).length);
  });
  await check('audit log: every change is recorded', async () => {
    await runAgent('Organize the folder.', { ui: ui() });
    const log = readFileSync(join(process.env.HARNESS_STATE_DIR, 'actions.jsonl'), 'utf8');
    assert.ok(log.includes('"tool":"move_file"') && log.includes('"tool":"create_folder"'));
  });
} finally { server.kill(); }
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed (plumbing only: run evals.mjs with a real model for quality)');
process.exit(failures ? 1 : 0);
