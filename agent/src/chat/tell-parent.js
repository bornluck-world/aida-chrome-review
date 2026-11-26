/**
 * `tell_parent` (D487): a note from a conversation working on another's task
 * to the conversation that gave it.
 *
 * Agents wanted to report while they worked, and having no way to, some
 * posted to the asker's queue through the agent's own HTTP route, where the
 * note read as the person's own steer. This is the way instead: the note
 * joins the asker's queue as `#msg` from the agent (`#a2`), never as the
 * person.
 *
 * Where it goes (agent-queue.js, `queueNote`): into the asker's running turn
 * at its next round, as a steer is. With no turn running it does not start
 * one: it waits, and goes in with that task's answer. A note from a waiting
 * (ordinary) call goes into the turn that waits for it, or nowhere.
 *
 * Offered only in a turn that runs as an agent task, which knows its asker;
 * at most `NOTES_PER_TASK` a task, `NOTE_MAX` characters each.
 */

export const TELL_PARENT_TOOL = 'tell_parent';
export const NOTES_PER_TASK = 5;
export const NOTE_MAX = 1_000;

/** The tool, for a turn running as an agent task. */
export function tellParentTool() {
  return {
    name: TELL_PARENT_TOOL,
    description:
      'Send a short note to the conversation that gave you this task, while you work on it: something it needs to '
      + 'know before you finish, such as a finding that changes its plan or a decision you need it to make. '
      + 'Your final answer reaches it anyway when you finish, so do not use this for progress reports or to repeat '
      + `the answer. It reads the note at its next step, or with your answer. At most ${NOTES_PER_TASK} notes a task, `
      + `${NOTE_MAX} characters each.`,
    input_schema: {
      type: 'object',
      properties: { text: { type: 'string', description: `The note, at most ${NOTE_MAX} characters.` } },
      required: ['text'],
    },
  };
}

/**
 * One turn's runner, on the house tools' `call`. `delegated` is the turn's
 * agent-task context: `parentId`, and `taskId` for a queued task.
 */
export function createTellParent(ctx, { sessionId, delegated, call }) {
  let told = 0;
  return function tell(input) {
    return call(TELL_PARENT_TOOL, input, async (done) => {
      if (!delegated?.parentId || typeof ctx.agentQueue?.queueNote !== 'function') {
        return done({ status: 'refused', detail: 'This turn is not working on another conversation\'s task.' }, 'Not sent');
      }
      const text = typeof input?.text === 'string' ? input.text.trim() : '';
      if (!text) return done({ status: 'refused', detail: 'The note is empty.' }, 'Not sent');
      if (text.length > NOTE_MAX) return done({ status: 'refused', detail: `A note may be at most ${NOTE_MAX} characters.` }, 'Not sent');
      if (told >= NOTES_PER_TASK) {
        return done({ status: 'refused', detail: `At most ${NOTES_PER_TASK} notes a task. Put the rest in your answer.` }, 'Not sent');
      }
      const item = ctx.agentQueue.queueNote(delegated.parentId, { text, childId: sessionId, taskId: delegated.taskId ?? null });
      if (!item) return done({ status: 'refused', detail: 'The conversation that asked is gone.' }, 'Not sent');
      told += 1;
      return done({
        status: 'sent',
        detail: 'It reads it at its next step, or with your answer. Go on with the task.',
        left: NOTES_PER_TASK - told,
      }, `Told “${ctx.sessions?.get?.(delegated.parentId)?.title ?? 'the asker'}” · ${text.length > 60 ? `${text.slice(0, 59)}…` : text}`);
    });
  };
}
