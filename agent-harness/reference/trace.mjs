// STAGE 7 — traceability. Every model call, tool call and guardrail decision is recorded.
//   Always:  one JSON line per step in ./traces/<run>.jsonl (works with no account).
//   If LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are set: the same steps go to Langfuse.
import { mkdirSync, appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const DIR = process.env.HARNESS_TRACE_DIR ?? fileURLToPath(new URL('./traces/', import.meta.url));
let langfusePromise;
function langfuse() {
  langfusePromise ??= (async () => {
    if (!process.env.LANGFUSE_PUBLIC_KEY || !process.env.LANGFUSE_SECRET_KEY) return null;
    try {
      const [{ NodeTracerProvider }, { LangfuseSpanProcessor }, tracing, { LangfuseClient }] = await Promise.all([
        import('@opentelemetry/sdk-trace-node'), import('@langfuse/otel'), import('@langfuse/tracing'), import('@langfuse/client')]);
      const processor = new LangfuseSpanProcessor();
      tracing.setLangfuseTracerProvider(new NodeTracerProvider({ spanProcessors: [processor] }));
      return { tracing, processor, client: new LangfuseClient() };
    } catch (error) {
      console.warn(`Langfuse is off (${error.message}). Run "npm install" in this folder. Local traces still work.`);
      return null;
    }
  })();
  return langfusePromise;
}

export async function startTrace(name, input, { tags = [] } = {}) {
  mkdirSync(DIR, { recursive: true });
  const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${name}`;
  const file = join(DIR, `${runId}.jsonl`);
  const write = line => appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...line }) + '\n');
  const lf = await langfuse();
  const root = lf?.tracing.startObservation(name, { input, metadata: { tags } }, { asType: 'agent' });
  write({ type: 'run_started', name, input });

  return {
    file, traceId: root?.traceId ?? null,
    // type: 'generation' (a model call) | 'tool' | 'guardrail'
    start(type, stepName, stepInput, extra = {}) {
      const began = Date.now();
      const observation = root?.startObservation(stepName, { input: stepInput, ...extra }, { asType: type });
      return { end(output, more = {}) {
        write({ type, name: stepName, ms: Date.now() - began, input: stepInput, output, ...extra, ...more });
        if (!observation) return;
        const update = { output };
        if (more.usage) update.usageDetails = { input: more.usage.input, output: more.usage.output };
        if (more.level) update.level = more.level; // 'WARNING' marks blocked or denied steps
        observation.update(update).end();
      } };
    },
    score(scoreName, value, comment) {
      write({ type: 'score', name: scoreName, value, comment });
      if (root) lf.client.score.create({ traceId: root.traceId, name: scoreName, value, comment });
    },
    async end(output) {
      write({ type: 'run_finished', output });
      if (root) root.update({ output }).end();
      await this.flush();
    },
    async flush() { // send anything still queued (scores added after the run ended, for example)
      if (!root) return;
      await lf.processor.forceFlush().catch(error => console.warn(`Langfuse export failed: ${error.message}`));
      await lf.client.score.flush().catch(error => console.warn(`Langfuse score export failed: ${error.message}`));
    },
  };
}
