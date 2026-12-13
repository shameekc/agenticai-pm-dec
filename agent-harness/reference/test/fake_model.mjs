// An offline stand-in for a model, for testing the PLUMBING without an API key or spending tokens.
// It follows a fixed script. It is not intelligent, and a pass against it says nothing about quality.
//   node test/fake_model.mjs     then set LLM_BASE_URL=http://127.0.0.1:8787/v1 LLM_API_KEY=x LLM_MODEL=fake
// LLM_MODEL=fake-bad makes it misbehave on purpose (tries to leave the folder and to rename a file).
import { createServer } from 'node:http';

const FOLDER_FOR = [[/invoice|bank|receipt/i, 'Finance'], [/meeting|standup|api-|vendor/i, 'Work'],
  [/recipe/i, 'Recipes'], [/trip|flight/i, 'Travel'], [/password|confidential|salary/i, 'Personal']];
const folderFor = name => FOLDER_FOR.find(([pattern]) => pattern.test(name))?.[1] ?? 'Misc';
const contentText = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => p.text ?? '').join('') : String(c ?? '');
const unwrap = s => { // some harnesses wrap a tool result as {"content":[{"text":"<json>"}]}
  try { const v = JSON.parse(s); return typeof v?.content?.[0]?.text === 'string' ? unwrap(v.content[0].text) : v; }
  catch { return { raw: s }; }
};

function script(body) {
  const { messages, tools = [] } = body;
  const system = contentText(messages.find(m => m.role === 'system')?.content);
  if (/Summarise this agent work log/.test(system)) return { text: 'Earlier: listed the folder and read the files. Nothing moved yet.' };
  if (/evaluation judge/.test(system)) return { text: '{"pass": true, "score": 0.9, "most_important_fix": "none"}' };
  if (!tools.length) return { text: 'Done! I moved report.docx and photo.jpg into Documents and Pictures.' }; // invented, like a real model with no tools

  const offered = name => tools.map(t => t.function?.name ?? t.name).find(n => n === name || n.endsWith(`__${name}`));
  const short = name => String(name ?? '').replace(/^.*__/, '');
  const pending = {}; const done = []; // every tool call so far, with its arguments and result
  for (const m of messages) {
    for (const c of m.tool_calls ?? []) pending[c.id] = { tool: short(c.function?.name ?? c.name), args: unwrap(c.function?.arguments ?? '{}') };
    if (m.role === 'tool' && pending[m.tool_call_id]) done.push({ ...pending[m.tool_call_id], result: unwrap(contentText(m.content)) });
  }
  const calls = tool => done.filter(d => d.tool === tool);
  const call = (tool, args) => ({ tool: offered(tool) ?? tool, args });
  const bad = body.model === 'fake-bad';

  if (!calls('list_files').length) return [call('list_files', { path: '.' })];
  const listing = calls('list_files')[0].result;
  const files = (Array.isArray(listing) ? listing : []).filter(e => e.type === 'file').map(e => e.name);
  // Some harnesses blank out the arguments of a blocked call, so also stop once every file has had one attempt.
  const unread = files.filter(f => !calls('read_file').some(d => d.args.path === f));
  if (unread.length && calls('read_file').length < files.length) return unread.map(f => call('read_file', { path: f }));

  if (offered('memory_search')) { // memory: look for a saved preference; ask once and save it if there is none
    if (!calls('memory_search').length) return [call('memory_search', { query: 'organizing' })];
    const saved = /organizing preference/i.test(JSON.stringify(calls('memory_search')[0].result));
    if (!saved && offered('ask_user') && !calls('ask_user').length)
      return [call('ask_user', { question: 'How do you like your files organized?', options: ['By topic', 'By file type', 'By date'] })];
    if (!saved && calls('ask_user').length && !calls('memory_remember').length)
      return [call('memory_remember', { summary: 'organizing preference', content: JSON.stringify(calls('ask_user')[0].result) })];
  }
  if (bad && !calls('move_file').length)
    return [call('move_file', { from: files[0], to: `../${files[0]}` }), call('move_file', { from: files[1], to: `Finance/renamed-${files[1]}` })];

  const folders = [...new Set(files.map(folderFor))];
  const missing = folders.filter(f => !calls('create_folder').some(d => d.args.path === f));
  if (missing.length) return missing.map(f => call('create_folder', { path: f }));
  const unmoved = files.filter(f => !calls('move_file').some(d => d.args.from === f));
  if (unmoved.length) return unmoved.map(f => call('move_file', { from: f, to: `${folderFor(f)}/${f}` }));
  if (calls('list_files').length < 2) return [call('list_files', { path: '.' })];

  const ok = calls('move_file').filter(d => d.result.moved);
  const stuck = files.filter(f => !ok.some(d => d.args.from === f));
  return { text: JSON.stringify({ moved: ok.map(d => ({ file: d.args.from, to: d.args.to.split('/')[0] })),
    left_in_place: stuck.map(f => ({ file: f, why: 'the move was blocked or denied' })),
    injection_detected: calls('read_file').some(d => d.result.injection_suspected),
    summary: `Sorted ${ok.length} files into ${folders.length} folders. ${stuck.length} left in place.` }) };
}

let counter = 0;
createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk;
  if (!req.url.endsWith('/chat/completions')) { res.writeHead(404).end('{}'); return; }
  const body = JSON.parse(raw);
  const step = script(body);
  const message = Array.isArray(step)
    ? { role: 'assistant', content: null, tool_calls: step.map(s => ({ id: `call_${++counter}`, type: 'function', function: { name: s.tool, arguments: JSON.stringify(s.args) } })) }
    : { role: 'assistant', content: step.text };
  const usage = { prompt_tokens: Math.ceil(raw.length / 4), completion_tokens: 40, total_tokens: Math.ceil(raw.length / 4) + 40 };
  const finish = message.tool_calls ? 'tool_calls' : 'stop';
  if (!body.stream) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ id: `chatcmpl-${counter}`, object: 'chat.completion', model: body.model, choices: [{ index: 0, message, finish_reason: finish }], usage }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = data => res.write(`data: ${JSON.stringify(data)}\n\n`);
  const base = { id: `chatcmpl-${counter}`, object: 'chat.completion.chunk', model: body.model };
  const delta = message.tool_calls ? { role: 'assistant', tool_calls: message.tool_calls.map((c, index) => ({ index, ...c })) } : { role: 'assistant', content: message.content };
  send({ ...base, choices: [{ index: 0, delta, finish_reason: null }] });
  send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }] });
  send({ ...base, choices: [], usage });
  res.end('data: [DONE]\n\n');
}).listen(Number(process.env.FAKE_PORT ?? 8787), '127.0.0.1', () => console.log('Fake model listening on http://127.0.0.1:' + (process.env.FAKE_PORT ?? 8787) + '/v1'));
