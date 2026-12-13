// The file-organizing agent, built on the OpenWorker Harness SDK.
//   node make_demo.mjs && node --env-file=.env agent.mjs        (add --yes to approve everything: demo only)
// YOU supply three things: instructions (prompt.mjs), tools (tools.mjs) and rules (guardrails.mjs).
// THE HARNESS supplies the loop, approvals, redaction, memory, step limits and traces.
import { Harness, guard, hook, langfuseTelemetry } from '@openworkerai/harness-sdk';
import { createInterface } from 'node:readline/promises';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tools, ROOT, STATE, snapshot } from './tools.mjs';
import { INSTRUCTIONS } from './prompt.mjs';
import { checkToolCall, REDACT } from './guardrails.mjs';

const short = name => String(name ?? '').replace(/^.*(__|\.)/, ''); // files__move_file -> move_file

// TRACES: with Langfuse keys in .env, the harness sends every step to Langfuse by itself.
function telemetry() {
  const { LANGFUSE_PUBLIC_KEY: pk, LANGFUSE_SECRET_KEY: sk, LANGFUSE_BASE_URL: base = 'https://cloud.langfuse.com' } = process.env;
  if (!pk || !sk) return undefined;
  process.env.LANGFUSE_AUTH = 'Basic ' + Buffer.from(`${pk}:${sk}`).toString('base64');
  return langfuseTelemetry(`${base.replace(/\/$/, '')}/api/public/otel`, 'LANGFUSE_AUTH'); // steps, timings and tokens. No file contents.
}

