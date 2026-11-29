import assert from 'node:assert/strict';
import test from 'node:test';
import { requestGeminiReply } from '../backend/gemini-transport.mjs';

const primary = 'gemini-3.8-flash';
const fallback = 'gemini-3.5-flash-lite';

function fixture(...results) {
  const calls = [];
  const post = async (model, body, timeout) => {
    calls.push({ model, body, timeout });
    const reply = results.shift();
    if (reply instanceof Error) throw reply;
    return Response.json({ reply }, { status: reply });
  };
  return { post, calls };
}

test('Gemini falls back after the primary request times out', async () => {
  const { post, calls } = fixture(new DOMException('timed out', 'TimeoutError'), 200);
  const { response } = await requestGeminiReply(post, primary, fallback, 'payload');
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [
    { model: primary, body: 'payload', timeout: 15000 },
    { model: fallback, body: 'payload', timeout: 20000 }
  ]);
});

test('Gemini falls back once on upstream unavailability', async () => {
  const { post, calls } = fixture(503, 504);
  const { response, data } = await requestGeminiReply(post, primary, fallback, 'payload');
  assert.equal(response.status, 504);
  assert.equal(data.reply, 504);
  assert.deepEqual(calls.map(({ model }) => model), [primary, fallback]);
});

test('Gemini keeps a successful primary response and surfaces API key or quota errors', async () => {
  for (const status of [200, 400, 401, 403, 429]) {
    const { post, calls } = fixture(status);
    const reply = await requestGeminiReply(post, primary, fallback, 'payload');
    assert.equal(reply.response.status, status);
    assert.equal(reply.data.reply, status);
    assert.equal(calls.length, 1);
  }
});

test('Gemini can run without a backup model or a duplicate model request', async () => {
  for (const configuredFallback of ['', primary]) {
    const { post, calls } = fixture(503);
    const { response } = await requestGeminiReply(post, primary, configuredFallback, 'payload');
    assert.equal(response.status, 503);
    assert.deepEqual(calls, [{ model: primary, body: 'payload', timeout: 30000 }]);
  }
});
