/**
 * The drawboard's layers as a tree (D622), pure: the page and the agent both
 * import it, and the tests.
 *
 * The board keeps one list, bottom first, and a layer names its group in
 * `parent`. A layer's place is its own, on the board, whatever group it is
 * in: a group has none, so moving one moves what is in it. In the list a
 * group comes straight after what it holds, so read from the top it heads it.
 */

/** Kinds that stay outside every group. */
const OUTSIDE = new Set(['mask', 'placement']);
export const isGroup = (layer) => layer?.kind === 'group';
/** A layer drawn with pixels of its own: not a group, nor the placement mask. */
export const hasPixels = (layer) => Boolean(layer) && layer.kind !== 'group' && layer.kind !== 'placement';

const find = (layers, id) => layers.find((l) => l.id === id) ?? null;
const parentOf = (layer) => layer.parent ?? null;

/** What a group holds, bottom first; with no group, what lies straight on the board. */
export const childrenOf = (layers, parent = null) => layers.filter((l) => parentOf(l) === parent);

/** Everything inside a layer, at any depth, in the list's order. */
export function insideOf(layers, id) {
  const inside = new Set([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const l of layers) {
      if (!inside.has(l.id) && inside.has(parentOf(l))) {
        inside.add(l.id);
        grew = true;
      }
    }
  }
  inside.delete(id);
  return layers.filter((l) => inside.has(l.id));
}

/** A layer and everything inside it. */
export const withInside = (layers, id) => [...insideOf(layers, id), ...layers.filter((l) => l.id === id)];
/** The layers with pixels in one: itself, or all a group holds. */
export const leavesOf = (layers, layer) => (isGroup(layer) ? insideOf(layers, layer.id).filter(hasPixels) : [layer]);

/** From the outermost group down to the layer itself. */
export function pathOf(layers, layer) {
  const path = [];
  for (let l = layer; l && !path.includes(l); l = parentOf(l) ? find(layers, parentOf(l)) : null) path.unshift(l);
  return path;
}

/** How many groups a layer is inside. */
export const depthOf = (layers, layer) => pathOf(layers, layer).length - 1;
/** Whether a layer is seen: neither it nor a group round it is hidden. */
export const isShown = (layers, layer) => pathOf(layers, layer).every((l) => l.visible !== false);

/** Why the list is not a tree, or null: a parent missing, not a group, or inside itself. */
export function wrongWith(layers) {
  for (const l of layers) {
    if (parentOf(l) === null) continue;
    const parent = find(layers, l.parent);
    if (!parent) return `#${l.id} is in #${l.parent}, which is not on the board.`;
    if (!isGroup(parent)) return `#${l.id} is in #${l.parent}, which is not a group.`;
    const seen = new Set([l.id]);
    for (let up = parent; up; up = parentOf(up) ? find(layers, parentOf(up)) : null) {
      if (seen.has(up.id)) return `#${l.id} is inside itself.`;
      seen.add(up.id);
    }
  }
  return null;
}

/**
 * The list in the tree's order: each group's layers together, bottom first,
 * then the group; the placement mask last of all. Layers keep their order
 * among their own. One whose group is not there is put on the board.
 */
export function inOrder(layers) {
  const ids = new Set(layers.filter(isGroup).map((l) => l.id));
  const under = new Map();
  for (const l of layers) {
    const p = ids.has(parentOf(l)) && l.parent !== l.id ? l.parent : null;
    if (!under.has(p)) under.set(p, []);
    under.get(p).push(l);
  }
  const out = [];
  const add = (parent) => {
    for (const l of under.get(parent) ?? []) {
      if (l.kind === 'placement') continue;
      if (isGroup(l)) add(l.id);
      out.push(l);
    }
  };
  add(null);
  out.push(...layers.filter((l) => l.kind === 'placement'));
  // A loop is reached from nowhere: kept, so nothing is lost, and refused where the board is checked.
  return out.length === layers.length ? out : [...out, ...layers.filter((l) => !out.includes(l))];
}

/** Whether a layer may go in a group (null: on the board itself). */
export function mayGoIn(layers, layer, parent) {
  if (parent === null) return true;
  if (OUTSIDE.has(layer.kind)) return false;
  const group = find(layers, parent);
  if (!isGroup(group) || group === layer) return false;
  return !insideOf(layers, layer.id).includes(group);
}

/**
 * The list after a layer, with all it holds, goes into `parent` at `index`
 * (bottom first, among the others there): `[{ layer, parent }]`, for the
 * caller to take as it likes. Nothing is changed here.
 */
export function placed(layers, id, parent = null, index = Infinity) {
  const layer = find(layers, id);
  if (!layer || !mayGoIn(layers, layer, parent)) return null;
  const others = childrenOf(layers, parent).filter((l) => l !== layer && l.kind !== 'placement');
  const at = Math.max(0, Math.min(others.length, index));
  const after = others[at] ?? null;
  const moved = layers.filter((l) => l !== layer);
  // Before the next one up, or, as the highest there, at the end of the list.
  const spot = after ? moved.indexOf(firstOf(moved, after)) : moved.length;
  moved.splice(spot, 0, layer);
  const copy = moved.map((l) => ({ layer: l, id: l.id, kind: l.kind, parent: l === layer ? parent : parentOf(l) }));
  return inOrder(copy).map(({ layer: l, parent: p }) => ({ layer: l, parent: p }));
}

/** The lowest layer of one's own part of the list. */
function firstOf(layers, layer) {
  const own = new Set(withInside(layers, layer.id));
  return layers.find((l) => own.has(l));
}

/** Where a layer is: its group, and how far up in it. */
export function placeOf(layers, layer) {
  const siblings = childrenOf(layers, parentOf(layer)).filter((l) => l.kind !== 'placement');
  return { parent: parentOf(layer), index: siblings.indexOf(layer) };
}

/**
 * What a tap on a layer chooses (D622): the outermost group round it first,
 * one deeper each time. Once inside a group, something else at the same
 * level is chosen at once.
 */
export function tapped(layers, hit, chosen) {
  const path = pathOf(layers, hit);
  if (!chosen) return path[0];
  const at = path.indexOf(chosen);
  if (at >= 0) return path[Math.min(at + 1, path.length - 1)];
  const own = pathOf(layers, chosen).slice(0, -1);
  let shared = 0;
  while (shared < own.length && own[shared] === path[shared]) shared += 1;
  return path[Math.min(shared, path.length - 1)];
}
