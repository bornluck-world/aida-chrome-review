/**
 * Asking Nano Banana 3, Sunburst or Flare for things (D622, D653): the dialogs that say what a
 * request is for and about what it costs, and the bar that shows one being
 * made. Nothing is ever sent but by a button whose label says its price.
 */

export const money = (v) => `$${v.toFixed(2)}`;
const NO_PRICE = { map: 0, split: 0, edit: 0, read: 0, svg: [0, 0] };
const NEEDS_NANO = 'This needs Nano Banana 3: tick it on a Google key in Model → Keys.';
const NEEDS_ANY = 'This needs Nano Banana 3 on a Google key, or Sunburst or Flare on an OpenAI key: tick one in Model → Keys.';
const NEEDS_SVG = 'This needs Nano Banana 3 on a Google key, or Sunburst or Flare 2.6 on an OpenAI key: tick one in Model → Keys.';

/** A model on a key, as one value. */
export const drawerKey = (d) => `${d.provider}::${d.model}`;

export function createMaking({ state, el, api, note, saveNow, syncFromAgent, saved = null, onChoice = null }) {
  let known = { drawers: [], prices: {} };
  /** The model chosen in the head, or wherever one is chosen (D653): `provider::model`. */
  let choice = saved?.get('drawer', null) ?? null;
  /** Layers whose maps are being made. */
  const going = new Set();
  /** Why the last thing asked for was not all made, or null. */
  let last = null;

  /** The keys that can make these, and about what each thing costs. Read again each time one is asked for. */
  async function drawers() {
    try {
      known = await api.drawers();
    } catch (err) {
      known = { ...known, why: err.message };
    }
    return known;
  }
  /** Those that can do a thing: `edit`, `make`, `svg` (from words), `svg-picture`, `maps`, `split`, `read`. */
  const able = (need) => known.drawers.filter((d) => d.can.includes(need));
  /** The one a thing is asked of: the one chosen, or the first that can where it cannot. Null for none. */
  const drawerFor = (need = 'make') => {
    const can = able(need);
    return can.find((d) => drawerKey(d) === choice) ?? can[0] ?? null;
  };
  /** Why a thing cannot be asked for, or null. */
  const noneFor = (need) => (drawerFor(need) ? null : known.why ?? { edit: NEEDS_ANY, make: NEEDS_ANY, svg: NEEDS_SVG, 'svg-picture': NEEDS_SVG }[need] ?? NEEDS_NANO);
  /**
   * What is set of a model (D656), kept in this browser for each: its effort
   * (null, its own) and on Sunburst and Flare its quality. Never set, the
   * board's own: medium on Nano Banana 3, OpenAI's own effort at medium quality.
   */
  const tuneKey = (d, k) => `${k}.${drawerKey(d)}`;
  function tuned(d) {
    if (!d) return { effort: null, quality: null };
    const pick = (k, list, fallback) => {
      const v = saved?.get(tuneKey(d, k), undefined);
      if (v === '') return null;
      return (list ?? []).includes(v) ? v : fallback;
    };
    return { effort: pick('effort', d.efforts, d.effort ?? null), quality: pick('quality', d.qualities, d.quality ?? null) };
  }
  function tune(d, k, v) {
    saved?.set(tuneKey(d, k), v ?? '');
    onChoice?.();
  }
  /** A job's effort and quality, those that are set. */
  const tunedFrom = (t) => ({ ...(t.effort ? { effort: t.effort } : {}), ...(t.quality ? { quality: t.quality } : {}) });
  /** The same as a job is told it. */
  const fromFor = (need) => {
    const d = drawerFor(need);
    return d ? { provider: d.provider, model: d.model, ...tunedFrom(tuned(d)) } : {};
  };
  /** A price at another quality than medium (D656): an edit or a picture made, by its measured share. */
  const scaled = (d, p, quality) => {
    const f = quality ? d?.qualityScale?.[quality] : null;
    return p && f ? { ...p, edit: Math.round(p.edit * f * 1000) / 1000 } : p;
  };
  /**
   * The Effort and Quality lists of a model (D656), starting at `now`;
   * `onPick(k, value)` on a change. None where it takes neither. With
   * `words`, each labelled, as a dialog's row is.
   */
  function tuneParts(d, now, onPick, { words = true } = {}) {
    if (!d) return [];
    const list = (k, title, values, own) => {
      const s = el('select', { title, ...(words ? {} : { ariaLabel: k === 'effort' ? 'Effort' : 'Quality' }) });
      if (own) s.append(el('option', { value: '', textContent: words ? 'Default' : `${k === 'effort' ? 'Effort' : 'Quality'}: default` }));
      for (const v of values) s.append(el('option', { value: v, textContent: words ? v : `${k === 'effort' ? 'Effort' : 'Quality'}: ${v}` }));
      s.value = now[k] ?? '';
      s.addEventListener('change', () => onPick(k, s.value || null));
      return words ? el('label', {}, [k === 'effort' ? 'Effort ' : 'Quality ', s]) : s;
    };
    return [
      ...(d.efforts?.length
        ? [list('effort', d.qualities ? 'How much it plans the picture (complexity): Default is the model\'s own' : 'How much it thinks first: higher costs a little more and takes longer', d.efforts, d.effort === null)]
        : []),
      ...(d.qualities?.length ? [list('quality', 'How finely it is drawn: higher costs more and takes longer', d.qualities, false)] : []),
    ];
  }
  /** Its name; with its key, where two keys have it. */
  const nameOf = (d) => (known.drawers.filter((x) => x.name === d.name).length > 1 ? `${d.name} · ${d.label}` : d.name);
  function choose(key) {
    choice = key;
    saved?.set('drawer', key);
    onChoice?.();
  }
  const pricesAt = (d, size) => d?.prices?.[size] ?? d?.prices?.['1K'] ?? null;
  const priceOf = (size, need = 'make') => {
    const d = drawerFor(need);
    return { ...NO_PRICE, ...scaled(d, pricesAt(d, size), tuned(d).quality) };
  };

  /**
   * A dialog over the page: `body` its parts, `buttons` `[{ label, act, main,
   * name }]`. A button closes it unless its `act` answers false. Answers the
   * dialog, with `button(name)` for one of its buttons.
   */
  function dialog(title, body, buttons, { onClose = null } = {}) {
    const box = el('dialog', { className: 'ask' });
    const x = el('button', { type: 'button', className: 'ask-x', textContent: '✕', title: 'Close' });
    x.addEventListener('click', () => box.close());
    const made = new Map();
    const foot = el('div', { className: 'ask-foot' }, buttons.map(({ label, act = null, main = false, name = label }) => {
      const b = el('button', { type: 'button', className: main ? 'small main' : 'small', textContent: label });
      b.addEventListener('click', async () => { if (act === null || (await act()) !== false) box.close(); });
      made.set(name, b);
      return b;
    }));
    box.append(el('div', { className: 'ask-head' }, [el('strong', { textContent: title }), x]), el('div', { className: 'ask-body' }, body), foot);
    box.addEventListener('close', () => { box.remove(); onClose?.(); });
    // The board's own keys are not for what is typed here.
    box.addEventListener('keydown', (e) => e.stopPropagation());
    document.body.append(box);
    box.showModal();
    return Object.assign(box, { button: (name) => made.get(name) });
  }

  /** Choices one under another, one of them taken: `[{ key, label, words }]`. */
  function choices(name, list, value, onPick) {
    return el('div', { className: 'ask-choices' }, list.map(({ key, label, words = [] }) => {
      const input = el('input', { type: 'radio', name, value: key, checked: key === value });
      input.addEventListener('change', () => onPick(key));
      const said = words.map((w) => (typeof w === 'string' ? el('div', { className: 'note', textContent: w }) : w));
      return el('label', { className: 'ask-choice' }, [input, el('div', {}, [el('strong', { textContent: label }), ...said])]);
    }));
  }

  /**
   * Lists for which model draws and how large, of those that can do `need`:
   * `parts` for a dialog, `from` for a job; `none` is why nothing can be
   * drawn, or null. `first`: a need the one offered first should meet too,
   * where one does. What is taken here is for this once.
   */
  function drawnBy(onChange, need = 'edit', { first = need } = {}) {
    const can = able(need);
    const key = el('select', { title: 'The model it is asked of' });
    for (const d of can) key.append(el('option', { value: drawerKey(d), textContent: nameOf(d) }));
    const start = drawerFor(first) ?? drawerFor(need);
    if (start) key.value = drawerKey(start);
    const size = el('select', { title: 'How large it is drawn: larger costs more' });
    for (const s of Object.keys(known.prices)) size.append(el('option', { value: s, textContent: s }));
    const now = () => can.find((d) => drawerKey(d) === key.value) ?? start;
    // Its effort and quality (D656), from what is kept for it; changed here, for this once.
    let picked = tuned(start);
    const row = el('div', { className: 'ask-row' });
    const fill = () => row.replaceChildren(el('label', {}, ['Drawn by ', key]), el('label', {}, ['Size ', size]), ...tuneParts(now(), picked, (k, v) => {
      picked = { ...picked, [k]: v };
      onChange();
    }));
    fill();
    key.addEventListener('change', () => {
      picked = tuned(now());
      fill();
    });
    key.addEventListener('change', onChange);
    size.addEventListener('change', onChange);
    const none = noneFor(need);
    // The one chosen in the head is not who does this: said, so it is no surprise.
    const chosen = known.drawers.find((d) => drawerKey(d) === choice);
    const instead = !none && chosen && chosen !== start && !chosen.can.includes(first) ? el('p', { className: 'note', textContent: `${chosen.name} cannot ${need === 'svg' && chosen.can.includes(need) ? 'be sent a picture for an SVG' : 'do this'}, so ${start.name} is asked.` }) : null;
    if (instead) key.addEventListener('change', () => { instead.hidden = now() !== start; });
    return {
      none,
      parts: none ? [el('p', { className: 'note bad', textContent: none })] : [row, ...(instead ? [instead] : [])],
      get drawer() { return now(); },
      get price() { return { ...NO_PRICE, ...scaled(now(), pricesAt(now(), size.value), picked.quality) }; },
      get from() {
        const d = now();
        return d ? { provider: d.provider, model: d.model, size: size.value || '1K', ...tunedFrom(picked) } : { size: size.value || '1K' };
      },
    };
  }

  /* ---------- one being made ---------- */

  const clock = (ms) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

  /** The jobs with a bar up: a board read again (D653) is not to give one a second. */
  const watched = new Set();

  /** A job watched to its end, a bar over the canvas saying so; the board can be drawn on meanwhile. */
  async function watch(job, words, onStep = null) {
    watched.add(job.id);
    const board = state.id;
    const at = Date.now();
    const time = el('span', { className: 'job-time', textContent: '0:00' });
    const stop = el('button', { type: 'button', className: 'small', textContent: 'Stop' });
    const bar = el('div', { className: 'job-bar' }, [el('span', { textContent: words }), time, stop]);
    stop.addEventListener('click', () => {
      stop.disabled = true;
      api.stopJob(board, job.id).catch(() => {});
    });
    document.getElementById('jobs').append(bar);
    let now = job;
    let missed = 0;
    try {
      while (now.state === 'running') {
        await new Promise((r) => { setTimeout(r, 1000); });
        time.textContent = clock(Date.now() - at);
        try {
          const had = now.steps.filter((s) => s.state === 'done').length;
          now = (await api.job(board, job.id)).job;
          missed = 0;
          if (onStep && now.steps.filter((s) => s.state === 'done').length > had && state.id === board) {
            await syncFromAgent();
            onStep(now);
          }
        } catch (err) {
          missed += 1;
          if (err.status === 404) return { ...now, state: 'failed', error: 'The agent was restarted while it was being made.' };
          if (missed > 30) return { ...now, state: 'failed', error: err.message };
        }
      }
    } finally {
      bar.remove();
      watched.delete(job.id);
    }
    // Its maps are named on the board by the agent: taken here before anything is made of them.
    if (state.id === board) await syncFromAgent();
    return now;
  }

  /** Why a job that ended did not do all it was to, in words; null when it did. */
  function wrong(job) {
    const failed = job.steps.filter((s) => s.state !== 'done');
    if (!failed.length) return null;
    if (job.state === 'stopped') return `Stopped. ${/^gpt-/.test(job.model ?? '') ? 'OpenAI' : 'Google'} may still charge for it.`;
    const why = failed.find((s) => s.why)?.why ?? job.error ?? 'It was not made.';
    if (job.kind !== 'maps' || job.steps.length === 1) return why;
    const made = job.steps.length - failed.length;
    return `${made} of ${job.steps.length} maps made. ${failed.map((s) => s.label).join(', ')}: ${why}`;
  }

  /** Ask for something and wait for it: the job as it ended, what went wrong said; null when it could not be asked. */
  async function run(body, words, onStep = null) {
    const board = state.id;
    last = null;
    if (body.kind === 'maps') going.add(body.layer);
    try {
      await saveNow();
      const { job } = await api.startJob(board, body);
      const ended = await watch(job, words, onStep);
      // Another board is open now: nothing is made of it here.
      if (state.id !== board) return null;
      last = wrong(ended);
      if (last) note(last, 9000);
      return ended;
    } catch (err) {
      last = err.message;
      note(last, 9000);
      return null;
    } finally {
      going.delete(body.layer);
    }
  }

  /** Jobs still going when the board is opened: their bars again. */
  async function resume() {
    const { jobs } = await api.jobs(state.id).catch(() => ({ jobs: [] }));
    for (const j of jobs) if (j.state === 'running' && !watched.has(j.id)) watch(j, `${j.steps.map((s) => s.label).join(', ')}…`).catch(() => {});
  }

  return {
    drawers, able, drawerFor, fromFor, noneFor, nameOf, choose, known: () => known, priceOf, dialog, choices, drawnBy, run, resume, saveNow, why: () => last,
    tuned, tune, tuneParts,
    /** Whether maps of any of these are being made; with none named, whether anything at all is. */
    busy: (ids = null) => (ids ? ids.some((id) => going.has(id)) : watched.size > 0),
  };
}
