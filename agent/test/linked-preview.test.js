import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * A preview past 32 MB (D433) answers with a one-use path and no bytes; the
 * client makes it a `url` the panel can fetch, as a download link is: on the
 * agent's own address in the extension, as it is in the web panel, which is
 * served from there. One with its bytes is left as it was. Driven through the
 * real client.
 */

globalThis.chrome = {
  storage: { local: { get: async () => ({ port: 8790, token: 't' }), set: async () => {}, remove: async () => {} } },
};

const client = await import('../../extension/lib/agent-client.js');

function answer(body) {
  globalThis.fetch = async () => new Response(JSON.stringify(body), { status: 200 });
}

const LINKED = { name: 'big.png', mediaType: 'image/png', bytes: 40 * 1024 * 1024, path: '/uploads/download/abc' };

test('each preview makes a linked answer fetchable, and leaves one with bytes as it is (D433)', async () => {
  const calls = [
    () => client.previewFile({ path: '/p/big.png' }),
    () => client.previewUpload('up.png'),
    () => client.previewDownload('made.png'),
    () => client.previewImage('/w/big.png'),
    () => client.shownPreview('c-a-b', '/w/big.png'),
  ];
  for (const call of calls) {
    answer(LINKED);
    const got = await call();
    assert.equal(got.url, 'http://127.0.0.1:8790/uploads/download/abc');
    assert.equal(got.bytes, LINKED.bytes);
    answer({ mediaType: 'image/png', data: 'AAAA', bytes: 3 });
    assert.equal((await call()).url, undefined);
  }
});

test('in the web panel the link stays on the page\'s own address (D433)', async (t) => {
  globalThis.__AIDA_WEB__ = { csrf: 'x', signedOut() {} };
  t.after(() => { delete globalThis.__AIDA_WEB__; });
  answer(LINKED);
  assert.equal((await client.previewUpload('up.png')).url, '/uploads/download/abc');
});
