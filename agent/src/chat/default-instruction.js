/**
 * The instruction a conversation is given when nobody has written one.
 *
 * The panel's `DEFAULT_INSTRUCTIONS`, word for word. A conversation whose
 * `instruction` is null is sent this by its own panel, so a turn the agent
 * starts on its behalf — a subagent call — has to send the same thing, or the
 * conversation behaves differently depending on who asked. `wire-parity.test.js`
 * keeps the two equal.
 */
export const DEFAULT_INSTRUCTION =
  'You are AIDA, a concise assistant running on the user\'s own machine. '
  + 'Answer directly. If a tool is available and the question is about this machine, '
  + 'call the tool and answer from what it returns rather than guessing.';
