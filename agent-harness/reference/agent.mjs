// Run the agent on the demo folder:   node --env-file=.env agent.mjs
// Add --yes to approve every action without asking (demo only).
// Anything else on the command line is added to the task, e.g.  agent.mjs "Also make a Misc folder."
import { createInterface } from 'node:readline/promises';
import { runAgent } from './loop.mjs';
import { ROOT, snapshot } from './tools.mjs';

const autoYes = process.argv.includes('--yes');
const extra = process.argv.slice(2).filter(arg => arg !== '--yes').join(' ');
const terminal = createInterface({ input: process.stdin, output: process.stdout });

// Ask in the terminal. If there is no interactive terminal (for example a coding agent is running
// this for you), fall back to the SAFE answer instead of crashing: "no" for approvals.
async function prompt(question, fallback) {
  try { return await terminal.question(question); }
  catch { console.log(`  (no interactive terminal, so answering "${fallback}". Run this yourself in a terminal to answer.)`); return fallback; }
}

const ui = {
  log(event) {
    if (event.type === 'compacted') return console.log('  · context compacted (old steps summarised)');
    const extras = [...(event.redacted ?? []), ...(event.flags ?? [])].join(' ');
    console.log(`  step ${event.step} · ${event.tool}(${JSON.stringify(event.args)}) -> ${event.outcome}${extras ? '  ' + extras : ''}`);
  },
  async approve(name, args, why) {
    console.log(`\n  APPROVAL NEEDED: ${name} ${JSON.stringify(args)}\n  (${why})`);
    if (autoYes) { console.log('  auto-approved (--yes)'); return true; }
    return (await prompt('  Allow this once? [y/N] ', 'n')).trim().toLowerCase() === 'y';
  },
  async ask(question) { return prompt(`\n  The agent asks: ${question}\n  > `, 'No preference. Organize by topic.'); },
};

try {
  console.log(`Organizing ${ROOT} ...`);
  const run = await runAgent(`Organize the folder.${extra ? ' ' + extra : ''}`, { ui, tags: ['manual'] });
  console.log(`\nStatus: ${run.status} · ${run.steps} model calls · ${run.tokens.input} tokens in, ${run.tokens.output} out`);
  console.log(run.decision?.summary ?? run.output ?? '(no final answer)');
  console.log('\nWhere everything is now:');
  for (const [file, folder] of Object.entries(snapshot()).sort((a, b) => a[1].localeCompare(b[1])))
    console.log(`  ${folder === '.' ? '(not moved)' : folder}/${file}`);
  console.log(`\nTrace: ${run.trace.file}${run.trace.traceId ? `\nLangfuse trace ID: ${run.trace.traceId}` : ''}`);
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally { terminal.close(); }
