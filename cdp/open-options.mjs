/**
 * Land the launcher on AIDA's Setup page instead of a blank new tab.
 *
 * Has to run *after* `load-extension.mjs`, because the extension id does not
 * exist until the extension is loaded — which is why Chrome is started on
 * `chrome://newtab/` in the first place. This reuses that tab rather than
 * opening a second one, so a fresh start leaves exactly one window with the
 * page the user actually needs first.
 *
 * Never fatal. The browser and the agent are already up by the time this runs;
 * failing the whole startup because a convenience tab did not navigate would
 * turn a working environment into a red error message.
 *
 *   node cdp/open-options.mjs [extensionId]
 */
import { CdpSession, browserSocketUrl } from './cdp.mjs';

const EXTENSION_URL = (id) => `chrome-extension://${id}/options/index.html`;

async function main() {
  const [, , argId] = process.argv;
  const session = await CdpSession.connect(await browserSocketUrl());
  try {
    const { targetInfos } = await session.send('Target.getTargets');

    // Prefer the id we were handed; fall back to whatever extension is loaded,
    // so this still works when called by hand.
    const id = argId
      ?? targetInfos
        .map((t) => /^chrome-extension:\/\/([a-p]{32})\//.exec(t.url)?.[1])
        .find(Boolean);
    if (!id) {
      console.log('no extension loaded - skipping the Setup tab');
      return;
    }
    const url = EXTENSION_URL(id);

    if (targetInfos.some((t) => t.type === 'page' && t.url.startsWith(url))) {
      console.log('Setup already open');
      return;
    }

    // Reuse a blank tab if the launcher left one, rather than adding to it.
    const blank = targetInfos.find(
      (t) => t.type === 'page' && /^chrome:\/\/(newtab|new-tab-page)\/?|^about:blank$/.test(t.url),
    );
    if (blank) {
      const { sessionId } = await session.send('Target.attachToTarget', {
        targetId: blank.targetId,
        flatten: true,
      });
      await session.send('Page.navigate', { url }, sessionId);
      await session.send('Target.activateTarget', { targetId: blank.targetId });
    } else {
      const created = await session.send('Target.createTarget', { url });
      await session.send('Target.activateTarget', { targetId: created.targetId });
    }
    console.log(`Setup open: ${url}`);
  } finally {
    session.close();
  }
}

main().catch((err) => {
  console.log(`could not open Setup (${err.message}) - open it from the extension's menu`);
});
