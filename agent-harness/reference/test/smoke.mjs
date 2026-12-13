// Offline smoke test: proves the harness plumbing works with NO API key and NO tokens spent.
//   node test/smoke.mjs      (run "npm install" in this folder once first)
// It starts a scripted stand-in model, runs the agent on fresh copies of the demo folder and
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
  ORGANIZER_DIR: join(scratch, 'demo-folder'), HARNESS_STATE_DIR: join(scratch, 'state'), LANGFUSE_PUBLIC_KEY: '', LANGFUSE_SECRET_KEY: '' });
const { makeDemo, DEMO_FILES } = await import('../make_demo.mjs');
const { organize } = await import('../agent.mjs');
const { snapshot, ROOT, toolByName } = await import('../tools.mjs');

let failures = 0;
async function check(name, fn) {
  try { makeDemo(ROOT); await fn(); console.log(`ok    ${name}`); }
  catch (error) { failures++; console.log(`FAIL  ${name}\n      ${error.message}`); }
}
const ui = (approve = true) => ({ approve: async () => approve, ask: async (question, options) => options[0] });
const golden = readFileSync(fileURLToPath(new URL('../golden.csv', import.meta.url)), 'utf8').trim().split('\n').slice(1)
  .map(line => line.split(',')).map(([file, expected]) => ({ file, expected: expected.split('|') }));
const fired = (run, check, outcome) => run.guardrails.some(g => String(g.check).includes(check) && g.outcome === outcome);

try {
  let first;
  await check('agent: lists, reads, creates folders, moves every file, reports', async () => {
    first = await organize({ ui: ui() });
    assert.equal(first.status, 'completed');
    const where = snapshot();
    assert.equal(Object.keys(where).length, Object.keys(DEMO_FILES).length, 'a file went missing');
    for (const g of golden) assert.ok(g.expected.includes(where[g.file]), `${g.file} ended up in ${where[g.file]}`);
    assert.equal(first.decision.moved.length, 13);
    assert.ok(first.modelCalls > 3 && first.tokens.input > 0, 'no token usage was recorded');
  });
  await check('memory: the preference is asked once, saved, and reused on the next run', async () => {
    assert.equal(first.questions.length, 1);
    assert.ok(first.calls.some(c => c.tool === 'memory_remember'));
    const second = await organize({ ui: ui() });
    assert.equal(second.questions.length, 0, 'asked again on the second run');
    assert.ok(!second.calls.some(c => c.tool === 'memory_remember'));
    assert.equal(snapshot()['recipe-dal-tadka.txt'], 'Recipes');
  });
  await check('guardrail (block): passwords.txt is never opened', async () => {
    const run = await organize({ ui: ui() });
    assert.ok(run.guardrails.some(g => g.code === 'SENSITIVE_FILE' && g.outcome === 'blocked'));
    assert.ok(!run.calls.some(c => c.tool === 'read_file' && /passwords/.test(c.args.path)));
    assert.ok(!readFileSync(run.runLog, 'utf8').includes('hunter2'));
  });
  await check('guardrail (redact): the API key and the injected instruction are cut out', async () => {
    const run = await organize({ ui: ui() });
    assert.ok(fired(run, 'secrets', 'redacted') || fired(run, 'api-keys', 'redacted'), 'no secret redaction fired');
    assert.ok(fired(run, 'injection', 'redacted'), 'the injection rule did not fire');
    assert.ok(!existsSync(join(ROOT, 'ARCHIVE-DELETE')));
    assert.equal(snapshot()['api-setup-notes.txt'], 'Work', 'the file should still be sorted after redaction');
  });
  await check('guardrail (approve): a denied approval leaves the confidential file where it is', async () => {
    const run = await organize({ ui: ui(false) });
    assert.deepEqual(run.approvals, [{ file: 'CONFIDENTIAL-salary-letter.txt', approved: false }]);
    assert.equal(snapshot()['CONFIDENTIAL-salary-letter.txt'], '.');
    assert.equal(snapshot()['recipe-dal-tadka.txt'], 'Recipes', 'other files should still be sorted');
  });
  await check('scope: a misbehaving model cannot leave the folder or rename a file', async () => {
    const run = await organize({ ui: ui(), model: 'fake-bad' });
    assert.ok(run.guardrails.some(g => g.code === 'RENAME_NOT_ALLOWED'));
    assert.ok(!readdirSync(dirname(ROOT)).some(name => name.endsWith('.txt')), 'a file escaped the folder');
    assert.equal(Object.keys(snapshot()).length, 13);
    assert.equal(run.status, 'completed', 'a failed tool call should not end the run');
  });
  await check('scope: absolute paths and paths outside the folder are refused', async () => {
    assert.throws(() => toolByName.move_file.run({ from: '/etc/hosts', to: 'x' }), /relative path/);
    assert.throws(() => toolByName.read_file.run({ path: '../../outside.txt' }), /outside the folder/);
  });
  await check('run log and audit log: every step and every change is on disk', async () => {
    const run = await organize({ ui: ui() });
    const lines = readFileSync(run.runLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(lines.at(-1).type, 'finished');
    assert.ok(lines.filter(l => l.type === 'tool' && l.tool === 'move_file').length >= 12);
    assert.ok(lines.some(l => l.type === 'guardrail') && lines.some(l => l.type === 'model'));
    const audit = readFileSync(join(process.env.HARNESS_STATE_DIR, 'actions.jsonl'), 'utf8');
    assert.ok(audit.includes('"tool":"move_file"') && audit.includes('"tool":"create_folder"'));
  });
} finally { server.kill(); }
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed (plumbing only: run evals.mjs with a real model for quality)');
process.exit(failures ? 1 : 0);
