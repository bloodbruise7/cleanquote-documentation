import test from 'node:test';
import assert from 'node:assert/strict';
import { verifiedCitations } from '../lib/brain-grounding.ts';
import { readBoundedJson } from '../lib/brain-input.ts';
const src = {
  title: 'Example',
  url: '/docs/example#features',
  body: 'Go to the customer list.',
};
test('citations use exact public headings and source text only', () => {
  const valid = { source: 0, text: src.body, url: 'https://unrelated.test' };
  assert.deepEqual(verifiedCitations({ quotes: [valid] }, [src]), [
    { title: src.title, url: src.url, passage: src.body },
  ]);
  for (const bad of [
    { text: 'Invented answer', source: 0 },
    { text: src.body, source: 4 },
    null,
  ]) {
    assert.equal(verifiedCitations({ quotes: [valid, bad] }, [src]), null);
  }
  assert.equal(
    verifiedCitations({ quotes: [valid] }, [{ ...src, url: '/docs/example' }]),
    null,
  );
});
test('private API caps streamed bytes even without content length', async () => {
  const request = new Request('https://test.invalid', {
    method: 'POST',
    body: '"' + 'a'.repeat(200) + '"',
  });
  await assert.rejects(readBoundedJson(request, 50), RangeError);
});
