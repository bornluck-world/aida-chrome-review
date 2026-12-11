/**
 * Labels (D630): what every control on the board is, in a balloon.css
 * balloon, not the browser's own tooltip.
 *
 * Every `title` on the page becomes `data-tip` as soon as it is set, and so
 * never shows as well. The balloon is not drawn on the control itself, as
 * balloon.css would: the side's panes scroll and clip, and balloon.css makes
 * its host `position: relative`, which would move what is placed absolutely.
 * One span, fixed over the control, carries balloon.css's attributes, so it
 * is balloon.css's balloon, and nothing clips it. Over a control in a modal
 * dialog, the span is in the dialog, which is above everything else.
 *
 * Shown on hover, and to the keyboard on focus. A finger has no hover: held
 * half a second, a control shows its label, and a tap still does what it
 * does. Where it opens: right of the tools down the left, up from the tools
 * along the bottom, down from the head, up elsewhere, left of a small thing
 * in the side; near an edge, along it.
 */

const HOLD = 500;
const SHOW_AFTER = 300;
const STAY_AFTER_TOUCH = 1500;
/** Kept as titles: what is named by its title, and what cannot be pointed at alone. */
const KEEP = 'iframe, option, svg title';

/** A title taken off a control, to be its balloon. */
function take(node) {
  if (node.nodeType !== 1 || node.matches(KEEP)) return;
  const t = node.getAttribute('title');
  if (t == null) return;
  node.removeAttribute('title');
  if (!t.trim()) {
    delete node.dataset.tip;
    return;
  }
  node.dataset.tip = t;
  // What the title said is still said to a screen reader.
  const name = node.getAttribute('aria-label');
  if (!name && !node.textContent.trim()) node.setAttribute('aria-label', t);
  else if (name !== t) node.setAttribute('aria-description', t);
  else node.removeAttribute('aria-description');
}

/** Where it opens, from where the control is. */
export function placeFor({ inRail = false, railAcross = false, inHead = false, inSide = false, rect, width }) {
  if (inRail) return railAcross ? 'up' : 'right';
  if (inSide && rect.width < 56 && rect.left > 300) return 'left';
  const v = inHead || rect.top < 72 ? 'down' : 'up';
  const middle = rect.left + rect.width / 2;
  if (middle < 140) return `${v}-left`;
  if (middle > width - 140) return `${v}-right`;
  return v;
}

/** How wide: one line when it is short. */
export function lengthFor(text) {
  if (text.length <= 34 && !text.includes('\n')) return null;
  return text.length > 150 ? 'xlarge' : 'large';
}

export function startTips(root = document.body) {
  const tip = document.createElement('span');
  tip.className = 'tip-float';
  tip.setAttribute('aria-hidden', 'true');
  document.body.append(tip);
  let host = null;
  let soon = 0;
  let gone = 0;

  for (const n of root.querySelectorAll('[title]')) take(n);
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'attributes') take(m.target);
      else for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        take(n);
        for (const d of n.querySelectorAll('[title]')) take(d);
      }
    }
    // What it was over was drawn again, or its words changed.
    if (host && !host.isConnected) hide();
    else if (host && tip.hasAttribute('data-balloon-visible') && host.dataset.tip !== tip.getAttribute('aria-label')) show(host);
  }).observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });

  function show(h) {
    clearTimeout(soon);
    clearTimeout(gone);
    const text = h.dataset.tip;
    if (!text || !h.isConnected) return hide();
    const rect = h.getBoundingClientRect();
    if (!rect.width && !rect.height) return hide();
    host = h;
    const rail = h.closest('.rail');
    // A modal dialog is in the top layer, over everything: the balloon goes in it.
    const layer = h.closest('dialog[open]') ?? document.body;
    if (tip.parentNode !== layer) layer.append(tip);
    Object.assign(tip.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    tip.setAttribute('aria-label', text);
    tip.setAttribute('data-balloon-pos', placeFor({
      inRail: Boolean(rail), railAcross: Boolean(rail) && getComputedStyle(rail).flexDirection === 'row',
      inHead: Boolean(h.closest('.head')), inSide: Boolean(h.closest('.side')), rect, width: window.innerWidth,
    }));
    const length = lengthFor(text);
    if (length) tip.setAttribute('data-balloon-length', length);
    else tip.removeAttribute('data-balloon-length');
    tip.toggleAttribute('data-balloon-break', text.includes('\n'));
    tip.setAttribute('data-balloon-visible', '');
  }
  function hide() {
    clearTimeout(soon);
    clearTimeout(gone);
    host = null;
    tip.removeAttribute('data-balloon-visible');
  }
  const tipped = (t) => (t instanceof Element ? t.closest('[data-tip]') : null);

  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const h = tipped(e.target);
    if (h === host) return;
    if (!h) return hide();
    clearTimeout(soon);
    soon = setTimeout(() => show(h), host ? 0 : SHOW_AFTER);
  });
  document.addEventListener('pointerout', (e) => {
    if (e.pointerType === 'touch') return;
    const from = tipped(e.target);
    if (from && from.contains(e.relatedTarget)) return;
    if (!tipped(e.relatedTarget)) hide();
  });
  // A press acts: the label goes, but for a finger held still.
  document.addEventListener('pointerdown', (e) => {
    hide();
    if (e.pointerType !== 'touch') return;
    const h = tipped(e.target);
    if (h) soon = setTimeout(() => show(h), HOLD);
  }, { capture: true });
  const lifted = (e) => {
    if (e.pointerType !== 'touch') return;
    clearTimeout(soon);
    if (host) gone = setTimeout(hide, STAY_AFTER_TOUCH);
  };
  document.addEventListener('pointerup', lifted, { capture: true });
  document.addEventListener('pointercancel', lifted, { capture: true });
  // Moved off while held: not a hold.
  document.addEventListener('pointermove', (e) => { if (e.pointerType === 'touch' && !host && Math.hypot(e.movementX, e.movementY) > 6) clearTimeout(soon); }, { capture: true });
  document.addEventListener('focusin', (e) => {
    const h = tipped(e.target);
    if (h && h.matches(':focus-visible') && !h.matches('input[type="text"], input[type="number"], textarea')) show(h);
  });
  document.addEventListener('focusout', () => { if (host) hide(); });
  for (const t of ['scroll', 'wheel', 'keydown']) document.addEventListener(t, (e) => { if (t !== 'keydown' || e.key !== 'Tab') hide(); }, { capture: true, passive: true });
  window.addEventListener('resize', hide);
  window.addEventListener('blur', hide);
  return { show, hide, get host() { return host; } };
}
