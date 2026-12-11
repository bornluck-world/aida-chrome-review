/**
 * Asking Nano Banana 3 for things (D622): the dialogs that say what a
 * request is for and about what it costs, and the bar that shows one being
 * made. Nothing is ever sent but by a button whose label says its price.
 */

export const money = (v) => `$${v.toFixed(2)}`;
const NO_PRICE = { map: 0, split: 0, edit: 0, read: 0, svg: [0, 0] };

export function createMaking({ state, el, api, note, saveNow, syncFromAgent }) {
  let known = { drawers: [], prices: {} };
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
  const priceOf = (size) => known.prices[size] ?? known.prices['1K'] ?? NO_PRICE;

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

  /** Lists for which key draws and how large: `parts` for a dialog, `from` for a job; `none` is why nothing can be drawn, or null. */
  function drawnBy(onChange) {
    const key = el('select', { title: 'The key and the model it is asked of' });
    known.drawers.forEach((d, i) => key.append(el('option', { value: i, textContent: `${d.label} · ${d.model}` })));
    const size = el('select', { title: 'How large it is drawn: larger costs more' });
    for (const s of Object.keys(known.prices)) size.append(el('option', { value: s, textContent: s }));
    key.addEventListener('change', onChange);
    size.addEventListener('change', onChange);
    const none = known.drawers.length ? null : (known.why ?? 'This needs Nano Banana 3: tick it on a Google key in Model → Keys.');
    const row = el('div', { className: 'ask-row' }, [el('label', {}, ['Drawn by ', key]), el('label', {}, ['Size ', size])]);
    return {
      none,
      parts: [none ? el('p', { className: 'note bad', textContent: none }) : row],
      get price() { return priceOf(size.value); },
      get from() {
        const d = known.drawers[Number(key.value) || 0];
        return d ? { provider: d.provider, model: d.model, size: size.value || '1K' } : { size: size.value || '1K' };
      },
    };
  }

  /* ---------- one being made ---------- */

  const clock = (ms) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

  /** A job watched to its end, a bar over the canvas saying so; the board can be drawn on meanwhile. */
  async function watch(job, words, onStep = null) {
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
    }
    // Its maps are named on the board by the agent: taken here before anything is made of them.
    if (state.id === board) await syncFromAgent();
    return now;
  }

  /** Why a job that ended did not do all it was to, in words; null when it did. */
  function wrong(job) {
    const failed = job.steps.filter((s) => s.state !== 'done');
    if (!failed.length) return null;
    if (job.state === 'stopped') return 'Stopped. Google may still charge for it.';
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
    for (const j of jobs) if (j.state === 'running') watch(j, `${j.steps.map((s) => s.label).join(', ')}…`).catch(() => {});
  }

  /** The key a job is asked of, by its place in the list. */
  const drawerAt = (i) => {
    const d = known.drawers[i] ?? known.drawers[0];
    return d ? { provider: d.provider, model: d.model } : {};
  };

  return { drawers, drawerAt, known: () => known, priceOf, dialog, choices, drawnBy, run, resume, saveNow, why: () => last, busy: (ids) => ids.some((id) => going.has(id)) };
}
