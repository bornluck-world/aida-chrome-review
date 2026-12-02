/**
 * The reasons a reply may say the conversation's fallback answered it: a rate
 * limit (D385), an overload past its retries (D457), and spent credit, a key
 * or sign-in refused, or a server error (D542). Read by the chat route, which
 * decides, and by the sessions route, which checks what is saved.
 */
export const FALLBACK_REASONS = ['rate_limited', 'overloaded', 'out_of_credit', 'refused', 'server_error'];
