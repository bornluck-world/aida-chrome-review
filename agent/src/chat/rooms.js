/**
 * Who is looking at which conversation.
 *
 * The problem this solves is the one [D216](../../../SUMMARIZE.md#d216) solved
 * with a timer: the same conversation open on a phone and on the PC, and a
 * message sent from one appearing on the other. That works — an idle panel
 * asks for the revision every three seconds — but it is a poll, which means it
 * is always either too slow or too often, and it is the panel's own clock
 * rather than the agent telling anyone anything.
 *
 * A socket can be told. So the store raises a transcript change, and whoever
 * is watching that conversation hears about it in the same tick.
 *
 * **One room per connection, replaced rather than added to.** That is the
 * whole of "a different device can be on a different topic": watching is what
 * the panel has *open*, not what it is interested in, and a panel has one
 * conversation open at a time. It also means leaving is automatic — opening
 * another conversation is the only way to stop watching this one, short of
 * going away entirely.
 */
export function createRooms() {
  /** conversation id → the connections with it open. */
  const rooms = new Map();
  /** connection → the one conversation it has open, so a move can find it. */
  const watching = new Map();

  function leave(member) {
    const previous = watching.get(member);
    if (previous === undefined) return;
    watching.delete(member);
    const room = rooms.get(previous);
    if (!room) return;
    room.delete(member);
    // Rooms are not kept for conversations nobody has open: there are as many
    // of those as there are conversations, and none of them are interesting.
    if (room.size === 0) rooms.delete(previous);
  }

  return {
    /**
     * Put `member` in `sessionId`'s room, leaving whichever it was in.
     * A null id is how a panel says it has nothing open.
     */
    watch(member, sessionId) {
      leave(member);
      if (!sessionId) return;
      if (!rooms.has(sessionId)) rooms.set(sessionId, new Set());
      rooms.get(sessionId).add(member);
      watching.set(member, sessionId);
    },

    /** On disconnect. Idempotent, because both ends of a socket call it. */
    leave,

    /**
     * Everyone with this conversation open, except `origin`.
     *
     * The exception is not an optimisation. The device that wrote the change
     * already has it, and telling it would have it re-open the conversation it
     * has just saved — which is a fetch, a merge, and a redraw for nothing.
     */
    others(sessionId, origin = null) {
      const room = rooms.get(sessionId);
      if (!room) return [];
      return [...room].filter((member) => member !== origin);
    },

    /** What `member` has open, or null. */
    openIn(member) {
      return watching.get(member) ?? null;
    },

    get size() {
      return rooms.size;
    },
  };
}
