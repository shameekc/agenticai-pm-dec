// STAGE 5 — memory. Two different problems, two different mechanisms:
//   long-term memory: facts that survive between runs (a file the harness owns)
//   compaction:       shrinking the conversation when one run gets too long
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { STATE } from './tools.mjs';
import { callModel } from './llm.mjs';

const FILE = join(STATE, 'memory.json');
export function loadMemory() { return existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {}; }
function saveMemory(memory) { mkdirSync(STATE, { recursive: true }); writeFileSync(FILE, JSON.stringify(memory, null, 2)); }

// The harness puts saved facts in front of the model at the start of every run.
export function memoryBlock() {
  const entries = Object.entries(loadMemory());
  if (!entries.length) return '\n\nSaved organizing preference: none yet. Before you create any folder, call ask_user ONCE to ask how the person likes their files organized (for example by topic, by file type or by date), then save the answer with remember (key "organizing_style").';
  return '\n\nSaved preferences (use them, do not ask again):\n' + entries.map(([k, v]) => `- ${k}: ${v}`).join('\n');
}

export function memoryTools(ask) {
  return [
    { name: 'remember', kind: 'memory',
      description: 'Save a lasting preference or fact for future runs. Never store file contents, personal data or secrets.',
      parameters: { type: 'object', properties: { key: { type: 'string' }, value: { type: 'string' } }, required: ['key', 'value'], additionalProperties: false },
      run: ({ key, value }) => { saveMemory({ ...loadMemory(), [key]: value }); return { saved: key }; } },
    { name: 'ask_user', kind: 'memory',
      description: 'Ask the person whose folder this is one short question.',
      parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'], additionalProperties: false },
      run: async ({ question }) => ({ answer: await ask(question) }) },
  ];
}

// Compaction: when the conversation is too long, summarise the old part and keep the recent part.
export async function compactIfNeeded(messages, { maxChars = 30000, keepSteps = 4 } = {}) {
  if (JSON.stringify(messages).length <= maxChars) return { messages, compacted: false };
  const starts = messages.map((m, i) => (m.role === 'assistant' ? i : -1)).filter(i => i > 1);
  const cut = starts[starts.length - keepSteps]; // never split a tool call from its result
  if (!cut || cut <= 2) return { messages, compacted: false };
  const { message } = await callModel([
    { role: 'system', content: 'Summarise this agent work log in under 150 words. Keep every file name with the folder it belongs in, which files are already moved, tool calls that were blocked or denied, and what is still to do.' },
    { role: 'user', content: JSON.stringify(messages.slice(2, cut)).slice(0, 60000) },
  ]);
  const task = { ...messages[1], content: `${messages[1].content}\n\nSummary of your earlier steps (older details were dropped to save context):\n${message.content}` };
  return { compacted: true, messages: [messages[0], task, ...messages.slice(cut)] };
}
