import assert from 'node:assert/strict';
import test from 'node:test';
import { ToolLoopAgent, stepCountIs, tool } from 'ai';
import { z } from 'zod';
import { OPENAI_API_BASE_URL } from '../agent/config.js';
import { makeAgentModel } from '../agent/model.js';
import { configuredReceiptExtractor } from '../receipt-extraction.js';

const modelId = 'gpt-6.2-sol';
const apiKey = 'test-openai-key';
const message = (text) => ({
  type: 'message', role: 'assistant', id: 'msg_test',
  content: [{ type: 'output_text', text, annotations: [] }],
});

function mockOpenAI(t, reply) {
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    assert.equal(url, OPENAI_API_BASE_URL + '/responses');
    assert.equal(new Headers(request.headers).get('authorization'), 'Bearer ' + apiKey);
    const body = JSON.parse(request.body);
    assert.equal(body.model, modelId);
    assert.deepEqual(body.reasoning, { effort: 'low' });
    assert.equal(body.store, false);
    assert.ok(body.include.includes('reasoning.encrypted_content'));
    return Response.json({
      id: 'resp_test', model: modelId, created_at: 1_800_000_000,
      output: reply(body), usage: { input_tokens: 10, output_tokens: 5 },
    });
  });
}

test('direct Sol runs a review tool and carries its result and reasoning into the next request', async (t) => {
  const encrypted = 'test-encrypted-reasoning';
  mockOpenAI(t, (body) => {
    assert.equal(body.tools[0].name, 'read_policy');
    const result = body.input.find((item) => item.type === 'function_call_output');
    if (result) {
      assert.equal(result.call_id, 'call_policy');
      assert.match(result.output, /Client meals are allowed/);
      assert.equal(body.input.find((item) => item.type === 'reasoning').encrypted_content, encrypted);
      return [message('The policy allows client meals.')];
    }
    return [
      { type: 'reasoning', id: 'rs_test', encrypted_content: encrypted, summary: [] },
      { type: 'function_call', id: 'fc_policy', call_id: 'call_policy', name: 'read_policy', arguments: '{}' },
    ];
  });
  const agent = new ToolLoopAgent({
    model: makeAgentModel({ name: 'policy-review', apiKey, baseURL: OPENAI_API_BASE_URL, modelId }),
    tools: {
      read_policy: tool({
        description: 'Read the sample policy.',
        inputSchema: z.object({}),
        execute: () => 'Client meals are allowed.',
      }),
    },
    stopWhen: stepCountIs(2),
    maxRetries: 0,
  });
  const result = await agent.generate({ prompt: 'Does the sample policy allow client meals?' });
  assert.equal(result.text, 'The policy allows client meals.');
  assert.equal(globalThis.fetch.mock.callCount(), 2);
});

test('direct Sol uses the OpenAI key for receipt images and structured output', async (t) => {
  const details = {
    merchant: 'Demo Cafe', amount_cents: 1250, currency: 'USD',
    purchase_date: null, posted_date: null, purchaser: null, merchant_address: null, receipt_text: null,
  };
  mockOpenAI(t, (body) => {
    const input = body.input.find((item) => item.role === 'user').content;
    assert.match(input.find((item) => item.type === 'input_image').image_url, /^data:image\/png;base64,/);
    assert.equal(body.text.format.type, 'json_schema');
    assert.equal(body.text.format.strict, true);
    return [message(JSON.stringify(details))];
  });
  const extract = configuredReceiptExtractor({ MODEL_ID: modelId, OPENAI_API_KEY: apiKey });
  assert.deepEqual(await extract({ data: Buffer.from('synthetic receipt'), content_type: 'image/png' }), details);
});
