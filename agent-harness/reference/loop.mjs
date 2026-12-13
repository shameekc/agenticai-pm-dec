// STAGE 3 — the loop. This file IS the harness.
// Call the model -> if it asks for a tool, run it and hand the result back -> repeat.
// Stages 4, 5 and 7 plug into this loop at the marked points.
import { callModel, MODEL } from './llm.mjs';
import { tools } from './tools.mjs';
import { INSTRUCTIONS } from './prompt.mjs';
import { checkToolCall, filterToolResult } from './guardrails.mjs';   // stage 4
import { memoryBlock, memoryTools, compactIfNeeded } from './memory.mjs'; // stage 5
import { startTrace } from './trace.mjs';                             // stage 7

export async function runAgent(task, { ui = {}, maxSteps = 50, tags = [], model = MODEL } = {}) {
  const say = ui.log ?? (() => {});
  const allTools = [...tools, ...memoryTools(ui.ask ?? (async () => 'No preference. Organize by topic.'))];
  const byName = Object.fromEntries(allTools.map(t => [t.name, t]));
  let messages = [
    { role: 'system', content: INSTRUCTIONS + memoryBlock() }, // context assembly: instructions + memory
    { role: 'user', content: task },
  ];
  const trace = await startTrace('file-organizer', task, { tags });
  const run = { status: 'completed', steps: 0, tokens: { input: 0, output: 0 }, calls: [], output: null, decision: null };

  for (let step = 1; step <= maxSteps; step++) {
    run.steps = step;
    const compaction = await compactIfNeeded(messages);
    if (compaction.compacted) { messages = compaction.messages; say({ type: 'compacted' }); }

    const generation = trace.start('generation', `model-call-${step}`, messages, { model });
    const { message, usage } = await callModel(messages, allTools, model);
    generation.end(message, { usage });
    run.tokens.input += usage.input; run.tokens.output += usage.output;
    messages.push(message);

    if (!message.tool_calls?.length) { // no tool asked for: the model is done
      run.output = message.content;
      run.decision = parseDecision(message.content);
      break;
    }

    for (const call of message.tool_calls) {
      const name = call.function.name;
      let args = {};
      try { args = JSON.parse(call.function.arguments || '{}'); } catch { /* bad JSON falls through as {} */ }
      const record = { step, tool: name, args, outcome: 'executed' };
      let result;
      const tool = byName[name];
      if (!tool) { result = { error: `Unknown tool ${name}` }; record.outcome = 'unknown_tool'; }
      else {
        const check = checkToolCall(name, args); // GUARDRAIL: before the tool runs
        if (check.decision !== 'allow') {
          const guard = trace.start('guardrail', `before-${name}`, args);
          if (check.decision === 'block') {
            record.outcome = `blocked:${check.code}`;
            result = { executed: false, blocked: check.code, reason: check.reason };
          } else if (!(await (ui.approve ?? (async () => false))(name, args, check.reason))) {
            record.outcome = 'denied_by_human';
            result = { executed: false, denied: true, reason: 'A human denied this action. Do not retry it.' };
          } else record.outcome = 'approved_by_human';
          guard.end(record.outcome, { level: result ? 'WARNING' : 'DEFAULT' });
        }
        if (!result) {
          const span = trace.start('tool', name, args);
          try {
            const filtered = filterToolResult(name, await tool.run(args)); // GUARDRAIL: after the tool runs
            result = filtered.result;
            record.redacted = filtered.redacted; record.flags = filtered.flags;
          } catch (error) { result = { error: error.message }; record.outcome = 'tool_error'; }
          span.end(result, { redacted: record.redacted, flags: record.flags });
        }
      }
      run.calls.push(record);
      say({ type: 'tool', ...record });
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
    }
    if (step === maxSteps) run.status = 'step_limit'; // circuit breaker: never loop forever
  }
  await trace.end(run.decision ?? run.output ?? run.status);
  return { ...run, trace };
}

function parseDecision(text) {
  const match = String(text ?? '').match(/\{[\s\S]*\}/);
  try { return match ? JSON.parse(match[0]) : null; } catch { return null; }
}
