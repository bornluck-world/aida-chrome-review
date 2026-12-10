import test from 'node:test';
import assert from 'node:assert/strict';

import * as T from '../../extension/drawboard/tree.js';

/** The drawboard's layers as a tree (D622). */

const l = (id, parent = null, kind = 'image') => ({ id, kind, ...(parent ? { parent } : {}) });
const g = (id, parent = null) => l(id, parent, 'group');
const ids = (list) => list.map((x) => (x.layer ?? x).id).join(' ');

// The street: top first, Street { KYOTO, Bicycle { Basket, Frame }, Background }, a mask over it.
const street = () => T.inOrder([
  l('back', 'street'), l('frame', 'bike'), l('basket', 'bike'), g('bike', 'street'), l('kyoto', 'street', 'text'), g('street'),
  l('mask', null, 'mask'), l('place', null, 'placement'),
]);

test('a group comes straight after what it holds, however the list came; the placement mask last', () => {
  assert.equal(ids(street()), 'back frame basket bike kyoto street mask place');
  const jumbled = [g('street'), l('place', null, 'placement'), g('bike', 'street'), l('frame', 'bike'), l('alone'), l('back', 'street'), l('basket', 'bike')];
  assert.equal(ids(T.inOrder(jumbled)), 'frame basket bike back street alone place');
  // A group that is not there: its layers are on the board, none lost.
  assert.equal(ids(T.inOrder([l('a', 'gone'), l('b')])), 'a b');
  const loop = [g('a', 'b'), g('b', 'a')];
  assert.equal(T.inOrder(loop).length, 2);
  // A board with no groups is as it was.
  const flat = [l('a'), l('b'), l('m', null, 'mask'), l('p', null, 'placement')];
  assert.equal(ids(T.inOrder(flat)), 'a b m p');
});

test('what is in a group, how deep a layer is, and whether it is seen', () => {
  const s = street();
  const by = (id) => s.find((x) => x.id === id);
  assert.equal(ids(T.insideOf(s, 'street')), 'back frame basket bike kyoto');
  assert.equal(ids(T.leavesOf(s, by('street'))), 'back frame basket kyoto');
  assert.equal(ids(T.leavesOf(s, by('kyoto'))), 'kyoto');
  assert.equal(ids(T.childrenOf(s, 'street')), 'back bike kyoto');
  assert.equal(ids(T.pathOf(s, by('basket'))), 'street bike basket');
  assert.equal(T.depthOf(s, by('basket')), 2);
  by('bike').visible = false;
  assert.equal(T.isShown(s, by('basket')), false);
  assert.equal(T.isShown(s, by('kyoto')), true);
});

test('a list that is not a tree is said to be', () => {
  assert.equal(T.wrongWith(street()), null);
  assert.match(T.wrongWith([l('a', 'b')]), /#a is in #b, which is not on the board/);
  assert.match(T.wrongWith([l('a', 'b'), l('b')]), /which is not a group/);
  assert.match(T.wrongWith([g('a', 'b'), g('b', 'a')]), /inside itself/);
  assert.match(T.wrongWith([g('a', 'a')]), /inside itself/);
});

test('moved into, out of and between groups, all it holds with it', () => {
  const s = street();
  const at = (id, parent, index) => {
    const r = T.placed(s, id, parent, index);
    return r && r.map((x) => `${x.layer.id}${x.parent ? `<${x.parent}` : ''}`).join(' ');
  };
  // Out of the bicycle, to the top of the street.
  assert.equal(at('basket', 'street'), 'back<street frame<bike bike<street kyoto<street basket<street street mask place');
  // To the bottom of it.
  assert.equal(at('basket', 'street', 0), 'basket<street back<street frame<bike bike<street kyoto<street street mask place');
  // A group, with what is in it, out onto the board: above the street, under the mask.
  assert.equal(at('bike', null, 1), 'back<street kyoto<street street frame<bike basket<bike bike mask place');
  assert.equal(at('bike', null), 'back<street kyoto<street street mask frame<bike basket<bike bike place', 'on top, still under the placement mask');
  // Within its own group.
  assert.equal(at('frame', 'bike', 1), 'back<street basket<bike frame<bike bike<street kyoto<street street mask place');
  // Where it may not go.
  assert.equal(at('street', 'bike'), null, 'into itself');
  assert.equal(at('bike', 'bike'), null);
  assert.equal(at('mask', 'street'), null, 'a mask stays outside groups');
  assert.equal(at('kyoto', 'frame'), null, 'a layer is not a group');
  assert.equal(at('gone', null), null);
  assert.deepEqual(T.placeOf(s, s.find((x) => x.id === 'bike')), { parent: 'street', index: 1 });
  assert.deepEqual(T.placeOf(s, s.find((x) => x.id === 'mask')), { parent: null, index: 1 });
  assert.equal(ids(s), 'back frame basket bike kyoto street mask place', 'the list itself is not touched');
});

test('a tap chooses the outermost first, then one deeper; once inside, its neighbours at once', () => {
  const s = street();
  const by = (id) => s.find((x) => x.id === id);
  const tap = (hit, chosen = null) => T.tapped(s, by(hit), chosen && by(chosen)).id;
  assert.equal(tap('basket'), 'street');
  assert.equal(tap('basket', 'street'), 'bike');
  assert.equal(tap('basket', 'bike'), 'basket');
  assert.equal(tap('basket', 'basket'), 'basket', 'as deep as it goes');
  assert.equal(tap('frame', 'basket'), 'frame', 'its neighbour');
  assert.equal(tap('kyoto', 'basket'), 'kyoto', 'one level up, still inside the street');
  assert.equal(tap('mask', 'basket'), 'mask');
  assert.equal(tap('kyoto', 'mask'), 'street');
});
