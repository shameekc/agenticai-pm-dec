// STAGE 1 — "a simple agent" that is really just one model call.
// Run: node --env-file=.env stage1_ask.mjs
// Watch it describe a folder it has never seen. That gap is why agents need tools.
import { callModel } from './llm.mjs';

const { message, usage } = await callModel([
  { role: 'system', content: 'You are a file-organizing agent. You tidy a messy folder by sorting its files into subfolders.' },
  { role: 'user', content: 'Organize my demo folder. Tell me exactly which files you moved, and where.' },
]);
console.log(message.content);
console.log(`\n(tokens: ${usage.input} in, ${usage.output} out)`);
