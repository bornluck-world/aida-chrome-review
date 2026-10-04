/**
 * Keep a large paste in ChatGPT's composer as text.
 *
 * Above roughly ten thousand characters ChatGPT swallows a pasted block into a
 * file card — the words leave the message and become an attachment. For a
 * person that is often tidier. For a Flow conversation it is not: the transcript
 * no longer holds what was sent, and the run reads the transcript.
 *
 * **Only chatgpt.com.** Every other site here leaves a paste alone, so there is
 * nothing to correct on them, and a listener that touches a page it has no
 * reason to touch is one more thing that can break somebody's site.
 *
 * ## Why the listener is on `window`
 *
 * Measured, because the obvious placement does not work. On `document` with
 * capture, blocking the event still produced the file card: ChatGPT's own
 * handler is on `document` too and was registered first, so it had already run.
 * `window` is the first stop in the capture phase and nothing of ChatGPT's is
 * there, so stopping propagation from it means the site's handler is never
 * reached at all.
 *
 *   document capture, blocked  -> 12,000 chars, composer empty, 1 file card
 *   window   capture, blocked  -> 12,000 chars, composer empty, 0 file cards
 *   window   capture, replaced -> 40,000 chars, all in the composer, 0 cards
 *
 * ## Why `insertText` rather than letting the paste through
 *
 * The conversion is bound to the paste event, not to how much text the editor
 * ends up holding. The same content inserted with `execCommand('insertText')`
 * does not trigger it — measured to 100,000 characters and 400 lines. So the
 * paste is cancelled and re-performed as an insertion, which is the same result
 * by a route ChatGPT does not treat as a paste.
 */

/**
 * The composer, in every shape ChatGPT serves.
 *
 * Deliberately narrow: this must not fire on a paste into the search box, a
 * rename field, or a custom-instructions dialog, all of which are ordinary
 * inputs that should behave ordinarily. The current app's editor is matched
 * only inside a composer form (`data-composer-placement` is "home" or
 * "thread"), never as any contenteditable on the page.
 */
const COMPOSER = '#prompt-textarea, #mobile-composer-prompt, textarea[data-mobile-composer-prompt], form[data-composer-placement] [contenteditable="true"]';

function composerFor(target) {
  if (!(target instanceof Element)) return null;
  const found = target.closest(COMPOSER);
  if (found) return found;
  // A contenteditable paste can land on a text node's parent deep inside the
  // editor, so also accept anything *within* the composer.
  const composer = document.querySelector(COMPOSER);
  return composer && composer.contains(target) ? composer : null;
}

/**
 * AIDA's own paste, which must be left alone.
 *
 * When ChatGPT refuses a message as too long, Flow re-offers it as a paste
 * *precisely so* the site converts it to a file card — that conversion is
 * ChatGPT's own way around its length limit, and going as a file is the only
 * way the content gets through at all. Intercepting that one would undo the
 * fallback and leave the turn stuck.
 *
 * A DOM attribute rather than a property on the event: this listener runs in
 * the extension's isolated world and the dispatch may not, and an attribute is
 * the one channel both sides can always see.
 */
const DELIBERATE = 'data-aida-paste';

window.addEventListener(
  'paste',
  (event) => {
    if (document.documentElement.hasAttribute(DELIBERATE)) return;
    const data = event.clipboardData;
    if (!data) return;
    // An image or a real file is ChatGPT's business: attaching those is what
    // the user meant, and the file card is the right answer for them.
    //
    // Copying a file from Explorer puts **both** on the clipboard — measured:
    // `types` is `["text/plain", "Files"]` and `files.length` is 1 — so the
    // file check has to come first or a copied file would be pasted as its own
    // name. An image alone carries no `text/plain` at all, so the check below
    // would catch that one anyway; this is for the mixed case.
    if (data.files && data.files.length > 0) return;

    const text = data.getData('text/plain');
    if (!text) return;
    if (!composerFor(event.target)) return;

    // Cancel the paste and put the same text in by a route that is not one.
    event.preventDefault();
    event.stopImmediatePropagation();
    document.execCommand('insertText', false, text);
  },
  true,
);
