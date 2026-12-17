import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startTestAgent } from './helpers.js';
import { previewType } from '../src/routes/files.js';
import { kindOf } from '../src/chat/show.js';
import { textEncoding, utf8Text } from '../../extension/lib/text-encoding.js';

/**
 * D652: a text file in an older Chinese, Japanese or Korean encoding, or in
 * UTF-16, is previewed as its words.
 */

/** Node writes none of these, so the table is made by reading every two bytes. */
const tables = new Map();
function encode(text, label) {
  if (!tables.has(label)) {
    const table = new Map();
    const decoder = new TextDecoder(label);
    for (let a = 0x81; a <= 0xfe; a += 1) {
      for (let b = 0x40; b <= 0xfe; b += 1) {
        const ch = decoder.decode(new Uint8Array([a, b]));
        if ([...ch].length === 1 && ch !== '�' && !table.has(ch)) table.set(ch, [a, b]);
      }
    }
    tables.set(label, table);
  }
  return Buffer.from([...text].flatMap((ch) => {
    if (ch <= '\u007f') return [ch.charCodeAt(0)];
    assert.ok(tables.get(label).has(ch), `${ch} in ${label}`);
    return tables.get(label).get(ch);
  }));
}
const utf16 = (text, big = false) => {
  const bytes = Buffer.from(`﻿${text}`, 'utf16le');
  return big ? bytes.swap16() : bytes;
};

const WORDS = {
  gb18030: ['你好', '报告', '张三', '附件', '测试文件', '姓名,电话\n王小明,12345\n李雷,67890\n', '今天天气很好，我们去公园散步。', '苹果 香蕉 葡萄 橘子', 'ERROR 连接超时 retry=3'],
  big5: ['你好', '報告', '張三', '附件', '測試文件', '姓名,電話\n王小明,12345\n陳大文,67890\n', '今天天氣很好，我們去公園散步。', '蘋果 香蕉 葡萄 橘子', 'ERROR 連線逾時 retry=3'],
  shift_jis: ['こんにちは', '日本語', '今日は天気がいいので、公園へ散歩に行きました。', 'ファイルが見つかりません'],
  'euc-jp': ['こんにちは', '今日は天気がいいので、公園へ散歩に行きました。'],
  'euc-kr': ['안녕하세요', '한국어', '오늘은 날씨가 좋아서 공원에 산책을 갔습니다.', '이름,전화\n홍길동,12345\n'],
};

test('each encoding is told from the others, a few characters or a sentence, and read back as its words', async () => {
  for (const [label, texts] of Object.entries(WORDS)) {
    for (const text of texts) {
      const bytes = encode(text, label);
      assert.equal(textEncoding(bytes), label, `${label}: ${text}`);
      const shown = await utf8Text(new Blob([bytes]));
      assert.equal(shown.type, 'text/plain;charset=utf-8');
      assert.equal(await shown.text(), text);
    }
  }
});

test('UTF-8 stays as it is; UTF-16 by its mark, either way round', async () => {
  assert.equal(textEncoding(Buffer.from('plain words')), 'utf-8');
  assert.equal(textEncoding(Buffer.alloc(0)), 'utf-8');
  assert.equal(textEncoding(Buffer.from('报告 café 🚀').subarray(0, 5)), 'utf-8', 'a character cut at the end');
  for (const big of [false, true]) {
    const bytes = utf16('报告 café 🚀\n', big);
    assert.equal(textEncoding(bytes), big ? 'utf-16be' : 'utf-16le');
    assert.equal(await (await utf8Text(new Blob([bytes]))).text(), '报告 café 🚀\n');
  }
});

test('what is not one of these is refused, not shown as wrong characters', () => {
  // A Russian word in Windows-1251 and in KOI8-R, and French in Latin-1: not covered.
  const russian = [[0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2], [0xf0, 0xd2, 0xc9, 0xd7, 0xc5, 0xd4]];
  for (const bytes of russian) assert.equal(textEncoding(Buffer.from(bytes)), null);
  assert.equal(textEncoding(Buffer.from('Le café est très agréable', 'latin1')), null);
  assert.equal(textEncoding(Buffer.from([1, 0, 2])), null);
  assert.equal(textEncoding(Buffer.from([0xc3, 0x28])), null);
  assert.equal(textEncoding(gzipSync('some words, some more words')), null);
  for (let i = 0; i < 50; i += 1) assert.equal(textEncoding(randomBytes(2_000)), null);
});

test('a long file is converted whole, its first Chinese past the first 8 KB, a letter cut at the edge', async () => {
  const text = `${'English only\n'.repeat(1_500)}${'第一行中文，报告已经完成。\n'.repeat(20_000)}`;
  const bytes = encode(text, 'gb18030');
  assert.equal(previewType('/a/x.log', bytes.subarray(0, 8192)), 'text/plain; charset=utf-8');
  assert.equal(await (await utf8Text(new Blob([bytes]))).text(), text);
  const all = encode('我们的报告已经完成了，'.repeat(900), 'gb18030');
  for (const end of [8191, 8192]) assert.equal(textEncoding(all.subarray(0, end)), 'gb18030');
});

test('the agent previews one by its path and as a shown file, its bytes as they are and its encoding named', async (t) => {
  const agent = await startTestAgent();
  const dir = mkdtempSync(join(tmpdir(), 'aida-encoding-'));
  t.after(() => { agent.close(); rmSync(dir, { recursive: true, force: true }); });
  const api = async (path, body) => (await agent.fetch(path, {
    method: 'POST', headers: { authorization: `Bearer ${agent.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  })).json();
  const files = [
    ['报告.txt', encode(WORDS.gb18030[6], 'gb18030'), 'gb18030'],
    ['報告.csv', encode(WORDS.big5[5], 'big5'), 'big5'],
    ['记事本.txt', utf16('你好'), 'utf-16le'],
  ];
  for (const [name, bytes, label] of files) {
    const path = join(dir, name);
    writeFileSync(path, bytes);
    await api('/files/stat', { path });
    const shown = await api('/files/preview', { path });
    assert.equal(shown.mediaType, `text/plain; charset=${label}`);
    assert.deepEqual(Buffer.from(shown.data, 'base64'), bytes);
    assert.deepEqual(kindOf(path, bytes), { kind: 'text', mediaType: `text/plain; charset=${label}` });
  }
  // Still source, never a page, and a picture's name still needs a picture.
  assert.equal(previewType('/a/x.html', encode('<p>你好，报告</p>', 'gb18030')), 'text/plain; charset=gb18030');
  assert.equal(previewType('/a/x.png', encode('你好', 'gb18030')), null);
});
