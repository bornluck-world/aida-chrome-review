/**
 * What another device shows of a conversation without opening it: its name in
 * the list, and the model its picker is set to.
 *
 * Its own module so that the agent's own writers of settings — the PATCH
 * route, and `add_agent` in chat/house-tools.js (D313) — tell other devices
 * the same thing without one importing the other's route.
 */
export function sessionMeta(session) {
  return {
    title: session.title ?? '',
    provider: session.provider ?? null,
    model: session.model ?? null,
    effort: session.effort ?? null,
    fast: session.fast === true,
    cacheTtl: session.cacheTtl === '1h' ? '1h' : null,
  };
}