export async function organize({ ui = {}, model = process.env.LLM_MODEL, task = 'Organize the folder.' } = {}) {
  if (!model || !process.env.LLM_API_KEY) throw new Error('Set LLM_API_KEY and LLM_MODEL in .env (see .env.example)');
  mkdirSync(join(STATE, 'runs'), { recursive: true });
  const runLog = join(STATE, 'runs', new Date().toISOString().replace(/[:.]/g, '-') + '.jsonl');
  const record = entry => { appendFileSync(runLog, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n'); ui.log?.(entry); };

  const harness = await Harness.start({ stateDir: join(STATE, 'openworker'), sandbox: 'off', telemetry: telemetry(),
    toolFingerprinting: false }); // local development: lets you edit tools between runs
  try {
    // MODEL: LLM_API=anthropic uses Claude's own API. Anything else uses the OpenAI-style
    // "chat completions" format, which OpenAI, Gemini and most other providers accept.
    // Either way the harness holds the key; it never enters a prompt.
    // A saved provider cannot be changed, so each provider gets its own name. That lets you
    // switch between OpenAI, Gemini and Claude in .env without wiping ./state.
    const anthropic = process.env.LLM_API === 'anthropic';
    const baseUrl = process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1';
    const provider = anthropic ? 'Claude' : `Model-${createHash('sha256').update(baseUrl).digest('hex').slice(0, 8)}`;
    if (anthropic) {
      await harness.setModelProvider({ name: provider, api: 'anthropic', credentials: { apiKeyEnv: 'LLM_API_KEY', storage: 'memory' } });
    } else {
      await harness.setModelProvider({ name: provider, api: 'chat-completions', baseUrl,
        ...(baseUrl.startsWith('https://') ? { credentials: { apiKeyEnv: 'LLM_API_KEY', storage: 'memory' } } : {}) }); // no key over plain http
    }

    // TOOLS: the four functions from tools.mjs, registered under the namespace "files".
    await harness.registerTools({ namespace: 'files', tools: Object.fromEntries(tools.map(t => [t.name, {
      description: t.description, inputSchema: t.parameters,
      // A tool that fails tells the model why, so it can try something else. It must not crash the run.
      execute: async args => { try { return t.run(args); } catch (error) { return { error: error.message }; } } }])) });

    const definition = {
      instructions: INSTRUCTIONS,
      defaultModel: { provider, name: model },
      tools: tools.map(t => `files.${t.name}`),
      approvals: { mode: 'only', tools: ['files.move_file'] },   // GUARDRAIL: every move waits for a yes
      memory: true, memoryScope: 'file-organizer',               // MEMORY: one shared notebook across runs
      builtinTools: { askUser: true, readHistory: false },       // MEMORY: the agent may ask the person a question
      planning: false, scheduling: false,
      limits: { maxModelCalls: 50, maxOutputTokens: 16000, maxOutputTokensPerCall: 2048, summaryTokens: 512 }, // the circuit breaker
    };
    // A saved agent cannot be edited: a changed prompt, model or tool list needs a NEW name.
    // So the name carries a fingerprint of the definition and changes by itself when you edit anything.
    const fingerprint = createHash('sha256').update(JSON.stringify(definition)).digest('hex').slice(0, 8);
    const agent = harness.createAgent({ name: `file-organizer-${fingerprint}`, ...definition });
    await agent.ready();

    const session = await agent.newSession({
      // GUARDRAIL (after a tool): rewrite what read_file returns before the model sees it.
      guardrails: { toolResults: [{ tools: ['files.read_file'], rules: [
        guard.secrets({ action: 'redact' }),
        ...REDACT.map(rule => guard.regex({ ...rule, action: 'redact' })),
      ] }] },
      // GUARDRAIL (before a tool): our own file rules decide whether the call may run at all.
      hooks: [hook.beforeTool({ name: 'file-rules', tools: ['files.read_file', 'files.move_file'],
        run: ({ tool, arguments: args }) => {
          const check = checkToolCall(short(tool), args ?? {});
          return check.decision === 'block' ? { action: 'block', code: check.code, feedbackToModel: check.reason } : { action: 'allow' };
        } })],
    });

    const run = { status: 'failed', output: null, decision: null, calls: [], guardrails: [], approvals: [], questions: [],
      tokens: { input: 0, output: 0 }, modelCalls: 0, runLog };
    let stream = (await session.send(task)).events();
    let result;
    while (true) {
      for await (const item of stream) {           // the harness runs the loop; we watch it go by
        const data = item.summary ?? item.event.data ?? {};
        const type = item.summary?.type ?? item.event.type;
        if (type === 'tool_started') {
          const call = { type: 'tool', tool: short(data.tool ?? data.name), args: item.event.data?.arguments ?? data.arguments ?? {} };
          run.calls.push(call); record(call);
        } else if (type === 'safety_evaluation' && (data.outcome !== 'allow' || data.matchCount > 0)) {
          const hit = { type: 'guardrail', check: data.check, outcome: data.outcome, code: data.code, tool: short(data.tool) };
          run.guardrails.push(hit); record(hit);
        } else if (type === 'model_usage') {
          run.tokens.input += data.inputTokens ?? 0; run.tokens.output += data.outputTokens ?? 0; run.modelCalls++;
          record({ type: 'model', inputTokens: data.inputTokens, outputTokens: data.outputTokens });
        }
      }
      result = await stream.result();
      if (result.status !== 'interrupted') break;
      for (const pending of result.interruptions) { // the run is PAUSED here until a person answers
        if (pending.kind === 'question') {
          const options = pending.options ?? [];
          let answer = String(await (ui.ask?.(pending.question, options) ?? options[0] ?? 'No preference. Organize by topic.'));
          if (options.length && !options.includes(answer)) answer = options[0]; // the harness only accepts one of the offered options
          run.questions.push(pending.question); record({ type: 'question', question: pending.question, answer });
          await session.respond(pending, { answer });
        } else if (pending.kind === 'approval') {
          // The harness asks before EVERY move. Ordinary files are waved through; confidential ones go to a person.
          const check = checkToolCall('move_file', pending.arguments ?? {});
          let yes = true;
          if (check.decision === 'approve') {
            yes = Boolean(await (ui.approve?.(short(pending.tool), pending.arguments, check.reason) ?? false));
            run.approvals.push({ file: pending.arguments?.from, approved: yes });
            record({ type: 'approval', file: pending.arguments?.from, approved: yes });
          }
          await session.respond(pending, { decision: yes ? 'once' : 'deny' });
        } else throw new Error(`Stopped on a ${pending.kind} hold (${pending.code ?? ''}).`);
      }
      stream = await session.resumeStreamed(stream.checkpoint()); // continue the SAME run after the answer
    }
    run.status = result.status;
    // WHY it stopped, when it did not finish: a rejected key, an unknown model, the step limit.
    const refused = result.providerError;
    run.reason = refused ? `the model provider refused the request (${[refused.api, refused.category, refused.httpStatus && `HTTP ${refused.httpStatus}`, refused.code].filter(Boolean).join(', ')}). Check the key and the model ID in .env.`
      : result.limitReached ? `a limit was reached (${JSON.stringify(result.limitReached)})`
      : result.status === 'completed' ? null : (result.failure ?? null);
    run.output = result.finalOutput ?? null;
    try { run.decision = JSON.parse(run.output.match(/\{[\s\S]*\}/)[0]); } catch { /* the final answer was not JSON */ }
    record({ type: 'finished', status: run.status, reason: run.reason, output: run.output });
    return run;
  } finally { await harness.shutdown(); }
}

// ---- command line ----
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const autoYes = process.argv.includes('--yes');
  const extra = process.argv.slice(2).filter(arg => arg !== '--yes').join(' ');
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  // If nobody is at the keyboard (a coding agent ran this for you), fall back to the SAFE answer.
  const prompt = async (question, fallback) => {
    try { return await terminal.question(question); }
    catch { console.log(`  (no interactive terminal, so answering "${fallback}". Run this yourself in a terminal to answer.)`); return fallback; }
  };
  const ui = {
    log(entry) {
      if (entry.type === 'tool') console.log(`  tool · ${entry.tool}(${JSON.stringify(entry.args)})`);
      if (entry.type === 'guardrail') console.log(`  GUARDRAIL · ${entry.check} -> ${entry.outcome}${entry.code ? ' ' + entry.code : ''} (${entry.tool})`);
    },
    async approve(tool, args, why) {
      console.log(`\n  APPROVAL NEEDED: ${tool} ${JSON.stringify(args)}\n  (${why})`);
      if (autoYes) { console.log('  auto-approved (--yes)'); return true; }
      return (await prompt('  Allow this once? [y/N] ', 'n')).trim().toLowerCase() === 'y';
    },
    async ask(question, options = []) {
      if (!options.length) return (await prompt(`\n  The agent asks: ${question}\n  > `, 'No preference. Organize by topic.')).trim();
      const list = options.map((o, i) => `    ${i + 1}. ${o}`).join('\n');
      const typed = (await prompt(`\n  The agent asks: ${question}\n${list}\n  Type a number > `, '1')).trim();
      return options[Number(typed) - 1] ?? options[0];
    },
  };
  try {
    console.log(`Organizing ${ROOT} ...`);
    const run = await organize({ ui, task: `Organize the folder.${extra ? ' ' + extra : ''}` });
    console.log(`\nStatus: ${run.status} · ${run.modelCalls} model calls · ${run.tokens.input} tokens in, ${run.tokens.output} out`);
    console.log(run.decision?.summary ?? run.output ?? '(no final answer)');
    console.log('\nWhere everything is now:');
    for (const [file, folder] of Object.entries(snapshot()).sort((a, b) => a[1].localeCompare(b[1])))
      console.log(`  ${folder === '.' ? '(not moved)' : folder}/${file}`);
    console.log(`\nRun log: ${run.runLog}${process.env.LANGFUSE_PUBLIC_KEY ? '\nTrace sent to Langfuse: open Tracing in your project.' : ''}`);
    if (run.status !== 'completed') { if (run.reason) console.log(`Why: ${run.reason}`); process.exitCode = 1; }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
  finally { terminal.close(); }
}
