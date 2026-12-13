// STAGE 8 — the same agent on a real harness SDK (OpenWorker).
// You wrote the loop, approvals, redaction and memory by hand. Here the SDK owns them:
//   our loop.mjs             -> the SDK's agent loop (durable, resumable, streamed)
//   checkToolCall -> approve -> approvals: { mode: 'only', tools: [...] }
//   checkToolCall -> block   -> hook.beforeTool
//   filterToolResult         -> guardrails.toolResults with guard.secrets / guard.regex
//   memory.json              -> memory: true (the SDK's memory tools)
//   maxSteps                 -> limits.maxModelCalls
// Run: node make_demo.mjs && node --env-file=.env openworker_agent.mjs
import { Harness, guard, hook } from '@openworkerai/harness-sdk';
import { createInterface } from 'node:readline/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tools, ROOT, snapshot } from './tools.mjs';
import { INSTRUCTIONS } from './prompt.mjs';
import { checkToolCall } from './guardrails.mjs';

const autoYes = process.argv.includes('--yes');
const modelId = process.env.LLM_MODEL;
if (!modelId || !process.env.LLM_API_KEY) { console.error('Set LLM_API_KEY and LLM_MODEL in .env'); process.exit(1); }
const terminal = createInterface({ input: process.stdin, output: process.stdout });

// Ask in the terminal. If there is no interactive terminal (for example a coding agent is running
// this for you), fall back to the SAFE answer instead of crashing: "no" for approvals.
async function prompt(question, fallback) {
  try { return await terminal.question(question); }
  catch { console.log(`  (no interactive terminal, so answering "${fallback}". Run this yourself in a terminal to answer.)`); return fallback; }
}

const harness = await Harness.start({
  stateDir: fileURLToPath(new URL('./.openworker-state/', import.meta.url)), sandbox: 'off',
  toolFingerprinting: false }); // local development: lets you edit tools between runs
try {
  const baseUrl = process.env.LLM_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta/openai';
  await harness.setModelProvider({ name: 'CourseModel', api: 'chat-completions', baseUrl,
    // The SDK holds the key and never puts it in a prompt. It refuses to send a key over plain http (local models need none).
    ...(baseUrl.startsWith('https://') ? { credentials: { apiKeyEnv: 'LLM_API_KEY', storage: 'memory' } } : {}) });

  // The same four tool functions as tools.mjs, registered with the SDK instead of our own loop.
  await harness.registerTools({ namespace: 'files', tools: Object.fromEntries(tools.map(t => [t.name, {
    description: t.description, inputSchema: t.parameters, execute: async args => t.run(args) }])) });

  const definition = {
    instructions: INSTRUCTIONS + '\n\nUse memory_search for a saved organizing_style before you create any folder. If none is saved, organize by topic.',
    defaultModel: { provider: 'CourseModel', name: modelId },
    tools: tools.map(t => `files.${t.name}`),
    approvals: { mode: 'only', tools: ['files.move_file'] }, // reads and new folders run freely; every move waits for a human
    memory: true, planning: false, scheduling: false,
    builtinTools: { askUser: false, readHistory: false },
    limits: { maxModelCalls: 50, maxOutputTokens: 16000, maxOutputTokensPerCall: 2048, summaryTokens: 512 },
  };
  // The SDK refuses to edit a saved agent: a changed prompt, model or tool list needs a NEW name.
  // So the name carries a fingerprint of the definition and changes by itself when you edit anything.
  const fingerprint = createHash('sha256').update(JSON.stringify(definition)).digest('hex').slice(0, 8);
  const agent = harness.createAgent({ name: `file-organizer-${fingerprint}`, ...definition });
  await agent.ready();

  const session = await agent.newSession({
    guardrails: { toolResults: [{ tools: ['files.read_file'], rules: [
      guard.secrets({ action: 'redact' }),
      guard.regex({ name: 'key-assignments', pattern: '(?:sk|pk|key|token)[-_][A-Za-z0-9_-]{12,}', action: 'redact', replacement: '[secret redacted]' }),
    ] }] },
    // Our own before-the-tool rules (never open passwords.txt, never rename), reused as an SDK hook.
    hooks: [hook.beforeTool({ name: 'file-rules', tools: ['files.read_file', 'files.move_file'],
      run: ({ tool, arguments: args }) => {
        const check = checkToolCall(String(tool).split('.').pop(), args ?? {});
        return check.decision === 'block' ? { action: 'block', code: check.code, feedbackToModel: check.reason } : { action: 'allow' };
      } })],
  });

  console.log(`Organizing ${ROOT} with OpenWorker ...`);
  let stream = (await session.send('Organize the folder.')).events();
  let result;
  while (true) {
    for await (const item of stream) {
      const kind = item.summary?.type ?? item.event.type;
      const data = item.event.data ?? {};
      if (kind === 'tool_started') console.log(`  tool · ${data.name} ${JSON.stringify(data.arguments ?? {})}`);
      if (kind === 'safety_evaluation' && (data.outcome !== 'allow' || data.matchCount > 0))
        console.log(`  guardrail · ${data.check} -> ${data.outcome}${data.code ? ' ' + data.code : ''} (${data.phase}, ${data.tool})`);
    }
    result = await stream.result();
    if (result.status !== 'interrupted') break;
    for (const pending of result.interruptions) {
      if (pending.kind !== 'approval') throw new Error(`Stopped on a ${pending.kind} hold. See the SDK guardrails guide.`);
      // The SDK asks before EVERY move. We wave ordinary files through and stop only for confidential ones.
      const needsHuman = checkToolCall('move_file', pending.arguments ?? {}).decision === 'approve';
      let yes = true;
      if (needsHuman) {
        console.log(`\n  APPROVAL NEEDED: ${pending.tool} ${JSON.stringify(pending.arguments)}`);
        yes = autoYes || (await prompt('  Allow this once? [y/N] ', 'n')).trim().toLowerCase() === 'y';
      }
      await session.respond(pending, { decision: yes ? 'once' : 'deny' });
    }
    stream = await session.resumeStreamed(stream.checkpoint()); // continue the SAME run after the human answers
  }
  console.log(`\nStatus: ${result.status}`);
  console.log(result.finalOutput ?? result.failure ?? '(no output)');
  console.log('\nWhere everything is now:');
  for (const [file, folder] of Object.entries(snapshot()).sort((a, b) => a[1].localeCompare(b[1])))
    console.log(`  ${folder === '.' ? '(not moved)' : folder}/${file}`);
  if (result.status !== 'completed') process.exitCode = 1;
} finally {
  terminal.close();
  await harness.shutdown();
}
