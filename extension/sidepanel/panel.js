import { MSG, PORT_AWAKE, PORT_BROWSER, PORT_CHAT, PORT_JOB, PORT_LIVE, PORT_TURN, send } from '../lib/messages.js';
import { agentBase, getSettings, setSettings } from '../lib/storage.js';
import { SITES } from '../lib/sites/index.js';
import { copyText, renderMarkdown } from './markdown.js';

const el = (id) => document.getElementById(id);
const log = el('log');

/**
 * The escape byte, written as a code point.
 *
 * A literal ESC in source is invisible to whoever reads it next — the same
 * reason `agent/src/shell/ansi.js` spells it this way. Shared by the SGR
 * renderer below and by the tool-output card that feeds it.
 */
const ESC = String.fromCharCode(27);

/**
 * The archive: every line of this conversation, in order.
 *
 * Not what gets sent. Compaction used to empty this array — the summary was all
 * that survived, on screen and on disk, so a compacted conversation could never
 * be read back or branched from before the cut. It is append-only now, and what
 * a turn actually sends is `liveView()`: the lines no compaction covers, under
 * the summary that stands for the ones it does.
 */
let messages = [];

/**
 * One record per compaction: the lines it stands for, the compaction it was
 * built on, and what it produced.
 *
 * Append-only and chained through `previous`, so a summary can be traced back
 * to the transcript it replaced. Both halves are saved with the session.
 *
 * **`kind` says what a group stands for.** `transcript` is a run of
 * conversation, replaced by its summary; `run` is one tool call inside a turn
 * that is otherwise still live, replaced by a line about what it established
 * ([D167](../../SUMMARIZE.md#d167)). Absent means `transcript`, which is what
 * every group written before run groups existed is — and the distinction is
 * read from this field rather than off the `m-`/`t-` prefixes in `covers`,
 * because those exist to be told apart by eye and a derivation that works by
 * eye is not one to branch on.
 *
 * Only a `transcript` group can be the conversation's summary. A run group's
 * summary is one line about one command, and taking it as the session's short
 * term memory would make a note about `node --version` the thing this
 * conversation remembers.
 */
let compactions = [];

/**
 * An id for a line, and for a compaction.
 *
 * Internal — it exists so a compact group can say which lines it covers, and it
 * is never drawn. Prefixed because the two kinds end up beside each other in a
 * session file, where `covers: ["m-…"]` and `previous: "k-…"` are worth telling
 * apart by eye. `crypto.randomUUID` is available to an extension page, and the
 * shape is deliberately not `newSessionId`'s: that one is the agent's, and it
 * becomes a path.
 */
const newId = (kind) => `${kind}-${crypto.randomUUID()}`;

/**
 * What is in play: the lines no compaction covers, and the summary above them.
 *
 * The one derivation, used by everything that asks what a turn holds — the
 * request, the compact button, Overview and the log. Two answers computed
 * separately are two answers that drift, and the drift shows up as a panel
 * sending something other than what it displays.
 *
 * `covered` is taken from every group rather than from the last, so the answer
 * stays right if anything ever compacts a range that is not the newest one. It
 * holds message ids only: a collapsed *run* leaves its message in the tail and
 * says so on the run itself, with a `compactId` naming the record that
 * describes it ([D167](../../SUMMARIZE.md#d167)).
 *
 * `summary` is the newest group **of kind `transcript`**. A run group's summary
 * is one line about one command; taking it as the conversation's would make a
 * note about `node --version` the thing this session remembers.
 */
function liveView() {
  if (compactions.length === 0) return { summary: null, tail: messages, covered: new Set() };
  // `?? []` because a run record has no `covers` at all — it is named by the
  // runs that point at it, and `flatMap` over a missing field would seed this
  // set with `undefined`.
  const covered = new Set(compactions.flatMap((c) => c.covers ?? []));
  return {
    summary: compactions.filter((g) => (g.kind ?? 'transcript') === 'transcript').at(-1) ?? null,
    tail: messages.filter((m) => !covered.has(m.id)),
    covered,
  };
}

let port = null;

/**
 * The chat alone, inside the drawboard's Conversation tab (D441): the same
 * panel, framed by the agent's own page, with everything but the chat hidden
 * by its CSS. It opens the conversation the board asks for, and tells the
 * board which one is open.
 */
const EMBED_BOARD = document.documentElement.dataset.embed === 'board';
const EMBED_START = EMBED_BOARD ? new URLSearchParams(location.search).get('c') : null;
/**
 * The turn the agent is running for this panel, by name.
 *
 * Held apart from `port` because they stopped meaning the same thing: the port
 * is this panel's view of the turn, and the turn outlives it. Stop needs the
 * name to say what it means, and a panel coming back needs it to find its way
 * to a turn still going.
 */
let liveTurnId = null;
/**
 * Ends the turn this panel is drawing, from outside it (D309): Refresh found
 * the agent no longer running it. Set while a turn is drawn, cleared by its
 * own `finish`.
 */
let endDrawnTurn = null;

/* ---------- rendering ---------- */

/**
 * When a turn was said: the date and the time, always both.
 *
 * It used to drop the date for anything said today, on the reasoning that a
 * conversation held this afternoon should not be cluttered with one. That is
 * true of a conversation you are in the middle of and wrong of every other
 * kind: a panel left open across midnight, a tab reopened tomorrow, and a
 * transcript being read back to work out when something ran all show `05:27`
 * and leave you to guess the day. Guessing is the failure; six more characters
 * is not.
 */
function stamp(at) {
  if (!Number.isFinite(at)) return '';
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}

/**
 * How many tool rounds a reply took, said beside the model that wrote it.
 *
 * The composer hint carries this while the turn runs and loses it the moment
 * the turn ends ([D149](../../SUMMARIZE.md#d149)) — which is the wrong half of
 * the conversation's life. An answer that took four rounds and four minutes is
 * indistinguishable, a week later, from one the model simply knew; the count
 * is what makes the reread explicable. Empty below one, because "0 rounds" is
 * an ordinary reply with a number bolted to it.
 */
function roundsLabel(n) {
  return Number.isInteger(n) && n > 0 ? `${n} round${n === 1 ? '' : 's'}` : '';
}

/**
 * How long a turn has been going, in the coarsest unit that is still true.
 *
 * Seconds under a minute, minutes under an hour, hours beyond — an agentic run
 * measured to the second reads as precision nobody asked for, and one measured
 * in seconds at the fortieth minute is a number you have to divide yourself.
 * Empty for a turn with no elapsed time reported, so the caller can append it
 * unconditionally.
 */
function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  // Said rather than rounded away. A turn that answered instantly is a fact
  // about that turn — a cached reply, a local model, a one-word question — and
  // rounding it to `0s` reads as a measurement that failed.
  if (ms < 1_000) return '<1s';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function elapsed(ms) {
  // The hint keeps its floor where `duration` has none: this one ticks while
  // the turn runs, and `<1s` turning into `1s` in the first second is a
  // counter drawing attention to itself before it has anything to report.
  if (!Number.isFinite(ms) || ms < 1_000) return '';
  return ` · ${duration(ms)}`;
}

/**
 * How long a reply took: its own stamp, less the one before it.
 *
 * Both stamps are already on the record — every message carries when it was
 * said ([D148](../../SUMMARIZE.md#d148)) — so this is derived rather than
 * timed, and a reread reports the same number a week later as the turn did
 * while it ran. Nothing new is stored.
 *
 * **Turns are not reliably paired, so this measures from the previous line
 * rather than from the previous *question*.** In a paired exchange the two are
 * the same line and the answer is identical. Where they differ, measuring from
 * the previous line is the one that stays honest:
 *
 * - `u u a` — a question that got no answer, then another. Measured from the
 *   question that actually got this reply. Real: it is in this repo's own
 *   transcripts, where a turn ended before it wrote anything and `recordTurn`
 *   had nothing to record.
 * - `u a a` — two replies against one question, which a resumed turn can leave
 *   behind when the id it was minted with no longer matches. From the previous
 *   *question* the second reply would report the first one's time as well as
 *   its own.
 * - `a` first — the opening line of a branched conversation. Nothing before
 *   it, so nothing to say; counting from the epoch would report fifty-four
 *   years.
 *
 * An earlier version walked back to the nearest `role === 'user'`, on the
 * reasoning that a compaction summary or a note could sit between. It cannot:
 * `routes/sessions.js` refuses any role but `user` and `assistant`, and the
 * summaries are drawn from `compactions`, which is a different array. So the
 * walk defended against a shape that cannot occur and mismeasured one that can.
 *
 * `list` is passed in rather than read from the module: a turn that finishes
 * after you have switched conversations must measure against the transcript it
 * belongs to, and `messages` by then is the other one.
 */
function turnTook(list, index) {
  const answered = list?.[index];
  if (answered?.role !== 'assistant') return null;
  // What the turn measured of itself, end to end on the agent's one clock and
  // from the moment the turn was *registered* — which is the answer for a
  // resumed turn, where every stamp the panel holds begins at the reattach.
  if (Number.isFinite(answered.took) && answered.took >= 0) return answered.took;
  // Derived, for every line written before the turn reported its own: a turn
  // that was cut never sent `done`, and a transcript recorded before this
  // existed has only its stamps.
  if (!Number.isFinite(answered.at)) return null;
  const before = list[index - 1];
  if (!Number.isFinite(before?.at)) return null;
  const ms = answered.at - before.at;
  // Two machines' clocks, or one machine's clock moved: a negative duration is
  // not a fast reply, it is an unusable measurement.
  return ms >= 0 ? ms : null;
}

/**
 * What the row under a reply says, which is always something.
 *
 * It used to be empty whenever the duration could not be worked out, and
 * `.turn-took:empty` then removed the row — so the line appeared under some
 * replies and not others, with nothing to say which kind you were looking at.
 * A measurement that is missing and a measurement that is zero are different
 * facts, and neither of them is "no row".
 *
 * Four shapes, in the order they are worth knowing:
 *
 * - `Took 4s` — it ran and it finished.
 * - `Took 12s · stopped` — it ran for twelve seconds and then you cut it.
 *   Unmarked this would read as a reply that finished in twelve seconds,
 *   which is a different claim about the same number.
 * - `Never finished` — the agent lost the turn before anything stamped an
 *   ending, which a restart mid-turn does. There is no duration to give.
 * - `Not timed` — a transcript written before any of this existed. The turn
 *   finished; nobody was counting.
 */
/**
 * What a key's turn cost (D540), as the agent priced it: `$0.0123`, `~` in
 * front when some calls were counted together. Empty for a turn nobody priced.
 */
function costLabel(cost) {
  if (!cost || !Number.isFinite(cost.usd)) return '';
  const usd = cost.usd;
  const said = usd >= 1 ? usd.toFixed(2) : usd >= 0.01 ? usd.toFixed(3) : usd.toFixed(4);
  return `${cost.approx ? '~' : ''}$${said}`;
}

/** The hover over a turn's cost (D540): what it was priced at, and from when. */
function costTitle(cost) {
  if (!cost || !Number.isFinite(cost.usd)) return '';
  const who = cost.vendor === 'google' ? 'Google' : cost.vendor === 'openai' ? 'OpenAI' : cost.vendor;
  const lines = [`This turn cost $${cost.usd.toFixed(6)} at ${who}’s ${cost.tier === 'fast' ? 'Fast' : 'standard'} price for ${cost.model}${cost.read ? `, as read on ${cost.read}` : ''}.`];
  if (cost.long) lines.push('Its prompt passed the long-prompt line, so it is priced at the long rates.');
  if (cost.noFastPrice) lines.push('Fast was on, but no Fast price is listed for this model, so it is priced at standard.');
  if (cost.approx) lines.push('About: some calls were counted together, so the long-prompt line is judged by their average.');
  if (cost.vendor === 'google' && cost.tier === 'fast') lines.push('Google may run a Fast turn at standard, which costs less.');
  return lines.join('\n');
}

/** A reply's "Took …" line with its cost after it (D540), and the hover that explains it. */
function drawTook(node, ms, ending, spend) {
  const cost = costLabel(spend?.cost);
  node.textContent = cost ? `${tookLabel(ms, ending)} · ${cost}` : tookLabel(ms, ending);
  node.title = costTitle(spend?.cost);
}

function tookLabel(ms, ending = null) {
  if (ending === 'lost') return 'Never finished';
  const said = duration(ms);
  if (!said) return 'Not timed';
  // `stopped` and `failed` are the turn's own words for how it ended.
  return ending ? `Took ${said} · ${ending}` : `Took ${said}`;
}

/**
 * How the turn ended, where that changes what the duration means.
 *
 * Null for the ordinary case. A reply with no ending recorded is not assumed
 * to have been cut — most of the transcript predates the agent saying — so
 * the absence means "nothing to add", not "unknown".
 */
function turnEnding(list, index) {
  const answered = list?.[index];
  if (answered?.role !== 'assistant') return null;
  if (answered.ending === 'stopped' || answered.ending === 'failed') return answered.ending;
  // Stamped by the agent for every ending there is, so a reply that has an
  // `at` and still no duration is one whose turn never reached an ending.
  if (answered.ending === 'lost') return 'lost';
  return null;
}

/**
 * What a bubble was written from, kept beside the bubble that shows it.
 *
 * Rendering markdown is lossy in the one direction that matters here: `Copy`
 * on a rendered answer used to hand over `bubble.textContent`, which after
 * this change would be the *prose* — a table flattened into a run of words, a
 * code fence with its fence gone, and a link with its address dropped. What
 * the model wrote is what a person means by "copy this", so the source is held
 * and every control that reads a message back reads it from here.
 *
 * A `WeakMap` rather than a `dataset`: this is a second copy of text that can
 * be 128,000 characters long, and keying it to the node means it is collected
 * when the node is, without a transcript-sized string sitting in the DOM twice.
 */
const bubbleSource = new WeakMap();

/**
 * Draw a message into its bubble, as markdown unless there is a reason not to.
 *
 * `plain` is for the panel's own voice — an error, a note, "this turn ended
 * before the reply was written". Those are sentences AIDA wrote about the
 * conversation rather than part of it, and running them through a renderer
 * would let a stray asterisk in an error message change how the error reads.
 */
function setBubble(bubble, text, { plain = false } = {}) {
  bubbleSource.set(bubble, text);
  if (plain) {
    bubble.classList.remove('md');
    bubble.textContent = text;
    return bubble;
  }
  // The class is what turns off `white-space: pre-wrap`. It has to go on
  // before the children, or a reflow between the two shows the source.
  bubble.classList.add('md');
  renderMarkdown(bubble, text);
  return bubble;
}

/** What a message says, in the form it was written in. */
function bubbleText(node) {
  if (!node) return '';
  return bubbleSource.get(node) ?? node.textContent;
}

/**
 * A question another conversation put to this one as its subagent
 * (chat/delegate.js). It was not you who asked, so it does not say "You": it
 * names the conversation that did, and goes there.
 */
function askedBy(t, from) {
  const label = t.wrap.querySelector('.who > span');
  if (!label) return;
  t.wrap.classList.add('asked-by');
  label.textContent = 'Asked by ';
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'linky asked-by-link';
  link.textContent = from.title || 'another conversation';
  link.title = 'Open the conversation that asked';
  link.addEventListener('click', () => openSession(from.sessionId));
  label.append(link);
}

/**
 * An agent's answer to a task this conversation queued (D459): not you, so
 * not "You"; it names the agent and goes to its conversation.
 */
function answeredBy(t, answer) {
  const label = t.wrap.querySelector('.who > span');
  if (!label) return;
  t.wrap.classList.add('asked-by', 'agent-answer');
  const others = Array.isArray(answer.more) ? answer.more.filter((o) => o?.sessionId) : [];
  // A turn of an agent's notes alone (D487), or answers with notes among them.
  const noted = Number.isInteger(answer.notes) ? answer.notes : 0;
  const what = answer.kind === 'notes' ? (noted > 1 ? 'Notes' : 'Note') : (others.length ? 'Answers' : 'Answer');
  label.textContent = `${what} from ${answer.agent ? `${answer.agent} ` : ''}`;
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'linky asked-by-link';
  link.textContent = answer.title || 'an agent';
  link.title = 'Open the conversation that answered';
  link.addEventListener('click', () => openSession(answer.sessionId));
  label.append(link);
  if (answer.status && answer.status !== 'done') label.append(` · ${answer.status}`);
  // The answers sent with it, as one turn (D478).
  for (const other of others) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'linky asked-by-link';
    more.textContent = other.title || 'an agent';
    more.title = 'Open the conversation that answered';
    more.addEventListener('click', () => openSession(other.sessionId));
    label.append(`, ${other.agent ? `${other.agent} ` : ''}`, more);
    if (other.status && other.status !== 'done') label.append(` · ${other.status}`);
  }
  if (noted && answer.kind !== 'notes') label.append(` · ${noted === 1 ? 'a note' : `${noted} notes`} sent while working`);
}

function turn(role, text = '', modelName = '', index = null, at = null) {
  el('empty')?.remove();
  const wrap = document.createElement('div');
  wrap.className = `turn ${role}`;

  // A note is AIDA's own bookkeeping — "compacted 6 messages" — not something
  // a model said. Labelling it "AIDA" beside a bubble would put words in the
  // model's mouth in a transcript the user reads back.
  if (role === 'note') {
    const line = document.createElement('div');
    line.className = 'turn-note';
    line.textContent = text;
    wrap.append(line);
    log.append(wrap);
    scroll();
    renderRails();
    return { wrap, bubble: line, model: line };
  }

  const who = document.createElement('div');
  who.className = 'who';
  const label = document.createElement('span');
  label.textContent = role === 'user' ? 'You' : role === 'error' ? 'Error' : 'AIDA';
  // Who answered, which the model id does not say on its own. `claude-opus-5`
  // arrives through the Claude subscription and through an API key; a Luna
  // through Codex and through OpenRouter. Those differ in quota, in cost and
  // in which credential was spent, and a transcript that names only the model
  // cannot tell you which of them wrote the line you are rereading
  // ([D189](../../SUMMARIZE.md#d189)).
  const provider = document.createElement('span');
  provider.className = 'who-provider';
  // Its own element, so the model name can be filled in when the `start` event
  // arrives without rewriting the label and losing it.
  const model = document.createElement('span');
  model.className = 'who-model';
  // Filled in live from the `start` event, and from the stored message when a
  // conversation is reopened — a transcript that forgets which model wrote it
  // is a transcript you cannot audit, and with five configured that is the
  // first question you ask of an answer you did not expect.
  model.textContent = modelName;
  // What it reasoned at. Empty for the models that offer no rungs, which is
  // most of them — `max` and `low` on one model are two different answers to
  // the same question, and a rung on a model that has none is noise.
  const effort = document.createElement('span');
  effort.className = 'who-effort';
  // Its own element for the same reason the model name is: it arrives at a
  // different moment. A turn is drawn the instant it starts and stamped when it
  // has something to stamp, so this is filled in rather than baked into `who`.
  const when = document.createElement('span');
  when.className = 'who-time';
  when.textContent = stamp(at);
  // The full date on hover, since the line itself is abbreviated to fit.
  if (Number.isFinite(at)) when.title = new Date(at).toLocaleString();
  // How much work the answer took, in the one unit that survives a reload. It
  // arrives later than the model name and earlier than the time — the count
  // moves while the turn runs — so, like both of those, its own element.
  const rounds = document.createElement('span');
  rounds.className = 'who-rounds';
  who.append(label, provider, model, effort, rounds, when);

  // How long the answer took. Its own element and filled later, for the reason
  // `rounds` and `when` are: a turn is drawn the instant it starts, and it has
  // no duration until it ends.
  const took = document.createElement('div');
  took.className = 'turn-took';

  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  // `content` may be parts rather than a string. The pictures are drawn above
  // the words, in the order they were sent — a transcript that showed only the
  // text would make "what does this say" look like a question about nothing.
  if (Array.isArray(text)) {
    for (const part of text) {
      if (part?.type !== 'image') continue;
      const img = document.createElement('img');
      img.className = 'bubble-image';
      img.alt = 'attached image';
      // A link (D483): the conversation was sent without its pictures, and
      // this one is fetched when it scrolls into view.
      const linked = !part.data && typeof part.ref === 'string' && session?.id ? { id: session.id, ref: part.ref } : null;
      if (linked) {
        img.classList.add('is-pending');
        img.dataset.pictureSession = linked.id;
        img.dataset.pictureRef = linked.ref;
        if (Number.isFinite(part.bytes)) img.title = `Picture · ${formatPictureBytes(part.bytes)}`;
        watchPicture(img);
      } else {
        // A data URI built from fields the panel produced itself. Never `src`
        // from anything a page or a peer sent.
        img.src = `data:${part.mediaType};base64,${part.data}`;
      }
      // Its own size in a new tab, from the bytes it was drawn from (D328).
      // A picture type only, so nothing opened here can run.
      if (RASTER_TYPES.has(part.mediaType)) {
        img.classList.add('is-openable');
        img.title = linked && Number.isFinite(part.bytes) ? `Open in a new tab · ${formatPictureBytes(part.bytes)}` : 'Open in a new tab';
        img.addEventListener('click', async () => {
          const data = linked ? (await pictureOf(linked.id, linked.ref))?.data : part.data;
          if (data) openBlob(blobFromBase64(data, part.mediaType));
        });
      }
      bubble.append(img);
    }
    const words = text.filter((part) => part?.type === 'text').map((part) => part.text).join('\n');
    if (words) {
      // Rendered like any other message, into a wrapper of its own so the
      // pictures above it are not replaced by the render.
      const line = document.createElement('div');
      line.className = 'md';
      renderMarkdown(line, words);
      bubble.append(line);
    }
    // The words alone are what Reply and Copy hand back — a picture has no
    // markdown to copy, and the attachment is already in the composer's bar.
    bubbleSource.set(bubble, words);
  } else {
    // A note is a line, not a bubble, and errors are the panel's own voice.
    setBubble(bubble, text, { plain: role === 'error' });
  }

  wrap.append(who, bubble);
  // Errors and notes are the panel talking, not the conversation: there is
  // nothing to quote, nothing to branch from, and a Copy on "Compacted 6
  // messages" is a control that exists because it was easy rather than useful.
  // Above the actions row: it is a fact about the message, and putting it in
  // that row would make it read as a fourth control. Only on the reply — the
  // number is the distance from the question to the answer, so under the
  // question it would be a duration for something that had not happened yet.
  if (role === 'assistant') wrap.append(took);
  if (role === 'user' || role === 'assistant') wrap.append(turnActions(wrap, bubble));
  if (index !== null) markTurn(wrap, index);
  log.append(wrap);
  scroll();
  // A prompt of yours is a new dot on one rail and an answer is a new dot on
  // the other; anything else can still shift the ones already there, so both
  // are redrawn either way.
  renderRails();
  return { wrap, bubble, who, provider, model, effort, when, rounds, took };
}

/**
 * Say what produced a turn: the provider, the model, and the rung.
 *
 * One function for all four moments a turn learns this — the `start` event,
 * a `snapshot` after reattaching, a fresh bubble at a round boundary, and a
 * conversation reopened from disk — because they were three separate lines
 * setting one element, and the fourth was added by forgetting to.
 *
 * `none` is not a rung. It is what the effort control reports for a model with
 * nothing to set, so showing it would put a reasoning budget against a model
 * that has none.
 */
function stampWho(t, { provider = null, model = null, effort = null } = {}) {
  // A note has a line where a turn has a row. Nothing to stamp.
  if (!t?.provider || !t?.model) return;
  const rung = effort && effort !== 'none' ? effort : '';
  // An endpoint by the name it has now (D377); the record keeps the id.
  const shown = provider ? providerShown(provider) : '';
  t.provider.textContent = shown;
  t.model.textContent = model ?? '';
  t.effort.textContent = rung;
  // The row is 345px wide and the model id is the long part, so the visible
  // line ellipsises. The full reading is on hover, where nothing is cut.
  const full = [shown, model, rung ? `${rung} effort` : null].filter(Boolean).join(' · ');
  if (t.who) t.who.title = full;
}

/**
 * How much of the model's context this conversation has taken.
 *
 * Only shown when the provider reports it. A local model's window is a
 * fraction of an API model's, so this is the difference between "it forgot"
 * and "it ran out" — but an API provider that reports no limit gets an empty
 * line rather than an invented one.
 */
/**
 * Compact without being asked once a turn crosses this much of the window.
 *
 * Lowered from 0.9 on 2026-09-03. Nine tenths left too little room: the turn
 * that trips the line still has to *fit*, and a reasoning model that answers
 * into the last tenth — thinking charged to the same budget — met the ceiling
 * during the very turn that was meant to rescue it. Compacting earlier spends a
 * summarising call sooner and loses detail sooner, which is the trade.
 */
const AUTO_COMPACT_AT = 0.7;

/**
 * Tokens a turn spent, from whichever shape the provider reports them in.
 *
 * A local model reports its own sequence position and window directly. Hosted
 * vendors report neither: OpenAI-dialect servers send `prompt_tokens` and
 * `completion_tokens`, Anthropic sends `input_tokens` and `output_tokens`, and
 * the *window* is not in the reply at all — it is a property of the model, so
 * it comes from the catalogue the Models tab already reads.
 *
 * Both halves are counted. What fills a context window is the whole exchange,
 * and reporting only the prompt would understate it by exactly the answer.
 */
function usageOf(usage, provider, model) {
  const direct = usage?.contextUsed;
  const used = Number.isFinite(direct)
    ? direct
    : [usage?.prompt_tokens ?? usage?.input_tokens, usage?.completion_tokens ?? usage?.output_tokens]
      .filter((n) => Number.isFinite(n))
      .reduce((a, b) => a + b, 0);

  const item = providerCache.find((p) => p.name === provider);
  const size = usage?.contextSize
    ?? (item?.type === 'local'
      ? item.contextSize
      : item?.models?.find((m) => (m.id ?? m) === model)?.contextTokens);

  return { used: used || null, size: Number.isFinite(size) && size > 0 ? size : null };
}

/**
 * What one turn cost, from the `spend` the agent sums across its rounds.
 *
 * Not derivable from `usage`, which is why the agent sends it separately:
 * `done` is withheld on every round that made a tool call, so `usage` is the
 * *last* round's and a five-round turn reported one fifth of itself.
 *
 * Two shapes, because the two kinds of provider report different things. A
 * hosted vendor gives a prompt count and a completion count, and the turn
 * cost both. A local runtime gives how far its sequence moved, which is the
 * same fact for a persistent session - nothing already in the sequence is
 * processed twice, so there is no re-sent history to subtract back out.
 */
function spendOf(spend) {
  if (!spend) return 0;
  const hosted = (Number.isFinite(spend.in) ? spend.in : 0) + (Number.isFinite(spend.out) ? spend.out : 0);
  return hosted || (Number.isFinite(spend.moved) ? spend.moved : 0);
}

/**
 * Everything this conversation has spent, over every turn it has ever had.
 *
 * Summed over the **archive**, not over what a turn sends. Those are
 * different sets on purpose ([D163](../../SUMMARIZE.md#d163)): compaction
 * takes lines off the wire and leaves them on disk, and a total that fell
 * when you compacted would be describing the window rather than the bill.
 * This number only ever goes up.
 *
 * A conversation nobody can count answers `0`, and the caller draws nothing
 * rather than a zero - which would be a measurement, and nobody took it.
 */
function conversationSpend(list = messages) {
  return list.reduce((total, m) => total + spendOf(m.spend), 0);
}

/**
 * The cumulative half of the line, or nothing.
 *
 * Its own function because three callers write this line - a reply landing,
 * a model being picked, and a send being counted - and a total that appeared
 * on one of them and not the others would read as the count resetting.
 */
function spentTail() {
  const total = conversationSpend();
  const cost = conversationCost();
  return `${total ? ` \u00b7 ${total.toLocaleString()} spent` : ''}${cost ? ` \u00b7 ${costLabel(cost)}` : ''}`;
}

/**
 * What this conversation's key turns have cost (D540), summed like its tokens
 * over every turn it has had; null when none was priced. About, when any was.
 */
function conversationCost(list = messages) {
  let usd = 0;
  let priced = false;
  let approx = false;
  for (const m of list) {
    const cost = m?.spend?.cost;
    if (!cost || !Number.isFinite(cost.usd)) continue;
    usd += cost.usd;
    priced = true;
    approx ||= cost.approx === true;
  }
  return priced ? { usd, ...(approx ? { approx: true } : {}) } : null;
}

/**
 * What the line last measured, and in which conversation (D425): a rebuild of
 * that same conversation in place (a sync, a scheduled ping written beside it)
 * draws it again rather than going back to a dash.
 */
let contextMeasured = null;

function renderContextUsage(usage, { provider = selectedProvider ?? defaultProvider, model = null } = {}) {
  const box = el('chatContext');
  if (!box) return;
  const { used, size } = usage ? usageOf(usage, provider, model) : { used: null, size: null };
  if (!used || !size) {
    contextMeasured = null;
    box.hidden = true;
    box.textContent = '';
    return;
  }
  contextMeasured = { id: session?.id ?? null, usage, provider, model };
  box.hidden = false;
  const share = used / size;
  box.textContent = `${used.toLocaleString()} / ${size.toLocaleString()} tokens · ${Math.round(share * 100)}%${spentTail()}`;
  box.classList.toggle('is-tight', share > 0.8);
  return share;
}

/**
 * The window of whichever model is about to answer, before it has answered.
 *
 * `renderContextUsage` needs a `done` event to say anything, so switching
 * model left the previous model's limit on screen until the next reply —
 * 32,768 still showing while a 1,050,000-token model was selected. The limit
 * is knowable the moment the model is chosen, and it is most useful *before*
 * typing, which is the whole reason the line sits above the composer.
 */
/**
 * Count what is going out, at the moment it goes.
 *
 * The line above the composer used to move once per reply: the provider
 * reports usage on `done`, and until then it read `— / 32,768` however much
 * had been typed. The number is most useful *before* you commit to a turn,
 * which is the whole reason it sits where it does.
 *
 * **Counted, never estimated - and usually not answered at all.** A local
 * runtime tokenizes with the vocabulary the turn will use, so the figure is
 * exact. The OpenAI dialect has no counting endpoint, so an openai-compat
 * provider returns `null` and the line is left exactly as it was: a dash
 * until the reply lands. A number invented here would be indistinguishable
 * on screen from one that was measured.
 *
 * What is counted is the **text** - the system prompt and every message on
 * the wire. Not the chat template the runtime wraps them in, which is a few
 * tokens per message and belongs to the model rather than to the request. So
 * this reads a little under what the reply then reports, by a bounded amount
 * that grows with the number of messages rather than with their size.
 *
 * Fire and forget. It races the turn it is counting by design: the request
 * has already gone, and a count that arrived after the reply would be
 * overwritten by the real usage, which is the better number anyway.
 */
async function countOutgoing({ provider, model }) {
  if (!provider) return;
  const parts = [];
  // The agent composes the system half, so this is only knowable if Overview
  // has asked recently. Missing, the count is short by the instruction and
  // the skills - still the right shape, and still not invented.
  if (lastPreview?.system) parts.push(lastPreview.system);
  // Through `forWire`, like the request itself: what a turn sends is the
  // prose *and* the evidence folded into it, and counting the prose alone
  // would report a fraction of the real request.
  for (const m of forWire(liveView().tail)) parts.push(m.content);

  const res = await send(MSG.CHAT_COUNT, { provider, text: parts.join('\n\n') });
  // Every no is silent: not countable, not loaded, agent not answering. The
  // line keeps saying what it said, which is true.
  if (!res.ok || !Number.isFinite(res.data?.tokens)) return;
  // Through the same renderer the reply uses, so the two cannot disagree
  // about format. `contextUsed` is the field a local runtime already
  // reports, and this is the same measurement taken a moment earlier.
  renderContextUsage({ contextUsed: res.data.tokens }, { provider, model });
}

function renderContextLimit(provider, model) {
  const box = el('chatContext');
  if (!box) return;
  const item = providerCache.find((p) => p.name === provider);
  // A local model reports the window AIDA opens; a hosted one reports what the
  // vendor advertises. Both are the number a turn is measured against.
  const size = item?.type === 'local'
    ? item.contextSize
    : item?.models?.find((m) => (m.id ?? m) === model)?.contextTokens;

  if (!Number.isFinite(size) || size <= 0) {
    box.hidden = true;
    box.textContent = '';
    return;
  }
  box.hidden = false;
  box.classList.remove('is-tight');
  // Same shape as the line that replaces it, with a dash where the count will
  // go: claiming zero would be a measurement nobody took, and a line that
  // changes format between turns reads as two different facts.
  box.textContent = `— / ${size.toLocaleString()} tokens${spentTail()}`;
}

/**
 * Reasoning gets its own block, and it is open. Always, everywhere.
 *
 * It was collapsed from the start once, which was right when the only
 * providers were fast API models. A local reasoning model changed that — Qwen
 * and MiniCPM both think before they say anything, measured here at twenty
 * seconds and hundreds of chunks before the first visible word. Collapsed,
 * all of that reads as a hung request. So it opened while it was being
 * written, and folded again at the first word of the reply, at every round
 * boundary, and on a conversation read back from disk.
 *
 * It no longer folds itself at any of those (D239). Reasoning is the part you
 * read to see what the model is doing and why it ran what it ran, and a fold
 * that happens the moment the answer begins takes it away at exactly the
 * point it becomes checkable against the answer.
 *
 * **Nothing remembers a fold.** A block can be folded by hand, and the next
 * redraw — a round settling, a sync in place, the conversation reopened —
 * draws it open again. Open is the default and there is nothing to store, no
 * per-message bookkeeping to keep in step with the record, and no state that
 * can disagree with what is on screen.
 */
function thinkingBlock(wrap) {
  const think = thinkingDetails();
  wrap.querySelector('.bubble').before(think.details);
  return think;
}

/** A reasoning block, not yet anywhere: above a bubble, or in the box before a command. */
function thinkingDetails(text = null) {
  const details = document.createElement('details');
  details.className = 'thinking';
  details.open = true;
  const summary = document.createElement('summary');
  summary.textContent = text === null ? 'Thinking…' : 'Thinking';
  const body = document.createElement('div');
  if (text !== null) body.textContent = text;
  details.append(summary, body);
  return { details, summary, body };
}

/**
 * The one box a turn's commands go in.
 *
 * Every command a turn ran, in one bordered group above the reply rather than
 * one card per round scattered between the round's bubbles. A forty-round run
 * was forty cards and forty headers interleaved with the prose; as one group
 * it is one thing to scan past or open, and the answer sits under it.
 *
 * Found or made, and always in the same place — after the reasoning, before
 * the bubble — so the live turn, a turn picked up from another device and a
 * turn read back from disk all put their cards in the same box.
 *
 * A round's reasoning goes in the box too, directly before the first command
 * it produced, so the box reads in the order the turn happened: thought,
 * command, thought, command. Only the reasoning behind the reply stays above
 * the reply's bubble.
 */
function toolGroup(wrap, { open = false } = {}) {
  let group = wrap.querySelector(':scope > .tool-group');
  if (!group) {
    /*
     * A fold of its own, shut unless told otherwise.
     *
     * Open while the turn is running, so you can watch the commands work, and
     * shut once it is over: by then the box is working rather than news, and
     * the reply under it is what you came for. Opened here only when it is
     * made, never again, so a box you shut mid-turn stays shut.
     */
    group = document.createElement('details');
    group.className = 'tool-group';
    group.open = open;
    const sum = document.createElement('summary');
    sum.className = 'tool-group-sum';
    // The words in a span of their own, so the line can carry the Summarise
    // control beside them without writing the text over it.
    const said = document.createElement('span');
    said.className = 'tool-group-said';
    sum.append(said);
    const body = document.createElement('div');
    body.className = 'tool-group-body';
    group.append(sum, body);
    group.addEventListener('toggle', () => placeGroupSummarize(group));
    wrap.querySelector(':scope > .bubble').before(group);
  }
  return group.querySelector(':scope > .tool-group-body');
}

/** Put a card, or the "show earlier" button, in a turn's box and say so on its line. */
function addToGroup(wrap, node, options) {
  const body = toolGroup(wrap, options);
  // Above the Summarise control, which is always the last thing in an open box.
  body.insertBefore(node, body.querySelector(':scope > .tool-summarize'));
  refreshGroupSummary(body.parentElement);
  return node;
}

/**
 * Give a turn's box its "Summarise N commands" control.
 *
 * It lives in the box because it is about the box's contents, and where in
 * the box follows the fold: at the bottom of an open box, under the commands
 * it would replace, and on the right of a shut box's line, because a shut box
 * shows nothing else and the control would otherwise be out of reach.
 */
function setGroupSummarize(wrap, control) {
  const group = toolGroup(wrap).parentElement;
  for (const old of group.querySelectorAll(':scope > .tool-group-sum > .tool-summarize, :scope > .tool-group-body > .tool-summarize')) old.remove();
  group.querySelector(':scope > .tool-group-body').append(control);
  placeGroupSummarize(group);
  return control;
}

/** Move the box's own Summarise to where the fold says it goes. */
function placeGroupSummarize(group) {
  const control = group.querySelector(':scope > .tool-group-sum > .tool-summarize, :scope > .tool-group-body > .tool-summarize');
  if (!control) return;
  const home = group.querySelector(group.open ? ':scope > .tool-group-body' : ':scope > .tool-group-sum');
  if (home && home.lastElementChild !== control) home.append(control);
}

/**
 * The line a shut box shows: how many commands, and how they went.
 *
 * Three answers, in the order they matter. A command still running is named,
 * because that is what the turn is waiting on. Otherwise a failure is counted,
 * because one red card among thirty is the reason to open the box. Otherwise
 * "all exit 0", which is what makes it safe not to.
 *
 * Counted from the cards, so it is right whichever road the turn came by. A
 * card standing for a summarised batch counts as the commands it covers, and
 * the "show earlier" button as the cards it is holding back.
 */
function refreshGroupSummary(group) {
  if (!group?.classList?.contains('tool-group')) return;
  const body = group.querySelector(':scope > .tool-group-body');
  const sum = group.querySelector(':scope > .tool-group-sum');
  if (!body || !sum) return;
  const said = group.querySelector(':scope > .tool-group-sum > .tool-group-said') ?? sum;
  let count = 0;
  let asked = 0;
  let failed = 0;
  let running = null;
  for (const node of body.children) {
    if (node.classList.contains('show-runs')) {
      count += Number(node.dataset.count) || 0;
      continue;
    }
    if (!node.classList.contains('tool')) continue;
    if (node.classList.contains('tool-collapsed')) {
      count += Number(node.dataset.count) || 1;
      continue;
    }
    // A subagent call is not a command, and "exit 0" is not how one ends.
    const call = node.classList.contains('agent-call');
    if (call) asked += 1;
    else count += 1;
    const status = node.querySelector('.tool-status');
    const kind = status?.dataset.kind ?? '';
    if (kind === 'bad' || kind === 'error' || kind === 'denied') failed += 1;
    // No status yet is a command waiting on approval or just started; either
    // way it is what the turn is waiting on.
    else if (!status || /^Running/.test(status.textContent ?? '')) {
      running ??= `${call ? 'asking' : 'running'}: ${oneLine(node.querySelector('.tool-cmd')?.textContent ?? '')}`;
    }
  }
  const what = [
    count || !asked ? `${count.toLocaleString()} command${count === 1 ? '' : 's'}` : '',
    asked ? `${asked.toLocaleString()} agent call${asked === 1 ? '' : 's'}` : '',
  ].filter(Boolean).join(', ');
  const how = running !== null
    ? running
    : failed ? `${failed.toLocaleString()} failed` : asked ? 'all done' : 'all exit 0';
  said.textContent = `${what} · ${how}`;
  said.title = said.textContent;
}

/**
 * The line under a running turn that says it is still running.
 *
 * Thinking is not something every model shows on every round. Gemini sends a
 * thought on some rounds and nothing on the rest, measured on a real 24-round
 * turn at under 4,000 characters of thinking across the whole of it, so for
 * most of a long run the screen had nothing on it changing while the model
 * worked. That read as stuck, and it was not.
 *
 * So there is always one line at the end of the transcript while a turn is
 * attached: what it is doing now and for how long, and how long the whole
 * turn has run. It ticks every second whether or not anything arrives, which
 * is the entire point: a clock that moves is the proof the panel is alive
 * even when the model is quiet.
 *
 * It removes itself when the turn stops being this panel's to draw: the turn
 * ended, Stop was pressed, or the reader moved to another conversation. The
 * last one does not go through the turn's `finish()` at all, so the row checks
 * for itself rather than trusting to be told.
 */
const WORKING_TICK_MS = 1_000;

function workingRow({ owns, onScreen, onTick = null }) {
  const row = document.createElement('div');
  row.className = 'turn-working';
  row.setAttribute('role', 'status');
  const dot = document.createElement('span');
  dot.className = 'turn-working-dot';
  const text = document.createElement('span');
  text.className = 'turn-working-text';
  // The clock apart from the words, so a long command is what gets cut and
  // the time is always on screen.
  const clock = document.createElement('span');
  clock.className = 'turn-working-clock';
  row.append(dot, text, clock);

  let startedAt = Date.now();
  let phase = 'Waiting for the model';
  let phaseAt = startedAt;
  let timer = null;

  const stop = () => {
    clearInterval(timer);
    timer = null;
    row.remove();
  };
  const draw = () => {
    if (!owns()) { stop(); return; }
    // Kept last in the log, where the next thing will appear, and off the
    // screen of a conversation that is not this turn's.
    if (!onScreen()) row.remove();
    else if (log.lastElementChild !== row) log.append(row);
    const now = Date.now();
    const total = now - startedAt;
    const inPhase = now - phaseAt;
    /*
     * The whole turn only once it says something the phase does not.
     *
     * "this turn", because the two figures are the same kind of thing and the
     * only difference is what they are about: the first is how long the
     * panel has been doing *this*, the second how long the turn has been
     * going. Labelled "turn", the second read as a caption for the figure
     * beside it rather than as a second measurement.
     */
    const whole = total - inPhase >= 1_000 ? ` · this turn ${duration(total)}` : '';
    text.textContent = phase;
    clock.textContent = `${elapsed(inPhase)}${whole}`.replace(/^ · /, '');
  };

  timer = setInterval(() => { draw(); if (timer) onTick?.(); }, WORKING_TICK_MS);
  draw();
  return {
    /** A new phase restarts its own clock; the same phase keeps counting. */
    set(next) {
      if (!timer || next === phase) return;
      phase = next;
      phaseAt = Date.now();
      draw();
    },
    /** A turn picked up mid-run started before this panel saw it. */
    since(at) {
      if (!Number.isFinite(at)) return;
      startedAt = Math.min(at, Date.now());
      phaseAt = Math.max(phaseAt, startedAt);
      if (timer) draw();
    },
    pin() { if (timer) draw(); },
    stop,
  };
}

/**
 * The one line a folded tool card shows.
 *
 * A card used to be a plain block with its whole output in it, so a turn that
 * ran six commands put six screenfuls of build log between you and the reply
 * they were for. Folding keeps the transcript readable **without throwing
 * anything away** — which is the difference between this and the Summarise
 * control further down, where the output really does go and a sentence stands
 * in its place. Here it is one click behind the line.
 *
 * Three things on that line, because a fold you cannot judge from the outside
 * just moves the problem: what ran, how it ended, and how much it said. The
 * last is what tells you whether opening it costs you a glance or a scroll.
 */
function toolSummaryEl(card) {
  let sum = card.querySelector(':scope > .tool-sum');
  if (!sum) {
    sum = document.createElement('summary');
    sum.className = 'tool-sum';
    const cmd = document.createElement('span');
    cmd.className = 'tool-sum-cmd';
    const meta = document.createElement('span');
    meta.className = 'tool-sum-meta';
    sum.append(cmd, meta);
    // First child, which is where `<details>` requires it.
    card.prepend(sum);
  }
  return sum;
}

/** The command as one line, since the summary is one line. */
function oneLine(command) {
  const first = String(command ?? '').split('\n').find((line) => line.trim()) ?? '';
  return first.trim().replace(/\s+/g, ' ');
}

/**
 * Keep the folded line true as the run goes on.
 *
 * Called from wherever the card changes rather than built once: the status
 * arrives after the command, and the size goes on growing for as long as the
 * command does. A line that said "Running…" under a finished command would be
 * worse than no line.
 */
function refreshToolSummary(card, { command } = {}) {
  if (!card || card.tagName !== 'DETAILS') return;
  const sum = toolSummaryEl(card);
  if (command !== undefined) sum.querySelector('.tool-sum-cmd').textContent = oneLine(command);
  const out = card.querySelector('.tool-out');
  const text = out?.textContent ?? '';
  // Trailing newline is not a line. A command that printed nothing says so by
  // saying nothing, rather than by claiming one empty line.
  const lines = text ? text.replace(/\n$/, '').split('\n').length : 0;
  const said = card.querySelector('.tool-status')?.textContent?.trim() ?? '';
  const size = lines ? `${lines.toLocaleString()} line${lines === 1 ? '' : 's'}` : '';
  sum.querySelector('.tool-sum-meta').textContent = [said, size].filter(Boolean).join(' · ');
  // And the box it is in, whose line counts how its cards went.
  refreshGroupSummary(card.closest('.tool-group'));
}

/**
 * The approval gate. The command is shown **verbatim** in a monospace block —
 * never summarized, never paraphrased. What the user reads is exactly what
 * will run, because this prompt is the only thing standing between page
 * content and the machine.
 */
/**
 * The question a picked-up turn is still waiting on, or null (D257).
 *
 * A snapshot lists a command awaiting approval among its runs, and every run
 * used to be redrawn as a receipt — "Ran command", no buttons. Come back to a
 * conversation within the agent's fifteen seconds of grace, before it parks
 * the turn and asks again, and the screen said "Waiting for your approval"
 * with nothing to approve: Stop was the only way out. The agent keeps the
 * request whole for exactly this, so it is asked again as it was first put.
 */
function pendingQuestion(run, snap) {
  if (run?.state !== 'awaiting_approval' || !run.jobId) return null;
  if (snap?.state !== 'running' && snap?.state !== 'paused') return null;
  return {
    ...(run.request ?? {}),
    jobId: run.jobId,
    command: run.command ?? run.request?.command ?? '',
    mode: run.request?.mode ?? 'approve',
  };
}

function approvalCard({ jobId, command, purpose, mode }) {
  el('empty')?.remove();
  const card = document.createElement('details');
  card.className = 'tool';
  card.dataset.jobId = jobId;
  // Open, and open for as long as it is running: you are being asked to
  // approve this, and then you are watching it. It folds itself when it ends.
  card.open = true;

  const head = document.createElement('div');
  head.className = 'tool-head';
  head.textContent = mode === 'allowlist' ? 'Run command (not on allowlist)' : 'Run command?';

  const pre = document.createElement('pre');
  pre.className = 'tool-cmd';
  pre.textContent = command;

  card.append(head, pre);
  refreshToolSummary(card, { command });

  if (purpose) {
    const why = document.createElement('div');
    why.className = 'tool-why';
    why.textContent = purpose;
    card.append(why);
  }

  const actions = document.createElement('div');
  actions.className = 'tool-actions';
  const run = document.createElement('button');
  run.textContent = 'Run';
  const deny = document.createElement('button');
  deny.className = 'secondary';
  deny.textContent = 'Deny';
  actions.append(run, deny);
  card.append(actions);

  const decide = async (approved) => {
    run.disabled = true;
    deny.disabled = true;
    actions.remove();
    const res = await send(MSG.EXEC_DECISION, { jobId, approved });
    if (!res.ok) setToolStatus(card, `Could not send decision: ${res.error}`, 'error');
  };
  run.addEventListener('click', () => decide(true));
  deny.addEventListener('click', () => decide(false));

  log.append(card);
  scroll();
  return card;
}

/**
 * A subagent call (chat/delegate.js), as a card in the turn that asked.
 *
 * The same box a command gets — it is a tool call, and a turn's calls are one
 * group — but it says who was asked and with which model, carries a line that
 * moves while the other conversation works, and ends with the answer that came
 * back. What the other conversation read and ran on the way is not here: it is
 * in that conversation, which Open goes to.
 */
const AGENT_COMMAND = /^ask_agent [^:]*: ?/;

function agentCard(run) {
  el('empty')?.remove();
  const agent = run.agent ?? {};
  const card = document.createElement('details');
  card.className = 'tool agent-call';
  if (run.jobId) card.dataset.jobId = run.jobId;
  if (run.id) card.dataset.run = run.id;
  card.open = !run.status;

  const head = document.createElement('div');
  head.className = 'tool-head';
  head.textContent = `Asked ${agent.name ?? 'an agent'}`;
  const which = document.createElement('span');
  which.className = 'agent-model-name';
  head.append(which);
  setAgentModel(card, agent, which);

  const task = document.createElement('pre');
  task.className = 'tool-cmd';
  task.textContent = String(run.command ?? '').replace(AGENT_COMMAND, '');

  const line = document.createElement('div');
  line.className = 'agent-line';
  card.append(head, task, line);

  if (agent.sessionId) {
    const actions = document.createElement('div');
    actions.className = 'agent-actions';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'linky agent-open';
    open.textContent = `Open “${agent.title ?? agent.name ?? 'conversation'}”`;
    open.addEventListener('click', (e) => {
      e.preventDefault();
      openSession(agent.sessionId);
    });
    actions.append(open);
    card.append(actions);
  }
  if (run.output) setAgentReply(card, run.output);
  if (run.status) setToolStatus(card, run.status, run.tone || '');
  refreshToolSummary(card, { command: `${agent.name ?? 'agent'}: ${task.textContent}` });
  return card;
}

/**
 * The reply, whole, in a box that opens at its end: a long answer shows its
 * last lines, where the conclusion is, and the rest is a scroll up (D281). The
 * box is a reversed column, so it starts at the bottom without being scrolled
 * there — a scroll set from here would be one more thing able to fight the
 * reader.
 */
function setAgentReply(card, text) {
  const out = toolOutputEl(card);
  out.classList.add('agent-reply');
  const body = document.createElement('span');
  body.className = 'agent-reply-text';
  body.textContent = text;
  out.replaceChildren(body);
  refreshToolSummary(card);
}

/**
 * Which model is answering. Not known when the call is first announced — the
 * agent names the call before it has resolved whose model answers — so the
 * card is told again when the other conversation starts.
 */
function setAgentModel(card, agent, which = card?.querySelector('.agent-model-name')) {
  const model = [agent?.model, agent?.provider].filter(Boolean).join(' via ');
  if (which) which.textContent = model ? ` · ${model}` : '';
}

function setAgentLine(card, text) {
  const line = card?.querySelector('.agent-line');
  if (line) line.textContent = text;
}

/** A command another conversation wants to run, put to whoever reads this one. */
function agentApprovalCard(request, agent) {
  const card = approvalCard(request);
  card.classList.add('agent-approval');
  const head = card.querySelector('.tool-head');
  if (head) head.textContent = `${agent?.name ?? 'An agent'} wants to run${agent?.title ? ` (in “${agent.title}”)` : ''}`;
  return card;
}

/** How a finished agent call reads, from its run record. */
function agentEnded(run) {
  if (run.state !== 'finished' && run.state !== 'denied') return { status: '', tone: '' };
  const ok = run.exitCode === 0;
  return { status: `Agent: ${run.status ?? (ok ? 'done' : 'failed')}`, tone: ok ? 'ok' : 'bad' };
}

function toolOutputEl(card) {
  let pre = card.querySelector('.tool-out');
  if (!pre) {
    pre = document.createElement('pre');
    pre.className = 'tool-out';
    card.append(pre);
  }
  return pre;
}

/**
 * What you can do with a message that has already been said.
 *
 * Quiet until the turn is under the pointer, for the reason the attachment
 * bar's remove control is: a transcript of forty messages with three visible
 * buttons on each is a control panel with some prose in it.
 *
 * Branch appears only once the message has an index, which is the honest
 * condition — a reply still being written is not yet part of the conversation,
 * and there is nothing to fork.
 */
function turnActions(wrap, bubble) {
  const row = document.createElement('div');
  row.className = 'turn-actions';

  const act = (label, title, fn) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'turn-act';
    button.textContent = label;
    // A label, not a balloon: these sit inside a scroller, and a bubble on the
    // first or last turn is clipped by it more often than not.
    button.setAttribute('aria-label', title);
    button.addEventListener('click', () => fn(button));
    return button;
  };

  // Its own class, so a ping's or command's line can hide it (D426): there the
  // aside's Reply says what ran and what came back, and two Replies side by
  // side read as one thing twice.
  const quote = act('Reply', 'Quote this message in the composer', () => quoteInComposer(bubbleText(bubble)));
  quote.classList.add('turn-act-reply');
  row.append(
    quote,
    act('Copy', 'Copy this message', async (button) => {
      try {
        // The markdown, not the rendering. What is on screen is one reading of
        // the message; the source is the message, and it is what pastes back
        // into an editor, a commit, or this composer as something legible.
        // Through `copyText`, which falls back where the clipboard API is not
        // allowed: the web panel from another device is plain http.
        if (!(await copyText(bubbleText(bubble)))) throw new Error('blocked');
        flash(button, 'Copied');
      } catch {
        // Clipboard permission can be refused, and a button that silently does
        // nothing is worse than one that admits it.
        flash(button, 'Blocked');
      }
    }),
    // Rendered markdown is a reading of the message, and a reading can be
    // wrong: a table that did not line up, a fence the model never closed, a
    // link whose scheme was refused. This is how you check — the same message,
    // exactly as it was written, and back again. Not offered on a turn with a
    // picture in it, because the source is only ever the words and swapping it
    // in would drop the image the message was about.
    ...(bubble.querySelector('.bubble-image') ? [] : [act('Source', 'Show this message as markdown source', (button) => {
      const source = bubbleText(bubble);
      if (bubble.classList.toggle('md-source')) {
        bubble.classList.remove('md');
        bubble.textContent = source;
        button.textContent = 'Rendered';
      } else {
        setBubble(bubble, source);
        button.textContent = 'Source';
      }
    })]),
    act('Branch', 'Start a new conversation ending at this message', (button) => {
      const at = wrap.dataset.msg;
      if (!at) return;
      button.disabled = true;
      branchFrom(at).finally(() => { button.disabled = false; });
    }),
  );
  return row;
}

/**
 * A run's command and output are kept whole on the record (D343), and so go
 * back out whole on every later turn. A record cut to its head and tail left
 * the model answering from part of a file it had read in full a turn before.
 * What bounds one run is the shell's capture (`maxOutputBytes`); what bounds
 * a conversation is compaction.
 *
 * Collapse is the one reader that still takes a part: it hands the summariser
 * hundreds of runs at once, and asks what they established, not what they
 * printed.
 */
const DESCRIBED_OUTPUT_CHARS = 4_000;
/*
 * Reasoning is kept whole (D389), on the reply and on each command's card. It
 * is stored, never sent to a model again.
 */

/**
 * Head and tail, with the cut stated.
 *
 * The middle is what goes. A text's last lines say what happened and its first
 * say what it was doing; weighted towards the tail two to one.
 *
 * Said rather than implied, always: a pane holding part of an output looks
 * exactly like a command that produced that much, and there is nothing in the
 * text to say otherwise.
 */
function condense(text, keep) {
  const whole = typeof text === 'string' ? text : '';
  if (whole.length <= keep) return { text: whole, cut: 0 };
  const note = (n) => `\n… ${n.toLocaleString()} characters not kept …\n`;
  /*
   * The note counts against the budget rather than being added on top of it.
   *
   * Otherwise the result is longer than `keep` by exactly the length of the
   * note, and condensing something already condensed takes another bite —
   * which happens on every save of a turn whose command has exited. Sized
   * against the whole length, which bounds the digits the note can carry, so
   * the result is never over budget.
   */
  const room = Math.max(0, keep - note(whole.length).length);
  const head = Math.floor(room / 3);
  const tail = room - head;
  const cut = whole.length - room;
  return {
    // `slice(-0)` is the whole string, which is the wrong answer at every size
    // where it matters.
    text: `${whole.slice(0, head)}${note(cut)}${whole.slice(whole.length - tail)}`,
    cut,
  };
}

/**
 * One tool call as the record keeps it: its command and output whole (D343),
 * its reasoning condensed.
 *
 * Idempotent, because it runs twice: once when the command exits, which is the
 * moment the record is fixed, and again on the way to disk for a call that
 * never got to exit — a turn ended by a dropped connection or by Stop. A cut
 * already made is carried rather than recounted.
 */
function condenseRun(run) {
  // A record written before D343 may carry a cut; it is carried, not recounted.
  const cut = run.clipped ?? 0;
  return {
    // Carried, never regenerated: this function runs again on every save, and
    // an id that changed there would break the one thing it exists for.
    ...(run.id ? { id: run.id } : {}),
    ...(run.jobId ? { jobId: run.jobId } : {}),
    // The record that describes this run, once one does. Carried like the ids
    // are: this function runs again on every save, and a pointer dropped here
    // would un-collapse the run the next time the turn was written down.
    ...(run.compactId ? { compactId: run.compactId } : {}),
    command: run.command ?? '',
    // The reasoning that produced it, drawn before its card in the box.
    ...(run.thought ? { thought: run.thought } : {}),
    ...(run.purpose ? { purpose: run.purpose } : {}),
    // Where all of its output is, past the 256 KB kept here (D389).
    ...(run.log?.path ? { log: run.log } : {}),
    ...(run.output ? { output: run.output } : {}),
    ...(cut ? { clipped: cut } : {}),
    ...(run.status ? { status: run.status } : {}),
    ...(run.tone ? { tone: run.tone } : {}),
    // Who answered a subagent call (chat/delegate.js). Carried like the ids: a
    // save that dropped it would turn the call into "Ran command" on the next
    // reread, and overwrite the agent's own record of it on the way.
    ...(run.agent ? { agent: run.agent } : {}),
    // What Rerun asks for again (D318): the shell, and that it was started to
    // keep running. Carried for the reason the ids are.
    ...(typeof run.shell === 'string' && run.shell ? { shell: run.shell } : {}),
    ...(run.background ? { background: true } : {}),
    // A picture it made (D378): where it is kept, so a reread draws it again.
    ...(run.image ? { image: run.image } : {}),
    // Every one, when it made several (D436).
    ...(Array.isArray(run.madeImages) ? { madeImages: run.madeImages } : {}),
    // Files it made into a download (D390): the card's Download, again on reopen.
    ...(run.pack?.stored ? { pack: run.pack } : {}),
    // Files it showed (D392): where they are, drawn again on reopen.
    ...(run.shown?.files?.length ? { shown: run.shown } : {}),
  };
}

/**
 * What a turn *did*, written where a model will read it.
 *
 * A reply used to reach the next turn as prose alone: a model that ran
 * `node --version` in turn 3 had, in turn 4, only whatever it happened to say
 * about it — so it ran the command again. The commands and their output are
 * already stored on the message; this is them going back out.
 *
 * Folded into `content` rather than added as a field or a role. Every adapter
 * takes a string unchanged ([D132](../../SUMMARIZE.md#d132)), and — the reason
 * that decides it — `validateTranscript` counts `contentChars(m.content)`, so
 * evidence inside `content` is counted against the size limit automatically
 * where a sibling field would slip past it silently ([D147](../../SUMMARIZE.md#d147)).
 *
 * **Not in the reply's own content** ([D456](../../SUMMARIZE.md#d456)). It used
 * to open the reply, in the model's own voice, so every earlier reply a model
 * read began with `[ran] … [output] … [/ran]` — and a model continuing its own
 * pattern wrote one more, output and all, for a command it never ran, then
 * acted on it. The record now leads the *next user line* as AIDA's, through
 * `forWire`; a reply carries its words, and for compaction its reasoning.
 *
 * Reasoning is left off the wire and included for **compaction** only. It is
 * the working the model already spent to produce the prose, and replaying it on
 * every turn pays twice for the least reusable part of a reply; a summariser
 * asked what a turn was doing is the one reader for which it is worth the
 * tokens.
 */
function withEvidence(m, { thinking = false, describedBy = null } = {}) {
  // A command the person ran again from its card (D318), or one a task they
  // scheduled ran (D321): their line, read as what they did rather than as
  // something the model ran, so its runs stay in it.
  const rerun = m.role === 'user' && Boolean(m.rerun) && Array.isArray(m.tools);
  const scheduledRun = m.role === 'user' && Boolean(m.scheduled) && !m.content && Array.isArray(m.tools) && m.tools.length > 0;
  if (typeof m.content !== 'string') return m.content;
  // An agent's task as it was sent, framed (D536): the same bytes on every
  // later turn, so the prompt that cached it still matches.
  if (m.role === 'user' && typeof m.wire === 'string' && m.wire && !rerun && !scheduledRun) return m.wire;
  if (rerun || scheduledRun) {
    const parts = [];
    if (rerun) parts.push('[rerun] The user ran this command again themselves, from its card. The result is theirs.');
    if (scheduledRun) parts.push('[scheduled] A task the user scheduled ran this command, in a window on their machine. The result is theirs.');
    parts.push(...runBlocks(m, describedBy));
    if (m.content) parts.push(m.content);
    return parts.join('\n\n');
  }
  if (m.role !== 'assistant') return m.content;
  const parts = [];
  if (thinking && m.thinking) parts.push(`[reasoning]\n${m.thinking}\n[/reasoning]`);
  if (m.content) parts.push(disarm(m.content));
  return parts.join('\n\n');
}

/**
 * The `[ran]` blocks for a line's runs.
 *
 * A run somebody collapsed says what it established, in place of what it
 * printed, and is marked as compacted rather than passed off as the whole
 * record — a model that cannot tell a summary from an output answers about the
 * wrong thing. A group covering three hundred runs says its piece **once**:
 * repeating it per run would rebuild the wall it was written to replace.
 */
function runBlocks(m, describedBy) {
  const parts = [];
  const spoken = new Set();
  for (const run of m.tools ?? []) {
    if (run.compactId) {
      const group = describedBy?.(run);
      if (group?.summary) {
        if (spoken.has(group.id)) continue;
        spoken.add(group.id);
        const count = (m.tools ?? []).filter((r) => r.compactId === group.id).length;
        const many = count > 1 ? `, ${count} commands` : '';
        parts.push(`[ran, compacted${many}] ${group.summary}\n[/ran]`);
        continue;
      }
    }
    const lines = [`[ran] ${run.command}`];
    if (run.purpose) lines.push(`[why] ${run.purpose}`);
    if (run.status) lines.push(`[result] ${run.status}`);
    else if (m.role === 'user') lines.push('[result] Still running');
    if (run.output) lines.push('[output]', run.output);
    // Stated on the wire too. A model that cannot tell a clipped output from a
    // short one will read four thousand characters of a build log as the whole
    // of it and answer about the wrong end.
    if (run.clipped) lines.push(`[note] ${run.clipped.toLocaleString()} characters of this run were not kept`);
    parts.push(`${lines.join('\n')}\n[/ran]`);
  }
  return parts;
}

/** A reply's arrivals (D478) in its record, as the agent's `wire.js` writes them. */
function arrivalBlocks(m) {
  return (Array.isArray(m.arrived) ? m.arrived : []).map((a) => {
    if (a.kind === 'steer') return `[steer] The user said this while the reply was being worked on, at round ${a.round ?? '?'}:\n${a.text ?? ''}\n[/steer]`;
    // An agent's note (D487): its own words, not the user's, and not its answer.
    if (a.kind === 'note') return `[note] ${a.agent ?? 'An agent'} sent this while working on its task, at round ${a.round ?? '?'}:\n${a.text ?? ''}\n[/note]`;
    return `[answer] Reached the reply at round ${a.round ?? '?'}:\n${a.text ?? ''}\n[/answer]`;
  });
}

/**
 * AIDA's record of what an assistant line ran, or '' (D456): its `[ran]`
 * blocks under a line saying who wrote them.
 */
function recordOf(m, { describedBy = null } = {}) {
  if (m.role !== 'assistant') return '';
  const blocks = [...runBlocks(m, describedBy), ...arrivalBlocks(m)];
  if (!blocks.length) return '';
  const open = "[record] What AIDA ran for the assistant's reply above, from the real runs. AIDA wrote this; the assistant never writes one.";
  return `${open}\n\n${blocks.join('\n\n')}\n[/record]`;
}

/** Does this text write a command record of its own (D456)? A line that starts with a marker. */
function madeUpRecord(text) {
  return typeof text === 'string'
    && /^[ \t]*\[(?:ran\b[^\]\n]*\]|\/ran\]|output\]|result\]|record\]|\/record\])/m.test(text);
}

/**
 * A reply's prose with any record it wrote itself taken out (D456). Kept on
 * disk and on screen as written; only the wire is changed. Sent back whole, a
 * made-up block reads to the next turn exactly like a real one.
 */
function disarm(prose) {
  if (!madeUpRecord(prose)) return prose;
  return prose.replace(
    /^[ \t]*\[(?:ran\b[^\]\n]*|record)\][\s\S]*?(?:^[ \t]*\[\/(?:ran|record)\][ \t]*$|(?![\s\S]))/gm,
    '(AIDA removed a command record the assistant wrote itself here. Nothing was run for it.)',
  ).replace(/^([ \t]*)\[(\/ran|output|result|record|\/record)\]/gm, '$1($2)');
}

/** A user line with AIDA's record in front of it. */
/** The model this conversation is on, which a reply's kept rounds go back to (D463). */
function wireBinding() {
  return session?.provider ? { provider: session.provider, model: session.model ?? null } : null;
}

/** An assistant line's blocks with any command record it wrote itself taken out (D456). */
function disarmBlocks(content) {
  if (typeof content === 'string') return disarm(content);
  if (!Array.isArray(content)) return content;
  // Claude's text blocks, and Gemini's parts, which carry text with no type.
  return content.map((b) => ((b?.type === 'text' || (b && b.type === undefined)) && typeof b.text === 'string' ? { ...b, text: disarm(b.text) } : b));
}

function withRecord(content, record) {
  if (Array.isArray(content)) return [{ type: 'text', text: record }, ...content];
  return typeof content === 'string' && content ? `${record}\n\n${content}` : record;
}

/**
 * The transcript as a provider sees it: role and content, and nothing else.
 *
 * The panel keeps `id`, `model`, `at`, `rounds`, `thinking` and `tools` on a
 * message so a reopened conversation can say which line it is, who wrote it,
 * when, how long it took and what it ran. A provider has no use for any of that, and sending fields an
 * adapter does not expect is how a strict vendor starts rejecting turns for a
 * reason nobody can see.
 *
 * What a reply ran leads the user line after it, as AIDA's record (D456). A
 * reply that ran things and said nothing is not sent — an assistant message
 * with no content is a 400 from the vendor — but its record still is. One left
 * at the end, with no user line after it, is a user line of its own.
 */
function forWire(list, { thinking = false, binding = wireBinding(), ends = null, owners = null, applied = typeof session === 'undefined' ? null : session?.applied ?? null } = {}) {
  // Which record describes each collapsed run. Indexed once for the whole
  // list rather than searched per run: a turn can carry hundreds of runs, and
  // a scan inside the map is the shape that stops working at exactly the
  // scale collapsing exists for.
  // A collapsed run's description goes on the wire from the next compaction
  // on (D464): sent before it, it would change a line already sent, and the
  // cache with it. The groups up to the last one covering lines, or up to the
  // last record when the waiting changes were applied (D469), the later.
  const covering = compactions.reduce((at, g, i) => (Array.isArray(g?.covers) && g.covers.length ? i : at), -1);
  const through = applied?.through ? compactions.findIndex((g) => g?.id === applied.through) : -1;
  const lastCover = Math.max(covering, through);
  const byId = new Map(compactions.filter((g, i) => i <= lastCover).map((g) => [g.id, g]));
  const describedBy = (run) => byId.get(run.compactId) ?? null;
  const out = [];
  let pending = [];
  // Which message each line sent ends with (D468), into `ends` when asked, as
  // `carryRecords` does in wire.js: a compaction that finished only its first
  // lines covers up to there. A record rides on the line after its reply.
  // And whose own words each line carries (D472), into `owners`.
  const ended = (id, own = id) => {
    if (ends) ends.push(id ?? null);
    if (owners) owners.push(own ?? null);
  };
  let last = null;
  for (const m of list) {
    // A scheduled ping's or command's line (D394): shown, never sent.
    if (m.aside) continue;
    // A turn that said nothing *and* ran nothing.
    if (m.role === 'assistant' && !m.content && !m.tools?.length) continue;
    last = m.id ?? null;
    // A reply whose rounds were kept as sent goes back as them (D463): only to
    // the model that sent them, and never to a compaction.
    if (m.role === 'assistant' && !thinking && Array.isArray(m.sent) && m.sent.length
      && binding?.provider && m.provider === binding.provider && m.model === binding.model) {
      m.sent.forEach((line, i) => {
        out.push({ role: line.role, content: line.role === 'assistant' ? disarmBlocks(line.content) : line.content });
        ended(i === m.sent.length - 1 ? last : null, last);
      });
      continue;
    }
    if (m.role === 'assistant') {
      const record = recordOf(m, { describedBy });
      if (record) pending.push(record);
      const content = withEvidence(m, { thinking, describedBy });
      if (content) { out.push({ role: 'assistant', content }); ended(record ? null : last, last); }
      continue;
    }
    const content = withEvidence(m, { thinking, describedBy });
    // The records first, then the line's own update (D462), then its words.
    // An update from before the last Apply is not sent (D471).
    const stale = Number.isFinite(applied?.at) && Number.isFinite(m.at) && m.at <= applied.at;
    const lead = [...pending, ...(typeof m.update === 'string' && m.update && !stale ? [m.update] : [])];
    out.push({ role: m.role, content: lead.length ? withRecord(content, lead.join('\n\n')) : content });
    ended(last);
    pending = [];
  }
  if (pending.length) { out.push({ role: 'user', content: pending.join('\n\n') }); ended(last); }
  return out;
}

/**
 * The last question asked, as it is stored (D234).
 *
 * Sent with a turn so the agent can write it down itself. Three fields and no
 * more: what it is, what it says, and when it was asked. `role` is the
 * agent's to set, because a panel naming the role of a line it is asking to
 * have written is a panel that can write an assistant line.
 */
function storedQuestion(list) {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i];
    // A rerun or scheduled command's line is the person's, but it is not a
    // question (D318, D321).
    if (m?.role === 'user' && !userCommandLine(m)) return { id: m.id, content: m.content, at: m.at, ...(m.continued === true ? { continued: true } : {}) };
  }
  return undefined;
}

/**
 * Tie a drawn turn to the message it draws, which is what Branch cuts at.
 *
 * The id rather than the index. An index was right while the array was the
 * conversation; it is a position in an archive that gets trimmed from the front
 * at 2,000 messages, and a button holding a stale one cuts somewhere else
 * without ever saying so.
 */
function markTurn(wrap, index) {
  const id = messages[index]?.id;
  if (!id) return;
  wrap.dataset.msg = id;
  wrap.querySelector('.turn-actions')?.classList.add('has-branch');
}

/**
 * Say something on a button for a moment, then give it its name back.
 *
 * Its name is kept from the first flash and the timer restarts (D497): a
 * second press while it still said "Copied" took "Copied" as its name, and
 * it said so for good.
 */
const flashes = new WeakMap();
function flash(button, text) {
  const was = flashes.get(button);
  if (was) clearTimeout(was.timer);
  const name = was ? was.name : button.textContent;
  button.textContent = text;
  const timer = setTimeout(() => {
    flashes.delete(button);
    button.textContent = name;
  }, 1_200);
  flashes.set(button, { name, timer });
}

/**
 * Put a message in the composer as a quote, with the caret below it.
 *
 * The whole message, not a truncated one. It is redundant as *context* — the
 * model already has this message in the transcript — so what the quote is for
 * is saying which part you mean, and a silent ellipsis through the middle of
 * that defeats the point. A quote that turns out to be longer than you wanted
 * is a cost you can see and delete; one that was cut before you saw it is text
 * you have to go back up the transcript to recover.
 */
function quoteInComposer(text) {
  const input = el('input');
  if (!input) return;
  const quoted = text.split('\n').map((line) => `> ${line}`).join('\n');
  // A blank line between the quote and the caret, for the same reason
  // attaching a tab leaves one: what you are about to write is not part of the
  // thing you are quoting.
  const head = `${quoted}\n\n`;
  input.value = head + input.value;
  input.dispatchEvent(new Event('input'));
  input.focus();
  input.setSelectionRange(head.length, head.length);
}

/**
 * Fork the conversation at a message.
 *
 * The new one carries the transcript up to and including that message, and the
 * short-term memory with it — a session that was compacted keeps what the
 * summary knew, or the branch would start out having forgotten the first half
 * of its own history ([D114](../../SUMMARIZE.md#d114)).
 *
 * The original is left exactly as it was. That is the whole point: branching is
 * for trying a second answer to a question you have already asked, without
 * losing the first.
 */
async function branchFrom(id) {
  const cut = messages.findIndex((m) => m.id === id);
  if (cut < 0) return;
  const upto = messages.slice(0, cut + 1);
  if (upto.length === 0) return;
  /*
   * The compactions the branch inherits: the ones whose lines it actually
   * carries.
   *
   * A group half inside the cut would be a summary standing for messages that
   * are also sitting there in full, which is the one thing the archive exists to
   * make impossible. A group whose lines were trimmed off the front of the
   * archive is dropped by the same rule — its summary still reaches the model,
   * because `shortMemory` travels with the branch below.
   */
  const carried = new Set(upto.map((m) => m.id));
  // A run record comes along when a carried run points at it. Read off the
  // runs rather than off the record, which is the only direction the link is
  // written in — and the reason a branch cannot leave one dangling.
  const pointedAt = new Set(upto.flatMap((m) => (m.tools ?? []).map((run) => run.compactId).filter(Boolean)));
  const groups = compactions.filter((g) => (g.kind === 'run'
    ? pointedAt.has(g.id)
    : g.covers.every((c) => carried.has(c))));

  const created = await send(MSG.SESSION_NEW, {});
  if (!created.ok) {
    showError(el('notice'), `Could not branch: ${explainReply(created)}`, { toggleHidden: true });
    return;
  }

  const from = session?.title?.trim();
  const patch = await send(MSG.SESSION_PATCH, {
    id: created.data.id,
    messages: upto,
    // Its pictures are links to this conversation's (D483): filled from here.
    ...(session?.id ? { picturesFrom: session.id } : {}),
    ...(groups.length ? { compactions: groups } : {}),
    ...(conversationSummary ? { shortMemory: conversationSummary } : {}),
    // Named after where it came from, so the picker does not fill with
    // conversations that all open with the same first line. Left unset when the
    // source has no name of its own — the agent titles it from the transcript,
    // which beats "(branch)" attached to nothing.
    ...(from ? { title: `${from.slice(0, 40)} — branch` } : {}),
  });
  if (!patch.ok) {
    showError(el('notice'), `Could not branch: ${explainReply(patch)}`, { toggleHidden: true });
    return;
  }

  await loadSessions({ prefer: created.data.id });
  setChatSection('conversation');
  focusChatEntry();
}

function setToolStatus(card, text, kind = '') {
  let node = card.querySelector('.tool-status');
  if (!node) {
    node = document.createElement('div');
    node.className = 'tool-status';
    card.append(node);
  }
  node.dataset.kind = kind;
  // A tool card lives in the transcript forever, so a failure on one is the
  // longest-lived message the panel produces. `error` and `denied` are the two
  // states worth clearing; the rest — running, done — are facts about the turn
  // and are not errors to dismiss.
  if (kind === 'error' || kind === 'denied') showError(node, text);
  else node.textContent = text;
  // The folded line carries the status, so it has to hear about it.
  refreshToolSummary(card);
}

function scroll() {
  // Only auto-scroll when already near the bottom; yanking the view away
  // while someone is reading earlier output is worse than not following.
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
  if (nearBottom) log.scrollTop = log.scrollHeight;
}

/**
 * The catch-up scroll.
 *
 * `scroll()` stops following the moment you have scrolled up mid-reply, and it
 * should — being pulled away from what you are reading is worse than falling
 * behind. But that leaves the view stranded in the middle of the transcript
 * when the reply lands, with the end of it, the part you were waiting for, off
 * screen and nothing saying so.
 *
 * So at every boundary — each tool round and the final reply — the transcript
 * goes to the end, *unless* the reader has touched it in the last ten seconds.
 * A scroll of your own buys ten seconds of being left alone; after that the
 * view follows again. Nothing waits: an answer that lands while you are idle is
 * on screen immediately, which is the case the whole mechanism exists for.
 *
 * It watches for *input*, not for `scroll`: the panel's own scrolling raises
 * `scroll` too, so a clock kept that way would be reset by the very movement it
 * is meant to allow, and the catch-up would never once fire.
 *
 * **Anywhere in the panel, not only the transcript.** Somebody scrolling,
 * clicking or typing is somebody using the panel, and moving the transcript
 * under them while they do is the thing this exists to prevent, whether their
 * hand is on the log, the rails, the model picker or the message box. It used
 * to listen on the transcript's wrapper alone.
 *
 * Capture phase, so the clock is set *before* any handler runs. Send is itself
 * a click or an Enter, and it clears the clock (`readerSent`) so the reply is
 * followed from its first word; heard in the bubble phase, the same keystroke
 * would set the clock again afterwards and hold the reply off for ten seconds.
 */
const READER_GRACE_MS = 10_000;
const READER_INPUT = ['wheel', 'pointerdown', 'touchstart', 'keydown'];
/*
 * A hand on the mouse, or a finger dragging, is somebody present too (D260).
 *
 * Only the four above used to count, each once as it began: a click, a touch
 * or a drag of the scrollbar started ten seconds of grace from the moment the
 * button went down, and dragging a selection or a scrollbar, or reading with
 * the pointer resting on the page and nudging it, bought nothing more.
 */
const READER_MOTION = ['pointermove', 'touchmove'];
// -Infinity, not 0: a panel just opened has no reader to defer to, and
// `performance.now()` starts near zero, so 0 would count as "just scrolled".
let lastReaderMove = -Infinity;
/**
 * The reader has gone up into turns they loaded and has not come back down
 * (D419). While it holds, nothing scrolls the transcript for them — not a
 * reply arriving, not another device, not a rebuild — because each of those
 * used to carry the view back to the end, away from the history just loaded.
 * Over when they reach the end themselves, press the end dot, send, or open
 * another conversation.
 */
let readingEarlier = false;

/**
 * Whether a movement event is a person moving (D260).
 *
 * Chrome sends a `pointermove` of its own when the page scrolls under a
 * pointer that is standing still, to update what is hovered — and the panel's
 * own scrolling would then reset the clock it is waiting on, which is the
 * `scroll` trap all over again: the catch-up would never once fire. Those
 * carry no movement, so a move counts only when it moved. A touch drag has no
 * such imitation and always counts.
 */
function isReaderMotion(event) {
  if (event.isTrusted === false) return false;
  if (event.type === 'touchmove') return true;
  return (event.movementX ?? 0) !== 0 || (event.movementY ?? 0) !== 0;
}

for (const type of READER_INPUT) {
  document.addEventListener(
    type,
    () => { lastReaderMove = performance.now(); },
    { passive: true, capture: true },
  );
}
for (const type of READER_MOTION) {
  document.addEventListener(
    type,
    (event) => { if (isReaderMotion(event)) lastReaderMove = performance.now(); },
    { passive: true, capture: true },
  );
}

/**
 * Text highlighted in the transcript (D260).
 *
 * While something there is selected nothing moves the transcript, however
 * long ago the last input was: a selection is somebody about to copy, or
 * reading what they marked, and a scroll carries it off screen. Clicking
 * anywhere clears it, and that click is input, so following resumes ten
 * seconds later like after any other.
 */
function selectingInLog() {
  const selection = document.getSelection?.();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
  return log.contains(selection.anchorNode) || log.contains(selection.focusNode);
}

/**
 * You sent something, so you are waiting for the answer and not reading.
 *
 * Clears the clock and goes to the end at once: the message you just wrote is
 * the latest thing, and what follows it is what you asked for.
 */
function readerSent() {
  lastReaderMove = -Infinity;
  readingEarlier = false;
  log.scrollTop = log.scrollHeight;
}

/**
 * Where a running turn is, once you have left it alone for ten seconds.
 *
 * Every event of a turn already follows it, but an idle reader who scrolled
 * up during a long command would otherwise stay up there until the next event
 * arrived, which for a quiet model can be a minute. So the working line's
 * one-second tick asks as well, and once the grace is over and the view is
 * behind, it glides to the end.
 */
function keepUp() {
  if (!readerIsAway()) return;
  if (log.scrollHeight - log.scrollTop - log.clientHeight <= 2) return;
  log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' });
}

/**
 * Go to what another device just said: now if you are idle, or once you are.
 *
 * A sync is very often *caused* by you: a tap, a key or a wheel on this panel
 * is what wakes it and asks the agent what it missed. That same input starts
 * the ten-second grace, so a catch-up that only asked "are you idle?" at the
 * moment of the draw would answer no for the very sync you just prompted, and
 * never ask again. So it waits the rest of the grace out and asks then, and
 * waits again if you moved in the meantime.
 */
let catchUpTimer = null;

function catchUpSoon() {
  clearTimeout(catchUpTimer);
  catchUpTimer = null;
  const left = READER_GRACE_MS - (performance.now() - lastReaderMove);
  // Held while text is selected, and asked again rather than dropped: nothing
  // else would bring this catch-up back once the selection is let go (D260).
  if (left <= 0 && selectingInLog()) {
    catchUpTimer = setTimeout(catchUpSoon, 1_000);
    return;
  }
  if (left <= 0) {
    keepUp();
    return;
  }
  catchUpTimer = setTimeout(catchUpSoon, left + 50);
}

/**
 * Whether the reader has left the transcript alone long enough to move it.
 *
 * The one condition both automatic scrolls answer to, in one place so they
 * cannot drift: `catchUp()` asks it at a boundary, `follow()` asks it on every
 * chunk of a command that is still running. Asking the *clock* rather than the
 * *position* is the whole point — see `follow()`.
 */
function readerIsAway() {
  // Up in turns they loaded: nothing carries them back down (D419).
  if (readingEarlier) return false;
  if (selectingInLog()) return false;
  return performance.now() - lastReaderMove >= READER_GRACE_MS;
}

function catchUp() {
  if (!readerIsAway()) return;
  // Smooth, so it reads as the transcript following you rather than as a jump
  // with no cause.
  log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' });
}

/**
 * Stay at the end of output that is still arriving.
 *
 * `scroll()` follows by *position* — it moves only while the view is already
 * within 120px of the bottom — and that is the wrong question to ask about a
 * running command, because the thing being measured is the thing just
 * appended. Measured, with `scroll()` lifted out of this file and driven
 * against a scroller pinned to the bottom: at 119px of new content per write
 * it followed 10 times out of 10, and at 120px it followed **zero** times out
 * of 10 and finished 1,200px below the fold. A single chunk of build log
 * clears that on its first line, and nothing re-arms it — `scroll()` holds no
 * state, so the rest of the command plays out off screen.
 *
 * So this asks what `catchUp()` asks: has the reader touched anything in the
 * last ten seconds. Scrolling up buys ten seconds of being left alone and the
 * clock restarts on every wheel, drag or key; after that the view goes back to
 * the end, which is where a command that is still printing actually is.
 *
 * **Instant, where `catchUp()` is smooth**, and that is not a style choice. A
 * smooth scroll is an animation of a few hundred milliseconds towards a target
 * the next chunk has already invalidated, so output arriving faster than the
 * animation never reaches the bottom at all — it slides forever behind itself.
 * A boundary is a single jump and deserves the animation; a stream is not.
 */
function follow() {
  if (readerIsAway()) log.scrollTop = log.scrollHeight;
}

/* ---------- the rails beside the transcript ---------- */

/**
 * How much of a line the hover balloon shows.
 *
 * The balloon is a tooltip, not a reader: it floats over the transcript, so a
 * long one hides the very thing you are scrolling through to find. Enough to
 * recognise something you have read once, and then an ellipsis — the whole
 * text is two pixels away in the transcript itself, which is where reading it
 * belongs.
 */
const PROMPT_TIP_MAX = 90;

/**
 * Dot geometry, in the order a rail will try it.
 *
 * `[size, gap]`, loosest first. A rail that scrolled would clip the balloons it
 * exists to show — see `.prompt-rail` — so a long conversation is absorbed by
 * tightening rather than by adding a scrollbar.
 */
const RAIL_STEPS = [[6, 6], [6, 3], [4, 3], [4, 2]];
/** A rail's own vertical padding, which the fitting has to account for. */
const RAIL_PAD = 2;
/**
 * How close to the foot of the transcript still counts as being there.
 *
 * Not zero: a scroller lands on fractional pixels at some zoom levels and on
 * a display that is not at 1x, and an end dot that went dark while the last
 * line was plainly on screen would be reporting the opposite of what you can
 * see — the same rule the stop dots follow.
 */
const AT_BOTTOM_PX = 4;

/**
 * The two rails, one down each edge of the transcript.
 *
 * Yours on the right, in the order you asked; AIDA's on the left, in the order
 * it answered. One set of machinery draws both, because the fitting, the
 * three-state colouring and the pinned selection are all subtle enough that a
 * second copy would drift from this one within a month. What differs is four
 * fields, and every one of them is a difference you can see on screen.
 *
 * `goTo` is the field that is not cosmetic. A question is short, so the thing
 * to scroll to is the question. An answer is a header, then the reasoning,
 * then however many commands it took, and only *then* what it found — so
 * landing on the top of an assistant turn is landing on the work rather than
 * on the result. AIDA's dots go to the answer.
 *
 * `stops` reads the DOM rather than `messages`, because the two disagree on
 * purpose: `messages` is what gets sent, and the log also holds notes, tool
 * cards and errors. A rail marks positions *on screen*, so the elements on
 * screen are the honest source. It also means a compaction that rewrites the
 * log leaves nothing to keep in sync.
 */
/**
 * One exchange: a question, and everything that answered it.
 *
 * A group runs from a user turn to the next user turn. That boundary is
 * chosen because it is the only one that means the same thing live and on a
 * reread, and the two are laid out quite differently: while a turn is running
 * each round appends its own assistant turn with the cards *between* them,
 * and a reopened conversation draws the whole reply as one turn with every
 * card *inside* it. Anchoring on the assistant turn would therefore follow a
 * round live and a whole answer on a reread - the same scroll position
 * showing two different sets of commands.
 */
function exchanges() {
  const groups = [];
  for (const node of log.children) {
    if (node.id === 'empty') continue;
    const asked = node.classList.contains('turn') && node.classList.contains('user');
    if (asked || groups.length === 0) groups.push([node]);
    else groups.at(-1).push(node);
  }
  return groups;
}

/**
 * The exchange you are looking at: the one with the most of itself on screen.
 *
 * Overlap rather than "starts inside the view", for the reason the dots are
 * coloured that way - a long tool run whose top has scrolled past the top
 * edge is still the thing you are reading, and an exchange that stopped
 * counting the moment its first line left would hand the column to whatever
 * came next while you were still in the middle of it.
 */
function exchangeInView() {
  const view = log.getBoundingClientRect();
  let best = [];
  let most = 0;
  for (const group of exchanges()) {
    let overlap = 0;
    for (const node of group) {
      const box = node.getBoundingClientRect();
      overlap += Math.max(0, Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top));
    }
    if (overlap > most) { most = overlap; best = group; }
  }
  return best;
}

/**
 * Every command card in one exchange.
 *
 * Both placements, because both happen: a card drawn live is a sibling in
 * the log, and one drawn from the record is a child of the turn that ran it.
 */
function toolCardsIn(group) {
  const cards = [];
  for (const node of group) {
    if (node.matches?.('.tool, .tool-collapsed')) cards.push(node);
    cards.push(...node.querySelectorAll('.tool, .tool-collapsed'));
  }
  return cards;
}

/**
 * The reasoning that produced one command, if any of it belongs to that command.
 *
 * Findable at all because of [D172](../../SUMMARIZE.md#d172): each round now
 * reasons in a block of its own, drawn in the turn that round created, which is
 * directly above the card it produced. Walking back from the card to the
 * nearest block - without crossing another command, or leaving the exchange -
 * lands on the working for *this* command rather than the one before it.
 *
 * **A merged block is nobody's in particular.** On a reread the whole reply is
 * one turn holding one `thinking` string above every card, because that is the
 * shape the record still keeps. Handing it to each dot in turn would put the
 * same paragraph on all of them, and a column of identical labels cannot tell
 * you which command is which - strictly worse than the commands it replaced. So
 * a shared block names a dot only where the turn ran a single command, and
 * otherwise this answers `null` and the caller falls back to the command.
 */
function reasoningFor(card) {
  for (let n = card.previousElementSibling; n; n = n.previousElementSibling) {
    // Another command's card, or the question that started the exchange.
    // Anything past either belongs to a different round.
    if (n.matches?.('.tool, .tool-collapsed') || n.classList?.contains('user')) break;
    // In the turn's box, the block right before a card is the round's own
    // reasoning, put there for the command it produced.
    if (n.classList?.contains('thinking') && n.parentElement?.classList?.contains('tool-group-body')) {
      return n.querySelector(':scope > div')?.textContent ?? null;
    }
    // A block that is a direct sibling: the card was drawn from the record,
    // into a turn holding one block for the whole reply. Tested *before* the
    // descendant search below, because `querySelector('.thinking div')` called
    // on the block itself still matches its own body - so the merged block
    // reached the first card of a reread and no other, which is the worst of
    // both answers.
    if (n.classList?.contains('thinking')) break;
    // A block *inside* a preceding turn: that turn is one round, so this is
    // that round's working and the card below it is what the round produced.
    const own = n.querySelector?.('.thinking div');
    if (own) return own.textContent ?? null;
  }

  const owner = card.closest?.('.turn');
  if (!owner) return null;
  // One command in the turn makes the turn's working that command's working.
  // More than one and it is the reply's, not this card's.
  if (owner.querySelectorAll('.tool, .tool-collapsed').length > 1) return null;
  return owner.querySelector('.thinking div')?.textContent ?? null;
}


const RAILS = [
  {
    /*
     * The commands of the exchange you are reading, and only those.
     *
     * The other two columns span the whole conversation and never change
     * shape as you scroll. This one is scoped on purpose: a turn that ran
     * forty commands is a screenful of cards you cannot navigate, and a
     * column holding every command in the conversation would be a thousand
     * dots answering a question nobody asked. So the subject follows the
     * reader, and the answers rail beside it stays put - which is what makes
     * the pair legible: one column says where you are in the conversation,
     * the other says where you are inside the turn.
     */
    id: 'toolRail',
    stops: () => toolCardsIn(exchangeInView()),
    // The card, not something inside it. A command is short and its output
    // is under it, so the top of the card is the thing to land on.
    goTo: (node) => node,
    balloon: 'right',
    blank: '(command)',
    /*
     * The working first, the command second.
     *
     * A command answers "what ran"; the reasoning answers "why", which is the
     * question you are scrolling a long run to settle - and the card under the
     * dot already shows the command verbatim, so a balloon repeating it says
     * nothing the destination does not. Where a round reached for the shell
     * without reasoning first there is nothing to show, and the command is
     * then the only thing the dot can honestly be called.
     *
     * A collapsed group has no command line of its own and reads out its
     * summary, which is the same trade one level up.
     */
    label: (node) => reasoningFor(node)?.trim()
      || node.querySelector('.tool-cmd')?.textContent
      || node.textContent,
    /*
     * No end dot.
     *
     * The end dot means "the newest line in the conversation", and this
     * column is not about the conversation - it is about one exchange, which
     * is usually not the last one. A dot at the foot of it would jump you out
     * of the very thing the column is describing, and take the column with
     * it.
     */
    end: false,
  },
  {
    id: 'promptRail',
    stops: () => [...log.querySelectorAll('.turn.user')],
    goTo: (node) => node,
    // Drawn away from the edge the rail sits on, or a balloon opens off the
    // side of a 345px panel.
    balloon: 'left',
    blank: '(empty prompt)',
  },
  {
    id: 'aidaRail',
    /*
     * An answer, not a turn that has begun.
     *
     * Live, a turn's first bubble exists before the model has said anything
     * into it — and while the model runs commands it may never say anything
     * into it at all. A dot for that is a dot that goes to a blank line, so a
     * bubble with no words in it is not a stop yet. It becomes one when there
     * are words, at the next redraw.
     */
    stops: () => [...log.querySelectorAll('.turn.assistant')]
      .filter((node) => bubbleText(node.querySelector('.bubble')).trim()),
    goTo: (node) => node.querySelector('.bubble') ?? node,
    balloon: 'right',
    blank: '(no reply yet)',
  },
];

/** One line, capped. Newlines become spaces: a balloon is a single run of text. */
function promptTip(text, blank = '(empty prompt)') {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return blank;
  return flat.length > PROMPT_TIP_MAX ? `${flat.slice(0, PROMPT_TIP_MAX - 1)}…` : flat;
}

/**
 * Which exchange the commands column is currently drawn for.
 *
 * Held so scrolling can ask "has the subject changed" cheaply. Redrawing on
 * every scroll event would be correct and unusable: `renderRail` replaces the
 * column's children, so a dot under the pointer would lose its balloon and a
 * focused one its focus, sixty times a second.
 */
let toolAnchor = null;
let toolSyncQueued = false;

/**
 * Point the commands column at whatever is on screen now.
 *
 * On a frame rather than on the event: this reads a box per log child, and a
 * long conversation has hundreds. One read per frame is a reflow the scroll
 * was going to cost anyway; one per event is the same work several times over
 * for an answer that cannot have changed in between.
 */
function syncToolRail() {
  if (toolSyncQueued) return;
  toolSyncQueued = true;
  requestAnimationFrame(() => {
    toolSyncQueued = false;
    const spec = RAILS.find((r) => r.id === 'toolRail');
    if (!spec) return;
    const head = exchangeInView()[0] ?? null;
    // Same exchange, same commands. Leaving the column alone is not an
    // optimisation here so much as the behaviour: a redraw would drop the
    // filled dot marking where you are, which is the one thing scrolling
    // through a long run is for.
    if (head === toolAnchor) return;
    toolAnchor = head;
    renderRail(spec);
  });
}

/** Every rail, from scratch. Called wherever the shape of the log can change. */
/* ---------- Transcript: magnify ---------- */

/** The steps − and + move through, as a browser's own zoom does. */
const LOG_ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
let logZoom = 1;

/** The next step from `zoom` in `direction` (+1 or −1), or the same one at an end. */
function nextLogZoom(zoom, direction) {
  const at = LOG_ZOOMS.findIndex((z) => z >= zoom - 1e-9);
  const index = at === -1 ? LOG_ZOOMS.length - 1 : at;
  const next = index + direction;
  return LOG_ZOOMS[Math.min(LOG_ZOOMS.length - 1, Math.max(0, next))];
}

/**
 * Keep the reader's place across a zoom. The one scroll the magnifier makes,
 * and only ever on the reader's own input, so it cannot fight the poll.
 */
function holdLogPlace(top) {
  log.scrollTop = top;
}

/**
 * Magnify the transcript: the text gets larger and wraps to the panel's width,
 * as reading glasses would want it — no line wider than the panel, nothing to
 * pan across (D305). It used to hold each line at its 100% width, which made
 * a magnified transcript a strip to drag sideways through.
 *
 * Whatever is in the middle of the view stays in the middle, by height:
 * zooming about the top would throw away your place.
 */
function setLogZoom(next) {
  const zoom = Math.min(LOG_ZOOMS.at(-1), Math.max(LOG_ZOOMS[0], next));
  if (zoom === logZoom) return;
  const midY = (log.scrollTop + log.clientHeight / 2) / Math.max(1, log.scrollHeight);
  logZoom = zoom;
  log.style.setProperty('--log-zoom', String(zoom));
  log.classList.toggle('is-zoomed', zoom !== 1);
  holdLogPlace(midY * log.scrollHeight - log.clientHeight / 2);
  renderLogZoom();
  renderRails();
}

function renderLogZoom() {
  const reset = el('logZoomReset');
  if (reset) reset.textContent = `${Math.round(logZoom * 100)}%`;
  if (el('logZoomOut')) el('logZoomOut').disabled = logZoom <= LOG_ZOOMS[0];
  if (el('logZoomIn')) el('logZoomIn').disabled = logZoom >= LOG_ZOOMS.at(-1);
}

el('logZoomIn')?.addEventListener('click', () => setLogZoom(nextLogZoom(logZoom, 1)));
el('logZoomOut')?.addEventListener('click', () => setLogZoom(nextLogZoom(logZoom, -1)));
el('logZoomReset')?.addEventListener('click', () => setLogZoom(1));

/*
 * Ctrl or ⌘ with the wheel — which is also what a trackpad pinch sends —
 * zooms the transcript rather than the whole panel. Summed to a threshold, or
 * one pinch would race from one end of the steps to the other.
 */
let zoomWheel = 0;
log.addEventListener('wheel', (event) => {
  if (!event.ctrlKey && !event.metaKey) return;
  event.preventDefault();
  zoomWheel += event.deltaY;
  if (Math.abs(zoomWheel) < 40) return;
  setLogZoom(nextLogZoom(logZoom, zoomWheel < 0 ? 1 : -1));
  zoomWheel = 0;
}, { passive: false });
renderLogZoom();

function renderRails() {
  // Read before the rails are built, so the commands column and the anchor it
  // is recorded under are decided in the same pass.
  toolAnchor = exchangeInView()[0] ?? null;
  for (const spec of RAILS) renderRail(spec);
}

/** Both rails, recoloured. Called wherever the *view* of the log can change. */
function paintRails() {
  for (const spec of RAILS) paintRail(spec);
}

/**
 * Redraw one rail's dots.
 *
 * The stops are kept on the spec rather than re-derived when painting. What
 * counts as a stop can change between the two — an assistant turn with nothing
 * in its bubble yet is not an answer, and it becomes one mid-stream — and a
 * paint that re-queried would colour dot *i* by whatever is now stop *i*,
 * shifting every mark in the rail by one.
 */
function renderRail(spec) {
  const rail = el(spec.id);
  if (!rail) return;
  const stops = spec.stops();
  spec.shown = stops;
  rail.replaceChildren();
  /*
   * Shown for any conversation that has anything in it.
   *
   * The old rule hid a rail below two dots, because one dot is not a rail —
   * it points at the only thing there is. That was right while every dot was
   * a message. The end dot is not a message: it goes to the newest line,
   * which is somewhere else from wherever you are the moment there is
   * anything to scroll. So both columns arrive with the first turn and stay,
   * rather than appearing on the second answer and shifting the transcript
   * sideways as they do.
   *
   * The test is the log's contents rather than its turns, because the two
   * come apart: a conversation whose messages are all behind a compaction
   * has a summary, a Show-earlier control and a scrollbar, and not one
   * `.turn` — found by opening one, where a rail keyed to turns went blank
   * beside a transcript you could plainly scroll. The placeholder is the
   * only child that does not count; it is what "nothing here yet" looks
   * like, and it is removed the moment anything arrives.
   */
  rail.hidden = !log.firstElementChild || Boolean(el('empty'));
  if (rail.hidden) return;

  // The end dot counts in the fitting. A rail that filled exactly without it
  // would push it out of its own column.
  layoutRail(rail, stops.length + (spec.end === false ? 0 : 1));
  stops.forEach((node) => {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'prompt-dot';
    // balloon.css draws from `aria-label`, so the tooltip and the accessible
    // name are the same string — a dot whose only label was "prompt 3" would be
    // useless to a screen reader for exactly the reason it is useless to
    // everyone else.
    dot.setAttribute('aria-label', promptTip(
      spec.label ? spec.label(node) : bubbleText(node.querySelector('.bubble')),
      spec.blank,
    ));
    dot.setAttribute('data-balloon-pos', spec.balloon);
    dot.setAttribute('data-balloon-length', 'large');
    dot.addEventListener('click', () => {
      spec.selected = node;
      // Held until the scroll settles. The target is not on screen yet at the
      // moment of the click, and the rule below drops a selection that is out
      // of sight — so without this the mark would be cleared on the first
      // repaint of the journey to it.
      pinSelection(spec);
      const target = spec.goTo(node);
      // Opened before the scroll rather than after it. `goToStop` measures the
      // destination to decide whether to centre it or land on its top, and a
      // card still folded when that measurement is taken is measured at the
      // height of its own summary line — so it would be centred, and then grow
      // downwards off the screen once it opened.
      revealStop(target);
      goToStop(target);
      // The balloon is drawn on `:hover` *and* `:focus`, and clicking a button
      // focuses it — so it stayed up after the pointer had gone. Reading a
      // tooltip for something you have already jumped to is noise over the very
      // text it describes.
      dot.blur();
      paintRail(spec);
    });
    rail.append(dot);
  });
  if (spec.end !== false) rail.append(endDot(spec));
  paintRail(spec);
  // And again after the next layout. This runs during rendering, and a panel
  // that has only just been shown can still report a zero-height scroller —
  // measured: every dot came out dark because nothing can overlap a box with
  // no height. Treating a zero measurement as "not yet" rather than as a value
  // is the same lesson the composer's auto-grow learned.
  requestAnimationFrame(() => paintRail(spec));
}

/**
 * The dot at the foot of a rail: the newest line, from wherever you are.
 *
 * Not a stop, and drawn so it cannot be read as one — a ring under a
 * hairline rather than another disc in the run. Every other dot means "a
 * message is here"; this one means "the end is here", and the two are not
 * the same place: a reply still being written sits below the last dot in the
 * rail, and so does every tool card and note that is not a message at all.
 *
 * On both rails rather than shared between them. The rails are two columns
 * and your hand is already in one of them; a single control on the other
 * side is one you have to cross the transcript to reach.
 */
function endDot(spec) {
  const dot = document.createElement('button');
  dot.type = 'button';
  dot.className = 'prompt-dot is-end';
  dot.setAttribute('aria-label', 'Go to the newest message');
  dot.setAttribute('data-balloon-pos', spec.balloon);
  dot.addEventListener('click', () => {
    // Asked for by hand, so the transcript follows again from here (D419).
    readingEarlier = false;
    // The same scroll `catchUp()` makes, so arriving here by hand and being
    // carried here by a reply land in the same place.
    log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' });
    // A tooltip left open over the newest line, which is the thing you came
    // to read. The stop dots blur for the same reason.
    dot.blur();
  });
  return dot;
}

/**
 * Unfold everything between the log and a stop.
 *
 * The commands column is the one that needs it, and it needs it almost every
 * time. A turn's commands live in a box that is shut once the turn is over
 * (`toolGroup`), a summarised batch is a fold inside that box, and a card
 * read back from the record is folded too — so a dot could scroll you
 * precisely to a line reading "12 commands · all exit 0" and call that
 * arriving. Three folds deep, the thing the dot is named after was not on
 * screen at all.
 *
 * Every `details` on the way up, not just the card: opening the card alone
 * leaves it inside a box that is still shut, which is a fold that is open and
 * invisible — the worst of both. The walk stops at the log because above it
 * are the panel's own sections, whose folds are not this dot's business.
 *
 * **What it opens stays open.** Nothing here folds itself back — the same
 * rule the reasoning blocks settled on in [D239](../../SUMMARIZE.md#d239).
 * A fold that undid itself on the next dot would move the transcript under a
 * reader who had gone somewhere else entirely, and would be the panel
 * overruling a fold the reader may have opened by hand on the way.
 */
function revealStop(node) {
  for (let n = node; n && n !== log; n = n.parentElement) {
    if (n.tagName === 'DETAILS') n.open = true;
  }
  return node;
}

/**
 * Put a stop on screen: centred, unless it is taller than the screen.
 *
 * Centring something longer than the scroller lands you in the middle of it,
 * with its opening already scrolled past. For a question that essentially
 * never happens; for an answer that ran to a page it is the ordinary case, and
 * the top of the answer is what "go to the answer" means.
 */
function goToStop(node) {
  const tall = node.getBoundingClientRect().height > log.clientHeight;
  node.scrollIntoView({ block: tall ? 'start' : 'center', behavior: 'smooth' });
}

/**
 * Fit the dots into a rail's height, tightening until they go in.
 *
 * When even the tightest arrangement overflows — a hundred-prompt conversation
 * in a 345px panel — the rail scrolls. That used to cost the balloons, because
 * a scrolling rail clipped its own tooltips; it does not any more, since
 * nothing in these columns is positioned and the balloon's containing block is
 * the viewport.
 */
function layoutRail(rail, count) {
  // Zero while the Chat tab is on another section: the rail is laid out again
  // on the next turn, and guessing "does not fit" here would drop every
  // balloon in a conversation that has plenty of room.
  const height = rail.clientHeight || log.clientHeight;
  if (!height) return true;
  const room = height - RAIL_PAD * 2;

  for (const [size, gap] of RAIL_STEPS) {
    if (count * size + (count - 1) * gap <= room) {
      rail.style.gap = `${gap}px`;
      rail.classList.toggle('is-dense', size < 6);
      rail.classList.remove('is-crowded');
      return true;
    }
  }
  // Out of room: the rail scrolls rather than letting the last few dots be
  // clipped against the edge of the conversation, which is what it did before
  // this existed — measured at forty prompts, 238px of dots in a 213px rail.
  const [, gap] = RAIL_STEPS.at(-1);
  rail.style.gap = `${gap}px`;
  rail.classList.add('is-dense', 'is-crowded');
  return false;
}

/**
 * Which stop the filled dot marks: the one you last clicked, for as long as it
 * stays on screen.
 *
 * Held on the spec as the element rather than an index, because indices move —
 * a turn arrives, a compaction redraws the log — and a stale index would
 * quietly point the marker at somebody else's line. Per rail, because the two
 * answer different questions and a click in one says nothing about the other.
 *
 * The pin beside it is the same story. A selection made by clicking has to
 * survive the scroll that follows it: the mark is dropped as soon as its stop
 * is out of sight, and at the moment you click a dot for something off screen
 * it *is* out of sight, so the frames between the click and the arrival would
 * clear it before it was ever drawn.
 */
for (const spec of RAILS) {
  spec.selected = null;
  spec.shown = [];
  spec.pinned = false;
  spec.timer = null;
}

/*
 * `scrollend` is the precise signal for lifting a pin, and the timer is the
 * case it does not cover: an element already in view scrolls nowhere, so no
 * `scrollend` ever arrives and the pin would never lift.
 */
function pinSelection(spec) {
  spec.pinned = true;
  clearTimeout(spec.timer);
  spec.timer = setTimeout(() => { spec.pinned = false; }, 1_200);
}

log.addEventListener('scrollend', () => {
  for (const spec of RAILS) {
    spec.pinned = false;
    clearTimeout(spec.timer);
  }
  paintRails();
});

/**
 * Colour one rail's dots: dark off screen, light on screen, filled for the
 * selected one.
 *
 * Visibility is *overlap with the scroller's box*, not "starts inside it" — a
 * long message whose top has scrolled past the top edge is still the thing you
 * are looking at, and a dot that went dark while its own text filled the screen
 * would be reporting the opposite of what you can see.
 *
 * **The mark lasts only while you can see what it marks.** Scroll the selected
 * stop off screen and there is no filled dot at all, which is the honest
 * answer: nothing on screen is the thing you picked. It is a marker for where
 * you are, not a bookmark, and a bookmark left glowing three screens away would
 * claim to be one.
 */
function paintRail(spec) {
  const rail = el(spec.id);
  if (!rail || rail.hidden) return;
  const stops = spec.shown;
  const view = log.getBoundingClientRect();
  const dots = [...rail.children];

  const seen = stops.map((node) => {
    const box = node.getBoundingClientRect();
    return box.bottom > view.top && box.top < view.bottom;
  });

  const at = stops.indexOf(spec.selected);
  // Gone from the transcript, or scrolled out of it. Pinned selections are
  // exempt: they are mid-journey to the very stop they name.
  if (at === -1 || (!seen[at] && !spec.pinned)) spec.selected = null;

  stops.forEach((node, i) => {
    const dot = dots[i];
    if (!dot) return;
    dot.classList.toggle('is-visible', seen[i]);
    dot.classList.toggle('is-selected', node === spec.selected);
  });

  // The end dot is last and is not a stop, so it is painted by the same
  // question asked about a different thing: is what I point at on screen?
  // Lit means you are already at the foot of the transcript.
  const end = dots.at(-1);
  if (end?.classList.contains('is-end')) {
    const left = log.scrollHeight - log.scrollTop - log.clientHeight;
    end.classList.toggle('is-visible', left <= AT_BOTTOM_PX);
  }
}

// Cheap enough for raw scroll events: a handful of `getBoundingClientRect`
// reads and two class toggles each.
log.addEventListener('scroll', () => {
  // The commands column first: it may be about to be rebuilt for a different
  // exchange, and painting the old one is work thrown away.
  syncToolRail();
  paintRails();
}, { passive: true });

/* ---------- errors you can get rid of ---------- */

/**
 * Errors the reader has dismissed, by signature.
 *
 * Needed only for errors that are *re-derived*: a failed Flow run is re-read
 * from `/flow/status` every second, so clearing its message without
 * remembering that would put it straight back and make the button look broken.
 * A one-shot error — "Could not delete" written once in response to a click —
 * needs no entry here; it is simply removed.
 *
 * Keyed by what the error *is* rather than by where it is shown, so a second,
 * different failure in the same place is a new error and appears.
 */
const dismissedErrors = new Set();

/** Whether this exact error has been dismissed and should stay gone. */
const isDismissed = (key) => key != null && dismissedErrors.has(key);

/**
 * Put an error into `host`, with a control that removes it.
 *
 * The one rule this exists to enforce: an error nobody can clear stops being
 * read. A stale "Could not save" sitting under a row that has since saved
 * fine is worse than no message, because it makes the true state unknowable.
 *
 * `key` opts into sticky dismissal for a polled error. Without one the message
 * is removed on click and will return if the same thing fails again — which is
 * right for anything written in response to a gesture.
 */
function showError(host, text, { key = null, onDismiss, toggleHidden = false } = {}) {
  const gone = !text || isDismissed(key);
  host.textContent = '';
  host.classList.remove('has-error');
  // `hidden` is opt-in, because most of these hosts are elements that get
  // repopulated with ordinary content later — a list of tabs, a row's status.
  // Hiding one on an error and leaving it hidden is how an error turns into a
  // blank panel.
  if (toggleHidden) host.hidden = gone;
  if (gone) return false;
  host.classList.add('has-error');

  const message = document.createElement('span');
  message.className = 'error-text';
  message.textContent = text;

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'error-dismiss';
  close.textContent = '×';
  close.title = 'Dismiss';
  close.setAttribute('aria-label', `Dismiss: ${text}`);
  close.addEventListener('click', () => {
    if (key != null) dismissedErrors.add(key);
    host.textContent = '';
    host.classList.remove('has-error');
    if (toggleHidden) host.hidden = true;
    onDismiss?.();
  });

  host.append(message, close);
  return true;
}

/** Let a resolved error show again if it ever recurs. */
function undismiss(key) {
  dismissedErrors.delete(key);
}

function notice(text, action) {
  const box = el('notice');
  showError(box, text, { toggleHidden: true });
  if (action) {
    const btn = document.createElement('button');
    btn.textContent = action.label;
    btn.addEventListener('click', action.onClick);
    // Before the dismiss control: the action is the thing to do about the
    // problem, and dismissing is what you do instead of it.
    box.insertBefore(btn, box.querySelector('.error-dismiss'));
  }
}

function clearNotice() {
  el('notice').hidden = true;
  el('notice').textContent = '';
  el('notice').classList.remove('has-error');
}

/* ---------- streaming ---------- */

/**
 * Whether a turn is in flight.
 *
 * Read by the chat bar as well as the composer. Clear and Compact both rewrite
 * `messages` and empty the log — do that mid-stream and the reply being
 * written lands in a detached node, then `done` pushes an assistant message
 * into the history that was just cleared. The conversation you asked to drop
 * comes back with one orphan turn in it.
 */
let turnInFlight = false;
/**
 * The run the last preview said this conversation's next message is sent in
 * (D469), by conversation; read through `heldRun`. Up here because the rung
 * picker reads it from the first draw.
 */
let previewRun = { id: null, run: null };
/**
 * Conversations with a turn still running, by session id → turn id.
 *
 * The panel can only draw one at a time, but the agent can run several — so
 * this is what lets you leave a turn going in one conversation, work in
 * another, and come back to find it still writing. It is also what the picker
 * marks, because a conversation working with nobody watching and one sitting
 * idle look identical otherwise, which is the silent-stop shape all over again.
 *
 * Not persisted, and it does not need to be: a turn survives the panel, so the
 * way back to one after a reload is to ask the agent, which is what
 * `refreshLiveTurns` does. Rebuilding from the source of truth beats writing
 * this to storage, because storage would go stale the moment a turn ended
 * while the panel was closed — which is precisely the case it exists for.
 */
const liveTurns = new Map();

/**
 * Ask the agent which conversations are still working.
 *
 * Called when the Chat tab opens, before a conversation is chosen, so a panel
 * that has just been opened — or a whole browser that has just been started —
 * finds the turns it left running and can draw them again.
 *
 * Quiet on failure: an agent that is not up yet is the ordinary case at panel
 * load, and it is already reported by everything else on this tab.
 */
async function refreshLiveTurns() {
  const res = await send(MSG.TURNS);
  if (!res.ok) return;
  liveTurns.clear();
  for (const turn of res.data?.turns ?? []) {
    if (!turn.sessionId) continue;
    /*
     * Running, parked, *and* lately finished.
     *
     * The first two are obvious. The third is the one that was missed: a turn
     * that ended while nobody was attached has its answer on the agent and not
     * in the session file, because the panel is what writes a conversation to
     * disk. Attaching to it costs one frame — the stream sends its snapshot
     * and closes — and that frame is what reconciles the answer into the
     * transcript.
     *
     * Only when there is something to reconcile. A turn that said nothing and
     * ran nothing is not worth reopening a conversation for.
     */
    const worthAttaching = turn.state === 'running' || turn.state === 'paused'
      || (turn.finishedAt && (turn.text || turn.runs?.length));
    const working = turn.state === 'running' || turn.state === 'paused';
    if (worthAttaching) liveTurns.set(turn.sessionId, { id: turn.id, working });
  }
}

/**
 * Whether Enter is the only key there is (D280).
 *
 * A phone's keyboard has no Shift+Enter, so "Enter sends" left it no way to
 * write a second line. Where the only pointer is a finger, Enter adds a line
 * and Send sends. A tablet with a trackpad or mouse has a fine pointer too, and
 * most likely a keyboard with it, so it keeps Enter to send.
 */
function enterAddsLine() {
  return matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
}

const COMPOSER_HINT = enterAddsLine()
  ? 'Send sends · Enter adds a line'
  : 'Enter sends · Shift+Enter adds a line';

/**
 * The rate-limit countdown, which outlives the event that started it.
 *
 * One at a time: a turn waits, or it does not. Held at module scope rather
 * than on the turn so that whatever ends the turn — a reply, an error, Stop —
 * can stop the clock without having to find the element again.
 */
let waitTicker = null;
let waitNode = null;

/**
 * The countdown, and what it is counting down to.
 *
 * `lead` because a 502 is not a rate limit and saying so would be a sentence
 * that is untrue about the thing that happened. The clock is the same; what it
 * is waiting on is not, and the reader is owed the difference — one of these
 * clears on its own and the other means something is broken upstream.
 */
function showWait(wrap, ms, { lead = 'Rate limited', tail = '', detail = '' } = {}) {
  clearWait();
  if (!wrap) return;
  waitNode = document.createElement('div');
  waitNode.className = 'turn-wait';
  // The whole message on hover. It can be a sentence from a gateway and the
  // line it sits on is 11px in a 345px panel, so it is offered rather than
  // wrapped across three rows of a transcript.
  if (detail) waitNode.title = detail;
  wrap.append(waitNode);

  const until = Date.now() + ms;
  const draw = () => {
    const left = Math.max(0, Math.round((until - Date.now()) / 1000));
    waitNode.textContent = left > 0
      ? `${lead} — retrying in ${left}s${tail}`
      : `${lead} — retrying now${tail}`;
    // The clock stops at zero and the line stays: the retry may itself be
    // refused, and a counter running into negative numbers says less than a
    // line that admits it is waiting on the server now.
    if (left <= 0) { clearInterval(waitTicker); waitTicker = null; }
  };
  draw();
  waitTicker = setInterval(draw, 1_000);
}

function clearWait() {
  clearInterval(waitTicker);
  waitTicker = null;
  waitNode?.remove();
  waitNode = null;
}

function setBusy(busy) {
  turnInFlight = busy;
  el('send').hidden = busy;
  el('stop').hidden = !busy;
  // Typing goes on while a turn runs: what is sent then is queued (D459).
  if (el('queueSend')) el('queueSend').hidden = !busy;
  // And a steer goes into the running turn at its next round (D478).
  if (el('steerSend')) el('steerSend').hidden = !busy;
  el('input').disabled = false;
  if (!busy) el('input').focus();
  // The round counter and the rate-limit countdown both borrow this line while
  // a turn is in flight, so the end of the turn has to give it back —
  // including a turn that ended by being stopped, which is the case where a
  // stale "Round 23" or a countdown ticking against nothing would be worst.
  // Whatever ended the turn — a reply, an error, Stop — takes the countdown
  // with it. A clock still ticking beside a finished turn is a lie about what
  // the panel is doing.
  if (!busy) clearWait();
  const hint = document.querySelector('.composer-hint');
  if (hint && !busy) hint.textContent = COMPOSER_HINT;
  syncChatBar();
  // The turn may have started a run: what the preview said before it is old (D469).
  if (!busy && previewRun.id) {
    previewRun = { id: null, run: null };
    afterTick();
  }
}

/**
 * The user's turn, as content the wire understands.
 *
 * A plain string when there is no picture, which is nearly always: wrapping
 * every turn in a one-element array to support a minority of them changes every
 * request, and the plain form is the one every server agrees on.
 *
 * Images come *before* the text. Asking "what does this say" after the picture
 * reads in the order it was meant; the other way round the question arrives
 * about something the model has not seen yet.
 */
function composeUserContent(text) {
  const images = modelTakesImages() ? attachedTabsContext.filter((item) => item.image) : [];
  if (images.length === 0) return text;
  return [
    ...images.map(({ mediaType, data }) => ({ type: 'image', mediaType, data })),
    { type: 'text', text },
  ];
}

/**
 * The question just sent, until the agent takes it (D310): enough to take it
 * back — the line, its bubble, the words and any pictures — if the agent
 * answers that the conversation is busy. Cleared on `start`.
 */
let pendingAsk = null;

async function ask(text) {
  const content = composeUserContent(text);
  messages.push({ id: newId('m'), role: 'user', content, at: Date.now() });
  const drawn = turn('user', content, '', messages.length - 1, messages.at(-1).at);
  pendingAsk = { id: messages.at(-1).id, wrap: drawn.wrap, text, images: [] };
  // Images are spent. They travel *in* the message rather than as a reference
  // in its text, so leaving them attached would re-send every picture on every
  // later turn — silently, and at full price each time.
  if (Array.isArray(content)) {
    pendingAsk.images = attachedTabsContext.filter((item) => item.image);
    attachedTabsContext = attachedTabsContext.filter((item) => !item.image);
    updateAttachmentUI();
  }
  syncChatBar();
  readerSent();

  /*
   * The question travels with the turn, and the agent writes it (D234).
   *
   * This used to save the whole transcript first and wait for it, because the
   * save was the signal to the other devices ([D229](../../SUMMARIZE.md#d229))
   * — which made the question depend on this panel still being here a moment
   * later. The agent writes it now, before a word of the answer, and
   * announces it, so the order the devices hear it in is still the order it
   * happened in and nothing is lost if this panel goes away in between.
   *
   * Busy from here, so a second Send cannot land in the gap.
   */
  // Your own message ends a chain of continues waiting to run (D526).
  endAutoContinue();
  setBusy(true);
  runTurn();
}

/**
 * Run a turn against the conversation as it currently stands.
 *
 * Split out of `ask()` so it can be entered a second time. Everything the
 * request is built from is read at the moment it is sent — `forWire(liveView()
 * .tail)`, down at the bottom of this function — so calling it again after a
 * failure re-asks the question already sitting at the end of `messages` rather
 * than appending a second copy of it. That is the whole of the Retry control.
 *
 * Nothing in here reads the text that was typed: `ask()` has already turned it
 * into a message and drawn it.
 */
/**
 * Draw a turn, whether this panel started it or is picking it up.
 *
 * `followId` is the one difference. Without it this opens `PORT_CHAT` and asks
 * for a new turn; with it, `PORT_TURN` and a turn the agent is already running
 * — whose first frame is a snapshot of everything said so far. Everything
 * after that frame is the same events through the same switch, because two
 * renderers for one kind of event is how a re-attached turn quietly starts
 * drawing differently from a live one.
 */
function runTurn({ followId = null } = {}) {
  /**
   * The conversation this turn belongs to, captured now.
   *
   * Everything the turn writes goes here rather than through the module
   * globals, which is what lets you open another conversation while it runs.
   * `openSession` swaps in fresh arrays, so these keep pointing at the turn's
   * own transcript rather than at whatever is on screen when a round finishes.
   */
  const own = { session, messages, compactions };
  /**
   * The id of the assistant message this turn writes.
   *
   * Minted here rather than inside `recordTurn`, and sent with the request, so
   * the agent can name it back on a snapshot. A panel picking the turn up then
   * knows which line is the turn's and rewrites it, instead of appending a
   * second reply beside the first.
   */
  let messageId = newId('m');

  // Kept whole, not only destructured. `target()` falls back to this, and a
  // fallback assembled by hand is a copy of `turn()`'s shape that nobody
  // updates: adding the timestamp element gave every reply *without* a tool
  // call a `target()` with no `when` on it, so stamping it threw and took the
  // rest of the `done` handler — the transcript save and `finish()` — with it.
  // Handing back the real object means a field added to a turn is a field
  // `target()` already has.
  const first = turn('assistant');
  // No `model` here any more: the three fields that say what produced a turn
  // are set together by `stampWho`, from the whole object rather than from a
  // destructured element each of them would have needed one of.
  const { wrap, bubble } = first;
  bubble.classList.add('cursor');
  // Every bubble this turn writes into, in order, so the duration can find
  // the last one still on screen.
  const bubbles = [first];

  let answer = '';
  let think = null;
  let live = null; // the turn currently being written into
  const cards = new Map(); // jobId → approval/output card
  /**
   * jobId → the raw bytes of that job's output, escapes and all.
   *
   * Kept because colour cannot be parsed a chunk at a time: a pipe breaks
   * wherever it likes, so `ESC[31;` can arrive in one message and `1m` in the
   * next, and neither half means anything alone. The same split that needed a
   * `StringDecoder` in the runner needs a buffer here.
   */
  const rawOutput = new Map();
  /**
   * jobId -> what that call was, kept so the transcript survives a reload.
   *
   * A `Map` rather than an array because the events arrive keyed by job and
   * out of order — approval, started, output, finished — and insertion order
   * is the order the calls were made, which is the order they have to be
   * redrawn in.
   *
   * The card in `cards` is a DOM node and dies with the panel; this is the
   * same call as data. They are kept apart deliberately: reading a record back
   * off the DOM would mean parsing the thing that was rendered *from* it, and
   * the rendering is lossy — a status line reads `Exit 0 · output truncated`
   * and cannot say which of the two it was.
   */
  const toolRuns = new Map();
  /**
   * The record for one job, made once and kept.
   *
   * The id is minted **here**, at the moment the run first exists, and not on
   * the way to disk. `recordTurn` rewrites this turn's message at every round
   * boundary, so an id generated during `condenseRun` would be a different id
   * on every save — and a compaction covering the previous one would point at
   * nothing a moment later.
   *
   * `jobId` is the map's own key, kept on the record so it survives into the
   * session file: it is what lets a command still running after the panel
   * closed be found again ([D167](../../SUMMARIZE.md#d167)).
   */
  const runFor = (jobId) => {
    let run = toolRuns.get(jobId);
    if (!run) {
      run = { id: newId('t'), jobId, command: '', purpose: '', output: '', status: '', tone: '' };
      toolRuns.set(jobId, run);
    }
    return run;
  };
  /**
   * Reasoning as the record keeps it, fixed when the block ends.
   *
   * Condensed at each return rather than at save time: what is kept of a piece
   * is decided the moment that piece is finished — the reasoning when the model
   * starts answering, the command when it is made, the output when the process
   * exits. The alternative is holding everything raw until `done` and deciding
   * then, which is how a turn that never reaches `done` ends up keeping nothing
   * at all.
   */
  /**
   * What this turn cost, as the agent counted it across every round.
   *
   * Kept on the message rather than in a running total, so the cumulative
   * figure is derived from the archive and survives a reload, a branch and a
   * compaction without anything having to be kept in step.
   */
  let turnSpend = null;
  // The turn's rounds as it sent them (D463), from its last `done`.
  let turnSent = null;
  // What reached it at a round (D478): the person's steers, the agents' answers.
  const turnArrived = [];
  // How long the turn took, as the agent measured it. Null until `done`, and
  // null for good on a turn that was cut — `turnTook` falls back to the stamps
  // rather than inventing one.
  let turnMs = null;
  /**
   * How the turn ended, when that changes what its duration means.
   *
   * Null while it runs and for a turn that ended cleanly. `stopped` and
   * `failed` arrive on the agent's `ended` event, which is sent for every
   * ending — including the ones that never reach `done`, which is exactly the
   * case a duration used to be missing for.
   */
  let turnEnded = null;
  let thinkingKept = '';
  /**
   * Reasoning from the rounds that are over, one entry per round.
   *
   * There used to be one block for the whole turn: created at the first
   * `thinking` event, appended to for every round after it, and folded away
   * the moment the first answer began. So a model that reasoned before its
   * *second* command wrote that reasoning into the *first* round's element -
   * above the previous answer, usually shut - and the round that produced the
   * command showed nothing at all. Each round gets a block of its own now,
   * and the finished ones are kept here so the record still holds the whole
   * of a turn's working rather than only its last thought.
   */
  const thoughts = [];
  const keepThinking = () => {
    // The block still being written is included but not yet moved into
    // `thoughts`, because this runs several times per round - on the first
    // answer, at every tool call, and again at each save - and a pass that
    // were banked here would be banked once per call.
    const whole = [...thoughts, think?.body.textContent ?? ''].filter(Boolean).join('\n\n');
    if (whole) thinkingKept = whole;
  };
  /**
   * This turn's slot in `messages`, claimed at the first boundary worth
   * keeping and rewritten at every boundary after it.
   */
  let turnIndex = null;
  /** Tool rounds completed so far, shown beside the label and stored with it. */
  let rounds = 0;
  /**
   * The prose of the whole turn, one entry per bubble.
   *
   * `answer` is a single bubble's worth and `continueTurn` resets it, so what a
   * model says *before* a tool call used to be dropped: only the last segment
   * was ever stored, and therefore only the last segment was sent back on the
   * next turn. A record written at every round has to keep them all, or each
   * round would overwrite the last one's words with nothing.
   */
  const segments = [];
  setBusy(true);

  port = chrome.runtime.connect({ name: followId ? PORT_TURN : PORT_CHAT });
  const myPort = port;
  // The "still going" line. Its own clock, so a model that is quiet between
  // rounds still has something moving under it.
  const working = workingRow({
    owns: () => port === myPort && turnInFlight,
    onScreen: () => (own.session?.id ?? null) === (session?.id ?? null),
    // Back to the end once you have left it alone, even when nothing arrives.
    onTick: () => { if ((own.session?.id ?? null) === (session?.id ?? null)) keepUp(); },
  });

  /**
   * How often a reply being written is re-rendered as markdown.
   *
   * Every token would be quadratic: markdown is parsed from the whole answer
   * each time, and an answer may now run to 128,000 characters across a
   * continuation ([D158](../../SUMMARIZE.md#d158)) — a rebuild per token on
   * that is tens of megabytes of parsing for one reply. Eight frames a second
   * still reads as typing, and the tail is painted exactly once more when the
   * bubble is finished, so nothing depends on the last tick landing.
   */
  const PAINT_MS = 120;
  let paintedAt = 0;
  let paintTimer = null;

  /**
   * Draw what has arrived so far into the bubble that is receiving it.
   *
   * `now` is for a boundary — the bubble is about to be replaced, recorded or
   * abandoned, and a throttled repaint that has not fired yet would be the
   * difference between the last sentence being on screen and not.
   */
  const paint = (bubble, text, { now = false } = {}) => {
    clearTimeout(paintTimer);
    paintTimer = null;
    const since = Date.now() - paintedAt;
    if (now || since >= PAINT_MS) {
      paintedAt = Date.now();
      setBubble(bubble, text);
      // After the draw, which is when the bubble is actually taller. Asking
      // at the event instead measured a bubble the throttle had not grown yet.
      if (bubble.isConnected) follow();
      return;
    }
    paintTimer = setTimeout(() => paint(bubble, text, { now: true }), PAINT_MS - since);
  };

  /**
   * The turn is over — as against merely no longer being watched.
   *
   * `detach` is the other ending, and the two must not be confused: this one
   * clears the conversation's live-turn mark, and detaching deliberately keeps
   * it so the picker still says that conversation is working.
   */
  const finish = () => {
    clearTimeout(paintTimer);
    working.stop();
    stampTook();
    // Shut once the turn is over, whether or not `settle` redraws it — a
    // redraw draws it shut anyway, and a turn it cannot redraw shuts here.
    first.wrap.querySelector(':scope > .tool-group')?.removeAttribute('open');
    settle();
    bubble.classList.remove('cursor');
    live?.bubble.classList.remove('cursor');
    if (think) think.summary.textContent = 'Thinking';
    setBusy(false);
    port = null;
    liveTurnId = null;
    endDrawnTurn = null;
    if (own.session?.id) liveTurns.delete(own.session.id);
    renderSessionPicker();
    // The last answer only becomes a stop on AIDA's rail once there are words
    // in it, and the bubble it was written into was created empty — every
    // other redraw in this turn happened before the reply existed.
    renderRails();
  };

  /**
   * Say how long the turn took, under the last of its bubbles still on screen.
   *
   * From `finish()`, which every ending passes through, and not only from
   * `done` and `ended`. A panel that picks a turn up after it has already
   * finished gets a snapshot and a close and neither of those, and a reply
   * that ends on a command removes its empty last bubble, taking the row the
   * duration was going to be written into with it. Both left a finished reply
   * with no time under it until something redrew the transcript.
   */
  const stampTook = () => {
    const t = [...bubbles].reverse().find((b) => b.wrap.isConnected && b.took);
    if (!t) return;
    const recorded = turnIndex !== null && own.messages[turnIndex]?.id === messageId;
    if (recorded) drawTook(t.took, turnTook(own.messages, turnIndex), turnEnding(own.messages, turnIndex), own.messages[turnIndex]?.spend);
    else drawTook(t.took, turnMs, turnEnded, turnSpend);
  };

  /**
   * Into this turn's one box of commands, which lives in its first bubble.
   *
   * `approvalCard` appends to the log, which is where a card went when each
   * round's card stood on its own between the round's bubbles.
   */
  const placeCard = (card, jobId = null) => {
    // This round's reasoning first, the first time one of its commands is
    // placed: into the box, directly before the command it produced. The
    // block is moved, not copied, so reasoning still arriving lands in it, and
    // the run carries it so a reread puts it back in the same place.
    if (think && !think.placed && jobId) {
      think.placed = jobId;
      addToGroup(first.wrap, think.details, { open: true });
      runFor(jobId).thought = think.body.textContent;
      // A later round's bubble shows only once it has something of its own.
      if (target() !== first && !answer) target().wrap.classList.add('is-quiet');
    }
    // Open: the turn is running, and these are what it is doing.
    return addToGroup(first.wrap, card, { open: true });
  };

  /**
   * Draw the finished turn again, from its record, where the live one was.
   *
   * A turn reaches the screen three ways — streamed here, picked up from
   * another device as a snapshot, or read back from disk — and each used to
   * leave a different shape behind: a bubble per round with the cards
   * between them, cards after the actions row, cards before the bubble. Once
   * the turn is over there is one right shape, the reread one, and this puts
   * it there.
   *
   * It is also what makes the finished turn something a sync can redraw. The
   * in-place redraw removes nodes by the line they stand for, and a live
   * turn's nodes stand for nothing, so a merge that followed drew the record
   * *under* them — the whole reply twice.
   *
   * Only when the turn wrote its line and that conversation is on screen. The
   * panel's own notes and errors are kept and put back after it.
   */
  const settle = () => {
    if (turnIndex === null || own.messages[turnIndex]?.id !== messageId) return;
    if (own.messages !== messages || !first.wrap.isConnected) return;
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight <= 2;
    const ours = [];
    for (let n = first.wrap; n; n = n.nextElementSibling) ours.push(n);
    const kept = ours.filter((n) => n.matches('.turn.note, .turn.error'));
    for (const n of ours) n.remove();
    drawTurns(messages.slice(turnIndex), turnIndex);
    for (const n of kept) log.append(n);
    renderRails();
    // Where the reader was: at the end stays at the end.
    if (nearBottom) log.scrollTop = log.scrollHeight;
  };

  /** After a tool runs the model keeps talking, so start a fresh bubble. */
  const continueTurn = () => {
    // The bubble being left behind is finished, so it is painted whole rather
    // than at whatever the throttle last drew.
    if (answer) paint(target().bubble, answer, { now: true });
    // Kept, not discarded. What was said before the command is part of the
    // answer, and the reader has it on screen already.
    if (answer) segments.push(answer);
    // This round's reasoning ended with the command that ended the round, so
    // the block is retired rather than carried forward. The next round opens
    // one of its own, in the turn being started here - which is where that
    // reasoning belongs, directly above the command it produces. Reused, it
    // put every later round's thinking into the first round's element, and
    // the second command arrived with nothing visible in front of it.
    if (think) {
      if (think.body.textContent) thoughts.push(think.body.textContent);
      // Placed in the box with a command: the run keeps all of it, including
      // whatever arrived after the command was drawn.
      if (think.placed) runFor(think.placed).thought = think.body.textContent;
      // Named in the past tense on the way out, and left open (D239): this
      // round's reasoning is what the command under it came from, and it is
      // read beside the command rather than after clicking for it.
      think.summary.textContent = 'Thinking';
      think = null;
    }
    rounds += 1;
    live = turn('assistant');
    bubbles.push(live);
    // Hidden until it has something in it. Its commands go in the first
    // bubble's box, so a round that only ran a command would otherwise leave
    // an empty header under the box for every round the turn took.
    live.wrap.classList.add('is-quiet');
    // A later bubble names its model and its round for the same reason the
    // first one names its model: this is the transcript from here on, and a
    // turn that says "AIDA" and nothing else in its fourth round is a turn you
    // cannot tell apart from a fresh reply.
    stampWho(live, { provider: turnProvider, model: turnModel, effort: turnEffort });
    live.rounds.textContent = roundsLabel(rounds);
    live.bubble.classList.add('cursor');
    answer = '';
    return live;
  };

  /**
   * Write this turn into the conversation as it stands, and save it.
   *
   * At every round boundary, not only at the end. A turn's evidence used to
   * exist nowhere but the DOM until `done` arrived, so an hour of commands
   * ended by a dropped connection, a closed panel or a Stop left nothing
   * behind at all — the one shape of turn whose record is worth most is
   * exactly the shape that had none. The message is rewritten in place rather
   * than appended, because it is one turn however many rounds it takes.
   *
   * `saveTranscript` is debounced, so a burst of rounds is still one PATCH.
   */
  const recordTurn = () => {
    // The backstop, not the rule: a turn cut mid-reasoning has a block that
    // never ended, and the same argument covers a command that never exited in
    // `storableRuns`. A block that did end was condensed when it did, and this
    // reaches the same answer.
    keepThinking();
    if (think?.placed) runFor(think.placed).thought = think.body.textContent;
    // Once a command carries its round's reasoning, the reply's is kept on its
    // own, so a reread draws each where it was thought (`drawTurns`).
    const claimed = [...toolRuns.values()].some((r) => r.thought);
    const replyThinking = claimed && think && !think.placed ? think.body.textContent : '';
    const prose = [...segments, answer].filter(Boolean).join('\n\n');
    if (!prose && toolRuns.size === 0) return null;
    const at = Date.now();
    const message = {
      // Minted once and kept: this message is rewritten in place at every round
      // boundary, and an id that changed with it would leave a compact group
      // covering a line that no longer exists under that name.
      // Minted before the turn starts and sent with it, so the agent can name
      // it back to whoever picks the turn up. That is what lets a second panel
      // rewrite this reply rather than append a second copy of it.
      id: messageId,
      role: 'assistant',
      content: prose,
      model: turnModel ?? undefined,
      // Beside the model, and stored for the same reason. `turnProvider` is
      // seeded from the picker and replaced by the `start` event, so what is
      // written is what the agent said it used rather than what the panel
      // intended — and the two differ exactly when it matters.
      provider: turnProvider ?? undefined,
      effort: turnEffort ?? undefined,
      // The model it moved from at a rate limit (D385), as the agent writes it.
      ...(turnFallback ? { fallback: turnFallback } : {}),
      // As the agent counts it (D456), so a save does not unmark it.
      ...(turnMadeUp ? { madeUp: turnMadeUp } : {}),
      // Kept as the agent wrote it (D394), so a save does not unmark it.
      ...(turnAside ? { aside: turnAside } : {}),
      at,
      ...(rounds ? { rounds } : {}),
      // Bookkeeping like `at` and `rounds`: stored on disk, stripped before
      // the wire, and what makes a reopened transcript report the same
      // duration a week later that the turn reported while it ran.
      ...(Number.isFinite(turnMs) ? { took: turnMs } : {}),
      // How it ended, where that changes what the duration means. Absent for
      // the ordinary case, so a reply with nothing here is not assumed to
      // have been cut — most of the transcript predates the agent saying.
      ...(turnEnded ? { ending: turnEnded } : {}),
      // The reasoning and the commands that produced this reply, so a reopened
      // conversation is the same conversation. Panel bookkeeping like `model`
      // and `at` — stored on disk, stripped before the wire.
      ...(thinkingKept ? { thinking: thinkingKept } : {}),
      ...(replyThinking ? { replyThinking } : {}),
      ...(turnSpend ? { spend: turnSpend } : {}),
      ...(turnSent ? { sent: turnSent } : {}),
      ...(turnArrived.length ? { arrived: turnArrived.map((a) => ({ ...a })) } : {}),
      ...(toolRuns.size ? { tools: storableRuns(toolRuns) } : {}),
    };
    if (turnIndex === null) {
      own.messages.push(message);
      turnIndex = own.messages.length - 1;
    } else {
      own.messages[turnIndex] = message;
    }
    /*
     * Not saved from here any more (D234).
     *
     * The agent writes this message itself, every second, for as long as the
     * turn runs — so a panel saving its own version of it would be a second
     * writer for one line, racing the first and winning or losing by
     * milliseconds. What this array is for is the screen: it is what the
     * transcript is drawn from and what the next turn is composed from.
     */
    return at;
  };

  const target = () => live ?? first;

  // Who is answering *this* turn. The usage that arrives with `done` has to be
  // measured against the window of the model that produced it, and the picker
  // can have moved on to another one by then.
  let turnProvider = selectedProvider ?? defaultProvider;
  let turnModel = null;
  // Null until the agent says otherwise. The panel's own `appliedEffort` is
  // `none` for a model with no rungs, and the agent normalises that away — so
  // this waits for its answer rather than seeding a value it would then have
  // to unsay.
  let turnEffort = null;
  // The model this turn moved from at a rate limit, once it has (D385).
  let turnFallback = null;
  // Rounds of this turn whose words made up a command record (D456).
  let turnMadeUp = 0;
  // A scheduled ping's turn (D394), as the agent says: its reply is written
  // aside, and its usage is not the conversation's.
  let turnAside = null;
  // Sent by a scheduled task (D394): the agent compacts after it, not this panel.
  let turnScheduled = false;

  port.onMessage.addListener((event) => {
    switch (event.type) {
      // Which model is answering, before it says anything. Shown beside "AIDA"
      // because with three local models and two APIs configured, "who replied"
      // is not something you can infer from the reply.
      case 'start':
        // Taken: the agent writes the question now, so there is nothing to
        // take back (D310).
        pendingAsk = null;
        // The name of the thing now running, so Stop can say what it means and
        // a panel that comes back can find it again.
        if (event.turnId) {
          liveTurnId = event.turnId;
          // Which conversation is working, so the picker can say so and so a
          // switch back knows what to pick up.
          if (own.session?.id) liveTurns.set(own.session.id, { id: event.turnId, working: true });
          renderSessionPicker();
        }
        if (event.provider) turnProvider = event.provider;
        if (event.model) turnModel = event.model;
        // Whatever the turn reasons at, or nothing — a model with no rungs
        // sends no effort, and `undefined` here has to clear a rung left over
        // from a previous turn rather than keep showing it.
        turnEffort = event.effort ?? null;
        stampWho(first, { provider: turnProvider, model: turnModel, effort: turnEffort });
        break;

      /**
       * Everything that happened while nobody was watching, in one frame.
       *
       * Not a replay of the events — the agent keeps derived state rather than
       * a buffer, because a reply may run to 128,000 characters and a long run
       * emits an output frame per chunk of every command. So this rebuilds the
       * bubble and the cards from data, and the live events resume after it.
       */
      case 'snapshot': {
        const snap = event.turn ?? {};
        if (snap.model) turnModel = snap.model;
        if (snap.provider) turnProvider = snap.provider;
        if (snap.effort !== undefined) turnEffort = snap.effort;
        if (snap.fallback?.from) turnFallback = snap.fallback;
        if (Number.isInteger(snap.madeUp) && snap.madeUp > 0) turnMadeUp = snap.madeUp;
        if (snap.aside === 'ping') turnAside = 'ping';
        if (snap.scheduled === true) turnScheduled = true;
        // What reached it before this panel was watching (D478).
        for (const a of Array.isArray(snap.arrived) ? snap.arrived : []) {
          if (a?.id && turnArrived.some((x) => x.id === a.id)) continue;
          turnArrived.push(a);
          addArrivals(target().wrap, [a]);
        }
        // A turn that finished while nobody was watching reports no `done` to
        // this panel — the snapshot is what it gets instead. Both stamps are
        // the agent's, so the subtraction stays on one clock.
        if (Number.isFinite(snap.startedAt) && Number.isFinite(snap.finishedAt)) {
          turnMs = snap.finishedAt - snap.startedAt;
        }
        // How long it has been running, on this panel's clock: the agent's own
        // difference, carried across rather than its stamp, which a phone's
        // clock would read wrong.
        if (Number.isFinite(snap.startedAt) && Number.isFinite(snap.now)) {
          working.since(Date.now() - Math.max(0, snap.now - snap.startedAt));
        }
        {
          const running = (snap.runs ?? []).find((r) => r.state === 'running');
          const asking = (snap.runs ?? []).find((r) => r.state === 'awaiting_approval');
          if (running) working.set(`Running ${oneLine(running.command)}`);
          else if (asking) working.set('Waiting for your approval');
        }
        // Onto the bubble this turn is writing into, not the first one: a
        // reattach mid-run happens after any number of round boundaries.
        stampWho(target(), { provider: turnProvider, model: turnModel, effort: turnEffort });
        markFallback(first, turnFallback);
        markMadeUp(first, turnMadeUp);
        /*
         * The reasoning. An agent that gives each command its round's reasoning
         * (`thought` on the run) also says what no command has claimed yet —
         * the round being thought now, or the reply's — and only that goes
         * above the bubble; the rest goes in the box with the runs below. An
         * older agent sends the whole turn's as one block, drawn as before.
         */
        const claimed = (snap.runs ?? []).filter((r) => r.thought);
        const above = claimed.length ? (snap.replyThinking ?? '') : snap.thinking;
        if (claimed.length) {
          // Banked for the record's whole-turn `thinking`, in the order thought.
          thoughts.length = 0;
          thoughts.push(...claimed.map((r) => r.thought));
        }
        if (above) {
          think ??= thinkingBlock(target().wrap);
          think.body.textContent = above;
        }
        /*
         * The message this turn is writing, named by the turn itself.
         *
         * Without it a panel picking a turn up has no idea which line in the
         * transcript is that turn's, so `recordTurn` mints a fresh id and
         * *appends* — leaving a conversation with two assistant messages for
         * one reply, the first empty. Verified live before this was added.
         */
        if (snap.messageId) {
          messageId = snap.messageId;
          const at = own.messages.findIndex((m) => m.id === messageId);
          if (at >= 0) turnIndex = at;
          /*
           * And the same line on screen. The transcript was drawn before this
           * turn was picked up, so a reply already written down — a turn that
           * finished moments ago, or one another device is getting (D216) —
           * is on screen once from the record and again in this turn's own
           * bubble. The record's copy goes; this bubble is the one that keeps
           * being written.
           */
          for (const drawn of log.querySelectorAll(`.turn[data-msg="${CSS.escape(messageId)}"]`)) {
            if (drawn !== first.wrap && (drawn.compareDocumentPosition(first.wrap) & Node.DOCUMENT_POSITION_FOLLOWING)) {
              drawn.remove();
            }
          }
        }
        if (snap.text) {
          // Into `answer` only. `recordTurn` joins `[...segments, answer]`, so
          // putting it in both is how one reply became "ATTACH-OK\n\nATTACH-OK".
          answer = snap.text;
          segments.length = 0;
          paint(target().bubble, answer, { now: true });
        }
        for (const run of snap.runs ?? []) {
          if (!run.jobId) continue;
          /*
           * Into the turn's own run map as well as onto the screen, or
           * `recordTurn` below writes a reply with no evidence under it.
           *
           * **What the record already holds wins.** The snapshot keeps a run's
           * command, state and exit code, and not its output, its tone or its
           * id; the session file keeps all of them. Picking up a turn that had
           * already finished — which every reopen shortly after one does, to
           * reconcile — used to rebuild each run from the snapshot and then
           * *write that over the record*: every output gone, and `exit 3`
           * saved as a bare "exit" that read as a success. Found live, on disk.
           */
          const kept = turnIndex !== null
            ? (own.messages[turnIndex]?.tools ?? []).find((r) => r.jobId === run.jobId) ?? null
            : null;
          const ended = run.agent
            ? agentEnded(run)
            : run.state === 'finished'
              ? runEnding(run)
              : run.state === 'denied' ? { status: 'Denied.', tone: 'bad' } : { status: '', tone: '' };
          Object.assign(runFor(run.jobId), kept ? { ...kept } : {
            command: run.command ?? '',
            ...ended,
            ...(run.agent ? { agent: run.agent, output: run.output ?? '' } : {}),
          });
          // A picture it already made (D378), for someone who opens the turn late.
          const madeImage = run.image ?? kept?.image;
          if (madeImage?.stored) {
            runFor(run.jobId).image = madeImage;
            const all = run.madeImages ?? kept?.madeImages;
            if (Array.isArray(all)) runFor(run.jobId).madeImages = all;
            for (const image of madeImagesOf({ image: madeImage, madeImages: all })) addMadeImage(first.wrap, image);
          }
          // A download it already packed (D390).
          const madePack = run.pack ?? kept?.pack;
          if (madePack?.stored) {
            runFor(run.jobId).pack = madePack;
            addPackCard(first.wrap, madePack);
          }
          // Files it already showed (D392).
          const shownFiles = run.shown ?? kept?.shown;
          if (shownFiles?.files?.length) {
            runFor(run.jobId).shown = shownFiles;
            addShownFiles(first.wrap, shownFiles, { covered: true });
          }
          const thought = run.thought ?? kept?.thought;
          if (thought) runFor(run.jobId).thought = thought;
          if (cards.has(run.jobId)) continue;
          if (thought) addToGroup(first.wrap, thinkingDetails(thought).details, { open: snap.state === 'running' || snap.state === 'paused' });
          // Still waiting for an answer: the question, with its buttons, not a
          // receipt of it (D257).
          const question = pendingQuestion(run, snap);
          if (question) {
            cards.set(run.jobId, placeCard(approvalCard(question)));
            continue;
          }
          const card = replayToolCard(kept ?? { ...run, ...ended, status: ended.status || undefined });
          // Open only if the turn is still going; a finished one is history.
          if (card) {
            addToGroup(first.wrap, card, { open: snap.state === 'running' || snap.state === 'paused' });
            cards.set(run.jobId, card);
          }
        }
        // A subagent call still going: where it has got to, and the command
        // it is waiting on you to approve, if any — the card it would have
        // put here had you been watching.
        for (const call of snap.agents ?? []) {
          const request = call.request;
          if (request?.jobId && !cards.has(request.jobId)) {
            cards.set(request.jobId, placeCard(agentApprovalCard(request, call.agent)));
          }
          setAgentLine(cards.get(call.callId), request ? 'Waiting for your approval' : 'Working');
        }
        if (Number.isInteger(snap.rounds) && snap.rounds > rounds) rounds = snap.rounds;
        /*
         * Written down as soon as it is known, not only when the turn ends.
         *
         * The agent holds a turn's prose; the *panel* is what writes a
         * conversation to disk. So a turn that finished while nobody was
         * attached left its answer on the agent and an assistant message with
         * no content in the session file — verified live, and the shape is
         * legal on disk (D157's evidence-only record), which is what made it
         * easy to miss.
         *
         * Recording here closes that: attaching at all — to a turn still going
         * or to one that ended while the panel was away — reconciles what the
         * agent knows into the transcript.
         */
        recordTurn();
        break;
      }

      case 'text': {
        const t = target();
        /*
         * The model has stopped reasoning and started answering, which ends
         * this round's block — and the end of a block is where the record of
         * it is fixed.
         *
         * The block used to be folded here and the fold was what marked the
         * ending; it stays open now (D239), so the label does that instead.
         * It has to be a mark that survives: this arrives once per chunk, and
         * banking on every one of them would count the same pass over and
         * over.
         */
        if (think && think.summary.textContent === 'Thinking…') {
          think.summary.textContent = 'Thinking';
          keepThinking();
        }
        answer += event.text;
        t.wrap.classList.remove('is-quiet');
        paint(t.bubble, answer);
        working.set('Writing');
        follow();
        break;
      }

      case 'thinking':
        // Open while it is being written. A local reasoning model can think
        // for twenty seconds before its first visible word, and a collapsed
        // block during that time is indistinguishable from a hung request.
        think ??= thinkingBlock(target().wrap);
        target().wrap.classList.remove('is-quiet');
        /*
         * A remark from the adapter rather than a word from the model.
         *
         * The model reasoned and returned none of it — a signed, empty block
         * on Anthropic, a thought token count with no thought parts on
         * Google. From here that is indistinguishable from a model that did
         * not reason at all, and telling the two apart took a live capture of
         * the wire. It is said in the box because the box is where the
         * question is asked, and it is written as its own element so it
         * cannot be mistaken for reasoning: it is not the model's words, it
         * is not saved with the message, and a reread will not show it.
         */
        if (event.stated) {
          // Beside the body rather than in it, which is the whole of keeping
          // it out of the record: `continueTurn` banks `think.body.textContent`
          // as the round's reasoning, and a remark written into that body
          // would be saved and reread as something the model said.
          if (!think.details.querySelector('.thinking-note')) {
            const note = document.createElement('div');
            note.className = 'thinking-note';
            note.textContent = event.stated;
            think.details.append(note);
          }
        } else {
          // The model spoke after all. The remark was about a block that said
          // nothing, and it is not true of this turn any more.
          think.details.querySelector('.thinking-note')?.remove();
          think.body.textContent += event.text;
        }
        working.set('Thinking');
        follow();
        break;

      case 'approval_required': {
        target().bubble.classList.remove('cursor');
        /*
         * Asked again by the agent when a parked turn gets a reader back — and
         * the snapshot before it may already have drawn that question (D257).
         * One card per command: a live question is kept, anything else drawn
         * for the job is replaced by one.
         */
        const drawn = cards.get(event.jobId);
        if (!drawn?.querySelector('.tool-actions')) {
          drawn?.remove();
          cards.set(event.jobId, placeCard(approvalCard(event), event.jobId));
        }
        Object.assign(runFor(event.jobId), { command: event.command, purpose: event.purpose ?? '' });
        working.set('Waiting for your approval');
        break;
      }

      case 'tool_denied': {
        const card = cards.get(event.jobId) ?? placeCard(approvalCard({ ...event, mode: 'approve' }), event.jobId);
        card.querySelector('.tool-actions')?.remove();
        const why = event.reason === 'execution_disabled'
          ? 'Not run — execution is disabled.'
          : 'Denied.';
        setToolStatus(card, why, 'bad');
        working.set('Waiting for the model');
        Object.assign(runFor(event.jobId), {
          command: event.command ?? runFor(event.jobId).command,
          status: why,
          tone: 'bad',
        });
        continueTurn();
        recordTurn();
        break;
      }

      case 'tool_started': {
        // A subagent call: its own card, and nothing of a shell about it.
        if (event.agent) {
          let asked = cards.get(event.jobId);
          if (!asked) {
            asked = placeCard(agentCard({ jobId: event.jobId, command: event.command, agent: event.agent }), event.jobId);
            cards.set(event.jobId, asked);
          }
          setAgentLine(asked, `Asking ${event.agent.name}…`);
          working.set(`Asking ${event.agent.name}`);
          follow();
          Object.assign(runFor(event.jobId), { command: event.command, agent: event.agent });
          recordTurn();
          break;
        }
        // In `auto` mode no `approval_required` arrives, so this is where the
        // card is first built — and it has to be *registered*, or the later
        // output and exit events find nothing to write into.
        let card = cards.get(event.jobId);
        if (!card) {
          card = placeCard(approvalCard(event), event.jobId);
          cards.set(event.jobId, card);
        }
        // Whatever built it, the command is running now; offering to approve
        // or deny it is meaningless.
        card.querySelector('.tool-actions')?.remove();
        setToolStatus(card, 'Running…');
        working.set(`Running ${oneLine(event.command)}`);
        // A card going up is the start of the result, so it comes into view on
        // the same clock the output will. `approvalCard` appended it with
        // `scroll()`, which is a position test and drops out on a card taller
        // than 120px — and a command that prints nothing until it finishes
        // would then sit off screen for its whole run.
        follow();
        // In `auto` mode this is the first event about the call, so it is also
        // where the record learns what ran — and the command and its purpose
        // are kept whole, because they are short and they *are* the record of
        // what was done. Only the output is ever condensed.
        Object.assign(runFor(event.jobId), {
          command: event.command,
          purpose: event.purpose ?? '',
          // The shell it ran in, which Rerun asks for again (D318).
          ...(event.shell ? { shell: event.shell } : {}),
        });
        // A model that reasons before reaching for a shell has finished that
        // block here as surely as if it had started answering.
        keepThinking();
        // Written down *now*, while it is still running, and not only when it
        // ends. A record that exists only at the end is not a record: a panel
        // reloaded during a two-minute command takes its whole context with it,
        // so the one run worth reconnecting to was the one run never stored.
        // `saveTranscript` is debounced, so a burst of rounds is still one
        // PATCH ([D167](../../SUMMARIZE.md#d167)).
        recordTurn();
        break;
      }

      /**
       * Live output from a running command, coloured as the terminal meant it.
       *
       * PowerShell 7 writes SGR sequences into a pipe — `$PSStyle` is not
       * consulted when nothing is attached — so an error came through as
       * `[31;1mGet-Content: [0m` and a wall of `[36;1m`, which is unreadable
       * and, worse, looks like AIDA mangling the output rather than the shell
       * colouring it. Flow has rendered this properly since it shipped, through
       * `renderAnsi`, and Chat simply never called it: the renderer, the CSS
       * variables and the xterm-256 ramp were all already here.
       *
       * The model is unaffected either way — `shell-tool.js` strips escapes out
       * of the `tool_result` it composes, because a context window should not
       * be spent on colour.
       */
      case 'tool_output': {
        const card = cards.get(event.jobId);
        if (card) {
          const pre = toolOutputEl(card);
          const raw = (rawOutput.get(event.jobId) ?? '') + event.text;
          rawOutput.set(event.jobId, raw);
          // Plain output is appended, which is what keeps this linear; only
          // once an escape has appeared is the buffer re-rendered whole, and
          // re-rendering whole is the only way a split sequence resolves.
          if (raw.includes(ESC)) renderAnsi(pre, raw);
          else pre.textContent = raw;
          // Kept for the reload, and capped there rather than here: the live
          // pane shows everything the job produced, and only what goes to disk
          // is bounded.
          runFor(event.jobId).output = raw;
          // The folded line says how much it has said, and it is still saying.
          refreshToolSummary(card);
          // The end of a running command, not "the end if we happen to still
          // be near it". `follow()` says why the position test cannot answer
          // this one.
          follow();
        }
        break;
      }

      /**
       * A long agentic run, made visible.
       *
       * The agent sends this from the eighth round on — below that a count is
       * noise, since three tool calls is an ordinary answer. It goes in the
       * composer hint because that is the text beside the Stop button, which is
       * what you are deciding about when you wonder how long this has been
       * going.
       */
      /**
       * The vendor said "not so fast", and the agent is waiting it out.
       *
       * On the turn that is waiting, because that is the thing that has
       * stopped — a line in the composer would explain the pause somewhere
       * other than where the pause is visible.
       *
       * Counted down rather than stated once: "retrying in 30s" written at the
       * start stops being true immediately, and a reply sitting still for half
       * a minute under a stale label is the same hang the compact button used
       * to be.
       *
       * Its own element, never the bubble: a 429 on a later tool round arrives
       * with text already written, and writing the countdown into the bubble
       * would delete the reply so far.
       */
      /*
       * Another conversation working for this one (chat/delegate.js). Only
       * its progress comes here — its reply arrives as the call's result — and
       * any command it asks to run, which is put to whoever reads this turn,
       * since nobody may be reading that one.
       */
      case 'agent_progress': {
        const asked = cards.get(event.callId);
        const name = event.agent?.name ?? 'agent';
        if (event.phase === 'started') {
          setAgentModel(asked, event.agent);
          setAgentLine(asked, `Working in “${event.agent?.title ?? name}”`);
        } else if (event.phase === 'writing') {
          setAgentLine(asked, `Writing · ${Number(event.chars ?? 0).toLocaleString()} characters`);
          working.set(`${name} is writing`);
        } else if (event.phase === 'approval' && event.request?.jobId) {
          const drawn = cards.get(event.request.jobId);
          if (!drawn?.querySelector('.tool-actions')) {
            drawn?.remove();
            cards.set(event.request.jobId, placeCard(agentApprovalCard(event.request, event.agent)));
          }
          setAgentLine(asked, 'Waiting for your approval');
          working.set('Waiting for your approval');
        } else if (event.phase === 'tool') {
          const command = cards.get(event.jobId);
          if (command && command !== asked) {
            command.querySelector('.tool-actions')?.remove();
            if (event.state === 'started') setToolStatus(command, 'Running…');
            else if (event.state === 'denied') setToolStatus(command, 'Denied.', 'bad');
            else setToolStatus(command, `Exit ${event.exitCode ?? 'none'}`, event.exitCode === 0 ? 'ok' : 'bad');
          }
          setAgentLine(asked, `${event.state === 'started' ? 'Running' : 'Ran'} ${oneLine(event.command)}`);
          if (event.state === 'started') working.set(`${name} is running a command`);
        } else if (event.phase === 'error') {
          setAgentLine(asked, event.message ? `Error: ${event.message}` : 'Error');
        } else if (event.phase === 'settling') {
          // Still compacting after its last task: this call goes once that is done (D443).
          setAgentLine(asked, `Waiting for “${event.agent?.title ?? name}” to finish compacting`);
          working.set(`Waiting for ${name} to finish compacting`);
        } else if (event.phase === 'idle_compacting') {
          // Writing its summary after 10 min idle, which nobody can stop: this
          // call goes once that is done (D458).
          setAgentLine(asked, `Waiting for “${event.agent?.title ?? name}” to finish its idle compaction`);
          working.set(`Waiting for ${name} to finish its idle compaction`);
        } else if (event.phase === 'in_queue') {
          // In the child's line (D459), waiting for its compaction or another
          // conversation's task to end instead of being refused (D528).
          const title = event.agent?.title ?? name;
          const place = Number.isFinite(event.position) ? ` · ${placeLabel(event.position)}` : '';
          const why = event.reason === 'compacting' ? ` · waiting for “${title}” to finish compacting`
            : event.reason === 'task' ? ` · waiting for “${title}” to finish “${event.for ?? 'another conversation'}”'s task` : '';
          setAgentLine(asked, `In ${name}'s queue${place}${why}`);
          working.set(`Waiting for ${name}`);
        } else if (event.phase === 'queued') {
          // Still on another task for this conversation; this call goes next (D444).
          setAgentLine(asked, `Waiting for “${event.agent?.title ?? name}” to finish its task for this conversation`);
          working.set(`Waiting for ${name}`);
        }
        follow();
        break;
      }

      // The conversation's model was rate-limited, or overloaded past its
      // retries (D457), and the rest of the turn runs on its fallback (D385):
      // the reply is stamped with the one answering, and says why.
      case 'fallback':
        turnProvider = event.provider ?? turnProvider;
        turnModel = event.model ?? turnModel;
        turnEffort = null;
        turnFallback = { from: event.from, reason: event.reason ?? 'rate_limited' };
        stampWho(target(), { provider: turnProvider, model: turnModel, effort: turnEffort });
        markFallback(first, turnFallback);
        working.set(`Moved to ${event.model ?? 'the fallback'}`);
        break;

      // The model wrote a command record itself (D456): the agent ran nothing
      // that round asked for, and the reply says so where it is read.
      case 'made_up':
        turnMadeUp = Number.isInteger(event.rounds) ? event.rounds : turnMadeUp + 1;
        markMadeUp(first, turnMadeUp);
        break;

      // A steer or an agent's answer the turn took at a round (D478): shown in
      // the reply where it was taken, and kept with it.
      case 'arrived': {
        const { type: _t, ...entry } = event;
        if (entry.id && turnArrived.some((x) => x.id === entry.id)) break;
        turnArrived.push(entry);
        addArrivals(target().wrap, [entry]);
        break;
      }

      // What AIDA told the model in front of the question (D462): kept on the
      // line, so every later turn sends it exactly as this one did.
      case 'update': {
        const asked = messages.find((m) => m.id === event.messageId && m.role === 'user');
        if (asked && typeof event.text === 'string') asked.update = event.text;
        break;
      }

      case 'rate_limited': {
        target().wrap.classList.remove('is-quiet');
        showWait(target().wrap, event.waitMs);
        working.set('Waiting to retry');
        break;
      }

      /*
       * Something else failed and the agent is trying again.
       *
       * A gateway 502, a Cloudflare 520, a connection that never landed. Every
       * 4xx and 5xx is retried now before the first token, and this is what
       * makes that visible — without it a turn that took three attempts is a
       * turn that sat still for three seconds for no stated reason, which is
       * the hang the rate-limit countdown already exists to prevent.
       *
       * Its own case rather than `rate_limited`'s, because they are different
       * facts: one is a window that will pass, the other is something upstream
       * being broken, and only the second is worth worrying about.
       */
      case 'retrying': {
        working.set('Waiting to retry');
        target().wrap.classList.remove('is-quiet');
        showWait(target().wrap, event.waitMs, {
          // A failure inside the stream says what kind it was (D457).
          lead: event.kind === 'overloaded' ? 'Provider overloaded'
            : event.kind === 'limited' ? 'Provider rate limited'
              : event.kind === 'dropped' ? 'The reply broke off'
                : event.status ? `Provider error ${event.status}` : 'Could not reach the provider',
          tail: ` (attempt ${event.attempt})`,
          detail: event.message ?? '',
        });
        break;
      }

      /*
       * The model picked stayed rate limited, and the turn went to another
       * (D279). The row is restamped with the one that answered — it is saved
       * with the reply, so the transcript names who said it — and a line says
       * why, so a reply from Haiku under an Opus conversation is not a mystery.
       */
      case 'model_fallback': {
        turnModel = event.to ?? turnModel;
        stampWho(target(), { provider: turnProvider, model: turnModel, effort: turnEffort });
        const note = document.createElement('div');
        note.className = 'turn-note';
        note.textContent = `${event.from} stayed rate limited — answered by ${event.to}`;
        target().wrap?.append(note);
        break;
      }

      /*
       * A reply that met the output cap and is being asked for the rest.
       *
       * In the hint rather than in the transcript, because the answer is one
       * answer that the wire split - a note between the halves would break the
       * bubble the join exists to keep whole, and a code fence across the seam
       * would render as two broken blocks. The hint is where "this is still
       * going, and Stop ends it" already lives.
       */
      case 'continued': {
        const hint = document.querySelector('.composer-hint');
        if (hint) {
          const cap = event.cap ? ` of ${compact(event.cap)}` : '';
          hint.textContent = event.times === 1
            ? `Hit the output limit${cap} — continuing. Stop ends it`
            : `Continuing past the output limit (${event.times}×) — Stop ends it`;
        }
        break;
      }

      case 'tool_round': {
        const hint = document.querySelector('.composer-hint');
        // Elapsed beside the count, because they answer different questions.
        // The round number says work is happening; the clock says how much of
        // your afternoon it has had, and only the second one decides whether
        // to press Stop.
        if (hint) hint.textContent = `Round ${event.round}${elapsed(event.ms)} — Stop ends it`;
        break;
      }

      // Past 256 KB (D389): the card says how much more it has printed, and
      // that all of it is going to its log.
      // How far a pack has got (D390), on its card while it runs.
      case 'pack_progress': {
        const card = cards.get(event.jobId);
        if (card) setToolStatus(card, packProgressLine(event), 'running');
        break;
      }

      case 'tool_output_logged':
      case 'tool_output_size': {
        const card = cards.get(event.jobId);
        const run = runFor(event.jobId);
        if (event.log) run.log = { path: event.log, parts: 1, bytes: null };
        const size = byteWords(event.bytes);
        if (card) setToolStatus(card, `Running · ${size ? `${size} printed` : 'over 256 KB printed'} · all of it going to ${run.log?.path ?? 'its log'}`, 'running');
        break;
      }

      case 'tool_finished': {
        if (event.agent) {
          const asked = cards.get(event.jobId);
          const ok = event.exitCode === 0;
          const status = `Agent: ${event.status ?? (ok ? 'done' : 'failed')}`;
          if (asked) {
            setAgentLine(asked, '');
            if (event.output) setAgentReply(asked, event.output);
            setToolStatus(asked, status, ok ? 'ok' : 'bad');
            asked.open = false;
          }
          const run = runFor(event.jobId);
          Object.assign(run, { status, tone: ok ? 'ok' : 'bad', output: event.output ?? '', agent: event.agent });
          Object.assign(run, condenseRun(run));
          working.set('Waiting for the model');
          // The answer is output the reader is waiting for, as a command's is.
          catchUp();
          continueTurn();
          recordTurn();
          break;
        }
        const card = cards.get(event.jobId);
        const { status, tone } = runEnding(event);
        if (card) {
          setToolStatus(card, status, tone);
          /*
           * It has ended, so it folds itself.
           *
           * Here and not at the start: a command you are watching is one you
           * chose to watch, and folding it out from under you mid-stream takes
           * away the thing you were looking at. The moment it exits, what was
           * a live pane becomes a record — and a record belongs behind its own
           * one-line summary.
           *
           * Nothing is lost by it. The output stays in the card and in the
           * transcript; only the height goes.
           */
          card.open = false;
        }
        const run = runFor(event.jobId);
        Object.assign(run, { status, tone, ...(event.background ? { background: true } : {}), ...(event.log ? { log: event.log } : {}) });
        // A picture `generate_image` made (D378): shown at once, outside the
        // box, which folds when the turn ends.
        if (event.image?.stored) {
          run.image = event.image;
          if (Array.isArray(event.madeImages)) run.madeImages = event.madeImages;
          for (const image of madeImagesOf(event)) addMadeImage(first.wrap, image);
        }
        // Files `pack_files` made into a download (D390): offered at once,
        // beside the box as a picture is.
        if (event.pack?.stored) {
          run.pack = event.pack;
          addPackCard(first.wrap, event.pack);
        }
        // Files `show_files` put in the chat (D392), read from where they are.
        if (event.shown?.files?.length) {
          run.shown = event.shown;
          addShownFiles(first.wrap, event.shown);
        }
        working.set('Waiting for the model');
        /*
         * The output is condensed here, where the command exits.
         *
         * The card keeps the whole of it — the live view is untouched, and the
         * pane you watched is the pane that stays on screen. What changes is
         * what is *kept*: from here on the panel holds a head, a tail and a
         * count rather than a megabyte of build log it will send back to a
         * model on every turn for the rest of the conversation.
         */
        Object.assign(run, condenseRun(run));
        // The command is over, so the trade is available: this output for a
        // line about what it established. Offered on the live card as well as
        // on a replayed one, because a card drawn during a turn stays on screen
        // until something redraws the log, and until then it is the only
        // rendering of that run there is.
        // A tool round is a boundary like any other — its output is the thing
        // you were waiting for as much as the prose around it.
        catchUp();
        continueTurn();
        // And a boundary is where the turn is written down: everything up to
        // here survives whatever happens to the rest of it.
        recordTurn();
        /*
         * The control goes on **after** the turn is written down, and against the
         * stored copy of the run.
         *
         * `storableRuns` builds fresh objects through `condenseRun`, so the live
         * record and the saved one are different objects with the same contents.
         * A `compactId` written onto the live one lands on nothing that is ever
         * saved, and the record it names is orphaned the moment the turn is
         * written down — which is exactly what happened the first time this was
         * tried live.
         */
        const kept = (own.messages[turnIndex]?.tools ?? []).find((r) => r.id === run.id);
        const actions = card && kept ? runActions(kept, card) : null;
        if (actions) card.append(actions);
        break;
      }

      case 'done': {
        // A turn that finished ends a chain of continues (D526).
        if (autoContinue?.sessionId === own.session?.id) endAutoContinue();
        // Before `recordTurn`, which is the next line: the message is
        // composed there, and a field set after it lands on the previous
        // version of a record that is rewritten in place.
        if (event.spend) turnSpend = event.spend;
        if (Array.isArray(event.sent)) turnSent = event.sent;
        // Before `recordTurn`, which is what writes it down.
        if (Number.isFinite(event.ms)) turnMs = event.ms;
        if (event.aside === 'ping') turnAside = 'ping';
        if (event.scheduled === true) turnScheduled = true;
        const t = target();
        // The last of many writes rather than the only one, and the one that
        // knows the reply is finished. `model` rides with the message so the
        // label survives a reload, a session switch, and the panel being closed
        // and reopened.
        const at = recordTurn();
        if (answer) {
          // The reply is complete, so it is rendered complete: whatever the
          // throttle last drew is a frame behind the last sentence, and a
          // markdown table half-written looks like a mistake rather than a
          // render that has not caught up.
          paint(t.bubble, answer, { now: true });
          // Stamped when it finished, which is the honest time for a reply that
          // may have been written over an hour of tool rounds. The bubble was
          // created when the turn started and has had no time on it until now.
          t.when.textContent = stamp(at);
          t.when.title = new Date(at).toLocaleString();
          t.rounds.textContent = roundsLabel(rounds);
          // `own.messages`, not `messages`: this turn may be finishing into a
          // conversation you have since switched away from, and the module's
          // array is the other one by then.
          drawTook(t.took, turnTook(own.messages, turnIndex), turnEnding(own.messages, turnIndex), own.messages[turnIndex]?.spend);
          // Now, not at creation: the reply had no place in `messages` while it
          // was still being written, and Branch needs somewhere to cut.
          markTurn(t.wrap, turnIndex);
        }
        else if (cards.size === 0 && segments.length === 0) setBubble(t.bubble, '(no content returned)', { plain: true });
        // A trailing bubble with nothing in it. The turn is recorded either
        // way — what it ran and whatever it said in an earlier round — and an
        // empty bubble under a tool card reads as a reply that failed.
        else t.wrap.remove();
        /*
         * A turn that ran more than one command is offered the trade for all of
         * them, here rather than only on a transcript reopened later — at the
         * scale this panel reaches, that offer is the difference between a
         * conversation that can carry on and one that cannot.
         *
         * Taken from the **message**, not from `toolRuns`. `storableRuns` builds
         * fresh objects through `condenseRun`, so the live records and the
         * stored ones are different objects with the same contents: writing a
         * `compactId` onto the live one set it on nothing that gets saved, and
         * the record it named was orphaned the moment the turn was written down.
         */
        const stored = (own.messages[turnIndex]?.tools ?? []).filter((run) => run.id && run.status);
        if (stored.length > 1) {
          const control = collapseTurnControl(stored, { redraw: renderTranscript });
          /*
           * In the box, with the commands it collapses — the place `drawRuns`
           * puts it on a reread, so the live path agrees with it.
           *
           * It was once appended to the log, which put it *below* the reply -
           * so a turn that ran two commands ended with a control about the
           * working rather than with the finding.
           *
           * The other two branches are for a turn with no box, which should
           * not happen with stored runs but costs nothing to cover.
           * `isConnected` because the branch above removes a trailing bubble
           * with nothing in it - a turn that ran commands and said nothing has
           * no answer for this to sit above, and the log's end is then the
           * right place after all.
           */
          if (first.wrap.querySelector(':scope > .tool-group')) setGroupSummarize(first.wrap, control);
          else if (t.wrap.isConnected) t.wrap.before(control);
          else log.append(control);
        }
        // Said as a note rather than an error, because nothing failed: the
        // model stopped for a reason it reported, and the reader needs the
        // reason to know whether the answer is complete.
        // A provider's own words first, where it gave them (D383).
        const why = event.stopDetail ?? STOP_REASONS[event.stopReason];
        if (why) turn('note', why);
        // After the chain, not inside it: the history has just changed, so
        // Clear and Compact become meaningful.
        syncChatBar();
        // Not saved here either: the agent's last write of this turn carries
        // how long it took and how it ended, and it landed before this event
        // reached the panel (D234).
        // Providers that report a window get a usage line; the rest get
        // nothing rather than a fabricated limit.
        // A ping's usage is its own bare question's, not the conversation's
        // (D394): the meter keeps the last chat turn's.
        const share = turnAside ? null : renderContextUsage(event.usage, { provider: turnProvider, model: turnModel });
        if (turnAside) markAside({ wrap: t.wrap }, () => ({ m: own.messages[turnIndex], question: asideQuestion(own.messages, turnIndex) }));
        finish();
        // The reply is complete: unless the reader is reading, come to the end
        // of it.
        catchUp();
        // A scheduled turn is compacted by the agent once it ends (D394).
        if (!turnScheduled) maybeAutoCompact(share);
        break;
      }

      case 'error': {
        /*
         * Refused because the conversation is already running a turn (D310) —
         * started on another device, by a scheduled task, through the API or
         * by another conversation. Nothing was written: the question is taken
         * back, the words and pictures go back in the box, and the turn that
         * is running is picked up, so what is drawn is what is happening.
         */
        if ((event.code ?? event.error) === 'busy' && !answer) {
          target().wrap.remove();
          const taken = pendingAsk;
          pendingAsk = null;
          if (taken && own.messages.at(-1)?.id === taken.id) {
            own.messages.pop();
            taken.wrap.remove();
            if (!input.value.trim()) input.value = taken.text;
            if (taken.images.length) {
              attachedTabsContext = [...attachedTabsContext, ...taken.images];
              updateAttachmentUI();
            }
          }
          notice(`Not sent: ${event.message ?? event.detail ?? 'this conversation is busy'} Your message is back in the box.`);
          finish();
          syncChatBar();
          reattachLiveTurn();
          break;
        }
        // Drop the empty assistant turn and show why, so the transcript
        // doesn't keep a blank bubble that looks like a successful reply.
        const t = target();
        if (!answer) t.wrap.remove();
        // Half an answer is still an answer, and this is the last chance to
        // draw it: the throttle is cleared by `finish()` a few lines down.
        else paint(t.bubble, answer, { now: true });
        // What it managed before the error is still what it did. The last
        // round already wrote itself down; this keeps anything said since.
        recordTurn();
        {
          const failedOn = { provider: turnProvider, model: turnModel };
          const said = turn('error', explain(event)).wrap;
          // A dropped connection: the same model again, up to three times,
          // before the model choice (D526).
          const sessionId = own.session?.id ?? null;
          const tries = autoContinueTries(sessionId);
          const waitMs = sessionId && sessionId === session?.id ? autoContinueWait(event?.code, tries) : null;
          if (waitMs !== null) {
            scheduleAutoContinue(said, event, failedOn, { sessionId, attempt: tries + 1, waitMs });
          } else {
            if (autoContinue?.sessionId === sessionId) endAutoContinue();
            offerRecovery(said, event, failedOn);
          }
        }
        finish();
        break;
      }

      // The agent's 15s heartbeat, forwarded so the service worker has traffic
      // to stay alive on while a tool runs. Nothing to draw — but it is load
      // bearing on the way here, so it is named rather than left to fall
      // through as an unknown type somebody later "cleans up".
      case 'ping':
        break;

      /*
       * The turn reached an ending, whatever kind.
       *
       * Sent for every one of them, which is the point: a clean turn reports
       * its own duration on `done`, and a turn that was stopped or that failed
       * never sends `done` at all — so the one side that knew how long it had
       * run had no way to say. Arrives after `done` on a clean turn, where it
       * changes nothing.
       */
      case 'kept':
        // A stopped turn's finished rounds (D537), written with it on `ended`.
        if (Array.isArray(event.sent)) turnSent = event.sent;
        break;
      case 'ended': {
        if (Number.isFinite(event.ms)) turnMs = event.ms;
        if (event.state === 'stopped' || event.state === 'failed') turnEnded = event.state;
        // Written down again, because the record was made before this was
        // known — `recordTurn` rewrites the same message in place.
        recordTurn();
        const t = target();
        if (t?.took) {
          drawTook(t.took, turnTook(own.messages, turnIndex), turnEnding(own.messages, turnIndex), own.messages[turnIndex]?.spend);
        }
        break;
      }
      case 'closed':
        finish();
        break;
    }
    // Whatever just went into the log went in above the working line.
    working.pin();
    // And the latest of it is where the view goes, unless you are using the
    // panel. `scroll()` inside `turn()` and the cards asks about position,
    // which a tall card fails on its own height.
    if (port === myPort && (own.session?.id ?? null) === (session?.id ?? null)) {
      // A turn picked up from another device arrives as one snapshot, which
      // is a sync like any other and glides there; the stream after it jumps,
      // because a smooth scroll cannot keep up with text still arriving.
      if (event.type === 'snapshot') catchUpSoon();
      else follow();
    }
  });

  /*
   * A channel that goes away underneath a running turn is not a finished turn.
   *
   * `finish()` alone stops the cursor and clears the busy state, which is
   * exactly what a completed reply looks like — so a worker collected mid-run,
   * or an agent that went away, read as the model having simply stopped. That
   * is the whole of "it stopped suddenly with no error": there was no error,
   * and nothing was watching for its absence.
   *
   * `finish()` nulls `port`, and a clean end always arrives as `closed` first,
   * so a port still set here means the turn never got to say goodbye.
   */
  // Refresh's way in (D309): the agent says this turn is over, and this panel
  // never heard — the stream it was drawing from went quiet instead of
  // closing. Ended the way a dropped stream is, minus the note: the agent has
  // answered, so nothing was cut.
  endDrawnTurn = () => {
    if (port !== myPort) return;
    try {
      myPort.disconnect();
    } catch {
      /* already gone */
    }
    if (answer) paint(target().bubble, answer, { now: true });
    recordTurn();
    finish();
  };
  port.onDisconnect.addListener(async () => {
    const cut = port !== null;
    finish();
    if (!cut) return;

    // Drawn whole before anything else, for the same reason it is recorded
    // here: this is the turn most likely to be read back, and the least likely
    // to have had a repaint since its last sentence.
    if (answer) paint(target().bubble, answer, { now: true });
    // Whatever ran and whatever was said is written down first, whichever way
    // the next two lines go.
    recordTurn();

    /*
     * A dropped socket is a reader leaving, and the turn is the agent's.
     *
     * This used to go straight to the note below, which says the turn was cut
     * — and since 2026-08-25 that is simply untrue: the agent keeps running a
     * turn nobody is attached to, on purpose. Measured live, the wrong half of
     * this was doing real damage: a turn at round 42 lost its socket, was
     * declared over, had its mark deleted, and was still running on the agent
     * thirty minutes later with no subscriber — while the panel showed the
     * empty line for it and switching conversations could never get it back.
     *
     * So: ask the agent. If it still has this turn, pick it up again when this
     * is the conversation on screen, and leave the mark for the swap back when
     * it is not. The note is for the case where the turn really is gone.
     */
    await refreshLiveTurns();
    if (liveTurns.get(own.session?.id)?.working) {
      if (own.session?.id === session?.id) attachLiveTurn();
      return;
    }

    // Refused by `offerRetry` itself on the turns where it would be wrong: a
    // drop before the model said anything leaves the question at the end of
    // the conversation and is a clean re-ask, while one that cut a reply in
    // half leaves that half and is not.
    offerRetry(turn('note', 'The connection to the agent dropped before the reply finished — '
      + 'the turn was cut, not completed. Check the agent window; a command it had '
      + 'already started is still running there.').wrap);
  });
  // Following a turn the agent already has, rather than starting one.
  //
  // Same listener, same switch, same cards — the only difference is where the
  // first frame comes from. That is deliberate: two renderers for one kind of
  // event is how a re-attached turn starts drawing subtly differently from a
  // live one, and the difference only shows up on the runs nobody watched.
  if (followId) {
    liveTurnId = followId;
    port.postMessage({ type: 'start', turnId: followId });
    return;
  }

  port.postMessage({
    type: 'start',
    payload: {
      // Role and content only. The panel also keeps `model` on each assistant
      // message so the transcript can say who wrote what, and that is the
      // panel's bookkeeping — a provider has no use for it, and sending fields
      // an adapter does not expect is how a strict vendor starts rejecting
      // turns for a reason nobody can see.
      // The live portion, not the archive. What a compaction covers is
      // represented by its summary, which the agent adds to the system prompt
      // from this session's short-term memory.
      messages: forWire(liveView().tail),
      provider: selectedProvider ?? undefined,
      // The conversation's own model and rung, named on every turn. The agent
      // pins the model for the whole turn from this, so a switch made while
      // this one runs cannot move its later rounds — and two conversations can
      // hold different models at once, which one shared setting could not
      // express ([D188](../../SUMMARIZE.md#d188)).
      model: selectedModel ?? undefined,
      effort: appliedEffort ?? undefined,
      // Exactly what the Instruction pane shows. Memory is *not* folded in
      // here: the agent holds it, so sending a copy would let the two drift
      // and the Overview would be a view of the wrong one.
      system: systemForTurn() || undefined,
      // Which conversation this belongs to. The agent reads its memory, its
      // chosen skills and tools, and its working directory from this.
      sessionId: session?.id,
      // Named before it is written, so a turn can be picked up and its reply
      // rewritten rather than duplicated.
      messageId,
      /*
       * The question, as it is to be stored (D234).
       *
       * The *stored* line rather than the wire one above: `forWire` folds a
       * turn's evidence into its content and carries attached images, and
       * writing that into the transcript would record the picture twice. The
       * id is this panel's own, so the record and the screen name the same
       * line and a second device rewrites rather than duplicates it.
       *
       * The last question in the conversation, which on a retry is the one
       * being asked again — so re-asking rewrites that line rather than
       * adding another copy of it.
       */
      question: storedQuestion(own.messages),
    },
  });

  // After the post, never before it: counting is a round trip to the agent,
  // and a turn that waited on it would be slower to start for a number that
  // is only ever decoration.
  countOutgoing({
    provider: selectedProvider ?? defaultProvider,
    model: selectedModel,
  });
}

/**
 * Offer to run the failed turn again.
 *
 * Only when the conversation ends with a question of yours — which is every
 * failure before the first token, and every one where the agent's own attempts
 * ran out. Those are the cases where re-asking is exactly re-asking.
 *
 * A turn that broke *after* saying something has recorded what it said, so the
 * conversation ends with a half-written reply instead. Retrying there would
 * either duplicate it or throw away work already on screen, and neither is
 * what a button called "Try again" should do — that turn keeps its half-answer
 * and its ordinary controls.
 *
 * No duplicate is possible on the path that is offered: `runTurn` builds its
 * payload from `messages` at the moment it sends, and the unanswered question
 * is already the last thing in it.
 */
function offerRetry(wrap) {
  if (!wrap || messages.at(-1)?.role !== 'user') return;
  const row = document.createElement('div');
  // Not `.turn-actions`: that row is hidden until the turn is hovered, which
  // is right for Copy and wrong for the one control that says what to do about
  // what just went wrong.
  row.className = 'turn-retry';
  row.append(retryButton(wrap));
  wrap.append(row);
}

/** Try again: the same question, on the same model. */
function retryButton(wrap) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'linky';
  button.textContent = 'Try again';
  button.setAttribute('aria-label', 'Send the same question again');
  button.addEventListener('click', () => {
    // A turn already running would end up with two ports writing into one
    // transcript. The button is drawn on a finished turn, but a reader can be
    // quick and the panel can be redrawn underneath one.
    if (turnInFlight) return;
    wrap.remove();
    runTurn();
  });
  return button;
}

/**
 * Failures no other model can help with: the panel, the pairing or the agent
 * itself. Every other failure is offered Continue (D364).
 */
const NOT_THE_MODEL = new Set(['not_paired', 'agent_unreachable', 'extension_stale']);

/** What a continued turn says, when the model had already started its answer. */
const CONTINUE_TEXT = 'Continue from where you stopped.';

/**
 * A dropped connection is continued on the same model before anything is
 * asked of you (D526): up to three times, after these waits, then the usual
 * Try again and Continue with [model]. Only `connection_failed`: a limit, a
 * sign-in or a refusal would fail the same way again.
 */
const AUTO_CONTINUE_WAITS_MS = [2_000, 5_000, 10_000];

/** The chain in progress: `{ sessionId, tries, timer, row }`, or null. */
let autoContinue = null;

/** How long to wait before try `tries + 1`, or null when this failure is not continued. */
function autoContinueWait(code, tries) {
  if (code !== 'connection_failed') return null;
  return Number.isInteger(tries) && tries >= 0 && tries < AUTO_CONTINUE_WAITS_MS.length ? AUTO_CONTINUE_WAITS_MS[tries] : null;
}

/** The line on the failed turn while it waits to continue. */
function autoContinueText(model, attempt, ms) {
  return `Connection closed · continuing on ${model || 'the same model'} (${attempt} of ${AUTO_CONTINUE_WAITS_MS.length}) in ${Math.round(ms / 1000)} s`;
}

/** Tries spent in this conversation's chain so far. */
const autoContinueTries = (sessionId) => (autoContinue && autoContinue.sessionId === sessionId ? autoContinue.tries : 0);

/** End the chain: its timer, its line, and its count. */
function endAutoContinue() {
  if (!autoContinue) return;
  clearTimeout(autoContinue.timer);
  autoContinue.row?.remove();
  autoContinue = null;
}

/**
 * Wait, then continue the failed turn on the same model (D526). The line
 * says which try it is and has Stop, which ends the chain and offers what a
 * failure always offers.
 */
function scheduleAutoContinue(wrap, event, failed, { sessionId, attempt, waitMs }) {
  if (autoContinue) clearTimeout(autoContinue.timer);
  const row = document.createElement('div');
  row.className = 'turn-retry turn-auto-continue';
  const label = document.createElement('span');
  label.className = 'turn-auto-label';
  label.textContent = autoContinueText(failed.model, attempt, waitMs);
  const stop = document.createElement('button');
  stop.type = 'button';
  stop.className = 'linky';
  stop.textContent = 'Stop';
  stop.title = 'Do not continue automatically';
  stop.addEventListener('click', () => {
    endAutoContinue();
    offerRecovery(wrap, event, failed);
  });
  row.append(label, stop);
  wrap.append(row);
  const timer = setTimeout(() => {
    const chain = autoContinue;
    if (!chain || chain.timer !== timer) return;
    chain.row?.remove();
    chain.row = null;
    // Not on screen any more, or something else began: ask, as any failure does.
    if (turnInFlight || session?.id !== sessionId) {
      autoContinue = null;
      offerRecovery(wrap, event, failed);
      return;
    }
    wrap.remove();
    continueSameModel();
  }, waitMs);
  autoContinue = { sessionId, tries: attempt, timer, row };
}

/** Ask again on the conversation's own model, or carry on from a half-written reply (D526). */
function continueSameModel() {
  if (messages.at(-1)?.role === 'user') {
    setBusy(true);
    runTurn();
    return;
  }
  messages.push({ id: newId('m'), role: 'user', content: CONTINUE_TEXT, at: Date.now(), continued: true, autoContinued: true });
  const drawn = turn('user', CONTINUE_TEXT, '', messages.length - 1, messages.at(-1).at);
  markContinued(drawn, { auto: true });
  pendingAsk = { id: messages.at(-1).id, wrap: drawn.wrap, text: '', images: [] };
  syncChatBar();
  setBusy(true);
  runTurn();
}

/**
 * What to do about a failed turn (D364): **Try again**, as before, when no
 * reply was written yet; and **Continue with [model]**, on any failure that
 * came from the model's side — a limit reached, a sign-in expired, the
 * provider down.
 *
 * Continue switches the conversation's model for good, exactly as Apply does:
 * the limit will still be there on the next turn. It then asks again when
 * nothing was written, or, when part of a reply or some commands were, sends
 * `CONTINUE_TEXT` so the new model carries on from what is already there —
 * which it sees, commands and their output included. That line is marked as
 * Continue's, not the person's typing.
 *
 * The list is the chat picker's, less the model that failed, starting at the
 * first other one.
 */
function offerRecovery(wrap, event = {}, failed = {}) {
  if (!wrap) return;
  const row = document.createElement('div');
  row.className = 'turn-retry';
  if (messages.at(-1)?.role === 'user') row.append(retryButton(wrap));

  const failedModel = failed.model ?? providerCache.find((p) => p.name === failed.provider)?.model ?? '';
  const failedKey = failed.provider ? `${failed.provider}::${failedModel}` : null;
  const choices = NOT_THE_MODEL.has(event?.code) ? [] : chatChoices(providerCache).filter((c) => choiceKey(c) !== failedKey);
  if (choices.length) {
    const label = document.createElement('span');
    label.className = 'turn-continue-label';
    label.textContent = 'Continue with';
    const select = document.createElement('select');
    select.className = 'turn-continue-model';
    select.setAttribute('aria-label', 'Model to continue with');
    for (const choice of choices) select.append(new Option(choice.label, choiceKey(choice)));
    select.value = choiceKey(choices[0]);
    hoverTitle(select, () => chosenText(select));
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'linky turn-continue';
    go.textContent = 'Continue';
    go.title = 'Switch this conversation to that model and carry on';
    go.addEventListener('click', () => continueWith(wrap, select.value));
    const group = document.createElement('span');
    group.className = 'turn-continue-group';
    group.append(label, select, go);
    row.append(group);
  }
  if (row.children.length) wrap.append(row);
}

/** Switch to `key` as Apply would, then carry on (D364). */
async function continueWith(wrap, key) {
  if (turnInFlight || !session) return;
  const picker = el('chatModel');
  if (!picker) return;
  picker.value = key;
  if (picker.value !== key) {
    notice('That model is no longer offered. Choose another.');
    return;
  }
  // As a change in the picker would: the new model's rungs, tier and cache,
  // and the rung on show kept where the new model offers it (D369).
  renderChatEffort(providerCache, { carry: shownEffort() });
  await applyChatModel();
  // Refused: Apply has said why, and nothing is sent on the old model.
  if (`${session.provider}::${session.model ?? ''}` !== key) return;
  if (turnInFlight) return;
  wrap.remove();
  if (messages.at(-1)?.role === 'user') {
    runTurn();
    return;
  }
  // Part of a reply is there: a line saying to carry on, and not the box's
  // attachments, which are for the next thing typed.
  messages.push({ id: newId('m'), role: 'user', content: CONTINUE_TEXT, at: Date.now(), continued: true });
  const drawn = turn('user', CONTINUE_TEXT, '', messages.length - 1, messages.at(-1).at);
  markContinued(drawn);
  pendingAsk = { id: messages.at(-1).id, wrap: drawn.wrap, text: '', images: [] };
  // No `readerSent()`: it is Send's alone (flow-ui), and Continue is pressed
  // on the failed turn, which is already at the end.
  syncChatBar();
  setBusy(true);
  runTurn();
}

/** A line Continue sent, not the person (D364). */
/** Why a reply was answered by the fallback, as its line says it (D385, D457, D542). */
const FALLBACK_WHY = {
  rate_limited: 'was rate-limited',
  overloaded: 'was overloaded',
  out_of_credit: 'was out of credit',
  refused: 'refused the key or sign-in',
  server_error: 'had a server error',
};

/**
 * "Answered by the fallback · gpt-5.5 was rate-limited" over a reply the
 * conversation's fallback answered (D385). The row above already names the
 * model that did; this says why it is not the conversation's own.
 */
function markFallback(t, fallback) {
  if (!t?.wrap || !t.bubble || !fallback?.from?.model) return;
  const line = t.fallbackLine ?? document.createElement('div');
  line.className = 'turn-fallback';
  const why = FALLBACK_WHY[fallback.reason] ?? 'was rate-limited';
  line.textContent = `Answered by the fallback · ${fallback.from.model} ${why}`;
  line.title = `${providerShown(fallback.from.provider)} · ${fallback.from.model} ${why}, so the rest of the turn ran on this chat’s fallback (Settings).`;
  if (!t.fallbackLine) {
    t.wrap.insertBefore(line, t.bubble);
    t.fallbackLine = line;
  }
}

/**
 * A reply that wrote a command record itself (D456).
 *
 * A `[ran] … [output] … [/ran]` block in the words of a reply is never AIDA's:
 * the model wrote output for a command nobody ran. The agent runs nothing that
 * round asked for, and this line says so above the reply, so the block is not
 * read as something that happened.
 */
function markMadeUp(t, rounds) {
  if (!t?.wrap || !t.bubble || !rounds) return;
  const line = t.madeUpLine ?? document.createElement('div');
  line.className = 'turn-made-up';
  line.textContent = rounds > 1
    ? `Made-up command results in ${rounds} rounds · nothing those rounds asked for was run`
    : 'Made-up command results · nothing that round asked for was run';
  line.title = 'The model wrote a command and its output in its reply without running it. Any command block inside the reply text is invented; AIDA held back the tool calls it made in that round.';
  if (!t.madeUpLine) {
    t.wrap.insertBefore(line, t.bubble);
    t.madeUpLine = line;
  }
}

function markContinued(t, { auto = false } = {}) {
  const label = t?.wrap?.querySelector('.who > span');
  if (!label) return;
  t.wrap.classList.add('is-continued');
  label.textContent = 'Continue';
  label.title = auto
    ? 'Sent automatically on the same model, after the connection closed'
    : 'Sent by Continue with another model, after a failed turn';
}

function explain(event) {
  const map = {
    not_paired: 'Not paired with the agent. Open Setup.',
    agent_unreachable: 'The agent is not running. Start it with npm start.',
    no_provider_configured: 'No AI provider is configured. Set ANTHROPIC_API_KEY and restart the agent.',
    missing_api_key: 'The provider has no API key. Set ANTHROPIC_API_KEY and restart the agent.',
    unauthorized: 'The provider rejected the API key.',
    // With the provider's own words (D499): whether it is this account's
    // quota or the model's capacity, and when it clears, is in them; the
    // fixed line alone could not say why another model was refused too.
    rate_limited: event.message && !/^Rate limited\.?$/i.test(event.message)
      ? `Rate limited by the provider — ${event.message}`
      : 'Rate limited by the provider — try again shortly.',
    refusal: event.message ?? 'The model declined this request.',
    connection_failed: 'Could not reach the provider.',
    // A 200 with a page in it rather than a stream — a Cloudflare challenge,
    // a captive portal, an interstitial. Named, because the alternative was an
    // empty bubble and no error at all.
    not_a_stream: event.message
      ? `The provider answered with a page rather than a reply: ${event.message}`
      : 'The provider answered with a page rather than a reply.',
    empty_response: 'The provider returned an empty reply.',
    extension_stale: STALE_WORKER,
  };
  if (map[event.code]) return map[event.code];
  // An HTTP status with nothing mapped to it still has to read as a sentence.
  // `describeHttpError` on the agent side has already turned the body into one
  // line — a Cloudflare page into its title rather than into its markup — so
  // there is something worth showing here even for a code nobody anticipated.
  if (/^http_\d+$/.test(event.code ?? '')) {
    return event.message ?? `The provider returned ${event.code.replace('http_', 'HTTP ')}.`;
  }
  return event.message ?? event.code ?? 'Something went wrong.';
}

/**
 * The one failure whose fix is neither in the agent nor in this page.
 *
 * An extension page reloads its own code; the service worker keeps whatever it
 * started with. So a button can be sending a message type this build defines
 * to a worker that predates it, and the only cure is reloading the extension.
 */
const STALE_WORKER =
  'The extension’s background worker is running an older build. '
  + 'Reload AIDA in chrome://extensions, then try again.';

/**
 * Why a turn ended, when the answer is not "because it was finished".
 *
 * A reply truncated by the output cap arrives as a perfectly ordinary `done`:
 * the text simply stops, the bubble closes, and nothing anywhere says so. That
 * is what "it stopped suddenly with no error" is — there was no error, and the
 * reason was riding on the event this handler had been dropping. It is worst
 * in a tool loop, where a round cut off mid-call parses to no call at all, the
 * loop ends because nothing asked for another round, and the stop looks like a
 * decision the model made.
 *
 * Both dialects, because they disagree on the spelling and on nothing else.
 * Anything not named here — `end_turn`, `stop`, `stop_sequence`, `tool_use`,
 * `tool_calls`, or no reason given — is a turn that ended because it was over,
 * and announcing that would be noise on every reply.
 */
const TRUNCATED = 'The reply stopped at the model’s output limit and added nothing further. '
  + 'Ask it to carry on if the answer looks unfinished.';
const STOP_REASONS = {
  max_tokens: TRUNCATED,
  length: TRUNCATED,
  refusal: 'The model declined to carry on with this reply.',
  content_filter: 'The provider stopped this reply on a content filter.',
  pause_turn: 'The provider paused this turn. Send again to pick it up where it left off.',
};

/** Turn any {ok:false} reply into something worth reading. */
function explainReply(res) {
  if (res?.error === 'extension_stale') return STALE_WORKER;
  return res?.detail ?? res?.error ?? 'failed';
}

/* ---------- composer ---------- */

const input = el('input');

/**
 * How tall the composer grows on its own before it starts scrolling.
 *
 * Four lines. It was a flat 160px — about eight at this size — which pushed
 * the transcript off the top of a 345px panel while a pasted paragraph was
 * still being read. Measured from the element's own line height rather than
 * written as a pixel count, so changing the font does not silently change the
 * number of lines.
 */
const COMPOSER_ROWS = 4;

function composerCap() {
  const style = getComputedStyle(input);
  const line = Number.parseFloat(style.lineHeight) || 20;
  const padding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
  return Math.round(line * COMPOSER_ROWS + padding);
}

/**
 * A height the user dragged to, which wins over the automatic one.
 *
 * Null means "follow the text". Once someone resizes the box they have said
 * what they want it to be, and a script that keeps re-deciding after that is
 * fighting them — so the auto-grow stops for good and the box scrolls inside
 * whatever they chose. Remembered across sessions, because a preference that
 * resets every time the panel reopens is not a preference.
 */
let composerHeight = null;
/** The last height *we* applied, so a resize can be told from an auto-grow. */
let composerApplied = 0;

/**
 * Put a remembered height back, clamped to something usable.
 *
 * Not done at load, and that is the whole reason this is a function: a side
 * panel reports `window.innerHeight` as **0** before it has been laid out, so
 * clamping there produced `min(150, 0)` and set the composer to zero pixels.
 * An upper bound measured against a viewport that does not exist yet is not a
 * bound, so it is skipped until one does.
 */
function applyComposerHeight() {
  const viewport = window.innerHeight || document.documentElement.clientHeight || 0;
  const upper = viewport ? Math.round(viewport * 0.6) : Infinity;
  composerHeight = Math.min(Math.max(composerHeight, composerCap()), upper);
  input.style.height = `${composerHeight}px`;
  composerApplied = input.offsetHeight;
}

function autoGrowComposer() {
  if (composerHeight) return;
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, composerCap())}px`;
  composerApplied = input.offsetHeight;
}

input.addEventListener('input', autoGrowComposer);

// A drag is any height change this script did not make. `ResizeObserver` sees
// both, so the two are told apart by comparing against what we last set —
// there is no resize event on a textarea to listen for instead.
//
// Two callbacks are not drags and both were mistaken for one. The Chat panel
// starts `hidden`, so the composer is laid out at **zero** and then jumps to
// its real height when the tab is first opened — measured: that 0 → 38 was
// recorded as a chosen height, the auto-grow switched itself off, and a
// twelve-line paste stayed one line tall.
//
// So: a zero height teaches nothing (the panel is hidden), and the first real
// height is a baseline rather than a choice.
new ResizeObserver(() => {
  const height = input.offsetHeight;
  if (!height) return;
  if (!composerApplied) {
    composerApplied = height;
    // First real layout is also the first moment a stored height can be
    // applied honestly — see `applyComposerHeight` for why it cannot be done
    // at load.
    if (composerHeight) applyComposerHeight();
    return;
  }
  if (Math.abs(height - composerApplied) <= 1) return;
  composerApplied = height;
  composerHeight = height;
  setSettings({ composerHeight: height });
}).observe(input);

/**
 * Enter sends, except where it is the only way to start a new line (a phone),
 * and never while an input method is still composing: the Enter that picks a
 * Chinese or Japanese candidate is not the Enter that sends (D280).
 */
function enterSends(e) {
  if (e.key !== 'Enter' || e.shiftKey) return false;
  if (e.isComposing || e.keyCode === 229) return false;
  return !enterAddsLine();
}

input.addEventListener('keydown', (e) => {
  if (enterSends(e)) {
    e.preventDefault();
    el('composer').requestSubmit();
  }
});
// The page is written with the desktop line; a phone gets its own from the start.
for (const hint of document.querySelectorAll('.composer-hint')) hint.textContent = COMPOSER_HINT;

// Steer (D478): what is typed goes into the running turn at its next round.
el('steerSend')?.addEventListener('click', () => {
  const text = input.value.trim();
  if (!text || !(port || turnInFlight)) return;
  queueMessage(text, { steer: true });
});

el('composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  // A turn is running: queued, sent when it ends, ahead of any agent answer (D459).
  if (port || turnInFlight) {
    queueMessage(text);
    return;
  }
  // Being compacted, here or on another device (D528): queued too, and sent
  // when the compaction is done. Not while this panel compacts to fit the
  // message in the box: the box is locked then, and that message goes next.
  if (ownCompaction() || conversationLocked()) {
    if (input.readOnly) return;
    queueMessage(text);
    return;
  }
  // Nothing is answered on a guess. The button is already disabled for both of
  // these, so this is the second gate — Enter reaches `requestSubmit` without
  // going near the button ([D188](../../SUMMARIZE.md#d188)).
  const refusal = whyCannotSend();
  if (refusal) {
    notice(refusal);
    focusChatEntry();
    return;
  }
  /*
   * Too big for the model it goes to (D467): compacted first, in parts as it
   * needs, and sent once that is done.
   */
  const fit = needsFit();
  if (fit) {
    /*
     * Text alone goes to the agent (D490), whose queue compacts it to fit and
     * then sends it: the panel may close, or open another conversation, and
     * the message still reaches this one. With attachments it cannot (the
     * queue is text only), so the panel compacts and sends it as before.
     */
    if (await queueMessage(text, { quiet: true })) {
      notice(`Compacting first to fit ${fit.model ?? 'this model'}'s ${fit.size.toLocaleString()}-token window; your message is in the queue and goes when that is done.`);
      return;
    }
    const from = session?.id;
    const title = session?.title || 'New session';
    const fitted = await compactUnderLock({ fit });
    // Into the conversation it was typed in, never the one opened meanwhile (D490).
    if (session?.id !== from) {
      holdMessage(from, text);
      // The box is the panel's, not the conversation's: it still shows the message here.
      if (input.value.trim() === text) input.value = '';
      notice(`Not sent: you moved to another conversation while “${title}” was compacted. Your message is back in its box when you open it again; closing the panel before then loses it.`);
      return;
    }
    if (!fitted) {
      notice(`Not sent: the conversation is too big for ${fit.model ?? 'this model'}'s ${fit.size.toLocaleString()}-token window and could not be compacted to fit. Your message is still in the box.`);
      focusChatEntry();
      return;
    }
  }
  input.value = '';
  // Back to one line after sending — unless a height was chosen, which sending
  // a message is no reason to discard.
  if (!composerHeight) {
    input.style.height = 'auto';
    composerApplied = input.offsetHeight;
  }
  ask(text);
});

/** How long a stopped turn is given to close its own stream before this reader leaves. */
const STOP_GRACE_MS = 5_000;

el('stop').addEventListener('click', () => {
  /*
   * Stop says stop, by name.
   *
   * This used to be `port.disconnect()` and nothing else — the socket dying
   * *was* the stop signal, which is why closing the side panel ended an hour
   * of work and why there was no way to express one without the other. The
   * turn is the agent's now, so ending it is a thing you ask for.
   *
   * The route first and the disconnect after: the disconnect only detaches
   * this reader, and a turn that had merely been detached would carry on. Not
   * awaited, because Stop should feel immediate and the agent's answer changes
   * nothing here — a turn that has already ended replies with its final state
   * and a turn that has not is aborted.
   */
  if (!liveTurnId) {
    port?.disconnect();
    port = null;
    setBusy(false);
    return;
  }
  send(MSG.TURN_STOP, { turnId: liveTurnId });
  // The button answers now. The turn answers for itself, a moment later.
  setBusy(false);
  /*
   * The reader is left attached, where it used to be torn down here.
   *
   * Disconnecting in the same breath as asking meant the answer never
   * arrived: the agent stamps the ending on every turn it finishes — a
   * stopped one as much as a clean one — and sends how long it ran as an
   * `ended` event on the way out. Hanging up first threw that away, and a
   * stopped reply was left as the one kind with no duration under it, which
   * is exactly the kind you most want to know the length of.
   *
   * So the stream is allowed to close itself, which is what it does the
   * instant the loop unwinds. The timeout is for a provider that does not
   * honour an abort promptly — this reader should not be attached to a turn
   * nobody can end.
   */
  const waiting = port;
  setTimeout(() => {
    // `finish()` nulls it, so a port that is still this one never closed.
    if (port !== waiting) return;
    port?.disconnect();
    port = null;
    liveTurnId = null;
  }, STOP_GRACE_MS);
});

/**
 * Attach the active page as context. Explicit and visible — page text is
 * untrusted input that flows into a context which can propose shell commands,
 * so it is never pulled in silently.
 */
/**
 * Attach the active page as context.
 *
 * Deliberately explicit and visible: page text is untrusted input that flows
 * into a context which can propose shell commands, so it is never pulled in
 * silently. The user sees exactly what gets attached, in the composer, and can
 * edit or delete it before sending.
 */
el('page').addEventListener('click', async () => {
  const btn = el('page');
  // Guarded rather than disabled: a disabled control is one the eye skips, and
  // the balloon on it is the whole of what this click now shows.
  if (btn.dataset.busy) return;
  btn.dataset.busy = '1';
  const say = (text) => showStatusBalloon(btn, text);
  say('Starting…');

  // Through the agent over CDP, not through `chrome.scripting` — injecting
  // needs host permission for the page's URL, and AIDA lists eight chat sites,
  // so this button used to work on those and quietly fail elsewhere.
  //
  // `text: false`: this attaches an **identity**, not a document. The page text
  // was thousands of characters of navigation and boilerplate spent before the
  // model had read the question, and with `browser-control` the model can fetch
  // exactly the part it wants — by this id — for the cost of one command.
  //
  // Streamed, so each step of finding the page is said on the button as it
  // happens. Finding it was the slow part — one tab that would not answer the
  // focus probe held everything — and it used to be a button that went grey.
  const res = await browserSteps('page', { text: false, hint: await lastFocusedHint() }, (step) => say(step.text));
  delete btn.dataset.busy;

  if (!res.ok) {
    const why = {
      browser_not_connected: 'This browser has no debug port. Start it with the AIDA launcher.',
      no_tab: 'No open tab to read.',
      page_unreadable: 'That page would not answer.',
      not_paired: 'Not paired with the agent.',
    };
    say(why[res.error] ?? `Could not read the page: ${explainReply(res)}`);
    releaseStatusBalloon(btn, 6_000);
    return;
  }

  const page = res.data;
  input.value = [tabReference(page), '', input.value].join('\n');
  input.dispatchEvent(new Event('input'));
  input.focus();
  say(`Attached: ${(page.title || page.url || 'the page').slice(0, 60)}`);
  releaseStatusBalloon(btn, 2_500);
});

/**
 * Say something on a control's balloon, pinned open.
 *
 * The control's own label is kept aside and put back by
 * `releaseStatusBalloon`, so the hover hint it had is what it has again once
 * the status is over. A second status before the release replaces the text
 * and cancels the pending release.
 */
const statusBalloonTimers = new WeakMap();

function showStatusBalloon(host, text) {
  if (!host) return;
  clearTimeout(statusBalloonTimers.get(host));
  if (host.dataset.restLabel === undefined) {
    host.dataset.restLabel = host.getAttribute('aria-label') ?? '';
    host.dataset.restLength = host.getAttribute('data-balloon-length') ?? '';
  }
  host.setAttribute('aria-label', text);
  host.setAttribute('data-balloon-length', 'large');
  host.setAttribute('data-balloon-visible', '');
}

function releaseStatusBalloon(host, afterMs = 0) {
  if (!host) return;
  clearTimeout(statusBalloonTimers.get(host));
  statusBalloonTimers.set(host, setTimeout(() => {
    host.removeAttribute('data-balloon-visible');
    if (host.dataset.restLabel !== undefined) {
      host.setAttribute('aria-label', host.dataset.restLabel);
      if (host.dataset.restLength) host.setAttribute('data-balloon-length', host.dataset.restLength);
      else host.removeAttribute('data-balloon-length');
      delete host.dataset.restLabel;
      delete host.dataset.restLength;
    }
  }, afterMs));
}

/**
 * Which tab Chrome last had active in its last focused normal window.
 *
 * Sent to the agent as a tie-breaker only. While this panel has focus no page
 * reports `hasFocus()`, so with two windows open the agent sees two visible
 * tabs and nothing to choose between them — this is the one fact that can.
 * `normal` so a docked AIDA window is not the answer.
 */
async function lastFocusedHint() {
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
    return tab?.url ? { url: tab.url, title: tab.title ?? '' } : null;
  } catch {
    return null;
  }
}

/**
 * Page or Tabs through the worker's streaming port.
 *
 * Resolves to the same `{ ok, data }` / `{ ok: false, error, detail }` shape
 * `send` gives, so the callers read like they did; `onStep` hears each line as
 * it arrives.
 *
 * A worker from before this port existed ignores the connection outright —
 * no message, no disconnect — so the first event has to arrive within a few
 * seconds or this answers as a stale extension rather than waiting forever.
 * The agent writes its first step the moment the request lands.
 */
const BROWSER_FIRST_EVENT_MS = 8_000;

function browserSteps(kind, body, onStep) {
  return new Promise((resolve) => {
    let finished = false;
    let heard = false;
    const port = chrome.runtime.connect({ name: PORT_BROWSER });
    const finish = (value) => {
      if (finished) return;
      finished = true;
      clearTimeout(silence);
      try { port.disconnect(); } catch { /* already gone */ }
      resolve(value);
    };
    const silence = setTimeout(() => {
      if (!heard) finish({ ok: false, error: 'extension_stale' });
    }, BROWSER_FIRST_EVENT_MS);

    port.onMessage.addListener((event) => {
      heard = true;
      if (event?.type === 'step') onStep?.(event);
      else if (event?.type === 'result') finish({ ok: true, data: event.data });
      else if (event?.type === 'error') finish({ ok: false, error: event.error, detail: event.detail });
      else if (event?.type === 'closed') finish({ ok: false, error: 'failed', detail: 'The agent ended without an answer.' });
    });
    port.onDisconnect.addListener(() => finish({ ok: false, error: 'failed', detail: 'The extension worker went away.' }));
    port.postMessage({ type: 'start', kind, body });
  });
}

/**
 * A tab, as a line the model can act on.
 *
 * Id first, because it is the part that is unambiguous and the part
 * `browser-control` needs to reach that exact tab — two tabs of one site have
 * the same title and a near-identical URL.
 */
function tabReference(tab) {
  return `Tab ${tab.id} — ${tab.title || 'untitled'}\nURL: ${tab.url}`;
}

/**
 * An element, as a line the model can act on — and a second line for finding it
 * again after the mark is gone.
 *
 * The selector is the payload and the only part that has to be exact: it is
 * what `browser-control` will put in a `querySelector`, and it matches by an
 * attribute AIDA wrote, so it cannot match the wrong element.
 *
 * But it only lives as long as the node does. A framework that rebuilds the
 * DOM — React reconciling, a virtual list recycling a row — creates a fresh
 * element without any attribute it did not put there itself, and the mark goes
 * with it. So the pick also carries how to *recognise* the element: what it is,
 * where it sits, the attributes a framework tends to preserve, and a short
 * fingerprint of its text. Enough to find it again and re-stamp it, which is
 * what the skill tells the model to do.
 *
 * The text is a fingerprint, capped at eighty characters, and not the content:
 * reading the element is still one command away and still the model's job.
 */
function elementReference(pick) {
  const { picked } = pick;
  const clues = [
    picked.describes,
    picked.path ? `path ${picked.path}` : null,
    ...Object.entries(picked.attrs ?? {}).map(([key, value]) => `${key}="${value}"`),
    picked.text ? `text "${picked.text}"` : null,
  ].filter(Boolean);

  /*
   * Which frame it is in, and only when it is in one.
   *
   * A page is not one document, and a selector that does not say which one it
   * belongs to reads as a selector that has gone: `querySelector` in the top
   * frame returns null for a mark inside an iframe, and the skill's answer to a
   * null is to go hunting for the element and re-stamp it — in the wrong
   * document. So the frame travels with the mark, and the `--frame` is spelled
   * out because it is the one part the model cannot work out from the rest.
   *
   * A top-frame pick is the ordinary case and keeps exactly the three lines it
   * had, costing nothing extra.
   */
  const frame = picked.frame;
  return [
    `Element ${picked.selector} on tab ${pick.id}${frame ? `, frame ${frame.index}` : ''} — ${picked.describes}`,
    `URL: ${pick.url}`,
    ...(frame
      ? [`Frame ${frame.index}: ${frame.url} — reach it with CDP eval --frame ${frame.index}`]
      : []),
    `If that mark is gone (the page re-rendered), find it by: ${clues.join(' · ')}`,
  ].join('\n');
}

/**
 * A file on this machine, as a line the model can act on.
 *
 * The path and its name, and nothing else. Same rule as a tab ([D112](../../SUMMARIZE.md#d112))
 * and for the same reason: attaching the *contents* spends the window on
 * something the model may not need a word of, and a 200KB log would be most of
 * a small model's context before the question arrives. So this attaches an
 * identity, and reading it is one command away.
 *
 * The size is on the line because it changes what the model should do. "Read
 * this for me" is a different instruction at 4KB and at 400MB, and a model that
 * cannot see the number will try the same thing either way.
 */
function fileReference(file) {
  // Its name in brackets, always (D319). An upload is stored as
  // `<time>-<hash>.pdf`, so the path alone lost the name it was given — the
  // one a person refers to it by.
  const name = typeof file.name === 'string' && file.name ? ` (${file.name})` : '';
  // No command named: the shell is bash on one machine and PowerShell on
  // another, and the model is told which one it has.
  return `File on this machine: ${file.path}${name} · ${formatBytes(file.bytes)}${file.ext ? ` · .${file.ext}` : ''}`
    + ' — read it with a shell command, in parts if it is large.';
}

/**
 * Several files, one line each.
 *
 * A line is the unit because a line is what can be re-added, removed or edited
 * on its own. The block this replaced could not be: a tag pressed a second time
 * had nowhere to put its file back that was not inside somebody else's list,
 * and deleting one path from the middle of an indented column left a heading
 * describing files that were no longer under it.
 *
 * The size stays on the line because it changes what the model should do —
 * "read this for me" means something different at 4KB and at 400MB.
 */
function fileReferences(files) {
  return files.map(fileReference).join('\n');
}

/** Bytes, in the unit a person would use out loud. */
function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return 'unknown size';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/**
 * Point at an element in the page in front, and put its selector in the draft.
 *
 * The mark is written *into the page* — `data-aida-selector="3"` on the element
 * you clicked — which is what makes the reference exact. A generated CSS path
 * would be a guess that survives until the next render, and the pages worth
 * pointing at are the ones that re-render. The attribute is inert and stays
 * until the page reloads.
 *
 * Numbers are reused: clicking the same element twice gives back the number it
 * already has, so `3` means one element for the life of the page.
 */
/** Whether a pick is waiting on a click, so a second press cancels it. */
let picking = false;

el('pickElement')?.addEventListener('click', async () => {
  const btn = el('pickElement');

  /*
   * The second press ends it.
   *
   * Escape is heard by the page, and the page does not have the keyboard when
   * the press that started the pick landed here — so Escape did nothing exactly
   * when focus stayed in the panel, which is most of the time. The button is
   * where your pointer already is.
   */
  if (picking) {
    btn.textContent = 'Cancelling…';
    const stop = await send(MSG.BROWSER_PICK_CANCEL, {});
    if (!stop.ok) notice(`Could not cancel the pick: ${explainReply(stop)}`);
    return;
  }

  picking = true;
  const wasLabel = btn.textContent;
  // The panel keeps focus while you go and click in the page, so the button
  // has to say that this is now waiting on you — and what pressing it does now.
  btn.textContent = 'Cancel pick';
  btn.setAttribute('aria-pressed', 'true');

  // Every visible tab listens; the one you click in answers. The hint only
  // matters when no tab is visible and one has to be guessed.
  const res = await send(MSG.BROWSER_PICK, { hint: await lastFocusedHint() });
  picking = false;
  btn.textContent = wasLabel;
  btn.removeAttribute('aria-pressed');

  if (!res.ok) {
    const why = {
      browser_not_connected: 'This browser has no debug port. Start it with the AIDA launcher.',
      no_tab: 'No open tab to pick from.',
      page_unreadable: 'That page would not take the picker.',
      pick_timeout: 'The page stopped answering — it may have navigated while you were choosing.',
      not_paired: 'Not paired with the agent.',
    };
    return notice(why[res.error] ?? `Could not pick an element: ${explainReply(res)}`);
  }

  // Escape, a click on nothing, the button pressed again, or forty-five seconds
  // of not choosing. All of them are answers rather than failures, so none of
  // them gets an error card.
  if (!res.data?.picked) return;

  const pick = res.data;
  attachedTabsContext = [...attachedTabsContext, { ...pick, element: true }];
  updateAttachmentUI();

  const line = elementReference(pick);
  const rest = input.value.replace(/^[\s]+/, '');
  input.value = `${line}\n\n${rest}`;
  input.dispatchEvent(new Event('input'));
  input.focus();
  const caret = line.length + 2;
  input.setSelectionRange(caret, caret);
});

el('setup').addEventListener('click', () => chrome.runtime.openOptionsPage());

el('openSidePanelBtn')?.addEventListener('click', async () => {
  await send(MSG.OPEN_SIDE_PANEL);
  window.close();
});

/* ---------- Multi-Tab & Multi-Provider Selection Handlers ---------- */

let attachedTabsContext = [];
/**
 * The conversation's model, and the provider that answers it.
 *
 * Read from the open session rather than held for the panel: a session is bound
 * to a model, so switching conversation switches the model with it, and two
 * conversations may hold different ones at once. Both null means *unbound* —
 * nothing has been chosen — which the composer refuses to send on
 * ([D188](../../SUMMARIZE.md#d188)).
 */
let selectedProvider = null;
let selectedModel = null;
/** The seed for the next New, separate from what any conversation is bound to. */
let lastModelChoice = null;
let defaultProvider = null;
let localInstance = null;
/** Browsers attached to the agent right now: [{ instance, headless }]. */
let attachedBrowsers = [];

/**
 * Offer every attached browser as a place to run Flow.
 *
 * Flow used to be pinned to `localInstance` — the browser showing this panel.
 * That is fine until a browser has no window: a headless instance can never
 * open a panel of its own, so a panel that can only drive its own browser
 * leaves it unreachable. The empty value means "this one", so the common case
 * needs no choice and an unattached browser is never offered.
 */
function renderFlowInstances() {
  const select = el('flowInstance');
  if (!select) return;

  const chosen = select.value;
  select.replaceChildren();

  const here = new Option(
    localInstance ? `This browser (${localInstance})` : 'This browser',
    '',
  );
  select.append(here);

  for (const { instance, headless } of attachedBrowsers) {
    if (instance === localInstance) continue;
    // Say which ones you cannot go and look at, because that changes what you
    // do when a run misbehaves — there is no tab to click over to.
    select.append(new Option(headless ? `${instance} (headless)` : instance, instance));
  }

  // Keep a choice that is still on offer; fall back to this browser rather than
  // silently retargeting a run at whatever happens to be first in the list.
  select.value = [...select.options].some((o) => o.value === chosen) ? chosen : '';
}

/** The browser Flow should talk to: the explicit choice, else this one. */
function flowInstance() {
  return el('flowInstance')?.value || localInstance;
}

/**
 * The wordmark names the computer the agent runs on, as the agent reports it.
 *
 * It named the chosen model, from when Chat had no picker of its own; Chat's
 * model row says that now. What the wordmark can say that nothing else does is
 * *which machine* is answering — the question the web panel raises the moment
 * it is opened from another device. An agent too old to report a name — or a
 * worker still running the build before this — gets "Connected", not the
 * "Connecting" the page started with, which beside a green dot is a lie.
 */
function renderMachineName(machine) {
  const named = typeof machine === 'string' && machine !== '';
  el('agentHost').textContent = named ? machine : 'Connected';
  el('agentHost').title = named ? `The agent is running on ${machine}` : '';
}

/**
 * A model's human name: "GPT-5.6 Luna Pro" rather than
 * "openai/gpt-5.6-luna-pro", and "LFM2.5-230M" rather than "lfm2.5-230m".
 *
 * Null until the provider list has been read, in which case the caller falls
 * back to the provider id — a name that is at least true, rather than blank.
 * Not called `modelLabel`: `turn()` already binds that to the element showing
 * which model wrote a reply, and one of the two would have shadowed the other.
 */
/**
 * A model's human name.
 *
 * `model` is passed in rather than read off the provider, because the provider
 * carries one shared choice and a conversation carries its own — reading
 * `item.model` here named whatever was last applied anywhere, in every
 * conversation ([D188](../../SUMMARIZE.md#d188)).
 */
function displayModelName(providerName, model = selectedModel) {
  const item = providerCache.find((p) => p.name === providerName);
  if (!item || item.ok === false) return null;
  const id = model ?? item.model;
  if (item.type === 'local') return id ?? null;
  const entry = item.models?.find((m) => (m.id ?? m) === id);
  return entry?.label ?? id ?? null;
}

/**
 * The attachment bar: tabs in one section, picked elements in another.
 *
 * They are two different kinds of thing. A tab is a document AIDA will read; an
 * element is a mark AIDA wrote into a page and can find again after a
 * re-render. Side by side in one row they were distinguished only by a border
 * colour, which is not enough to answer "which of these is the button I
 * clicked" at a glance.
 *
 * Every badge drops on its own. Clear was the only exit before, so one wrong
 * tab in a set of five cost you the other four.
 */
/**
 * Can the model that would answer read a picture?
 *
 * Per *model*, not per provider: one endpoint serves models that differ on
 * this, exactly as `tools` does. Local weights never can — none of the three
 * shipped here has an image encoder — so the type answers before the catalogue
 * is consulted.
 *
 * Measured, from OpenRouter's own `input_modalities`, not from a model card.
 */
function modelTakesImages(providerName = selectedProvider ?? defaultProvider, model = selectedModel) {
  const item = providerCache.find((p) => p.name === providerName);
  if (!item || item.type === 'local') return false;
  const chosen = model ?? item.model;
  const entry = item.models?.find((m) => (m.id ?? m) === chosen);
  // Subscriptions default to seeing: their models are stored as bare names
  // with no catalogue entry to say so, and every one the three adapters serve
  // takes images. A model entry that says `images: false` still wins.
  if (SUB_TYPES.has(item.type)) return entry?.images !== false;
  return entry?.images === true;
}

/**
 * Attachments the model cannot use, named.
 *
 * Switching model is allowed to strand an image — you may have attached it
 * before choosing who answers. What is not allowed is sending it in silence:
 * the vendor would refuse the whole request, or worse, answer about a picture
 * it never received.
 */
function strandedImages() {
  return modelTakesImages() ? [] : attachedTabsContext.filter((item) => item.image);
}

function updateAttachmentUI() {
  syncMadeImageTicks();
  const bar = el('attachmentBar');
  // No Tabs section: a tab is attached as its reference line in the draft and
  // nothing else, the way Page always was. The tag beside it was a second copy
  // of the same line that could disagree with the first once either was edited.
  const picks = attachedTabsContext.filter((item) => item.element);
  const files = attachedTabsContext.filter((item) => item.file);
  const images = attachedTabsContext.filter((item) => item.image);

  bar.hidden = attachedTabsContext.length === 0;
  fillAttachGroup('attachElementsGroup', 'attachElementTags', picks);
  fillAttachGroup('attachFilesGroup', 'attachFileTags', files);
  fillAttachGroup('attachImagesGroup', 'attachImageTags', images);
  // Said where the attachment is, not at send time: you should find out that
  // this model cannot see the picture while you are still choosing a model.
  const stranded = strandedImages();
  const warn = el('attachStranded');
  if (warn) {
    warn.hidden = stranded.length === 0;
    warn.textContent = stranded.length
      ? `${displayModelName(selectedProvider ?? defaultProvider) ?? 'This model'} cannot read images — ${stranded.length === 1 ? 'it' : 'they'} will not be sent.`
      : '';
  }
}

function fillAttachGroup(groupId, tagsId, items) {
  const group = el(groupId);
  const tags = el(tagsId);
  if (!group || !tags) return;
  group.hidden = items.length === 0;
  tags.replaceChildren();

  for (const item of items) {
    // An element is identified by its mark, not by the page it is on — the page
    // may already be in the bar beside it, and "example.com" twice says nothing
    // about which of the two is the element.
    // A file is named by its file name, not by its path: the path is the
    // payload and it is nearly all directory, so twenty characters of it is
    // twenty characters of `C:\Users\...` on every badge.
    const label = item.element
      ? `#${item.picked.index} ${item.picked.describes}`.slice(0, 24)
      : item.file
        ? `${item.name} · ${formatBytes(item.bytes)}`
        : item.image
          ? `${item.name.slice(0, 16)} · ${item.width}×${item.height}${item.resized ? ' ↓' : ''}`
          : (item.title ? item.title.slice(0, 20) + '…' : item.url.slice(0, 20));

    const badge = document.createElement('span');
    badge.className = `tag-badge${item.element ? ' is-element' : ''}${item.file ? ' is-file' : ''}${item.image ? ' is-image' : ''}`;
    // `textContent`, not markup: every part of this — the title, the URL, the
    // description of the element — is text the *page* chose.
    const text = document.createElement('span');
    text.textContent = label;
    // The frame line only when there is one, for the reason
    // `elementReference` gives: the page and the document the element is in are
    // not always the same thing, and the tooltip is where you check.
    text.title = item.element
      ? [
        item.picked.selector,
        item.url,
        ...(item.picked.frame ? [`frame ${item.picked.frame.index}: ${item.picked.frame.url}`] : []),
        'Click to find it in the page',
      ].join('\n')
      : item.file
        // The full path lives here rather than on the badge, which is named by
        // the file name for the reason above.
        ? [item.path, 'Click to check it and put its line back in the draft'].join('\n')
        : item.image && item.path
          ? [item.path, 'Click to put its line back in the draft'].join('\n')
          : item.url;

    /*
     * A tag that can be pressed again, and what pressing it does.
     *
     * The same gesture for a selector and for a file, because they are the same
     * promise: this thing is still there, and here is its line back. Both are
     * references to something outside the conversation that can stop being
     * true while the tag sits in the bar — a page re-renders, a file is moved —
     * and the tag is where you find that out.
     *
     * A tab is not in this list on purpose: it is attached as the line already
     * in your draft, so there is nothing to put back and nothing to check.
     */
    const again = item.element ? () => reselectElement(item)
      : item.file ? () => recheckFile(item)
        : item.image ? () => restoreImageLine(item)
          : null;
    if (again) {
      text.className = 'tag-reselect';
      text.setAttribute('role', 'button');
      text.tabIndex = 0;
      text.addEventListener('click', again);
      text.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          again();
        }
      });
    }
    badge.append(text);

    // A look at it in a new tab: pictures and text only (D328).
    if (previewable(item)) {
      const look = document.createElement('button');
      look.type = 'button';
      look.className = 'tag-preview';
      look.textContent = '↗';
      look.title = 'Preview in a new tab';
      look.setAttribute('aria-label', `Preview ${label} in a new tab`);
      look.addEventListener('click', () => previewAttachment(item));
      badge.append(look);
    }

    const drop = document.createElement('button');
    drop.type = 'button';
    drop.className = 'tag-remove';
    drop.textContent = '×';
    // No `data-balloon-pos`, so balloon.css draws nothing: the bar wraps, and a
    // bubble on a 12px control in a wrapping row is clipped as often as not.
    // The label is still the accessible name, which is what it is for.
    drop.setAttribute('aria-label', `Remove ${label}`);
    drop.addEventListener('click', () => {
      // By identity rather than by index: the two sections are filtered views
      // of one list, so a position here is not a position there.
      const at = attachedTabsContext.indexOf(item);
      if (at !== -1) attachedTabsContext.splice(at, 1);
      updateAttachmentUI();
    });
    badge.append(drop);
    tags.append(badge);
  }
}

/**
 * Find a picked element again from its tag.
 *
 * Its tab comes to the front and the agent looks for the mark, then for the
 * clues the pick recorded if the page re-rendered and dropped it. Found: the
 * element is scrolled to and outlined, and its reference goes back into the
 * draft — replacing the old one if the number changed. Not found, or the tab
 * is gone: the tag is removed, because a selector that points at nothing is
 * worse than no selector — the model would act on it.
 *
 * A browser that cannot be reached is *not* a reason to remove it. Nothing
 * looked, so nothing was learned about the element.
 */
async function reselectElement(item) {
  const n = item.picked?.index;
  const res = await send(MSG.BROWSER_RESELECT, { id: item.id, picked: item.picked, port: item.port });
  if (!res.ok) {
    notice(`Could not look for selector #${n}: ${explainReply(res)}`);
    return;
  }

  if (!res.data?.found) {
    const at = attachedTabsContext.indexOf(item);
    if (at !== -1) attachedTabsContext.splice(at, 1);
    updateAttachmentUI();
    notice(res.data?.reason === 'tab_closed'
      ? `Selector #${n} removed — its tab is closed.`
      : `Selector #${n} removed — it is no longer on that page.`);
    return;
  }

  const before = elementReference(item);
  const found = Number.isInteger(res.data.index) && res.data.index > 0 ? res.data.index : n;
  /*
   * Where it actually turned up, which is not always where it was picked.
   *
   * A reload can rebuild the frame as well as the node, and the agent then
   * finds the element by fingerprint in whichever document is holding it. A
   * reference that kept naming the old frame would send the model one document
   * over — and `--frame` would be wrong in a way that reads as the element
   * being gone.
   */
  const movedFrame = (res.data.frame?.index ?? 0) !== (item.picked?.frame?.index ?? 0);
  if (found !== n || movedFrame) {
    const next = { ...item.picked, index: found, selector: res.data.selector ?? item.picked.selector };
    if (res.data.frame) next.frame = res.data.frame;
    else delete next.frame;
    item.picked = next;
    updateAttachmentUI();
  }
  const line = elementReference(item);

  if (input.value.includes(before)) {
    input.value = input.value.replace(before, line);
  } else if (!input.value.includes(line)) {
    const rest = input.value.replace(/^[\s]+/, '');
    input.value = `${line}\n\n${rest}`;
  }
  input.dispatchEvent(new Event('input'));
  input.focus();
}

/**
 * Check a file is still there, and put its line back in the draft.
 *
 * The same gesture `reselectElement` is, and the same three answers. Still
 * there: its line goes back — replaced in place if the size changed, so the
 * draft never carries two lines about one file. **Gone: the tag is removed**,
 * because a path that points at nothing is worse than no path at all — the
 * model would act on it, and find out a turn later at the cost of a request
 * and an approval.
 *
 * Only *gone* removes it. A file that exists but cannot be read is a
 * permission to fix, not an attachment to drop, and a request that failed
 * before it reached the agent learned nothing about the file either way.
 *
 * The size is re-read rather than trusted: a log is a file that grows, and
 * attaching it at 4KB does not mean the model should still be told 4KB an hour
 * later.
 */
async function recheckFile(item) {
  const res = await send(MSG.FILE_STAT, { path: item.path });

  if (!res.ok) {
    if (res.error !== 'not_found') {
      notice(`Could not check ${item.name}: ${explainReply(res)}`);
      return;
    }
    const at = attachedTabsContext.indexOf(item);
    if (at !== -1) attachedTabsContext.splice(at, 1);
    const gone = fileReference(item);
    // The line goes with the tag. Leaving it in the draft would send the model
    // after a file the panel has just established is not there.
    //
    // Longest first, so removing the only attachment takes the blank line that
    // separated it from the question with it rather than leaving the draft
    // starting on an empty line.
    if (input.value.includes(gone)) {
      input.value = input.value.includes(`${gone}\n\n`)
        ? input.value.replace(`${gone}\n\n`, '')
        : input.value.replace(`${gone}\n`, '').replace(gone, '');
      input.dispatchEvent(new Event('input'));
    }
    updateAttachmentUI();
    notice(`${item.name} removed — nothing at that path any more.`);
    return;
  }

  const before = fileReference(item);
  Object.assign(item, res.data);
  const line = fileReference(item);
  if (line !== before) updateAttachmentUI();

  if (input.value.includes(before)) {
    input.value = input.value.replace(before, line);
  } else if (!input.value.includes(line)) {
    const rest = input.value.replace(/^[\s]+/, '');
    input.value = `${line}\n\n${rest}`;
  }
  input.dispatchEvent(new Event('input'));
  input.focus();
}

/* ---------- attaching from this machine ---------- */

/**
 * The Attach menu.
 *
 * Browser context — a tab, several tabs, an element — lives in the bar above
 * the composer. This is the other half: what is on the machine the agent runs
 * on. One control rather than three, because the composer row also carries the
 * hint and Send.
 */
function setAttachMenu(open) {
  const menu = el('attachMenu');
  const button = el('attachMore');
  if (!menu || !button) return;
  // Decided as the menu opens rather than once at load: the model can change
  // between two openings, and an entry that was right a minute ago is not a
  // reason to let you attach something that will be dropped.
  const sighted = modelTakesImages();
  const name = displayModelName(selectedProvider ?? defaultProvider);
  const pictures = [
    ...['attachImage', 'attachShotRect', 'attachShotPage', 'attachShotRegion', 'attachShotWindow', 'attachShotDesktop']
      .map((id) => el(id)),
    ...(el('attachMonitors')?.querySelectorAll('.attach-option') ?? []),
  ];
  for (const option of pictures) {
    if (!option) continue;
    option.disabled = !sighted;
    option.title = sighted ? '' : `${name ?? 'This model'} cannot read images`;
  }
  // Only when it is about to be shown, and only once: this costs a PowerShell
  // start-up, and displays do not come and go while a menu is open.
  if (open) listMonitors();
  menu.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
  if (!open) return;
  // Anchored to the button rather than to the panel, because the composer
  // grows as you type and a fixed offset would drift away from it.
  const box = button.getBoundingClientRect();
  menu.style.left = `${Math.max(8, box.left)}px`;
  menu.style.bottom = `${window.innerHeight - box.top + 6}px`;
}

el('attachMore')?.addEventListener('click', (event) => {
  event.stopPropagation();
  setAttachMenu(el('attachMenu')?.hidden !== false);
});
// Anywhere else closes it, including Escape — a menu that can only be dismissed
// by choosing from it is a menu you cannot back out of.
document.addEventListener('click', (event) => {
  if (!el('attachMenu')?.hidden && !el('attachMenu').contains(event.target)) setAttachMenu(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && el('attachMenu')?.hidden === false) setAttachMenu(false);
});

el('attachFile')?.addEventListener('click', () => {
  setAttachMenu(false);
  const modal = el('filePathModal');
  const input = el('filePathInput');
  if (!modal || !input) return;
  input.value = '';
  el('filePathNote').textContent = WEB_PANEL
    ? 'Browse… uploads from this computer into AIDA\'s uploads folder on the agent\'s; a typed path is one on the agent\'s computer. AIDA reads the parts it needs, which needs execution enabled.'
    : 'The path is what gets attached, not the contents — AIDA reads the parts it needs, which needs execution enabled.';
  modal.hidden = false;
  input.focus();
});

el('filePathCancel')?.addEventListener('click', () => { el('filePathModal').hidden = true; });
el('filePathInput')?.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') { event.preventDefault(); el('filePathAdd').click(); }
  if (event.key === 'Escape') el('filePathModal').hidden = true;
});

el('filePathAdd')?.addEventListener('click', async () => {
  const input = el('filePathInput');
  const note = el('filePathNote');
  const path = input.value.trim();
  if (!path) return;

  const button = el('filePathAdd');
  button.disabled = true;
  // Checked before it is attached. A mistyped path attaches perfectly happily
  // and fails a turn later, having spent a request and an approval card to
  // report a typo.
  const res = await send(MSG.FILE_STAT, { path });
  button.disabled = false;
  if (!res.ok) {
    showError(note, explainReply(res));
    return;
  }

  el('filePathModal').hidden = true;
  attachFiles([res.data]);
});

/**
 * The machine's own file dialog, opened by the agent.
 *
 * It has to be the agent's: `<input type="file">` hands back a name with no
 * directory — deliberately, and the File System Access API is no different —
 * and a name is not something the shell can read. The panel already knows
 * this, because the picture attached by `Image…` travels as bytes for exactly
 * the same reason a file cannot.
 *
 * Dismissing the dialog leaves this popover open rather than closing it. You
 * pressed Escape on the dialog, not on attaching, and the box is still there
 * for a path you would rather paste.
 */
el('filePathBrowse')?.addEventListener('click', async () => {
  // In the web panel the agent's dialog would open on a screen nobody is in
  // front of, and wait there for ever. The files are on this computer, so
  // this computer's browser picks them and they are uploaded.
  if (WEB_PANEL) {
    el('uploadFileInput')?.click();
    return;
  }
  const note = el('filePathNote');
  const button = el('filePathBrowse');
  button.disabled = true;
  // No spinner and no deadline: the dialog stands until it is answered, and
  // anything that timed out here would be guessing how fast somebody browses.
  const res = await send(MSG.FILE_PICK, {});
  button.disabled = false;
  if (!res.ok) {
    // Including "there is no dialog on this platform", which is why the box it
    // sits beside is still there and still the thing to use.
    showError(note, explainReply(res));
    return;
  }

  const files = res.data?.files ?? [];
  const failed = res.data?.failed ?? [];
  if (files.length === 0) {
    // Dismissed, which is an answer. Nothing is said about it.
    if (failed.length) showError(note, failed[0].detail ?? 'Could not attach that file.');
    return;
  }

  el('filePathModal').hidden = true;
  attachFiles(files);
  // Three of the four attached is the kind of thing you notice a turn later.
  if (failed.length) {
    notice(`${failed.length} of ${files.length + failed.length} could not be attached: ${failed[0].detail}`);
  }
});

/**
 * Put files in the bar and their block at the top of the draft.
 *
 * One path, and one reached through the dialog, land here together: a file
 * attached by typing and a file attached by picking must be the same thing by
 * the time it reaches the composer, or what the model reads would depend on
 * which button was pressed.
 *
 * Already-attached paths are dropped rather than doubled. The bar is a set of
 * things attached, and the same file twice is not two attachments — it is one
 * badge you now have to press × on twice.
 */
function attachFiles(files) {
  const already = new Set(attachedTabsContext.filter((item) => item.file).map((item) => item.path));
  const fresh = files.filter((file) => !already.has(file.path));
  if (fresh.length === 0) {
    notice(files.length === 1 ? 'That file is already attached.' : 'Those files are already attached.');
    return;
  }

  attachedTabsContext = [
    ...attachedTabsContext,
    ...fresh.map((file) => ({ ...file, file: true, url: file.path })),
  ];
  updateAttachmentUI();

  const box = el('input');
  box.value = [fileReferences(fresh), '', box.value].join('\n');
  box.dispatchEvent(new Event('input'));
  box.focus();
}

/**
 * Send bytes from this computer to the agent's uploads folder.
 *
 * The web panel's answer to "a file here is not a path there": once it is in
 * `.aida/uploads/` it has a path the agent's shell can read, and it is
 * attached by that path like anything else. Resolves to the agent's reply.
 */
async function uploadBlob(blob, name) {
  // Said here rather than after a gigabyte has crossed the network to be
  // refused. The agent checks again; this is only the early answer.
  if (blob.size > UPLOAD_MAX_BYTES) {
    return { ok: false, error: 'too_large', detail: `It is ${formatBytes(blob.size)}; the most an upload can be is 1 GB.` };
  }
  // The blob itself, not base64: in the web panel the handler runs in this
  // page, so it is handed over as it is and streamed from disk by fetch.
  if (WEB_PANEL) return send(MSG.FILE_UPLOAD, { name, blob });
  // In the extension the handler is the worker, whose messages carry JSON and
  // no binary, so the bytes cross as base64 (D328). Held to a size a message
  // carries comfortably: a pasted picture, not a disk image.
  if (blob.size > EXTENSION_UPLOAD_MAX_BYTES) {
    return { ok: false, error: 'too_large', detail: `It is ${formatBytes(blob.size)}; from the side panel the most is ${formatBytes(EXTENSION_UPLOAD_MAX_BYTES)}.` };
  }
  return send(MSG.FILE_UPLOAD, { name, data: await blobToBase64(blob), mediaType: blob.type || 'application/octet-stream' });
}

/** The most the extension panel sends as base64 through the worker. */
const EXTENSION_UPLOAD_MAX_BYTES = 32 * 1024 * 1024;

/** The agent's cap on one upload, mirrored for the early answer above. */
const UPLOAD_MAX_BYTES = 1024 * 1024 * 1024;

/** A pasted picture is called `pasted image`; the saved copy wants its extension. */
function nameWithExtension(name, mediaType) {
  if (/\.[a-z0-9]{2,5}$/i.test(name)) return name;
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[mediaType];
  return ext ? `${name}.${ext}` : name;
}

el('uploadFileInput')?.addEventListener('change', async (event) => {
  const picked = [...(event.target.files ?? [])];
  // Cleared so choosing the same file again still fires `change`.
  event.target.value = '';
  if (picked.length === 0) return;

  const note = el('filePathNote');
  const button = el('filePathBrowse');
  const was = button.textContent;
  button.disabled = true;
  button.textContent = 'Uploading…';
  const files = [];
  const failed = [];
  for (const file of picked) {
    const res = await uploadBlob(file, file.name);
    // The File stays with it: the preview is made from it, not fetched back.
    if (res.ok) files.push({ ...res.data, blob: file });
    else failed.push(`${file.name}: ${explainReply(res)}`);
  }
  button.disabled = false;
  button.textContent = was;

  if (files.length === 0) {
    showError(note, failed[0] ?? 'Could not upload that file.');
    return;
  }
  el('filePathModal').hidden = true;
  attachFiles(files);
  if (failed.length) notice(`${failed.length} of ${picked.length} could not be uploaded — ${failed[0]}`);
});

/**
 * A picture is also saved beside the conversation's files, in both panels.
 *
 * It still goes to the model inline, as every picture does; the saved copy is
 * what gives it a path, so a tool can open it and a model that cannot see
 * still knows it is there. The original bytes are saved, not the resized ones
 * sent inline: a tool reading it wants every pixel. Its line goes in the draft
 * the way a file's does, which is what keeps the reference in the transcript
 * after the picture itself is spent.
 *
 * **Both panels since D328.** Pasting is the one way to attach something that
 * has no path, and the side panel's upload simply lands on its own machine.
 * The original blob stays on the item, uploaded once: it is what the preview
 * is made from, so nothing is read twice or fetched back.
 */
async function keepImage(item, blob) {
  const res = await uploadBlob(blob, nameWithExtension(item.name, blob.type || item.mediaType));
  if (!res.ok) {
    notice(`${item.name} is attached, but could not be saved on the agent: ${explainReply(res)}`);
    return { ...item, blob };
  }
  const kept = { ...item, blob, path: res.data.path, url: res.data.path, savedName: res.data.name, savedBytes: res.data.bytes };
  const box = el('input');
  box.value = [imageReference(kept), '', box.value].join('\n');
  box.dispatchEvent(new Event('input'));
  return kept;
}

/**
 * A saved picture, as a line: a file's shape (D319), its name in brackets,
 * and saying it also came inline.
 */
function imageReference(item) {
  const name = item.savedName ?? item.name;
  // The same words as `PICTURE_INLINE`, written here so the line stands alone.
  return `Image on this machine: ${item.path}${name ? ` (${name})` : ''} · ${formatBytes(item.savedBytes ?? item.bytes)}`
    + ' — the same picture is attached to this message when the model can see.';
}

/** How a picture's line ends when it goes with the message, and when it is queued (D528). */
const PICTURE_INLINE = ' — the same picture is attached to this message when the model can see.';
const PICTURE_QUEUED = ' — saved here, not attached to this message: open it with show_files to look at it.';

/* ---------- pictures `generate_image` made (D378) ---------- */

/**
 * Each made picture, read from the agent once: `{ blob }` or `{ error }`, by
 * its folder and stored name. A failed read is forgotten, so the next draw asks again.
 */
const madeImageReads = new Map();

/**
 * Whether a made picture is in `.aida/downloads` (D396), where they are saved
 * now, or `.aida/uploads`, where one made before then still is.
 */
function madeImageInDownloads(image) {
  return image?.folder === 'downloads';
}

function madeImageBlob(image) {
  const downloads = madeImageInDownloads(image);
  const key = `${downloads ? 'downloads' : 'uploads'}/${image.stored}`;
  if (!madeImageReads.has(key)) {
    madeImageReads.set(key, send(downloads ? MSG.DOWNLOAD_PREVIEW : MSG.UPLOAD_PREVIEW, { stored: image.stored }).then(async (res) => {
      try {
        if (!previewCarries(res)) throw new Error(explainReply(res));
        return { blob: await previewBlob(res.data, res.data.mediaType || image.mediaType || 'image/png') };
      } catch (err) {
        madeImageReads.delete(key);
        return { error: err.message };
      }
    }));
  }
  return madeImageReads.get(key);
}

/** A turn's pictures: one strip between its box of commands and its reply. */
function madeImageStrip(wrap) {
  let strip = wrap.querySelector(':scope > .made-images');
  if (!strip) {
    strip = document.createElement('div');
    strip.className = 'made-images';
    wrap.querySelector(':scope > .bubble').before(strip);
  }
  return strip;
}

/**
 * A turn's downloads (D390): one strip beside its pictures, before the reply.
 * Each says what it is and offers Download, Show in Files and Copy path.
 */
/**
 * What reached a reply at a round (D478), above its words: `You · round 12`
 * and what you said, or `Answer from #a3 Title · round 12`, its title opening
 * the agent's conversation. Each once.
 */
function addArrivals(wrap, entries) {
  if (!wrap || !Array.isArray(entries) || !entries.length) return;
  let strip = wrap.querySelector(':scope > .arrived-strip');
  if (!strip) {
    strip = document.createElement('div');
    strip.className = 'arrived-strip';
    const bubble = wrap.querySelector(':scope > .bubble');
    if (bubble) bubble.before(strip);
    else wrap.append(strip);
  }
  for (const a of entries) {
    if (!a || (a.id && [...strip.children].some((n) => n.dataset.id === a.id))) continue;
    const line = document.createElement('div');
    line.className = `arrived arrived-${a.kind === 'steer' || a.kind === 'note' ? a.kind : 'answer'}`;
    if (a.id) line.dataset.id = a.id;
    const head = document.createElement('div');
    head.className = 'arrived-head';
    const at = Number.isFinite(a.round) ? ` · round ${a.round}` : '';
    if (a.kind === 'steer') {
      head.textContent = `You${at}`;
    } else {
      // An agent's note (D487), named as the agent, never as you.
      head.textContent = `${a.kind === 'note' ? 'Note from' : 'Answer from'} ${a.agent ? `${a.agent} ` : ''}`;
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'linky';
      link.textContent = a.title || 'an agent';
      link.title = a.kind === 'note' ? 'Open the conversation that sent it' : 'Open the conversation that answered';
      if (a.sessionId) link.addEventListener('click', () => openSession(a.sessionId));
      head.append(link, `${a.status && a.status !== 'done' ? ` · ${a.status}` : ''}${at}`);
    }
    const body = document.createElement('div');
    body.className = 'arrived-text';
    body.textContent = a.kind === 'steer' || a.kind === 'note' ? (a.text ?? '') : oneLine(answerReply(a.text ?? ''));
    line.append(head, body);
    strip.append(line);
  }
}

/** An answer's reply without the line naming the task, for its one-line summary. */
function answerReply(text) {
  const parts = String(text).split('\n\n');
  return parts.length > 1 ? parts.slice(1).join(' ') : parts[0];
}

function addPackCard(wrap, pack) {
  if (!wrap || !pack?.stored) return;
  let strip = wrap.querySelector(':scope > .made-packs');
  if (!strip) {
    strip = document.createElement('div');
    strip.className = 'made-packs';
    wrap.querySelector(':scope > .bubble').before(strip);
  }
  if ([...strip.children].some((card) => card.dataset.stored === pack.stored)) return;
  strip.append(packCard(pack));
}

/** "Packing · 1.2 GB of 3.4 GB · 120 of 3,410 files" (D390). */
function packProgressLine(p) {
  const done = byteWords(p.bytes) ?? '0 bytes';
  const of = Number.isFinite(p.totalBytes) ? ` of ${byteWords(p.totalBytes) ?? '0 bytes'}` : '';
  const files = Number.isFinite(p.totalFiles) && p.totalFiles > 1
    ? ` · ${(p.files ?? 0).toLocaleString('en-US')} of ${p.totalFiles.toLocaleString('en-US')} files`
    : '';
  return `Packing · ${done}${of}${files}`;
}

function packCard(pack) {
  const card = document.createElement('div');
  card.className = 'made-pack';
  card.dataset.stored = pack.stored;
  const name = document.createElement('strong');
  name.className = 'made-pack-name';
  name.textContent = pack.name ?? pack.stored;
  name.title = pack.path ?? '';
  const facts = document.createElement('span');
  facts.className = 'made-pack-facts';
  facts.textContent = [packWords(pack), formatBytes(pack.bytes)].filter(Boolean).join(' · ');
  const act = (label, title, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'linky made-pack-act';
    b.textContent = label;
    b.title = title;
    b.addEventListener('click', () => onClick(b));
    return b;
  };
  const acts = document.createElement('span');
  acts.className = 'made-pack-acts';
  acts.append(
    act('Download', `Save ${pack.name ?? 'it'}`, () => downloadPack(pack)),
    act('Show in Files', 'Find it in Manage → Files → Downloads', () => showPackInFiles(pack)),
    ...(pack.path ? [act('Copy path', 'Copy its full path on this machine', async (b) => {
      flash(b, (await copyText(pack.path)) ? 'Copied' : 'Copy blocked');
    })] : []),
  );
  card.append(name, facts, acts);
  return card;
}

/** Ratios worth naming, landscape; each is tried the other way up too (D417). */
const NAMED_RATIOS = [[1, 1], [5, 4], [4, 3], [3, 2], [16, 10], [16, 9], [2, 1], [21, 9], [3, 1], [4, 1], [8, 1]];

/**
 * A picture's shape in words (D417): a named ratio when it is one exactly
 * (`16:9`, `21:9`), the reduced one when that is small (`2:3`), the nearest
 * named one within 2% (`≈21:9` for 1248×528), else `2.36:1`.
 */
function ratioWords(width, height) {
  if (!(width > 0 && height > 0)) return '';
  const r = width / height;
  const named = NAMED_RATIOS.flatMap(([a, b]) => (a === b ? [[a, b]] : [[a, b], [b, a]]));
  const exact = named.find(([a, b]) => Math.abs(r - a / b) < 1e-9);
  if (exact) return `${exact[0]}:${exact[1]}`;
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const g = gcd(width, height);
  if (width / g <= 16 && height / g <= 16) return `${width / g}:${height / g}`;
  const near = named.find(([a, b]) => Math.abs(r - a / b) / (a / b) <= 0.02);
  if (near) return `≈${near[0]}:${near[1]}`;
  const two = (n) => String(Math.round(n * 100) / 100);
  return r >= 1 ? `${two(r)}:1` : `1:${two(1 / r)}`;
}

/** `1536×1024 · 3:2`, or nothing when the size is not known (D417). */
function pictureShape(width, height) {
  return width > 0 && height > 0 ? `${width}×${height} · ${ratioWords(width, height)}` : '';
}

/** The pictures one call made (D436): all of them when it made several, else its one. */
function madeImagesOf(run) {
  const all = Array.isArray(run?.madeImages) && run.madeImages.length ? run.madeImages : [run?.image];
  return all.filter((image) => image?.stored);
}

function addMadeImage(wrap, image) {
  if (!wrap || !image?.stored) return;
  const strip = madeImageStrip(wrap);
  if ([...strip.children].some((fig) => fig.dataset.stored === image.stored)) return;
  strip.append(madeImageFigure(image));
}

/**
 * One made picture: the picture, which opens it whole; a tick that shows it to
 * the model with the next message; what made it; and Save.
 *
 * The model is not shown it by default (D378): it was told the path, which is
 * enough to change it, and a picture costs input tokens on every request it
 * stays in. The tick is the person saying this one is worth that, once.
 */
function madeImageFigure(image) {
  const fig = document.createElement('figure');
  fig.className = 'made-image';
  fig.dataset.stored = image.stored;

  const frame = document.createElement('button');
  frame.type = 'button';
  frame.className = 'made-image-frame';
  frame.title = 'Open the picture';
  frame.setAttribute('aria-label', `Open ${image.name ?? 'the picture'}`);
  const img = document.createElement('img');
  img.alt = image.name ?? 'A picture the model made';
  frame.append(img);

  const caption = document.createElement('figcaption');
  const tick = document.createElement('label');
  tick.className = 'made-image-tick';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = attachedTabsContext.some((item) => item.madeFrom === image.stored);
  tick.title = 'Attach this picture to your next message, so the model sees it. It is not sent otherwise.';
  tick.append(box, document.createTextNode('Let model see'));
  const facts = document.createElement('span');
  facts.className = 'made-image-facts';
  // What made it, its size and shape, and its bytes (D417).
  const madeFacts = (width, height) => [image.edited ? 'Changed' : null, image.model, pictureShape(width, height), formatBytes(image.bytes)]
    .filter(Boolean).join(' · ');
  facts.textContent = madeFacts(image.width, image.height);
  // A picture made before its size was kept is measured once drawn.
  if (!(image.width > 0)) img.addEventListener('load', () => { facts.textContent = madeFacts(img.naturalWidth, img.naturalHeight); });
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'linky';
  save.textContent = 'Save';
  save.title = `Save ${image.name ?? 'the picture'}`;
  caption.append(tick, facts, save);
  fig.append(frame, caption);

  madeImageBlob(image).then(({ blob, error }) => {
    if (blob) {
      img.src = URL.createObjectURL(blob);
      return;
    }
    fig.classList.add('is-missing');
    frame.disabled = true;
    box.disabled = true;
    const why = document.createElement('span');
    why.className = 'made-image-missing';
    why.textContent = `The picture could not be shown: ${error}`;
    img.replaceWith(why);
  });
  frame.addEventListener('click', async () => {
    const { blob } = await madeImageBlob(image);
    if (blob) openBlob(blob);
  });
  save.addEventListener('click', () => (madeImageInDownloads(image) ? downloadPack : downloadManageFile)({ stored: image.stored, name: image.name }));
  box.addEventListener('change', async () => {
    const ok = await setImageForNext(image, box.checked);
    if (!ok) box.checked = false;
  });
  return fig;
}

/**
 * Tick or untick a made picture for the next message (D378).
 *
 * Ticked, it joins the attachments as a picture pasted in would, with its line
 * in the draft; sending spends it as it spends any picture, and the tick
 * clears with it (`syncMadeImageTicks`). Unticked, both go.
 */
async function setImageForNext(image, on, read = madeImageBlob, key = image.stored) {
  if (!on) {
    const was = attachedTabsContext.find((item) => item.madeFrom === key);
    attachedTabsContext = attachedTabsContext.filter((item) => item.madeFrom !== key);
    if (was) {
      const line = imageReference(was);
      if (input.value.includes(line)) {
        input.value = input.value.replace(`${line}\n\n`, '').replace(line, '');
        input.dispatchEvent(new Event('input'));
      }
    }
    updateAttachmentUI();
    return true;
  }
  if (attachedTabsContext.some((item) => item.madeFrom === key)) return true;
  const { blob, error } = await read(image);
  if (!blob) {
    notice(`Could not attach ${image.name ?? 'the picture'}: ${error}`);
    return false;
  }
  const item = await prepareImage(blob, image.name ?? 'picture');
  const kept = {
    ...item, blob, path: image.path, url: image.path, savedName: image.name, savedBytes: image.bytes, madeFrom: key,
  };
  attachedTabsContext = [...attachedTabsContext, kept];
  const line = imageReference(kept);
  if (!input.value.includes(line)) {
    input.value = `${line}\n\n${input.value.replace(/^\s+/, '')}`;
    input.dispatchEvent(new Event('input'));
  }
  updateAttachmentUI();
  return true;
}

/** Every made picture's tick, as the attachments say: sending or removing one unticks it. */
function syncMadeImageTicks() {
  for (const fig of document.querySelectorAll('.made-image')) {
    const box = fig.querySelector('.made-image-tick input');
    if (box) box.checked = attachedTabsContext.some((item) => item.madeFrom === fig.dataset.stored);
  }
  // And each shown file's (D392): a picture by its attachment, a file by its line in the draft.
  for (const card of document.querySelectorAll('.shown-file')) {
    const box = card.querySelector('.shown-tick input');
    if (!box) continue;
    box.checked = card.dataset.kind === 'image'
      ? attachedTabsContext.some((item) => item.madeFrom === card.dataset.tick)
      : Boolean(card.dataset.line) && input.value.includes(card.dataset.line);
  }
}

/* ---------- files `show_files` put in the chat (D392) ---------- */

/** How much of a text file its card shows; Open has the rest. */
const SHOWN_TEXT_LINES = 200;
const SHOWN_TEXT_CHARS = 40_000;

/**
 * Each shown file, read from the agent once per conversation and path:
 * `{ blob, kind }` or `{ error, detail }`. A failed read is forgotten, so the
 * next draw asks again — a file put back is shown again.
 */
const shownReads = new Map();

function shownBlob(id, file) {
  const key = `${id}\n${file.path}`;
  if (!shownReads.has(key)) {
    shownReads.set(key, send(MSG.SHOWN_PREVIEW, { id, path: file.path }).then(async (res) => {
      if (!previewCarries(res)) {
        shownReads.delete(key);
        return { error: res.error ?? 'failed', detail: explainReply(res) };
      }
      try {
        return { blob: await previewBlob(res.data, res.data.mediaType || 'application/octet-stream'), kind: res.data.kind };
      } catch (err) {
        shownReads.delete(key);
        return { error: 'failed', detail: err.message };
      }
    }));
  }
  return shownReads.get(key);
}

/**
 * A turn's shown files: one strip before its reply, after its pictures and
 * downloads. `covered` when the turn is drawn again rather than live — a
 * reload, a reopened conversation, a turn joined late (D393): each preview
 * waits behind an eye until it is pressed.
 */
function addShownFiles(wrap, shown, { covered = false } = {}) {
  if (!wrap || !shown?.files?.length) return;
  let strip = wrap.querySelector(':scope > .shown-files');
  if (!strip) {
    strip = document.createElement('div');
    strip.className = 'shown-files';
    wrap.querySelector(':scope > .bubble').before(strip);
  }
  const id = session?.id ?? null;
  if (shown.note && ![...strip.children].some((c) => c.className === 'shown-note' && c.textContent === shown.note)) {
    const note = document.createElement('div');
    note.className = 'shown-note';
    note.textContent = shown.note;
    strip.append(note);
  }
  for (const file of shown.files) {
    if (!file?.path || [...strip.children].some((c) => c.dataset?.path === file.path)) continue;
    strip.append(shownCard(file, id, { covered }));
  }
}

/** "image · 2.0 KB", "text · 14 KB". */
function shownFacts(file, width = file.width, height = file.height) {
  return [
    file.kind && file.kind !== 'file' ? file.kind : (extOf(file.name) ? `.${extOf(file.name)}` : 'file'),
    // A picture's size and shape (D417).
    file.kind === 'image' ? pictureShape(width, height) : null,
    formatBytes(file.bytes),
  ].filter(Boolean).join(' · ');
}

function extOf(name) {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(String(name ?? ''));
  return m ? m[1].toLowerCase() : '';
}

/**
 * One shown file: its name and facts, the tick that sends it with the next
 * message, what can be done with it, and its view — read from where it is.
 * A file that cannot be read as it was is an empty, unloaded card.
 *
 * `covered` (D393): nothing is read until the eye is pressed, unless this
 * panel has already read it. A kind with no view needs no read to offer
 * Download, so it is offered at once.
 */
function shownCard(file, id, { covered = false } = {}) {
  const card = document.createElement('div');
  card.className = 'shown-file';
  card.dataset.path = file.path;
  card.dataset.kind = file.kind ?? 'file';
  card.dataset.tick = `shown:${file.path}`;
  const line = file.kind === 'image' ? '' : fileReference({ path: file.path, name: file.name, bytes: file.bytes, ext: extOf(file.name) || null });
  if (line) card.dataset.line = line;

  const head = document.createElement('div');
  head.className = 'shown-head';
  // A picture readied by a bare file name kept that name as its path until
  // D498; where it was found is its full path.
  const fullPath = /^([A-Za-z]:[\\/]|[\\/])/.test(file.path) || typeof file.real !== 'string' ? file.path : file.real;
  const name = document.createElement('strong');
  name.className = 'shown-name';
  name.textContent = file.name ?? file.path;
  name.title = fullPath;
  const facts = document.createElement('span');
  facts.className = 'shown-facts';
  facts.textContent = shownFacts(file);
  head.append(name, facts);
  // The model asked to see it, and was sent it in that turn (D418). Said as
  // what lasts (D431): "Model saw it" read as if it still had the picture.
  if (file.seen === true) {
    card.className = 'shown-file is-seen';
    const seen = document.createElement('span');
    seen.className = 'shown-seen';
    seen.textContent = 'Sent for 1 turn';
    seen.title = 'Sent to the model with this tool call, for that turn only. Later turns have just its path; ask again, or tick Let model see, to send it again.';
    head.append(seen);
  }

  const body = document.createElement('div');
  body.className = 'shown-body';

  const foot = document.createElement('div');
  foot.className = 'shown-foot';
  const tick = document.createElement('label');
  tick.className = 'shown-tick';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = file.kind === 'image'
    ? attachedTabsContext.some((item) => item.madeFrom === card.dataset.tick)
    : input.value.includes(line);
  tick.title = file.kind === 'image'
    ? 'Attach this picture to your next message, so the model sees it. It is not sent otherwise.'
    : 'Put this file’s path in your next message, so the model reads it. Its contents are not sent otherwise.';
  tick.append(box, document.createTextNode('Let model see'));
  const acts = document.createElement('span');
  acts.className = 'shown-acts';
  const act = (label, title, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'linky shown-act';
    b.textContent = label;
    b.title = title;
    b.addEventListener('click', () => onClick(b));
    return b;
  };
  const copy = act('Copy path', 'Copy its full path on this machine', async (b) => {
    flash(b, (await copyText(fullPath)) ? 'Copied' : 'Copy blocked');
  });
  acts.append(copy);
  foot.append(tick, acts);
  card.append(head, body, foot);

  box.addEventListener('change', async () => {
    if (file.kind === 'image') {
      const ok = await setImageForNext(file, box.checked, () => shownBlob(id, file), card.dataset.tick);
      if (!ok) box.checked = false;
      return;
    }
    if (box.checked && !input.value.includes(line)) input.value = `${line}\n\n${input.value.replace(/^\s+/, '')}`;
    if (!box.checked) input.value = input.value.replace(`${line}\n\n`, '').replace(line, '');
    input.dispatchEvent(new Event('input'));
  });

  const download = () => act('Download', 'Save a copy of it, from where it is', async () => {
    const res = await send(MSG.SHOWN_LINK, { id, path: file.path });
    if (!res.ok) return notice(`Could not download ${file.name}: ${explainReply(res)}`);
    const a = document.createElement('a');
    a.href = res.data.url;
    a.target = '_blank';
    a.rel = 'noopener';
    a.download = file.name ?? 'file';
    a.click();
    return undefined;
  });

  const unloaded = (why) => {
    card.classList.add('is-unloaded');
    box.disabled = true;
    body.textContent = `Not available — ${why}`;
  };
  // Read again: a file put back, or a read that failed once, shows (D393).
  const retry = () => {
    const again = act('Refresh', 'Read it again from where it is', () => {
      again.remove();
      card.classList.remove('is-unloaded');
      box.disabled = false;
      body.textContent = '';
      load();
    });
    acts.prepend(again);
  };
  if (!id) {
    unloaded('this conversation is not open.');
    return card;
  }
  const noView = () => {
    body.textContent = 'No view for this kind of file.';
    acts.prepend(download());
  };
  const load = () => shownBlob(id, file).then(async ({ blob, kind, error, detail }) => {
    if (!blob) {
      if (error === 'not_previewable') {
        noView();
        return;
      }
      unloaded(detail || 'it could not be read.');
      retry();
      return;
    }
    card.dataset.kind = kind;
    if (kind === 'image') {
      const frame = act('', 'Open the picture', () => openBlob(blob));
      frame.className = 'shown-frame';
      const img = document.createElement('img');
      img.alt = file.name ?? 'A shown picture';
      // Shown before its size was kept: measured once drawn (D417).
      if (!(file.width > 0)) img.addEventListener('load', () => { facts.textContent = shownFacts(file, img.naturalWidth, img.naturalHeight); });
      img.src = URL.createObjectURL(blob);
      frame.append(img);
      body.append(frame);
    } else if (kind === 'text') {
      const text = await blob.text();
      const lines = text.split('\n');
      let shownText = lines.slice(0, SHOWN_TEXT_LINES).join('\n');
      if (shownText.length > SHOWN_TEXT_CHARS) shownText = shownText.slice(0, SHOWN_TEXT_CHARS);
      const pre = document.createElement('pre');
      pre.className = 'shown-text';
      pre.textContent = shownText;
      body.append(pre);
      if (shownText.length < text.length) {
        const more = document.createElement('div');
        more.className = 'shown-more';
        more.textContent = `The first ${Math.min(lines.length, SHOWN_TEXT_LINES).toLocaleString('en-US')} of ${lines.length.toLocaleString('en-US')} lines — Open shows all of it`;
        body.append(more);
      }
      acts.prepend(act('Open', 'Open all of it, as text, in a new tab', () => openBlob(new Blob([blob], { type: 'text/plain;charset=utf-8' }))));
    } else if (kind === 'pdf') {
      acts.prepend(act('Open', 'Open the PDF in a new tab', () => openBlob(blob)));
    } else if (kind === 'audio' || kind === 'video') {
      const player = document.createElement(kind);
      player.className = 'shown-player';
      player.controls = true;
      player.preload = 'metadata';
      player.src = URL.createObjectURL(blob);
      body.append(player);
    }
    acts.prepend(download());
  });
  // Past what comes inline, behind its eye even live (D433): read whole only when asked.
  const large = Number(file.bytes) > PREVIEW_INLINE_BYTES;
  if ((!covered && !large) || shownReads.has(`${id}\n${file.path}`)) {
    load();
    return card;
  }
  if (file.kind === 'file') {
    noView();
    return card;
  }
  const eye = document.createElement('button');
  eye.type = 'button';
  eye.className = 'shown-cover';
  eye.textContent = large ? `👁 Show preview · ${formatBytes(file.bytes)}` : '👁 Show preview';
  describeControl(eye, large
    ? `It is ${formatBytes(file.bytes)}: pressing this reads all of it from where it is and shows it here. Nothing is read until you press this.`
    : 'Read it from where it is and show it here. Nothing is read until you press this.');
  eye.addEventListener('click', () => {
    eye.remove();
    load();
  });
  body.append(eye);
  return card;
}

/**
 * Put a saved picture's line back in the draft, from its tag: what pressing a
 * file's tag does (D328). A picture that could not be saved has no path and so
 * no line; the tag says so instead.
 */
function restoreImageLine(item) {
  if (!item.path) {
    notice(`${item.name} was not saved on the agent, so it has no line — it still goes inline.`);
    return;
  }
  const line = imageReference(item);
  if (!input.value.includes(line)) {
    input.value = `${line}\n\n${input.value.replace(/^\s+/, '')}`;
    input.dispatchEvent(new Event('input'));
  }
  input.focus();
}

/* ---------- previewing an attachment ---------- */

/** Pictures a tab shows as pictures. Not SVG: a page opened from a blob runs with this panel's origin. */
const RASTER_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp', 'image/avif']);
const RASTER_EXTS = new Map([['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['gif', 'image/gif'], ['webp', 'image/webp'], ['bmp', 'image/bmp'], ['avif', 'image/avif']]);
/** Files shown as their text. Always as `text/plain`, so `.html` and `.svg` are read, never run. */
const TEXT_EXTS = new Set(`txt text md markdown log out csv tsv json jsonl ndjson yaml yml toml ini cfg conf env properties
  xml html htm svg css scss less js mjs cjs ts tsx jsx vue py rb go rs java kt kts c h cc cpp hpp cs php
  sh bash zsh fish ps1 psm1 psd1 bat cmd sql lua pl r swift scala dart diff patch rst tex srt vtt gitignore lock`.split(/\s+/));

/** Whether an attachment gets a preview button: pictures and text only, no PDF or binary. */
function previewable(item) {
  if (item.image) return Boolean(item.blob && RASTER_TYPES.has(item.blob.type)) || Boolean(item.data && RASTER_TYPES.has(item.mediaType));
  if (!item.file) return false;
  // No extension (a README, a Dockerfile) is tried: the bytes decide.
  return !item.ext || RASTER_EXTS.has(item.ext) || TEXT_EXTS.has(item.ext);
}

/** Bytes from base64, as the transcript and the agent's preview carry them. */
/**
 * How large a preview comes inline, as the agent's `PREVIEW_INLINE_BYTES`
 * (D433): past it the bytes come by a link, and a shown card waits behind
 * its eye even live, so a large file is read only when asked.
 */
const PREVIEW_INLINE_BYTES = 32 * 1024 * 1024;

/**
 * A preview's bytes as a blob of `type` (D433): its base64, or, past what
 * the worker's messaging carries, fetched from the one-use link the reply
 * carries (`url`), at any size. Throws, saying why, when it cannot.
 */
async function previewBlob(data, type) {
  if (typeof data?.data === 'string') return blobFromBase64(data.data, type);
  if (typeof data?.url !== 'string') throw new Error('The agent sent nothing to show.');
  const res = await fetch(data.url);
  if (!res.ok) {
    let detail = null;
    try {
      detail = (await res.json())?.detail ?? null;
    } catch { /* not JSON */ }
    throw new Error(detail ?? `The agent answered ${res.status}.`);
  }
  return new Blob([await res.blob()], { type });
}

/** Whether a preview's reply carries something to show: its bytes or their link (D433). */
function previewCarries(res) {
  return res.ok && (typeof res.data?.data === 'string' || typeof res.data?.url === 'string');
}

function blobFromBase64(data, type) {
  const binary = atob(String(data ?? ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}

/** Whether the start of a blob reads as text: no NUL byte, valid UTF-8. */
async function blobIsText(blob) {
  const head = new Uint8Array(await blob.slice(0, 8192).arrayBuffer());
  if (head.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Open a blob in a new tab, and let it go once the tab has had time to load
 * it. A blob URL rather than a `data:` one, which Chrome will not open as a
 * page; revoked after a delay rather than at once, because the panel cannot
 * see the other tab finish loading.
 */
/**
 * A conversation's pictures by link (D483).
 *
 * A conversation arrives with each picture as `{ ref, bytes }` and no data;
 * `watchPicture` loads one when it comes within a screen of the log's view,
 * so only the turns drawn — the last ten, until Show earlier — cost anything.
 * Each is asked for once per link and kept (`pictureOf`); the link is a hash
 * of the picture, so the agent's answer is kept by the browser too.
 */
const pictureAsks = new Map();

function pictureOf(id, ref) {
  const key = `${id}/${ref}`;
  if (!pictureAsks.has(key)) {
    const asked = send(MSG.SESSION_PICTURE, { id, ref }).then((res) => {
      if (res?.ok && typeof res.data?.data === 'string') return res.data;
      pictureAsks.delete(key);
      return null;
    });
    pictureAsks.set(key, asked);
  }
  return pictureAsks.get(key);
}

async function loadPicture(img) {
  const { pictureSession: id, pictureRef: ref } = img.dataset;
  if (!id || !ref || img.dataset.pictureAsked) return;
  img.dataset.pictureAsked = '1';
  const picture = await pictureOf(id, ref);
  if (!picture) {
    img.classList.remove('is-pending');
    img.classList.add('is-missing');
    img.alt = 'This picture could not be loaded';
    delete img.dataset.pictureAsked;
    return;
  }
  img.src = `data:${picture.mediaType};base64,${picture.data}`;
  img.classList.remove('is-pending');
}

let pictureWatch = null;

function watchPicture(img) {
  if (typeof IntersectionObserver === 'undefined') {
    loadPicture(img);
    return;
  }
  pictureWatch ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      pictureWatch.unobserve(entry.target);
      loadPicture(entry.target);
    }
  }, { root: el('log'), rootMargin: '800px 0px' });
  pictureWatch.observe(img);
}

function formatPictureBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function openBlob(blob) {
  const url = URL.createObjectURL(blob);
  const tab = window.open(url, '_blank');
  if (tab) tab.opener = null;
  else notice('The browser did not open a new tab for the preview.');
  setTimeout(() => URL.revokeObjectURL(url), PREVIEW_REVOKE_MS);
}

/** How long a preview's blob URL lives: long past any tab loading it. */
const PREVIEW_REVOKE_MS = 60_000;

/**
 * The preview button: the attachment in a new tab, from the blob the panel
 * already holds — or, for a file that never passed through the browser (the
 * side panel's Browse, a typed path), from the agent, which shows only an
 * attached picture or text (`/files/preview`).
 */
async function previewAttachment(item) {
  let blob = null;
  if (item.image) {
    blob = item.blob && RASTER_TYPES.has(item.blob.type) ? item.blob : blobFromBase64(item.data, item.mediaType);
  } else if (item.blob) {
    const raster = RASTER_EXTS.get(item.ext ?? '');
    if (raster) blob = new Blob([item.blob], { type: raster });
    else if (await blobIsText(item.blob)) blob = new Blob([item.blob], { type: 'text/plain;charset=utf-8' });
    else return notice(`${item.name} is not a picture or text, so it is not previewed.`);
  } else {
    const res = await send(MSG.FILE_PREVIEW, { path: item.path });
    if (!res.ok) return notice(`Could not preview ${item.name}: ${explainReply(res)}`);
    const type = String(res.data?.mediaType ?? '');
    // The agent's word on the type, held to the same two kinds here.
    if (!RASTER_TYPES.has(type) && !type.startsWith('text/plain')) return notice(`${item.name} is not a picture or text, so it is not previewed.`);
    try {
      blob = await previewBlob(res.data, RASTER_TYPES.has(type) ? type : 'text/plain;charset=utf-8');
    } catch (err) {
      return notice(`Could not preview ${item.name}: ${err.message}`);
    }
  }
  openBlob(blob);
}

/**
 * The longest edge an image is allowed to arrive at.
 *
 * Vendors stop gaining accuracy above roughly this and start charging for
 * pixels: a 3840×2160 capture is about 1,100 tokens where the same picture at
 * 1568 wide is about 460, and nothing legible is lost. Resizing happens here
 * rather than at the agent because the panel is the only party with a canvas,
 * and sending 4K over the message port to have it thrown away is the one
 * ordering that costs on both sides.
 */
const IMAGE_MAX_EDGE = 1568;

/** What a canvas can be asked for, so a PNG does not come back as a JPEG. */
const IMAGE_KEEP = ['image/png', 'image/webp'];

/**
 * A picture, at a size worth sending.
 *
 * Photographs go out as JPEG and everything else keeps its own encoding:
 * re-encoding a screenshot of text as JPEG puts ringing around every glyph,
 * which is exactly the content a screenshot is usually taken for.
 */
async function prepareImage(blob, name) {
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, IMAGE_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));

  const mediaType = IMAGE_KEEP.includes(blob.type) ? blob.type : 'image/jpeg';
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const out = await canvas.convertToBlob({ type: mediaType, quality: 0.9 });
  const data = await blobToBase64(out);
  return {
    image: true,
    name: name || 'image',
    mediaType,
    data,
    width,
    height,
    bytes: out.size,
    resized: scale < 1,
    from: `${bitmap.width}×${bitmap.height}`,
  };
}

/** Base64 without the `data:` prefix, which is what the wire shape carries. */
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('could not read the image'));
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.readAsDataURL(blob);
  });
}

/**
 * Take a picture of the page in front, and attach it.
 *
 * Captured by the agent over CDP rather than by the extension.
 * `chrome.tabs.captureVisibleTab` needs host permission for the URL — AIDA
 * lists eight chat sites, so it would work on those and quietly fail elsewhere,
 * the same trap Page hit ([D112](../../SUMMARIZE.md#d112)) — and it cannot see
 * past the viewport, which rules out the whole-page case entirely.
 *
 * The drag runs in the page and the capture does not: the overlay reports only
 * a rectangle, so nothing the page draws can forge the image.
 */
async function captureScreen(mode, button) {
  setAttachMenu(false);
  if (!modelTakesImages()) return;

  // Says what it is waiting on, because for `rect` it is waiting on *you*,
  // over in another window, with this panel showing no sign of it.
  const was = button?.textContent;
  if (button) button.textContent = mode === 'rect' ? 'Drag a box…' : 'Capturing…';
  const res = await send(MSG.BROWSER_SHOT, { mode });
  if (button) button.textContent = was;

  if (!res.ok) {
    const why = {
      browser_not_connected: 'This browser has no debug port. Start it with the AIDA launcher.',
      no_tab: 'No open tab to capture.',
      page_unreadable: 'That page would not take the overlay.',
      shot_timeout: 'The page stopped answering — it may have navigated mid-capture.',
      not_paired: 'Not paired with the agent.',
    };
    return notice(why[res.error] ?? `Could not capture the page: ${explainReply(res)}`);
  }
  // Escape, a click rather than a drag, or forty-five seconds of not choosing.
  // All answers rather than failures, so none of them gets an error card.
  if (res.data?.cancelled) return;

  try {
    const blob = await (await fetch(`data:${res.data.mediaType};base64,${res.data.data}`)).blob();
    const name = mode === 'page' ? 'full page' : 'screenshot';
    // Through the same resizer a picked file goes through: a full-page capture
    // of a long site is the largest image this panel will ever handle. And
    // saved like a pasted picture, so it has a path and a preview (D328).
    attachedTabsContext = [...attachedTabsContext, await keepImage(await prepareImage(blob, name), blob)];
    updateAttachmentUI();
    el('input')?.focus();
  } catch {
    notice('The capture came back unreadable.');
  }
}

/**
 * Take a picture of the screen, and attach it.
 *
 * The browser's capture goes through CDP and can only see pages
 * ([D133](../../SUMMARIZE.md#d133)). This is everything else — an editor, a
 * terminal, a PDF viewer — which only Windows can photograph, so it goes to the
 * agent and comes back the same way an image from disk does.
 *
 * No delay and no hiding: what is on screen when you press it is what you get,
 * this panel included. **Which makes `window` the browser most of the time** —
 * the foreground window at the moment you click is the one you clicked in. Alt-
 * tab first, or drag a region instead.
 */
async function captureDesktop(mode, button, monitor = 0) {
  setAttachMenu(false);
  if (!modelTakesImages()) return;

  // The *first* node, not `textContent`: these options carry a caption in a
  // `<span>`, and assigning textContent would replace the caption along with
  // the label and never put it back.
  const label = button?.firstChild;
  const was = label?.nodeValue;
  // `region` waits on you, over on the desktop, with this panel showing no
  // sign of it. The others are over before the label is read.
  if (label) label.nodeValue = mode === 'region' ? 'Drag a box…' : 'Capturing…';
  const res = await send(MSG.DESKTOP_SHOT, { mode, monitor });
  if (label) label.nodeValue = was;

  if (!res.ok) {
    const why = {
      no_powershell: 'No PowerShell on this machine, so the screen cannot be captured.',
      no_capture_shell: 'The shell AIDA captures the screen with is not installed on this machine.',
      capture_unsupported: 'AIDA has no screen capture for this operating system. The browser can still be captured with Screenshot and Full page.',
      no_capture_tool: 'This machine has no screencapture command, so the screen cannot be photographed.',
      // Antivirus refused to let the script run. Worth naming precisely: the
      // alternative is a PowerShell ParserError in the panel, telling you your
      // syntax is wrong about a file you did not write.
      capture_blocked: 'Your antivirus blocked the screen-capture script. It reads the screen and writes one PNG, which is the shape the rules are written for.',
      // The most likely reason of all, and the one a raw GDI error hides: a
      // locked workstation fails deep inside CopyFromScreen with "the handle
      // is invalid", which reads like a bug rather than like a lock screen.
      screen_locked: 'The screen is locked, so there is nothing on it to photograph.',
      no_window: 'Nothing has the foreground right now.',
      no_monitor: 'That display is no longer there.',
      not_paired: 'Not paired with the agent.',
    };
    return notice(why[res.error] ?? `Could not capture the screen: ${explainReply(res)}`);
  }
  if (res.data?.cancelled) return;

  try {
    const blob = await (await fetch(`data:${res.data.mediaType};base64,${res.data.data}`)).blob();
    attachedTabsContext = [...attachedTabsContext, await keepImage(await prepareImage(blob, res.data.label || mode), blob)];
    updateAttachmentUI();
    el('input')?.focus();
  } catch {
    notice('The capture came back unreadable.');
  }
}

el('attachShotRegion')?.addEventListener('click', (event) => captureDesktop('region', event.currentTarget));
el('attachShotWindow')?.addEventListener('click', (event) => captureDesktop('window', event.currentTarget));
el('attachShotDesktop')?.addEventListener('click', (event) => captureDesktop('desktop', event.currentTarget));

/**
 * One entry per display, and none at all when there is one.
 *
 * With a single monitor "Display 1" and "Whole desktop" are the same picture,
 * and an entry that is a synonym for the one above it is a choice you have to
 * read before discovering there was nothing to choose.
 *
 * Asked once. Displays change when somebody docks, which is rare enough that
 * paying a PowerShell start-up on every menu open would be the wrong trade.
 */
let monitorsAsked = false;

async function listMonitors() {
  if (monitorsAsked) return;
  monitorsAsked = true;
  const host = el('attachMonitors');
  if (!host) return;
  const res = await send(MSG.DESKTOP_MONITORS, {});
  const monitors = res.ok ? (res.data?.monitors ?? []) : [];
  if (monitors.length < 2) return;

  host.replaceChildren();
  monitors.forEach((display, index) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'attach-option';
    option.textContent = `Display ${index + 1}`;
    const detail = document.createElement('span');
    detail.textContent = `${display.width}×${display.height}${display.primary ? ' · primary' : ''}`;
    option.append(detail);
    option.addEventListener('click', () => captureDesktop('monitor', option, index));
    host.append(option);
  });
}

el('attachShotRect')?.addEventListener('click', (event) => captureScreen('rect', event.currentTarget));
el('attachShotPage')?.addEventListener('click', (event) => captureScreen('page', event.currentTarget));

el('attachImage')?.addEventListener('click', () => {
  setAttachMenu(false);
  el('imageFileInput')?.click();
});

/**
 * Ctrl+V of a picture attaches it, through the same resizer as Image….
 *
 * Only when the clipboard is a picture and not text: copying cells from a
 * spreadsheet or a paragraph from a word processor also puts a rendered image
 * on the clipboard, and attaching that on every text paste would be wrong far
 * more often than right. A screenshot tool, or "Copy image" in a browser,
 * carries no plain text and is attached.
 *
 * Attached even when the chosen model cannot read it — the bar says so, as it
 * does for any image, and switching to a model that can sends it.
 */
input?.addEventListener('paste', async (event) => {
  const items = [...(event.clipboardData?.items ?? [])];
  const files = items
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter(Boolean);
  if (files.length === 0) return;
  if (items.some((item) => item.kind === 'string' && item.type === 'text/plain')) return;

  event.preventDefault();
  for (const file of files) {
    const name = file.name && file.name !== 'image.png' ? file.name : 'pasted image';
    try {
      const item = await keepImage(await prepareImage(file, name), file);
      attachedTabsContext = [...attachedTabsContext, item];
    } catch {
      notice('Could not read the pasted image.');
    }
  }
  updateAttachmentUI();
});

el('imageFileInput')?.addEventListener('change', async (event) => {
  const files = [...(event.target.files ?? [])];
  // The input keeps its value, so picking the same file twice in a row would
  // otherwise fire `change` once and look broken the second time.
  event.target.value = '';
  for (const file of files) {
    try {
      const item = await keepImage(await prepareImage(file, file.name), file);
      attachedTabsContext = [...attachedTabsContext, item];
    } catch {
      notice(`Could not read ${file.name}.`);
    }
  }
  updateAttachmentUI();
  el('input')?.focus();
});

// Multi-Tab Modal
/** Which opening of the tab picker is current, so a slow one cannot draw over a newer one. */
let tabPickerOpening = 0;

el('multiTabBtn')?.addEventListener('click', async () => {
  const modal = el('tabPickerModal');
  const tabListEl = el('tabList');
  const opening = ++tabPickerOpening;
  modal.hidden = false;
  // A search from the last opening would filter a list it never saw (D376).
  const search = el('tabSearch');
  if (search) {
    search.value = '';
    search.disabled = true;
  }
  if (el('tabSearchCount')) el('tabSearchCount').textContent = '';

  /*
   * Loading, and what loading is doing.
   *
   * The list comes from asking every open tab whether it is in front, and one
   * tab that will not answer holds the rest — so "Loading tabs…" over a long
   * wait read as a panel that had hung. The log says each step as the agent
   * reports it, including which tab has not answered.
   */
  const status = document.createElement('div');
  status.className = 'tab-loading';
  const spinner = document.createElement('span');
  spinner.className = 'tab-spinner';
  spinner.setAttribute('aria-hidden', 'true');
  const statusText = document.createElement('span');
  statusText.textContent = 'Loading tabs…';
  status.append(spinner, statusText);
  const log = document.createElement('ol');
  log.className = 'tab-log';
  log.setAttribute('aria-live', 'polite');
  tabListEl.replaceChildren(status, log);
  updateTabConfirm();

  const started = Date.now();
  const tick = setInterval(() => {
    statusText.textContent = `Loading tabs · ${((Date.now() - started) / 1000).toFixed(1)}s`;
  }, 100);

  const res = await browserSteps('tabs', {}, (step) => {
    if (opening !== tabPickerOpening) return;
    const line = document.createElement('li');
    const at = document.createElement('span');
    at.className = 'tab-log-at';
    at.textContent = `${((step.ms ?? 0) / 1000).toFixed(1)}s`;
    const what = document.createElement('span');
    what.textContent = step.text;
    line.append(at, what);
    log.append(line);
    line.scrollIntoView({ block: 'nearest' });
  });
  clearInterval(tick);
  if (opening !== tabPickerOpening) return;

  if (!res.ok || !res.data) {
    spinner.remove();
    status.classList.add('is-error');
    // Through `showError`, so it carries a dismiss control; the log stays
    // under it, since the log is where the reason it failed is.
    showError(statusText, `Could not load tabs: ${explainReply(res)}`);
    return;
  }

  // Folded once it has done its job: the list is what you came for, and the
  // log stays one click away for when the list took longer than it should.
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const details = document.createElement('details');
  details.className = 'tab-log-wrap';
  const summary = document.createElement('summary');
  summary.textContent = `Log · ${log.children.length} step${log.children.length === 1 ? '' : 's'} · ${seconds}s`;
  details.append(summary, log);

  tabListEl.replaceChildren();
  for (const tab of res.data.tabs ?? []) tabListEl.append(tabPickRow(tab, res.data.port));
  if ((res.data.tabs ?? []).length === 0) tabListEl.textContent = 'No open tabs on the debug port.';
  tabListEl.append(details);
  filterTabPicker();
  if (search) {
    search.disabled = false;
    search.focus();
  }
});

/**
 * The Tabs picker's search (D376): show only the rows whose title, whole URL
 * or id has every word typed, mark where each word is, and say how many are
 * shown.
 *
 * In the panel, over the list it already has: asking the browser again would
 * mean waiting on every tab's focus probe for each key. A ticked row the
 * search hides stays ticked and is still attached; the confirm button's count
 * is what says so.
 */
function filterTabPicker() {
  const list = el('tabList');
  if (!list) return;
  const query = el('tabSearch')?.value ?? '';
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  const rows = [...list.querySelectorAll('label.popover-item')];
  let shown = 0;
  for (const row of rows) {
    const pick = row.tabPick;
    if (!pick) continue;
    const hit = manageMatches(query, [pick.tab.title, pick.tab.url, pick.tab.id]);
    row.hidden = !hit;
    if (hit) shown += 1;
    markWords(pick.title, pick.tab.title || pick.tab.url || '', words);
    if (pick.url) markWords(pick.url, tabUrlShown(pick.tab.url ?? ''), words);
  }

  let none = list.querySelector('.tab-no-match');
  if (rows.length && !shown) {
    if (!none) {
      none = document.createElement('div');
      none.className = 'tab-empty tab-no-match';
      list.prepend(none);
    }
    none.textContent = `No tab matches ‘${query.trim()}’.`;
  } else {
    none?.remove();
  }

  const count = el('tabSearchCount');
  if (count) {
    count.textContent = words.length
      ? `${shown} of ${rows.length}`
      : `${rows.length} tab${rows.length === 1 ? '' : 's'}`;
  }
  updateTabConfirm();
}

/** The confirm button counts every ticked tab, the hidden ones too (D376). */
function updateTabConfirm() {
  const button = el('confirmTabSelection');
  if (!button) return;
  const ticked = el('tabList')?.querySelectorAll('input[type="checkbox"]:checked').length ?? 0;
  button.textContent = ticked === 0 ? 'Attach Selected Tabs' : `Attach ${ticked} tab${ticked === 1 ? '' : 's'}`;
}

/**
 * Put `text` in `target`, with each place a word is found wrapped in `<mark>`
 * (D376). Overlapping finds are merged. A text whose lower case is not the
 * same length as itself is left unmarked rather than marked in the wrong place.
 */
function markWords(target, text, words) {
  const lower = text.toLowerCase();
  const found = [];
  if (lower.length === text.length) {
    for (const word of words) {
      for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + word.length)) {
        found.push([at, at + word.length]);
      }
    }
  }
  if (!found.length) {
    target.textContent = text;
    return;
  }
  found.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [start, end] of found) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  const parts = [];
  let from = 0;
  for (const [start, end] of merged) {
    if (start > from) parts.push(document.createTextNode(text.slice(from, start)));
    const mark = document.createElement('mark');
    mark.textContent = text.slice(start, end);
    parts.push(mark);
    from = end;
  }
  if (from < text.length) parts.push(document.createTextNode(text.slice(from)));
  target.replaceChildren(...parts);
}

el('tabSearch')?.addEventListener('input', () => filterTabPicker());

el('tabSearch')?.addEventListener('keydown', (event) => {
  // Esc clears first, so a second Esc is what closes; preventDefault stops the
  // browser's own clear from racing ours.
  if (event.key === 'Escape') {
    event.preventDefault();
    if (event.target.value) {
      event.target.value = '';
      filterTabPicker();
    } else {
      el('tabPickerModal').hidden = true;
    }
    return;
  }
  // Enter with exactly one tab left ticks it: the search found it.
  if (event.key === 'Enter') {
    event.preventDefault();
    const shown = [...el('tabList').querySelectorAll('label.popover-item')].filter((row) => !row.hidden);
    if (shown.length !== 1) return;
    const tick = shown[0].querySelector('input[type="checkbox"]');
    if (tick) tick.checked = true;
    updateTabConfirm();
  }
});

// A tick by hand changes the count on the confirm button.
el('tabList')?.addEventListener('change', () => updateTabConfirm());

/** How much of a URL the Tabs picker shows before it hands the rest to a tooltip (D262). */
const TAB_URL_SHOWN = 250;

/**
 * One row of the Tabs picker: the tick, the title, the URL, where it is, and
 * the ×.
 */
function tabPickRow(tab, port) {
  const label = document.createElement('label');
  label.className = 'popover-item';
  const chk = document.createElement('input');
  chk.type = 'checkbox';
  chk.value = tab.id;
  // The one in front is the likely answer, so it starts ticked — but every
  // other tab is a tick away, which is the whole reason this list exists.
  chk.checked = tab.focused;

  const text = document.createElement('span');
  text.className = 'tab-pick';
  const name = document.createElement('span');
  name.className = 'tab-pick-title';
  name.textContent = tab.title || tab.url;
  const where = document.createElement('span');
  where.className = 'tab-pick-id';
  // Id and state on the row: two tabs of the same site have the same title,
  // and after the attach lands in the composer the id is the only way back
  // to which one it was.
  where.textContent = [tab.focused ? 'in front' : tab.visible ? 'visible' : 'background', tab.id]
    .join(' · ');
  const urlLine = tabUrlLine(tab.url ?? '');
  text.append(name, urlLine, where);

  label.append(chk, text, closeTabButton(tab, label, port));
  // What the search finds it by and where its marks go (D376).
  label.tabPick = { tab, title: name, url: urlLine.firstElementChild ?? null };
  return label;
}

/** The part of a URL the Tabs picker shows: whole up to 250, then cut with an ellipsis (D262). */
function tabUrlShown(url) {
  return url.length > TAB_URL_SHOWN ? `${url.slice(0, TAB_URL_SHOWN)}…` : url;
}

/**
 * The tab's URL, whole, with a Copy beside it (D262).
 *
 * The title says what a page calls itself, and two tabs of one site often say
 * the same thing; the URL is what tells them apart. Shown whole and wrapped,
 * up to 250 characters. Past that it is cut there with an ellipsis and the
 * rest is in the tooltip — a URL that long is a query string or a `data:`
 * address, and printing it whole would push every other tab off the list.
 * Copy always copies the whole URL, not the part on screen.
 */
function tabUrlLine(url) {
  const line = document.createElement('span');
  line.className = 'tab-pick-url';
  const shown = document.createElement('span');
  shown.className = 'tab-pick-url-text';
  shown.textContent = tabUrlShown(url);
  if (url.length > TAB_URL_SHOWN) shown.title = url;

  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'tab-copy';
  copy.textContent = 'Copy';
  copy.title = 'Copy the full URL';
  copy.setAttribute('aria-label', copy.title);
  copy.addEventListener('click', async (event) => {
    // Inside the row's `<label>`: without this the click ticks its box.
    event.preventDefault();
    event.stopPropagation();
    flash(copy, (await copyText(url)) ? 'Copied' : 'Blocked');
  });
  line.append(shown, copy);
  return line;
}

/**
 * The × on a row of the Tabs picker: close that tab in the browser (D261).
 *
 * One press, the way a browser's own tab × is — a confirm on every tab would
 * make tidying ten of them twenty clicks. The agent keeps the browser open: if
 * this was its last tab, a new-tab page is opened first, and the picker says
 * so, because otherwise a tab appearing unasked is a surprise.
 *
 * On the port the list came from, so it closes a tab in the browser that was
 * listed, not the default one.
 */
function closeTabButton(tab, row, port) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'tab-close';
  button.textContent = '×';
  button.title = `Close ${tab.title || tab.url}`;
  button.setAttribute('aria-label', button.title);
  button.addEventListener('click', async (event) => {
    // The row is a `<label>`: without this the click ticks its box on the way.
    event.preventDefault();
    event.stopPropagation();
    button.disabled = true;
    const res = await send(MSG.BROWSER_CLOSE_TAB, { id: tab.id, port });
    if (!res.ok) {
      button.disabled = false;
      notice(`Could not close that tab: ${explainReply(res)}`);
      return;
    }
    const list = row.parentElement;
    row.remove();
    filterTabPicker();
    if (res.data?.opened) notice('That was the last tab, so a new tab was opened to keep the browser open.');
    if (list && !list.querySelector('label.popover-item')) {
      const empty = document.createElement('div');
      empty.className = 'tab-empty';
      empty.textContent = 'No open tabs on the debug port.';
      list.prepend(empty);
    }
  });
  return button;
}

el('closeTabModal')?.addEventListener('click', () => {
  el('tabPickerModal').hidden = true;
});

el('confirmTabSelection')?.addEventListener('click', async () => {
  const checkedNodes = el('tabList').querySelectorAll('input[type="checkbox"]:checked');
  const chosen = Array.from(checkedNodes).map((n) => n.value);
  el('tabPickerModal').hidden = true;
  if (chosen.length === 0) return;

  // Identity only, same as Page: an id and a URL per tab, and the model reads
  // whichever it actually needs. Attaching four pages of text to ask about one
  // of them was most of a small model's window spent before the question.
  const results = await Promise.all(chosen.map((id) => send(MSG.BROWSER_PAGE, { id, text: false })));
  const pages = results.filter((r) => r.ok).map((r) => r.data);
  const failures = results.filter((r) => !r.ok);
  if (failures.length) notice(`${failures.length} tab(s) could not be read: ${explainReply(failures[0])}`);
  if (pages.length === 0) return;

  // No tag, and nothing else in the attachment list is touched: a tab is its
  // reference line in the draft, the same as Page. That also ends the old
  // hazard here, where attaching tabs rewrote the list and each new kind of
  // attachment was one more thing it could evict.

  /*
   * The references, then a blank line, then the caret — and whatever was
   * already typed below that.
   *
   * The old line ended in `.trim()`, which ate the separator whenever the box
   * was empty: the caret landed hard against the last URL, so the first thing
   * typed became part of the reference. Attaching a tab is not the message; it
   * is context for a message not yet written, so the box has to end where the
   * writing starts.
   */
  const refs = pages.map(tabReference).join('\n\n');
  const rest = input.value.replace(/^[\s]+/, '');
  input.value = `${refs}\n\n${rest}`;
  input.dispatchEvent(new Event('input'));
  input.focus();
  // Between the blank line and anything that was already in the box.
  const caret = refs.length + 2;
  input.setSelectionRange(caret, caret);
});

// Provider picker
/**
 * One provider, rendered into whichever Models list asked for it.
 *
 * These rows carry no radio any more. Which model answers is chosen in Chat,
 * beside the composer that uses it, and this list is where a model is
 * inspected, downloaded, loaded and configured. Two places to make the same
 * choice meant two controls that could disagree on screen; one place to make
 * it and one place to describe it is the split that survived.
 */
function providerRow(listEl, item) {
  const name = item.name;
  // What this provider has ticked right now, mutated in place as boxes are
  // clicked so a run of clicks is one saved list rather than a race between
  // several. A subscription is not drawn from here — its ticks are on its own
  // card — so this is always the `.aida/models.json` list.
  const ticked = new Set(item.selected ?? []);

  // A hosted provider with a shortlist is listed flat — one row per model,
  // the way local weights are. The dropdown that used to live here asked the
  // same question the Chat picker asks, in a place that only describes.
  if (item.ok !== false && item.type !== 'local' && item.models?.length > 1) {
    for (const entry of item.models) {
      const id = entry.id ?? entry;
      // One block per model. The title, its facts and its controls are one
      // thing being described, so the "in use" tint has to be able to cover
      // all of them — as siblings in the list, it could only ever reach the
      // title and stopped mid-description.
      const block = document.createElement('div');
      block.className = 'provider-block';
      // Which of them the provider is pointed at right now — the thing the
      // dropdown used to answer by being set.
      if (id === item.model) block.classList.add('is-active');

      // A `<label>`, so the model's name is part of the tick's hit target —
      // the same shape the subscription list and the tab picker already use.
      // A row whose only control is a checkbox, where only the checkbox can be
      // clicked, is a 13px target next to 200px of dead text.
      const row = document.createElement('label');
      row.className = 'popover-item';
      const text = document.createElement('span');
      text.textContent = `${item.label || name} · ${id}`;
      row.append(modelTick(name, id, ticked), text, keyChip(item, name));
      block.append(row);
      if (typeof entry === 'object') block.append(apiMetaRow(entry));
      // Only on the row for the model in use: the thinking switch is the
      // provider's template argument rather than a per-model one. Effort was
      // the per-model control that put a row on every line, and it has moved
      // to Chat.
      if (id === item.model && item.options?.thinkingToggle) {
        block.append(optionsRow(name, { ...item.options, thinkingToggle: true }, id));
      }
      listEl.append(block);
    }
    return;
  }

  const block = document.createElement('div');
  block.className = 'provider-block';

  // A `<label>` here too. A broken provider has no tick to carry, and a label
  // with no control in it is inert — one shape for the row is worth more than
  // splitting it on whether this particular provider happens to work.
  const label = document.createElement('label');
  label.className = 'popover-item';

  const span = document.createElement('span');
  if (item.ok === false) {
    // `detail` over `error` when there is one: the code says a provider is
    // broken, the detail says which environment variable would fix it. The
    // agent prefixes the detail with the provider's own name, which would read
    // as "agnes — agnes: set …" once this adds the name too.
    const why = (item.detail ?? item.error ?? 'unavailable').replace(new RegExp(`^${name}:\\s*`), '');
    span.textContent = `${item.label || name} — ${why}`;
    // The whole value of this row is an instruction, and an instruction cut
    // off at the panel edge is not one.
    label.classList.add('is-unavailable');
  } else {
    span.textContent = `${item.label || name} (${item.model ?? item.type})`;
    // Resident right now, and therefore answering without a load first. The
    // one state a glance down this list should never have to be worked out.
    if (item.state === 'ready') block.classList.add('is-active');
  }

  // A working provider with one model is ticked as that one model. A broken
  // one gets a disabled box in the same place: there is no model behind the
  // name to offer yet, but a row with no box starts its text where every other
  // row's box is, so the list's left edge went ragged exactly at the rows that
  // need reading. Disabled, it cannot pretend to save anything.
  if (item.ok !== false && item.model) label.append(modelTick(name, item.model, ticked));
  else if (item.ok === false) label.append(unavailableTick());
  label.append(span);
  // A named endpoint shows its id beside the name: the key file, the
  // environment variable and the logs go by the id (D377).
  if (item.label && item.label !== name) {
    const id = document.createElement('span');
    id.className = 'provider-id';
    id.textContent = name;
    label.append(id);
  }
  // Added from Models → API, so everything but its key can be changed from
  // here (D253). Left of the key chip: the key is the one thing it cannot edit.
  if (item.endpoint) label.append(editChip(name, item.label || name));
  // Any keyed provider, working or broken — a broken one is the likeliest to
  // need a key typed into it, so the row it offers must be the same row.
  if (item.key) label.append(keyChip(item, name));
  block.append(label);
  // A hosted model's facts come from the shortlist entry rather than from
  // `meta`, which only a local provider has.
  if (item.ok !== false && item.type !== 'local') {
    const chosen = item.models?.find((m) => (m.id ?? m) === item.model);
    if (chosen && typeof chosen === 'object') block.append(apiMetaRow(chosen));
    if (item.options?.thinkingToggle) block.append(optionsRow(name, item.options));
  }

  // What the model is, before you commit to downloading several hundred
  // megabytes of it.
  if (item.meta) block.append(metaRow(item.meta));
  // A local provider is configured long before it can answer, so it carries
  // its own state: the weights are a separate, large, downloadable thing.
  if (item.weights) block.append(weightsRow(name, item));
  // Added from Models → API, so it can be taken away from here too (D251).
  if (item.endpoint) block.append(endpointRow(name, item));
  listEl.append(block);
}

/**
 * Where an added endpoint points, and the way to remove it.
 *
 * The host only: enough to tell two endpoints apart on your own screen. The
 * agent does not send the path, which can name internal services.
 *
 * The weights row's classes and its two-press Remove, because it is the same
 * act — a destructive button on a model's row — and a second look for it would
 * be a second thing to learn.
 */
function endpointRow(name, item) {
  const row = document.createElement('div');
  row.className = 'weights-row endpoint-row';
  const state = document.createElement('span');
  state.className = 'weights-state';
  // How many custom headers it sends, never which (D377), and whether they carry the conversation's ids (D527).
  const headers = item.endpoint.headers ? `${item.endpoint.headers} custom header${item.endpoint.headers === 1 ? '' : 's'}` : null;
  const ids = item.headerKeys?.length ? 'sends conversation ids' : null;
  state.textContent = ['Endpoint', item.endpoint.host, headers, ids].filter(Boolean).join(' · ');

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary danger';
  button.textContent = 'Remove';
  button.title = `Remove ${item.label || name}, its key and its URL`;
  let armed = false;
  const disarm = () => {
    armed = false;
    button.textContent = 'Remove';
    button.classList.remove('is-armed');
  };
  button.addEventListener('blur', disarm);
  button.addEventListener('click', async () => {
    if (!armed) {
      armed = true;
      button.textContent = 'Confirm';
      button.classList.add('is-armed');
      return;
    }
    disarm();
    button.disabled = true;
    state.textContent = 'Removing…';
    const res = await send(MSG.ENDPOINT_REMOVE, { name });
    if (!res.ok) {
      button.disabled = false;
      showError(state, `Could not remove: ${explainReply(res)}`);
      return;
    }
    loadProviders();
  });

  row.append(state, button);
  return row;
}

/**
 * The box a provider that cannot run shows instead of a tick (D252): unchecked,
 * disabled, and out of the tab order — it is a place-holder for a decision
 * that is not available yet, not a control. The row's text says why.
 */
function unavailableTick() {
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.className = 'model-tick is-unavailable';
  box.disabled = true;
  box.tabIndex = -1;
  box.title = 'Not available until this provider works';
  box.setAttribute('aria-label', box.title);
  return box;
}

/**
 * The box that decides whether a model is offered in Chat.
 *
 * **Nothing is offered until it is ticked.** That is the opposite of a
 * subscription, where every model is seeded on first sight, and it is the right
 * default here for a different reason: an API provider's catalog lists what the
 * vendor *sells*, so seeding it would fill the picker with models this machine
 * has no key for. A local provider is one model, and ticking it is how it gets
 * into the dropdown at all.
 */
function modelTick(provider, model, ticked) {
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.className = 'model-tick';
  box.checked = ticked.has(model);
  box.title = `Offer ${model} in Chat`;
  box.setAttribute('aria-label', box.title);
  box.addEventListener('click', (event) => {
    // The row around it opens a key dialog on some providers; this click is
    // the box's alone.
    event.stopPropagation();
  });
  box.addEventListener('change', () => {
    if (box.checked) ticked.add(model); else ticked.delete(model);
    saveProviderModels(provider, [...ticked]);
  });
  return box;
}

/**
 * Persist a provider's ticks, debounced, and refresh the Chat dropdown.
 *
 * Debounced for the reason the subscription list is: ticking a run of boxes is
 * one decision, not one save per click. Keyed by provider, because two
 * providers' lists are two separate files' worth of state and a single pending
 * slot would drop the first when the second was touched.
 */
const providerModelTimers = new Map();
const pendingProviderModels = new Map();

async function flushProviderModels(provider) {
  const timer = providerModelTimers.get(provider);
  if (timer) {
    clearTimeout(timer);
    providerModelTimers.delete(provider);
  }
  if (!pendingProviderModels.has(provider)) return;
  const models = pendingProviderModels.get(provider);
  pendingProviderModels.delete(provider);
  const res = await send(MSG.SET_PROVIDER_MODELS, { name: provider, models });
  if (!res.ok) {
    notice(`Could not save which models to offer: ${explainReply(res)}`);
    return;
  }
  // Only the Chat picker is rebuilt. Repainting the list would throw away the
  // boxes underneath the cursor mid-run, which is exactly when this fires — so
  // the cache is corrected by hand rather than re-fetched.
  providerCache = providerCache.map((p) => (p.name === provider ? { ...p, selected: models } : p));
  renderChatModels(providerCache);
}

function saveProviderModels(provider, models) {
  pendingProviderModels.set(provider, models);
  const timer = providerModelTimers.get(provider);
  if (timer) clearTimeout(timer);
  providerModelTimers.set(provider, setTimeout(() => { flushProviderModels(provider); }, 400));
}

/**
 * A hosted model's facts, from the shortlist its provider published.
 *
 * Deliberately narrower than `metaRow`: everything shown here was read from
 * the vendor's own `/models` endpoint, and a price carries the date it was
 * read because a price goes stale in a way a context window does not.
 */
function apiMetaRow(model) {
  const row = document.createElement('div');
  row.className = 'meta-row';

  const facts = [model.vendor, tokens(model.contextTokens)].filter(Boolean);
  // Output cap and rate limit only when the vendor states them. Both bite in
  // ordinary use — a 20-per-minute limit is three seconds between turns, and a
  // tool loop spends several turns on one question.
  if (model.maxOutputTokens) facts.push(`${compact(model.maxOutputTokens)} out`);
  if (model.rpm) facts.push(`${model.rpm} rpm`);
  if (model.pricePerM) {
    const { in: input, out } = model.pricePerM;
    // "$0 / 1M tokens" rather than "$0/$0 per M": free is one fact, not two
    // halves of a rate, and reads as a mistake written the other way.
    facts.push(input === 0 && out === 0 ? '$0 / 1M tokens' : `$${input}/$${out} per M`);
  }
  if (facts.length) {
    const line = document.createElement('span');
    line.className = 'meta-facts';
    line.textContent = facts.join(' · ');
    // Two provenances, and the row should not blur them: prices were read from
    // an API on a date, Agnes's limits are published documentation.
    line.title = model.pricedAt
      ? `Prices read from the vendor's API on ${model.pricedAt}`
      : (model.documented ? "Published by the vendor's documentation, not measured here" : '');
    row.append(line);
  }

  // Measured, so it gets its own chip rather than sitting in the free-text
  // strengths where it reads like another card claim.
  if (model.tools) row.append(toolTag(model.stated));

  for (const tag of model.strengths ?? []) {
    if (tag === 'calls tools') continue; // already shown, measured
    const chip = document.createElement('span');
    chip.className = 'meta-tag';
    chip.textContent = tag;
    row.append(chip);
  }

  if (!facts.length && !model.strengths?.length) {
    const none = document.createElement('span');
    none.className = 'meta-note';
    none.textContent = 'No context window or price published.';
    row.append(none);
  }

  return row;
}

/* ---------- Chat: compact ---------- */

/*
 * Clear used to live here — it emptied the conversation in place. It is gone
 * because **New** does the same job better: a fresh session starts empty and
 * keeps the old one, where Clear threw a transcript away with nothing to
 * recover it from. Two buttons a keystroke apart, one of them destructive and
 * irreversible, for an outcome the other reaches safely.
 */

/**
 * Summarise what is in play, and stand the summary in front of it.
 *
 * The agent does the summarising because it holds the provider; the panel holds
 * the history, so the panel is what decides what a turn carries. What it no
 * longer does is *destroy* the history: the archive keeps every line, and this
 * records a group saying which of them the new summary stands for and which
 * summary it was built on. A compacted conversation can be read back, branched
 * from before the cut, and traced from any summary to the lines it replaced.
 */
async function compactChat({ auto = null, fit = null } = {}) {
  const provider = selectedProvider ?? defaultProvider;
  // The live portion is what there is to compact. After a compaction the
  // archive is still full and this is empty, which is the difference between
  // "nothing has been said" and "nothing has been said *since*".
  const { tail } = liveView();
  // Nothing of the chat since (D394): a scheduled ping's or command's lines
  // alone are nothing to summarise.
  if (!provider || forWire(tail).length === 0 || !session?.id) return false;
  // One at a time per conversation; another conversation may have its own.
  if (ownCompaction()) return false;
  // Not with a model on a switched-off account (D549), the auto-compact line's included.
  const refused = providersRead ? compactModelRefusal() : null;
  if (refused) {
    if (!auto && !fit) notice(refused);
    return false;
  }

  const button = el('chatCompact');
  /*
   * The conversation this compaction belongs to, held for its whole length
   * (D256). You can open another while it runs, and everything below — the
   * button's clock, the record, the save — is about this one, not about
   * whichever happens to be on screen when the summary comes back.
   */
  const sessionId = session.id;
  const own = { session, messages, compactions };
  const onScreen = () => session?.id === sessionId;

  /*
   * The same button, now saying Stop.
   *
   * Measured on this machine, one 24-message transcript: LFM2.5-230M 1.8s,
   * MiniCPM5-1B 55.7s, Qwen3.5-0.8B 179s and then a failure. It used to grey
   * itself out and write "Compacting…" for all of that while a two-minute clock
   * decided the outcome — so the only control anyone had over a run that was
   * going nowhere was to wait for a deadline that could not tell a slow model
   * from a stuck one. The clock is gone; this is what replaced it, and it stays
   * enabled because it is now the way out.
   */
  const id = newId('c');
  compactingHere.set(sessionId, id);
  const since = Date.now();
  // The clock is this conversation's, so it is only drawn while it is shown:
  // on any other the same button is that conversation's Compact.
  const tick = () => {
    if (!onScreen()) return;
    const seconds = Math.round((Date.now() - since) / 1000);
    // Which part, when it is done in parts (D467): "Stop · part 2/5 · 34s".
    const at = compactParts.get(sessionId);
    const part = at ? ` · part ${at.part}/${at.parts}` : '';
    button.textContent = seconds < 2 && !part ? 'Stop' : `Stop${part}${seconds < 2 ? '' : ` · ${seconds}s`}`;
  };
  tick();
  button.disabled = false;
  button.title = 'Stop compacting';
  const ticking = setInterval(tick, 1_000);

  /*
   * Saved by the agent (D489).
   *
   * The panel used to send its lines up, be answered with the summary and
   * write the record itself, so a panel closed or cut off while the summary
   * was written lost it, the model's work and all. Now the agent compacts the
   * stored conversation and saves the record and the summary, #smf1, itself,
   * part by part; this panel saves its own lines first, so what is stored is
   * what is on screen, then applies the record it is answered with.
   */
  const res = await settleTranscript()
    ? await askCompaction({ sessionId, id, provider, model: selectedModel ?? undefined })
    : { ok: false, error: 'not_saved', detail: 'This conversation could not be saved first, so the agent would not have its latest lines.' };
  clearInterval(ticking);
  compactingHere.delete(sessionId);
  compactParts.delete(sessionId);
  compactStopsAsked.delete(id);
  if (onScreen()) {
    button.textContent = 'Compact';
    button.title = '';
  }
  // Asked rather than assumed: this panel may have left the conversation's
  // room while it ran and missed the frame that lifts the lock, and a lock
  // that outlives its compaction holds Send off for good.
  send(MSG.SESSION_SYNC, { id: sessionId }).then((r) => {
    if (r?.ok) noteCompacting(sessionId, r.data?.compacting === true);
  }).catch(() => {});

  if (!res.ok) {
    // A stop is an outcome, not a failure: the person watching asked for it and
    // already knows. Saying "Could not compact" would report their own decision
    // back to them as an error.
    if (res.error !== 'compact_stopped' && res.data?.error !== 'compact_stopped') {
      notice(res.error !== 'agent_unreachable' ? `Could not compact: ${explainReply(res)}` : COMPACT_LOST_AGENT);
    }
    syncChatBar();
    return false;
  }

  const group = res.data?.compaction;
  if (!group?.id || !Array.isArray(group.covers)) {
    notice('Could not compact: the agent answered without the record it saved.');
    syncChatBar();
    return false;
  }
  // Stopped or failed partway (D468): the record stands for the messages its
  // finished parts covered; the rest stays as it was, for the next compaction.
  const incomplete = res.data.incomplete ?? null;
  // The arrays on screen when this is still the conversation shown — a sync
  // may have replaced them since it started, and brought this record with
  // it — and the ones it started with when it is not.
  const target = onScreen() ? { session, messages, compactions } : own;
  if (!target.compactions.some((g) => g.id === group.id)) target.compactions.push(group);
  /*
   * Superseded, not appended: the new summary stands for the whole
   * conversation to date. It *is* this session's short-term memory, which the
   * agent saved with the record.
   */
  if (onScreen()) {
    conversationSummary = group.summary;
    session = { ...session, shortMemory: group.summary };
  }
  const many = `${group.covers.length} message${group.covers.length === 1 ? '' : 's'}`;
  const overlap = Array.isArray(group.partly) ? group.partly : [];
  // What a compaction stopped or failed partway says (D468): what was kept,
  // why the rest was not done, and that the next one carries on from there.
  const partly = incomplete
    ? `Compacted the first ${many} (${group.parts ?? '?'} of ${group.of ?? '?'} parts) and kept them; ${incomplete.error === 'compact_stopped'
      ? 'it was stopped before the rest'
      : `the rest could not be done: ${incomplete.detail ?? incomplete.error}`}. Compacting again carries on from there.${overlap.length
      ? ` The start of ${overlap.length === 1 ? '1 more message is' : `${overlap.length} more messages are`} in the summary too, and is read again then.`
      : ''}`
    : null;
  if (!onScreen()) {
    // Nothing on screen is about it, so it is said once, by name.
    notice(partly ? `${partly} (“${own.session.title || 'New session'}”)` : `Compacted ${many} in “${own.session.title || 'New session'}”.`);
    syncChatBar();
    return !incomplete;
  }
  // Redrawn rather than emptied: the log now shows the summary where the lines
  // it covers used to be, with those lines still one "Show earlier" away.
  renderTranscript();
  // Open on the one just made. Folded is right for a summary being reread — it
  // is history, and the same rule the reasoning blocks follow — but this one is
  // the thing that just happened, and folding it would be the panel rewriting
  // the conversation and showing nothing for it.
  const block = log.querySelector(`.compacted[data-compaction="${group.id}"]`);
  if (block) block.open = true;
  // Two facts the reader needs: how many lines the summary now stands for, and
  // where it is. Plus, when nobody pressed the button, that the panel did this
  // and what made it.
  const inParts = Number.isInteger(group.parts) && group.parts > 1 ? ` in ${group.parts} parts` : '';
  const kept = 'The summary is under Memory as #smf1, where Refine rewrites it; the messages themselves are kept.';
  turn('note', partly
    ? `${partly} ${kept}`
    : fit
    ? `Compacted ${many}${inParts} to fit ${fit.model ?? 'this model'}'s ${fit.size.toLocaleString()}-token window before sending. ${kept}`
    : auto
      ? `Context reached ${Math.round(auto * 100)}% — compacted ${many}${inParts} into a summary. ${kept}`
      : `Compacted ${many}${inParts} into a summary. ${kept}`);
  renderContextUsage(null);
  if (overviewOpen()) refreshSentBody();
  syncChatBar();
  // Partway is not done: a Send waiting on it still does not go (D467).
  return !incomplete;
}

/** Said when the line to the agent drops while it compacts (D489). */
const COMPACT_LOST_AGENT = 'Lost touch with the agent while compacting. What it finishes is saved there and shows here once it is back; '
  + 'if the agent itself stopped, the parts it finished are kept, and Compact carries on from them.';
/** How long the panel's Compact waits for a turn the agent is still closing, and how often it asks (D489). */
const COMPACT_TURN_WAIT_MS = 10_000;
const COMPACT_TURN_POLL_MS = 500;

/**
 * Ask the agent to compact the stored conversation (D489), with the model
 * this panel shows for it. The 70% compaction starts as a turn ends, and the
 * agent may not have closed that turn yet: a "turn running" is asked again
 * for up to `COMPACT_TURN_WAIT_MS`, unless Stop is pressed meanwhile.
 */
async function askCompaction({ sessionId, id, provider, model }) {
  const ask = () => send(MSG.SESSION_COMPACT, { id: sessionId, compactId: id, provider, ...(model ? { model } : {}) });
  let res = await ask();
  for (let waited = 0; !res.ok && res.error === 'turn_running' && waited < COMPACT_TURN_WAIT_MS; waited += COMPACT_TURN_POLL_MS) {
    await new Promise((resolve) => setTimeout(resolve, COMPACT_TURN_POLL_MS));
    if (compactStopsAsked.has(id)) return { ok: false, error: 'compact_stopped' };
    res = await ask();
  }
  return res;
}

/** How long a compaction waits for this panel's saves already sent (D489). */
const SAVE_SETTLE_MS = 5_000;

/**
 * This panel's lines saved now rather than in a moment, and the saves under
 * way answered (D489): true when the agent has what this panel has.
 */
async function settleTranscript() {
  let ok = true;
  if (transcriptTimer) {
    clearTimeout(transcriptTimer);
    transcriptTimer = null;
    const target = transcriptWaiting;
    transcriptWaiting = null;
    if (target) ok = await flushTranscript(target);
  }
  for (let waited = 0; savesInFlight > 0 && waited < SAVE_SETTLE_MS; waited += 50) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return ok !== false && savesInFlight === 0;
}

/**
 * Send's compaction to fit, with the box and Attach locked while it runs
 * (D490): what is sent is what was in the box at Send, and anything typed
 * after would be cleared with it.
 */
async function compactUnderLock(options) {
  const attach = el('attachMore');
  input.readOnly = true;
  if (attach) attach.disabled = true;
  try {
    return await compactChat(options);
  } finally {
    input.readOnly = false;
    if (attach) attach.disabled = false;
  }
}

/** Messages not sent because their conversation was left while it compacted, by conversation (D490). */
const heldMessages = new Map();

function holdMessage(id, text) {
  if (id && text) heldMessages.set(id, text);
}

/** Back in the box of the conversation it was typed in, unless something else is there now. */
function restoreHeldMessage(id) {
  const text = heldMessages.get(id);
  if (!text) return;
  heldMessages.delete(id);
  if (input.value.trim()) {
    notice(`A message you did not send here: “${text.length > 80 ? `${text.slice(0, 79)}…` : text}”. It was not put in the box, which already has text.`);
    return;
  }
  input.value = text;
}

/**
 * How full the window was after a kept call (D529), as the agent's
 * `windowOfCall`: its prompt and reply, or for an entry standing for several
 * calls (Codex, an endpoint, `agy` run their own tool loop) only the last
 * one's prompt. `in` there is every call's added up: a six-call turn of 30k
 * each read as 180k and compacted a conversation at 15% before Send.
 */
function callWindow(call) {
  if (!call || !Number.isFinite(call.in)) return 0;
  if (Number.isFinite(call.n) && call.n > 1) return Number.isFinite(call.last) ? call.last : 0;
  return call.in + (Number.isFinite(call.out) ? call.out : 0);
}

/**
 * Whether the next request would not fit the model it goes to (D467), and
 * what that model holds. Past the auto-compact line of its window — as when
 * a conversation is moved from a 1M-window model to a 200k or 500k one — it
 * is compacted before Send, in parts as it needs.
 *
 * The size is the last call's own count and answer when that reply is still
 * sent, else the text, about four characters a token, and a picture as 1,600:
 * the larger of the two.
 */
function needsFit() {
  const provider = selectedProvider ?? defaultProvider;
  const model = selectedModel ?? null;
  const { size } = usageOf({ prompt_tokens: 1 }, provider, model);
  if (!size) return null;
  const { tail } = liveView();
  const wire = forWire(tail);
  if (!wire.length) return null;
  const reply = [...tail].reverse().find((m) => m.role === 'assistant' && !m.aside && Array.isArray(m.spend?.calls) && m.spend.calls.length);
  const measured = callWindow(reply?.spend.calls.at(-1));
  const pictures = wire.reduce((n, m) => n + (Array.isArray(m.content) ? m.content.filter((b) => b?.type === 'image').length : 0), 0);
  const chars = wire.reduce((n, m) => n + sentText(m.content).length, 0)
    + (conversationSummary?.length ?? 0) + (systemForTurn()?.length ?? 0) + (input?.value.length ?? 0);
  const used = Math.max(measured, Math.ceil(chars / 4) + pictures * 1_600);
  return used > size * AUTO_COMPACT_AT ? { model, size, used } : null;
}

/**
 * Compact on the panel's own initiative once a turn has crossed 90% of the
 * window.
 *
 * The alternative is the failure it prevents: the next turn is refused, or
 * silently truncated from the front, and the model answers having lost the
 * beginning of the conversation without anyone being told. Compaction loses
 * detail too — but it loses it *visibly*, into a summary you can read and
 * edit under Memory.
 *
 * Fires once per crossing. The flag clears when usage drops back below the
 * line, so a conversation that hovers near the top does not compact on every
 * turn; and if compaction fails, the button is still there and the number is
 * still on screen.
 */
let autoCompacted = false;

function maybeAutoCompact(share) {
  if (!Number.isFinite(share)) return;
  if (share < AUTO_COMPACT_AT) {
    autoCompacted = false;
    return;
  }
  if (autoCompacted || turnInFlight || chatCount(liveView().tail) === 0) return;
  autoCompacted = true;
  // The reason travels *into* compaction rather than being written here first:
  // compacting empties the log, which swallowed the note explaining why it was
  // happening — leaving a transcript that had rewritten itself with no author.
  compactChat({ auto: share });
}

/**
 * The compactions this panel started, by conversation: session id → the id
 * each was started with (D256).
 *
 * Was one `compacting` for the whole panel, so a compaction running in one
 * conversation showed Stop on Compact and "being compacted here" on Send in
 * every other you opened — and when its summary came back it was written into
 * whichever conversation was on screen.
 */
const compactingHere = new Map();

/** The compaction this panel is running against a conversation, if any. */
const ownCompaction = (id = session?.id) => (id ? compactingHere.get(id) ?? null : null);
/**
 * Conversations a compaction is running against, anywhere (D236).
 *
 * Told by the agent, which owns the lock — this panel never decides that a
 * conversation is locked, it is only ever informed. Keyed by id, because the
 * one being compacted is often not the one on screen.
 */
const compactingElsewhere = new Set();

/** Whether this conversation may be written to at all right now. */
const conversationLocked = (id = session?.id) => Boolean(id) && compactingElsewhere.has(id);

/**
 * Take the agent's word for it, and redraw if it is about this conversation.
 *
 * Both roads end here: the `session_compacting` frame on the socket, and the
 * `compacting` field on the sync answer for a panel on the poll or one that
 * has only just arrived.
 */
/** Which part a compaction in parts is on, by conversation (D467), from the socket. */
const compactParts = new Map();
/** Compactions this panel was asked to stop, by id (D489). */
const compactStopsAsked = new Set();

function noteCompacting(id, on, progress = null) {
  if (!id) return;
  if (on && Number.isInteger(progress?.part) && Number.isInteger(progress?.parts)) compactParts.set(id, { part: progress.part, parts: progress.parts });
  else if (!on) compactParts.delete(id);
  const was = compactingElsewhere.has(id);
  if (on) compactingElsewhere.add(id);
  else compactingElsewhere.delete(id);
  if (was !== Boolean(on) && id === session?.id) syncChatBar();
}

/**
 * Compact means nothing with nothing to act on — or while a reply is still
 * arriving, which would drop the history out from under it.
 */
/**
 * Why this conversation cannot send: what to do about it, and what happened.
 *
 * One function so the disabled button, the refused Enter, the balloon on the
 * picker and the line under the row are always saying the same thing — three
 * copies of this rule is how a button ends up greyed out with nothing
 * explaining it.
 *
 * In two parts because it is read in two places at two sizes. `prompt` is the
 * instruction, short enough to live in a balloon pinned to the control it names;
 * `detail` is what a first run has nothing to say about and a lapsed binding
 * does — which model this conversation is still asking for. Joined, they are
 * the sentence `whyCannotSend` has always returned.
 */
function sendRefusal() {
  /*
   * A compaction is running against this conversation, here or on another
   * device (D236).
   *
   * The live transcript is about to be replaced by a summary of itself, so a
   * turn started now answers lines that are about to stop existing — and the
   * two saves then race over which version survives. First, because it is the
   * most temporary of the refusals and the most confusing to meet without an
   * explanation.
   */
  if (ownCompaction() || conversationLocked()) {
    return {
      // The same instruction either way, because Stop works either way now
      // (D237) — the button is this conversation's, not this device's.
      prompt: 'Wait, or press Stop',
      // Not a refusal since D528: Send queues the message, and it goes when
      // the compaction is done. Said under the row; nothing pinned, nothing off.
      queues: true,
      detail: `Being compacted ${ownCompaction() ? 'here' : 'on another device'} — what you send now is queued and goes when it is done.`,
    };
  }
  /*
   * Still arriving (D482): the cover lifts once the conversation list is in,
   * and until the conversation and the providers follow, "Pick a model" or
   * "not available" would be said of a model that is only on its way.
   */
  if (!session || !providersRead) return { prompt: 'Loading…', detail: '', loading: true };
  if (!selectedProvider || !selectedModel) {
    return { prompt: 'Pick a model first', detail: '' };
  }
  if (!boundIsAvailable(providerCache)) {
    return {
      prompt: 'Pick another to continue',
      detail: `This conversation is bound to ${displayChoiceLabel(boundChoiceKey())}, which ${unofferedNote(boundChoiceKey(), providerCache ?? []) === ' — disabled' ? 'is on an account switched off on its card' : 'is not available'}.`,
    };
  }
  return null;
}

/** The refusal as one sentence, for the Send tooltip and for a refused Enter. */
function whyCannotSend() {
  const refusal = sendRefusal();
  // Compacting is not a refusal (D528): Send queues.
  if (!refusal || refusal.queues) return null;
  if (refusal.loading) return refusal.prompt;
  return refusal.detail ? `${refusal.detail} ${refusal.prompt}.` : `${refusal.prompt}.`;
}

/**
 * Put the instruction on the control it is about, and leave it there.
 *
 * `data-balloon-visible` rather than letting hover or focus summon it: this is a
 * standing condition of the conversation, not a hint about a control, and a
 * bubble you have to go looking for with the pointer is not there at the moment
 * it matters. It is pinned the whole time the refusal holds and comes off when a
 * model is applied, which is the only thing that clears it.
 *
 * The host is the **row**, not the `select`. `.model-pick` is `overflow: hidden`
 * so that the group's border can own the corners, and an absolutely positioned
 * pseudo-element inside it is clipped out of existence — the tooltip would be
 * set correctly and never appear. The row also has no `role`, so `aria-label`
 * here is invisible to assistive technology rather than stealing the accessible
 * name off the picker; Send's own `title` carries the sentence for that.
 */
function pinModelPrompt(host, refusal) {
  if (!host) return;
  // Loading is not an instruction: nothing to pin it to (D482).
  if (refusal && !refusal.loading) {
    host.setAttribute('aria-label', refusal.prompt);
    // Above the row (D486), not over the tabs under it.
    host.setAttribute('data-balloon-pos', 'up');
    host.setAttribute('data-balloon-visible', '');
  } else {
    host.removeAttribute('aria-label');
    host.removeAttribute('data-balloon-pos');
    host.removeAttribute('data-balloon-visible');
  }
}

/**
 * Where typing starts.
 *
 * The composer, normally. But a conversation that cannot send has nothing to
 * type into: dropping the caret in an empty box whose Enter is refused is an
 * invitation to write a message that will not go. Focus lands on the choice
 * that is blocking instead — which is also the control the balloon is on.
 */
function focusChatEntry() {
  const refusal = sendRefusal();
  if (refusal && !refusal.loading && !refusal.queues) el('chatModel')?.focus();
  else el('input')?.focus();
}

function syncChatBar() {
  // The live portion, not the archive: after a compaction there is a full
  // archive and nothing to compact, and a button offering to summarise nothing
  // would spend a model call producing a summary of a summary.
  const empty = chatCount(liveView().tail) === 0;
  const compact = el('chatCompact');
  // While a compaction is running the button is Stop, and Stop is the one thing
  // that must stay pressable — a redraw landing mid-compaction would otherwise
  // disable the only way out of it.
  /*
   * Stop, from wherever you are sitting (D237).
   *
   * A compaction held by another device used to grey this out — which left
   * the only control over a run going nowhere on the one screen that might
   * have been closed. It is the same button and the same word as the one on
   * the device that started it, because it does the same thing.
   *
   * Two summaries of one conversation at once is still prevented: while it is
   * locked this button *is* the stop, so there is nothing here that starts a
   * second one.
   */
  if (compact) {
    const locked = conversationLocked();
    const mine = ownCompaction();
    // Not with a model on a switched-off account (D549): off, and its hover says why.
    const refused = mine || locked || !providersRead ? null : compactModelRefusal();
    compact.disabled = mine || locked ? false : (turnInFlight || empty || Boolean(refused));
    if (mine) {
      // The label is a clock written every second by the compaction itself;
      // this only puts Stop back at once on returning to the conversation,
      // rather than showing Compact until the next tick.
      if (!/^Stop/.test(compact.textContent)) compact.textContent = 'Stop';
      compact.title = 'Stop compacting';
    } else {
      compact.textContent = locked ? 'Stop' : 'Compact';
      compact.title = locked ? 'Stop the compaction running on another device' : (refused ?? '');
    }
  }
  // Switching conversation mid-reply would leave the stream writing into a
  // transcript that is no longer on screen, so the picker follows the same
  // rule the two buttons do.
  renderSessionPicker();
  // Send, and the reason it is off — said on the row it is about rather than in
  // a toast, because it is a standing condition of this conversation and not an
  // event that happened once and can be dismissed. The instruction is pinned to
  // the picker; the line under the row carries only what the instruction cannot.
  const refusal = sendRefusal();
  const sendBtn = el('send');
  if (sendBtn) {
    // Compacting (D528): Send stays on and queues; its title says so.
    sendBtn.disabled = Boolean(refusal) && !refusal.queues;
    sendBtn.title = refusal?.queues ? refusal.detail : (whyCannotSend() ?? '');
  }
  pinModelPrompt(el('chatModelRow'), refusal?.queues ? null : refusal);
  const hint = el('chatModelHint');
  if (hint) {
    hint.textContent = refusal?.detail ?? '';
    hint.hidden = !refusal?.detail;
  }
  // Called at every turn boundary, which is exactly when the history Overview
  // shows has grown by a message.
  if (overviewOpen()) renderSentBody();
}

// Wrapped, not passed directly: a click hands its `MouseEvent` to the first
// parameter, which would arrive as `{ auto: undefined }`'s evil twin — an
// event object destructured for a property it does not have.
el('chatCompact')?.addEventListener('click', () => {
  if (ownCompaction()) return stopCompacting();
  // Held by another device: the button is that compaction's Stop, and the
  // conversation is the only name for it this panel has (D237).
  if (conversationLocked()) return stopCompacting({ sessionId: session?.id });
  compactChat();
});

/**
 * End the running compaction.
 *
 * The request that started it stays open and returns `compact_stopped`, which
 * is what puts the button back — so this does not restore it here, and the two
 * cannot disagree about whether anything is still running.
 */
async function stopCompacting({ sessionId = null } = {}) {
  const id = ownCompaction();
  if (!id && !sessionId) return;
  // Heard by a Compact still waiting out a closing turn (D489).
  if (id) compactStopsAsked.add(id);
  const button = el('chatCompact');
  button.textContent = 'Stopping…';
  button.disabled = true;
  // By name where this panel started it, by conversation where another did:
  // the agent takes either, and only the first is a name this panel has.
  const res = await send(MSG.CHAT_COMPACT_STOP, id ? { id } : { sessionId });
  if (!res.ok) {
    // The compaction is still running, so the button goes back to being its
    // stop rather than to saying Compact.
    notice(`Could not stop: ${explainReply(res)}`);
    button.disabled = false;
  }
}

/* ---------- Chat: sessions ---------- */

/**
 * The conversation in view, and the ones to switch to.
 *
 * The agent owns these; the panel holds the current one so it can render
 * without a round trip per keystroke. Only the *id* is stored in
 * `chrome.storage`, because where you were is a preference of this browser
 * while the conversation itself is not.
 */
let session = null;
let sessionList = [];
/** A rename is being typed: set by a keystroke in the name box, cleared when it loses focus. */
let renamingSession = false;
let transcriptTimer = null;
/** What the timer above will save (D489). */
let transcriptWaiting = null;

/** Sessions are the panel's own furniture: never let one failure blank the tab. */
async function loadSessions({ prefer = null, listed = null, beforeOpen = null } = {}) {
  const res = await send(MSG.SESSIONS);
  if (!res.ok) {
    showError(el('sessionState') ?? el('notice'), `Could not load conversations: ${explainReply(res)}`, {
      toggleHidden: true,
    });
    return;
  }

  // The list arrived, so whatever the last attempt reported is no longer true.
  // Without this the notice outlives the failure that wrote it: `loadSessions`
  // re-runs on every entry to the Chat tab, so a boot-time failure against an
  // agent that was not up yet stayed on screen through every later success —
  // read live as "Could not load conversations: not_found" above a picker that
  // was by then working perfectly.
  showError(el('sessionState') ?? el('notice'), null, { toggleHidden: true });

  sessionList = res.data.sessions ?? [];

  const stored = (await getSettings()).sessionId;
  const wanted = [prefer, session?.id, EMBED_START, stored].find((id) => id && sessionList.some((s) => s.id === id));
  // A first run has no sessions at all, and a Chat tab with no conversation is
  // not a state worth showing — it has no working directory and nowhere to put
  // a transcript. So the empty case makes one rather than asking.
  //
  // Not silent, and that is the point: this is the *only* thing that gives a
  // fresh profile its first conversation, and when it failed quietly the Chat
  // tab was left with an empty picker, a disabled name box and nothing said —
  // which reads as a New button that does not work.
  if (!wanted && sessionList.length === 0) return void (await newSession());

  renderSessionPicker();
  // The Agents tab lists the conversations, so a new or deleted one is news there.
  if (chatSection === 'agents') renderAgents();
  // The list is up: the boot cover can go, and the conversation's own cover
  // says it is on its way (D482).
  listed?.();
  /*
   * `wanted` is undefined when nothing has been stored yet — a fresh profile,
   * or storage that has been cleared — and the old test compared it against
   * `session?.id`, which is *also* undefined at that point. `undefined !==
   * undefined` is false, so the one case that most needs a conversation opened
   * was the one case that opened none: the picker listed every session, the
   * name box sat empty and disabled, and the tab looked broken.
   *
   * Decide the target first, then compare that.
   */
  const target = wanted ?? sessionList[0].id;
  if (target !== session?.id) {
    // Live turns are read beside the list, but `openSession` reads them.
    if (beforeOpen) await beforeOpen;
    await openSession(target);
    return;
  }
  /*
   * Already open — and that used to be the end of it, which quietly cost this
   * panel its room.
   *
   * `openSession` is the only place that says what this device has open, and
   * this branch is reached on every entry to the Chat tab and on every panel
   * reopen that lands where it left off. A socket opened since then — and one
   * is opened for every turn — would be in no room, so the agent had nobody
   * to tell and the other device's messages never arrived.
   */
  send(MSG.SESSION_WATCH, { id: target });
}

/** Why a conversation in the picker is busy, in words, or '' (D449). */
function pickerBusy(s) {
  if (liveTurns.get(s.id)?.working === true) return 'Running a turn';
  if (s.workingFor) return `${s.compacting ? 'Compacting' : 'Working'} for \u201c${s.workingFor.title || 'another conversation'}\u201d`;
  if (s.compacting) return s.idleCompacting ? 'Compacting (idle)' : 'Compacting';
  // Agent answers or the person's messages waiting for its next turn (D459).
  // And scheduled fires waiting in the same line (D475).
  const waiting = (s.answersWaiting ?? 0) + (s.promptsQueued ?? 0) + (s.scheduledQueued ?? 0);
  if (waiting > 0) return `${waiting} waiting in its queue`;
  return '';
}

function renderSessionPicker() {
  const select = el('chatSession');
  if (!select) return;
  select.replaceChildren();
  for (const s of sessionList) {
    // A dot on a conversation that is working. Without it a turn left running
    // in another conversation is invisible from here — which is the silent-stop
    // shape again, one level up: nothing wrong, and no way to tell.
    // And one working as another conversation's agent, or compacting (D449),
    // as the Chat List shows them; the option's title says which.
    const busy = pickerBusy(s);
    const option = new Option(`${busy ? '• ' : ''}${s.title || 'New session'}`, s.id);
    if (busy) option.title = busy;
    option.selected = s.id === session?.id;
    select.append(option);
  }
  /*
   * Switching conversations mid-turn is allowed now.
   *
   * This was `turnInFlight`, and the lock was right for as long as a turn was
   * bound to the panel: leaving would have ended it, and the transcript it was
   * writing into was whatever happened to be on screen. Neither is true any
   * more — the turn is the agent's, and it writes into the conversation it
   * started in.
   */
  select.disabled = false;

  const name = el('sessionName');
  // Never while it is being typed in: re-rendering from a poll would move the
  // caret to the end of the word and quietly undo the last keystroke.
  if (name && !renamingSession) name.value = session?.title ?? '';
  if (name) {
    name.disabled = turnInFlight || !session;
    // The generated id, on hover. Not shown inline — it is a path segment, not
    // a name — but it is what the workdir and the session file are called, so
    // it has to be readable somewhere.
    name.title = session ? `Conversation ${session.id}\nFiles: ${session.workdir ?? '—'}` : '';
  }

  syncRenew();

  const del = el('sessionDelete');
  // The last one cannot go: deleting it would leave the tab with no
  // conversation, which is the state `loadSessions` exists to prevent. Nor may
  // one with a turn still running — the turn would carry on writing into a file
  // that is no longer there.
  if (del) del.disabled = liveTurns.get(session?.id)?.working === true || sessionList.length <= 1;
  const add = el('sessionNew');
  // New is free now: starting a conversation does not disturb a turn running in
  // another one, and `openSession` leaves it running rather than ending it.
  if (add) add.disabled = false;
}

/**
 * Read this conversation's settings again, and redraw the pane showing them.
 *
 * The panes — Instruction, Skill, Tools, Memory, Overview — are drawn from
 * the session object this panel holds, which is only as fresh as the last
 * time it was read. Another device ticking a skill or editing the
 * instruction used to reach here never: those fields are not the transcript,
 * so nothing announced them, and nothing re-read them.
 *
 * Called when the settings timecode moves and when you open one of those
 * panes, which is the moment the answer is actually wanted (D235).
 *
 * **Nothing that is being typed into is overwritten.** The house rule the
 * name box has had since [D117](../../SUMMARIZE.md#d117): a control with the
 * caret in it belongs to the person at the keyboard, and a refresh that moves
 * it mid-word is worse than a stale pane.
 */
let refreshingSettings = false;

async function refreshSessionSettings() {
  const id = session?.id;
  if (!id || refreshingSettings) return;
  const typing = document.activeElement;
  const nameIdle = typing === el('sessionName') && !renamingSession;
  if (typing && !nameIdle && typing.closest?.('#chatInstructionPanel, #chatMemoryPanel, #chatSessionRow')) return;
  refreshingSettings = true;
  try {
    const res = await send(MSG.SESSION_GET, { id });
    if (!res.ok || session?.id !== id) return;
    const next = res.data;
    // The settings only. The transcript has its own road here — the timecode,
    // the sync and the turn stream — and taking it from this answer would
    // race all three.
    session = {
      ...session,
      title: typeof next.title === 'string' ? next.title : session.title,
      instruction: next.instruction ?? null,
      skills: next.skills ?? null,
      tools: next.tools ?? null,
      agents: next.agents ?? null,
      autoAgents: next.autoAgents === true,
      autoTasks: next.autoTasks === true,
      imageModel: next.imageModel ?? null,
      ttsModel: next.ttsModel ?? null,
      fallback: next.fallback ?? null,
      shortMemory: next.shortMemory ?? '',
      autoMemory: next.autoMemory !== false,
      autoBoard: next.autoBoard === true,
      longOff: Array.isArray(next.longOff) ? next.longOff : null,
      // The ticks held until Apply (D471), set on any device.
      pending: next.pending && typeof next.pending === 'object' ? next.pending : undefined,
      cacheRun: next.cacheRun ?? undefined,
    };
    renderAutoTicks();
    conversationSummary = session.shortMemory;
    if (typeof session.instruction === 'string') instructions = session.instruction;
    renderInstructions();
    renderMemory();
    // Only when the catalogue is already here: a tick is drawn from both, and
    // opening the pane loads it if it is not.
    if (skillCatalog) {
      renderSkills();
      renderTools();
    }
    if (chatSection === 'agents') renderAgents();
    if (overviewOpen()) refreshSentBody();
  } finally {
    refreshingSettings = false;
  }
}

/**
 * Give the picker the whole row while it is open, and the name back after.
 *
 * A `select` renders its popup at the width it has when the popup opens, so
 * this has to happen on `mousedown` — before the click completes. Expanding on
 * `change` would widen a list that has already been read at 28px.
 */
function setPickerOpen(open) {
  el('chatSessionRow')?.classList.toggle('is-picking', open);
}

/**
 * Another device renamed a conversation or picked its model.
 *
 * Every device keeps the name in its list of conversations, so that is always
 * updated; only the device with that conversation open also changes its name
 * box and its model picker, exactly as if the choice had been made here. The
 * name box is left alone while it is being typed in, for the reason
 * `renderSessionPicker` gives, and the rename lands when it loses focus.
 *
 * Arrives on the socket as `session_meta` and, on the poll, as the same four
 * fields on the sync answer; both come here.
 *
 * **Ordered by `metaAt`, the settings' timecode (D233).** Both roads lead
 * here, so a poll answer read a moment ago can arrive after the socket event
 * for the rename that followed it — and applying whichever landed last put the
 * old name back. Anything not newer than what is already shown is dropped.
 */
function applySessionMeta(meta) {
  if (!meta?.id) return;
  if (isStamp(meta.metaAt)) {
    const shown = metaStamps.get(meta.id);
    if (shown && meta.metaAt <= shown) return;
    metaStamps.set(meta.id, meta.metaAt);
    /*
     * The settings that do not fit in the signal (D235).
     *
     * The frame carries the four a picker shows. The instruction, the ticked
     * skills and tools, the short-term memory and whether the shared one
     * applies are settings just as much, and they are too big to send on
     * every change — so a moved timecode is the cue to go and read them.
     * Only for the conversation on screen: the rest are read when opened.
     */
    if (meta.id === session?.id) refreshSessionSettings();
  }
  // Only when something moved: the poll brings these every few seconds, and
  // redrawing the picker while its list is open would close it under you.
  const listed = sessionList.find((s) => s.id === meta.id);
  const renamed = typeof meta.title === 'string' && listed && listed.title !== meta.title;
  if (renamed) listed.title = meta.title;
  if (meta.id !== session?.id) {
    // Another conversation's model, kept on its entry: the Agents tab names it
    // for a row on its own model (D362).
    const rebound = Boolean(listed) && Object.hasOwn(meta, 'provider')
      && ((meta.provider ?? null) !== (listed.provider ?? null) || (meta.model ?? null) !== (listed.model ?? null));
    if (rebound) Object.assign(listed, { provider: meta.provider ?? null, model: meta.model ?? null });
    if (renamed) renderSessionPicker();
    const attached = Array.isArray(session?.agents) && session.agents.some((a) => a?.id === meta.id);
    if ((renamed || rebound) && attached && chatSection === 'agents') renderAgents();
    if ((renamed || rebound) && attached && overviewOpen()) paintNowLines(el('overviewAgents'), overviewAgentLines(session.agents, sessionList));
    return;
  }
  const next = {
    title: typeof meta.title === 'string' ? meta.title : session.title,
    provider: meta.provider ?? null,
    model: meta.model ?? null,
    effort: meta.effort ?? null,
    // Codex's service tier, part of the same row (D277, D281).
    fast: meta.fast === true,
    // Claude's cache length, likewise (D306).
    cacheTtl: meta.cacheTtl === '1h' ? '1h' : null,
  };
  const modelMoved = next.provider !== (session.provider ?? null)
    || next.model !== (session.model ?? null)
    || next.effort !== (session.effort ?? null)
    || next.fast !== (session.fast === true)
    || next.cacheTtl !== (session.cacheTtl === '1h' ? '1h' : null);
  const titleMoved = next.title !== session.title;
  if (!titleMoved && !modelMoved && !renamed) return;
  session = { ...session, ...next };
  renderSessionPicker();
  if (!modelMoved) return;
  // The same state `applyChatModel` sets after its PATCH, and the same
  // redraws after it — only without sending anything, since the agent already
  // has it.
  selectedProvider = next.provider;
  selectedModel = next.model;
  appliedEffort = next.effort;
  renderChatModels(providerCache);
  updateAttachmentUI();
  if (overviewOpen()) refreshSentBody();
}

/** Rename the conversation in view. The id never moves — it names a directory. */
async function renameSession() {
  if (!session) return;
  const title = el('sessionName').value.trim();
  const res = await send(MSG.SESSION_PATCH, { id: session.id, title });
  if (!res.ok) {
    showError(el('notice'), `Could not rename: ${explainReply(res)}`, { toggleHidden: true });
    return;
  }
  session = { ...session, ...res.data };
  const row = sessionList.find((s) => s.id === session.id);
  if (row) row.title = session.title;
  // Redraw the options, not the input: the caret is in the input.
  renderSessionPicker();
}

/** Load one conversation and put the panel into it. */
/**
 * Catch up with any command that outlived the conversation it ran in.
 *
 * A turn ended by a dropped connection, a closed panel or a switched session
 * leaves its command running in the agent — the disconnect note says as much,
 * and until now saying so was all anyone could do. A run stored with a `jobId`
 * and no status is exactly that case: it was started, and nothing ever wrote
 * down how it ended.
 *
 * Three answers, and all three are worth drawing. Still going, and the card
 * comes back to life. Finished while nobody was watching, and the record is
 * completed from the job. Gone, and the card says so — the agent sweeps a
 * finished job after thirty minutes and forgets all of them when it restarts,
 * so "the agent no longer has this" is an ordinary answer and not a failure.
 */
async function resumeLiveRuns() {
  const opened = session?.id;
  /*
   * Not while a turn is still running here.
   *
   * That turn is about to be attached to, and its snapshot carries its own
   * runs. Both driving the same card ends with `finishRunFrom` running twice
   * and two saves racing over one message — the turn's own stream is the
   * better source, because it is the one still receiving output.
   *
   * This is for the other case, and the one it was written for: commands left
   * behind by a turn that has already ended.
   */
  if (liveTurns.get(opened)?.working) return;
  const pending = [];
  for (const m of messages) {
    for (const run of m.tools ?? []) {
      // A subagent call has no job to ask about: its record is finished by the
      // agent when the call ends, and one that never was went with its turn.
      if (run.jobId && !run.status && !run.agent) pending.push(run);
    }
  }

  for (const run of pending) {
    const res = await send(MSG.EXEC_STATUS, { jobId: run.jobId });
    // The conversation moved on while we were asking. Whatever comes back
    // belongs to a transcript that is no longer on screen.
    if (session?.id !== opened) return;

    if (!res.ok) {
      markRunLost(run);
      continue;
    }
    const job = res.data;
    if (job.state === 'running') {
      watchResumedRun(run, opened);
      continue;
    }
    // Still waiting for a yes from a panel that no longer exists. Not attached
    // to — the stream would sit there forever — and not reported as finished
    // either, because it never started.
    if (job.state === 'awaiting_approval') {
      run.status = 'Never ran — it was still waiting for approval when the panel closed';
      run.tone = 'bad';
      redrawRun(run);
      continue;
    }
    finishRunFrom(run, job);
  }
}

/**
 * A finished run's status line and tone, from its `tool_finished` event or the
 * run a turn snapshot kept — the same words the scribe writes.
 *
 * A background job is handed back while it runs on (D312): a server that is up
 * is neither "Exit none" nor a failure.
 */
function runEnding(run) {
  // A house tool says what it did: "Added agent #a2 · Notes" (D313).
  if (typeof run.note === 'string' && run.note) return { status: run.note, tone: run.exitCode === 0 ? 'ok' : 'bad' };
  if (run.background) {
    return { status: `Running in the background${run.pid ? ` · pid ${run.pid}` : ''}`, tone: 'ok' };
  }
  return {
    status: `Exit ${run.exitCode ?? 'none'}${outputNote(run)}`,
    tone: run.exitCode === 0 ? 'ok' : 'bad',
  };
}

/** "3.4 MB", "512 KB", "1.2 GB". */
function byteWords(bytes) {
  if (!Number.isFinite(bytes)) return null;
  for (const [unit, size] of [['GB', 1024 ** 3], ['MB', 1024 ** 2], ['KB', 1024]]) {
    if (bytes >= size) return `${Math.round((bytes / size) * 10) / 10} ${unit}`;
  }
  return `${bytes} bytes`;
}

/**
 * After the exit code: how much a command printed and where all of it is, once
 * it passed the 256 KB the card holds (D389). A record from before keeps its
 * old words.
 */
function outputNote(run) {
  if (run.log?.path) {
    const size = byteWords(run.log.bytes);
    return ` · ${size ? `${size} of output` : 'over 256 KB of output'} · all of it in ${run.log.path}`;
  }
  return run.truncated ? ' · output truncated' : '';
}

/** Everything the card and the record need, once a job has an ending. */
function finishRunFrom(run, job, { output = null } = {}) {
  if (job.log?.path) run.log = job.log;
  run.status = `Exit ${job.exitCode ?? 'none'}${outputNote({ ...job, log: run.log ?? job.log })}`;
  run.tone = job.exitCode === 0 ? 'ok' : 'bad';
  if (typeof output === 'string' && output) run.output = output;
  else if (typeof job.output === 'string' && job.output) run.output = job.output;
  Object.assign(run, condenseRun(run));
  redrawRun(run);
}

/*
 * None of the catching-up above saves (D234).
 *
 * These are the panel putting its own screen right about runs it lost sight
 * of — a job that was still waiting for approval when the window closed, one
 * the agent has since forgotten. What actually happened to them is the
 * agent's to record, and it did, at the time. A save from here would put this
 * panel's guess over the agent's record.
 */

/** The job is not there any more, which the card has to say rather than imply. */
function markRunLost(run) {
  run.status = 'Ended while the panel was away — the agent no longer has this job';
  run.tone = 'bad';
  redrawRun(run);
}

/** Swap the card drawn for a run with one drawn from the run as it now is. */
function redrawRun(run) {
  if (!run.id) return null;
  const card = log.querySelector(`.tool[data-run="${run.id}"]`);
  const fresh = replayToolCard(run);
  if (card) card.replaceWith(fresh);
  // A finished card is drawn folded, except on a command line of your own that
  // is still the latest row, which stays open as it ends (D329).
  if (card && fresh.closest?.('.rerun-line')?.dataset.latest === '1') fresh.open = true;
  // The box's one line counts what its cards say, and it was counted when the
  // old card was drawn: a run that ended still read "running" there (D318).
  if (card) refreshGroupSummary(fresh.closest('.tool-group'));
  return card ? fresh : null;
}

/**
 * Follow a job that is still going, into the card that was drawn for it.
 *
 * The agent replays the job's buffer before forwarding anything new, so the
 * output that arrived while the panel was gone lands here too — the card fills
 * with the whole run, not the remainder of it.
 */
/** Jobs a left-behind command card is already following (D309). */
const watchingRuns = new Set();

function watchResumedRun(run, opened) {
  // Once per job: Refresh asks for every left-behind command again (D309),
  // and a second watcher on the same job would draw its output twice.
  if (watchingRuns.has(run.jobId)) return;
  watchingRuns.add(run.jobId);
  const port = chrome.runtime.connect({ name: PORT_JOB });
  const stop = () => {
    watchingRuns.delete(run.jobId);
    port.disconnect();
  };
  port.onDisconnect.addListener(() => watchingRuns.delete(run.jobId));
  let output = '';
  let card = redrawRun(run);
  const pane = () => card?.querySelector('.tool-out') ?? null;

  port.onMessage.addListener((event) => {
    if (session?.id !== opened) { stop(); return; }
    switch (event.type) {
      case 'stdout':
      case 'stderr': {
        output += event.text ?? '';
        run.output = output;
        // Redrawn rather than appended to, because the card may not have had an
        // output pane when it was drawn: a run cut before it printed anything
        // has nowhere to put the first line that arrives now.
        if (!pane()) card = redrawRun(run) ?? card;
        else if (output.includes(ESC)) renderAnsi(pane(), output);
        else pane().textContent = output;
        break;
      }
      case 'exit':
        finishRunFrom(run, {
          exitCode: event.exitCode,
          truncated: event.truncated,
          ...(event.log ? { log: event.log } : {}),
        }, { output });
        stop();
        break;
      case 'denied':
        run.status = 'Denied.';
        run.tone = 'bad';
        redrawRun(run);
        stop();
        break;
      case 'error':
        markRunLost(run);
        stop();
        break;
      default:
        break;
    }
  });
  port.postMessage({ type: 'start', jobId: run.jobId });
}

/**
 * Leave the turn on screen running, and stop drawing it.
 *
 * `port.disconnect()` here means only that this reader is going: the turn is
 * the agent's, and it carries on. That is the whole difference between this
 * and Stop, which asks the turn to end by name — and it is why the two had
 * to be told apart before the picker could be unlocked at all.
 *
 * The conversation keeps its mark in `liveTurns`, so the picker still says it
 * is working and coming back knows what to attach to.
 *
 * Every way of putting another conversation on screen goes through here:
 * opening one, and New (D320).
 */
function leaveLiveTurn() {
  if (!port) return;
  port.disconnect();
  port = null;
  liveTurnId = null;
  setBusy(false);
}

/*
 * Which open is the latest, so an older one finishing late does not take the
 * cover off a newer one still reading.
 */
let opening = 0;

/**
 * Open a conversation, with the transcript covered while it is read.
 *
 * Only for a switch: a sync re-reads the conversation already on screen, and
 * covering it would blink the transcript every time another device writes.
 * The cover waits a moment before showing, so a conversation that arrives at
 * once never flashes it.
 */
async function openSession(id, { inPlace = false } = {}) {
  if (!id) return;
  if (inPlace) return openSessionNow(id, { inPlace });
  const mine = ++opening;
  const cover = el('chatLoading');
  const show = setTimeout(() => { if (cover && mine === opening) cover.hidden = false; }, 120);
  try {
    return await openSessionNow(id, { inPlace });
  } finally {
    clearTimeout(show);
    if (cover && mine === opening) cover.hidden = true;
  }
}

async function openSessionNow(id, { inPlace = false } = {}) {
  /*
   * Say what this panel now has open, so the agent knows which changes are
   * this device's business.
   *
   * One conversation at a time, replacing whatever was watched before — which
   * is what lets the phone follow this conversation while the PC is on
   * another. Sent before the read rather than after, so a change made between
   * the two arrives rather than falling into the gap. No-ops on SSE.
   */
  send(MSG.SESSION_WATCH, { id });
  const res = await send(MSG.SESSION_GET, { id });
  if (!res.ok) {
    showError(el('notice'), `Could not open that conversation: ${explainReply(res)}`, { toggleHidden: true });
    return;
  }

  leaveLiveTurn();

  session = res.data;
  // What this panel has now seen; a sync reloads only when the agent is past it.
  noteStamp(session.id, session.at);
  /*
   * Whether this conversation is locked, asked on arrival (D256).
   *
   * The lock is heard as a frame in the conversation's room, and a panel that
   * was elsewhere when it lifted never heard it lift — so the conversation it
   * comes back to would stay locked. The same cheap question the poll asks.
   */
  const opened = session.id;
  send(MSG.SESSION_SYNC, { id: opened }).then((r) => {
    if (r?.ok) noteCompacting(opened, r.data?.compacting === true);
  }).catch(() => {});
  // The model comes with the conversation. This is the whole of "switch session,
  // switch model": everything downstream reads these two, and the picker is
  // redrawn from them below ([D188](../../SUMMARIZE.md#d188)).
  selectedProvider = session.provider ?? null;
  selectedModel = session.model ?? null;
  appliedEffort = session.effort ?? null;
  await setSettings({ sessionId: session.id });
  // The board follows the conversation (D441); the side panel says what its board sends.
  tellBoard({ type: 'aida-session', id: session.id, title: session.title ?? '' });
  loadBoardInfo();
  // Its queue (D459): what it queued for its agents, and what waits for it.
  // Closed on a switch (D473): the list open was the other conversation's.
  queueOpen = false;
  queueShowHandled = false;
  loadQueueCard();
  /*
   * The name box, unconditionally.
   *
   * `renderSessionPicker` refuses to overwrite it while it has focus, so that a
   * poll cannot move the caret mid-word — and switching conversations now
   * *leaves* focus there ([D117](../../SUMMARIZE.md#d117)), so the second
   * switch in a row hit that guard and kept the first conversation's name in
   * the box. The guard is about protecting a rename in progress on **this**
   * conversation; a different one has just been opened, so there is nothing to
   * protect.
   */
  const nameBox = el('sessionName');
  if (nameBox) nameBox.value = session.title ?? '';

  /*
   * A fresh array, not the same one emptied.
   *
   * A turn captures the array it is writing into, so that it goes on writing
   * into *its* conversation after you have opened another. Clearing in place
   * defeats that completely — the reference a running turn holds and the one
   * the new conversation fills are the same object, so the turn's assistant
   * message would be appended to whatever is now on screen and PATCHed into
   * that session's file. There is no undo for that, and nothing would report
   * it.
   */
  /*
   * What is on screen, kept so the draw below can tell what actually changed.
   *
   * Only for a sync — the same conversation, read again because another
   * device wrote to it. Switching conversations has nothing to compare
   * against and wants the rebuild.
   */
  const shown = inPlace ? messages : null;
  const shownGroups = inPlace ? compactions : null;
  messages = [];
  compactions = [];
  for (const group of session.compactions ?? []) compactions.push(group);
  // `model` comes back with the message. Rebuilding each one field by field is
  // what dropped it: the transcript reopened with every reply unattributed
  // while the store had known all along which model wrote it.
  for (const m of inTimeOrder(session.messages ?? [])) {
    messages.push({
      // A conversation written before ids existed gets them here, and the next
      // save persists them. Minted rather than derived from the position: an
      // index is not an identity, and a compact group naming one would point at
      // a different line the moment the archive is trimmed.
      id: m.id || newId('m'),
      role: m.role,
      content: m.content,
      ...(m.model ? { model: m.model } : {}),
      // Named here for the reason the comment below gives about `rounds`: a
      // field the store keeps and this list forgets is written to disk,
      // returned by the route, and dropped on the way back in.
      ...(Number.isFinite(m.took) ? { took: m.took } : {}),
      // Beside `took`, because it is what `took` means: twelve seconds of a
      // reply that finished and twelve seconds of one you cut are the same
      // number about different things.
      ...(m.ending ? { ending: m.ending } : {}),
      // Beside the model, and named here for exactly the reason the comment
      // below gives about `rounds`: a field the store keeps and this list
      // forgets is written to disk, returned by the route, and dropped on the
      // way back in — correct at every step and gone by the time you read it.
      ...(m.provider ? { provider: m.provider } : {}),
      ...(m.effort ? { effort: m.effort } : {}),
      // Named here for the reason the comments around it give (D385).
      ...(m.fallback?.from ? { fallback: m.fallback } : {}),
      // Named here for the same reason (D456).
      ...(Number.isInteger(m.madeUp) && m.madeUp > 0 ? { madeUp: m.madeUp } : {}),
      ...(Number.isFinite(m.at) ? { at: m.at } : {}),
      // Every field the store keeps has to be named here, and this list is the
      // reason the comment above it exists — `rounds` was written to disk,
      // returned by the route, and dropped on the way in, so a reopened turn
      // said nothing about the work it took. Found live; the source-string
      // tests could not see it, because each half was correct on its own.
      ...(Number.isInteger(m.rounds) ? { rounds: m.rounds } : {}),
      ...(m.thinking ? { thinking: m.thinking } : {}),
      ...(m.replyThinking ? { replyThinking: m.replyThinking } : {}),
      // The cumulative figure is summed straight off these, so a reopened
      // conversation that dropped them here would report having spent nothing
      // and then start counting again from the next reply.
      ...(m.spend && typeof m.spend === 'object' ? { spend: m.spend } : {}),
      ...(Array.isArray(m.tools) && m.tools.length ? { tools: m.tools } : {}),
      // "Asked by another conversation" (chat/delegate.js), which the question
      // is drawn with. Named here for the reason above: the store kept it and
      // this list dropped it, so the label never appeared.
      ...(m.from?.sessionId ? { from: m.from } : {}),
      // A queued agent task's answer (D459), which the line is drawn with.
      // Named here for the reason above.
      ...(m.answer?.sessionId ? { answer: m.answer } : {}),
      // What AIDA told the model in front of this line (D462): sent with it on
      // every turn after, so a line that dropped it here would change the
      // conversation's cached prefix. Named here for the reason above.
      ...(m.role === 'user' && typeof m.update === 'string' && m.update ? { update: m.update } : {}),
      // A reply's rounds as sent (D463), sent back as they are: dropped here,
      // the next turn would miss the cache from this reply on.
      ...(m.role === 'assistant' && Array.isArray(m.sent) && m.sent.length ? { sent: m.sent } : {}),
      // What reached the reply at a round (D478), which it is drawn with and a
      // compaction reads. Named here for the reason above.
      ...(m.role === 'assistant' && Array.isArray(m.arrived) && m.arrived.length ? { arrived: m.arrived } : {}),
      // A command run again from its card (D318). Named here for the reason
      // above: dropped, the line would read as an empty question and be sent
      // to a model as nothing.
      ...(m.rerun?.of ? { rerun: m.rerun } : {}),
      // The task that sent this line: a prompt's question, or the command it
      // ran (D321). Kept for the same reason: dropped, a save would turn a
      // scheduled command's line into an empty question.
      ...(typeof m.scheduled === 'string' && m.scheduled ? { scheduled: m.scheduled } : {}),
      // A scheduled ping's or command's line (D394). Kept for the same reason:
      // dropped, a save would put it back in what the model is sent.
      ...(m.aside === 'ping' || m.aside === 'command' ? { aside: m.aside } : {}),
      // Sent by Continue after a failed turn (D364), drawn as Continue's;
      // and by itself after a dropped connection (D526).
      ...(m.continued === true ? { continued: true } : {}),
      ...(m.autoContinued === true ? { autoContinued: true } : {}),
    });
  }
  // Short-term memory travels with the conversation: a session compacted last
  // week reopens still knowing what the summary said.
  conversationSummary = session.shortMemory ?? '';
  // As does the instruction. `null` means this session never had one of its
  // own, so it starts from whatever was last written — the setting is the
  // starting point for a new conversation, not a global override of old ones.
  if (typeof session.instruction === 'string') instructions = session.instruction;
  renderInstructions();
  redrawTranscript(shown, shownGroups);
  renderSessionPicker();
  // The same conversation rebuilt in place keeps what its last turn measured
  // (D425): a ping written beside it, or a sync, used to put the dash back.
  // Not if its model changed meanwhile, which the figure was not measured against.
  const measured = inPlace && contextMeasured?.id === id
    && contextMeasured.provider === session.provider && contextMeasured.model === session.model ? contextMeasured : null;
  renderContextUsage(null);
  // The model bar too — it is drawn from this conversation's binding, so
  // without this it would keep naming the model of the one just left.
  renderChatModels(providerCache);
  if (measured) renderContextUsage(measured.usage, { provider: measured.provider, model: measured.model });
  syncChatBar();
  // Both lists are drawn from the session's own choices, and both can be on
  // screen before it has loaded — opening Chat fetches the session and the
  // catalogue at once. Redraw them here or they keep showing the previous
  // conversation's ticks, and the next click would save *those* to this one.
  if (skillCatalog) {
    renderSkills();
    renderTools();
  }
  // A message held for it when you left while it was compacted (D490).
  restoreHeldMessage(id);
  // Last, and not awaited: a command that outlived its turn is caught up with
  // after the conversation is on screen, never in front of it.
  resumeLiveRuns();
  if (chatSection === 'memory') renderMemory();
  if (chatSection === 'agents') renderAgents();
  if (chatSection === 'scheduler') loadScheduler();
  if (overviewOpen()) refreshSentBody();

  /*
   * And pick the turn back up, if this conversation left one running.
   *
   * Last, so it draws onto a transcript that is already on screen — its first
   * frame is a snapshot that rebuilds the bubble and the cards, and doing that
   * before the history is laid out would put the reply above the question.
   *
   * `resumeLiveRuns` above catches up commands from *finished* turns. A live
   * turn's runs come through this instead, and the two must not both drive one
   * card — hence the check there against `liveTurns`.
   *
   * **Asked of the agent first, never read from the map alone.** The map is
   * panel memory, and panel memory is wrong in exactly the case that matters:
   * a turn whose socket was cut has already had its mark deleted by `finish`,
   * so coming back to that conversation found nothing to attach to and drew
   * the stored line — an assistant message with no words yet, which renders as
   * *"This turn ended before the reply was written."* The turn was running on
   * the agent the whole time. The agent is the only thing that knows.
   */
  await reattachLiveTurn();
}

/**
 * Ask the agent what is still running, then pick this conversation's turn up.
 *
 * One `GET /chat/turns` — the same call the Chat tab makes when it opens. It is
 * cheap, it is the source of truth, and every path that arrives at a
 * conversation with work possibly still in it goes through here.
 */
async function reattachLiveTurn() {
  await refreshLiveTurns();
  attachLiveTurn();
}

/**
 * Draw the turn this conversation left running, if it left one.
 *
 * Its own function because there are two ways to arrive at a conversation with
 * work still in it, and only one of them goes through `openSession`: switching
 * to it, and finding it already open when the panel loads. This lived at the
 * end of `openSession` alone, and so did nothing at all in the case it was
 * written for — reopen the panel and `loadSessions` sees the stored session is
 * already current, skips `openSession`, and the running turn was never picked
 * up. Found live; the picker drew its dot the whole time, which is what made it
 * look like it had worked.
 *
 * Guarded on `port`, so arriving twice does not attach twice.
 */
function attachLiveTurn() {
  if (port || !session?.id) return;
  const running = liveTurns.get(session.id);
  if (running) runTurn({ followId: running.id });
}

/**
 * Draw a stored conversation back into the log.
 *
 * Deliberately plain: a restored transcript shows the text that was said and
 * not the tool cards, approvals or streaming states that produced it. Those
 * were live objects tied to jobs that have long since exited, and a card
 * offering Approve for a job that ended yesterday would be a lie.
 */
/**
 * A tool call as it was, redrawn from the record rather than from a live job.
 *
 * Deliberately not `approvalCard`: that one is a *question*, with Run and Deny
 * on it and a jobId behind them. This is a receipt. The command already ran,
 * possibly weeks ago, and offering to approve it again would be a control that
 * cannot do anything — which this panel has shipped once already
 * ([D130](../../SUMMARIZE.md#d130)).
 */
/**
 * What a run was collapsed into, or null while it is still carried whole.
 *
 * Read from the compaction record rather than from a flag on the run, so there
 * is one answer to "is this covered" and `withEvidence` and the card are giving
 * the same one. A run group's summary *is* the description — a group covering
 * one thing is a summary of one thing.
 */
function collapsedAs(run) {
  return groupCovering(run)?.summary ?? null;
}

/**
 * The description, with the run it stands for one click behind it.
 *
 * Folded, not deleted. The archive still holds the command and the output; what
 * changed is only what the *model* is given, and a card that vanished would
 * make that look like data loss. The same shape a compacted stretch of
 * conversation takes, which is behind "Show earlier" rather than gone.
 */
function collapsedToolCard(runs, said) {
  const list = [].concat(runs);
  const details = document.createElement('details');
  details.className = 'tool tool-collapsed';
  // How many commands it stands for, for the line on the box it sits in.
  details.dataset.count = String(list.length);
  const head = document.createElement('summary');
  // What it stands for, when it stands for more than one thing. Eight hundred
  // commands behind one line is the case this exists for, and a fold that did
  // not say how much was behind it would read as a single collapsed command.
  // A middot joins two things on one line; it does not introduce a list. A
  // batch comes back as one note per fact, and `2 commands · - Node.js …` reads
  // as a sentence that lost its way — so the count takes its own line whenever
  // what follows already has lines of its own.
  const many = list.length > 1 ? `${list.length} commands` : '';
  head.textContent = many ? `${many}${said.includes('\n') ? '\n' : ' · '}${said}` : said;
  details.append(head);
  // Built without their own collapse controls, and without consulting the
  // record again — this *is* the collapsed rendering, and asking a second time
  // would recurse.
  for (const run of list) details.append(replayToolCard(run, { collapsible: false }));
  return details;
}

/** The record that describes this run, if one does. */
function groupCovering(run) {
  if (!run?.compactId) return null;
  return compactions.find((g) => g.id === run.compactId) ?? null;
}

/**
 * How many tool cards one turn draws before it offers the rest as a button.
 *
 * A turn is a message, and the message window only limits how many *messages*
 * are drawn — one turn of eight hundred rounds is one message, and drawing it
 * built eight hundred cards before the panel answered. The recent end is the
 * part being read, the same rule the transcript itself follows.
 */
const RUNS_DRAWN = 12;

/**
 * Trade one run's output for a line about what it established.
 *
 * A model call for one command, which is the small end of the same mechanism
 * compaction is: it writes a record into `compactions` covering the run's id,
 * and from then on `forWire` sends the description in place of the evidence.
 */
async function collapseRuns(runs, button, { onDone = null } = {}) {
  const provider = selectedProvider ?? defaultProvider;
  // Already collapsed is already done. Without this a second press — a
  // double click, or a control redrawn while the first call was still in
  // flight — writes a second record and moves the runs onto it, leaving the
  // first pointed at by nothing and paid for twice.
  const wanted = runs.filter((run) => run?.id && !run.compactId);
  if (!provider || wanted.length === 0) return;
  const was = button.textContent;
  button.disabled = true;
  button.textContent = wanted.length > 1 ? `Collapsing ${wanted.length}…` : 'Collapsing…';
  const res = await send(MSG.CHAT_DESCRIBE_RUN, {
    model: selectedModel ?? undefined,
    provider,
    // Condensed on the way out. The record holds everything the job printed —
    // megabytes, on a build — and the summariser reads hundreds of runs in
    // one request.
    runs: wanted.map((run) => ({
      command: run.command,
      purpose: run.purpose,
      status: run.status,
      output: condense(run.output ?? '', DESCRIBED_OUTPUT_CHARS).text,
    })),
  });
  button.disabled = false;
  button.textContent = was;
  if (!res.ok) {
    notice(`Could not collapse: ${explainReply(res)}`);
    return;
  }
  const record = {
    id: newId('k'),
    // What makes this a record of one command rather than of the conversation.
    // Without it `liveView().summary` would take a note about `node --version`
    // as what this session remembers.
    kind: 'run',
    at: Date.now(),
    // What this record stands for, said by the record itself. The runs name it
    // back through their `compactId`, and that pointer is what everything
    // *reads* — this is the audit half, so a record is legible on its own and
    // a session file can be checked in both directions.
    covers: wanted.map((run) => run.id),
    // A run group is not part of the summary chain: it supersedes nothing and
    // nothing supersedes it. Null rather than absent, for the reason the
    // transcript groups give — a chain that cannot say where it begins cannot
    // be walked.
    previous: null,
    summary: res.data.description,
    provider,
    ...(res.data.model ? { model: res.data.model } : {}),
  };
  compactions.push(record);
  /*
   * And the runs point at it, in the message that holds them.
   *
   * The link is written **on the run** rather than as a `covers` array on the
   * record, so it travels with the thing it describes: a branch that carries a
   * turn carries its runs' pointers with it, and no trim can leave a record
   * naming runs that are not there. It is also the only direction anything
   * reads — every caller arrives holding a message and asks about its runs,
   * never the reverse — so the reverse array was a second encoding of one link
   * with nothing to keep it in step.
   *
   * Mutated in place: these are the objects `messages[i].tools` holds, and for
   * a live turn the ones `toolRuns` holds, which `condenseRun` copies through
   * on the next save.
   */
  for (const run of wanted) run.compactId = record.id;
  // In place rather than by redrawing the log: a transcript that jumps to the
  // bottom because you collapsed something halfway up has moved the thing you
  // were reading.
  onDone?.(res.data.description);
  saveTranscript();
  if (overviewOpen()) refreshSentBody();
}

/** The control that offers the trade, on a run that has finished making one. */
function collapseControl(run, card) {
  const row = document.createElement('div');
  row.className = 'tool-actions tool-summarize';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'linky';
  /*
   * "Summarise", not "Collapse".
   *
   * A card folds now, and folding is what a reader means by collapse — the
   * output goes behind one line and comes straight back. This does something
   * else entirely and cannot be undone: it asks a model what the run
   * established and puts that sentence in place of the output, which stops
   * being part of the conversation. Two controls named the same thing, one
   * reversible and one not, is a mistake waiting for somebody in a hurry.
   */
  button.textContent = 'Summarise';
  button.setAttribute('aria-label', 'Replace this output with one line saying what it established — the output is not kept');
  button.addEventListener('click', () => collapseRuns([run], button, {
    onDone: (said) => card.replaceWith(collapsedToolCard(run, said)),
  }));
  row.append(button);
  return row;
}

/**
 * A finished command's controls: Summarise, and Rerun (D318).
 *
 * Summarise needs a run the record can name; Rerun needs a shell command that
 * ran. Either may be missing, and a card with neither gets no row.
 */
function runActions(run, card, { collapsible = true } = {}) {
  const summarise = Boolean(collapsible && run.id && run.status);
  const again = rerunnable(run);
  if (!summarise && !again) return null;
  let row;
  if (summarise) row = collapseControl(run, card);
  else {
    row = document.createElement('div');
    row.className = 'tool-actions tool-summarize';
  }
  if (again) row.append(rerunButton(run));
  return row;
}

/**
 * A run Rerun is offered on: a shell command that ran — the agent's own rule
 * (chat/rerun.js). Not a subagent call or a house tool, which have no command
 * to run, not one refused or never started, and not one whose command was cut
 * on its way to disk, which is no longer the command.
 */
function rerunnable(run) {
  if (!run || typeof run.command !== 'string' || !run.command.trim()) return false;
  if (run.agent || typeof run.jobId !== 'string' || /^[ah]-/.test(run.jobId)) return false;
  if (typeof run.status !== 'string' || !run.status || /^(Denied\.|Not run|Never ran)/.test(run.status)) return false;
  return !/… [\d,.\s]+ characters not kept …/.test(run.command);
}

function rerunButton(run) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'linky tool-rerun';
  button.textContent = 'Rerun';
  button.setAttribute('aria-label', "Run this command again as it was, in this conversation's folder");
  button.addEventListener('click', () => rerunRun(run, button));
  return button;
}

/**
 * Ask the agent to run it again. The click is the approval; no model is asked.
 * The agent writes the run down as your line and tells every device, so this
 * only draws it a moment sooner and follows its output.
 */
async function rerunRun(run, button) {
  const id = session?.id;
  if (!id || button.disabled) return;
  button.disabled = true;
  const res = await send(MSG.SESSION_RERUN, { id, jobId: run.jobId });
  button.disabled = false;
  if (!res.ok) {
    button.title = res.detail ?? explainReply(res);
    flash(button, res.error === 'busy' ? 'Busy — after this turn' : 'Not rerun');
    return;
  }
  if (session?.id !== id) return;
  showRerun(res.data?.message, id);
}

/** Draw a rerun line the agent has just written, unless a sync drew it first. */
function showRerun(line, opened) {
  if (!line?.id || line.role !== 'user' || !line.rerun) return;
  if (messages.some((m) => m.id === line.id)) return;
  messages.push(line);
  drawTurns([line], messages.length - 1);
  const run = line.tools?.[0];
  if (run?.id && run.jobId && !run.status) watchResumedRun(run, opened);
  follow();
}

/**
 * What a line of yours with a command and no words says, or null for a line
 * that is a question: a Rerun (D318), or a command a task you scheduled ran
 * (D321). A scheduled *prompt* has words, and is a question like any other.
 */
function userCommandLine(m) {
  if (m?.role !== 'user' || m.content) return null;
  if (m.rerun) return 'Ran a command again';
  if (m.scheduled && Array.isArray(m.tools) && m.tools.length) return 'Scheduled task ran a command';
  return null;
}

/**
 * A command you started — a Rerun, or one a task you scheduled ran — is shown
 * whole while it is the latest row of the conversation: its box and its card
 * open, finished or not (D329). A model's commands fold once they finish,
 * because the reply under them is the news; a command line has no reply under
 * it, so while it is last the command *is* the news. Once anything is said
 * after it, it folds like any other box.
 */
function expandCommandLine(wrap) {
  const group = wrap.querySelector(':scope > .tool-group');
  if (group) group.open = true;
  for (const card of wrap.querySelectorAll('.tool-group-body > .tool')) card.open = true;
}

/**
 * Open the command line that is now the latest row, and fold one that has
 * stopped being it. Each only on the change, so a box you fold or open by hand
 * stays as you left it while the transcript around it redraws.
 */
function syncCommandLines() {
  const rows = log.querySelectorAll(':scope > .turn.user, :scope > .turn.assistant');
  const last = rows[rows.length - 1] ?? null;
  for (const wrap of log.querySelectorAll(':scope > .turn.rerun-line')) {
    const latest = wrap === last;
    if (latest && wrap.dataset.latest !== '1') {
      wrap.dataset.latest = '1';
      expandCommandLine(wrap);
    } else if (!latest && wrap.dataset.latest === '1') {
      wrap.dataset.latest = '0';
      const group = wrap.querySelector(':scope > .tool-group');
      if (group) group.open = false;
    }
  }
}

// Every way a row arrives — a reopened conversation, a sync, a rerun, the
// question you just sent — ends as a child of the log, so that is what is watched.
if (log) new MutationObserver(syncCommandLines).observe(log, { childList: true });

/** A command line is yours, but it says what you did rather than what you asked. */
function markRerunLine(t, label = 'Ran a command again') {
  t.wrap.classList.add('rerun-line');
  setBubble(t.bubble, label, { plain: true });
  // Nothing to quote, copy or branch from: the line is the card below it.
  t.wrap.querySelector('.turn-actions')?.remove();
}

/** How many lines are the chat: all but a scheduled ping's or command's (D394). */
function chatCount(list) {
  return (list ?? []).filter((m) => !m?.aside).length;
}

/** The question a ping's reply at `i` answers: the aside line before it, or null. */
function asideQuestion(list, i) {
  const before = list?.[i - 1];
  return before?.role === 'user' && before.aside === 'ping' ? before.content : null;
}

/** A fence longer than any run of backticks in `text`. */
function fenceFor(text) {
  const longest = Math.max(0, ...(String(text).match(/`+/g) ?? []).map((r) => r.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

/**
 * What Reply puts in the draft for a line written aside (D394): a ping's
 * reply quoted under its question, or a command with how it ended and what it
 * printed. Null for the ping's question, which has nothing to reply to.
 */
function asideReplyText(m, question = null) {
  if (m?.aside === 'ping' && m.role === 'assistant') {
    const asked = String(question ?? 'ping').trim().split('\n')[0].slice(0, 200) || 'ping';
    const quoted = String(m.content ?? '').split('\n').map((l) => `> ${l}`).join('\n');
    return `Scheduled ping "${asked}" replied:\n${quoted}`;
  }
  if (m?.aside === 'command') {
    const run = (m.tools ?? [])[0];
    if (!run) return null;
    const ended = run.status ? ` (${run.status})` : ' (still running)';
    const output = String(run.output ?? '').replace(/\s+$/, '');
    const fence = fenceFor(output);
    return `Scheduled command \`${run.command ?? ''}\`${ended} printed:\n${fence}\n${output}\n${fence}`;
  }
  return null;
}

/**
 * A line a scheduled ping or command wrote (D394): drawn muted, said to be
 * kept from the model, and — for a result — a Reply that puts it at the top
 * of the draft. `read` gives the line as it is when Reply is pressed, so a
 * command still running replies with what it has printed by then.
 */
function markAside(t, read) {
  t.wrap.classList.add('is-aside');
  if (t.wrap.querySelector(':scope > .aside-note')) return;
  const note = document.createElement('div');
  note.className = 'aside-note';
  const words = document.createElement('span');
  words.textContent = 'Not sent to the model';
  note.append(words);
  const { m } = read() ?? {};
  if (m?.aside === 'command' || (m?.aside === 'ping' && m.role === 'assistant')) {
    const reply = document.createElement('button');
    reply.type = 'button';
    reply.className = 'linky aside-reply';
    reply.textContent = 'Reply';
    describeControl(reply, 'Put this result at the top of your message, so the model reads it when you send', 'up');
    reply.addEventListener('click', () => {
      const now = read() ?? {};
      const text = asideReplyText(now.m, now.question);
      if (!text) return;
      const rest = input.value.replace(/^\s+/, '');
      input.value = rest ? `${text}\n\n${rest}` : text;
      input.dispatchEvent(new Event('input'));
      input.focus();
    });
    note.append(reply);
  }
  t.wrap.append(note);
}

function replayToolCard(run, { collapsible = true } = {}) {
  const said = collapsible ? collapsedAs(run) : null;
  if (said) return collapsedToolCard(run, said);
  if (run.agent) return agentCard(run);

  const card = document.createElement('details');
  card.className = 'tool';
  // Folded if it has finished, open if it is still going. A reopened
  // conversation is almost all the first kind, which is the whole point: six
  // commands in a turn used to put six screenfuls of log between you and the
  // reply they were for.
  card.open = !run.status;
  // How a re-attached job finds the card that draws it, and how a reader with
  // the session file open matches what is on screen to what is on disk.
  if (run.id) card.dataset.run = run.id;

  const head = document.createElement('div');
  head.className = 'tool-head';
  head.textContent = 'Ran command';

  const pre = document.createElement('pre');
  pre.className = 'tool-cmd';
  pre.textContent = run.command ?? '';
  card.append(head, pre);

  if (run.purpose) {
    const why = document.createElement('div');
    why.className = 'tool-why';
    why.textContent = run.purpose;
    card.append(why);
  }

  if (run.output) {
    const out = document.createElement('pre');
    out.className = 'tool-out';
    // Same renderer the live pane uses. Colour is in the stored bytes because
    // it was in the pipe, and stripping it on the way to disk would make a
    // reopened transcript disagree with the one that was on screen.
    if (run.output.includes(ESC)) renderAnsi(out, run.output);
    else out.textContent = run.output;
    card.append(out);
  }
  // Said, never implied: a pane holding the last four thousand characters
  // looks like a command that produced exactly that much.
  if (run.clipped > 0) {
    const cut = document.createElement('div');
    cut.className = 'tool-why';
    cut.textContent = `${run.clipped.toLocaleString()} characters from the middle were not kept.`;
    card.append(cut);
  }
  if (run.status) setToolStatus(card, run.status, run.tone || '');
  refreshToolSummary(card, { command: run.command });
  // Only a run that has finished, and only one the record can name: there is
  // nothing to describe about a command still going, and a description of a
  // run with no id would cover nothing.
  const actions = runActions(run, card, { collapsible });
  if (actions) card.append(actions);
  return card;
}

/**
 * A summary standing where the lines it replaced used to be.
 *
 * Drawn in the log rather than only under Memory, because the summary *is* the
 * conversation now as far as the model is concerned, and a transcript that
 * jumps from March to June with a one-line note is a record of a gap. Folded on
 * a reread — it is history, the same rule the reasoning blocks follow — and
 * opened by the compaction that just made it.
 */
function compactedBlock(group) {
  const details = document.createElement('details');
  details.className = 'compacted';
  // How `compactChat` finds the one it just wrote, and how a reader with the
  // session file open can match what is on screen to what is on disk.
  details.dataset.compaction = group.id;

  const head = document.createElement('summary');
  const many = `${group.covers.length} message${group.covers.length === 1 ? '' : 's'}`;
  head.textContent = `Compacted ${many} into a summary`;

  const body = document.createElement('div');
  body.className = 'compacted-body';
  body.textContent = group.summary;

  // Who wrote it and when. A summary that lost half a conversation is first of
  // all a question about which model produced it, and by the time anyone asks
  // the picker has moved on.
  const by = document.createElement('div');
  by.className = 'compacted-by';
  // Both, joined the way a turn's own line joins them, rather than the model
  // *or* the provider: the record has held both since it was first written,
  // and showing one of them made a summary the one thing in the transcript
  // that said less than it knew.
  const wrote = [group.provider ? providerShown(group.provider) : null, group.model].filter(Boolean).join('/');
  by.textContent = [wrote, compactedParts(group), stamp(group.at)].filter(Boolean).join(' · ');

  details.append(head, body);
  if (by.textContent) details.append(by);
  return details;
}

/**
 * How many parts a compaction was written in (D434, D472): "2 of 3 parts",
 * stopped partway, saying how many live messages it holds part of; "in 3
 * parts" when it finished; nothing for one request.
 */
function compactedParts(group) {
  const parts = Number.isInteger(group?.parts) ? group.parts : null;
  const of = Number.isInteger(group?.of) ? group.of : null;
  const partly = Array.isArray(group?.partly) ? group.partly.length : 0;
  const also = partly ? `, part of ${partly} more message${partly === 1 ? '' : 's'}` : '';
  if (parts && of) return `${parts} of ${of} parts${also}`;
  if (parts > 1) return `in ${parts} parts${also}`;
  return partly ? also.slice(2) : '';
}

/**
 * Where each compaction sits in the archive: the index its summary stands above.
 *
 * Computed from the ids rather than from a stored position, because positions
 * move — the archive is trimmed from the front at 2,000 messages, and a branch
 * copies a slice of it. A group whose lines have all been trimmed away lands at
 * the top of what is left, which is exactly where its summary belongs.
 */
function compactionBoundaries() {
  const at = new Map();
  if (compactions.length === 0) return at;
  const indexOf = new Map(messages.map((m, i) => [m.id, i]));
  // Transcript groups only. A run group stands above no position in the
  // archive — the turn that ran the command is still there in full, with the
  // card collapsed inside it — and drawing a summary block for one would put a
  // second, wrong rendering of it in the log.
  for (const group of compactions.filter((g) => (g.kind ?? 'transcript') === 'transcript')) {
    let last = -1;
    for (const id of group.covers) {
      const i = indexOf.get(id);
      if (i !== undefined && i > last) last = i;
    }
    const index = last + 1;
    if (!at.has(index)) at.set(index, []);
    at.get(index).push(group);
  }
  return at;
}

/**
 * Draw a run of messages, with everything that was stored about each one.
 *
 * **The evidence goes inside the turn**, before the bubble: reasoning first,
 * then the commands, then the answer. Live, a tool card is appended to the log
 * as a sibling, because at the time it is written nobody knows which turn it
 * will end up belonging to. Replaying from the record, that is known — and
 * grouping it means a turn is one element, so Copy and Branch cut where the
 * reader thinks they do.
 *
 * `before` prepends rather than appends, which is how older history arrives
 * when it is loaded on demand.
 */
/**
 * One turn's tool cards, in front of the bubble they belong to.
 *
 * Three things happen here that a plain loop did not do. Runs covered by the
 * same record are drawn as **one** block rather than as one fold each — a
 * group standing for three hundred commands is one description, and three
 * hundred copies of it is the wall it replaced. Only the most recent
 * `RUNS_DRAWN` are built, because a turn can carry hundreds and the panel has
 * to answer. And a turn with more than one run still whole is offered the
 * trade for all of them at once, which is the only version of this control
 * that is usable at that scale.
 */
function drawRuns(t, runs) {
  // Each block is the card and, before it, the reasoning that produced it
  // when the run carries one: the box reads thought, command, thought, command.
  const blocks = [];
  const done = new Set();
  const reasoned = (list) => {
    const thought = list.map((r) => r.thought).filter(Boolean).join('\n\n');
    return thought ? [thinkingDetails(thought).details] : [];
  };
  for (const run of runs) {
    if (run.id && done.has(run.id)) continue;
    const group = groupCovering(run);
    if (group) {
      const mates = runs.filter((r) => r.compactId === group.id);
      for (const r of mates) done.add(r.id);
      blocks.push([...reasoned(mates), collapsedToolCard(mates, group.summary)]);
      continue;
    }
    blocks.push([...reasoned([run]), replayToolCard(run)]);
  }

  // Pictures the turn made (D378), every one, beside the box rather than in
  // it: the box folds, and a picture is what the turn was for.
  for (const run of runs) for (const image of madeImagesOf(run)) addMadeImage(t.wrap, image);
  // And its downloads (D390).
  for (const run of runs) if (run.pack?.stored) addPackCard(t.wrap, run.pack);
  // And the files it showed (D392), behind an eye until pressed (D393).
  for (const run of runs) if (run.shown?.files?.length) addShownFiles(t.wrap, run.shown, { covered: true });

  const shown = blocks.slice(-RUNS_DRAWN);
  const hidden = blocks.length - shown.length;
  if (hidden > 0) {
    // Counted and offered, never quietly dropped — the same rule the
    // transcript's own "Show earlier" follows.
    const more = document.createElement('button');
    more.type = 'button';
    // Its own class, not the transcript's. `renderEarlierControl` removes the
    // first `.load-earlier` it finds in the log before drawing its own, so
    // sharing the name meant this button was silently deleted on every render
    // — the cards stayed hidden and nothing offered them.
    more.className = 'show-runs linky';
    more.textContent = `Show ${hidden.toLocaleString()} earlier command${hidden === 1 ? '' : 's'} in this turn`;
    more.dataset.count = String(hidden);
    more.addEventListener('click', () => {
      const group = more.closest('.tool-group');
      more.replaceWith(...blocks.slice(0, hidden).flat().filter(Boolean));
      refreshGroupSummary(group);
    });
    addToGroup(t.wrap, more);
  }
  for (const node of shown.flat().filter(Boolean)) addToGroup(t.wrap, node);

  // Whatever is still carried whole, offered as one gesture.
  const whole = runs.filter((run) => run.id && run.status && !groupCovering(run));
  if (whole.length > 1) {
    setGroupSummarize(t.wrap, collapseTurnControl(whole, {
      // Redrawn rather than patched in place: what was several cards is now
      // one block, and there is no single node to swap.
      redraw: () => {
        for (const node of t.wrap.querySelectorAll('.tool, .tool-summarize, .show-runs, .tool-group-body > .thinking')) node.remove();
        drawRuns(t, runs);
      },
    }));
  }
}

/**
 * Summarise everything this turn still carries whole, in one call.
 *
 * One record covering all of them, so the wire carries one description of
 * what the turn established rather than one per command. At eight hundred
 * rounds the per-card control is not a control at all.
 */
function collapseTurnControl(whole, { redraw }) {
  const row = document.createElement('div');
  row.className = 'tool-actions tool-summarize';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'linky';
  // The same word as the per-card control, and for the same reason: folding
  // is reversible and this is not.
  button.textContent = `Summarise ${whole.length} commands`;
  button.setAttribute('aria-label', 'Replace these outputs with a few notes on what they established');
  button.addEventListener('click', () => collapseRuns(whole, button, { onDone: redraw }));
  row.append(button);
  return row;
}
function drawTurns(list, from = 0, { before = null, trailing = false } = {}) {
  const drawn = [];
  const boundaries = compactionBoundaries();
  // `turn()` appends as it goes, so a block has to be appended *before* the
  // message it stands above rather than collected and inserted afterwards.
  /*
   * Which message each node stands in front of.
   *
   * Written so a sync can find where the screen and the transcript start to
   * disagree and redraw from there, instead of clearing the log and building
   * it again — which is what lost the scroll position and collapsed "Show
   * earlier" every time another device said something. Nothing else reads it.
   */
  const at = (node, i) => {
    node.dataset.from = String(i);
    return node;
  };
  const blocksAt = (i) => {
    for (const group of boundaries.get(i) ?? []) {
      const block = compactedBlock(group);
      log.append(block);
      drawn.push(at(block, i));
    }
  };
  list.forEach((m, offset) => {
    const i = from + offset;
    blocksAt(i);
    const t = turn(m.role === 'user' ? 'user' : 'assistant', m.content, m.model ?? '', i, m.at ?? null);
    // A line written before these were recorded has a model and nothing else,
    // and stamps as it always did: the row shows what the record holds.
    stampWho(t, m);
    if (m.role === 'assistant' && m.fallback?.from) markFallback(t, m.fallback);
    if (m.role === 'assistant' && m.madeUp) markMadeUp(t, m.madeUp);
    if (m.role === 'user' && m.from?.sessionId) askedBy(t, m.from);
    if (m.role === 'user' && m.answer?.sessionId) answeredBy(t, m.answer);
    if (m.role === 'user' && m.continued === true) markContinued(t, { auto: m.autoContinued === true });
    const commandLine = userCommandLine(m);
    if (commandLine) markRerunLine(t, commandLine);
    // Shown, not sent (D394); its result can be put in the draft.
    if (m.aside) markAside(t, () => ({ m, question: asideQuestion(messages, i) }));
    // How much work it took, beside who did it. Written by the turn that made
    // the message, so a reread says "4 rounds" a week later exactly as the
    // composer hint said it while the turn was running.
    t.rounds.textContent = roundsLabel(m.rounds);
    // Derived from the two stamps rather than stored, so a conversation
    // recorded before this existed reports its durations too.
    drawTook(t.took, turnTook(messages, i), turnEnding(messages, i), m.spend);
    // A turn that was cut before it said anything: the commands survived and
    // the words never existed. Said, rather than left as an empty bubble under
    // two tool cards, which reads as a reply that failed to render.
    if (m.role === 'assistant' && !m.content) {
      setBubble(t.bubble, 'This turn ended before the reply was written.', { plain: true });
      t.bubble.classList.add('bubble-cut');
    }
    /*
     * Above the bubble, the reasoning behind the reply. Once the runs carry
     * their own (`thought`), that is `replyThinking` and the rest is drawn in
     * the box by `drawRuns`; a turn written before then has only the whole
     * turn's `thinking`, drawn here as it always was.
     */
    const above = (m.tools ?? []).some((r) => r.thought) ? m.replyThinking : m.thinking;
    if (above) {
      const think = thinkingBlock(t.wrap);
      think.body.textContent = above;
      // Open, like every other reasoning block (D239). It was folded here
      // because a reread is history and forty open blocks is a wall — but a
      // reread is also the one time the reasoning can be checked against the
      // answer it produced, and a fold on every redraw meant it never was.
      think.summary.textContent = 'Thinking';
    }
    drawRuns(t, m.tools ?? []);
    if (m.role === 'assistant' && Array.isArray(m.arrived)) addArrivals(t.wrap, m.arrived);
    // A rerun or scheduled line reads as the note, then the command it ran (D318).
    if (commandLine) t.wrap.querySelector(':scope > .tool-group')?.before(t.bubble);
    drawn.push(at(t.wrap, i));
  });
  /*
   * A compaction with nothing said since sits after the last line — which is
   * where every compaction is the moment the button is pressed.
   *
   * Only the draw that reaches the end may emit it, and that is the caller's
   * claim rather than an inference from `list.length`: loading earlier history
   * hands over a slice that also ends at a boundary, and drawing it there again
   * would put the same summary on screen twice.
   */
  if (trailing) blocksAt(from + list.length);
  // Prepending keeps the reader where they are; appending is the ordinary path.
  if (before) for (const wrap of drawn) log.insertBefore(wrap, before);
  return drawn;
}

/**
 * How much of a conversation is drawn when it opens: its last ten turns (D419).
 *
 * A transcript is capped at 2,000 messages ([D147](../../SUMMARIZE.md#d147)),
 * and each one now carries its reasoning and the commands it ran — so opening
 * an old conversation could mean building tens of thousands of elements before
 * the panel answers. The end is where the conversation is, and it is what the
 * reader wants first.
 *
 * Forty rather than a screenful: a window sized to the viewport would have to
 * be re-measured, and a side panel reports a height of zero until it has been
 * laid out ([D104](../../SUMMARIZE.md#d104)) — which is a fact this file has
 * been caught reading three times.
 */
const RENDER_TURNS = 10;

/**
 * Where the `count` turns before `end` begin: the index of the question that
 * opens the earliest of them, or 0 when there are fewer. A turn is a question
 * and everything said after it until the next, so a turn of eight hundred
 * commands is still one turn (D419) — it used to be forty messages, which was
 * twenty turns of a chat and two of a working session.
 */
function turnsFrom(list, end, count = RENDER_TURNS) {
  let seen = 0;
  let lines = 0;
  for (let i = Math.min(end, list.length) - 1; i >= 0; i -= 1) {
    if (list[i]?.role !== 'user') continue;
    // A scheduled ping's question or command's line is drawn, not counted
    // (D424): a night of hourly pings would otherwise be the whole window.
    if (!list[i].aside && (seen += 1) === count) return i;
    // Bounded all the same, so months of pings and no chat draw a page, not all of them.
    if ((lines += 1) === RENDER_LINES_MAX) return i;
  }
  return 0;
}

/** At most this many questions and scheduled lines in one window, pings and commands included (D424). */
const RENDER_LINES_MAX = 100;

/** How many turns begin before `end`: chat turns, not scheduled pings or commands (D424). */
function turnsBefore(list, end) {
  let n = 0;
  for (let i = 0; i < Math.min(end, list.length); i += 1) if (list[i]?.role === 'user' && !list[i].aside) n += 1;
  return n;
}

/** How far up the log counts as asking for more. */
const EARLIER_TRIGGER_PX = 240;

/** The index of the oldest message currently drawn. */
let renderedFrom = 0;
let loadingEarlier = false;

/**
 * The button that says there is more, and how much.
 *
 * Visible and counted, because the alternative is a transcript that silently
 * begins in the middle of itself. The prompt rail reads the DOM on purpose
 * ([D107](../../SUMMARIZE.md#d107)), so with a window drawn it covers the drawn
 * part — and D107's own rule is that a rail must not *quietly* omit prompts.
 * This is what stops it being quiet.
 */
function renderEarlierControl() {
  log.querySelector('.load-earlier')?.remove();
  if (renderedFrom <= 0) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'load-earlier linky';
  const turns = turnsBefore(messages, renderedFrom);
  button.textContent = turns > 0
    ? `Show earlier · ${turns.toLocaleString()} more turn${turns === 1 ? '' : 's'}`
    : `Show ${renderedFrom.toLocaleString()} earlier message${renderedFrom === 1 ? '' : 's'}`;
  button.addEventListener('click', () => loadEarlier());
  log.prepend(button);
}

/**
 * Draw the previous window, keeping the reader exactly where they are.
 *
 * Prepending changes `scrollHeight`, so without the compensation below the
 * view jumps by the height of everything just added — which lands you further
 * from what you were reading than not loading at all.
 */
function loadEarlier() {
  if (loadingEarlier || renderedFrom <= 0) return;
  loadingEarlier = true;
  try {
    const from = turnsFrom(messages, renderedFrom);
    log.querySelector('.load-earlier')?.remove();
    const anchor = log.firstElementChild;
    const was = log.scrollHeight;
    drawTurns(messages.slice(from, renderedFrom), from, { before: anchor });
    renderedFrom = from;
    log.scrollTop += log.scrollHeight - was;
    // A transcript too short to fill the panel loads more the moment it is
    // drawn, with the view still at the end; that is not reading history.
    readingEarlier = !atLogEnd();
    renderEarlierControl();
    renderRails();
  } finally {
    loadingEarlier = false;
  }
}

/** Whether the transcript is scrolled to its end. */
function atLogEnd() {
  return log.scrollHeight - log.scrollTop - log.clientHeight <= AT_BOTTOM_PX;
}

/*
 * Scrolling to the top is the other way to ask.
 *
 * Keyed to `scroll` rather than to input, which is the opposite of the
 * catch-up clock ([D123](../../SUMMARIZE.md#d123)) and right for the opposite
 * reason: that one must not be reset by the panel's own scrolling, and this one
 * must fire however the view got to the top — a wheel, a drag, a rail dot, or
 * Home. `loadingEarlier` is what stops the prepend re-entering it.
 */
log.addEventListener('scroll', () => {
  if (readingEarlier && atLogEnd()) readingEarlier = false;
  if (log.scrollTop < EARLIER_TRIGGER_PX) loadEarlier();
}, { passive: true });

/**
 * Build the log from scratch.
 *
 * Opening a conversation draws its last ten turns and goes to the end.
 * `from` and `keep` are the rebuild of the conversation already on screen
 * (`rebuildInPlace`): it draws from where the screen did, so history the
 * reader loaded stays loaded, and leaves the scrolling to its caller.
 */
function renderTranscript({ from = null, keep = false } = {}) {
  const host = el('log');
  host.innerHTML = '';
  renderedFrom = 0;
  if (!keep) readingEarlier = false;
  if (messages.length === 0) {
    // An emptied log has no prompts, and `turn()` — which is what normally
    // redraws the rail — is never called on this path.
    renderRails();
    return;
  }
  /*
   * The live portion is where a reopened conversation starts.
   *
   * Not the last forty lines of the archive: after a compaction those are lines
   * the model can no longer see, and drawing them would show a conversation the
   * next turn does not have. What a compaction covers is behind "Show earlier",
   * under the summary that stands for it — kept, and one click away, rather
   * than deleted as it used to be.
   */
  const { tail } = liveView();
  const first = tail[0];
  const liveFrom = first ? messages.findIndex((m) => m.id === first.id) : messages.length;
  renderedFrom = Number.isInteger(from) && from >= 0 && from <= messages.length
    ? from
    : Math.max(liveFrom, turnsFrom(messages, messages.length));
  drawTurns(messages.slice(renderedFrom), renderedFrom, { trailing: true });
  renderEarlierControl();
  // At the end, where the conversation is. `scroll()` follows along only while
  // the view is near the bottom, so on a transcript longer than about a screen
  // it stops following partway down and a reopened session used to land in the
  // middle of itself.
  //
  // Guarded like every other auto-scroll in this file. Nothing polls this one —
  // it runs when a session opens — but the house rule is that a scroll-to-bottom
  // states its condition, and here the condition is that a transcript was drawn
  // at all.
  // A rebuild in place leaves the scrolling to `rebuildInPlace` (D419).
  const grew = messages.length > 0 && !keep;
  if (grew) log.scrollTop = log.scrollHeight;
  renderRails();
}

/**
 * Rebuild the conversation on screen without moving the reader (D419).
 *
 * A sync that changed something above the drawn window, or moved a
 * compaction, has to rebuild — and the rebuild used to open the conversation
 * afresh: forty messages, at the end. Somebody reading turns they had
 * scrolled up to load was thrown to the bottom and lost them. Now the rebuild
 * starts where the screen started, and the line at the top of the view is put
 * back where it was. At the end, it stays at the end.
 */
function rebuildInPlace(previous) {
  if (!previous || atLogEnd()) return renderTranscript();
  const top = log.getBoundingClientRect().top;
  let place = null;
  for (const node of log.children) {
    const at = Number(node.dataset?.from);
    if (!Number.isInteger(at)) continue;
    const box = node.getBoundingClientRect();
    if (box.bottom <= top) continue;
    place = { id: previous[at]?.id ?? null, block: node.classList.contains('compacted'), offset: box.top - top };
    break;
  }
  const indexOf = (id) => (id ? messages.findIndex((m) => m.id === id) : -1);
  // The line the screen began on, or the first after it that is still there.
  let from = -1;
  for (let i = renderedFrom; i < previous.length && from === -1; i += 1) from = indexOf(previous[i]?.id);
  renderTranscript({ from: from === -1 ? null : from, keep: true });
  const at = indexOf(place?.id);
  const node = at === -1 ? null : [...log.children].find((n) => Number(n.dataset?.from) === at
    && n.classList.contains('compacted') === place.block);
  if (node) log.scrollTop += node.getBoundingClientRect().top - log.getBoundingClientRect().top - place.offset;
  renderRails();
  return undefined;
}

/**
 * Everything about one line that decides how it is drawn.
 *
 * Not `JSON.stringify(m)`: the same message built by a live turn and built by
 * a reopened conversation has the same fields in a different order, and a key
 * that depends on insertion order would call every line different and throw
 * the screen away for nothing — which is the exact cost this is here to avoid.
 */
function lineKey(m) {
  if (!m) return '';
  return JSON.stringify([
    m.id ?? null,
    m.role ?? null,
    m.content ?? '',
    m.model ?? '',
    m.provider ?? '',
    m.effort ?? '',
    m.at ?? null,
    m.rounds ?? null,
    m.took ?? null,
    m.ending ?? null,
    m.thinking ?? '',
    m.tools ?? null,
    m.from ?? null,
    m.answer ?? null,
  ]);
}

/** The first line the two transcripts disagree about, or -1 if they do not. */
function firstDifference(before, after) {
  const shared = Math.min(before.length, after.length);
  for (let i = 0; i < shared; i += 1) {
    if (lineKey(before[i]) !== lineKey(after[i])) return i;
  }
  return before.length === after.length ? -1 : shared;
}

/**
 * Draw a reopened conversation without taking the screen away.
 *
 * `renderTranscript` empties the log and builds it again, which is right when
 * you switch conversations and wrong every other time it happens. Another
 * device saying something used to go through it: the scroll position went,
 * "Show earlier" collapsed, and forty messages were rebuilt to add one. That
 * was survivable only because the sync was a three-second poll that mostly
 * found nothing; with the socket telling this panel the moment a transcript
 * moves, it stops being survivable.
 *
 * So the two transcripts are compared and only the part that disagrees is
 * redrawn. The interesting case is not an appended line — it is the **last
 * line being rewritten**, which is what a reply still streaming on the other
 * device looks like, and it lands here as one message replaced and the rest
 * appended after it.
 *
 * A disagreement above the drawn window, or a compaction that moved, falls
 * back to the rebuild. Correctness first: those change where every summary
 * sits, and there is nothing to be clever about.
 */
function redrawTranscript(previous, previousGroups) {
  if (!previous) return renderTranscript();
  if (JSON.stringify(previousGroups ?? []) !== JSON.stringify(compactions)) return rebuildInPlace(previous);
  const from = firstDifference(previous, messages);
  // Saved for reasons that changed nothing visible — the common case, and the
  // one where a redraw is pure cost. The rails still answer to the session.
  if (from === -1) return void renderRails();
  if (from < renderedFrom || renderedFrom > messages.length) return rebuildInPlace(previous);

  for (const node of [...log.children]) {
    const at = Number(node.dataset?.from);
    if (Number.isInteger(at) && at >= from) node.remove();
  }
  drawTurns(messages.slice(from), from, { trailing: true });
  renderEarlierControl();
  renderRails();
  /*
   * To the latest, smoothly, on the same rule as a turn of your own: now if
   * you have left the panel alone for ten seconds, and when you have if not.
   * It used to follow only from the bottom, so a message from the other
   * device landed below the fold whenever you had scrolled at all.
   */
  catchUpSoon();
  return undefined;
}

async function newSession() {
  const res = await send(MSG.SESSION_NEW, {});
  if (!res.ok) {
    showError(el('notice'), `Could not start a conversation: ${explainReply(res)}`, { toggleHidden: true });
    return;
  }
  // The same as switching: the turn on screen carries on in its own
  // conversation. Without this, New mid-turn left the composer disabled in the
  // new one and the old turn drawing into it (D320).
  leaveLiveTurn();
  session = res.data;
  noteStamp(session.id, session.at);
  // A new conversation starts on what you were last using — the one part of a
  // model choice that is still panel-wide. Written to the session as a real
  // binding rather than left implicit, so it reads back the same as any other
  // conversation's and survives a reopened panel.
  //
  // Nothing to seed from is the first run, and the first run starts unbound:
  // the picker is empty and the composer says to pick a model.
  if (lastModelChoice?.provider && lastModelChoice?.model) {
    selectedProvider = lastModelChoice.provider;
    selectedModel = lastModelChoice.model;
    appliedEffort = lastModelChoice.effort ?? null;
    const bound = await send(MSG.SESSION_PATCH, {
      id: session.id,
      provider: selectedProvider,
      model: selectedModel,
      effort: appliedEffort,
    });
    if (bound.ok) session = bound.data;
    else Object.assign(session, { provider: selectedProvider, model: selectedModel, effort: appliedEffort });
  } else {
    selectedProvider = null;
    selectedModel = null;
    appliedEffort = null;
  }
  sessionList = [{ ...session, messageCount: 0 }, ...sessionList];
  await setSettings({ sessionId: session.id });
  // New arrays rather than emptied ones, for the reason `openSession` gives.
  messages = [];
  // With them, or a fresh conversation starts holding another one's
  // compactions: a summary drawn above the first line you write, and a chain
  // whose `previous` points into a session this is not.
  compactions = [];
  conversationSummary = '';
  renderTranscript();
  renderSessionPicker();
  renderContextUsage(null);
  renderChatModels(providerCache);
  syncChatBar();
  // Show the conversation, whichever pane you pressed New from. Starting one
  // is always a prelude to typing in it, and the alternative — a fresh
  // conversation opening onto the Skill list, or onto an Overview of a turn
  // nobody has written yet — makes you find the transcript before you can
  // begin.
  setChatSection('conversation');
  focusChatEntry();
}

/**
 * Ask before putting a conversation away.
 *
 * Delete sits two buttons from New, which is what you want most of the time, so
 * it asks first and the dialog names *this* conversation — a confirmation about
 * the word "delete" is one you learn to click through.
 *
 * The button still says Delete and the agent still hides rather than removes
 * (`hide` in the session store). The dialog is where that has to be told the
 * truth: it is the one place a person is deciding, and a warning that overstates
 * what happens is still a warning that is wrong.
 */
/*
 * Which conversation the open dialog is about: the one on screen, or a row in
 * Manage's list, which may be any of them.
 */
let deleteTarget = null;

function askDeleteSession(target = null) {
  if (target) {
    if (target.running === true || (manageData.sessions?.length ?? 0) <= 1) return;
  } else if (!session || sessionList.length <= 1 || turnInFlight) {
    return;
  }
  const item = target ?? { id: session.id, title: session.title, messageCount: chatCount(messages) };
  deleteTarget = item.id;
  const modal = el('sessionDeleteConfirm');
  if (!modal) return void confirmDeleteSession();

  const count = item.messageCount ?? 0;
  el('sessionDeleteWhat').textContent = item.title || 'Untitled conversation';
  el('sessionDeleteDetail').textContent = [
    count === 0 ? 'It has no messages yet.' : `Its ${count} message${count === 1 ? '' : 's'} go with it,`,
    count === 0 ? 'Its instruction, skills and short-term memory go with it.'
      : 'along with its instruction, skills and short-term memory.',
    // Both halves are said because both are surprising, in opposite directions.
    // Nothing is destroyed — the record is marked hidden and stays in .aida,
    // as do the scripts, since nothing removes the folder its commands ran in.
    // But there is no button that brings it back, so from here it is gone.
    'It leaves the list and there is no way back from this panel;',
    'nothing is erased — the file stays in .aida, marked hidden.',
  ].join(' ');

  modal.hidden = false;
  // Cancel takes the focus, so Enter and Space land on the safe half.
  el('sessionDeleteCancel')?.focus();
}

function closeDeleteConfirm() {
  const modal = el('sessionDeleteConfirm');
  if (modal) modal.hidden = true;
}

/** Delete what the dialog named. The one on screen goes the way it always has; any other is just taken off the list. */
async function confirmDeleteSession() {
  const id = deleteTarget;
  deleteTarget = null;
  if (!id || id === session?.id) {
    await deleteCurrentSession();
  } else {
    closeDeleteConfirm();
    const res = await send(MSG.SESSION_DELETE, { id });
    showError(el('manageChatNote'), res.ok ? '' : `Could not delete that conversation: ${explainReply(res)}`, { toggleHidden: true });
    if (res.ok) sessionList = sessionList.filter((s) => s.id !== id);
  }
  if (activeView === 'manage') await loadManage();
}

async function deleteCurrentSession() {
  closeDeleteConfirm();
  if (!session || sessionList.length <= 1) return;
  const res = await send(MSG.SESSION_DELETE, { id: session.id });
  if (!res.ok) {
    showError(el('notice'), `Could not delete that conversation: ${explainReply(res)}`, { toggleHidden: true });
    return;
  }
  const gone = session.id;
  sessionList = sessionList.filter((s) => s.id !== gone);
  session = null;
  await openSession(sessionList[0]?.id);
}

/**
 * Persist the transcript, a moment after it stops changing.
 *
 * Debounced because a streaming reply changes the last message on every chunk,
 * and writing a file per token would be absurd. The delay is short enough that
 * closing the panel straight after a reply still keeps it.
 */
/**
 * The tool calls of one turn, as something a session file can hold.
 *
 * Insertion order is call order, which is the order they were drawn in and the
 * order they have to come back in.
 *
 * The condensing itself happens when each command exits — this is the backstop
 * for a call that never got to exit, and a no-op for every call that did. A
 * command can produce a megabyte, the job registry caps it far above what a
 * transcript wants, and a session file is read and rewritten whole on every
 * save: storing output verbatim would let one `Get-ChildItem -Recurse` make a
 * conversation slow to open for the rest of its life.
 */
function storableRuns(runs) {
  return [...runs.values()].map(condenseRun);
}

/**
 * Write a conversation to disk, debounced.
 *
 * **The conversation is named, not read off a global.** This used to take
 * whichever `session` and `messages` happened to be current when the 600ms
 * timer *fired* — 600ms after the thing being saved, which is plenty of time
 * to have opened another conversation. A turn recording a round would then
 * PATCH its assistant message into whatever was now on screen, permanently and
 * with nothing to say it had. That was survivable only because the session
 * picker was disabled while a turn was in flight; unlocking it without this is
 * how a turn lands in the wrong file.
 *
 * `own` is what the caller is saving. It defaults to the conversation on
 * screen, which is what every caller outside a turn means.
 */
function saveTranscript(own = null) {
  const target = own ?? { session, messages, compactions };
  if (!target.session) return;
  if (transcriptTimer) clearTimeout(transcriptTimer);
  // Kept beside the timer, so a compaction can save it at once (D489).
  transcriptWaiting = target;
  transcriptTimer = setTimeout(() => {
    transcriptTimer = null;
    transcriptWaiting = null;
    flushTranscript(target);
  }, 600);
}


async function flushTranscript(target) {
  savesInFlight += 1;
  let res;
  try {
    res = await patchTranscript(target);
    // Written elsewhere since this panel last read it (D216): take what is on
    // the agent, lay this panel's lines over it, and save once more. Once —
    // a second refusal means another device is writing right now, and the
    // next save or the next sync settles it.
    if (!res.ok && res.error === 'stale_session' && await mergeFromAgent(target)) {
      res = await patchTranscript(target);
    }
  } finally {
    savesInFlight -= 1;
  }
  if (!res.ok) {
    /*
     * A rejected save is said out loud, always.
     *
     * This used to return quietly, and the one thing that made it fail was
     * the thing you would least want to lose: a turn past the hundredth tool
     * call was refused by the route, so every save after it was refused too
     * and the transcript on disk stopped at round 100 while the panel kept
     * showing the rest. Silence is the whole failure — a conversation you
     * believe is being written down and is not.
     */
    showError(el('notice'), `This conversation is not being saved: ${explainReply(res)}`, { toggleHidden: true });
    return false;
  }
  // The agent may have named the conversation from its first line, so the
  // picker is re-rendered from what came back rather than from what was sent.
  // Only the conversation on screen has its own `session` replaced — a
  // background turn's save must not swap the object the panel is drawing.
  if (target.session.id === session?.id) session = { ...session, ...res.data };
  noteStamp(target.session.id, res.data?.at);
  const row = sessionList.find((s) => s.id === target.session.id);
  if (row) {
    row.title = res.data?.title ?? row.title;
    row.messageCount = chatCount(target.messages);
  }
  renderSessionPicker();
  return true;
}

/* ---------- Chat: the same conversation on two devices (D216) ---------- */

/**
 * The transcript timecode each conversation was last read or written at (D233).
 *
 * Keyed by id rather than kept on `session`, because `session` is replaced on
 * every save while a running turn goes on holding the object it started with:
 * a timecode stored on the object would be stale in one of the two, and the
 * panel would refuse its own saves.
 *
 * A string, `yyyyMMddHHmmss.ssss` from the agent's clock, and never one this
 * panel made up: the device that displays a conversation does not get a vote
 * on when it changed.
 */
const transcriptStamps = new Map();
/** The settings timecode each conversation was last shown at (D233). */
const metaStamps = new Map();
/** Saves sent and not yet answered. A sync never reloads under one. */
let savesInFlight = 0;
/** Conversations merged while a turn was drawing, to be redrawn once it is not. */
const staleScreens = new Set();
let syncing = false;
/** How often an idle panel asks whether its conversation moved elsewhere. */
const SYNC_EVERY_MS = 3_000;

function noteStamp(id, at) {
  if (id && isStamp(at)) transcriptStamps.set(id, at);
}

/** A timecode from the agent, and nothing else. */
const isStamp = (value) => typeof value === 'string' && /^\d{14}\.\d{4}$/.test(value);

/** One save of the whole transcript, naming the timecode it was built on. */
function patchTranscript(target) {
  const id = target.session.id;
  return send(MSG.SESSION_PATCH, {
    id,
    messages: [...target.messages],
    // Saved together, because they are one fact in two halves: an archive
    // without its compactions is a transcript whose summary stands for
    // nothing, and compactions without the archive are provenance pointing at
    // lines that are not there.
    compactions: [...target.compactions],
    baseAt: transcriptStamps.get(id) ?? target.session.at,
  });
}

/**
 * A transcript in the order it was said, not the order it arrived.
 *
 * The agent keeps the record in this order already
 * ([D242](../../SUMMARIZE.md#d242)); this is the same rule applied to what is
 * on screen, because a merge can hold lines the file has not seen yet.
 * `mergeById` puts a line only this panel has on the **end** — which is right
 * for a question just typed and wrong for one typed while the other device
 * was mid-reply, and that second case is what a sync looks like.
 *
 * Sorted by the agent's clock, which is now the only clock a message carries.
 * A line with no time holds its place: it reads as "the same moment as the
 * line above", so a conversation from before times existed is untouched, and
 * the sort is stable, so a question and the reply it drew stay in that order
 * when both land in the same millisecond.
 *
 * Returns the array it was handed when nothing is out of order — the common
 * case, and the one where a new array would call every line different and
 * throw the screen away for nothing.
 */
function inTimeOrder(list) {
  if (!Array.isArray(list) || list.length < 2) return list;
  let carried = Number.NEGATIVE_INFINITY;
  const keys = list.map((m) => {
    if (Number.isFinite(m?.at)) carried = m.at;
    return carried;
  });
  for (let i = 1; i < keys.length; i += 1) {
    if (keys[i] < keys[i - 1]) {
      return list
        .map((m, at) => ({ m, key: keys[at], at }))
        .sort((a, b) => (a.key === b.key ? a.at - b.at : (a.key < b.key ? -1 : 1)))
        .map((x) => x.m);
    }
  }
  return list;
}

/**
 * The agent's list with this panel's laid over it, by id.
 *
 * The agent's order is kept, since it holds lines this panel has not seen. A
 * line both have is taken from this panel, which is saving because it changed
 * something — a reply still being written, most often. A line only this panel
 * has goes on the end: it is what was said here while the other device was
 * saying something there.
 *
 * What this cannot do is delete: a line removed here and still on the agent
 * comes back. Deleting a message is rare; losing one to a stale save was not.
 */
function mergeById(theirs = [], mine = []) {
  const ours = new Map(mine.filter((x) => x?.id).map((x) => [x.id, x]));
  const seen = new Set(theirs.map((x) => x?.id).filter(Boolean));
  return inTimeOrder([
    ...theirs.map((x) => ours.get(x?.id) ?? x),
    ...mine.filter((x) => !x?.id || !seen.has(x.id)),
  ]);
}

/**
 * Bring a refused save up to date with the agent, in place.
 *
 * In place because a running turn holds these very arrays; replacing them
 * would leave it writing into a list nobody saves. Redrawn now only when no
 * turn is drawing, since redrawing the transcript would take the live reply
 * off the screen; otherwise the next idle sync redraws it.
 */
async function mergeFromAgent(target) {
  const id = target.session.id;
  const res = await send(MSG.SESSION_GET, { id });
  if (!res.ok) return false;
  // What is on screen now, so the redraw below changes only what differs.
  const shown = [...target.messages];
  const shownGroups = [...target.compactions];
  const lines = mergeById(res.data?.messages ?? [], target.messages);
  target.messages.splice(0, target.messages.length, ...lines);
  const groups = mergeById(res.data?.compactions ?? [], target.compactions);
  target.compactions.splice(0, target.compactions.length, ...groups);
  noteStamp(id, res.data?.at);
  if (id === session?.id && target.messages === messages) {
    if (port) staleScreens.add(id);
    /*
     * In place, like a sync, and not rebuilt. A save refused as stale is a
     * sync by another road, the other device having written first, and the
     * rebuild jumped to the bottom unconditionally: measured live, a reader
     * who had scrolled up 8.6 seconds earlier was taken to the end, inside
     * the ten seconds a sync is meant to leave them alone for.
     */
    else redrawTranscript(shown, shownGroups);
  }
  return true;
}

/**
 * Pick up what another device said in the conversation that is open here.
 *
 * Only when this panel is doing nothing with it: no turn drawing, no save
 * waiting or in flight, no rename being typed. Then a revision other than the
 * one this panel last saw means someone else wrote, and the conversation is
 * opened again — which also attaches to a reply the other device is still
 * getting, so it streams here too.
 */
/**
 * Whether the agent's end of the transcript is the one already on screen.
 *
 * The revision answers a different question — "has this been written since?"
 * — and a panel writes the whole transcript for reasons that change nothing
 * visible. Re-opening throws the log away and rebuilds it, losing the scroll
 * position and any expanded "Show earlier", so doing that for a write with
 * nothing in it is a cost the reader pays and gets nothing for.
 *
 * So the last line is compared instead: its id, the number of lines before
 * it, and its length. A different id is a new turn; a different count is a
 * line added or dropped; a different length is the last line rewritten, which
 * is what a reply still being written elsewhere looks like. All three the same
 * and there is nothing to redraw for.
 */
function screenMatches(head) {
  if (!head || head.lastId === undefined) return false;
  const last = messages.at(-1) ?? null;
  return head.count === messages.length
    && head.lastId === (last?.id ?? null)
    && head.lastLen === (typeof last?.content === 'string' ? last.content.length : 0);
}

async function syncOpenSession({ now = false } = {}) {
  /*
   * `now` is a sync somebody asked for — the tab came back to the front, a
   * key was pressed, the mouse moved over the panel. The hidden check is the
   * poll's, and only the poll's: a hidden tab has nobody to show anything to,
   * and Chrome throttles its timers to about once a minute anyway, which is
   * how a backgrounded panel came to sit on a stale transcript for far longer
   * than the three seconds this was supposed to cost.
   */
  if (syncing || activeView !== 'chat' || !session?.id) return;
  if (!now && document.hidden) return;
  if (port || transcriptTimer || savesInFlight) return;
  if (renamingSession) return;
  syncing = true;
  try {
    const id = session.id;
    const res = await send(MSG.SESSION_SYNC, { id });
    if (!res.ok || session?.id !== id || port || transcriptTimer || savesInFlight) return;
    // The name and the model ride on the same answer, for a panel that is on
    // the poll rather than the socket.
    if (typeof res.data?.title === 'string') applySessionMeta(res.data);
    // The lock, for a panel on the poll or one that arrived after it started.
    noteCompacting(id, res.data?.compacting === true);
    const known = transcriptStamps.get(id);
    if (res.data?.at === known && !staleScreens.has(id)) return;
    /*
     * The timecode moved, and the screen is already right.
     *
     * The timecode is recorded anyway — this panel has now seen it, and
     * leaving it unrecorded would ask the same question again on every tick
     * and get the same answer. Nothing is redrawn.
     */
    if (!staleScreens.has(id) && screenMatches(res.data)) {
      noteStamp(id, res.data.at);
      return;
    }
    staleScreens.delete(id);
    liveNote(`Caught up with the saved conversation${liveAt(res.data?.at)}`);
    /*
     * The same read and the same field-by-field rebuild a switch does —
     * duplicating that list is how fields get silently dropped, and this file
     * has the scars — but drawn against what is already on screen, so the
     * scroll position and any expanded "Show earlier" survive it.
     */
    await openSession(id, { inPlace: true });
  } finally {
    syncing = false;
  }
}
/**
 * The socket's standing subscription, and what it is for.
 *
 * On the WebSocket transport the agent *tells* this panel when another device
 * changes the conversation it has open, instead of the panel asking every few
 * seconds. What happens next is deliberately the same thing the poll does —
 * `syncOpenSession` re-reads the revision and re-opens — so the merge, the
 * `messageId` de-duplication and picking up a reply the other device is still
 * getting are all reused rather than written again. Only the trigger changed.
 *
 * The port is empty on SSE, where `liveEvents` yields nothing at all, and the
 * poll below goes on being the whole mechanism.
 */
let livePort = null;
/**
 * When the connection last proved it was there.
 *
 * A timestamp rather than a flag, because "connected" is not something a
 * panel can know — a socket held open by a worker that has been collected,
 * or across a laptop sleep, reports itself open and is not. The agent sends a
 * heartbeat every 15 seconds, so having heard anything recently *is* the
 * proof, and it expires on its own.
 */
let lastLiveSignal = 0;
/**
 * The conversation the agent has confirmed this client is watching.
 *
 * The second half of the proof, and the half whose absence caused the bug
 * this exists after. A connection that is up but in no room delivers
 * heartbeats forever and `session_changed` never — so believing the heartbeat
 * alone silenced the poll that was the only thing left covering for it, and
 * the panel sat on a conversation that had moved on without it. Being
 * connected is not being told.
 */
let liveRoom = null;
/** Three missed heartbeats before the panel stops believing the socket. */
const LIVE_TRUSTED_MS = 45_000;
const socketAlive = () => Date.now() - lastLiveSignal < LIVE_TRUSTED_MS
  && liveRoom !== null && liveRoom === session?.id;
/** What the mark in the header says: in the room, trying, or on the poll. */
let liveMark = 'off';
/**
 * Whether a refresh asked for by hand is still running.
 *
 * Drawn over the state rather than beside it. The three states answer "is
 * this panel being told about changes"; this answers "is it finding out right
 * now", and for the second or two it lasts that is the only answer the press
 * is waiting on — a mark that went on reading `live` while the work ran would
 * make a click on an already-live mark look like nothing happened at all.
 */
let liveBusy = false;

/**
 * Say which of the three states this panel is actually in.
 *
 * It exists because their absence is what let this go unnoticed. A socket
 * that was connected but in no room looked exactly like a working one from
 * here — it delivered heartbeats, so the poll stayed quiet — and there was
 * nothing on screen to disagree with.
 */
function renderLiveMark(state = liveMark) {
  liveMark = state;
  const mark = el('liveMark');
  if (!mark) return;
  const said = {
    live: ['●', 'live', 'Connected, and this conversation is being watched — another device\u2019s changes arrive at once.'],
    connecting: ['◐', 'connecting', 'Reconnecting. Changes from another device arrive within a few seconds meanwhile.'],
    off: ['◐', 'polling', 'No live connection. This conversation is checked every few seconds instead.'],
  }[state] ?? ['○', 'offline', 'The agent is not answering.'];
  // The glyph dims under `.live-busy`; the colour stays the state's own, so
  // what is being checked is still readable while it is being checked.
  const [glyph, name, why] = liveBusy
    ? ['◐', 'checking', 'Checking the connection and catching this conversation up.']
    : said;
  mark.textContent = glyph;
  mark.className = `live-mark live-${state}${liveBusy ? ' live-busy' : ''}`;
  // The balloon, not `title`: a native tooltip is drawn once and never
  // changes, and the point of the log is to watch it move while hovering.
  // balloon.css reads `aria-label` on every frame, so a new line shows at once.
  const log = liveLog.length ? `\n\n${liveLog.join('\n')}` : '';
  // The invitation, except while it is already doing it. A control that does
  // not look like one is a control nobody presses, and this one spent a round
  // being a `span`.
  const press = liveBusy ? '' : ' Click to check now.';
  mark.setAttribute('aria-label', `Updates: ${name} — ${why}${press}${log}`);
  mark.setAttribute('data-balloon-pos', 'down-right');
  if (!mark.dataset.fits) {
    mark.dataset.fits = '1';
    // Pinned to the mark's right edge, so all the room it has is to the left
    // of it. Measured on each hover: the header reflows with the panel's width.
    mark.addEventListener('pointerenter', () => {
      // Less its own padding, which `max-width` does not count.
      const room = Math.floor(mark.getBoundingClientRect().right) - 40;
      mark.style.setProperty('--live-log-room', `${Math.max(160, room)}px`);
    });
  }
  mark.hidden = false;
}

/**
 * What the connection has been doing, newest last.
 *
 * The mark says where things stand; this says how they got there — the
 * socket opening, the room joined, a drop and the retry after it, and each
 * update another device sent. When a device "didn't sync", this is the
 * difference between "nothing was said" and "it was said and not acted on".
 * Heartbeats are left out: one every 15 seconds would push everything else
 * off the end within five minutes.
 */
const LIVE_LOG_MAX = 20;
const liveLog = [];

/**
 * The timecode a line acted on, short.
 *
 * The date is the line's own local time already, so only the seconds and the
 * fraction are added — enough to line two devices' logs up against each other
 * and see which one is behind, without a 19-character stamp on every row.
 */
const liveAt = (at) => (isStamp(at) ? ` · ${at.slice(8)}z` : '');

function liveNote(text) {
  const at = new Date().toLocaleTimeString([], { hour12: false });
  liveLog.push(`${at}  ${text}`);
  if (liveLog.length > LIVE_LOG_MAX) liveLog.splice(0, liveLog.length - LIVE_LOG_MAX);
  renderLiveMark();
}

/** "this conversation" or its name, so a line about another one says so. */
function liveWhich(id) {
  if (id && id === session?.id) return 'this conversation';
  const other = sessionList.find((s) => s.id === id);
  return other?.title ? `“${other.title}”` : 'another conversation';
}

/**
 * How long to wait before opening the port again.
 *
 * The port is not the socket — it is this page's line to the worker that
 * holds the socket — and the worker is killed by Chrome as a matter of
 * routine. Reconnecting had to be added because it was not there at all: a
 * disconnect set `livePort = null` and nothing ever called this again, so one
 * collected worker took the live feed for the life of the page.
 */
const LIVE_RETRY_MS = [2_000, 4_000, 8_000, 15_000, 30_000];
let liveRetries = 0;
let liveRetryTimer = null;

function scheduleLiveRetry() {
  if (liveRetryTimer) return;
  const wait = LIVE_RETRY_MS[Math.min(liveRetries, LIVE_RETRY_MS.length - 1)];
  liveRetries += 1;
  liveNote(`Retrying in ${wait / 1000}s`);
  liveRetryTimer = setTimeout(() => {
    liveRetryTimer = null;
    startLive();
  }, wait);
}

function startLive() {
  if (livePort) return;
  try {
    livePort = chrome.runtime.connect({ name: PORT_LIVE });
  } catch {
    // No worker to connect to. The poll is still there, and so is the retry.
    livePort = null;
    liveNote('No worker to connect to — polling');
    renderLiveMark('off');
    scheduleLiveRetry();
    return;
  }
  livePort.onMessage.addListener((event) => {
    if (event?.type === 'closed' || event?.type === 'error') {
      // Nothing is arriving any more, so the poll has to start again.
      lastLiveSignal = 0;
      liveRoom = null;
      liveNote(event.type === 'error'
        ? `Connection error${event.message ? `: ${event.message}` : ''}`
        : 'Connection closed');
      renderLiveMark('connecting');
      return;
    }
    /*
     * The one event that is not the agent's: the worker saying whether it
     * currently has a socket. Without it, "down" and "quiet" are the same
     * thing from here, and the panel would go on trusting a connection that
     * had gone — which is the whole failure this round is about, one level up.
     */
    if (event?.type === 'live') {
      lastLiveSignal = event.up ? Date.now() : 0;
      // A fresh connection is not in a room until the agent says so, however
      // many times this panel has asked.
      liveRoom = null;
      liveNote(event.up ? 'Socket open — joining this conversation' : 'Socket down — reconnecting');
      // Either way it is not live: `up: false` is between connections, and
      // `up: true` is connected and not yet in a room.
      renderLiveMark('connecting');
      // Something may have been said while there was no connection.
      if (event.up) syncOpenSession({ now: true });
      return;
    }
    // Anything at all is proof the connection is a connection.
    lastLiveSignal = Date.now();
    liveRetries = 0;
    // And this is the proof that it is a connection to anything. Until it
    // arrives the poll keeps running, which is the belt to the reconnect's
    // braces: one of the two has to notice, and neither relies on the other.
    if (event?.type === 'watching') {
      liveRoom = event.id ?? null;
      liveNote(liveRoom ? `Watching ${liveWhich(liveRoom)}` : 'Connected, watching nothing');
      renderLiveMark(socketAlive() ? 'live' : 'connecting');
      return;
    }
    renderLiveMark(socketAlive() ? 'live' : 'connecting');
    /*
     * Another device has started a turn in the conversation on screen. Its
     * question was saved before the turn began, so catching up shows it, and
     * picking the turn up streams the reply here as it is written.
     */
    if (event?.type === 'turn_started') {
      liveNote(`Another device started a turn in ${liveWhich(event.id)}`);
      if (event.id && event.id === session?.id && !port) {
        syncOpenSession({ now: true }).then(() => {
          if (!port && session?.id === event.id) reattachLiveTurn();
        });
      }
      return;
    }
    if (event?.type === 'session_compacting') {
      liveNote(`${event.compacting ? 'Compacting' : 'Finished compacting'} ${liveWhich(event.id)}`);
      noteCompacting(event.id, event.compacting, event);
      return;
    }
    if (event?.type === 'sessions_changed') {
      // Another device started or deleted a conversation (D258). The list is
      // read again; what is open stays open, unless it is the one deleted.
      liveNote(`Conversation ${event.change ?? 'changed'} elsewhere: ${liveWhich(event.id)}`);
      loadSessions();
      refreshManageSoon();
      return;
    }
    if (event?.type === 'activity') {
      // Any conversation's turn started or ended, its tasks changed, or its
      // agents did: Manage's business, whatever is open here. Another
      // conversation's agents changing may make it this one's parent, or not.
      refreshManageSoon();
      if (event.change === 'agents' && activeView === 'chat' && chatSection === 'agents') refreshAgentLinks();
      agentActivity(event);
      // A turn here starting or ending, or its agents changing, is Now's too.
      if (activeView === 'chat' && overviewOpen()) refreshOverviewNow();
      // And the picker's working dots, for every conversation (D310): a turn
      // starting in one that is not on screen used to show nothing here.
      if (event.change === 'turn') refreshTurnDotsSoon();
      // Memory changed somewhere (D399): long-term is every chat's, so the
      // Memory tab reads again whichever conversation it was.
      if (event.change === 'memory' && activeView === 'chat' && chatSection === 'memory') loadMemory();
      return;
    }
    if (event?.type === 'scheduler_changed') {
      // A task in the conversation on screen was added, edited, fired, or
      // finished sending. Read again only while the tab is showing: opening it
      // reads the list anyway.
      liveNote(`Scheduled tasks changed in ${liveWhich(event.id)}`);
      if (event.id && event.id === session?.id && chatSection === 'scheduler') loadScheduler();
      return;
    }
    if (event?.type === 'session_meta') {
      liveNote(`Title or model changed in ${liveWhich(event.id)}${liveAt(event.metaAt)}`);
      applySessionMeta(event);
      refreshManageSoon();
      return;
    }
    if (event?.type === 'session_changed') {
      liveNote(`Update to ${liveWhich(event.id)}${liveAt(event.at)}`);
      // Already holding that timecode: this is the announcement of a write
      // this panel made, or one it has caught up with since.
      if (isStamp(event.at) && transcriptStamps.get(event.id) === event.at) return;
      // Only the conversation on the screen. A change to one this panel is not
      // looking at is somebody else's business, and re-opening for it would
      // take the screen away from whoever is reading this one.
      if (event.id && event.id === session?.id) syncOpenSession({ now: true });
    }
  });
  livePort.onDisconnect.addListener(() => {
    livePort = null;
    lastLiveSignal = 0;
    liveRoom = null;
    liveNote('Line to the worker dropped — polling');
    renderLiveMark('off');
    // Back to the wire that has always worked — and back here shortly.
    scheduleLiveRetry();
  });
  liveNote('Connecting');
  renderLiveMark('connecting');
  livePort.postMessage({ type: 'start' });
}
startLive();

/**
 * The screen stays on while this panel is open (`display`). The worker takes
 * the hold when this port connects and drops back to a run's hold when it
 * disconnects — which closing the panel does. `awake` every 30 seconds keeps
 * the hold from expiring; a worker that died takes the port with it, so this
 * reconnects, and the new worker takes the hold again.
 */
const AWAKE_REFRESH_MS = 30_000;
const AWAKE_RETRY_MS = 2_000;
let awakePort = null;

function holdScreenAwake() {
  if (awakePort) return;
  try {
    awakePort = chrome.runtime.connect({ name: PORT_AWAKE });
  } catch {
    awakePort = null;
    setTimeout(holdScreenAwake, AWAKE_RETRY_MS);
    return;
  }
  const port = awakePort;
  const refresh = setInterval(() => {
    try {
      port.postMessage({ type: 'awake' });
    } catch {
      /* gone; onDisconnect reconnects */
    }
  }, AWAKE_REFRESH_MS);
  port.onDisconnect.addListener(() => {
    clearInterval(refresh);
    if (awakePort === port) awakePort = null;
    setTimeout(holdScreenAwake, AWAKE_RETRY_MS);
  });
}
holdScreenAwake();

/**
 * Somebody is at the panel.
 *
 * Three things follow from that, and none of them can be worked out from
 * inside this page: the port to the worker may be gone, the worker's socket
 * may be open and dead, and this screen may be behind. So presence is treated
 * as a reason to check all three — revive the port, forward the fact to the
 * worker that holds the socket, and catch the transcript up once.
 *
 * Throttled, because the signals include the mouse moving. One wake every few
 * seconds is the most any of this is worth, and it is far more often than the
 * cases it recovers from actually occur.
 */
const WAKE_EVERY_MS = 5_000;
let lastWake = 0;

function wakeLive({ force = false } = {}) {
  const now = Date.now();
  if (!force && now - lastWake < WAKE_EVERY_MS) return;
  lastWake = now;
  startLive();
  // Not awaited: the worker decides what to do with it, and this page has
  // nothing to say about the result. `send` answers a failure rather than
  // throwing one, so there is nothing here to catch either.
  send(MSG.LIVE_POKE, {});
  syncOpenSession({ now: true });
}

/*
 * What counts as somebody being there.
 *
 * The tab coming forward and the window taking focus are the deliberate ones,
 * and they are the case that was reported: two panels open, one of them
 * behind the other, and the one behind never catching up. The rest are the
 * accidental ones — a stray click, a key, a scroll, the mouse crossing the
 * panel — which are worth having precisely because they need no intent.
 *
 * All passive, all funnelling through one throttle.
 */
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) wakeLive({ force: true });
});
globalThis.addEventListener?.('focus', () => wakeLive({ force: true }));
for (const kind of ['pointerdown', 'keydown', 'wheel', 'mousemove']) {
  document.addEventListener(kind, (event) => {
    // The mark does all of this and more on its own press, and `pointerdown`
    // arrives first. Letting the wake fire would start a sync a beat early
    // and the press's own sync would find one already running and return
    // without doing anything — a refresh that reported on somebody else's
    // work. So the one control that supersedes the wake is exempt from it.
    if (event?.target?.closest?.('#liveMark')) return;
    wakeLive();
  }, { passive: true });
}

/**
 * The mark is a button, and this is what pressing it does.
 *
 * Everything a wake does, deliberately and in order, plus the one thing a
 * wake has no reason to: re-assert which conversation this client is
 * watching. That is the failure the mark was added to make visible, so it is
 * the failure the mark should be able to clear — a socket that is up and in
 * no room looks and behaves exactly like a working one from the page, and
 * asking again costs a frame.
 *
 * **It fixes what is broken and leaves what works alone.** `pokeLive`
 * replaces a socket that has gone silent and keeps one that has not, so a
 * press on a healthy connection is a re-watch and a catch-up, not a drop and
 * a rebuild. Pressing a control should not be able to make things worse than
 * not pressing it.
 *
 * Awaited throughout, and each step writes a line, because the balloon is
 * open under the pointer while this runs: the press is how you find out
 * *which* part is broken, and a refresh that reported only its verdict would
 * answer the same question the mark already answers.
 */
async function refreshLive() {
  // Pressed twice is pressed once. The steps are not idempotent — a second
  // poke can replace the socket the first one just opened.
  if (liveBusy) return;
  liveBusy = true;
  // The press counts as the wake, so releasing the mouse over the mark does
  // not immediately do half of this again.
  lastWake = Date.now();
  liveNote('Checking, by hand');
  renderLiveMark();
  try {
    // The port first: the two after it are messages to the worker, and a
    // worker Chrome has collected has to be woken before it can be asked.
    startLive();
    const poke = await send(MSG.LIVE_POKE, {});
    liveNote(poke?.ok ? `Socket: ${poke.data?.state ?? 'unknown'}` : `Socket: ${poke?.error ?? 'no answer'}`);
    if (session?.id) {
      const watch = await send(MSG.SESSION_WATCH, { id: session.id });
      liveNote(watch?.ok ? `Asked to watch ${liveWhich(session.id)}` : `Could not ask to watch: ${watch?.error ?? 'no answer'}`);
    }
    /*
     * The list of conversations as well (D259): titles, ones started or
     * deleted elsewhere, and which of them are working. A panel on the SSE
     * fallback hears none of that as it happens, and the press is the one
     * moment someone has asked for everything to be current. `loadSessions`
     * keeps the open conversation unless it is gone.
     */
    await refreshLiveTurns();
    await loadSessions();
    liveNote(`List: ${sessionList.length} conversation${sessionList.length === 1 ? '' : 's'}`);
    // This conversation's name, model and compaction, whatever was seen before (D449).
    const open = await refreshOpenMeta();
    if (open) liveNote(`Model: ${open.model}; compacting: ${open.compacting ? 'yes' : 'no'}`);
    // Last, so it reads the transcript after the connection has had its
    // chance to be repaired rather than before.
    await syncOpenSession({ now: true });
    // And this conversation's turn, as the agent has it (D309). A turn ended
    // here was holding the transcript still; read it again now that it is not.
    const turnState = reconcileOpenTurn();
    liveNote(`This conversation: ${turnState}`);
    if (turnState.startsWith('ended')) await syncOpenSession({ now: true });
    // Accounts copied into `.aida/subs/` or deleted there by hand (D495),
    // before the models are read, so a copied one is in the picker now.
    await rescanAccounts();
    // Then everything else on screen another device or the agent may have
    // moved: the models, this conversation's settings, commands its finished
    // turns left running, and whichever tab is showing (D309).
    liveNote(`Also read: ${(await refreshOnScreen()).join(', ') || 'nothing else showing'}`);
    // The bar under the conversation, drawn from all of the above: Compact or
    // Stop, Send and why it is off, the picker (D449).
    syncChatBar();
  } finally {
    liveBusy = false;
    // What it actually is now, not what it was before the press. `socketAlive`
    // wants both halves of the proof — heard from recently, *and* the agent
    // has confirmed the room — and the confirmation may still be in flight,
    // in which case the next frame moves the mark without another press.
    renderLiveMark(socketAlive() ? 'live' : livePort ? 'connecting' : 'off');
  }
}

/**
 * Ask the agent to look in `.aida/subs/` again (D495), for the mark's press.
 *
 * An account past the first is built when the agent starts or when it is
 * signed into here; a record copied in from another PC was neither, so its
 * card showed its ticks and the picker did not offer it. The agent now builds
 * what has a record and forgets what has none, and says which, for the
 * balloon. The model list is read straight after, by `refreshOnScreen`.
 */
async function rescanAccounts() {
  const res = await send(MSG.PROVIDERS_RESCAN, {});
  if (!res?.ok) {
    liveNote(`Accounts: could not look again: ${res?.error ?? 'no answer'}`);
    return;
  }
  const named = (list) => list.map((a) => `${a.handle} (${a.id})`).join(', ');
  const { added = [], dropped = [] } = res.data ?? {};
  const changes = [
    ...(added.length ? [`picked up ${named(added)}`] : []),
    ...(dropped.length ? [`dropped ${named(dropped)}`] : []),
  ];
  liveNote(`Accounts: ${changes.join('; ') || 'none new'}`);
}

/**
 * This conversation's name, model row and compaction as the agent has them
 * now (D449), for the mark's press.
 *
 * The transcript catch-up carries the same fields, but it is skipped while a
 * reply streams here, a save is in flight or the name is being typed — and
 * `applySessionMeta` drops anything not newer than a timecode already seen, so
 * a picker that went wrong under a seen timecode stayed wrong through every
 * press. Here the answer is applied without its timecode: the agent's word
 * wins, as the press asks. A model is only ever set here after the agent has
 * taken it (`applyChatModel`), so this cannot undo a pick still being saved.
 *
 * Returns `{ model, compacting }` for the balloon, or null.
 */
async function refreshOpenMeta() {
  const id = session?.id;
  if (!id) return null;
  const res = await send(MSG.SESSION_SYNC, { id });
  if (!res.ok || session?.id !== id) {
    if (!res.ok) liveNote(`Could not read this conversation: ${res.error ?? 'no answer'}`);
    return null;
  }
  const { metaAt, ...meta } = res.data ?? {};
  applySessionMeta({ ...meta, id });
  // Seen now, so a later frame for this same change is not applied twice.
  if (isStamp(metaAt) && !(metaStamps.get(id) >= metaAt)) metaStamps.set(id, metaAt);
  noteCompacting(id, res.data?.compacting === true);
  return {
    model: session.model ? `${session.provider ?? '?'} / ${session.model}` : 'none picked',
    compacting: res.data?.compacting === true,
  };
}

/**
 * The rest of what Refresh reads again (D309), each the same call that
 * opening it makes, so nothing here draws a second way:
 *
 * - the provider list — new models, their Fast and cache choices — and the
 *   model row and Agents' model lists built from it;
 * - this conversation's settings: instruction, skills, tools, memory, agents;
 * - commands its finished turns left running or waiting, re-attached once;
 * - the tab on screen: Scheduler, Agents, Overview, Skill, Tools, Memory,
 *   Settings, or Manage's lists. Settings and Tools also read who draws for
 *   this chat (D449), as opening them does.
 *
 * Returns what it read, for the mark's balloon.
 */
async function refreshOnScreen() {
  const read = [];
  await loadProviders();
  read.push('models');
  if (session?.id) {
    await refreshSessionSettings();
    read.push('settings');
    await resumeLiveRuns();
    read.push('commands');
  }
  if (activeView === 'manage') {
    await loadManage();
    read.push('Manage');
  } else if (activeView === 'chat') {
    switch (chatSection) {
      case 'scheduler': await loadScheduler(); break;
      case 'agents': renderAgents(); await refreshAgentLinks(); break;
      case 'overview': await refreshSentBody(); break;
      case 'skill': await loadSkills(); break;
      case 'tools': await loadSkills(); await loadChatMedia(); break;
      case 'settings': await loadChatMedia(); break;
      case 'memory': renderMemory(); break;
      default: break;
    }
    if (chatSection !== 'conversation') read.push(chatSection);
  }
  return read;
}

/**
 * Make what this panel draws of the open conversation's turn agree with the
 * agent (D309), from `liveTurns` as `refreshLiveTurns` just read it.
 *
 * - Drawn as running, and the agent has it running: nothing to do.
 * - Drawn as running, and the agent has it ended — or has another turn, or
 *   none: ended here. A Stop pressed on another device, or a stream that went
 *   quiet instead of closing, left this showing a turn that was over.
 * - Not drawn, and the agent has one running: picked up, as opening the
 *   conversation would.
 *
 * A turn still being sent — a port with no turn id yet — is left alone: the
 * agent has not named it, so there is nothing to compare.
 */
function reconcileOpenTurn() {
  const id = session?.id;
  if (!id) return 'no conversation open';
  const agent = liveTurns.get(id);
  const running = agent?.working === true;
  let ended = false;
  if (port && liveTurnId) {
    if (running && agent.id === liveTurnId) return 'running';
    endDrawnTurn?.();
    ended = true;
  } else if (port) {
    return 'sending';
  }
  if (!port && running) {
    attachLiveTurn();
    return 'running elsewhere, picked up';
  }
  return ended ? 'ended — it was still drawn as running' : 'idle';
}

el('liveMark')?.addEventListener('click', () => {
  // Not awaited and not caught: every step of it answers a failure rather
  // than throwing one, and the balloon is where the result belongs.
  refreshLive();
});

/**
 * The poll, which is the whole mechanism on SSE and silent on the socket.
 *
 * A connection that is being heard from does not need to be asked: the agent
 * says when the conversation moves, and anything else this would do is a
 * request every few seconds that can only answer "no". So while the heartbeat
 * is arriving, nothing here runs at all.
 *
 * It is not deleted, and the fallback is not a formality. The panel cannot
 * see the socket — the worker holds it — and a worker collected mid-session,
 * a sleeping laptop or a dropped connection all look exactly like a quiet
 * one. `socketAlive` expires on its own after three missed heartbeats, and
 * the poll resumes without anything having to notice.
 */
setInterval(() => {
  if (socketAlive()) return;
  syncOpenSession();
  // On the fallback nobody says a turn has started, so the poll asks (D310).
  pollOpenTurn().catch(() => {});
}, SYNC_EVERY_MS);

/**
 * The working dots, read again shortly after the agent says a turn started or
 * ended somewhere (D310) — once for a burst, since a turn's start and the
 * question written with it arrive together.
 */
let turnDotsTimer = null;
function refreshTurnDotsSoon() {
  clearTimeout(turnDotsTimer);
  turnDotsTimer = setTimeout(async () => {
    await refreshLiveTurns();
    renderSessionPicker();
  }, 150);
}

/**
 * The fallback's half of being told a conversation is busy (D310).
 *
 * On the socket, `turn_started` puts a turn running elsewhere on screen and
 * `activity` moves the dots. On the fallback neither arrives, so the poll
 * asks: the dots are read again, and a turn running in the conversation on
 * screen that this panel is not drawing is picked up — busy, with Stop.
 * Only one still running: `liveTurns` also holds lately finished turns, and
 * attaching one of those on every poll would redraw it every few seconds.
 * A turn this panel is drawing is left alone; its own stream says when it
 * ends.
 */
async function pollOpenTurn() {
  if (port) return;
  await refreshLiveTurns();
  renderSessionPicker();
  if (!port && session?.id && liveTurns.get(session.id)?.working) attachLiveTurn();
}

/**
 * Clear the working dot of a conversation whose turn ended while it was not
 * on screen (D257).
 *
 * The dot is `liveTurns`, and nothing re-read it while you were elsewhere:
 * the panel is only in the room of the conversation it shows, so a turn
 * ending in another one sent it nothing. The dot stayed until you opened that
 * conversation — which is when you would be told it had finished anyway.
 *
 * Asked only while some *other* conversation is marked working, so a panel
 * with nothing running elsewhere asks nothing.
 */
async function refreshOtherTurns() {
  const elsewhere = [...liveTurns].some(([id, t]) => t.working && id !== session?.id);
  if (!elsewhere) return false;
  await refreshLiveTurns();
  renderSessionPicker();
  return true;
}
setInterval(() => { refreshOtherTurns().catch(() => {}); }, 5_000);

el('chatSession')?.addEventListener('mousedown', () => setPickerOpen(true));
/*
 * Keyboard opens it too — Alt+Down, an arrow, or typing a letter — and there is
 * no mousedown then.
 *
 * This was a `focus` listener, which was wrong in a way only visible after
 * choosing something. Chrome's native popup takes focus while it is open and
 * hands it back to the `select` when it closes, so a *second* `focus` arrived
 * after `change` and re-expanded the row: the session you had just picked
 * would not show its name until you clicked somewhere else to dismiss it.
 * Keyed to the keys that actually open the list, nothing fires on the way out.
 */
el('chatSession')?.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' || event.key === 'Tab') return;
  setPickerOpen(true);
});
el('chatSession')?.addEventListener('blur', () => setPickerOpen(false));
/**
 * Choosing a conversation lets go of the picker at once (D255).
 *
 * The `select` keeps focus after a choice — that is the browser's behaviour,
 * not a bug — and a picker that still has focus is one arrow key away from
 * opening some other conversation. It used to hand focus to the name box
 * instead (D117), which only worked when the box was enabled: with a reply
 * running it is disabled, the hand-off gave up, and the dropdown kept the
 * focus. Now nothing takes it. Renaming is a click on the name.
 *
 * Before `openSession`, not after: a slow read must not leave the dropdown
 * holding focus for the length of it. Nothing is focused, so the guard in
 * `renderSessionPicker` that protects a name being typed has nothing to guard.
 */
/**
 * Switch, then hand focus to the name box: the dropdown has done its job, and
 * the box beside it is what you would change next about the conversation you
 * just opened.
 *
 * Focus alone holds nothing back. The sync and the settings refresh wait only
 * while a rename is being *typed* (`renamingSession`); before, they waited on
 * focus, and a box focused after every switch would have stopped the open
 * conversation updating until you clicked somewhere else.
 */
async function chooseSession(select) {
  select.blur();
  setPickerOpen(false);
  await openSession(select.value);
  el('sessionName')?.focus();
}

/**
 * Renew (D500), between the name and the arrow: a new upstream id for this
 * conversation, by its model's provider — Antigravity's trajectory id,
 * Codex's and an OpenAI key's prompt cache key, OpenRouter's session id
 * (D501, its key or an endpoint at its address). The agent decides which;
 * this map is only for the button's state and words, and a test holds it
 * equal to the agent's.
 */
const RENEWED_BY_TYPE = {
  antigravity: 'trajectoryId',
  'antigravity-cli': 'trajectoryId',
  // `agy`'s own conversation id (D514): renewed, the next turn starts a new one.
  agy: 'trajectoryId',
  codex: 'promptCacheKey',
  'codex-key': 'promptCacheKey',
  'openrouter-key': 'routerSessionId',
};
const RENEW_WORDS = {
  trajectoryId: 'Give this conversation a new trajectory id: Antigravity takes the next turn as the start of a new trajectory.',
  promptCacheKey: 'Give this conversation a new prompt cache key: the next turn starts a new cache, so it pays full price for its input once.',
  routerSessionId: 'Give this conversation a new OpenRouter session id: the next turn may go to another upstream, starting a new cache there.',
};
/** What Renew does on agy (D560). */
const RENEW_AGY_WORDS = 'Start a new agy conversation from the next turn: agy reads this conversation from a recap, and the old agy conversation is left as it is.';
let renewing = false;

/** The ids Renew draws for the chosen provider: its type's, and each its custom headers send (D527). */
function renewFields() {
  const item = providerCache.find((p) => p.name === selectedProvider);
  const fields = new Set();
  if (Object.hasOwn(RENEWED_BY_TYPE, item?.type ?? '')) fields.add(RENEWED_BY_TYPE[item.type]);
  else if (item?.openRouter === true) fields.add('routerSessionId');
  for (const key of item?.headerKeys ?? []) if (Object.hasOwn(RENEW_WORDS, key)) fields.add(key);
  return [...fields];
}

const renewField = () => renewFields()[0] ?? null;

/** What Renew does here: its type's sentence, or the ids its custom headers send. */
function renewWords(fields) {
  // agy (D560): no new id, a new agy conversation.
  if (providerCache.find((p) => p.name === selectedProvider)?.type === 'agy') return RENEW_AGY_WORDS;
  if (fields.length === 1 && !providerCache.find((p) => p.name === selectedProvider)?.headerKeys?.length) return RENEW_WORDS[fields[0]];
  return `Give this conversation a new ${fields.join(', ')}: sent from the next turn, in its custom headers${fields.length > 1 ? ' and wherever else they go' : ''}.`;
}

function syncRenew() {
  const button = el('sessionRenew');
  if (!button) return;
  const fields = renewFields();
  button.disabled = renewing || !session || !fields.length;
  button.title = !session ? ''
    : !selectedProvider ? 'Pick a model first: Renew gives a new id to the one its provider sends.'
      : !fields.length ? `${providerShown(selectedProvider)} sends no conversation id, so there is nothing to renew. Renew is for Antigravity (a new trajectory id), Codex or an OpenAI key (a new prompt cache key), OpenRouter (a new session id), and an endpoint whose custom headers send one.`
        : renewWords(fields);
}

el('sessionRenew')?.addEventListener('click', async () => {
  const button = el('sessionRenew');
  if (!session || !selectedProvider || !renewField()) return;
  renewing = true;
  syncRenew();
  const res = await send(MSG.SESSION_RENEW, { id: session.id, provider: selectedProvider });
  renewing = false;
  syncRenew();
  if (!res.ok) {
    notice(`Could not renew: ${explainReply(res)}`);
    return;
  }
  flash(button, 'Renewed');
});

el('sessionName')?.addEventListener('input', () => { renamingSession = true; });
el('sessionName')?.addEventListener('blur', () => { renamingSession = false; });
el('chatSession')?.addEventListener('change', (event) => chooseSession(event.target));

el('sessionName')?.addEventListener('change', renameSession);
el('sessionName')?.addEventListener('blur', renameSession);
el('sessionName')?.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') el('sessionName').blur();
  // Escape puts back what it was, rather than leaving a half-typed name that
  // the next blur would save.
  if (event.key === 'Escape') {
    el('sessionName').value = session?.title ?? '';
    el('sessionName').blur();
  }
});

el('sessionNew')?.addEventListener('click', () => newSession());
el('sessionDelete')?.addEventListener('click', () => askDeleteSession());
el('sessionDeleteCancel')?.addEventListener('click', closeDeleteConfirm);
el('sessionDeleteConfirmBtn')?.addEventListener('click', confirmDeleteSession);
// Escape is the other Cancel. Only while it is open, so this cannot swallow an
// Escape meant for the composer or the tab picker.
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (el('sessionDeleteConfirm')?.hidden !== false) return;
  event.preventDefault();
  closeDeleteConfirm();
});

/* ---------- API keys ---------- */

/**
 * Which provider the key dialog is editing. Null when it is closed.
 *
 * The key itself lives only in the input for as long as the dialog is open —
 * never in a module variable, never in `chrome.storage`, and it is cleared on
 * close so a reopened dialog cannot leak the last one typed.
 */
let keyTarget = null;

function openKeyDialog(name, item) {
  keyTarget = name;
  const modal = el('keyModal');
  el('keyModalName').textContent = `${name} — API key`;

  const source = item.key?.source;
  el('keyModalEnv').textContent = source === 'env'
    // Saving here would write a file the agent will not read, so say so before
    // it is typed rather than after it fails to take effect.
    ? 'An environment variable is set and takes precedence — a key saved here will not be used.'
    : (item.key?.present
      ? 'A key is stored. Typing a new one replaces it; Reset removes it.'
      : 'No key stored. Paste one, Test it, then Save.');

  el('keyInput').value = '';
  el('keyState').textContent = '';
  el('keyState').className = 'key-state';
  el('keyReset').disabled = source !== 'file';
  modal.hidden = false;
  el('keyInput').focus();
}

function closeKeyDialog() {
  // Clear before hiding: the value must not survive in the DOM of a hidden
  // dialog that a later reopen would reveal.
  el('keyInput').value = '';
  el('keyModal').hidden = true;
  keyTarget = null;
}

function keyState(text, kind = '') {
  const box = el('keyState');
  box.textContent = text;
  box.className = `key-state${kind ? ` is-${kind}` : ''}`;
}

el('keyCancel')?.addEventListener('click', closeKeyDialog);

/**
 * A vendor's rejection, in words.
 *
 * `detail` is whatever the endpoint returned, which is usually a JSON envelope
 * — Agnes answers a bad key with a Chinese-language body inside `error.message`
 * and a request id. Pasting that raw into the dialog is technically honest and
 * practically useless, so the message is unwrapped and the status is named.
 */
function keyFailure(res) {
  // Two shapes reach here. A 200 with `{ok:false}` arrives under `data`; any
  // non-2xx is thrown by the agent client and comes back flattened, with
  // `detail` at the top level. Reading only the first left the raw envelope on
  // screen for exactly the case this function exists for — a rejected key.
  const code = res.data?.code ?? res.error;
  let message = res.data?.detail ?? res.detail ?? '';
  try {
    const parsed = JSON.parse(message);
    message = parsed?.error?.message ?? parsed?.message ?? message;
  } catch { /* not JSON — use it as it came */ }

  if (code === 'http_401' || code === 'unauthorized' || code === 'http_403') {
    return `The vendor rejected this key.${message ? ` (${message})` : ''}`;
  }
  return message || explainReply(res);
}

el('keyTest')?.addEventListener('click', async () => {
  const key = el('keyInput').value.trim();
  if (!key) return keyState('Paste a key first.', 'bad');
  keyState('Testing…');
  const res = await send(MSG.TEST_KEY, { name: keyTarget, key });
  if (res.ok && res.data?.ok !== false) return keyState('The vendor accepted it.', 'ok');
  keyState(keyFailure(res), 'bad');
});

el('keySave')?.addEventListener('click', async () => {
  const key = el('keyInput').value.trim();
  if (!key) return keyState('Paste a key first.', 'bad');
  keyState('Saving…');
  const res = await send(MSG.SAVE_KEY, { name: keyTarget, key });
  if (!res.ok) return keyState(explainReply(res), 'bad');
  closeKeyDialog();
  loadProviders();
});

/* ---------- Models → API: add an endpoint (D251) ---------- */

/**
 * The form as the agent wants it. Numbers left empty are left out, so the
 * agent's own default (16,384 out, no stated context) applies rather than a
 * zero the form invented.
 */
function endpointFields() {
  const number = (id) => {
    const raw = el(id).value.trim();
    return raw === '' ? undefined : Number(raw);
  };
  return {
    // What it is shown as (D377). The id is made from it by the agent at Add,
    // and an edit names the id it changes separately.
    label: el('endpointName').value.trim(),
    baseUrl: el('endpointUrl').value.trim(),
    key: el('endpointKey').value.trim(),
    model: el('endpointModel').value.trim(),
    maxTokens: number('endpointMaxTokens'),
    contextTokens: number('endpointContext'),
    tools: el('endpointTools').checked,
    // As typed: the agent parses it and says what is wrong with it.
    headers: el('endpointHeaders').value.trim(),
  };
}

/**
 * The id an endpoint called `label` would get (D377): the agent's
 * `endpointIdFrom`, for the preview under the name. The agent makes the real
 * one at Add, against every name it knows; a test holds the two rules equal.
 */
function endpointIdPreview(label, taken = new Set()) {
  const slug = String(label ?? '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '')
    .slice(0, 40).replace(/-+$/, '');
  if (slug && !taken.has(slug)) return slug;
  const base = slug || 'endpoint';
  for (let n = slug ? 2 : 1; ; n += 1) {
    const suffix = `-${n}`;
    const id = `${base.slice(0, 40 - suffix.length).replace(/-+$/, '')}${suffix}`;
    if (!taken.has(id)) return id;
  }
}

/** The line under the name: the id it will get, or, when editing, the id it has. */
function paintEndpointId() {
  const line = el('endpointIdPreview');
  if (!line) return;
  if (endpointEditing) {
    line.textContent = `id: ${endpointEditing} · fixed`;
    return;
  }
  const label = el('endpointName').value.trim();
  line.textContent = label ? `id: ${endpointIdPreview(label, new Set(providerCache.map((p) => p.name)))}` : '';
}

function endpointState(text, kind = '') {
  const box = el('endpointState');
  box.textContent = text;
  box.className = `key-state${kind ? ` is-${kind}` : ''}`;
}

/**
 * The endpoint being edited, or null while adding (D253).
 *
 * One form for both: the fields are the same, and two dialogs would be two
 * places for them to drift apart. Editing takes away the key, which is changed
 * from its own chip like every other provider's. The name stays editable
 * (D377): it is only what the endpoint is shown as, and the id under it, which
 * the key file and everything bound to it go by, is fixed.
 */
let endpointEditing = null;

function endpointMode(editing) {
  endpointEditing = editing;
  el('endpointTitle').textContent = editing ? `Edit ${providerShown(editing)}` : 'Add an endpoint';
  const path = document.createElement('code');
  path.textContent = '/chat/completions';
  el('endpointCaption').replaceChildren(...(editing
    ? ['The key is not here — change it with the key chip. Test uses the stored one.']
    : ['Any OpenAI-compatible ', path, '. Test it, then Add.']));
  el('endpointKeyRow').hidden = Boolean(editing);
  el('endpointSave').textContent = editing ? 'Save' : 'Add';
}

function openEndpointDialog() {
  el('endpointForm').reset();
  endpointMode(null);
  paintEndpointId();
  endpointState('');
  el('endpointModal').hidden = false;
  el('endpointName').focus();
}

/** The same form, filled from what is stored. */
async function openEndpointEditor(name) {
  const res = await send(MSG.ENDPOINT_GET, { name });
  if (!res.ok) return notice(`Could not open ${name}: ${explainReply(res)}`);
  const d = res.data;
  el('endpointForm').reset();
  endpointMode(name);
  // One with no name yet is shown by its id, so the box starts with that.
  el('endpointName').value = d.label ?? d.name;
  el('endpointUrl').value = d.baseUrl;
  el('endpointModel').value = d.model;
  el('endpointMaxTokens').value = d.maxTokens ?? '';
  el('endpointContext').value = d.contextTokens ?? '';
  el('endpointTools').checked = d.tools !== false;
  el('endpointHeaders').value = d.headers ? JSON.stringify(d.headers, null, 2) : '';
  paintEndpointId();
  endpointState('');
  el('endpointModal').hidden = false;
  el('endpointName').focus();
}

function closeEndpointDialog() {
  // The key first, for the reason the key dialog clears its own: a hidden
  // dialog is still DOM, and a later open would show what was typed.
  el('endpointKey').value = '';
  el('endpointModal').hidden = true;
}

/** Missing fields, said before a request is spent on them. An edit has no key field. */
function endpointMissing(fields, editing = false) {
  const missing = [
    ['label', 'a name'], ['baseUrl', 'the API URL'], ['key', 'the API key'], ['model', 'the model'],
  ].filter(([k]) => !fields[k] && !(editing && k === 'key')).map(([, said]) => said);
  return missing.length ? `Enter ${missing.join(', ')}.` : null;
}

function endpointBusy(busy) {
  el('endpointTest').disabled = busy;
  el('endpointSave').disabled = busy;
}

async function testEndpointForm() {
  // An edit sends the id with no key, and the agent uses the one it has stored.
  const fields = endpointEditing ? { ...endpointFields(), name: endpointEditing } : endpointFields();
  // A test needs no name, so its absence is not held against it here.
  const missing = endpointMissing({ ...fields, label: fields.label || 'x' }, Boolean(endpointEditing));
  if (missing) return endpointState(missing, 'bad');
  endpointBusy(true);
  endpointState('Sending one short message…');
  const res = await send(MSG.ENDPOINT_TEST, fields);
  endpointBusy(false);
  if (!res.ok || res.data?.ok === false) return endpointState(keyFailure(res), 'bad');
  const d = res.data;
  const took = `${(d.ms / 1000).toFixed(1)} s`;
  if (d.truncated) {
    // A 200 with nothing said. The fix is a number, so name the number.
    return endpointState(`Reached in ${took}, but it ran out of tokens while reasoning and said nothing. Raise Max tokens.`, 'bad');
  }
  endpointState(`Answered in ${took}${d.reasoned ? ', after reasoning' : ''}: “${d.reply}”`, 'ok');
}

el('endpointAddBtn')?.addEventListener('click', openEndpointDialog);
el('endpointName')?.addEventListener('input', paintEndpointId);
el('endpointCancel')?.addEventListener('click', closeEndpointDialog);
el('endpointTest')?.addEventListener('click', testEndpointForm);
// Enter tests rather than adds: adding is the one that writes something.
el('endpointForm')?.addEventListener('submit', (event) => {
  event.preventDefault();
  testEndpointForm();
});

el('endpointSave')?.addEventListener('click', async () => {
  const editing = endpointEditing;
  const fields = editing ? { ...endpointFields(), name: editing } : endpointFields();
  const missing = endpointMissing(fields, Boolean(editing));
  if (missing) return endpointState(missing, 'bad');
  endpointBusy(true);
  endpointState(editing ? 'Saving…' : 'Adding…');
  const res = await send(editing ? MSG.ENDPOINT_UPDATE : MSG.ENDPOINT_ADD, fields);
  endpointBusy(false);
  if (!res.ok) return endpointState(keyFailure(res), 'bad');
  closeEndpointDialog();
  loadProviders();
});

el('keyReset')?.addEventListener('click', async () => {
  const button = el('keyReset');
  if (button.dataset.armed !== 'yes') {
    button.dataset.armed = 'yes';
    button.textContent = 'Confirm';
    return;
  }
  button.dataset.armed = '';
  button.textContent = 'Reset';
  const res = await send(MSG.CLEAR_KEY, { name: keyTarget });
  if (!res.ok) return keyState(explainReply(res), 'bad');
  closeKeyDialog();
  loadProviders();
});

/**
 * The controls a hosted model publishes. Thinking, and nothing else.
 *
 * **Reasoning effort used to be here and is now only in Chat**, beside the
 * composer that spends it. It was two controls asking one question from two
 * places, and they answered differently: this one set a provider-wide default
 * while Chat's sets the rung *this conversation* runs at
 * ([D188](../../SUMMARIZE.md#d188)). A setting you change on a tab that only
 * describes models, which then does not apply to the conversation you go back
 * to, is worse than no setting. The stored default survives — it is what seeds
 * a conversation that has never chosen — it just has no dial here any more.
 */
function optionsRow(name, options, modelId = null) {
  const row = document.createElement('div');
  row.className = 'weights-row';
  const note = document.createElement('span');
  note.className = 'weights-state';

  const save = async (fields, label) => {
    // `model` names the row this control belongs to, so a row can set its own
    // effort without the provider having to be switched to it first.
    const res = await send(MSG.SET_PROVIDER_OPTIONS, { name, model: modelId ?? undefined, ...fields });
    if (res.ok) {
      note.textContent = label;
      loadProviders();
    } else {
      showError(note, `Could not save: ${explainReply(res)}`);
    }
  };

  if (options.thinkingToggle) {
    const wrap = document.createElement('label');
    wrap.className = 'option-label';
    const box = document.createElement('input');
    box.type = 'checkbox';
    // Null means the vendor's own default rather than a choice made here, and
    // an unchecked box is the honest rendering of "not turned on".
    box.checked = options.enableThinking === true;
    box.addEventListener('change', () => save({ enableThinking: box.checked }, 'saved'));
    wrap.append(box, document.createTextNode('thinking'));
    row.append(wrap);
  }

  row.append(note);
  return row;
}

/**
 * Whether a provider has a key, and from where. Never the key itself.
 *
 * The chip *is* the control. It used to be a label on a row that was clickable
 * end to end, which made the row's other jobs unreachable — a model row is
 * also where you read its facts and select text out of it, and every one of
 * those gestures opened a modal instead. A button says where to press.
 */
function keyChip(item, name) {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'key-chip';
  if (!item.key?.present) {
    chip.textContent = 'no key';
    chip.classList.add('is-missing');
  } else {
    chip.textContent = item.key.source === 'env' ? 'key: env' : 'key: file';
  }
  chip.title = !item.key?.present
    ? `Set ${name}'s API key`
    : item.key.source === 'env'
      ? 'From the environment, which takes precedence over a stored key. Click to change.'
      : 'Stored in .aida/keys/. Click to change.';
  chip.setAttribute('aria-label', chip.title);
  chip.addEventListener('click', (event) => {
    // The row around it is a `<label>` now, so a click here would otherwise
    // toggle the model's tick on its way past. `preventDefault` is what stops
    // that — the label's activation is the click's *default action*, not
    // something further up the tree that `stopPropagation` alone would catch.
    event.preventDefault();
    event.stopPropagation();
    openKeyDialog(name, item);
  });
  return chip;
}

/**
 * Edit an added endpoint's URL, model, limits and tool calls (D253). The key
 * chip beside it is the way to its key. A chip for the same reason the key is
 * one: the row is a `<label>`, and a click must not tick the model on its way.
 */
function editChip(name, shown = name) {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'key-chip edit-chip';
  chip.textContent = 'edit';
  chip.title = `Edit ${shown}'s name, URL, model and limits`;
  chip.setAttribute('aria-label', chip.title);
  chip.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    openEndpointEditor(name);
  });
  return chip;
}

/** Local models run in the agent; everything else is somebody's API. */
const isLocal = (item) => item.type === 'local';

async function loadProviders({ answer = null } = {}) {
  // Whichever of these exist right now — the Models lists only once that view
  // has been built, and the Chat picker whenever Chat has been opened.
  const lists = [
    { el: el('localModels'), keep: isLocal, empty: 'No local models configured.' },
    {
      el: el('apiModels'),
      // A subscription is not an API provider — it has no key and its own tab —
      // so it is kept out of this list even though it is `!isLocal`.
      // Nor is a key from Model → Keys (D379), which is drawn on its own tab.
      keep: (item) => !isLocal(item) && !SUB_TYPES.has(item.type) && !KEY_TYPES.has(item.type),
      empty: 'No API providers configured. Set a key in the agent’s environment and restart it.',
    },
  ].filter((list) => list.el);

  // Only on the first paint. This runs once a second while a model loads or
  // downloads, and blanking a populated list every tick makes the rows flicker
  // and throws away focus mid-interaction.
  for (const list of lists) {
    if (!list.el.childElementCount) list.el.textContent = 'Loading providers…';
  }

  // Asked for already, beside the conversation, on entering Chat (D482).
  const res = await (answer ?? send(MSG.PROVIDERS));
  // Whatever came back, Send stops saying it is loading: a failure is said here.
  const first = !providersRead;
  providersRead = true;
  if (!res.ok || !res.data?.providers) {
    for (const list of lists) showError(list.el, `Could not load providers: ${explainReply(res)}`);
    if (first) syncChatBar();
    return;
  }

  // `/providers` returns an **array**. This read it as an object keyed by
  // provider name, so `Object.keys` handed back array indices: every provider
  // was listed as "0", and selecting one stored "0" as the chosen provider —
  // a name the agent would reject. It went unseen because the Chat tab that
  // shows this list had no button and could not be opened.
  const configured = res.data.providers;
  defaultProvider = configured.find((p) => p.isDefault)?.name ?? defaultProvider;
  providerCache = configured;

  for (const list of lists) {
    list.el.innerHTML = '';
    const mine = configured.filter(list.keep);
    if (mine.length === 0) {
      list.el.textContent = list.empty;
      continue;
    }
    for (const item of mine) providerRow(list.el, item);
  }

  renderChatModels(configured);
  // An agent's model is picked from the same list, and so is a Chat List row's.
  if (chatSection === 'agents') renderAgents();
  if (activeView === 'manage') renderManage();
}

/* ---------- Chat: which model answers ---------- */

/**
 * The last provider list read from the agent, so the Chat picker can be
 * rebuilt without another round trip.
 */
let providerCache = [];
/** Whether a provider list has been answered yet: Send says Loading until then (D482). */
let providersRead = false;

/**
 * Provider types that are subscriptions rather than metered APIs.
 *
 * A set rather than one `=== 'antigravity'`, so the next subscription is a word
 * here instead of a silent mislabel: an unlisted one reads as `api`, which is
 * the wrong answer about how it is paid for and looks like nothing is broken.
 */
// `agy` (D520): Google's own Antigravity CLI, run by AIDA on this PC — a
// subscription, paid for already, not an API.
const SUB_TYPES = new Set(['antigravity', 'antigravity-cli', 'codex', 'claude', 'agy']);

/** Provider types that are keys from Model → Keys: OpenAI's (D379) and Google's (D380). */
const KEY_TYPES = new Set(['codex-key', 'gemini-key', 'openrouter-key']);

/** The subscription an account belongs to: `claude-2` → `claude` (D344). */
function subTypeOf(id) {
  return String(id ?? '').replace(/-[2-9]$/, '');
}

/**
 * A subscription provider as the picker names it: its type, and its handle
 * once the type has a second account (D344) — `claude #m2`. With one account
 * the handle says nothing, and every label would carry it.
 */
function subProviderName(item, providers) {
  const type = item.type ?? subTypeOf(item.name);
  // `agy` is named for whose subscription it is (D520): Antigravity's, through
  // agy. One account only, so no handle.
  if (type === 'agy') return 'antigravity-agy';
  const accounts = providers.filter((p) => p.type === type && p.ok !== false && p.connected !== false).length;
  return accounts > 1 && item.handle ? `${type} ${item.handle}` : item.name;
}

/**
 * A model named the way OpenRouter already names one: `vendor/model`.
 *
 * The maker belongs *with* the model rather than in a column of its own, because
 * the two are one fact — `google/gemini-3.8-flash-high` is the model's name, and
 * splitting it put half the name two columns away from the other half.
 *
 * An id that already carries its vendor is left alone. OpenRouter's ids are
 * `openai/gpt-5.6-luna` as they stand, and prefixing the vendor a second time
 * would read `openai/openai/gpt-5.6-luna`. Where nothing knows the maker, the
 * bare id is the whole answer — better than a guessed prefix.
 */
function vendorModel(vendor, id) {
  if (!id) return null;
  if (String(id).includes('/')) return id;
  return vendor ? `${vendor}/${id}` : id;
}

/**
 * Every model that could answer, local and hosted alike, as one flat list.
 *
 * Named `type · provider · vendor/model` — three questions, three columns. How
 * the turn is paid for (`local`, `api`, `subs`), whose connection carries it,
 * and which model it is. The middle column is the *provider*, not the maker:
 * two providers can offer the same model, and which one answers decides the
 * key, the quota and the bill.
 *
 * **A local model has no middle column**, because it has nothing to put there:
 * its provider carries exactly one model and is named after it, so the column
 * would read `qwen3.5-0.8b · unsloth/Qwen3.5-0.8B` — the same word twice, in
 * two cases. A column that is always a restatement of its neighbour is not a
 * column.
 */
function chatChoices(providers, { disabled = false } = {}) {
  const choices = [];
  for (const item of providers) {
    if (item.ok === false) continue;
    // An account switched off on its card (D496) is not offered, and answers
    // nothing (D550). `disabled: true` lists it too, for `unofferedNote` to
    // tell a disabled account's model (it comes back when enabled) from one gone.
    if (item.enabled === false && !disabled) continue;
    // A subscription that is not signed in offers nothing, even though it still
    // reports a model: the provider falls back to a hard-coded id when nothing
    // is ticked, so without this a signed-out Claude appeared in the list as a
    // choice whose only possible answer is `not_connected`.
    if (item.connected === false) continue;
    // What a local or API provider has ticked on the Models tab. A subscription
    // has no `selected` here — its provider already filters on its own tick
    // list — so `null` means "this one does not answer the question".
    const ticked = Array.isArray(item.selected) ? new Set(item.selected) : null;
    if (item.type === 'local') {
      // Untiled, it is not offered. Unlike a subscription there is no seeding,
      // so a fresh install has an empty picker until something is ticked —
      // which is the point: the alternative filled it with every model in the
      // catalog, keyed or not.
      if (ticked && !ticked.has(item.model)) continue;
      choices.push({
        provider: item.name,
        model: item.model,
        label: ['local', vendorModel(item.meta?.vendor, item.model ?? item.name)]
          .filter(Boolean).join(' · '),
      });
      continue;
    }
    // A hosted provider contributes one option per model it offers, so
    // switching model and switching provider are the same gesture. A
    // subscription with nothing ticked, or a provider with no model at all,
    // contributes nothing rather than an option pointing at `null` — which a
    // subscription hits every time it is listed but not yet chosen from.
    const models = item.models?.length
      ? item.models
      : (item.model ? [{ id: item.model }] : []);
    // Where it runs, so the option says whether a turn costs money and whether
    // anything leaves the machine. A subscription is its own kind: it is paid
    // for already, which is the distinction `api` fails to draw.
    // A key from Model → Keys is billed to its API organization (D379).
    const kind = SUB_TYPES.has(item.type) ? 'subs' : (KEY_TYPES.has(item.type) ? 'key' : 'api');
    const who = kind === 'subs' ? subProviderName(item, providers) : (item.label || item.name);
    for (const entry of models) {
      const id = entry.id ?? entry;
      if (ticked && !ticked.has(id)) continue;
      choices.push({
        provider: item.name,
        model: id,
        label: [kind, who, vendorModel(entry.vendor, id)].filter(Boolean).join(' · '),
      });
    }
  }
  return choices;
}

/** `provider::model` — one value the <select> can carry for both halves. */
const choiceKey = (choice) => `${choice.provider}::${choice.model}`;

/**
 * What this conversation is bound to, or null if it is bound to nothing.
 *
 * No fallback. It used to fall back to the default provider and then to
 * whatever was first, which is right for a panel-wide setting and wrong for a
 * conversation: the binding is a statement about *this* conversation, and
 * quietly answering as something else is the failure the whole change is
 * against ([D188](../../SUMMARIZE.md#d188)).
 */
function boundChoiceKey() {
  if (!selectedProvider || !selectedModel) return null;
  return choiceKey({ provider: selectedProvider, model: selectedModel });
}

/**
 * Whether the bound model is one that could actually answer right now.
 *
 * A binding outlives the thing it names: a model is un-ticked on the Subs tab,
 * a subscription is signed out, a key is removed. The conversation goes on
 * naming it — losing the binding would be losing the record of a choice — and
 * the composer refuses until another is picked.
 */
function boundIsAvailable(providers) {
  const key = boundChoiceKey();
  // Offered only (D550): a model on an account switched off on its card answers
  // nothing, a conversation already on it included.
  return Boolean(key) && chatChoices(providers).some((c) => choiceKey(c) === key);
}

/**
 * Why Compact can't write a summary with the bound model, or null when it can
 * (D549). A model on a switched-off account (D496) writes no summary, as it
 * answers no turn (D550); nor does a model that is gone.
 */
function compactModelRefusal(providers = providerCache ?? []) {
  const key = boundChoiceKey();
  if (!key || chatChoices(providers).some((c) => choiceKey(c) === key)) return null;
  const off = unofferedNote(key, providers) === ' — disabled';
  return `${displayChoiceLabel(key)} ${off ? 'is on an account switched off on its card' : 'is not available'}, so it writes no summary. Choose another model to compact.`;
}

/**
 * What a binding that is not on offer is called beside its name: a disabled
 * account's model (D496) is still there, switched off until its account is
 * enabled again (it answers nothing meanwhile, D550); anything else is gone.
 */
function unofferedNote(key, providers = providerCache ?? []) {
  return chatChoices(providers, { disabled: true }).some((c) => choiceKey(c) === key) ? ' — disabled' : ' — unavailable';
}

function renderChatModels(providers) {
  const select = el('chatModel');
  if (!select) return;

  const choices = chatChoices(providers);
  const current = boundChoiceKey();
  select.innerHTML = '';

  // Unbound: an empty picker that says so, rather than one silently resting on
  // a model nobody chose. This is the first-run state, and the state a
  // conversation started before bindings existed is in.
  if (!current) {
    const placeholder = new Option('Pick a model…', '');
    placeholder.selected = true;
    select.append(placeholder);
  } else if (!choices.some((c) => choiceKey(c) === current)) {
    // Bound to something that is not on offer. Shown, named, and selected, so
    // the bar says which model this conversation wants rather than appearing to
    // rest on a different one.
    const gone = new Option(`${displayChoiceLabel(current)}${unofferedNote(current, providers)}`, current);
    gone.selected = true;
    select.append(gone);
  }

  for (const choice of choices) {
    const option = new Option(choice.label, choiceKey(choice));
    option.selected = choiceKey(choice) === current;
    select.append(option);
  }
  appliedChoice = current;
  renderChatEffort(providers);
  syncChatModelButtons();
  // On first paint too, so the limit is on screen before the first turn
  // rather than only after one.
  if (current) {
    const [provider, model] = current.split('::');
    renderContextLimit(provider, model);
  }
  syncChatBar();
}

/** `provider::model` read back out for a choice nothing offers any more. */
function displayChoiceLabel(key) {
  const [provider, model] = String(key).split('::');
  // A removed account (D344) is named by its handle, as it was in the list.
  const type = subTypeOf(provider);
  const who = type !== provider && SUB_TYPES.has(type) ? `${type} #m${provider.slice(type.length + 1)}` : providerShown(provider);
  return `${who} · ${model}`;
}

/**
 * The name a provider is shown by: an endpoint's label where it has one, and
 * otherwise its id (D377). Read when drawn, so a rename reaches every place at
 * the next draw. A removed endpoint is no longer listed, and is its id again.
 */
function providerShown(name) {
  return providerCache.find((p) => p.name === name)?.label || (name === 'agy' ? 'antigravity-agy' : name);
}

/**
 * A model named for a tooltip: `codex #m1 · gpt-6.1-sol`. A conversation bound
 * to a provider alone answers with that provider's current model, so that is
 * the one named.
 */
function modelTitle(provider, model) {
  const named = model ?? providerCache.find((p) => p.name === provider)?.model ?? null;
  return named ? displayChoiceLabel(`${provider}::${named}`) : displayChoiceLabel(`${provider}::`).replace(/ · $/, '');
}

/** What a select shows, in full: the text of its chosen option. */
function chosenText(select) {
  return [...select.children].find((o) => o.value === select.value)?.textContent ?? '';
}

/**
 * A tooltip read when the pointer arrives rather than when the row was drawn.
 * What it names can change without a redraw (a rename, another device binding
 * another model), so it is written now and again on each hover.
 */
function hoverTitle(element, text) {
  element.title = text();
  element.addEventListener('pointerenter', () => { element.title = text(); });
}

/** What is actually in force, against which a pending change is measured. */
let appliedChoice = null;

function syncChatModelButtons() {
  const select = el('chatModel');
  const effort = el('chatModelEffort');
  // Either half is a pending change: the row is one decision with two controls,
  // and an Apply that only watched the model left a changed rung unsaveable.
  const tier = el('chatModelFast');
  const cache = el('chatModelCache');
  const changed = (Boolean(select?.value) && select.value !== appliedChoice)
    || (Boolean(effort?.value) && !effort.disabled && effort.value !== appliedEffort)
    || (Boolean(tier) && !tier.hidden && (tier.value === 'priority') !== appliedFast)
    || (Boolean(cache) && !cache.hidden && (cache.value === '1h') !== appliedCacheHour);
  el('chatModelApply').disabled = !changed;
  el('chatModelCancel').disabled = !changed;
}

/** The rung actually in force, against which a pending change is measured. */
let appliedEffort = null;
/** Codex's Fast mode as this conversation has it (D277). */
let appliedFast = false;
/** Whether this conversation has Claude's hour-long cache (D306). */
let appliedCacheHour = false;

/**
 * Apply the picker to *this conversation*.
 *
 * Nothing is pointed anywhere globally any more. It used to `PUT
 * /providers/:name/model`, which changed one shared object every session and
 * every window read — so opening an old conversation silently re-pointed it,
 * and a switch made while a turn was running moved that turn's later rounds.
 * The choice is written to the session record instead, and the turn carries it
 * ([D188](../../SUMMARIZE.md#d188)).
 */
async function applyChatModel() {
  const select = el('chatModel');
  if (!select?.value || !session) return;
  const [provider, model] = select.value.split('::');
  const effortSelect = el('chatModelEffort');
  const effort = effortSelect && !effortSelect.disabled ? effortSelect.value : null;
  // Only where it is offered; switching to a model without it turns it off.
  const tier = el('chatModelFast');
  const fast = Boolean(tier) && !tier.hidden && tier.value === 'priority';
  // Likewise the cache length: a provider without it goes back to five minutes.
  const cacheSelect = el('chatModelCache');
  const cacheTtl = cacheSelect && !cacheSelect.hidden && cacheSelect.value === '1h' ? '1h' : null;
  el('chatModelApply').disabled = true;
  el('chatModelCancel').disabled = true;

  const res = await send(MSG.SESSION_PATCH, { id: session.id, provider, model, effort, fast, cacheTtl });
  if (!res.ok) {
    notice(`Could not set the model: ${explainReply(res)}`);
    syncChatModelButtons();
    return;
  }

  selectedProvider = provider;
  selectedModel = model;
  appliedEffort = effort;
  appliedFast = fast;
  appliedCacheHour = cacheTtl === '1h';
  session.cacheTtl = cacheTtl;
  session.provider = provider;
  session.model = model;
  session.effort = effort;
  session.fast = fast;
  // The seed for the next New, which is the one thing about a model choice that
  // is still panel-wide. Kept apart from the binding on purpose: this is "what
  // you were last using", not "what this conversation is".
  lastModelChoice = { provider, model, effort };
  await setSettings({ lastModelChoice });
  appliedChoice = select.value;
  renderContextLimit(provider, model);
  syncChatModelButtons();
  // Whether an attachment can be used is a property of the model, so changing
  // the model changes it. Without this the bar keeps yesterday's answer: an
  // image attached to a model that could see it stays quietly attached after a
  // switch to one that cannot, and the first sign is a reply about a picture
  // nobody sent.
  updateAttachmentUI();
  // A different model can qualify for different skills, so the body that
  // would be sent is not the same body it was a moment ago.
  afterTick();
  // Send was refusing while this conversation was unbound, or bound to
  // something no longer offered. It is neither now.
  syncChatBar();
}

el('chatModel')?.addEventListener('change', () => {
  // A different model has different rungs, and may have none at all, so the
  // effort control is rebuilt rather than left showing the last model's list.
  // The rung on show goes with it when the new model offers it (D369).
  renderChatEffort(providerCache, { carry: shownEffort() });
  syncChatModelButtons();
});
el('chatModelEffort')?.addEventListener('change', syncChatModelButtons);
el('chatModelFast')?.addEventListener('change', syncChatModelButtons);
el('chatModelCache')?.addEventListener('change', syncChatModelButtons);
el('chatModelApply')?.addEventListener('click', applyChatModel);
el('chatModelCancel')?.addEventListener('click', () => {
  const select = el('chatModel');
  if (appliedChoice) select.value = appliedChoice;
  renderChatEffort(providerCache);
  syncChatModelButtons();
});

/**
 * The effort rungs the chosen model offers, and the one in force.
 *
 * Two storage shapes answer the same question. A subscription carries one rung
 * for the whole subscription — that is what the wire has, one setting per
 * account — while an api provider carries one per model, because Luna offers
 * six rungs and Gemini three and a shared value would claim a level the model
 * does not have. Reading is uniform because both publish `options`.
 *
 * Both are now only the *default*, for a conversation that has not chosen. What
 * this conversation runs at is on its session record and rides in the turn, the
 * same as the model it is bound to ([D188](../../SUMMARIZE.md#d188)).
 *
 * Anything with no rungs to offer — a local model, an api model whose catalog
 * declares none, Antigravity whose request body has no effort field at all —
 * answers `['none']`, and the control is disabled rather than removed so the
 * row does not reflow as you move down the list.
 */
function effortOptionsFor(providers, provider, model) {
  const item = providers.find((p) => p.name === provider);
  if (!item) return { efforts: ['none'], effort: 'none', disabled: true };

  if (SUB_TYPES.has(item.type)) {
    const efforts = item.options?.efforts?.length ? item.options.efforts : ['none'];
    // A model with a rung of its own (D533) shows it, and says so: it is the
    // one a turn on that model sends when the conversation chose none.
    const own = item.options?.byModel?.[model]?.effort ?? null;
    return {
      efforts,
      effort: own ?? item.options?.effort ?? efforts[0],
      disabled: efforts.length < 2,
      ...(own ? { own: true } : {}),
    };
  }

  const per = item.options?.byModel?.[model] ?? (model === item.model ? item.options : null);
  const efforts = per?.efforts?.length ? per.efforts : null;
  if (!efforts) return { efforts: ['none'], effort: 'none', disabled: true };
  return { efforts, effort: per.effort ?? efforts[0], disabled: false };
}

/** The rung the effort control shows, or null when it is greyed out: no rung was chosen. */
function shownEffort() {
  const select = el('chatModelEffort');
  return select && !select.disabled && select.value ? select.value : null;
}

/**
 * Draw the effort control for whichever choice the model select is showing.
 *
 * `carry` is the rung on show before the model was changed (D369): kept when
 * the new model offers it, so switching model no longer resets the rung to
 * the new model's default. A rung the new model lacks falls back to that
 * default, and so does a subscription model with a rung of its own (D533). Not the rung in force, so `appliedEffort` is left alone: Apply
 * still sees what changed.
 */
function renderChatEffort(providers, { carry = null } = {}) {
  const select = el('chatModelEffort');
  const choice = el('chatModel')?.value;
  if (!select) return;
  if (!choice) {
    select.innerHTML = '';
    select.append(new Option('none', 'none'));
    select.disabled = true;
    appliedEffort = 'none';
    renderChatFast(providers, null, null);
    renderChatCache(providers, null, null);
    return;
  }

  const [provider, model] = choice.split('::');
  const offered = effortOptionsFor(providers, provider, model);
  const { efforts, disabled } = offered;
  // This conversation's own rung wins, when it has one. What the provider
  // stores is the default for a conversation that never chose — and it is
  // shared, so reading it here would show one session another's rung.
  // The run's rung is held until Apply or the next compaction while the
  // conversation is on this model (D464); the picker is free and shows the
  // rung chosen, which is held until then (D471).
  const held = heldRun();
  const run = held && session.provider === provider && session.model === model ? held : null;
  // A model with a rung of its own (D533) takes it over the one carried.
  const effort = carry && efforts.includes(carry) && !offered.own
    ? carry
    : (session?.effort && session.provider === provider && session.model === model
      ? session.effort
      : run?.effort ?? offered.effort);
  select.innerHTML = '';
  // A stored rung the model does not offer is shown rather than silently
  // replaced — the same treatment the api provider's own row gives it, because
  // a value that quietly becomes something else is the harder bug to see.
  if (effort && !efforts.includes(effort)) {
    const odd = new Option(`${effort} (not offered)`, effort);
    odd.selected = true;
    select.append(odd);
  }
  for (const rung of efforts) {
    const option = new Option(rung, rung);
    option.selected = rung === effort;
    select.append(option);
  }
  select.disabled = disabled;
  select.title = disabled
    ? 'This model has no reasoning effort to set'
    : run?.effort && run.effort !== select.value
      ? `Reasoning effort for ${model}: ${select.value} is held until you press Apply in Overview (or the next compaction); messages go at ${run.effort} until then, so the cache holds`
      : `Reasoning effort for ${model}`;
  if (!carry) appliedEffort = select.value;
  renderChatFast(providers, provider, model);
  renderChatCache(providers, provider, model);
}

/**
 * Codex's service tier, a dropdown beside the rung, shown only for a model the
 * backend offers at its priority tier (D277). x1.0 sends no `service_tier`;
 * x1.5 sends "priority" (D281). It reads x1.5 when this conversation has it on
 * and is bound to this model — a switch of model is a new decision, as it is
 * for the rung. Stored as the conversation's `fast`, as before.
 */
function renderChatFast(providers, provider, model) {
  const tier = el('chatModelFast');
  if (!tier) return;
  const item = providers.find((p) => p.name === provider);
  const offered = Array.isArray(item?.options?.fastModels) && item.options.fastModels.includes(model);
  tier.hidden = !offered;
  const on = offered && session?.fast === true && session.provider === provider && session.model === model;
  tier.value = on ? 'priority' : '';
  appliedFast = on;
}

/**
 * Claude's prompt-cache length, a dropdown beside the rung, shown only for a
 * model the provider offers the hour on (D306, D326): its `cacheTtlModels`,
 * or every model when it lists none. 5m sends no `ttl`; 1h sends
 * `ttl: "1h"`. Reads 1h when this conversation has it and is bound to this
 * provider. Stored as the conversation's `cacheTtl`.
 */
function renderChatCache(providers, provider, model) {
  const cache = el('chatModelCache');
  if (!cache) return;
  const item = providers.find((p) => p.name === provider);
  const models = item?.options?.cacheTtlModels;
  const offered = Array.isArray(item?.options?.cacheTtls) && item.options.cacheTtls.includes('1h')
    && (!Array.isArray(models) || models.includes(model));
  cache.hidden = !offered;
  const on = offered && session?.cacheTtl === '1h' && session.provider === provider;
  cache.value = on ? '1h' : '';
  appliedCacheHour = on;
}

/* ---------- Chat: the instructions the model is given ---------- */

/**
 * The default system prompt.
 *
 * Short on purpose: the smallest model here is 230M, and every sentence of
 * preamble is context it does not spend on the question. Skills append their
 * own text after this, server-side.
 */
const DEFAULT_INSTRUCTIONS =
  'You are AIDA, a concise assistant running on the user\'s own machine. '
  + 'Answer directly. If a tool is available and the question is about this machine, '
  + 'call the tool and answer from what it returns rather than guessing.';

let instructions = DEFAULT_INSTRUCTIONS;

/**
 * A summary standing in front of the messages it covers.
 *
 * The working copy of the newest compaction's result — the record of it lives
 * in `compactions`, and this is the text the conversation is actually running
 * on, which an edit under Memory can change without rewriting history.
 *
 * Carried in the **system** text rather than faked as a turn in the history.
 * Inventing an assistant message that nobody said would put words in the
 * model's mouth in a transcript the user can read; and because the Instruction
 * block shows exactly what is sent, a summary added here is visible rather
 * than hidden ([D76](../../SUMMARIZE.md#d76)).
 */
let conversationSummary = '';

/**
 * The instruction, and only the instruction.
 *
 * The compaction summary used to be appended here. It is not any more: the
 * same text is the session's short-term memory, and the agent adds *that* to
 * the system prompt. Sending it from both ends would put "Conversation so far"
 * into the request twice — once from a copy the panel holds and once from the
 * store — and the two would drift the moment either was edited.
 */
function systemForTurn() {
  return instructions.trim();
}

function renderInstructions() {
  const box = el('instructionsText');
  if (!box) return;
  box.value = instructions;
  const custom = instructions.trim() !== DEFAULT_INSTRUCTIONS.trim();
  el('instructionsState').textContent = custom ? 'edited' : 'default';
  el('instructionsHint').textContent = `${instructions.trim().length} characters of your own`;
}

/**
 * The whole body a turn would send, asked of the agent rather than assembled
 * here.
 *
 * Which skills apply depends on the provider's capabilities and on config,
 * both of which live in the agent. Composing a second version in the panel
 * would produce a preview that drifts from the real request — and a preview
 * that lies about what was sent is worse than no preview.
 */
let previewTimer = null;

/**
 * The agent's half of the answer, kept between renders.
 *
 * The system block costs a round trip and changes only when the instruction,
 * the skills, the memory or the model change. The conversation and the draft
 * change on every keystroke and are already here. Caching the first lets the
 * second redraw at typing speed without asking the agent to recompose a
 * prompt that has not moved.
 */
let lastPreview = null;

/**
 * Which way Overview is showing the request.
 *
 * Rendered first. The pane is opened to find out what the model is about to
 * be handed, and what it is handed is markdown — a skill written as a table
 * is a table to the model, whatever the bytes look like. Source is one click
 * away and remains the authority: this pane's whole job is to say what
 * exactly goes out, and a rendering is one reading of that rather than the
 * thing itself.
 */
let sentRendered = true;
/**
 * What the pane last composed, in both forms.
 *
 * Held so the switch is a repaint rather than a round trip: the system half
 * costs a request to the agent, and asking for it again to draw the same text
 * a second way would make a view toggle cost what a model change costs.
 */
let sentSource = '';
let sentBlocks = [];

async function refreshSentBody() {
  const pre = el('sentText');
  if (!pre) return;
  // Every reason to recompose the request — another conversation opened, its
  // agents or model changed — is a reason to read Now and Agents again.
  refreshOverviewNow();
  const provider = selectedProvider ?? defaultProvider;
  if (!provider) {
    lastPreview = null;
    pre.textContent = 'No provider selected.';
    return;
  }

  const res = await send(MSG.CHAT_PREVIEW, {
    provider,
    // The conversation's model, when it is bound to this provider. Without it
    // the agent composed the preview for whatever the provider was pointed at,
    // so a skill's context floor was measured against the wrong model.
    model: selectedProvider && provider === selectedProvider ? selectedModel ?? undefined : undefined,
    // And its rung, the same value a turn sends. Without it the agent described
    // the subscription's stored rung — Overview read `medium` on a conversation
    // set to `max` — or, on an OpenAI-compatible endpoint, none at all.
    effort: selectedProvider && provider === selectedProvider ? appliedEffort ?? undefined : undefined,
    system: systemForTurn() || undefined,
    // Named, so the preview is composed with this conversation's memory and
    // its chosen skills — a preview of somebody else's turn is worse than none.
    sessionId: session?.id,
  });
  if (!res.ok) {
    lastPreview = null;
    showError(pre, `Could not read what would be sent: ${explainReply(res)}`);
    el('sentSize').textContent = '';
    el('sentTools').hidden = true;
    return;
  }

  lastPreview = res.data;
  /*
   * The run as the next message would find it (D469). A tick, an agent or
   * another model makes the next message start a new run, and it takes the
   * rung chosen then: the picker is free, and nothing waits for Apply. Ticked
   * back, the run is held again, and so is its rung.
   */
  if (session?.id && lastPreview.sessionId === session.id) {
    const was = heldRun();
    // Kept apart from `session`: a save's or a read's answer carries the run
    // of the head the agent has stored, which a tick has not yet replaced.
    previewRun = { id: session.id, run: lastPreview.cacheRun ?? null };
    if (JSON.stringify(was) !== JSON.stringify(heldRun())) renderChatEffort(providerCache, { carry: shownEffort() });
  }
  renderSentBody();
}

/**
 * The run this conversation's next message would be sent in (D464, D469):
 * the preview's, once there is one since the conversation last changed, and
 * else the one the agent last told. Null when the next message starts a new
 * one. `previewRun` is declared with `turnInFlight`.
 */
function heldRun() {
  if (!session?.id) return null;
  if (previewRun.id === session.id) return previewRun.run;
  return session.cacheRun ?? null;
}

/**
 * A tick, an agent or a model changed what the next message is sent with
 * (D469): the preview is asked again whether Overview is open or not, after
 * the change is saved, so the rung picker and the waiting line follow it.
 */
function afterTick() {
  refreshSentBody();
}

/**
 * Everything that leaves the panel on the next turn — the live body, not just
 * its system half.
 *
 * Overview used to show the system prompt alone, which was the part the panel
 * could not work out for itself and so the part worth displaying. But that is
 * not what gets sent: a request is the system text *and* the conversation
 * behind it *and* the message still being typed, and the ones missing were the
 * two that grow without bound. Reading "1,900 chars" while sending twelve
 * thousand is a preview that misleads about the one number it reports.
 *
 * Composed here rather than in the agent because the agent does not have them:
 * it holds no conversation state, and it has never seen the draft. Each part
 * is labelled and reproduced verbatim, so this stays a view of what goes out
 * rather than a second version of it.
 */
/**
 * The parameters the request carries, as lines.
 *
 * Resolved by the adapter that sends them ([D76](../../SUMMARIZE.md#d76)) — the
 * panel only lays them out. Every field is named even when it is empty: "no
 * reasoning effort is sent" is an answer, and a missing line reads as a
 * parameter nobody thought about.
 */
function parameterLines(p, { run = null, reset = false } = {}) {
  const lines = [`model: ${p.model}`];
  if (Number.isFinite(p.maxOutputTokens)) lines.push(`max output: ${p.maxOutputTokens.toLocaleString()} tokens`);
  // The window AIDA opens, where a provider allocates one. Not the model
  // card's number ([D75](../../SUMMARIZE.md#d75)), which is usually larger and
  // is not what this turn gets.
  if (Number.isFinite(p.contextSize)) lines.push(`context: ${p.contextSize.toLocaleString()} tokens`);
  lines.push(`reasoning effort: ${p.effort ?? 'none sent'}`);
  const thinking = p.thinking === null || p.thinking === undefined
    ? 'not set'
    : p.thinking === true ? 'on' : p.thinking === false ? 'off' : String(p.thinking);
  lines.push(`thinking: ${thinking}`);
  if (Number.isFinite(p.temperature)) lines.push(`temperature: ${p.temperature}`);
  // How this request is cached, named even when nothing asks for it: a prompt
  // re-read at full price every turn is the cost nobody sees otherwise (D276).
  lines.push(`cache: ${p.cache ?? 'none sent'}`);
  // The run of turns on one head (D464), or that the next turn starts one.
  if (run) lines.push(`cache run: since ${new Date(run.since).toLocaleString()} · ${run.turns} ${run.turns === 1 ? 'question' : 'questions'} · rung held${run.effort ? ` at ${run.effort}` : ''} until the next compaction`);
  else if (reset) lines.push('cache run: the next message starts a new one (a compaction, a tick, an agent, the model changed, or Apply)');
  // Antigravity's request labels, as far as AIDA sends them (D284).
  if (p.labels) lines.push(`labels: ${p.labels}`);
  // Codex's Fast mode, named as the request names it (D277).
  // A key's priority is the platform's own price, not the subscription's x1.5 (D379).
  if (p.serviceTier) lines.push(`service tier: ${p.serviceTier} (${p.serviceTierRate ?? 'x1.5'})`);
  // Who pays, where it is not the subscription: a platform key's organization (D379).
  if (p.billing) lines.push(`billing: ${p.billing}`);
  // Whether a Google key's request is kept out of AI Studio's logs (D383).
  if (p.logs) lines.push(`logs: ${p.logs}`);
  lines.push(`tools offered: ${p.tools ?? 0}`);
  lines.push(`stream: ${p.stream ? 'yes' : 'no'}`);
  return lines.join('\n');
}

/**
 * What each call of the last reply got from the cache, as its provider
 * counted it (D461), or null before any reply.
 *
 * The parameters say what is asked for, the breakpoints where; this is what
 * came back, which neither of them can say: a prefix that changed reads as a
 * write where a read was expected. One line per call — the turn's rounds
 * each send the whole prompt again — and the turn's sum under them.
 */
function lastCacheLines(list = messages) {
  const reply = [...list].reverse().find((m) => m.role === 'assistant' && !m.aside && m.spend && typeof m.spend === 'object');
  if (!reply) return null;
  const calls = Array.isArray(reply.spend.calls) ? reply.spend.calls.filter((c) => c && Number.isFinite(c.in)) : [];
  if (!calls.length) return 'Not reported for the last reply.';
  const n = (x) => Number(x).toLocaleString();
  const line = (c) => {
    const said = c.read !== undefined || c.write !== undefined;
    if (!said) return `in ${n(c.in)} · cache not reported${c.out !== undefined ? ` · out ${n(c.out)}` : ''}`;
    const bits = [`read ${n(c.read ?? 0)}`];
    const hour = c.write1h ? (c.write1h === c.write ? ' (1h)' : ` (${n(c.write1h)} for 1h)`) : '';
    bits.push(`wrote ${n(c.write ?? 0)}${hour}`);
    bits.push(`uncached ${n(Math.max(0, c.in - (c.read ?? 0) - (c.write ?? 0)))}`);
    if (c.out !== undefined) bits.push(`out ${n(c.out)}`);
    if (c.in > 0) bits.push(`${Math.round(((c.read ?? 0) / c.in) * 100)}% from cache`);
    return bits.join(' · ');
  };
  const lines = calls.map((c, i) => `call ${i + 1}${c.n ? ` (${c.n} calls together)` : ''}: ${line(c)}`);
  if (calls.length > 1) {
    const sum = (field) => (calls.some((c) => c[field] !== undefined) ? calls.reduce((t, c) => t + (c[field] ?? 0), 0) : undefined);
    const total = { in: sum('in'), read: sum('read'), write: sum('write'), write1h: sum('write1h'), out: sum('out') };
    lines.push(`all ${calls.length}: ${line(total)}`);
  }
  const kept = calls.reduce((t, c) => t + (c.n ?? 1), 0);
  if (Number.isFinite(reply.spend.rounds) && reply.spend.rounds > kept) {
    lines.push(`${n(reply.spend.rounds - kept)} later calls not kept`);
  }
  return lines.join('\n');
}

/**
 * A line's content as Overview draws it: text as it is; blocks (a picture, a
 * reply's kept rounds, D463) one per paragraph, each named for what it is.
 */
function sentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return String(content ?? '');
  return content.map((b) => {
    if (b?.type === 'text' || (b && b.type === undefined && typeof b.text === 'string')) return b.text ?? '';
    if (b?.type === 'image') return '[picture]';
    if (b?.functionCall) return `[functionCall ${b.functionCall.name}] ${JSON.stringify(b.functionCall.args ?? {})}`;
    if (b?.type === 'thinking') return `[thinking]${b.thinking ? `\n${b.thinking}` : ''}`;
    if (b?.type === 'tool_use') return `[tool_use ${b.name}] ${JSON.stringify(b.input ?? {})}`;
    if (b?.type === 'tool_result') return `[tool_result${b.is_error ? ', error' : ''}]\n${typeof b.content === 'string' ? b.content : sentText(b.content)}`;
    return `[${b?.type ?? 'part'}]`;
  }).join('\n\n');
}

function renderSentBody() {
  const pre = el('sentText');
  if (!pre || !lastPreview) return;
  const { system, tools, skills, trimmedSkills, parameters } = lastPreview;

  const blocks = [];
  /*
   * The system prompt as the parts it is sent in, in that order, with a
   * breakpoint drawn where the adapter puts one (D276). The order is the
   * point: a cached prefix ends at the first part that changes, so what
   * changes least goes first and memory goes last. An agent too old to send
   * the parts still gets the one block.
   */
  const parts = Array.isArray(lastPreview.systemParts) && lastPreview.systemParts.length ? lastPreview.systemParts : null;
  const markers = Array.isArray(parameters?.cacheMarkers) ? parameters.cacheMarkers : [];
  if (parts) {
    const lastStable = parts.reduce((at, part, i) => (part.stable ? i : at), -1);
    parts.forEach((part, i) => {
      blocks.push([`system · ${part.label}`, part.text]);
      if (i === lastStable && markers.includes('stable')) blocks.push(['◆ cache breakpoint · end of stable system', '']);
    });
  } else if (system) {
    blocks.push(['system', system]);
  }
  // The live portion, which is what a turn sends. The archive behind it is not
  // on the wire, and a preview that showed it would report a request several
  // times the size of the one that goes out — the compaction summary standing
  // for those lines is already here, inside `system`, where the agent put it
  // from this session's short-term memory.
  // Through `forWire`, not straight off the message: what a turn sends is the
  // prose *and* the evidence folded into it, and a pane that showed only the
  // prose reported a request a fraction of the size of the real one — the same
  // failure this pane was widened to fix, one layer down. It is also the only
  // place a collapsed run can be seen to be collapsed.
  for (const m of forWire(liveView().tail)) blocks.push([m.role === 'user' ? 'you' : 'aida', sentText(m.content)]);
  const draft = input?.value.trim();
  /*
   * Marked as unsent: it is in the box, not in the history, and the difference
   * is the whole reason to look at this pane before pressing Send.
   *
   * Read here rather than followed keystroke by keystroke, because the two
   * cannot be on screen together — Overview and Conversation are the same slot,
   * so the composer is hidden whenever this is showing. It is read at the
   * moment the pane opens, which is the only moment there is.
   */
  // What AIDA will put in front of the next question (D462): what changed
  // since the conversation's tools and system text were last composed.
  if (lastPreview.update) blocks.push(['update · in front of your next message', lastPreview.update]);
  if (draft) blocks.push(['you · unsent', draft]);
  // The other breakpoint is on whatever is last when the turn goes out.
  if (markers.includes('end')) blocks.push(['◆ cache breakpoint · end of request', '']);

  const body = blocks.map(([label, text]) => `── ${label} ──\n${text}`).join('\n\n');
  /*
   * Above the body, and deliberately not part of it.
   *
   * These are fields on the request, not text inside it, so they are shown
   * where the body is shown and left out of the count below — adding them to
   * the character total would overstate what the conversation actually spends.
   *
   * A provider that does not report them says so. An unreported parameter read
   * as an absent one is how a request grows a knob nobody knows about.
   */
  // What the last reply's calls got back from the cache (D461): measured, not
  // sent, so beside the parameters and out of the count like them.
  const cached = lastCacheLines();
  const head = (parameters
    ? `── parameters ──\n${parameterLines(parameters, { run: lastPreview.cacheRun ?? null, reset: Boolean(lastPreview.headReset) })}\n\n`
    : '── parameters ──\nThis provider does not report what it sends.\n\n')
    + (cached ? `── last reply · cache ──\n${cached}\n\n` : '');
  sentSource = head + (body || '(nothing — no instruction, no skills, nothing said)');
  /*
   * The same parts again, unjoined, for the rendered view.
   *
   * Two derivations from one `blocks` array rather than one parse of the
   * other: the source view has to stay exactly the bytes it has always shown,
   * and splitting a composed string back on `── label ──` would break on the
   * first message that quoted one — which is any message about this pane.
   */
  sentBlocks = [
    ['parameters', parameters
      ? parameterLines(parameters, { run: lastPreview.cacheRun ?? null, reset: Boolean(lastPreview.headReset) })
      : 'This provider does not report what it sends.', true],
    ...(cached ? [['last reply · cache', cached, true]] : []),
    ...blocks.map(([label, text]) => [label, text, false]),
  ];
  paintSentBody();
  // The size of the request, which is what a context limit is spent on — not
  // the size of the system block, which is a fraction of it once a
  // conversation is under way.
  const chars = blocks.reduce((n, [, text]) => n + text.length, 0);
  el('sentSize').textContent = `${chars.toLocaleString()} chars`;

  const line = [];
  if (skills?.length) line.push(`skills: ${skills.join(', ')}`);
  // A skill that applied and still did not fit. Shown because the alternative
  // is silence: it is enabled in the Skill panel, it is not in the prompt, and
  // nothing else on screen would ever say so.
  if (trimmedSkills?.length) line.push(`dropped, over the prompt budget: ${trimmedSkills.join(', ')}`);
  // Named even when empty: "no tools" is the answer to why a model described a
  // command instead of running one.
  line.push(tools?.length ? `tools: ${tools.join(', ')}` : 'tools: none');
  el('sentTools').textContent = line.join('  ·  ');
  el('sentTools').hidden = false;
  renderWaiting();
}

/**
 * What is held until Apply in this conversation's run of turns (D469, D471),
 * as lines, or null when no run is held:
 * - the ticks, agents and rung changed and not yet applied, as the preview
 *   says them against what is applied (`held`);
 * - runs collapsed since the last compaction or Apply, still sent as they
 *   were first sent;
 * - what has been told as an `[update]` and is not yet in the system prompt
 *   or the tools: each source once, by the label the update gave it.
 */
function waitingChanges() {
  const run = heldRun();
  if (!session?.id || !run) return null;
  const items = [];
  if (lastPreview?.sessionId === session.id && Array.isArray(lastPreview.held)) items.push(...lastPreview.held);
  const covering = compactions.reduce((at, g, i) => (Array.isArray(g?.covers) && g.covers.length ? i : at), -1);
  const through = session.applied?.through ? compactions.findIndex((g) => g?.id === session.applied.through) : -1;
  const cut = Math.max(covering, through);
  // Runs whose description was made after the cut: still sent as first sent.
  const late = new Set(compactions.filter((g, i) => i > cut && g?.id).map((g) => g.id));
  const collapsed = liveView().tail.flatMap((m) => m.tools ?? []).filter((r) => r?.compactId && late.has(r.compactId)).length;
  if (collapsed) items.push(`${collapsed} collapsed run${collapsed === 1 ? '' : 's'}, still sent in full`);
  const texts = [
    ...liveView().tail
      .filter((m) => m.role === 'user' && Number.isFinite(m.at) && m.at >= run.since && typeof m.update === 'string' && m.update)
      .map((m) => m.update),
    lastPreview?.update,
  ].filter(Boolean);
  const told = new Set();
  for (const text of texts) {
    for (const hit of text.matchAll(/^Now — (?:the (\S+) tool \(|([^\n:]+):$)/gm)) told.add(hit[1] ? `the ${hit[1]} tool` : hit[2]);
  }
  if (told.size) items.push(`told as an update, in the system prompt from Apply: ${[...told].join(', ')}`);
  return items.length ? items : null;
}

/** Whether Discard has something to cancel (D471): held ticks, or a rung other than the run's. */
function discardable() {
  const run = heldRun();
  const ticks = Boolean(session?.pending && Object.keys(session.pending).length);
  const rung = Boolean(run?.effort && appliedEffort && appliedEffort !== run.effort);
  return ticks || rung;
}

/** Overview's held line, its Apply and its Discard (D469, D471). */
function renderWaiting() {
  const box = el('sentWaiting');
  if (!box) return;
  const apply = el('sentApply');
  const discard = el('sentDiscard');
  /*
   * What resets the cache on the next message, when something does (D469):
   * another model, a compaction, an Apply, or nothing sent yet. No Apply then
   * — the next message composes everything fresh anyway.
   */
  const resets = lastPreview?.sessionId === session?.id && lastPreview?.headReset && Array.isArray(lastPreview.resets)
    ? lastPreview.resets
    : [];
  if (resets.length) {
    box.hidden = false;
    box.classList.add('is-reset');
    if (apply) apply.hidden = true;
    if (discard) discard.hidden = true;
    el('sentWaitingText').textContent = `the next message resets the cache:\n${resets.map((x) => `  · ${x}`).join('\n')}`;
    return;
  }
  box.classList.remove('is-reset');
  if (apply) apply.hidden = false;
  if (discard) discard.hidden = !discardable();
  const items = waitingChanges();
  box.hidden = !items;
  if (!items) return;
  el('sentWaitingText').textContent = `held until Apply (or the next compaction):\n${items.map((x) => `  · ${x}`).join('\n')}`;
}

/**
 * Put what is held into effect now (D469, D471): the agent applies the held
 * ticks and drops the conversation's cached head, so the next message is
 * composed fresh, with the rung then chosen and every collapsed run
 * described. One fresh cache write, no summary.
 */
async function applyWaiting() {
  if (!session?.id) return;
  const id = session.id;
  const button = el('sentApply');
  if (button) button.disabled = true;
  const res = await send(MSG.SESSION_APPLY, { id });
  if (button) button.disabled = false;
  if (!res.ok) {
    notice(`Could not apply: ${explainReply(res)}`);
    return;
  }
  if (session?.id !== id) return;
  // No run is held now, and the ticks are the applied ones.
  const { cacheRun: _run, ...rest } = withoutHeld(session);
  session = { ...rest, ...(res.data.session ?? {}), applied: res.data.applied };
  delete session.cacheRun;
  renderChatEffort(providerCache, { carry: shownEffort() });
  redrawTicks();
  refreshSentBody();
}

/**
 * Cancel what is held (D471): the agent clears the held ticks, and the rung
 * picker goes back to the run's rung. The run goes on; the model is told on
 * the next message that what was pending is not coming.
 */
async function discardWaiting() {
  if (!session?.id) return;
  const id = session.id;
  const button = el('sentDiscard');
  if (button) button.disabled = true;
  const res = await send(MSG.SESSION_DISCARD, { id });
  if (button) button.disabled = false;
  if (!res.ok) {
    notice(`Could not discard: ${explainReply(res)}`);
    return;
  }
  if (session?.id !== id) return;
  session = { ...withoutHeld(session), ...(res.data.session ?? {}) };
  // The rung the run holds, chosen again and saved as the conversation's.
  const run = heldRun();
  if (run?.effort && appliedEffort !== run.effort) {
    appliedEffort = run.effort;
    session = { ...session, effort: run.effort };
    send(MSG.SESSION_PATCH, { id, effort: run.effort }).catch(() => {});
    renderChatEffort(providerCache, { carry: run.effort });
  }
  redrawTicks();
  refreshSentBody();
}

/** Every tab's ticks drawn again, as applied and held (D471). */
function redrawTicks() {
  renderAutoTicks();
  if (skillCatalog) {
    renderSkills();
    renderTools();
  }
  if (chatSection === 'agents') renderAgents();
}

el('sentApply')?.addEventListener('click', applyWaiting);
el('sentDiscard')?.addEventListener('click', discardWaiting);

/**
 * Draw the request the way the switch is set.
 *
 * The labels are elements here rather than the `── you ──` rules of the
 * source view. A rule drawn in dashes inside rendered markdown reads as
 * something the prompt says; a label beside the text reads as the pane
 * talking about it, which is what it is.
 */
function paintSentBody() {
  const pane = el('sentText');
  if (!pane) return;
  const button = el('sentView');
  if (button) {
    // Named for what it will do, not for what is showing — the same way the
    // Source control on a message is.
    button.textContent = sentRendered ? 'Source' : 'Rendered';
    button.setAttribute('aria-label', sentRendered
      ? 'Show the request exactly as it is sent'
      : 'Show the request as the markdown it is written in');
  }
  pane.classList.toggle('is-rendered', sentRendered);
  if (!sentRendered) {
    pane.textContent = sentSource;
    return;
  }
  pane.replaceChildren();
  for (const [label, text, plain] of sentBlocks) {
    const block = document.createElement('section');
    block.className = 'sent-block';
    const name = document.createElement('div');
    name.className = 'sent-block-label';
    name.textContent = label;
    const body = document.createElement('div');
    if (plain) {
      body.className = 'sent-raw';
      body.textContent = text;
    } else {
      body.className = 'md sent-md';
      renderMarkdown(body, text);
    }
    block.append(name, body);
    pane.append(block);
  }
}

/** Typing should not fire a request per keystroke. */
function scheduleSentBody() {
  if (previewTimer) clearTimeout(previewTimer);
  previewTimer = setTimeout(refreshSentBody, 400);
}

/**
 * Keep an edited instruction with the conversation it was written for.
 *
 * Also written to `chrome.storage`, which is what a *new* session starts from
 * — so an instruction you wrote once carries forward without being frozen into
 * every old conversation that already had its own.
 */
async function rememberInstruction() {
  await setSettings({ instructions });
  if (!session) return;
  const res = await send(MSG.SESSION_PATCH, { id: session.id, instruction: instructions });
  if (res.ok) session = { ...session, ...res.data };
}

el('instructionsText')?.addEventListener('input', async () => {
  instructions = el('instructionsText').value;
  el('instructionsState').textContent =
    instructions.trim() === DEFAULT_INSTRUCTIONS.trim() ? 'default' : 'edited';
  el('instructionsHint').textContent = `${instructions.trim().length} characters of your own`;
  scheduleSentBody();
  await rememberInstruction();
});

el('instructionsReset')?.addEventListener('click', async () => {
  instructions = DEFAULT_INSTRUCTIONS;
  renderInstructions();
  refreshSentBody();
  await rememberInstruction();
});

/* ---------- Chat: the six sections ---------- */

/**
 * Which section of the Chat tab is showing.
 *
 * Everything here used to be stacked above the transcript, which meant the
 * thing you look at while working was competing with four things you set once
 * a session. Conversation is the default and the only one you type into.
 */
const CHAT_SECTIONS = [
  ['conversation', 'chatTabConversation', 'chatConversationPanel'],
  ['agents', 'chatTabAgents', 'chatAgentsPanel'],
  ['instruction', 'chatTabInstruction', 'chatInstructionPanel'],
  ['tools', 'chatTabTools', 'chatToolsPanel'],
  ['skill', 'chatTabSkill', 'chatSkillPanel'],
  ['memory', 'chatTabMemory', 'chatMemoryPanel'],
  ['scheduler', 'chatTabScheduler', 'chatSchedulerPanel'],
  ['overview', 'chatTabOverview', 'chatOverviewPanel'],
  ['settings', 'chatTabSettings', 'chatSettingsPanel'],
];

let chatSection = 'conversation';

function setChatSection(name) {
  chatSection = name;
  for (const [id, tabId, panelId] of CHAT_SECTIONS) {
    const selected = id === name;
    el(panelId).hidden = !selected;
    el(tabId).classList.toggle('active', selected);
    el(tabId).setAttribute('aria-selected', String(selected));
  }

  // Each of these costs a round trip, so it is paid on arrival rather than
  // kept fresh in the background for a panel nobody is looking at. Which is
  // also why opening one re-reads the conversation's settings: this is the
  // moment somebody is actually looking at them (D235).
  if (name !== 'conversation') refreshSessionSettings();
  if (name === 'overview') refreshSentBody();
  if (name === 'skill' || name === 'tools') loadSkills();
  // Who draws for this chat (D385): Settings sets it, Tools says it.
  if (name === 'settings' || name === 'tools') loadChatMedia();
  if (name === 'memory') renderMemory();
  if (name === 'agents') {
    renderAgents();
    refreshAgentLinks();
  }
  if (name === 'scheduler') loadScheduler();
}

for (const [id, tabId] of CHAT_SECTIONS) {
  el(tabId)?.addEventListener('click', () => setChatSection(id));
}

/*
 * A repaint, not a reload. `sentSource` and `sentBlocks` are both already
 * here, so the switch costs nothing and cannot show a view of a request
 * different from the one beside it.
 */
el('sentView')?.addEventListener('click', () => {
  sentRendered = !sentRendered;
  paintSentBody();
});

/**
 * Overview's Refresh (D470): read everything it shows again from the agent.
 * The conversation's run and Apply first (`cacheRun`, `applied`), which a
 * session read elsewhere leaves alone; then the preview, asked fresh, which
 * also reads Now and Agents again and redraws the waiting line and the rung.
 */
async function refreshOverview() {
  const button = el('sentRefresh');
  if (button?.disabled) return;
  if (button) {
    button.disabled = true;
    button.textContent = 'Refreshing…';
  }
  try {
    const id = session?.id;
    if (id) {
      const res = await send(MSG.SESSION_GET, { id });
      if (res.ok && session?.id === id) {
        const { cacheRun, applied, agents } = res.data ?? {};
        const { cacheRun: _was, ...rest } = session;
        // And its agents (D545), which Overview's Agents is drawn from: one
        // attached elsewhere showed only after a sync, whatever Refresh said.
        session = { ...rest, ...(cacheRun ? { cacheRun } : {}), applied: applied ?? null, ...(Array.isArray(agents) ? { agents } : {}) };
      } else if (!res.ok) {
        notice(`Could not read this conversation again: ${explainReply(res)}`);
      }
    }
    // Asked again rather than taken from the last preview.
    previewRun = { id: null, run: null };
    renderChatEffort(providerCache, { carry: shownEffort() });
    await refreshSentBody();
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = 'Refresh';
    }
  }
}

el('sentRefresh')?.addEventListener('click', refreshOverview);

/** True when the Overview pane is the one on screen — the only time it is worth composing. */
const overviewOpen = () => chatSection === 'overview';

/*
 * Overview's Now and Agents (D303).
 *
 * Now is this conversation's turn as the agent has it — running or parked,
 * which model, how long, which round, the command running or waiting for
 * Allow — and each subagent call it has out. Agents is who it can ask, with
 * the model each answers with. Read from the agent's turn list rather than
 * from this page's own stream, so a turn started on another device, by the
 * scheduler or through the API shows here too.
 */
const OVERVIEW_TICK_MS = 2_000;
let overviewTimer = null;

function elapsedLabel(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** What a subagent call is doing, in words, from its last progress phase. */
function agentCallPhase(call) {
  if (call.request?.command) return `waiting for Allow: ${call.request.command}`;
  switch (call.phase) {
    case 'writing': return Number.isFinite(call.chars) ? `writing (${call.chars.toLocaleString()} chars)` : 'writing';
    case 'tool': return 'running a command';
    case 'error': return 'hit an error';
    case 'started': return 'started';
    case 'settling': return 'waiting for it to finish compacting';
    case 'idle_compacting': return 'waiting for it to finish its idle compaction';
    case 'queued': return 'waiting for it to finish its task for this conversation';
    default: return call.phase || 'starting';
  }
}

/**
 * The Now lines for one turn snapshot, or for none. Each is `[text, kind]`:
 * `''` for the turn, `sub` for what is under it, `wait` for something waiting
 * on a person, `idle` for nothing running.
 */
function overviewTurnLines(turn, self = null) {
  if (!turn || (turn.state !== 'running' && turn.state !== 'paused')) {
    // This conversation as someone's agent (D476): its idle summary, or the
    // countdown to it.
    if (self?.idleCompacting) return [['Compacting (idle)', 'sub']];
    if (Number.isFinite(self?.compactInMs)) return [['Idle — no turn running.', 'idle', { due: compactDueOf(self) }]];
    return [['Idle — no turn running.', 'idle']];
  }
  const lines = [];
  const took = Number.isFinite(turn.startedAt) ? elapsedLabel((turn.now ?? Date.now()) - turn.startedAt) : null;
  const model = turn.model ? displayChoiceLabel(`${turn.provider ?? ''}::${turn.model}`) : null;
  const head = turn.state === 'paused' ? 'Parked — waiting for someone to answer' : 'Running';
  lines.push([[head, model, took, turn.rounds ? `round ${turn.rounds}` : null].filter(Boolean).join(' · '), turn.state === 'paused' ? 'wait' : '']);
  for (const run of turn.runs ?? []) {
    if (run.agent) continue;
    if (run.state === 'awaiting_approval') lines.push([`Waiting for Allow: ${run.command ?? 'a command'}`, 'wait']);
    else if (run.state === 'running') lines.push([`Running: ${run.command ?? 'a command'}`, 'sub']);
  }
  for (const call of turn.agents ?? []) {
    const who = [call.agent?.name, call.agent?.title].filter(Boolean).join(' ');
    lines.push([`Agent ${who || '?'} — ${agentCallPhase(call)}`, call.request?.command ? 'wait' : 'sub']);
  }
  return lines;
}

/** The Agents lines: each attached conversation and the model it answers with. */
function overviewAgentLines(agents, list) {
  if (!Array.isArray(agents) || !agents.length) return [['None attached — add one on the Agents tab.', 'idle']];
  return agents.map((entry, index) => {
    const found = list.find((s) => s.id === entry.id);
    const title = found ? (found.title || 'Untitled') : 'a conversation that is gone';
    // On its own model, that model is named too, as the Agents tab names it (D367).
    const own = found?.provider ? `its own model: ${displayChoiceLabel(`${found.provider}::${found.model ?? ''}`)}` : (found ? 'no model chosen yet' : 'its own model');
    const model = entry.provider ? displayChoiceLabel(`${entry.provider}::${entry.model ?? ''}`) : own;
    // Switched off: listed, as the tab lists it, and greyed as not offered.
    const off = entry.off === true ? ' · off' : '';
    return [`#a${index + 1} ${title} · ${model}${off}`, found && !off ? '' : 'idle'];
  });
}

function paintNowLines(host, lines) {
  if (!host) return;
  host.replaceChildren(...lines.map(([text, kind, extra]) => {
    const row = document.createElement('div');
    row.className = kind ? `now-line is-${kind}` : 'now-line';
    row.textContent = text;
    // An idle countdown after the words (D476).
    if (Number.isFinite(extra?.due)) row.append(idleCountdownSpan(extra.due));
    return row;
  }));
  tickIdleCountdowns();
}

/** Read this conversation's turn and draw Now and Agents; keep ticking while one runs. */
async function refreshOverviewNow() {
  clearTimeout(overviewTimer);
  overviewTimer = null;
  if (!overviewOpen()) return;
  const id = session?.id ?? null;
  paintNowLines(el('overviewAgents'), overviewAgentLines(session?.agents, sessionList));
  if (!id) {
    paintNowLines(el('overviewNow'), overviewTurnLines(null));
    return;
  }
  const res = await send(MSG.TURNS);
  if (!overviewOpen() || session?.id !== id) return;
  const turns = res.ok ? (res.data?.turns ?? []) : [];
  const live = turns
    .filter((t) => t.sessionId === id && (t.state === 'running' || t.state === 'paused'))
    .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0] ?? null;
  const self = sessionList.find((s) => s.id === id) ?? null;
  paintNowLines(el('overviewNow'), res.ok ? overviewTurnLines(live, self) : [['Could not ask the agent what is running.', 'idle']]);
  if (live) overviewTimer = setTimeout(refreshOverviewNow, OVERVIEW_TICK_MS);
}

/* ---------- Chat: agents ---------- */

/**
 * How many agents a conversation may attach: `agents.maxAttached` in the
 * agent's config.json, read from `/health`. It was a fixed 8 here, so raising
 * the setting changed nothing on screen. 8 until the agent has said.
 */
let maxAgents = 8;

/**
 * What one agent row may name: every other conversation, less the ones
 * another row already has. The row's own choice stays listed, or the select
 * would show something it cannot hold.
 */
function agentChoices(rows, own = null) {
  const taken = new Set(rows.map((r) => r.id).filter((id) => id !== own));
  return sessionList.filter((s) => s.id !== session?.id && !taken.has(s.id));
}

/**
 * Which model the agent answers with here: its own (whatever the child has
 * bound when it is called), or any the chat picker
 * offers — the same list, from the same function, so the two never disagree
 * about what can be picked. A choice no longer offered stays shown as
 * unavailable, as the chat picker shows it.
 */
function agentModelSelect(row) {
  const select = document.createElement('select');
  select.className = 'agent-model';
  select.setAttribute('aria-label', 'Model this agent answers with');
  // No model named beside it: the row is not redrawn when the child's own
  // model changes, so a name here goes stale (D294). Its own is whatever the
  // child has bound when the call is made.
  select.append(new Option('Its own model', ''));
  const choices = chatChoices(providerCache);
  const current = row.provider ? `${row.provider}::${row.model ?? ''}` : '';
  if (current && !choices.some((c) => choiceKey(c) === current)) {
    select.append(new Option(`${displayChoiceLabel(current)}${unofferedNote(current)}`, current));
  }
  for (const choice of choices) select.append(new Option(choice.label, choiceKey(choice)));
  select.value = current;
  // The option says only "Its own model" (D294); the tooltip, read on hover,
  // names the model the child has bound now.
  hoverTitle(select, () => {
    if (select.value) return chosenText(select);
    const child = sessionList.find((s) => s.id === row.id);
    return `Its own model: ${child?.provider ? modelTitle(child.provider, child.model) : 'none chosen yet'}`;
  });
  return select;
}

/**
 * The rung and cache length beside an agent's model, as the chat row has them
 * beside its own — only for a model the row chose, since with its own model
 * the conversation's own apply. Each is left out where the model has nothing
 * to choose: no rungs, or no hour-long cache.
 */
function agentTuning(row, save) {
  if (!row.provider) return [];
  const item = providerCache.find((p) => p.name === row.provider);
  const out = [];
  const offered = effortOptionsFor(providerCache, row.provider, row.model ?? item?.model);
  if (!offered.disabled) {
    const effort = document.createElement('select');
    effort.className = 'agent-effort';
    effort.setAttribute('aria-label', 'Reasoning effort this agent answers with');
    effort.title = `Reasoning effort for ${modelTitle(row.provider, row.model)}`;
    const current = row.effort ?? offered.effort;
    if (current && !offered.efforts.includes(current)) effort.append(new Option(`${current} (not offered)`, current));
    for (const rung of offered.efforts) effort.append(new Option(rung, rung));
    effort.value = current;
    effort.addEventListener('change', () => save({ effort: effort.value }));
    out.push(effort);
  }
  const hourModels = item?.options?.cacheTtlModels;
  if (Array.isArray(item?.options?.cacheTtls) && item.options.cacheTtls.includes('1h')
    && (!Array.isArray(hourModels) || hourModels.includes(row.model ?? item?.model))) {
    const cache = document.createElement('select');
    cache.className = 'agent-cache';
    cache.setAttribute('aria-label', 'Claude cache length for this agent');
    cache.title = `How long Claude keeps this agent’s prompt cache, on ${modelTitle(row.provider, row.model)}. 5m: the default. 1h: survives longer pauses; writing the cache costs more`;
    cache.append(new Option('5m', ''), new Option('1h', '1h'));
    cache.value = row.cacheTtl === '1h' ? '1h' : '';
    cache.addEventListener('change', () => save({ cacheTtl: cache.value || null }));
    out.push(cache);
  }
  return out;
}

/**
 * A row's conversation and model, written out under it (D362): both selects
 * cut a long name short, and a tooltip has to be found.
 *
 * Its own model is named here, which the option leaves out (D294): the tab is
 * now drawn again when an attached conversation's title or model changes on
 * any device (`applySessionMeta`), so the name does not go stale.
 */
function agentLine(row, listed) {
  const text = document.createElement('p');
  text.className = 'agent-line';
  if (!listed) {
    text.textContent = 'A conversation that is gone';
    return text;
  }
  let model;
  if (row.provider) {
    const key = `${row.provider}::${row.model ?? ''}`;
    const offered = chatChoices(providerCache).some((c) => choiceKey(c) === key);
    model = `answers with ${modelTitle(row.provider, row.model)}${offered ? '' : unofferedNote(key)}`;
  } else {
    model = listed.provider ? `its own model: ${modelTitle(listed.provider, listed.model)}` : 'no model chosen yet';
  }
  text.textContent = `“${listed.title || 'Untitled'}” · ${model}`;
  return text;
}

/** A conversation's own instruction, or '' when it runs on the default. */
function ownInstruction(conversation) {
  return typeof conversation?.instruction === 'string' ? conversation.instruction.trim() : '';
}

/** Conversations whose instruction is being drafted, so a redraw keeps the row busy. */
const draftingInstruction = new Set();
/**
 * Open a conversation from the Agents tab, on its own Agents tab: following
 * the links from one conversation to the next stays on the same view.
 */
async function openAgentsOf(id) {
  if (session?.id !== id) await openSession(id);
  if (session?.id === id) setChatSection('agents');
}

/** → on a row: go to that conversation's Agents tab. */
function openButton(id, title) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'linky agent-open';
  button.textContent = '→';
  button.title = `Go to “${title || 'Untitled'}”, on its Agents tab`;
  button.setAttribute('aria-label', button.title);
  button.addEventListener('click', () => openAgentsOf(id));
  return button;
}

/**
 * The conversations that have this one as an agent, each with the name it
 * calls this one by (`#aN`, its row there) and the model it asks with.
 */
function agentParents(id = session?.id) {
  if (!id) return [];
  const parents = [];
  for (const s of sessionList) {
    if (s.id === id || !Array.isArray(s.agents)) continue;
    const at = s.agents.findIndex((a) => a?.id === id);
    if (at >= 0) parents.push({ id: s.id, title: s.title, handle: `#a${at + 1}`, row: s.agents[at] });
  }
  return parents;
}

function renderAgentParents() {
  const host = el('agentParentList');
  if (!host) return;
  const parents = agentParents();
  if (el('agentParentCount')) el('agentParentCount').textContent = parents.length ? String(parents.length) : 'None';
  host.replaceChildren(...parents.map((p) => {
    const line = document.createElement('div');
    line.className = 'agent-parent';
    line.dataset.parent = p.id;
    const handle = document.createElement('span');
    handle.className = 'agent-handle';
    handle.textContent = p.handle;
    handle.title = `What “${p.title || 'Untitled'}” calls this conversation`;
    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'linky agent-parent-title';
    name.textContent = p.title || 'Untitled';
    name.title = `Go to “${p.title || 'Untitled'}”, on its Agents tab`;
    name.addEventListener('click', () => openAgentsOf(p.id));
    const model = document.createElement('span');
    model.className = 'agent-parent-model';
    model.textContent = p.row?.provider ? displayChoiceLabel(`${p.row.provider}::${p.row.model ?? ''}`) : 'its own model';
    line.append(handle, name, model, openButton(p.id, p.title));
    return line;
  }));
  if (!parents.length) host.textContent = 'No conversation has this one as an agent.';
}

/** Rows whose instruction is shown whole rather than in three lines, kept across redraws. */
const instructionOpen = new Set();

/**
 * ↑ or ↓: the row trades places with its neighbour and the list is saved.
 * The place is the name — `#a1`, `#a2` — so a move renames both rows.
 */
function moveButton(rows, index, step) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `linky agent-move ${step < 0 ? 'is-up' : 'is-down'}`;
  button.textContent = step < 0 ? '↑' : '↓';
  button.title = step < 0 ? 'Move up' : 'Move down';
  button.setAttribute('aria-label', button.title);
  const to = index + step;
  button.disabled = to < 0 || to >= rows.length;
  button.addEventListener('click', () => {
    if (to < 0 || to >= rows.length) return;
    const next = [...rows];
    [next[index], next[to]] = [next[to], next[index]];
    saveAgents(next);
  });
  return button;
}

/**
 * The attached conversation's own instruction, under its row: three lines,
 * and the whole of it on a click. Read-only — it is edited in that
 * conversation's Instruction tab.
 */
function instructionView(id, text) {
  const view = document.createElement('button');
  view.type = 'button';
  view.className = 'agent-instruction';
  view.textContent = text;
  const open = instructionOpen.has(id);
  view.classList.toggle('is-open', open);
  view.setAttribute('aria-expanded', String(open));
  view.title = open ? 'Show less' : 'Show all of its instruction';
  view.addEventListener('click', () => {
    if (instructionOpen.has(id)) instructionOpen.delete(id);
    else instructionOpen.add(id);
    renderAgents();
  });
  return view;
}

/**
 * ↻ beside ×: draft an instruction for the attached conversation from what it
 * has done, and save it as its own.
 *
 * Drafted by the agent (`POST /chat/draft-instruction`) and saved here through
 * the ordinary session PATCH, so it reaches other devices the way any edit
 * does. The model is the one this agent answers with here, else the
 * conversation's own, else this conversation's — whichever is first set.
 *
 * **Replacing one somebody wrote asks first.** On a row with an instruction of
 * its own the first press arms the button and the second rebuilds — the same
 * press-again-to-confirm Remove uses on an endpoint. A missing instruction has
 * nothing to lose, so there it goes at once.
 */
function rebuildButton(row, listed, bare) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `linky agent-rebuild${bare ? ' is-wanted' : ''}`;
  const idle = () => {
    button.textContent = '↻';
    button.title = bare
      ? 'Write an instruction for this conversation from what it has done'
      : 'Rebuild this conversation\'s instruction from what it has done';
    button.classList.remove('is-armed');
    delete button.dataset.armed;
  };
  idle();
  button.setAttribute('aria-label', button.title);
  if (draftingInstruction.has(row.id)) {
    button.disabled = true;
    button.textContent = '…';
    button.title = 'Writing an instruction…';
  }
  button.addEventListener('blur', () => { if (button.dataset.armed) idle(); });
  button.addEventListener('click', async () => {
    if (!bare && !button.dataset.armed) {
      button.dataset.armed = 'yes';
      button.classList.add('is-armed');
      button.textContent = 'Replace?';
      button.title = 'Press again to replace the instruction written for it';
      return;
    }
    // A provider and its model travel together: taking the provider from one
    // place and the model from another would ask a model that provider lacks.
    const by = row.provider ? row : (listed.provider ? listed : session);
    const provider = by?.provider ?? null;
    const model = by?.provider ? (by.model ?? null) : null;
    draftingInstruction.add(row.id);
    renderAgents();
    let res;
    let written = '';
    try {
      res = await send(MSG.CHAT_DRAFT_INSTRUCTION, { sessionId: row.id, provider, model });
      written = res.ok ? String(res.data?.instruction ?? '').trim() : '';
      if (res.ok && written) {
        res = await send(MSG.SESSION_PATCH, { id: row.id, instruction: written });
      } else if (res.ok) {
        res = { ok: false, error: 'empty_instruction', detail: 'The model wrote nothing.' };
      }
    } finally {
      draftingInstruction.delete(row.id);
    }
    const title = listed.title || 'that conversation';
    if (!res.ok) {
      notice(`Could not write an instruction for “${title}”: ${explainReply(res)}`);
    } else {
      const entry = sessionList.find((s) => s.id === row.id);
      if (entry) entry.instruction = written;
      notice(`“${title}” now has an instruction: ${written.split('\n')[0]}`);
      if (overviewOpen()) refreshSentBody();
    }
    renderAgents();
  });
  return button;
}

/**
 * When each conversation's idle countdown runs out, on this device's clock
 * (D458): the agent says how long is left when asked, and the first time a
 * list entry is drawn that becomes a moment here. Keyed by the entry, which
 * every read of the list replaces.
 */
const compactDue = new WeakMap();
function compactDueOf(child, now = Date.now()) {
  if (!compactDue.has(child)) compactDue.set(child, now + child.compactInMs);
  return compactDue.get(child);
}

/** `9:12`, for a countdown. */
function countdownClock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/*
 * The idle countdown where a conversation is listed (D476): Manage → Chat's
 * row and Overview's Now, as the Agents tab has it beside its count (D458).
 * A span that knows when it runs out, so one clock can redraw them all
 * without reading or drawing anything else.
 */
const IDLE_COUNTDOWN_TITLE = 'Summarised after 10 minutes idle as an agent; a message of your own in it cancels this.';

function idleCountdownText(due, now = Date.now()) {
  const left = due - now;
  return left > 0 ? ` · idle compact in ${countdownClock(left)}` : '';
}

function idleCountdownSpan(due, now = Date.now()) {
  const span = document.createElement('span');
  span.className = 'idle-countdown';
  span.dataset.due = String(due);
  span.title = IDLE_COUNTDOWN_TITLE;
  span.textContent = idleCountdownText(due, now);
  return span;
}

/**
 * The countdowns' clock (D476): once a second while one is on screen, and
 * not at all otherwise. Stops itself when the last one is gone or hidden —
 * Manage or Overview left, or the agent saying it was cancelled or ran out.
 */
let idleCountdownTimer = null;
function tickIdleCountdowns() {
  if (idleCountdownTimer) return;
  const showing = () => [...(document.querySelectorAll?.('.idle-countdown') ?? [])].filter((s) => s.isConnected && s.offsetParent !== null);
  if (!showing().length) return;
  idleCountdownTimer = setInterval(() => {
    const spans = showing();
    if (!spans.length) {
      clearInterval(idleCountdownTimer);
      idleCountdownTimer = null;
      return;
    }
    const now = Date.now();
    for (const span of spans) span.textContent = idleCountdownText(Number(span.dataset.due), now);
  }, 1_000);
}

/**
 * The Agents tab's count, and beside it each attached conversation's summary
 * as an agent (D458): `3 of 32 · #a1 compacts in 9:12 · #a2 in 3:40` while
 * idle countdowns run, `#a1 compacting (idle)` or `#a1 compacting` while one
 * is written.
 */
function agentCountText(rows, list = [], now = Date.now()) {
  if (!rows.length) return 'None yet';
  const off = rows.filter((r) => r.off === true).length;
  const parts = [`${rows.length} of ${maxAgents}${off ? ` · ${off} off` : ''}`];
  let counting = false;
  rows.forEach((row, index) => {
    const child = (list ?? []).find((s) => s.id === row.id);
    if (!child) return;
    const name = `#a${index + 1}`;
    if (child.idleCompacting) parts.push(`${name} compacting (idle)`);
    else if (child.compacting) parts.push(`${name} compacting`);
    else if (Number.isFinite(child.compactInMs)) {
      const left = compactDueOf(child, now) - now;
      if (left <= 0) return;
      parts.push(`${name} ${counting ? 'in' : 'compacts in'} ${countdownClock(left)}`);
      counting = true;
    }
  });
  // Agent tasks waiting in a child's queue (D459).
  rows.forEach((row, index) => {
    const n = (list ?? []).find((s) => s.id === row.id)?.queued;
    if (Number.isInteger(n) && n > 0) parts.push(`#a${index + 1} ${n} queued`);
  });
  return parts.join(' · ');
}

/**
 * The count line's clock (D458): once a second while a countdown shows on
 * the Agents tab, and not at all otherwise. Stops itself when the tab is left
 * or the last countdown is gone; the agent says when one is cancelled or ends.
 */
let agentCountTimer = null;
function tickAgentCount() {
  // The rows as the tab draws them, held ones included (D471, D548), so the
  // count line does not swap between the two lists each second.
  const shownRows = () => {
    const shown = ticked();
    return Array.isArray(shown?.agents) ? shown.agents : [];
  };
  const showing = () => activeView === 'chat' && chatSection === 'agents'
    && shownRows()
      .some((row) => Number.isFinite((sessionList ?? []).find((s) => s.id === row.id)?.compactInMs));
  if (agentCountTimer || !showing()) return;
  agentCountTimer = setInterval(() => {
    if (!showing()) {
      clearInterval(agentCountTimer);
      agentCountTimer = null;
      return;
    }
    const line = el('agentCount');
    if (line) line.textContent = agentCountText(shownRows(), sessionList);
  }, 1000);
}

/**
 * The Agents tab: one row per attached conversation, and in each row only
 * which conversation and which model. Everything the model is told about it
 * — the name, when to use it — the agent derives from the conversation itself.
 */
function renderAgents() {
  renderAutoTicks();
  const host = el('agentList');
  if (!host) return;
  host.replaceChildren();
  // As they will be: a held change drawn, and saved on from there (D471).
  const shown = ticked();
  const rows = Array.isArray(shown?.agents) ? shown.agents : [];
  el('agentCount').textContent = agentCountText(rows, sessionList);
  tickAgentCount();

  rows.forEach((row, index) => {
    const line = document.createElement('div');
    line.className = row.off === true ? 'agent-row is-off' : 'agent-row';
    line.dataset.agent = row.id;
    // Kept through a change of conversation or model: whether the model may
    // ask this row is the user's choice, not the choice of what it points at.
    const keepOff = (next) => (row.off === true ? { ...next, off: true } : next);

    // On or off, then the name the model calls it by — `#a1` for the first
    // row — so what `ask_agent` says in the transcript can be matched to a row
    // here. In one cell, so the grid keeps its four columns.
    const on = document.createElement('input');
    on.type = 'checkbox';
    on.className = 'agent-on';
    on.checked = row.off !== true;
    on.title = on.checked
      ? 'On: the model may ask this conversation. Untick to keep it here without offering it'
      : 'Off: kept here, and not offered to the model. Tick to offer it again';
    on.setAttribute('aria-label', `Let the model ask #a${index + 1}`);
    on.addEventListener('change', () => saveAgents(rows.map((r, i) => {
      if (i !== index) return r;
      const { off: _off, ...rest } = r;
      return on.checked ? rest : { ...rest, off: true };
    })));
    const name = document.createElement('span');
    name.className = 'agent-name';
    name.textContent = `#a${index + 1}`;
    const handle = document.createElement('label');
    handle.className = 'agent-handle';
    handle.append(on, name);

    const listed = sessionList.find((s) => s.id === row.id) ?? null;
    const pick = document.createElement('select');
    pick.className = 'agent-conversation';
    pick.setAttribute('aria-label', 'Conversation');
    if (!listed) pick.append(new Option('A conversation that is gone', row.id));
    for (const s of agentChoices(rows, row.id)) pick.append(new Option(s.title || 'Untitled', s.id));
    pick.value = row.id;
    // The title in full, as it is now: the select cuts a long one short.
    hoverTitle(pick, () => {
      const chosen = sessionList.find((s) => s.id === pick.value);
      return chosen ? (chosen.title || 'Untitled') : 'A conversation that is gone';
    });
    // Another conversation is another agent: its model choice starts over.
    pick.addEventListener('change', () => saveAgents(rows.map((r, i) => (
      i === index ? keepOff({ id: pick.value, provider: null, model: null }) : r))));

    const model = agentModelSelect(row);
    model.addEventListener('change', () => {
      const [provider, chosen] = model.value ? model.value.split('::') : [null, null];
      // Another model is another decision: its rung and cache length start over.
      saveAgents(rows.map((r, i) => (i === index ? keepOff({ id: r.id, provider, model: chosen || null }) : r)));
    });
    // The model with its rung and cache length beside it, in one cell, so the
    // grid keeps its four columns.
    const pickCell = document.createElement('span');
    pickCell.className = 'agent-model-pick';
    pickCell.append(model, ...agentTuning(row, (change) => saveAgents(rows.map((r, i) => (i === index ? { ...r, ...change } : r)))));

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'linky agent-remove';
    remove.textContent = '×';
    remove.title = 'Remove this agent';
    remove.setAttribute('aria-label', 'Remove this agent');
    remove.addEventListener('click', () => saveAgents(rows.filter((_, i) => i !== index)));

    const actions = document.createElement('span');
    actions.className = 'agent-actions';
    const bare = Boolean(listed) && !ownInstruction(listed);
    actions.append(moveButton(rows, index, -1), moveButton(rows, index, 1));
    if (listed) actions.append(openButton(row.id, listed.title));
    if (listed) actions.append(rebuildButton(row, listed, bare));
    actions.append(remove);

    line.append(handle, pick, pickCell, actions, agentLine(row, listed));
    if (listed && !bare) line.append(instructionView(row.id, ownInstruction(listed)));
    if (bare) {
      // What the parent's model is told about this agent is its title and the
      // first line of its instruction. With no instruction of its own that
      // line is the default's — the same for every such agent — so the title
      // is all that tells them apart.
      line.classList.add('is-bare');
      const flag = document.createElement('p');
      flag.className = 'agent-flag';
      flag.textContent = 'No instruction of its own, so the model can tell it apart only by its title. ↻ writes one from what it has done.';
      line.append(flag);
    }
    host.append(line);
  });

  renderAgentParents();

  const add = el('agentAdd');
  if (add) {
    const left = agentChoices(rows).length;
    add.disabled = !session || rows.length >= maxAgents || left === 0;
    add.title = rows.length >= maxAgents
      ? `At most ${maxAgents} agents`
      : left === 0 ? 'No other conversation to add' : '';
  }
}

async function saveAgents(next) {
  if (!session) return;
  const id = session.id;
  // The rung and cache length only with a model the row chose, and only when
  // set — the shape the agent stores.
  const agents = next.map((a) => ({
    id: a.id,
    provider: a.provider ?? null,
    model: a.model ?? null,
    ...(a.provider && a.effort ? { effort: a.effort } : {}),
    ...(a.provider && a.cacheTtl === '1h' ? { cacheTtl: '1h' } : {}),
    ...(a.off === true ? { off: true } : {}),
  }));
  const res = await send(MSG.SESSION_PATCH, { id, agents: agents.length ? agents : null });
  if (!res.ok) {
    notice(`Could not save the agents: ${explainReply(res)}`);
    renderAgents();
    return;
  }
  // The list's copy too: another conversation's "Used as an agent by" is
  // drawn from it, and it is not read again until something says so.
  const listed = sessionList.find((s) => s.id === id);
  if (listed) listed.agents = agents.length ? agents : null;
  if (session?.id !== id) return;
  // The agent's answer: applied, or held until Apply (D471).
  session = res.data && typeof res.data === 'object' ? { ...withoutHeld(session), ...res.data } : { ...session, agents: agents.length ? agents : null };
  renderAgents();
  afterTick();
}

/**
 * The two ticks that let the model add agents and tasks itself (D313). Both
 * off until ticked, per conversation, and drawn from the record so a tick made
 * on another device arrives with its settings.
 */
// A function rather than a constant, so a render during start-up — before
// this line has run — still finds it.
function autoTicks() {
  return [['agentAuto', 'autoAgents'], ['schedulerAuto', 'autoTasks'], ['memoryAuto', 'autoMemory'], ['boardAuto', 'autoBoard']];
}

/** Whether a tick is on: memory's is on unless turned off (D399); the others are off unless turned on. */
function autoTickOn(field, record) {
  return field === 'autoMemory' ? record?.[field] !== false : record?.[field] === true;
}

function renderAutoTicks() {
  // As they will be, held ticks included (D471).
  const shown = ticked();
  for (const [id, field] of autoTicks()) {
    const box = el(id);
    if (!box) continue;
    box.checked = autoTickOn(field, shown);
    box.disabled = !session;
  }
  renderHeldNotes();
}

/**
 * The conversation with its held ticks laid over the applied ones (D471):
 * what the tabs draw. The applied values stay on `session` itself, which is
 * what every turn is sent with until Apply.
 */
function ticked() {
  if (!session?.pending || typeof session.pending !== 'object') return session;
  return { ...session, ...session.pending };
}

/**
 * The conversation without its held ticks, before an answer from the agent
 * is laid over it: an answer with none held carries no `pending` (D471).
 */
function withoutHeld(record) {
  const { pending: _held, ...rest } = record ?? {};
  return rest;
}

/** Each tab's note that its ticks are held until Apply (D471), while any are. */
function renderHeldNotes() {
  const held = Boolean(session?.pending && Object.keys(session.pending).length);
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
  for (const note of document.querySelectorAll('[data-held]')) {
    note.hidden = !held;
    note.textContent = held
      ? 'Changes here are held until you press Apply in Overview, so the cache is kept. The model is told about them now.'
      : '';
  }
}

async function saveAutoTick(field, on) {
  if (!session) return;
  const id = session.id;
  // Drawn at once as chosen; the answer says whether it is held (D471).
  const before = session;
  session = { ...session, pending: { ...(session.pending ?? {}), [field]: on } };
  const res = await send(MSG.SESSION_PATCH, { id, [field]: on });
  if (!res.ok) {
    notice(`Could not save that: ${explainReply(res)}`);
    if (session?.id === id) session = before;
  } else if (session?.id === id) {
    // An answer that says nothing of it is taken as applied.
    const said = res.data && typeof res.data === 'object' && (Object.hasOwn(res.data, field) || Object.hasOwn(res.data, 'pending'));
    session = { ...withoutHeld(session), ...(said ? res.data : { [field]: on }) };
  }
  if (session?.id !== id) return;
  renderAutoTicks();
  // Refine is drawn only while the model may change memory (D403).
  if (field === 'autoMemory') drawMemory();
  // The tools the next turn is offered changed; Overview lists them, and the
  // rung picker follows whether the run is held (D469).
  afterTick();
}

for (const [id, field] of autoTicks()) {
  el(id)?.addEventListener('change', (event) => saveAutoTick(field, event.target.checked));
}

/**
 * Read the conversation list again for the Agents tab: who has this one as
 * an agent is in other conversations' `agents`, which the copy here may not
 * have seen change. The list and the picker only — nothing is opened.
 */
async function refreshAgentLinks() {
  const res = await send(MSG.SESSIONS);
  if (!res.ok || !Array.isArray(res.data?.sessions)) return;
  sessionList = res.data.sessions;
  renderSessionPicker();
  if (chatSection === 'agents') renderAgents();
  // Its idle countdown is in Now too (D476).
  if (chatSection === 'overview') refreshOverviewNow();
}

/**
 * Add one row, on the first conversation not yet taken. From the rows as the
 * tab shows them, held ones included (D471, D548): it read the applied rows,
 * so while a cache run held the first add, the next press added that same
 * conversation again and the tab never grew past one.
 */
function addAgentRow() {
  const shown = ticked();
  const rows = Array.isArray(shown?.agents) ? shown.agents : [];
  const first = agentChoices(rows)[0];
  if (first) saveAgents([...rows, { id: first.id, provider: null, model: null }]);
}

el('agentAdd')?.addEventListener('click', () => addAgentRow());

/* ---------- Chat: the queue (D459) ---------- */

/**
 * An `activity` frame about agents: a task, a summary or an idle countdown
 * beginning or ending (D445, D458) redraws the Agents tab's count line; a
 * queue changing (D459) redraws this conversation's card and that line.
 */
function agentActivity(event) {
  const agentsShowing = activeView === 'chat' && chatSection === 'agents';
  // Overview's Now shows this conversation's own countdown (D476).
  const overviewShowing = activeView === 'chat' && chatSection === 'overview';
  if (event.change === 'working' && (agentsShowing || overviewShowing)) refreshAgentLinks();
  if (event.change === 'queue') {
    if (event.id === session?.id) loadQueueCard();
    if (agentsShowing) refreshAgentLinks();
  }
}

/**
 * The open conversation's queue (D459), as the agent last said: one line
 * (D475) of what waits to be sent into it — the person's queued messages,
 * scheduled fires and agents' answers — and the agent tasks it queued.
 * Drawn in a list opened from Queue in the chat bar (D473).
 */
let queueView = null;
/** Whether the list is open (D473): only its button opens and closes it. */
let queueOpen = false;
/** Whether the handled tasks are listed, or folded behind "Show N handled" (D473). */
let queueShowHandled = false;
/**
 * The room the list keeps clear above the chat bar (D486): the 4px it opens
 * above the bar and a gap under the top of the transcript.
 */
const QUEUE_GAP = 12;
/** The rows' balloon (D486): one anchor for every row, made on first use. */
let queueTipAnchor = null;
/** The row whose balloon is showing, by its item id, so a redraw keeps it. */
let queueTipItem = null;
/** The longest text a row's balloon quotes. */
const QUEUE_TIP_MAX = 400;

/**
 * Everything the list numbers, in the order it goes (D475): what is being
 * sent now, then the line, then the agent tasks still on a subagent in the
 * order queued — their place in the line is set when they answer.
 */
function queueEntries(view) {
  const line = Array.isArray(view?.line) ? view.line : [];
  const tasks = Array.isArray(view?.tasks) ? view.tasks : [];
  const out = [];
  if (view?.sending) out.push({ ...view.sending, now: true });
  out.push(...line);
  for (const t of tasks) if (t.state === 'waiting' || t.state === 'running') out.push({ ...t, kind: 'task' });
  return out;
}

/**
 * What the Queue button says (D473, D475): `Queue (n)`, with `· approval`
 * when a task waits for one, else `· paused` after a restart; `Close Queue`
 * while the list is open.
 */
function queueLabel(view, open = queueOpen) {
  const tasks = Array.isArray(view?.tasks) ? view.tasks : [];
  const approval = tasks.some((t) => t.state === 'running' && t.progress?.approval);
  const paused = Boolean(view?.paused);
  if (open) return { text: 'Close Queue', approval, paused };
  const flag = approval ? ' · approval' : (paused ? ' · paused' : '');
  return { text: `Queue (${queueEntries(view).length})${flag}`, approval, paused };
}

/** Open or close the list (D473). */
function toggleQueue() {
  queueOpen = !queueOpen;
  renderQueueCard(queueView);
}

/** `1st`, `2nd`, `3rd`, `4th`. */
function placeLabel(n) {
  const tail = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
  return `${n}${tail}`;
}

/**
 * A queued message's text, its attachments by where they are (D528). A
 * queued message is text, so nothing rides inline: a file's and a picked
 * element's lines are in the box already, and a picture is in Files → Uploads
 * from when it was attached, its line saying so. One that could not be saved
 * then is saved now, its line added; `{ error }` when it still cannot be.
 */
async function queuedText(text) {
  let out = text;
  for (const item of attachedTabsContext.filter((it) => it.image && !it.path)) {
    const res = item.blob
      ? await uploadBlob(item.blob, nameWithExtension(item.name, item.blob.type || item.mediaType))
      : { ok: false };
    if (!res.ok) return { error: `Could not save ${item.name ?? 'a picture'} to Files, so it can't be queued: send it once this ends, or remove it.` };
    const kept = { ...item, path: res.data.path, url: res.data.path, savedName: res.data.name, savedBytes: res.data.bytes };
    attachedTabsContext = attachedTabsContext.map((it) => (it === item ? kept : it));
    out = `${imageReference(kept)}\n\n${out}`;
  }
  return { text: out.split(PICTURE_INLINE).join(PICTURE_QUEUED) };
}

/**
 * Queue the person's message while a turn runs or the conversation is
 * compacted (D528): sent when it is next free, ahead of any agent answer
 * waiting. Its attachments go by path (`queuedText`), and its pictures are
 * spent, as a sent message's are. True when it was queued (D490: Send's fit
 * hands one here, `quiet` where it has another way to send it).
 */
async function queueMessage(text, { steer = false, quiet = false } = {}) {
  if (!session?.id) return false;
  const id = session.id;
  const queued = await queuedText(text);
  if (queued.error) {
    if (!quiet) notice(queued.error);
    return false;
  }
  input.value = '';
  const res = await send(MSG.QUEUE_ADD, { id, text: queued.text, ...(steer ? { steer: true } : {}) });
  if (!res.ok) {
    input.value = text;
    notice(`Could not queue it: ${explainReply(res)}`);
    return false;
  }
  if (attachedTabsContext.some((it) => it.image)) {
    attachedTabsContext = attachedTabsContext.filter((it) => !it.image);
    updateAttachmentUI();
  }
  if (session?.id === id) renderQueueCard(res.data?.queue ?? null);
  return true;
}

async function loadQueueCard() {
  const id = session?.id;
  if (!id) {
    renderQueueCard(null);
    return;
  }
  const res = await send(MSG.QUEUE_GET, { id });
  if (session?.id !== id) return;
  renderQueueCard(res.ok ? res.data : null);
}

/** Read the queue again from the agent (D475): a frame missed is put right here. */
async function refreshQueue(button) {
  const id = session?.id;
  if (!id) return;
  button.textContent = 'Refreshing…';
  button.disabled = true;
  const res = await send(MSG.QUEUE_GET, { id });
  if (session?.id !== id) return;
  if (!res.ok) {
    button.textContent = 'Refresh';
    button.disabled = false;
    notice(`Could not refresh the queue: ${explainReply(res)}`);
    return;
  }
  renderQueueCard(res.data);
}

/** Resume a queue the agent's restart paused (D475): sent in order from here. */
async function resumeQueue() {
  if (!session?.id) return;
  const res = await send(MSG.QUEUE_RESUME, { id: session.id });
  if (!res.ok) {
    notice(`Could not resume the queue: ${explainReply(res)}`);
    return;
  }
  renderQueueCard(res.data?.queue ?? null);
}

/** Where one queued task is, in words, for its row. */
function queueTaskState(row, view = queueView) {
  const ended = row.status && row.status !== 'done' ? ` (${row.status})` : '';
  const place = `${placeLabel(row.position ?? 1)} for ${row.agent ?? 'its agent'}`;
  switch (row.state) {
    case 'waiting':
      // Held after a restart (D475), the one it stopped saying so.
      if (view?.paused) return row.stopped ? 'stopped by restart' : `held · ${place}`;
      return row.stopped ? `restarting · ${place}` : `waiting · ${place}`;
    case 'running':
      if (row.progress?.approval) return `waiting for approval in “${row.title ?? 'its conversation'}”`;
      if (Number.isFinite(row.progress?.chars)) return `running · ${row.progress.chars.toLocaleString()} chars`;
      return 'running';
    case 'answered': return view?.sending?.taskId === row.id || view?.sending?.taskIds?.includes(row.id) ? `answered${ended} · being handled` : `answered${ended} · waiting for its turn`;
    case 'handled': return `answered${ended} · handled`;
    default: return row.state ?? '';
  }
}

/** Where one entry of the line is (D475): the next one says so; after a restart, all are held. */
function queueEntryState(entry, next, view = queueView) {
  // Sent once the agent has compacted it to fit (D490).
  if (entry.now && entry.kind === 'prompt' && conversationLocked()) return 'compacting to fit, then sent';
  if (entry.now) return 'sending now';
  // Queued while it is compacted (D528): sent once that is done.
  if (entry.kind === 'prompt' && !entry.steer && !view?.paused && conversationLocked()) {
    return `after compacting · ${next ? 'sent next' : 'waiting'}`;
  }
  if (entry.kind === 'task') return queueTaskState(entry, view);
  const ended = entry.kind === 'answer' && entry.status && entry.status !== 'done' ? ` (${entry.status})` : '';
  // A steer waits for the running turn's next round (D478).
  if (entry.kind === 'prompt' && entry.steer && !view?.paused) return 'steer · next round';
  // An agent's note (D487): taken by a running turn, else with its task's answer.
  if (entry.kind === 'note' && entry.waits && !view?.paused) return 'note · next round or with its answer';
  if (entry.kind === 'note') return `note · ${view?.paused ? 'held' : (next ? 'sent next' : 'waiting')}`;
  const where = view?.paused ? 'held' : (next ? 'sent next' : 'waiting');
  return entry.kind === 'answer' ? `answered${ended} · ${where}` : where;
}

/** The Scheduler tab's `#t` numbers for this conversation's tasks, by its row order. */
function scheduledNumbers(view, sessionId = session?.id) {
  const list = Array.isArray(view?.scheduledTasks) ? view.scheduledTasks : [];
  const ordered = orderedTasks(list, sessionId ? readTaskOrder(sessionId) : []);
  return new Map(ordered.map((t, i) => [t.id, i + 1]));
}

function queueButton(text, label, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'linky';
  button.textContent = text;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', onClick);
  return button;
}

async function cancelQueued(taskId = null) {
  if (!session?.id) return;
  const res = await send(MSG.QUEUE_CANCEL, { id: session.id, ...(taskId ? { taskId } : {}) });
  if (!res.ok) {
    notice(`Could not cancel: ${explainReply(res)}`);
    return;
  }
  renderQueueCard(res.data?.queue ?? null);
}

async function unqueueMessage(itemId) {
  if (!session?.id) return;
  const res = await send(MSG.QUEUE_REMOVE, { id: session.id, itemId });
  if (!res.ok) {
    notice(`Could not take it back: ${explainReply(res)}`);
    return;
  }
  renderQueueCard(res.data?.queue ?? null);
}

/** One row of the list (D475): its number, `#sq` or `#aq`, who, what, where, and what can be done. */
function queueRow(entry, number, { view, numbers, next }) {
  const row = document.createElement('div');
  row.className = `queue-row queue-${entry.kind}${entry.kind === 'task' ? ` queue-${entry.state}` : ''}`;
  row.dataset.item = entry.id;
  const cell = (cls, text) => {
    const span = document.createElement('span');
    span.className = cls;
    span.textContent = text;
    return span;
  };
  // An agent's note (D487) is a message too, from the agent.
  const tag = entry.kind === 'scheduled' ? '#sq' : (entry.kind === 'prompt' || entry.kind === 'note' ? '#msg' : '#aq');
  let who = 'You';
  let what = entry.text ?? '';
  if (entry.kind === 'note') who = entry.agent ?? 'Agent';
  if (entry.kind === 'scheduled') {
    const n = numbers.get(entry.taskId);
    who = n ? `#t${n}` : '#t–';
    const fired = view?.paused && Number.isFinite(entry.firedAt) ? ` · fired ${stamp(entry.firedAt)}` : '';
    what = `${(numbers.has(entry.taskId) && view?.scheduledTasks?.find((t) => t.id === entry.taskId)?.description) || entry.text || ''}${fired}`;
  } else if (entry.kind !== 'prompt' && entry.kind !== 'note') {
    who = entry.agent ?? 'agent';
    what = entry.task ?? '';
  }
  const state = queueEntryState(entry, next, view);
  row.append(cell('queue-num', number), cell('queue-tag', tag), cell('queue-who', who), cell('queue-what', oneLine(what)), cell('queue-state', state));
  // Its balloon (D486): who, the whole text the row cuts short, and where it is.
  row.dataset.tip = [entry.title ? `${who} (“${entry.title}”)` : who, queueTipText(what), state].filter(Boolean).join(' · ');
  const tip = (e) => {
    const button = e?.target?.closest?.('button');
    queueTipItem = entry.id;
    showQueueTip(button ?? row, button ? button.getAttribute('aria-label') : row.dataset.tip);
  };
  row.addEventListener('mouseover', tip);
  row.addEventListener('focusin', tip);
  row.addEventListener('mouseleave', hideQueueTip);
  row.addEventListener('focusout', hideQueueTip);
  // Being sent, or handled: nothing to take back or cancel.
  if (entry.now || entry.state === 'handled') return row;
  if (entry.kind === 'prompt') row.append(queueButton('×', entry.steer ? 'Take back this steer' : 'Take back this queued message', () => unqueueMessage(entry.id)));
  else if (entry.kind === 'scheduled') row.append(queueButton('×', 'Drop this waiting copy; the scheduled task stays', () => unqueueMessage(entry.id)));
  else if (entry.kind === 'note') row.append(queueButton('×', 'Don\'t send this note here; the agent goes on with its task', () => unqueueMessage(entry.id)));
  // The agent has finished (D478): this only keeps its answer from being sent here.
  else if (entry.kind === 'answer') row.append(queueButton('×', 'Don\'t send this answer here — it stays in the agent\'s conversation', () => cancelQueued(entry.taskId)));
  else {
    if (entry.state === 'running' && entry.progress?.approval) {
      row.append(queueButton('Open', `Open “${entry.title ?? 'its conversation'}” to answer the approval`, () => openSession(entry.childId)));
    }
    row.append(queueButton('Cancel', 'Cancel this agent task', () => cancelQueued(entry.id)));
  }
  return row;
}

/** A row's text for its balloon: on one line, whole up to `QUEUE_TIP_MAX` characters. */
function queueTipText(text) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > QUEUE_TIP_MAX ? `${flat.slice(0, QUEUE_TIP_MAX - 1)}…` : flat;
}

/**
 * The anchor the rows' balloon is drawn from (D486). balloon.css draws from
 * the element it is on, and a row's own balloon would be clipped by the rows'
 * scroller — the top row's, which opens upward, cut off entirely. So one span,
 * fixed and outside the scroller, is moved over the row (or button) pointed
 * at and pinned open with its text; balloon.css draws its `up` balloon from it.
 */
function queueTip() {
  if (queueTipAnchor) return queueTipAnchor;
  const anchor = document.createElement('span');
  anchor.className = 'queue-tip';
  anchor.hidden = true;
  anchor.setAttribute('aria-hidden', 'true');
  anchor.setAttribute('data-balloon-pos', 'up');
  anchor.setAttribute('data-balloon-length', 'xlarge');
  document.body.append(anchor);
  queueTipAnchor = anchor;
  return anchor;
}

function showQueueTip(target, text) {
  if (!target || !text) return hideQueueTip();
  const anchor = queueTip();
  const box = target.getBoundingClientRect?.() ?? { left: 0, top: 0, width: 0 };
  anchor.style.left = `${box.left}px`;
  anchor.style.top = `${box.top}px`;
  anchor.style.width = `${box.width}px`;
  anchor.setAttribute('aria-label', text);
  anchor.setAttribute('data-balloon-visible', '');
  anchor.hidden = false;
}

function hideQueueTip() {
  queueTipItem = null;
  if (!queueTipAnchor) return;
  queueTipAnchor.hidden = true;
  queueTipAnchor.removeAttribute('data-balloon-visible');
}

/**
 * How tall the list may be (D486): from the chat bar up to the top of the
 * transcript, less `QUEUE_GAP`. The heading stays; the rows scroll in the rest.
 */
function sizeQueueCard(host) {
  if (!host?.style) return;
  const bar = host.parentElement?.getBoundingClientRect?.();
  const top = document.querySelector?.('.log-wrap')?.getBoundingClientRect?.();
  const room = bar && top ? Math.floor(bar.top - top.top - QUEUE_GAP) : 0;
  host.style.maxHeight = room > 0 ? `${room}px` : '';
}

/**
 * The list (D459), opened from Queue in the chat bar (D473): the button is
 * hidden with nothing queued, reads `Queue (n)` and `Close Queue` (D475), and
 * only it opens and closes the list, which also closes when the queue
 * empties. One line (D475), numbered 1, 2, 3… in the order it goes and drawn
 * highest first, so 1 — next — is at the foot, nearest the bar; as tall as
 * the room above the bar, then it scrolls, opened at the foot (D486). The heading: what is in it, or that a
 * restart paused it, with Resume, Refresh and Cancel all. The handled tasks
 * are folded behind "Show N handled", under the line.
 */
function renderQueueCard(view) {
  queueView = view;
  const host = el('queueCard');
  const button = el('queueToggle');
  if (!host) return;
  // Where the list was scrolled, from its foot, kept across a redraw.
  const old = host.querySelector?.('.queue-rows');
  const fromFoot = old ? Math.max(0, (old.scrollHeight ?? 0) - (old.scrollTop ?? 0) - (old.clientHeight ?? 0)) : 0;
  host.replaceChildren();
  const entries = queueEntries(view);
  const tasks = Array.isArray(view?.tasks) ? view.tasks : [];
  const handled = tasks.filter((t) => t.state === 'handled');
  const tipFor = queueTipItem;
  hideQueueTip();
  if (!entries.length && !handled.length) {
    queueOpen = false;
    queueShowHandled = false;
    host.hidden = true;
    if (button) {
      button.hidden = true;
      button.setAttribute('aria-expanded', 'false');
    }
    return;
  }
  if (button) {
    const { text, approval, paused } = queueLabel(view);
    button.hidden = false;
    button.textContent = text;
    button.classList.toggle('queue-attention', !queueOpen && (approval || paused));
    button.setAttribute('aria-expanded', queueOpen ? 'true' : 'false');
  }
  host.hidden = !queueOpen;

  const head = document.createElement('div');
  head.className = 'queue-head';
  const title = document.createElement('strong');
  const count = (kind) => entries.filter((e) => e.kind === kind).length;
  // An agent's note is a message too (D487).
  const messages = count('prompt') + count('note');
  const fires = count('scheduled');
  const agentTasks = count('answer') + count('task');
  const parts = [];
  if (messages) parts.push(`${messages} message${messages === 1 ? '' : 's'}`);
  if (fires) parts.push(`${fires} scheduled`);
  if (agentTasks) parts.push(`${agentTasks} agent task${agentTasks === 1 ? '' : 's'}`);
  title.textContent = view?.paused ? 'Queue · paused after the agent restarted' : `Queue${parts.length ? ` · ${parts.join(' · ')}` : ''}`;
  head.append(title);
  if (view?.paused) head.append(queueButton('Resume', 'Send what is queued, in order, and restart what the restart stopped', () => resumeQueue()));
  const refresh = queueButton('Refresh', 'Read the queue again from the agent', () => refreshQueue(refresh));
  head.append(refresh);
  if (tasks.some((r) => r.state !== 'handled')) head.append(queueButton('Cancel all', 'Cancel every agent task this conversation queued', () => cancelQueued()));
  host.append(head);
  if (view?.blocked) {
    const why = document.createElement('div');
    why.className = 'queue-blocked';
    why.textContent = view.blocked;
    host.append(why);
  }

  const rows = document.createElement('div');
  rows.className = 'queue-rows';
  const numbers = scheduledNumbers(view);
  const firstWaiting = entries.findIndex((e) => !e.now);
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    rows.append(queueRow(entries[i], String(i + 1), { view, numbers, next: i === firstWaiting }));
  }
  if (handled.length) {
    const more = document.createElement('div');
    more.className = 'queue-more';
    more.append(queueButton(queueShowHandled ? 'Hide handled' : `Show ${handled.length} handled`, 'Show or hide the tasks already handled', () => {
      queueShowHandled = !queueShowHandled;
      renderQueueCard(queueView);
    }));
    rows.append(more);
    if (queueShowHandled) {
      for (const task of handled) {
        rows.append(queueRow({ ...task, kind: 'task' }, '✓', { view, numbers, next: false }));
      }
    }
  }
  host.append(rows);
  // As tall as the room above the bar, then it scrolls (D486; was ten rows),
  // opened at its foot, where the next one is.
  if (queueOpen) sizeQueueCard(host);
  holdQueuePlace(rows, fromFoot);
  // A scrolled row moves out from under its balloon.
  rows.addEventListener('scroll', hideQueueTip);
  // A redraw replaces the row pointed at: its balloon stays if it is still there.
  const again = tipFor && queueOpen ? Array.from(rows.children ?? []).find((r) => r.dataset?.item === tipFor) : null;
  if (again?.matches?.(':hover')) {
    queueTipItem = tipFor;
    showQueueTip(again, again.dataset.tip);
  }
}

/**
 * The queue's rows, drawn again, put back where the reader had them (D475):
 * the same distance from the foot, so a list at its foot (where the next one
 * is, and where it opens) stays there, and one scrolled up is not moved by an
 * update arriving. Not an auto-scroll: it never goes anywhere the reader was
 * not. Called from `renderQueueCard` alone.
 */
function holdQueuePlace(rows, fromFoot) {
  rows.scrollTop = Math.max(0, (rows.scrollHeight ?? 0) - (rows.clientHeight ?? 0) - fromFoot);
}

el('queueToggle')?.addEventListener('click', toggleQueue);
// The room changes with the window and with the composer's height (D486).
const resizeQueue = () => {
  if (queueOpen) renderQueueCard(queueView);
};
window.addEventListener('resize', resizeQueue);
if (typeof ResizeObserver === 'function' && document.querySelector('.log-wrap')) {
  new ResizeObserver(resizeQueue).observe(document.querySelector('.log-wrap'));
}

/* ---------- Chat: scheduler ---------- */

/**
 * The open conversation's scheduled tasks, as the agent last said.
 *
 * Read when the tab opens, when another conversation is opened with it open,
 * and on `scheduler_changed` — which the agent sends for every change,
 * including the ones its own loop makes. The agent sends the tasks; this tab
 * only edits them.
 */
let schedulerTasks = [];
/** What an empty ping sends, as the agent's `PING_TEXT` (D366). */
const PING_TEXT = 'ping';
/** Which conversation `schedulerTasks` belongs to. */
let schedulerFor = null;
/** `scheduler.maxPerConversation`, from the list's answer. 20 until it has said. */
let schedulerLimit = 20;
/** The shells a command task can pick, and the machine's default, from the list's answer (D289). */
let schedulerShells = { options: [], defaultId: null };
/**
 * The row Add task made, not yet saved.
 *
 * The agent refuses a task with no prompt, so a new row lives only here until
 * its prompt has words; it carries its own conversation so a save that lands
 * after a switch still goes where it was typed.
 */
let draftTask = null;
let draftSaving = false;
/** The pending save per row, 500 ms after its last keystroke. */
const taskTimers = new Map();

/** `<input type="datetime-local">` speaks local time; the agent speaks epoch milliseconds. */
function toLocalInput(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function fromLocalInput(value) {
  // A date-time with no offset is read as local time, which is what the
  // control shows. Seconds may be absent when they are zero.
  const t = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(t) ? t : null;
}

/**
 * What the chip says: when the task last fired, `2026-10-07 (Wed) 14:03:22`,
 * in local time, or `never`. The day name is spelled here rather than asked
 * of the locale, so it is the same three letters on every machine.
 */
function firedLabel(ms) {
  if (!Number.isFinite(ms)) return 'never';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()];
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} (${day}) ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function loadScheduler() {
  const id = session?.id ?? null;
  if (!id) {
    schedulerTasks = [];
    schedulerFor = null;
    renderScheduler();
    return;
  }
  const res = await send(MSG.SCHEDULER_LIST, { sessionId: id });
  if (session?.id !== id) return;
  if (!res.ok) {
    showError(el('schedulerList'), `Could not load the scheduled tasks: ${explainReply(res)}`);
    return;
  }
  schedulerTasks = Array.isArray(res.data?.tasks) ? res.data.tasks : [];
  schedulerFor = id;
  const limit = res.data?.limits?.maxPerConversation;
  if (Number.isInteger(limit) && limit > 0) schedulerLimit = limit;
  if (Array.isArray(res.data?.shells?.options)) schedulerShells = res.data.shells;
  renderScheduler();
}

/*
 * The order the rows are shown in, as this viewer dragged them (D290).
 *
 * Display only: it says nothing about when or how a task runs, which the agent
 * decides from each task's own time. Kept per conversation in this browser's
 * storage, a convenience that may come back empty — a private window, cleared
 * site data — and then the rows are simply in the order they were added.
 */
function taskOrderKey(sessionId) {
  return `aida.schedulerOrder.${sessionId}`;
}

function readTaskOrder(sessionId) {
  try {
    const ids = JSON.parse(localStorage.getItem(taskOrderKey(sessionId)) ?? '[]');
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function writeTaskOrder(sessionId, ids) {
  try {
    localStorage.setItem(taskOrderKey(sessionId), JSON.stringify(ids));
  } catch { /* storage refused: the order lasts until the next redraw */ }
}

/** The tasks in the dragged order; any it does not name (new ones) after, oldest first. */
function orderedTasks(tasks, order) {
  const rank = new Map(order.map((id, i) => [id, i]));
  const at = (t) => (rank.has(t.id) ? rank.get(t.id) : Number.MAX_SAFE_INTEGER);
  return [...tasks].sort((a, b) => (at(a) - at(b)) || (a.createdAt - b.createdAt));
}

/**
 * `#t1`, `#t2`… by row, as the Agents tab names `#a1`: a drag renumbers. The
 * ▲ and ▼ are switched off where they would go nowhere: the top, the bottom,
 * and the unsaved row, which always stays last.
 */
function numberTasks() {
  const rows = [...(el('schedulerList')?.querySelectorAll(':scope > .task-row') ?? [])];
  const saved = rows.filter((r) => r.dataset.task !== 'draft');
  rows.forEach((row, i) => {
    const handle = row.querySelector('.task-handle');
    handle.textContent = `#t${i + 1}`;
    handle.setAttribute('aria-label', `Task ${i + 1}. Drag, or press the up and down arrows, to move it; the order is for display only`);
    const at = saved.indexOf(row);
    row.querySelector('.task-up').disabled = at <= 0;
    row.querySelector('.task-down').disabled = at < 0 || at === saved.length - 1;
  });
}

/** Save the rows' order as they now stand on screen, draft left out. */
function saveTaskOrderFromRows() {
  if (!session) return;
  const ids = [...(el('schedulerList')?.querySelectorAll(':scope > .task-row') ?? [])]
    .map((r) => r.dataset.task)
    .filter((id) => id && id !== 'draft');
  writeTaskOrder(session.id, ids);
}

/** Put `row` before `before` (or last), never below the unsaved draft. */
function placeTaskRow(row, before) {
  const host = el('schedulerList');
  const draft = host.querySelector('.task-row[data-task="draft"]');
  const target = before ?? (draft && draft !== row ? draft : null);
  if (target !== row && target !== row.nextSibling) host.insertBefore(row, target);
}

/**
 * Drag a row by its `#tN` handle, with a mouse or a finger: pointer events,
 * captured on the handle, so the drag follows wherever the pointer goes. The
 * row moves live, in front of the first other row whose middle is below the
 * pointer; letting go keeps the order.
 */
function startTaskDrag(row, handle, event) {
  if (row.dataset.task === 'draft' || (event.button !== undefined && event.button !== 0)) return;
  event.preventDefault?.();
  handle.setPointerCapture?.(event.pointerId);
  row.classList.add('is-dragging');
  const host = el('schedulerList');
  const move = (e) => {
    const others = [...host.querySelectorAll(':scope > .task-row')].filter((r) => r !== row && r.dataset.task !== 'draft');
    const before = others.find((r) => {
      const box = r.getBoundingClientRect();
      return e.clientY < box.top + box.height / 2;
    }) ?? null;
    placeTaskRow(row, before);
    numberTasks();
  };
  const end = () => {
    handle.removeEventListener?.('pointermove', move);
    handle.removeEventListener?.('pointerup', end);
    handle.removeEventListener?.('pointercancel', end);
    row.classList.remove('is-dragging');
    saveTaskOrderFromRows();
    numberTasks();
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

/** The keyboard's drag: up or down one row from the focused handle. */
function moveTaskRow(row, step) {
  if (row.dataset.task === 'draft') return;
  const rows = [...el('schedulerList').querySelectorAll(':scope > .task-row')].filter((r) => r.dataset.task !== 'draft');
  const at = rows.indexOf(row);
  const to = at + step;
  if (at < 0 || to < 0 || to >= rows.length) return;
  placeTaskRow(row, step < 0 ? rows[to] : (rows[to + 1] ?? null));
  saveTaskOrderFromRows();
  numberTasks();
  row.querySelector('.task-handle').focus();
}

/**
 * When an `every` task fires next, as the chip writes a time: `next 2026-10-08
 * (Thu) 09:00:00`; `off` while it is off. An `at` task says something only
 * when its time has gone by unsent: it is saved, and it will not fire.
 */
function nextLabel(task) {
  if (task.when !== 'every') {
    const missed = Number.isFinite(task.at) && task.at <= Date.now() && task.firedFor !== task.at;
    return missed ? 'time passed; set a later one to send it' : '';
  }
  if (task.enabled === false) return 'off';
  return Number.isFinite(task.next) ? `next ${firedLabel(task.next)}` : 'never fires';
}

/**
 * Show the controls this row's kind and timing use, and hide the rest: the
 * shell only for a command, the date for `at`, the cron line and its next
 * time for `every`.
 */
function paintTaskShape(row, { kind, when }) {
  row.querySelector('.task-shell').hidden = kind !== 'command';
  // A command runs no model: no model to choose.
  row.querySelector('.task-sendwith').hidden = kind === 'command';
  row.querySelector('.task-time').hidden = when !== 'at';
  row.querySelector('.task-cron').hidden = when !== 'every';
  row.querySelector('.task-next').hidden = when !== 'every';
  row.querySelector('.task-prompt').placeholder = kind === 'command' ? 'Command to run' : (kind === 'ping' ? PING_TEXT : 'What to send');
  row.querySelector('.task-prompt').setAttribute('aria-label', kind === 'command' ? 'Command' : (kind === 'ping' ? 'Ping' : 'Prompt'));
}

/** Say why a row's last change was refused, under the row; `''` clears it. */
function taskProblem(row, text) {
  let note = row.querySelector('.task-error');
  if (!text) {
    note?.remove();
    return;
  }
  if (!note) {
    note = document.createElement('p');
    note.className = 'task-error';
    row.append(note);
  }
  note.textContent = text;
}

/** Fill in what a row shows that is not typed into: the chip and the buttons. */
function paintTaskStatus(row, task) {
  const draft = !task.id;
  const by = row.querySelector('.task-by');
  if (by) {
    // Switched on by the model (D479): only where the shell mode lets the
    // command run unattended, and checked again when it fires.
    const armed = task.kind === 'command' && task.enabled !== false && task.armedBy?.by === 'model';
    const model = armed || task.createdBy?.by === 'model';
    by.hidden = !model;
    by.textContent = armed ? 'Switched on by the model' : (model ? 'Added by the model' : '');
    by.title = armed
      ? 'The model switched this command on because the shell settings let it run without asking (auto, or an allowlist match). It is checked against them again when it fires. Switch it off and on yourself to make it yours.'
      : model
        ? (task.kind === 'command'
          ? 'The model added this command. It stays off until you turn it on, unless the shell settings let it run without asking.'
          : 'The model added this task while it answered.')
        : '';
  }
  // Off: drawn pink, on green, and an off task's time passes unfired (D291).
  row.classList.toggle('is-disabled', task.enabled === false);
  const chip = row.querySelector('.task-chip');
  chip.textContent = firedLabel(task.lastFiredAt);
  chip.classList.toggle('is-error', Boolean(task.lastError));
  chip.title = task.lastError
    ? `Last fire failed: ${task.lastError}`
    : (Number.isFinite(task.lastFiredAt) ? 'When it last fired' : 'It has not fired yet');

  const command = task.kind === 'command';
  const now = row.querySelector('.task-send');
  now.textContent = task.approval
    ? 'Waiting'
    : task.state === 'running' ? (command ? 'Running' : 'Sending') : (task.state === 'queued' ? 'Queued' : (command ? 'Run now' : 'Send now'));
  now.disabled = draft || Boolean(task.state);
  now.title = draft
    ? `Give it ${command ? 'a command' : 'a prompt'} first`
    : (task.state
      ? (command ? 'It runs when the task before it is done' : 'It will send when the conversation is free')
      : (command ? 'Run it now, in a window; its time still fires' : 'Send its prompt now; the time still fires'));

  const copy = row.querySelector('.task-copy');
  copy.disabled = draft || schedulerTasks.length >= schedulerLimit;

  const next = row.querySelector('.task-next');
  next.textContent = nextLabel(task);
  // An `at` row shows the line only to say its time has passed.
  if (task.when !== 'every') next.hidden = !next.textContent;

  // A command waiting on the shell approval settings: Allow or Deny, here.
  let approval = row.querySelector('.task-approval');
  if (!task.approval) {
    approval?.remove();
    return;
  }
  if (!approval || approval.dataset.job !== task.approval.jobId) {
    approval?.remove();
    approval = document.createElement('div');
    approval.className = 'task-approval';
    approval.dataset.job = task.approval.jobId;
    const what = document.createElement('span');
    what.className = 'task-approval-text';
    what.textContent = `Run in ${task.approval.shellLabel ?? task.approval.shell ?? 'the shell'}?`;
    const allow = document.createElement('button');
    allow.type = 'button';
    allow.className = 'linky task-allow';
    allow.textContent = 'Allow';
    const deny = document.createElement('button');
    deny.type = 'button';
    deny.className = 'linky task-deny';
    deny.textContent = 'Deny';
    const decide = (approved) => decideTask(row, task.approval.jobId, approved);
    allow.addEventListener('click', () => decide(true));
    deny.addEventListener('click', () => decide(false));
    approval.append(what, allow, deny);
    row.append(approval);
  }
}

/** Answer a scheduled command's approval, through the same route as the chat's card. */
async function decideTask(row, jobId, approved) {
  for (const b of row.querySelectorAll('.task-approval button')) b.disabled = true;
  const res = await send(MSG.EXEC_DECISION, { jobId, approved });
  if (!res.ok) taskProblem(row, `Could not answer it: ${explainReply(res)}`);
}

/** A `<select>` with these `[value, label]` options and this one chosen. */
function taskSelect(className, label, options, value) {
  const select = document.createElement('select');
  select.className = className;
  select.setAttribute('aria-label', label);
  for (const [v, text] of options) {
    const option = document.createElement('option');
    option.value = v;
    option.textContent = text;
    select.append(option);
  }
  select.value = value;
  return select;
}

/**
 * A prompt task's model (D363): "The conversation's model", then the chat
 * picker's list. A chosen model no longer offered stays shown as unavailable,
 * as it does in the chat picker.
 */
function taskModelSelect(task) {
  const select = document.createElement('select');
  select.className = 'task-model';
  select.setAttribute('aria-label', 'Model this task is sent with');
  select.append(new Option('The conversation’s model', ''));
  const choices = chatChoices(providerCache);
  const current = taskModelKey(task);
  if (current && !choices.some((c) => choiceKey(c) === current)) {
    select.append(new Option(`${displayChoiceLabel(current)}${unofferedNote(current)}`, current));
  }
  for (const choice of choices) select.append(new Option(choice.label, choiceKey(choice)));
  select.value = current;
  hoverTitle(select, () => (select.value ? chosenText(select) : 'Sent with the conversation’s own model, whatever it is then'));
  return select;
}

/**
 * Q16 (D516): what a task's model costs when one of it and the chat's model is
 * Google's agy and the other is not. agy keeps its own conversation, and a
 * reply from another model means the next agy turn starts it over with the
 * whole transcript. '' when there is nothing to say.
 */
function taskAgyWarning(key, chatProvider, providers) {
  if (!key) return '';
  const typeOf = (name) => (providers ?? []).find((p) => p?.name === name)?.type ?? null;
  const taskIsAgy = typeOf(key.split('::')[0]) === 'agy';
  const chatIsAgy = typeOf(chatProvider) === 'agy';
  if (taskIsAgy === chatIsAgy) return '';
  return 'This model differs from the chat’s; each run starts agy over with the whole conversation.';
}

/** A task's model as a picker value: `provider::model`, or '' for the conversation's. */
function taskModelKey(task) {
  return task?.provider ? `${task.provider}::${task.model ?? ''}` : '';
}

/**
 * The rung and cache length beside a task's chosen model (D375), as an Agents
 * row has them (`agentTuning`): only for a model the task chose, since with
 * the conversation's model the conversation's own apply, and each only where
 * that model has something to choose. `choice` is the task, or a model just
 * picked for it, whose rung and cache length start over.
 */
function taskTuning(choice) {
  if (!choice?.provider) return [];
  const item = providerCache.find((p) => p.name === choice.provider);
  const out = [];
  const offered = effortOptionsFor(providerCache, choice.provider, choice.model ?? item?.model);
  if (!offered.disabled) {
    const effort = document.createElement('select');
    effort.className = 'task-effort';
    effort.setAttribute('aria-label', 'Reasoning effort this task is sent with');
    effort.title = `Reasoning effort for ${modelTitle(choice.provider, choice.model)}`;
    // The model's default, shown when none was chosen: a save sends only a change from it.
    effort.dataset.fallback = offered.effort;
    const current = choice.effort ?? offered.effort;
    if (current && !offered.efforts.includes(current)) effort.append(new Option(`${current} (not offered)`, current));
    for (const rung of offered.efforts) effort.append(new Option(rung, rung));
    effort.value = current;
    out.push(effort);
  }
  const hourModels = item?.options?.cacheTtlModels;
  if (Array.isArray(item?.options?.cacheTtls) && item.options.cacheTtls.includes('1h')
    && (!Array.isArray(hourModels) || hourModels.includes(choice.model ?? item?.model))) {
    const cache = document.createElement('select');
    cache.className = 'task-cache';
    cache.setAttribute('aria-label', 'Claude cache length for this task');
    cache.title = `How long Claude keeps this task’s prompt cache, on ${modelTitle(choice.provider, choice.model)}. 5m: the default. 1h: survives longer pauses; writing the cache costs more`;
    cache.append(new Option('5m', ''), new Option('1h', '1h'));
    cache.value = choice.cacheTtl === '1h' ? '1h' : '';
    out.push(cache);
  }
  return out;
}

/** Draw a row's rung and cache length for `choice`, in place of the ones it had; each is saved at once. */
function paintTaskTuning(row, choice) {
  const sendWith = row.querySelector('.task-sendwith');
  if (!sendWith) return;
  // Redrawn only when they would differ, so a refresh from outside leaves them be.
  const drawn = JSON.stringify([choice?.provider ?? null, choice?.model ?? null, choice?.effort ?? null, choice?.cacheTtl ?? null]);
  if (sendWith.dataset.tuned === drawn) return;
  sendWith.dataset.tuned = drawn;
  row.querySelector('.task-effort')?.remove();
  row.querySelector('.task-cache')?.remove();
  for (const control of taskTuning(choice)) {
    control.addEventListener('change', () => {
      clearTimeout(taskTimers.get(row.dataset.task));
      return saveTaskRow(row);
    });
    sendWith.append(control);
  }
}

/** What a row's rung and cache length hold that differs from `from`: what a save sends of them. */
function taskTuningFields(row, from = {}) {
  const fields = {};
  const effort = row.querySelector('.task-effort');
  if (effort && effort.value !== (from.effort ?? effort.dataset.fallback)) fields.effort = effort.value;
  const cache = row.querySelector('.task-cache');
  if (cache && cache.value !== (from.cacheTtl === '1h' ? '1h' : '')) fields.cacheTtl = cache.value || null;
  return fields;
}

/**
 * One row: what it is (prompt or command, and the shell), when it runs (at a
 * time or every so often), the text, the time or the cron line, and the chip,
 * Send now, Duplicate and ×.
 */
function taskRow(task) {
  const row = document.createElement('div');
  row.className = 'task-row';
  row.dataset.task = task.id ?? 'draft';

  const kind = taskSelect('task-kind', 'Prompt, ping or command', [['prompt', 'Prompt'], ['ping', 'Ping'], ['command', 'Command']], task.kind ?? 'prompt');
  // A ping sends its text alone (D366): no instruction, history, memory, skills, tools or files.
  hoverTitle(kind, () => (kind.value === 'ping'
    ? 'Ping: sends only its text to the model, with nothing of the conversation. The reply is still written here'
    : (kind.value === 'command' ? 'Command: runs in a shell, with no model' : 'Prompt: sent into the conversation, as if typed')));
  const shell = taskSelect('task-shell', 'Shell', [
    ['', schedulerShells.defaultId ? `Default (${schedulerShells.options.find((o) => o.id === schedulerShells.defaultId)?.label ?? schedulerShells.defaultId})` : 'Default'],
    ...schedulerShells.options.map((o) => [o.id, o.label]),
  ], task.shell ?? '');
  const whenKind = taskSelect('task-when', 'At a time or every so often', [['at', 'At'], ['every', 'Every']], task.when ?? 'at');
  // `#tN`, and the grip a row is dragged by (D290). Numbered by `numberTasks`.
  const handle = document.createElement('button');
  handle.type = 'button';
  handle.className = 'task-handle';
  handle.title = 'Drag to reorder (display only)';
  handle.addEventListener('pointerdown', (event) => startTaskDrag(row, handle, event));
  handle.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault?.();
    moveTaskRow(row, event.key === 'ArrowUp' ? -1 : 1);
  });
  // On or off: an off task does not fire on its time; Send now still sends it (D291).
  const enabled = document.createElement('input');
  enabled.type = 'checkbox';
  enabled.className = 'task-enabled';
  enabled.checked = task.enabled !== false;
  enabled.title = 'On: it fires on its time. Off: it does not (Send now still works)';
  enabled.setAttribute('aria-label', 'Fires on its time');
  enabled.addEventListener('change', () => {
    row.classList.toggle('is-disabled', !enabled.checked);
    // At once, not after the typing pause; a pending edit rides along, since a
    // save reads the whole row.
    clearTimeout(taskTimers.get(row.dataset.task));
    saveTaskRow(row);
  });
  // ▲ and ▼: the order one place at a time, display only, as the drag is (D290).
  const up = document.createElement('button');
  up.type = 'button';
  up.className = 'linky task-up';
  up.textContent = '▲';
  up.title = 'Move up (display only)';
  up.setAttribute('aria-label', 'Move this task up');
  up.addEventListener('click', () => moveTaskRow(row, -1));
  const down = document.createElement('button');
  down.type = 'button';
  down.className = 'linky task-down';
  down.textContent = '▼';
  down.title = 'Move down (display only)';
  down.setAttribute('aria-label', 'Move this task down');
  down.addEventListener('click', () => moveTaskRow(row, 1));
  const head = document.createElement('div');
  head.className = 'task-head';
  head.append(handle, enabled, kind, shell, whenKind, up, down);

  // A prompt's or ping's model (D363), on a line of its own under the head,
  // with its rung and cache length beside it (D375).
  const model = taskModelSelect(task);
  const sendWith = document.createElement('div');
  sendWith.className = 'task-sendwith';
  sendWith.append(model);
  // A task on agy in a chat that is not, or the other way round (D516, Q16):
  // each run starts agy's conversation over with the whole transcript.
  const agyNote = document.createElement('div');
  agyNote.className = 'task-agy-note models-note';
  const noteAgy = () => {
    agyNote.textContent = taskAgyWarning(model.value, selectedProvider, providerCache);
    agyNote.hidden = !agyNote.textContent;
  };
  noteAgy();
  model.addEventListener('change', noteAgy);
  sendWith.append(agyNote);

  // What it is for, in the person's words; optional, and never sent (D291).
  const desc = document.createElement('input');
  desc.type = 'text';
  desc.className = 'task-desc';
  desc.maxLength = 200;
  desc.placeholder = 'Description (optional)';
  desc.setAttribute('aria-label', 'Description');
  desc.value = task.description ?? '';

  const prompt = document.createElement('textarea');
  prompt.className = 'task-prompt';
  prompt.rows = 4;
  prompt.value = task.text ?? '';

  const when = document.createElement('input');
  when.type = 'datetime-local';
  when.step = '1';
  when.className = 'task-time';
  when.setAttribute('aria-label', 'When to send it');
  when.value = Number.isFinite(task.at) ? toLocalInput(task.at) : '';

  // Standard five-field cron, in the agent machine's local time (D289).
  const cron = document.createElement('input');
  cron.type = 'text';
  cron.className = 'task-cron';
  cron.placeholder = 'm h dom mon dow — */15 9-18 * * 1-5';
  cron.spellcheck = false;
  cron.setAttribute('aria-label', 'Cron line: minute hour day-of-month month day-of-week');
  cron.value = task.cron ?? '';

  const next = document.createElement('span');
  next.className = 'task-next';

  const chip = document.createElement('span');
  chip.className = 'task-chip';

  // Who added it, when it was the conversation's model (D313).
  const by = document.createElement('span');
  // Its own class, not `task-chip`: the fire-time chip is found by that one.
  by.className = 'task-by';
  by.hidden = true;

  const now = document.createElement('button');
  now.type = 'button';
  now.className = 'linky task-send';

  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'linky task-copy';
  copy.textContent = 'Duplicate';
  copy.title = 'Add a duplicate of this task to this conversation, turned off';

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'linky task-remove';
  remove.textContent = '×';
  remove.title = 'Remove this task';
  remove.setAttribute('aria-label', 'Remove this task');

  const edited = () => scheduleTaskSave(row);
  desc.addEventListener('input', edited);
  prompt.addEventListener('input', edited);
  when.addEventListener('input', edited);
  cron.addEventListener('input', edited);
  shell.addEventListener('change', edited);
  // A choice, not typing: saved at once, as the on/off tick is.
  const chosen = () => {
    clearTimeout(taskTimers.get(row.dataset.task));
    saveTaskRow(row);
  };
  model.addEventListener('change', () => {
    // Another model is another decision: its rung and cache length start over.
    const [provider, picked] = model.value ? model.value.split('::') : [null, null];
    paintTaskTuning(row, provider ? { provider, model: picked || null } : null);
    chosen();
  });
  kind.addEventListener('change', () => {
    // A ping starts from what an empty one sends, so it saves as it stands.
    if (kind.value === 'ping' && !prompt.value.trim()) prompt.value = PING_TEXT;
    paintTaskShape(row, { kind: kind.value, when: whenKind.value });
    edited();
  });
  whenKind.addEventListener('change', () => {
    // Switching gives the new box something to start from: a minute ahead,
    // or the top of every hour.
    if (whenKind.value === 'at' && !when.value) when.value = toLocalInput(Math.floor((Date.now() + 60_000) / 1_000) * 1_000);
    if (whenKind.value === 'every' && !cron.value.trim()) cron.value = '0 * * * *';
    paintTaskShape(row, { kind: kind.value, when: whenKind.value });
    edited();
  });
  now.addEventListener('click', () => sendTaskNow(row));
  copy.addEventListener('click', () => copyTask(row));
  remove.addEventListener('click', () => removeTask(row));

  const timing = document.createElement('div');
  timing.className = 'task-timing';
  timing.append(when, cron, next);
  const actions = document.createElement('span');
  actions.className = 'task-actions';
  actions.append(by, chip, now, copy, remove);
  // When before what: the timing sits under the head, above the text.
  row.append(head, sendWith, desc, timing, prompt, actions);
  paintTaskTuning(row, task);
  paintTaskShape(row, { kind: task.kind ?? 'prompt', when: task.when ?? 'at' });
  paintTaskStatus(row, task);
  return row;
}

/**
 * Draw the tasks, keyed by id.
 *
 * Rows are updated in place rather than rebuilt, so a redraw from outside —
 * another device, or the loop firing a task — never takes focus away from a
 * row being typed in or puts its old text back over the new. The row with
 * focus keeps its prompt and time until it loses focus; its chip and buttons
 * still move, because nobody types into those.
 */
function renderScheduler() {
  renderAutoTicks();
  const host = el('schedulerList');
  if (!host) return;
  // A failed read left its message in the list's place; a redraw replaces it.
  if (host.classList.contains('has-error')) showError(host, '');
  if (draftTask && draftTask.sessionId !== session?.id) draftTask = null;
  const tasks = schedulerFor === session?.id ? orderedTasks(schedulerTasks, readTaskOrder(session.id)) : [];
  const rows = [...tasks, ...(draftTask ? [draftTask] : [])];

  const existing = new Map([...host.querySelectorAll(':scope > .task-row')].map((r) => [r.dataset.task, r]));
  let previous = null;
  for (const task of rows) {
    const key = task.id ?? 'draft';
    let row = existing.get(key);
    existing.delete(key);
    if (row) {
      if (!row.contains(document.activeElement)) {
        row.querySelector('.task-enabled').checked = task.enabled !== false;
        row.querySelector('.task-desc').value = task.description ?? '';
        row.querySelector('.task-kind').value = task.kind ?? 'prompt';
        row.querySelector('.task-shell').value = task.shell ?? '';
        row.querySelector('.task-model').value = taskModelKey(task);
        paintTaskTuning(row, task);
        row.querySelector('.task-when').value = task.when ?? 'at';
        row.querySelector('.task-prompt').value = task.text ?? '';
        row.querySelector('.task-time').value = Number.isFinite(task.at) ? toLocalInput(task.at) : '';
        row.querySelector('.task-cron').value = task.cron ?? '';
        paintTaskShape(row, { kind: task.kind ?? 'prompt', when: task.when ?? 'at' });
      }
      paintTaskStatus(row, task);
    } else {
      row = taskRow(task);
    }
    const want = previous ? previous.nextSibling : host.firstChild;
    if (row !== want) host.insertBefore(row, want);
    previous = row;
  }
  for (const gone of existing.values()) gone.remove();
  numberTasks();

  const count = tasks.length;
  el('schedulerCount').textContent = count ? `${count} task${count === 1 ? '' : 's'}` : 'None yet';
  const add = el('schedulerAdd');
  if (add) {
    add.disabled = !session || Boolean(draftTask) || count >= schedulerLimit;
    add.title = count >= schedulerLimit ? `At most ${schedulerLimit} tasks in a conversation` : '';
  }
}

function scheduleTaskSave(row) {
  const key = row.dataset.task;
  clearTimeout(taskTimers.get(key));
  taskTimers.set(key, setTimeout(() => saveTaskRow(row), 500));
}

/** Save a row now if it has a save pending: Send now must send what is typed. */
async function flushTaskRow(row) {
  const key = row.dataset.task;
  if (!taskTimers.has(key)) return;
  clearTimeout(taskTimers.get(key));
  await saveTaskRow(row);
}

function replaceTask(task) {
  if (task.sessionId !== schedulerFor) return;
  const at = schedulerTasks.findIndex((t) => t.id === task.id);
  if (at === -1) schedulerTasks = [...schedulerTasks, task];
  else schedulerTasks = schedulerTasks.map((t, i) => (i === at ? task : t));
}

/**
 * Save what a row holds, 500 ms after the last keystroke.
 *
 * A draft becomes a task the first time its prompt has words. A refused time
 * says why and puts the stored one back; an emptied prompt is simply not
 * saved — a task cannot have none, and putting the old text back under
 * somebody clearing it to retype would fight them.
 */
async function saveTaskRow(row) {
  const key = row.dataset.task;
  taskTimers.delete(key);
  const enabled = row.querySelector('.task-enabled').checked;
  const description = row.querySelector('.task-desc').value;
  const kind = row.querySelector('.task-kind').value;
  const shell = row.querySelector('.task-shell').value || null;
  const modelKey = row.querySelector('.task-model').value;
  const [provider, model] = modelKey ? modelKey.split('::') : [null, null];
  const sendWith = { provider: provider || null, model: model || null };
  const when = row.querySelector('.task-when').value;
  const text = row.querySelector('.task-prompt').value;
  const at = fromLocalInput(row.querySelector('.task-time').value);
  const cron = row.querySelector('.task-cron').value.trim();
  const timing = when === 'every' ? { when, cron } : { when, at };

  if (key === 'draft') {
    if (!draftTask || !text.trim() || draftSaving) return;
    draftSaving = true;
    const sessionId = draftTask.sessionId;
    const res = await send(MSG.SCHEDULER_ADD, {
      sessionId,
      enabled,
      description,
      kind,
      text,
      ...(kind === 'command' ? { shell } : { ...sendWith, ...taskTuningFields(row) }),
      ...(when === 'every' ? timing : { when, at: at ?? draftTask.at }),
    });
    draftSaving = false;
    if (!res.ok) {
      taskProblem(row, explainReply(res));
      return;
    }
    taskProblem(row, '');
    draftTask = null;
    // The same row, now the task's: it keeps its focus and its text.
    row.dataset.task = res.data.id;
    replaceTask(res.data);
    renderScheduler();
    // Typed on while the add was on its way.
    if (row.querySelector('.task-prompt').value !== res.data.text) scheduleTaskSave(row);
    return;
  }

  const task = schedulerTasks.find((t) => t.id === key);
  if (!task) return;
  const fields = {};
  if (enabled !== (task.enabled !== false)) fields.enabled = enabled;
  if (description !== (task.description ?? '')) fields.description = description;
  if (kind !== task.kind) fields.kind = kind;
  if (text !== task.text && text.trim()) fields.text = text;
  if (kind === 'command' && shell !== (task.shell ?? null)) fields.shell = shell;
  if (kind !== 'command' && modelKey !== taskModelKey(task)) Object.assign(fields, { provider: sendWith.provider, model: sendWith.model });
  // Against the task's own for its own model; a model just picked starts from its defaults (D375).
  if (kind !== 'command') Object.assign(fields, taskTuningFields(row, modelKey === taskModelKey(task) ? task : {}));
  if (when !== task.when) Object.assign(fields, timing);
  else if (when === 'every' && cron !== task.cron) fields.cron = cron;
  // Compared to the second, which is all the time box shows: a stored time
  // carrying milliseconds would otherwise read as changed on every save.
  else if (when === 'at' && at !== null && Math.floor(at / 1_000) !== Math.floor(task.at / 1_000)) fields.at = at;
  if (Object.keys(fields).length === 0) {
    taskProblem(row, text.trim() ? '' : `A task needs ${kind === 'command' ? 'a command' : 'a prompt'}; this one is not saved until it has one.`);
    return;
  }
  const res = await send(MSG.SCHEDULER_PATCH, { id: key, ...fields });
  if (!res.ok) {
    taskProblem(row, explainReply(res));
    // A refused time is put back; a cron line being typed is left alone to fix.
    if (fields.at !== undefined && fields.when === undefined) row.querySelector('.task-time').value = toLocalInput(task.at);
    return;
  }
  taskProblem(row, '');
  replaceTask(res.data);
  renderScheduler();
}

async function sendTaskNow(row) {
  await flushTaskRow(row);
  const id = row.dataset.task;
  if (id === 'draft') return;
  const res = await send(MSG.SCHEDULER_SEND_NOW, { id });
  if (!res.ok) {
    taskProblem(row, `Could not send it: ${explainReply(res)}`);
    return;
  }
  replaceTask(res.data);
  renderScheduler();
}

async function copyTask(row) {
  await flushTaskRow(row);
  const id = row.dataset.task;
  if (id === 'draft') return;
  const res = await send(MSG.SCHEDULER_COPY, { id });
  if (!res.ok) {
    taskProblem(row, `Could not duplicate it: ${explainReply(res)}`);
    return;
  }
  replaceTask(res.data);
  renderScheduler();
}

async function removeTask(row) {
  const id = row.dataset.task;
  clearTimeout(taskTimers.get(id));
  taskTimers.delete(id);
  if (id === 'draft') {
    draftTask = null;
    renderScheduler();
    return;
  }
  const res = await send(MSG.SCHEDULER_REMOVE, { id });
  if (!res.ok) {
    taskProblem(row, `Could not remove it: ${explainReply(res)}`);
    return;
  }
  schedulerTasks = schedulerTasks.filter((t) => t.id !== id);
  renderScheduler();
}

el('schedulerAdd')?.addEventListener('click', () => {
  if (!session || draftTask) return;
  // A minute ahead, to the second: soon enough to try it, far enough to type.
  const at = Math.floor((Date.now() + 60_000) / 1_000) * 1_000;
  // Off until it is turned on: a half-written task never fires on its time.
  draftTask = { id: null, sessionId: session.id, enabled: false, description: '', kind: 'prompt', text: '', shell: null, when: 'at', at, cron: null, lastFiredAt: null, lastError: null, state: null };
  renderScheduler();
  el('schedulerList')?.querySelector('.task-row[data-task="draft"] .task-prompt')?.focus();
});

/*
 * A row typed in keeps its text through a redraw; once focus leaves it, the
 * stored values are drawn again, so a change another device made to that row
 * meanwhile is not left hidden behind the old text.
 */
el('schedulerList')?.addEventListener('focusout', (event) => {
  const row = event.target.closest?.('.task-row');
  if (!row || row.contains(event.relatedTarget)) return;
  if (taskTimers.has(row.dataset.task)) return;
  renderScheduler();
});

/* ---------- Chat: skills and tools ---------- */

let skillCatalog = null;
/**
 * The agent's own shell ceiling, read from `/whoami`.
 *
 * Shown beside the shell tool's tick-box because "auto-approve" is a property
 * of the policy, not of the tick: a ticked tool under `approve` still asks for
 * every command, and under `off` it is not offered at all. A Tools panel that
 * implied otherwise would be the most dangerous screen in the extension.
 */
let agentShellMode = null;
/** The whole ceiling, as the agent reports it: stored modes and effective ones. */
let shellPolicy = null;

/**
 * Draw a tick-box per skill and per tool.
 *
 * Both lists are *narrowing* controls and say so, because the alternative
 * reading — that ticking a box grants something — is the dangerous one. A
 * skill can ask for a tool and never grant it, and a ticked tool still answers
 * to `shellMode`.
 */
async function loadSkills() {
  const [res, policy] = await Promise.all([send(MSG.SKILLS), send(MSG.SHELL_POLICY)]);
  if (policy.ok) {
    shellPolicy = policy.data;
    agentShellMode = shellPolicy.shellMode ?? null;
  }
  if (!res.ok) {
    showError(el(skillShelf === 'capability' ? 'capabilityList' : 'skillList'), `Could not load skills: ${explainReply(res)}`);
    return;
  }
  skillCatalog = res.data;
  renderSkills();
  renderTools();
}

/**
 * Which shelf the Capabilities/Skills section is showing. Capabilities are
 * AIDA's own; skills are everything else, and where installing happens.
 */
let skillShelf = 'capability';

function setSkillShelf(kind) {
  skillShelf = kind;
  for (const [id, shelf] of [['skillTabCapabilities', 'capability'], ['skillTabSkills', 'skill']]) {
    el(id)?.classList.toggle('active', shelf === kind);
    el(id)?.setAttribute('aria-selected', String(shelf === kind));
  }
  el('capabilityList').hidden = kind !== 'capability';
  el('skillShelf').hidden = kind !== 'skill';
  renderSkills();
}
el('skillTabCapabilities')?.addEventListener('click', () => setSkillShelf('capability'));
el('skillTabSkills')?.addEventListener('click', () => setSkillShelf('skill'));

function renderSkills() {
  if (!skillCatalog) return;
  const disabled = new Set(skillCatalog.disabled ?? []);
  // As they will be, held ticks included (D471).
  const chosen = ticked()?.skills ?? null;
  const forChat = (skillCatalog.skills ?? []).filter((s) => s.surfaces.includes('chat'));

  // What a conversation with no opinion actually gets: config's list and the
  // `auto` skills. An off-by-default skill is not in it, and must not be drawn
  // as though it were.
  const onByDefault = (skill) => skill.chatDefault !== null && skill.chatDefault !== undefined;

  for (const [kind, hostId, none] of [
    ['capability', 'capabilityList', 'No capabilities declare the chat surface.'],
    ['skill', 'skillList', 'No skills yet. Install one below.'],
  ]) {
    const host = el(hostId);
    if (!host) continue;
    host.replaceChildren();
    const shelf = forChat.filter((s) => (s.kind ?? 'skill') === kind);
    if (kind === skillShelf) {
      el('skillCount').textContent = chosen
        ? `${shelf.filter((s) => chosen.includes(s.id)).length} of ${shelf.length} chosen`
        : `${shelf.filter(onByDefault).length} of ${shelf.length} on by default`;
    }
    if (shelf.length === 0) {
      host.textContent = none;
      continue;
    }
    for (const skill of shelf) host.append(skillRow(skill, { chosen, disabled, onByDefault }));
  }
}

function skillRow(skill, { chosen, disabled, onByDefault }) {
  const row = document.createElement('label');
  row.className = 'section-item';

  const box = document.createElement('input');
  box.type = 'checkbox';
  // Null means "no opinion": config and `auto` decide, so an untouched list
  // ticks exactly those. It used to tick *everything*, which drew an
  // off-by-default skill as on — `traffic-capture` looked enabled and never
  // loaded — and meant the first click saved every skill as chosen.
  box.checked = chosen ? chosen.includes(skill.id) : onByDefault(skill);
  // A skill switched off in config is off everywhere, and no session may
  // revive it. Offering a box that cannot do anything would be a lie.
  box.disabled = disabled.has(skill.id);
  box.addEventListener('change', () => chooseSkills());

  const text = document.createElement('span');
  text.className = 'section-item-text';
  const name = document.createElement('strong');
  name.textContent = skill.name;
  const why = document.createElement('span');
  why.className = 'section-item-note';
  // A skill can be ticked and still not apply — it may be pinned to models
  // this one is not. Said here because the alternative is what happened
  // during development: a ticked skill missing from Overview reads as a bug
  // in the tick, and the answer is one line of the manifest.
  const model = selectedProvider ?? defaultProvider;
  const wrongModel = skill.providers && model && !skill.providers.includes(model);
  why.textContent = [
    skill.description,
    disabled.has(skill.id) ? 'switched off in config' : '',
    wrongModel ? `only on ${skill.providers.join(', ')} — not the model in use` : '',
    skill.tools?.length ? `asks for ${skill.tools.join(', ')}` : '',
    skill.auto ? 'loads automatically when the model qualifies' : '',
    skill.installed ? `installed from ${installedFrom(skill.installed)}` : '',
    // Said on the row because it is the one fact about this skill the box
    // cannot show: ticking it is what turns it on, here and nowhere else.
    skill.chatDefault === null && !disabled.has(skill.id) ? 'off by default — tick to use it in this conversation' : '',
  ].filter(Boolean).join(' · ');
  if (wrongModel) row.classList.add('is-inapplicable');

  // Its text, on request: what a tick would add to every turn's prompt.
  const actions = document.createElement('span');
  actions.className = 'skill-actions';
  const read = document.createElement('button');
  read.type = 'button';
  read.className = 'linky skill-read';
  read.textContent = 'Read';
  read.addEventListener('click', (event) => {
    event.preventDefault();
    toggleSkillText(row, skill.id, read);
  });
  actions.append(read);
  if (skill.installed) {
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'linky skill-remove';
    remove.textContent = 'Remove';
    remove.title = `Delete ${skill.name}'s folder; installing it again fetches it afresh`;
    // Two presses, as Remove does for an endpoint: the folder is deleted.
    let armed = false;
    const disarm = () => {
      armed = false;
      remove.textContent = 'Remove';
      remove.classList.remove('is-armed');
    };
    remove.addEventListener('blur', disarm);
    remove.addEventListener('click', (event) => {
      event.preventDefault();
      if (!armed) {
        armed = true;
        remove.textContent = 'Confirm';
        remove.classList.add('is-armed');
        return;
      }
      disarm();
      removeInstalledSkill(skill, remove);
    });
    actions.append(remove);
  }

  text.append(name, why, actions);
  row.dataset.skill = skill.id;
  row.append(box, text);
  return row;
}

/** Where an installed skill came from, in a few words. */
function installedFrom(source) {
  if (source.type === 'github') return `${source.owner}/${source.repo}${source.path ? `/${source.path}` : ''}`;
  if (source.type === 'folder') return source.path;
  return source.path ?? source.name ?? 'a zip';
}

/*
 * The text goes under the row rather than inside it: the row is a <label>,
 * and a click anywhere in a label toggles its box.
 */
async function toggleSkillText(row, id, button) {
  const open = row.nextElementSibling?.classList.contains('skill-text') ? row.nextElementSibling : null;
  if (open) {
    open.remove();
    button.textContent = 'Read';
    return;
  }
  button.disabled = true;
  const res = await send(MSG.SKILL_GET, { id });
  button.disabled = false;
  const pre = document.createElement('pre');
  pre.className = 'skill-text';
  if (res.ok) pre.textContent = res.data.body;
  else showError(pre, `Could not read it: ${explainReply(res)}`);
  row.after(pre);
  button.textContent = 'Hide';
}

async function removeInstalledSkill(skill, button) {
  button.disabled = true;
  const res = await send(MSG.SKILL_REMOVE, { id: skill.id });
  if (!res.ok) {
    button.disabled = false;
    notice(`Could not remove ${skill.name}: ${explainReply(res)}`);
    return;
  }
  await loadSkills();
  if (overviewOpen()) refreshSentBody();
}

/* ---------- installing ---------- */

/** The preview on screen: its token, and what it found. */
let stagedSkills = null;

async function previewSkills(source) {
  const host = el('skillStaged');
  const button = el('skillPreview');
  host.hidden = false;
  host.textContent = 'Fetching and reading…';
  button.disabled = true;
  stagedSkills = null;
  const res = await send(MSG.SKILL_PREVIEW, source);
  button.disabled = false;
  if (!res.ok) {
    showError(host, `Could not read that: ${explainReply(res)}`);
    return;
  }
  stagedSkills = res.data;
  renderStaged();
}

/**
 * What a preview found, each with its whole text. The text is what installing
 * puts in front of the model, so it is shown before the button, not after.
 */
function renderStaged() {
  const host = el('skillStaged');
  host.replaceChildren();
  if (!stagedSkills) return;
  const ok = stagedSkills.skills.filter((s) => !s.problem);
  const head = document.createElement('p');
  head.className = 'section-note';
  head.textContent = `Found ${stagedSkills.skills.length} skill${stagedSkills.skills.length === 1 ? '' : 's'}`
    + (ok.length < stagedSkills.skills.length ? `; ${stagedSkills.skills.length - ok.length} cannot be installed.` : '.');
  host.append(head);

  for (const found of stagedSkills.skills) {
    const item = document.createElement('div');
    item.className = 'skill-found';
    const label = document.createElement('label');
    label.className = 'section-item';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !found.problem;
    box.disabled = Boolean(found.problem);
    box.dataset.id = found.id;
    const text = document.createElement('span');
    text.className = 'section-item-text';
    const name = document.createElement('strong');
    name.textContent = `${found.name ?? found.id} → skills/${found.id}`;
    const note = document.createElement('span');
    note.className = 'section-item-note';
    note.textContent = found.problem
      ?? [found.description, found.tools?.length ? `asks for ${found.tools.join(', ')}` : '', `${found.files} file${found.files === 1 ? '' : 's'}`]
        .filter(Boolean).join(' · ');
    if (found.problem) note.classList.add('is-bad');
    text.append(name, note);
    label.append(box, text);
    item.append(label);
    if (found.body) {
      const details = document.createElement('details');
      details.open = stagedSkills.skills.length === 1;
      const summary = document.createElement('summary');
      summary.textContent = 'What it tells the model';
      const pre = document.createElement('pre');
      pre.className = 'skill-text';
      pre.textContent = found.body;
      details.append(summary, pre);
      item.append(details);
    }
    host.append(item);
  }

  const install = document.createElement('button');
  install.type = 'button';
  install.id = 'skillInstallBtn';
  install.textContent = 'Install';
  install.disabled = ok.length === 0;
  install.addEventListener('click', () => installStaged(install));
  host.append(install);
}

async function installStaged(button) {
  if (!stagedSkills) return;
  const ids = [...el('skillStaged').querySelectorAll('input[type="checkbox"]')]
    .filter((box) => box.checked && !box.disabled)
    .map((box) => box.dataset.id);
  if (ids.length === 0) return;
  button.disabled = true;
  button.textContent = 'Installing…';
  const res = await send(MSG.SKILL_INSTALL, { token: stagedSkills.token, ids });
  stagedSkills = null;
  if (!res.ok) {
    showError(el('skillStaged'), `Could not install: ${explainReply(res)}`);
    return;
  }
  const host = el('skillStaged');
  host.textContent = `Installed ${res.data.installed.join(', ')}. Tick one to use it in this conversation.`;
  el('skillSource').value = '';
  el('skillZip').value = '';
  await loadSkills();
}

el('skillPreview')?.addEventListener('click', () => {
  const text = el('skillSource').value.trim();
  if (!text) return;
  previewSkills(/^https?:\/\//i.test(text) ? { url: text } : { path: text });
});
el('skillSource')?.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') el('skillPreview').click();
});
el('skillZip')?.addEventListener('change', async () => {
  const file = el('skillZip').files?.[0];
  if (!file) return;
  previewSkills({ zip: base64Of(await file.arrayBuffer()), name: file.name });
});

/** An ArrayBuffer as base64, in chunks: one spread of a large file overflows the call stack. */
function base64Of(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/**
 * Read the boxes and store the selection on the session.
 *
 * Both shelves, because a selection is one list: ticking a skill must not
 * forget the capabilities chosen on the other tab.
 *
 * Refuses with no session rather than storing nowhere: the boxes are drawn
 * all-ticked when nothing has an opinion yet, so a click at that moment would
 * write "everything, explicitly" against a conversation that had not loaded.
 */
async function chooseSkills() {
  if (!session) return;
  const picked = [...document.querySelectorAll('#capabilityList .section-item, #skillList .section-item')]
    .filter((row) => row.querySelector('input').checked)
    .map((row) => row.dataset.skill);
  session = { ...session, pending: { ...(session.pending ?? {}), skills: picked } };
  renderSkills();
  const res = await send(MSG.SESSION_PATCH, { id: session.id, skills: picked });
  // The agent's answer: applied, or held until Apply (D471).
  if (res.ok) session = { ...withoutHeld(session), ...res.data };
  renderSkills();
  renderHeldNotes();
  // After the save, so the preview composes with the skills now chosen (D469).
  afterTick();
}

/**
 * What this machine's shells are called, for prose.
 *
 * Read from the agent rather than written down: the answer is different on
 * every machine, and a hardcoded "PowerShell" was exactly the assumption that
 * made the whole shell half of the panel read as broken on a Mac.
 */
function shellNames() {
  return (skillCatalog?.shells ?? []).map((s) => s.label).join(' and ');
}

function renderTools() {
  const host = el('toolList');
  if (!host || !skillCatalog) return;
  host.replaceChildren();

  const all = skillCatalog.tools ?? [];
  // As they will be, held ticks included (D471).
  const chosen = ticked()?.tools ?? null;
  el('toolCount').textContent = chosen ? `${chosen.length} of ${all.length} chosen` : `${all.length} available`;

  for (const name of all) {
    const block = document.createElement('div');
    block.className = 'tool-block';

    const row = document.createElement('label');
    row.className = 'section-item';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = chosen ? chosen.includes(name) : true;
    box.addEventListener('change', () => chooseTools());

    const text = document.createElement('span');
    text.className = 'section-item-text';
    const label = document.createElement('strong');
    label.textContent = name;
    const note = document.createElement('span');
    note.className = 'section-item-note';
    // Named from what the agent reported, not from a literal. `/health` says
    // which shells resolved, so the note is a fact about this machine rather
    // than a guess that reads wrong on half of them.
    note.textContent = name === 'run_shell'
      ? `Runs ${shellNames() || 'shell'} commands on this machine.`
      : 'A tool the model may call.';
    text.append(label, note);

    row.dataset.tool = name;
    row.append(box, text);
    block.append(row);
    // The approval ceiling is a property of the shell, so it belongs under the
    // shell tool and nowhere else.
    if (name === 'run_shell') block.append(approvalRow());
    host.append(block);
  }
  // The drawboard from the chat (D452): a real tick, off until ticked.
  host.append(boardToolRow());
  renderAutoTicks();
  // Not a choice: offered whenever something can draw for this chat (D385).
  host.append(pictureToolRow());
  host.append(packToolRow());
  host.append(showToolRow());
  host.append(readyToolRow());
}

/**
 * The Drawboard tick in the Tools tab (D452): whether the model may read
 * drawboards and change this conversation's from the chat. Off until ticked;
 * the board's context goes with each message either way.
 */
function boardToolRow() {
  const row = document.createElement('label');
  row.className = 'section-item';
  row.dataset.tool = 'drawboard';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.id = 'boardAuto';
  box.checked = ticked()?.autoBoard === true;
  box.disabled = !session;
  box.addEventListener('change', () => saveAutoTick('autoBoard', box.checked));
  const text = document.createElement('span');
  text.className = 'section-item-text';
  const label = document.createElement('strong');
  label.textContent = 'Drawboard';
  const note = document.createElement('span');
  note.className = 'section-item-note';
  note.textContent = 'Lets the model read drawboards (this one, or another conversation’s by its id: layers #l001…, Tray pictures #ti1…, generators #g1…) '
    + 'and change this conversation’s: layers, generators, size, the Tray, placing and ticking. board_read, board_layer, board_generator, board_size, board_tray, board_place, board_tick.';
  text.append(label, note);
  row.append(box, text);
  return row;
}

/**
 * `ready_images` in the Tools tab (D429): not a choice. Offered wherever this
 * chat's model reads pictures; it sends the model only the pictures it names,
 * from the places `generate_image` takes them from.
 */
function readyToolRow() {
  const media = chatMedia?.id && chatMedia.id === session?.id ? chatMedia : null;
  const row = document.createElement('div');
  row.className = 'section-item tool-info';
  row.dataset.info = 'ready_images';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.disabled = true;
  box.checked = media?.ready?.offered === true;
  box.setAttribute('aria-label', 'ready_images: offered wherever this chat’s model reads pictures');
  const text = document.createElement('span');
  text.className = 'section-item-text';
  const label = document.createElement('strong');
  label.textContent = 'ready_images';
  const note = document.createElement('span');
  note.className = 'section-item-note';
  note.textContent = media && media.ready?.offered !== true
    ? (media.ready?.reason === 'blind'
      ? 'Not offered: this chat’s model does not read pictures.'
      : 'Not offered: this chat’s model cannot call tools.')
    : 'Sends the model pictures to look at in this turn, up to 100, each as it is: your uploads and attached pictures, pictures made here, and this chat’s working folder.';
  text.append(label, note);
  row.append(box, text);
  return row;
}

/**
 * `show_files` in the Tools tab (D392): not a choice, behind the same gate as
 * `pack_files`. Showing a file never hands its contents to the model.
 */
function showToolRow() {
  const media = chatMedia?.id && chatMedia.id === session?.id ? chatMedia : null;
  const row = document.createElement('div');
  row.className = 'section-item tool-info';
  row.dataset.info = 'show_files';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.disabled = true;
  box.checked = media?.show?.offered === true;
  box.setAttribute('aria-label', 'show_files: offered wherever this chat can run commands');
  const text = document.createElement('span');
  text.className = 'section-item-text';
  const label = document.createElement('strong');
  label.textContent = 'show_files';
  const note = document.createElement('span');
  note.className = 'section-item-note';
  note.textContent = media && media.show?.offered !== true
    ? (media.show?.reason === 'off'
      ? 'Not offered: running commands is off, and this reads files from the disk.'
      : 'Not offered: this chat’s model cannot call tools.')
    : 'Shows files and pictures in the chat from where they are. The model is not given them unless you tick one for your next message.';
  text.append(label, note);
  row.append(box, text);
  return row;
}

/**
 * `pack_files` in the Tools tab (D390): not a choice. Offered wherever this
 * chat could run commands; a download is only made when asked for.
 */
function packToolRow() {
  const media = chatMedia?.id && chatMedia.id === session?.id ? chatMedia : null;
  const row = document.createElement('div');
  row.className = 'section-item tool-info';
  row.dataset.info = 'pack_files';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.disabled = true;
  box.checked = media?.pack?.offered === true;
  box.setAttribute('aria-label', 'pack_files: offered wherever this chat can run commands');
  const text = document.createElement('span');
  text.className = 'section-item-text';
  const label = document.createElement('strong');
  label.textContent = 'pack_files';
  const note = document.createElement('span');
  note.className = 'section-item-note';
  note.textContent = media && media.pack?.offered !== true
    ? (media.pack?.reason === 'off'
      ? 'Not offered: running commands is off, and this reads files from the disk.'
      : 'Not offered: this chat’s model cannot call tools.')
    : 'Makes files into one download: a single file as it is, anything more as a .zip. Offered wherever this chat can run commands; found later in Manage → Files → Downloads.';
  text.append(label, note);
  row.append(box, text);
  return row;
}

/**
 * `generate_image` in the Tools tab (D385): a tick that cannot be clicked,
 * saying whether this chat is offered it and who draws. Set in Settings.
 */
function pictureToolRow() {
  const media = chatMedia?.id && chatMedia.id === session?.id ? chatMedia : null;
  const row = document.createElement('div');
  row.className = 'section-item tool-info';
  row.dataset.info = 'generate_image';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.disabled = true;
  box.checked = media?.image?.offered === true;
  box.setAttribute('aria-label', 'generate_image: set in this chat’s Settings, not here');
  const text = document.createElement('span');
  text.className = 'section-item-text';
  const label = document.createElement('strong');
  label.textContent = 'generate_image';
  const note = document.createElement('span');
  note.className = 'section-item-note';
  note.textContent = media ? pictureLine(media.image) : 'Whether this chat can draw, and with what, is set in its Settings.';
  text.append(label, note);
  row.append(box, text);
  return row;
}

/**
 * How much a command has to ask before it runs.
 *
 * A dropdown rather than a read-out, because the previous version told you the
 * answer and left `config.json` and an agent restart as the only way to change
 * it — which is a poor reply to "why is this asking me every time", asked while
 * looking at an approval card.
 *
 * **Two ceilings, and the one shown is the one that applies to the model in
 * use.** A local model runs in the agent on weights on this disk; a hosted one
 * is a vendor composing commands from a prompt, and they are deliberately
 * separate settings. Showing one control labelled "approval" that silently set
 * whichever happened to apply would be the wrong kind of simple.
 */
function approvalRow() {
  const row = document.createElement('div');
  row.className = 'weights-row approval-row';

  const item = providerCache.find((p) => p.name === (selectedProvider ?? defaultProvider));
  const origin = item?.type === 'local' ? 'local' : 'hosted';

  const wrap = document.createElement('label');
  wrap.className = 'option-label';
  wrap.textContent = 'approval';

  const select = document.createElement('select');
  select.className = 'device-select';
  select.setAttribute('aria-label', 'How much a command has to ask before it runs');
  for (const mode of shellPolicy?.modes ?? []) {
    const option = new Option(mode, mode);
    option.selected = mode === shellPolicy?.[origin === 'local' ? 'shellMode' : 'hostedShellMode'];
    select.append(option);
  }
  select.addEventListener('change', () => setShellMode(origin, select.value));
  wrap.append(select);

  const note = document.createElement('span');
  note.className = 'weights-state approval-note';
  note.id = 'approvalNote';
  note.textContent = approvalNote(origin);

  row.append(wrap, note);
  return row;
}

/**
 * What the next command will actually do — the *effective* mode, not the stored
 * one.
 *
 * The clamp is the reason: hosted can never be more permissive than local, so
 * `hostedShellMode: auto` under `shellMode: approve` still asks. A dropdown
 * reading "auto" beside a card asking for approval is exactly the confusion
 * this line exists to prevent, so when they differ it says both.
 */
function approvalNote(origin) {
  if (!shellPolicy) return '';
  const stored = origin === 'local' ? shellPolicy.shellMode : shellPolicy.hostedShellMode;
  const real = shellPolicy.effective?.[origin] ?? stored;
  const what = shellPolicy.notes?.[real] ?? real;
  const who = origin === 'local' ? 'a local model' : 'a hosted model';
  if (real !== stored) {
    return `${who}: ${what} — clamped from ${stored}, because shellMode is ${shellPolicy.shellMode}`;
  }
  return `${who}: ${what}`;
}

async function setShellMode(origin, mode) {
  const note = el('approvalNote');
  const res = await send(MSG.SET_SHELL_MODE, { origin, mode });
  if (!res.ok) {
    if (note) showError(note, `Could not change it: ${explainReply(res)}`);
    return;
  }
  shellPolicy = res.data;
  agentShellMode = shellPolicy.shellMode;
  renderTools();
  if (!res.data.persisted) {
    notice('Approval changed for this run only — config.json could not be written.');
  }
}

async function chooseTools() {
  if (!session) return;
  // Rows with a tool name only: `generate_image` is shown there, not chosen (D385).
  const picked = [...document.querySelectorAll('#toolList .section-item[data-tool]')]
    .filter((row) => row.querySelector('input').checked)
    .map((row) => row.dataset.tool);
  session = { ...session, pending: { ...(session.pending ?? {}), tools: picked } };
  renderTools();
  const res = await send(MSG.SESSION_PATCH, { id: session.id, tools: picked });
  // The agent's answer: applied, or held until Apply (D471).
  if (res.ok) session = { ...withoutHeld(session), ...res.data };
  renderTools();
  renderHeldNotes();
  // After the save, so the preview composes with the tools now chosen (D469).
  afterTick();
}

/* ---------- Chat: Settings (D385) ---------- */

/** This chat's media as the agent last said it: who draws, its speech model, and what can be chosen. */
let chatMedia = null;

async function loadChatMedia() {
  const id = session?.id;
  if (!id) return;
  const res = await send(MSG.SESSION_MEDIA, { id });
  if (!res.ok || session?.id !== id) return;
  chatMedia = { ...res.data, id };
  renderChatSettings();
  if (skillCatalog) renderTools();
}

/** `provider::model`, the value a Settings option carries. */
const mediaKey = (ref) => `${ref.provider}::${ref.model}`;

/** "Google key Studio", "OpenAI key Personal", or a subscription's name. */
function mediaOwner(ref) {
  if (ref.type === 'gemini-key') return `Google key ${ref.label}`;
  if (ref.type === 'codex-key') return `OpenAI key ${ref.label}`;
  if (ref.type === 'openrouter-key') return `OpenRouter key ${ref.label}`;
  return ref.label ?? ref.provider;
}

/** Whether this chat is offered `generate_image`, and who draws, in words (D385). */
function pictureLine(image) {
  if (!image) return '';
  if (image.offered) {
    return image.model
      ? `Offered — draws with ${image.model} through ${mediaOwner(image)}`
      : `Offered — draws with ${mediaOwner(image)}’s own picture model`;
  }
  return {
    off: 'Not offered — off in this chat’s Settings',
    no_model: 'Not offered — this chat has no model yet',
    no_tools: 'Not offered — this chat’s model can’t call tools',
    cannot_draw: `Not offered — ${mediaOwner(image)} has no image model of its own; choose an API key’s image model above`,
    none_ticked: `Not offered — tick an image model on ${mediaOwner(image)}’s card in Model → Keys, or choose one in Settings`,
    gone: `Not offered — ${mediaOwner(image)}, chosen in Settings, is gone`,
    unticked: `Not offered — ${image.model} is no longer ticked on ${mediaOwner(image)}`,
  }[image.reason] ?? 'Not offered';
}

/**
 * Settings → Image: what `generate_image` can be asked for on each backend,
 * its default, and every value it takes (D411). Gemini and Codex side by
 * side, the one that draws in this chat marked. Read-only: the model picks
 * per picture; this says what it can pick from. From the agent's
 * `imageParams`, the same table the tool's schema is built from.
 */
function renderImageParams(info) {
  const host = el('settingsImageParams');
  if (!host) return;
  const rows = Array.isArray(info?.params) ? info.params : [];
  if (!rows.length) {
    host.replaceChildren();
    return;
  }
  const families = [['gemini', 'Gemini', 'Antigravity · Google key'], ['openai', 'Codex', 'Codex sign-in · OpenAI key']];
  // OpenRouter (D416): there when the agent sends its column, with the
  // drawing model's own values when one of its models draws.
  if (rows.some((row) => 'openrouter' in row)) {
    families.push(['openrouter', 'OpenRouter', info.family === 'openrouter' && info.model ? `OpenRouter key · ${info.model}` : 'OpenRouter key']);
  }
  const table = document.createElement('table');
  table.className = 'image-params-table';
  const head = document.createElement('tr');
  const corner = document.createElement('th');
  corner.textContent = 'Parameter';
  head.append(corner);
  for (const [key, name, who] of families) {
    const th = document.createElement('th');
    th.className = info.family === key ? 'is-drawing' : '';
    const title = document.createElement('div');
    title.textContent = info.family === key ? `${name} · draws here` : name;
    const sub = document.createElement('div');
    sub.className = 'image-params-who';
    sub.textContent = who;
    th.append(title, sub);
    head.append(th);
  }
  table.append(head);
  for (const row of rows) {
    const tr = document.createElement('tr');
    tr.dataset.param = row.name;
    const name = document.createElement('th');
    name.textContent = row.label;
    tr.append(name);
    for (const [key] of families) {
      const cell = document.createElement('td');
      cell.className = info.family === key ? 'is-drawing' : '';
      const p = row[key];
      if (!p) {
        cell.textContent = '—';
        cell.setAttribute('title', 'Not on this backend');
      } else {
        const def = document.createElement('div');
        def.className = 'image-params-default';
        def.textContent = `Default: ${p.default}`;
        cell.append(def);
        if (p.values?.length) {
          const all = document.createElement('div');
          all.className = 'image-params-values';
          all.textContent = p.values.join(' · ');
          cell.append(all);
        }
        if (p.note) {
          const note = document.createElement('div');
          note.className = 'image-params-note';
          note.textContent = p.note;
          cell.append(note);
        }
      }
      tr.append(cell);
    }
    table.append(tr);
  }
  const caption = document.createElement('div');
  caption.className = 'section-item-note';
  caption.textContent = info.family
    ? 'What generate_image can be asked for. The model chooses per picture; left out, the default applies.'
    : 'What generate_image can be asked for on each backend. Nothing draws in this chat now.';
  host.replaceChildren(caption, table);
}

/**
 * Image's Default, said for this chat's model (D415). Claude, an endpoint or a
 * local model has no picture model of its own, so its Default draws nothing:
 * it can draw only with an API key's image model, chosen below it. An agent
 * too old to say keeps the old wording.
 */
function imageDefaultText(chat) {
  return chat?.draws === false
    ? `Default — none: ${chat.label ?? chat.provider} has no image model of its own`
    : 'Default — the chat model’s own';
}

/** The Settings tab: Image and TTS, each a select of what is ticked on Model → Keys (D385). */
function renderChatSettings() {
  const imageSelect = el('settingsImage');
  const ttsSelect = el('settingsTts');
  if (!imageSelect || !ttsSelect) return;
  const media = chatMedia?.id === session?.id ? chatMedia : null;
  const choices = media?.choices ?? { image: [], speech: [] };
  const option = (value, text) => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = text;
    return o;
  };
  const labelOf = (c) => `${c.model} · ${mediaOwner(c)}`;

  const image = session?.imageModel ?? null;
  const imageValue = image === 'off' ? 'off' : (image ? mediaKey(image) : 'default');
  const imageOptions = [
    option('default', imageDefaultText(media?.chat)),
    option('off', 'Off — no pictures in this chat'),
    ...choices.image.map((c) => option(mediaKey(c), labelOf(c))),
  ];
  // A choice since unticked stays shown, so the select says what is saved.
  if (image && image !== 'off' && !choices.image.some((c) => mediaKey(c) === imageValue)) {
    imageOptions.push(option(imageValue, `${image.model} · no longer ticked`));
  }
  imageSelect.replaceChildren(...imageOptions);
  imageSelect.value = imageValue;
  el('settingsImageNote').textContent = [
    pictureLine(media?.image),
    choices.image.length
      ? null
      : (media?.chat?.draws === false
        ? `${media.chat.label ?? media.chat.provider} draws only with an API key’s image model: tick one on a key card in Model → Keys to choose it here.`
        : 'Tick an image model on a key card in Model → Keys to choose it here.'),
  ].filter(Boolean).join(' · ');
  renderImageParams(media?.imageParams ?? null);

  const tts = session?.ttsModel ?? null;
  const ttsValue = tts ? mediaKey(tts) : '';
  const ttsOptions = [option('', 'None'), ...choices.speech.map((c) => option(mediaKey(c), labelOf(c)))];
  if (tts && !choices.speech.some((c) => mediaKey(c) === ttsValue)) ttsOptions.push(option(ttsValue, `${tts.model} · no longer ticked`));
  ttsSelect.replaceChildren(...ttsOptions);
  ttsSelect.value = ttsValue;
  el('settingsTtsNote').textContent = choices.speech.length || tts
    ? 'Kept for reading replies aloud, which is not built yet.'
    : 'Tick a speech model (…-tts) on a key card in Model → Keys to choose it here.';

  // Fallback (D385): any model the Chat picker offers.
  const fallbackSelect = el('settingsFallback');
  if (!fallbackSelect) return;
  const offered = chatChoices(providerCache ?? []);
  const fallback = session?.fallback ?? null;
  const fallbackValue = fallback ? mediaKey(fallback) : '';
  const fallbackOptions = [option('', 'None'), ...offered.map((c) => option(choiceKey(c), c.label))];
  if (fallback && !offered.some((c) => choiceKey(c) === fallbackValue)) {
    fallbackOptions.push(option(fallbackValue, `${fallback.model} · no longer offered`));
  }
  fallbackSelect.replaceChildren(...fallbackOptions);
  fallbackSelect.value = fallbackValue;
  const own = selectedProvider && selectedModel ? `${selectedProvider}::${selectedModel}` : null;
  el('settingsFallbackNote').textContent = !fallback
    ? 'Used when this chat’s model is rate-limited, overloaded, out of credit, refused, or has a server error: the rest of that turn runs on it, at once.'
    : fallbackValue === own
      ? 'The same as this chat’s model, so it is never used.'
      : (offered.some((c) => choiceKey(c) === fallbackValue)
        ? 'At this chat’s first rate limit, overload, spent credit, refusal or server error, the rest of that turn runs on it. The next turn starts on the chat’s own model again.'
        : 'No longer offered in the Chat picker, so it is not used.');
}

/** Save one Settings choice on the conversation, then ask the agent who draws now. */
async function chooseChatMedia(field, value) {
  if (!session) return;
  const options = field === 'fallback'
    ? chatChoices(providerCache ?? [])
    : (chatMedia?.choices?.[field === 'imageModel' ? 'image' : 'speech'] ?? []);
  const found = options.find((c) => mediaKey(c) === value);
  const ref = found ? { provider: found.provider, model: found.model } : undefined;
  const next = field === 'imageModel'
    ? (value === 'default' ? null : (value === 'off' ? 'off' : ref))
    : (value === '' ? null : ref);
  // The "no longer ticked" leftover, picked again: nothing to change.
  if (next === undefined) return;
  const res = await send(MSG.SESSION_PATCH, { id: session.id, [field]: next });
  if (!res.ok) {
    showError(el({ imageModel: 'settingsImageNote', ttsModel: 'settingsTtsNote', fallback: 'settingsFallbackNote' }[field]), `Could not save: ${explainReply(res)}`);
    return;
  }
  session = { ...session, ...res.data, [field]: next };
  await loadChatMedia();
  if (overviewOpen()) refreshSentBody();
}

el('settingsImage')?.addEventListener('change', (e) => chooseChatMedia('imageModel', e.target.value));
el('settingsTts')?.addEventListener('change', (e) => chooseChatMedia('ttsModel', e.target.value));
el('settingsFallback')?.addEventListener('change', (e) => chooseChatMedia('fallback', e.target.value));

/* ---------- Chat: memory, as two lists (D399) ---------- */

/** This chat's memory as the agent last said it: `{ id, long, short }`, each line with `on` and `first`. */
let memoryLists = null;
/** A redraw that waited for a line being edited to be saved or put down. */
let memoryRedrawWaiting = false;

/** Where the MD/Source choice is kept in this browser (D413). */
const MEMORY_VIEW_KEY = 'aida.memoryView';

/**
 * How memory lines are drawn (D413): `md`, as Markdown, the way a reply is;
 * or `source`, the text exactly as stored and sent. MD unless Source was
 * chosen. One switch for the chat's Memory tab and Manage â†’ Memory. Edit
 * always opens the source.
 */
let memoryView = readMemoryView();

function readMemoryView() {
  try {
    return localStorage.getItem(MEMORY_VIEW_KEY) === 'source' ? 'source' : 'md';
  } catch {
    return 'md';
  }
}

/** The MD/Source buttons in both places, showing the choice. */
function paintMemoryView() {
  for (const [id, view] of [['memoryViewMd', 'md'], ['memoryViewSource', 'source'], ['manageMemoryViewMd', 'md'], ['manageMemoryViewSource', 'source']]) {
    el(id)?.classList.toggle('active', memoryView === view);
    el(id)?.setAttribute('aria-selected', String(memoryView === view));
  }
}

/** Switch MD/Source, keep it, and redraw both lists; a line being edited holds its redraw. */
function setMemoryView(view) {
  memoryView = view === 'source' ? 'source' : 'md';
  try {
    localStorage.setItem(MEMORY_VIEW_KEY, memoryView);
  } catch {
    // Kept for this panel only, then.
  }
  paintMemoryView();
  drawMemory();
  renderManageMemory();
}

/** What an empty first line says instead of nothing. */
const MEMORY_FIRST_EMPTY = {
  long: 'Empty — Edit to write what every conversation should know.',
  short: 'Empty until Compact writes the summary here.',
};

/** Ticked lines' characters, which every turn carries. */
function memoryChars(lists) {
  return [...(lists?.long ?? []), ...(lists?.short ?? [])]
    .filter((f) => f.on !== false)
    .reduce((sum, f) => sum + String(f.text ?? '').trim().length, 0);
}

/**
 * One memory line (D399): its tick, its text, who wrote it, and what can be
 * done with it. Shared by the chat's Memory tab and Manage → Memory.
 *
 * `opts`: `scope` (`long`|`short`); `onTick(f, on)` draws a tick, which a
 * first line has disabled; `onSave(f, text)` and `onDelete(f)` draw Edit and
 * Delete, never Delete on a first line and never Edit on the summary (D488:
 * Compact and Refine write it); `onToLong(f)` draws Make long-term on
 * a line (unless `moveLines` is false) and Copy to long-term on a summary
 * (D400); `onReorder(ids)` draws a grip on every line but the first;
 * `onRefine(f)` draws Refine on every line but the first (D403, the chat's
 * Memory tab only), and on a summary that has been written (D484); `group` names the lines a drag moves among; `facts` and
 * `chips` add to its line of facts. Each line leads its facts with its name,
 * `#lmfN` or `#smfN` (D403).
 */
function memoryRow(f, opts = {}) {
  const row = document.createElement('div');
  row.className = 'memory-row';
  row.dataset.id = f.id;
  if (opts.group) row.dataset.group = opts.group;
  row.classList.toggle('is-first', f.first === true);
  row.classList.toggle('is-off', f.on === false);

  const head = document.createElement('div');
  head.className = 'memory-row-head';
  // The grip a line is dragged by (D400); a first line stays where it is.
  if (opts.onReorder && !f.first) {
    const grip = document.createElement('button');
    grip.type = 'button';
    grip.className = 'memory-grip';
    grip.textContent = '⋮⋮';
    grip.title = 'Drag to reorder; the order is the order it is sent in';
    grip.setAttribute('aria-label', 'Drag to reorder, or use the up and down arrows');
    grip.addEventListener('pointerdown', (event) => startMemoryDrag(row, grip, event, opts.onReorder));
    grip.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault?.();
      moveMemoryRow(row, event.key === 'ArrowUp' ? -1 : 1, opts.onReorder);
    });
    head.append(grip);
  }
  if (opts.onTick) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'memory-tick';
    box.checked = f.first === true || f.on !== false;
    box.disabled = f.first === true;
    box.title = f.first
      ? 'The first line is always sent.'
      : (opts.scope === 'long' ? 'Send this line in this conversation.' : 'Send this line with every message here.');
    box.addEventListener('change', () => opts.onTick(f, box.checked));
    head.append(box);
  }
  const text = document.createElement('div');
  text.className = 'memory-text';
  const said = String(f.text ?? '').trim();
  if (said && memoryView !== 'source') {
    // As a reply is drawn (D413); Source shows the stored text.
    text.classList.add('md', 'memory-md');
    renderMarkdown(text, said);
  } else {
    text.textContent = said || (f.first ? MEMORY_FIRST_EMPTY[opts.scope] ?? '' : '');
  }
  text.classList.toggle('is-empty', !said);
  head.append(text);
  watchMemoryOverflow(text);

  const meta = document.createElement('div');
  meta.className = 'memory-meta';
  // Its name (D403): what the model calls it, and what "refine #smf3" means.
  if (f.label) {
    const label = document.createElement('span');
    label.className = 'memory-name';
    label.textContent = f.label;
    meta.append(label);
  }
  const facts = document.createElement('span');
  facts.className = 'memory-facts';
  facts.textContent = [
    f.first ? (opts.scope === 'short' ? 'Summary · always sent' : 'First line · always sent') : null,
    f.by === 'model' ? 'by model' : null,
    ...(opts.facts ?? []),
  ].filter(Boolean).join(' · ');
  meta.append(facts, ...(opts.chips ?? []));

  const acts = document.createElement('span');
  acts.className = 'memory-acts';
  const act = (label, title, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'linky memory-act';
    b.textContent = label;
    b.title = title;
    b.addEventListener('click', () => onClick(b));
    return b;
  };
  // The summary too, once written (D484): the model rewrites it when your message names it.
  const summary = f.first && opts.scope === 'short';
  if (opts.onRefine && f.label && (!f.first || (summary && said))) {
    acts.append(act('Refine', summary
      ? `Ask the model to rewrite the summary, ${f.label}: put it in your message, then say how`
      : `Ask the model to rewrite ${f.label}: put it in your message, then say how`, () => opts.onRefine(f)));
  }
  if (opts.onSave && !summary) acts.append(act('Edit', 'Change this line', () => editMemoryRow(row, f, opts)));
  if (opts.onToLong && f.first && opts.scope === 'short' && said) {
    acts.append(act('Copy to long-term', 'Add a copy of the summary to long-term memory, sent to every conversation; it stays here too', () => opts.onToLong(f)));
  }
  if (opts.onToLong && !f.first && opts.moveLines !== false) {
    acts.append(act('Make long-term', 'Move this line to long-term memory, sent to every conversation', () => opts.onToLong(f)));
  }
  if (opts.onDelete && !f.first) {
    // Twice, as a download's: the first press says the line goes.
    let armed = false;
    const del = act('Delete', 'Forget this line', async (b) => {
      if (!armed) {
        armed = true;
        b.textContent = 'Confirm delete';
        b.classList.add('is-armed');
        return;
      }
      b.disabled = true;
      await opts.onDelete(f);
    });
    del.addEventListener('blur', () => {
      armed = false;
      del.textContent = 'Delete';
      del.classList.remove('is-armed');
    });
    acts.append(del);
  }
  meta.append(acts);
  row.append(head, meta);
  return row;
}

/**
 * Whether a memory line runs past its box (D426). The box is capped at about
 * ten lines and its scrollbar shows only while scrolling, so a long line was
 * cut mid-table with nothing saying there was more. `has-more` fades its foot
 * until it is scrolled to the end.
 */
function markMemoryMore(text) {
  text.classList.toggle('has-more', text.scrollTop + text.clientHeight < text.scrollHeight - 1);
}

/**
 * Measured on scroll, and whenever the box is laid out or resized: it is often
 * drawn on a tab that is hidden, where every height is zero. A box taken off
 * the page reports a last resize and stops being watched. The observer is made
 * on first use, so nothing depends on where this file declares it.
 */
function watchMemoryOverflow(text) {
  text.addEventListener('scroll', () => markMemoryMore(text), { passive: true });
  if (typeof ResizeObserver !== 'function') return markMemoryMore(text);
  watchMemoryOverflow.observer ??= new ResizeObserver((entries) => {
    for (const { target } of entries) {
      if (target.isConnected) markMemoryMore(target);
      else watchMemoryOverflow.observer.unobserve(target);
    }
  });
  watchMemoryOverflow.observer.observe(text);
}

/**
 * Edit in place: the text becomes a box, and Save and Cancel take the place
 * of the line's other buttons, on the same row as its facts (D400).
 */
function editMemoryRow(row, f, opts) {
  if (row.querySelector('.memory-edit')) return;
  const text = row.querySelector('.memory-text');
  const acts = row.querySelector('.memory-acts');
  const box = document.createElement('textarea');
  box.className = 'memory-edit';
  box.rows = Math.min(8, Math.max(2, String(f.text ?? '').split('\n').length));
  box.spellcheck = false;
  box.value = f.text ?? '';
  const bar = document.createElement('span');
  bar.className = 'memory-acts memory-edit-bar';
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'linky memory-act memory-save';
  save.textContent = 'Save';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'linky memory-act';
  cancel.textContent = 'Cancel';
  bar.append(save, cancel);
  text.hidden = true;
  acts.hidden = true;
  text.after(box);
  acts.after(bar);
  box.focus();
  const close = () => {
    box.remove();
    bar.remove();
    text.hidden = false;
    acts.hidden = false;
    redrawHeldMemory();
  };
  cancel.addEventListener('click', close);
  save.addEventListener('click', async () => {
    save.disabled = true;
    const ok = await opts.onSave(f, box.value);
    if (ok === false) {
      save.disabled = false;
      return;
    }
    close();
  });
}

/** The lines a row is dragged among: its own list, or its own chat's in Manage's By chat; never a first line. */
function memoryDragPeers(row) {
  const group = row.dataset.group;
  return [...row.parentNode.children].filter((r) => r.classList?.contains('memory-row')
    && !r.classList.contains('is-first') && r.dataset.group === group);
}

/** Put a row in front of `before`, or after the last of its peers; never above its list's first line. */
function placeMemoryRow(row, before, peers) {
  const host = row.parentNode;
  const target = before ?? peers.filter((r) => r !== row).at(-1)?.nextSibling ?? null;
  if (target !== row && target !== row.nextSibling) host.insertBefore(row, target);
}

/** The order the rows are now in, sent once the drag ends. */
function memoryOrderOf(row) {
  return memoryDragPeers(row).map((r) => r.dataset.id);
}

/**
 * Drag a line by its grip (D400), as a task is dragged (D290): pointer events
 * captured on the grip, the row moving live in front of the first peer whose
 * middle is below the pointer, and the order saved when it is let go.
 */
function startMemoryDrag(row, grip, event, onReorder) {
  if (event.button !== undefined && event.button !== 0) return;
  event.preventDefault?.();
  grip.setPointerCapture?.(event.pointerId);
  row.classList.add('is-dragging');
  const was = memoryOrderOf(row).join('\n');
  const move = (e) => {
    const peers = memoryDragPeers(row);
    const before = peers.filter((r) => r !== row).find((r) => {
      const box = r.getBoundingClientRect();
      return e.clientY < box.top + box.height / 2;
    }) ?? null;
    placeMemoryRow(row, before, peers);
  };
  const end = () => {
    grip.removeEventListener?.('pointermove', move);
    grip.removeEventListener?.('pointerup', end);
    grip.removeEventListener?.('pointercancel', end);
    row.classList.remove('is-dragging');
    const ids = memoryOrderOf(row);
    if (ids.join('\n') !== was) onReorder(ids);
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
}

/** The keyboard's drag: up or down one line from the focused grip. */
function moveMemoryRow(row, step, onReorder) {
  const peers = memoryDragPeers(row);
  const at = peers.indexOf(row);
  const to = at + step;
  if (at < 0 || to < 0 || to >= peers.length) return;
  placeMemoryRow(row, step < 0 ? peers[to] : (peers[to + 1] ?? null), peers);
  onReorder(memoryOrderOf(row));
  row.querySelector('.memory-grip')?.focus?.();
}

/** Whether a line is being edited in this host: a redraw would throw the typing away. */
function memoryEditing(host) {
  return Boolean(host?.querySelector('.memory-edit'));
}

/** After an edit is saved or put down, the redraws it held back. */
function redrawHeldMemory() {
  if (memoryRedrawWaiting && !memoryEditing(el('chatMemoryPanel'))) {
    memoryRedrawWaiting = false;
    drawMemory();
  }
  if (manageMemoryWaiting && !memoryEditing(el('manageMemoryList'))) {
    manageMemoryWaiting = false;
    renderManageMemory();
  }
}

/** Read this chat's memory again and draw it. */
function renderMemory() {
  renderAutoTicks();
  return loadMemory();
}

async function loadMemory() {
  if (!session) {
    memoryLists = null;
    drawMemory();
    return;
  }
  const id = session.id;
  const res = await send(MSG.SESSION_MEMORY, { id });
  if (session?.id !== id) return;
  if (!res.ok) {
    showError(el('memoryState'), `Could not read memory: ${explainReply(res)}`, { toggleHidden: true });
    return;
  }
  showError(el('memoryState'), '', { toggleHidden: true });
  memoryLists = { id, long: res.data?.long ?? [], short: res.data?.short ?? [] };
  // The summary is short-term's first line: kept in step with what a turn compacts on.
  const summary = memoryLists.short.find((f) => f.first)?.text;
  if (typeof summary === 'string') {
    session = { ...session, shortMemory: summary };
    conversationSummary = summary;
  }
  drawMemory();
}

/** Something about memory was saved: say so if it failed, read it again, and refresh Overview. */
async function memorySaved(res, what) {
  showError(el('memoryState'), res.ok ? '' : `Could not ${what}: ${explainReply(res)}`, { toggleHidden: true });
  await loadMemory();
  if (overviewOpen()) refreshSentBody();
  return res.ok;
}

/** A long-term tick, for this chat only: the lines it leaves out, sent whole. */
async function tickLongMemory(f, on) {
  if (!session || !memoryLists) return;
  const id = session.id;
  const longOff = memoryLists.long
    .filter((x) => !x.first && (x.id === f.id ? !on : x.on === false))
    .map((x) => x.id);
  const res = await send(MSG.SESSION_PATCH, { id, longOff });
  if (res.ok && session?.id === id) session = { ...session, longOff };
  await memorySaved(res, 'save that tick');
}

/**
 * Refine (D403): a line, named and quoted, at the top of your message on the
 * Conversation tab, with the caret below it to say how. Not sent: what to
 * change is yours to write, and the model rewrites it with `update_memory`.
 * Pressed again for the same line, it is not put in twice.
 */
function refineMemoryLine(f) {
  const input = el('input');
  if (!input || !f?.label) return;
  const head = `Refine memory ${f.label}:\n${String(f.text ?? '').trim().split('\n').map((line) => `> ${line}`).join('\n')}\n\n`;
  setChatSection('conversation');
  if (!input.value.includes(`Refine memory ${f.label}:\n`)) {
    input.value = head + input.value.replace(/^\s+/, '');
    input.dispatchEvent(new Event('input'));
  }
  input.focus();
  const at = input.value.indexOf(head);
  const caret = at < 0 ? input.value.length : at + head.length;
  input.setSelectionRange(caret, caret);
}

/** Whether Refine is offered: only while the model may change memory here (the Memory tab's tick). */
function memoryRefinable() {
  return Boolean(session) && session.autoMemory !== false;
}

function memoryHandlers(scope) {
  const id = () => session?.id;
  // The chat's Memory tab only (D403); Manage has no conversation to ask.
  const refine = memoryRefinable() ? { onRefine: refineMemoryLine } : {};
  return scope === 'long'
    ? {
      scope,
      ...refine,
      group: 'long',
      onReorder: async (ids) => memorySaved(await send(MSG.MEMORY_LONG_ORDER, { ids }), 'save the order'),
      onTick: tickLongMemory,
      onSave: async (f, text) => memorySaved(await send(MSG.MEMORY_LONG_PATCH, { fid: f.id, text }), 'save the line'),
      onDelete: async (f) => memorySaved(await send(MSG.MEMORY_LONG_DELETE, { fid: f.id }), 'delete the line'),
    }
    : {
      scope,
      ...refine,
      group: 'short',
      onReorder: async (ids) => memorySaved(await send(MSG.SESSION_MEMORY_ORDER, { id: id(), ids }), 'save the order'),
      // Here only the summary's copy (D400); moving a line is Manage's.
      moveLines: false,
      onToLong: async (f) => memorySaved(await send(MSG.SESSION_MEMORY_TO_LONG, { id: id(), fid: f.id }), 'copy it to long-term'),
      onTick: async (f, on) => memorySaved(await send(MSG.SESSION_MEMORY_PATCH, { id: id(), fid: f.id, on }), 'save that tick'),
      onSave: async (f, text) => memorySaved(await send(MSG.SESSION_MEMORY_PATCH, { id: id(), fid: f.id, text }), 'save the line'),
      onDelete: async (f) => memorySaved(await send(MSG.SESSION_MEMORY_DELETE, { id: id(), fid: f.id }), 'delete the line'),
    };
}

function drawMemory() {
  const longHost = el('memoryLongList');
  const shortHost = el('memoryShortList');
  if (!longHost || !shortHost) return;
  if (memoryEditing(el('chatMemoryPanel'))) {
    memoryRedrawWaiting = true;
    return;
  }
  const lists = memoryLists?.id && memoryLists.id === session?.id ? memoryLists : null;
  longHost.replaceChildren(...(lists?.long ?? []).map((f) => memoryRow(f, memoryHandlers('long'))));
  shortHost.replaceChildren(...(lists?.short ?? []).map((f) => memoryRow(f, memoryHandlers('short'))));
  for (const id of ['memoryLongNew', 'memoryLongAdd', 'memoryShortNew', 'memoryShortAdd']) {
    if (el(id)) el(id).disabled = !session;
  }
  // Stated, because every ticked line goes into every request: memory is a
  // standing cost per turn rather than a one-off, and on a 32k local window it
  // is a real bite.
  el('memoryCount').textContent = lists ? `${memoryChars(lists).toLocaleString()} chars in every turn` : '';
}

async function addMemoryLine(scope) {
  if (!session) return;
  const box = el(scope === 'long' ? 'memoryLongNew' : 'memoryShortNew');
  const text = box.value.trim();
  if (!text) return;
  const res = scope === 'long'
    ? await send(MSG.MEMORY_LONG_ADD, { text })
    : await send(MSG.SESSION_MEMORY_ADD, { id: session.id, text });
  if (res.ok) box.value = '';
  await memorySaved(res, 'add the line');
}

el('memoryLongAdd')?.addEventListener('click', () => addMemoryLine('long'));
el('memoryShortAdd')?.addEventListener('click', () => addMemoryLine('short'));
for (const [box, scope] of [['memoryLongNew', 'long'], ['memoryShortNew', 'short']]) {
  // Enter adds; Shift+Enter is a new line inside it.
  el(box)?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      addMemoryLine(scope);
    }
  });
}


/**
 * 262144 → "262k". Exact token counts are noise at this size.
 *
 * Below 100k a half is kept, because a rounded output cap is a number someone
 * copies into `max_tokens`: Agnes's 65,500 shown as "66k" invites a request
 * the vendor rejects. Above that the fraction is genuinely noise.
 */
function compact(n) {
  if (!n) return null;
  if (n < 1000) return String(n);
  const thousands = n / 1000;
  if (n < 100_000 && Math.round(thousands) !== thousands) {
    return `${Math.floor(thousands * 10) / 10}k`;
  }
  return `${Math.round(thousands)}k`;
}

function tokens(n) {
  const short = compact(n);
  return short ? `${short} ctx` : null;
}

/**
 * A provider's facts: size, context window, quantisation, publication date,
 * and what its card claims it is good at.
 *
 * The strength tags are the model's own claims, not measurements taken here,
 * and the title says so — a tag that reads as a benchmark result would be a
 * small lie told in a confident font.
 */
/**
 * "tool calls", the one capability that decides whether a skill can do
 * anything on a model or is only advice.
 *
 * Styled apart from the strength chips on purpose. Those are the model card's
 * own claims; this one was measured here, and MiniCPM5 is the standing proof
 * that the two disagree — its card leads with agentic tool use and its calls
 * arrive as prose that never runs.
 */
function toolTag(stated = false) {
  const chip = document.createElement('span');
  chip.className = 'meta-tag is-tool';
  chip.textContent = 'tool calls';
  // An added endpoint's is the form's checkbox, not a measurement (D253).
  chip.title = stated
    ? 'On for this endpoint. Untick Tool calls under edit to turn it off.'
    : 'Measured here: this model calls a declared function and uses the result';
  return chip;
}

function metaRow(meta) {
  const row = document.createElement('div');
  row.className = 'meta-row';

  const facts = [
    meta.params,
    tokens(meta.contextTokens),
    meta.quant,
    meta.released,
  ].filter(Boolean);

  if (facts.length) {
    const line = document.createElement('span');
    line.className = 'meta-facts';
    line.textContent = facts.join(' · ');
    if (meta.released) {
      line.title = `Published ${meta.released}${meta.repo ? ` — ${meta.repo}` : ''}`;
    }
    row.append(line);
  }

  if (meta.tools) row.append(toolTag());

  for (const tag of meta.strengths ?? []) {
    if (tag === 'calls tools') continue; // shown above, as a measurement
    const chip = document.createElement('span');
    chip.className = 'meta-tag';
    chip.textContent = tag;
    chip.title = 'Claimed by the model card, not measured here';
    row.append(chip);
  }

  if (meta.note) {
    const note = document.createElement('span');
    note.className = 'meta-note';
    note.textContent = meta.note;
    row.append(note);
  }

  return row;
}

const MB = (bytes) => `${(bytes / 1_048_576).toFixed(0)}MB`;

/**
 * The local model's weights: present, arriving, or downloadable.
 *
 * Lives under its provider in the picker rather than in a card of its own —
 * it is a property of that one provider, and a section elsewhere would be a
 * setting a navigation away from the thing it changes.
 */
function weightsRow(name, item) {
  const weights = item.weights;
  const row = document.createElement('div');
  row.className = 'weights-row';

  const state = document.createElement('span');
  state.className = 'weights-state';
  row.append(state);

  if (weights.downloading) {
    const percent = weights.total
      ? Math.floor((weights.received / weights.total) * 100)
      : 0;
    state.textContent = `Downloading ${percent}% (${MB(weights.received)} of ${MB(weights.total)})`;
    // Poll while it runs. The agent owns the transfer, so this is only a view
    // of it — closing the panel does not stop anything.
    scheduleWeightsPoll();
    return row;
  }

  if (weights.complete) {
    // Loaded-ness is a different question from downloaded-ness: the file can
    // be on disk while nothing is in memory, and a reload passes through both.
    const loading = item.state === 'loading';
    state.textContent = loading
      ? 'Loading…'
      : `${MB(weights.bytes)} · ${item.state === 'ready' ? 'loaded' : 'on disk'}`;
    if (loading) scheduleWeightsPoll();
    row.append(
      deviceToggle(name, item, loading),
      loadButton(name, item, loading),
      deleteButton(name, item, state),
    );
    if (item.state === 'error' && item.lastError) {
      // Sticky dismissal: this row is re-rendered on every providers poll, so
      // the message comes back from the agent's state rather than from an
      // action here. Keyed by the model *and* the message, so a different
      // failure on the same model is a new error and shows.
      const failed = document.createElement('span');
      failed.className = 'weights-error';
      if (showError(failed, item.lastError, { key: `load:${name}:${item.lastError}` })) {
        row.append(failed);
      }
    }
    return row;
  }

  state.textContent = weights.present
    ? `Incomplete file · ${MB(weights.bytes)} of ${MB(weights.expectedBytes ?? 0)}`
    : `Not downloaded · ${MB(weights.expectedBytes ?? 0)}`;

  if (weights.error) {
    const failed = document.createElement('span');
    failed.className = 'weights-error';
    const text = `${weights.error.code}: ${weights.error.message}`;
    if (showError(failed, text, { key: `weights:${name}:${text}` })) row.append(failed);
  }

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary';
  button.textContent = weights.present ? 'Re-download' : 'Download';
  button.addEventListener('click', async () => {
    button.disabled = true;
    state.textContent = 'Starting…';
    const res = await send(MSG.DOWNLOAD_MODEL, { name });
    if (!res.ok) {
      showError(state, `Could not start: ${explainReply(res)}`);
      button.disabled = false;
      return;
    }
    scheduleWeightsPoll();
  });
  row.append(button);
  return row;
}

/**
 * GPU or CPU, per model.
 *
 * Worth a control rather than a config edit: Vulkan has thrown a device loss
 * more than once here under grammar-constrained decoding, and CPU has not. The
 * choice is persisted by the agent, so it survives a restart.
 */
function deviceToggle(name, item, busy) {
  const select = document.createElement('select');
  select.className = 'device-select';
  select.disabled = busy;
  select.setAttribute('aria-label', `Run ${name} on the GPU or the CPU`);
  for (const [value, text] of [['gpu', 'GPU'], ['cpu', 'CPU']]) {
    const option = new Option(text, value);
    option.selected = (item.device ?? 'gpu') === value;
    select.append(option);
  }
  select.addEventListener('change', async () => {
    select.disabled = true;
    const res = await send(MSG.SET_DEVICE, { name, device: select.value });
    if (!res.ok) {
      select.disabled = false;
      return;
    }
    // The agent reloads in the background; watch it happen.
    scheduleWeightsPoll();
  });
  return select;
}

/**
 * Bring the model into memory, or let it go.
 *
 * One button with two states rather than Reload, because those are the two
 * states worth being in. Nothing unloads on idle — a model stays resident until
 * another one is used — so chatting once with the 1B model held ~1.7GB for the
 * life of the agent with no way to ask for it back. Measured: the agent sits at
 * 117MB empty, ~850MB holding LFM2.5, ~1.8GB holding MiniCPM5.
 */
function loadButton(name, item, busy) {
  const loaded = item.state === 'ready';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary';
  button.textContent = busy ? 'Loading…' : (loaded ? 'Unload' : 'Load');
  button.disabled = busy;
  button.setAttribute(
    'aria-label',
    loaded
      ? `Release ${name} from memory. It reloads on the next message.`
      : `Load ${name} into memory now, instead of on the next message.`,
  );

  button.addEventListener('click', async () => {
    button.disabled = true;
    button.textContent = loaded ? 'Unloading…' : 'Loading…';
    const res = await send(loaded ? MSG.UNLOAD_MODEL : MSG.LOAD_MODEL, { name });
    if (!res.ok) {
      button.disabled = false;
      button.textContent = loaded ? 'Unload' : 'Load';
      return;
    }
    // Only the provider list re-renders — the transcript, the composer and
    // every other tab are untouched. Nothing here reloads the page.
    if (loaded) loadProviders();
    else scheduleWeightsPoll();
  });
  return button;
}

/**
 * Remove a model's weights from disk.
 *
 * Two clicks. This frees hundreds of megabytes and the only undo is a
 * re-download over the network, which is too much to hang on one stray click
 * next to a Load button.
 *
 * Disabled while the model is resident. The agent refuses independently — a
 * disabled button is a suggestion, and unlinking a file llama.cpp has mapped
 * is not something to leave to the panel being right.
 */
function deleteButton(name, item, state) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary danger';
  button.textContent = 'Delete';

  const resident = item.state === 'ready' || item.state === 'loading';
  button.disabled = resident || item.weights?.downloading;
  const why = resident
    ? `${name} is in memory. Unload it before deleting its weights.`
    : `Delete ${name}'s weights from disk. It can be downloaded again.`;
  button.setAttribute('aria-label', why);
  // `title`, not a balloon. A balloon is an absolutely-positioned `::after`,
  // and it counts toward every ancestor's `scrollWidth` even though it is
  // invisible and correctly placed — capped at 200px by `ui.css`, which is
  // still 200px of phantom width on a 47px button. Measured: it alone put the
  // Local list at scrollWidth 545 against clientWidth 387, which is the
  // horizontal scrollbar in a list whose content fits.
  button.title = why;

  let armed = false;
  const disarm = () => {
    armed = false;
    button.textContent = 'Delete';
    button.classList.remove('is-armed');
  };
  button.addEventListener('blur', disarm);

  button.addEventListener('click', async () => {
    if (!armed) {
      armed = true;
      button.textContent = 'Confirm';
      button.classList.add('is-armed');
      return;
    }
    disarm();
    button.disabled = true;
    state.textContent = 'Deleting…';
    const res = await send(MSG.DELETE_MODEL, { name });
    if (!res.ok) {
      button.disabled = false;
      showError(state, `Could not delete: ${explainReply(res)}`);
      return;
    }
    loadProviders();
  });
  return button;
}

/**
 * Re-read the provider list while a download or a load runs.
 *
 * One timer, cancelled and re-armed by each render, so switching tabs or
 * re-rendering cannot leave two polls racing. It stops on its own: the next
 * render only re-arms it while the work is still in flight.
 *
 * The view test was `activeView === 'chat'`, from when Chat was the only place
 * a provider row appeared. Once the rows moved to Models the tick did nothing
 * there, so pressing Load flipped the button to "Loading…" and left it that
 * way for good — the model finished loading seconds later and the panel never
 * asked again.
 */
let weightsPoll = null;
const PROVIDER_VIEWS = new Set(['chat', 'models']);

function scheduleWeightsPoll() {
  if (weightsPoll) clearTimeout(weightsPoll);
  weightsPoll = setTimeout(() => {
    weightsPoll = null;
    if (PROVIDER_VIEWS.has(activeView)) loadProviders();
  }, 1_000);
}

/* ---------- connection state ---------- */

/**
 * Re-check a connection that is not ready yet.
 *
 * `refresh()` used to run once, at panel load. Pair from the options page, or
 * start the agent, and the panel went on saying "Not paired" until it was
 * closed and reopened — the state was stale, not wrong, which is the harder
 * kind to notice. Only runs while something is actually wrong, and stops the
 * moment it is not.
 */
let statusRecheck = null;

function scheduleStatusRecheck(ready) {
  if (statusRecheck) clearTimeout(statusRecheck);
  statusRecheck = ready ? null : setTimeout(refresh, 5_000);
}

// Instant on the common path: pair in the options tab, come back, it is right.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refresh();
});

async function refresh() {
  const res = await send(MSG.STATUS);
  const dot = el('dot');

  if (!res.ok) {
    dot.className = 'dot bad';
    scheduleStatusRecheck(false);
    return notice(`Extension error: ${res.error}`);
  }

  const { state, agent, machine } = res.data;
  clearNotice();
  scheduleStatusRecheck(state === 'ready');

  if (state === 'ready') {
    dot.className = 'dot ok';
    renderMachineName(machine);
    // An agent too old to say keeps the 8 it shipped with.
    const ceiling = agent.agents?.maxAttached;
    if (Number.isInteger(ceiling) && ceiling > 0 && ceiling !== maxAgents) {
      maxAgents = ceiling;
      if (chatSection === 'agents') renderAgents();
    }
    defaultProvider = agent.defaultProvider ?? null;
    // Older agents report `browsers` only. Fall back rather than emptying the
    // dropdown, which would look like nothing is attached.
    attachedBrowsers = agent.browserDetails
      ?? (agent.browsers ?? []).map((instance) => ({ instance, headless: false }));
    renderFlowInstances();
    if (!agent.providers) {
      notice('No AI provider configured. Set ANTHROPIC_API_KEY and restart the agent.');
    }
    return;
  }

  dot.className = 'dot bad';
  const messagesByState = {
    unpaired: 'Not paired with the agent yet.',
    token_rejected: 'The stored token was rejected — pair again.',
    agent_unreachable: 'The agent is not running.',
    // The web panel only (D210): the session ended — the password was changed
    // from the extension, or twelve hours passed. Its Setup button signs in.
    signed_out: 'Signed out of the web panel.',
  };
  notice(messagesByState[state] ?? state, {
    label: 'Setup',
    onClick: () => chrome.runtime.openOptionsPage(),
  });
}

getSettings().then((settings) => {
  // Only the seed for a new conversation. What answers a turn comes from the
  // session, which `openSession` reads a moment later.
  lastModelChoice = settings.lastModelChoice ?? null;
  localInstance = settings.instance;
  // An empty string is a deliberate "send no instructions"; only an absent
  // setting falls back to the default text.
  instructions = settings.instructions ?? DEFAULT_INSTRUCTIONS;
  // Recorded here, applied at first layout. A stored height from a taller
  // window still gets clamped — it just cannot be clamped yet, because the
  // panel has no measurable viewport this early.
  if (Number.isFinite(settings.composerHeight)) {
    composerHeight = settings.composerHeight;
    if (input.offsetHeight) applyComposerHeight();
  }
  renderInstructions();
  refresh();
  setView(activeView).finally(endBoot);
}).catch(endBoot);

/*
 * The boot cover goes once the first view has drawn — or failed to, since a
 * panel that cannot reach the agent has to show the notice saying so. The
 * timer is for a first view that never settles: a cover is a wait, not a
 * place to be stuck.
 */
function endBoot() {
  const cover = el('bootLoading');
  if (cover) cover.hidden = true;
}
setTimeout(endBoot, 20_000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});

/* ---------- web relay ---------- */

/**
 * Relay view: peer status, transcript, and the run controls.
 *
 * The controls belong here rather than in the peer sites because you cannot
 * click Stop inside a chat UI that is mid-generation on AIDA's behalf — the
 * page is being driven, and the human needs a surface that isn't.
 *
 * Polled rather than streamed. The relay does expose an SSE endpoint, but an
 * MV3 panel is closed and reopened constantly, and a poll that resumes cleanly
 * on reopen beats a stream that has to be torn down and rebuilt each time.
 */

let relayRunId = null;
let relayTimer = null;
let relaySites = [];
let flowRunId = null;
let flowTimer = null;
let currentFlowRun = null;
let flowDetected = null;
/**
 * Browsers a site can be pointed at, named for the CDP port their launcher
 * owns. Kept here rather than fetched because they are a property of the
 * launchers, not of what happens to be attached right now — you should be able
 * to route a site at 19223c before starting that browser.
 */
const INSTANCE_CHOICES = ['19222c', '19223c'];
/**
 * Sites Flow may be pointed at, mirroring FLOW_SITES in the agent.
 *
 * Two copies, because the panel renders this control before it has spoken to
 * the agent at all. The agent's list is the one that decides — it refuses an
 * unlisted site with `invalid_flow_site` — so a drift here shows up as a
 * refused Start rather than as a run somewhere unproven.
 */
const FLOW_SITES = new Set(['chatgpt', 'deepseek', 'gemini']);
const FLOW_SITE_DEFAULT = 'chatgpt';
/**
 * How much each transcript held last render, and which run it belonged to.
 *
 * Both histories are rewritten by a status poll — Flow's every second, the
 * relay's every two — so "scroll to the bottom" has to be conditional or the
 * poll drags the view down again before a line can be read. Growth is the
 * signal; the run id is here so that *switching* runs still lands on the newest
 * turn instead of wherever the previous run's count happened to leave it.
 */
let flowHistoryCount = 0;
let flowHistoryRunId = null;
let relayTranscriptCount = 0;
let relayTranscriptRunId = null;
// Matches the initial `active` / `hidden` state in index.html — see the note
// on the tab strip there. `modelsSource` does the same for the Models view's
// own strip, where Subs now leads; the agent remembers which was last open and
// `loadModelsTab` moves it as soon as that read lands.
//
// The web panel (D210) is Chat alone: Flow and Relay drive this machine's
// browser tabs, which a page opened on another device has no business
// starting. `data-web` is set by `extension/web/shim.js` before this script
// runs, and only there; the CSS hides the tabs, and this keeps a hidden view
// from being the one that opens.
const WEB_PANEL = document.documentElement.dataset.web === '1';
const WEB_PANEL_VIEWS = new Set(['chat', 'models', 'manage']);
let activeView = WEB_PANEL ? 'chat' : 'flow';
let modelsSource = 'subs';
let currentRelayRun = null;
let selectedRelaySource = null;
const MAX_RELAY_TURNS = 2_147_483_646;

const relayApi = async (path = '', method = 'GET', body) => {
  const res = await send(MSG.RELAY, { path, method, body });
  if (!res.ok) throw Object.assign(new Error(res.error), { code: res.error });
  return res.data;
};

function siteRow(site) {
  const row = document.createElement('div');
  row.className = 'model-row';

  const dot = document.createElement('span');
  dot.className = `dot ${site.ready ? 'ok' : 'bad'}`;

  const name = document.createElement('button');
  name.type = 'button';
  name.className = 'model-name model-open';
  name.textContent = site.label ?? site.id;
  // balloon.css reads the bubble from aria-label. `title` is not set alongside
  // it: the browser would render its own native tooltip too, and you would get
  // both at once.
  name.setAttribute('aria-label', `Open ${site.label ?? site.id}`);
  name.setAttribute('data-balloon-pos', 'right');
  name.addEventListener('click', async () => {
    name.disabled = true;
    el('modelsMsg').textContent = `Opening ${site.label ?? site.id}…`;
    try {
      const result = await relayApi(`/open/${site.id}`, 'POST', {});
      el('modelsMsg').textContent = result.created
        ? `Opened ${site.label ?? site.id}. Grant access when you want AIDA to drive it.`
        : `Switched to the existing ${site.label ?? site.id} tab.`;
      setTimeout(refreshRelaySites, 1500);
    } catch (err) {
      el('modelsMsg').textContent = `${site.label ?? site.id}: ${err.code ?? err.message}`;
    } finally {
      name.disabled = false;
    }
  });

  // Say *where* the peer lives. With several browsers attached, "not ready" is
  // not actionable unless you know which one to go and fix.
  const state = document.createElement('span');
  state.className = 'model-state';
  state.textContent = site.ready
    ? `READY · ${site.active ? 'current · ' : ''}${site.via}${site.instance ? `:${site.instance}` : ''}`
    : (site.reason ?? 'not ready');

  // Which browser drives this site. Sits before Grant because it decides
  // *where* the permission is needed — granting in the wrong browser is the
  // failure this makes visible.
  const where = document.createElement('select');
  where.className = 'model-instance';
  where.setAttribute('aria-label', `Browser that drives ${site.label}`);
  where.setAttribute('data-balloon-pos', 'left');
  // The launcher-owned names, plus whatever this site is actually set to, so a
  // hand-edited config.json is shown rather than silently rewritten.
  for (const name of [...new Set([...INSTANCE_CHOICES, site.instance].filter(Boolean))]) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    opt.selected = name === site.instance;
    where.append(opt);
  }
  where.disabled = site.via === 'cdp';
  where.addEventListener('change', async () => {
    where.disabled = true;
    try {
      const res = await relayApi(`/site/${site.id}/instance`, 'POST', { instance: where.value });
      el('modelsMsg').textContent = res.persisted
        ? `${site.label} now runs in ${res.instance}.`
        : `${site.label} now runs in ${res.instance}, but config.json could not be written — it will revert on restart.`;
    } catch (err) {
      el('modelsMsg').textContent = `${site.label}: ${err.code ?? err.message}`;
    }
    where.disabled = false;
    await refreshRelaySites();
  });

  // Access is install-granted, so there is no Grant button to offer. The row
  // still reports the state, because Chrome's own Site access control can
  // withhold a host — and when it has, the fix is there, not here.
  const access = document.createElement('span');
  access.className = 'model-access-state';
  access.textContent = site.granted ? '' : 'withheld';
  if (!site.granted) {
    access.setAttribute('aria-label', `Access to ${site.label} is withheld — re-enable it under Site access in chrome://extensions`);
    access.setAttribute('data-balloon-pos', 'left');
  }

  row.append(dot, name, state, where, access);
  return row;
}

function renderRelaySites(sites) {
  relaySites = sites;
  const host = el('relaySites');
  host.replaceChildren();

  if (!sites.length) {
    const empty = document.createElement('div');
    empty.className = 'model-state';
    empty.textContent = 'No adapters reported.';
    host.append(empty);
    renderRelayLauncher();
    return;
  }

  // Two groups, because "will this answer at all" is decided by the account
  // before any selector matters — and the probe cannot see it.
  for (const [login, title, caption] of [
    ['optional', 'Works without signing in', 'Free tier; quotas run out mid-session and then stall.'],
    ['required', 'Needs an account', 'Sign in to the tab first, or the turn will time out.'],
  ]) {
    const group = sites.filter((s) => (s.login ?? 'required') === login);
    if (!group.length) continue;

    const head = document.createElement('div');
    head.className = 'model-group';
    const strong = document.createElement('strong');
    strong.textContent = title;
    const cap = document.createElement('span');
    cap.textContent = caption;
    head.append(strong, cap);
    host.append(head);

    for (const site of group) host.append(siteRow(site));
  }

  renderRelayLauncher();
}

function currentRelaySite() {
  return relaySites.find((site) => site.ready && site.id === selectedRelaySource) ?? null;
}

function renderRelayLauncher() {
  const source = el('relaySource');
  const sourceSelect = el('relaySourceSelect');
  const partner = el('relayPartner');
  const start = el('relayStart');
  const readySites = relaySites.filter((site) => site.ready);

  if (!readySites.some((site) => site.id === selectedRelaySource)) {
    selectedRelaySource = readySites.find((site) => site.instance === localInstance)?.id ?? readySites[0]?.id ?? null;
  }

  const previousPartner = partner.value;
  sourceSelect.replaceChildren();
  for (const site of readySites) {
    const option = document.createElement('option');
    option.value = site.id;
    option.textContent = `${site.instance ?? site.via} - ${site.label ?? site.id}`;
    option.selected = site.id === selectedRelaySource;
    sourceSelect.append(option);
  }

  const opener = currentRelaySite();
  const peers = readySites.filter((site) => site.id !== opener?.id);

  partner.replaceChildren();
  for (const site of peers) {
    const option = document.createElement('option');
    option.value = site.id;
    option.textContent = `${site.instance ?? site.via} - ${site.label ?? site.id}`;
    option.selected = site.id === previousPartner;
    partner.append(option);
  }

  source.textContent = opener
    ? `${opener.label ?? opener.id} on ${opener.instance ?? opener.via}`
    : 'Open granted chat tabs before starting a relay';
  // Name the two peers in the tooltip rather than describing the form. "From"
  // and "To" read as source and destination of the *message*, but the message
  // is only the opener: the first peer answers, and its reply becomes the
  // second peer's prompt. Which one speaks first is the thing that is easy to
  // get backwards, so the tooltip says it in words.
  const partnerSite = peers.find((site) => site.id === partner.value) ?? peers[0] ?? null;
  start.setAttribute(
    'aria-label',
    opener && partnerSite
      ? `Sends your message to ${opener.label ?? opener.id} (${opener.instance ?? opener.via}). Its reply is then sent to ${partnerSite.label ?? partnerSite.id} (${partnerSite.instance ?? partnerSite.via}), and they alternate from there.`
      : 'Open and grant two chat sites before starting a relay.',
  );
  start.setAttribute('data-balloon-pos', 'up-right');

  const runActive = Boolean(relayRunId && currentRelayRun?.endedAt === null);
  sourceSelect.disabled = runActive || !opener;
  partner.disabled = runActive || !opener || peers.length === 0;
  el('relayInput').disabled = runActive;
  el('relayTurns').disabled = runActive;
  start.disabled = runActive || !opener || peers.length === 0;
  // Grab only fills the box, so it needs neither a partner nor a valid pair —
  // just a readable site. Gating it on Start's preconditions would leave it
  // dead in exactly the case it is most useful: one chat open, no run set up
  // yet. It is still disabled mid-run, because the box is too.
  const grab = el('relayGrabLast');
  if (grab) grab.disabled = runActive || !relaySites.some((s) => s.ready);
}

// The tooltip names both peers, so it goes stale the moment either changes.
el('relayPartner')?.addEventListener('change', renderRelayLauncher);

el('relaySourceSelect')?.addEventListener('change', (event) => {
  selectedRelaySource = event.target.value;
  renderRelayLauncher();
});

/** A site id as the operator sees it in the dropdowns, not as `chatgpt`. */
function relaySiteLabel(id) {
  if (!id) return 'the next peer';
  return relaySites.find((site) => site.id === id)?.label ?? id;
}

/**
 * What the controls will do from here, in one sentence.
 *
 * `paused` covers two different situations and the state chip alone cannot
 * tell them apart, so this names the consequence instead: after Pause the
 * baton has moved on and Resume speaks to the *other* peer; after Retry the
 * baton never moved and Resume re-asks the same one. Naming the peer is what
 * makes the difference legible without explaining the mechanism.
 */
function relayControlHint(run) {
  if (!run) return 'Pause finishes the turn in flight. Retry drops it. End closes the relay.';
  const peer = relaySiteLabel(run.baton);

  if (run.state === 'failed' && run.error) return `Relay failed (${run.error.code}): ${run.error.message}`;
  if (run.endedAt) return `Relay ended (${run.stopReason ?? 'user'}) after ${run.turn} turns. Start a new one to run again.`;
  if (run.state === 'pausing') return `Pausing — letting ${peer} finish this turn first.`;
  if (run.state === 'paused' && run.interrupted) {
    return `Turn dropped. Resume re-asks ${peer} the same prompt.`;
  }
  if (run.state === 'paused') return `Paused after turn ${run.turn}. Resume continues with ${peer}.`;
  return `Pause stops after this turn. Retry drops the reply ${peer} is writing now.`;
}

function renderRelayRun(run) {
  currentRelayRun = run;
  const state = el('relayState');
  // The chip says which kind of pause it is; the two used to be one word.
  const label = run ? (run.state === 'paused' && run.interrupted ? 'interrupted' : run.state) : 'idle';
  state.textContent = label;
  state.className = `relay-state ${run?.state ?? ''}`;

  const live = Boolean(run) && !run.endedAt;
  el('relayPause').disabled = !live || run.state !== 'running';
  el('relayResume').disabled = !live || run.state !== 'paused';
  el('relayRetry').disabled = !live;
  el('relayEnd').disabled = !live;
  el('relayTurnCount').textContent = String(run?.turn ?? 0);
  renderRelayLauncher();
  // A failed relay is the one case where this line is an error rather than a
  // hint, and it is re-derived from the run on every poll — so it gets the
  // dismiss control and the sticky key that makes the control mean something.
  if (run?.state === 'failed' && run.error) {
    showError(el('relayControlHint'), `Relay failed (${run.error.code}): ${run.error.message}`, {
      key: `relay:${run.id ?? 'run'}:${run.error.code}:${run.error.message}`,
    });
  } else {
    el('relayControlHint').textContent = relayControlHint(run);
  }

  const host = el('relayHistory');
  // Same rule as the Flow history: stick to the bottom only when a turn was
  // actually added. This used to scroll on every render, and the 2s poll made
  // reading back through a long relay impossible — you scrolled up and were
  // returned to the end before you could finish a turn. `record()` only ever
  // pushes whole turns, so the count is a complete signal here.
  const transcript = run?.transcript ?? [];
  const grew = run?.id !== relayTranscriptRunId || transcript.length > relayTranscriptCount;
  relayTranscriptRunId = run?.id ?? null;
  relayTranscriptCount = transcript.length;

  host.replaceChildren();
  if (!run) return;

  for (const entry of transcript) {
    const wrap = document.createElement('div');
    wrap.className = `relay-turn ${entry.role === 'operator' ? 'operator' : ''}`;

    const who = document.createElement('div');
    who.className = 'who';
    who.textContent =
      entry.role === 'operator'
        ? `steer · turn ${entry.turn}`
        : `${entry.site} · turn ${entry.turn}`;
    wrap.append(who);

    const body = document.createElement('div');
    body.className = 'body';
    body.textContent = entry.text ?? '';
    wrap.append(body);

    host.append(wrap);
  }
  if (grew) host.scrollTop = host.scrollHeight;
}

async function refreshRelay() {
  try {
    const { runs = [] } = await relayApi('');
    // Track the newest run so reopening the panel picks the conversation back
    // up rather than showing nothing.
    // A live run always wins over a newer completed record. That keeps both
    // panels locked while the shared relay is running or paused.
    const active = runs.find((run) => !run.endedAt) ?? null;
    const selected = active ?? runs[runs.length - 1] ?? null;
    relayRunId = selected?.id ?? null;
    renderRelayRun(selected);
  } catch (err) {
    el('relayState').textContent = err.code === 'relay_disabled' ? 'disabled' : 'error';
    el('relayState').className = 'relay-state failed';
    renderRelayRun(null);
  }
}

async function refreshRelaySites() {
  try {
    const { sites = [] } = await relayApi('/sites');
    renderRelaySites(sites);
  } catch (err) {
    renderRelaySites([]);
    showError(el('relayHint'), `Adapter probe failed: ${err.code ?? err.message}`);
  }
}

function startRelayPolling() {
  stopRelayPolling();
  relayTimer = setInterval(refreshRelay, 2000);
}

function stopRelayPolling() {
  if (relayTimer) clearInterval(relayTimer);
  relayTimer = null;
}

/* ---------- chat site → local shell flow ---------- */

const flowApi = async (path = '', method = 'GET', body) => {
  const res = await send(MSG.FLOW, { path, method, body });
  if (!res.ok) {
    throw Object.assign(new Error(res.detail ?? res.error), {
      code: res.error,
    });
  }
  return res.data;
};

/**
 * What the run's shell is called, in a history row.
 *
 * From the run, because a history is a record of what happened rather than of
 * what is configured now, and a machine with both shells can have finished one
 * run in each. `started` carries its own label for exactly that reason; every
 * other row falls back to the live run, and to the neutral word when there is
 * none — a row that says "PowerShell exited" about a bash script is a small lie
 * that costs somebody a real minute.
 */
function flowShellLabel(entry) {
  return entry?.shellLabel ?? currentFlowRun?.shellLabel ?? 'The shell';
}

function flowHistoryLabel(entry) {
  const shell = flowShellLabel(entry);
  switch (entry.type) {
    case 'started':
      return `Started in ${entry.mode} mode · ${entry.shellLabel ?? shell}${
        entry.visiblePowerShell ? ' · visible window' : ''}`;
    case 'call': return `ChatGPT requested ${entry.callId}`;
    case 'approval_required': return 'Waiting for your approval';
    case 'job_started':
      return !entry.scriptPath
        ? `${shell} started`
        : entry.scriptCreated
          ? `${shell} started · ${entry.scriptPath}`
          : `${shell} script failed to save`;
    case 'job_finished':
      // A timeout is a non-zero exit like any other on the wire, and reading it
      // as "the script failed" sends you debugging the wrong thing.
      return entry.timedOut
        ? `${shell} stopped at the time limit`
        : `${shell} exited ${entry.exitCode ?? 'without a code'}${
          entry.windowOpen ? ' · window left open' : ''}`;
    // "ChatGPT" here was wrong the moment Flow gained a second site.
    case 'result_sent':
      return entry.attached
        ? `Result attached as a file (${entry.status}, ${entry.chars} chars)`
        : entry.parts
          ? `Result returned as part 1 of ${entry.parts} (${entry.status})`
          : `Result returned to the conversation (${entry.status})`;
    case 'assistant_message': return 'The model replied without a command call';
    // Both rungs of the long-result ladder. Worth a row each: they are the only
    // signal that a result took the slow path, and why.
    case 'send_rejected':
      return `Conversation refused the result${entry.chars ? ` (${entry.chars} chars)` : ''} — trying another way`;
    case 'attach_failed': return `Could not attach the output as a file (${entry.reason}) — sending it in parts`;
    // The turn is being held because the call's JSON has not closed yet. Named,
    // because a held turn otherwise looks exactly like a run that went quiet.
    case 'keep_awake': return `Holding the machine awake (${entry.level})`;
    case 'keep_awake_unavailable': return `Could not hold the machine awake: ${entry.code}`;
    case 'call_incomplete': return `Waiting for the rest of a call (${entry.chars} chars so far)`;
    case 'reread': return `Message had grown — re-read at ${entry.now} chars`;
    case 'protocol_error': return `Protocol rejected: ${entry.code}`;
    case 'call_rejected': return `Call rejected: ${entry.reason}`;
    case 'mode_changed': return `Execution mode ${entry.from} → ${entry.to}`;
    case 'window_changed':
      return `${shell} window ${entry.to ? 'visible' : 'hidden'} from the next call`;
    // The browser stopped answering and the run is sitting it out rather than
    // parking. Worth a row: the run looks idle for up to a minute either way,
    // and these two say which kind of idle it is.
    case 'poll_degraded': return `Browser not answering (${entry.code}) — waiting`;
    case 'poll_recovered':
      return `Browser answering again after ${Math.round((entry.ms ?? 0) / 1000)}s`;
    case 'pause_requested': return 'Pause requested';
    case 'paused': return `Paused: ${entry.reason}`;
    case 'resumed': return 'Resumed';
    case 'stopped': return 'Stopped';
    case 'failed': return `Failed: ${entry.code}`;
    default: return entry.type;
  }
}

/**
 * Show what the last Refresh found.
 *
 * Its own row on purpose. `flowBinding` and `flowNote` are both rewritten by
 * the 1s status poll, so a result written into either one vanishes within a
 * second of appearing — which reads as the button not working.
 */
function renderFlowDetected() {
  const row = el('flowDetected');
  if (!row) return;
  if (!flowDetected) {
    row.hidden = true;
    row.textContent = '';
    return;
  }

  row.hidden = false;
  row.className = 'flow-detected';

  if (flowDetected.error) {
    row.classList.add('bad');
    row.textContent = `Active tab: ${flowDetected.error}`;
    return;
  }
  if (!flowDetected.conversationId) {
    row.classList.add('warn');
    row.textContent =
      'Active tab is ChatGPT but has no conversation ID — open a chat rather than the home page.';
    return;
  }

  // Once a run is bound, the interesting question stops being "what is on the
  // tab" and becomes "is it still the one Flow is driving" — which is exactly
  // what a conversation_changed pause leaves you needing to know.
  const bound = currentFlowRun && !currentFlowRun.endedAt ? currentFlowRun.conversationId : null;
  if (bound && bound !== flowDetected.conversationId) {
    row.classList.add('warn');
    row.textContent = `Active tab ${flowDetected.conversationId} — not the bound conversation (${bound}).`;
    return;
  }
  row.textContent = bound
    ? `Active tab ${flowDetected.conversationId} — matches the bound conversation.`
    : `Active tab ${flowDetected.conversationId}`;
}

/**
 * Render PowerShell output with its ANSI colour.
 *
 * PowerShell 7 colours table headers green and errors red, and the agent now
 * captures those escapes rather than suppressing them — they are stripped on
 * the way to the model, which cannot use them, and kept for here, which can.
 *
 * Built out of `createElement` and `textContent`, never `innerHTML`. This is
 * command output: model-authored, run against the local machine, and echoing
 * whatever a file or a web page happened to contain. Parsing it as markup
 * inside the extension's own origin is the one thing that must not happen, and
 * building nodes by hand makes that impossible rather than merely unlikely.
 *
 * Anything that is not a colour — cursor moves, erases, private modes — is
 * dropped rather than rendered, since there is no cursor here to move.
 */
const SGR = new RegExp(`${ESC}\\[([0-9;]*)m`, 'g');
const OTHER_ESCAPES = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, 'g');
const ANSI_BASE = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];

/** SGR parameters folded into the classes and inline colours for one run of text. */
function sgrStyle(params, current) {
  const next = { ...current };
  const codes = params.split(';').filter(Boolean).map(Number);
  if (!codes.length) codes.push(0);

  for (let i = 0; i < codes.length; i += 1) {
    const code = codes[i];
    if (code === 0) { Object.keys(next).forEach((k) => delete next[k]); continue; }
    if (code === 1) { next.bold = true; continue; }
    if (code === 2) { next.dim = true; continue; }
    if (code === 3) { next.italic = true; continue; }
    if (code === 4) { next.underline = true; continue; }
    if (code === 22) { delete next.bold; delete next.dim; continue; }
    if (code === 23) { delete next.italic; continue; }
    if (code === 24) { delete next.underline; continue; }
    if (code === 39) { delete next.fg; continue; }
    if (code === 49) { delete next.bg; continue; }
    if (code >= 30 && code <= 37) { next.fg = ANSI_BASE[code - 30]; continue; }
    if (code >= 90 && code <= 97) { next.fg = `bright-${ANSI_BASE[code - 90]}`; continue; }
    if (code >= 40 && code <= 47) { next.bg = ANSI_BASE[code - 40]; continue; }
    if (code >= 100 && code <= 107) { next.bg = `bright-${ANSI_BASE[code - 100]}`; continue; }
    // 256-colour and true-colour, which PowerShell uses for error positions.
    if ((code === 38 || code === 48) && codes[i + 1] === 5) {
      const slot = code === 38 ? 'fg' : 'bg';
      next[slot] = { xterm: codes[i + 2] };
      i += 2;
      continue;
    }
    if ((code === 38 || code === 48) && codes[i + 1] === 2) {
      const slot = code === 38 ? 'fg' : 'bg';
      next[slot] = { rgb: [codes[i + 2] ?? 0, codes[i + 3] ?? 0, codes[i + 4] ?? 0] };
      i += 4;
    }
  }
  return next;
}

/** An xterm-256 index as a CSS colour, using the cube and grey ramp directly. */
function xterm(index) {
  if (index < 16) {
    const name = ANSI_BASE[index % 8];
    return `var(--ansi-${index < 8 ? name : `bright-${name}`})`;
  }
  if (index >= 232) {
    const level = 8 + (index - 232) * 10;
    return `rgb(${level} ${level} ${level})`;
  }
  const n = index - 16;
  const step = (v) => (v === 0 ? 0 : 55 + v * 40);
  return `rgb(${step(Math.floor(n / 36))} ${step(Math.floor(n / 6) % 6)} ${step(n % 6)})`;
}

const cssColour = (value) => {
  if (typeof value === 'string') return `var(--ansi-${value})`;
  if (value?.xterm !== undefined) return xterm(value.xterm);
  if (value?.rgb) return `rgb(${value.rgb.join(' ')})`;
  return null;
};

function renderAnsi(host, text) {
  host.replaceChildren();
  if (!text.includes(ESC)) {
    host.textContent = text;
    return;
  }

  let style = {};
  let at = 0;
  SGR.lastIndex = 0;
  const push = (chunk) => {
    if (!chunk) return;
    const clean = chunk.replace(OTHER_ESCAPES, '');
    if (!clean) return;
    const fg = cssColour(style.fg);
    const bg = cssColour(style.bg);
    if (!fg && !bg && !style.bold && !style.dim && !style.italic && !style.underline) {
      host.append(document.createTextNode(clean));
      return;
    }
    const span = document.createElement('span');
    span.textContent = clean;
    if (fg) span.style.color = fg;
    if (bg) span.style.backgroundColor = bg;
    if (style.bold) span.style.fontWeight = '700';
    if (style.dim) span.style.opacity = '0.7';
    if (style.italic) span.style.fontStyle = 'italic';
    if (style.underline) span.style.textDecoration = 'underline';
    host.append(span);
  };

  for (let match = SGR.exec(text); match; match = SGR.exec(text)) {
    push(text.slice(at, match.index));
    style = sgrStyle(match[1], style);
    at = match.index + match[0].length;
  }
  push(text.slice(at));
}

/**
 * Give ellipsised text a tooltip carrying the whole value — but only while it
 * is actually cut off.
 *
 * The tooltip cannot live on the element it describes. Ellipsising *requires*
 * `overflow: hidden`, and that clips the element's own `::after` — which is
 * exactly what balloon.css renders the bubble as. Attribute set, bubble
 * invisible, nothing in the DOM to suggest why. So the measurement happens on
 * the clipped node and the tooltip is attached to a `host` above it that does
 * not clip.
 *
 * `down`, not `up`: the card stack is a scroll container, so a bubble placed
 * above the row is clipped at its top edge. Below stays inside.
 *
 * Plain `down` is also a balloon.css built-in, which matters more than it
 * sounds — this build ships only up/down/left/right, and a compound value it
 * does not know (`down-left`, `down-right`) still matches the `^="down"` prefix
 * rules. A bubble appears, with an arrow, in the wrong place, and nothing
 * errors. `ui.css` defines the two compound variants that are used elsewhere.
 *
 * Only while clipped, because a bubble repeating text already fully on screen
 * is noise — and every one is an absolutely-positioned pseudo-element that
 * still counts toward the panel's `scrollWidth`, which is what gave it a
 * horizontal scrollbar once already. Measured rather than guessed from length,
 * since what fits depends on the font and the panel width.
 */
function setTooltip(host, full, clipped, position = 'down') {
  if (!host) return;
  if (clipped && full) {
    host.setAttribute('aria-label', full);
    host.setAttribute('data-balloon-pos', position);
  } else {
    host.removeAttribute('aria-label');
    host.removeAttribute('data-balloon-pos');
  }
}

const isClipped = (node) => Boolean(node) && node.scrollWidth > node.clientWidth + 1;

/**
 * Compact enough to sit inside the state pill, which is 9.5px and already near
 * the right edge of a 345px panel. Four characters at the outside: `12s`,
 * `47m`, `3h05`.
 */
function shortDuration(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}`;
}

/**
 * The model's plan, ticked items struck through.
 *
 * Built with `createElement` and `textContent`, never `innerHTML`: every one of
 * these strings was written by a model on a chat site and arrived over the
 * bridge, so it is untrusted text in a page that holds the pairing token. The
 * same rule the peer-output path follows (see `pageSubmit` in
 * `lib/sites/index.js`).
 */
function renderFlowToDo(items) {
  const list = el('flowTodo');
  if (!list) return;

  if (!items?.length) {
    list.hidden = true;
    list.replaceChildren();
    return;
  }

  list.replaceChildren(...items.map((item) => {
    const li = document.createElement('li');
    li.textContent = item.task;
    li.classList.toggle('is-done', Boolean(item.isDone));
    return li;
  }));
  list.hidden = false;
}

function renderFlow(run) {
  currentFlowRun = run;
  flowRunId = run?.id ?? null;
  const state = el('flowState');
  state.textContent = run?.state ?? 'idle';
  state.className = `flow-state ${run?.state ?? ''}`;

  const live = Boolean(run) && !run.endedAt;

  // How long this state has held, refreshed by the same 1s poll that draws
  // everything else — no second timer, and nothing to leak when the panel
  // closes. Hidden once the run ends: a frozen number invites being read as
  // still counting.
  const elapsed = el('flowElapsed');
  elapsed.hidden = !live || !run.stateSince;
  if (!elapsed.hidden) {
    elapsed.textContent = shortDuration(Date.now() - run.stateSince);
    // The pair the panel cannot show at once: how long this step has taken, and
    // how long the whole run has been going.
    setTooltip(
      state,
      `In ${run.state} for ${shortDuration(Date.now() - run.stateSince)} · run started ${
        shortDuration(Date.now() - run.startedAt)} ago`,
      true,
      'down-right',
    );
  } else {
    setTooltip(state, '', false);
  }

  const paused = run?.state === 'paused';
  el('flowStart').disabled = live;
  // Editable while paused: nothing is in flight, so a new mode applies cleanly
  // from the next call. Resume is what commits it.
  el('flowMode').disabled = live && !paused;
  el('flowVisiblePowerShell').disabled = live && !paused;
  syncVisibleWindow();
  // Unlike the others this is not editable on resume: the hold is taken when
  // the run starts and renewed from the loop, so there is no point in the run
  // where changing it would mean anything useful.
  el('flowKeepAwake').disabled = live;
  // The site is the run's binding, not a preference: it cannot change without
  // rebinding to a different conversation.
  el('flowSite').disabled = live;
  if (live && run.site) el('flowSite').value = run.site;
  // The shell is the run's binding too: fixed by the setup prompt that taught
  // its syntax, so it cannot change without starting again.
  renderFlowShells();
  renderFlowShellArrow(run);
  // Same rule as the site: the browser is the run's binding, not a preference.
  el('flowInstance').disabled = live;
  if (live && run.instance) el('flowInstance').value = run.instance === localInstance ? '' : run.instance;
  // Only track the run's own values when they are not being edited, or the 1s
  // poll would overwrite the choice out from under the user mid-change.
  if (live && !paused && typeof run.visiblePowerShell === 'boolean') {
    el('flowVisiblePowerShell').checked = run.visiblePowerShell;
  }
  if (live && typeof run.keepAwake === 'boolean') el('flowKeepAwake').checked = run.keepAwake;
  if (live && typeof run.resultAsFile === 'boolean') el('flowResultAsFile').checked = run.resultAsFile;
  // Say when the switch cannot do anything rather than leaving it looking
  // armed. Only ChatGPT takes a file; on DeepSeek or Gemini a refused result is
  // paged back in parts whatever this box says, and a control that silently
  // means nothing is worse than one that admits it.
  if (live && run.canAttach === false) {
    el('flowResultAsFileLabel').textContent = `Not on ${run.siteLabel ?? run.site}`;
  } else {
    el('flowResultAsFileLabel').textContent = 'As a file';
  }
  updateFlowPolicySummary();
  if (live && !paused && run.mode) el('flowMode').value = run.mode;
  el('flowPause').disabled = !live ||
    ['paused', 'pausing', 'stopped', 'failed'].includes(run.state);
  el('flowResume').disabled = !live || run.state !== 'paused';
  el('flowStop').disabled = !live;

  const binding = run
    ? `${run.instance ?? 'default'} · ${run.conversationId ?? 'conversation pending'}`
    : 'No conversation bound';
  el('flowBinding').textContent = binding;
  // The conversation id is what Refresh compares against, so seeing all of it
  // matters when a run refuses to resume.
  setTooltip(el('flowHeadText'), run ? binding : '', isClipped(el('flowBinding')));
  renderFlowDetected();

  if (run?.scriptDirectory) {
    el('flowScriptDirectory').textContent = `Scripts: ${run.scriptDirectory}`;
  }

  // The cards fold instead of disappearing, so `active` is what marks the one
  // worth looking at. Never touch `open` here: this runs on the 1s poll, and
  // reasserting it would spring a card the user just collapsed.
  // Falls back to the last call, which outlives delivery. The card used to
  // blank the instant a result arrived — precisely when you want to read the
  // request and its output together. `active` still tracks only the live one,
  // so the tint means "running now", not "there is text here".
  const call = run?.currentCall ?? run?.lastCall ?? null;
  el('flowCurrent').classList.toggle('active', Boolean(run?.currentCall));
  // Call ids are model-authored and routinely longer than the row. The whole id
  // is what a part request has to quote back, so it has to be readable
  // somewhere — hence the tooltip, hosted on the summary because that does not
  // clip. The label is included so the row's accessible name stays complete
  // rather than being replaced by a bare id.
  el('flowCallId').textContent = call?.id ?? 'none';
  setTooltip(
    el('flowCallId').closest('summary'),
    call?.id ? `Last request: ${call.id}` : '',
    isClipped(el('flowCallId')),
  );
  el('flowCommand').textContent = call?.command ?? '(no request yet)';
  const purpose = el('flowPurpose');
  purpose.hidden = !call?.purpose;
  purpose.textContent = call?.purpose ?? '';
  renderFlowToDo(run?.toDoList);
  const currentScript = el('flowCurrentScript');
  currentScript.hidden = !run?.currentScriptPath;
  currentScript.textContent = run?.currentScriptPath
    ? `${run.currentScriptCreated ? 'Saved script' : 'Will save after approval'}: ${run.currentScriptPath}`
    : '';
  el('flowApproval').hidden = run?.state !== 'awaiting_approval';

  const output = run?.currentOutput || run?.lastResult?.output || '';
  el('flowOutputCard').classList.toggle('active', Boolean(output) || Boolean(run?.lastResult));
  renderAnsi(el('flowOutput'), output || (run?.lastResult ? '(no output)' : '(no output yet)'));
  el('flowOutputStatus').textContent = run?.lastResult
    ? `${run.lastResult.status}${run.lastResult.exitCode === null || run.lastResult.exitCode === undefined
      ? ''
      : ` · exit ${run.lastResult.exitCode}`}`
    : run?.state === 'running'
      ? 'running'
      : '';
  const resultScript = el('flowResultScript');
  resultScript.hidden = !run?.lastResult?.scriptPath;
  resultScript.textContent = run?.lastResult?.scriptPath
    ? `Saved script: ${run.lastResult.scriptPath}`
    : '';

  const note = el('flowNote');
  if (run?.state === 'failed' && run.error) {
    // Re-derived from the run every poll, so dismissal has to be sticky or the
    // × would be undone within the second. Keyed by the run and its error, so
    // a different failure — or the same one on a new run — still speaks up.
    showError(note, `Flow failed (${run.error.code}): ${run.error.message}`, {
      key: `flow:${run.id ?? 'run'}:${run.error.code}:${run.error.message}`,
    });
  } else if (run?.state === 'paused') {
    note.textContent = run.pauseReason === 'conversation_unavailable'
      ? `Paused: ${run.error?.message ?? 'the bound conversation is not open.'} Resume steers the bound tab back to it — reopen the conversation yourself only if that tab was closed.`
      : 'Paused. No call or buffered result will be sent until Resume.';
  } else if (run?.state === 'pausing') {
    note.textContent = `Pausing after the current ${currentFlowRun?.shellLabel ?? 'shell'} process exits.`;
  } else if (run?.state === 'running' && run.awaitingWindowClose) {
    note.textContent =
      `${currentFlowRun?.shellLabel ?? 'The shell'} finished; its window is waiting for you to close it. Flow has already moved on.`;
  } else if (run) {
    note.textContent = 'Monitoring the bound ChatGPT conversation for aida_call blocks.';
  } else {
    note.textContent =
      'Open a signed-in ChatGPT conversation with a conversation ID, make it active, then Start.';
  }

  const history = el('flowHistory');
  const entries = run?.history ?? [];
  // Green while the run is live. Unlike the two cards above it, history is
  // never empty during a run, so tinting it on content would leave it green
  // for good — what it reports is whether anything is still happening.
  el('flowHistoryCard').classList.toggle('active', Boolean(run) && !run.endedAt);
  // The agent's running total, not the length of the retained list. The list is
  // trimmed to the last 100, so its length pins at 100 on a long run — the
  // count stopped moving, and the growth check below stopped firing, so the
  // history quietly stopped following new events too.
  const total = run?.historyCount ?? entries.length;
  el('flowHistoryMeta').textContent = total
    ? `${total} event${total === 1 ? '' : 's'}${total > entries.length ? ` · last ${entries.length}` : ''}`
    : '';

  // Stick to the bottom only when something new was recorded — a turn starting
  // or finishing. Scrolling on every render meant the 1s status poll yanked the
  // view down once a second, so reading back through a long run was impossible:
  // you scrolled up and were returned to the end before you could read a line.
  // A different run counts as new: its entry count is unrelated to the last
  // one's, so without this a shorter run would open scrolled to nowhere.
  const grew = run?.id !== flowHistoryRunId || total > flowHistoryCount;
  flowHistoryRunId = run?.id ?? null;
  flowHistoryCount = total;

  history.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement('div');
    empty.className = 'placeholder';
    empty.textContent = 'No flow activity yet.';
    history.append(empty);
    return;
  }
  for (const entry of entries) {
    const row = document.createElement('div');
    row.className = 'flow-event';
    const at = document.createElement('span');
    at.className = 'flow-event-time';
    // The same stamp a chat turn carries, date included. A Flow run is the
    // thing most likely to be read the morning after — it is built to be left
    // going — and `02:14` on its own does not say which night that was.
    at.textContent = stamp(entry.at);
    at.title = new Date(entry.at).toLocaleString();
    const text = document.createElement('span');
    text.textContent = flowHistoryLabel(entry);
    row.append(at, text);
    history.append(row);
  }
  // The list, not the card stack around it. Scrolling the stack would carry the
  // current request and its Run button off the top on every new event.
  if (grew) history.scrollTop = history.scrollHeight;
}

/**
 * The shells the agent reports, and which one it would pick unasked.
 *
 * Held rather than re-derived because two controls read it — the picker and the
 * header's arrow — and they must not disagree about what this machine has.
 */
let flowShells = { list: [], defaultId: null };

async function refreshFlow() {
  try {
    const { runs = [], shells = [], defaultShell = null } = await flowApi('');
    flowShells = { list: shells, defaultId: defaultShell };
    renderFlowShells();
    const active = runs.find((run) => !run.endedAt) ?? null;
    renderFlow(active ?? runs[runs.length - 1] ?? null);
  } catch (err) {
    el('flowState').textContent = 'error';
    el('flowState').className = 'flow-state failed';
    // Polled, so sticky — keyed on the message, because the poll repeats every
    // second and an unkeyed dismissal would be undone before the finger left
    // the button.
    showError(el('flowNote'), `Flow status failed: ${err.message}`, {
      key: `flow-status:${err.message}`,
    });
  }
}

/**
 * The shell picker, built from what the machine actually has.
 *
 * An empty list is not an empty dropdown: a select with no options is a control
 * that looks broken, and "there is no shell here" is a fact worth reading.
 * Start is disabled alongside it, because a run with no shell cannot begin and
 * finding that out after the setup prompt has been typed into a conversation is
 * the expensive way to learn it.
 */
function renderFlowShells() {
  const select = el('flowShell');
  if (!select) return;
  const live = currentFlowRun && !currentFlowRun.endedAt;
  // Never rebuilt under a live run: the shell is fixed once the setup prompt has
  // taught its syntax, and a control that appears to offer a change it cannot
  // make is worse than one that is plainly disabled.
  select.disabled = live || flowShells.list.length === 0;
  if (live) {
    select.replaceChildren(new Option(currentFlowRun.shellLabel ?? currentFlowRun.shell ?? 'shell',
      currentFlowRun.shell ?? ''));
    select.value = currentFlowRun.shell ?? '';
    return;
  }

  const chosen = select.value;
  select.replaceChildren();
  if (!flowShells.list.length) {
    select.append(new Option('No shell on this machine', ''));
    return;
  }
  for (const shell of flowShells.list) select.append(new Option(shell.label, shell.id));
  select.value = flowShells.list.some((s) => s.id === chosen) ? chosen : (flowShells.defaultId ?? '');
  syncVisibleWindow();
}

/**
 * The visible-console checkbox belongs to PowerShell on Windows and to nothing
 * else.
 *
 * A visible run is `Start-Process -WindowStyle Normal` holding a console open on
 * a `Read-Host`; there is no bash equivalent short of driving Terminal.app,
 * which is a different feature. So under bash the box is disabled and says why,
 * rather than sitting there tickable and doing nothing — a control wired to
 * nothing claims a capability and stays silent when it is not there
 * ([D130](../../SUMMARIZE.md#d130)).
 */
function syncVisibleWindow() {
  const box = el('flowVisiblePowerShell');
  if (!box) return;
  const live = currentFlowRun && !currentFlowRun.endedAt;
  const id = live ? currentFlowRun.shell : el('flowShell')?.value;
  const supported = !id || id === 'powershell';
  if (!supported) box.checked = false;
  box.disabled = live || !supported;
  // Set directly rather than through `setTooltip`, which exists for the
  // "only while the text is clipped" case and removes the label otherwise. This
  // one is always wanted; the markup carries `data-balloon-pos` already.
  const label = box.closest('.flow-window-toggle') ?? box;
  label.setAttribute(
    'aria-label',
    supported
      ? 'Visible: the window stays open after the script finishes, and Flow moves on without waiting'
      : 'Only PowerShell on Windows has a visible console runner.',
  );
}

/** The header's `→ Bash`, named from the run or from the machine's default. */
function renderFlowShellArrow(run) {
  const arrow = el('flowShellArrow');
  if (!arrow) return;
  const live = run && !run.endedAt ? run.shellLabel : null;
  const picked = flowShells.list.find((s) => s.id === el('flowShell')?.value);
  arrow.textContent = `→ ${live ?? picked?.label ?? 'shell'}`;
}

/**
 * The site picker in the Flow header.
 *
 * Built from the adapter table rather than from `/relay/sites`, so it is the
 * same list whether or not the agent is up and the relay is enabled — and this
 * control has to render before a run exists at all. Everything except ChatGPT
 * is listed and disabled: the `aida_call` protocol is not ChatGPT-specific, but
 * ChatGPT is the only leg proven end to end, and a dropdown that silently
 * offers an unproven one is worse than a label.
 */
function renderFlowSites() {
  const select = el('flowSite');
  if (!select) return;
  select.replaceChildren();
  const chosen = select.value;
  for (const site of Object.values(SITES)) {
    const option = document.createElement('option');
    option.value = site.id;
    const proven = FLOW_SITES.has(site.id);
    option.textContent = proven ? site.label : `${site.label} — not yet`;
    option.disabled = !proven;
    select.append(option);
  }
  // Keep the user's pick across re-renders; the poll rebuilds this list.
  select.value = FLOW_SITES.has(chosen) ? chosen : FLOW_SITE_DEFAULT;
}

async function loadFlowPolicy() {
  const res = await send(MSG.WHOAMI);
  if (!res.ok) return;
  el('flowScriptDirectory').textContent =
    `Scripts: ${res.data.flowScriptDirectory ?? './aida-temp-script'}`;
  // `=== true`, not `!== false`: the default is hidden now, so an absent value
  // has to read as unchecked rather than as the visible runner.
  el('flowVisiblePowerShell').checked = currentFlowRun && !currentFlowRun.endedAt
    ? currentFlowRun.visiblePowerShell === true
    : res.data.visiblePowerShell === true;
  // Same rule, so the box shows the default the agent would actually apply
  // rather than a copy of it that drifts the first time the default changes.
  el('flowKeepAwake').checked = currentFlowRun && !currentFlowRun.endedAt
    ? currentFlowRun.keepAwake === true
    : res.data.flowKeepAwake === true;
  el('flowResultAsFile').checked = currentFlowRun && !currentFlowRun.endedAt
    ? currentFlowRun.resultAsFile === true
    : res.data.flowResultAsFile === true;
  const ranks = { off: 0, approve: 1, allowlist: 2, auto: 3 };
  const ceiling = Math.min(
    ranks[res.data.shellMode] ?? 0,
    ranks[res.data.webShellMode] ?? 0,
  );
  const select = el('flowMode');
  for (const option of select.options) {
    option.disabled = (ranks[option.value] ?? 99) > ceiling;
  }
  if ((ranks[select.value] ?? 99) > ceiling) {
    select.value = ceiling >= 1 ? 'approve' : '';
  }
  el('flowStart').disabled = ceiling === 0 || Boolean(currentFlowRun && !currentFlowRun.endedAt);
  if (ceiling === 0) {
    el('flowNote').textContent =
      'Flow execution is off. Set both shellMode and webShellMode to approve, allowlist, or auto, then restart AIDA.';
  }
  updateFlowAutoWarning();
}

function updateFlowAutoWarning() {
  el('flowAutoWarning').hidden = el('flowMode').value !== 'auto';
  updateFlowPolicySummary();
}

/**
 * What the settings say, in one line, so folding them away costs nothing.
 *
 * Read from the controls rather than from the run, because these are editable
 * before a run exists and the summary has to be right then too — that is the
 * moment they are actually being chosen.
 */
function updateFlowPolicySummary() {
  const mode = el('flowMode').value;
  const bits = [mode];
  const shell = flowShells.list.find((entry) => entry.id === el('flowShell')?.value);
  if (shell) bits.push(shell.label);
  // The window checkbox only means something for a shell that has a visible
  // runner. Reporting "hidden" for bash would describe a setting that is not
  // there — [D130](../../SUMMARIZE.md#d130)'s dead control, in a summary line.
  if (!shell || shell.id === 'powershell') {
    bits.push(el('flowVisiblePowerShell').checked ? 'visible' : 'hidden');
  }
  if (el('flowKeepAwake').checked) bits.push('awake');
  // Only worth a word when it is off, because on is the default and the digest
  // is for what differs from it. Off is the one that costs a long chain.
  if (!el('flowResultAsFile').checked) bits.push('parts');

  const summary = el('flowPolicySummary');
  summary.textContent = bits.join(' · ');
  // The AUTO banner lives inside the fold, so this line is what carries the
  // warning when the card is shut — "commands run without approval" is not
  // something to hide behind a disclosure triangle.
  summary.classList.toggle('is-auto', mode === 'auto');
}

function startFlowPolling() {
  stopFlowPolling();
  flowTimer = setInterval(refreshFlow, 1_000);
}

function stopFlowPolling() {
  if (flowTimer) clearInterval(flowTimer);
  flowTimer = null;
}

el('flowMode')?.addEventListener('change', updateFlowAutoWarning);
// The two checkboxes ride in the same digest, so the summary has to follow them
// as well — otherwise folding the card away shows a stale answer.
el('flowVisiblePowerShell')?.addEventListener('change', updateFlowPolicySummary);
// The header says which shell the run will be in before it is one, so choosing
// a different one is visible without opening the fold that was just used.
el('flowShell')?.addEventListener('change', () => {
  renderFlowShellArrow(currentFlowRun);
  syncVisibleWindow();
  updateFlowPolicySummary();
});
el('flowKeepAwake')?.addEventListener('change', updateFlowPolicySummary);
el('flowResultAsFile')?.addEventListener('change', updateFlowPolicySummary);

el('flowRefresh')?.addEventListener('click', async () => {
  const button = el('flowRefresh');
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Reading…';
  try {
    flowDetected = await flowApi('/conversation', 'POST', { site: el('flowSite').value, instance: flowInstance() });
  } catch (err) {
    // Every failure here names something the user can act on — wrong tab, no
    // permission, no browser attached — so it is shown rather than collapsed.
    flowDetected = { error: err.message };
  } finally {
    button.disabled = false;
    button.textContent = label;
    renderFlowDetected();
  }
});

/**
 * Fold the settings away once a run owns them, unfold when it gives them back.
 *
 * The **only** place in this panel that writes `open`, and it is reached from a
 * button click and nowhere else. The 1s status poll must never touch it: a card
 * reasserted every second is a card the user cannot close, and that is exactly
 * the bug that made these cards `<details>` in the first place. Between clicks
 * the fold belongs entirely to the user.
 *
 * Start and Resume hand the settings to the run — they are read-only from then
 * on, so a panel showing three disabled controls is spending space on answers
 * you can already read in the summary. Pause and Stop hand them back, and are
 * the moments you might actually want to change one.
 */
function setPolicyOpen(open) {
  const card = el('flowPolicyCard');
  if (card) card.open = open;
}

el('flowStart')?.addEventListener('click', async () => {
  const button = el('flowStart');
  button.disabled = true;
  el('flowNote').textContent = 'Binding the active ChatGPT conversation…';
  try {
    const run = await flowApi('/start', 'POST', {
      site: el('flowSite').value,
      mode: el('flowMode').value,
      instance: flowInstance(),
      // Empty means "the machine's default", which is what a picker with
      // nothing in it also means. Sent as null rather than as an empty string
      // so the agent reads it as absent rather than as a shell called "".
      shell: el('flowShell')?.value || null,
      visiblePowerShell: el('flowVisiblePowerShell').checked,
      keepAwake: el('flowKeepAwake').checked,
      resultAsFile: el('flowResultAsFile').checked,
    });
    // After the call succeeds, never before: a start that fails leaves the
    // settings on screen, which is where the fix for the failure usually is.
    setPolicyOpen(false);
    renderFlow(run);
  } catch (err) {
    showError(el('flowNote'), `Could not start Flow: ${err.message}`);
    button.disabled = false;
  }
});

for (const [id, action] of [
  ['flowPause', 'pause'],
  ['flowResume', 'resume'],
  ['flowStop', 'stop'],
]) {
  el(id)?.addEventListener('click', async () => {
    if (!flowRunId) return;
    // Resume carries whatever the editable controls are showing. While paused
    // both are editable, so this is how a change is committed — there is no
    // separate Apply, because a setting changed but not resumed would be a
    // third state to explain.
    const body = action === 'resume'
      ? {
        mode: el('flowMode').value,
        visiblePowerShell: el('flowVisiblePowerShell').checked,
      }
      : {};
    try {
      renderFlow(await flowApi(`/${flowRunId}/${action}`, 'POST', body));
      // Resume takes the settings back under the run's control; pause and stop
      // return them. Same rule as Start — only after the call landed.
      setPolicyOpen(action !== 'resume');
    } catch (err) {
      showError(el('flowNote'), `${action} failed: ${err.message}`);
    }
  });
}

for (const [id, approved] of [
  ['flowApprove', true],
  ['flowDeny', false],
]) {
  el(id)?.addEventListener('click', async () => {
    if (!flowRunId) return;
    el('flowApprove').disabled = true;
    el('flowDeny').disabled = true;
    try {
      renderFlow(await flowApi(`/${flowRunId}/decision`, 'POST', { approved }));
    } catch (err) {
      showError(el('flowNote'), `Decision failed: ${err.message}`);
    } finally {
      el('flowApprove').disabled = false;
      el('flowDeny').disabled = false;
    }
  });
}

/* ---------- Manage ---------- */

/**
 * Manage: every conversation and every scheduled task, from one read of
 * `/manage`. What is on screen is drawn from `manageData`, and that is
 * replaced whole on every read — the list is short, and a row is cheaper to
 * draw again than to keep in step.
 *
 * Read on entering the tab, on `activity` (a turn started or ended, a task
 * changed, agents attached), `sessions_changed` and `session_meta`, and every
 * 30 seconds while it is showing, in case the socket is down.
 */
let manageData = { sessions: [], tasks: [] };
let manageTaskView = 'queue';
let manageLoading = null;
let manageAgain = false;
let manageTimer = null;
let managePoll = null;
const MANAGE_POLL_MS = 30_000;
/** What is typed in each list's search box; filtered here, so a read keeps it. */
let manageSearch = { chats: '', tasks: '', files: '', memory: '', images: '' };
/** Which Manage tab is showing; Files is read only while it is. */
let manageSection = 'chats';
/** `.aida/uploads/`, as `/uploads` last said. */
let manageFiles = { files: [], totalBytes: 0 };
/** Which files Manage → Files lists: `uploads`, or `downloads` (D390). */
let manageFileView = 'uploads';
/** `.aida/downloads/`, as `/downloads` last said (D390). */
let manageDownloads = { files: [], totalBytes: 0 };

/** Every word typed is somewhere in the row's text, in any case and any order. */
function manageMatches(query, fields) {
  const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = fields.filter((f) => typeof f === 'string' && f).join('\n').toLowerCase();
  return words.every((w) => text.includes(w));
}

/**
 * What a conversation is found by: its title and id (D504). Its model is
 * chosen in the Models ticks instead, where every one is listed to pick from.
 */
function manageChatFields(item) {
  return [item.title || 'Untitled conversation', item.id];
}

/**
 * Chat List's Models filter (D504): the models unticked, by `manageModelKey`.
 * Empty shows every model. Cleared with the search on leaving the tab.
 */
let manageHiddenModels = new Set();

/** A conversation's model as the filter keys it: provider and model, or '' for none. */
function manageModelKey(item) {
  return item?.provider ? `${item.provider}\n${item.model ?? ''}` : '';
}

function manageModelLabel(key) {
  if (!key) return 'No model';
  const [provider, model] = key.split('\n');
  return model ? `${providerShown(provider)} · ${model}` : providerShown(provider);
}

/** The ticks: every model the conversations are on, with how many, ticked unless hidden. */
function renderManageModels(sessions) {
  const list = el('manageChatModelList');
  if (!list) return;
  const counts = new Map();
  for (const s of sessions) {
    const key = manageModelKey(s);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const keys = [...counts.keys()].sort((a, b) => manageModelLabel(a).localeCompare(manageModelLabel(b)));
  list.replaceChildren(...keys.map((key) => {
    const row = document.createElement('label');
    row.className = 'manage-model-tick';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !manageHiddenModels.has(key);
    box.addEventListener('change', () => setManageModelsShown([key], box.checked));
    const name = document.createElement('span');
    name.textContent = manageModelLabel(key);
    const count = document.createElement('span');
    count.className = 'section-count';
    count.textContent = String(counts.get(key));
    row.append(box, name, count);
    return row;
  }));
  if (!keys.length) list.textContent = 'No conversations yet.';
  const hidden = keys.filter((k) => manageHiddenModels.has(k)).length;
  const label = el('manageChatModelsLabel');
  if (label) label.textContent = hidden ? `Models · ${keys.length - hidden} of ${keys.length}` : 'Models';
  el('manageChatModels')?.classList.toggle('is-filtered', hidden > 0);
}

/** Tick or untick models, then draw the list again. */
function setManageModelsShown(keys, shown) {
  const next = new Set(manageHiddenModels);
  for (const key of keys) {
    if (shown) next.delete(key);
    else next.add(key);
  }
  manageHiddenModels = next;
  renderManage();
}

/** What a task is found by: `#tN`, what it does, its conversation, its kind and schedule. */
function manageTaskFields(task, number) {
  return [
    Number.isInteger(number) ? `#t${number}` : null,
    task.description, task.text, task.sessionTitle || 'Untitled conversation',
    task.kind ?? 'prompt', task.cron,
  ];
}

/** A count that says how much of the whole a search leaves. */
function manageShown(shown, total, query) {
  return String(query ?? '').trim() ? `${shown} of ${total}` : String(total);
}

/** Running first, then the most recently active. */
/**
 * When a conversation was last chatted in (D371): `chattedAt`, its newest
 * line's time, not `updatedAt`, which a rename or a model change moves too.
 * `updatedAt` only from an agent that does not send it yet.
 */
function lastChatAt(item) {
  return item.chattedAt ?? item.updatedAt ?? 0;
}

function manageChatOrder(sessions) {
  return [...sessions].sort((a, b) => (Number(b.running === true) - Number(a.running === true)) || (lastChatAt(b) - lastChatAt(a)));
}

/** Queue: only tasks that are on and will fire, soonest first. */
function manageQueue(tasks) {
  return tasks
    .filter((t) => t.enabled !== false && Number.isFinite(t.next))
    .sort((a, b) => (a.next - b.next) || a.sessionId.localeCompare(b.sessionId) || a.id.localeCompare(b.id));
}

/**
 * Each task's `#tN`, as its conversation's Scheduler tab numbers it: its place
 * in that conversation's order, dragged or not (D290), so the two agree.
 */
function manageTaskNumbers(tasks) {
  const bySession = new Map();
  for (const t of tasks) bySession.set(t.sessionId, [...(bySession.get(t.sessionId) ?? []), t]);
  const numbers = new Map();
  for (const [sessionId, own] of bySession) {
    orderedTasks(own, readTaskOrder(sessionId)).forEach((t, i) => numbers.set(t.id, i + 1));
  }
  return numbers;
}

/** By chat: every task, on or off, by conversation id and then `#tN`. */
function manageByChat(tasks, numbers = manageTaskNumbers(tasks)) {
  return [...tasks].sort((a, b) => a.sessionId.localeCompare(b.sessionId) || ((numbers.get(a.id) ?? 0) - (numbers.get(b.id) ?? 0)));
}

/** Runs of tasks from one conversation, in the order given. */
function manageGrouped(tasks) {
  const groups = [];
  for (const t of tasks) {
    if (groups.at(-1)?.[0].sessionId === t.sessionId) groups.at(-1).push(t);
    else groups.push([t]);
  }
  return groups;
}

/** By chat's separator: the conversation, how many of its tasks are shown and on, and a way to the conversation itself. */
function manageGroupHead(group) {
  const first = group[0];
  const head = document.createElement('div');
  head.className = 'manage-group';
  head.dataset.session = first.sessionId;
  const title = document.createElement('button');
  title.type = 'button';
  title.className = 'linky manage-group-title';
  title.textContent = first.sessionTitle || 'Untitled conversation';
  title.title = 'Open this conversation';
  title.addEventListener('click', () => openFromManage(first.sessionId, 'conversation'));
  const count = document.createElement('span');
  count.className = 'manage-group-count';
  const on = group.filter((t) => t.enabled !== false).length;
  count.textContent = `${manageCount(group.length, 'task')} · ${on} on`;
  head.append(title, count);
  return head;
}

function manageCount(n, one) {
  return `${n} ${one}${n === 1 ? '' : 's'}`;
}

/** A small button that reads as a tag: what it counts, and where it goes. */
function manageChip(text, title, onClick) {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'manage-chip';
  chip.textContent = text;
  chip.title = title;
  chip.addEventListener('click', onClick);
  return chip;
}

/**
 * A conversation's model, rung and cache length, edited in its Chat List row
 * (D351). The same choices as the Chat tab's picker, from the same function,
 * and saved the moment one changes: the row holds one conversation's binding,
 * so there is nothing to apply together with it. A rung or cache length is
 * left out where the model has nothing to choose.
 */
function manageModelPick(item) {
  const cell = document.createElement('span');
  cell.className = 'manage-model-pick';
  const name = item.title || 'Untitled conversation';

  const select = document.createElement('select');
  select.className = 'manage-model';
  select.setAttribute('aria-label', `Model for “${name}”`);
  const choices = chatChoices(providerCache);
  const current = item.provider ? `${item.provider}::${item.model ?? ''}` : '';
  if (!current) select.append(new Option('No model chosen', ''));
  else if (!choices.some((c) => choiceKey(c) === current)) {
    select.append(new Option(`${displayChoiceLabel(current)}${unofferedNote(current)}`, current));
  }
  for (const choice of choices) select.append(new Option(choice.label, choiceKey(choice)));
  select.value = current;
  hoverTitle(select, () => chosenText(select));
  select.addEventListener('change', () => {
    if (!select.value) return undefined;
    const [provider, model] = select.value.split('::');
    const offered = effortOptionsFor(providerCache, provider, model);
    // Another model is another decision, as in the Chat tab: its own default
    // rung, the standard tier, and the hour-long cache only where it stays on
    // offer with the same provider.
    const keepHour = item.cacheTtl === '1h' && item.provider === provider && cacheHourOffered(provider, model);
    return saveManageModel(item, { provider, model, effort: offered.disabled ? null : offered.effort, fast: false, cacheTtl: keepHour ? '1h' : null });
  });
  cell.append(select);
  holdWhileUsed(cell);
  if (!item.provider) return cell;

  const model = item.model ?? providerCache.find((p) => p.name === item.provider)?.model ?? null;
  const offered = effortOptionsFor(providerCache, item.provider, model);
  if (!offered.disabled) {
    const effort = document.createElement('select');
    effort.className = 'manage-effort';
    effort.setAttribute('aria-label', `Reasoning effort for “${name}”`);
    effort.title = `Reasoning effort for ${modelTitle(item.provider, model)}`;
    const rung = item.effort ?? offered.effort;
    if (rung && !offered.efforts.includes(rung)) effort.append(new Option(`${rung} (not offered)`, rung));
    for (const r of offered.efforts) effort.append(new Option(r, r));
    effort.value = rung;
    effort.addEventListener('change', () => saveManageModel(item, { effort: effort.value }));
    cell.append(effort);
  }
  if (cacheHourOffered(item.provider, model)) {
    const cache = document.createElement('select');
    cache.className = 'manage-cache';
    cache.setAttribute('aria-label', `Claude cache length for “${name}”`);
    cache.title = `How long Claude keeps this conversation’s prompt cache, on ${modelTitle(item.provider, model)}. 5m: the default. 1h: survives longer pauses; writing the cache costs more`;
    cache.append(new Option('5m', ''), new Option('1h', '1h'));
    cache.value = item.cacheTtl === '1h' ? '1h' : '';
    cache.addEventListener('change', () => saveManageModel(item, { cacheTtl: cache.value || null }));
    cell.append(cache);
  }
  return cell;
}

/** Whether a provider offers Claude's hour-long cache on this model (D306, D326). */
function cacheHourOffered(provider, model) {
  const item = providerCache.find((p) => p.name === provider);
  const models = item?.options?.cacheTtlModels;
  return Array.isArray(item?.options?.cacheTtls) && item.options.cacheTtls.includes('1h')
    && (!Array.isArray(models) || models.includes(model));
}

/**
 * The Chat List model cell the pointer is over, or that holds focus.
 *
 * The list is drawn again whenever any conversation's turn starts or ends, and
 * drawing it again replaced the cell under the pointer: its tooltip went with
 * it, and an open dropdown closed. While a cell is in use the rows are left as
 * they are, and drawn once it is let go.
 */
let manageHeldCell = null;
let manageRedrawWaiting = false;

function heldModelCell() {
  const cell = manageHeldCell;
  // Read live, not trusted from the events: a cell hidden with the view never
  // hears the pointer leave, and must not hold the list after it.
  if (cell?.isConnected && (cell.matches(':hover') || cell.contains(document.activeElement))) return cell;
  manageHeldCell = null;
  return null;
}

function holdWhileUsed(cell) {
  const hold = () => { manageHeldCell = cell; };
  const release = () => setTimeout(() => {
    if (manageRedrawWaiting && !heldModelCell()) renderManage();
  }, 0);
  cell.addEventListener('pointerenter', hold);
  cell.addEventListener('focusin', hold);
  cell.addEventListener('pointerleave', release);
  cell.addEventListener('focusout', release);
}

/** Save a Chat List row's model change to its conversation, then read the list again. */
async function saveManageModel(item, change) {
  // A change is drawn at once: another model has other rungs beside it.
  manageHeldCell = null;
  const res = await send(MSG.SESSION_PATCH, { id: item.id, ...change });
  // The conversation open in Chat follows by its `session_meta` frame, the
  // same way a change made on another device reaches it.
  await loadManage();
  showError(el('manageChatNote'), res.ok ? '' : `Could not change the model of “${item.title || 'Untitled conversation'}”: ${explainReply(res)}`, { toggleHidden: true });
}

/**
 * Compact from the Chat List, where it is (D353): the agent compacts the
 * stored conversation itself, so nothing is opened. While one runs, on any
 * device, the same button is its Stop, as the Chat tab's is (D237).
 */
async function compactFromManage(item) {
  const name = item.title || 'Untitled conversation';
  if (item.compacting) {
    const res = await send(MSG.CHAT_COMPACT_STOP, { sessionId: item.id });
    await loadManage();
    showError(el('manageChatNote'), res.ok ? '' : `Could not stop compacting “${name}”: ${explainReply(res)}`, { toggleHidden: true });
    return;
  }
  // Amber at once, rather than after the agent's frame comes back.
  item.compacting = true;
  renderManage();
  const res = await send(MSG.SESSION_COMPACT, { id: item.id, compactId: newId('c') });
  await loadManage();
  // A stop is the decision of whoever pressed it, not a failure to report.
  const stopped = res.error === 'compact_stopped' || res.data?.error === 'compact_stopped';
  showError(el('manageChatNote'), res.ok || stopped ? '' : `Could not compact “${name}”: ${explainReply(res)}`, { toggleHidden: true });
  if (res.ok) {
    const many = res.data?.replaced ?? 0;
    // Stopped or failed partway with parts kept (D489): answered with what was kept and why.
    const partway = res.data?.incomplete;
    notice(partway
      ? `Compacted the first ${many} message${many === 1 ? '' : 's'} in “${name}”${partway.error === 'compact_stopped' ? ' before it was stopped' : `: ${partway.detail ?? partway.error}`}`
      : `Compacted ${many} message${many === 1 ? '' : 's'} in “${name}”. The summary is under its Memory tab.`);
  }
}

/**
 * What Compact's hover says (D371): why it is off, or how far the conversation
 * is compacted already and what a press would summarise.
 */
function manageCompactTitle(item) {
  if (item.compacting === true) return 'Stop compacting';
  if (item.running === true) return 'A turn is running in it';
  if (!(item.messageCount > 0)) return 'Nothing to compact yet';
  const times = item.compactions ?? 0;
  const done = times > 0 ? `Compacted ${times === 1 ? 'once' : `${times} times`}, last ${firedLabel(item.compactedAt)}.` : 'Not compacted yet.';
  if (item.compactable === false) return `${done} Nothing new since.`;
  const since = times > 0 && Number.isFinite(item.toCompact) ? ` ${manageCount(item.toCompact, 'message')} since.` : '';
  const what = times > 0 ? 'them' : 'it';
  return `${done}${since} Compact replaces ${what} with a summary, keeping the facts. It stays where it is; the summary goes under its Memory tab`;
}

/** One conversation: the running dot, its title, Compact; its model; its three chips and Delete (×). */
function manageChatRow(item) {
  const row = document.createElement('div');
  row.className = 'manage-chat';
  row.dataset.session = item.id;
  // Amber while a summary is written for it (D352), on whichever device.
  const compacting = item.compacting === true;
  // Working as an agent for another conversation (D445): until the summary
  // after its task is written, that one's alone. Amber still wins while it compacts.
  const forWhom = item.workingFor ? (item.workingFor.title || 'another conversation') : null;
  row.classList.toggle('is-running', item.running === true && !compacting);
  row.classList.toggle('is-compacting', compacting);
  row.classList.toggle('is-agent', Boolean(forWhom) && !compacting);

  const dot = document.createElement('span');
  dot.className = 'manage-dot';
  dot.title = compacting
    ? `Compacting: a summary is being written${forWhom ? ` after its task for “${forWhom}”` : ''}`
    : (forWhom ? `Working as an agent for “${forWhom}”` : (item.running ? 'A turn is running' : 'Idle'));
  dot.setAttribute('aria-label', dot.title);

  const title = document.createElement('button');
  title.type = 'button';
  title.className = 'linky manage-title';
  title.textContent = item.title || 'Untitled conversation';
  title.title = 'Open this conversation';
  title.addEventListener('click', () => openFromManage(item.id, 'conversation'));

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'linky manage-delete';
  // × at the end of the chips line (D371); the confirmation is unchanged.
  del.textContent = '×';
  del.setAttribute('aria-label', 'Delete this conversation');
  // As in Chat: not while a turn writes into it, and never the last one.
  del.disabled = item.running === true || (manageData.sessions?.length ?? 0) <= 1;
  del.title = item.running ? 'A turn is running in it' : (del.disabled ? 'The last conversation stays' : 'Delete this conversation');
  del.addEventListener('click', () => askDeleteSession(item));

  const compact = document.createElement('button');
  compact.type = 'button';
  compact.className = 'linky manage-compact';
  // While a summary is written, on any device, this is its Stop (D353).
  compact.textContent = compacting ? 'Stop' : 'Compact';
  // As in Chat: not while a turn is writing into it, not with nothing said,
  // and not when everything in it is in the summary already (D371).
  compact.disabled = !compacting && (item.running === true || !(item.messageCount > 0) || item.compactable === false);
  compact.title = manageCompactTitle(item);
  compact.addEventListener('click', () => compactFromManage(item));

  const model = manageModelPick(item);

  const when = document.createElement('span');
  when.className = 'manage-when';
  when.textContent = forWhom
    ? `${compacting ? 'compacting' : 'working'} for ${forWhom}`
    : (compacting ? (item.idleCompacting ? 'compacting (idle)' : 'compacting now') : (item.running ? 'running now' : `last ${firedLabel(lastChatAt(item))}`));
  // Its idle countdown as an agent (D476), only when nothing else is going on.
  if (!forWhom && !compacting && !item.running && Number.isFinite(item.compactInMs)) when.append(idleCountdownSpan(compactDueOf(item)));

  // First, as Conversation is the first of Chat's tabs.
  const talk = manageChip(manageCount(item.messageCount ?? 0, 'message'), 'Open its Conversation tab', () => openFromManage(item.id, 'conversation'));
  talk.classList.add('manage-chip-chat');
  const agents = manageChip(manageCount(item.agents ?? 0, 'agent'), 'Open its Agents tab', () => openFromManage(item.id, 'agents'));
  agents.classList.add('manage-chip-agents');
  const tasks = manageChip(
    `${manageCount(item.tasks ?? 0, 'task')}${item.tasks ? ` · ${item.tasksOn ?? 0} on` : ''}`,
    'Open its Scheduler tab',
    () => openFromManage(item.id, 'scheduler'),
  );
  tasks.classList.add('manage-chip-tasks');

  const head = document.createElement('div');
  head.className = 'manage-chat-head';
  head.append(dot, title, compact);
  const meta = document.createElement('div');
  meta.className = 'manage-chat-meta';
  meta.append(model, when);
  const chips = document.createElement('div');
  chips.className = 'manage-chips';
  chips.append(talk, agents, tasks, del);
  row.append(head, meta);
  const spent = manageSpentLine(item.spent);
  if (spent) row.append(spent);
  row.append(chips);
  return row;
}

/**
 * Tokens a conversation has spent, over every reply (D460): one line, with
 * in and out on hover. Nothing when nothing was counted, rather than a zero.
 */
function manageSpentLine(spent) {
  if (!spent || !(spent.total > 0)) return null;
  const line = document.createElement('div');
  line.className = 'manage-spent';
  line.textContent = `${spent.total.toLocaleString()} tokens spent`;
  const parts = [];
  if (spent.in || spent.out) parts.push(`In ${(spent.in ?? 0).toLocaleString()} · Out ${(spent.out ?? 0).toLocaleString()}`);
  if (spent.replies) parts.push(`${spent.replies.toLocaleString()} repl${spent.replies === 1 ? 'y' : 'ies'}`);
  line.title = parts.join(' · ');
  return line;
}

/**
 * One task, from whichever conversation: On, its conversation, `#tN` and what
 * it does, a chip to the conversation, when, and Run now. A dot first: green
 * while it runs, grey otherwise.
 */
function manageTaskRow(task, number = null) {
  const row = document.createElement('div');
  row.className = 'manage-task';
  row.dataset.task = task.id;
  row.classList.toggle('is-disabled', task.enabled === false);
  row.classList.toggle('is-running', task.state === 'running');
  const command = task.kind === 'command';

  const on = document.createElement('input');
  on.type = 'checkbox';
  on.className = 'task-enabled';
  on.checked = task.enabled !== false;
  on.title = 'On: it fires on its time. Off: it does not';
  on.setAttribute('aria-label', 'Fires on its time');
  on.addEventListener('change', () => setManageTaskOn(row, task, on.checked));

  const chat = document.createElement('button');
  chat.type = 'button';
  chat.className = 'linky manage-task-chat';
  chat.textContent = task.sessionTitle || 'Untitled conversation';
  chat.title = 'Open its Scheduler tab';
  chat.addEventListener('click', () => openFromManage(task.sessionId, 'scheduler'));

  const kind = document.createElement('span');
  kind.className = 'manage-task-kind';
  // A prompt's or ping's own model, when it has one (D363), with its rung and an hour's cache (D375).
  const tuned = `${task.effort ? ` · ${task.effort}` : ''}${task.cacheTtl === '1h' ? ' · 1h cache' : ''}`;
  const sendWith = !command && task.provider ? ` · ${modelTitle(task.provider, task.model)}${tuned}` : '';
  const kindName = command ? 'Command' : (task.kind === 'ping' ? 'Ping' : 'Prompt');
  kind.textContent = `${kindName} · ${task.when === 'every' ? `every ${task.cron}` : 'once'}${sendWith}`;
  kind.title = kind.textContent;

  const what = document.createElement('div');
  what.className = 'manage-task-what';
  // `#tN` on the left, as the Scheduler tab shows it on the row.
  const label = document.createElement('span');
  label.className = 'manage-task-number';
  label.textContent = Number.isInteger(number) ? `#t${number}` : '';
  const text = document.createElement('span');
  text.className = 'manage-task-text';
  text.textContent = task.description || task.text;
  text.title = task.text;
  what.append(label, text);

  const next = document.createElement('span');
  next.className = 'manage-task-next';
  next.textContent = task.enabled === false ? 'off' : (Number.isFinite(task.next) ? `next ${firedLabel(task.next)}` : 'nothing ahead');

  const last = document.createElement('span');
  last.className = 'task-chip';
  last.textContent = firedLabel(task.lastFiredAt);
  last.classList.toggle('is-error', Boolean(task.lastError));
  last.title = task.lastError ? `Last fire failed: ${task.lastError}` : 'When it last fired';

  const now = document.createElement('button');
  now.type = 'button';
  now.className = 'linky manage-run';
  now.textContent = task.approval
    ? 'Waiting'
    : task.state === 'running' ? (command ? 'Running' : 'Sending') : (task.state === 'queued' ? 'Queued' : (command ? 'Run now' : 'Send now'));
  now.disabled = Boolean(task.state) || Boolean(task.approval);
  now.title = task.approval
    ? 'Open it to allow or deny'
    : (command ? 'Run it now, in a window; its time still fires' : 'Send its prompt now; the time still fires');
  now.addEventListener('click', () => runManageTask(row, task));

  // The same chip as Chat List's: the conversation's messages, opening it on
  // its Conversation tab, as the name opens it on Scheduler.
  const owner = (manageData.sessions ?? []).find((s) => s.id === task.sessionId);
  const talk = manageChip(
    owner ? manageCount(owner.messageCount ?? 0, 'message') : 'Conversation',
    'Open its Conversation tab',
    () => openFromManage(task.sessionId, 'conversation'),
  );
  talk.classList.add('manage-chip-chat');

  const head = document.createElement('div');
  head.className = 'manage-task-head';
  const mark = document.createElement('span');
  mark.className = 'manage-dot';
  mark.title = task.state === 'running' ? (command ? 'Running now' : 'Sending now') : 'Not running';
  mark.setAttribute('aria-label', mark.title);
  // The dot, On and the name stay together on the first line, the name cut
  // with "…" before it would leave the other two; the kind wraps under them.
  const who = document.createElement('span');
  who.className = 'manage-task-who';
  who.append(mark, on, chat);
  head.append(who, kind);
  const foot = document.createElement('div');
  foot.className = 'manage-task-foot';
  foot.append(talk, next, last, now);
  row.append(head, what, foot);
  return row;
}

function renderManage() {
  const sessions = manageData.sessions ?? [];
  const tasks = manageData.tasks ?? [];
  const chats = el('manageChatList');
  const found = manageChatOrder(sessions)
    .filter((s) => !manageHiddenModels.has(manageModelKey(s)) && manageMatches(manageSearch.chats, manageChatFields(s)));
  const filtered = Boolean(manageSearch.chats.trim()) || sessions.some((s) => manageHiddenModels.has(manageModelKey(s)));
  renderManageModels(sessions);
  if (chats && heldModelCell()) manageRedrawWaiting = true;
  else if (chats) {
    manageRedrawWaiting = false;
    if (chats.classList.contains('has-error')) showError(chats, '');
    chats.replaceChildren(...found.map(manageChatRow));
    if (!sessions.length) chats.textContent = 'No conversations yet.';
    else if (!found.length) {
      chats.textContent = manageSearch.chats.trim()
        ? `No conversation matches “${manageSearch.chats.trim()}”${filtered && manageHiddenModels.size ? ' on the models ticked' : ''}.`
        : 'No conversation on the models ticked.';
    }
    tickIdleCountdowns();
  }
  const running = sessions.filter((s) => s.running === true).length;
  if (el('manageChatCount')) el('manageChatCount').textContent = `${manageShown(found.length, sessions.length, filtered ? 'filtered' : '')}${running ? ` · ${running} running` : ''}`;

  const queue = manageTaskView === 'queue';
  const numbers = manageTaskNumbers(tasks);
  const listed = queue ? manageQueue(tasks) : manageByChat(tasks, numbers);
  const shown = listed.filter((t) => manageMatches(manageSearch.tasks, manageTaskFields(t, numbers.get(t.id))));
  const list = el('manageTaskList');
  if (list) {
    if (list.classList.contains('has-error')) showError(list, '');
    list.replaceChildren(...(queue
      ? shown.map((t) => manageTaskRow(t, numbers.get(t.id)))
      : manageGrouped(shown).flatMap((group) => [manageGroupHead(group), ...group.map((t) => manageTaskRow(t, numbers.get(t.id)))])));
    if (!listed.length) list.textContent = queue ? 'Nothing is due: no task is on with a time ahead.' : 'No scheduled tasks.';
    else if (!shown.length) list.textContent = `No task matches “${manageSearch.tasks.trim()}”.`;
  }
  if (el('manageTaskCount')) el('manageTaskCount').textContent = queue ? `${shown.length} of ${tasks.length}` : manageShown(shown.length, tasks.length, manageSearch.tasks);
  if (el('manageTaskCaption')) {
    el('manageTaskCaption').textContent = queue
      ? 'Tasks that are on, soonest first, across every conversation.'
      : 'Every task, by conversation and then #tN. Green is on, pink is off.';
  }
  renderManageFiles();
}

/** Read it again. A call while a read is in flight is folded into one more read after it. */
async function loadManage() {
  if (manageLoading) {
    manageAgain = true;
    return manageLoading;
  }
  manageLoading = (async () => {
    do {
      manageAgain = false;
      const res = await send(MSG.MANAGE);
      if (!res.ok) {
        showError(el('manageChatList'), `Could not load the conversations: ${explainReply(res)}`);
        showError(el('manageTaskList'), `Could not load the scheduled tasks: ${explainReply(res)}`);
        continue;
      }
      manageData = { sessions: res.data?.sessions ?? [], tasks: res.data?.tasks ?? [] };
      // Which conversations a file is in changes as they are written, so the
      // Files list is read on the same occasions — but only while it shows.
      if (manageSection === 'files') await loadManageFileView();
      // Memory is read on the same occasions, while it shows (D399).
      if (manageSection === 'memory') await loadManageMemory();
      renderManage();
    } while (manageAgain);
  })();
  try {
    await manageLoading;
  } finally {
    manageLoading = null;
  }
}

/** Something moved: read again shortly, once for a burst, and only while Manage is showing. */
function refreshManageSoon() {
  if (activeView !== 'manage') return;
  clearTimeout(manageTimer);
  manageTimer = setTimeout(() => loadManage(), 150);
}

/** Each Manage list's search box (D412). */
const MANAGE_SEARCH_BOXES = { chats: 'manageChatSearch', tasks: 'manageTaskSearch', files: 'manageFileSearch', memory: 'manageMemorySearch', images: 'manageImageSearch' };

/**
 * A tab left keeps no search (D412): its box is emptied and its list drawn
 * whole, so coming back shows everything. Only the five tabs; a view inside
 * one (Uploads/Downloads, Long/Short, Queue/By chat, By chat/All) keeps what is typed.
 */
function clearManageSearch(list) {
  const box = el(MANAGE_SEARCH_BOXES[list]);
  const typed = Boolean(manageSearch[list]) || Boolean(box?.value);
  if (box) box.value = '';
  // Chat List's Models ticks go with its search (D504).
  const ticked = list === 'chats' && manageHiddenModels.size > 0;
  if (list === 'chats') {
    manageHiddenModels = new Set();
    el('manageChatModels')?.removeAttribute?.('open');
  }
  if (!typed && !ticked) return;
  manageSearch = { ...manageSearch, [list]: '' };
  if (list === 'memory') renderManageMemory();
  else if (list === 'files') renderManageFiles();
  else if (list === 'images') renderManageImages();
  else renderManage();
}

function setManageSection(name) {
  const left = manageSection;
  manageSection = name;
  if (left !== name) clearManageSearch(left);
  for (const [id, tab, panel] of [
    ['chats', 'manageTabChats', 'manageChatsPanel'],
    ['tasks', 'manageTabTasks', 'manageTasksPanel'],
    ['files', 'manageTabFiles', 'manageFilesPanel'],
    ['memory', 'manageTabMemory', 'manageMemoryPanel'],
    ['images', 'manageTabImages', 'manageImagesPanel'],
    ['debug', 'manageTabDebug', 'manageDebugPanel'],
  ]) {
    const selected = id === name;
    if (!el(panel)) continue;
    el(panel).hidden = !selected;
    el(tab).classList.toggle('active', selected);
    el(tab).setAttribute('aria-selected', String(selected));
  }
  if (name === 'files') loadManageFileView();
  if (name === 'memory') loadManageMemory();
  if (name === 'images') loadManageImages();
  else if (left === 'images') leaveManageImages();
  if (name === 'debug') loadManageDebug();
}

function setManageTaskView(view) {
  manageTaskView = view;
  for (const [id, btn] of [['queue', 'manageViewQueue'], ['bychat', 'manageViewByChat']]) {
    el(btn).classList.toggle('active', id === view);
    el(btn).setAttribute('aria-selected', String(id === view));
  }
  renderManage();
}

/** Open a conversation in Chat, on one of its tabs. */
async function openFromManage(id, section) {
  await setView('chat');
  if (session?.id !== id) await openSession(id);
  if (session?.id === id) setChatSection(section);
}

async function setManageTaskOn(row, task, on) {
  row.classList.toggle('is-disabled', !on);
  const res = await send(MSG.SCHEDULER_PATCH, { id: task.id, enabled: on });
  await loadManage();
  showError(el('manageTaskNote'), res.ok ? '' : `Could not turn it ${on ? 'on' : 'off'}: ${explainReply(res)}`, { toggleHidden: true });
}

async function runManageTask(row, task) {
  row.querySelector('.manage-run').disabled = true;
  const res = await send(MSG.SCHEDULER_SEND_NOW, { id: task.id });
  await loadManage();
  showError(el('manageTaskNote'), res.ok ? '' : `Could not run it: ${explainReply(res)}`, { toggleHidden: true });
}

/* ---------- Manage: Files ---------- */

/** What an upload is found by: the name it came with, its stored name, its type and its conversations. */
function manageFileFields(file) {
  return [file.name, file.stored, file.ext, ...(file.usedIn ?? []).map((u) => u.title || 'Untitled conversation')];
}

/** The types a preview opens as, held to what the agent sends: a picture, text, or a PDF. */
function uploadPreviewType(type) {
  if (RASTER_TYPES.has(type)) return type;
  if (type.startsWith('text/plain')) return 'text/plain;charset=utf-8';
  if (type === 'application/pdf') return type;
  return null;
}

async function previewManageFile(file, kind = MSG.UPLOAD_PREVIEW) {
  const res = await send(kind, { stored: file.stored });
  if (!res.ok) return notice(`Could not preview ${file.name}: ${explainReply(res)}`);
  const type = uploadPreviewType(String(res.data?.mediaType ?? ''));
  if (!type) return notice(`${file.name} is not a picture, text or a PDF, so it is not previewed.`);
  try {
    return openBlob(await previewBlob(res.data, type));
  } catch (err) {
    return notice(`Could not preview ${file.name}: ${err.message}`);
  }
}

/**
 * A download, by a link the agent makes for this one file and this one use.
 * In a new tab, so a link that has expired shows its reason there rather than
 * replacing the panel; a file that downloads closes that tab itself.
 */
async function downloadManageFile(file) {
  const res = await send(MSG.UPLOAD_LINK, { stored: file.stored });
  if (!res.ok) return notice(`Could not download ${file.name}: ${explainReply(res)}`);
  const a = document.createElement('a');
  a.href = res.data.url;
  a.target = '_blank';
  a.rel = 'noopener';
  a.download = file.name;
  a.click();
  return undefined;
}

async function loadManageFiles() {
  const res = await send(MSG.UPLOADS);
  if (!res.ok) {
    showError(el('manageFileList'), `Could not load the uploads: ${explainReply(res)}`);
    return;
  }
  manageFiles = { files: res.data?.files ?? [], totalBytes: res.data?.totalBytes ?? 0 };
  renderManageFiles();
}

/** One upload: its name and Delete, its size and time, the conversations it is in, and what can be done with it. */
function manageFileRow(file) {
  const row = document.createElement('div');
  row.className = 'manage-file';
  row.dataset.stored = file.stored;
  row.classList.toggle('is-missing', file.missing === true);

  const name = document.createElement('span');
  name.className = 'manage-file-name';
  name.textContent = file.name;
  name.title = file.stored;

  // Twice to delete, as Remove is on Models: the first press says what goes.
  // It hides, as a conversation's Delete does: the file stays in
  // .aida/uploads, so a conversation that names it can still read it.
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'linky manage-delete';
  del.textContent = 'Delete';
  del.title = 'Take it off this list. The file stays in .aida/uploads, marked hidden';
  let armed = false;
  const disarm = () => {
    armed = false;
    del.textContent = 'Delete';
    del.classList.remove('is-armed');
  };
  del.addEventListener('blur', disarm);
  del.addEventListener('click', async () => {
    if (!armed) {
      armed = true;
      const used = file.usedIn?.length ?? 0;
      del.textContent = used ? `Delete — attached in ${manageCount(used, 'conversation')}` : 'Confirm delete';
      del.classList.add('is-armed');
      return;
    }
    disarm();
    del.disabled = true;
    const res = await send(MSG.UPLOAD_DELETE, { stored: file.stored });
    showError(el('manageFileNote'), res.ok ? '' : `Could not delete ${file.name}: ${explainReply(res)}`, { toggleHidden: true });
    await loadManageFiles();
  });

  const head = document.createElement('div');
  head.className = 'manage-file-head';
  head.append(name, del);

  const meta = document.createElement('div');
  meta.className = 'manage-file-meta';
  meta.textContent = file.missing
    ? 'No longer on the disk — Delete takes it off the list'
    : [formatBytes(file.bytes), firedLabel(file.at), file.ext ? `.${file.ext}` : null].filter(Boolean).join(' · ');

  const chips = document.createElement('div');
  chips.className = 'manage-chips';
  if (file.usedIn?.length) {
    chips.append(...file.usedIn.map((u) => manageChip(u.title || 'Untitled conversation', 'Open this conversation', () => openFromManage(u.id, 'conversation'))));
  } else {
    const none = document.createElement('span');
    none.className = 'manage-file-unused';
    none.textContent = 'In no conversation';
    chips.append(none);
  }

  const act = (label, title, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'linky manage-file-act';
    b.textContent = label;
    b.title = title;
    b.disabled = file.missing === true;
    b.addEventListener('click', () => onClick(b));
    return b;
  };
  const foot = document.createElement('div');
  foot.className = 'manage-file-foot';
  foot.append(
    act('Preview', 'Open it in a new tab: a picture, text or a PDF, at any size', () => previewManageFile(file)),
    act('Download', 'Save a copy under the name it was uploaded as', () => downloadManageFile(file)),
    act('Copy path', 'Copy its full path on this machine', async (b) => {
      flash(b, (await copyText(file.path)) ? 'Copied' : 'Copy blocked');
    }),
  );
  row.append(head, meta, chips, foot);
  return row;
}

/** The Files list showing: uploads or downloads, read again. */
function loadManageFileView() {
  return manageFileView === 'downloads' ? loadManageDownloads() : loadManageFiles();
}

const FILE_VIEW_WORDS = {
  uploads: {
    title: 'Uploads',
    caption: 'Files in .aida/uploads, newest first, with the conversations each is attached in. Delete takes one off this list; the file stays on the disk.',
  },
  downloads: {
    title: 'Downloads',
    caption: 'What chats made for you — packs from pack_files and pictures from generate_image — in .aida/downloads, newest first. Delete removes the file.',
  },
};

/** Uploads or Downloads (D390): the switch, the words over the list, and the list. */
function setManageFileView(view) {
  manageFileView = view === 'downloads' ? 'downloads' : 'uploads';
  for (const [id, btn] of [['uploads', 'manageFilesUploads'], ['downloads', 'manageFilesDownloads']]) {
    el(btn)?.classList.toggle('active', id === manageFileView);
    el(btn)?.setAttribute('aria-selected', String(id === manageFileView));
  }
  const words = FILE_VIEW_WORDS[manageFileView];
  if (el('manageFileTitle')) el('manageFileTitle').textContent = words.title;
  if (el('manageFileCaption')) el('manageFileCaption').textContent = words.caption;
  renderManageFiles();
  return loadManageFileView();
}

async function loadManageDownloads() {
  const res = await send(MSG.DOWNLOADS);
  if (!res.ok) {
    showError(el('manageFileList'), `Could not load the downloads: ${explainReply(res)}`);
    return;
  }
  manageDownloads = { files: res.data?.files ?? [], totalBytes: res.data?.totalBytes ?? 0 };
  renderManageFiles();
}

/** What a pack is found by: its name, stored name, type, conversation and what went into it. */
function manageDownloadFields(file) {
  return [file.name, file.stored, file.ext, file.conversation?.title || (file.conversation ? 'Untitled conversation' : ''), ...(file.sources ?? [])];
}

/** A pack, saved by a link the agent makes for this one use (D390). */
async function downloadPack(file) {
  const res = await send(MSG.DOWNLOAD_LINK, { stored: file.stored });
  if (!res.ok) return notice(`Could not download ${file.name}: ${explainReply(res)}`);
  const a = document.createElement('a');
  a.href = res.data.url;
  a.target = '_blank';
  a.rel = 'noopener';
  a.download = file.name;
  a.click();
  return undefined;
}

/** "zip · 12 files · 3 left out", "picture" (D396), or "file". */
function packWords(pack) {
  if (pack.kind === 'image') return 'picture';
  if (pack.kind !== 'zip') return 'file';
  const files = Number.isFinite(pack.files) ? manageCount(pack.files, 'file') : null;
  return ['zip', files, pack.skipped ? `${pack.skipped} left out` : null].filter(Boolean).join(' · ');
}

/** One pack: its name and Delete, its size, time and contents, the conversation that asked, Download and Copy path. */
function manageDownloadRow(file) {
  const row = document.createElement('div');
  row.className = 'manage-file is-download';
  row.dataset.stored = file.stored;
  row.classList.toggle('is-missing', file.missing === true);

  const name = document.createElement('span');
  name.className = 'manage-file-name';
  name.textContent = file.name;
  name.title = file.sources?.length ? `Made from:\n${file.sources.join('\n')}` : file.stored;

  // Twice, as an upload's: the first press says the file goes.
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'linky manage-delete';
  del.textContent = 'Delete';
  del.title = 'Remove the file from .aida/downloads';
  let armed = false;
  const disarm = () => {
    armed = false;
    del.textContent = 'Delete';
    del.classList.remove('is-armed');
  };
  del.addEventListener('blur', disarm);
  del.addEventListener('click', async () => {
    if (!armed) {
      armed = true;
      del.textContent = 'Confirm delete — removes the file';
      del.classList.add('is-armed');
      return;
    }
    disarm();
    del.disabled = true;
    const res = await send(MSG.DOWNLOAD_DELETE, { stored: file.stored });
    showError(el('manageFileNote'), res.ok ? '' : `Could not delete ${file.name}: ${explainReply(res)}`, { toggleHidden: true });
    await loadManageDownloads();
  });

  const head = document.createElement('div');
  head.className = 'manage-file-head';
  head.append(name, del);

  const meta = document.createElement('div');
  meta.className = 'manage-file-meta';
  meta.textContent = file.missing
    ? 'No longer on the disk — Delete takes it off the list'
    : [formatBytes(file.bytes), firedLabel(file.at), packWords(file)].filter(Boolean).join(' · ');

  const chips = document.createElement('div');
  chips.className = 'manage-chips';
  if (file.conversation) {
    chips.append(manageChip(file.conversation.title || 'Untitled conversation', 'Open this conversation', () => openFromManage(file.conversation.id, 'conversation')));
  } else {
    const none = document.createElement('span');
    none.className = 'manage-file-unused';
    none.textContent = 'Its conversation is gone';
    chips.append(none);
  }

  const act = (label, title, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'linky manage-file-act';
    b.textContent = label;
    b.title = title;
    b.disabled = file.missing === true;
    b.addEventListener('click', () => onClick(b));
    return b;
  };
  const foot = document.createElement('div');
  foot.className = 'manage-file-foot';
  foot.append(
    // A picture `generate_image` made (D396) opens as an upload's does.
    ...(file.kind === 'image' ? [act('Preview', 'Open the picture', () => previewManageFile(file, MSG.DOWNLOAD_PREVIEW))] : []),
    act('Download', 'Save it under its name', () => downloadPack(file)),
    act('Copy path', 'Copy its full path on this machine', async (b) => {
      flash(b, (await copyText(file.path)) ? 'Copied' : 'Copy blocked');
    }),
  );
  row.append(head, meta, chips, foot);
  return row;
}

function renderManageFiles() {
  if (manageFileView === 'downloads') return renderManageDownloads();
  const files = manageFiles.files ?? [];
  const found = files.filter((f) => manageMatches(manageSearch.files, manageFileFields(f)));
  const list = el('manageFileList');
  if (list) {
    if (list.classList.contains('has-error')) showError(list, '');
    list.replaceChildren(...found.map(manageFileRow));
    if (!files.length) list.textContent = 'No uploads: nothing has been sent from the web panel or pasted into a chat.';
    else if (!found.length) list.textContent = `No upload matches “${manageSearch.files.trim()}”.`;
  }
  if (el('manageFileCount')) {
    el('manageFileCount').textContent = `${manageShown(found.length, files.length, manageSearch.files)}${files.length ? ` · ${formatBytes(manageFiles.totalBytes ?? 0)}` : ''}`;
  }
  return undefined;
}

function renderManageDownloads() {
  const files = manageDownloads.files ?? [];
  const found = files.filter((f) => manageMatches(manageSearch.files, manageDownloadFields(f)));
  const list = el('manageFileList');
  if (list) {
    if (list.classList.contains('has-error')) showError(list, '');
    list.replaceChildren(...found.map(manageDownloadRow));
    if (!files.length) list.textContent = 'No downloads yet: ask a chat to pack files for you.';
    else if (!found.length) list.textContent = `No download matches “${manageSearch.files.trim()}”.`;
  }
  if (el('manageFileCount')) {
    el('manageFileCount').textContent = `${manageShown(found.length, files.length, manageSearch.files)}${files.length ? ` · ${formatBytes(manageDownloads.totalBytes ?? 0)}` : ''}`;
  }
  return undefined;
}

/** From a chat's card to its pack in Manage → Files → Downloads, found by name (D390). */
async function showPackInFiles(pack) {
  await setView('manage');
  setManageSection('files');
  const box = el('manageFileSearch');
  if (box) box.value = pack.name ?? '';
  manageSearch = { ...manageSearch, files: pack.name ?? '' };
  await setManageFileView('downloads');
}

el('manageTabChats')?.addEventListener('click', () => setManageSection('chats'));
el('manageTabTasks')?.addEventListener('click', () => setManageSection('tasks'));
el('manageTabFiles')?.addEventListener('click', () => setManageSection('files'));
el('manageTabMemory')?.addEventListener('click', () => setManageSection('memory'));
el('manageFilesUploads')?.addEventListener('click', () => setManageFileView('uploads'));
el('manageFilesDownloads')?.addEventListener('click', () => setManageFileView('downloads'));
el('manageViewQueue')?.addEventListener('click', () => setManageTaskView('queue'));
el('manageViewByChat')?.addEventListener('click', () => setManageTaskView('bychat'));

/* ---------- Manage → Image (D420) ---------- */

/**
 * What `/images` last said: the pictures an image model made, newest first,
 * and since D428 the pictures sent to a model, each with its `origin`.
 */
let manageImages = [];
/** `bychat` or `all`. */
let manageImageView = 'bychat';
/** Which origin is listed (D428): `all`, `uploaded`, `generated` or `folder`. */
let manageImageOrigin = 'all';
/**
 * This visit's thumbnails, by stored name: a promise of an object URL, or of
 * null when the picture could not be read. Nothing is kept past the visit —
 * opening the tab or Refresh reads every picture afresh.
 */
let manageImageThumbs = new Map();
let manageImageObserver = null;

/** How large a thumbnail is drawn, on its longer side, in CSS pixels. */
const IMAGE_THUMB_EDGE = 256;

/** Where a picture came from, as its tag says it (D428). One listed before then was made. */
const IMAGE_ORIGINS = { uploaded: 'Uploaded', generated: 'Generated', folder: 'Working folder', layer: 'Layer' };

function manageImageOriginOf(image) {
  return Object.hasOwn(IMAGE_ORIGINS, image.origin ?? '') ? image.origin : 'generated';
}

/**
 * What a tile is known by this visit: a made picture's stored name, or the
 * path of one sent to a model (D428), which has none.
 */
function manageImageKey(image) {
  return image.stored ?? image.path;
}

/** What a picture is found by: its conversation, the model that made it, its names and its tag. */
function manageImageFields(image) {
  return [image.conversation?.title || 'Untitled conversation', image.model, image.name, image.stored, IMAGE_ORIGINS[manageImageOriginOf(image)]];
}

/**
 * By chat: one group a conversation, the one with the newest picture first,
 * and each group's pictures newest first. A picture whose conversation is gone
 * is grouped with the others like it.
 */
function manageImageGroups(images) {
  const groups = new Map();
  for (const image of [...images].sort((a, b) => (b.at ?? 0) - (a.at ?? 0))) {
    const key = image.conversation?.id ?? '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(image);
  }
  return [...groups.values()];
}

/**
 * The strip under a tile: its tag and the model that made it (a picture sent
 * to a model, not made by one, its name), then `1536×1024 · 3:2 · 1.8 MB`.
 */
function manageImageFacts(image) {
  const origin = manageImageOriginOf(image);
  return {
    tag: IMAGE_ORIGINS[origin],
    model: image.model || (origin === 'generated' ? 'Image model' : image.name),
    size: [pictureShape(image.width, image.height), formatBytes(image.bytes)].filter(Boolean).join(' · '),
  };
}

async function loadManageImages() {
  const res = await send(MSG.IMAGES);
  if (!res.ok) {
    showError(el('manageImageList'), `Could not read the pictures: ${explainReply(res)}`);
    return;
  }
  manageImages = Array.isArray(res.data?.images) ? res.data.images : [];
  forgetManageImageThumbs();
  renderManageImages();
}

/** Off the tab: stop watching tiles, and let this visit's thumbnails go. */
function leaveManageImages() {
  manageImageObserver?.disconnect();
  manageImageObserver = null;
  forgetManageImageThumbs();
  closeImagePreview();
}

function forgetManageImageThumbs() {
  for (const url of manageImageThumbs.values()) url.then((u) => { if (u) URL.revokeObjectURL(u); });
  manageImageThumbs = new Map();
}

function setManageImageView(view) {
  manageImageView = view;
  for (const [id, btn] of [['bychat', 'manageImageByChat'], ['all', 'manageImageAll']]) {
    el(btn)?.classList.toggle('active', id === view);
    el(btn)?.setAttribute('aria-selected', String(id === view));
  }
  renderManageImages();
}

/** The origin filter (D428): which tiles are listed, the button that says so lit. */
function setManageImageOrigin(origin) {
  manageImageOrigin = origin;
  for (const [id, btn] of [['all', 'manageImageOriginAll'], ['uploaded', 'manageImageOriginUploaded'], ['generated', 'manageImageOriginGenerated'], ['folder', 'manageImageOriginFolder'], ['layer', 'manageImageOriginLayer']]) {
    el(btn)?.classList.toggle('active', id === origin);
    el(btn)?.setAttribute('aria-selected', String(id === origin));
  }
  renderManageImages();
}

function renderManageImages() {
  const list = el('manageImageList');
  if (!list) return;
  const shown = manageImageOrigin === 'all' ? manageImages : manageImages.filter((image) => manageImageOriginOf(image) === manageImageOrigin);
  const found = shown.filter((image) => manageMatches(manageSearch.images, manageImageFields(image)));
  if (list.classList.contains('has-error')) showError(list, '');
  list.replaceChildren();
  if (!manageImages.length) list.textContent = 'No pictures yet. Pictures an image model makes, and pictures sent to a model, appear here.';
  else if (!shown.length) list.textContent = `No ${IMAGE_ORIGINS[manageImageOrigin].toLowerCase()} pictures.`;
  else if (!found.length) list.textContent = `No picture matches “${manageSearch.images.trim()}”.`;
  else if (manageImageView === 'all') list.append(manageImageGrid(found, { showChat: true }));
  else for (const group of manageImageGroups(found)) list.append(manageImageGroupHead(group), manageImageGrid(group, { showChat: false }));
  if (el('manageImageCount')) {
    el('manageImageCount').textContent = manageImageOrigin === 'all' ? manageShown(found.length, manageImages.length, manageSearch.images) : `${found.length} of ${manageImages.length}`;
  }
  watchManageImageTiles(list);
}

/** By chat's heading: the conversation, which opens it, and how many pictures. */
function manageImageGroupHead(group) {
  const chat = group[0].conversation;
  const head = document.createElement('div');
  head.className = 'manage-group';
  const title = document.createElement(chat ? 'button' : 'span');
  title.className = chat ? 'linky manage-group-title' : 'manage-group-title';
  title.textContent = chat ? (chat.title || 'Untitled conversation') : 'A conversation no longer here';
  if (chat) {
    title.type = 'button';
    title.title = 'Open this conversation';
    title.addEventListener('click', () => openFromManage(chat.id, 'conversation'));
  }
  const count = document.createElement('span');
  count.className = 'manage-group-count';
  count.textContent = manageCount(group.length, 'picture');
  head.append(title, count);
  return head;
}

function manageImageGrid(images, opts) {
  const grid = document.createElement('div');
  grid.className = 'image-grid';
  grid.append(...images.map((image) => manageImageTile(image, opts)));
  return grid;
}

/**
 * One picture as a square: the picture whole on a checkerboard, with the
 * conversation's name top left in All, and top right ↗ to it, ⧉ to open the
 * picture in a new tab (D427) and ↓ to download it (D432); under it, what made
 * it and its size. The picture comes later, when the tile is in view.
 */
function manageImageTile(image, { showChat }) {
  const tile = document.createElement('figure');
  tile.className = 'image-tile';
  tile.dataset.key = manageImageKey(image);

  const pic = document.createElement('div');
  pic.className = 'image-tile-pic image-checker';
  const frame = document.createElement('button');
  frame.type = 'button';
  frame.className = 'image-tile-frame';
  frame.title = 'See it whole';
  frame.setAttribute('aria-label', `See ${image.name} whole`);
  const wait = document.createElement('span');
  wait.className = 'image-tile-wait';
  wait.textContent = 'loading…';
  frame.append(wait);
  frame.addEventListener('click', () => openImagePreview(image));
  pic.append(frame);

  const chat = image.conversation;
  if (showChat) {
    const name = document.createElement('span');
    name.className = 'image-tile-chat';
    name.textContent = chat ? (chat.title || 'Untitled conversation') : 'No conversation';
    name.title = name.textContent;
    pic.append(name);
  }
  const acts = document.createElement('span');
  acts.className = 'image-tile-acts';
  if (chat) {
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'image-tile-open';
    // Bare in both views since D432: with ↓ beside, words left the chat's name no room.
    open.textContent = '↗';
    open.title = 'Open chat';
    open.setAttribute('aria-label', `Open ${chat.title || 'the conversation'}`);
    open.addEventListener('click', () => openFromManage(chat.id, 'conversation'));
    acts.append(open);
  }
  const tab = document.createElement('button');
  tab.type = 'button';
  tab.className = 'image-tile-tab';
  tab.textContent = '⧉';
  tab.title = 'Open in new tab';
  tab.setAttribute('aria-label', `Open ${image.name} in a new tab`);
  tab.addEventListener('click', () => openManageImageTab(image));
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'image-tile-save';
  save.textContent = '↓';
  save.title = 'Download';
  save.setAttribute('aria-label', `Download ${image.name}`);
  save.addEventListener('click', () => downloadManageImage(image));
  acts.append(tab, save);
  pic.append(acts);

  const facts = manageImageFacts(image);
  const strip = document.createElement('figcaption');
  strip.className = 'image-tile-strip';
  const model = document.createElement('span');
  model.className = 'image-tile-model';
  const tag = document.createElement('span');
  tag.className = `image-tile-tag is-${manageImageOriginOf(image)}`;
  tag.textContent = facts.tag;
  const label = document.createElement('span');
  label.textContent = facts.model;
  model.append(tag, label);
  model.title = `${facts.tag} · ${facts.model}`;
  const size = document.createElement('span');
  size.className = 'image-tile-size';
  size.textContent = facts.size;
  strip.append(model, size);

  tile.append(pic, strip);
  return tile;
}

/**
 * Read each tile's picture as it comes within a screen of the view, once.
 * Watched within the section that scrolls, so the margin reaches below it.
 */
function watchManageImageTiles(list) {
  manageImageObserver?.disconnect();
  manageImageObserver = null;
  const tiles = [...list.querySelectorAll('.image-tile')];
  if (!tiles.length || typeof IntersectionObserver !== 'function') return;
  manageImageObserver = new IntersectionObserver((entries, observer) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      showManageImageThumb(entry.target);
    }
  }, { root: el('manageImagesPanel'), rootMargin: '100% 0px' });
  for (const tile of tiles) manageImageObserver.observe(tile);
}

/** A tile's thumbnail: read once this visit, then drawn whole in its square. */
async function showManageImageThumb(tile) {
  const key = tile.dataset.key;
  const image = manageImages.find((i) => manageImageKey(i) === key);
  if (!image) return;
  if (!manageImageThumbs.has(key)) manageImageThumbs.set(key, readManageImageThumb(image));
  const url = await manageImageThumbs.get(key);
  const frame = tile.querySelector('.image-tile-frame');
  if (!frame || !tile.isConnected) return;
  if (!url) {
    tile.classList.add('is-missing');
    frame.querySelector('.image-tile-wait').textContent = 'could not be read';
    return;
  }
  const img = document.createElement('img');
  img.alt = image.name;
  img.decoding = 'async';
  img.src = url;
  frame.replaceChildren(img);
}

/**
 * A picture whole, read afresh from the agent: `{ blob }`, or `{ res }`, the
 * reply that says why not. The one way the tab reads a picture's bytes, for
 * its thumbnail, its preview and a new tab.
 */
async function readManageImage(image) {
  // A made picture by its stored name; one sent to a model by its recorded path (D428).
  const res = image.stored ? await send(MSG.DOWNLOAD_PREVIEW, { stored: image.stored }) : await send(MSG.IMAGE_PREVIEW, { path: image.path });
  if (!previewCarries(res)) return { res };
  try {
    return { blob: await previewBlob(res.data, res.data.mediaType || image.mediaType || 'image/png') };
  } catch (err) {
    return { res: { ok: false, detail: err.message } };
  }
}

async function readManageImageThumb(image) {
  const { blob } = await readManageImage(image);
  if (!blob) return null;
  const small = await imageThumb(blob).catch(() => null);
  return URL.createObjectURL(small ?? blob);
}

/**
 * ⧉ (D427): the picture whole in a new browser tab, read afresh rather than
 * the tile's thumbnail, opened as the attachments' Preview opens a file.
 */
async function openManageImageTab(image) {
  const { blob, res } = await readManageImage(image);
  if (blob) openBlob(blob);
  else notice(`Could not open the picture: ${explainReply(res)}`);
}

/**
 * ↓ (D432): the picture saved as a file, by a link the agent makes for this
 * one use, as Manage → Files saves one: the file as it is, under its name,
 * at any size, without reading it into the panel. A made one by its stored name, one sent
 * to a model by its recorded path.
 */
async function downloadManageImage(image) {
  const res = image.stored
    ? await send(MSG.DOWNLOAD_LINK, { stored: image.stored })
    : await send(MSG.IMAGE_LINK, { path: image.path });
  if (!res.ok) return notice(`Could not download ${image.name}: ${explainReply(res)}`);
  const a = document.createElement('a');
  a.href = res.data.url;
  a.target = '_blank';
  a.rel = 'noopener';
  a.download = image.name;
  a.click();
  return undefined;
}

/**
 * A picture made small for its tile: at most IMAGE_THUMB_EDGE CSS pixels on its
 * longer side (twice that on a sharp screen), as WebP so transparency stays.
 * One already that small is used as it is.
 */
async function imageThumb(blob, edge = IMAGE_THUMB_EDGE * Math.min(2, globalThis.devicePixelRatio || 1)) {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
    if (scale === 1) return blob;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
    return await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 });
  } finally {
    bitmap.close();
  }
}

/** The preview on screen, and how to put it away. */
let imagePreview = null;

/**
 * A picture whole, over the panel, on the checkerboard: its conversation,
 * ↗ Open chat, ⧉ Open in new tab (D427) and ↓ Download (D432) along the top, ✕ to close, what
 * made it and its size beneath. Read afresh; Esc, ✕ or a click outside it
 * closes it.
 */
function openImagePreview(image) {
  closeImagePreview();
  const shade = document.createElement('div');
  shade.className = 'image-preview';
  shade.setAttribute('role', 'dialog');
  shade.setAttribute('aria-modal', 'true');
  shade.setAttribute('aria-label', image.name);
  const box = document.createElement('div');
  box.className = 'image-preview-box';

  const top = document.createElement('div');
  top.className = 'image-preview-top';
  const chat = image.conversation;
  const title = document.createElement('span');
  title.className = 'image-preview-chat';
  title.textContent = chat ? (chat.title || 'Untitled conversation') : 'No conversation';
  top.append(title);
  if (chat) {
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'linky image-preview-open';
    open.textContent = '↗ Open chat';
    open.addEventListener('click', () => {
      closeImagePreview();
      openFromManage(chat.id, 'conversation');
    });
    top.append(open);
  }
  const tab = document.createElement('button');
  tab.type = 'button';
  tab.className = 'linky image-preview-tab';
  tab.textContent = '⧉ Open in new tab';
  tab.addEventListener('click', () => openManageImageTab(image));
  top.append(tab);
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'linky image-preview-save';
  save.textContent = '↓ Download';
  save.addEventListener('click', () => downloadManageImage(image));
  top.append(save);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'icon-button image-preview-close';
  close.textContent = '✕';
  close.title = 'Close';
  close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', () => closeImagePreview());
  top.append(close);

  const pic = document.createElement('div');
  pic.className = 'image-preview-pic image-checker';
  const wait = document.createElement('span');
  wait.className = 'image-tile-wait';
  wait.textContent = 'loading…';
  pic.append(wait);

  const facts = manageImageFacts(image);
  const foot = document.createElement('div');
  foot.className = 'image-preview-facts';
  foot.textContent = [facts.tag, ...new Set([facts.model, facts.size, image.name])].filter(Boolean).join(' · ');

  box.append(top, pic, foot);
  shade.append(box);
  shade.addEventListener('click', (event) => { if (event.target === shade) closeImagePreview(); });
  const onKey = (event) => { if (event.key === 'Escape') closeImagePreview(); };
  document.addEventListener('keydown', onKey);
  document.body.append(shade);
  const state = { shade, onKey, url: null };
  imagePreview = state;
  close.focus();

  readManageImage(image).then(({ blob, res }) => {
    if (imagePreview !== state) return;
    if (!blob) {
      showError(pic, `Could not read it: ${explainReply(res)}`);
      return;
    }
    state.url = URL.createObjectURL(blob);
    const img = document.createElement('img');
    img.alt = image.name;
    img.src = state.url;
    pic.replaceChildren(img);
  });
  return state;
}

function closeImagePreview() {
  if (!imagePreview) return;
  const { shade, onKey, url } = imagePreview;
  imagePreview = null;
  document.removeEventListener('keydown', onKey);
  shade.remove();
  if (url) URL.revokeObjectURL(url);
}

el('manageTabImages')?.addEventListener('click', () => setManageSection('images'));
el('manageImageByChat')?.addEventListener('click', () => setManageImageView('bychat'));
el('manageImageAll')?.addEventListener('click', () => setManageImageView('all'));
el('manageImageOriginAll')?.addEventListener('click', () => setManageImageOrigin('all'));
el('manageImageOriginUploaded')?.addEventListener('click', () => setManageImageOrigin('uploaded'));
el('manageImageOriginGenerated')?.addEventListener('click', () => setManageImageOrigin('generated'));
el('manageImageOriginFolder')?.addEventListener('click', () => setManageImageOrigin('folder'));
el('manageImageOriginLayer')?.addEventListener('click', () => setManageImageOrigin('layer'));
el('manageImageDrawboard')?.addEventListener('click', () => openDrawboard());

/* ---------- the drawboard, from the chat (D441) ---------- */

/** What the open conversation's drawboard sends with each message, or null. */
let boardInfo = null;

function tellBoard(message) {
  if (EMBED_BOARD && window.parent !== window) window.parent.postMessage(message, location.origin);
}

/**
 * The line under the text box (D439, D441). In the side panel, "Drawboard:
 * 2 generators · 2 ticked" (D452), which opens the board; on the board, a chip for
 * each generator that is on: a tap turns it off for the next message, holding
 * it opens it in Generator.
 */
function renderBoardLine() {
  const line = el('boardLine');
  if (!line) return;
  const info = boardInfo;
  const sections = info?.sections ?? [];
  if (!info?.exists || (!sections.length && !info.ticked)) {
    line.hidden = true;
    line.replaceChildren();
    return;
  }
  line.hidden = false;
  const ticked = document.createElement('span');
  ticked.className = 'board-ticked';
  ticked.textContent = `${info.ticked} ticked`;
  if (!EMBED_BOARD) {
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'linky board-open';
    open.textContent = `Drawboard: ${sections.length} generator${sections.length === 1 ? '' : 's'} · ${info.ticked} ticked`;
    open.title = 'Goes with your message. Open the board.';
    open.addEventListener('click', () => openDrawboard(session?.id));
    line.replaceChildren(open);
    return;
  }
  const chips = sections.map((s) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'board-chip';
    chip.textContent = `#${s.id} ${s.name} · ${s.model?.model ?? '?'} · ×${s.count}`;
    chip.title = 'Tap: off for the next message. Hold: open it in Generator.';
    let held = null;
    let long = false;
    chip.addEventListener('pointerdown', () => {
      long = false;
      held = setTimeout(() => { long = true; tellBoard({ type: 'aida-section-open', id: s.id }); }, 550);
    });
    const cancel = () => clearTimeout(held);
    chip.addEventListener('pointerup', cancel);
    chip.addEventListener('pointerleave', cancel);
    chip.addEventListener('click', () => { if (!long) tellBoard({ type: 'aida-section-off', id: s.id }); });
    return chip;
  });
  line.replaceChildren(...chips, ticked);
}

async function loadBoardInfo() {
  // On the board, the board itself says (it knows first).
  if (EMBED_BOARD || !session?.id) return;
  const id = session.id;
  const res = await send(MSG.BOARD_SUMMARY, { id }).catch(() => null);
  if (session?.id !== id) return;
  boardInfo = res?.ok ? res.data : null;
  renderBoardLine();
}
// The board changes on another page: looked at again now and then, and on coming back.
if (!EMBED_BOARD) {
  setInterval(() => { if (document.visibilityState === 'visible') loadBoardInfo(); }, 20_000);
  window.addEventListener('focus', () => loadBoardInfo());
}

if (EMBED_BOARD) {
  window.addEventListener('message', async (event) => {
    if (event.origin !== location.origin || event.source !== window.parent) return;
    const m = event.data ?? {};
    if (m.type === 'aida-open' && typeof m.id === 'string' && m.id !== session?.id) {
      await openSession(m.id);
    } else if (m.type === 'aida-board') {
      boardInfo = m.summary ?? null;
      renderBoardLine();
    } else if (m.type === 'aida-scroll' && typeof m.stored === 'string') {
      // ↪ Go to chat, from a Tray picture: the turn that made it.
      const fig = [...document.querySelectorAll('.made-image')].find((f) => f.dataset.stored === m.stored);
      if (fig) {
        fig.scrollIntoView({ block: 'center', behavior: 'smooth' });
        fig.classList.add('board-found');
        setTimeout(() => fig.classList.remove('board-found'), 1800);
      } else {
        tellBoard({ type: 'aida-not-found', stored: m.stored });
      }
    } else if (m.type === 'aida-attach' && m.file instanceof Blob) {
      // To the chat, from the board: the picture attached to the message being written.
      try {
        const file = m.file;
        const item = await keepImage(await prepareImage(file, file.name ?? 'drawboard.png'), file);
        attachedTabsContext = [...attachedTabsContext, item];
        updateAttachmentUI();
        el('input')?.focus();
      } catch {
        notice('Could not attach the board.');
      }
    }
  });
  tellBoard({ type: 'aida-ready' });
}

/**
 * The drawboard (D440), in a new tab: the agent's own page, behind the web
 * password, so it opens the same from the extension and the web panel. With
 * a conversation, its board.
 */
async function drawboardUrl(id = null) {
  const query = id ? `?c=${encodeURIComponent(id)}` : '';
  if (document.documentElement.dataset.web === '1') return `/drawboard${query}`;
  const settings = await getSettings();
  return `${agentBase({ port: settings.port })}/drawboard${query}`;
}

async function openDrawboard(id = null) {
  const tab = window.open(await drawboardUrl(id), '_blank');
  if (tab) tab.opener = null;
  else notice('The browser did not open a new tab for the drawboard.');
}

/* ---------- Manage → Debugging Ports (D503, D505) ---------- */

/** `/electron/<port>` on this agent: relative in the web panel, as the drawboard is. */
async function electronUrl(port) {
  const path = `/electron/${port}`;
  if (document.documentElement.dataset.web === '1') return path;
  const settings = await getSettings();
  return `${agentBase({ port: settings.port })}${path}`;
}

/** What the last Start or Restart said, by port, until the list is read again. */
let manageDebugSaid = new Map();

/** A button pressed twice: the first press says what it will do. */
function twicePressed(button, label, armedLabel, onConfirm) {
  let armed = false;
  const disarm = () => {
    armed = false;
    button.textContent = label;
    button.classList.remove('is-armed');
  };
  button.addEventListener('blur', disarm);
  button.addEventListener('click', async () => {
    if (!armed) {
      armed = true;
      button.textContent = armedLabel;
      button.classList.add('is-armed');
      return;
    }
    disarm();
    await onConfirm();
  });
}

/** Start or Restart, its button saying so while it runs, the answer under the row. */
async function runDebugApp(entry, button, type, busy) {
  const was = button.textContent;
  button.disabled = true;
  button.textContent = busy;
  const res = await send(type, { port: entry.port });
  button.textContent = was;
  button.disabled = false;
  showError(el('manageDebugNote'), res.ok ? '' : `Could not ${type === MSG.DEBUG_RESTART ? 'restart' : 'start'} ${entry.port}: ${explainReply(res)}`, { toggleHidden: true });
  if (!res.ok) return;
  manageDebugSaid = new Map([[entry.port, res.data.said]]);
  renderManageDebug(res.data.ports ?? []);
}

/** One port: what answers on it, its program, Start, Restart, Open and Remove. */
function manageDebugRow(entry) {
  const row = document.createElement('div');
  row.className = 'manage-file';
  row.dataset.port = String(entry.port);
  row.classList.toggle('is-missing', !entry.ok);

  const name = document.createElement('span');
  name.className = 'manage-file-name';
  name.textContent = `${entry.port} · ${entry.ok ? entry.app : (entry.name ?? 'Port only')}`;

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'linky manage-delete';
  del.textContent = 'Remove';
  del.title = 'Take it off this list, so /electron no longer opens it. The app is left running.';
  twicePressed(del, 'Remove', 'Confirm remove', async () => {
    del.disabled = true;
    const res = await send(MSG.DEBUG_REMOVE, { port: entry.port });
    showError(el('manageDebugNote'), res.ok ? '' : `Could not remove ${entry.port}: ${explainReply(res)}`, { toggleHidden: true });
    if (res.ok) renderManageDebug(res.data.ports);
    else del.disabled = false;
  });

  const head = document.createElement('div');
  head.className = 'manage-file-head';
  head.append(name, del);

  const meta = document.createElement('div');
  meta.className = 'manage-file-meta';
  meta.textContent = entry.ok
    ? [entry.electron ? `Electron ${entry.electron}` : null, entry.chrome ? `Chrome ${entry.chrome}` : null,
      Number.isInteger(entry.pages) ? manageCount(entry.pages, 'window') : null].filter(Boolean).join(' · ')
    : `Not running: ${entry.detail ?? 'nothing answers.'}`;
  row.append(head, meta);

  if (entry.path) {
    const program = document.createElement('div');
    program.className = 'debug-program';
    program.textContent = `${entry.path} ${entry.args ?? ''}`.trim();
    row.append(program);
  }
  const said = manageDebugSaid.get(entry.port);
  if (said?.text) {
    const line = document.createElement('div');
    line.className = `debug-said${said.answered ? ' is-ok' : ''}`;
    line.textContent = said.text;
    row.append(line);
  }

  const act = (label, title) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'linky manage-file-act';
    b.textContent = label;
    b.title = title;
    return b;
  };
  const foot = document.createElement('div');
  foot.className = 'manage-file-foot';
  if (entry.path) {
    const start = act('Start', entry.ok ? 'It is already running and answers on this port' : 'Run the program with its arguments, on this PC');
    start.disabled = entry.ok === true;
    start.addEventListener('click', () => runDebugApp(entry, start, MSG.DEBUG_START, 'Starting…'));
    const restart = act('Restart', 'Close every copy of this program, then start it with its arguments. Unsaved work in it may be lost.');
    twicePressed(restart, 'Restart', `Confirm: close every ${entry.name ?? 'copy'}`, () => runDebugApp(entry, restart, MSG.DEBUG_RESTART, 'Restarting…'));
    foot.append(start, restart);
  }
  const open = act('Open', 'The app\u2019s windows, each with its DevTools, in a new tab');
  open.addEventListener('click', async () => {
    const tab = window.open(await electronUrl(entry.port), '_blank');
    if (tab) tab.opener = null;
    else notice('The browser did not open a new tab.');
  });
  foot.append(open);

  row.append(foot);
  return row;
}

function renderManageDebug(ports) {
  const list = el('manageDebugList');
  if (!list) return;
  list.replaceChildren(...ports.map(manageDebugRow));
  if (!ports.length) list.textContent = 'No debugging ports yet. Add a port, or a program with --remote-debugging-port=<port>.';
  el('manageDebugCount').textContent = ports.length ? String(ports.length) : '';
}

async function loadManageDebug() {
  const res = await send(MSG.DEBUG_PORTS);
  showError(el('manageDebugNote'), res.ok ? '' : `Could not read the debugging ports: ${explainReply(res)}`, { toggleHidden: true });
  manageDebugSaid = new Map();
  if (res.ok) renderManageDebug(res.data.ports ?? []);
}

/** The second box names a port: a bare number, or `--remote-debugging-port=<port>` among the arguments. */
function debugArgsPort(text) {
  const value = String(text ?? '').trim();
  if (/^\d+$/.test(value)) return Number(value);
  const m = /(?:^|[\s"'])--remote-debugging-port=(\d{1,5})(?=$|[\s"'])/.exec(value);
  return m ? Number(m[1]) : null;
}

el('manageTabDebug')?.addEventListener('click', () => setManageSection('debug'));
el('manageDebugRefresh')?.addEventListener('click', () => loadManageDebug());
el('manageDebugForm')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const path = el('manageDebugPath').value.trim();
  const args = el('manageDebugArgs').value.trim();
  const port = debugArgsPort(args);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    showError(el('manageDebugNote'), args
      ? 'The arguments have no --remote-debugging-port=<port>: without it the app answers on no port.'
      : 'Put a port, or arguments with --remote-debugging-port=<port>.', { toggleHidden: true });
    return;
  }
  el('manageDebugAdd').disabled = true;
  const res = await send(MSG.DEBUG_ADD, { path, args });
  el('manageDebugAdd').disabled = false;
  showError(el('manageDebugNote'), res.ok ? '' : `Could not add ${port}: ${explainReply(res)}`, { toggleHidden: true });
  if (!res.ok) return;
  el('manageDebugPath').value = '';
  el('manageDebugArgs').value = '';
  manageDebugSaid = new Map();
  renderManageDebug(res.data.ports ?? []);
});

/* ---------- Manage → Memory (D399) ---------- */

/** What `/memory` last said: the long-term lines, and every chat's short-term list. */
let manageMemory = { long: [], chats: [] };
/** `long`, or `short`; and short-term `bychat` or `all`. */
let manageMemoryView = 'long';
let manageMemoryShortView = 'bychat';
/** A redraw held back while a line here is being edited. */
let manageMemoryWaiting = false;

const MEMORY_VIEW_WORDS = {
  long: { title: 'Long-term memory', caption: 'Shared by every conversation. The first line is always sent; each other line is ticked per chat, in its Memory tab.' },
  short: { title: 'Short-term memory', caption: 'Each conversation\'s own lines; its first is the summary Compact writes. Make long-term moves a line to the shared list.' },
};

async function loadManageMemory() {
  const res = await send(MSG.MEMORY_ALL);
  if (!res.ok) {
    showError(el('manageMemoryList'), `Could not read memory: ${explainReply(res)}`);
    return;
  }
  manageMemory = { long: res.data?.long ?? [], chats: res.data?.chats ?? [] };
  renderManageMemory();
}

function setManageMemoryView(view) {
  manageMemoryView = view;
  for (const [id, btn] of [['long', 'manageMemoryLong'], ['short', 'manageMemoryShort']]) {
    el(btn)?.classList.toggle('active', id === view);
    el(btn)?.setAttribute('aria-selected', String(id === view));
  }
  if (el('manageMemoryShortViews')) el('manageMemoryShortViews').hidden = view !== 'short';
  renderManageMemory();
}

function setManageMemoryShortView(view) {
  manageMemoryShortView = view;
  for (const [id, btn] of [['bychat', 'manageMemoryByChat'], ['all', 'manageMemoryAll']]) {
    el(btn)?.classList.toggle('active', id === view);
    el(btn)?.setAttribute('aria-selected', String(id === view));
  }
  renderManageMemory();
}

/** Something was saved from Manage → Memory: say so if it failed, and read it again. */
async function manageMemorySaved(res, what) {
  showError(el('manageMemoryNote'), res.ok ? '' : `Could not ${what}: ${explainReply(res)}`, { toggleHidden: true });
  await loadManageMemory();
  return res.ok;
}

/** Every short-term line, each with its conversation. A summary is dated by its chat's last message. */
function manageShortLines() {
  return (manageMemory.chats ?? []).flatMap((chat) => (chat.short ?? [])
    .filter((f) => !f.first || String(f.text ?? '').trim())
    .map((f) => ({ ...f, chat: { id: chat.id, title: chat.title, chattedAt: chat.chattedAt ?? 0 }, at: f.first ? (chat.chattedAt ?? 0) : (f.at ?? 0) })));
}

/** What a memory line is found by: its words, its conversation, and who wrote it. */
function manageMemoryFields(f) {
  return [f.text, f.chat?.title || (f.chat ? 'Untitled conversation' : null), f.fromTitle, f.by === 'model' ? 'by model' : null, f.first ? 'summary first line' : null];
}

function manageLongRow(f) {
  const facts = [];
  if (!f.first && f.offIn) facts.push(`off in ${manageCount(f.offIn, 'chat')}`);
  const chips = f.from
    ? [manageChip(f.fromTitle || 'Untitled conversation', 'Open the conversation it came from', () => openFromManage(f.from, 'memory'))]
    : [];
  return memoryRow(f, {
    scope: 'long',
    facts,
    chips,
    onSave: async (line, text) => manageMemorySaved(await send(MSG.MEMORY_LONG_PATCH, { fid: line.id, text }), 'save the line'),
    onDelete: async (line) => manageMemorySaved(await send(MSG.MEMORY_LONG_DELETE, { fid: line.id }), 'delete the line'),
  });
}

function manageShortRow(f, { chip = true, reorder = false } = {}) {
  const id = f.chat.id;
  return memoryRow(f, {
    scope: 'short',
    // By chat only (D400): All mixes chats, and a line's place is in its own.
    ...(reorder ? {
      group: id,
      onReorder: async (ids) => manageMemorySaved(await send(MSG.SESSION_MEMORY_ORDER, { id, ids }), 'save the order'),
    } : {}),
    chips: chip ? [manageChip(f.chat.title || 'Untitled conversation', 'Open this conversation\'s Memory tab', () => openFromManage(id, 'memory'))] : [],
    onTick: async (line, on) => manageMemorySaved(await send(MSG.SESSION_MEMORY_PATCH, { id, fid: line.id, on }), 'save that tick'),
    onSave: async (line, text) => manageMemorySaved(await send(MSG.SESSION_MEMORY_PATCH, { id, fid: line.id, text }), 'save the line'),
    onDelete: async (line) => manageMemorySaved(await send(MSG.SESSION_MEMORY_DELETE, { id, fid: line.id }), 'delete the line'),
    onToLong: async (line) => manageMemorySaved(await send(MSG.SESSION_MEMORY_TO_LONG, { id, fid: line.id }), line.first ? 'copy it to long-term' : 'make it long-term'),
  });
}

/** By chat's separator: the conversation, how many lines, and a way to its Memory tab. */
function manageMemoryGroupHead(chat, count) {
  const head = document.createElement('div');
  head.className = 'manage-group';
  head.dataset.session = chat.id;
  const title = document.createElement('button');
  title.type = 'button';
  title.className = 'linky manage-group-title';
  title.textContent = chat.title || 'Untitled conversation';
  title.title = 'Open this conversation\'s Memory tab';
  title.addEventListener('click', () => openFromManage(chat.id, 'memory'));
  const n = document.createElement('span');
  n.className = 'manage-group-count';
  n.textContent = manageCount(count, 'line');
  head.append(title, n);
  return head;
}

function renderManageMemory() {
  const list = el('manageMemoryList');
  if (!list) return;
  const words = MEMORY_VIEW_WORDS[manageMemoryView];
  if (el('manageMemoryTitle')) el('manageMemoryTitle').textContent = words.title;
  if (el('manageMemoryCaption')) el('manageMemoryCaption').textContent = words.caption;
  if (memoryEditing(list)) {
    manageMemoryWaiting = true;
    return;
  }
  if (list.classList.contains('has-error')) showError(list, '');
  const query = manageSearch.memory ?? '';
  if (manageMemoryView === 'long') {
    const all = manageMemory.long ?? [];
    const shown = all.filter((f) => manageMatches(query, manageMemoryFields(f)));
    list.replaceChildren(...shown.map(manageLongRow));
    if (!shown.length) list.textContent = `No line matches “${query.trim()}”.`;
    if (el('manageMemoryCount')) el('manageMemoryCount').textContent = manageShown(shown.length, all.length, query);
    return;
  }
  const all = manageShortLines();
  const shown = all.filter((f) => manageMatches(query, manageMemoryFields(f)));
  if (manageMemoryShortView === 'all') {
    list.replaceChildren(...[...shown].sort((a, b) => (b.at - a.at) || a.id.localeCompare(b.id)).map((f) => manageShortRow(f)));
  } else {
    const groups = new Map();
    for (const f of shown) groups.set(f.chat.id, [...(groups.get(f.chat.id) ?? []), f]);
    const ordered = [...groups.values()].sort((a, b) => (b[0].chat.chattedAt - a[0].chat.chattedAt));
    list.replaceChildren(...ordered.flatMap((group) => [
      manageMemoryGroupHead(group[0].chat, group.length),
      ...group.map((f) => manageShortRow(f, { chip: false, reorder: !query.trim() })),
    ]));
  }
  if (!all.length) list.textContent = 'No conversation has short-term memory yet.';
  else if (!shown.length) list.textContent = `No line matches “${query.trim()}”.`;
  if (el('manageMemoryCount')) el('manageMemoryCount').textContent = manageShown(shown.length, all.length, query);
}

el('manageMemoryLong')?.addEventListener('click', () => setManageMemoryView('long'));
el('manageMemoryShort')?.addEventListener('click', () => setManageMemoryView('short'));
el('manageMemoryByChat')?.addEventListener('click', () => setManageMemoryShortView('bychat'));
el('manageMemoryAll')?.addEventListener('click', () => setManageMemoryShortView('all'));
for (const [id, view] of [['memoryViewMd', 'md'], ['memoryViewSource', 'source'], ['manageMemoryViewMd', 'md'], ['manageMemoryViewSource', 'source']]) {
  el(id)?.addEventListener('click', () => setMemoryView(view));
}
paintMemoryView();

/**
 * Refresh, on each Manage list (D371): read it again now. The lists already
 * redraw on every live frame; this is for one that was missed, as after the
 * panel reconnects. Off and saying so while it reads, and back either way.
 */
async function refreshManageList(button, load) {
  if (!button || button.disabled) return;
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Refreshing…';
  try {
    await load();
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

for (const [id, load] of [['manageChatRefresh', () => loadManage()], ['manageTaskRefresh', () => loadManage()], ['manageFileRefresh', () => loadManageFileView()], ['manageMemoryRefresh', () => loadManageMemory()], ['manageImageRefresh', () => loadManageImages()]]) {
  el(id)?.addEventListener('click', (e) => refreshManageList(e.currentTarget, load));
}
el('manageChatModelsAll')?.addEventListener('click', () => setManageModelsShown([...manageHiddenModels], true));
el('manageChatModelsNone')?.addEventListener('click', () => setManageModelsShown((manageData.sessions ?? []).map(manageModelKey), false));
for (const [id, list] of [['manageChatSearch', 'chats'], ['manageTaskSearch', 'tasks'], ['manageFileSearch', 'files'], ['manageMemorySearch', 'memory'], ['manageImageSearch', 'images']]) {
  el(id)?.addEventListener('input', (e) => {
    manageSearch = { ...manageSearch, [list]: e.target.value };
    if (list === 'memory') renderManageMemory();
    else if (list === 'images') renderManageImages();
    else renderManage();
  });
}

async function setView(view) {
  if (WEB_PANEL && !WEB_PANEL_VIEWS.has(view)) view = 'chat';
  await flushSubModels();
  activeView = view;
  el('relayPanel').hidden = view !== 'relay';
  el('flowPanel').hidden = view !== 'flow';
  el('chatPanel').hidden = view !== 'chat';
  el('modelsPanel').hidden = view !== 'models';
  if (el('managePanel')) el('managePanel').hidden = view !== 'manage';

  for (const [id, name] of [
    ['relayBtn', 'relay'],
    ['flowBtn', 'flow'],
    ['modelsBtn', 'models'],
    ['chatBtn', 'chat'],
    ['manageBtn', 'manage'],
  ]) {
    const selected = name === view;
    el(id).classList.toggle('active', selected);
    el(id).setAttribute('aria-selected', String(selected));
  }

  // The relay run needs polling; the adapter probe does not. Site status is
  // read once on entering Models and on demand, because probing injects into
  // every matching tab and is far too expensive to run on a timer.
  if (view === 'relay') {
    await refreshRelay();
    startRelayPolling();
  } else {
    stopRelayPolling();
  }
  if (view === 'flow') {
    renderFlowSites();
    await refreshFlow();
    await loadFlowPolicy();
    startFlowPolling();
  } else {
    stopFlowPolling();
  }

  // The launcher's peer dropdowns are built from the probe results, so the
  // relay view still needs them even though the list itself now lives under
  // Models. Fetch once rather than on every switch.
  if (view === 'relay' && !relaySites.length) await refreshRelaySites();
  // The web panel has no Web source to fill, and the probe injects into this
  // machine's tabs — not something a page on another device should set off.
  if (view === 'models') await Promise.all([WEB_PANEL ? null : refreshRelaySites(), loadProviders(), loadModelsTab()]);
  // Manage reads on arrival and on every `activity`; the poll is the backstop
  // for a socket that is down, and stops when the tab is left.
  clearInterval(managePoll);
  managePoll = null;
  if (view === 'manage') {
    managePoll = setInterval(() => loadManage(), MANAGE_POLL_MS);
    await loadManage();
  }
  if (view === 'chat') {
    // Which conversations are still working, before one is opened — a turn
    // outlives this page, so a panel that has just been opened has no memory of
    // what it left running and has to ask. `openSession` reads the answer, so
    // this has to come first or a live turn is not picked up at all.
    //
    // Asked all at once, each a round trip over a slow link (D482): the live
    // turns, the list and the providers. Drawn in the old order still — the
    // providers after the conversation, so the tab is never briefly about no
    // conversation at all — and the boot cover lifts once the list is drawn.
    const turns = refreshLiveTurns().catch(() => {});
    const providers = send(MSG.PROVIDERS);
    // Send says Loading… while the conversation is on its way (D482, D544):
    // nothing else draws it before the conversation arrives, and the page's
    // own Send is on.
    syncChatBar();
    // Sessions first: the transcript, the instruction and the memory all come
    // from one, so loading providers before it would render a Chat tab that is
    // briefly about no conversation at all.
    await loadSessions({ listed: endBoot, beforeOpen: turns });
    await turns;
    // And again here, because `loadSessions` only opens a conversation when it
    // is not already the current one — so on a reopened panel, whose stored
    // session is already current, nothing else would reach this.
    attachLiveTurn();
    await loadProviders({ answer: providers });
    // Clear and Compact mean nothing with nothing to act on, and the panel can
    // be opened straight onto an empty Chat.
    syncChatBar();
  }
}

/* ---------- Models: Subs (subscriptions) ---------- */

/**
 * A subscription is a model source you sign into rather than configure.
 *
 * The Subs tab lists every one — the built ones (Antigravity) and the
 * placeholders — each as a collapsible. A built one connects through the
 * provider's OAuth, then shows the models it exposes and how much quota is
 * left. Nothing here answers a Chat turn yet: the models are shown, not
 * selectable, which is a later adapter.
 */

/**
 * What the panel last saw a card do, ahead of the save that records it.
 *
 * The fold is stored in `.aida` and comes back on `/subs`, but a redraw can
 * land in the gap between the click and the write — `loadSubs()` is called from
 * a poll tick, from Sign out, from the Refresh button — and the card would then
 * snap back to the value the agent had a moment ago. This is what the panel
 * knows and the agent is catching up to; once the save lands the two agree.
 */
const subFolds = new Map();

/**
 * Whether a subscription's card is painted open.
 *
 * Three answers in order of how recent they are: what this panel just watched
 * happen, then what the agent has stored, then — for a card nobody has ever
 * folded either way — the rule that predates the store, which is that a
 * connected subscription opens so its checkboxes are visible without a click.
 * `null` from the agent is that never-folded case, and is deliberately not
 * `false`: shut-because-unset would fold every connected card on first sight.
 */
function subStartsOpen(sub) {
  if (subFolds.has(sub.id)) return subFolds.get(sub.id);
  return typeof sub.expanded === 'boolean' ? sub.expanded : Boolean(sub.connected);
}

/**
 * The sign-in poll in flight, or `null`.
 *
 * An object rather than a boolean because Cancel needs something to *mark*: a
 * tick is scheduled on a `setTimeout` whose handle only this holds, and the
 * tick that is already awaiting `/subs` cannot be un-scheduled at all. Both
 * check that the poll they belong to is still the current one, so a cancelled
 * wait cannot come back to life on a reply that was already in the air.
 */
let subsPoll = null;

/** A remaining-fraction bar, green→amber→red, the same reading as the quota script. */
function quotaBar(fraction, label) {
  const row = document.createElement('div');
  row.className = 'quota-row';

  const track = document.createElement('div');
  track.className = 'quota-track';
  const fill = document.createElement('div');
  fill.className = 'quota-fill';
  const pct = Math.max(0, Math.min(1, Number(fraction) || 0));
  fill.style.width = `${Math.round(pct * 100)}%`;
  // The tone is the number, not the label — a bar that is red at 8% says the
  // thing the eye should catch before it reads a word.
  fill.dataset.tone = pct >= 0.6 ? 'ok' : pct >= 0.2 ? 'low' : 'out';
  track.append(fill);

  const name = document.createElement('span');
  name.className = 'quota-label';
  name.textContent = label;

  const value = document.createElement('span');
  value.className = 'quota-value';
  value.textContent = `${Math.round(pct * 100)}%`;

  row.append(name, track, value);
  return row;
}

/** A reset time, shown as a local time rather than the raw UTC ISO the API sends. */
function resetHint(resetTime) {
  if (!resetTime) return '';
  const t = new Date(resetTime);
  if (Number.isNaN(t.getTime())) return '';
  return `resets ${t.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
}

/**
 * Draw a subscription's quota into a box of its own, so it can be redrawn alone.
 *
 * Split out from the model list because the two age at completely different
 * rates: the models change when the backend adds one, and the quota changes
 * with every turn spent against it — including turns spent from somewhere that
 * is not this panel. Redrawing the whole detail to refresh a bar would also
 * re-read the selection, and a tick is saved on a 400ms debounce
 * (`saveSubModels`), so a refresh pressed just after one would repaint the
 * checkboxes from the older stored set and undo it on screen.
 *
 * `already` is the reply the first load fetched in parallel with the models;
 * the Refresh button passes nothing and this goes and asks.
 */
async function renderSubQuota(box, id, already = null) {
  const quota = await (already ?? send(MSG.SUB_QUOTA, { id }));
  // Cleared only once the answer is in hand: on a refresh the bars that are
  // already drawn stay up until there is something to replace them with, rather
  // than blinking through an empty box for the length of a round trip.
  box.innerHTML = '';

  if (!quota.ok) {
    // A quota failure is not a connection failure — say so in this box alone,
    // and leave the model list under it standing.
    const note = document.createElement('div');
    note.className = 'models-note';
    note.textContent = `Quota unavailable: ${explainReply(quota)}`;
    box.append(note);
    return;
  }

  const { windows, buckets, models: perModel } = quota.data;
  if (buckets?.length) {
    const head = document.createElement('div');
    head.className = 'sub-subhead';
    head.textContent = 'Quota Buckets';
    box.append(head);

    const wrap = document.createElement('div');
    wrap.className = 'md-table-wrap sub-quota-table-wrap';
    const table = document.createElement('table');
    table.className = 'md-table sub-quota-table';
    const thead = document.createElement('thead');
    const htr = document.createElement('tr');
    for (const h of ['Quota Bucket', 'Current Utilization', 'Remaining', 'Status', 'Resets At']) {
      const th = document.createElement('th');
      th.textContent = h;
      htr.append(th);
    }
    thead.append(htr);
    const tbody = document.createElement('tbody');
    for (const b of buckets) {
      const tr = document.createElement('tr');
      const cells = [b.bucket, b.utilization, b.remaining, b.status, b.resetsAt];
      for (let i = 0; i < cells.length; i++) {
        const val = cells[i];
        const td = document.createElement('td');
        td.textContent = val ?? '—';
        if (i === 3) {
          const isOk = val === 'allowed' || val === 'Normal';
          td.style.color = isOk ? 'var(--ok)' : 'var(--bad)';
          td.style.fontWeight = '600';
        }
        tr.append(td);
      }
      tbody.append(tr);
    }
    table.append(thead, tbody);
    wrap.append(table);
    box.append(wrap);
  }

  if (windows?.length) {
    const head = document.createElement('div');
    head.className = 'sub-subhead';
    head.textContent = 'Rolling windows';
    box.append(head);
    for (const w of windows) {
      box.append(quotaBar(w.remainingFraction, [w.group, w.name].filter(Boolean).join(' · ')));
      const hint = resetHint(w.resetTime);
      if (hint) {
        const h = document.createElement('div');
        h.className = 'quota-reset';
        h.textContent = hint;
        box.append(h);
      }
    }
  }
  if (subTypeOf(id) !== 'codex' && subTypeOf(id) !== 'claude' && perModel?.length) {
    const head = document.createElement('div');
    head.className = 'sub-subhead';
    head.textContent = 'Per model';
    box.append(head);
    for (const m of perModel) box.append(quotaBar(m.remainingFraction, m.modelId));
  }
}

/**
 * Fill a connected subscription's body: models into `body`, quota into `quotaBox`.
 *
 * `saved` is a Refresh. Both ask the backend for its model list now (D314),
 * which decides what there is: a model it has added shows, marked new and
 * unticked, and one it has retired goes. The list already drawn stays up until
 * the answer replaces it.
 */
async function renderSubDetail(body, quotaBox, id, { saved = false } = {}) {
  if (!body.children?.length) body.textContent = 'Loading models and quota…';

  const [models, quota] = await Promise.all([
    send(MSG.SUB_MODELS, saved ? { id, saved: true } : { id }),
    send(MSG.SUB_QUOTA, { id }),
  ]);

  body.innerHTML = '';

  // The backend refused the token even after the agent fetched a fresh one:
  // said once, at the top, with the way back. What was last saved is still
  // drawn under it. A reply that failed outright says it in its own box.
  const expired = [models, quota].find((r) => r.ok && r.data?.signinExpired);
  if (expired) {
    const line = document.createElement('div');
    line.className = 'sub-expired';
    line.textContent = expired.data.detail ?? 'Sign-in expired: sign in again.';
    body.append(line);
  }

  if (!models.ok) {
    showError(body, `Could not read models: ${explainReply(models)}`);
  } else {
    const available = models.data.models;
    // A model whose id says `disabled` (`gemini-4-carbon-disabled`) is listed
    // but cannot be ticked: the backend offers it switched off (D407). The
    // agent refuses it too, so it is never in `selected`.
    const switchedOff = (m) => /disabled/i.test(m);
    const tickable = available.filter((m) => !switchedOff(m)).length;
    const chosen = new Set((models.data.selected ?? []).filter((m) => !switchedOff(m)));
    // The context window each model holds, as the backend last stated it —
    // shown as the same "Xk ctx" fact a hosted model like Luna carries.
    const limits = models.data.limits ?? {};
    // What this answer changed (D314), and whether it is the backend's at all.
    const added = new Set(models.data.added ?? []);
    const retired = Array.isArray(models.data.retired) ? models.data.retired : [];
    const stale = models.data.fallback === true || ['saved', 'builtin'].includes(models.data.source);
    // The server defaults a never-chosen connection to every model on this
    // first read, so opening the tab is what fills the Chat dropdown for a
    // subscription connected before the default existed. Refresh the picker so
    // that shows up without a manual tick.
    loadProviders();

    const wrap = document.createElement('div');
    wrap.className = 'sub-models';
    const head = document.createElement('div');
    head.className = 'sub-subhead';
    head.textContent = `Show in Chat — ${chosen.size} of ${tickable} ticked`;
    wrap.append(head);
    const notes = [];
    if (added.size) notes.push(`${added.size} new — tick to show in Chat`);
    if (retired.length) notes.push(`no longer offered: ${retired.join(', ')}`);
    if (stale) {
      notes.push(models.data.signinExpired
        ? 'the last list the backend gave'
        : 'the backend could not be reached; this is the last list it gave');
    }
    if (notes.length) {
      const note = document.createElement('div');
      note.className = 'sub-models-note';
      note.textContent = notes.join(' · ');
      wrap.append(note);
    }

    for (const m of available) {
      // A checkbox per model: ticking it is what puts the model in the Chat
      // dropdown. The whole row is the label, so the name — shown in full,
      // never truncated — is part of the hit target.
      const label = document.createElement('label');
      const off = switchedOff(m);
      label.className = off ? 'sub-model is-disabled' : 'sub-model';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = !off && chosen.has(m);
      box.disabled = off;
      if (off) label.title = 'Offered disabled by the backend, so it cannot be shown in Chat';
      box.addEventListener('change', () => {
        if (off) return;
        if (box.checked) chosen.add(m); else chosen.delete(m);
        head.textContent = `Show in Chat — ${chosen.size} of ${tickable} ticked`;
        saveSubModels(id, [...chosen]);
      });
      const name = document.createElement('span');
      name.className = 'sub-model-name';
      name.textContent = m;
      label.append(box, name);
      if (added.has(m)) {
        const fresh = document.createElement('span');
        fresh.className = 'sub-model-new';
        fresh.textContent = 'new';
        label.append(fresh);
      }
      // The window it holds, when the backend named one — the same fact, in the
      // same shape, an API model shows, so a Subs model is sized like its peers.
      const ctx = tokens(limits[m]?.contextTokens);
      if (ctx) {
        const chip = document.createElement('span');
        chip.className = 'sub-model-ctx';
        chip.textContent = ctx;
        label.append(chip);
      }
      wrap.append(label);
    }
    body.append(wrap);
  }

  await renderSubQuota(quotaBox, id, quota);
}

/**
 * Persist the model selection, debounced, and refresh the Chat dropdown.
 *
 * Debounced because ticking a run of boxes should be one save, not one per
 * click. The dropdown is rebuilt from `/providers` once the save lands, so a
 * model ticked here appears in Chat without reopening anything — the provider
 * reads the selection live.
 */
let subModelsTimer = null;
let pendingSubModels = null;

async function flushSubModels() {
  if (subModelsTimer) {
    clearTimeout(subModelsTimer);
    subModelsTimer = null;
  }
  if (pendingSubModels) {
    const { id, models } = pendingSubModels;
    pendingSubModels = null;
    const res = await send(MSG.SUB_SET_MODELS, { id, models });
    if (res.ok) await loadProviders();
  }
}

function saveSubModels(id, models) {
  // Another account's tick still waiting is saved now, not replaced.
  if (pendingSubModels && pendingSubModels.id !== id) flushSubModels();
  pendingSubModels = { id, models };
  if (subModelsTimer) clearTimeout(subModelsTimer);
  subModelsTimer = setTimeout(async () => {
    await flushSubModels();
  }, 400);
}

/** A card's name as its title draws it: with its handle once a type has two (D344). */
function subName(sub) {
  return sub.accounts > 1 && sub.handle ? `${sub.label} ${sub.handle}` : sub.label;
}

/**
 * A built card's state line and dot. Disabled (D496) is grey with the reason,
 * because a green "Connected" on an account the pickers leave out reads as
 * the picker being wrong.
 */
function drawSubState(sub, state, dot) {
  const isEmail = typeof sub.email === 'string' && sub.email.includes('@');
  const off = sub.connected && sub.enabled === false;
  if (off) {
    state.textContent = `Disabled · not offered in Chat${isEmail ? ` · ${sub.email}` : ''}`;
  } else if (sub.connected) {
    state.textContent = isEmail ? `Connected · ${sub.email}` : 'Connected';
  } else {
    state.textContent = 'Not connected';
  }
  // What the agent says beside it (D518): the program's version for a
  // subscription a program on this PC signs in, and a note such as agy's
  // "still signed in" after Sign out.
  if (typeof sub.version === 'string' && sub.version) state.textContent += ` · ${sub.version}`;
  if (typeof sub.note === 'string' && sub.note) state.textContent += ` · ${sub.note}`;
  state.dataset.tone = sub.connected && !off ? 'ok' : 'muted';
  dot.dataset.tone = sub.built && sub.connected && !off ? 'ok' : 'muted';
  dot.title = !sub.built || !sub.connected ? 'Not signed in' : (off ? 'Signed in, disabled' : 'Signed in');
}

/** What Update did (D519): the version before and after, or that it was current. */
function subUpdateNote(done = {}) {
  if (done.updated) return `Updated: ${done.before ?? 'unknown'} → ${done.after}`;
  return `Already up to date${done.after ? ` (${done.after})` : ''}`;
}

/**
 * What a Codex or Claude card says of its User-Agent (D535): the header sent,
 * where it came from, and, when the account's record outranks a value stated
 * in config.json, that the stated one is not what goes out and why.
 */
function subUserAgentLines(sub) {
  const ua = sub?.userAgent;
  if (!ua || typeof ua !== 'object') return [];
  const type = sub.type || sub.id;
  const whence = (s) => ({
    record: `from .aida/subs/${sub.id}.json, written at sign-in and Refresh`,
    config: `from config.json (subs.${type}.${s.field})`,
    client: 'worked out from the client installed on this PC',
    floor: 'AIDA’s built-in default',
  })[s.from] ?? '';
  const lines = [];
  for (const [leg, name] of [['api', 'User-Agent'], ['auth', 'Sign-in User-Agent']]) {
    const s = ua[leg];
    if (!s?.value) continue;
    lines.push({ text: `${name}: ${s.value}`, from: whence(s) });
    if (s.shadowed) {
      lines.push({
        text: `config.json’s subs.${type}.${s.field} (${s.shadowed}) is not sent: this account’s record has its own, which Refresh writes. Remove ${s.field} from .aida/subs/${sub.id}.json to send config’s.`,
        tone: 'warn',
      });
    }
  }
  return lines;
}

/**
 * What a card says when its login was copied from the app's own file by
 * Refetch (D539): one login in two places, so a renewal on either side can
 * sign the other out.
 */
function subSharedLine(sub) {
  if (!sub?.connected || typeof sub.sharedWith !== 'string' || !sub.sharedWith) return '';
  const app = (sub.type || sub.id) === 'claude' ? 'Claude Code' : 'the Codex app';
  return `Signed in with ${app}’s login, copied from ${sub.sharedWith} by Refetch. The two share it, so a renewal on either side can sign the other out. To give AIDA its own, Sign out here, then Connect.`;
}

/** The lines of `subUserAgentLines`, drawn under the card's state (D535). */
function subUserAgentRow(sub) {
  const lines = subUserAgentLines(sub);
  if (!lines.length) return null;
  const row = document.createElement('div');
  row.className = 'sub-ua';
  for (const line of lines) {
    const div = document.createElement('div');
    div.textContent = line.from ? `${line.text} · ${line.from}` : line.text;
    if (line.tone) div.dataset.tone = line.tone;
    row.append(div);
  }
  return row;
}

/**
 * The installer line for a program that is not on this PC, with Copy (D519)
 * and Run (D552): Run opens it in PowerShell (Terminal on a Mac) on this PC,
 * in normal mode, the window left open; then Connect once it has finished.
 */
function subInstallHint(sub) {
  const row = document.createElement('div');
  row.className = 'sub-install';
  const label = document.createElement('span');
  label.textContent = `Install in ${sub.install.shell ?? 'a terminal'}:`;
  const code = document.createElement('code');
  code.textContent = sub.install.command;
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'secondary sub-btn sub-install-copy';
  copy.textContent = 'Copy';
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(sub.install.command);
      copy.textContent = 'Copied';
    } catch {
      copy.textContent = 'Copy failed';
    }
    setTimeout(() => { copy.textContent = 'Copy'; }, 1500);
  });
  const run = document.createElement('button');
  run.type = 'button';
  run.className = 'secondary sub-btn sub-install-run';
  run.textContent = 'Run';
  run.title = `Open ${sub.install.shell ?? 'a terminal'} on this PC and run this line, in normal mode. When it has finished, press Connect.`;
  run.addEventListener('click', async () => {
    run.disabled = true;
    const res = await send(MSG.SUB_INSTALL, { id: sub.id });
    run.disabled = false;
    if (!res.ok) {
      notice(`Could not run the installer: ${explainReply(res)}`);
      return;
    }
    run.textContent = 'Opened';
    setTimeout(() => { run.textContent = 'Run'; }, 2500);
    notice(`The installer is running in ${sub.install.shell ?? 'a terminal'} on this PC. When it has finished, press Connect.`);
  });
  row.append(label, code, copy, run);
  return row;
}

/** One subscription's collapsible: connect/sign-out, and its models + quota. */
function subCard(sub, { saved = false, first = null } = {}) {
  const card = document.createElement('details');
  card.className = 'sub-card';
  card.dataset.sub = sub.id;

  // Open or shut as it was left. `setAttribute` rather than a `.open =` write,
  // which the Flow policy-card test counts across the whole file.
  const startOpen = subStartsOpen(sub);
  if (startOpen) card.setAttribute('open', '');

  // Every card, including a placeholder and a signed-out one — those are the
  // two that return early below, and they fold like any other.
  let folded = startOpen;
  card.addEventListener('toggle', () => {
    // `toggle` is queued rather than dispatched, so the attribute set above
    // arrives here as an event too. Only a real change is worth a write.
    if (card.open === folded) return;
    folded = card.open;
    subFolds.set(sub.id, card.open);
    send(MSG.SUB_SET_EXPANDED, { id: sub.id, expanded: card.open });
  });

  const summary = document.createElement('summary');
  // Signed in or not, at a glance and without reading. Green only for a live
  // connection; a subscription that is merely *built* is grey like one that is
  // signed out, because "exists" and "usable" are the distinction the dot is
  // there to draw.
  const dot = document.createElement('span');
  dot.className = 'sub-dot';
  dot.dataset.tone = 'muted';
  dot.title = 'Not signed in';
  const title = document.createElement('span');
  title.className = 'sub-title';
  // `#m1`, `#m2` once there are two of a type (D344), as the picker says them.
  title.textContent = subName(sub);

  const state = document.createElement('span');
  state.className = 'sub-state';
  if (!sub.built) {
    state.textContent = 'Not built yet';
    state.dataset.tone = 'muted';
  } else {
    drawSubState(sub, state, dot);
  }

  // The dot trails the name rather than leading it: it is a note *about* the
  // subscription, and a marker in front of the label pushes every title in the
  // list off the same left edge as the caret above it.
  summary.append(title, dot);
  card.append(summary);

  // A placeholder is a claim about the future, not a control — disabled, and it
  // does not open onto an empty body.
  if (!sub.built) {
    card.classList.add('is-placeholder');
    summary.append(state);
    const note = document.createElement('div');
    note.className = 'sub-body models-note';
    note.textContent = 'Not built yet. This subscription is named so the tab says what is coming.';
    card.append(note);
    return card;
  }

  const bodyWrap = document.createElement('div');
  bodyWrap.className = 'sub-body';

  const actions = document.createElement('div');
  actions.className = 'sub-actions';

  if (sub.connected) {
    // Appeal (D510): the form a suspended account is appealed through, for a
    // subscription that has one, just before Sign out. A button since D511,
    // opening the form in a tab the way Connect opens a sign-in; it lives in
    // the `<summary>`, so the click is kept from folding the card.
    if (sub.appealUrl) {
      const appeal = document.createElement('button');
      appeal.type = 'button';
      appeal.className = 'secondary sub-btn sub-appeal';
      appeal.textContent = 'Appeal';
      appeal.title = `Appeal a suspension of ${subName(sub)}`;
      appeal.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        chrome.tabs.create({ url: sub.appealUrl });
      });
      actions.append(appeal);
    }
    // Add account is not here: it is one button in the Subscriptions head,
    // which asks which subscription (D348).
    const out = document.createElement('button');
    out.type = 'button';
    out.className = 'secondary danger sub-btn';
    out.textContent = 'Sign out';
    // An account past the first is removed with its sign-in (D344).
    if (sub.type && sub.id !== sub.type) out.title = `Sign out and remove ${sub.handle}`;
    out.addEventListener('click', async (e) => {
      e.preventDefault();
      // The button lives in the `<summary>` now, where a click would otherwise
      // fold the card up underneath the thing being pressed.
      e.stopPropagation();
      out.disabled = true;
      const res = await send(MSG.SUB_LOGOUT, { id: sub.id });
      if (!res.ok) { showError(detail, `Could not sign out: ${explainReply(res)}`); out.disabled = false; return; }
      loadSubs();
      // The models go with the connection — drop them from the Chat picker too.
      loadProviders();
    });
    actions.append(out);
  } else {
    const connect = document.createElement('button');
    connect.type = 'button';
    connect.className = 'sub-btn';
    connect.textContent = 'Connect';
    connect.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      // A failure to start sign-in belongs in the body, which is also where the
      // card is opened to show it.
      card.setAttribute('open', '');
      connectSub(sub.id, connect, detail);
    });
    actions.append(connect);
  }
  // Enabled (D496): whether this account is offered in the model pickers.
  // Outside `.sub-actions`, which the web panel hides with the sign-ins — this
  // is not one. A checkbox in a label is interactive content, so pressing it
  // does not fold the card; the click is only kept from reaching the card.
  if (sub.connected) {
    const toggle = document.createElement('label');
    toggle.className = 'sub-enabled';
    toggle.title = 'Offer this account’s models in Chat, Agents and the Scheduler';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = sub.enabled !== false;
    // Locked (D511): shown off and greyed, since the agent refuses to switch
    // it on.
    if (sub.locked) {
      box.disabled = true;
      toggle.title = `${sub.label} is switched off in AIDA`;
    }
    toggle.append(box, document.createTextNode('Enabled'));
    toggle.addEventListener('click', (e) => e.stopPropagation());
    box.addEventListener('change', async () => {
      const enabled = box.checked;
      box.disabled = true;
      const res = await send(MSG.SUB_SET_ENABLED, { id: sub.id, enabled });
      box.disabled = false;
      if (!res.ok) {
        box.checked = !enabled;
        showError(detail, `Could not ${enabled ? 'enable' : 'disable'} ${subName(sub)}: ${explainReply(res)}`);
        return;
      }
      drawSubState({ ...sub, enabled }, state, dot);
      loadProviders();
    });
    summary.append(toggle);
  }
  // The action sits in the header and the state in the body — swapped, so the
  // one control a subscription has is reachable without opening the card, and
  // the account it is signed in as has room to be read where it is not
  // competing with the title for the same line.
  summary.append(actions);

  // The state line, and beside it the one thing about this card that goes stale
  // on its own. A quota is spent by every turn — including turns spent from
  // another window, or by a `/chat` call that never touched this panel — so the
  // bars below are a reading from whenever the card was opened, and there was
  // no way to take a new one short of collapsing the card and reopening it.
  const status = document.createElement('div');
  status.className = 'sub-status';
  status.append(state);

  // Signed in or not: on a signed-out card, Refresh is how a hand-placed saved
  // file is noticed, and Refetch is how a CLI's sign-in is brought in.
  {
    const refresh = document.createElement('button');
    refresh.type = 'button';
    refresh.className = 'secondary sub-btn sub-refresh';
    refresh.textContent = 'Refresh';
    refresh.title = 'Reload the token, the model list and the quota from the subscription’s saved file';
    refresh.addEventListener('click', async () => {
      refresh.disabled = true;
      refresh.textContent = 'Refreshing…';
      try {
        await flushSubModels();
        // 0. Drop the token the agent holds in memory, so what follows — and
        // every request after — reads the saved file's token again. Its answer
        // is not waited on for anything but order; a failure shows below.
        await send(MSG.SUB_RELOAD, { id: sub.id });
        // 1. Re-read subscription status and update email / account state line
        const subsRes = await send(MSG.SUBS);
        let connected = sub.connected;
        if (subsRes.ok) {
          const freshSub = subsRes.data?.subs?.find((s) => s.id === sub.id);
          // Signed in or out since this card was drawn: the card's whole shape
          // changes (Sign out or Connect, models, quota), so the list is drawn
          // again rather than this card patched.
          if (freshSub && freshSub.connected !== sub.connected) {
            loadSubs({ saved: true });
            loadProviders();
            return;
          }
          if (freshSub) {
            connected = freshSub.connected;
            drawSubState(freshSub, state, dot);
          }
        }
        // 2. Re-read the models from the saved file, and the quota. The pending
        // tick was flushed above, so the boxes redraw from what was just saved.
        // Both are a signed-in read: a signed-out card has neither.
        if (!connected) return;
        detail.dataset.loaded = '1';
        await renderSubDetail(detail, quota, sub.id, { saved: true });
      } finally {
        refresh.textContent = 'Refresh';
        refresh.disabled = false;
      }
    });

    // A reasoning-effort dropdown used to sit here, beside Refresh. It set one
    // rung for the whole subscription while Chat's control sets the rung this
    // *conversation* runs at, so two controls disagreed about one question and
    // the one on this tab was the one that did not apply to what you were
    // typing. Effort is chosen in Chat now; what is stored here still seeds a
    // conversation that has never chosen.
    status.append(refresh);
    // The button the others go before: Update when there is one (D559), so it sits left of Refresh.
    let lead = refresh;

    // Update (D519): the program a subscription runs on this PC (`agy`),
    // updated by its own updater. Signed in or not — an `agy` too old to
    // sign in is one reason to press it.
    if (sub.updatable) {
      const update = document.createElement('button');
      update.type = 'button';
      update.className = 'secondary sub-btn sub-update';
      update.textContent = 'Update';
      update.title = `Update ${sub.version || 'the program'} with its own updater`;
      update.addEventListener('click', async () => {
        update.disabled = true;
        update.textContent = 'Updating…';
        showError(note, '');
        note.textContent = '';
        try {
          const res = await send(MSG.SUB_UPDATE, { id: sub.id });
          if (!res.ok) {
            showError(note, `Could not update: ${explainReply(res)}`);
            return;
          }
          note.textContent = subUpdateNote(res.data);
          note.dataset.tone = 'ok';
          const subsRes = await send(MSG.SUBS);
          const freshSub = subsRes.ok ? subsRes.data?.subs?.find((s) => s.id === sub.id) : null;
          if (freshSub) drawSubState(freshSub, state, dot);
        } finally {
          update.textContent = 'Update';
          update.disabled = false;
        }
      });
      // Before Refresh (D559): [Update] [Refresh], Refresh at the end as on every card.
      status.insertBefore(update, refresh);
      lead = update;
    }

    // Refetch: the one way tokens come in from the CLI's own file now — the
    // saved file is the only source otherwise. On a Mac, Claude Code's is its
    // Keychain entry, and `cliFile` names that instead (D492). Then the Refresh above, so the
    // card and the agent both read what was copied.
    if (sub.cliFile) {
      const refetch = document.createElement('button');
      refetch.type = 'button';
      refetch.className = 'secondary sub-btn sub-refetch';
      refetch.textContent = 'Refetch';
      refetch.title = `Copy the tokens from ${sub.cliFile} into this subscription, when it is signed in as the same account`;
      // No CLI on this machine: the button stays, greyed, so the reason is
      // there to read. `false` only, so an agent that does not say keeps it.
      if (sub.cliFileFound === false) {
        refetch.disabled = true;
        refetch.title = `${sub.cliFile} is not on this machine`;
      }
      refetch.addEventListener('click', async () => {
        refetch.disabled = true;
        refetch.textContent = 'Refetching…';
        try {
          const res = await send(MSG.SUB_REFETCH, { id: sub.id });
          note.textContent = res.ok
            ? subRefetchNote(res.data)
            : `Refetch failed: ${explainReply(res)}`;
          note.dataset.tone = res.ok ? 'ok' : 'bad';
          if (res.ok) refresh.click();
        } finally {
          refetch.textContent = 'Refetch';
          refetch.disabled = false;
        }
      });
      status.insertBefore(refetch, lead);
    } else if (sub.connected && sub.type && sub.id !== sub.type && first?.connected) {
      // Swap (D491): where Refetch sits on `#m1`. Refetch copies into `#m1`
      // alone, so this is how another account becomes the one it copies into.
      const swap = document.createElement('button');
      swap.type = 'button';
      swap.className = 'secondary sub-btn sub-swap';
      swap.textContent = 'Swap';
      swap.title = `Swap this account with ${sub.label} #m1`;
      // Asked by a second press rather than a dialog: the first says what the
      // swap does to the conversations on each, and arms the button for a while.
      let armed = null;
      const disarm = () => {
        clearTimeout(armed);
        armed = null;
        swap.textContent = 'Swap';
      };
      swap.addEventListener('click', async () => {
        if (!armed) {
          showError(note, '');
          note.textContent = subSwapQuestion(sub, first);
          note.dataset.tone = '';
          swap.textContent = 'Confirm swap';
          armed = setTimeout(() => { disarm(); note.textContent = ''; }, SUB_SWAP_ARM_MS);
          return;
        }
        disarm();
        swap.disabled = true;
        swap.textContent = 'Swapping…';
        try {
          const res = await send(MSG.SUB_SWAP, { id: sub.id });
          if (!res.ok) {
            showError(note, `Could not swap: ${explainReply(res)}`);
            return;
          }
          subSwapNote = subSwappedNote(sub, res.data);
          loadSubs({ saved: true });
          loadProviders();
        } finally {
          swap.textContent = 'Swap';
          swap.disabled = false;
        }
      });
      status.insertBefore(swap, lead);
    }
  }
  const note = document.createElement('div');
  note.className = 'sub-note';
  // What a Swap from another card did, said on `#m1`'s, once.
  if (subSwapNote?.id === sub.id) {
    note.textContent = subSwapNote.text;
    note.dataset.tone = 'ok';
    subSwapNote = null;
  }
  bodyWrap.append(status, note);
  // A login shared with the app it was copied from (D539).
  const shared = subSharedLine(sub);
  if (shared) {
    const line = document.createElement('div');
    line.className = 'sub-shared';
    line.textContent = shared;
    bodyWrap.append(line);
  }
  // Which User-Agent goes out, and from where (D535).
  const uaRow = subUserAgentRow(sub);
  if (uaRow) bodyWrap.append(uaRow);
  // Not installed (D519): Google's installer line for this system, to copy and
  // run. AIDA never runs it.
  if (sub.install?.command) bodyWrap.append(subInstallHint(sub));

  const detail = document.createElement('div');
  detail.className = 'sub-detail';
  const quota = document.createElement('div');
  quota.className = 'sub-quota';
  // Quota above the model list: it is what is left of the subscription, which
  // is the fact the card is opened for, and it now sits directly under the
  // button that re-reads it. The checkboxes are a setting — changed once and
  // then scrolled past — so they take the lower half rather than pushing the
  // bars below the fold on a subscription with ~28 of them.
  bodyWrap.append(quota, detail);
  card.append(bodyWrap);

  // The models and quota are a network round trip, so they load once — the
  // first time the card is open — rather than on every list paint.
  const loadDetail = (opts = {}) => {
    if (detail.dataset.loaded) return;
    detail.dataset.loaded = '1';
    renderSubDetail(detail, quota, sub.id, opts).catch((err) => showError(detail, String(err?.message ?? err)));
  };

  // A card that is painted open has a body to fill straight away. Still gated on
  // `connected`, because the models and the quota are a signed-in read: a
  // signed-out card left open shows its state line and its Connect button, and
  // asking for either would only put a 409 under them.
  // Painted by the Subs tab's Refresh, it reads the saved file like the card's
  // own Refresh does.
  if (startOpen && sub.connected) loadDetail({ saved });
  card.addEventListener('toggle', () => { if (card.open) loadDetail(); });

  return card;
}

/**
 * Begin sign-in: open the provider's consent page, then poll until it lands.
 *
 * The agent hands back the consent URL rather than opening it, so it opens in
 * the user's own browser through the extension. The callback is caught by the
 * agent's own server, so the panel cannot see it directly — it polls `/subs`
 * until `connected` flips, the same shape the launcher uses against `/health`.
 */
async function connectSub(id, button, errorTarget = null, { add = false } = {}) {
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Opening sign-in…';
  // Add account (D344) asks the agent for the next `#mN` and waits on that.
  const res = await send(add ? MSG.SUB_ADD_ACCOUNT : MSG.SUB_LOGIN, { id });
  if (!res.ok) {
    // Into the body, never beside the button: the button sits in the `<summary>`
    // now, and a wrapped error message on that line would push the title and the
    // control apart — or be clipped by a card the user has folded shut.
    showError(errorTarget ?? button.parentElement, `Could not start sign-in: ${explainReply(res)}`);
    button.disabled = false;
    button.textContent = label;
    return;
  }
  const waitFor = add ? res.data?.account ?? id : id;
  if (res.data?.connected) {
    loadSubs();
    loadProviders();
    return;
  }
  if (res.data?.authUrl) {
    chrome.tabs.create({ url: res.data.authUrl });
    button.textContent = add && res.data?.handle ? `Waiting for ${res.data.handle} sign-in…` : 'Waiting for sign-in…';
    // The wait is up to three minutes, on something that happens in a different
    // tab and may never happen at all — a consent screen closed, an account
    // picker walked away from. Without this the card says "Waiting for sign-in…"
    // with nothing to press until the deadline runs out.
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'secondary sub-btn sub-cancel';
    cancel.textContent = 'Cancel';
    cancel.title = 'Stop waiting for this sign-in';
    cancel.addEventListener('click', (e) => {
      e.preventDefault();
      // The buttons live in the `<summary>`, where a click folds the card shut
      // underneath the thing being pressed.
      e.stopPropagation();
      cancelSubPoll();
      cancel.remove();
      button.disabled = false;
      button.textContent = label;
    });
    // Beside Connect rather than replacing it, so what is being cancelled stays
    // legible: the disabled "Waiting for sign-in…" is the sentence, and this is
    // the way out of it. Into the action row, which is where Connect already is.
    button.parentElement.append(cancel);
    pollSubs(waitFor);
  }
}

/**
 * Stop waiting for a sign-in.
 *
 * Panel-side only, and deliberately: the consent page is open in the user's own
 * tab and the agent holds no pending state for it — the callback route takes a
 * code whenever one arrives. So this drops the *watch*, not the sign-in, and
 * the tab is left alone rather than closed out from under a half-typed
 * password. Finishing it there still connects the subscription; the panel finds
 * out on its next refresh instead of the moment it lands.
 */
function cancelSubPoll() {
  if (!subsPoll) return;
  clearTimeout(subsPoll.timer);
  subsPoll = null;
}

/**
 * Poll `/subs` until the named subscription connects, or a couple of minutes
 * pass.
 *
 * Fixed cap so a sign-in the user abandoned in the browser does not leave the
 * panel polling forever. The tab is redrawn the moment it connects.
 */
function pollSubs(id) {
  if (subsPoll) return;
  const poll = { id, timer: null };
  subsPoll = poll;
  const deadline = Date.now() + 180_000;
  const tick = async () => {
    // Cancelled while this tick was queued.
    if (subsPoll !== poll) return;
    if (Date.now() > deadline) { subsPoll = null; loadSubs(); return; }
    const res = await send(MSG.SUBS);
    // And cancelled while the request was out, which is the window a plain flag
    // could not see: the reply lands after Cancel, and a redraw here would put
    // the card back into the state the person just left.
    if (subsPoll !== poll) return;
    const found = res.ok ? res.data.subs.find((s) => s.id === id) : null;
    if (found?.connected) { subsPoll = null; loadSubs(); loadProviders(); return; }
    poll.timer = setTimeout(tick, 2_000);
  };
  poll.timer = setTimeout(tick, 2_000);
}

/** Who is who before a Swap, and what it does to the conversations on each (D491). */
function subSwapQuestion(sub, first) {
  // An account with no address on record is named by where it is now.
  const who = (s, handle) => (typeof s?.email === 'string' && s.email.includes('@') ? s.email : `${handle}’s account`);
  const mine = who(sub, sub.handle);
  const theirs = who(first, '#m1');
  return `Swap ${sub.label} ${sub.handle} (${mine}) with #m1 (${theirs})? `
    + `Conversations on #m1 will then run as ${mine}, and those on ${sub.handle} as ${theirs}. Press Confirm swap to go ahead.`;
}

/** How long Swap waits for its second press. */
const SUB_SWAP_ARM_MS = 8_000;

/** The line a card shows once the list is drawn again after a Swap. */
function subSwappedNote(sub, data) {
  const who = (s, was) => (typeof s?.email === 'string' && s.email.includes('@') ? s.email : `the account that was ${was}`);
  return { id: sub.type, text: `Swapped: #m1 is now ${who(data?.first, sub.handle)}, ${sub.handle} is ${who(data?.second, '#m1')}.` };
}

/** Set by a Swap, shown once on `#m1`'s card when the list is drawn again. */
let subSwapNote = null;

/** What a Refetch did, in a line: which tokens changed, by name only. */
function subRefetchNote({ from, created, changed } = {}) {
  if (created) return `Signed in from ${from}.`;
  const names = { accessToken: 'access token', refreshToken: 'refresh token', expiresAt: 'expiry', accountId: 'account', email: 'email', subscriptionType: 'plan' };
  const list = (changed ?? []).map((k) => names[k] ?? k);
  return list.length ? `Copied from ${from}: ${list.join(', ')}.` : `Already the same as ${from}.`;
}

/** Draw the subscription list from `/subs`; `saved` is a Refresh (see `renderSubDetail`). */
async function loadSubs({ saved = false } = {}) {
  const list = el('subsList');
  if (!list) return;
  if (!list.childElementCount) list.textContent = 'Loading subscriptions…';

  const res = await send(MSG.SUBS);
  if (!res.ok) {
    showError(list, `Could not load subscriptions: ${explainReply(res)}`);
    return;
  }

  // Which cards are open is no longer scraped off the DOM about to be thrown
  // away: `subCard` paints each one from the stored fold, so a redraw lands on
  // the same shape the person left — this time across a reopened panel too, not
  // only across this paint.
  list.innerHTML = '';
  // An account past the first is drawn knowing `#m1` — its type's id — which
  // its Swap needs signed in.
  const byId = new Map(res.data.subs.map((s) => [s.id, s]));
  for (const sub of res.data.subs) list.append(subCard(sub, { saved, first: byId.get(sub.type) ?? null }));
  subsShown = res.data.subs;
  renderSubsAdd();
}

/**
 * Add account, in the Subscriptions head (D348).
 *
 * One button for every subscription, since the head is shared: it opens a
 * menu of the subscriptions whose first account is signed in, each with how
 * many accounts it has, and the one picked runs the same sign-in a card's own
 * button used to (D344). A subscription at the limit is listed, greyed. The
 * menu every time, even with one choice, so which subscription the account is
 * going into is seen before a browser page opens.
 *
 * Hidden in the web panel with the other sign-ins (panel.css, D247).
 */
const SUB_MAX_ACCOUNTS = 9;
/** The subscriptions last drawn, for the menu. */
let subsShown = [];

/**
 * Every subscription's first account, signed in or not (D496): the menu lists
 * all of them and greys the ones that cannot take another, with why. `#m1` is
 * only ever signed in with Connect on its own card; Add account starts at `#m2`.
 */
function subsToAdd(subs) {
  // Not a one-sign-in subscription (`agy`, D512): it can never take another.
  return (subs ?? []).filter((s) => s.built && (!s.type || s.id === s.type) && !s.singleAccount);
}

/** Why a subscription cannot take another account now, or null when it can. */
function subAddBlocked(sub) {
  if (!sub.connected) return 'Sign in to #m1 on its card first';
  if (!sub.next) return 'full';
  return null;
}

/** The menu line's caption: the accounts it has, and the one picking it adds. */
function subAddCaption(sub, subs) {
  // Counted from the signed-in cards, so a signed-out `#m1` beside a `#m2`
  // reads 1 of 9, not 2.
  const handles = (subs ?? [])
    .filter((s) => (s.type ?? s.id) === sub.id && s.connected && s.handle)
    .map((s) => s.handle);
  const blocked = subAddBlocked(sub);
  return [
    handles.length ? handles.join(' · ') : null,
    blocked ?? `Adds ${sub.next.handle}`,
    `${handles.length} of ${SUB_MAX_ACCOUNTS} accounts`,
  ].filter(Boolean).join(' — ');
}

/**
 * The head button as the list now stands. Left alone mid sign-in, when it is
 * the "Waiting for sign-in…" line with its Cancel; the redraw that ends the
 * wait (signed in, or out of time) is what puts it back.
 */
function renderSubsAdd() {
  const button = el('subsAddAccount');
  if (!button || subsPoll) return;
  for (const cancel of button.parentElement?.querySelectorAll('.sub-cancel') ?? []) cancel.remove();
  button.textContent = 'Add account';
  const ready = subsToAdd(subsShown).length > 0;
  button.disabled = !ready;
  button.setAttribute('aria-label', 'Sign another account, #m2 and up, into a subscription');
}

function setSubsAddMenu(open) {
  const menu = el('subsAddMenu');
  const button = el('subsAddAccount');
  if (!menu || !button) return;
  if (open) {
    menu.replaceChildren(...subsToAdd(subsShown).map((sub) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'attach-option';
      item.setAttribute('role', 'menuitem');
      item.textContent = sub.label;
      const caption = document.createElement('span');
      caption.textContent = subAddCaption(sub, subsShown);
      item.append(caption);
      item.disabled = subAddBlocked(sub) !== null;
      item.addEventListener('click', (event) => {
        event.stopPropagation();
        setSubsAddMenu(false);
        addSubAccount(sub);
      });
      return item;
    }));
  }
  menu.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
  if (!open) return;
  // Under the button, right edges together: it sits at the head's right end.
  const box = button.getBoundingClientRect();
  menu.style.top = `${box.bottom + 6}px`;
  menu.style.right = `${Math.max(8, window.innerWidth - box.right)}px`;
}

/** Start the sign-in for another account of `sub`; a failure goes into its card. */
function addSubAccount(sub) {
  const card = el('subsList')?.querySelector(`.sub-card[data-sub="${sub.id}"]`);
  // Opened, so a failure written into its body is seen.
  card?.setAttribute('open', '');
  connectSub(sub.id, el('subsAddAccount'), card?.querySelector('.sub-note') ?? el('subsList'), { add: true });
}

el('subsAddAccount')?.addEventListener('click', (event) => {
  event.stopPropagation();
  setSubsAddMenu(el('subsAddMenu')?.hidden !== false);
});
// Anywhere else closes it, and Escape: as the Attach menu.
document.addEventListener('click', (event) => {
  if (el('subsAddMenu')?.hidden === false && !el('subsAddMenu').contains(event.target)) setSubsAddMenu(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && el('subsAddMenu')?.hidden === false) setSubsAddMenu(false);
});

/**
 * Which source the Models view is showing: subscriptions, hosted APIs, local
 * weights, or relay sites. Purely a view switch — the other three were already
 * fetched when the view opened, so this stays instant; Subs loads on first show.
 *
 * `remember` is false only for the load that *applies* what was remembered,
 * which would otherwise write back the value it just read.
 */
function setModelsSource(source, { remember = true } = {}) {
  // The Web source is relay sites, hidden in the web panel; a remembered 'web'
  // from the extension lands on Subs rather than on an empty view.
  if (WEB_PANEL && source === 'web') source = 'subs';
  modelsSource = source;
  if (remember) send(MSG.SET_MODELS_TAB, { tab: source });
  for (const [id, name] of [
    ['modelsWebBtn', 'web'],
    ['modelsLocalBtn', 'local'],
    ['modelsApiBtn', 'api'],
    ['modelsSubsBtn', 'subs'],
    ['modelsKeysBtn', 'keys'],
  ]) {
    const selected = name === source;
    el(id)?.classList.toggle('active', selected);
    el(id)?.setAttribute('aria-selected', String(selected));
  }
  el('modelsWebSource').hidden = source !== 'web';
  el('modelsLocalSource').hidden = source !== 'local';
  el('modelsApiSource').hidden = source !== 'api';
  el('modelsSubsSource').hidden = source !== 'subs';
  if (el('modelsKeysSource')) el('modelsKeysSource').hidden = source !== 'keys';
  // The subscription list is fetched lazily, the first time the tab is shown —
  // the other three sources were already loaded when the view opened, but a
  // subscription means a network round trip the panel should not make until
  // someone asks for it.
  if (source === 'subs') loadSubs();
  if (source === 'keys') loadKeys();
}

/**
 * Open the Models view on the tab it was last left on.
 *
 * Read from the agent rather than `chrome.storage`, for the reason the
 * subscription folds are: one agent is looked at through several windows and
 * more than one browser profile, and a tab that springs back in the second
 * window is not remembered at all. A failed read is not worth a message — the
 * strip stays where the markup put it.
 */
async function loadModelsTab() {
  const res = await send(MSG.PANEL_STATE);
  const tab = res.ok ? res.data?.modelsTab : null;
  if (typeof tab === 'string' && tab !== modelsSource) setModelsSource(tab, { remember: false });
  else if (modelsSource === 'subs') loadSubs();
  else if (modelsSource === 'keys') loadKeys();
}

el('relayBtn')?.addEventListener('click', () => setView('relay'));
el('flowBtn')?.addEventListener('click', () => setView('flow'));
el('modelsBtn')?.addEventListener('click', () => setView('models'));
el('chatBtn')?.addEventListener('click', () => setView('chat'));
el('manageBtn')?.addEventListener('click', () => setView('manage'));
el('modelsRefresh')?.addEventListener('click', () => {
  if (!WEB_PANEL) refreshRelaySites();
  // A tick still on its debounce is saved first, or the redraw would undo it.
  if (modelsSource === 'subs') flushSubModels().then(() => loadSubs({ saved: true }));
  if (modelsSource === 'keys') flushKeyModels().then(() => loadKeys());
  loadProviders();
});
el('modelsWebBtn')?.addEventListener('click', () => setModelsSource('web'));
el('modelsLocalBtn')?.addEventListener('click', () => setModelsSource('local'));
el('modelsApiBtn')?.addEventListener('click', () => setModelsSource('api'));
el('modelsSubsBtn')?.addEventListener('click', () => setModelsSource('subs'));
el('modelsKeysBtn')?.addEventListener('click', () => setModelsSource('keys'));

/* ---------- Models → Keys: OpenAI Platform keys (D379) ---------- */

/** Which key cards are open, for this panel's life: a redraw keeps them as they were. */
const keyFolds = new Map();
/** What each card's model search holds, so a redraw after a tick keeps it. */
const keySearches = new Map();
/** Which type each card's list is narrowed to (D388), kept as its search is. */
const keyKinds = new Map();

/** "just now", "5 min ago", "3 h ago", "2 d ago". */
function sinceText(ms, now = Date.now()) {
  if (!Number.isFinite(ms)) return 'never';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

async function loadKeys() {
  const list = el('keysList');
  if (!list) return;
  if (!list.childElementCount) list.textContent = 'Loading keys…';
  const res = await send(MSG.KEYS);
  if (!res.ok) {
    showError(list, `Could not load keys: ${explainReply(res)}`);
    return;
  }
  renderKeys(res.data?.keys ?? []);
}

function renderKeys(keys) {
  const list = el('keysList');
  if (!list) return;
  list.innerHTML = '';
  if (!keys.length) {
    const empty = document.createElement('div');
    empty.className = 'models-note';
    empty.textContent = 'No keys yet. Add an OpenAI or Google AI Studio key to use its account’s credits in Chat.';
    list.append(empty);
    return;
  }
  // One group per vendor, in a fixed order, each under its name (D380).
  for (const [vendor, title] of KEY_VENDORS) {
    const mine = keys.filter((k) => (k.vendor ?? 'openai') === vendor);
    if (!mine.length) continue;
    const head = document.createElement('div');
    head.className = 'keys-group-head';
    head.textContent = title;
    describeControl(head, KEY_VENDOR_NOTES[vendor], 'down-left');
    list.append(head);
    for (const key of mine) list.append(keyCard(key));
  }
}

/** The vendors on Model → Keys, in the order their groups are drawn. */
const KEY_VENDORS = [['openai', 'OpenAI (Codex)'], ['google', 'Google AI Studio (Gemini)'], ['openrouter', 'OpenRouter']];

/** A vendor as a key card says it. */
function keyVendorName(vendor) {
  return { google: 'Google', openrouter: 'OpenRouter' }[vendor] ?? 'OpenAI';
}

/** What a vendor's key looks like, for the field it is pasted into. */
function keySecretShape(vendor) {
  return { google: 'AIza… or AQ.…', openrouter: 'sk-or-v1-…' }[vendor] ?? 'sk-…';
}

/** What each vendor's heading on Model → Keys says on hover. */
const KEY_VENDOR_NOTES = {
  openai: 'Keys from platform.openai.com. Turns go to OpenAI’s API and are billed to the key’s organization, not a ChatGPT plan.',
  google: 'Keys from aistudio.google.com. Turns go to the Gemini API and are billed to the key’s Cloud project, not a Google One plan.',
  openrouter: 'Keys from openrouter.ai. A ticked text model chats and a ticked picture model draws, both through OpenRouter, billed to the key’s OpenRouter credits.',
};

/**
 * A balloon.css description on a control or a remark: shown on hover, and
 * read as its name by a screen reader. Never on an input or a select, which
 * draw no `::after`; describe what holds them instead. Positions are the ones
 * balloon.css and `ui.css` define (`flow-ui.test.js` holds every one used).
 */
function describeControl(node, text, position = 'down') {
  node.setAttribute('aria-label', text);
  node.setAttribute('data-balloon-pos', position);
  return node;
}

/**
 * Which of a key's models a search shows: every word in the id, and only the
 * type chosen beside it, if one is (D388). Returns the words, so the list can
 * mark them.
 */
function keyModelMatches(models, query, kind = '') {
  const words = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const ofKind = kind ? models.filter((m) => m.kind === kind) : models;
  const shown = words.length ? ofKind.filter((m) => words.every((w) => `${m.id} ${m.kind} ${m.name ?? ''}`.toLowerCase().includes(w))) : ofKind;
  return { shown, words };
}

/**
 * The type filter's choices (D388): "All types", then each type the key lists,
 * most models first, each with its count — never a type with nothing in it.
 */
function keyKindChoices(models) {
  const counts = new Map();
  for (const m of models) counts.set(m.kind, (counts.get(m.kind) ?? 0) + 1);
  const kinds = [...counts].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
  return [['', `All types · ${models.length}`], ...kinds.map(([kind, n]) => [kind, `${kind} · ${n}`])];
}

/**
 * "4 of 112 ticked — 2 for Chat · 1 for pictures · 1 for speech", with how
 * many the search leaves. A ticked image or speech model is a chat's Settings
 * choice, not the Chat picker's (D385).
 */
function keyTickHead(chosen, models, shown) {
  const total = models.length;
  const count = { chat: 0, image: 0, speech: 0 };
  for (const m of models) {
    if (!chosen.has(m.id)) continue;
    count[m.kind === 'image' || m.kind === 'speech' ? m.kind : 'chat'] += 1;
  }
  const uses = [
    `${count.chat} for Chat`,
    count.image ? `${count.image} for pictures` : null,
    count.speech ? `${count.speech} for speech` : null,
  ].filter(Boolean).join(' · ');
  const base = `${chosen.size} of ${total} ticked${chosen.size ? ` — ${uses}` : ''}`;
  return shown < total ? `${base} · ${shown} match` : base;
}

/** Dollars as a price page prints them: $2.00, $0.075, never $0.1. */
function usd(n) {
  const decimals = (String(n).split('.')[1] ?? '').length;
  return `$${Number(n).toFixed(Math.max(2, decimals))}`;
}

/** "1 Dec 2026", from a page's 2026-12-01. */
function priceDay(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d} ${months[m - 1]} ${y}`;
}

/**
 * A model row's price, short (D384): what a turn through this key pays per 1M
 * tokens — the Fast price while Fast is on — or a picture's price by size.
 */
function keyPriceText(price, fast = false) {
  const rate = fast && price.fast ? { ...price, ...price.fast } : price;
  const parts = [];
  // The unit is said on the row, not left to the hover: "$2.00 in" alone
  // reads as two dollars a message.
  let unit = '';
  if (rate.perImage) {
    const [size, each] = Object.entries(rate.perImage).find(([s]) => s === '1K') ?? Object.entries(rate.perImage)[0];
    parts.push(`${usd(each)} a ${size} picture`);
  } else {
    parts.push(`${usd(rate.in)} in`);
    if (rate.cached != null) parts.push(`${usd(rate.cached)} cached`);
    // OpenRouter lists what writing the cache costs too (D416).
    if (rate.cacheWrite != null) parts.push(`${usd(rate.cacheWrite)} cache write`);
    if (rate.out != null) parts.push(`${usd(rate.out)} ${rate.picture && rate.pictureOut == null ? 'picture out' : 'out'}`);
    if (rate.pictureOut != null) parts.push(`${usd(rate.pictureOut)} picture out`);
    unit = ' per 1M tokens';
  }
  let text = `${parts.join(' · ')}${unit}`;
  if (fast) text = price.fast ? `Fast ${text}` : `${text} (no Fast price listed)`;
  if (price.billedAs) text += ` · billed as ${price.billedAs}`;
  if (price.next) text += ` · changes ${priceDay(price.next.from)}`;
  return text;
}

/** A model's window in full, and where it was read, for its row's hover (D387). */
function keyWindowTitle(m, source = null) {
  const said = (n) => Number(n).toLocaleString('en-US');
  const lines = [`Context window ${said(m.contextTokens)} tokens`];
  if (m.maxInputTokens) lines.push(`At most ${said(m.maxInputTokens)} tokens in`);
  if (m.maxOutputTokens) lines.push(`At most ${said(m.maxOutputTokens)} tokens out`);
  // What a turn through the key budgets (D541): the window, or the
  // long-prompt line where the price doubles past it.
  const budget = !source?.page ? ''
    : !m.budgetTokens ? ' A turn through this key budgets 128,000 tokens.'
      : m.budgetTokens < (m.maxInputTokens ?? m.contextTokens)
        ? ` A turn through this key budgets ${said(m.budgetTokens)} tokens, where OpenAI’s long-prompt price starts.`
        : ` A turn through this key budgets ${said(m.budgetTokens)} tokens.`;
  lines.push(source?.page
    ? `From OpenAI’s model pages, read ${priceDay(source.read)}.${budget}`
    : `From ${source?.from ?? 'Google'}’s model list for this key.`);
  return lines.join('\n');
}

/** Everything the page says about a model's price, for its row's hover (D384). */
function keyPriceTitle(price, source = null) {
  const lines = [];
  const rateLine = (label, rate) => {
    const bits = [`input ${usd(rate.in)}`];
    if (rate.cached != null) bits.push(`cached ${usd(rate.cached)}`);
    if (rate.out != null) bits.push(`${price.picture ? 'picture output' : 'output'} ${usd(rate.out)}`);
    if (rate.write30 != null) bits.push(`cache write ${usd(rate.write30)} (30 min) / ${usd(rate.write12h)} (12 h)`);
    if (rate.cacheWrite != null) bits.push(`cache write ${usd(rate.cacheWrite)}`);
    if (rate.pictureOut != null) bits.push(`picture output ${usd(rate.pictureOut)}`);
    lines.push(`${label}: ${bits.join(', ')} per 1M tokens`);
  };
  const sizes = (perImage) => Object.entries(perImage).map(([size, each]) => `${size} ${usd(each)}`).join(', ');
  if (price.billedAs) lines.push(`Now runs on ${price.billedAs}, and is billed at its rates.`);
  if (price.snapshotOf) lines.push(`A dated snapshot of ${price.snapshotOf}, priced as it.`);
  rateLine('Standard', price);
  if (price.long) rateLine(`Above ${Math.round(price.long.above / 1000)}K input tokens`, price.long);
  if (price.audioIn != null) lines.push(`Audio input ${usd(price.audioIn)}${price.audioCached != null ? `, cached ${usd(price.audioCached)}` : ''} per 1M tokens`);
  if (price.imageIn != null) lines.push(`Image input ${usd(price.imageIn)}, cached ${usd(price.imageCached)} per 1M tokens`);
  if (price.textOut != null) lines.push(`Text output ${usd(price.textOut)} per 1M tokens`);
  if (price.perImage) lines.push(`A picture: ${sizes(price.perImage)}`);
  if (price.storage != null) lines.push(`Cache storage ${usd(price.storage)} per 1M tokens an hour`);
  // OpenRouter's other lines (D416): each, not per token.
  if (price.imageTokenIn != null) lines.push(`Image tokens ${usd(price.imageTokenIn)} per 1M`);
  if (price.reasoning != null) lines.push(`Reasoning ${usd(price.reasoning)} per 1M tokens`);
  if (price.request != null) lines.push(`A request ${usd(price.request)}`);
  if (price.webSearch != null) lines.push(`A web search ${usd(price.webSearch)}`);
  if (source?.live) {
    // OpenRouter's own listing: no Fast tier to speak of.
  } else if (price.fast) {
    if (price.fast.perImage) lines.push(`Fast: input ${usd(price.fast.in)}, a picture ${sizes(price.fast.perImage)}`);
    else rateLine('Fast', price.fast);
    if (price.fast.long) rateLine(`Fast above ${Math.round(price.fast.long.above / 1000)}K`, price.fast.long);
  } else {
    lines.push('No Fast price listed.');
  }
  if (price.next) {
    const n = price.next;
    lines.push(`From ${priceDay(n.from)}: input ${usd(n.in)}${n.cached != null ? `, cached ${usd(n.cached)}` : ''}${n.out != null ? `, output ${usd(n.out)}` : ''}${n.fast ? `; Fast ${usd(n.fast.in)} in / ${usd(n.fast.out)} out` : ''}`);
  }
  if (price.reroute && !price.billedAs) lines.push(`From ${priceDay(price.reroute.from)} it runs on ${price.reroute.to}, billed at its rates.`);
  if (price.free === true) lines.push('On the free tier too, for a project with no billing.');
  if (price.free === false) lines.push('Not on the free tier.');
  if (price.note) lines.push(price.note);
  if (source) lines.push(`From ${source.page}, read ${priceDay(source.read)}.`);
  return lines.join('\n');
}

/** One key's card: its name, its state, its switches, and every model it lists with a tick. */
function keyCard(key) {
  const card = document.createElement('details');
  card.className = 'sub-card key-card';
  card.dataset.key = key.id;
  if (keyFolds.get(key.id) === true) card.setAttribute('open', '');
  card.addEventListener('toggle', () => keyFolds.set(key.id, card.open));

  const summary = document.createElement('summary');
  const title = document.createElement('span');
  title.className = 'sub-title';
  title.textContent = key.label;
  const dot = document.createElement('span');
  dot.className = 'sub-dot';
  const refused = key.status === 'refused';
  dot.dataset.tone = refused ? 'bad' : 'ok';
  const google = key.vendor === 'google';
  const openrouter = key.vendor === 'openrouter';
  const vendorName = keyVendorName(key.vendor);
  describeControl(dot, refused ? `${vendorName} refused this key when it was last checked` : `${vendorName} accepted this key when it was last checked`);
  const state = document.createElement('span');
  state.className = 'sub-state';
  state.dataset.tone = refused ? 'bad' : 'muted';
  describeControl(state, 'The key’s last characters, how many of its models are ticked, and Fast when it is on', 'down-right');
  const chosen = new Set(key.selected ?? []);
  const stateText = () => [key.hint, refused ? 'refused' : `${chosen.size} ticked`, key.fast ? 'Fast' : null]
    .filter(Boolean).join(' · ');
  state.textContent = stateText();
  summary.append(title, dot, state);
  card.append(summary);

  const body = document.createElement('div');
  body.className = 'sub-body key-body';

  const checked = document.createElement('div');
  checked.className = 'key-checked';
  checked.textContent = refused
    ? `Refused ${sinceText(key.checkedAt)}: ${key.detail ?? `${vendorName} did not accept the key.`}`
    : `Checked ${sinceText(key.checkedAt)} · ${key.models.length} models listed`;
  if (refused) checked.dataset.tone = 'bad';
  describeControl(checked, `When ${vendorName} last answered for this key, and how many models it listed then. Refetch models asks again.`, 'down-left');
  body.append(checked);

  // Where the prices on the rows come from, and how old they are (D384).
  if (key.prices) {
    const priced = key.models.filter((m) => m.price).length;
    const line = document.createElement('div');
    line.className = 'key-checked key-prices';
    const link = document.createElement('a');
    link.href = key.prices.page;
    link.target = '_blank';
    link.rel = 'noreferrer';
    link.textContent = openrouter ? 'OpenRouter’s model list' : `${google ? 'Google' : 'OpenAI'}’s pricing page`;
    // A price goes stale in a way a model list does not: past 90 days, say so.
    const stale = Date.now() - Date.parse(key.prices.read) > 90 * 86_400_000;
    line.append(
      document.createTextNode('Prices from '),
      link,
      document.createTextNode(`, read ${priceDay(key.prices.read)} · ${priced} of ${key.models.length} models priced${stale ? ' · may be out of date' : ''}`),
    );
    if (stale) line.dataset.tone = 'bad';
    describeControl(line, openrouter
      ? 'Each model row’s price is OpenRouter’s own, from its list when this key was last checked. Refetch models reads them again. Hover a price for all of it.'
      : 'Each model row’s price is copied from this page on the date read. Hover a price for all of it. Past 90 days the line says it may be out of date.', 'down-left');
    body.append(line);
  }

  const msg = document.createElement('div');
  msg.className = 'key-form-msg';
  msg.setAttribute('role', 'status');

  // Every change answers with the key as stored, and the card is drawn again
  // from it, so what it shows is what the agent now has.
  const redraw = (next) => {
    keyFolds.set(next.id, true);
    card.replaceWith(keyCard(next));
    loadProviders();
  };
  const act = async (button, kind, payload, failText) => {
    button.disabled = true;
    showError(msg, '');
    const res = await send(kind, { id: key.id, ...payload });
    button.disabled = false;
    if (!res.ok) { showError(msg, `${failText}: ${explainReply(res)}`); return null; }
    if (res.data?.key) redraw(res.data.key);
    return res;
  };

  if (google) {
    // Who pays, and the free tier an API key cannot see from here (D380).
    const note = document.createElement('div');
    note.className = 'key-note';
    note.textContent = 'Billed to the Cloud billing account linked to this key’s project; Google AI plan credits apply first. '
      + 'A project with no billing runs on the free tier, with lower limits, and Google may use free-tier prompts to improve its products.';
    body.append(note);
  }
  // A switch row: a box and what it does (D379, D383).
  const switchRow = (className, checked, text, field, failText, description) => {
    const row = document.createElement('label');
    row.className = className;
    describeControl(row, description, 'down-left');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = checked;
    box.addEventListener('change', () => act(box, MSG.KEY_UPDATE, { [field]: field === 'projectLogs' ? !box.checked : box.checked }, failText));
    const words = document.createElement('span');
    words.textContent = text;
    row.append(box, words);
    body.append(row);
    return row;
  };
  // Fast: the priority tier on every turn through this key, billed higher.
  // Google may run a turn at standard anyway; the card says when it did (D383).
  const fastWords = google
    ? 'Fast — ask for Google’s priority tier on every turn through this key, billed 75–100% above standard'
    : 'Fast — the priority tier on every turn through this key, billed at a higher rate';
  const ranAt = google && key.fast && key.lastServiceTier && key.lastServiceTier !== 'priority'
    ? ` · Google ran the last turn at ${key.lastServiceTier}`
    : '';
  // OpenRouter has no Fast tier of its own (D416).
  if (!openrouter) {
    switchRow('key-fast', key.fast === true, `${fastWords}${ranAt}`, 'fast', 'Could not switch Fast',
      'On: every turn through this key asks for priority processing, quicker and steadier, at the Fast price on each row. Off: standard.');
  }
  if (google) {
    // `store: false` unless this is off: the project's AI Studio logs (D383).
    switchRow('key-fast key-logs', key.projectLogs !== true,
      'Keep these requests out of the project’s AI Studio logs (sends store: false)', 'projectLogs', 'Could not switch logging',
      'On: requests go with store: false and are not kept in the project’s AI Studio logs. Off: Google logs them there.');
  }

  // Rename and replace: one row each, a field and its button.
  const editRow = (labelText, input, buttonText, onSave, description) => {
    const row = document.createElement('div');
    row.className = 'key-edit';
    const label = document.createElement('span');
    label.textContent = labelText;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary sub-btn';
    button.textContent = buttonText;
    describeControl(button, description, 'down-right');
    button.addEventListener('click', () => onSave(button));
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); onSave(button); } });
    row.append(label, input, button);
    return row;
  };
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.maxLength = 60;
  nameInput.value = key.label;
  nameInput.spellcheck = false;
  body.append(editRow('Name', nameInput, 'Rename', (button) => {
    if (nameInput.value.trim() === key.label) return;
    act(button, MSG.KEY_UPDATE, { label: nameInput.value }, 'Could not rename');
  }, 'Save the name typed beside it: what this key is called here and in the Chat picker. The key itself does not change.'));
  const secretInput = document.createElement('input');
  secretInput.type = 'password';
  secretInput.placeholder = `a new ${keySecretShape(key.vendor)} key`;
  secretInput.autocomplete = 'off';
  secretInput.spellcheck = false;
  body.append(editRow('Key', secretInput, 'Replace', (button) => {
    if (!secretInput.value.trim()) return;
    act(button, MSG.KEY_UPDATE, { key: secretInput.value }, 'Could not replace the key')
      .then(() => { secretInput.value = ''; });
  }, `Swap in the new key typed beside it, checked with ${vendorName} first. Its name, ticks and switches stay.`));

  const actions = document.createElement('div');
  actions.className = 'sub-actions key-actions';
  const refetch = document.createElement('button');
  refetch.type = 'button';
  refetch.className = 'secondary sub-btn';
  refetch.textContent = 'Refetch models';
  describeControl(refetch, `Ask ${vendorName} for this key’s model list again, which also checks the key still works.`, 'down-left');
  refetch.addEventListener('click', () => act(refetch, MSG.KEY_REFETCH, {}, 'Could not refetch'));
  // Two presses, the second within 4 s: a key removed by a stray click is one
  // that has to be found and pasted again.
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'secondary danger sub-btn';
  remove.textContent = 'Remove';
  const removeSays = 'Take this key off the agent: it leaves the Chat picker, and a chat using it needs another model. Press twice to remove.';
  describeControl(remove, removeSays, 'down-right');
  let armed = null;
  remove.addEventListener('click', async () => {
    if (!armed) {
      remove.textContent = 'Remove — press again';
      describeControl(remove, 'Press again within 4 seconds to remove the key. Its secret is deleted from this machine.', 'down-right');
      armed = setTimeout(() => {
        armed = null;
        remove.textContent = 'Remove';
        describeControl(remove, removeSays, 'down-right');
      }, 4000);
      return;
    }
    clearTimeout(armed);
    armed = null;
    remove.disabled = true;
    const res = await send(MSG.KEY_REMOVE, { id: key.id });
    if (!res.ok) {
      remove.disabled = false;
      remove.textContent = 'Remove';
      showError(msg, `Could not remove: ${explainReply(res)}`);
      return;
    }
    keyFolds.delete(key.id);
    keySearches.delete(key.id);
    keyKinds.delete(key.id);
    card.remove();
    if (!el('keysList')?.childElementCount) renderKeys([]);
    loadProviders();
  });
  actions.append(refetch, remove);
  body.append(actions, msg);

  // Every model the key lists, newest first, with its kind as a hint.
  const wrap = document.createElement('div');
  wrap.className = 'sub-models key-models';
  const head = document.createElement('div');
  head.className = 'sub-subhead';
  describeControl(head, 'Ticked chat models appear under this key in the Chat picker; ticked image and speech models in a chat’s Settings.', 'down-left');
  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'key-search';
  search.placeholder = 'Search models…';
  search.setAttribute('aria-label', `Search ${key.label}'s models`);
  search.value = keySearches.get(key.id) ?? '';
  // Beside the search: one type at a time (D388). A type kept from before a
  // refetch that the key no longer lists falls back to all.
  const kindPick = document.createElement('select');
  kindPick.className = 'key-kind-filter';
  kindPick.setAttribute('aria-label', `Show one type of ${key.label}'s models`);
  const kindChoices = keyKindChoices(key.models);
  for (const [value, text] of kindChoices) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = text;
    kindPick.append(option);
  }
  const keptKind = keyKinds.get(key.id) ?? '';
  kindPick.value = kindChoices.some(([value]) => value === keptKind) ? keptKind : '';
  const filters = document.createElement('div');
  filters.className = 'key-filters';
  // On the row: an input or a select draws no balloon of its own. Above it,
  // at the right (D531): below, it covered the models it filters.
  describeControl(filters, 'Search by model id, type or name, and show one type at a time. Both are kept for this card.', 'up-right');
  filters.append(search, kindPick);
  const rows = document.createElement('div');
  rows.className = 'key-model-rows';
  const draw = () => {
    keySearches.set(key.id, search.value);
    keyKinds.set(key.id, kindPick.value);
    const { shown, words } = keyModelMatches(key.models, search.value, kindPick.value);
    head.textContent = keyTickHead(chosen, key.models, shown.length);
    rows.innerHTML = '';
    for (const m of shown) {
      const label = document.createElement('label');
      label.className = 'sub-model';
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = chosen.has(m.id);
      // On OpenRouter only a picture model or a text-only one ticks (D416);
      // the rest are listed and searchable, their box off, the reason on hover.
      if (m.tickable === false) {
        box.disabled = true;
        box.checked = false;
        label.className = 'sub-model is-disabled';
        label.title = m.untickable ?? 'This model cannot be ticked.';
      }
      box.addEventListener('change', () => {
        if (box.checked) chosen.add(m.id); else chosen.delete(m.id);
        head.textContent = keyTickHead(chosen, key.models, shown.length);
        state.textContent = stateText();
        saveKeyModels(key.id, [...chosen]);
      });
      const name = document.createElement('span');
      name.className = 'sub-model-name';
      markWords(name, m.id, words);
      // Google's own name for it, where it says one (D380): "Nano Banana 2".
      if (m.name && m.name.toLowerCase() !== m.id.toLowerCase()) label.title = m.tickable === false ? `${m.name}\n${label.title}` : m.name;
      const kind = document.createElement('span');
      kind.className = 'sub-model-ctx key-kind';
      kind.dataset.kind = m.kind;
      kind.textContent = m.kind;
      label.append(box, name, kind);
      // How much it takes and gives (D387): Google's list says, OpenAI's pages do.
      if (m.contextTokens) {
        const size = document.createElement('span');
        size.className = 'sub-model-ctx key-window';
        size.textContent = [tokens(m.contextTokens), m.maxOutputTokens ? `${compact(m.maxOutputTokens)} out` : null].filter(Boolean).join(' · ');
        size.title = keyWindowTitle(m, key.windows);
        label.append(size);
      }
      // Google's word on the model's stage, once a reply has said it (D382):
      // "legacy", "retired", "preview", and when it retires.
      if (m.stage || m.retires) {
        const stage = document.createElement('span');
        stage.className = 'sub-model-ctx key-stage';
        stage.dataset.stage = m.stage ?? '';
        stage.textContent = [m.stage, m.retires ? `retires ${String(m.retires).slice(0, 10)}` : null].filter(Boolean).join(' · ');
        if (m.stageNote) stage.title = m.stageNote;
        label.append(stage);
      }
      // What it costs, from the vendor's page; the whole of it on hover (D384).
      if (m.price) {
        const cost = document.createElement('span');
        cost.className = 'sub-model-ctx key-price';
        cost.textContent = keyPriceText(m.price, key.fast === true);
        cost.title = keyPriceTitle(m.price, key.prices);
        label.append(cost);
      }
      rows.append(label);
    }
    if (!shown.length) {
      const none = document.createElement('div');
      none.className = 'models-note';
      none.textContent = key.models.length ? 'No model matches.' : 'This key lists no models. Refetch to ask again.';
      rows.append(none);
    }
  };
  search.addEventListener('input', draw);
  kindPick.addEventListener('change', draw);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && search.value) { e.preventDefault(); e.stopPropagation(); search.value = ''; draw(); }
  });
  draw();
  // Where a tick lands (D385): the picker has no picture or speech models.
  const uses = document.createElement('div');
  uses.className = 'models-note key-uses';
  uses.textContent = 'Ticked image and speech models are chosen in a chat’s Settings, not the Chat picker. '
    + 'A chat whose Image is Default draws with the first image model ticked here.';
  wrap.append(head, uses, filters, rows);
  body.append(wrap);
  card.append(body);
  return card;
}

/** Ticks, saved a beat after the last one, as a subscription's are. */
let keyModelsTimer = null;
let pendingKeyModels = null;

async function flushKeyModels() {
  if (keyModelsTimer) {
    clearTimeout(keyModelsTimer);
    keyModelsTimer = null;
  }
  if (pendingKeyModels) {
    const { id, models } = pendingKeyModels;
    pendingKeyModels = null;
    const res = await send(MSG.KEY_SET_MODELS, { id, models });
    if (res.ok) await loadProviders();
    else notice(`Could not save the ticks: ${explainReply(res)}`);
  }
}

function saveKeyModels(id, models) {
  if (pendingKeyModels && pendingKeyModels.id !== id) flushKeyModels();
  pendingKeyModels = { id, models };
  if (keyModelsTimer) clearTimeout(keyModelsTimer);
  keyModelsTimer = setTimeout(() => { flushKeyModels(); }, 400);
}

function setKeyAddForm(open) {
  const form = el('keyAddForm');
  if (!form) return;
  form.hidden = !open;
  el('keyAddBtn')?.setAttribute('aria-expanded', String(open));
  showError(el('keyAddMsg'), '');
  if (open) el('keyAddLabel')?.focus();
  else { el('keyAddLabel').value = ''; el('keyAddSecret').value = ''; }
}

el('keyAddBtn')?.addEventListener('click', () => setKeyAddForm(el('keyAddForm').hidden));
// The key's shape follows the vendor, so the field says what to paste (D380).
el('keyAddVendor')?.addEventListener('change', () => {
  el('keyAddSecret').placeholder = keySecretShape(el('keyAddVendor').value);
});
el('keyAddCancel')?.addEventListener('click', () => setKeyAddForm(false));
el('keyAddForm')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const save = el('keyAddSave');
  const msg = el('keyAddMsg');
  save.disabled = true;
  msg.dataset.tone = 'muted';
  msg.textContent = `Checking the key with ${keyVendorName(el('keyAddVendor')?.value)}…`;
  const res = await send(MSG.KEY_ADD, { vendor: el('keyAddVendor')?.value || 'openai', label: el('keyAddLabel').value, key: el('keyAddSecret').value });
  save.disabled = false;
  if (!res.ok) {
    msg.dataset.tone = '';
    showError(msg, `Could not add the key: ${explainReply(res)}`);
    return;
  }
  // The key is out of the field the moment the agent has it.
  el('keyAddSecret').value = '';
  setKeyAddForm(false);
  keyFolds.set(res.data.key.id, true);
  await loadKeys();
  loadProviders();
});

el('relayRefresh')?.addEventListener('click', refreshRelaySites);

/**
 * Ping-pong: send a token from one browser to the other and back.
 *
 * Answers "can these two browsers reach each other through AIDA" without any
 * chat UI in the way. Every other control here fails for a dozen reasons at
 * once; this one fails for exactly one.
 */
el('relayPing')?.addEventListener('click', async () => {
  const button = el('relayPing');
  const out = el('relayPingResult');
  button.disabled = true;
  out.hidden = false;
  out.dataset.state = 'busy';
  out.textContent = 'Pinging…';

  try {
    const r = await relayApi('/ping', 'POST', {});
    out.dataset.state = r.ok ? 'ok' : 'bad';
    const route = r.hops.map((hop) => `${hop.instance} ${hop.ms}ms`).join(' → ');
    out.textContent = r.ok
      ? `${r.from} → ${r.to} → back · ${route} · ${r.roundTripMs}ms round trip`
      // Name what failed rather than just "failed" — a nonce that did not come
      // back and a browser answering to the wrong name are different repairs.
      : `Reached both, but the round trip is not trustworthy: ${
          r.misrouted?.join('; ') ?? 'the test token did not come back intact'
        }`;
  } catch (err) {
    out.dataset.state = 'bad';
    showError(out, err.code === 'need_two_browsers'
      ? 'Needs two browsers connected. Only one extension is attached right now.'
      : `Ping failed: ${err.message}`);
  } finally {
    button.disabled = false;
  }
});

el('relayLauncher')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const opener = currentRelaySite();
  const partner = el('relayPartner').value;
  const goal = el('relayInput').value.trim();
  const maxTurns = Number(el('relayTurns').value);

  if (!opener || !partner) {
    el('relayHint').textContent = 'Open a granted web-chat tab, then refresh relay status.';
    return;
  }
  if (!goal) {
    el('relayHint').textContent = 'Write an opening message before starting the relay.';
    el('relayInput').focus();
    return;
  }
  if (!Number.isInteger(maxTurns) || maxTurns < 0 || maxTurns > MAX_RELAY_TURNS) {
    el('relayHint').textContent = `Turn limit must be 0 (unlimited) or an integer from 1 to ${MAX_RELAY_TURNS}.`;
    return;
  }

  await launchRelay({
    peers: [opener.id, partner],
    opener: opener.id,
    goal,
    maxTurns,
    button: el('relayStart'),
    note: `Sent to ${opener.label ?? opener.id}; relaying with ${partner}.`,
  });
});

/** The one place a run is started, so the validation cannot drift. */
async function launchRelay({ peers, opener, goal, maxTurns, button, note }) {
  button.disabled = true;
  try {
    const run = await relayApi('', 'POST', { peers, opener, goal, limits: { maxTurns } });
    relayRunId = run.id;
    currentRelayRun = run;
    el('relayInput').value = '';
    el('relayTurnCount').textContent = '0';
    el('relayHint').textContent = note;
    renderRelayRun(run);
  } catch (err) {
    showError(el('relayHint'), `Could not start relay: ${err.code ?? err.message}`);
  } finally {
    button.disabled = false;
  }
}

/**
 * Put the current page's last reply in the message box. Nothing else.
 *
 * This used to grab *and* launch in one click, which meant the text about to
 * be sent to another model was never seen first. Filling the box instead
 * leaves it editable and makes starting a separate, deliberate act.
 *
 * "Current page" is the site whose tab is actually in front — the chat you
 * were just reading — falling back to the chosen source when no adapter tab is
 * active. The hint always names which site it read, because those two are not
 * always the same and a silent guess would be worse than a wrong one.
 */
el('relayGrabLast')?.addEventListener('click', async () => {
  const site = relaySites.find((s) => s.ready && s.active) ?? currentRelaySite();
  if (!site) {
    el('relayHint').textContent = 'Open a granted web-chat tab, then refresh relay status.';
    return;
  }

  const button = el('relayGrabLast');
  const name = site.label ?? site.id;
  button.disabled = true;
  el('relayHint').textContent = `Reading the last reply from ${name}...`;

  try {
    const last = await relayApi(`/last/${encodeURIComponent(site.id)}`);
    const text = (last.text ?? '').trim();

    if (!text) {
      // An empty read is the normal state of a fresh tab, not a failure.
      el('relayHint').textContent = `${name} has no reply to grab yet — send it something first.`;
      return;
    }
    if (last.generating) {
      el('relayHint').textContent = `${name} is still generating — wait for it to finish.`;
      return;
    }

    el('relayInput').value = text;
    el('relayInput').focus();
    el('relayHint').textContent = `Grabbed ${text.length} chars from ${name}. Edit it if you like, then Start relay.`;
  } catch (err) {
    showError(el('relayHint'), `Could not read ${name}: ${err.code ?? err.message}`);
  } finally {
    button.disabled = false;
  }
});

for (const [id, path] of [
  ['relayPause', 'pause'],
  ['relayResume', 'resume'],
  // The button is Retry; the route stays `stop` — it is the peer's generation
  // that gets stopped, and renaming a wire path to match a label is churn.
  ['relayRetry', 'stop'],
  ['relayEnd', 'end'],
]) {
  el(id)?.addEventListener('click', async () => {
    if (!relayRunId) return;
    const button = el(id);
    button.disabled = true;
    try {
      renderRelayRun(await relayApi(`/${relayRunId}/${path}`, 'POST', {}));
    } catch (err) {
      showError(el('relayHint'), `${path} failed: ${err.code ?? err.message}`);
    }
  });
}
