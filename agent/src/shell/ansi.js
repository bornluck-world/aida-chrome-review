/**
 * ANSI escape handling for captured PowerShell output.
 *
 * PowerShell 7 colours tables and error text with SGR sequences and writes them
 * even into a pipe. Those are worth keeping for the panel, which can render
 * them, and worth removing everywhere they are read by something that cannot —
 * the `aida_result` payload the model receives, and the spilled output file.
 *
 * Colour is a display concern, so the raw text is what the job holds and
 * stripping happens at the edges that need it. The alternative — turning colour
 * off at the source with `$PSStyle` — is simpler but throws the information
 * away before anything can use it, and cannot be undone downstream.
 */

/** Written as a code point: a literal ESC byte in source is invisible to whoever reads it. */
const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);

/**
 * Every escape sequence, not only the colour ones.
 *
 * SGR (`ESC[…m`) is what PowerShell emits for colour, but cursor moves, erases
 * and private mode sets (`ESC[?25l`) all turn up in the wild — from `cls`, from
 * progress rendering, from any native tool that assumes it owns a terminal.
 * Stripping only SGR would leave those behind as gibberish in the model's
 * context, so this covers CSI generally, OSC strings, and two-character escapes.
 */
const CSI = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, 'g');
const OSC = new RegExp(`${ESC}\\][\\s\\S]*?(?:${BEL}|${ESC}\\\\)`, 'g');
const SHORT = new RegExp(`${ESC}[@-Z\\\\-_]`, 'g');

/** Text with every escape sequence removed. */
export function stripAnsi(text) {
  if (typeof text !== 'string') return '';
  if (!text.includes(ESC)) return text;
  return text.replace(OSC, '').replace(CSI, '').replace(SHORT, '');
}

/** True when the text carries anything a terminal would have interpreted. */
export function hasAnsi(text) {
  return typeof text === 'string' && text.includes(ESC);
}
