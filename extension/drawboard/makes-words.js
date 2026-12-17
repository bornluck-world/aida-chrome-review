/**
 * The words in a picture (D628): found and typed over, exact words drawn in,
 * and all of them translated. Only what changed of the picture that comes
 * back is kept, as a layer over the one it was made from.
 */

const LETTERING = { sign: 'Sign', poster: 'Poster', neon: 'Neon', carved: 'Carved', hand: 'Handwriting' };
const LANGUAGES = ['English', 'Spanish', 'French', 'German', 'Italian', 'Portuguese', 'Chinese', 'Japanese', 'Korean', 'Thai', 'Khmer', 'Vietnamese', 'Indonesian', 'Hindi', 'Arabic', 'Russian'];
const LANGUAGES_MOST = 6;

/** Only the letters and figures of something, for it to be found in what was read. */
const bare = (s) => String(s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
/** Which of some words are not in the lines a picture was read to say. */
export function misspelled(wanted, lines) {
  const all = bare(lines.join(' '));
  return wanted.filter((w) => bare(w) && !all.includes(bare(w)));
}

export function createWords(kit) {
  const { el, note, asOne, setEach, asking, button } = kit;

  /** What came back, read again: each picture said to be spelled right, or not. */
  async function check(of, got, wanted) {
    for (const made of got.made) {
      const lines = await kit.read(of.layer, made.canvas, 'Checking the spelling…');
      if (!lines) continue;
      const wrong = misspelled(wanted, lines);
      made.said = wrong.length ? `look at the spelling: it may not say "${wrong[0]}"` : 'spelled right';
    }
    return got;
  }

  /* ---------- words changed ---------- */

  /** The words found, and what they were found in. */
  let found = null;
  let reading = false;
  const keyOf = (of) => (of ? `${kit.state.id} ${of.layer ? `${of.layer.id} ${of.layer.edits ?? 0}` : 'board'}` : '');
  const list = () => (found && found.key === keyOf(kit.subject()) ? found.list : null);
  const changes = () => (list() ?? []).filter((p) => p.to.trim() !== p.from);

  async function find() {
    const of = kit.subject();
    if (!of) return note('Put a picture on the board first.');
    reading = true;
    kit.render();
    try {
      const lines = await kit.read(of.layer, of.canvas);
      if (lines) found = { key: keyOf(of), list: lines.map((from) => ({ from, to: from })) };
      if (lines && !lines.length) note('No words were found in it.', 4000);
    } catch (err) {
      note(`Not read: ${err.message}`, 6000);
    } finally {
      reading = false;
      kit.render();
    }
    return undefined;
  }

  const edit = {
    icon: 'edit', name: 'Edit words', title: 'Edit the words', go: 'Change them', ask: ['Anything else', 'Make the title gold'],
    blurb: 'The words in a picture, found and typed over, in the same lettering. Empty a box to take its words out.',
    start: {},
    card() {
      const rows = (list() ?? []).map((p) => el('div', { className: 'make-pair' }, [
        el('span', { className: 'mono', textContent: p.from }),
        kit.typed(p.to, (v) => { p.to = v; }, { placeholder: '(taken out)', aria: `Instead of "${p.from}"` }),
      ]));
      const look = button(reading ? 'Reading…' : list() ? 'Look again' : `Find the words · about ${kit.money(kit.price('read').read)}`, find, { main: !list(), name: 'zoom', disabled: reading || !kit.subject() });
      const real = button('As real text…', () => asking.svg(kit.chosen()), { title: 'An SVG of it, its words as text layers you can type in. It says its price first.' });
      return [...(rows.length ? [el('div', { className: 'make-list' }, rows)] : []), kit.acts(look, real)];
    },
    price: () => kit.count * kit.price().edit,
    why: () => (!kit.subject() ? 'Put a picture on the board first.' : !list() ? 'Find the words first.' : changes().length ? null : 'Type over the words to change.'),
    async run() {
      const of = kit.subject();
      const pairs = changes().map((p) => ({ from: p.from, to: p.to.trim() }));
      const got = await kit.ask('edit', { layer: of.layer, pictures: { '': of.canvas }, opts: { pairs }, label: 'Changing the words…' });
      if (got) kit.offer('Edited words', of, await check(of, got, pairs.map((p) => p.to)), { patch: true, recut: true });
    },
  };

  /* ---------- words added ---------- */

  let text = '';
  const words = {
    icon: 'words', name: 'Add words', title: 'Add words', go: 'Add them', ask: ['Where and how', 'Over the door, in gold'],
    blurb: 'Drawn into the picture just as you type them, then read back to check the spelling.',
    start: { style: 'sign' },
    card: () => [
      kit.typed(text, (v) => { text = v; }, { placeholder: 'The words, exactly', rows: 2, max: 400, aria: 'The words' }),
      kit.pick('style', LETTERING),
    ],
    price: () => kit.count * kit.price().edit,
    why: () => (!kit.subject() ? 'Put a picture on the board first.' : text.trim() ? null : 'Type the words.'),
    async run() {
      const of = kit.subject();
      const say = text.trim();
      const got = await kit.ask('words', { layer: of.layer, pictures: { '': of.canvas }, opts: { text: say, style: kit.settings('words').style }, label: 'Drawing the words…' });
      if (got) kit.offer('Words', of, await check(of, got, say.split('\n')), { patch: true, recut: true, name: say.replace(/\s+/g, ' ').slice(0, 40) });
    },
  };

  /* ---------- words translated ---------- */

  const translate = {
    icon: 'globe', name: 'Translate', title: 'Translate the words', go: 'Translate', ask: ['Leave as they are', 'The name of the shop'], one: true,
    blurb: 'All the words in a picture, in other languages. A picture for each; only the words change.',
    start: { languages: ['Spanish'] },
    card() {
      const { languages } = kit.settings('translate');
      const toggle = (name) => {
        const has = languages.includes(name);
        if (!has && languages.length >= LANGUAGES_MOST) return note(`Up to ${LANGUAGES_MOST} at once.`);
        kit.set('translate', { languages: has ? languages.filter((l) => l !== name) : [...languages, name] });
        return kit.render();
      };
      const other = el('input', { type: 'text', placeholder: 'Another language', maxLength: 40 });
      const add = () => {
        const name = other.value.trim();
        other.blur();
        if (name && !languages.includes(name)) toggle(name);
      };
      other.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
      return [
        kit.pills(Object.fromEntries([...new Set([...LANGUAGES, ...languages])].map((l) => [l, l])), null, toggle, { many: languages }),
        el('div', { className: 'make-row' }, [other, button('Add', add)]),
      ];
    },
    price: () => kit.settings('translate').languages.length * kit.price().edit,
    why: () => (!kit.subject() ? 'Put a picture on the board first.' : kit.settings('translate').languages.length ? null : 'Choose a language.'),
    async run() {
      const of = kit.subject();
      const { languages } = kit.settings('translate');
      const got = await kit.ask('translate', { layer: of.layer, pictures: { '': of.canvas }, opts: { languages }, n: 1, label: `Translating into ${languages.join(', ')}…` });
      if (!got) return;
      kit.offer('Translate', of, got, {
        patch: true, recut: true, labels: true,
        keeps: (put) => (got.made.length < 2 ? [] : [{
          label: `Keep all ${got.made.length}`, title: 'A layer for each language, the one shown now on top',
          act(i) {
            asOne('Translate', () => {
              const rest = got.made.map((_, j) => j).filter((j) => j !== i).map(put);
              setEach(rest.map((l) => [l, { visible: false }]), 'Translate');
              if (of.layer) kit.choose(of.layer.id);
              put(i);
            });
            note(`${got.made.length} languages are on the board, a layer each. The others are hidden.`, 4500);
          },
        }]),
      });
    },
  };

  return { features: { edit, words, translate } };
}
