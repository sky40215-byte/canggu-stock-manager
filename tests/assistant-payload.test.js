import assert from 'node:assert/strict';
import test from 'node:test';
import { fitAssistantMessages } from '../frontend/assistant-payload.js';

test('long Traditional Chinese history fits the server request without dropping the current question', () => {
  const history = Array.from({ length: 8 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user',
    content: '台股持股研究與行情分析'.repeat(180)
  }));
  const question = { role: 'user', content: '請說明這筆交易的費用與風險' };
  const payload = { provider: 'ollama', topic: 'general', symbol: '2330', aiConsent: true, messages: [...history, question] };
  const fitted = fitAssistantMessages(payload);
  assert.deepEqual(fitted.messages.at(-1), question);
  assert.ok(new TextEncoder().encode(JSON.stringify(fitted)).length <= 15000);
  assert.ok(fitted.messages.length < payload.messages.length);
  assert.equal(payload.messages.length, 9);
});
