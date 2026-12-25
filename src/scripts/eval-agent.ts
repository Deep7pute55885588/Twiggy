import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { evaluateIntent, type EvaluationCart, type EvaluationIntent } from './evaluation.js';

interface StreamUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedCostUsd: number | null;
}

const baseUrl = (process.env.EVAL_BASE_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const limit = Number(process.env.EVAL_LIMIT ?? '40');
if (!Number.isInteger(limit) || limit < 25 || limit > 40) {
  throw new Error('EVAL_LIMIT must be an integer from 25 through 40');
}

const datasetPath = path.resolve(process.cwd(), 'data', 'twiggy_genie_v1', 'intents.json');
const intents = JSON.parse(await readFile(datasetPath, 'utf8')) as EvaluationIntent[];
if (intents.length < limit) {
  throw new Error(`The local intent dataset has ${intents.length} entries; ${limit} are required`);
}

const firstProfile = intents[0]?.profile;
if (!firstProfile) {
  throw new Error('The local intent dataset is empty');
}
const tokenResponse = await fetch(`${baseUrl}/api/eval/token`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ ...firstProfile, budget: intents[0]?.profile.budget }),
});
const tokenData = await readJson<{ token?: string; error?: { message?: string } }>(tokenResponse);
if (!tokenResponse.ok || !tokenData.token) {
  throw new Error(`Could not create evaluation user: ${tokenData.error?.message ?? tokenResponse.status}`);
}
const token = tokenData.token;
const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

const results = [];
let totalToolCalls = 0;
let totalLatencyMs = 0;
let inputTokens = 0;
let outputTokens = 0;
let usageReported = 0;
let estimatedCostUsd = 0;
let costReported = 0;

for (const intent of intents.slice(0, limit)) {
  const startedAt = performance.now();
  const profileResponse = await fetch(`${baseUrl}/api/profile`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      diet: intent.profile.diet,
      allergens: intent.profile.allergens,
      city: intent.profile.city,
      budget: intent.profile.budget ?? null,
    }),
  });
  await assertOk(profileResponse, `update profile for intent ${intent.id}`);

  const clearResponse = await fetch(`${baseUrl}/api/cart`, { method: 'DELETE', headers });
  await assertOk(clearResponse, `clear cart for intent ${intent.id}`);

  let chatResponse = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ message: intent.text }),
  });
  if (!chatResponse.ok) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    chatResponse = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ message: intent.text }),
    });
  }
  if (!chatResponse.ok || !chatResponse.body) {
    const detail = await chatResponse.text();
    throw new Error(`Chat failed for intent ${intent.id} (${chatResponse.status}): ${detail}`);
  }

  let streamResult;
  let streamError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      streamResult = await readEventStream(chatResponse.body);
      streamError = undefined;
      break;
    } catch (error) {
      streamError = error;
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        chatResponse = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ message: intent.text }),
        });
        if (!chatResponse.ok || !chatResponse.body) {
          streamError = new Error(`retry returned ${chatResponse.status}`);
          break;
        }
      }
    }
  }
  if (!streamResult) {
    throw new Error(`Chat stream failed for intent ${intent.id}: ${String(streamError)}`);
  }
  const cartResponse = await fetch(`${baseUrl}/api/cart`, { headers });
  await assertOk(cartResponse, `read cart for intent ${intent.id}`);
  const cart = await cartResponse.json() as EvaluationCart;
  const result = evaluateIntent(
    intent,
    cart,
    streamResult.text,
    streamResult.toolNames,
  );
  results.push({
    ...result,
    toolCalls: streamResult.toolNames.length,
    latencyMs: Math.round(performance.now() - startedAt),
    cartTotal: cart.total,
  });
  totalToolCalls += streamResult.toolNames.length;
  totalLatencyMs += performance.now() - startedAt;
  if (streamResult.usage) {
    if (streamResult.usage.inputTokens !== null) inputTokens += streamResult.usage.inputTokens;
    if (streamResult.usage.outputTokens !== null) outputTokens += streamResult.usage.outputTokens;
    usageReported++;
    if (streamResult.usage.estimatedCostUsd !== null) {
      estimatedCostUsd += streamResult.usage.estimatedCostUsd;
      costReported++;
    }
  }
}

const failures = results.filter((result) => !result.success);
const report = {
  model: `${process.env.AI_PROVIDER ?? 'google'}/${process.env.AI_MODEL ?? 'gemini-3.5-flash-lite'}`,
  intentsRun: results.length,
  taskSuccess: `${results.length - failures.length}/${results.length}`,
  taskSuccessRate: results.length === 0 ? 0 : (results.length - failures.length) / results.length,
  constraintViolations: failures.reduce((sum, result) => sum + result.violations.length, 0),
  averageToolCalls: average(totalToolCalls, results.length),
  averageLatencyMs: Math.round(average(totalLatencyMs, results.length)),
  tokenUsage: usageReported === 0 ? null : { inputTokens, outputTokens },
  estimatedCostUsd:
    costReported === results.length ? Number(estimatedCostUsd.toFixed(8)) : null,
  costNote:
    costReported === results.length
      ? 'Estimated from provider-reported token usage and configured per-million-token rates.'
      : 'Unavailable; set AI_INPUT_USD_PER_MILLION_TOKENS and AI_OUTPUT_USD_PER_MILLION_TOKENS to report an estimate.',
  failures,
};
console.log(JSON.stringify(report, null, 2));
if (failures.length > 0) {
  process.exitCode = 1;
}

async function readJson<T>(response: Response): Promise<T> {
  return await response.json() as T;
}

async function assertOk(response: Response, action: string): Promise<void> {
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Could not ${action} (${response.status}): ${body}`);
  }
}

async function readEventStream(stream: ReadableStream<Uint8Array>): Promise<{
  text: string;
  toolNames: string[];
  usage: StreamUsage | null;
}> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  const toolNames: string[] = [];
  let usage: StreamUsage | null = null;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';
    for (const block of blocks) {
      const line = block.split('\n').find((entry) => entry.startsWith('data: '));
      if (!line) continue;
      const event = JSON.parse(line.slice(6)) as Record<string, unknown>;
      if (event.type === 'text-delta' && typeof event.text === 'string') {
        text += event.text;
      } else if (event.type === 'tool-call' && typeof event.toolName === 'string') {
        toolNames.push(event.toolName);
      } else if (
        event.type === 'usage' &&
        (typeof event.inputTokens === 'number' || event.inputTokens === null) &&
        (typeof event.outputTokens === 'number' || event.outputTokens === null) &&
        (typeof event.estimatedCostUsd === 'number' || event.estimatedCostUsd === null)
      ) {
        usage = {
          inputTokens: event.inputTokens,
          outputTokens: event.outputTokens,
          estimatedCostUsd: event.estimatedCostUsd,
        };
      } else if (event.type === 'error') {
        throw new Error(`Chat stream failed: ${String(event.message ?? 'unknown error')}`);
      }
    }
  }
  return { text, toolNames, usage };
}

function average(total: number, count: number): number {
  return count === 0 ? 0 : total / count;
}
