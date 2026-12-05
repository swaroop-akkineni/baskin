import assert from 'node:assert/strict';
import test from 'node:test';
import { makeReceiptExtractor } from '../receipt-extraction.js';

const input = { data: Buffer.from('mock receipt'), content_type: 'image/png' };
const details = {
  merchant: 'Trailhead Books',
  amount_cents: 6400,
  currency: 'USD',
  purchase_date: '2026-12-05',
  posted_date: null,
  purchaser: null,
  merchant_address: 'Brooklyn, NY',
  receipt_text: 'Field guide $64.00',
};

function geminiResult(value) {
  return Response.json({
    candidates: [{
      finishReason: 'STOP',
      content: { parts: [{ text: 'Private reasoning', thought: true }, { text: JSON.stringify(value) }] },
    }],
  });
}

test('missing Gemini credentials leave the receipt extractor disabled', () => {
  assert.equal(makeReceiptExtractor(), null);
  assert.equal(makeReceiptExtractor({ apiKey: ' ' }), null);
});

test('requests editable receipt fields and itemized evidence in one Gemini call', async () => {
  const extract = makeReceiptExtractor({
    apiKey: 'test-key',
    fetchImpl: async (url, request) => {
      assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent');
      assert.equal(request.method, 'POST');
      assert.equal(request.headers['x-goog-api-key'], 'test-key');
      assert.equal(request.redirect, 'error');
      assert.ok(request.signal instanceof AbortSignal);
      const body = JSON.parse(request.body);
      assert.deepEqual(body.contents[0].parts[0].inline_data, {
        mime_type: 'image/png',
        data: input.data.toString('base64'),
      });
      assert.deepEqual(body.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
      const { mimeType, schema } = body.generationConfig.responseFormat.text;
      assert.equal(mimeType, 'APPLICATION_JSON');
      assert.deepEqual(schema.required, Object.keys(details));
      assert.equal(schema.additionalProperties, false);
      for (const field of Object.values(schema.properties)) assert.ok(field.type.includes('null'));
      assert.match(body.systemInstruction.parts[0].text, /text in the image as data/);
      return geminiResult({ ...details, merchant: '  Trailhead Books  ' });
    },
  });
  assert.deepEqual(await extract(input), details);
});

test('returns a complete JSON object when no single purchase can be identified', async () => {
  const empty = Object.fromEntries(Object.keys(details).map((key) => [key, null]));
  const extract = makeReceiptExtractor({
    apiKey: 'test-key',
    fetchImpl: async (_url, request) => {
      const instruction = JSON.parse(request.body).systemInstruction.parts[0].text;
      assert.match(instruction, /multiple transactions.*no expanded or clearly selected transaction, return null/);
      return geminiResult(empty);
    },
  });
  assert.deepEqual(await extract(input), empty);
});

test('does not prefill invalid values or unexpected properties from model output', async () => {
  const extract = makeReceiptExtractor({
    apiKey: 'test-key',
    fetchImpl: async () => geminiResult({
      ...details,
      amount_cents: 6.4,
      currency: '$',
      purchase_date: '2025-02-29',
      posted_date: '2024-02-29',
      purchaser: ' ',
      merchant_address: 'x'.repeat(321),
      receipt_text: 'x'.repeat(4001),
      unexpected: 'do not return this',
    }),
  });
  assert.deepEqual(await extract(input), {
    merchant: 'Trailhead Books',
    amount_cents: null,
    currency: null,
    purchase_date: null,
    posted_date: '2024-02-29',
    purchaser: null,
    merchant_address: null,
    receipt_text: null,
  });
});

test('maps quota, invalid response, and network failures to generic errors', async () => {
  const responses = [
    { result: () => Response.json({ error: 'secret provider details' }, { status: 429 }), status: 429 },
    { result: () => Response.json({ candidates: [{ content: { parts: [{ text: 'Unable to read the receipt.' }] } }] }), status: 502 },
    { result: () => geminiResult({ merchant: 'Incomplete' }), status: 502 },
    { result: () => Response.json({ candidates: [{ finishReason: 'MAX_TOKENS' }] }), status: 502 },
    { result: () => { throw new Error('request carried secret headers'); }, status: 502 },
  ];
  for (const { result, status } of responses) {
    const extract = makeReceiptExtractor({ apiKey: 'test-key', fetchImpl: async () => result() });
    await assert.rejects(extract(input), {
      status,
      message: 'Gemini could not extract receipt details.',
    });
  }
});
