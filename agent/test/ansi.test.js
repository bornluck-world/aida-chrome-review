import test from 'node:test';
import assert from 'node:assert/strict';
import { stripAnsi, hasAnsi } from '../src/shell/ansi.js';

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);

test('SGR colour is removed and the text is left intact', () => {
  // The shape a real Format-Table header arrives in.
  const coloured = `${ESC}[32;1mlocale${ESC}[0m ${ESC}[32;1mviewport${ESC}[0m`;
  assert.equal(stripAnsi(coloured), 'locale viewport');

  // Error text, which PowerShell renders with several colours per line.
  const error = `${ESC}[31;1mException: ${ESC}[0m${ESC}[36;1mLine |${ESC}[0m`;
  assert.equal(stripAnsi(error), 'Exception: Line |');
});

test('escapes that are not colour are removed too', () => {
  // Only stripping SGR leaves these behind as gibberish in the model's context.
  // They come from `cls`, from progress rendering, from any native tool that
  // assumes it owns a terminal.
  assert.equal(stripAnsi(`${ESC}[2J${ESC}[Hcleared`), 'cleared');
  assert.equal(stripAnsi(`${ESC}[?25lhidden cursor${ESC}[?25h`), 'hidden cursor');
  assert.equal(stripAnsi(`${ESC}]0;window title${BEL}text`), 'text');
  assert.equal(stripAnsi(`${ESC}Mreverse index`), 'reverse index');
});

test('text without escapes is returned unchanged and untouched', () => {
  const plain = 'Mode   LastWriteTime   Length Name\n---- ---- ---- ----';
  assert.equal(stripAnsi(plain), plain);
  assert.equal(hasAnsi(plain), false);
  assert.equal(hasAnsi(`${ESC}[0m`), true);

  // A lone `[32;1m` with no ESC before it is data, not an escape — a script
  // echoing that string must get it back verbatim.
  assert.equal(stripAnsi('literal [32;1m in text'), 'literal [32;1m in text');
});

test('non-strings do not throw', () => {
  assert.equal(stripAnsi(undefined), '');
  assert.equal(stripAnsi(null), '');
  assert.equal(hasAnsi(undefined), false);
});
