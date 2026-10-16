/* global mermaid */
/**
 * Inside the diagram frame: Mermaid source in, an SVG out.
 *
 * Asked by the panel with `{ id, source, dark }`; answers `{ id, ok, svg,
 * width, height }` or `{ id, ok: false, error }`. It answers only its parent,
 * the one window that could have asked. The SVG goes back as text, and the
 * panel shows it as an image, where nothing in it can run.
 *
 * `securityLevel: 'strict'`: labels are text, clicks are not bound. And
 * `htmlLabels: false` everywhere, so labels are SVG text rather than HTML in
 * a `foreignObject`, which is what an image draws most faithfully.
 */
(() => {
  const MAX_SOURCE = 50_000;
  let count = 0;

  /** The drawing's own size, from its viewBox, for the panel to lay out by. */
  function sizeOf(svg) {
    const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
    const box = (root.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
    const width = Number.isFinite(box[2]) && box[2] > 0 ? box[2] : 600;
    const height = Number.isFinite(box[3]) && box[3] > 0 ? box[3] : 400;
    return { width, height };
  }

  window.addEventListener('message', async (event) => {
    if (event.source !== window.parent) return;
    const { id, source, dark } = event.data ?? {};
    if (typeof id !== 'string' || typeof source !== 'string' || !source.trim() || source.length > MAX_SOURCE) return;
    const name = `aida-diagram-${count += 1}`;
    try {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: dark ? 'dark' : 'default',
        htmlLabels: false,
        flowchart: { htmlLabels: false },
        fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
      });
      // Parsed first: a source that does not parse is an error to report,
      // not a picture of a bomb to show.
      await mermaid.parse(source);
      const { svg } = await mermaid.render(name, source);
      window.parent.postMessage({ id, ok: true, svg, ...sizeOf(svg) }, '*');
    } catch (err) {
      window.parent.postMessage({ id, ok: false, error: String(err?.message ?? err).split('\n')[0].slice(0, 300) }, '*');
    } finally {
      // What a failed render leaves behind, so the next one starts clean.
      document.getElementById(name)?.remove();
      document.getElementById(`d${name}`)?.remove();
    }
  });

  window.parent.postMessage({ ready: true }, '*');
})();
