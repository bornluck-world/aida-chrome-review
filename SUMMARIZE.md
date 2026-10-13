# AIDA — Decisions

Settled decisions, moved out of `PLAN.md` so that file stays a working document.

**Convention:** open questions and unbuilt work live in `PLAN.md`. Once something is decided or done, it moves here with its rationale and is removed there. Reopening a decision means editing this file, not silently doing something else.

| # | Decision | Date |
| --- | --- | --- |
| [D1](#d1) | Local HTTP agent, not Chrome Native Messaging | 2026-07-28 |
| [D2](#d2) | Agent-with-approval, not propose-only chat | 2026-07-28 |
| [D3](#d3) | Two front-ends: Chrome extension + local web portal (portal superseded by [D210](#d210)) | 2026-07-28 |
| [D4](#d4) | Execution off by default; `approve` is the working mode | 2026-07-28 |
| [D5](#d5) | Baton-passed duplex, not free-running | 2026-07-28 |
| [D6](#d6) | Stateless workers — spawn per turn | 2026-07-28 |
| [D7](#d7) | Browser tools scoped per peer; Codex gets none | 2026-07-28 |
| [D8](#d8) | Scope fixed at 15 cases, 4 families | 2026-07-28 |
| [D9](#d9) | ~~Web bridge build order: D3 → D1 → D4~~ | 2026-07-28 |
| [D10](#d10) | Explicitly out of scope | 2026-07-28 |
| [D11](#d11) | D4 built first; the web bridge is in scope, experimental | 2026-07-29 |
| [D12](#d12) | Transport is per site, not global — extension **and** CDP | 2026-07-29 |
| [D13](#d13) | Pause is a turn boundary; stop is the mid-stream control | 2026-07-29 |
| [D14](#d14) | Adapters are verified against live Chrome, not mocks | 2026-07-29 |
| [D15](#d15) | Bridge requests are addressed to a named browser, never broadcast | 2026-07-29 |
| [D16](#d16) | Every relay turn resumes the peer's own conversation id | 2026-07-29 |
| [D17](#d17) | Extension mode is the default for relay peers; CDP is the fallback | 2026-07-29 |
| [D18](#d18) | `maxTurns: 0` means unlimited — the turn cap is opt-out | 2026-07-29 |
| [D19](#d19) | Turn completion needs two signals, not a message count | 2026-07-29 |
| [D20](#d20) | Stop and pause unwind the loop differently, so only one of them was safe | 2026-07-29 |
| [D21](#d21) | The next prompt belongs to the run, not to the loop | 2026-07-29 |
| [D22](#d22) | `stop` answers "what do I click", not "is it still generating" | 2026-07-29 |
| [D23](#d23) | The thinking summary shares the answer's node, so no choice of node could fix it | 2026-07-29 |
| [D24](#d24) | A timeout should say which way it failed | 2026-07-29 |
| [D25](#d25) | A union of nested selectors is not a "message", and the outermost one talks | 2026-07-29 |
| [D26](#d26) | An attribute selector cannot test a value the site never sets | 2026-07-29 |
| [D27](#d27) | "What can AIDA reach" is a question you ask before starting a run | 2026-07-29 |
| [D28](#d28) | Two ways to type into a rich editor, and both were firing | 2026-07-29 |
| [D29](#d29) | Two more sites, and neither calls it "Send" | 2026-07-29 |
| [D30](#d30) | Whether a site needs an account is the first thing to know, and the probe cannot see it | 2026-07-30 |
| [D31](#d31) | Grant and revoke belong in the panel, because a panel click is user activation | 2026-07-30 |
| [D32](#d32) | Picking up a conversation already in progress | 2026-07-30 |
| [D33](#d33) | A completion rule with a vacuous clause, and how to notice | 2026-07-30 |
| [D34](#d34) | Grabbing and launching are two acts, not one | 2026-07-30 |
| [D35](#d35) | Startup is resumable and model tabs open only on demand | 2026-07-30 |
| [D36](#d36) | A composer is not readiness when the site is signed out | 2026-07-30 |
| [D37](#d37) | ChatGPT's signed-out mobile-web layout is a separate adapter shape | 2026-07-30 |
| [D38](#d38) | Chat replaces provider chat with a checkpointed ChatGPT → PowerShell Flow | 2026-07-30 |
| [D39](#d39) | Runtime state lives in the repository-local `.aida` directory | 2026-07-30 |
| [D140](#d140) | PowerShell jobs use a configurable visible, close-paused console | 2026-07-30 |
| [D141](#d141) | Flow calls are retained as inspectable PowerShell scripts | 2026-07-30 |
| [D40](#d40) | A pause outranks every progress state, enforced in `transition()` | 2026-07-30 |
| [D41](#d41) | Flow waits for the command to exit, not for the window to be closed | 2026-07-30 |
| [D42](#d42) | The extension is reloaded on every Chrome start, and a failed reload is fatal | 2026-07-31 |
| [D43](#d43) | `config.json` is a committed project file at the repository root | 2026-07-31 |
| [D44](#d44) | A Flow call runs *in* its script directory | 2026-07-31 |
| [D45](#d45) | Site routing is editable from the panel, live and persisted | 2026-07-31 |
| [D46](#d46) | Flow cards fold instead of vanishing; long tasks are split into steps | 2026-08-01 |
| [D47](#d47) | Flow defaults to Auto and a hidden window; the site is a picker | 2026-08-01 |
| [D48](#d48) | Resume steers the bound tab back; the conversation id must match exactly | 2026-08-01 |
| [D49](#d49) | Setup is automatic: sites install-granted, a known origin re-pairs | 2026-08-01 |
| [D50](#d50) | Flow logs both halves of the wire, minus the conversation text | 2026-08-01 |
| [D51](#d51) | Oversized results are pulled in parts; a refused send is caught | 2026-08-03 |
| [D52](#d52) | A read may be retried and a write may not; an unreadable page is an error | 2026-08-04 |
| [D53](#d53) | A command gets five minutes, and a timeout says so | 2026-08-04 |
| [D54](#d54) | The panel shows how long, because Flow will not impose how long | 2026-08-04 |
| [D55](#d55) | A rejection says nothing ran; the parser stops blaming the JSON | 2026-08-04 |
| [D56](#d56) | An unclosed payload means "still writing", not "truncated" | 2026-08-04 |
| [D57](#d57) | A run holds the machine awake, and the hold expires on its own | 2026-08-06 |
| [D58](#d58) | Flow drives DeepSeek, unfenced, because its code blocks are truncated | 2026-08-06 |
| [D59](#d59) | Flow drives Gemini — marker outside the block, payload inside it | 2026-08-12 |
| [D60](#d60) | The long part chains were self-inflicted; the composer was never the limit | 2026-08-12 |
| [D61](#d61) | A first run should not begin by changing a machine's security settings | 2026-08-13 |
| [D62](#d62) | A browser can run headless, and the thing that nearly stopped it was one word | 2026-08-13 |
| [D63](#d63) | The tab is borrowed for the send and handed straight back — where the site allows it | 2026-08-14 |
| [D64](#d64) | Chat had no door, and now has a model of its own behind it | 2026-08-14 |
| [D65](#d65) | Skills: one folder, per-surface scoping, and a request for tools that is never a grant | 2026-08-14 |
| [D66](#d66) | "Busy" usually means stuck, so reload once before believing it | 2026-08-14 |
| [D67](#d67) | Two hosted vendors, no adapter — a preset is three facts, not code | 2026-08-15 |
| [D68](#d68) | Keys move to `.aida/keys/`, and the environment still wins | 2026-08-15 |
| [D69](#d69) | One place to choose a model, one place to describe it | 2026-08-15 |
| [D70](#d70) | The system prompt is shown because it is sent | 2026-08-15 |
| [D71](#d71) | A flat list of models, with the live one tinted whole | 2026-08-15 |
| [D72](#d72) | Hosted models call tools, and the adapter owns the loop | 2026-08-15 |
| [D73](#d73) | A skill asks for a capability instead of naming models | 2026-08-15 |
| [D74](#d74) | The browser skill needed no new plumbing — PowerShell already reaches CDP | 2026-08-15 |
| [D75](#d75) | Each model opens its own window, measured against its own cache | 2026-08-15 |
| [D76](#d76) | The prompt is shown whole, and the agent composes the preview | 2026-08-15 |
| [D77](#d77) | The wordmark names the model, and each model brings its own knobs | 2026-08-15 |
| [D78](#d78) | A stuck extension page is replaced, not waited on | 2026-08-15 |
| [D79](#d79) | Weights are deleted by the agent's refusal, not the button's | 2026-08-15 |
| [D80](#d80) | A key can be typed into the panel, and one provider is rebuilt around it | 2026-08-15 |
| [D81](#d81) | Colour for the panel, plain text for the model | 2026-08-15 |
| [D82](#d82) | A hosted model gets its own shell ceiling, and never inherits `auto` | 2026-08-15 |
| [D83](#d83) | A skill for a small model picks commands whose output *is* the answer | 2026-08-15 |
| [D84](#d84) | Relay fails fast on a silent peer, and reloads a busy one | 2026-08-15 |
| [D85](#d85) | Flow and Relay serve skills as instructions only | 2026-08-15 |
| [D86](#d86) | Qwen3.5 does call tools; MiniCPM5 does not, and now for a reason | 2026-08-15 |
| [D87](#d87) | Effort is per model; a compacted conversation lives in the prompt, not in a faked turn | 2026-08-15 |
| [D88](#d88) | A native crash cannot be caught, so the agent is supervised | 2026-08-15 |
| [D89](#d89) | One `effort` for a provider is one too few | 2026-08-17 |
| [D90](#d90) | An empty file is a better instruction than a README | 2026-08-17 |
| [D91](#d91) | A tooltip that fits is still 200px of width | 2026-08-17 |
| [D92](#d92) | The chip is the button | 2026-08-17 |
| [D93](#d93) | An error you cannot clear stops being an error | 2026-08-17 |
| [D94](#d94) | The agent owns conversations, and `/chat` stays stateless | 2026-08-17 |
| [D95](#d95) | A synthetic user gesture reopens the side panel | 2026-08-17 |
| [D96](#d96) | Six panels, because the transcript was losing an argument with its settings | 2026-08-17 |
| [D97](#d97) | A field can be dropped between panel and agent with nothing to show for it | 2026-08-17 |
| [D98](#d98) | One working directory per conversation | 2026-08-17 |
| [D99](#d99) | Page and Tabs read through the debug port, not through a permission | 2026-08-17 |
| [D100](#d100) | The approval ceiling is a dropdown, and defaults to `auto` | 2026-08-17 |
| [D101](#d101) | A route that persists must be told where | 2026-08-17 |
| [D102](#d102) | Attach a tab's identity, not its contents | 2026-08-17 |
| [D103](#d103) | A conversation you cannot name is one you cannot find | 2026-08-17 |
| [D104](#d104) | The composer grows four lines, then it is yours | 2026-08-17 |
| [D105](#d105) | `max_tokens` counts thinking, so Compact was spending its whole budget on it | 2026-08-17 |
| [D106](#d106) | Clear is gone; New already did it, without the destruction | 2026-08-18 |
| [D107](#d107) | The transcript's scrollbar becomes a rail of the questions you asked | 2026-08-18 |
| [D108](#d108) | Overview shows the body that goes out, not its system half | 2026-08-18 |
| [D109](#d109) | Two rows, one shape: the model row is built like the session row | 2026-08-18 |
| [D110](#d110) | Two bugs the session picker was hiding | 2026-08-18 |
| [D111](#d111) | Delete asks first, and says what it is taking | 2026-08-18 |
| [D112](#d112) | Selector marks the element rather than describing it | 2026-08-18 |
| [D113](#d113) | The scrollbar comes back, and the rail stops needing protection | 2026-08-18 |
| [D114](#d114) | The context line counts, and 90% compacts itself | 2026-08-18 |
| [D115](#d115) | A mark, and how to find the element when the mark is gone | 2026-08-18 |
| [D116](#d116) | The preview names the skills that actually went in | 2026-08-18 |
| [D117](#d117) | Picking a conversation hands you its name; New hands you the composer | 2026-08-18 |
| [D118](#d118) | The mark lasts as long as you can see what it marks | 2026-08-18 |
| [D119](#d119) | The transcript remembers which model wrote each reply | 2026-08-18 |
| [D120](#d120) | Attach moves out of the composer and into a bordered bar | 2026-08-18 |
| [D121](#d121) | Every tooltip on an edge opens back into the panel | 2026-08-18 |
| [D122](#d122) | A finished reply comes back to you, ten seconds later | 2026-08-18 |
| [D123](#d123) | The grace period looks back, not forward | 2026-08-18 |
| [D124](#d124) | The chat bar is two groups, and the right one wraps whole | 2026-08-18 |
| [D125](#d125) | Tabs and picked elements are two sections, and either drops one at a time | 2026-08-18 |
| [D126](#d126) | Tool loops end on repetition, not on a round count | 2026-08-18 |
| [D127](#d127) | Compaction has a deadline, and says how long it has been going | 2026-08-18 |
| [D128](#d128) | Every message can be quoted, copied, or branched from | 2026-08-18 |
| [D129](#d129) | A rate limit is waited out, not failed | 2026-08-19 |
| [D130](#d130) | Clear-everything goes; each attachment already drops on its own | 2026-08-19 |
| [D131](#d131) | A file is attached by path, and the path is all that is sent | 2026-08-19 |
| [D132](#d132) | A message can carry a picture, in a shape that is nobody's dialect | 2026-08-19 |
| [D133](#d133) | A screenshot is measured in the page and taken from outside it | 2026-08-19 |
| [D134](#d134) | Screens, not just pages | 2026-08-19 |
| [D135](#d135) | The screenshot script is the thing the malware signature describes | 2026-08-19 |
| [D136](#d136) | A large paste stays text in ChatGPT | 2026-08-19 |
| [D137](#d137) | A refused message is offered again as a paste | 2026-08-19 |
| [D138](#d138) | The editor is asked what it holds with the whitespace taken out | 2026-08-19 |
| [D139](#d139) | Only a function's source is injected, and a disabled control is an answer | 2026-08-19 |
| [D142](#d142) | A helper explaining itself on stderr is not a failure, and PowerShell disagreed | 2026-08-20 |
| [D143](#d143) | The extension is chosen by name, because a seeded profile carries five | 2026-08-20 |
| [D144](#d144) | The first conversation is the panel's to make, and its failure is not silent | 2026-08-20 |
| [D145](#d145) | Line endings are pinned, because the tests read source as text | 2026-08-20 |
| [D146](#d146) | A turn ends when the task ends or the connection drops, and nowhere in between | 2026-08-20 |
| [D147](#d147) | The message cap stops being the limit; compaction is | 2026-08-20 |
| [D148](#d148) | Every turn says when it was said | 2026-08-20 |
| [D149](#d149) | A long run says how long it has been, not only which round | 2026-08-20 |
| [D150](#d150) | Chat renders shell colour, which Flow had been doing all along | 2026-08-20 |
| [D151](#d151) | Stopping is double-clickable too, and still leaves your browsers alone | 2026-08-20 |
| [D152](#d152) | A browser is named by its launcher, and the name stopped being only a label | 2026-08-20 |
| [D153](#d153) | The Chat tab reads the browser it is running in | 2026-08-20 |
| [D154](#d154) | The output cap is its own number, and a reply cut off by it asks for the rest | 2026-08-20 |
| [D155](#d155) | A reopened turn brings back its reasoning and its commands, and a long one is drawn from its end | 2026-08-21 |
| [D156](#d156) | A command is a file, not a command line | 2026-08-21 |
| [D157](#d157) | A turn is written down as it happens, and says what it cost | 2026-08-21 |
| [D158](#d158) | The harness can watch the traffic, not only the DOM | 2026-08-21 |
| [D159](#d159) | The harness can export a session; nothing above it can | 2026-08-21 |
| [D160](#d160) | A shell is a described thing, and bash is the second one | 2026-08-21 |
| [D161](#d161) | A launcher that is not a PowerShell script | 2026-08-21 |
| [D162](#d162) | Skills are gated, not rationed; and the CDP skill catches up | 2026-08-21 |
| [D163](#d163) | A session keeps every line it ever held; compaction is a record, not a deletion | 2026-08-21 |
| [D164](#d164) | A turn keeps its working, condensed as it happens, and sends it | 2026-08-21 |
| [D165](#d165) | Overview shows the parameters, resolved by the code that sends them | 2026-08-21 |
| [D166](#d166) | The transcript reads the markdown it is written in | 2026-08-21 |
| [D167](#d167) | A tool run is a thing you can name, collapse, and reconnect to | 2026-08-22 |
| [D168](#d168) | A second rail, down the other edge, going to the answer | 2026-08-22 |
| [D169](#d169) | Every 4xx and 5xx is asked again, and a failed turn can be asked again by hand | 2026-08-23 |
| [D170](#d170) | A dot for the end of the transcript, room where the working stops, and an Overview you can read | 2026-08-23 |
| [D171](#d171) | Setup can open the panel as a page, at an address it asks for rather than knows | 2026-08-23 |
| [D172](#d172) | Reasoning belongs to the round that did it | 2026-08-23 |
| [D173](#d173) | What a turn costs is not what it occupies, and a third rail for the commands | 2026-08-26 |
| [D173](#d173) | A chat turn is a thing the agent owns, not a thing a request does | 2026-08-25 |
| [D174](#d174) | A disconnect means a reader left; Stop says stop by name | 2026-08-25 |
| [D175](#d175) | A turn writes into the conversation it started in | 2026-08-25 |
| [D176](#d176) | A command waiting on a person parks the turn until one is there | 2026-08-25 |
| [D177](#d177) | The agent holds the machine awake itself | 2026-08-25 |
| [D178](#d178) | A fourth model source: a subscription signed into, not configured | 2026-08-26 |
| [D179](#d179) | A subscription's models are picked into the Chat dropdown, and it answers turns | 2026-08-27 |
| [D180](#d180) | Delete keeps the conversation; the word stays | 2026-08-27 |
| [D181](#d181) | A subscription speaks the house dialect — tools, skills, and streaming | 2026-08-27 |
| [D182](#d182) | A tool loop condenses its own history while it is still running | 2026-09-03 |
| [D183](#d183) | The Antigravity header names Go’s platform, not Node’s | 2026-09-05 |
| [D184](#d184) | An address nobody signed in with, and the guard it satisfied | 2026-09-10 |
| [D185](#d185) | A card that stays where you left it, and a wait you can stop | 2026-09-10 |
| [D186](#d186) | The sign-in leg had never been run, and Anthropic checks the parameter it omitted | 2026-09-10 |
| [D187](#d187) | The OAuth client is read off the installed extension, not copied into this repo | 2026-09-10 |
| [D188](#d188) | A conversation is bound to a model | 2026-09-10 |
| [D189](#d189) | The line named the model, and the model it named was the picker’s | 2026-09-10 |
| [D190](#d190) | The compaction budget was a fallback chain with no live link in it | 2026-09-11 |
| [D191](#d191) | `mode: 0o600` was documentation, and NTFS was not reading it | 2026-09-11 |
| [D192](#d192) | A compaction is not saved until its summary reaches memory | 2026-09-11 |
| [D203](#d203) | A page is not one document, and the picker only ever saw one of them | 2026-09-18 |
| [D204](#d204) | A miss falls through to the frames, and `undefined` is not a miss | 2026-09-19 |
| [D205](#d205) | Attach opens the machine's own file dialog, because a browser cannot name a path | 2026-09-20 |
| [D206](#d206) | A file dialog is prevented at every attach, because nothing can close one afterwards | 2026-09-20 |
| [D207](#d207) | The macOS arm of the file dialog, which is `choose file` and almost nothing else | 2026-09-21 |
| [D208](#d208) | A running command follows a clock, because the position test measures what it was just given | 2026-09-21 |
| [D209](#d209) | How long a reply took, derived from two stamps already on the record | 2026-09-21 |
| [D210](#d210) | The side panel itself, served on the agent's port, behind a password you set | 2026-09-22 |
| [D211](#d211) | The wordmark names the machine, not the model | 2026-09-22 |
| [D212](#d212) | A capture passes through what refuses it, and decrypts what is relaunched to trust it | 2026-09-22 |
| [D213](#d213) | Files and images from the web panel are uploaded (1 GB each, stored as time-hash), then attached by the path they land at | 2026-09-22 |
| [D214](#d214) | The user-agent tests read the captured headers from config.json | 2026-09-22 |
| [D215](#d215) | The web panel fits a phone, and is a centered column on a wide screen | 2026-09-22 |
| [D216](#d216) | One conversation on two devices: a revision, a merge, and an idle sync | 2026-09-22 |
| [D217](#d217) | The transcript is written off the event loop, atomically, behind a queue | 2026-09-22 |
| [D218](#d218) | Chat over a WebSocket: one turn loop, two wires, and a room per conversation | 2026-09-22 |
| [D219](#d219) | A turn says how long it took and what you can do with it, always; a finished command folds | 2026-09-22 |
| [D220](#d220) | The socket outlives its connections: what a client watches is the client's, not the socket's | 2026-09-22 |
| [D221](#d221) | A running turn always has a line that moves | 2026-09-22 |
| [D222](#d222) | A finished turn always says how long it took, on every device | 2026-09-22 |
| [D223](#d223) | After Send the transcript follows the turn, and pauses ten seconds while you use the panel | 2026-09-22 |
| [D224](#d224) | What another device says is scrolled to, smoothly, on the reader clock | 2026-09-22 |
| [D225](#d225) | A rename or a model pick reaches every device at once | 2026-09-22 |
| [D226](#d226) | A turn's commands are one bordered box, and a finished turn is drawn once from its record | 2026-09-22 |
| [D227](#d227) | The launchers check for `ws` before deciding npm install has already run | 2026-09-22 |
| [D228](#d228) | The command box folds: open while the turn runs, shut after, with a line saying how it went | 2026-09-22 |
| [D229](#d229) | Send is the signal: the question is saved at once, and the room is told the turn has begun | 2026-09-22 |
| [D230](#d230) | Every code block has a Copy at its bottom right, and copying works on the web panel over plain http | 2026-09-22 |
| [D231](#d231) | The live mark’s balloon is a log of what the connection did | 2026-09-23 |
| [D232](#d232) | Summarise lives in the command box: at the bottom when open, on the line when shut | 2026-09-23 |
| [D233](#d233) | One clock, not a counter: a conversation syncs on a timecode | 2026-09-23 |
| [D234](#d234) | The agent writes the turn down; no panel has to be open | 2026-09-23 |
| [D235](#d235) | A conversation’s settings reach every device, and a pane reads them when you open it | 2026-09-23 |
| [D236](#d236) | A conversation being compacted is locked, on every device | 2026-09-23 |
| [D237](#d237) | A compaction can be stopped from any device | 2026-09-23 |
| [D238](#d238) | The working line names the turn’s own clock | 2026-09-23 |
| [D239](#d239) | Reasoning is open, everywhere, and nothing folds it back | 2026-09-23 |
| [D240](#d240) | A dot opens what it points at, and the live mark is a button | 2026-09-23 |
| [D241](#d241) | Reasoning is asked for in the dialect each model speaks | 2026-09-23 |
| [D242](#d242) | A transcript reads in the order it was said | 2026-09-24 |
| [D243](#d243) | The live mark stops turning | 2026-09-24 |
| [D244](#d244) | What the official clients actually send, recaptured | 2026-09-24 |
| [D245](#d245) | A subscription cannot be signed in from another device, so it does not offer to | 2026-09-24 |
| [D246](#d246) | Tabs works from a phone, so the web panel stops hiding it | 2026-09-24 |
| [D247](#d247) | The web panel has one appearance again | 2026-09-24 |
| [D248](#d248) | Five wrong passwords lock the web login, and only a new password opens it | 2026-09-24 |
| [D249](#d249) | A fresh Mac gets its prerequisites without Homebrew or Xcode | 2026-09-24 |
| [D250](#d250) | The same five prerequisites on Windows, through winget | 2026-09-24 |
| [D251](#d251) | Any OpenAI-compatible endpoint, added from Models → API | 2026-09-25 |
| [D252](#d252) | A provider that cannot run keeps its place in the tick column | 2026-09-25 |
| [D253](#d253) | An added endpoint can be edited, and every API model is offered tools | 2026-09-25 |
| [D254](#d254) | A turn stopped while it was thinking can be saved | 2026-09-26 |
| [D255](#d255) | Choosing a conversation lets go of the dropdown | 2026-09-28 |
| [D256](#d256) | A compaction belongs to the conversation it started in | 2026-09-28 |
| [D257](#d257) | Coming back to a conversation mid-turn: the question is asked again, and the dots are true | 2026-09-28 |
| [D258](#d258) | A conversation started or deleted is announced to every device | 2026-09-28 |
| [D259](#d259) | The sync button reloads the list of conversations too | 2026-09-28 |
| [D260](#d260) | A moving hand and a highlight hold the transcript still | 2026-09-28 |
| [D261](#d261) | A × on every tab in the Tabs picker, and the browser is never left with none | 2026-09-28 |
| [D262](#d262) | Every tab in the picker shows its URL, with a Copy beside it | 2026-09-28 |
| [D263](#d263) | API and local models get tools and skills by default | 2026-09-30 |
| [D264](#d264) | machine-facts is off until ticked, for every model | 2026-09-30 |
| [D265](#d265) | Any conversation can be attached to another as a subagent | 2026-10-02 |
| [D266](#d266) | A round's agent calls run together, and an agent with no instruction is flagged and can be given one | 2026-10-04 |
| [D267](#d267) | Flow reads ChatGPT's current layout, and types into the composer on screen | 2026-10-05 |
| [D268](#d268) | A row in the Tabs picker is as tall as its content | 2026-10-05 |
| [D269](#d269) | The transcript zooms and pans, a switch leaves focus in the name box, and the machine name is not "model" | 2026-10-05 |
| [D270](#d270) | Overview reports the request a turn sends: Codex and Claude build it from `describe()`, and the subs store invents no rung | 2026-10-06 |
| [D271](#d271) | Claude asks for prompt caching, and its system prompt reaches the model | 2026-10-06 |
| [D272](#d272) | Loading covers for sign-in, the first view and a conversation switch; agents are `#aN`; the Chat tabs reordered | 2026-10-05 |
| [D273](#d273) | Capabilities and skills on two shelves, and skills installed from GitHub, a folder or a zip | 2026-10-05 |
| [D274](#d274) | OpenRouter caches the prefix, keyed by the conversation, and the gateway counts the cache once | 2026-10-06 |
| [D275](#d275) | The official clients' request fields: user agents, the billing line, and Antigravity's envelope, session and level | 2026-10-06 |
| [D276](#d276) | Prompt caching: the system prompt from stable to changing, Claude's second breakpoint, every adapter's cache counts, and Overview's order | 2026-10-06 |
| [D277](#d277) | Codex Fast mode is `service_tier: "priority"`, switched per conversation | 2026-10-06 |
| [D278](#d278) | In-turn compaction changes each result as few times as it can, so the cached prefix holds | 2026-10-06 |
| [D279](#d279) | The Claude subscription and Antigravity retry on the shared rule; Claude's 401 refresh runs; a fallback to Haiku is said beside the reply | 2026-10-06 |
| [D280](#d280) | On a phone Enter adds a line, and no Enter that picks an input-method candidate sends | 2026-10-06 |
| [D281](#d281) | The agent limit comes from config.json, a subagent's reply is kept whole, 400/404/422 retry once, and Codex's tier is a dropdown | 2026-10-06 |
| [D282](#d282) | Codex's tier is asked for only on the model it was set for, and only where it is offered | 2026-10-06 |
| [D283](#d283) | Codex's `prompt_cache_key` is a UUIDv7 made from the conversation id, kept on its record | 2026-10-06 |
| [D284](#d284) | Antigravity's requests carry the conversation's `labels.trajectory_id`, a UUIDv4 kept on its record | 2026-10-06 |
| [D285](#d285) | Codex's subscription refuses `prompt_cache_options`, `prompt_cache_breakpoint` and `prompt_cache_retention`; its cache stays best-effort | 2026-10-06 |
| [D286](#d286) | The Skills tab no longer shows the Capabilities list under it | 2026-10-06 |
| [D287](#d287) | A conversation can hold scheduled tasks, sent by the agent when their time comes | 2026-10-06 |
| [D288](#d288) | Opening a conversation no longer loses a line that is still being written | 2026-10-06 |
| [D289](#d289) | A scheduled task can repeat on a cron line, and can be a command run in a window | 2026-10-07 |
| [D290](#d290) | Scheduled tasks are named `#t1`, `#t2`… and can be dragged into any order, for display only | 2026-10-07 |
| [D291](#d291) | A scheduled task can be switched off, moved with ▲ ▼, and given a description; its head is one line | 2026-10-07 |
| [D292](#d292) | An open chat panel keeps the screen on; closing it falls back to a run's hold | 2026-10-07 |
| [D293](#d293) | A chat API, `/api/conversation-list` and `/api/<chat-id>/conversation`, on the aida password | 2026-10-07 |
| [D294](#d294) | The Agents tab's first model option reads "Its own model", with no model named beside it | 2026-10-07 |
| [D295](#d295) | Add task stays on screen at any panel size, and with the list scrolled | 2026-10-07 |
| [D296](#d296) | A scheduled command's window shows on Windows: opened by `cmd /c start`, not spawned detached | 2026-10-08 |
| [D297](#d297) | Manage: every conversation and every scheduled task in one tab; a new task starts off; Duplicate | 2026-10-08 |
| [D298](#d298) | A task whose time has passed can still be saved; it never fires, and its row says so | 2026-10-08 |
| [D299](#d299) | TeX in an answer is drawn: `$$`, `$`, `\[ \]`, `\( \)`, as Unicode and nodes, no library | 2026-10-08 |
| [D300](#d300) | A round's reasoning sits in the turn's box, right before the command it produced | 2026-10-08 |
| [D301](#d301) | Markdown a model writes: links with brackets and titles, www and email, entities, tasks, callouts, `math` fences; TeX layout | 2026-10-08 |
| [D302](#d302) | The screen stays on while a turn runs, a scheduled command waits, the panel is open, or Setup says always | 2026-10-08 |
| [D303](#d303) | Overview shows what the conversation is doing now, its subagent calls, and the agents it can ask | 2026-10-08 |
| [D304](#d304) | "Always keep the display on" is on by default; unticking it is remembered | 2026-10-08 |
| [D305](#d305) | The transcript magnifier enlarges the text and wraps it to the panel; no panning; buttons top left | 2026-10-08 |
| [D306](#d306) | Claude's prompt-cache length per conversation: a 5m / 1h dropdown beside the rung | 2026-10-08 |
| [D307](#d307) | A subscription's saved model list is fetched again when a ticked model is missing from it; a fallback list is never saved | 2026-10-08 |
| [D308](#d308) | A turn stopped from another device closes the stream of the device that started it at once | 2026-10-08 |
| [D309](#d309) | Refresh (the live mark) makes this chat's turn agree with the agent, and reads the models, settings, left-behind commands and the open tab | 2026-10-08 |
| [D310](#d310) | One turn at a time in a conversation, for panels too; every device is told a conversation is busy | 2026-10-08 |
| [D311](#d311) | The chat API also takes the agent's bearer token, from anywhere, with no password needed and no lock | 2026-10-08 |
| [D312](#d312) | A command that starts a local server no longer holds the turn: `background` for servers, an exited shell ends the run, Stop kills the command | 2026-10-13 |
| [D313](#d313) | The model may add agents and scheduled tasks itself, behind an off-by-default tick on the Agents and Scheduler tabs; a command task it adds is saved off | 2026-10-13 |
| [D314](#d314) | Refresh fetches the subscription's model catalog from the backend: it decides the list, hand-added models stay, new ones arrive unticked; CLI-made records no longer carry a stale list | 2026-10-13 |
| [D315](#d315) | Codex's built-in fallback model list updated to the backend's current catalog | 2026-10-13 |
| [D316](#d316) | On a PC without the Codex extension, Refresh no longer overwrites the saved User-Agent with the 0.153.0 floor, which got an old catalog; the floor is now 0.160.0 | 2026-10-13 |

> **Ordered as the file is**, which is the order the decisions were taken — so
> the number is an identifier, not a position. Two of them read oddly for that
> reason: **D140 and D141 sit between D39 and D42**, because they were written
> as a second D40 and D41 and carried those numbers for three weeks. Every
> inbound link meant the *other* pair, so the duplicates were the ones renumbered
> and they kept their place in the sequence.

---

## D1
### Local HTTP agent, not Chrome Native Messaging

A Chrome extension can't spawn a process, so something local has to. Two ways to reach it.

**Chosen:** a Node/Express server on `127.0.0.1`.

**Rejected:** Chrome Native Messaging — the "official" browser→process path, but stdio-only (no streaming HTTP, awkward for concurrent jobs), requires a registry-installed manifest per browser, and is reachable only by the extension.

**Why:** easier to build, debuggable with `curl`, and reusable later from a CLI or another client. The cost is a listening port, which is what makes §6 of the plan non-negotiable rather than nice-to-have.

## D2
### Agent-with-approval, not propose-only chat

**Chosen:** AIDA decides and executes within a policy. The human *gates*; they don't author.

**Rejected:** propose-only — AIDA suggests commands, the user copies and runs them.

**Why:** propose-only pushes the work back to the human and makes the shell integration decorative. Gating preserves human control at the point that matters (before execution) without making the user the transport. Consequence: the approval UI is core product, not a debug affordance.

## D3
### Two front-ends: Chrome extension + local web portal

> **Superseded in part by [D210](#d210)** (2026-09-22): the second front-end is
> now the side panel itself, served by the agent behind a password; the Vue
> portal is gone. The reasoning below for having two front-ends still holds.

**Chosen:** the agent serves a web UI on its own port *in addition to* the extension side panel. Shared UI components, two shells.

**Why:** the panel dies with the browser profile and can't be reached from elsewhere on the box; the portal survives independently, needs no extension installed, and is the natural home for long-running conversation controls. The panel keeps what the portal structurally can't have — page access.

**Consequences:** the origin allowlist holds exactly two entries. A cookie session introduces CSRF, which a bearer-only API did not have — hence the CSRF token and `SameSite=Strict`. The portal is a second *shell*, not new cases; the count stays at 15.

**Do not** relax the origin check to make the portal work. That is the tempting shortcut and it is the wrong one.

## D4
### Execution off by default; `approve` is the working mode

**Chosen:** `off` | `approve` | `allowlist` | `auto`, defaulting to `off`.
MCP- and Web-origin execution have separate ceilings that cannot be more
permissive than the local one. `auto` was added with Flow in [D38](#d38); it is
never selected by page content.

**Rejected:** a blocklist of dangerous commands. On a language with `Invoke-Expression` and encoded commands, a blocklist is decoration.

**Why:** page content flows into the same context that proposes commands, so prompt injection — not user error — is the realistic threat. Being comfortable with `allowlist` in your own side panel is not consent for an external agent to run commands unattended.

## D5
### Baton-passed duplex, not free-running

**Chosen:** exactly one side holds the turn; AIDA hands it over on `post()`.

**Rejected:** both agents active concurrently.

**Why:** two agents writing one filesystem is a merge-conflict problem wearing an AI costume. Baton is serializable, debuggable, and sufficient for every case that motivated duplex.

## D6
### Stateless workers — spawn per turn

**Chosen:** spawn the worker per turn (`codex exec`, `claude -p`); it works, reports, exits.

**Rejected:** a long-lived worker session held across turns.

**Why:** three things fall out of it at once — resume works (nothing to preserve; re-spawn with the transcript), stop is enforceable (AIDA owns the PID), and idle polling costs nothing. A long-lived session survives none of a pause of real duration: process gone, context gone.

## D7
### Browser tools scoped per peer; Codex gets none

**Chosen:** tools registered per session identity, not globally. Codex/GPT peers get shell (stricter policy) and no browser access.

**Why:** one Chrome, one profile, one cookie jar. There is no way to scope "may read GitHub but not Gmail" while sharing a profile — cookies don't work that way. Browser tools carry the user's full logged-in authority, so the only real control is *who gets them at all*.

This is a decision, not an oversight. Supporting measures: dedicated Chrome profile, origin allowlist on browser tools, read-only by default, never expose cookies as a tool, strip credential-shaped material before page content enters a transcript.

## D8
### Scope fixed at 15 cases, 4 families

A standalone, B MCP server, C orchestration, D web bridge. Catalogued in `PLAN.md` §13.

**Why fixed:** they're ~5 mechanisms wearing different hats — side-panel chat, MCP server, process spawn, broker state machine, DOM bridge. Naming the set prevents the case count from drifting every time a new topology comes up; new topologies should map onto an existing mechanism or justify a new one.

## D9
### ~~Web bridge build order: D3 → D1 → D4~~

> **Superseded by [D11](#d11).** D4 was built first. The reasoning below still
> holds for D1 vs D3 — it just mispredicted which case was cheapest, because it
> assumed D4 needed the Phase 6 broker. It did not.

**Why this order:**

- **D3** (Claude → AIDA → ChatGPT web) is least fragile — AIDA drives, so there's no marker convention to drift and no tolerant parser to write. Also the one case in family D where Claude Desktop works, because Claude is the *caller*.
- **D1** adds the marker protocol, which is the fragile part.
- **D4** adds a second DOM surface — best control model of anything in the plan, worst durability.

## D10
### Explicitly out of scope

| Excluded | Reason |
| --- | --- |
| Free-running concurrent duplex | See [D5](#d5) |
| Multi-user | Static token assumes one machine, one person. Multi-user means real sessions. |
| Delegation depth > 1 | Loop protection — workers cannot delegate onward |
| Driving Claude Desktop programmatically | Not possible. It can call out; it cannot be made to take a turn. Use Claude Code. |

## D11
### D4 built first; the web bridge is in scope, experimental

**Chosen:** build **D4** (`chatgpt web ⇄ aida ⇄ claude web`) ahead of D1 and D3, and treat family D as in scope but experimental — quarantined selectors, off by default (`relay.enabled`), not part of the shipped default surface.

**Rejected:** the [D9](#d9) order, and leaving family D as an open question.

**Why:** D9 assumed D4 needed the Phase 6 broker — a conversation store, session binding, `await_turn`, the baton state machine. It doesn't. **Both peers hold their own conversation state server-side**, so the relay needs only a transcript and a baton in memory. That collapses D4 from "the last and hardest case" to a few hundred lines, and it makes D4 *cheaper* than D3, which is still blocked on the `claude` CLI.

D1 and D3 remain unbuilt for a reason unrelated to difficulty: both need a local `claude` binary that isn't installed.

**Consequences:** the relay's control model ([D13](#d13)) had to be real from day one, since the Phase 6 checkpoint store it would otherwise have inherited doesn't exist. Termination caps carry the weight — see `PLAN.md` §13.7.

## D12
### Transport is per site, not global — extension **and** CDP

**Chosen:** each peer declares how AIDA reaches it (`via: "extension" | "cdp"`), defaulting to CDP when a `port` is present. Both backends are live at once and `webchat.sites` fans out to each, asking it only about the sites it owns.

**Rejected:** one global transport setting; and extension-only, which was the original design.

**Why:** `chrome.tabs` is scoped to the browser the extension lives in. An extension in Chrome A **can never see tabs in Chrome B** — so an extension-only relay structurally cannot connect two peers signed into different accounts, which is the entire point of D4. CDP has no such limit, and no MV3 worker to die mid-turn.

But CDP isn't a strict upgrade: the extension browser is the user's *interactive* one, with the side panel, page context, and the approval UI. Keeping both, routed per site, is what makes the intended topology work:

```
19222 (extension) ── AIDA agent ── CDP ──▶ 19223
```

**Consequences:** a failed backend must be reported as `backendUnavailable`, distinctly from a denied permission. Collapsing them into `granted: false` sends you debugging the wrong problem — it did exactly that during testing, which is why there's a test pinning the distinction.

## D13
### Pause is a turn boundary; stop is the mid-stream control

**Chosen:** three separate controls, and `pause` is explicitly **not** an interrupt.

| | Acts on | In-flight turn | Resumable |
| --- | --- | --- | --- |
| `pause` | the loop | **finishes** | yes — clean checkpoint |
| `stop` | the turn generating right now | killed mid-generation | yes — replays that turn |
| `end` | the conversation | — | no |

**Rejected:** a single "halt" control, and making `pause` interrupt generation.

**Why:** a turn cut mid-generation leaves a *partial* reply that is about to be relayed to the other peer as if it were complete. The turn boundary is the only point where the transcript is coherent, so it's the only safe checkpoint — pausing there means resume needs no reconstruction at all.

That leaves a real need to halt a runaway generation, which is what `stop` is for: it clicks **the peer site's own stop control**, a genuine hard stop the vendor already implements. After a stop the run sits in `paused`, not dead, so retry / retry-with-steer / accept-partial stay available.

**Consequence, worth stating plainly:** *AIDA cannot freeze a turn mid-sentence and hold it there.* Pause the loop, or stop the generation. There is no third thing.

## D14
### Adapters are verified against live Chrome, not mocks

**Chosen:** verify site adapters by injecting the **shipped page functions** — the exact exports from `extension/lib/sites/index.js` — into a real signed-in page over CDP. Tests cover routing, policy, and control flow; they do not attempt to cover DOM coupling.

**Rejected:** mocked DOM fixtures for the site adapters.

**Why:** a fixture asserts that the code matches the fixture, and the fixture is written from the same misunderstanding as the code. Every real bug here was invisible to that approach:

- `executeScript` defaults to an **isolated world** — React never saw injected input, so nothing was ever sent, while the call returned `ok: true`
- the send control doesn't exist until the composer has text, so probing it too early reports a false failure — and querying it too early silently falls through to an untrusted Enter that rich-text editors ignore
- MV3 workers die, taking the bridge's reconnect loop with them
- SPA navigation destroys the execution context mid-call
- an ancestor selector matched and relayed a screen-reader label plus a duplicate reply

**Consequence:** third-party markup changes on someone else's schedule, so `GET /relay/sites` probes every adapter against the live page on demand. Selector rot is then a thing you check, rather than a stalled run you diagnose.

## D15
### Bridge requests are addressed to a named browser, never broadcast

**Chosen:** the agent holds a map of `instance name → SSE stream`. Every `bridge.call` names its target. Each extension declares its name (`chrome.storage.local.instance`, set on the options page) as a query parameter when it opens the stream.

**Rejected:** broadcasting to all attached clients and taking the first reply — which is what the code did.

**Why:** it was silently wrong the moment a second browser attached. `bridge.call` looped over every client and resolved on whichever answered first; the others' replies were dropped as "late". For a read that is merely non-deterministic. For `webchat.submit` it means **both browsers type and send the prompt**, and the relay records one of the two answers. Extension mode on 19222 *and* 19223 is unreachable without this.

**Consequences:**

- With several browsers attached and no `instance` named, a call **errors** (`instance_required`) rather than picking one. Guessing sends a prompt to the wrong peer, which is worse than failing.
- With exactly one attached, the name is optional — the single-browser case stays as simple as it was.
- Renaming has to **restart the bridge**: the name is only sent when the stream opens, and `startBridge()` no-ops while one is running, so the keepalive alarm will never force a reconnect on its own.
- `/health` gained `browsers` (attached right now). `frontends` counts *paired origins* and read `1` for an entire session while nothing was connected at all — it is not a liveness signal and should not be read as one.

## D16
### Every relay turn resumes the peer's own conversation id

**Chosen:** derive each peer's conversation id from the **tab URL**, pin it on the run at first sight, and pass it back on every subsequent submit so the transport navigates there if the tab has drifted. Seedable via `POST /relay` so a run can continue an existing conversation.

**Rejected:** relying on the tab staying put, and reading the id from an injected page function.

**Why:** without pinning, a turn lands in whatever chat the tab happens to be showing — the user clicked away, the SPA reset, a previous run left it elsewhere — and the peer answers with no memory of the exchange it is supposed to be continuing. The failure is silent and reads as the model being stupid rather than as a lost thread.

Deriving from the URL rather than the DOM matters: both transports already know the tab's URL, so this needs no new selector and no new injected function. It is the one piece of per-site state that is *not* DOM-coupled, and it should stay that way.

**Consequences:** a site with no conversation id is a supported state, not a failure. A **signed-out ChatGPT never leaves `https://chatgpt.com/`** and has no id, so it reports `null` and resume is simply unavailable there. `conversations` on the run snapshot shows exactly which peers are pinned; a peer missing from it is a peer that cannot be resumed.

## D17
### Extension mode is the default for relay peers; CDP is the fallback

**Chosen:** relay peers are reached through the extension by default, one named browser each ([D15](#d15)). CDP stays supported for peers where no extension can be installed.

**Rejected:** CDP as the primary transport, which is where [D12](#d12) had effectively left it.

**Why:** the extension is the surface the user actually has — side panel, approval UI, page context, and the relay controls all live there. Driving a browser over a debug port also means running that browser with `--remote-debugging-port`, which is a standing local attack surface for as long as it is open. D12's finding still holds (only CDP can reach a browser the extension isn't installed in), so CDP is not removed — it is the fallback rather than the default.

**Consequence, and it is not free:** the extension path is subject to browser rules CDP is not. A background tab cannot take focus, so `execCommand('insertText')` writes nothing and the send control never renders — the transport now activates the tab within its window before typing. Expect more of this class: anything requiring focus, visibility, or user activation behaves differently through the extension, and CDP working is **not** evidence the extension leg works.

## D18
### `maxTurns: 0` means unlimited — the turn cap is opt-out

**Chosen:** `maxTurns` accepts `0` for unlimited, or an integer from 1 to `MAX_TURNS` (2147483646). Anything else is rejected at run creation with `invalid_limits`. Default stays 12.

**Rejected:** a hard ceiling with no escape, and accepting a large number as a proxy for "unlimited" — which silently becomes a different thing when someone later compares against it.

**Why:** a supervised relay that the human is watching has a legitimate reason to run until *they* stop it, and forcing a made-up number leads to picking 9999 and pretending. Validating up front also means a bad value fails when the run is created rather than behaving strangely on turn one.

**The cost, stated plainly:** `PLAN.md` §13.7 names the hard turn cap as the primary circuit breaker, and `0` removes it. What remains is:

- **wall clock** (`maxWallMs`, 20 min default, not accruing while paused)
- **repetition detection** — near-identical replies N turns apart
- the per-turn timeout, which catches a stalled peer but not a productive infinite loop

Two models agreeing politely forever is the *default* failure mode of this topology, not an edge case, and it is exactly the mode repetition detection is weakest against — agreeable paraphrase is not near-identical text. So `maxTurns: 0` should be treated as "I am watching this", not as a setting to leave on. It is deliberately not the default.

## D19
### Turn completion needs two signals, not a message count

**Chosen:** `before` is a baseline of `{ count, text }` — the number of reply nodes *and* the last reply's text. A turn has started when the count grows **or** the last reply's text differs from the baseline.

**Rejected:** the message count alone, which is what it was.

**Why:** chat UIs virtualize their transcripts. **ChatGPT can reuse its final assistant node and replace the text inside it**, so a whole new response arrives with the count unchanged. The relay then waits for a reply that has, in fact, already been delivered, and the turn dies on the timeout minutes later with the answer sitting on screen.

Text alone is not sufficient either — it is empty before the first render, and an unchanged count is genuinely correct while a reply streams into a *new* node. Neither signal is reliable on its own, which is why both are kept.

**Consequence:** `before` is an object on the wire. `pagePoll` still accepts a bare number so an in-flight run started against the old shape does not break mid-flight, but nothing should emit one.

## D20
### Stop and pause unwind the loop differently, so only one of them was safe

**Chosen:** one loop per run, enforced by a `looping` flag; `stop()` signals the in-flight turn to abandon itself and waits for it to unwind before reporting; an abandoned turn rolls its counter back.

**Rejected:** letting `resume()` call `loop(run)` unconditionally, which is what it did.

**Why:** the two controls unwind the loop by different routes and only one of them finishes the job. `pause()` sets `PAUSING` and the loop *itself* observes it, sets `PAUSED`, and returns — by the time the state says paused, the loop has exited, so restarting it is correct. `stop()` set `PAUSED` **directly**, while the turn in flight was still inside `askPeer`'s poll loop. A resume arriving then started a *second* loop over the same run: two batons, both peers asked at once, and the turn counter climbing without replies. Every further stop/resume added another loop.

This is why the pause path looked correct for as long as it did — it is correct. The bug was reachable only through Stop, and only when a resume followed it.

**Consequence:** `resume()` returns false (409) while a loop is still unwinding, rather than silently stacking. A stopped turn re-asks the same peer the same prompt on resume, because a turn interrupted mid-generation was never answered and its half-reply is not something to hand a partner.

## D21
### The next prompt belongs to the run, not to the loop

**Chosen:** `run.pending` holds the prompt the next turn will send.

**Rejected:** the local `let message = run.goal` inside `loop()`.

**Why:** pause and stop both unwind the loop, and resume restarts it from the top — where the local reinitialised to the goal. Every resume therefore replayed the **opening message** instead of the partner's last reply, silently rewinding the exchange. It never errored, because both peers keep their own history server-side and simply answered the older question.

**Consequence:** this was live for as long as pause/resume existed and was reported as working. It was verified only as far as "the run pauses and restarts" — nobody had read the prompt text on the far side. Behaviour that is *plausible when wrong* needs its content checked, not just its state machine.

## D22
### `stop` answers "what do I click", not "is it still generating"

**Chosen:** an optional per-site `generating` selector, defaulting to `stop`. Claude uses `[data-is-streaming="true"]`.

**Rejected:** `Boolean(querySelector(sel.stop))` everywhere, which is what it was.

**Why:** the two are different claims, and claude.ai keeps its **"Stop response" button mounted, visible and enabled while idle**, next to a disabled "Send message". Deriving generation from the button's existence pinned `generating` true forever, so the settle rule could never fire and **every Claude turn died at the turn timeout with a complete reply on screen**. The default is still right for sites that mount the control only while generating.

**Consequence:** a site can now say how to tell it is busy separately from how to interrupt it. `data-is-streaming` is used here as a boolean only — as *text* it carries a "Claude responded:" screen-reader label plus a duplicate of the reply, which is why the message selector still must not use it.

## D23
### The thinking summary shares the answer's node, so no choice of node could fix it

**Chosen:** an optional per-site `text` selector naming the element that holds the reply itself. Claude uses `.standard-markdown`.

**Rejected:** picking a different *match* — which is what the code comment assumed for months, and what could never have worked.

**Why:** with extended thinking on, Claude renders the reasoning summary and the answer as **two rows of one grid inside a single `.font-claude-response`**. `innerText` returns the summary — twice, because the collapsed control repeats its own label — and only then the answer. Since both live in the same node, "capture the last match" and "capture a different match" are the same wrong text. Verified live on a reply that had both: 652 chars via `innerText`, 501 via `.standard-markdown`, and the 501 is the answer alone.

**Consequence:** when a site sets `text`, it is used **exclusively** — no `innerText` fallback. A fallback would quietly reintroduce the summary the moment the selector stopped matching, and a turn that times out is easier to diagnose than one that relays the wrong half of a message. `pageSubmit` must read its baseline the same way, or the baseline and the poll measure different strings for the same message.

## D24
### A timeout should say which way it failed

**Chosen:** `turn_timeout` carries the state the polls actually observed — never started, started but produced no text, still generating, or never settled.

**Why:** the four have unrelated causes and the bare message sent you looking in the wrong place every time. The distinction that earned this: a **signed-out or throttled ChatGPT accepts the prompt, mounts an assistant node with a thinking placeholder, and never renders any text**. That is indistinguishable from a broken selector or an undelivered prompt if all you are told is that time ran out.

**Consequence:** the message names the likely cause where one is knowable, e.g. *"the site opened a reply but produced no text — it accepted the prompt and stalled (a throttled or signed-out session looks exactly like this)"*.

## D25
### A union of nested selectors is not a "message", and the outermost one talks

**Chosen:** Gemini's `message` is `model-response message-content` — one element, scoped to a model turn.

**Rejected:** `model-response, .model-response-text, message-content`, which is what the unverified adapter guessed.

**Why:** those three are **nested**, not alternatives. One reply matched all three, so the message count grew by three per turn and "the last match" meant "the innermost element", which is a property of the markup rather than a decision. It happened to yield the right text, which is the worst kind of working.

The outermost was also actively wrong: `model-response` innerText reads **"Gemini said\n\n<reply>"** — a screen-reader label that would have been relayed to the peer verbatim. Gemini labels user turns the same way (`user-query`, "You said"). This is the third site where the accessible name and the reply share an element, after Claude's `[data-is-streaming]` ("Claude responded:") and its collapsed thinking control.

**Consequence:** a comma in a `message` selector deserves suspicion — it reads as "any of these" but behaves as "all of these, in document order". Prefer one element scoped by an ancestor. Verified live signed out: the adapter's `composer`, `send`, `stop` and `conversation` pattern were all already correct, so the guessed adapter was one selector away from working and nobody could have known which.

**Also learned:** Gemini gets a conversation id signed out (`/app/<hex>` after the first send), so resume works there — unlike ChatGPT, which stays on the root. "Signed out" does not imply "no resume"; it has to be checked per site.

## D26
### An attribute selector cannot test a value the site never sets

**Chosen:** DeepSeek's `send` is `div[role="button"].ds-button--primary.ds-button--filled`.

**Rejected:** `div[role="button"][aria-disabled="false"]`, which was the guess.

**Why:** DeepSeek's controls carry **no `aria-disabled` attribute at all**, so requiring the value `"false"` excludes every one of them — the selector matched nothing, on every page, always. `[attr="false"]` is not "not disabled"; it is "explicitly says false", and the two differ exactly when the site omits the attribute, which is the common case. `:not([aria-disabled="true"])` would have been the safe spelling.

Its `message` selector repeated Gemini's mistake ([D25](#d25)) — `.ds-markdown, [class*="ds-markdown"], [class*="markdown"]` matched a reply *and* its own paragraph children, so one reply counted as two. Scoped to `.ds-message .ds-markdown`.

**Consequence:** DeepSeek is verified end to end through the relay — a turn produced a correctly-extracted reply and pinned its conversation id, and the guessed `/a/chat/s/<uuid>` pattern was right. Its `stop` selector remains **unverified and suspected absent**: repeated sampling during a live generation found no control matching "stop" by aria-label or class. If it truly has none, `generating` is always false there and completion rests on the weaker text-settled clause alone.

DeepSeek also virtualizes its transcript (`ds-virtual-list`), so the message count counts *rendered* nodes, not the conversation — which is what [D19](#d19)'s `{count, text}` baseline exists to survive.

## D27
### "What can AIDA reach" is a question you ask before starting a run

**Chosen:** a third panel tab, **Models**, holding the web-chat adapter list; the provider picker folded into **Chat**; the Providers tab removed.

**Rejected:** the site list as a strip inside the relay console, and providers behind their own tab.

**Why:** the two were miscategorised in opposite directions. Adapter availability is not a *relay* concern — you ask it before deciding to start a run, and when not relaying at all — so burying it in the relay console meant opening a run to find out whether a peer was reachable. The provider picker is the reverse: it only ever affected chat turns, so its own tab put the setting one navigation away from the only thing it changes.

**Consequence:** the probe is no longer polled. It injects into every matching tab, which is far too expensive for a timer; the relay view fetches it once for its peer dropdowns and Models refetches on entry or on demand. The Models tab also carries the caveat the probe cannot express: **READY means the composer was found, not that the site will answer** — a signed-out session can be READY and still refuse.

## D28
### Two ways to type into a rich editor, and both were firing

**Chosen:** `pageSubmit` dispatches its synthetic `input` event **only when `execCommand` did not already insert the text**, and waits for the editor to settle before clicking send.

**Rejected:** dispatching the event unconditionally, and clicking send the instant the control is found.

**Why:** `execCommand('insertText')` emits its own `input` event. An editor that also acts on the synthetic one inserts the prompt **twice** — and because the selection-replace does not clear Kimi's Lexical model either, every turn appended to the last. Observed live with the same prompt sitting in the composer three times over, never sent.

The second half is subtler. On ChatGPT, Claude and Gemini the send control **does not exist until the composer has text**, so polling for it waits for the editor by accident. **Kimi's send button is always mounted**, so the poll found it on the first tick and clicked before Lexical had processed the insertion; Kimi then submitted its own still-empty model. Nothing was sent, the click reported success, and the turn died on the timeout with the prompt visible on screen.

The DOM having the text is not the same as the editor having it — these editors keep their own model and reconcile asynchronously, and it is the model that submit reads. That cannot be waited on precisely from the page, so a short settle is the honest fix.

**Consequence:** verified by `kimi ⇄ deepseek`, 4 clean turns with both conversations pinned. The general lesson is that **"the send control exists" was standing in for "the editor is ready"** on every site that happened to gate the button on content, and the accidental coupling only showed up on the first site that did not.

## D29
### Two more sites, and neither calls it "Send"

**Chosen:** Grok (`grok.com`) and Perplexity (`perplexity.ai`) adapters.

**Why it is worth recording:** both label their submit control **"Submit"**, not "Send" — Grok as `data-testid="chat-submit"`, Perplexity as `aria-label="Submit"`. The `button[aria-label*="Send" i]` shape that every earlier adapter leans on matches **nothing** on either. A guessed adapter would have probed READY (the composer is found) and then timed out on the first turn.

Grok is the only site so far that labels its turns outright — `data-testid="assistant-message"` and `data-testid="user-message"` — so its `message` selector needs no scoping tricks. Perplexity's answer is a single `.prose` per turn, and none sit inside a user turn.

**Consequence:** both are unverified end to end. Their host permissions cannot be granted from CDP — Chrome's native bubble needs a human click — so neither has been driven through a live turn, and their `stop` selectors remain guesses.

## D30
### Whether a site needs an account is the first thing to know, and the probe cannot see it

**Chosen:** each adapter declares `login: 'optional' | 'required'`, and the Models tab groups by it — *Works without signing in* (ChatGPT, Gemini) and *Needs an account* (Claude, DeepSeek, Kimi, Perplexity, Grok).

**Why:** READY only means a composer was found. Every stalled run this project has hit came down to an account or a quota, not a selector: a signed-out ChatGPT mounting an empty reply, a signed-out Gemini leaving its stop control stuck on, DeepSeek redirecting to `/sign_in`, Kimi opening a login dialog on send. The probe reports all four as a healthy-looking row, so the one fact that predicts them was the one fact the UI did not carry.

`login` travels **on the row** from `webchat.sites()`, along with the origin to request, rather than the panel keeping its own site table. The options page keeps such a copy and it drifted the moment a site was added — twice this session.

**Consequence:** the grouping is a claim about the site, so it has to be maintained by hand. Kimi is `required`: its signed-out shell renders a normal composer and send control, but Send opens the login dialog and no chat turn begins.

## D31
### Grant and revoke belong in the panel, because a panel click is user activation

**Chosen:** per-row Grant/Revoke plus a single **Grant all** in the Models tab, calling `chrome.permissions.request` directly.

**Rejected:** leaving it to the options page or `cdp/grant-site.mjs`.

**Why:** `chrome.permissions.request` requires user activation, and that is exactly what the panel has and a script does not. `grant-site.mjs` exists only to fake it with synthetic `Input` events, and it fails on any site whose prompt Chrome decides to escalate — Grok and Perplexity both refused it all session.

Grant-all issues **one** request with every missing origin rather than looping. A loop would raise a prompt per site (seven in a row is something people click through unread) and, worse, would lose the single user activation after the first `await` and silently fail on the rest.

**Consequence:** permissions are still **not** granted at install. That is deliberate and unchanged — an install-time grant over seven signed-in chat sites is precisely the blast radius this project keeps optional. "Default grant" is the default *action*: Grant is the offered verb, and Grant all is one click away.

A dismissed prompt resolves `false` rather than throwing, so the panel reports that explicitly — otherwise the only symptom is a row that quietly did not change.

## D32
### Picking up a conversation already in progress

> **Superseded by [D34](#d34).** The read endpoint and its reasoning stand; the
> one-click grab-and-launch described below was split into two steps.

**Chosen:** *Grab last & start* beside *Start relay*. It reads the source's most recent reply, uses it as the opening message, and makes the **partner** the opener.

**Why the partner opens:** the point is that the source has already spoken and the other peer should answer *that*. Keeping the source as opener would hand it its own last message and ask it to reply to itself. This is the one place where the launcher's usual "the run starts from the source" reading inverts, so the button says so and the hint repeats it after launch.

The source's conversation id is pinned from the same read, so the run continues the thread the message came from instead of opening a fresh chat beside it. Verified live: grabbing Kimi's last reply and handing it to DeepSeek produced a direct answer to it, with both conversations pinned.

**Why it reads through `webchat.poll`:** with a zeroed `{count, text}` baseline, the text comes out exactly as a relayed turn would extract it — honouring the site's `text` selector, so a Claude or Kimi reply arrives without its reasoning attached. A separate read path would be free to disagree with the relay about what the reply even is, which is the entire class of bug the `text` selectors exist to close ([D23](#d23)).

**Consequence:** the grabbed text is written into the composer before the run starts. It is about to be sent to another model, and a silent grab gives no chance to notice it picked up the wrong thing.

The site travels as a **path segment** (`/relay/last/:site`), not a query parameter: the extension proxies panel calls through a strict `/^[a-zA-Z0-9/_-]*$/` allowlist that rejects `?site=`. Loosening that to gain a query string would be the wrong trade — it guards a proxy that forwards whatever it is handed.

## D33
### A completion rule with a vacuous clause, and how to notice

**Chosen:** when a turn never once observes `generating`, the quiet window is tripled before its text is accepted.

**Why:** "done" is two clauses — the site is not generating **and** the text has held still. **DeepSeek satisfies the first clause vacuously: it has no busy affordance at all.** Fingerprinted every button, `role="button"` and any stop/loading/streaming-ish class every 400ms across a 2,536-character streaming reply — 23 samples taken while the text was still growing — and diffed against idle. Nothing appears while it generates. The earlier note called this "unverified and suspected"; it is now confirmed.

So on DeepSeek the rule silently degraded to text-stability alone, which is the clause that cannot tell a finished answer from a mid-stream pause longer than the window.

**Rejected:** a per-site `quietMs`, and inventing a selector to stand in for a control that does not exist. The first adds configuration for something the run can observe; the second would report a signal that is not there.

Inferring it is better than declaring it: a site that *usually* shows a stop control but fails to on one turn gets the longer window for that turn too, which is exactly when it is wanted. Sites that do report generating are unaffected — verified 543ms vs 1122ms to settle on identical input, both landing on the correct final text.

**Consequence:** slower settle on any site with no busy signal, which is the intended trade. It does not make the rule sound — nothing observable from the page can, once the site declines to say whether it is working — it only stops the weaker half carrying the decision at full speed.

## D34
### Grabbing and launching are two acts, not one

**Chosen:** **Grab last** fills the message box and stops. **Start relay** sends whatever is in the box. Supersedes the single grab-and-launch button of [D32](#d32).

**Why:** one click did three things at once — read a peer, decide the opener, and start a run — and the text about to be sent to another model was never seen before it went. The box was filled *as* the run started, so it was only ever a receipt. Splitting them makes the grabbed text editable, makes launching deliberate, and lets the two buttons be understood separately.

It also removes the inversion D32 had to explain: grab-and-start made the **partner** the opener, which was correct for that flow but contradicted the launcher's usual "the run starts from the source" reading. With the steps separated there is one rule again — Start relay sends the box to the *From browser* — and nothing to reconcile.

**"Current page" means the active tab**, not the selected source: the chat you were just reading is what you meant to grab, and those are not always the same site. It falls back to the chosen source when no adapter tab is in front, and the hint always names which site it read, because a silent guess between two plausible sources is worse than a wrong one you can see.

**Consequence:** the conversation-id seeding went with it. That costs nothing here — the peer's tab is already sitting on the conversation the text came from, and a null id means "do not navigate", so the thread continues anyway.

Grab is also no longer gated on Start's preconditions. It needs a readable site, not a valid pair, and sharing the gate left it dead in the case it is most useful: one chat open, no run configured yet.

## D35
### Startup is resumable and model tabs open only on demand

**Chosen:** two explicit launchers — `start-aida-19222.ps1` on 19222 and
`start-aida-19223.ps1` on 19223 — backed by persistent, separate CDP profile
directories. The shared launcher installs missing npm dependencies on first
run, enables relay runs for the agent it starts, opens no model sites, and
grants no site permissions. Manual agent startup keeps relay off by default.

**Rejected:** requiring a manual `npm install`, re-copying the source Chrome
profile on every launch, and opening every supported model site as part of
startup.

**Why:** first-run startup must be self-contained; repeated profile copies
overwrite the login created inside the CDP profile; and opening seven
third-party chat sites is unrelated to bringing AIDA online.

**Consequence:** sign in once inside each AIDA browser and later Chrome
restarts resume that profile. In the Models tab, clicking a model name opens
or activates only that model in its configured browser. Grant remains a
separate user action, so opening a site is not treated as consent for AIDA to
drive it. Model discovery and opening remain available when `relay.enabled` is
false; disabling autonomous runs does not disable choosing a browser tab.
Transport Ping is likewise independent of relay enablement.

## D36
### A composer is not readiness when the site is signed out

**Chosen:** Kimi is `login: 'required'`, and its adapter declares a
`loggedOut` selector. The page probe reports `login_required` when that marker
is present even though the composer and send control both exist.

**Why:** Kimi's signed-out shell looks operational until Send opens the login
dialog and no turn begins. Treating composer presence as READY delayed the real
failure until the turn timeout and made Gemini look responsible for a baton it
never received.

**Consequence:** both transports reject a signed-out Kimi submit immediately,
and the Models row distinguishes `login_required` from
`site_layout_changed`. Relay snapshots retain `{code, message}` for failures,
so the side panel shows the actionable reason.

## D37
### ChatGPT's signed-out mobile-web layout is a separate adapter shape

**Chosen:** retain the established signed-in selectors and add ChatGPT's
current mobile-web attributes: `#mobile-composer-prompt`,
`button[data-composer-submit]`, `[data-message-role="assistant"]`, and
`[data-assistant-markdown]`.

**Why:** ChatGPT started serving the mobile-web form at desktop width for
signed-out sessions. The old probe found no `#prompt-textarea` or
contenteditable composer. Its new assistant row also includes the accessibility
label "ChatGPT said:" in `innerText`, so matching the row without a `text`
selector would relay that label with every answer.

**Consequence:** verified live with a real turn: text reached the textarea, the
stop control was observed during generation, and polling captured exactly
`CHATGPT_LAYOUT_FIXED` from the answer body.

## D38
### Chat replaces provider chat with a checkpointed ChatGPT → PowerShell Flow

**Chosen:** replace the side panel's **Chat** navigation entry with **Flow**.
Flow binds the active ChatGPT tab and conversation, teaches it a strict
`aida_call` JSON protocol in-band, executes through the existing audited job
registry, and submits `aida_result` back into that same conversation. The
provider `/chat` backend remains available; only its side-panel navigation was
replaced.

Activation requires a real ChatGPT conversation id (`/c/<id>`). Signed-out
root-page sessions cannot be resumed reliably and therefore cannot start a
Flow. Polling stays in the background, but setup/result injection reactivates
the bound tab and focuses its Chrome window before typing.

**Why the extension remains in the path:** `chatgpt.com` never receives the
localhost bearer token and never calls the PowerShell API directly. The page
only renders text. The paired extension reads that text through the existing
site adapter and makes the authenticated loopback request.

**Policy:** Flow has a separate `webShellMode` ceiling, default `off`, clamped
against `shellMode`. A run can choose `approve`, `allowlist`, or `auto` at Start
but cannot exceed either configured ceiling. The page payload cannot name a
mode, cwd, timeout, or policy option. `auto` is a deliberate user setting and
is displayed as a persistent red warning.

**Pause semantics:** waiting and approval states pause immediately; a running
PowerShell process is not OS-suspended. It finishes, its result is buffered,
and Flow enters `paused` before injecting anything into ChatGPT. Resume
continues the held approval, buffered result, or DOM monitor. Stop kills the
current process tree, clears queued state, and unbinds the flow.

**Durability:** the agent owns state and history, so an MV3 service-worker
restart does not erase the flow. Closing the ChatGPT tab or changing
conversations pauses with `conversation_unavailable`; Resume requires the
original conversation to be active again.

**Live result:** ChatGPT strips literal Markdown backticks from rendered DOM
text. Its code block reached AIDA as `aida_call\n{...}`, so the source-Markdown
parser initially ignored it. The parser now accepts that one strict rendered
shape as well. A repeated live run executed
`Write-Output AIDA_FLOW_LIVE_OK; Get-Date -Format o` with exit 0 while the
conversation was hidden, restored that tab to visible, and injected an
`AIDA_RESULT` containing the marker into the same `/c/<id>` conversation.

## D39
### Runtime state lives in the repository-local `.aida` directory

> **Amended by [D43](#d43).** `config.json` moved back out of `.aida/` to the
> repository root and is committed; the directory now holds only the token,
> pairing record, and audit log.

**Chosen:** move AIDA's token, pairing record, audit log, and configuration
from the OS profile into the checkout's gitignored `.aida/` directory. The
module-derived repository path is the default for every entry point; the
`AIDA_HOME` environment variable remains an explicit override.

**Why:** launchers, `npm start`, and MCP must resolve the same state without a
machine-global environment setting. Keeping it beside the checkout also makes
the complete local installation visible and portable while `.gitignore`
prevents credentials and audit data from entering commits.

**Consequence:** moving the directory preserves the existing bearer token and
paired extension, so no re-pair is required. Deleting the checkout now also
deletes AIDA's local state unless `.aida/` is backed up first. Windows ACL
hardening remains unimplemented; gitignore prevents commits, not local reads.

## D140
### PowerShell jobs use a configurable visible, close-paused console

**Chosen:** `visiblePowerShell` defaults to `true` and applies to every job
created by `/exec`, provider tools, MCP, or Flow. Each Windows job opens a
normal console, mirrors command output into AIDA's existing stream, preserves
the inner PowerShell exit code, and stops at **Press Enter to close this
window**. Flow exposes a per-run checkbox; `config.json` and
`AIDA_VISIBLE_POWERSHELL` set the global default. `false` retains the original
hidden pipe runner.

**Why the runner has two PowerShell processes:** the visible host owns the
console and close prompt, while a non-interactive child executes the exact
encoded user command. That keeps explicit `exit N` behavior and lets a hidden
launcher remain the process-tree root for Stop/timeout. Output and the exit
code cross back through UTF-8 files in a per-job temporary directory; command
text is always an EncodedCommand payload, never interpolated into a shell
command line.

**Timeout semantics:** the execution timer is cleared as soon as the inner
command records its result. A user can leave the completed window open to read
it without turning a successful command into a timeout. The job remains
`running` with `awaitingWindowClose: true` until Enter or window close, so Flow
does not return the result to ChatGPT prematurely. Output caps and Stop still
kill the entire launcher/host/command process tree.

## D141
### Flow calls are retained as inspectable PowerShell scripts

**Chosen:** every policy-approved Flow `aida_call` is materialized as a
uniquely named UTF-8 `.ps1` in repository-root `./aida-temp-script` before it
runs. The runner executes the saved file with `-File`; Flow state, history, UI,
and the resulting `aida_result` expose the path. The directory is gitignored
but files are retained until the user removes them.

**Policy boundary:** parsing a page-authored call does not write a file.
Creation happens inside the job's Start transition, after `approve` has been
accepted or unattended policy has allowed the command. Denied calls therefore
leave no script. The page cannot provide a directory or filename:
`flowScriptDirectory` is server configuration, and filenames use a sanitized
call id plus timestamp and job UUID.

**Compatibility:** files carry a UTF-8 BOM so non-ASCII command text works
with Windows PowerShell 5.1 as well as modern PowerShell. The exact approved
command remains the audit/policy input; only its execution transport changes
from `-Command`/`-EncodedCommand` to `-File`.

## D40
### A pause outranks every progress state, enforced in `transition()`

**Chosen:** `transition()` refuses to move a run out of `PAUSING`/`PAUSED`
unless the caller passes `force` — which only `resume()` does. Terminal states
still cross freely, because a stopped run outranks a paused one.

**Rejected:** guarding each call site individually, which is what the code did.

**Why:** `transition()` guarded only `TERMINAL`, so a run the user had just
paused was dragged straight back out by the next `transition(CALL_DETECTED)`.
The pause was destroyed, the guard two lines below it (`if (run.state ===
PAUSED) return`) could therefore never fire, and the loop ran on — spawning a
PowerShell window per call. Reported exactly that way: *"the powershell pause
will not pause the flow, it will keep respawn."*

Exactly one call site had been hand-guarded against this
(`if (run.state !== PAUSING && run.state !== PAUSED) transition(RUNNING)`), which
is the tell: the hazard was known, and every other call site had to remember it
independently. An invariant that each caller must re-implement is one that will
be missed, so it belongs in the function that owns the state.

**The window is not small.** The loop checks for a pause at the top of the
iteration and then spends seconds awaiting a poll and a quiet window. A pause
arriving in that gap — the normal case, since the user clicks Pause while
watching a turn — landed after the only check that existed.

**Consequence:** a call accepted just as the pause lands is held on
`run.pendingCall` and replayed by `resume()`, rather than dropped. Dropping it
would stall the run: ChatGPT has already spoken and will not repeat itself, so
the flow would sit in `WAITING_CHATGPT` forever waiting for a message that had
already been consumed.

This is the same class of bug as [D20](#d20) in the relay — control state
correct only because every caller remembers a flag — and the same fix shape:
make the structure enforce it.

## D41
### Flow waits for the command to exit, not for the window to be closed

**Chosen:** `jobs.awaitCommandExit(job)` resolves on the runner's
`awaiting_close` event — the command's own exit — and Flow chains off that.
The visible console stays on the desktop at its "press Enter to close" prompt
until the user dismisses it, and the next step runs meanwhile.

**Rejected:** `awaitExit`, which resolves only when the console window closes.
Flow used it, so every step of a chain needed a human keypress before ChatGPT
was told anything. Ten steps, ten keypresses — and the pause was invisible in
the UI, which reported the run as simply `running`.

**Why the two are separable:** everything needed for the result is already
known at `awaiting_close`. The runner writes the inner PowerShell's exit code
to a file and drains the output file before emitting it, so the exit code and
the complete output are both final. Nothing is gained by waiting for the
keypress except the keypress.

The close prompt itself stays, and it is still the right default for
[`/exec`](#d38), MCP, and provider tools: those have a caller holding a request
open, and the window is where the user reads the result. Flow is the case with
no such caller — its "caller" is a chat conversation that is perfectly happy to
be told later.

**Consequence:** finished windows accumulate on the desktop during a long
chain, which is the accepted trade and what makes the chain unattended.
`commandExitCode` is tracked separately from `exitCode` because the latter is
still `null` while a window sits open — reading it would have reported every
successful visible command as an `error`. The Flow history marks these entries
`window left open`.

**Verified live**, not only against the fake: a real visible job resolved in
5.0s with no key pressed, reporting exit 0 and `AIDA_WINDOW_TEST_OK`, with
`awaitingWindowClose` true and the job still `running` — and `awaitExit` did not
resolve during the window that followed, which is precisely what used to block.

## D42
### The extension is reloaded on every Chrome start, and a failed reload is fatal

**Chosen:** the launchers run `load-extension.mjs` unconditionally, warm browser
or cold, and **exit non-zero if the reload did not happen**. The shared
implementation moved to `cdp/start-aida.ps1`, next to the CDP tooling it drives;
`start-aida-19222.ps1` and `start-aida-19223.ps1` stay at the root as the two
entry points, named for the CDP port each one owns.

**Rejected:** treating an already-loaded extension as a reason to skip, and the
previous "could not read an extension id - it may already be loaded; continuing"
warning.

**Why:** `Extensions.loadUnpacked` against an already-loaded path is a **genuine
reload**, not a no-op. Verified rather than assumed: a global was set on the live
service worker, `loadUnpacked` was called again, and both the marker and the
`targetId` changed. So the unconditional call costs nothing on a cold start and
is what lets a warm browser pick up a code change without being restarted.

The failure mode it closes is the quiet one. A swallowed reload leaves the
*previous build* running — the extension is present, the worker is alive, every
surface looks healthy, and the code on disk is not what is executing. Every
symptom after that points somewhere else. A launcher that stops is strictly
easier to diagnose.

**Consequence:** `load-extension.mjs` reports `loaded` versus `reloaded`, falls
back to `chrome.runtime.reload()` if the Extensions domain refuses, and **waits
for the worker to come back** instead of returning the instant the command is
acknowledged. That wait fixed a standing lie in the launcher's own output: it
slept two seconds and reported `browsers attached:` with an empty list, because
the bridge had not reconnected yet. Step 4 now polls.

It also identifies AIDA's worker by asking it `chrome.runtime.getManifest().name`
rather than matching `background.js`, which would pick up any other unpacked
extension in the profile.

## D43
### `config.json` is a committed project file at the repository root

**Chosen:** `config.json` lives beside `package.json` and is tracked in git.
`.aida/` keeps only the bearer token, `paired.json`, and `audit.log`, and stays
gitignored. `AIDA_CONFIG` overrides the path, mirroring `AIDA_HOME`. Amends
[D39](#d39), which had moved configuration into `.aida/` along with the state.

**Why:** it holds no secrets by construction. Provider keys are read from the
environment only, and `GET /providers` is asserted never to return key material
— that has been true since [D1](#d1). What is left is shell policy, relay
routing, and provider names: exactly the things worth reviewing in a diff and
worth having identical across machines. Burying it in a gitignored directory
made a reviewable file unreviewable and per-machine by accident.

**Consequence, and it is the important one:** `shellMode` and `webShellMode` are
now a property of the **repository**, not of one developer's machine. Anything
more permissive than `approve` is inherited by everyone who clones, which is a
different claim from "this is how I have my laptop set up". [D4](#d4)'s
off-by-default reasoning applies with more force here, not less.

**Rejected:** a fallback that reads `.aida/config.json` when the root file is
absent. Two files that both look like the config is a worse failure than one
that is plainly ignored — so the old path is not read, and the agent warns on
startup when a file is still sitting there rather than silently reverting
someone to defaults.

**Consequence for tests:** `loadConfig` takes an explicit `configFile`, and the
test fixtures pass one inside their throwaway home. Without that, every agent
test would have inherited the committed config — including whatever `shellMode`
happened to be set — and the policy tests that pin the off-by-default behaviour
would have quietly stopped testing it.

## D44
### A Flow call runs *in* its script directory

**Chosen:** Flow jobs are created with `cwd` set to `flowScriptDirectory`, and
the setup prompt tells the model that folder is its workspace — relative paths
write there, absolute paths are for when the user names somewhere else.

**Rejected:** leaving `cwd` at the agent's own working directory, which is the
repository root.

**Why:** the prompt claims the model has a workspace, and a claim in the prompt
has to be true in the code. It was not. A model writing the most natural thing —
`Set-Content out.txt`, `git clone`, a downloaded file — was dropping it into the
checkout, mixed in with the source. Nothing failed, which is what made it worth
fixing: the files simply appeared somewhere nobody was looking for them, and
`aida-temp-script` was gitignored while the root was not.

Setting `cwd` needs no new machinery. The directory already exists by the time
the process spawns, because materializing the `.ps1` creates it first, and the
page still cannot choose the path — `cwd` is derived from `flowScriptDirectory`
exactly as the script path is ([D38](#d38)).

**Consequence:** model-authored file writes are contained in one gitignored
directory by default rather than scattered across the repository. That is a
containment property, not just tidiness — it is the difference between a
mistaken `Remove-Item *` hitting scratch files and hitting the checkout.

Files the model creates **do** persist between calls; only the per-call `.ps1`
is regenerated. An earlier draft of the prompt said the opposite, which would
have made any multi-step task impossible to express.

## D45
### Site routing is editable from the panel, live and persisted

**Chosen:** a per-site browser dropdown in the Models tab, backed by
`POST /relay/site/:site/instance`. The route mutates `config.relay.sites`
**in place** and writes the result back to `config.json`.

**Why in place:** `createRelayTransport` captures `config.relay.sites` by
reference at startup, so setting a key on that object is visible to the next
call. Replacing `config.relay.sites` with a new object leaves the transport
holding the old one — the change would read back correctly from `/relay/sites`
and still route to the previous browser. That is a silent wrong answer, and it
is now a trap-table row rather than something the next person rediscovers.

**Why persisted:** config is read at startup only ([D43](#d43)), so an
in-memory change would revert on the next restart. A setting that forgets is
worse than one that cannot be changed, because it is only wrong later. The file
is re-read before writing rather than serialized from the in-memory config, so
unrelated keys and hand-edits made since startup survive.

**Rejected:** in-memory only, and requiring a hand edit plus restart. The first
is a trap; the second is what the dropdown exists to remove — the routing is the
thing you change most while setting up two browsers.

**Consequence:** the agent now writes to a git-tracked file ([D43](#d43) made
`config.json` committed), so a dropdown change shows up in `git status`. That is
the honest trade for durability, and it is visible rather than hidden. The write
also reformats the file to `JSON.stringify` two-space style, losing any manual
column alignment.

A failed write is reported, not swallowed: the routing is live either way, and
the panel says explicitly that it will revert on restart.

## D46
### Flow cards fold instead of vanishing; long tasks are split into steps

**Chosen:** *Current request*, *PowerShell output*, and *Flow history* are
`<details>` cards that fold on click and keep their place when empty. The one
holding live content is tinted green. Separately, the setup prompt now asks the
model to emit one `aida_call` per step on long work.

**Why fold rather than hide:** the two upper cards used to be `hidden` until
they had content, so the controls above them moved under the cursor the moment
a call arrived — the panel rearranged itself exactly when you were about to
click Run or Pause. Presence was also doing two jobs at once: it said *where*
the section was and *whether* anything was in it. Splitting them — position
fixed, colour carrying the state — costs one CSS class and removes the jump.

**Why the poll must not touch `open`:** `renderFlow` runs every second. Writing
`open` there would spring a card the user had just collapsed, once per second,
with no way to keep it shut. `active` is the only thing the poll sets, and the
UI test asserts that nothing in `panel.js` assigns `.open`.

**Two scrollers, not one.** The cards share an outer scroller so that folding
the history buys room for the cards above instead of stranding them below the
panel's bottom edge; the history list keeps its own so that sticking to the
newest event does not drag the request card, and its Run button, off the top.
A single scroller was tried first and failed on exactly that: the auto-scroll
fires on the same event that mounts a call awaiting approval.

**Why split long tasks:** a model left to itself writes one script for the whole
job. That is the worst shape for a loop built on returning results — the run is
opaque until it ends, a failure in the last stage discards every stage before
it, and the model gets one wall of output to diagnose from instead of a result
it can act on. Asking for steps is ours to do; how big a step is stays the
model's call, since only it knows what the task decomposes into.

**Two CSS traps, both silent.** The base stylesheet's `input { width: 100% }`
applies to checkboxes: the box drew at 13px inside a 260px element, which is
what put the checkbox and its own label at opposite ends of the row — it looked
like a gap to tune, and no gap value would have fixed it. And Chrome slots
everything after `<summary>` into `::details-content`, so the card body is that
box's child rather than a flex item of the `<details>`; `flex: 1` and
`overflow-y: auto` on it did nothing and the event list ran on past the card's
border, down the panel. Both are in the trap table.

**Consequence:** `::details-content` is Chrome 131+. On an older browser the
rule is ignored and the history list overflows its card again — untidy, but the
outer scroller still reaches it, so nothing becomes unreachable.

## D47
### Flow defaults to Auto and a hidden window; the site is a picker

**Chosen:** the mode selector starts on **Auto**, `visiblePowerShell` defaults
to **false**, the ChatGPT heading became a `<select>`, and a conversation is
recognised inside a project or custom GPT.

**Why Auto is a preselection and not a loosening of [D4](#d4):** the panel can
only offer what the config ceiling already allows. `shellMode` and
`webShellMode` still default to `off`; `loadFlowPolicy` disables every option
above the ceiling and drops the selection back to Approve, and at `off` it
disables Start entirely. So on a fresh checkout this preselection grants
nothing — it is reachable only where the operator has already opted in through
`config.json`. The red AUTO banner rides along with it, which is the point:
the mode most worth warning about is the one now selected by default.

The **API default stays `approve`**. A request that omits a mode is not the
same as a user picking one in front of a banner that says what it means, and
the most permissive mode is the wrong thing to infer from silence.

**Why hidden by default:** the visible runner leaves each finished console on
screen at a close prompt ([D41](#d140)). That is useful for one call and a pile
of windows to dismiss for a chain of them, which is what Flow produces. Per-run
opt-in survives; only the default flipped.

**Why a picker for a single site:** the `aida_call` protocol is not
ChatGPT-specific and every relay site already has an adapter, so the label was
understating what the design supports. The other six are listed and **disabled**
rather than hidden — offering an unproven leg silently would be worse than a
label, and hiding them says nothing about the direction. The list is built from
the adapter table rather than `/relay/sites`, so it renders identically whether
or not the agent is up.

**Consequence:** both default changes are read at startup ([D43](#d43)), so a
running agent keeps the old ones until restarted, and the conversation pattern
lives in the extension bundle, so it needs an extension reload. Neither failure
looks like a stale default — the checkbox simply stays ticked and Flow simply
keeps refusing the tab.

## D48
### Resume steers the bound tab back; the conversation id must match exactly

**Chosen:** resuming a run paused with `conversation_unavailable` passes the
run's own `tabId` and `conversationId` to `webchat.bind`, which navigates that
tab back to the conversation and activates it before reporting what it found.

**Why:** the pause is caused by the bound tab moving, and the run already knows
where it should be — so requiring the user to navigate there by hand was asking
them to supply information the system had. It also made the recovery ambiguous:
`bind` read whatever tab was active *at the moment of the click*, so Resume
succeeded or failed based on where you happened to be looking.

**What did not change: the gate.** Steering is an attempt, not an assertion. The
tab's URL is re-read after the navigation and `flow.resume` still refuses on
`bound.conversationId !== run.conversationId`. A signed-out session answering
`/c/<id>` with the home page therefore fails rather than resuming against a
conversation it cannot see.

**Exact match, on the id and not the link.** The id is what identifies a
conversation; the URL is not. A conversation inside a project is served at
`/g/g-p-<project>-<slug>/c/<id>` ([D47](#d47)), so comparing links verbatim
would reject the page the navigation had just successfully reached. There is no
prefix or partial comparison anywhere in the path — a near-miss id is a miss.

**Rejected:** letting `submit` repair the drift on the next send, which it can
already do for a tab still on the site. It cannot recover a closed tab, so the
gate would still have existed and there would have been two recovery paths
instead of one.

**Consequence:** Resume can now navigate a tab away from whatever the user put
there, if they reused the bound tab for something else. It only ever happens on
an explicit Resume — never on the poll — and the alternative was a run that
could not be recovered without manual navigation. A closed tab still falls back
to the active tab, because there is nothing left to steer.

## D49
### Setup is automatic: sites install-granted, a known origin re-pairs

**Chosen:** the seven chat origins move from `optional_host_permissions` to
`host_permissions`, and `POST /pair` skips both the code and the window for an
origin already in `pairedOrigins`. The extension attempts that re-pair itself
from the bridge's reconnect loop.

**This reverses a decision, and the reversal is the point.** Site access was
opt-in precisely because an install-time grant across seven signed-in chat
sessions is a real blast radius. What changed is not the risk but the price:
[D31](#d31) established that `chrome.permissions.request` raises a **native
bubble no script can reach**, and a dismissed bubble resolves `false` rather
than throwing. So the grant could never be automated — only clicked, per site,
per profile, forever. Two sites (Grok, Perplexity) were never driven through a
turn for exactly this reason.

**The honest description:** installing AIDA now carries consent to read and
modify pages on all seven origins with the user's logged-in sessions. That is
[D7](#d7)'s cookie-jar authority, granted up front rather than per site.

**Why the grant UI is deleted rather than left in place.** Neither call works on
a required host: `permissions.request` handles only optional permissions, and
`permissions.remove` refuses required ones. Buttons that silently no-op are
worse than no buttons. The *check* stays — Chrome's own Site access control can
still withhold a host, and that must fail loudly as `permission_not_granted`
rather than as a mystery timeout, with a message naming `chrome://extensions`
because that is now the only place it can be fixed.

**Why a known origin needs no code.** The token is **one value shared by every
client**, and the paired-origin list is per *extension* while the token is
stored per *Chrome profile*. So a second browser running the same unpacked
extension was never an untrusted party — it was a profile missing its copy of a
string. The code answered a question nobody was asking, and answered it by
making the user restart the agent for a fresh one, because the window had long
since closed on a long-running agent.

What this does **not** do is admit a new origin. A different extension cannot
present a pinned one — Chrome sets `Origin`. A non-browser local process can
forge the header, but that process can already read `.aida/token` off disk, so
it gains nothing. The class that stays excluded is the one that matters:
sandboxed-but-networked callers.

**Why a missing code is refused quietly.** An unpaired extension retries the
bridge every 30 seconds, and each retry probes `/pair`. A wrong code is worth a
`pair_rejected` warning; an absent one is the extension introducing itself, and
warning about it would produce a line every 30 seconds forever and bury the real
rejections. It is still a refusal — `code_required`, 403 — and an empty code
cannot consume the window, so the auto-attempt can never lock anyone out.

**Consequence:** a fresh Chrome profile is now usable with nothing clicked at
all — no code, no grants. The remaining manual step is the first pairing per
`.aida` directory.

## D50
### Flow logs both halves of the wire, minus the conversation text

**Chosen:** the agent logs `flow_wire` for every `webchat.*` call and its reply,
tagged with run and call id; the extension logs the same exchange to the
service-worker console. Each side writes to its own log.

**Why both sides:** Flow's two halves run in different processes, and every
failure in either presents identically — a run that stops advancing. One log
cannot distinguish "the agent never sent it" from "the browser never answered".
Two can, and a call present in one and absent in the other localises the break
to the bridge itself.

**Why not one combined stream:** the extension would have to ship its half back
over the same bridge that is the suspect. A log that depends on the thing it is
diagnosing is not a log.

**Sizes, not content.** The params carry the setup prompt and the results carry
the model's reply. Both are too big to read in a log and both end up in whatever
the user pastes into an issue. `chars` answers the question a log can usefully
answer — whether anything crossed at all.

**Unchanged polls are dropped.** At a 1.5s interval, logging every poll buries
everything else within a minute, which would have made the feature
self-defeating. Transitions survive: the reply starting, growing, stopping. A
poll that *fails* is always logged, because that is the entire story when a run
goes silent.

## D51
### Oversized results are pulled in parts; a refused send is caught

**Chosen:** output over `flowResultMaxChars` (8,000) is split; AIDA sends part 1
and the model **requests** each next part with `{"id":"<original>","part":n}`.
`pageSubmit` confirms a send actually landed instead of trusting the click.

**The bug underneath.** Removing the inbound caps ([D49](#d49) era) left the
outbound direction exposed: a result is typed into a chat composer, which has a
limit we cannot read. A site refuses an over-long message by leaving it in the
composer — and `pageSubmit` returned `ok` on the click, so the turn counted as
sent. Flow has no turn timeout, so the run polled for a reply that would never
arrive, forever. Silent, and reachable with one `Get-ChildItem -Recurse`.

**Pull, not push.** AIDA could have sent all parts in sequence. Pulling is
better for a reason that only shows up at scale: 500 KB of directory tree is
~60 parts, and pushing spends a model turn on every one whether or not it is
needed. Pulling lets the model stop the moment it has enough, and stopping early
is free — it simply does not ask again.

**A part request executes nothing**, and `part` together with `command` is
refused rather than merged. Merging would let two requests share one id with the
executing half riding in on the harmless one. It also reuses the *original*
call's id deliberately — that is what names the result being paged — so it must
bypass the duplicate-id guard, which would otherwise answer every request after
the first with `duplicate_call_id`.

**The full output is written to disk first.** The chat window is a lossy
channel: a chain can be abandoned, a run stopped, a message refused. Every part
carries `outputPath`, and reading that file is usually faster than pulling every
part. A failure to write it is not a failure of the call — the command already
ran, and refusing to report its result because a log file could not be created
would turn a working call into a broken one.

**Two signals to confirm a send**, not one: the composer no longer holding the
prompt, or the transcript having changed. Failure is declared only when *both*
are absent, so a site that someday stops clearing its composer cannot turn every
successful turn into a false failure. This was the one risk that could not be
settled from unit tests, and requiring both is what removed the need to settle
it by sending a live message.

**Rejections are never parted.** They travel the same delivery path as results,
and that path sets the chain — so a mistyped part request produced a two-part
error message that *replaced* the chain the model was still pulling. A rejection
is AIDA talking, not command output. Found by a test written for the opposite
reason.

**Recovery ladder, never a failure:** retry at half size, then send the verdict
with no output attached, then pause with `result_undeliverable`. The command has
already run and its output is on disk, so failing the run would throw away a
recoverable situation.

**Consequence:** `flowResultMaxChars` is a guess at someone else's limit. Set
low on purpose — a part too small costs one extra round trip, a part too large
costs a refused message and the recovery ladder.

## D52
### A read may be retried and a write may not; an unreadable page is an error

**Chosen:** a poll that fails transiently is sat through for `transientGraceMs`
(60 s) before the run parks, and a page that cannot be read raises
`page_unreachable` instead of answering with nothing.

**The goal is unattended long-running work**, and the audit behind [§14.6](PLAN.md)
found six obstacles to it. These are two of them; the two that make a run stop
without saying so.

**`undefined` was being read as "no reply yet".** `chrome.scripting.executeScript`
resolves with one entry per frame it injected into — an empty array means it
reached none, which is a discarded tab or a dead renderer. The extension read
`result?.result` and spread it into the poll response, so the caller received a
well-formed poll saying nothing had happened. The Flow loop believed it. And
because the wire log drops unchanged polls, the *most* broken state produced the
*quietest* log: thousands of identical polls against a page that was never
coming back. No injection is now an error, checked both in the injector and
again at the poll, which is the one call site where a missing answer is
indistinguishable from a real one.

**Parking on the first failure was the wrong default for a run nobody is
watching.** `browser_timeout` meant "the conversation is unavailable" — true for
a closed tab, wrong for an MV3 worker restart, which is ordinary on a run that
lasts hours. Chrome floors the keepalive alarm at 30 s and the extension's
reconnect backs off to 30 s, so a gap longer than the 20 s bridge timeout is
routine rather than exceptional. A blip now costs a history row instead of the
rest of the night.

**The retry is for reads. It must never reach a write.** A poll repeated costs a
round trip; a `webchat.submit` repeated puts the message in the conversation
twice, and that is a trap this project has already hit from the other end — the
CDP transport retrying a call whose *answer* was lost, not its send
([PLAN.md](PLAN.md) §16). So `TRANSIENT_POLL_ERRORS` is consulted in the
poll path alone, every submit path still parks on its first failure with the
result buffered for Resume, and a test asserts the grace window never touches a
send. The two sets deliberately overlap — the ordering of the checks is what
separates them.

**A pause, never a failure.** When the grace does run out the run parks rather
than fails: pausing keeps the binding and Resume re-steers the tab, while
failing is terminal and would strand an hour of work over a tab the user can fix
in two seconds. Resume also clears the window — carried over, an exhausted one
would re-park on the first poll and the retry it was resumed to make would never
happen.

**Window focus is the operating system's; the composer only wants the
document's.** Flow set `focus: true` on every send, which raised the whole
browser window — so a long run dragged Chrome in front of the user's work once
per call. `composer.focus()` sets `document.activeElement` on the active tab of
any window, focused or not, so the window is now raised only when the call had
to change which tab is showing. A conversation sitting on top of a Chrome window
that is itself behind an editor is left exactly where it is.

**Consequence:** the run state alone no longer tells the whole story — a run can
be `waiting_chatgpt` while degraded. The history says which, with one row per
outage rather than one per failing poll, and the panel labels both.

## D53
### A command gets five minutes, and a timeout says so

**Chosen:** `commandTimeoutMs` is **300 s**, validated at startup, and a command
killed by it comes back as `error: "timeout"` — in the payload, in the prose
beside it, and named in advance by the setup prompt.

**Two minutes was sized for the wrong job.** It is a reasonable ceiling for a
shell tool answering a chat turn, where a model is blocked waiting. Flow runs
the same runner for work nobody is watching, and ordinary steps — an install, a
build, a large copy — run past two minutes without anything being wrong.

**The report was the worse half of the bug.** On the wire a timeout is a
non-zero exit code with partial output, which is precisely what a script that
crashed part-way looks like. So the model diagnosed its own code, rewrote a
command that was never wrong, and spent the entire limit again arriving at the
same place. Raising the limit alone would only have moved that treadmill from
two minutes to five.

**`killed` could not carry it.** It is set for a user stop and for the output
cap as well, so a caller cannot tell "the clock ran out" from "you asked me to
stop" — and those call for opposite next moves. The runner already emitted a
`timeout` event before killing the tree; nothing was listening. The job now
records it, which is enough for every layer above.

**Said three times, deliberately.** The payload carries `error` and `timeoutMs`
for anything parsing it; the prose after the block tells the model not to
re-send the same command and to split instead, because that is the wrong instinct
to leave to inference; and the setup prompt names the limit up front, since a
ceiling the model is never told about is one it can only find by hitting it. The
prose matters most — the setup prompt is far up a long conversation by the time
it is relevant, while the notice arrives attached to the event.

**Validated because the failure is silent and total.** A string or a float
reaches `setTimeout` as NaN and fires on the next tick, so every command would
be killed the instant it started — which looks like broken PowerShell, and the
runner is the last place anyone would look. The runner's own fallback moved with
the default so the two cannot disagree.

**Consequence:** the ceiling now applies to local exec and the MCP shell tool
too, so an external agent's turn can block for five minutes rather than two. If
that becomes a problem the split is a `timeoutMs` option on `jobs.create` and a
separate Flow setting — not a smaller global.

## D54
### The panel shows how long, because Flow will not impose how long

**Chosen:** the Flow header shows how long the run has held its current state.
No timeout is added, and none is implied.

**Flow having no turn timeout is deliberate**, and worth restating because it
looks like an omission. A run that waits an hour for you to answer the model is
working exactly as intended — the conversation is yours, and Flow polls it
rather than owning it. The cost is that the panel could not tell you which kind
of quiet it was in: waiting on a question, or broken. A deadline would answer
that by taking the freedom away. A number answers it and leaves the judgement
where it belongs.

**Time in *state*, not time since the run started.** The state is what the
question is about — "it has said `waiting_chatgpt` for 40 minutes" is the useful
fact, and total run time is a tooltip away. Several paths re-assert the state
they are already in, so the clock only restarts on a real change; restarting it
on a repeat would show an hour-old wait as two seconds old, which is precisely
the reading this exists to prevent.

**It hides when the run ends.** A frozen number reads as a running one.

**Where it went is the whole story.** Inside the state pill was the obvious
place — the state and its duration are one fact and belong together. Measured at
the real 345px, that widened the pill enough to push the title underneath it,
and revealed that the title was *already* overlapping in the longest state
(`awaiting_approval`, 4px) with nothing looking wrong in the box model: a flex
child that overflows paints outside its own box rather than being clipped by its
neighbours. So `overflow: hidden` on the container, `flex-wrap` on the title so
the break lands between the picker and the label rather than inside the label,
and the duration moved to the row below where nothing competes for the space.

**Consequence:** the pill's width no longer depends on how long a run has been
going, which is what made the layout stable. And the measurement is the point —
every version of this looked fine in the DOM.

## D55
### A rejection says nothing ran; the parser stops blaming the JSON

**Chosen:** a rejected call gets its own framing — `AIDA_REJECTED — your last
aida_call was NOT run` — and the parser takes the first *balanced* JSON object
after the marker instead of everything to the end of the message.

**A rejection was wearing a result's clothes.** It travelled the same delivery
path, so it arrived headed "treat this as the result of your requested local
PowerShell call" and tailed "Continue the task using this result. Emit another
aida_call only if another PowerShell command is required." Every word of that is
wrong about a call that never ran, and the last sentence reads as permission to
move on. The step is then silently skipped — and it bites hardest exactly where
it is most expensive, because the commonest rejection is a reply cut off
mid-JSON, which means the command was long and is now gone from both sides.

**There is nothing for AIDA to retry, and that is not the gap.** The parse
throws before a command string exists: no job, no `.ps1`, `seenCallIds`
untouched. Only the model can re-issue it. So the fix is not a retry mechanism,
it is telling the model the truth — nothing ran, do not report it as done, send
it again.

**`invalid_call_json` was almost never about the JSON.** Three causes, all ours:

- The payload was *everything after the marker*, so a single sentence of
  explanation after the block — which models write constantly — was swallowed
  into it.
- A reply truncated by the model's own output limit was reported as malformed
  syntax, sending it to look for a mistake it would not find while the real
  problem was length.
- The setup prompt asked for "real newlines in the command string". A real line
  break inside a JSON string is invalid JSON: the instruction produced the
  error.

Scanning for the matching brace separates all three. An object that never closes
is a truncated reply and says so, including what to do about it. One that closes
and will not parse is a genuine syntax error, and names the newline as the usual
cause. Anything after the closing brace is prose and is ignored. Strings are
tracked, so a brace inside a PowerShell block cannot end the scan early.

**Silence on a misplaced call was a deadlock.** The marker must be at the start
of the message, and that guard stays — rendered transcript text is how a model
*discusses* a command as readily as how it issues one, and a marker honoured
anywhere would make "here is what you could run" executable. But answering a
misplaced call with silence left the model waiting for a result forever while
the run sat in `waiting_chatgpt` looking healthy. It is now refused by name, and
only when the payload parses *and* carries an `id` — so a sentence mentioning
`aida_call` is still ignored, and nothing new executes.

**Consequence:** the framing distinction is now load-bearing. Anything that
reaches the model as `status: "rejected"` must be something that did not run;
anything that ran, even badly, is a result.

## D56
### An unclosed payload means "still writing", not "truncated"

**Chosen:** an `aida_call` whose JSON has not closed raises the settle bar to
`incompleteQuietMs` (20s) instead of being answered, and a refusal re-reads the
message before its own delivery buries it.

**The evidence that forced this.** Call 137 was refused as "the payload is cut
off — your reply hit its own length limit". It was not. Pulled out of the tab
with the selectors `pagePoll` uses and run through the real parser: 21,875
characters, a complete and valid 20,660-character command that parses cleanly.
The reply was never truncated. **The read was.**

**One poll of stillness is the whole margin.** The loop settles a turn after
`quietMs` — 1,200ms — of unchanged text, polling every 1,500ms. That is a single
poll. A 20,000-character command streams for many seconds, and one pause in
rendering inside that stream settles the turn on half a message. This is D33
wearing different clothes: a mid-stream pause reads as a finished answer.

**And the refusal buried the evidence.** Delivering a rejection means *sending a
message*, and `submitToConversation` re-baselines the run to the transcript as
it stands — by then including the finished call. So the complete, valid command
was still on screen and permanently behind the baseline. Refused, then made
unreachable by its own refusal. That is why there is no `.ps1` for 137 while
every neighbouring id has one.

**The fix uses the evidence already computed.** `firstJsonObject` knows whether
the object closed; an open one is far more often a message still arriving than a
reply cut short. So it holds instead of answering. Bounded at 20s of *unchanged*
text, because a genuinely truncated reply must still be refused rather than
waited on forever — waiting costs seconds, settling early costs the call.

**Re-reading is the general guard.** Before any refusal goes out, the message is
polled again against the baseline the run held *before* the settle, so the same
message reads as new and comes back whole. If it grew, the fuller text is
consumed instead and the refusal never happens. Best effort by design: a failed
re-read must not turn a refusal into a failed run. It is passed only on the
first attempt, so it cannot recurse.

**What this corrects.** The model split 137 into 8a/8b after being told its
reply was too long. That worked, but the diagnosis was false and the split was
never necessary — a rejection that is confidently wrong is worse than one that
is vague, because it is acted on.

**Consequence:** turns holding for an incomplete payload are visible
(`call_incomplete`, recorded once per candidate) rather than looking like a run
that has gone quiet.

## D57
### A run holds the machine awake, and the hold expires on its own

**Chosen:** a Flow run takes `chrome.power.requestKeepAwake('system')` for its
own lifetime, on by default, released when the run ends and expiring by itself
if it is not renewed.

**Sleep does not pause a run, it strands one.** Everything else in this area has
been spent stopping a run dying quietly mid-chain; a machine that suspends at
2am undoes all of it. That is why this ends up **on** by default rather than
opt-in like the rest of the switches — the default that matches what a Flow run
*is* beats the default that matches the house style.

**`chrome.power`, not `SetThreadExecutionState`.** Chrome owns an API for
exactly this and the browser is the thing that must stay awake. The Windows
route needs a native addon Node cannot load, or a PowerShell process held alive
for the whole run — a second process, its own lifecycle, its own way to leak.

**`system`, not `display`.** Keeping the machine up is what the run needs;
keeping the screen lit all night is a far more intrusive thing to do to
someone's hardware. Whether Chrome throttles a hidden tab hard enough to break
`pageSubmit`'s 50–300ms settle loops once the monitor sleeps is **not measured**
— until it is, requesting `display` would be guessing with someone else's
laptop. If a turn is ever seen failing with the screen off, that measurement is
the thing to do, not the flag.

**Scoped to the run, never to the agent.** The agent is a localhost service that
may be idle for days. "The agent is running" is not a reason for a machine to
refuse to sleep; "a run is in flight" is.

**The hold expires, and that is the point.** The worst failure here is not a
broken run — it is a laptop that will not sleep for days because the thing that
asked is long gone. The agent can be killed outright, and then nothing is left
to release. So the hold carries a five-minute expiry, the run renews it once a
minute from the loop it already has, and the extension drops any hold nobody
refreshed on the same keepalive alarm that revives the bridge. An agent that
dies releases the machine by doing nothing.

**Stored, not held in a variable.** MV3 kills the worker constantly, and a hold
that lapsed on the next termination would be a run that sleeps at 3am with
nothing to explain it. Storage is also what makes the expiry survivable.

**A refusal is not a failure.** If the browser will not take the hold the run
carries on — the worst case is the machine sleeps, which is what happened before
any of this existed. It also stops asking after the first refusal, rather than
retrying every minute for the length of a run.

**Renewed above the pause check**, deliberately: a pause is someone stepping
away from the desk, which is exactly when the machine must not sleep underneath
the run.

## D58
### Flow drives DeepSeek, unfenced, because its code blocks are truncated

**Chosen:** Flow is site-aware — every wire call carries the run's own site —
and DeepSeek is asked for its `aida_call` as plain text rather than in a code
fence.

**The finding that decided the shape.** DeepSeek truncates a rendered code block
in the DOM. Proven with an A/B inside a single message: the same JSON in
a ```` ```json ```` fence rendered as `{"id":"probe-1","command":"Get` — 30 characters —
while the plain-prose copy beside it arrived complete. The whole
`.md-code-block`, Copy/Download banner included, was 46 characters, so no
selector recovers the rest. Unfenced, the same call landed whole at 111
characters and parses unchanged: `parseAidaCall`'s rendered branch was already
written for backtick-less transcript text.

It is worth naming what this looked like before it was understood. Three
successive replies each cut off a few characters into the block, each shorter
than the last, with the model reasoning correctly in its own prose — *"I need to
check if the issue is with the JSON formatting rather than length, since my last
call was very short"*. Everything pointed at the model. Nothing was wrong with
the model.

**And the rejection made it worse.** AIDA told it "your reply hit its own length
limit", which was false, so it kept shrinking a payload that was never too long
— the same lesson as [D55](#d55), arriving from the other direction: a
confidently wrong diagnosis is acted on.

**Unfenced is not a smaller pipe.** Measured across four sizes — 111, 3,073,
7,577 and 20,079 characters — every plain-text payload arrived complete with its
closing brace, and the largest parsed to a 19,199-character command. So the
workaround costs nothing in capacity; DeepSeek carries the same scale of call as
ChatGPT. The one failure in that series was the model writing
`Write-Output "line 119"` with unescaped inner quotes, which is a formatting
mistake the rejection already names.

**DeepSeek has no generating signal at all**, sampled through a full reply: no
stop control, no `aria-busy`, `.ds-loading` present only for ~400ms before the
first token. The trap is that using it would hurt — wiring `.ds-loading` up as
`generating` sets `candidateEverGenerating` and *shortens* the required quiet
from `quietMs * 3` to `quietMs` for the whole rest of the stream. Left unmatched
deliberately.

**FLOW_SITES is enforced in the agent**, not merely greyed out in the panel. A
wrong-settled turn in the relay hands a peer some truncated text; here it runs a
command on this machine, so a site is allowed only after being driven end to end
— bind, setup prompt, call, approval, PowerShell, result, and the model reading
that result back.

**One run at a time stands.** Two models sharing one script directory, one
approval queue and one PowerShell host is a different feature, not a bigger
version of this one.

## D59
### Flow drives Gemini — marker outside the block, payload inside it

**Chosen:** `gemini` joins `chatgpt` and `deepseek` in `FLOW_SITES`, and the
two-way `UNFENCED_SITES` flag becomes a three-way `CALL_FORMS` map, because
Gemini needs a shape neither of the others uses: the word `aida_call` as plain
text, then the JSON in a ```json block.

**Unfenced was the wrong answer for Gemini, and the live run is what proved it.**
The reasoning below about the lost language tag is correct and still stands —
but it only rules out putting the *marker* in a fence. Sending the payload as
prose instead loses the other half, because Gemini markdown-processes ordinary
text and that **rewrites the command**. Asked for a one-line call, it produced:

    Write-Output "PowerShell Version: $(PSVersionTable.PSVersion)∣Date:(Get-Date)"

where the `|` had become U+2223 DIVIDES. That is the worst failure in this
document so far: not a call that fails to parse, but a *silently altered command
that can still run*. Everything measured before — that the payload arrived
whole, at 9,344 characters, parsing to a 9,131-character command — was true and
still missed it, because none of those probes contained a character markdown
cares about.

Split across the two forms, each half lands where it survives: the marker as
prose, which has nothing to mangle, and the JSON in a block, which is verbatim.
Verified live end to end — Gemini emitted
`Get-ChildItem -File | Sort-Object -Property Length -Descending | Select-Object -First 3`
with both pipes intact, it ran at exit code 0, and Gemini answered from the real
output. No parser change was needed: `firstJsonObject` scans to the first `{`,
so Gemini's `JSON` label is skipped exactly as ChatGPT's `Copy code` is.

**Gemini does not truncate code blocks.** The A/B that convicted DeepSeek
acquits Gemini: the same JSON in a fence rendered *complete*, closing brace and
all, and a 1,255-character JSON block elsewhere in the transcript measured
`innerText.length === textContent.length` with `scrollHeight === clientHeight`.
Nothing is clipped.

What it does instead is **replace the language tag with its own label**.
An ```` ```aida_call ```` fence arrives through `innerText` as:

    Code snippet
    {"id":"probe-ab-1","command":"Get-ChildItem …"}

exactly as a ```json fence arrives as `JSON`. The marker `parseAidaCall` anchors
on is not in the text at all.

**That failure is worse than DeepSeek's, because it is silent.** A truncated
payload is refused by name and the model is told to retry. A missing marker is
indistinguishable from a reply that contained no call, so the run waits and the
model waits — the deadlock this whole area exists to remove. There is no fixing
it at the parser: the label *replaces* the tag, so accepting "Code snippet" as a
marker would make every code block any model writes executable.

**Capacity is fine.** A payload measured 9,344 characters and parsed to a
9,131-character, 144-line command.

**Gemini is slow, and its text lands late and in bulk.** A one-line reply was
observed taking about four minutes, with the message node empty for the first
three and the text appearing in one jump near the end. Text-stability alone
would have settled that turn dozens of times before a single character existed.
What saves it is that `stop` is an honest generating signal here — mounted
throughout, gone on completion, with the response footer buttons appearing at
the same moment. This is the mirror of DeepSeek: there, no signal and only
quiet; here, a signal that must be trusted *over* quiet.

**Its composer only works inside an existing conversation.** On a fresh `/app`
the send control renders, reports enabled and takes the full pointer sequence
without sending anything — verified twice, composer still holding the text and
the URL still on `/app`. So a Gemini run binds a `/app/<id>` URL; `newChat` is
not a route into one.

**A diagnosis that was measured and then withdrawn.** Mid-investigation the
evidence looked conclusive for a different cause: the Gemini tab reported
`document.hidden`, `requestAnimationFrame` produced **0 frames in 3 seconds**,
Gemini's reveal is an `.animating` span, and replies were freezing part-rendered
with `stop` mounted for 25 minutes. The story fit perfectly. The control killed
it — a **brand-new, empty Chrome window in the same browser also reported
hidden with 0 rAF frames**, so hidden-ness is this environment's permanent state
rather than anything the probe caused, and ChatGPT and DeepSeek have been
driven to completion under it for weeks. The turns were slow, not stalled; they
settled when waited out. [D55](#d55) again, caught before it was acted on this
time: the cheap control is what separates a cause from a coincidence.

**The busy guard no longer trusts the site to admit it is busy.** `submit`
refused to type only when `state.generating` was true, which is a signal the
site chooses whether to render — permanently false on DeepSeek, so every submit
sailed through and a result could be typed into the middle of a reply. It now
also takes two `pageSnapshot` reads 900ms apart and treats changed text as busy.
Growing text is the one signal every site has, because it is the reply itself
rather than a control. It is a second check, not a replacement: it cannot see
the gap between submit and first token, which is exactly what `generating`
covers on the sites that have it.

**The send-confirmation window was three seconds, and Gemini broke it.** The
very first Flow start against Gemini returned `send_rejected` for the 5,011
character setup prompt — which had *already landed*, confirmed in the
transcript while the caller was being told it was refused. That is the
expensive direction of the error: `send_rejected` makes Flow re-split and
resend, so the conversation gets the message twice and the run fails for
something that did not happen.

Two measurements set the replacement. On a live Gemini turn the composer
cleared 266ms after the click but the transcript did not change until 6,780ms —
past the old window on its own. And every loop in `pageSubmit` is timer-driven:
Chrome clamps `setTimeout` in a backgrounded tab to roughly one tick a second,
measured at 4 ticks in 3s against a requested 50ms interval, so three seconds
bought about three samples rather than thirty. A backgrounded tab is the normal
case for a long unattended run. The window is now 15s, and the cost of that
falls only on a genuine refusal.

**Proven end to end through the real path**, agent and extension rather than
CDP: bind → `siteLabel: "Gemini"` read off the page → setup prompt delivered
with no false rejection → `waiting_reply` held for the six minutes Gemini spent
generating, without settling on the empty message node → reply read back at 142
characters, matching the DOM exactly. The `aida_call` → approval → PowerShell →
result leg has not been driven on Gemini yet.

**Two browsers answered to one bridge id, and the agent interleaved them.** The
first live attempts failed at random with `tab_closed` and `not_chatgpt_tab`,
alternating call by call — six identical `webchat.bind` requests a second apart
returned the Gemini tab, an error, the Gemini tab, an error. The automation
Chrome's stored instance was the legacy name `main`, which `RENAMED_INSTANCES`
aliases to `19222c`, the same id the everyday Chrome uses. Both connected, each
replaced the other roughly once a second — visible in the log as
`bridge_attached`/`bridge_detached` with `clients: 1` on *both* lines — and
wire calls round-robined between browsers. `tab_closed` was the second browser
being asked about a tab id that only exists in the first.

Naming the automation profile `19223c` separated them and every symptom went
with it. The product gap is real though: the agent accepts two browsers claiming
one instance and silently interleaves them, which produces failures that look
like a broken adapter rather than a collision.
**A chrome://inspect shortcut on the Setup page**, in the Browser name row —
the row about which browser answers to which CDP port. That is the row you are
on when a browser is not answering to the name typed there, and chrome://inspect
is where you confirm which ports are actually listening. It exists because of
the instance collision above: the symptom was intermittent `tab_closed`, and the
diagnosis needed a look at what was really attached.

It is a **button, not a link, and that is not a style choice**: Chrome refuses to
navigate to a `chrome://` URL from page content, so an `<a href>` would look
clickable and do nothing at all. `chrome.tabs.create` is allowed from an
extension page and is the only route; the `tabs` permission was already held.
Verified by clicking it live and watching the tab open. A fallback line reveals
the URL to copy if Chrome ever refuses anyway, rather than failing silently —
and it is styled `bad`, because `.msg.warn` does not exist in `ui.css` and would
have rendered as unstyled body text.


**Gemini answers in seconds, not minutes.** The four- and six-minute turns
recorded earlier were the split bridge and a conversation that had been left
with a stuck stream, not Gemini's speed. On a healthy conversation the setup
prompt was acknowledged in 9 and 11 seconds. So a Gemini turn that has not moved
in a minute is stuck and should be treated as such, rather than waited out.

**Chaining verified, including a self-correction.** A two-step task drove
call → result → next call without intervention: `Set-Content` wrote
`chain-probe.txt`, the result went back, and Gemini emitted
`(Get-Content -Path 'chain-probe.txt' -Raw).Length` on its own. The file on
disk holds `gemini chain test` at 19 bytes and Gemini reported 19. Approval to
next-call-pending was about 13 seconds.

The interesting entry is the one in the middle. Gemini's *first* attempt at
step 1 put prose ahead of the call, which raised `call_not_first`, and AIDA
answered with a rejection rather than silence. Gemini re-sent the call alone —
its own id for the retry — and the chain continued.

That guard only worked because of the code-block fix. `misplacedCall` refuses by
name only when the payload parses and carries an `id`; under the unfenced form
the same message would have arrived markdown-mangled, failed to parse, returned
null, and deadlocked both sides. Getting the payload into a block did not just
protect the command text — it is what let the protocol errors be *reported* at
all on this site.

**Parted results verified on Gemini.** A 29,012-byte output split into 4 parts
at the 8,000-character default, and Gemini pulled every one of them:
`result_sent part 1 of 4`, then `part_requested`/`part_sent` for 2, 3 and 4,
then `pendingParts` cleared on the last one. About 55 seconds for the whole
chain.

The task was chosen so a partial answer could not fake a complete one — it asked
for the text of line 520, which exists only in the final part. Gemini answered
`Line 520 : the quick brown fox jumps over the lazy dog`, matching PowerShell
run directly. The spilled `outputPath` file holds all 520 lines with the first
and last intact, so nothing was dropped at a part boundary.

Notable that the part-request payload uses the same marker-outside-the-block
form as a command call and needed no separate handling: a part request is
`{"id":"<original>","part":N}` in a ```json block, and `parseAidaCall` routes it
by `kind` without the duplicate-id check that protects commands.

## D60
### The long part chains were self-inflicted; the composer was never the limit

**Chosen:** a result is offered to the conversation **whole** first. Only if the
site actually refuses it does AIDA try a file attachment (ChatGPT), and only if
that is unavailable or refused does it fall back to the numbered part chain.

**The measurement that reframed the problem.** Parting used to happen
pre-emptively at `flowResultMaxChars` — 8,000 characters — whether or not the
conversation would have taken the whole thing. That is what produced the chains:
a 256KB output became 33 parts, so 33 messages from AIDA and 32 replies asking
for the next one, inside the conversation the actual task was trying to use.

The 8,000 was a guess at someone else's limit, and it was wrong by more than an
order of magnitude. Measured live:

| message | site | outcome |
|---|---|---|
| 30,648 chars | ChatGPT | accepted, 3.3s |
| 205,992 chars | ChatGPT | accepted, 7.6s |
| 30,597 chars | Gemini | accepted, 2.6s |

205,992 characters is essentially the whole `maxOutputBytes` cap of 262,144, so
**a result cannot be made large enough to refuse without exceeding the job's own
output limit first**. Both models answered correctly from the inline result —
ChatGPT quoted line 3500 of 3500. The four-part Gemini chain recorded in
[D59](#d59) was not evidence of a composer limit; it was the pre-split, and
nothing else.

**So the file is a safety net, not a route.** It is reached only after a real
`send_rejected`, which is the site giving a real answer rather than us guessing
at its limit. That also means the earlier plan for this work — a size threshold
deciding between inline and attachment — would have been wrong: it would have
uploaded a file on every large result to avoid a refusal that does not happen.

**Attaching is proven, separately, because the ladder cannot reach it.** The
shipped `pageAttach` was driven against the live ChatGPT composer with a
166,914-character, 3,000-line file carrying a sentinel on line 1875. It attached
in 6.3s and ChatGPT answered `Line 1875 : PINEAPPLE-SENTINEL-42 …` — which it
could only produce by reading the attachment, not by seeing that one existed.

**The readiness signal is two things, and sampling is what found the second.**
The file tile appears **195ms** after the input is set, while the upload is
still in flight, and the send control stays disabled until **4,504ms**. Keying
readiness on the tile alone would have fired the send at 200ms into a disabled
button and produced a message claiming an attachment it did not have — the same
class of bug as a click that reports success and sends nothing ([D51](#d51)).
`pageAttach` requires the tile naming *this* file **and** the send control
enabled again.

**A structural bug the live run caught immediately.** `attach` was first
declared as a sibling of `selectors` on the adapter, but every page function is
handed `site.selectors` — so `pageAttach` returned `attach_unsupported` for a
site that attaches perfectly well. Unit tests would not have found it; the first
live call did, in 16ms. It now lives inside `selectors`, with a test asserting
it is not on the site object.

**`aidaResultPrompt` was site-blind.** Its part-request example
hardcoded an ```` ```aida_call ```` fence on every site, while the
setup prompt beside it was already site-aware — so it told DeepSeek to
send a block it truncates and Gemini to send
one whose language tag it replaces. It now renders through `CALL_FORMS`. This
matters more now, not less: the chain is the last rung, so when it is reached at
all it is because everything else has already failed.

**The switch is the user's.** `flowResultAsFile` defaults on, with a per-run
override and a panel checkbox beside Keep awake. Off means a refused result is
paged back in parts instead. The box labels itself "Not on <site>" when the
bound site cannot attach, because a control that silently means nothing is worse
than one that admits it.

**Not verified live:** the part chain as a *fallback*, because nothing in normal
operation refuses a message any more. It is covered by unit tests, and it was
proven live under the old pre-splitting behaviour in [D59](#d59).

## D61
### A first run should not begin by changing a machine's security settings

**Chosen:** `start-aida-19222.bat` and `start-aida-19223.bat` wrap the existing
`.ps1` launchers with `-ExecutionPolicy Bypass`; the launcher finishes on the
extension's Setup page instead of a blank tab; and `INSTRUCTION.md` (since
renamed to `docs/user-instructions.md`) is the five-minute path from nothing to
one command running.

**Why a `.bat` at all.** A fresh Windows install refuses to run an unsigned
`.ps1`, and the usual answer is to tell someone to change their machine's
execution policy. That is a poor first instruction from *any* tool and a
genuinely bad one from this tool, whose entire purpose is running local
commands — the first thing it would teach is to lower a protection in order to
try software you have not evaluated yet. `-ExecutionPolicy Bypass` on one
process changes nothing about the machine. Both files `pause` on failure,
because launched from Explorer the window closes before the error can be read.

**Landing on Setup has to be a separate step, and that is not obvious.** Chrome
must be started *before* the extension is loaded — `--load-extension` was
removed and `Extensions.loadUnpacked` only works against a running browser — so
the extension id, and therefore the Setup URL, does not exist at launch time.
That is why Chrome is started on `chrome://newtab/` and navigated afterwards by
`cdp/open-options.mjs`, which reuses that blank tab rather than opening a second
one. It is never fatal: the agent and browser are already up by the time it
runs, and failing a working environment over a convenience tab would be absurd.

**What the guide spends its words on.** Two steps carry their reasons, because
both are where a first run dies without saying anything. Opening ChatGPT from
**Models** rather than typing the address puts the tab in the browser AIDA is
attached to — a tab in the everyday Chrome is invisible to it. And sending one
message before Start is what gives the conversation a `/c/<id>`; a brand-new
chat has no id, and Flow refuses to bind one. Everything else is a click.

The symptom table at the end covers the three failures already known to cost the
most time: the ten-minute pairing window, Chrome's Keep/Remove review prompt
holding the worker inactive, and two browsers answering to one name.

---

## D62
### A browser can run headless, and the thing that nearly stopped it was one word

**Chosen:** `-Headless` on `cdp/start-aida.ps1` and `cdp/start-chrome-cdp.ps1`
runs a browser with no window. Opt-in, and deliberately absent from the two
double-clickable launchers — the first thing a new user does is sign in, and
they have to see the browser they are signing into. A visible browser's side
panel stays the place you watch and control everything from.

**Most of it already existed.** The bridge has addressed browsers by name since
[D15](#d15) and Flow already threads `run.instance` through every call, so a
second browser was never the new idea. A browser *nobody can look at* was.

**The gate was measured first, not assumed.** `--load-extension` has been dead
since Chrome 150, so `Extensions.loadUnpacked` was the only way in and nothing
said it worked headless. `cdp/verify-headless.mjs` answers it: on Chrome 151 the
extension loads, the worker starts, and `power`, `sidePanel`, `tabs`, `alarms`,
`scripting` and `storage` are all present. Had that failed, the fallback was the
CDP transport — which drives the same page functions with no extension at all,
at the cost of attachment and `webchat.bind`.

**What did fail was the web.** Headless on a fresh profile was served
Cloudflare's "Just a moment…" and never got past it. The control is what made it
diagnosable: the identical run, headed, on an identically empty profile, loaded
ChatGPT fine — so this was headless-specific and not a cookie problem. Setting
`--user-agent` to Chrome's own string, minus the word "Headless", was the single
change that fixed it. Same machine, same profile, same account, same automation
the user already runs in the open. It is therefore a requirement of headless
mode rather than an option, and it is derived from the binary so it cannot drift
into advertising a version that is not running.

**That fix then breaks the obvious way to detect headlessness.** The override
reaches the extension worker too, so `navigator.userAgent` reads as ordinary
Chrome in precisely the case worth detecting. Nothing inside the browser can
tell. The launcher writes the flag into extension storage instead
(`cdp/set-instance.mjs`), and writes it on **every** start including headed —
profiles are reused, so one headless run would otherwise leave a visible browser
labelled hidden for good. It arrives on the bridge stream and comes back out as
`browserDetails` on `/health`.

**Naming stops being optional.** The instance name is set on the options page,
which a windowless browser cannot show, so a headless browser would attach as
the default `19222c` and replace the browser already holding it — the [D15](#d15)
collision, which presents as intermittent `tab_closed` and never as anything
about naming. `set-instance.mjs` writes it over CDP. It drives an extension
*page*, not the service worker, because the worker cannot deliver
`chrome.runtime.sendMessage` to its own listener: the value would be set and the
stream never reconnected.

**Flow was pinned to the panel's own browser.** `instance: localInstance` on
both start and detect, which is fine until a browser has no window — a headless
instance can never open a panel of its own, so it would have been unreachable
from the only UI that exists. Flow now has a **Browser** setting, filled from
`/health` so an unattached browser is never offered, and headless ones are
labelled as such.

**The gate: a run carried to the end of its task, headed and headless.** Both
passed, driving the real Start button rather than the API, with Gemini on
`19223c` building a small web page in six steps under `auto`:

| | Headed | Headless |
| --- | --- | --- |
| Reached the model's own `DONE` | yes | yes |
| Wall clock | 2.7 min | 2.0 min |
| Commands executed | 6 | 7 |
| Worst gap between events | 10s | 15s |

No stall in either, and the page was written both times. Two honest caveats:
these runs are minutes, not hours, so they are weaker evidence about throttling
than a genuinely long job would be; and Gemini prefixed prose before the block
often enough to earn four `call_not_first` refusals headed and five headless —
identical friction in both, so not a headless trait. It self-corrected every
time.

**What the first two attempts actually proved was that the harness was wrong.**
Sending the task two seconds after Start typed over the setup prompt in the same
composer, and the model then said it had never heard of `aida_call` — which
reads exactly like Flow failing to send its instructions. Then reading only the
site's *model*-turn selector made a delivered user message look like a missing
one. The setup prompt lands in both modes; pressing Start and touching nothing
is what showed it.

**Two CDP races worth remembering, because the fix for the first causes the
second.** A worker target exists a moment before its extension APIs bind, so an
immediate evaluate reports `chrome.runtime` as undefined and the extension as
broken. Poll instead — but polling `Runtime.evaluate` on one session pins that
session to the `about:blank` context a freshly created target starts in, so
every later attempt interrogates a document the target has already left, and the
loop times out having never seen the APIs arrive. Wait for the target's URL to
be an extension URL, and re-attach per attempt.

---

## D63
### The tab is borrowed for the send and handed straight back — where the site allows it

**Chosen:** after typing, `webchat.submit` returns the foreground to whatever
tab the user was on. Gated on a per-site `repliesInBackground` flag, and only in
a browser with a window.

**The problem.** Typing genuinely needs focus — a background tab cannot take
it, the composer stays empty, and the turn dies on a timeout ([D-traps](PLAN.md)).
So AIDA activates the conversation before every send. It then *kept* it, which
on a run making a call every few minutes for hours means every tab the user
switches to is silently discarded.

**Why it cannot simply always hand the tab back.** The two proven sites disagree
about working in the background, and the difference is total. Same harness, same
decoy tab, one prompt each, tab switching driven through `chrome.tabs` because
`Target.activateTarget` proved unreliable here:

| | Reply from a background tab |
| --- | --- |
| ChatGPT | complete in **18s** |
| Gemini | `generating: true` with empty text for **120s**, never finished — and finished the moment its tab came forward |

So handing the tab back on Gemini would hang every turn: strictly worse than
taking the tab. The flag is opt-in per site and absent means "unproven", which
keeps the old behaviour. Getting it wrong costs a run that waits forever with no
error, which is why it is measured rather than assumed.

**This is not Chrome throttling.** The Gemini measurement was in a headless
browser launched with `--disable-background-timer-throttling` and
`--disable-renderer-backgrounding`. It is the site's own reaction to being
backgrounded, and no launch flag reaches it.

**Headless is excluded** because there is nobody to take the foreground from, so
the switch would be cost with no benefit.

**Live result**, ChatGPT with a decoy tab in front: three commands and `DONE` in
one minute, with the active tab sampled every six seconds — `example.com` in 19
of 20 samples, and the single ChatGPT sample catching the borrow mid-send.

**Two measurement traps met on the way**, both of which produced confident
nonsense. `document.visibilityState` read over CDP contradicted itself here —
the active tab reporting `hidden` while two inactive ones reported `visible` —
so the tab state was measured by behaviour instead. And `Target.activateTarget`
does not reliably change which tab a window shows; `chrome.tabs.update` does,
because it is what Chrome itself uses.

---

## D64
### Chat had no door, and now has a model of its own behind it

**Chosen:** the Chat tab is reachable again, and `type: "local"` runs a GGUF
inside the agent through node-llama-cpp. Three models are catalogued, one is
resident at a time, and each can be loaded, unloaded, and pinned to GPU or CPU.

**Chat was already built.** The provider abstraction, both API adapters, the
streaming `/chat` route with tool use, the composer, the approval cards and the
provider picker all existed and worked. Only the tab button was missing, and a
test asserted its absence — claiming Chat had been "replaced by Flow". It had
not been replaced; it had been orphaned. Restoring it was one button and two
listeners.

**Everything in the catalog is measured, and the measurements disagree with the
cards.** Sizes come from a `HEAD` against the download URL, dates from the
Hugging Face API, context windows from the model card or the GGUF header. This
is not ceremony: an invented `bytes` turns the truncation check into a permanent
false failure, and the first release date offered for MiniCPM5 was "May 2025"
when the repository was created 2026-05-24.

`tools` is the sharpest case. Given one function and a question only that
function could answer, **LFM2.5-230M called it correctly and used the result**;
**MiniCPM5-1B**, whose card leads with "agentic tool use", emitted its call as
pseudo-XML prose that no wrapper parsed. Tool support is a property of the
weights *and* the chat wrapper that resolves for them, so it is a measured
catalog field and anything unproven is false.

**Reasoning models stream their thinking as segments, not text.** Qwen3.5
produced 302 chunks for a one-word question and AIDA reported an empty reply,
because `onTextChunk` never fires for a `thought` segment. Reading
`onResponseChunk` and emitting thoughts as `thinking` events fixed it — an event
the contract already defined and the panel already rendered. MiniCPM5 does the
same thing and would have hit the same wall.

**Memory is explicit.** Loading a model evicts whichever other one is resident,
because three sets of weights is ~1.5GB for a conversation you can only have
one of. Nothing unloads on idle, so the panel offers Load and Unload rather than
Reload: measured, the agent sits at ~140MB empty, ~850MB holding LFM2.5 and
~1.8GB holding MiniCPM5, and an explicit unload returns all of it.

**A GPU device loss poisons the whole process.** After Vulkan's
`ErrorDeviceLost`, every later turn failed instantly with "Eval has failed"
until the agent restarted. A failed generation now disposes the model so the
next turn reloads it, and the device can be pinned to CPU per model — persisted,
because a machine where Vulkan keeps dying should not need the switch flipped
after every restart.

---

## D65
### Skills: one folder, per-surface scoping, and a request for tools that is never a grant

**Chosen:** `skills/<id>/skill.json` + `SKILL.md`, shared by every surface,
enabled per surface in config. Built for Chat and wired to LFM2.5-230M; Flow and
Relay are declared but not yet served.

**One folder, not one per surface.** Two would duplicate every shared skill and
then drift — a fix applied to the Flow copy and not the Chat one. Scope is a
property of the skill instead, which is the same shape shell policy already
uses: `shellMode`, `mcpShellMode` and `webShellMode` are three ceilings over one
mechanism because *who is asking* changes what is safe.

**Two gates.** The skill declares the surfaces it can run on; config says which
are enabled. Config narrows and never widens, exactly as the Flow UI may make a
run stricter than `webShellMode` and never looser. `surfaces` has **no default**,
because silence must not grant `flow` — a skill used there is typed into a
third-party chat site and disclosed to it the moment it runs.

**JSON, not YAML frontmatter.** The repo has no YAML parser and hand-rolling one
is a well-known way to lose a day to quoting rules.

**A skill never ships executable code.** It may request tools that already
exist, and those still pass the same approval card and `shellMode` ceiling. A
skill folder that could define a handler would be a new unreviewed execution
path — a trust decision to take deliberately, not one to arrive behind a
convenience feature. There is a test that a skill asking for `run_powershell`
with `shellMode: off` gets its instructions delivered and no tool.

**LFM2.5 is the first target because it is the one that works.** Local function
calling is a translation rather than a flag: `input_schema` maps onto
node-llama-cpp's `params`, which compiles to a **GBNF grammar**, so the sampler
physically cannot emit a malformed call. That makes a 230M model *more* reliable
at structured calls than a large model on a website, where `aida_call` can and
does arrive truncated.

Verified live: "What is the date on this machine?" → the skill loaded, LFM2.5
called `Get-Date`, and it answered from the output.

---

## D66
### "Busy" usually means stuck, so reload once before believing it

**Chosen:** a Flow submit refused as `busy` reloads the conversation once and
retries. A second refusal is `busy_after_reload`.

**Why it happens.** Chat sites leave a Stop control mounted and enabled on a
finished reply often enough to have its own trap entry — seen on ChatGPT here,
and [D22](#d22) for Claude. Once that happens `generating` is pinned true, every
submit is refused, and the run dies on a page doing nothing at all. A person
fixes it by reloading the tab, which is all this does.

**Why retrying is safe here and nowhere else.** The standing rule is that a
submit is never repeated, because one that already landed double-sends the
prompt. That rule is about failures *after* typing. `busy` is raised by a
pre-flight check — `pageProbe` and `stillWriting` both run before `pageAttach`
and `pageSubmit` — so nothing was typed and there is no message to duplicate.
Once only: a page still busy after a reload is genuinely working, or broken in a
way reloading will not fix, and looping would keep destroying the reply it is
waiting for.

**The second failure gets its own name** because the two mean different things,
and reporting both as `busy` would hide that.

**`busy_after_reload` itself has never fired** — tracked as P2 in
[PLAN §0.1](PLAN.md). Reaching it needs a page that stays busy *through* a
reload, and the injected stop control used below does not survive one. The
branch is covered by a unit test, which proves it exists and not that it is
reachable; forcing it by faking `generating` would test the fake.

Verified by injecting a stop control into a real ChatGPT tab until `generating`
reported true on a finished reply: Start failed before, and now reloads and
carries on. That test found a second bug — `waitForComplete` allows a fixed 1.2s
for the SPA, nowhere near enough for ChatGPT after a reload, so the retry landed
on a page with no composer and returned `site_layout_changed`: a broken-adapter
error for a page that was still booting. The reload now polls for the composer.

## D67
### Two hosted vendors, no adapter — a preset is three facts, not code

**Chosen:** OpenRouter and Agnes are entries in `API_CATALOG`
([api-catalog.js](agent/src/providers/api-catalog.js)), not new adapters. A
config entry is one line naming the preset.

**Why.** Both speak `POST /v1/chat/completions` with a Bearer key — the dialect
`openai-compat.js` was written for. What they actually need is a base URL, a
default model and the name of a key variable. Writing an adapter per vendor
would duplicate an SSE parser three times so that three constants could differ.

**What a preset may not claim.** No context window, price or release date is
invented. `MODEL_CATALOG`'s numbers are measured off files on disk; a hosted
endpoint's are measured by asking it. OpenRouter's `GET /models` gave the
1.05M windows and the per-million prices, so those are in the catalogue **with
`pricedAt`** — a price has a shelf life a context window does not. Agnes
publishes neither, so its row says "No context window or price published"
rather than showing a guess.

**Switching model needs no restart.** The adapter held its model in a `const`
captured at startup, which is the only reason a restart was ever required —
nothing is resident for a hosted provider the way weights are for a local one.
It is a `let` with a `setModel`, and the returned object exposes `model` as a
**getter**: as a plain property, `/providers` would have kept reporting the
startup value after a successful switch, showing one model in the panel while
messages went to another. Verified live on one running agent — asked its own
family name, the answer changed from "GPT-5" to "Gemini" across a switch.

**The shortlist is a contract.** OpenRouter serves 411 text models; three are
offered, and `setModel` refuses anything else so the panel cannot ask for a
name it was never shown. A provider with no shortlist — a self-hosted gateway —
accepts any name, because what it serves is its own business.

Measured on the way in: Agnes returns `reasoning_content`, a field this adapter
dropped. A model that thinks before answering looked like one that stalled —
the same failure the local Qwen adapter had, for the same reason.

## D68
### Keys move to `.aida/keys/`, and the environment still wins

**Chosen:** a provider key may live in `.aida/keys/<name>`, read as a fallback
after the environment variable.

**Why the subdirectory.** `.aida/` already holds `token`, `paired.json` and
`audit.log`. A provider named `token` writing straight into `.aida/` would
overwrite the bearer token and lock the extension out of its own agent. A
subdirectory makes that impossible rather than merely unlikely, and there is a
test asserting `keyFile('token')` lands in `keys/`.

**Why the environment still wins.** It is the more deliberate of the two:
exporting a variable for one run means it for that run, and a file written
months ago should not silently override it.

**What did not change.** `config.json` still never holds key material. It is a
project file — meant to be read, diffed, committed — while `.aida/` is
gitignored, which is what makes a key file acceptable there at all.

A missing key is now a **startup** error naming the variable, not a 401 on the
first message; that string is what the panel row shows, so the failure state is
also the instruction. Keyless self-hosted gateways are still allowed, because
that is the case `openai-compat` exists for.

Worth knowing: `mode: 0o600` on the write is a no-op on Windows. The files land
as `644` because NTFS uses ACLs, and Node's mode does not map onto them.

## D69
### One place to choose a model, one place to describe it

**Chosen:** the Models view describes — Relay, Local and API, with facts,
device, download and load. Chat chooses, with one dropdown listing local and
hosted models together as `type · vendor · model`.

**Why.** The radio buttons were in both places at once, in three lists that all
existed in the DOM simultaneously. Radios group by `name` document-wide, so a
single group meant selecting under Models silently deselected the identical row
in Chat: one setting, two views, disagreeing on screen. Per-list groups plus a
`data-provider` sync fixed the symptom; deleting the second control fixed the
cause.

**Why one combined list.** "Which model" is one question. Where it runs is a
property of the answer — spelled out in every option — not a separate decision
to make first.

**Apply and Cancel rather than applying on change.** Choosing a model can evict
a resident one and start a load; a stray scroll over a dropdown should not
trigger that. Both buttons are disabled until the selection differs from what is
in force, which makes "nothing pending" the resting state.

**The fallback bug this exposed.** `config.defaultProvider` was only ever set on
the zero-config path. A written `providers` block with no `defaultProvider` fell
through to *whichever provider the registry constructed first* — an order
dependency — and reported `undefined` to the panel. The default is now the small
local model whenever it is configured: it costs nothing, needs no key, and is
the one choice that cannot fail for a reason outside this machine.

## D70
### The system prompt is shown because it is sent

**Chosen:** Chat carries an editable Instructions box, prefilled with the
default system prompt, persisted, and sent as `system` with every turn.

**Why.** It was already being sent and never shown, which made instructed
behaviour look innate. A model that answers a certain way because it was told
to is a different thing from a model that answers that way on its own, and only
one of them is fixable by the person reading the reply.

**Why it is short.** The smallest model here is 230M; every sentence of preamble
is context it does not spend on the question.

**Skills are not editable here.** They are appended server-side after this text
and enabled in `config.json`. Showing them in this box would imply an override
it does not have.

An empty box means send no instructions, and that is distinct from unset: the
stored setting defaults to `null`, so only an absent value falls back to the
default wording.

## D71
### A flat list of models, with the live one tinted whole

**Chosen:** the Models view lists one row per *model*, not per provider —
OpenRouter's three appear as three rows, the way local weights already did —
and whatever is live right now carries a green tint over its whole block. The
sub-tab is **Web**, not Relay.

**Why flatten.** The dropdown inside the API row asked the same question the
Chat picker asks, in the view that only describes. Two controls for one setting
is what [D69](#d69) removed from the radio buttons; the dropdown was the same
mistake one layer down. `modelPicker` is deleted rather than left orphaned —
the route and the message it used are still there, driven by Chat's Apply.

**What flattening cost, and how it is paid back.** A dropdown answers "which one
is in use" by being set. A flat list has no such affordance, so the model a
provider is currently pointed at is tinted — the same treatment a resident local
model gets. One question, one answer, both tabs. For a local model the tint
tracks `state === 'ready'`, so it follows Load and Unload live rather than
marking a static fact.

**Why a wrapper element.** The tint first went on the title row, and covered
only the title: the title, the facts and the controls were three *siblings*
appended straight into the list, so a class on the first could never reach the
other two. Each model is now one `.provider-block`, which is also the honest
structure — they were always one thing being described.

The indent needed a correction that is easy to miss: `.meta-row` and
`.weights-row` are padded from their own left edge, and a tinted block shifts
that edge, so a highlighted model's facts would sit 6px right of every
unhighlighted one. They are pulled back inside an active block.

**Web rather than Relay** for the tab label, and the rename went through the
ids and the state key — `modelsWebBtn`, `modelsWebSource`, `'web'` — rather
than stopping at the visible string. `relaySites` and `refreshRelaySites` keep
their names: they refer to the agent's relay feature, not to this filter.

## D72
### Hosted models call tools, and the adapter owns the loop

**Chosen:** `openai-compat` maps tools onto the OpenAI function-calling shape
and runs its own tool loop through the `executeTool` callback. `supportsTools`
and `contextTokens` become **getters keyed to the selected model**.

**Why the adapter and not the route.** `chat.js` already has a loop, but it
speaks Anthropic's replay shape — an assistant turn, then `tool_result` blocks
in a user turn. This dialect wants an assistant message carrying `tool_calls`
followed by one `role: "tool"` message per call. Branching the route on provider
dialect would put a vendor's message format into the surface that is meant to be
vendor-neutral. The local adapter already owns its loop for the same reason;
this is a second instance of one pattern, not a new one. Execution still lands
in the caller's `runShellTool`, with its approval card and `shellMode` ceiling.

**Getters, not values.** `setModel` changes which model is selected, and one
endpoint serves models that differ on tool support and window size. A snapshot
taken at construction kept answering for the previous model — `/providers`
reporting one model while messages went to another.

**Streamed tool calls arrive in pieces**, keyed by `index`, with `arguments` as
a run of string slices. The failure to guard against is not a throw: parsing
early yields *valid-looking truncated arguments* and runs the wrong command.
Tests drive three fragments, two interleaved calls arriving out of order, and a
half-written argument string — which is handed back to the model as a tool
result rather than killing the turn, because it is something the model can
correct on the next round.

Measured before building: all three OpenRouter models report `tools` and
`tool_choice` in `supported_parameters`, and Agnes answered a probe with a real
`tool_calls` array. Tool support is per model, and recorded from what the
vendor's API says rather than from a card.

## D73
### A skill asks for a capability instead of naming models

**Chosen:** a skill manifest may carry `auto: { match, minContextTokens,
requiresTools }` and enable itself for any provider that meets it.
`skills.disabled` in config refuses a skill by either route.

**Why.** The alternative is listing model names inside every skill, which is
wrong the moment a model is added and silently wrong when a model's
capabilities change. What the browser skill actually needs is a model that can
call a function — not a model called Luna.

**This revises [D65](#d65).** That rule was "absent means none: a skill on disk
does nothing until config names it". `auto` breaks it deliberately, so the
escape hatch ships with it: `disabled` wins over both routes, because
auto-enabling is the one path by which a skill reaches a model without anyone
naming it, and saying no must not require editing the skill.

**The surface gate still binds.** A skill auto-enabled for a surface it does not
declare stays off — `flow` in particular, where the text would be typed into a
third-party site and disclosed to it.

**`match: "all"` is the default** and `any` is opt-in. Auto-enabling is what
happens without being asked, so the quiet default is the narrow reading. A
requirement the provider cannot answer for — a null context window — counts as
unmet: unknown is not a pass. An `auto` block with no requirements at all
enables nothing rather than everything.

## D74
### The browser skill needed no new plumbing — PowerShell already reaches CDP

**Chosen:** `skills/browser-control/` teaches the model to run
`node cdp/cdp.mjs` through `run_powershell`. No MCP client, no new browser tools
in the chat route, no text protocol.

**Why not MCP.** AIDA is an MCP *server*. For a hosted model to use MCP tools
something must be the *client*, and a model behind OpenRouter cannot reach
`127.0.0.1` — so the client would have to be the agent, connecting over a socket
to a server in its own process, to call functions it can already call directly.

**Why not `aida_call`.** The text protocol is provider-agnostic and would reach
models that cannot call functions at all, which is a real advantage for
MiniCPM5 and Qwen3.5. But for a model that *can*, it costs 1,285 tokens of
protocol preamble every turn, reintroduces the malformed JSON that
grammar-constrained parameters make impossible, and amounts to rebuilding Flow
inside Chat.

**What was actually blocking was one boolean** — `supportsTools: false` on the
adapter ([D72](#d72)). The CDP half already worked, verified from PowerShell
before any of it was written: read a page title, then set and remove a DOM
attribute.

`cdp.mjs` gained `active` and `targets --active`, because the skill has to
answer "which tab do you mean". `Target.getTargets` does not say — its
`attached` field is about debugger sessions and reads false for the tab you are
looking at. Asking the page works, with two traps: **visible means frontmost in
its own window**, so the answer is grouped by `Browser.getWindowForTarget`, and
**the side panel is a visible page with no window id** which was holding focus
while the real tab reported `hasFocus() === false`. `eval` now prefers a
focused, then a visible match over first-in-list, which was a coin flip across
four ChatGPT tabs.

**Standing exposure, stated once:** a hosted model can now run PowerShell
against a browser holding the user's signed-in sessions, at `shellMode: auto`,
with no prompt. The per-provider ceiling that would bound this — the shape
`shellMode` / `mcpShellMode` / `webShellMode` already argues for — is **not
built**.

## D75
### Each model opens its own window, measured against its own cache

**Chosen:** `contextSize` per catalogue entry — LFM2.5 32k, MiniCPM5 16k,
Qwen3.5 32k — replacing one shared 4,096.

**What prompted it.** A skill's instructions took 1,228 of LFM's 4,096 tokens
before the user had typed anything: 30% of the window spent on preamble.

**Measured, one process per measurement so RSS stays clean:**

```
model            4k        16k       32k       per 1k
LFM2.5-230M      723 MB    880 MB    1,090 MB  ~12.8 MB
MiniCPM5-1B    1,673 MB  1,974 MB    2,375 MB  ~24.5 MB
Qwen3.5-0.8B   2,013 MB  2,170 MB    2,401 MB  ~13.5 MB
```

**The KV cache is not the whole story**, which is the part worth keeping. Qwen
costs 2 GB at 4k before any cache worth the name — a 262k-trained model carries
large compute buffers regardless — so its curve is nearly flat. MiniCPM's cache
costs twice as much per token as either of the others, despite advertising a
smaller window than Qwen. Sizing all three alike was never right.

MiniCPM gets half of what the others get for that reason. Qwen gets 32k despite
being the heaviest, because it was measured still thinking after 2,000 tokens on
a one-word question, and a small window truncates its reasoning rather than its
answer — the worse half to lose.

## D76
### The prompt is shown whole, and the agent composes the preview

**Chosen:** the Chat tab's **Instruction** block shows the editable instruction
and, beneath it, the entire body that would be sent — via
`POST /chat/preview`, which runs the same `composeSystem` and `toolsFor` as a
real turn.

**Why the agent composes it.** Which skills apply depends on provider capability
and on config, both of which live in the agent. A second, approximate
composition in the panel would drift from the real request, and a preview that
lies about what was sent is worse than no preview at all.

**What it revealed immediately:** 216 characters of user instruction against a
3,779-character body. Ninety-four percent of what reaches the model was skill
text that had been invisible.

`tools:` is printed even when the list is empty, because "tools: none" is the
answer to why a model described a command instead of running one.

The preview refreshes on edit (debounced), on Apply — a different model
qualifies for different skills, so the body genuinely changes — and only while
the block is open, since it costs a round trip.

Alongside it, the context line now shows the selected model's limit *before* the
first turn. It previously came only from a `done` event, so switching model left
the previous model's limit on screen: 32,768 showing while a 1,050,000-token
model was selected.

## D77
### The wordmark names the model, and each model brings its own knobs

**Chosen:** the header says **GPT-5.6 Luna Pro**, not `openrouter`. Reasoning
effort and Agnes's thinking switch are per-model controls, drawn from what the
model declares. `cdp.mjs` takes `--port`, because there are two browsers.

**Why the model and not the provider.** Once a provider serves four models, its
name is the least interesting half of the answer to "what is about to reply".
The label comes from the catalogue entry, so the id stays the wire name and the
display name is a separate field — `openai/gpt-5.6-luna-pro` is what goes over
HTTP and is no use in a 345px header.

**Why the knobs are per model rather than per provider.** Luna offers six
effort rungs (`none` through `max`, defaulting to `max`) and Gemini three
(defaulting to `high`). One shared dropdown would offer settings that one of
them rejects. Both are sent in the **vendor's** shape — `reasoning: { effort }`
for OpenRouter, `chat_template_kwargs.enable_thinking` for Agnes — rather than
normalised into a house field, because there is no third party here to
normalise for.

**A stale effort is dropped, not sent.** Switching from Luna to Gemini leaves
`xhigh` selected, which Gemini does not offer; `knobs()` checks the value
against the selected model's list and omits the field rather than posting
something the vendor rejects. The route validates the same way, so the panel
cannot ask for a rung a model never published.

**Free is a price, not an absence.** Agnes shows `$0 / 1M tokens`. Rendered as
`$0/$0 per M` it reads like a bug; omitted, it is indistinguishable from a
vendor that publishes nothing — which is what Agnes looked like before its
documented limits arrived.

`maxOutputTokens` is now enforced rather than only displayed: Agnes publishes a
65,500-token cap and the adapter had been sending a flat `max_tokens: 4096`,
silently truncating at a sixteenth of what was available.

**Two browsers, one client.** `cdp.mjs` defaulted to 19222 with no way to reach
19223 short of setting an environment variable around the command — awkward for
a model composing a single PowerShell line. `--port` may appear anywhere in the
arguments, and an unreachable port now says which one it tried.

## D78
### A stuck extension page is replaced, not waited on

**Chosen:** `set-instance.mjs` opens an options page, polls it for six seconds,
and if it has not bound `chrome.storage` **discards the target and opens
another**, up to a 30-second budget. The launcher opens the Setup tab *before*
it can abort on a naming failure.

**What was measured.** On a cold-started Chrome, a page created in the same
second as `Extensions.loadUnpacked` reports `document.readyState ===
"complete"` at the right `chrome-extension://` URL and never gets
`chrome.storage.local` — not in 20 seconds, not in 30. A page opened moments
later has it on the first probe. Verified both ways: the launcher failed on a
cold browser and succeeded immediately on a warm one, and a hand-probe of a
fresh page on the same browser found `chrome.storage` present at once.

So the page was broken, not slow, and the previous code polled a single target
harder and harder — which could never work. The fix is to stop trusting the
first page.

**One failure was presenting as two.** With naming fatal and the abort placed
*before* the Setup step, a naming failure also meant the Setup tab never
opened — so "the second browser cannot reach Setup" was the same bug wearing a
different hat. Setup now opens first, which also means the error's advice
("set the browser name by hand") lands on the page where that is done.

**Why naming stays fatal.** Two browsers answering to one name is the collision
that presents as intermittent `tab_closed` and took a long time to diagnose the
first time. A launcher that shrugs at it is worse than one that stops.

## D79
### Weights are deleted by the agent's refusal, not the button's

**Chosen:** `DELETE /providers/:name/weights` removes a local model's `.gguf`
and any `.part` beside it. The panel's Delete button is disabled while the
model is resident **and** the route refuses independently, with `model_loaded`.

**Why both.** A disabled button is a suggestion — it depends on the panel
having re-read state recently, and the panel is one stale poll away from being
wrong. Unlinking a file llama.cpp has mapped is not a mistake worth leaving to
that. The route also refuses mid-download, or the transfer would keep writing a
`.part` for a model the user just removed.

**The `.part` goes too.** Leaving it is the worst of both outcomes: the disk
space is gone and the panel reports the model as not downloaded, because status
is read from the real filename.

**Two clicks.** Delete frees hundreds of megabytes and the only undo is
re-downloading over the network. It sits next to Load, so one stray click was
too cheap; the button arms itself and disarms on blur.

Deleting an absent model reports `freed: 0` rather than failing — absent is the
desired state either way.

## D80
### A key can be typed into the panel, and one provider is rebuilt around it

**Chosen:** clicking a hosted row opens a dialog with Test, Save, Reset and
Close. The key goes panel -> worker -> agent -> `.aida/keys/<name>`, and the
provider it belongs to is rebuilt immediately.

**This widens a standing rule** ([D68](#d68)): keys were environment-or-file
only, never through the extension. They still never touch `config.json`, are
never returned by any GET, and are never logged — `/providers` reports
`{present, source}` and nothing else, with a test asserting the value cannot
appear in the listing. The panel keeps it in an input for the life of the
dialog and clears it on close, so reopening cannot reveal the last one typed.

**Reload one provider, not the registry.** A local provider holds a llama
context; rebuilding the whole set while one is resident strands the old object
— the memory stays allocated and nothing references it. `registry.reload(name)`
disposes the previous instance and rebuilds only that entry. Without any reload
at all, Save would appear to work and the provider would stay
`missing_api_key` until the agent restarted, because the failure is recorded at
construction.

**Test before Save, against a throwaway provider.** A key that does not work is
never written, and the one already in use is never disturbed by the attempt.

**The environment still wins, and the dialog says so** before anything is
typed: with a variable set, a saved file key is inert, and a dialog that let
someone save one without mentioning that would be lying by omission.

Two shapes of failure reach the panel from a rejected key — a 200 carrying
`{ok:false}`, and a non-2xx that the extension client throws and flattens.
Reading only the first put a raw vendor envelope on screen for exactly the case
the message exists for. The route now answers with `error` rather than `code`,
matching every other route here, and the panel unwraps the vendor's JSON:
Agnes's rejection reads "The vendor rejected this key. (无效的令牌 …)".

## D81
### Colour for the panel, plain text for the model

**Chosen:** `runShellTool` strips ANSI from the `tool_result` handed to the
model. The `tool_output` events the panel renders are untouched.

**Why not turn colour off at the source.** The obvious fix is
`$PSStyle.OutputRendering = 'PlainText'` in the runner preamble — but the
runner sets `'ANSI'` *deliberately*, because the panel renders those colours
and has a whole `ansi.js` and an `--ansi-*` palette for it. Killing colour to
help the model would have paid for one surface by breaking another. The two
consumers want different things from the same bytes, so they get different
copies.

**Measured, after an estimate that was wrong.** I first said the escapes were
"roughly half" of a `Get-PSDrive C` payload, from eyeballing a transcript.
Measured: 503 characters raw, 367 stripped — **136 characters, 27%**. Still
worth removing from a 32k window, and worth recording as the real figure rather
than the impression.

Flow already stripped ANSI on its own path; Chat never did. One helper, now
used by both.

## D82
### A hosted model gets its own shell ceiling, and never inherits `auto`

**Chosen:** a fourth ceiling, `hostedShellMode`, defaulting to **`approve`**. A
chat turn answered by a hosted model runs its commands under origin `hosted`; a
local model keeps origin `local` and the existing `shellMode`.

**Why the distinction is real.** `local` means a model running in this process
on weights on this disk. `hosted` means a vendor's model, reached over the
network, composing PowerShell for your machine — and with `browser-control`
enabled those commands reach a browser holding live signed-in sessions. Until
now both took `shellMode`, so a machine set to `auto` for its own 230M model
silently extended that to OpenRouter and Agnes the moment hosted tool calling
shipped ([D72](#d72)).

**It defaulted to `approve`, not to `shellMode`.** Inheriting would mean the
exposure arrives by accident, which is exactly how it arrived the first time.

> **Superseded 2026-08-17 ([D100](#d100)):** the default is now `auto`, by
> explicit request, after a real turn asked for approval the user did not want
> to give twice. The clamp below is unchanged and is what keeps that from being
> a hole — `shellMode` is still `off`, so a fresh install runs nothing.

**Still clamped.** Same rule as `webShellMode` and `mcpShellMode`: a remote
ceiling can lower the bar and never raise it. `hostedShellMode: "auto"` with
`shellMode: "approve"` yields `approve`, and `shellMode: "off"` means nothing
runs whoever is asking.

The audit log distinguishes them, which is the point of doing this in policy
rather than in the route:

```
origin=hosted decision=ask   mode=approve reason=approve_mode  command=Get-Date
origin=local  decision=allow mode=auto    reason=auto_mode     command=Get-Date
```

## D83
### A skill for a small model picks commands whose output *is* the answer

**Chosen:** `machine-facts` pairs each question with its command in a table,
and every command is one a 230M model can copy verbatim — no pipes, no
parentheses, no arithmetic.

**Measured, in three rounds, because each fix exposed the next failure.**

*Before.* Asked for free disk space and then for RAM, LFM2.5 ran `Get-Date`
both times — the first example in the skill — and reported the elapsed answer
under the question's noun: "4 GB", "785.81 GB of RAM". Wrong command, invented
number.

*After the question→command table.* It reached the right command family for
RAM, which is the fix working. But it wrote
`Get-CimInstance Win32_ComputerSystem.TotalPhysicalMemory / 1GB`, dropping the
parentheses, ran four commands including a literal `Get-Command X` copied out
of the table, and answered "1 GB".

*After simplifying to copyable commands.* One command, correct, copied exactly:
`Get-CimInstance Win32_ComputerSystem`. It then read `TotalPhysicalMemory` as
bytes and answered "338,676,817,792 GB" — it can fetch, and cannot convert.

*After switching to `systeminfo`.* The command prints
`Total Physical Memory: 32,299 MB` in units a person uses, so no conversion is
needed. It ran exactly that and answered **15,595 MB** — the *Available*
Physical Memory line, two rows below the right one.

**Where that leaves it.** Command selection, syntax and units are fixed; the
remaining error is reading the wrong line out of correct output, and that is
the model rather than the skill. The same skill on Agnes answers **31.54 GB**,
which is right. Recorded rather than tuned further: this is what a 230M model
is, and the honest use of it is tool *invocation*, not summarising a fifty-line
report.

**The general rule, worth keeping:** for a small model, prefer a command whose
raw output already contains the answer in human units over a cleverer one that
computes it. Every step you leave to the model is a step it can get wrong.

## D84
### Relay fails fast on a silent peer, and reloads a busy one

**Chosen:** two changes to `askPeer`, both found by running Relay against live
sites rather than by reading it.

**1. A peer that opens a reply and produces nothing fails in 90s, not 300.**
`stallTimeoutMs` is separate from `turnTimeoutMs` because it is a different
condition: a long answer *streams* — the character count climbs — while a
stalled page mounts its reply element, keeps its stop control up, and emits
nothing ever. Any character at all cancels the check.

**The diagnosis for this already existed and was unreachable.** The timeout
message had a branch for "opened a reply but produced no text", but
`seen.generating` was tested first — and this stall keeps the stop control
mounted, so `generating` stays true. Every occurrence reported *"still
generating after 300s — raise turnTimeoutMs for long answers"*, which is advice
for a different problem, about a page that had produced nothing and never
would. Reordering the branches was the fix; the words were already right.

**2. `busy` reloads once and retries** — the treatment Flow got in
[D66](#d66), now with Relay evidence of its own. Gemini left its stop control
mounted after an earlier turn, so `stillWriting` read true forever and every
later submit was refused *pre-flight*, killing a run 16 seconds in against a
page doing nothing. Safe to retry for the same reason as in Flow: `busy` is
raised before anything is typed, so there is no message to duplicate. Once
only; a second refusal is `busy_after_reload`.

Verified live, both firing in one run:

```
relay_busy_reload  gemini
relay_failed       peer_stalled  "gemini opened a reply and produced no text within 90s"
```

**The standing gate is still unmet, and this is the honest position.** Relay
has not completed a task end to end. ChatGPT answers ("Beacon"); Gemini accepts
every prompt, mounts an empty reply and never speaks; DeepSeek is signed out;
Kimi, Grok, Perplexity and Claude have no tab. That is an account condition
rather than a defect, and it is why the run cannot be finished today — but the
gate says a run reaches the end of its task, so it stays open.

What did change: the failure is now fast and correctly named instead of slow
and misdiagnosed.

## D85
### Flow and Relay serve skills as instructions only

**Chosen:** both surfaces now compose their enabled skills. Flow appends the
text to its setup prompt; Relay prepends it to the opening message, once.
Neither honours a skill's `tools` list.

**Why tools are ignored rather than refused.** There is nothing for them to
mean. Flow does not offer tools — it teaches the `aida_call` protocol, and
every command still passes the `webShellMode` ceiling and its approval. A relay
peer is a chat site that cannot call a function at all. A skill on these
surfaces is advice, and it cannot widen what either one may run.

**The reason `surfaces` has no default, made concrete.** This text is *typed
into somebody else's website*: chatgpt.com, gemini.google.com, both peers of a
relay. A skill written for local use and enabled carelessly would be disclosed
to a third party by construction. Serving these surfaces is what turns that
from a hypothetical into a live path, so the tests that matter here are the
negative ones — a `chat` skill named in `skills.relay` stays out, and the same
skill named in `skills.flow` never reaches the setup prompt.

**Relay sends it on the opener only.** Repeating instructions every turn would
spend both peers' context re-reading something they were told once, and the
transcript is the expensive resource in a long run.

Capability gates (`auto.minContextTokens`, `requiresTools`) never match on
these surfaces: an empty capability object is passed, because a web model's
window and tool support are the site's business and nothing here can measure
them. Unknown is not a pass ([D73](#d73)), so a capability-gated skill simply
does not appear — which is the safe direction for a surface that discloses.

## D86
### Qwen3.5 does call tools; MiniCPM5 does not, and now for a reason

**Chosen:** `qwen3.5-0.8b` becomes `tools: true`. `minicpm5-1b` stays
`tools: false`, with the finding recorded instead of the symptom.

**Qwen was a guess, and the guess was wrong.** Its entry read "untested — a
reasoning model's tool behaviour deserves its own measurement rather than a
guess", and that comment sat there through every round that treated LFM2.5 as
the only local model that could call anything. Measured: given one function and
a question only that function could answer, it called `get_secret_code` with
`{"room":"vault"}` and answered from the result.

**Why it looked untestable.** It thinks first, so the call arrives after a run
of thought segments — the same property that once made it appear to return
nothing at all. A 400-token probe saw no call; the same probe at 2,000 tokens
saw it immediately. The earlier absence of evidence was a budget, not a
capability.

**MiniCPM5 is a wrapper mismatch, not a model writing prose.** The previous
note said its calls "arrive as text", which described the symptom. What
actually happens: it loads under `JinjaTemplateChatWrapper` using the template
inside its own GGUF, which declares a `<tools></tools>` XML format; no
`functionCall` segment is ever produced, and the raw stream ends
`name="get_secret_code"> name="room">vault` — the **tail** of an XML call whose
opening tags were consumed. That is a matcher that began a partial match and
abandoned it.

`QwenChatWrapper` and `ChatMLChatWrapper` were both tried and neither produced
a call. Fixing it means a bespoke wrapper for MiniCPM's exact syntax, for the
weakest tool caller of the three, and the alternative — scraping the call back
out of the text — is the fragile shape [D74](#d74) argues against. Left false,
deliberately.

**The rule this sharpens:** size does not predict tool use. A 230M model calls
tools, a 0.8B model calls tools, and the 1.08B model between them does not.

Verified end to end through the agent, not only in a probe: asked for the date,
Qwen was offered `run_powershell`, auto-enabled `browser-control` through the
tools half of its `auto` rule, and ran
`node cdp/cdp.mjs eval "new Date()"` — a real call, and a malformed command
(exit 1: no page fragment, and the wrong skill for the question). Calling is
solved for it; choosing well is not, which is the same ceiling
[D83](#d83) records for LFM2.5.

## D87
### Effort is per model; a compacted conversation lives in the prompt, not in a faked turn

**Effort moved from one value per provider to one per model**, keyed by model
id, and the API tab draws the control on **every** row rather than only the one
in use. The ladders differ — Luna offers six rungs, Gemini three — so a single
shared value is either invalid for one of them or silently reset on a switch.
Setting a row's effort no longer requires switching the provider to that model
first. The old single `effort` remains readable as a fallback, so an existing
config keeps working.

**Clear and Compact sit beside the context line**, above the composer, because
that number is the reason to press either.

**A compacted conversation is carried in the system text, not as a fabricated
turn.** The obvious implementation replaces the history with a user message
holding the summary and an assistant line acknowledging it — which puts words
in the model's mouth in a transcript the user can read back. Instead the
summary is appended to what `systemForTurn()` sends, which means the
Instruction block already shows it: the same visibility [D76](#d76) exists for.
Compacting twice appends rather than replaces, so the second pass cannot throw
away what the first kept.

**The agent does the summarising, the panel does the dropping.** The agent
holds no conversation state — the panel owns the history and sends it whole
every turn — so `POST /chat/compact` returns a summary and changes nothing.
Tools are withheld for that turn: a model reaching for the shell while
summarising would be acting on a conversation instead of describing it.

Measured on Agnes: five messages in, every fact out —
`Project name: AIDA · Path: C:/Development/aida-chrome · Agent port: 8787 ·
Second browser port: 19223 · Default local model: LFM2.5-230M` — and nothing
invented.

**Compact does not share `/chat`'s validation, and sharing it was a bug.**
`validateBody` requires the last message to be from the user, because a turn is
a question and the model answers whatever came last. A *finished* conversation
ends with the assistant — which is precisely when Compact is worth pressing —
so the button failed with "the last message must be from the user" every time
it was useful. The checks are split: `validateTranscript` for holding a
conversation, and the trailing-user rule only for asking about one.

The first test missed this by hand-building an array that ended with a user
message. It was reported from ordinary use, which is the only place the real
shape occurs.

**Both are refused while a turn is in flight.** They rewrite `messages` and
empty the log; doing that mid-stream leaves the arriving reply writing into a
detached node, and then `done` pushes an assistant message into the history
that was just cleared — so the conversation you asked to drop comes back
holding one orphan turn. `setBusy` already governed the composer and had no
idea these existed.

A note in the transcript records the compaction. It renders as a centred rule
rather than a bubble, because "Compacted 6 messages" is AIDA's bookkeeping and
labelling it "AIDA" would read as the model having said it.

## D88
### A native crash cannot be caught, so the agent is supervised

**Chosen:** `npm start` runs `src/supervisor.js`, which spawns `src/index.js`
and restarts it if it exits unexpectedly. `npm run start:direct` is the old
behaviour, for debugging.

**Why not a try/catch.** There are two failures wearing the same name. A
**JavaScript** error out of llama.cpp — `ErrorDeviceLost` surfacing as "Eval
has failed" — is already handled where it happens: the generation path
disposes the model and returns a provider error, and the agent keeps serving.
The other is llama.cpp **aborting the process**. Nothing in JS runs after that:
no exception, no `uncaughtException`, no `finally`. Twice in one session, both
with a local model resident on Vulkan, both silent — the port simply stopped
listening. The only thing that survives a process dying is another process.

**What it actually promises.** Not "the agent never dies" — it does. It is back
in about a second, holding no model, and **Load in the Models tab brings the
model back**. Verified by killing the listener: pid 29160 died, pid 29956
answered `/health` on its own, `lfm2.5-230m` reported `idle` with weights on
disk, and Load returned it to `ready`.

**Three rules on when not to restart**, each avoiding a specific bad outcome: a
clean exit is the user stopping the agent, so restarting would make Ctrl+C look
broken; `SIGINT`/`SIGTERM` are the same thing arriving as a signal; and five
crashes in a minute means the agent cannot start at all — a taken port, a bad
config — where restarting forever buries the reason and pegs a core.

**The bug in the first version is worth keeping**, because it produced a log
that lied. The restart timer was `.unref()`'d. Once the child exits nothing
else holds the supervisor's event loop open — signal handlers do not count — so
Node exited before the timer fired. The log read
`agent exited with code 4294967295 — restarting (1/5 within a minute)` and the
agent stayed down. A message about what is *about* to happen is not evidence
that it did.

**And it shipped wired to nothing.** `npm start` pointed at the supervisor, but
`start-aida.ps1` — the launcher every AIDA session actually goes through — ran
`node agent/src/index.js` directly, so no real run was supervised. Found by
reading the command line of the live process while chasing something else.
Changing the entry point is not the same as changing how the thing is started,
and only one of those was verified.

---

## D89
### One `effort` for a provider is one too few

**Chosen:** a stored effort that the selected model does not offer is ignored
in favour of that model's own `defaultEffort`, and only efforts somebody
actually chose are written to `config.json`.

**The symptom** was Gemini 3.7 Flash showing `low` in the Models tab when its
default is `high`. Nothing had selected `low`.

**The cause is two bugs meeting.** `config.json` carried a provider-wide
`"effort": "max"`, written before the setting was per model, and `effortFor`
consulted it *ahead of* the model's own default. Gemini offers three rungs and
`max` is not one of them, so it resolved to a value it does not have. The panel
then built its dropdown from the model's three options, found none matching,
and a `select` whose value matches no option displays **its first option** —
`low`. A wrong setting rendered as a plausible one.

**Why it never reached the vendor.** `knobs()` already refused to send an
effort the model does not list, with a comment naming this exact hazard. That
guard is why this was cosmetic rather than a stream of 400s — and also why it
survived: the request was right, so only the panel was wrong, and a panel is
checked by looking at it.

**Persisting the resolved map was the third mistake.** Saving one model's
effort wrote all three, filling in the other two from the catalogue. A default
copied into a config file stops being a default: a later catalogue change can
never reach that user. The adapter now exposes `chosenEfforts` — explicit
choices only — and the route persists that.

**The panel says so now.** If a value ever again fails to match, the dropdown
shows `<value> (not offered)`, disabled and selected, instead of silently
choosing the first rung. Verified live against a scratch agent with the old
`"effort": "max"` still in config: Gemini resolves to `high`, and saving
`medium` on Gemini persisted exactly `{"google/gemini-3.7-flash": "medium"}`.

---

## D90
### An empty file is a better instruction than a README

**Chosen:** every hosted provider gets an empty `.aida/keys/<name>` at startup,
and a key that appears in one is picked up without a restart.

**Why a file that holds nothing is worth creating.** "Where does the key go?"
had a written answer and no visible one. An empty, correctly-named slot turns
a path someone has to type into a file they can open. It is not a key —
`providerKey` trims and returns null — so nothing about which providers work
changes; only whether the place to put one is discoverable.

**And then it has to actually work.** The panel's key dialog rebuilds the
provider, so that path never needed a restart. Editing the file is the path the
empty slot *invites*, and no route hears about it — so the obvious gesture was
the broken one. `revive()` rebuilds any provider that is broken specifically
for `missing_api_key` and now has a readable key, on `list()` and on `resolve()`.
Bounded work: broken providers only, and a `readFileSync` on a name or two.

Verified live on a scratch home: both slots created empty, `agnes` reported
`missing_api_key`, a key pasted into the file with `Set-Content`, and the very
next `/providers` reported it usable — no restart, no dialog.

---

## D91
### A tooltip that fits is still 200px of width

**Chosen:** the Local model list uses `title` rather than balloon tooltips, and
`.models-list` carries `overflow-x: hidden`.

**The symptom** was a horizontal scrollbar in a list whose content plainly fits.
Measured: `scrollWidth` 545 against `clientWidth` 387, and **no element's
bounding rect crossed the right edge** — 158px of overflow with nothing in it.

**This is [D46](#d46)'s trap a second time, after that fix.** An absolutely
positioned `::after` counts toward every ancestor's scrollable overflow.
Capping the bubble at `max-width: 200px` made it *narrower*; it did not stop it
counting. A 200px bubble on a 47px Delete button contributes 200px to the row,
the block and the list. So the earlier fix was a reduction misread as a repair
— the scrollbar stayed, and the measurement that would have shown it was never
retaken.

**Why `title` here.** The hint on Delete is a sentence naming the model, and the
model's name is on the row above it — a native tooltip loses nothing. The list
also gets `overflow-x: hidden`, which the panel already has at the top level:
`overflow-y: auto` makes any list its own scroll container, so a nested
scroller opts out of the panel-wide backstop. The standing consequence, written
in the CSS: **a balloon inside a scrolling list will be clipped**, so rows there
use `title`.

Verified live over CDP after the fix: `scrollWidth` 387, `clientWidth` 387.

---

## D92
### The chip is the button

**Chosen:** the key chip in the Models list is a `<button>` that opens the key
dialog. The row around it is inert again.

**Why not the whole row.** A row that is one big click target sounds friendlier
and takes away everything else the row could do: reading a model's facts,
selecting its id to paste somewhere, clicking a control that lands inside it.
Every one of those opened a modal instead. The chip already says what it is
about — `key: file`, `no key` — so it is the honest target, and being a real
button makes it keyboard-reachable, which the row never was.

The chip keeps its `stopPropagation`, so a row that gains its own click later
cannot swallow this one.

---

## D93
### An error you cannot clear stops being an error

**Chosen:** every error the panel writes goes through one `showError(host,
text)`, which appends a `×`. A test fails the build if an error is written
straight into an element.

**Why it matters more than it sounds.** A stale "Could not save" sitting under
a row that has since saved fine does not merely annoy: it makes the true state
unknowable, and the reader learns to skip that region of the panel. That habit
is the real cost, and it transfers to the *next* error, which might matter.

**The part that took the thinking: two kinds of error.**

- **One-shot** — written in response to a gesture ("Could not delete"). Click
  the `×` and it is gone. If the same thing fails again it says so again, which
  is right: that is new information.
- **Re-derived** — a failed Flow run, a relay error, a model that would not
  load. These are read back from state on a poll, once a second in Flow's case.
  Clearing one without remembering would put it straight back, and a control
  that visibly does nothing is worse than no control. So these carry a **key**,
  and the key is *what the error is* — run id, code and message — not where it
  is shown. A different failure in the same place is a different error and
  speaks up.

**Where it is deliberately not applied.** The key dialog's own failures already
have Cancel two inches away, and history entries in the Flow log are a record
rather than a live message. Adding a `×` to either would be decoration.

Verified live over CDP: an invalid effort save renders `Could not save: …` with
a 23×20 button, the click removes it, and the list still measures 387/387.

---

## D94
### The agent owns conversations, and `/chat` stays stateless

**Chosen:** sessions live in the agent — `.aida/sessions/<id>.json`, one file
each — while `/chat` keeps taking the whole transcript in its request.

**Why the agent and not the panel.** The panel owning the history was a good
decision and stays. But three things need the *same identity*, and none of them
can be held by a side panel:

- the working directory a command runs in, `conversation-<id>`, which only the
  agent can create
- memory, which AIDA writes and which has to outlive a closed panel
- "which conversation is this", which has to survive an **MV3 worker restart** —
  and those happen constantly

So the session is the durable thing and the transcript is a copy of it that the
panel sends per turn. `/chat` is unchanged: still a pure function of its
request, still no conversation state behind it.

**One file per session, not one file for all of them.** Writes stay small, and
a file that will not parse costs one conversation instead of every
conversation. It is recorded and skipped at startup — the same rule
`createRegistry` and `loadSkills` already follow.

**The id is a path, so it is validated as one.** A session id becomes both a
file name and a directory name, so `isSessionId` is a shape check that runs
before anything touches the disk, and `safeSegment` strips dots entirely rather
than filtering for `..` afterwards — a name that cannot contain a dot cannot be
`..`. Worth noting `/sessions/..` never reaches the id route at all: Express
normalises it to `/sessions` and lists. The encoded form is the one that gets
through to be refused.

**Update is field-by-field, not a merge.** It is reachable over HTTP, and a
spread would let a caller invent fields, rewrite `id`, or backdate `createdAt`.

**A conversation names itself once**, from its first user message, and never
again — so editing history does not rewrite a name, and a name typed by hand is
never overwritten.

Verified live: two turns sent through a real session, the panel fully reloaded,
and the conversation came back titled from its first line with both turns
intact. Sessions and long-term memory also survive an agent restart.

---

## D95
### A synthetic user gesture reopens the side panel

**Chosen:** `cdp.mjs eval` passes `userGesture: true` to `Runtime.evaluate`.

Reloading the extension closes the side panel, and `chrome.sidePanel.open()` is
gated on a user gesture — so the documented recovery was "a human clicks Dock".
That made every extension reload a manual step in the middle of otherwise
automated verification, which is the kind of friction that quietly turns into
"verify it later".

`Runtime.evaluate` can supply the gesture. From any extension page — the
options page will do — `chrome.sidePanel.open({ windowId })` now works from a
script. It costs nothing on ordinary read-only evaluation, which is the rest of
what `eval` is used for.

---

## D96
### Six panels, because the transcript was losing an argument with its settings

**Chosen:** the Chat tab is Conversation · Instruction · Skill · Tools · Memory
· Overview, with Conversation the default and the only one you type into.

**What was wrong.** Everything was stacked above the transcript: the model
picker, an instruction box, a preview of the whole outgoing body, a context
line, Clear, Compact, and two attachment buttons. The thing you look at while
working had the least room, and it was competing with four things that change
once a session.

Each panel answers one question. What did we say, what am I telling it, what
does it know how to do, what may it use, what does it remember, and what
exactly goes out.

**The strip wraps rather than scrolls.** Six labels do not fit across 345px at
an honest font size, and a horizontal scrollbar in a tab strip hides tabs —
which is the one thing a tab strip must not do.

**Skill and Tools narrow; they never grant.** The same rule as `webShellMode`
and as skills themselves. A session may untick a skill and cannot switch on one
that does not declare `chat`, nor revive one `skills.disabled` has switched
off. A ticked tool still answers to `shellMode`, and the panel says so in
words next to the box, because "auto-approve" is a property of the policy and
not of the tick. `null` is "no opinion" and an empty array is "none" — those
are different answers and unticking every box gives the second.

**A ticked skill that cannot apply says why.** `machine-facts` is pinned to
`lfm2.5-230m`, so on a hosted model it is ticked, listed, and absent from
Overview. That cost twenty minutes during development — a ticked skill missing
from the composed body reads as a bug in the tick — so the row now says "only
on lfm2.5-230m — not the model in use" and dims the name. Dimmed, not hidden:
a skill that vanishes when you change model looks deleted.

**Memory reaches the model from one side only.** The compaction summary and
short-term memory are the same text, so `systemForTurn()` stopped appending it:
the agent adds memory to the system prompt from the store, and the panel sends
only the instruction. Sending both would put "Conversation so far" in twice and
let two copies drift.

Verified live end to end: both memories typed and saved, both present in
Overview, the per-session toggle off, and long-term gone from the composed body
while the store still held the text.

---

## D97
### A field can be dropped between panel and agent with nothing to show for it

**Symptom:** unticking a skill saved correctly, and Overview kept showing it.

**Cause:** the service worker destructures each message by name —
`({ provider, system }) => agent.previewChat({ provider, system })` — so
`sessionId` reached the worker and stopped there. No error, no warning: the
agent simply composed a preview for no conversation, which is a valid request
with a plausible answer.

**Why it is worth a decision entry.** This is the failure mode of every hop in
this extension: panel → worker → client → agent, four places where a field must
be named, and three of them fail silently by omission. A test now pins
`sessionId` through all four, and the general lesson is that an explicit
destructure is a *contract* — adding a field to one end of it changes nothing
until every hop is told.

---

## D98
### One working directory per conversation

**Chosen:** commands run in a directory named after the conversation that
issued them.

```
aida-temp-script/conversation-<session-id>     chat
aida-temp-script/flow-<vendor>-<chat-id>       flow
```

**The problem with one shared folder.** Every Flow run wrote into
`aida-temp-script`, so two runs producing `output.csv` overwrote each other and
the only symptom was a result that made no sense — read by a model, which would
then debug the wrong thing. Chat had it worse: with no directory at all, a
relative path landed wherever the agent was started, which is the repository
root.

**Named from ids, never from titles.** A title is user text: it changes, it
contains anything, and it would have to be sanitised into a path. An id is
path-safe by construction and never moves. `safeSegment` is still applied,
because "by construction" is a claim worth enforcing — and it strips dots
outright, so a segment cannot be `..`.

**Created on first use, not when the session is made.** A conversation that
never runs a command leaves nothing on disk.

**Said in the prompt, and only when there is a tool.** A model that is not told
where it is writes absolute paths or scatters files; a model with no shell does
not need the paragraph at all, and on a 32k window that paragraph is not free.

**`null` when no root is configured** — `flowScriptDirectory` is optional, and
building a path on `undefined` throws from `join`. That turned an absent
setting into a crash at the moment a run started, which is how twelve tests
found it.

Verified live with a hosted model: `Set-Content proof.txt landed` from a real
turn, and `proof.txt` appeared in that conversation's directory rather than in
the repository root.

---

## D99
### Page and Tabs read through the debug port, not through a permission

**Chosen:** the panel's Page and Tabs buttons ask the agent, which reads tabs
over CDP. `chrome.scripting` is no longer involved in either.

**What was actually broken.** Injecting into a tab needs a host permission for
that tab's URL. AIDA's manifest lists eight chat sites, so the Tabs picker
could *list* every open tab and then fail to read most of them — and
`getMultiPageContext` swallowed each failure with a bare `catch {}` and the
comment "skipped if tab cannot be scripted". Attaching four tabs and getting
two, silently, is indistinguishable from working. The alternative was asking
for `<all_urls>`, the broadest grant an extension can hold.

CDP needs no grant. Chrome is already started with a debug port for Flow and
the relay, and the port is loopback-only. It also answers something
`chrome.tabs` cannot: **another browser's tabs**, since an extension only ever
sees its own.

**The id is shown, everywhere.** In the picker, and in the text attached to the
composer. Two tabs of the same site have the same title and a near-identical
URL; after the text lands, the id is the only thing that answers "which one did
it read?".

**AIDA's own panel is not a tab.** Found live: the side panel is a `page`
target, and it is the one holding focus at the instant its own Page button is
clicked — so "read the tab in front" read the panel and attached its own UI
text. `chrome-extension://`, `devtools://` and `chrome://` are all excluded
now, which also stops the picker offering choices that cannot be read.

**Focused, then visible, then any.** `Target.getTargets` has no active field
and `attached` means a debugger is attached, not that anyone is looking. So
every page is asked: `document.hasFocus()` is the frontmost window's answer,
`visibilityState` is per window. A headless browser has neither and still has
tabs, so the last fallback is document order.

**A tab that will not answer is still listed.** A crashed renderer cannot run
script, and dropping it would make a tab the user can plainly see simply
missing from the list.

**The cost, stated:** this works only while Chrome has a debug port.
`browser_not_connected` is a 503 naming the port, not a 500.

Verified live: three real tabs listed with ids and states, a named tab read
through the picker, and Page reading the actual page instead of the panel.

---

## D100
### The approval ceiling is a dropdown, and defaults to `auto`

**Chosen:** the Tools panel carries an `approval` dropdown — off / approve /
allowlist / auto — and `hostedShellMode` now defaults to `auto`.

**Why it came up.** A hosted turn kept asking for approval on every command.
That was `hostedShellMode: 'approve'` working exactly as [D82](#d82) designed
it, and the only way to change it was to edit `config.json` and restart the
agent — a poor answer to "why is this asking me?", which is a question people
have *while looking at the approval card*.

**The panel used to report the mode and not set it.** That was the wrong half:
it told you the answer to a question you were already staring at, and left the
fix somewhere else entirely.

**Two ceilings, and the dropdown shows the one that applies.** A local model
answers to `shellMode`, a hosted one to `hostedShellMode`, and they are
separate on purpose. One control labelled "approval" that silently set
whichever happened to apply would be the wrong kind of simple, so the row names
which it is.

**The clamp is not negotiable and is not hidden.** Hosted can never exceed
local. Raising hosted to `auto` under a local `approve` is *stored* rather than
refused — a dropdown that silently rejects your choice is worse — and the line
beneath it reads "clamped from auto, because shellMode is approve". A dropdown
reading `auto` next to a card asking for approval would be a lie, so the panel
shows the **effective** mode, not the stored one.

**On the default.** `approve` existed for a real reason and that reason has not
changed: a hosted model is a vendor's, and with `browser-control` its commands
reach a browser holding live sessions. What makes `auto` defensible is that
`shellMode` is still `off` out of the box, so a fresh install runs nothing at
all; this only decides what happens after someone deliberately turns local
execution on, and at that point they have already answered the question once.

**Effective without a restart** — `createPolicy` closes over the config object
and reads it at decide time, so the next command answers to the new ceiling.
Persisted too, because a setting that forgets overnight is worse than one that
cannot be changed.

Verified live: the dropdown moved hosted from `approve` to `auto`, and a real
Luna turn then ran `Get-Date` and answered `2026-08-17` with **no approval card
at all**.

---

## D101
### A route that persists must be told where

**Chosen:** `loadConfig` records the file it read as `config.configFile`, and
every route passes it to the persisters.

**Found by doing it.** The new policy tests wrote `shellMode: "off"` into the
repository's real `config.json` — a working checkout, mid-session. Every
persister defaults to `configPath()`, which is right in production and wrong
everywhere else, and the route simply had not said otherwise.

The same hole was latent in the device, model, options and site-instance
routes; all four now pass `ctx.config.configFile`. A test asserts the
repository config is byte-identical after a route write, because this is the
kind of bug that is invisible until it has already edited something you cared
about.

---

## D102
### Attach a tab's identity, not its contents

**Chosen:** Page and Tabs attach an id and a URL. No page text.

```
Tab 8ECA227D1A3C126C20DE00C347F546D8 — AI Harness Explained
URL: https://chatgpt.com/c/6a82e447-0800-83ec-bb02-019f3c7eb043
```

**Why the text was the wrong default.** Attaching a page meant up to 8,000
characters of navigation, cookie banners and footer before the model reached
the question — and attaching four tabs meant most of a 32k local window spent
on documents the model may not need. Two tabs now cost 212 characters.

**What makes it work is `browser-control`.** The model can fetch exactly the
part it wants, from that exact tab, for the cost of one command. The id is what
makes that possible and is why it leads the line: two tabs of one site have the
same title and a near-identical URL.

**The read is skipped, not discarded.** `POST /browser/page` takes `text:
false` and returns without attaching to the target at all, so nothing crosses
the wire to be thrown away. It defaults to `true`, so any other caller keeps
what it had.

---

## D103
### A conversation you cannot name is one you cannot find

**Chosen:** the session row is `[ name ] [▾] [New] [Delete]` — an editable
name, and a picker that is the arrow alone until it is used.

**The name.** The automatic title is the conversation's first line, which is a
reasonable guess and rarely what you would have called it. Renaming writes
`title`; the **id never moves**, because it names a directory on disk and a
file in `.aida/sessions`, and renaming those to follow a text field is a much
larger promise than an editable label.

**Why the picker collapses.** A dropdown wide enough to read every title,
parked in the row permanently, leaves no room to type in — and naming is the
more common act. So it is 26px of arrow, and on use it takes the whole row
while the name gets out of the way.

**It has to expand on `mousedown`.** A `select` renders its popup at the width
it has *when the popup opens*. Expanding on `change` would widen a list that
has already been read at 26px. Focus expands it too, because a keyboard opens
it with Alt+Down and there is no mousedown then.

**The input is never redrawn while it has focus.** The picker re-renders on a
poll, and writing into a focused field moves the caret to the end — which reads
as the last keystroke being eaten.

**The two are one control**, sharing a border and a height with no gap between
them. Separated they read as two adjacent widgets, when the arrow's whole job
is to change what the box beside it says. The height is not written as a pixel
value: `align-items: stretch` matches them, because an `input` and a `select`
have different intrinsic heights at one font size and any number that matches
them by hand drifts the moment the font does.

**Opening the picker must not resize the control.** A `select` alone is 17px
against the input's 23, so hiding the input with `display: none` shrank the
whole thing by 6px under the pointer. The input stays in the flex line at zero
width instead — `visibility: hidden` keeps it out of the tab order — and its
*vertical* padding stays, because that is what the height is made of. Zeroing
all of its padding shrank the control by exactly the 6px the rule existed to
preserve.

---

## D104
### The composer grows four lines, then it is yours

**Chosen:** the composer auto-grows to **four lines** and then scrolls, and it
can be dragged to any height, which is remembered.

The cap was a flat 160px — about eight lines — so a pasted paragraph pushed the
transcript off the top of a 345px panel while it was still being read. Four
lines shows a whole request and leaves the conversation visible. Measured from
the element's own `line-height` rather than written as pixels, so changing the
font cannot silently change the number of lines.

**A drag takes over permanently.** Once someone has said how tall they want it,
a script that keeps re-deciding is fighting them, so the auto-grow stops and
the box scrolls inside the chosen height. Stored in `chrome.storage`, because a
preference that resets when the panel reopens is not one.

**Three ways this got the "is it a drag?" question wrong**, all found by
measuring rather than by reading:

1. There is no resize event on a `textarea`, so a `ResizeObserver` is the only
   way — and it sees our own writes as well as the user's. They are told apart
   by comparing against the last height *we* applied.
2. **The Chat panel starts `hidden`.** The composer is laid out at zero and
   jumps to 38px when the tab is first opened. That jump was recorded as a
   chosen height, the auto-grow switched itself off, and a twelve-line paste
   stayed one line tall. A zero height now teaches nothing, and the first real
   height is a baseline rather than a choice.
3. **A side panel reports `window.innerHeight` as 0 before layout.** Clamping a
   stored 150px against `0.6 × 0` gave `min(150, 0)`, so restoring a remembered
   height set the composer to **zero pixels**. The clamp now runs at first
   layout, and skips its upper bound entirely when there is no viewport to
   measure against.

Each of those looked correct in the source and was wrong on screen. The pattern
is worth naming: **a height is not a fact until something has been laid out**,
and a panel that starts hidden has been laid out twice.

---

## D105
### `max_tokens` counts thinking, so Compact was spending its whole budget on it

**Symptom, reported from real use:** `Could not compact: openai/gpt-5.6-luna
returned nothing.`

**Cause.** On the OpenAI dialect `max_tokens` bounds *reasoning tokens as well
as content*. Compaction asked for 1,024 of them, and Luna's standing effort is
`max` — so the model reasoned about the summary until the budget ran out and
the reply arrived with `content` empty. The error message was true about the
wire and useless about the cause.

**Two fixes, and the first is the real one.** A summarisation turn now asks for
the **least reasoning the model offers**, because the facts are all in the
transcript and the task is to compress them, not to work anything out. The
budget also went from 1,024 to 4,096, which matters for a long conversation but
would not on its own have fixed this.

**The override is per request.** `stream({ effort })` is passed to `knobs()`
for that call and never touches the stored setting, so the next ordinary turn
still gets the effort the user chose in Tools. Worth noting `/chat` had been
passing `effort` for a while and the adapter's `stream` never accepted the
parameter — a silent drop of exactly the [D97](#d97) shape, found while fixing
this.

**The lowest rung is found by ladder, not by array order.** Luna's list starts
at `none` and Gemini's at `low`; a caller asking for "as little as possible"
should not have to know that, so `lowestEffort` walks a defined order.

**And the failure says which kind of nothing it was.** A model that produced
1,200 characters of reasoning and no summary has run out of budget mid-thought;
one that produced nothing at all has a different problem. The message now names
the first case and tells you where the effort dropdown is.

Verified live against Luna: twelve messages compacted to a 347-character
summary with all six checksums intact.

---

## D106
### Clear is gone; New already did it, without the destruction

**Chosen:** the Chat bar keeps Compact and loses Clear.

Clear emptied the conversation in place. **New** — two rows up, in the session
row — reaches the same outcome by starting a fresh conversation and *keeping*
the old one. Two buttons a keystroke apart, one of them irreversible, for a
result the other gets to safely.

It was defensible while a session was the only conversation there was: with
nothing to switch to, emptying in place was the only way to start again. That
stopped being true the moment sessions shipped ([D94](#d94)), and the button
outlived its reason by a few days.

Short-term memory is no longer orphaned by its removal: Clear used to be the
only thing that reset `conversationSummary`, and the Memory panel now edits it
directly — where you can also see what you are deleting first.

`clearAttachments` stays. Different button, different job: it drops the tabs
attached to the *draft*, and nothing else does that.

---

## D107
### The transcript's scrollbar becomes a rail of the questions you asked

**Chosen:** the Chat transcript hides its scrollbar and grows a column of dots
down the right edge — one per prompt of yours, hover to read it, click to go
there.

A scrollbar answers *how far down am I*, which is the less useful question in a
conversation. Nobody scrolls a chat to reach 60%; they scroll it to reach **a
thing they asked**, and the dots are those things. The rail reads the DOM rather
than `messages`, because the two disagree on purpose — `messages` is what gets
sent, and the log also holds notes, tool cards and errors — and marking screen
positions makes the elements on screen the honest source.

**The rail must never scroll, and that took two attempts.** It is
`position: absolute`, so it is the containing block for the balloon each dot
draws as `::after` — any overflow here clips the tooltip to an 18px column, and
one non-visible axis promotes the other, so `overflow-y` alone would clip it
sideways too. The dots are fitted instead: `layoutRail` tries `[6,6]`, `[6,3]`,
`[4,3]`, `[4,2]` and stops at the first that fits.

Letting them overflow when even the tightest step fails was the second mistake.
Measured at forty prompts: 238px of dots in a 213px rail, the last four clipped
away against the conversation's edge. **A rail that quietly omits prompts is
worse than one you have to scroll**, so at that point it scrolls — and because
that is also the point where the dots swap their balloon for a native `title`,
which the browser draws outside the page, nothing readable is clipped by the
scroll. The two decisions are one decision.

Balloons are capped at 90 characters. A tooltip that covers the transcript you
are searching is working against itself, and the whole text is two pixels away
in the transcript.

---

## D108
### Overview shows the body that goes out, not its system half

**Chosen:** the Overview pane composes `system` + the transcript + the unsent
draft, and reports the size of all three.

It used to show the system prompt alone — the part the panel cannot work out
for itself ([D76](#d76)), and so the part worth asking the agent for. But that
is not what gets sent. A request is the system text *and* the conversation
behind it *and* the message still being typed, and the two that were missing are
the two that grow without bound. Reading "1,900 chars" while sending twelve
thousand is a preview that misleads about the one number it reports.

The system block is still the agent's answer and is still cached between
renders; the parts the agent has never seen — it holds no conversation state,
and it has never seen the draft — are added here, labelled and verbatim.

**Not followed keystroke by keystroke, because it cannot be.** Overview and
Conversation are the same slot, so the composer is hidden whenever this is
showing: the draft is read when the pane opens, which is the only moment there
is. The one thing that *can* move underneath it is a reply landing mid-stream,
so it redraws at every turn boundary too.

---

## D109
### Two rows, one shape: the model row is built like the session row

**Chosen:** `.model-pick` is the same bordered box as `.session-pick`, and both
their button pairs are one joined control.

Two rows a few pixels apart that solved the same problem differently read as an
oversight, which is what they were. Both are now: a box that says what is
chosen, then the pair of buttons that act on it — and both in the body font at
the same size. The model id kept mono for one revision on the argument that it
is an identifier; it is, but the row is read as *which model*, not as a string
to copy, and the difference made one control look like two kinds of thing.

The pair is a **grid**, not a flex row. `grid-auto-columns: 1fr` sizes both
columns to the wider of the two; flex left each at its content width, which is
how Delete came out four pixels past New and the pair read as one button with a
growth. `min-width: 8ch` is the floor they share, measured from the button's own
font so it tracks a font change rather than freezing today's pixel count.

The conversation itself is now boxed, unlike the five panels beside it. Those
are settings — text you edit and leave — and a border around a form is
decoration. This one holds a transcript that scrolls under a composer that does
not, and without an edge the two read as one column that happens to stop moving
near the bottom.

---

## D110
### Two bugs the session picker was hiding

**Chosen:** the picker expands on `keydown` rather than `focus`, and
`loadSessions` decides its target before comparing it.

**The name would not come back.** Chrome's native popup takes focus while it is
open and hands it back to the `select` when it closes, so a *second* `focus`
event arrived after `change` and re-expanded the row: the conversation you had
just picked would not show its own name until you clicked somewhere else to
dismiss it. Keyed to the keys that actually open the list — everything but Tab
and Escape — nothing fires on the way back out.

**And a fresh profile opened no conversation at all.** `wanted` is undefined
when nothing has been stored, and the guard compared it against `session?.id`,
which is *also* undefined at that point. `undefined !== undefined` is false, so
the one case that most needed a conversation opened was the one case that opened
none — the picker listed every session, the name box sat empty and disabled, and
the tab looked broken. Found while restoring the panel to the real agent after
verifying everything else, which is the argument for putting the environment
back by hand rather than assuming it.

While here: attaching tabs leaves a blank line under the references and puts the
caret in it. The old line ended in `.trim()`, which ate the separator whenever
the box was empty, so the caret landed hard against the last URL and the first
thing typed became part of the reference.

---

## D111
### Delete asks first, and says what it is taking

**Chosen:** the session Delete opens a confirmation naming the conversation and
counting what goes with it.

It is the only control in the Chat tab with nothing behind it — no undo, no
copy, and the store removes the session file — and it sits two buttons from
**New**, which is what you want most of the time. The two are now the same width
and flush against each other ([D109](#d109)), which makes them easier to hit and
therefore easier to mis-hit.

"Are you sure?" on its own asks you to confirm something you cannot see, so the
dialog names the conversation, counts its messages, and lists what travels with
it: the instruction, the skills, the short-term memory. It also says the one
thing that is true and mildly surprising — **scripts it wrote stay on disk**.
`store.delete` removes `.aida/sessions/<id>.json`; nothing removes
`aida-temp-script/conversation-<id>`, and a dialog that implied otherwise would
be lying about the filesystem.

Cancel takes the focus and sits at the far end of the row, so Enter and Space
land on the safe half and the destructive button is never the one your hand is
already on. Escape is the other Cancel, bound only while the dialog is open so
it cannot swallow an Escape meant for the composer.

---

## D112
### Selector marks the element rather than describing it

**Chosen:** a third attach button. You click an element in the page; AIDA stamps
`data-aida-selector="N"` on it and puts `[data-aida-selector="N"]` in the draft.

**The mark is the whole idea.** The obvious build — generate a CSS path from
tags, classes and `nth-child` — produces a reference that is a *guess about the
DOM's shape*, and the pages worth pointing at are exactly the ones that
re-render and invalidate it. Writing the attribute makes the selector true by
construction: it is what the selector matches, so it cannot match the wrong
element and cannot match two. That also dissolves the "what if it matches
several?" question rather than answering it.

**Indices are reused, not minted.** Picking the same element twice returns the
number it already has; a new pick takes the highest in the document plus one. So
`3` names one element for the life of the page and can be referred to across
turns. It does not survive a reload, and `browser-control` is told to say so
rather than guess at a replacement.

**The payload is the selector and nothing else.** No text, no `outerHTML`. The
model can read the element through the selector for the cost of one command, and
attaching content is the expensive half — the same reasoning that made Page
attach an identity instead of 40,000 characters ([D99](#d99)).

**What it costs, stated plainly:** this *writes to the user's page*. An inert
data attribute, user-initiated, on an element they clicked — but a mutation, and
it stays until the page reloads. The overlay itself leaves nothing: two elements,
five capturing listeners, a timer and a global, all removed before the call
resolves, verified by a test that reads the injected source and by a live pick.

Clicks are swallowed in the capture phase, so pointing at a link marks it instead
of navigating — verified live on an `<a href>`, which stayed put.

A cancel is a **200 with `cancelled`**, not an error. Escape, a click on nothing,
and a 45-second timeout are all answers to "which element?", and an error card
for a decision the user made on purpose is noise.

**The injected script contains no backslashes at all.** It travels as a JSON
string through `Runtime.evaluate`; a regex in there would be one escaping layer
away from a syntax error inside somebody else's page rather than in this
repository. A test asserts their absence.

---

## D113
### The scrollbar comes back, and the rail stops needing protection

**Chosen:** the transcript has a real scrollbar with a track and a thumb, and
the prompt rail sits beside it as a flex column rather than floating over it.

Hiding the bar ([D107](#d107)) was half right. The rail answers *where is the
thing I asked*; it does not answer *let me drag this*, and a transcript you can
only move by wheel is a transcript with a control missing. They answer different
needs and both stay.

**Laying the rail out honestly deleted a whole apparatus.** As
`position: absolute` it was the containing block for the balloon each dot draws
as `::after`, so its own overflow clipped the tooltip to an 18px column — which
is why it had grown 22px of reserved padding at each end, a density ladder, and
a fallback to native `title` when it had to scroll. As a plain flex sibling
nothing in the column is positioned, the balloon's containing block is the
viewport, and no ancestor's overflow can reach it. The padding and the fallback
are gone; the density ladder stays, because fitting dots is still worth doing
before scrolling them.

**Three dot states**, which answer three questions without a label between them:
dark for a prompt off screen, light for one on screen, white for the one
selected. Visibility is *overlap* with the scroller's box rather than "starts
inside it" — a long prompt whose top has scrolled away is still the thing you
are looking at.

The white dot follows what you click, and snaps to the last prompt at the bottom
of the transcript and the first at the top. Both ends are unambiguous, and the
snap means the marker can never be left stranded on a question you scrolled
past. (**Superseded 2026-08-18 by [D118](#d118):** the snap is gone; the mark
simply disappears when its prompt does.) It is **pinned** from a click until `scrollend`: a smooth scroll passes
through the end you clicked *from*, and the first repaint of that journey used
to snap the selection straight back off you. The pin has a timer behind it for
the case `scrollend` never comes — an element already in view scrolls nowhere.

Two more things fell out of building it. A restored transcript now opens at its
end, where the conversation is: `scroll()` only follows while the view is near
the bottom, so anything longer than a screen used to stop following partway down
and reopen in its own middle. And the rail repaints on the next frame as well as
immediately, because a panel that has just been shown can still report a
**zero-height** scroller — every dot came out dark, since nothing overlaps a box
with no height. That is the third time a zero measurement has been read as a
value in this file.

---

## D114
### The context line counts, and 90% compacts itself

**Chosen:** the line above the composer reads `1,681 / 2,048 tokens · 82%`, and
a turn that crosses 90% is compacted without being asked.

*(Amended 2026-09-03: the line is **70%**, not 90%. A tenth of a window is not
room to work in — the turn that trips the threshold still has to fit inside what
is left, and a reasoning model charging its thinking to the same budget could
meet the ceiling during the very turn meant to rescue it. The cost is a
summarising call sooner and detail lost sooner; `AUTO_COMPACT_AT` is the one
place it is written.)*

It used to report the *limit* alone until a provider volunteered usage, which
answered the less useful half of the question. Hosted vendors report tokens in
their own shapes — `prompt_tokens`/`completion_tokens` on the OpenAI dialect,
`input_tokens`/`output_tokens` on Anthropic's — and none of them report the
window, because the window is a property of the model and comes from the
catalogue the Models tab already reads. Both halves of the exchange are counted:
reporting only the prompt understates the window by exactly the answer.

Measured against the model that **answered**, not whatever the picker shows by
the time `done` lands.

**Auto-compaction is the alternative to the failure it prevents.** Past the
limit the next turn is refused or silently truncated from the front, and the
model answers having lost the beginning of the conversation with nobody told.
Compaction loses detail too — but visibly, into a summary you can read and edit
under Memory. It fires once per crossing; the flag clears when usage falls back
below the line, so a conversation hovering near the top does not compact every
turn.

The reason travels *into* compaction rather than being announced before it:
compacting empties the log, which swallowed the note explaining why it was
happening and left a transcript that had rewritten itself with no author. The
note now reads "Context reached 96% — compacted 6 messages into a summary."
Verified live at 96% on a 1,792-token window.

While here: that note used to say the summary is "under Instruction", which
stopped being true when memory got its own panel.

---

## D115
### A mark, and how to find the element when the mark is gone

**Chosen:** the Selector reference carries a third line of matching detail — what
the element is, a structural path, the framework-stable attributes it has, and
an eighty-character fingerprint of its text.

`data-aida-selector` is exact ([D112](#d112)) and survives exactly as long as the
node does. A framework reconciling its DOM builds a fresh element from its own
state and any attribute it did not author goes with the old one — which is
ordinary behaviour on ordinary pages, not an edge case. So the mark alone was a
reference that could evaporate between the pick and the question.

The clues are ordered by how much they can be trusted: the path first, then
`id`/`name`/`aria-label`/`data-testid`, then the text. The skill tells the model
to work down that list, to **re-stamp** the element once found so the number
keeps meaning one thing, to say which clue matched, and to ask rather than guess
if none of them do — a guessed selector that happens to match something is the
worst outcome available.

The text is a fingerprint and not content: capped, whitespace-flattened, and
still no substitute for reading the element through the selector.

Verified by simulating exactly what a reconciliation does — replace the node with
a clone carrying only the attributes a framework would have authored — and
confirming the mark was gone while the path, the `data-testid` and the text all
still found it.

---

## D116
### The preview names the skills that actually went in

**Chosen:** `used` excludes skills the character budget dropped, and the
response names them separately as `trimmedSkills`.

`composeSkills` skips a skill whole when it does not fit — it does not truncate
it — and the preview was reporting the *chosen* list. So Overview named two
skills in a prompt that could only hold one, and the pane built to show exactly
what is sent ([D76](#d76)) was lying about it. The only other symptom is a model
that stops doing something it used to, which is not a symptom anyone can trace.

Dropped skills are now shown in the Overview line: `dropped, over the prompt
budget: browser-control`. A skill that is enabled, applies, and still is not in
the prompt has to be visible somewhere.

Found by a test three files away: two paragraphs added to `browser-control` took
it from 5,501 to 6,763 characters, past the 6,000-character budget, and the whole
skill vanished — surfacing as an empty system prompt in a working-directory test
that had nothing to do with skills. Two tests now guard it: every shipped skill
must fit the budget **on its own**, and a trimmed skill must never be reported as
used.

---

## D117
### Picking a conversation hands you its name; New hands you the composer

**Chosen:** `change` on the session picker focuses the name box, and `New`
switches to the Conversation pane and focuses the composer.

Two halves of one complaint, and the first had already been half-fixed. The row
collapsing back from the picker to the name ([D110](#d110)) was necessary and not
sufficient: the `select` keeps focus after a choice — the browser's behaviour,
not a bug — so the box you were looking at was still dead, and an arrow key
moved you to another conversation rather than along the text. **The one thing
the picker cannot do is rename, and renaming is why the box is there.**

The focus goes **after** `openSession`, and the order is load-bearing.
`renderSessionPicker` deliberately refuses to overwrite the input while it has
focus, so that a poll cannot move the caret mid-word; focusing first would have
left the *previous* conversation's name sitting in the box with a different one
open, and the next blur would have saved it onto the new session. Caret at the
end rather than select-all, because the first keystroke should not be able to
destroy a title you only meant to amend.

`New` is the same argument one step further out: starting a conversation is
always a prelude to typing in one. Pressed from the Skill list it used to leave
you on the Skill list, looking at tick-boxes for a conversation with nothing in
it — so it now shows the transcript and puts the cursor in the composer.

---

## D118
### The mark lasts as long as you can see what it marks

**Chosen:** the filled dot appears when you click one, and is dropped the moment
that prompt scrolls out of view — leaving no filled dot at all.

The ends-snap from [D113](#d113) was solving the wrong problem. It existed so the
marker could never be stranded, and the answer to a stranded marker turns out to
be simpler: **remove it.** A dot glowing three screens above what you are
reading is not marking where you are, it is claiming to be a bookmark, and
nothing here bookmarks anything. So the mark says one thing, and it is always
true: *that* is the prompt you picked, and it is on screen.

A click now scrolls and nothing else. The pin survives — the reason changed
rather than the mechanism. It used to hold the selection against the ends-snap;
it now holds it against its own visibility rule, because at the moment you click
a dot for something off screen, the thing you just selected is by definition out
of sight and would be cleared before it was ever drawn.

**And the balloon goes when the pointer does.** balloon.css draws on `:hover`
*and* `:focus`, and clicking a button focuses it — so a tooltip stayed up over
the very text you had just jumped to. The dot is blurred on click. The cost,
stated: a dot reached by Tab shows no balloon. Worth it, because the rail is a
pointer instrument and the keyboard path to a prompt is the transcript itself.

---

## D119
### The transcript remembers which model wrote each reply

**Chosen:** `model` rides on each assistant message, into the session file and
back out.

The label beside "AIDA" came from the `start` event, which means it lived
exactly as long as the panel had that conversation open. Switch session and
back, and every reply was anonymous — with five providers configured, "which
model said this" is the first question you ask of an answer you did not expect,
and it was the one thing the transcript could not answer.

It is the panel's bookkeeping and **never reaches a provider**: the wire payload
is mapped down to `role` and `content`. Sending fields an adapter does not expect
is how a strict vendor starts rejecting turns for a reason nobody can see. It is
stored, though, so the session route validates it like anything else written to
disk.

Two bugs surfaced building it, both found live rather than reasoned about:

**The load dropped it.** `openSession` rebuilt each message field by field —
`{ role, content }` — so the store knew which model wrote the reply and the panel
threw it away on the way in.

**And the second session switch stranded the name.** `renderSessionPicker` will
not overwrite the name box while it has focus, so a poll cannot move the caret
mid-word. [D117](#d117) then made a switch *leave* focus there, so the next
switch hit that guard and kept the previous conversation's name in the box —
with a different conversation open and the next blur ready to save the wrong
name onto it. `openSession` now sets the box itself: the guard protects a rename
in progress on *this* conversation, and a different one has just been opened.

---

## D120
### Attach moves out of the composer and into a bordered bar

**Chosen:** Page, Tabs and Selector join the context line and Compact in
`.chat-bar`, as quiet `.linky` controls, and the bar is ruled top and bottom.

They act on the *conversation's* context, which is what that strip is about.
Beside Send they read as part of sending — three buttons you must not press by
accident, sitting next to the one you press every time — and they cost the
composer a row it should be spending on writing.

The border is what makes it a strip of controls rather than a caption: without
a rule it reads as a footer belonging to the transcript above it, and Page looks
like something that happened rather than something you can press.

The auto margin that pushes the buttons right sits on the first *button*, not on
the context line, because that line is hidden until a turn reports usage — and
an auto margin on a hidden element does nothing, so the buttons sat left on a
fresh conversation and jumped right after the first reply.


---

## D121
### Every tooltip on an edge opens back into the panel

**Chosen:** the top bar's Models / Setup / Dock get `down-right`, the chat bar's
Page / Tabs / Selector / Compact get `up-right`, and Grab last gets `up-left`.

A bubble is capped at 200px and the panel is 345px wide, so where it opens from
is not a detail. Centred on Compact — which sits 24px from the right edge —
roughly two thirds of it is outside the panel, and `overflow-x: hidden` on
`body.panel` clips exactly that part. The tooltip appears, and the half you
needed is the half that is gone.

So each one is anchored to the edge it is nearest and opens away from it.
Measured at 345px with the bubble showing: Models 135–241, Dock 241–331, Page
34–193, Selector 120–270, Compact 171–321, Grab last 26–226 — all six inside
0–345, with the document's horizontal overflow still zero.

Models / Setup / Dock were `left` before, which put the bubble *beside* a button
in the top-right corner, pointing at the wall. `down-right` hangs it under the
bar where there is room, and the arrow still says which button it belongs to.

**Compact was carrying a `title` instead of an `aria-label`,** so it drew
Chrome's native tooltip while the three buttons beside it drew balloon.css ones
— two different boxes, on two different delays, in one row. It now has the label
the others have, and a test asserts no chat-bar button carries both.

No CSS was needed: `up-left`, `up-right` and `down-right` were already defined in
`ui.css`, which fills in the compound positions balloon.css 1.2.0 does not ship
([D46](#d46)).

---

## D122
### A finished reply comes back to you, ten seconds later

**Chosen:** when a reply lands with the transcript scrolled away from the
bottom, wait ten seconds and then scroll to the end — unless the reader touches
the transcript first, which cancels it outright. (**Superseded 2026-08-18 by
[D123](#d123):** the clock now looks *back* rather than forward, so an answer
that arrives while you are idle is on screen at once instead of ten seconds
later. The reasoning below stands; only the direction of the wait changed.)

`scroll()` stops following the moment you scroll up mid-reply, and it should:
being pulled away from what you are reading is worse than falling behind. But
the two states it produces are not equally good. If you scrolled up to check
something and then waited, the answer you were waiting for finishes off screen,
below the fold, with nothing saying it has arrived. The scroller has no idea
which of the two you are, so it asks: ten seconds of no interest is the answer.

**The cancel listens for input, not for `scroll`.** Hanging it on the `scroll`
event is the trap that makes the feature never fire once: the panel's own
scrolling raises `scroll` too, so the timer would be cancelled by the very
movement it exists to make. `wheel`, `pointerdown`, `touchstart` and `keydown`
are the reader saying no, and nothing the panel does can forge one.

The listeners sit on `.log-wrap` rather than on the scroller, so the prompt rail
counts as well — clicking a dot is a deliberate move to somewhere that is *not*
the bottom, and being dragged off it ten seconds later would undo the one thing
the rail is for.

Nothing is armed when the view is already at the end, which is the ordinary
case, so no timer runs at all on a conversation you are reading normally. The
scroll itself is smooth: a jump ten seconds after the fact reads as a glitch,
where a travelled scroll shows where you were taken from.

Verified live on LFM2.5-230M, both halves. Scrolled up mid-reply: at `done`
`scrollTop` 0 of 394, still 0 at six seconds, 394 at twelve. Scrolled up *after*
`done` with a real wheel event: 0 of 636, and still 0 twelve seconds later.

---

## D123
### The grace period looks back, not forward

**Chosen:** at every boundary — each tool round and the final reply — the
transcript goes to the end, unless the reader has touched it within the last ten
seconds. [D122](#d122)'s timer, which waited ten seconds *after* the reply, is
gone.

The forward version had the cost in the wrong place. Someone who never scrolled
at all is the common case, and they were made to wait ten seconds to see an
answer that could have been on screen the moment it arrived — a delay paid by
the majority to protect the minority who are reading. Looking back inverts that:
a scroll of your own buys ten seconds of being left alone, and if you have not
scrolled, nothing is being protected and nothing needs to wait.

It is also less machinery. There is no timer to arm, cancel, supersede when the
next question is asked, or reason about when a session is switched underneath
it — just a timestamp written by the same four input events, and one comparison
at each boundary. The whole apparatus of pending state went away with the wait.

**Every boundary, not only the last.** An agentic turn can be a minute of
nothing but tool rounds, and a tool's output is the thing you are waiting for as
much as the prose around it. `tool_finished` catches up on the same terms.

The clock is still driven by *input* rather than by `scroll`, for the reason
[D122](#d122) gives: the panel's own scrolling raises `scroll`, so a clock kept
that way would be reset by the very movement it exists to permit.

`lastReaderMove` starts at `-Infinity`, not 0. `performance.now()` starts near
zero on a freshly opened panel, so 0 would read as "scrolled a moment ago" and
the first reply of every session would be the one that never caught up.

Verified live on LFM2.5-230M. Parked at 0 of 394, still 0 after eleven idle
seconds, then a reply → 1,302 of 1,302. Wheeling continuously through a reply →
0 of 1,455 afterwards, untouched.

---

## D124
### The chat bar is two groups, and the right one wraps whole

**Chosen:** `.chat-bar` holds the token count and a `.chat-bar-actions` group
carrying Page, Tabs, Selector and Compact. The group takes the auto margin, and
the bar wraps rather than switching layout at a fixed width.

**The auto margin belongs to something that is always there.** Hung on the first
button ([D120](#d120)) it worked by accident of arrangement: the context line
beside it is hidden until a turn reports usage, an auto margin on a hidden
element does nothing, and the controls sat left on a fresh conversation and
jumped right after the first reply. A group that is never hidden cannot have
that bug — the fix is structural rather than a better choice of element to hang
it on.

**Wrapping, not a breakpoint.** `flex-wrap` puts the group on its own line the
moment the two stop fitting side by side, which is the actual condition. A
`max-width` media query would have to guess a number, and the number is not a
property of the panel: a six-figure token count triggers the same collision on a
wide panel that a narrow panel causes with a short one. Measured at four widths
with the count showing — 420 and 345 keep one row, 300 and 260 put the controls
on a second row, right-aligned, with no horizontal overflow at any of them.

The group itself never breaks up: four labels split across two lines read as two
rows of unrelated links rather than as one set of controls.

---

## D125
### Tabs and picked elements are two sections, and either drops one at a time

**Chosen:** the attachment bar splits into a `Tabs` section and a `Selector`
section, each badge carrying its own remove control, and an empty section
disappears rather than showing a bare label.

They are two different kinds of thing. A tab is a document AIDA will read; an
element is a mark AIDA *wrote into* a page and can find again after a re-render
([D115](#d115)). Mixed in one wrapping row they were distinguished by a border
colour and a monospace font, which is not enough to answer "which of these is
the button I clicked" at a glance — and as the row wrapped, the two kinds
interleaved differently every time the set changed.

**Clear was the only exit.** One wrong tab in a set of five cost you the other
four, and re-picking an element means going back to the page and clicking it
again. Each badge now drops on its own, and removal is by **identity, not by
index**: the sections are filtered views of one list, so a position in a section
is not a position in the list. The × is quiet until its badge is under the
pointer, because four bright crosses read as the point of the bar when the point
of the bar is what is attached.

**A bug the split exposed.** Confirming the tab picker ran
`attachedTabsContext = pages` — a plain assignment over the whole list — so
attaching a page after picking an element *deleted the element*, with no notice,
while the composer still carried the reference line telling the model to use a
mark that was no longer being sent. Tabs now replace tabs.

Every badge is built from nodes with `textContent`, never markup: the title, the
URL and the element's description are all text the *page* chose. Verified live
with a tab titled `<img src=x onerror=alert(1)>` — it renders as those
characters, and the bar contains no `img` element.

Verified live end to end against intercepted agent responses, so neither the
user's browser nor their agent was involved: Selector alone shows one section;
attaching three tabs leaves the element in place; dropping the middle tab goes
3 → 2 with the element untouched; dropping the last of everything hides both
sections and the bar.

---

## D126
### Tool loops end on repetition, not on a round count

**Chosen:** the eight-round cap is gone from both loops. A turn runs until the
model stops, the user presses Stop, or the model asks for the **same thing with
the same arguments three times running**. From the eighth round the panel says
which round it is on.

The number was never the signal, and eight was wrong in both directions. It
killed real work — a model going through a directory a file at a time is not
malfunctioning at the ninth file, and `openai/gpt-5.6-luna kept calling tools
after 8 rounds` was the report that started this. And it did nothing about the
failure it was supposedly there for: a model that gets stuck in three rounds
burned the other five before anything noticed.

Repetition is the signal. A model that asks the same question three times has
not learned anything from the first two answers and will not learn anything from
the fourth.

**The trade this makes, stated plainly.** A genuine poll — "check the build, it
may have finished" — is identical calls with different answers, and it is
stopped at the third try. Comparing results as well as calls would let that
through, and it would also let through the loop that varies its answers just
enough to look like progress. This way round, a wrongly-stopped poll costs a
turn the user can see and retry; the other way, a missed deadlock costs an API
bill and a shell running commands nobody asked for.

**Arguments are compared by value, not by spelling.** The two dialects hand them
over differently — Anthropic parses them into an object, OpenAI leaves a JSON
string — and a model can re-emit the same call with the keys reordered. The key
is built from sorted keys with no whitespace, and a string that will not parse
is compared as itself, so two *different* malformed calls do not collapse into
one.

**One guard, both loops.** `chat.js` loops for adapters that hand back a
`tool_use` event, and `openai-compat.js` owns its loop because the dialect wants
`tool_calls` replayed differently ([D72](#d72)). Both were capped at eight
independently; both now share `tools/loop-guard.js`, because a policy about when
a model has stopped making progress should not have two implementations that can
drift.

**The counter goes where the decision is.** From round eight the composer hint —
the text beside the Stop button — reads `Round 12 — Stop ends it`, and the end of
the turn puts the hint back, including a turn that ended *by* being stopped,
which is where a stale "Round 23" would be worst.

Verified: twelve distinct rounds run to completion on both loops; the third
identical call ends the turn with the tool named, on both; a real client abort
mid-loop stops it within a round; and the panel counted 8, 9, 10, 11 in the hint
and restored it afterwards, live. A run against OpenRouter itself was not made —
that spends the user's budget and needs execution enabled on their machine.

---

## D127
### Compaction has a deadline, and says how long it has been going

**Chosen:** `/chat/compact` gets a 120-second wall-clock deadline and returns a
504 naming the model; the panel's button counts the seconds while it waits.

Reported as "Compact bug in local model", and the first thing worth recording is
that it is not a bug in the sense of something being broken. Measured on this
machine against one 24-message transcript, with each model in turn:

| model | time | result |
| --- | --- | --- |
| LFM2.5-230M | 1.8s | a summary |
| MiniCPM5-1B | 55.7s | a summary |
| Qwen3.5-0.8B | **179s** | nothing — the whole budget spent thinking |

Nothing hung. Two of the three were simply *slow*, and the panel disabled the
button and wrote `Compacting…` for the duration — a frozen label and a dead
control, which is what a hang looks like. The feature was indistinguishable from
broken for three minutes, so calling it broken was a fair reading.

**A bound and a counter, and the counter is the more important of the two.**
`Compacting… 47s` is a machine working; `Compacting…` is a machine stopped. They
were the same pixels. The deadline then handles the case that is not slow but
hopeless — Qwen3.5 is a reasoning model, spent 13,961 characters of reasoning
inside a 4,096-token budget, and was never going to write a summary.

**Two minutes, not one.** A one-minute deadline cuts MiniCPM off at 52s with
almost no margin, and *failing* to compact is worse than compacting slowly: the
conversation is still too long afterwards, and that model has no faster path to
try. The deadline is here to bound the hopeless case, not to police the slow
one.

**A partial summary is discarded.** Compaction replaces the transcript, and half
a summary cut mid-sentence looks complete while missing whatever came after the
cut — worse than no summary, because nothing says anything is gone.

The abort is checked twice, in the catch *and* on the way out, because a local
adapter turns an abort into a normal `done` rather than a throw
([D64](#d64)) — a deadline tested only in the catch would never fire for the
provider it was written for.

Verified live: Qwen3.5 now returns `compact_timeout` at 120.0s with "did not
finish a summary within 120s", where it used to return an opaque 502 at 179s;
MiniCPM5 still succeeds at 52.4s, unaffected; and the panel counted 2s, 4s, 6s,
8s, 10s before restoring the button and showing the reason as a dismissible
notice.

---

## D128
### Every message can be quoted, copied, or branched from

**Chosen:** each user and assistant turn grows a row of three controls — Reply,
Copy, Branch — hidden until the turn is under the pointer.

**Not on notes and errors.** Those are the panel talking, not the conversation.
There is nothing to quote in "Compacted 6 messages", nothing to branch from, and
a Copy there would be a control that exists because it was easy rather than
because anyone wants it.

**Reply quotes the whole message.** As *context* the quote is pure redundancy —
the model already has that message in the transcript — so what it is actually
for is saying which part you mean, and a silent ellipsis through the middle of
that defeats the point. A quote longer than you wanted is a cost you can see and
delete; one cut before you saw it is text you have to go back up the transcript
to find. A blank line separates it from the caret, the same rule attaching a tab
follows: what you are about to write is not part of the thing you are quoting.

**Branch cuts at a message and leaves the original alone.** The new conversation
carries the transcript up to *and including* the message you pressed it on, and
the short-term memory with it — a session that has been compacted would
otherwise start out having forgotten the first half of its own history
([D114](#d114)). It is named after its source, so the picker does not fill with
conversations that all open with the same first line; when the source has no
name of its own the agent titles the branch from the transcript, which beats
"— branch" attached to nothing.

**Branch appears only once the message has a place in `messages`.** A reply
still being written is not yet part of the conversation and there is nothing to
cut at, so the control is drawn but not shown until `done` marks the turn with
its index. The index comes from the message rather than from DOM order, because
they are not the same: a turn with tool calls in it writes several bubbles and
pushes one message.

**`visibility`, not `display`.** The row keeps its height when hidden, so the
transcript does not jump by 16px under the pointer as you move down it — which
is how you end up clicking Branch on the message below the one you meant.

Verified live: six turns each carrying the three controls and indices 0–5; Reply
put `> Reply with exactly: beta` and a blank line in the composer with the caret
at 28, past the quote; Branch on the second reply produced a four-turn
conversation named `Reply with exactly: alpha — branch`, opened on the
Conversation pane, with the six-turn original unchanged when switched back to.
Copy's `writeText` resolves and the button flashes `Copied` (a rejected write
flashes `Blocked`), but the clipboard *contents* went unconfirmed — this shell
cannot read the Windows clipboard, `Get-Clipboard` returning empty even after a
`Set-Clipboard` that reported success.

---

## D129
### A rate limit is waited out, not failed

**Chosen:** a 429 on this dialect is retried after the wait the *server* states,
up to three attempts, with the turn showing a countdown while it waits. Covers
both hosted providers, since OpenRouter and Agnes are the same adapter.

A 429 is the one error where neither giving up nor retrying immediately is
right: the server has said the request was fine and the *timing* was not.
Failing the turn throws away work over a condition that clears on its own —
`new accounts are limited to 10 requests per minute for this model` clears in
under a minute.

**The wait is read, never assumed.** The window differs by vendor, by model and
by account, and there is no agreement on how to say it:

| header | meaning | seen from |
| --- | --- | --- |
| `Retry-After` | seconds, or an HTTP date | the standard, and the only unambiguous one |
| `X-RateLimit-Reset` | absolute Unix **milliseconds** | OpenRouter |
| `X-RateLimit-Reset` | absolute Unix **seconds** | others |
| `X-RateLimit-Reset-Requests` | a duration, `6m0s` | OpenAI |

`Retry-After` is read first because its units are defined rather than inferred.
For the rest the units come from magnitude, and the thresholds are dates rather
than round numbers: 1e12 ms and 1e9 s are both 2001, so every absolute stamp
from now on is above them and no plausible *delta* — a rate-limit window is
minutes, not decades — comes near. Getting this wrong is not a rounding error:
reading milliseconds as seconds turns a 30-second wait into a year.

A duration is parsed strictly, all of it or none: `Number('6m0s')` is `NaN`, so
without a parser that string silently becomes a blind guess, and a half-read
`6m0s later` would be worse than no read at all.

**Retried only on 429, and only before a token has been yielded.** A stream that
breaks halfway cannot be retried without saying the first half twice, so the
retry lives at the one point where nothing has been emitted. Other retryable
statuses are deliberately left alone: a 500 may or may not have had an effect,
and turning "the server errored" into "the server errored three times" is a
different decision from honouring a limit the server itself described.

**How patient, and the bound on it.** The stated wait is honoured however long
it is, up to ten minutes — ninety seconds is not worth failing a turn over and
the vendor knows its own window. Past ten minutes it is not a wait but an
outage: a daily quota reports hours, so the turn stops at once and says
`openrouter is rate limited for about 5 hours`, which is the one fact that
decides what you do next. When the server says nothing at all the blind waits
are 15s then 30s, sized for the per-minute window that is the common case;
5 seconds would only spend an attempt discovering the limit is still there.

**The countdown sits on the waiting turn**, in its own element under the bubble
— not in the bubble, because a 429 on a later tool round arrives with text
already written and would overwrite the reply so far. Counted down rather than
stated once: "retrying in 30s" written at the start stops being true
immediately, and a reply sitting still under a stale label is the same hang the
compact button used to be ([D127](#d127)). Amber rather than red: nothing has
failed.

Stop works throughout — the wait is a cancellable sleep, and an interrupted one
is reported as an abort rather than as a crash, or the route would blame the
model for something the user chose.

The Anthropic adapter is **not** wired to this. It has its own request path and
no configured provider here, so it would be an untested change to code nothing
in this repo currently exercises.

Verified live end to end against a vendor built to refuse: a real 429 carrying
`retry-after: 12` produced `rate_limited waitMs 12000 stated true`, the turn
completed 12 seconds later with the reply, and the panel counted 11s, 9s, 7s,
4s, 2s, "retrying now", then cleared the line as the text arrived.

---

## D130
### Clear-everything goes; each attachment already drops on its own

**Chosen:** the attachment bar's `Clear` is removed. Every badge carries its own
control ([D125](#d125)), so the bulk one is a second way to do the same job,
sitting one misclick away from costing you the whole set — including a picked
element, which means going back to the page and clicking it again.

**It was already dead, and that is the more useful half of this entry.**
Rewriting `updateAttachmentUI` for the two-section bar replaced a region of the
file that happened to contain the `clearAttachments` listener a few lines below
it. The button stayed in the markup, kept its `.linky` styling, and looked
exactly as it always had while doing nothing. Nothing failed, nothing logged,
and no test noticed — for one commit the panel offered a control that was
purely decorative.

So the fix is not only the deletion. **A button that does nothing is worse than
a missing one**: it says the panel can do something and reports no failure when
it cannot. A test now asserts every `id` on a `<button>` in the panel's markup
is named somewhere in `panel.js`. It is a weak check — it cannot tell a listener
from a mention — and a cheap one: every way of losing a handler outright
(deleting it, renaming the id, moving the markup) takes the name with it.
Confirmed by putting the button back and watching the test name it, then
removing it again. Fifty-one buttons pass.

---

## D131
### A file is attached by path, and the path is all that is sent

**Chosen:** an `Attach` control in the composer row opens a menu of things on
*this machine*; the first is a file, given by its full path. The path is checked
before it is attached, and it is the only thing that reaches the model.

**Where it lives.** Browser sources — a tab, several tabs, an element — stay in
the bar above the composer ([D120](#d120)). This is the other half, and it is
one control rather than three because that row also carries the hint and Send,
and three more labels there would leave no room for the sentence that says how
to send. The menu is placed from the button's own rect: the composer grows as
you type, so anything measured from the panel edge drifts away from it.

**The path, not the contents.** Same rule as a tab ([D112](#d112)), for the same
reason: inlining a file spends the window on something the model may not need a
word of, and a 200KB log is most of a small model's context before the question
arrives. So the reference says where the file is and that `Get-Content` will
read it, and the read happens through the shell tool where the approval card and
the `shellMode` ceiling already are. **The size is on the line** because it
changes what the model should do — "read this for me" means something different
at 4KB and at 400MB, and a model that cannot see the number tries the same thing
either way.

**`POST /files/stat` returns metadata and never contents**, and that is the
whole of its security story. A route that handed back bytes would be a way
around the approval gate, reachable by anything holding the token, and it is not
needed for what the panel does. It exists because a mistyped path attaches
perfectly happily and fails a turn later — having spent a request and an
approval card to report a typo. Not found and not permitted come back as
different errors, because they have different fixes.

**Absolute paths only.** A relative one has no meaning here: the agent's working
directory is its own, not the panel's and not the conversation's, so resolving
one would give a confident answer about the wrong file.

Verified live against an isolated agent: the menu opens above the button and
inside the panel (33–223 of 345); a path that does not exist reports `Nothing at
C:\Development\aida-chrome\NOPE.md` and attaches nothing, leaving the prompt
open; a relative path is refused with the reason; a real one closes the prompt,
adds a `Files` section with `PLAN.md · 161 KB` and its own remove control, and
puts the three-line reference in the composer; dropping it hides the section and
the bar.

Image and Screenshot were **left out of the menu** rather than shipped disabled.
They are the next two commits, and the panel's own guard — every button id must
be named in `panel.js` ([D130](#d130)) — refused them, correctly: a control that
does nothing is worse than one that is not there yet.

---

## D132
### A message can carry a picture, in a shape that is nobody's dialect

**Chosen:** message content may be a string, as before, or an array of house
parts — `{ type: 'text', text }` and `{ type: 'image', mediaType, data }`, with
`data` base64 and no `data:` prefix. Each adapter translates it on the way out.

**The cheap way is the one that hurts later.** Adopting whichever vendor shape
arrived first and passing it through costs nothing today. The bill comes when
the second adapter is written: OpenAI wants
`{ type: 'image_url', image_url: { url } }`, Anthropic wants
`{ type: 'image', source: { type: 'base64', media_type, data } }`, and a local
model wants neither — so every other adapter becomes a translator *of the first
vendor* rather than of AIDA, inheriting that vendor's future changes as its own
problem. A house shape that nobody owns is the same decision tools already took
([D72](#d72)).

**A string stays a string.** Wrapping every turn in a one-element array to
support the minority that carry a picture would change every request AIDA makes,
for the benefit of a few; the plain form is the one every server agrees on.

**Images go before the text**, so the question arrives about something already
seen.

**Capability is per model and measured**, not inherited from a model card:
`images: true` comes from OpenRouter's own `input_modalities`, queried rather
than assumed. Local weights never qualify. The menu entry greys out and the
attachment bar names the model that cannot see — *where the attachment is*,
rather than at send time, which is the moment it can still be acted on.

**But the adapters flatten rather than let a vendor refuse the whole request**,
because the model can be switched after the attachment and the panel's warning
is advice, not a lock. Flattening leaves `[an image was attached here]`:
dropping it silently would leave "what does this say?" referring to nothing,
which reads as the user being incoherent rather than as something having been
removed.

**Refused before the vendor sees it.** `contentProblem` is shared by `/chat` and
`/sessions`, because a transcript one accepts and the other rejects is a
conversation you can hold but never save. It checks the parts, the media type,
that the data really is base64, at most four images, and 5MB each — on the
*decoded* size, since base64 is 4/3 of the real number and a limit nobody can
compute in their head is a limit nobody respects. A malformed payload passed
onward returns an opaque 400 about the whole request, minutes and one billed
call later.

**Resized to 1568px on the long edge in the panel**, which is the only party
with a canvas — about 460 tokens against 1,100 for a 4K capture. PNG and WebP
keep their encoding; JPEG would put ringing around every glyph of a screenshot.

**An image is spent by sending it.** It rides in the message rather than as a
reference in its text, so it is not re-sent on every later turn at full price.

Found live: `applyChatModel` did not redraw the attachment bar, so a capability
that belongs to the model kept its previous answer after a switch.

Verified against a recording endpoint: a 2400x1400 PNG attached as
`bands.png · 1568x915`, switching to LFM2.5 raised the warning, and switching
back and sending put it in the transcript and delivered `image_url` with a PNG
data URI followed by the text.

---

## D133
### A screenshot is measured in the page and taken from outside it

**Chosen:** two entries in the Attach menu — `Screenshot`, which drags a box,
and `Full page`, which takes the whole scrolling thing. Both go through the
agent over CDP, and both arrive as ordinary image attachments
([D132](#d132)).

**Through the agent, not the extension.** `chrome.tabs.captureVisibleTab` needs
host permission for the page's URL — AIDA lists eight chat sites, so it would
work on those and quietly fail everywhere else, exactly the trap Page hit
([D112](#d112)) — and it cannot see past the viewport, which rules out the
whole-page case outright.

**The page measures; CDP captures.** The drag overlay is a sibling of the
element picker: an overlay, a promise, one global so a second call replaces the
first. It returns a *rectangle* and never an image, so nothing the page draws
can forge the picture, and a page that covers the overlay is still photographed
as it is. A click rather than a drag is `cancelled: 'too_small'` — capturing an
8px box is a picture of nothing that still costs a turn to look at. A cancel is
a 200, for the reason `/browser/pick` gives.

The clip is passed with `scale: 1` because `captureScreenshot` clips in **CSS
pixels**, which is the unit the overlay measured in. The device ratio is
reported rather than applied — a 480×280 drag on this 1.5× display comes back
as a 720×420 bitmap, which is the sharper image and the right one; scaling here
would have counted the ratio twice.

**Three bugs found doing it, two of them latent and older than this feature.**

1. **`${SHOT_TIMEOUT_MS}` shipped as literal text.** A stray quoting layer made
   the template emit the placeholder instead of the number, and it surfaced as
   `SyntaxError: missing ) after argument list` — from inside somebody else's
   page, three layers from the mistake. The existing tests read the *source* of
   the template, so they could not see it. Both injected scripts are now
   exported and **parsed** by a test, which is exact and costs nothing;
   confirmed by reintroducing the typo and watching it fail.
2. **The transport gave up before the human did.** `CdpSession.send` had a flat
   20-second timeout, and the element picker documents *forty-five* seconds of
   patience. Anyone who hesitated got `Runtime.evaluate timed out` instead of
   the wait the comment promised — latent since the picker shipped, invisible
   because a test never hesitates. `send` now takes a per-call timeout, and both
   calls that wait on a person set one past their own deadline.
3. **A backgrounded tab captures slowly or not at all.** Chrome throttles the
   renderer, and `captureBeyondViewport` on a 2,800px page intermittently
   exceeded the CDP timeout — which reads as "screenshots sometimes fail". The
   target is brought to the front first, which for `rect` is the whole premise
   anyway: you cannot drag a box over a page you cannot see.

Verified live against a 2,800px four-band page: `Full page` attached
`full page · 717×1568 ↓` — the whole scroll height, downscaled on its long edge
— and a drag from (120,120) to (600,400) attached `screenshot · 720×420`
containing exactly that region. While the overlay was up the menu entry read
`Drag a box…`, because for `rect` the panel is waiting on *you*, in another
window, with nothing else on screen to say so. Sending delivered both as
`image_url` parts followed by the text.

---

## D134
### Screens, not just pages

**Chosen:** the Attach menu gains a second group — `Screen region`, `Active
window`, `Whole desktop`, and one entry per display when there is more than one
— captured by Windows through PowerShell and GDI, and attached as ordinary
images ([D132](#d132)).

CDP can only photograph a page ([D133](#d133)). An editor, a terminal, a PDF
viewer, a design tool and the desktop itself are the things people most often
want to show a model, and none of them is a page.

**This is a panel action and never a tool.** It is not in `toolsFor` and no
model can call it: a desktop capture takes in whatever happens to be visible,
including windows with nothing to do with the conversation. It also grants a
model nothing — anything with `run_powershell` could already photograph the
screen, behind the approval card, which is the right gate for a capture a model
asked for rather than a person.

**The bytes travel as a file.** A full-screen PNG is a megabyte or two and the
shell runner caps output on purpose, so the script writes the image and prints
only its size and where it went; Node reads it and deletes it, in a `finally`,
because a picture of somebody's screen must not be left in the temp directory
just because a read threw.

**A locked screen says so.** A locked workstation and a disconnected remote
session both fail deep inside GDI with `CopyFromScreen ... "The handle is
invalid."` — which says nothing about the cause and reads like a bug in AIDA. It
is neither: there is no desktop to look at, and the fix is to unlock rather than
to retry. `OpenInputDesktop` is the honest test, costs nothing, and fails for
exactly the same reason the capture would. Found the way these things are
found: the machine locked itself halfway through building this, and two captures
that had worked twenty minutes earlier started failing with a GDI handle error.

**The overlay leaves before the shutter.** Otherwise its own 30% tint is in the
picture — wrong, and the kind of wrong nobody notices until they wonder why a
screenshot looks washed out. The form is disposed, the screen is given 250ms to
repaint, and only then is the region copied.

**A window is measured by its visible frame.** Windows 10 and 11 draw an
invisible resize border outside it, so `GetWindowRect` is several pixels large on
every side and puts a rim of whatever is behind the window into every capture.
`DWMWA_EXTENDED_FRAME_BOUNDS` is the real edge, with `GetWindowRect` as the
fallback for a window that is not composited.

**Everything the script prints is ASCII.** PowerShell hands stdout back in the
console's encoding, and the first em dash in an error message came through as a
replacement character. Comments may say what they like; a test pins the rest.

**One display means no choice.** With a single monitor, "Display 1" and "Whole
desktop" are the same picture, and an entry that is a synonym for the one above
it is a choice you have to read before discovering there was nothing to choose.
The list is asked for once, when the menu first opens — it costs a PowerShell
start-up, and displays do not come and go while a menu is open. PowerShell
collapses a one-element array into the element, which is the classic way this
breaks on exactly the machines most people have, so the reply is normalised.

**What `Active window` actually captures, stated plainly.** There is no delay
before a capture — that was the chosen behaviour — so the foreground window at
the moment you click is *the one you clicked in*: the browser. Alt-tab first, or
drag a region. The mode is honest about what it does; it is the ordering that
makes it surprising.

Verified live, script side: `desktop` and `monitor 0` captured 960x1405 of the
real screen; a real mouse drag from (200,300) to (700,640) produced exactly a
500x340 region with **no tint from the overlay**; `window` captured the
foreground frame; a monitor index that does not exist, an unknown mode, a
missing PowerShell and a locked screen each came back as their own error. **Not
yet verified: the panel-driven path for these four modes** — the machine locked
before that pass and a locked screen cannot be photographed. The browser modes
and the image pipeline they reuse were verified through the panel in
[D132](#d132) and [D133](#d133).

---

## D135
### The screenshot script is the thing the malware signature describes

**Chosen:** no P/Invoke in `capture.ps1`, naming moved into Node, and an
antivirus block reported as a block.

Windows Defender refused to *parse* the file:
`HackTool:PowerShell/EmpireGetScreenshot.B`. `Add-Type` with
`DllImport("user32.dll")` beside `CopyFromScreen` is the shape of PowerShell
Empire's screenshot module, and it is also the obvious way to write a
screenshot tool. The panel showed a PowerShell `ParserError` - telling the user
their syntax was wrong, about a file they did not write.

**Bisected rather than guessed**, because the first four guesses were wrong.
Removing the DPI call alone left it blocked. So did removing the drag overlay,
the window mode, and the lock check. Adding the overlay to a *clean* script did
not trip it, so the overlay was innocent. Removing every `DllImport` cleared it.
Each thing P/Invoke was doing is now done another way:

| was | is now |
| --- | --- |
| `SetProcessDPIAware` | `Application::SetHighDpiMode`, managed, same effect |
| `OpenInputDesktop` for the lock check | the `LogonUI` process, with the GDI error as a backstop |
| `GetForegroundWindow` + `DwmGetWindowAttribute` | UI Automation's focused element, walked up to its window |

**And then it was still blocked.** With no P/Invoke left, the file only cleared
once a handful of per-mode label strings came out — and *no single one of those
lines mattered on its own*. That is a similarity score, not a rule, and it
changes what the right fix is. A file tuned to sit just under a classifier
boundary is a file that breaks on the next definition update, or on somebody
else's machine with different definitions.

So two things follow, and the second matters more than the first:

1. **The script stays small on purpose.** Naming an attachment is Node's job —
   it already knows which mode it asked for. The window title is the one string
   only the script can see, so it is the one it still carries. Every line not in
   that file is a line that cannot push the score back over.
2. **A block is reported as a block.** `capture.js` recognises the refusal on
   stdout *and* stderr — hosts differ on where a parser error lands — and the
   panel says an antivirus stopped it and what the script does, instead of
   showing a syntax error nobody can act on.

**Nothing suggests an antivirus exclusion**, and a test asserts that nothing
ever does. An exclusion is a permanent hole in somebody's defences; if it is to
be opened, it should be their idea rather than a screenshot button's. The
honest position is that this feature is one Defender may refuse, that the
refusal is not unreasonable, and that AIDA's job is to say so clearly.

Verified: every mode runs unblocked from the flagged path; the same content at a
different path was blocked before the rewrite and the known-good content at the
flagged path was allowed, so it is the file's text and not its location; and
`monitors` still answers on a locked machine, because it reads no pixels.

---

## D136
### A large paste stays text in ChatGPT

**Chosen:** one content script on `chatgpt.com` that cancels a plain-text paste
into the composer and re-inserts the same text with `execCommand('insertText')`.

Above roughly ten thousand characters ChatGPT swallows a pasted block into a
file card: the words leave the message and become an attachment. For a person
that is often tidier. For a Flow conversation it is not — the transcript no
longer holds what was sent, and the run reads the transcript.

**The first four theories were wrong, and measuring is what settled it.** The
report was "pasted large text is changed", which could have been truncation,
lost line breaks, or AIDA's own large-result attachment ([D133](#d133)). It was
none of those. Measured in a signed-in session:

| how the text arrives | 12,000 chars | 100,000 chars |
| --- | --- | --- |
| `execCommand('insertText')` — what AIDA types with | stays text | stays text |
| a real paste event | **file card**, composer empty | file card |

So AIDA's own typing was never the problem, and the fix is not in `pageSubmit`
at all. It is the user's own Ctrl+V, by hand, in a conversation Flow is driving.

**The listener is on `window`, and that is the load-bearing detail.** On
`document` with capture, cancelling the event *still* produced the file card:
ChatGPT's handler is on `document` too and was registered first, so it had
already run. `window` is the first stop in the capture phase and nothing of
ChatGPT's is there, so stopping propagation from it means the site's handler is
never reached.

```
document capture, blocked   -> 12,000 chars, composer empty, 1 file card
window   capture, blocked   -> 12,000 chars, composer empty, 0 file cards
window   capture, replaced  -> 40,000 chars, all in the composer, 0 cards
```

**Files pass through untouched**, and the order of the two guards matters:
copying a file from Explorer puts *both* a file and its name on the clipboard —
measured, `types` is `["text/plain", "Files"]` with `files.length` of 1 — so
checking the text first would paste the file's name instead of attaching it. An
image alone carries no `text/plain`, so it is caught twice over.

**Only chatgpt.com, and only its composer.** No other site here converts a
paste, so there is nothing to correct on them; and within ChatGPT the selector
is deliberately narrow, so a paste into the search box or a rename field stays
an ordinary paste. The host permission was already held, so this adds no access
the extension did not have.

Verified live in a signed-in session with the extension loaded: 200 characters,
12,000, 300 lines of 19,688, and 60,000 all landed in the composer complete,
with no file card in any case — where 12,000 produced an empty composer and one
card before the fix.

---

## D137
### A refused message is offered again as a paste

**Chosen:** after a send that appears to land, ChatGPT's transcript is checked
for its refusal sentence; if it is there, the same text is put in again as a
**paste**, which the site turns into a file card, and that is sent instead.

**"It landed" and "it was accepted" are not the same thing**, and everything
here assumed they were. ChatGPT refuses an over-long message server-side,
**clears the composer**, and writes the refusal into the transcript as a turn
carrying `data-message-author-role="user"` — as though you had said it. So both
signals `pageSubmit` waits on fire: the composer no longer holds the prompt, and
the transcript changed. A refused turn was reported as sent, and the run waited
for a reply that was never coming.

**The limit cannot be predicted, only reacted to.** Measured: the send control
stays enabled at 80,000 characters, nothing on the page hints at a limit, 300,000
characters went through in a fresh conversation, and 360,000 was refused in a
long one — then 407,000 went through in that same conversation minutes later. It
is server-side and it depends on the conversation, so any threshold AIDA
carried would be wrong in both directions.

**The fallback is ChatGPT's own behaviour, turned around.** A large paste
becomes a file card ([D136](#d136)) and a file is not measured against the
message limit — which is exactly what that conversion is *for*. So the refusal
handler pastes rather than types. `execCommand` cannot substitute: the
conversion is bound to the paste event, not to how much text the editor ends up
holding, which is the same measurement that made [D136](#d136) possible.

**Which puts the two features in direct opposition**, so they are told apart
explicitly. [D136](#d136)'s content script cancels a plain-text paste to stop it
becoming a file; this one needs it to become one. A `data-aida-paste` attribute
on `documentElement` marks the deliberate paste, and the content script stands
aside for it — a DOM attribute rather than a property on the event, because the
two may not share a JavaScript world and an attribute is the one channel that
always crosses.

Only ChatGPT declares a `refusal`, because only ChatGPT has been measured for
it. A site that says nothing keeps the old behaviour exactly.

Verified live: the refusal reproduced in a real conversation — composer cleared
to 0 characters, the sentence present in a fresh user turn, `data-testid`
`conversation-turn-175`; and the fallback produces what it should — 420,000
characters pasted became one file card reading `AIDA result payload… Pasted
text`, composer empty, send control ready, with the content script correctly
standing aside.

---

## D138
### The editor is asked what it holds with the whitespace taken out

**Chosen:** every check of what the composer contains compares text with all
whitespace removed from both sides.

The reported failure was "ChatGPT says the message is too long". The sample that
failed was **2,333 characters**. Nothing about it is long, and the conversation
it failed in had two turns in it — so neither the message nor the context was
near any limit, and [D137](#d137)'s refusal handling was answering a question
nobody had asked.

**What a rich-text editor reports is not the string that was put into it.**
Lexical wraps every line in its own paragraph, and `innerText` puts a blank line
between block elements. Measured on that exact sample:

```
typed in    1\r\n2\r\n3\r\n4\r\n5\r\nAIDA_RESULT ...
read back   1\n\n2\n\n3\n\n4\n\n5\n\nAIDA_RESULT ...
```

Two differences at once — the line endings and the doubling — so
`composerText.includes(prompt.slice(0, 20))` was **false while the text was
sitting right there**. That broke for every multi-line prompt, which is nearly
every result AIDA sends.

**And the failure was silent in the worst way.** The wait for the editor spent
its entire five-second budget, which left nothing for the wait after it, so the
send control was declared missing; the last-resort untrusted `Enter` did nothing
because Lexical ignores synthetic key events; and `pageSubmit` returned
`ok: true` with a `warning` field nobody reads. Nothing was sent, and the run
waited for a reply that could not come.

It also disabled the refusal check silently: an editor that never "holds" the
prompt reads as one that has already cleared it, so `landed` was true on the
first tick of every turn.

**Four comparisons, not one.** The two that decide whether `execCommand` worked
were wrong too — and the second of those is what triggers the ProseMirror
fallback, so every multi-line prompt on ChatGPT was also being rebuilt with
`replaceChildren` behind Lexical's back. A test asserts all four go through the
same helper, because one left behind is one multi-line prompt still broken.

The signature is the first twenty **non-whitespace** characters, so a prompt
that opens with short lines still has something specific to match on.

**[D137](#d137) is narrowed rather than removed.** The refusal is real and was
reproduced; it is simply not what this was. When it does fire and the text is
too small for ChatGPT to convert a paste into a file — which is any result under
roughly ten thousand characters — the paste cannot help, so the turn is handed
back as `send_rejected` and Flow attaches a proper named file, which it already
knows how to do. A paste that does not convert is cleared rather than left in
the composer in front of whatever is tried next.

Verified live with the sample that failed, in a real conversation: before, `send
control never appeared` and nothing reached the transcript; after, the message
landed and ChatGPT replied with the next `aida_call`.

## D139
### Only a function's source is injected, and a disabled control is an answer

**Chosen:** the helpers `pageSubmit` needs live *inside* it; a send control that
renders and stays disabled is treated as the site refusing the text, not as a
control that has not appeared yet; and a pasted card is confirmed sent by its
**remove button** going away.

Four defects, found by retesting one 286,914-character sample end to end.

**1. A function converted to a string leaves its module behind.** Both
transports inject these the same way - `(${fn.toString()})(...)` over CDP,
`executeScript({ func })` in the extension - so a module-scope helper parses,
ships, and throws `ReferenceError` on the first real turn. [D137](#d137) added
`refusalTurn` and `pasteAsFile` beside `pageSubmit`; [D138](#d138) added
`signatureOf` and `holds`. Every ChatGPT, Claude and Gemini submit was broken on
both transports, on all three of those commits.

Nothing caught it. The file says the rule in prose in its first ten lines, the
unit tests read the source as text, and the live check that was meant to prove
[D138](#d138) had inlined the helpers by hand - so it exercised code that does
not ship. A test now compiles each `page*` function from its own source and
fails on any name it reaches for that is not injected with it.

**2. A control that stays disabled is not a control that is missing.** ChatGPT
refuses an over-long message *in the browser*, before any request: the send
button renders `aria-disabled="true"` and stays there for as long as the text is
in the composer. Measured with the sample - the text was all there, the button
was there, `aria-disabled` never moved off `true`.

The loop could not tell that from a button that had not mounted yet, so it fell
through to the untrusted-`Enter` fallback, which Lexical ignores, and returned
`ok: true` with a warning nobody reads. This is the *client-side* refusal, and
it is the one a large result actually hits; [D137](#d137)'s is a different
thing, about a conversation being full rather than a message being big. Both now
end in the same place: offer it as a paste, and hand it back for a real
attachment if that does not take either.

**3. `.click()` still does not send, and a card is staged before it is
uploaded.** [D133](#d133) established that ChatGPT's send handler is bound to
pointer events; `pasteAsFile` used `send.click()` anyway. And the tile renders
as soon as the paste is accepted, while the bytes are still going up, with send
disabled until they land - so even the right press went out against a disabled
button. The card sat staged in the composer with nothing sent: the same silent
hang this path exists to avoid, one step further along. The press is now the
shared pointer sequence, and it waits for send to be enabled first.

**4. Counting turns does not work on a virtualized transcript, and a sent card
is still a card.** Two wrong answers to "did it go", in order. `attach.tile`
matches a sent attachment in the transcript as well as a staged one, so waiting
for that count to reach zero waits for something that never happens. Counting
turns attributed to the user fails differently: sending unmounted the oldest
turn in the same frame, so the count went 3 -> 3 while the message was landing -
the mistake this file already warns about for `pageSubmit`'s own baseline. Only
a **staged** card can be removed, so the remove button is the signal. Measured:
two sent cards and one staged gave three tiles and exactly one remove button.

Both false failures reported `paste_not_sent` for a message that had gone
through and been answered - which is the expensive direction, because the caller
re-sends.

**The tests are behavioural, not textual.** The rest of the site tests assert on
the source string, which is the right tool for "does this adapter declare a send
selector" and the wrong one for "does this branch do anything" - a textual
assertion is satisfied by the code written to satisfy it. `pageSubmit` is now
compiled from its own source and called against a small fake page that models
what the real one does: a send button that ignores a press while disabled, an
upload that finishes after its card appears, a sent card that stays in the
transcript, and a turn count that does not move. Every one of those was verified
to fail without its fix.

**5. And the wait for a message to land has to scale with the message.** The
site holds the text in the composer until the server accepts it, so that wait is
an upload, and one number is right for exactly one size. Measured: a
204,800-character result kept every character for **25.9 seconds** after the
press, with the node still mounted and the same one - then cleared, and the
reply arrived. The fifteen-second window reported that as `send_rejected`,
twice, for a message that had gone through and been answered. Worse than a false
failure on its own: the branch that reports it wipes the composer on the way
out, which means reaching in and clearing a message the site is still uploading.
The window is now `15s + 1ms per 4 bytes`, capped at two minutes - about four
times slower than what was measured, which is the direction to be wrong in.

### The standard: 256 KB in the composer, more than that as a file

A site declares the weight it will take as a message, and anything heavier goes
straight to a paste without the composer being touched. ChatGPT's is
`pasteOverBytes: 256 * 1024`.

**Bytes, not characters.** It is what the site receives, and a result is not
always ASCII - a stack trace with box-drawing, a path with CJK in it, a log with
emoji. Counting characters lets a message a third over the line read as
comfortably under it.

Everything above can recover from a refusal, and does; the point of the ceiling
is that recovering costs a full round trip. Type a quarter of a megabyte, wait
five seconds for a send control that is never going to enable, then paste. A
size known to be refused is known before any of that.

**It is a shortcut, not a verdict.** The exact limit is not observable from here
and is contextual anyway - what is full is sometimes the conversation, which is
how a 2,333-character result came to be refused. So the line is drawn under the
smallest refusal seen rather than at a discovered boundary, and being under it
is not a promise: every check below it stays exactly as it was. All three ways
of deciding a message must go as a file - over the ceiling, a send control that
stays disabled, a refusal turn - now give one answer through one function.

Measured on chatgpt.com, which is where the number comes from:

| size | what happened |
| --- | --- |
| 153,600 chars | accepted as an ordinary message |
| 204,800 chars | accepted as an ordinary message; composer held it 25.9s |
| 286,914 chars | refused in the browser, send control never enabled |

Verified live at both sizes, in the conversation it failed in: 200 KB went as a
plain message, the 286,914-character sample went as a file card and ChatGPT
replied to its contents, and an ordinary short message still goes as a message.

## D142
### A helper explaining itself on stderr is not a failure, and PowerShell disagreed

`start-aida-19223.ps1` died at step 3 for a first-time user. The message named
the extension, so that is where the looking happened; the extension was fine.

**What it actually was.** `cdp/start-aida.ps1` sets
`$ErrorActionPreference = 'Stop'` at the top, and called its three node helpers
as `& node <script> 2>&1 | Out-String`. In Windows PowerShell 5.1 a native
command's stderr, redirected that way, arrives as an `ErrorRecord` — and `Stop`
promotes it to a **terminating** error. So the script died *on the line*,
whatever the process exited with. Measured directly:

```
THREW: RemoteException: Extensions.loadUnpacked failed (x) - asking the
extension to reload itself
```

That string is a **success** path. `load-extension.mjs` prints it when
`Extensions.loadUnpacked` fails and it recovers through `chrome.runtime.reload()`,
then exits 0. The launcher reported a fatal error for a reload that had worked.

**The damage is wider than the one message.** Everything written to handle the
failure properly sits *below* the call — `$loadFailed = $LASTEXITCODE -ne 0`,
and the `Write-Error "the extension did not reload - Chrome is running whatever
was loaded before, not the code on disk"` that names the real consequence. None
of it can run, because the throw happens first. The considered error path was
unreachable from the moment `2>&1` was written above it, and the `exit 1` that
follows it never fired either: `Stop` had already terminated the script. It also
aborts before `open-options.mjs`, so the Setup page — the one place a user can
fix anything by hand — never opens. [D34](#d34)'s ordering fix was defeated from
further up.

**Chosen:** one `Invoke-Node` helper that drops the preference for the length of
the call, restores it in a `finally`, and returns the exit code to be *judged*
rather than inferred from whether anything reached stderr.

`ErrorRecord`s are unwrapped to their message on the way through. Left alone
they print with the whole 5.1 apparatus around them — `node.exe :`, a caret
pointing into this file, `CategoryInfo`, `FullyQualifiedErrorId` — so one
explanatory line from a helper reads as a stack trace from the launcher. The
regexes below it read that same string, and they should be reading what the
helper said.

**Rejected:** dropping `2>&1`. The helpers say the *useful* half on stderr —
which extension id, which URL, what to check — and losing it would trade a false
failure for a silent one.

**Rejected:** removing `$ErrorActionPreference = 'Stop'`. It is doing real work
everywhere else in the script; the fault was never the preference but applying
it to a stream that carries prose.

**The general shape, worth keeping:** exit codes are the contract, stderr is
commentary, and any `2>&1` under `Stop` conflates them. All three call sites
were converted, not just the one that was observed failing — the other two had
the identical bug and had simply not been unlucky yet.

Verified in Windows PowerShell 5.1.19041.6456: the helper survives stderr at
exit 0, still reports exit 1 as a failure, the launcher's
`chrome-extension://([a-p]{32})` and `extension (loaded|reloaded):` regexes
still match the cleaned text, and both launchers run to `exit 0`.

## D143
### The extension is chosen by name, because a seeded profile carries five

Found by the retest of [D142](#d142), and the reason the launcher had something
to fail on in the first place. With the throw gone, step 3 printed what it had
been dying of:

```
could not set the instance name: the options page never bound chrome.storage —
5 attempt(s) over 30s, last URL
chrome-extension://fmkadmapgofadopljbjfkapdkoienihi/options/index.html
```

That id is **React Developer Tools**. `set-instance.mjs` took the first
`chrome-extension://` service worker `Target.getTargets` handed back and used
its id, so it opened another extension's `options/index.html`, waited for AIDA's
`chrome.storage` to appear on a page that has none, and gave up after 30 seconds
blaming a "Keep/Remove" review prompt that was not there.

**This is the whole of the 19222-versus-19223 asymmetry**, and it is on disk:

| profile | extensions |
| --- | --- |
| `isolated-19222c` | 1 — a Chrome component with no options page |
| `isolated-19223c` | **5** — React DevTools, Docs Offline, and three more |

Browser A had nothing to trip over. Browser B was seeded from a real profile and
carries whatever that profile had. Nothing about the second browser's
*configuration* differed, which is why it read as a port-specific fault.

**Chosen:** ask each worker its own name — `chrome.runtime.getManifest().name` —
and take the one that answers `AIDA`.

**This fix already existed, in another file.** `load-extension.mjs` has
`findAidaWorker`, and a comment saying why: *"Matching on `background.js` alone
would happily pick up any other unpacked extension in the profile."* It was
written for exactly this and never reached `set-instance.mjs`. A reasoning
comment protects the file it is in and nothing else.

The launcher also passes `--id $extId` now. The flag already existed and was
never used; step 3 has known the id since the line above, and an id that came
back from `Extensions.loadUnpacked` is better evidence than a probe racing the
worker's boot. An explicit `--id` therefore wins even when the manifest probe
cannot answer.

Measured on browser B: 30s and a failure, against **0.8s** and the right
extension. Verified both through the launcher and standalone with no `--id`,
which is the harder case.

## D144
### The first conversation is the panel's to make, and its failure is not silent

A fresh profile opened the Chat tab and found an empty picker, a disabled name
box, and `Could not load conversations: not_found`. New appeared to do nothing.

`loadSessions()` is the **only** thing that gives a fresh profile its first
conversation — the `sessionList.length === 0` branch that calls `newSession()`
rather than asking. When the `GET /sessions` call failed for any reason it
showed an error and returned, skipping that branch, and the tab was left with
`session = null`: nothing to type into, nowhere for a script to run, no
transcript.

Two things kept it that way.

**The error outlived its cause.** The success path never cleared the notice, and
`loadSessions` re-runs on every entry to the Chat tab — so a failure at boot,
against an agent that was not up yet, stayed on screen through every later
success. Read live: the message was displayed while the same call was returning
`ok: true`. An error that survives its own fix is worse than no error, because
it sends the reader after a problem that is already gone.

**The first attempt was silent.** `newSession({ silent: true })` meant that when
the one thing responsible for the first conversation failed, nothing was said at
all. The flag is gone; there is no case where this should fail quietly.

**And the 404 named no route.** `not_found` is the unmatched-route fallback, and
`/sessions` is mounted unconditionally — so the message described something that
could not happen in the build being read. `notFound` logged nothing, so the
agent window, which exists to be the place failures show up, had no trace of it
either. It now logs `route_not_found` with method and path. A 404 on this port
means a caller and this build disagree about the surface, and the usual reason
is a **stale agent still listening on 8787**: step 1 of the launcher leaves an
existing agent alone, checks only `relayEnabled`, and `/health` reports a
hardcoded version, so nothing on either side can tell which build is answering.

Verified against the real condition rather than a mock — the agent emptied of
sessions, the extension reloaded, the Chat tab entered: a conversation is
created, the picker names it, the name box is live, and there is no notice.

## D145
### Line endings are pinned, because the tests read source as text

A fresh clone on Windows failed eight tests before anything ran.

Git for Windows installs with `core.autocrlf=true`. The repository stores LF, so
a default clone checks out CRLF — and a large part of this suite asserts on
*source text*, `panelJs.includes(...)` across two lines with a `\n` in the
assertion. `\n` does not match `\r\n`. Measured: 5,425 CRLF pairs and 0 bare LF
in the working copy of `panel.js`, against a blob holding 5,412 LF and no CRLF.

**Chosen:** a `.gitattributes` pinning `* text=auto eol=lf`, with `*.bat` kept at
CRLF because cmd.exe is unreliable without it and those two launchers exist for
the user who has never opened a terminal.

**Why it matters more than a whitespace preference.** The failures named
features — "a panel with nothing stored still opens a conversation", "a quote
keeps the whole message" — so a first run pointed at five files of product code
and never at the checkout. That is the worst shape a failure can take on a first
run, and it is the same complaint [PLAN.md](PLAN.md) §0 makes about
source-string assertions from the other direction: they cannot tell whether a
branch is reachable, and they cannot tell a line ending from a defect either.

**Rejected:** normalising in the tests, by stripping `\r` as each file is read.
It works, it is twelve edits across twelve files, and it leaves the working tree
disagreeing with the repository for everything *else* that reads these files.
The checkout is the thing that was wrong.

One file was committed with CRLF — `extension/lib/sites/index.js`, alone among
158 — and renormalises with the change. `git diff --ignore-all-space` on it is
empty; the content is untouched.

Result: **515 passing and 8 failing, to 524 passing and 0 failing.** What remains
is one file-level timeout in `browser-tabs.test.js`, whose own eighteen
assertions all pass — it leaks a handle and keeps the event loop alive, which
cancels seven `mcp.test.js` subtests as collateral. That one is older than this
change and is tracked in [PLAN.md](PLAN.md) §14.2.

## D146
### A turn ends when the task ends or the connection drops, and nowhere in between

Long agentic turns were stopping on their own. Not at a round count — there is
no round cap ([D126](#d126)) and nothing in AIDA counts to fifty — and not with
an error. They simply ended.

**There were two silences, and they looked identical.**

The loop has four `if (stream.closed) break;` exits and a fifth on no tool
calls, and every one of them ended the turn without sending anything. The panel
saw a stream stop; the agent saw a socket close. Each end read the other as
having finished.

**Silence one: the model said why, and nothing was listening.** `done` carries
`stopReason`, and the panel's handler had never read it. A reply truncated by
the output cap therefore arrived as an ordinary completed turn — text stops,
bubble closes, nothing said. Worst inside a tool loop, where a round cut off
mid-call parses to *no* call, the loop ends because nothing asked for another
round, and the stop looks like a decision. Now surfaced as a note:
`max_tokens`/`length`, `refusal`, `content_filter`, `pause_turn`. Normal
endings stay quiet, or the announcement would be on every reply.

**Silence two: the worker was collected mid-run.** An MV3 service worker is
killed after ~30s with no extension-API activity, and **a pending `fetch` is not
activity**. While a tool runs there is no other traffic — and a command may run
for the full 300s timeout. The worker goes, its port goes, the fetch is aborted,
the socket closes, and the loop breaks silently at one of those four points.

**The fix was already on the wire and was being thrown away.** `sse.js` writes
`: keepalive` every 15s; the chat parser dropped it one line before it could do
any good — `if (!line.startsWith('data:')) continue;`. It is now surfaced as a
`ping` and forwarded over the port, and **the forwarding is the keepalive**: a
port message is an extension API call, which is what resets the idle timer. 15s
against 30s is a two-fold margin, for one empty message a quarter-minute.

**Chosen, and it falls out rather than needing a rule:** a turn still going
after 15 seconds also holds the machine awake. The hold is taken on the *ping*
rather than at `start`, so an ordinary question never touches the power state
and an hour-long run holds it the whole way. It is refreshed and **never
released** — the hold is one request shared with Flow ([D57](#d57)), and
releasing at the end of a chat turn would drop a live Flow run's hold with it.
The 5-minute TTL is the designed way out.

**And a dropped connection now says so.** `port.onDisconnect` ran `finish()`,
which stops the cursor and clears the busy state — exactly what a completed
reply looks like. A clean end always arrives as `closed` first and `finish()`
nulls the port, so a port still set at disconnect means the turn never got to
say goodbye. That case gets a note saying the turn was cut, not completed.

Agent-side, `chat_finished` now logs `stopReason` beside `aborted`, which is
what separates the two silences from the one place that can see both.

Driven rather than read: `chat-keepalive.test.js` imports the real `chat()` and
feeds it the exact bytes `sse.js` writes, including a keepalive split across two
reads — a pipe breaks wherever it likes, and half an escape or half a frame is
unparseable alone. Reverting the parser fails two of its five.

## D147
### The message cap stops being the limit; compaction is

`MAX_MESSAGES` was 200 — a length real work passes in an afternoon — and going
over dropped the oldest messages silently.

**Chosen:** raise it to 2,000 and let compaction at 90% of the model's own
context window ([D114](#d114)) be what manages a long conversation. That number
knows the model and the size of a message; a message count is a proxy for it
that knows neither.

So the cap is no longer the working limit. It is the guard against an unbounded
array, and it should never be the thing a user meets.

**There were two of it.** `chat.js` declared its own `const MAX_MESSAGES = 200`
rather than importing the store's, with nothing keeping them equal —
`contentProblem` is shared between exactly these two routes *precisely* so they
cannot disagree about what a message is, and the count was left duplicated. A
transcript one accepts and the other rejects is a conversation you can hold and
never send. Now imported. The test that guards the cap was asserting the literal
`200` too, and now asserts against the exported constant, because a limit
verified by copy is a limit nobody can raise.

`MAX_CHARS` went from 400,000 to 4,000,000 for the same reason, and it is
**not** removed: the 90% rule needs a provider that reports a window, and one
that reports none gets no usage line and no auto-compaction. This is all that
stands between it and a request nothing will accept.

**It also stopped blaming the wrong thing.** `contentChars` counts decoded image
*bytes*, so pictures spend this budget alongside the words — one full-page
screenshot could fill 400,000 on its own, and the message said "conversation too
large". It now names the weight and says when most of it is attachments, because
a message about the conversation sends someone deleting history that was never
the problem.

## D148
### Every turn says when it was said

A transcript recorded when the *session* was last touched and nothing about when
anything in it happened — which is unreadable the moment a conversation spans a
break, and worse once a single turn can take an hour.

**Chosen:** an `at` on every message, rendered at the right of the `who` row.

Same shape as the model label ([D119](#d119)), deliberately: panel bookkeeping,
stored on disk, and **stripped at the wire** — the panel already sends
`{ role, content }` only, so no adapter ever sees it and no strict vendor
rejects a turn over a field it did not expect.

**Stamped when the reply finished, not when its bubble was created.** An
agentic answer may be written across an hour of tool rounds, and the moment the
turn started is not when the thing you are reading was said.

**Time alone for today, date and time before it.** The case that needs a date is
a transcript reopened days later; the case that must not carry one is a
conversation held this afternoon. The full date is on hover, since the line
itself is abbreviated to fit 345px. The clock is pushed to the far edge with
`margin-left: auto` so the model name — the variable-width part — keeps the
middle and ellipsises there rather than shoving the time off the panel.

Verified live on a reopened transcript: a message 90 hours old rendered
`Aug 16 01:08 PM` and one from today `07:08 AM`, both with the full timestamp on
hover.

## D149
### A long run says how long it has been, not only which round

The panel announced `Round 12 — Stop ends it` from the eighth round on. The
round number says work is happening; it says nothing about how much of your
afternoon it has had, and that is the half the Stop button is a decision about.

**Chosen:** elapsed time beside the count, measured from the top of the turn
rather than since the last round — what is being decided is about the whole
turn, not the current step.

Coarsest unit that is still true: seconds under a minute, minutes under an hour,
hours beyond. A run measured to the second reads as precision nobody asked for,
and one still counting in seconds at the fortieth minute is a number the reader
has to divide themselves.

## D150
### Chat renders shell colour, which Flow had been doing all along

A PowerShell error arrived in the Chat transcript as this:

```
[31;1mGet-Content: [0m
[31;1m[36;1mLine |[0m
```

PowerShell 7 writes SGR sequences into a pipe — `$PSStyle` is not consulted when
nothing is attached — and the chat tool card appended them as text. Unreadable,
and worse than unreadable: it looks like AIDA mangling the output rather than
the shell colouring it.

**Nothing needed writing.** `renderAnsi` was already there, with the CSS
variables and the xterm-256 cube and grey ramp behind it, and had been rendering
Flow's output pane correctly since it shipped. It was called in exactly one
place. Chat simply never called it — the same shape as [D143](#d143), where the
fix for one file had never reached the other.

**Buffered, not appended.** Colour cannot be parsed a chunk at a time: a pipe
breaks wherever it likes, so `ESC[31;` can arrive in one message and `1m` in the
next, and neither half means anything alone. That is the split that needed a
`StringDecoder` in the runner, met again a layer up. Plain output is still
appended, which keeps the common case linear; only once an escape has appeared
is the buffer re-rendered whole, which is the only way a split sequence
resolves.

**The model is unaffected either way.** `shell-tool.js` has always stripped
escapes out of the `tool_result` it composes ([D53](#d53) territory) — a context
window should not be spent on colour. This was only ever the panel's half.

`ESC` is now one constant in `panel.js` instead of `String.fromCharCode(27)`
written out four times, for the reason `ansi.js` already gives: a literal escape
byte in source is invisible to whoever reads it next.

## D151
### Stopping is double-clickable too, and still leaves your browsers alone

`start-aida-19222.bat` and `start-aida-19223.bat` exist because a fresh Windows
install refuses to run an unsigned `.ps1` at all, and "change your machine's
execution policy" is a poor first instruction from a tool whose whole purpose is
running local commands. Stopping had no such wrapper, so the one action a user
reaches for when something is wrong was the one that needed a terminal.

**Chosen:** `stop-aida.bat`, the same shape as its siblings —
`-ExecutionPolicy Bypass` scoped to one process, `%*` so `-Force` and
`-AgentPort` pass straight through, and `pause` on failure because from Explorer
the window closes over the error before it can be read.

**It stops the agent and nothing else**, which is the `.ps1`'s existing position
and worth restating rather than quietly widening: the AIDA browsers hold your
tabs and your signed-in sessions, and "stop the agent" is not consent to close
them. A wrapper is a convenience, not a place to add behaviour the thing it
wraps does not have.

Written with CRLF line endings. `.gitattributes` pins `*.bat text eol=crlf`
([D145](#d145)) because cmd.exe is unreliable without them, and these two files
exist precisely for the user least able to diagnose that.

## D152
### A browser is named by its launcher, and the name stopped being only a label

The extension defaults to `19222c`, which is right for exactly one browser. The
second had to be renamed by hand on the Setup page — a step §15.1 listed, and
one that generally did not happen. Two browsers answering to one name is the
collision the field exists to prevent, and it presents as intermittent
`tab_closed` rather than as anything to do with naming.

**Chosen:** derive it from the CDP port. 19222 becomes `19222c`, 19223 becomes
`19223c`, where c is chrome. `-Instance` still overrides, for the headless case
that named itself `19223h`.

**And a naming failure is now fatal, headed included.** It used to be fatal only
when `-Instance` was passed explicitly, on the stated reasoning that headed this
is "a labelling nicety and not worth failing a working environment over". That
reasoning was true when the name only routed relay turns. It stopped being true
with [D153](#d153): the launcher now writes this browser's CDP port beside the
name, and an unnamed browser is one whose Chat tab reads a different machine's
Chrome. A nicety is exactly what this is not any more.

The abort still comes *after* the Setup page is opened ([D34](#d34)), because
the error tells you to set the name by hand and that is the page it is set on.

**The port is not parsed out of the name.** `19222c` encodes it today, and
reading it back would work right up until somebody renames a browser on the
Setup page — at which point the panel would silently drive the wrong one, with
the name still looking correct. A convention is a good default and a bad source
of truth, so the port travels as its own value from `CHROME_PORT`, which the
launcher knows for certain.

## D153
### The Chat tab reads the browser it is running in

Page, Tabs, Selector and Screenshot all reach the machine through CDP, and all
four sent **no port**. `portFor()` therefore fell back to
`config.relay?.port || 19222`, so every panel read browser A — including the
panel running inside browser B. "The page" meant somebody else's page.

Nothing errors, which is why it lasted: reading *a* browser succeeds. It is only
visible if a tab exists in one browser and not the other, which is why it went
unnoticed until two browsers were routinely up.

**Chosen:** each panel drives its own browser. The launcher writes this
browser's CDP port into extension storage next to its name ([D152](#d152)), and
the client fills it in.

**Rejected:** a browser picker in the Chat tab. It buys reaching across from one
panel to the other, which nothing has yet wanted, and costs a control in a bar
that already holds Attach, Compact and four capture buttons. Page meaning *this*
page needs no explaining; a dropdown that defaults to this page and can mean the
other one does.

**Resolved in one place, not at each button.** `ownPort()` sits in
`agent-client.js`, in the function that already loads settings — so all four
calls inherit it and so does any browser call added later. Five call sites each
remembering to pass a port is four chances to read the wrong Chrome, and
`shotPage` proves the point: it did not accept a port at all.

Null falls back to the agent's default, so a profile predating this keeps
working rather than losing the feature.

**Verified with a tab that exists in only one browser**, because that is the
only thing that can tell these apart. With the port cleared to reproduce the old
build, 19223's panel listed `ONLY-IN-19222`; with it restored, `ONLY-IN-19223`.

One trap worth keeping from the testing: the probe written to check this had the
[D143](#d143) bug in it — it took the first `chrome-extension://` service worker
and got React DevTools. And a worker cannot `chrome.runtime.sendMessage` to its
own listener, so the check has to be driven from an extension page, which is
what `set-instance.mjs` already does and says why.

## D154
### The output cap is its own number, and a reply cut off by it asks for the rest

**Chosen:** every hosted model declares `maxOutputTokens`, refreshed from
OpenRouter at startup; a turn gets the vendor's whole cap; and a reply that ends
on that cap is continued automatically into the same bubble.

**The cap is not the context window and is nowhere near it.** Luna reads
1,050,000 tokens and writes at most 128,000 of them. Three of the four hosted
models declared no output cap at all, so `max_tokens` fell through to a flat
`4096` — **a thirty-first** of what Luna will actually emit, and a sixteenth of
Gemini Flash's 65,536. Agnes was the only one with a real number, from
[D77](#d77), which fixed exactly this bug for exactly one model and did not
generalise.

| model | window | real output cap | was sending |
| --- | --- | --- | --- |
| GPT-5.6 Luna | 1,050,000 | 128,000 | 4,096 |
| GPT-5.6 Luna Pro | 1,050,000 | 128,000 | 4,096 |
| Gemini 3.7 Flash | 1,048,576 | 65,536 | 4,096 |
| Agnes 2.5 Flash | 512,000 | 65,500 | 65,500 |

**Queried, not only written down.** The measured values sit in the catalogue as
the answer when the network is not there, and `refreshApiCatalog` asks
OpenRouter's public `/api/v1/models` at startup for
`top_provider.max_completion_tokens`. Same reasoning [D67](#d67) gives for
prices: a cap has a shelf life, and a vendor that raises one should reach a
running AIDA without an edit. Unauthenticated — no key is spent on a public
listing, and a test asserts the request carries none.

**It never blocks startup and never throws.** It refines numbers that already
exist, so an unreachable listing is a log line and the previous answer. Absent
is also not zero: `max_completion_tokens` is optional on their side and null for
some routes, and a null read as a cap would be a model that can emit nothing.

**The whole cap, not a ration.** A cap exists to stop a request being rejected,
not to budget: a model writes what the answer needs and stops, and you pay for
tokens produced rather than tokens allowed. A ceiling below the vendor's would
re-create this same bug further out, where a long file or a large refactor is a
real answer cut at an arbitrary line.

### Continuing is unbounded, and stops on progress rather than on a count

A reply that hits the cap is half an answer. The adapter pushes what was written
as its own turn, asks for the rest, and keeps going.

**No round cap, by decision.** What ends it is the model finishing, the user
pressing Stop, or **a continuation that adds nothing** — the one case where
asking again cannot help. That is a progress check, not a count, which is the
same distinction [D126](#d126) makes for tool loops: eight rounds was wrong in
both directions there for the same reason a number would be wrong here.

**One bubble.** It is one answer that the wire split, so the panel receives an
unbroken run of `text` events and the halves join. A note between them would
break exactly what the join is for — a code fence cut across the seam would
render as two broken blocks, and Copy would get you half an answer. So the
notice goes in the composer hint instead, beside the round counter, which is
already where "this is still going and Stop ends it" lives.

**The continue instruction is about the seam.** Left to itself a model
re-introduces the answer or restarts the list, and the join reads as a stutter —
worse than the truncation, because it looks like the model rambling rather than
like a limit being met. And an assistant message left trailing is read by this
dialect as a *finished* turn rather than as something to extend, so the
instruction has to be an explicit user turn rather than a prefill.

**The note that remains stopped naming a control that does not exist.** It read
"…or give this model a larger output budget in Models" — and the Models tab only
*displays* `maxOutputTokens`. There has never been a field there. Advice that
sends the reader somewhere to do something that is not there is worse than no
advice, and it is [D130](#d130)'s complaint in prose form. With the real cap in
place and continuation automatic, the note now fires only when a continuation
added nothing, and says that.

**Not wired to Anthropic or to local weights**, for the reason
[D129](#d129) gives about its own retry: `anthropic.js` has its own request path
and no configured provider here, and a local model's cap is one AIDA sets rather
than one a vendor imposes. Both still report `stopReason` and still get the
note.


## D155
### A reopened turn brings back its reasoning and its commands, and a long one is drawn from its end

**Chosen:** an assistant message may carry `thinking` and `tools`, stored on
disk and stripped at the wire; and a transcript opens with its last forty
messages, with a counted control saying how many are above.

**The answer came back and everything that explained it did not.** Reasoning
blocks and tool cards were rendered from live events and belonged to the DOM
alone, so closing the panel or switching conversation left the conclusions with
the working removed - and the working is the half you reread a conversation
*for*. `model` and `at` had already established the shape ([D119](#d119),
[D148](#d148)): panel bookkeeping, kept on disk, never sent. These are the same
thing about how a reply was produced rather than about who produced it.

**Recorded from the events, not read back off the card.** A card is a rendering
and the rendering is lossy — its status line reads `Exit 0 · output truncated`
and cannot say which of the two it was. So the events fill a record keyed by
job, and insertion order is call order, which is the order they were drawn in
and the order they have to come back in.

**Output is capped at 4,000 characters a call, kept from the end.** A session
file is read and rewritten whole on every save, so one `Get-ChildItem -Recurse`
stored verbatim would make a conversation slow to open for the rest of its
life. The end rather than the start because a long run's last lines are the ones
that say what happened — the error, the summary, the exit — and the head is what
scrolled past unread at the time. **It says so** when it clips: a pane holding
the last four thousand characters otherwise looks like a command that produced
exactly that much.

**A replayed card is a receipt, not a question.** It carries no Run and no Deny.
The command already ran, possibly weeks ago, and a button offering to approve it
again would be a control that cannot do anything — which this panel has shipped
once already ([D130](#d130)).

**Reasoning comes back folded.** Open is right while it is being written,
because a model that thinks for twenty seconds before its first word is
otherwise indistinguishable from a hung request ([D64](#d64)). On a transcript
being reread it is history, and forty open reasoning blocks is a wall.

**The evidence is drawn inside the turn**, before the bubble: reasoning, then
the commands, then the answer. Live, a tool card is appended to the log as a
sibling, because at the time it is written nobody knows which turn it will end
up belonging to. Replaying from the record that is known, and grouping it means
a turn is one element — so Copy and Branch cut where the reader thinks they do.

### Drawn from the end, because every turn now costs more to draw

A transcript is capped at 2,000 messages ([D147](#d147)) and each one now
carries its reasoning and its commands, so opening an old conversation could
mean building tens of thousands of elements before the panel answers. Forty are
drawn, from the end, where the conversation is.

**Forty rather than a screenful.** A window sized to the viewport has to be
measured, and a side panel reports a height of zero until it has been laid out
([D104](#d104)) — a fact this file has been caught reading as a value three
times.

**Counted, and said.** The control reads `Show 70 earlier messages`. The prompt
rail reads the DOM on purpose ([D107](#d107)), so with a window drawn it covers
the drawn part — and D107's own rule is that a rail must not *quietly* omit
prompts. This is what stops it being quiet.

**Scrolling to the top asks for more**, keyed to `scroll` rather than to input —
the opposite of the catch-up clock ([D123](#d123)) and right for the opposite
reason. That one must not be reset by the panel's own scrolling; this one must
fire however the view reached the top, including a rail dot or Home.

**Prepending compensates for its own height.** `scrollHeight` grows by
everything just added, so without the adjustment the view jumps — landing
further from what you were reading than not loading at all.

**Two tests were pinned to a spelling rather than to a fact**, and broke the
moment the stored message grew a field — which is the exact thing they exist to
protect. They asserted `messages.push({ role: 'assistant', content: answer,
model: turnModel …})` as one line. They now locate the push and read it, which
is [D139](#d139)'s complaint about source-string assertions met from the other
direction.

**Known gap, not fixed here:** prose a model writes *before* a tool call is
still dropped. `continueTurn()` starts a fresh bubble each round and resets the
accumulator, so only the final segment is pushed to `messages` — which is also
what gets sent back on the next turn. It predates this change and is a question
about the wire as much as about the transcript, so it is recorded rather than
folded in.

Verified live in the real side panel against a seeded 110-message conversation:
it opened with 40 turns drawn and `Show 70 earlier messages`, scrolled to the
bottom; the reasoning came back folded; both tool cards came back with their
commands and no Run or Deny; the clipped one read `182,400 earlier characters
were not kept`; and scrolling to the top twice grew it to 80 and then to 110,
the rail going 20 → 40 → 55 dots and the control disappearing at the end.

## D156
### A command is a file, not a command line

**Chosen:** every command a model runs through Chat or MCP is written to a
`.ps1` in the conversation's own directory and run from there, and a spawn the
platform refuses ends the job instead of throwing out of it.

**A command line is not a place to put a payload.** Windows caps one at 32,767
characters, and the argv path spent that budget on the command itself.
Measured here: 32,439 characters of command went through with the encoding
preamble in front of it, and 32,440 did not. With a visible console the ceiling
was **1,019** — its launcher base64s the command once for the inner shell and
again for the host, 12,704 characters of fixed scaffold plus 18.9 characters
for every one of the command's.

**Nothing about this was new; what changed is what a reply may contain.** A
model that could write 4,096 tokens could not produce a 32,000-character tool
argument. [D154](#d154) raised that to the vendor's real cap — 128,000 for Luna
— and one here-string holding a file now reaches the limit comfortably. A cap
raised in one place became a crash in another, which is the same shape as
[D147](#d147): a budget is only local until something else grows into it.

**Flow has run its calls from files since [D141](#d141)**, for reasons that had
nothing to do with length: a call you can read afterwards, and a script that
survives the chat window it came from. It turns out to also be the thing that
makes size stop mattering — argv carries a path, and the path is short. The
machinery was already there and already tested; Chat simply was not asking for
it.

**The conversation's own directory, flat.** `aida-temp-script/conversation-<id>`
already exists as the working directory ([§17.2](PLAN.md)), created on first
use, so the script sits beside the files the commands act on and a run leaves a
trail that can be read afterwards. Flat, like Flow: a model listing its own
working directory sees the scripts it wrote, and that is honest rather than
noise. A caller with no conversation — MCP — gets the shared root, which is
where Flow's own scripts sat before runs were given a directory each. Nothing
cleans these up, deliberately: the directory holds work the commands produced,
not just the scripts, and deleting it with the conversation would throw away a
generated report along with the `.ps1` that generated it.

**`spawn` does not always fail asynchronously.** This is the part worth
remembering. The runner has handled spawn failures since it was written — but
through `child.on('error')`, and libuv rejects an over-long command line
*before a process exists*, so Node reports it by **throwing**. The throw left
`start`, left `decide`, and reached the route, which answered 500 with
`err.code` passed straight through — the panel printed `ENAMETOOLONG` and had
nothing else to say. Worse than the message: `decide` throws before
`job.resolveDecision?.(approved)`, so the chat turn waiting on that promise was
never released. Approved command, buttons already removed, no exit event ever,
turn hung until Stop. An error handler that only covers the asynchronous half
of an operation is not an error handler for it.

**A job that never became a process says so.** It has no exit code and no
output, which on its own reads as a command that ran and said nothing — so the
tool result now carries `the command could not be started: spawn_failed:
ENAMETOOLONG`. The model has to be able to tell an empty answer from a failure,
for the same reason [D139](#d139) gives about refusals: it can only adapt to
what it is told.

Verified with real processes through the real tool path: a chat command lands
as one `.ps1` in the conversation directory and still answers; a 40,000-
character command — a third again past what any command line here will carry —
runs and reports `len=40000`; and an over-long command with no script directory
now ends FAILED with `ENAMETOOLONG` in its error while the caller waiting on
the approval is released. Each was checked to fail without its fix. Not driven
from a real OpenRouter turn emitting a 40,000-character command, which would
spend a large generation to prove what the spawn already proves. 562 tests
passing.

## D157
### A turn is written down as it happens, and says what it cost

**Chosen:** every tool round writes the turn into the session as it finishes;
an assistant message carries `rounds`; and a `.ps1` is named after the round it
ran in and what the model said it was for, on the local clock.

**A record that only exists at the end is not a record.** [D155](#d155) gave a
turn its reasoning and its commands, and wrote them at `done` — so an hour of
commands ended by a dropped connection, a closed panel or Stop left nothing
behind at all. The shape of turn whose evidence is worth most was exactly the
shape that had none. Each round now writes the whole turn, rewritten in place:
one turn however many rounds it takes, and `saveTranscript` is debounced, so a
burst of rounds is still one PATCH.

**Which forced a decision about an empty turn.** Until the model writes its
first word after a command, the message has nothing but the commands — and
`contentProblem` refuses empty content everywhere, for the good reason that a
vendor rejects an empty assistant turn. So the two questions are separated:
on disk, an assistant message carrying tool runs and no words is a real record
and is accepted; at the wire it is dropped whole by `forWire`. It is drawn as
what it is — *This turn ended before the reply was written* — rather than as an
empty bubble under two tool cards, which reads as a reply that failed to
render.

**And it fixed the gap [D155](#d155) recorded rather than folded in.** A record
written every round *has* to keep every segment of prose: `continueTurn` resets
`answer`, so each round would otherwise overwrite the last one's words with
nothing. Segments are kept and joined, which means what a model says before a
tool call is now stored — and therefore sent back on the next turn, which is
the wire change that made it worth deciding rather than doing quietly.

### The count, beside the name

`rounds` rides on the message like `model` and `at` do. The composer hint has
carried the count since [D149](#d149) and loses it the moment the turn ends,
which is the wrong half of a conversation's life: an answer that took four
rounds and four minutes is indistinguishable, a week later, from one the model
simply knew. A later bubble carries the model name and the count too — a
fourth-round turn labelled only "AIDA" is one you cannot tell from a fresh
reply.

**Every turn says its date now, not only its time.** Dropping the date for
today is right for a conversation you are in the middle of and wrong for every
other kind: a panel left open across midnight, a tab reopened tomorrow, a
transcript read back to work out when something ran. Flow's history rows take
the same stamp, being the surface most likely to be read the morning after.

### A script named after what it is

Chat had no call id to use as Flow's stem, so the name fell back to the job id —
which is also the suffix. The result was 84 characters carrying one UUID twice
and nothing about the command:

    20260820212139-3f2a1c88-9d1e-4b77-a0c5-6e2b8f4d1a09-3f2a1c889d1e.ps1
    20260821-054836-r01-run-first-requested-command-retrieve-current-ef53b045.ps1

`purpose` is already required reading — the approval card shows it — so naming
the file after it costs the model nothing new. And the stamp is **local**: it
was `toISOString()`, so a command run at 05:27 named itself 2126 the previous
day, a date and eight hours away from the stamp the panel puts beside the same
turn. Sorting is what the date part is for, and it sorts identically either way
on one machine.

**Two things only the live run could find.** The panel rebuilds each message
field by field on load, and `rounds` was written to disk, returned by the
route, and dropped on the way in — the comment above that list says exactly
this happened once before with `model`. And the loop guard counts rounds of the
path that hands `tool_use` back to the route; the local adapter runs its calls
itself and never advances it, so `guard.rounds + 1` named every script in a
three-call turn `r01`. Both halves were correct on their own, which is why the
source-string tests could not see either.

Verified live, driving real turns in the real side panel: on LFM2.5, two rounds
where the session file on disk held `rounds: 1` with the first command and
empty content **while the second was still running**, then `rounds: 2` with
both and the prose; on Luna, three rounds landing as `r01`, `r02`, `r03` with
local timestamps, the panel reading `AIDA · openai/gpt-5.6-luna · 3 rounds ·
Aug 21 05:48 AM`; and a seeded cut turn reopening as its commands, its count,
and the sentence saying the reply never arrived. Each fix was checked to fail
without itself. 573 tests passing.

## D158
### The harness can watch the traffic, not only the DOM

**Chosen:** `cdp.mjs network <target>` — one line per request as it starts and
as it ends, streams reported as *open* rather than missing, and `--sse` printing
the payloads of a body read by `fetch`.

**Every hard measurement here has been a network question asked through a
keyhole.** Whether ChatGPT had accepted a 200 KB message or was still holding
it ([D139](#d139)) was answered by pressing send and counting seconds to 25.9.
Whether an SSE stream was alive or its worker had been collected
([D146](#d146)) was answered by adding a keepalive and watching the symptom
stop. Both were directly observable and neither was observed, because the
harness could evaluate in a page and nothing else. `verify-selectors` and
`verify-turn` ask what the DOM *looks like*; this asks what the page **did**.

**A fold over events, not a printer.** `createNetworkLog` takes CDP events and
returns the entries worth showing, so the accounting runs against synthetic
events in a test and against Chrome at a keyboard, and only the formatting is
left to be looked at. The counting is the part that can be quietly wrong.

**Three distinctions the accounting makes, each one a wrong answer avoided:**

- **Open is not missing.** A request with no `loadingFinished` is a stream, and
  a stream held for four minutes is the ordinary shape of an AIDA turn. Listing
  it as *open 4m00s, 41 messages* is the answer; dropping it reports silence.
- **Cancelled is not failed.** A page navigating away and a stream the user
  stopped raise the same event as a DNS failure. Counted together, the summary
  cries wolf on every reload — and the exit code with it, which is what a
  script greps.
- **A redirect closes the hop it replaces.** Chrome reuses the request id, so
  without that the first hop stays open forever and a 301 is reported as a hang.

**`--sse` had to mean what it says.** Chrome emits
`eventSourceMessageReceived` only for a real `EventSource`, and AIDA reads its
own stream with `fetch` and a reader — so the flag was silent on precisely the
stream worth watching. The body is now asked for with
`Network.streamResourceContent` and parsed here: frames buffered, because a
chunk boundary falls inside a JSON object as readily as inside a character, and
the `: keepalive` comment printed, since its absence was [D146](#d146)'s bug.
Only for a stream, only when asked, and only past the filter — forwarding
response bodies is not free.

**It attaches to a service worker as readily as a page**, which is the half
that makes it worth having: AIDA's own conversation with its agent lives in the
extension's worker, and until now nothing could see it. The target rule is
shared with `eval` so the two cannot disagree about what "chatgpt" means with
four tabs open; `eval` stays page-only, because evaluating in a worker by
accident runs the expression somewhere surprising.

Verified live on both: a reload of chatgpt.com/library gave 202 requests in
12 seconds, 18 MB, a WebSocket with its frames counted and ten connections
still open at the end; and a real chat turn through the extension worker showed
`POST /chat` → `200 text/event-stream` in 2.2s with its payloads —
`{"type":"text","text":"pong"}`, then the `done` event with its usage — followed
by the transcript PATCH. Each accounting rule was checked to fail without
itself. 586 tests passing.

## D159
### The harness can export a session; nothing above it can

> **Amended 2026-08-21 by [D162](#d162).** The last clause is no longer true:
> the model may run `storage`, and `browser-control` documents it in full. The
> requirement was asked twice and reaffirmed both times, the second time
> specifically as "run + document + show run command". Everything below about
> *what the command is* still stands — it is a credential, HTTPS is not the
> boundary, and the port was already credential-equivalent to every session in
> the profile. What changed is who may reach it, and what follows from that is
> written down in D162 rather than left implied: a cookie value a model prints
> lands in the tool result, the transcript, `.aida/sessions/*.json` and the
> agent log, and is read again by anything that later reads that conversation —
> a compaction, a branch, the next turn's model.

**Chosen:** `cdp.mjs storage <target>` reads a site's cookies — httpOnly
included — plus its local and session storage, and writes them as JSON or as a
Netscape `cookies.txt`. It lives only in the harness, values and all, and says
at every turn that its output is a credential.

**HTTPS is not the boundary, and that is the whole point.** CDP runs inside the
browser, past TLS termination — the same reason [D158](#d158)'s `--sse` could
read a stream body. Measured on the real browser: `Storage.getCookies` returned
**199 cookies across 48 domains with no page attached**, and for chatgpt.com,
**11 of 22 were httpOnly** — precisely the ones `document.cookie` and every
content script cannot see, which is where the session token lives. Verified by
export: `__Secure-next-auth.session-token`, the split httpOnly session JWT, came
out in full at 4.5 KB.

**This is different in kind from everything else in the harness, and the
difference decides where it lives.** `targets`, `eval` and `network` *observe*
a browser AIDA already drives; this *exports the credential* that browser holds,
which lets something outside Chrome be the signed-in user. That crosses AIDA's
standing line — drive the page the user is signed into, never hold the user's
site logins — so it is reachable only by a person at a keyboard. Nothing on the
agent, the model, or the MCP surface touches it, for the same reason
the rule since [D1](#d1) keeps key material out of `GET /providers`. The requirement
was **asked and reaffirmed**: the user wants to carry a session out, with
values, in the harness only.

**None of this is a capability AIDA grants.** Anything that can reach the debug
port can already do all of it — the port is credential-equivalent to every
signed-in session in the profile, and §6 now says so as a ninth requirement.
This command only makes the reach legible, and names it a password while doing
so.

**Two things done carefully because it is a credential:**

- **Host matching, not substring.** A cookie belongs to a host or a parent
  domain a leading dot opens to subdomains — so `chatgpt.com` pulls
  `auth.chatgpt.com` and never `evil-chatgpt.com`. Loose in the wrong direction
  is how an export leaks a neighbour's cookie.
- **The warning goes to stderr.** So `> jar.txt` stays clean while the "this is
  a live session, treat it as a password" line is still seen at a terminal. The
  Netscape output keeps the `#HttpOnly_` prefix and the subdomain flag `curl`,
  `wget` and `yt-dlp` rely on — drop either and the tool ignores the one cookie
  that matters.

Verified live end to end: the export carried the full httpOnly session token,
the `cookies.txt` round-tripped through `curl -b` in the correct format (the
`403` that came back is Cloudflare fingerprinting a bare `curl`, not a gap in
the jar), `--domain google.com` pulled 38 cookies across `.google.com` and its
subdomains, and `--cookies` read them with no page attached. The formatting and
the host rule are pinned by tests over synthetic cookies, each checked to fail
without its fix. 589 tests passing.
## D160
### A shell is a described thing, and bash is the second one

AIDA's privileged half was PowerShell all the way down. `resolve.js` probed
`pwsh` and nothing else, the runner hardcoded `-NoProfile -NonInteractive
-Command` and a `$PSStyle` preamble, `scripts.js` wrote `.ps1` with a BOM, and
the tool was called `run_powershell`. On Windows that reads as a design. On a
Mac it reads as a product with no shell at all: `ctx.powershell` is null,
`toolsFor` returns nothing, `/health` says `powershell: null`, and Flow, MCP
shell, `/exec` and desktop capture are all quietly absent with nothing saying
why.

**Chosen:** a shell becomes a *described* thing — one descriptor per shell in
`agent/src/shell/shells.js`, the same shape the provider adapters already take.
A third shell is an entry in that file and nothing else, which is the test of
whether the layer is paying for itself.

A descriptor answers the five questions that turned out to differ once the
assumption was pulled out: which binaries to probe and how to ask a version;
what must be said to the shell before the user's command so captured output is
readable; how to invoke a command and how to invoke a saved script; what a saved
script is called and what goes at the top of it; and how its process tree is
killed. Nothing in it knows about policy, approval or jobs — a descriptor is a
statement about a shell, not about what AIDA will let it do.

**Measured, never inherited from the platform.** It would be shorter to say
"win32 means PowerShell" and skip the probing, and it is wrong in both
directions: Windows machines have git-bash and WSL, Macs have `pwsh` from
Homebrew. The platform decides the *preference order*; what is installed decides
the answer. Same rule the model catalogue already follows for `tools` and
`images` — a capability is checked for, not read off a card.

### One tool, and the enum is the interesting part

`run_powershell` becomes **`run_shell`**, with an optional `shell` field whose
enum is built from what resolved at startup. On this Mac that enum is `["bash"]`.

The point is not choosing between two. It is **naming the dialect**: the
commonest way for this tool to fail is a model writing PowerShell at a bash
machine, and `Get-ChildItem` is not a typo bash recovers from — it is a command
that does not exist. A model that can see which shells are on the table writes
for one of them. On a single-shell machine there is nothing to pick and the
field still earns its place by saying which language to write.

**A named shell that is not installed resolves to nothing, never to another
one.** Falling back is the friendlier-looking behaviour and the wrong one: a
PowerShell command handed to bash fails with `command not found`, which reads as
a broken command rather than as a wrong shell, so the model rewrites something
that was never wrong. That is [D53](#d53)'s treadmill arriving from a different
direction. Only an *absent* request takes the default, because absent means "you
choose".

**The old name is kept as an alias.** `run_powershell` appears in skill
manifests, saved sessions and `config.json` files this repository does not
control, and all three only ever *narrow*. A stale name matching nothing would
switch a capability off silently, which is exactly the failure
[D116](#d116) exists to stop — something that stops happening, with nothing to
trace.

**A machine with no shell offers no tool at all**, rather than one that always
fails. A tool a model can call and never succeed with spends a round trip to
learn what the schema could have said.

### What bash actually needed, and what it did not

Most of the PowerShell preamble has no counterpart, and the asymmetries are
worth stating rather than leaving as empty strings somebody later "fixes".

| | PowerShell | Bash |
| --- | --- | --- |
| Encoding | a preamble, or .NET encodes for a console nobody is watching | nothing — it passes the command's bytes through |
| Colour | on by default; had to be *stopped* from being dropped | off by default; two documented `*_FORCE` variables and nothing else |
| Profile | `-NoProfile` | `--noprofile --norc` |
| No input | `-NonInteractive` | no flag, and none needed — the runner gives the child no stdin, so a `read` gets EOF |
| Saved script | invoked from a `-Command` wrapper, because the preamble cannot go inside the file | run as itself |
| Kill | `taskkill /T` | the process group |

Two of those are more than trivia. **A bash script runs as the file that was
approved**, byte for byte, which PowerShell cannot manage: `param()` and
`#Requires` must be a file's first statement, so the preamble has to wrap the
script from outside. And **the process group is a real bug that was fixed on the
way past**: `killTree`'s POSIX branch signals `-pid`, which needs the child to
lead a group of its own, and the runner was not spawning `detached`. Without it
the negative pid has nothing to signal, the fallback kills one process, and the
children carry on holding the pipes open so `close` never fires. Verified by
killing a job with a `sleep 1` grandchild and confirming the marker file it
would have written never appeared.

**A shell script gets a shebang and explicitly no BOM**, which is the mirror of
the rule that gives PowerShell one. A BOM before `#!` means the kernel never
sees a shebang, and the file stops being runnable on its own — which is the
whole reason [D141](#d141) keeps these files. It is also written `0755`, so the
file the user is invited to inspect is one they can run. And `.gitattributes`
now pins `*.sh` to LF for the same class of reason [D145](#d145) pinned
everything else: a CRLF checkout puts `\r` on the end of the shebang and the
kernel reports `bad interpreter: /usr/bin/env bash^M`, about a file the user did
not write.

**No visible-console runner for bash, and that is a decision.** The Windows one
is `Start-Process -WindowStyle Normal` holding a console open on a `Read-Host`;
the honest equivalent is driving Terminal.app, which is a different feature with
its own failure modes rather than a flag on this one. `visibleFor()` is two
conditions — the shell has such a runner *and* this is the platform it was
written for — so a bash job with `visible: true` runs hidden, which is what it
would have done anyway, and the panel disables the checkbox and says why rather
than leaving a control wired to nothing ([D130](#d130)).

### Which shell is on the approval card, and in the audit line

With one shell, the command text said which interpreter ran it. With two it does
not: `rm -rf .` and `Remove-Item -Recurse .` are the same instruction to
different machines. So the shell is resolved at `jobs.create` rather than at
`start` — before the approval card is drawn, because a person approving a
command is approving it *in a shell*, and an approval that does not say which
one is not an informed one. It rides on the card, on the tool result the model
reads, and on **both** audit lines.

Both, not just `requested`, because the two are read independently: a review
that starts from a non-zero exit and works backwards should not have to join to
another line to learn which interpreter produced it. The `shell_not_found` path
also writes a `finished` line now — the old `powershell_not_found` wrote none at
all, so a machine with no shell produced an audit log full of dangling requests.

### Flow is pinned to one shell for the length of a run

The setup prompt is the only place in AIDA that teaches a model to *write* a
command rather than run one it was handed, so every example in it is a claim
about syntax. It now renders in the run's own shell — the example, the script
extension, the "never wait for input" line, the append idiom, and the sentence
about what a constraint applies to.

**The page cannot name the shell**, for the same reason it cannot name a cwd, a
timeout or a policy mode ([D38](#d38)): those are the operator's settings, and a
payload that could pick its own interpreter would be choosing which rules its
command answers to. It is also the honest shape — a conversation was taught one
language, and a model switching dialects mid-run against a prompt that says
otherwise is a failure with nothing to point at. So it is a picker at Start,
filled from what the agent reports it has, and fixed once the run begins.

Refused **before the browser is touched**: verified live, `shell: "powershell"`
on this Mac returns `shell_not_found` at 400 without a tab being bound, while the
default gets past that check and fails on `browser_not_connected`, which is the
correct next failure with no Chrome running.

### A skill can say which shell it is written for

`machine-facts` is a table of commands. A table of PowerShell commands handed to
bash is a model confidently running things that do not exist — so a skill
manifest may now declare `shells`, narrowing exactly as `providers` and
`surfaces` already do, because the machine's shells are the same kind of fact.

Absent means "any", which is right for `browser-control`: it runs `node`, and
`node` is `node`. **Unknown is not a pass** — with no shell list to check
against, a shell-specific skill stays out rather than being sent on the chance
it fits ([D73](#d73)'s rule, and the safe direction when the cost of being wrong
is a model running commands from the wrong language). A relay peer therefore
gets neither: a chat site has no shell at all, and what AIDA can run is not what
the peer can.

So `machine-facts` splits into two skills rather than one with a branch, because
a skill is static prose and cannot ask what it landed on. Only one can ever load
on a given machine, so it costs nothing against the budget. Verified live on
this Mac: `/chat/preview` composed `machine-facts-unix` and left the PowerShell
one out.

**And a skill stopped writing down where the repository is.** `browser-control`
had `C:\Development\aida-chrome\cdp\cdp.mjs` in it six times — right on the
machine it was written on and wrong on every other, including this one. That is
not a bash problem as such; adding a second platform is simply what made it
visible. One placeholder, `{{AIDA_ROOT}}`, and no expression language: a skill
is prose a model reads, and the moment this grows conditionals it becomes a
template language nobody asked for, with its own syntax errors landing inside
somebody else's system prompt. An unknown token is left as it is rather than
blanked, so a typo shows up in Overview as itself instead of as a hole.

That created a hazard worth naming, because it is the first time a shipped
skill's size has not been a property of the repository alone: the token expands
to wherever the clone lives, so a deep enough path pushes a skill over the
6,000-character budget on one machine and nowhere else — and the symptom is a
capability quietly not being there. The skill now names the root once and
defines a `CDP` prefix for the rest, and a test computes the worst case at a
200-character checkout path rather than allowing a flat margin, since the cost
is the token count times the path length.

### Screens on macOS, through `screencapture`

CDP can only photograph a page ([D133](#d133)), and the rest — an editor, a
terminal, a PDF viewer, the desktop — came from Windows through GDI. There is
now a macOS half in `capture.sh`, answering the same one-line-JSON contract, so
`capture.js` parses both and cannot tell which one replied.

**It is not a port.** `screencapture` already does what the Windows file had to
build out of GDI, so almost none of that file has a counterpart: no bitmap, no
overlay form, no DPI call, and no P/Invoke to avoid — which means none of
[D135](#d135)'s antivirus problem either. What is left is choosing arguments and
reporting honestly. Three genuine differences, stated rather than smoothed over:

1. **No "whole virtual desktop" capture exists.** `screencapture` writes one
   file per screen and has no flag for the union. With several displays,
   `desktop` therefore captures the *main* display and says so in `scope`, which
   is the one field the script may use to correct Node's label. Per-display
   entries cover the rest and the panel already offers them.
2. **No non-interactive "the window in front".** Windows takes the foreground
   window, which D134 records as surprising — at the moment you click, the
   window in front is the browser. macOS starts its own window picker instead,
   so the user points at the one they mean. Better behaviour, arrived at by not
   having the other option.
3. **Screen Recording permission cannot be tested for.** Without it macOS hands
   back a picture of the wallpaper with every window missing — a capture that
   succeeds and is wrong, which is the failure this whole area is written
   against. There is no CLI probe that survives SIP, so it is not guessed at;
   the panel says what the symptom looks like instead. This is [D135](#d135)'s
   position on the Defender block, reached for a different reason: report what
   can be reported, and do not pretend about the rest.

The two "this machine cannot" refusals are kept apart — `capture_unsupported`
for an operating system with no script, `no_capture_shell` for one that has a
script and not the shell to run it — because they send you somewhere different,
and collapsing them is what [D12](#d12) argues against. Both are 503 rather than
502: nothing failed, the capability is absent. `no_powershell` is unchanged on
Windows, because the panel already maps that code to a sentence and a screenshot
button is a poor place to discover that a string was renamed underneath it.

### Tests describe a machine instead of running on one

Every test about policy, approval or which tool is offered is a test about
plumbing, and none should depend on what the developer has installed. They did:
`toolsFor` consulted a resolved PowerShell, so the suite offered a shell tool on
Windows and none on a Mac, and the assertions that noticed were the ones that
had hardcoded a tool name. `fakeShells(['bash'])` describes a machine; anything
that actually spawns still needs a real shell and still skips without one.

Two pre-existing macOS failures were fixed on the way past, both the same shape:
a Flow fixture asserted a Windows path separator against a `join` that produces
`/` off Windows. The fixture root stays a Windows path — nothing there touches
the filesystem, and that is the point, since a Flow run's directory is derived
rather than parsed.

**Merged with [D156](#d156) and [D157](#d157), which landed while this was being
built and meet it in the same three files.** Every chat command now travels as a
script file rather than as an argv entry, so the extension question stopped
being cosmetic: the file that runs is the file that was approved, and a `.ps1`
full of bash is a filename that lies to every editor and every person who opens
the directory afterwards. Three things fell out of the join.

*The two branches reported a pre-spawn failure differently*, and one file cannot
hold two conventions. D156's `failBeforeStart` joined the reason and the detail
into `error`; this one kept `error` as a bare code and put the detail beside it.
Neither is wrong and both readers are real, so they are now separate fields:
`error` is prose and reaches a model, which needs the detail to know that
`ENAMETOOLONG` is not something to retry, and `errorCode` is the bare reason a
route branches on. Joining them and matching with a regex is how a code stops
being a code.

*MCP still passed its command on the command line.* D156 removed that ceiling
for the chat tool and `mcp/server.js` calls `jobs.create` directly, so an MCP
peer's over-long command still died as `ENAMETOOLONG` — and the exposure is if
anything larger there, since an external model composes the command and nothing
in this process bounds its length. Closed at that call site, with the shared
root and a name from `purpose`, because a peer has no conversation to put a
script in.

*And `shell-tool.test.js` was passing vacuously off Windows.* Its tests said
`Write-Output` and gave up with a bare `return` when there was no PowerShell, so
on a Mac they reported a tick having asserted nothing — the shape this file
spends most of its effort removing, and it was hiding exactly the guarantee this
decision needed checked. They are about the tool path, not about a dialect, so
they now run against whatever shell the machine has; the one that is genuinely
Windows-only — a command line long enough for Windows to refuse, which POSIX
`ARG_MAX` does not — skips visibly instead.

**Verified live** on this Mac, through the real HTTP surface rather than in
tests: `/health` reporting bash where it used to report `powershell: null`;
`/exec` running `printf` with `中文字 · café · 🚀` intact and `exit 4`
propagated; both audit lines carrying `shell=bash`; `/skills` and
`/chat/preview` selecting the unix skill and excluding the PowerShell one;
`/desktop/monitors` enumerating the display through `capture.sh`; and Flow
refusing an absent shell before binding a tab.

**Not verified, and tracked rather than counted as done:** no picture has been
taken through `capture.sh` — only `monitors`, which reads no pixels. Taking one
means photographing the user's screen, and the panel-driven pass this belongs
with is already open as §0.1 P4. Flow has not been driven end to end on bash
either, for the ordinary reason: it needs a signed-in chat site.

### Amended 2026-08-26: the probe's deadline is twenty seconds, not five

"Measured, never inherited from the platform" is only as good as the
measurement, and the deadline on it decides whether a shell **exists** rather
than how fast it is. A candidate that does not answer in time is skipped, and a
descriptor whose candidates are all skipped resolves to `null` — so the tool
leaves the enum, `/health` reports PowerShell absent on a machine that plainly
has it, and the model is told it cannot run commands. All of that from one
slow start.

Five seconds is not much for what is being measured. `pwsh -NoProfile -Command
$PSVersionTable.PSVersion.Major` is a cold .NET start, and on Windows it runs
with an antivirus watching the image load and, on the first run after a boot,
with nothing in the file cache.

**The cost of raising it is bounded and rarely paid.** An absent binary throws
ENOENT at once and spends none of the deadline; only one that exists and hangs
does. So the worst case is a machine where a shell is installed and broken,
which delays one startup rather than producing a wrong answer for the life of
the process — and the wrong answer is the one that silently removes a
capability.


## D161
### A launcher that is not a PowerShell script

[D160](#d160) made the agent side run off Windows, and left the browser half
unreachable: the three steps that produce it — launch Chrome on a debug port,
load the extension over CDP, name the instance — live in `cdp/start-aida.ps1`.
`node agent/src/index.js` gave you a shell tool and nothing to point it at.
§15.0 said as much and said none was planned, which was true for about a day.

**Chosen:** `cdp/start-aida.sh`, with `start-aida-19222.sh`,
`start-aida-19223.sh` and `stop-aida.sh` at the root — the same shape as the
Windows set, a thin entry point over a shared implementation that sits with the
tooling it drives.

**The ordering is copied, not re-derived.** Dependencies, then the agent, then
Chrome, then `Extensions.loadUnpacked`, then naming and verification. Every step
in that sequence exists because skipping it produced a failure that looked like
something else, and none of those reasons is about Windows: `--load-extension`
is silently ignored on every platform, the extension still needs something to
pair with the moment its worker starts, and a name is still what routes relay
turns and decides which Chrome the Chat tab reads.

**Three deliberate differences, each a decision rather than an omission.**

*It never kills a browser.* The Windows script kills every Chrome on the machine
unless `-NoKill` is passed — a footgun its own help text warns about, and one
both entry points opt out of. There is no case where closing someone's browser
is the helpful thing to do, so the behaviour is absent rather than opt-out.

*Only the isolated profile.* The Windows script can sync a real Chrome profile
by parsing `Local State`. Both entry points ask for `Isolated` anyway, and a
copied profile arrives signed out regardless — App-Bound Encryption ties cookies
to the profile path ([D62](#d62)) — so this creates one persistent directory per
slot and then leaves it alone, which is what [D35](#d35) settled after
re-copying on every launch overwrote the login made inside it.

*The agent logs to a file rather than to a window of its own.* The Windows
version opens a visible console because its log is the only place several
failures show up at all, and that reasoning holds. The mechanism does not: the
macOS equivalent is `osascript` driving Terminal, which needs an Automation
permission prompt — a TCC dialog on a first run, which is the exact class of
failure a launcher exists to prevent — and Linux has no terminal that can be
assumed. So the log is a named file, its path and a `tail -f` for it are
printed, and `--foreground` runs the agent in the current terminal instead.

> **Amended 2026-08-22.** That difference had a consequence nobody wrote down:
> **the pairing code went into the file with everything else**, and it is the
> one line you need at the moment the launcher finishes. The agent generates it
> in memory with a ten-minute window and deliberately never writes it anywhere
> of its own, so the banner is the only place it appears — on Windows in a
> console you are looking at, here in a log you have not opened. Reported as
> "the pairing code is not showing on macOS", which is exactly what it was.
>
> The launcher now reads it back out of the banner and prints it, in both the
> path that starts an agent and the path that finds one already running — the
> second run of the script, where nothing starts and nothing used to print.
> Three things make the answer the live code rather than a plausible dead one:
> the log offset is recorded *before* the agent starts, only banners announcing
> **this port** are read, and the already-running path asks only when `/health`
> says the window is still `open`. When it is not, it says so and what to do
> instead, because an expired code typed into Setup fails with `pair_rejected`
> and looks like a broken pairing rather than an old one.
>
> Two attempts got this wrong first. Matching "eight uppercase characters alone
> on a line" printed `REQUIRED` out of a log as a pairing code; the bare code is
> now anchored on the `and enter:` line above it, and checked against the
> generator's alphabet, which omits I, L, O and U — so no English word can be
> one. And bounding by log offset alone still read a *newer* banner belonging to
> another port: found live, an agent up on 8787 with an expired window and the
> newest banner in its log announcing 8788.
>
> Unlike the PowerShell launcher, this one can be **run** from a test: the
> reader is lifted out of the script and executed against fixture logs
> ([D139](#d139)), including both banner shapes, the false positive, and the
> wrong-port banner.

**No `.bat` counterpart is needed and that is the whole reason those exist.**
[D61](#d61) added `start-aida-19222.bat` because a fresh Windows install refuses
to run an unsigned `.ps1`, and "change your machine's execution policy" is a poor
first instruction from a tool whose purpose is running local commands. A `.sh`
has no such gate; it needs an executable bit, which git records.

### The bug it shipped with for twenty minutes

`( cd "$ROOT" && nohup node … >>"$LOG" 2>&1 & echo $! > pid )`

`&` binds looser than `&&`, so that backgrounds the **whole list** and the
redirection applies to the `node` alone. The subshell running the list keeps the
launcher's own stdout, and it *waits* for node rather than exiting — so the
launcher's stdout stays open for as long as the agent lives.

Nothing hangs in a terminal, because nothing is waiting for EOF there. Pipe it
into anything at all and the launcher appears never to finish, minutes after it
has printed `=== ready ===`: `| tail`, `| tee`, a CI step, `$(…)`. It was found
exactly that way, and the first look was at the wrong end — the agent was up,
the extension was loaded, the tracing run with `--no-agent` completed cleanly,
and only the process tree showed `node` still parented to the script.

The fix is `exec` inside a subshell that is itself backgrounded, with all three
descriptors redirected: nothing extra is left holding anything, `$!` is
genuinely node's pid rather than a wrapper's, and `</dev/null` gives the agent
the same guarantee the shell runner gives a job — a process nobody is watching
must not be able to block on input.

**The general shape, worth keeping:** a background job inherits every descriptor
you did not redirect, and one of them is usually the pipe your caller is reading.
"It works when I run it" and "it works when something reads its output" are
different claims about a script that starts a daemon.

**Verified live on macOS**, driving the real launcher rather than reading it:
Chrome started on 19222 against a fresh persistent profile, the extension loaded
and reloaded on a second run, the instance named `19222c` with its CDP port
written beside it, the Setup page opened, the agent detached with PPID 1 and its
real pid in `.aida/agent.pid`, `/health` reporting `relayEnabled true` and
`shells: Bash (default bash)`, and `stop-aida.sh` stopping it and leaving the
browser running. The run that exposed the bug above is the piped one, and it now
completes.

**Not verified:** Linux. The Chrome candidates and the UA string have a branch
for it and nothing has run there. And `browsers` was `[]` throughout, because a
freshly side-loaded extension holds its worker behind Chrome's Keep/Remove
review prompt — the first-run step §15.1 already names, and the launcher says so
rather than reporting success.

## D162
### Skills are gated, not rationed; and the CDP skill catches up

P3 had been open since 2026-08-18 as "a decision about the budget, not a wait".
The decision is that the budget was the wrong instrument.

**What was actually happening**, measured by running the real `skillsFor` and
`composeSkills` rather than reading them:

| model | chosen | reached the prompt | dropped |
| --- | --- | --- | --- |
| LFM2.5-230M, tools | machine-facts-unix, browser-control | machine-facts-unix | **browser-control** |
| Luna 1.05M, tools | machine-facts-unix, browser-control | machine-facts-unix | **browser-control** |

`browser-control` reached **no model at all** — not the 230M one it is too big
for, and not the 1,050,000-token one it was written for. The skill was on disk,
enabled, applicable, and absent, and the only place that showed was Overview's
`trimmedSkills`.

**Chosen:** a skill a model cannot use is **refused**, with a reason. A skill it
can use is not trimmed to make room for one it cannot.

- `requires` on the manifest — the same fields as `auto`, always a conjunction —
  checked in `skillsFor` beside `shells` and `providers`, which are the same
  kind of statement: facts about where a skill can land.
- `SKILL_CHAR_BUDGET` goes from 6,000 to 64,000 and stops deciding anything. It
  is now what it should always have been: a guard against a folder someone has
  filled with fifty skills. Trimming and its warning stay, because if it is ever
  hit again that must be visible.

**Why `requires` is not just `auto` with `match: "all"`.** `candidates` is
seeded from `config.skills.<surface>` and `autoApplies` only ever *adds* to it —
so a floor expressed as `auto` is not a floor, it is a suggestion that anyone
naming the skill in config silently overrides. `auto` answers "turn me on
without being asked"; `requires` answers "I cannot work below this". They are
different questions about the same fields, which is why they share a predicate
and differ only in what an empty clause means: `auto: {}` enables nothing,
because auto-enabling on no requirement means auto-enabling everywhere;
`requires: {}` passes, because a skill that has stated no requirement has not
stated one. `requires` takes no `match` at all — "meet either of my
requirements" is not a thing anybody means.

**And the floor `browser-control` already had was inert.** It declared
`{ match: "any", minContextTokens: 1000000, requiresTools: true }`, and `any`
OR's them, so tools alone admitted it. Measured: `true` for a 230M local model,
and `true` for a 1M model with **no tools at all** — a skill entirely about
calling a tool, offered to something that cannot call one. A floor OR'd with
anything is not a floor.

### The trap under it: a floor measured against a model card

`composeSystem` built its capability from
`provider.contextTokens ?? provider.meta?.contextTokens`, and a local provider
exposes the window AIDA actually opens as **`contextSize`**, putting only the
*card's* number on `meta`. [D75](#d75) separates those two deliberately and they
are far apart:

| model | card `contextTokens` | allocated `contextSize` |
| --- | --- | --- |
| lfm2.5-230m | 128,000 | 32,768 |
| minicpm5-1b | 131,072 | 16,384 |
| qwen3.5-0.8b | **262,144** | **32,768** |

Qwen3.5 is the one that bites: against a 200,000 floor its card *clears* and its
real window does not, so a model running in 32k would have been handed a skill
written for a 1M one. It would also have looked right, because the hosted models
the floor exists for report the same number either way — the failure is visible
only on a provider where the two disagree.

**The test for it passed at first, for the wrong reason.** The floor was set
above *both* numbers, so reverting the fix changed nothing and the test went
green either way — the exact shape [D139](#d139) warns about, an assertion
satisfied by the code written to satisfy it. Rebuilt around Qwen3.5's real
numbers against the shipped 200,000 floor, and then checked to fail with the fix
reverted, which is the only thing that makes it a test.

### The CDP skill catches up

`browser-control` was written when `cdp.mjs` had three subcommands. It has five,
and the skill had never been told. It grows from 5,444 to 10,170 characters,
which the old budget could not have carried — the two halves of this entry are
one problem, which is why they are one entry.

Added: **`network`**, with its four flags, that each run is a fresh watch
retaining nothing so it must be running *while* the interesting thing happens,
that it reaches **service workers where `eval` cannot** — which is how AIDA's
own bridge gets watched — and the three words in its summary that mean something
specific: **open** is not missing, **canceled** is not failed, and a redirect
closes the hop it replaces.

Added: **`storage`** in full, per [D159](#d159)'s amendment — every flag
including `--all`, the host rule, both output shapes, and the `#HttpOnly_`
prefix and expiry-`0` conventions that are the only reason the jar works with
curl. The skill says to redirect a cookie jar to a file, which is not a
restriction but what the flag is for: the advisory line goes to stderr, so the
redirect stays clean.

Added: three traps, none of which announce themselves. `eval` has a **20-second**
CDP timeout. An **unknown subcommand prints usage and exits 0**, so a
misspelling is silent and reads as a refusal rather than a typo. `--seconds 0`
means "until interrupted", which a model cannot do, so it blocks until the 300s
runner kills it and the summary is lost.

**Verified live**, running each command as the skill spells it against the real
browser on 19222: `targets` listing the service worker; `eval` returning
`"AIDA — Setup"`; `cdp.mjs targests` printing usage and **exiting 0**;
`network background.js --filter 127.0.0.1 --seconds 3` producing its header,
filter note and summary; and `storage … --cookies --netscape > jar.txt` putting
the two-line header in the file and the advisory on stderr.

And through the agent: `/chat/preview` on `lfm2.5-230m` returns
`skills: ["machine-facts-unix"]` with `trimmedSkills: []` — absent because it
was refused, not because it did not fit, which is the whole of this decision in
one field.

---

## D163
### A session keeps every line it ever held; compaction is a record, not a deletion

Compaction did `messages.length = 0` and saved that. The summary was the whole
of what survived, on screen and on disk — so a conversation compacted once could
never be read back, branched from before the cut, or summarised again from the
source. Nothing recorded *which* lines a summary stood for either: a paragraph
with no provenance, appended to the paragraph before it.

**Chosen:** the transcript is an **archive**, append-only, and what a turn sends
is derived from it.

| | |
| --- | --- |
| **Every line has an id** | `m-<uuid>`, minted by the panel — it is what creates messages, and the agent holds no conversation state. **Internal**: it exists so a compaction can name the lines it covers, and it is never drawn |
| **Each compaction is a group** | `{ id, at, covers: [line ids], previous: <compact id or null>, summary, provider, model }`, appended to `session.compactions` and chained through `previous` |
| **The live portion** | `liveView()` — the lines no compaction covers, under the newest summary. One derivation, used by the request, the compact button, Overview and the log alike |
| **On screen** | the compacted result, then whatever has been said since. The lines behind it are one "Show earlier" away rather than gone |

**The previous summary is an input, not something to append to.** The group
records `previous` because compaction #2 is given #1's *result* along with the
new lines: `/chat/compact` takes an optional `summary`, puts it at the head of
the transcript under its own label, and is told to carry its facts forward
rather than describe it. So the new summary supersedes the old one. The
concatenating that was there before — "compacting twice must not throw away what
the first pass kept" — existed only because the summariser could not see the
first pass; stacking paragraphs was the workaround, and the workaround is what
made each one a description of the one before.

**`shortMemory` stays the working copy.** It is the same text as the newest
group's summary and it is what rides in the system prompt, editable under
Memory. The group keeps what the model actually wrote; an edit corrects what the
*next* compaction inherits without rewriting the record. Two fields, and neither
is a guess at the other.

**Branch cuts by id.** An index was right while the array *was* the
conversation. It is now a position in an archive trimmed from the front at 2,000
messages, and a button holding a stale one cuts somewhere else in silence. A
branch carries the compact groups whose lines it actually holds — a group half
inside the cut would be a summary standing for messages that are also sitting
there in full.

**A group whose lines have been trimmed away is still valid.** `covers` is a
record of what was summarised, not a set of live references, and the front-trim
at `MAX_MESSAGES` does not try to keep the two in step. That is the case where
the summary is the only thing left of those lines, which is the whole reason to
have written the group down.

Verified live against a running agent: a four-message session compacted to cover
two of them still holds all four on disk, with the group naming `m-1, m-2` and
`shortMemory` carrying the summary. The lifted `liveView` and
`compactionBoundaries` are run in the suite rather than matched as source
([D139](#d139)), because a derivation this central asserted by its spelling is
one satisfied by the code written to satisfy it.

---

## D164
### A turn keeps its working, condensed as it happens, and sends it

Two failures with one cause. `forWire` mapped every message to
`{ role, content }`, so the reasoning and the commands a turn recorded were
stripped at the wire: a model that ran `node --version` in turn 3 had, in turn
4, only whatever prose it happened to write about it — and ran it again. The
same strip meant `/chat/compact` never saw a command either, so a summary could
say the assistant checked something and not what came back. That is
[D155](#d155)'s phrase about reopened turns — *the answers with the working
removed* — happening to the wire and to compaction.

**Chosen:** each piece is condensed **as it streams back**, and the condensed
evidence goes out with the turn.

| piece | condensed | when |
| --- | --- | --- |
| reasoning | head + tail, 4,000 characters | when the block ends — the model starts answering, or reaches for a shell |
| the call | `command` and `purpose` **whole** | when it is made. It is short, and it *is* the record of what was done |
| the output | head + tail, 4,000 characters, with the cut stated | when the process exits |

Condensing at each return rather than at save time is what makes a turn cut by
a dropped connection keep what it had; `storableRuns` still condenses on the way
to disk, as the backstop for a call that never exited. A model call per piece
was never a candidate — three or more round trips per round, mid-turn, is not a
thing to add to a turn. It is mechanical.

**Head and tail, not the tail alone.** The old rule kept the last 4,000
characters, on the reasoning that the end says what happened. It does — and the
head says what the command was *doing*, which on a build log is the only line
naming the target. Weighted two to one towards the end, which is where the old
rule was right. The note about what was cut counts **inside** the budget rather
than being added on top of it; otherwise every result is longer than the limit
by exactly the note, and condensing an already-condensed piece takes another
bite. Caught by the test that condenses twice and compares.

**The evidence rides in `content`.** Not a new field, not a new role. Every
adapter takes a string unchanged ([D132](#d132)); a role would need three
adapters to shape it three ways. The deciding reason is smaller and harder:
`validateTranscript` counts `contentChars(m.content)`, so evidence inside the
content is counted against the size limit automatically, where a sibling field
would ride to the vendor uncounted — [D147](#d147)'s finding, that a budget must
measure what is actually sent.

**Reasoning is not on the ordinary wire.** It goes to **compaction only**. A
turn's own reasoning is working the model already spent to produce its prose,
and replaying it every turn pays twice for the least reusable part of a reply; a
summariser deciding what a turn was *for* is the one reader worth the tokens.

**What this costs, said plainly.** A tool result is now paid for on every turn
until the next compaction, and the 90% line will be met sooner. That is the
trade — it is what stops a model re-running commands. And it extends
[D159](#d159)/[D162](#d162): a `cdp.mjs storage` export is session cookies, and
where it used to land in one tool result it is now replayed to the vendor on
every following turn, and kept on disk after a compaction rather than deleted by
one. Nothing here redacts tool output. Left as D162 left it — the user's
business, stated rather than discovered.

---

## D165
### Overview shows the parameters, resolved by the code that sends them

Overview called itself "the body that goes out" and showed no parameter of it:
no `max_tokens`, no reasoning effort, no thinking toggle, no temperature.

It could not have shown them honestly either. Every value was resolved inside
the request literal in `stream` — `max_tokens` a four-term expression,
`reasoning` and `chat_template_kwargs` behind a private `knobs()` — so a pane
would have had to restate the expressions, and a restatement drifts. That is
[D77](#d77)'s stale-effort divergence exactly, in the direction where the
request is right and only the display is wrong.

**Chosen:** each adapter exposes `describe()`, which resolves the parameters,
and `stream()` **reads it**. One resolution, two readers
([D76](#d76)). `/chat/preview` returns it as `parameters`; the panel draws it as
a labelled block above the body.

The house shape, as every adapter answers it: `model`, `maxOutputTokens`,
`stream`, `effort`, `thinking`, `temperature`, `contextSize` — a field named
even when it is null, because "no effort is sent" is an answer and a missing
line reads as a parameter nobody thought about. The tool count comes from the
route rather than the adapter: it is what *this* turn was narrowed to.

Three specifics worth keeping:

- **What is actually going on the wire.** An effort the model does not offer is
  dropped by `knobs()`, so `describe()` reports `null` rather than the stored
  setting — the pane says what the request carries, not what config holds.
- **`describe()` must not load a model.** `local.js`'s `stream()` opens with
  `ensureLoaded()`; a preview that did the same would put 700MB on the GPU
  because somebody looked at a pane. It reads the same config and catalogue
  values the load would and touches nothing — and the test asserts the function
  body cannot start doing so.
- **The block is above the body and outside its character count.** These are
  fields on the request, not text inside it; counting them would overstate what
  the conversation spends. A provider that does not answer gets "This provider
  does not report what it sends", because an unreported parameter must not read
  as an absent one ([D73](#d73)).

Asserted against a **recorded request** — the adapter's own body captured off a
faked `fetch` — rather than against a restatement of the expression, or the test
would be the bug ([D139](#d139)). Verified live: `/chat/preview` on
`lfm2.5-230m` returns `maxOutputTokens: 512`, `contextSize: 32768` — the window
AIDA opens, not the 128,000 on the card ([D75](#d75)) — and `tools: 1`.

## D166
### The transcript reads the markdown it is written in

A model answers in markdown whether or not anything reads it. The Chat panel
did not, so what was on screen was the *punctuation* of a format it was
refusing to render: `**` around every emphasis, a comparison table as a wall of
pipes, and a PowerShell block in the same face and colour as the sentence
above it. The one surface in AIDA whose whole job is to be read was the one
showing source.

**Chosen:** a renderer of its own, `extension/sidepanel/markdown.js`, in two
halves — `parseMarkdown`, a pure function of a string, and `renderMarkdown`,
which turns that tree into nodes. The split is what makes the grammar testable:
the tests for this codebase run in node, and a parser that reached for
`document` could only ever be tested through the browser.

**Nodes, never HTML, and the file is asserted to stay that way.** The text
being rendered was written by a model, and in Flow and Relay that model is
repeating what a web page or a peer told it — the standing rule that peer
output never goes through `innerHTML` ([D51](#d51)) is exactly this text. Every
character reaches the page as `textContent` or a text node, so `<script>` in an
answer is `<script>` on screen. Three consequences taken deliberately:

- **`href` is the only attribute a message reaches**, and `safeHref` stands
  there: an allowlist of `http`, `https` and `mailto`, refusing rather than
  repairing. Whitespace and control characters are stripped *before* the scheme
  is tested, because a tab inside `javascript:` is the oldest way past a test
  that reads the string as written. A refused link is drawn as its own label in plain
  text — nothing disappears, and there is nothing to click.
- **An image is a link, not a fetch.** `![](url)` in an answer is a request the
  panel would make on behalf of whoever wrote the url; that is a beacon with a
  picture in front of it. The alt text becomes the label.
- **Raw HTML is text**, and indented code blocks are not a block at all — four
  spaces is also how a list item continues, and models fence their code.

**Both halves of the conversation.** A question with a pasted fence in it is a
question with a fence in it. What stays plain is the panel's *own voice* — an
error, a note, "this turn ended before the reply was written" — because those
are sentences AIDA wrote about the conversation rather than part of it, and a
stray asterisk in an error must not change how the error reads.

**The source is kept beside the bubble**, in a `WeakMap` keyed by the node.
Rendering is lossy in the one direction that matters: `Copy` used to hand over
`bubble.textContent`, which after this change is the *prose* — a table
flattened into a run of words, a fence with its fence gone, a link with its
address dropped. Copy and Reply read the source; a `Source` control on each
turn swaps the bubble between the two, which is how you check a rendering you
suspect. A `WeakMap` rather than a `dataset` because this is a second copy of
text that can be 128,000 characters long ([D154](#d154)).

**Painted on a clock, not per token.** Markdown is parsed from the whole answer
each time, so a rebuild per token is quadratic — on a continued reply that is
tens of megabytes of parsing for one turn. Eight frames a second still reads as
typing, and every boundary that ends a bubble — a tool round, `done`, an error,
a dropped connection — paints it once more, so nothing depends on the last tick
landing. An unterminated fence is therefore read as code to the end of what has
arrived: mid-stream that is the ordinary state, and treating it as a paragraph
would make code flicker into prose and back on the token that closes it.

Two smaller things the panel's own shape forced. `.cursor::after` draws the
typing caret on the bubble, and a bubble whose children are now blocks puts
that caret on a line of its own beneath a finished-looking reply — so the rule
moves to the last child. And a table is given its own `overflow-x` scroller,
because the panel is 345px wide and the alternative to scrolling one table is a
sideways scrollbar on the whole conversation ([D91](#d91)).

Verified live in the user's browser, on a real streamed reply rather than a
fixture: a heading, bold, italic and an inline code chip, a two-column table, a
nested bulleted list, an ordered list, a blockquote, a rule, a fenced
`powershell` block labelled as one, and two links carrying
`target="_blank" rel="noopener noreferrer"` — with `scrollWidth === clientWidth`
on the document and the log, the caret computed on the last block and not the
bubble, `Source` round-tripping to the markdown that produced it and back, and
the whole conversation redrawing from disk when it was reopened.

## D167
### A tool run is a thing you can name, collapse, and reconnect to

A turn's tool evidence is the largest thing in a conversation and was the least
addressable. A run existed only as an anonymous entry in a message's `tools`
array: no id, so nothing could refer to it; no way to shrink it but to delete
the turn around it; and no link back to the job that produced it, so a command
still running when the panel closed was orphaned — the disconnect note said as
much, and saying so was all anyone could do.

"Long" turned out to mean two different things, and they need different
answers. **Long in time** is a command that runs for minutes; **long in
rounds** is a turn that runs eight hundred commands. Both were unhandled, and
one of them was quietly breaking the record.

**Chosen:** a run gets an id, minted where it first exists and carried
unchanged through every save; a compaction record grows a `kind`; and a
collapsed run **names the record that describes it**, in the session file,
beside the run itself.

The link is written on the run — `compactId` — rather than as a `covers` array
on the record, and only in that direction. Three reasons, and the third is the
one that decided it:

- It travels with the thing it describes. A branch that carries a turn carries
  its runs' pointers; no trim can leave a record naming runs that are not there.
- It is the only direction anything reads. Every caller arrives holding a
  message and asks about its runs, never the reverse — `compactionBoundaries`,
  the one function that maps records to positions, skips run records entirely.
  A reverse array was a second encoding of one link with nothing keeping the
  two in step.
- One lookup, by id. `forWire` indexes the records once and reads
  `run.compactId`; the scan-per-run it replaced was the shape that stops
  working at exactly the scale collapsing exists for.

`covers` stays on the record as well, naming the runs it stands for. The two
are written together and read apart: the pointer is what every reader follows,
and the array is the audit half — it keeps a record legible on its own, and a
session file checkable from either end.

**The id is minted in `runFor`, not in `condenseRun`.** `recordTurn` rewrites
the turn's message at every round boundary, so an id generated on the way to
disk would be a different id on every save and a group covering the previous
one would point at nothing a moment later. The agent's `jobId` rides beside it.

**`kind: 'transcript' | 'run'`**, said by the record rather than read off the
`m-`/`t-` prefixes in `covers` — those exist to be told apart by eye, and a
derivation that works by eye is not one to branch on. Absent is `transcript`,
so every group written before this is already correct. Only a transcript group
can be `liveView().summary`: a run group's summary is one line about one
command, and taking it as the session's short-term memory would make a note
about `node --version` the thing the conversation remembers.

### Long in rounds

Three separate things broke at scale, and the first was the worst.

- **`TOOLS_PER_MESSAGE` was 100, and it was a cliff rather than a bound.** A
  turn that ran its 101st command failed `PATCH /sessions/:id` outright, so
  every save from there on was refused and the record froze at round 100 while
  the turn went on working. `saveTranscript` returned quietly on a rejected
  save, so nothing said so. The cap is 2,000 now — above the turns this panel
  is for rather than in the middle of them — and **a rejected save is said out
  loud**, which is the half that matters: a conversation you believe is being
  written down and is not is worse than one that admits it.
- **One record covers many runs, and speaks once.** Collapsing eight hundred
  commands one at a time would be eight hundred model calls producing eight
  hundred lines — a wall of text standing in for a wall of text. A turn's runs
  are described together, in one call, and `withEvidence` emits one
  `[ran, compacted, N commands]` block per *group* rather than per run.
- **A turn draws `RUNS_DRAWN` cards, not all of them.** The transcript's window
  limits how many *messages* are drawn; a turn of eight hundred rounds is one
  message, and it built eight hundred cards before the panel answered. The rest
  are counted and offered — never quietly dropped, the same rule "Show earlier"
  follows.

### Long in time

`GET /exec/:id/stream` already replays a job's buffer before forwarding
anything new, so attaching late shows the whole run rather than the remainder.
What was missing was on the panel's side, and it was the same lesson twice:

- **A run is written down when it starts, not when it ends.** `recordTurn` ran
  at round boundaries, so a panel reloaded during a two-minute command took its
  whole context with it — the one run worth reconnecting to was the one run
  never stored. Found live: the reload produced a session file with the
  finished runs in it and no trace of the running one.
- On reopening, a run with a `jobId` and no status is asked after once. Still
  going, and the card comes back to life and finishes. Finished while nobody
  watched, and the record is completed from the job. Gone, and the card says
  so — a finished job is swept after thirty minutes and an agent restart
  forgets all of them, so "the agent no longer has this job" is an ordinary
  answer, not a failure. A job still *running* is never swept, which is exactly
  the case this exists for.

### The description

Written by the summariser rather than composed from `purpose`, because the two
say different things: `purpose` is intent — "check the node version" — and what
survives being collapsed has to be the outcome — "node v22.14.0". A separate
route from `/chat/compact` for exactly that reason; asked to "summarise this
command" a model describes the command, which the transcript already says in
the line above. The model call itself is shared with compaction, so the
deadline, the lowest reasoning effort, the discard-on-timeout rule and the
thought-but-wrote-nothing diagnosis exist once.

Collapsing is manual, per card or per turn. Nothing collapses on its own: this
throws away what the model can see, and doing that unasked is not a decision to
take on someone's behalf.

Two things fixed on the way past, both found by looking rather than by testing.
**Overview was showing `m.content` straight off the message** — not what a turn
sends, which is the prose *and* the evidence folded into it — so it reported a
request a fraction of the real size, and a collapsed run looked identical to
one still carried whole. It goes through `forWire` now. And **`/chat/compact`
interpolated `${m.content}`**, so a turn carrying an image compacted as
`User: [object Object]` and its words were lost from the summary; `flatten` was
imported into that file and unused.

The collapsed card is sized by the column, not by what the model quoted. A
description is full of the things that do not wrap — paths, versions, ids — and
a Windows path is the worst of them: no spaces, no hyphens, and a backslash is
not a break opportunity, so one held the summary rigid at 458px inside a 315px
column while `overflow-x: hidden` quietly clipped the result. `align-self:
stretch` on the card and `overflow-wrap: anywhere` on the text, measured at
345px. A batch's notes keep their line breaks, because one note per fact is
narrower and more readable than the paragraph they collapse into.

Two defects found by pressing the button rather than by testing, both the same
mistake. **The live run and the stored run are different objects**:
`storableRuns` builds fresh ones through `condenseRun`, so a `compactId`
written onto the run in `toolRuns` landed on nothing that is ever saved, and
the record it named was orphaned the moment the turn was written down. The
controls take the run from `messages[turnIndex].tools` now, and are attached
*after* `recordTurn` has put it there. And **a second press wrote a second
record** — a double click, or a control redrawn while the first call was still
in flight — moving the runs onto it and leaving the first pointed at by
nothing; a run that already names a record is no longer described again.

Verified live, end to end: an 800-run turn saving (`200`, all 800 stored, where
it was a `400` before); a three-command turn collapsing in one gesture into one
group and one `[ran, compacted, 3 commands]` block, with Overview's count
dropping accordingly; a 40-run turn drawing 12 cards and offering the other 28;
and a 70-second command surviving a panel reload — reattached, filling with the
output produced while the panel was gone, finishing, and written to disk.


## D168
### A second rail, down the other edge, going to the answer

The rail of your own prompts ([D107](#d107), [D113](#d113)) answers *where is
the thing I asked*. It has never answered the other half of the same question:
*where is what came back*. Scrolling for an answer means scrolling to the
question above it and then reading forward past the reasoning and the commands
— which, since a turn can now carry hundreds of runs ([D167](#d167)), is a
long way forward.

**Chosen:** a second rail down the left edge, one dot per answer, drawn by the
same code as the first — and its dots go to **the answer**, not to the top of
the turn that produced it.

That last part is the decision. A question is one short block, so its dot goes
to the question and centring it is right. An answer is a header, then the
reasoning, then however many commands it took, and only *then* what it found.
Landing on the top of that is landing on the work. Measured on a real
conversation: the dot for a seven-command turn puts the answer at the top of
the scroller with the turn's own top 4,487px above it — the whole of the
evidence is behind you, one scroll up if you want it, which is the same trade
a collapsed run makes.

And it is centred only when it fits. A page-long answer centred opens with its
first line already scrolled past, so anything taller than the scroller is
scrolled to its start instead. For a prompt that case essentially never
happens; for an answer it is ordinary.

**One machinery, drawn twice.** The fitting, the three-state colouring and the
pinned selection are subtle enough — two of them are trap-table rows in their
own right — that a second copy would drift from this one inside a month. So
`RAILS` is two descriptors over one `renderRail`/`paintRail`, and what differs
is four fields: which elements are stops, where a dot goes, which side the
balloon opens on, and what an empty one is called. The selection and its pin
moved onto the descriptor, because the two rails answer different questions and
a click in one says nothing about the other.

**A bubble with no words in it is not a stop.** Live, an assistant turn's first
bubble exists before the model has said anything into it, and when the model
goes straight to a command it may never say anything into it at all — measured
on a two-turn conversation, both turns had one. A dot for that is a dot that
goes to a blank line. So the AIDA rail's stops are assistant turns whose bubble
has text, which means the last answer only becomes a stop once it is written:
`finish()` draws the rails one more time, because every other redraw in a turn
happens before the reply exists.

**The stops are kept, not re-derived.** `paintRail` used to re-query the DOM,
which was safe while the set could only change at a redraw. It cannot be any
more: what counts as a stop changes *mid-stream*, as an empty bubble fills, and
a paint that re-queried would colour dot *i* by whatever is now stop *i* and
shift every mark in the rail by one. The list the dots were built from is held
on the descriptor and painted from there.

Verified live at 345px, the width it ships at. A 64-message conversation draws
31 dots on the left against 32 assistant turns — the one skipped is the blank
one — with no horizontal overflow and the left rail's balloon opening
rightwards over the transcript, unclipped, for the reason nothing in this
column is positioned ([D113](#d113)). Two real turns sent through the panel:
`node --version` → "Node.js version: v24.19.0." and an OS question →
"This machine is running Microsoft Windows 11 Pro.", both arriving as dots
labelled with the answer, and clicking one putting that answer on screen with
the dot filled while the other rail's mark stayed clear.


## D169
### Every 4xx and 5xx is asked again, and a failed turn can be asked again by hand

A chat turn had exactly one retry in it: a 429. Everything else failed on the
first try.

That would be a defensible position if it had been the position. It was not.
`retryableStatus()` classified 408, 409, 429 and every 5xx as retryable,
`call()` stamped `retryable: true` onto the error, the route forwarded it and
the panel received it — **and no layer branched on it.** A flag four layers
carried and none of them read is not a design; it is a comment with a type.

What it cost was the ordinary case. Cloudflare stands in front of most hosted
providers and fails in three ways, all of which landed badly:

- **520–527/530**, an HTML error page. The old `trim()` cut it to 300
  characters, which for a Cloudflare document is
  `<!DOCTYPE html><html lang="en-US"><head><title>` and nothing else — a slab
  of markup in the transcript where the reason should be.
- **A challenge served as `200 text/html`.** `parseSSE` finds no `data:` frames,
  `round()` yielded nothing, and the turn ended with `(no content returned)`:
  no error, no reason, and nothing to distinguish it from a model that chose
  to say nothing.
- **A 403 challenge**, which is the status a genuine "this key lacks access"
  also uses.

**Chosen:** retry every 4xx and 5xx before the first token, with no exceptions
— and give the panel a Retry control for the failures that cannot be retried
transparently.

**Rejected:** the narrow version, gateway and transport errors only. It sounds
more careful and it is not, because it needs a list of the statuses that
"cannot change" and that list is wrong at both ends. A 403 is permanent from a
vendor and a passing challenge from Cloudflare. A 404 is permanent for a bad
model id and a routing blip on a gateway that has not finished deploying. The
boundary is not a property of the status; it is a property of who sent it, and
that is not knowable from the number.

**The short ladder is what makes "no exceptions" affordable.** A 429 is a
window the server described and is worth `[15s, 30s]`. Anything else has no
window to wait for, so it gets `[400ms, 2s]` — two orders of magnitude apart.
Three attempts at that costs 2.4 seconds, which is the whole price of retrying
a key that will never be accepted, and a price worth paying to have one rule
instead of a list. `Retry-After` still beats both ladders: a 503 that sends one
knows something we do not.

**Two events, not one.** A 502 announced as `rate_limited` would put a sentence
on screen that is untrue about what happened, and the panel would have no way
to tell a limit that will pass from a gateway that is broken. So `retrying`
carries the status, the attempt and the provider's own words, and the countdown
reads `Provider error 502 — retrying in 2s (attempt 2)` with the full message
on hover.

**A page is not a stream.** Two guards in `round()`: a content type that is
present and clearly not a stream is a failure with the page's own words, and a
stream that yielded no frames at all is `empty_response`. Both retryable. This
is the fix for the worst of the three Cloudflare shapes — the one that produced
no error at all.

**A readable line out of any body.** `describeHttpError` reads JSON first
(`error.message`, `message`, a bare `error` string), then an HTML `<title>` —
which is not a heuristic, because Cloudflare puts the whole answer there,
spelled `api.example.com | 522: Connection timed out` — and falls back to
stripping tags. The status is prefixed unless the body already carries it,
since "HTTP 522: … | 522: …" reads as a bug in the panel rather than an error
from the provider.

**And the panel can ask again.** `ask()` was six hundred lines that began by
pushing a message, so re-running a turn was impossible: calling it again
appended a second copy of the question the first one had failed on. Split at
the line where the message is already drawn, everything after it is `runTurn()`
— and because the payload is built from `forWire(liveView().tail)` *at the
moment it is sent*, entering it a second time re-asks the question already
sitting at the end of the conversation. No duplicate is possible; that is a
property of where the payload is read, not of the button.

Offered only when the conversation ends with a question of yours. That is every
pre-token failure and every exhausted ladder. A turn that broke *after* saying
something has recorded that half, so the conversation ends with a partial reply
instead — retrying there would either duplicate it or throw away work already
on screen, and neither is what a control called "Try again" should do.

The Anthropic adapter joined the same mechanism: `maxRetries: 0` on the client,
because the SDK's own two retries were invisible, on a schedule of their own,
and meant the two adapters behaved differently with nothing saying so.

Verified live at 345px against a stub that fails on demand. Two 502s then a
real reply: the countdown showed both attempts and the turn completed. A
Cloudflare 522 on every attempt: three requests, then
`flaky.local | 522: Connection timed out` — no markup, no doubled status — and
a Try again beside it; pressing it with the provider healthy completed the turn
and left **one** copy of the question in the session file. A `200 text/html`
challenge: `The provider answered with a page rather than a reply: Just a
moment...` rather than an empty bubble. An empty event-stream:
`The provider returned an empty reply.`

**Known, and deliberately left:** a failed turn's question is in `messages` but
not on disk, because `recordTurn()` writes nothing when there is no prose and
nothing else saves on the way in. Retry works for as long as the panel stays
open and the question is gone after a reload. Also unchanged: a turn has no
wall-clock or idle deadline, so a provider that accepts the connection and then
goes silent still hangs until the socket dies, with Stop the only exit.


## D170
### A dot for the end of the transcript, room where the working stops, and an Overview you can read

Four changes to the reading surfaces, and one of them moved a rule that had
been right until it was not.

**The rails end in a dot that is not a message.** Each rail already marked
every question and every answer; neither marked *the end*, which is the one
place a reader wants most often and the only one a rail could not reach — the
last dot is the last message, and below it sit the reply still being written,
the tool cards, the notes and the errors. So both rails now finish with a ring
under a small gap: same size, same target, deliberately not a disc, because it
does not stand for something said. It lights when the foot of the transcript is
already on screen, which is the question every other dot answers, asked about a
different thing.

On **both** rails rather than shared between them. The rails are two columns
and your hand is already in one of them; a single control on the other side is
one you have to cross the transcript to reach.

**And the rule for showing a rail moved from turns to contents.** It used to be
`stops.length < 2` — one dot is not a rail, it points at the only thing there
is. True while every dot was a message; false the moment one of them is the
end. The first replacement was `log.querySelector('.turn')`, and *that* was
wrong too, which the panel said out loud within a minute of being asked:
opening a conversation whose every message is behind a compaction gave a
summary, a Show-earlier control, a scrollbar — and no `.turn` at all, so both
rails went blank beside a transcript you could plainly scroll. The test is now
whether the log has anything in it that is not the placeholder. **A rule about
what is on screen has to be asked of what is on screen**, not of the one kind
of element that usually stands for it.

**A tool card is tighter, and the answer is set apart from it.** An answer that
took six commands is six cards stacked over one paragraph, and at `11px 12px`
with an `8px` inner gap the working outweighed the finding by a distance that
had nothing to do with which of the two you came to read. `7px 9px` and `6px`;
the collapsed one-line form goes to `5px 7px`, since a line should cost about
what a line costs. The card keeps its border, its fill and its command box —
the room came out of the padding rather than out of anything that says what it
is.

The gap is the other half of it. A turn is a flex column on a `3px` gap, which
is right between two cards — they are one sequence and they read as one — and
wrong between the last card and the reply the whole sequence was for: three
pixels made the answer look like a seventh card. `9px` more, on the bubble
rather than on the cards, so it appears exactly once, at the join.

**Overview renders the markdown it is about to send.** The pane existed to
answer "what exactly goes out" and answered it in one monospace block, which is
also the form in which a skill's tables, headings and fences are hardest to
judge. Now it opens rendered and Source is one click away, in that order
because the question you arrive with is what the model will be reading. Source
remains the authority and its bytes are unchanged.

Two things that are not obvious about how it is built. The switch is a repaint,
not a reload: the system half of a preview costs a round trip to the agent, and
paying it again to draw the same text a second way would make a view toggle
cost what a model change costs. And the rendered view is composed from the same
`blocks` array the source string is joined from, rather than parsed back out of
it — splitting on `── label ──` would break on the first message that quoted
one, which is any message about this pane. The parameters stay monospace in
both views: they are fields on the request, not prose in it, and
`temperature: 0.7` rendered as a paragraph is a line pretending to be a
sentence.

**The browser skill keeps what it downloads.** A rule, not a mechanism —
nothing in the agent was deleting anything, and the only `rmSync` on the shell
path removes a stdout-capture directory in the OS temp. What was missing was
the instruction: a file the user asked for belongs to the user, not to the
command that produced it, and the conversation's own folder is meant to
accumulate — the next command can use what the last one left, and the user can
open it after the conversation is over.

Verified live at 345px against a 28-turn conversation with 87 tool cards: both
rails 15 dots ending in a ring, `4px` above it; from the top of a 55,617px
transcript one press landed at the foot with the dot lit and the ring at
`rgb(162,157,148)`, and at the top it is dark at `rgb(50,47,43)`. Card padding
measured `7px 9px` on a `6px` gap, the collapsed form `5px 7px`, and the join
between the last run and the answer `12px`. Overview opened rendered with 452
markdown elements across 30 labelled blocks and 404,718 characters, switched to
`── parameters ──` and back, and nothing in it exceeded the 302px pane. The two
ends of the rail rule were checked as well: a conversation with every message
compacted draws two children, no turns, and one end dot on each rail; an empty
one draws neither.


## D171
### Setup can open the panel as a page, at an address it asks for rather than knows

The panel runs perfectly well as an ordinary tab, and nothing in the product
said so. The toolbar icon gives you the docked strip; the strip has a **Dock**
button for putting it back; the full-page address existed and was written down
nowhere, so reaching it meant knowing that `chrome-extension://<id>/` is a
thing and finding the id in `chrome://extensions`. One button on Setup, in the
card that says whether the agent is answering — because "it works, now where is
it" is the next question.

**The address is asked for, never written down.** `chrome.runtime.getURL()`,
not a literal. The id in `chrome-extension://<id>/…` belongs to one install: an
unpacked extension takes a new one whenever its key changes, and this project
loads unpacked into two browsers. A hardcoded address would point at nothing,
or — worse, and silently — at whatever else now holds that id. A test pins it:
no 32-character id appears in either file.

**A tab already showing the panel is brought forward, not joined by a second.**
Two copies are two live ports to the agent and two views of one conversation,
and the second one is the one you would then be typing into — which is not the
one your work is in. `chrome.tabs.query({ url })` finds it, and the focus is
two calls rather than one: making a tab active in a window you are not looking
at moves nothing you can see, so the window is raised too.

The address is also printed beside the button, which is the part that survives
the button. It can be copied, bookmarked, or typed into the other browser.

Verified live in the browser at hand. With no panel tab open, one press left
exactly one, titled AIDA with its log and both rails; with one already open, a
second press left the count at one and said *"Brought the open panel to the
front."* The address shown matched `chrome.runtime.getURL` exactly, and the
button fits the 520px Setup column at 153px with nothing overflowing.


## D172
### Reasoning belongs to the round that did it

Reported as *"before run command, thinking is missing"*, and it was.

There was one reasoning block per **turn**. `think` was created at the first
`thinking` event, appended to at every one after it, and folded shut the moment
the first answer began — and it was never cleared. So a turn that thought,
ran a command, thought again and ran a second one put *all* of that reasoning
into the first round's element: an element sitting above the previous answer,
usually collapsed, and by then several screens up. The round that produced the
second command showed nothing at all in front of it.

Measured before touching anything, on a real turn against a real model:

```
0  turn user
1  turn assistant  THINK open:851        <- every round's reasoning, here
2  tool            CMD Get-Date
3  turn assistant                        <- round 2 reasoned; nothing shown
4  tool            CMD node --version
5  turn assistant
```

The block grew 440 → 640 → 851 characters across three rounds without moving.

**Chosen:** a round's reasoning is retired when the round is. `continueTurn`
banks the block's text, renames its summary, folds it and sets `think` to
`null`; the next `thinking` event therefore builds a fresh block against the
turn being written *now* — which is the turn the next command will appear
under. Same trace after:

```
1  turn assistant  THINK shut:451        <- the reasoning for row 2
2  tool            CMD Get-CimInstance Win32_OperatingSystem …
3  turn assistant
4  tool            CMD Get-CimInstance Win32_LogicalDisk …
5  turn assistant  THINK shut:439        <- the reasoning for the answer
```

**The record had to stop being a single accumulating string.** `keepThinking`
read `think.body.textContent` and condensed *that*, which worked only because
one element held everything. With a block per round it would have kept the last
round and dropped the rest. So finished rounds go into a `thoughts` array and
the kept text is composed from `[...thoughts, the block still being written]`,
joined by a blank line — the live block deliberately *not* banked there,
because `keepThinking` runs several times per round (at the first answer, at
each tool call, and again at every save) and a pass banked on each call would
be counted once per call. The stored field is still one string, so nothing
downstream of it changes: 451 + 439 + 2 = 892 characters on disk, both passes,
separated.

Two things this also fixes, neither of them the reported symptom. Rounds used
to be glued with **no separator at all** — one stored blob read
`…before making any changes.**Executing a movie search**`, two distinct passes
run together mid-sentence. And `KEPT_THINKING_CHARS` is 4,000 for the merged
whole, which a four-round turn on disk had already hit exactly: the cap was
cutting the middle out of reasoning that only looked like one long thought
because it had been concatenated.

**What this does not change: a reopened turn still shows one merged block.**
`renderMessage` draws all of a message's rounds as a single turn with all its
cards, and `m.thinking` is one string on the message — so on a reread the
working is correct and complete but sits at the top rather than beside the
command it produced. Putting it per-command means a field on the *run* record,
which reaches `condenseRun`, `storableRuns`, the collapse machinery, the
session validator and `withEvidence` — a schema change rather than a fix, and
not one to make in passing. Listed rather than made in passing.

The test lifts `keepThinking` out and runs it, because what matters about it is
arithmetic no source match can check: called four times across two rounds, it
has to have counted each pass exactly once. Confirmed to fail without the fix.

## D173
### A chat turn is a thing the agent owns, not a thing a request does

`POST /chat` used to *be* the turn. The agentic loop ran inside the handler,
read `stream.closed` at four points and passed `stream.signal` to the provider,
so a closed side panel, a collected MV3 worker and a pressed Stop button were
one event with one meaning.

That was right when a turn was a question and an answer. It is wrong for the
runs [PLAN.md](PLAN.md) §17.7 is about, where walking away is the ordinary case.

**Chosen:** the loop moves to a registry entry driven fire-and-forget, the way
`flow.js` drives `loop(run)`. The HTTP response becomes an observer.

`ctx.turns`, never `ctx.jobs` — a turn's tool calls each become one of those,
and one key for both makes "which id is this" unanswerable in an audit line.
Ids are `n-`. Routes live under `/chat/turns/` rather than `/chat/:id`, so an
express param can never match `/chat/preview` or `/chat/compact`.

**`shell/jobs.js` was the pattern to copy, not the module to extend.** What
transferred: id plus Map plus snapshot, the create/start split that lets a
client attach before output, buffer-and-emitter, and `awaitX` helpers that
resolve immediately when already terminal. What did not: every field on a shell
job is shell-specific, and its `kill` is a process handle where a turn's is an
`AbortController` around an async loop. The closer precedent was `flow.js`.

**Two things were more than a move.** The turn accumulates what it *said* — the
old handler kept `textChars`, a count, so the assistant's prose existed only as
bytes already written to a socket, and a turn that outlives its client has to be
able to say what it said. And the `break` that sat between collecting tool
results and pushing them into `conversation` is fixed: a turn cut mid-round
threw away results for commands that had already run and would have asked the
next round without them. Nothing reported it, because the turn was ending
anyway.

The sweep collects on **terminal state**, not on a timestamp. `jobs.js` sweeps
on `finishedAt`, which leaks anything reaching a terminal path without stamping
one. A running turn is never swept, whatever its age.

Shipped with behaviour deliberately unchanged — the request's abort was wired to
the turn's controller — so the whole of `chat.test.js` passed untouched. That
was the proof it was a relocation rather than a rewrite.

## D174
### A disconnect means a reader left; Stop says stop by name

The flip, and the one that had to be earned rather than taken.

**Stop had to come first.** The panel's Stop button *was* `port.disconnect()` —
one event with two meanings — and it is the only circuit breaker on a loop with
no round cap ([D126](#d126)). Inverting the disconnect rule without giving Stop
another way to speak would have removed the brake. It calls
`POST /chat/turns/:id/stop` and disconnects after; the disconnect alone would
merely detach a reader from a turn that carried on.

**Attach follows Flow's route shape, not `exec`'s.** `exec/:id/stream` replays a
job's whole event buffer because a shell job is capped at 256 KB. A turn's is
not — a reply may run to 128,000 characters and a long run emits an output frame
per chunk of every command. So the turn keeps *derived* state and one snapshot
frame carries it. That removes the problem rather than capping it.

**The cost, taken deliberately and against advice:** there is no detached
deadline. A turn runs until it finishes or is stopped, so a hosted model keeps
billing with nobody attached. `chat_finished` records `attached` so a turn that
ended with no reader is answerable afterwards.

`chat.test.js` carried the old rule as an assertion — *"a closed client must
stop the upstream stream, not keep billing"* — and is rewritten to the new one,
joined by two others: that a turn stopped by route still stops the provider, and
that a detached tool loop carries on and can still be stopped.

## D175
### A turn writes into the conversation it started in

The corruption fix, shipped on its own with the session picker still disabled.

`saveTranscript` read the module-level `session` and `messages` when its 600ms
debounce *fired* — 600ms after the thing being saved, which is ample time to
have opened another conversation. A turn recording a round would then PATCH its
assistant message into whatever was now on screen, permanently, with nothing to
say it had. Nothing had hit it only because the picker was locked while a turn
was in flight.

**Chosen:** a turn captures its conversation when it starts and writes only
there. The default is still the conversation on screen, which is what every
caller outside a turn means.

`messages` and `compactions` are **replaced rather than emptied**, which is what
makes capturing work at all: cleared in place, the array a running turn holds
and the one the newly-opened conversation fills are the same object.

With that true, the lock came off. Opening another conversation **detaches**
rather than stops — `port.disconnect()` says this reader is leaving, and Stop
asks the turn to end. A conversation with a turn running is marked in the picker
and cannot be deleted; the mark matters because a turn working in a conversation
you are not looking at is otherwise invisible, which is the silent-stop shape
one level up.

**Picking a turn up needed a name for the message it writes.** Without one a
second panel minted a fresh id and appended, leaving one reply as two assistant
messages, the first empty. The panel mints it before the turn starts and sends
it; the agent names it back on the snapshot. That field was added in
[D173](#d173) and left unused, and the gap only showed when a turn was actually
picked up.

Three bugs here were found by *running* it, and none of them by reading it:

- **A reopened panel never attached at all.** The attach lived only at the end
  of `openSession`, and `loadSessions` opens a conversation only when it is not
  already current — so on a reopened panel, whose stored session is current,
  nothing reached it. The picker drew its dot the whole time, which is what made
  it look like it had worked.
- **The answer went missing.** The panel is what writes a conversation to disk,
  so a turn that finished with no reader left its prose on the agent and an
  assistant message with *empty content* in the session file — a shape
  [D157](#d157) makes legal, which is why nothing complained. Attaching to a
  lately-finished turn costs one frame and reconciles it.
- **`messageId` was dropped in transit.** `chat()` names its body fields
  explicitly, so adding it to the payload and not the body silently lost it.
  `flow-ui.test.js`'s *"the session id survives every hop"* caught it — the test
  doing exactly the job it was written for.

## D176
### A command waiting on a person parks the turn until one is there

The one carve-out from [D174](#d174). A turn may work unattended for as long as
it likes; it may never run a command that needed a human while nobody is there
to be that human.

**Chosen:** a pending approval with no reader parks the turn, and coming back
asks again.

**Rejected: denying, which is what it used to do.** `shell-tool.js` denied on
client abort, and that was correct while a disconnect *was* the turn ending —
denying was simply how the turn died. Now it would reach the model as "the user
declined" about a command no user ever saw, and the model would rewrite a
command nobody refused. That is [D53](#d53)'s treadmill from a new direction.

**Rejected: running it within the policy ceiling.** `approve` means a human says
yes. Running commands *because* nobody is watching is precisely what that mode
exists to prevent, and a user who wants unattended execution has `auto` to say
so.

Nothing is armed while parked: `jobs.create` decides and `jobs.start` spawns, so
a job awaiting approval has never been started. Pausing its timer is what stops
the five-minute deadline auto-denying a command nobody has been shown.

The question is put again on return rather than left as a card drawn before you
walked away — the reader coming back is not the one who left. Scoped to the
turn's own jobs, because chat and Flow share one registry and a chat panel
closing must not freeze a Flow run's approval.

## D177
### The agent holds the machine awake itself

`chrome.power` needs a browser. A turn that outlives Chrome has none, so a run
left going overnight was slept underneath with nothing on its record to say so —
the same failure as everything else this week, one level lower.

**Chosen:** one child process per hold, on all three platforms. macOS
`caffeinate -s`, Linux `systemd-inhibit --what=idle:sleep`, Windows
`SetThreadExecutionState`.

**A living process rather than a flag, and that is the safety property**: kill
the agent and the child goes with it, so nothing can leak a permanent hold on
somebody's machine.

**System, never display** — keeping a machine up is what an unattended run
needs; keeping the screen lit all night is a far more intrusive thing to do to
somebody's hardware, and `power.js` made the same call.

Counted, and by name: two turns may want it at once and the first to finish must
not free it under the other, while a holder that asks twice is still one holder —
which is what makes it safe to call from a loop. Taken on a timer at fifteen
seconds, matching the SSE heartbeat, so a question answered in three seconds
never touches the power state.

**The Windows arm was proved rather than assumed.** There is no non-P/Invoke
route to `SetThreadExecutionState`, and P/Invoke in a PowerShell script is
exactly what [D135](#d135) had to strip out of `capture.ps1` after Defender
matched it as `HackTool:PowerShell/EmpireGetScreenshot.B`. That was a
*screenshot* signature and this is not a screenshot — so it was run for real, on
Windows 10 with real-time protection confirmed on, and it holds. The script
exits 1 when the API returns 0, which is what makes "still running" mean "the
call succeeded" rather than "it is sitting in a loop having held nothing".

Either way the turn records `keepAwake` with a reason, so a run that stopped at
3am is answerable. That record follows the release too — leaving the value from
when the hold was taken made a finished turn read as still holding the machine,
which is how somebody ends up hunting a leak that is not there.


## D173
### What a turn costs is not what it occupies, and a third rail for the commands

Two requests, and the first turned out to be about a number nobody was keeping.

**The line above the composer moved once per reply.** Usage arrives on `done`,
so until a model had answered the line read `— / 1,050,000 tokens` however much
had been typed — and the figure is most useful *before* you commit to a turn,
which is the whole reason it sits where it does. There was also no cumulative
total anywhere, and `used` is not one: the transcript is resent every turn, so
that number is *occupancy*, and it goes **down** after a compaction.

#### Nothing in this project could count a token

Grepped for it before designing anything: no tokenizer, no chars-per-token
constant, and `/chat/preview` returns the system text, the skills and the
parameters with no count at all. Overview reports **characters**. Every token
figure on screen came from the provider's own `usage`.

So the honest coverage was decided first, and it is uneven in an awkward way:

| provider | counted at send? | reports what it spent? |
| --- | --- | --- |
| local (`node-llama-cpp`) | **yes, exactly** — the model's own vocabulary | no `in`/`out` at all |
| openai-compat (OpenRouter, Agnes) | **no** — the dialect has no counting endpoint | yes, `prompt_tokens`/`completion_tokens` |

Each kind of provider can do exactly the half the other cannot. **`null` is a
real answer** from `/chat/count`, and the common one — with a `why` beside it,
so the panel can tell "cannot be counted" from "not loaded yet". An estimate
returned from a route called `count` would be a guess wearing a measurement's
name, and on screen the two are indistinguishable. A provider that cannot be
counted leaves the line saying exactly what it said before.

**Counting must not load a model.** `describe`'s rule, for the same reason: a
number on a line above the composer is not worth 700MB onto a GPU. A model that
is not resident answers `null`, which is why the first turn after switching
model is never counted and every one after it is.

#### `done` is withheld on every round that made a tool call

Found while working out where a cumulative total would come from, and it makes
the obvious implementation wrong. The route holds back `done` until the loop
ends, so the client is *not* told the turn is complete midway through a tool
call — right, and it means `usage` is the **last round's**. A five-round turn
reported round five; the four before it were invisible to everybody. Summing
what the panel receives would therefore have undercounted every agentic turn in
the conversation.

So the agent sums across rounds itself and sends `spend` alongside `usage`.
They answer different questions and the names now say so:

- **`usage`** — the last round's. How full the window is. Falls after a compaction.
- **`spend`** — every round of the turn added up. What it cost. Only ever rises.

`spend` carries `in`/`out` for a hosted vendor and `moved` for a local runtime —
how far its sequence advanced, which is the same fact there and the only exact
one available: the session is persistent, so nothing already in the sequence is
processed twice and there is no re-sent history to subtract back out. A provider
that reports neither gets **no `spend` field at all** rather than a zero, and the
panel then draws no total. Zero is a measurement, and nobody took it.

**The total is derived, not counted.** `spend` rides on each message; the
cumulative figure is a sum over the **archive** ([D163](#d163)) rather than over
what a turn sends. A running counter on the session would have to be corrected
on reload, on branch and on compaction, and the correction is the thing that
gets forgotten. Summing the archive gets all three for nothing — and a branch
inherits exactly the spend of the lines it copied.

#### A third rail, for the commands of the exchange you are reading

The other two columns span the whole conversation and never change shape. This
one is **scoped to one exchange on purpose**: a turn that ran forty commands is
a screenful of cards you cannot navigate, and a column holding every command in
the conversation would be a thousand dots answering a question nobody asked. So
the subject follows the reader while the answers rail beside it stays put, which
is what makes the pair legible — one column says where you are in the
conversation, the other says where you are inside the turn.

**The boundary is the user turn, and it had to be.** The two layouts are quite
different: while a turn runs, each round appends its own assistant turn with the
cards *between* them; a reopened conversation draws the whole reply as one turn
with every card *inside* it. Anchored on the assistant turn, the same scroll
position would show one round live and a whole answer on a reread. A question
to the next question is the only boundary that means the same thing in both.

Four decisions worth naming:

- **Answers outermost, commands against the log.** Outside-in, widest scope to
  narrowest: the answers rail is about the whole conversation and holds still
  while you scroll; the commands rail is about the one exchange in front of
  you and changes as you move. The moving column sits nearer the text it is
  moving with, and the steady one frames both.
- **The column stays when the exchange has no commands.** 16px reserved always.
  One that came and went would re-wrap every line in the transcript as you
  scrolled past a plain answer.
- **Squares, not circles.** [D107](#d107)'s rule — same control, different
  halves, and the *side* is the difference — held while there were two rails. It
  stops holding with two on the left. These dots stand for commands inside one
  exchange rather than for messages across the conversation, and the column
  empties and refills as you scroll; a reader who notices they are not round has
  learned the true thing about them.
- **No end dot.** It means "the newest line in the conversation", and this column
  is about one exchange — usually not the last one. A dot at its foot would jump
  you out of the very thing the column describes, and take the column with it.

Redrawn on a frame and only when the anchor actually changes. `renderRail`
replaces the column's children, so redrawing on every scroll event would drop
the balloon under the pointer and the filled dot marking where you are — which
is the one thing scrolling a long run is for.

#### Verified live

At 345px: three columns of 16px at x=15, 31 and 315 with the log at 268px and
no page overflow; scrolling a 40,913px transcript, the commands column read 12
dots over the exchanges that ran commands and 0 over those that did not, holding
its 16px and its 268px log either way, while the answers rail stayed at 10
throughout.

The counting, on MiniCPM5-1B, is three states in order:

```
after warm-up   171 / 16,384 tokens · 1% ·  171 spent
+0.15s          459 / 16,384 tokens · 3% ·  171 spent   ← counted at send
+5.63s          742 / 16,384 tokens · 5% ·  742 spent   ← the reply lands
```

The middle line is the point: the request was counted a seventh of a second
after Send and five seconds before the model reported anything, and the total
beside it did **not** move — nothing had been spent yet. On disk,
`spend: {"in":0,"out":0,"moved":942,"rounds":1}` then `moved: 36`, totalling the
978 the line showed.

#### The hosted half took two more findings

It could not be run at first — OpenRouter answered `HTTP 403: Key limit
exceeded`, the account rather than the code, though the error line and its Try
again control both behaved. With credit it ran, and was wrong twice.

**Nothing ever asked for the usage.** In this dialect a streamed response
carries `usage: null` on every chunk unless the request sends
`stream_options: { include_usage: true }`; the count then arrives on a final
chunk with an empty `choices`, which the parser already handled. The adapter
sent `stream: true` and never opted in, so a turn was charged for and reported
nothing. Sent to every server on the dialect rather than gated per provider: a
server that rejects an unknown field answers 400 on the first turn, which is
loud and immediate, where a flag defaulting to off for anything unlisted
reports no spend silently and forever — and silence is the failure being fixed.

**And the same round-counting bug, one layer down.** This adapter *owns its
own tool loop* — a `tool_calls` reply is answered inside it rather than handed
back — so the route's loop runs exactly once for it and has nothing to add up.
The first live run proved it: a two-command turn made **three** requests and
stored `{ in: 3167, out: 33, rounds: 1 }`. So the adapter accumulates across
its own requests, continuations included — an answer that met the output cap
and was asked to carry on is one answer on screen and two requests on the bill
— and reports `turnPrompt`/`turnCompletion`/`turnCalls` beside the last
request's own figures. The route prefers those where they exist, and *must*:
an adapter's total already includes its last request, so reading both would
count that one twice.

The same turn, before and after:

```
before   3,200 / 1,050,000 tokens · 0% · 3,200 spent   {in:3167, out:33,  rounds:1}
after    3,201 / 1,050,000 tokens · 0% · 9,512 spent   {in:9303, out:209, rounds:3}
```

Occupancy barely moved, which is right — it is the last request's prompt either
way. The cost nearly trebled, and the 6,312 tokens between the two readings
were being paid for and reported to nobody.


### Amended 2026-08-26: the dots read the working, and the answer ends the turn

**A dot says why, not what.** The commands rail labelled each dot with its
command, which the card under it already shows verbatim — so the balloon
repeated the destination and added nothing. It reads the reasoning that produced
the command instead, falling back to the command where a round reached for the
shell without reasoning first. Findable because of [D172](#d172): each round now
reasons in a block of its own, drawn in the turn that round created, directly
above the card it produced.

**A merged block is nobody's in particular.** On a reread the record still keeps
one `thinking` string per message, so `renderMessage` draws one block above
every card in the turn. Handing it to each dot put *the same paragraph on all of
them* — measured on a real conversation, four dots reading
`**Searching for the latest movie** I need to respond to…` and no way to tell
which command was which. That is strictly worse than the commands it replaced,
so a shared block names a dot only where the turn ran a single command; with
more than one, the dots go back to the commands. The reread is therefore the
weaker view until a run record keeps its own reasoning, which is the follow-up
this entry already lists.

**The scope counts as an ancestor.** The first attempt tested for a block
*inside* a preceding element before testing whether the element *was* one, and
`block.querySelector('.thinking div')` called on the block itself still matches
the block's own body — the scope element counts as an ancestor for a descendant
combinator. So the merged block reached the first card of a reread and no other:
one labelled dot among three, which reads as a broken rail rather than as a
limit of the record. Order the cheap identity test before the descendant search.

**And the answer is the last thing in a turn again.** `collapseTurnControl` was
appended to the log at `done`, which put it *below* the reply — so a turn that
ran two commands ended with a control about the working rather than with the
finding. `drawRuns` had always drawn it before the bubble on a reread; the live
path now agrees, and falls back to the log's end only where the trailing empty
bubble was removed and there is no answer for it to sit above.

Verified live: a two-command turn on Luna now ends
`… [tool] node --version · [tool-collapse] Collapse 2 commands · [turn assistant] the answer`,
where the last two were the other way round. On a stored four-exchange
conversation the dots read commands throughout, as they must while the record
merges the working; the per-round branch is exercised by
`agent/test/rail-labels.test.js`, which lifts `reasoningFor` and runs it against
a hand-built tree — a model that both reasons and calls a tool in the same round
is provider behaviour rather than something a test can arrange, and the one to
hand does not. That file reproduces the ancestor bug: with the two checks in the
wrong order, its merged-block case fails exactly as the browser did.

---

## D178
### A fourth model source: a subscription signed into, not configured

The Models view had three sources — Web, Local, API — split because what you
*do* with each differs. **Subs** is the fourth: a subscription you sign into,
whose models and remaining quota come back from the provider rather than sitting
in `config.json`. The first is **Antigravity**, Google's IDE, whose CloudCode
backend the IDE reaches with a Google OAuth token.

**Scope, stated so it is not mistaken for unfinished work:** this build is
auth + models + quota. You connect, the tab lists the models the subscription
exposes and draws live quota bars, and that is all — a Subs model is **shown,
not selectable**. *(Amended by [D179](#d179), 2026-08-27: they are now selectable
and answer turns.)* Wiring one into Chat means a streaming provider adapter
(`streamGenerateContent`, SSE, the tool shape), which reads the same `auth.js`
token and `api.js` model list this build already has, and is deliberately a
separate change.

**Rewritten in the agent, not shelled out.** A full reference and a working
shell client exist at `ai-workspace/`; that stays the reference document. The
API is Node in the house shape (`subs/antigravity/auth.js` + `api.js`, a
`subs/store.js`, a `routes/subs.js`), so nothing depends on a path outside the
repo, on `python3`, or on parsing an interactive script's coloured stdout.

**The credential is treated as `keys.js` treats a key.** What a subscription
leaves behind is an OAuth **refresh token**, not an API key — so it lives in
`.aida/subs/<id>.json`, `0600`, mode on the open, and is **never** returned to
the extension or written to `config.json`. The access token it mints is held in
memory only and refreshed a minute before expiry; a stolen file can be
refreshed, which the file already allowed, but not replayed as a live token.

**Two traps the reference walked into, each now a decision:**

- *The binary holds more than one client id.* The reference extracts the OAuth
  client with `strings | grep …googleusercontent.com | head -1`; run against the
  real 130 MB language-server binary that first match is `884354919052-…`, a
  **different** Google client the sign-in flow rejects — the desktop client the
  flow needs is `1071006060591-…`. So the client id/secret are known constants
  (config-overridable), not scraped blind on a keystroke (the scrape also costs
  ~16 s).
- *The User-Agent must match a real install or the backend filters the request,*
  and the refusal reads like a broken token. So it is derived at runtime from
  the installed IDE's `Info.plist` version and `process.arch`
  (`antigravity/2.5.5 darwin/x64` here), memoised, with a known-good fallback.

**The callback rides on the agent's own port.** A Google desktop client accepts
any loopback redirect, so `redirect_uri` points at
`http://127.0.0.1:<agentPort>/subs/antigravity/callback` — a route mounted in
the **public** zone beside `/health` and `/pair`, because Google's redirect
carries no bearer token — rather than standing up the reference's transient
`python3` listener on 8085. Everything the panel calls is authed like the rest
of the API. Sign-in is not complete until the callback lands, so the panel opens
the consent URL in the user's own browser and **polls `/subs`** until
`connected` flips — the shape the launcher already uses against `/health`.

**Failure is a state, not a blank.** A disconnected subscription answers `409
not_connected` (the panel draws Connect), a revoked refresh token answers `401`
(sign in again), and a backend refusal is the 5xx it is — three distinct
outcomes rather than one empty list. A quota failure does not wipe a model list
that already rendered.

The tab is a list of collapsibles built so a second subscription is a new
`built: true` descriptor, not a rewrite; the placeholders (Copilot, Cursor) are
data, disabled, present only so the tab says what is coming.

Verified live on the agent: `/subs` lists Antigravity plus the placeholders,
`/subs/antigravity/login` returns a consent URL whose `redirect_uri` is the
agent's own callback with all three scopes and `prompt=consent`, the callback
answers a bad code without a token, and models/quota refuse a disconnected
subscription with 409. The Google calls themselves are covered by unit tests
with a stubbed `fetch` against recorded shapes ([D139](#d139)) — the panel-side
sign-in, which opens a real browser, is the one leg left to a human. One local
find that would have shipped looking correct: `loadSubs` wrote `card.open`, and
`flow-ui.test.js` counts every `card.open =` in the panel because an unrelated
one is how the Flow policy card's fold last sprang open — so the write became a
`setAttribute`, and the guard stands.

---

## D179
### A subscription's models are picked into the Chat dropdown, and it answers turns

[D178](#d178) left a Subs model *shown, not selectable* — the deferred half was
the adapter that makes one answer a turn. This is that half, plus the control
that decides which of a subscription's models are worth putting in front of you.

**Antigravity is a provider now**, built by the registry like any other, so its
models share the one Chat dropdown behind the same context line and Overview
with no special case above the provider layer. It is seeded unconditionally in
`createContext` — listed whether or not it is signed in — and everything about
its usability is read **live from the subs store** through getters: `connected`,
and which models are ticked. So connecting on the Subs tab makes its models
appear in the picker with no restart and no registry rebuild, and signing out
removes them the same way. When it is signed out or nothing is ticked, its
`models` getter is empty and it contributes nothing to the dropdown rather than
an option pointing at a null model — which meant teaching `chatChoices` that a
provider with no resolved model is not an option.

**A checkbox per model, and signing in shows them all.** The Subs tab draws a
tick-box beside each available model; the ticked set is the subscription's
`models`, stored beside its credential (`setSubModels`), and the provider offers
exactly those. The checkboxes are for *narrowing* a list that is there, not
building one from nothing — so a connection that has never chosen **defaults to
every model** (written on the first models read, and on the OAuth callback for a
fresh sign-in), which is what makes "sign in and the models are in the dropdown"
literally true. A connection a person deliberately empties **stays** empty, which
is why absence is told apart from `[]` (`hasSubSelection`). Ticking is debounced
and refreshes `/providers`, so a change reaches Chat the moment it saves; an
active model later un-ticked falls back to the first still-ticked one. The
selection is per-connection: a re-authorisation preserves it, a sign-out takes
it with the token.

*(This reverses D179's first cut, which defaulted to none and left the dropdown
empty until a box was ticked — reported as "didn't show antigravity model in
dropdown". The checkbox stayed; the default flipped.)*

*(Amended 2026-09-04: **every model** became **the model the subscription is
for**. "Not empty" and "all of them" were being treated as the same
requirement, and they are not — a picker that opens with 28 rows is a list to
search rather than a choice to make. A `defaultModels` on the registry
descriptor names it, `['gemini-3.8-flash-high']` for Antigravity, and the other
27 stay a tick away. **Named rather than positional**: the backend's order is
discovery order, and "the first one" would hand a different default on a day it
reordered. A descriptor naming nothing, or naming a model this account cannot
see — renamed, or ungranted — falls back to the whole list, which is the old
behaviour kept for the one case it is right in: with the named default gone,
"here is everything" is honest, while an empty dropdown or an arbitrary first
row is not. This only decides a connection that has **never chosen** — an
existing sign-in keeps whatever is stored, because that is the same rule that
makes a deliberately emptied selection stay empty.)*

**Text only, and honest about it.** The backend speaks Gemini's
`generateContent`; the adapter maps the house message shape to it (`assistant`→
`model`, a `systemInstruction` block, thoughts split from text into `thinking`
events) and reports usage. `supportsTools` is **false** — the Gemini tool
dialect is its own piece of work — so the chat route offers it none rather than
handing it tools it would describe instead of call. It is non-streaming for now:
one POST, the whole reply, which the SSE layer's own 15s heartbeat ([D146](#d146))
covers so a long generation does not read as a dropped worker.

**Failure is an event, not a throw.** A turn to a signed-out subscription, an
un-ticked one, a revoked token, or a backend refusal (a quota exhaustion) each
yields a stated `error` event carrying the vendor's own message, which the panel
renders in the wrapping error bubble it already has — so "quota exhausted for
this model" reads as a sentence rather than running off the edge.

**Display corrections that came with it:** the subscription is kept out of
the API models list (it has no key and its own tab, even though it is
`!isLocal`), and a model name is shown **in full** on the Subs tab — the row
wraps rather than ellipsising, because a truncated id is one you cannot tell from
its neighbour (`…-flash-high` against `…-flash-low`); and the ~28-row list is
kept **compact** — tight row padding, so a full subscription does not turn the
tab into a scroll.

**The card says its state before it is read, 2026-09-03.** A **dot** after the
subscription's name — green signed in, grey not — because "is this connected?"
was a sentence to read at the far end of the row, and it is the question the tab
is opened to answer. Green means a *live connection*, so a subscription that
exists but is not built is grey like one that is signed out: "exists" and
"usable" are exactly the distinction the dot is there to draw. It **trails** the
name rather than leading it: a marker in front of the label would push every
title in the list off the same left edge the caret already sets, and the dot is
an annotation on the name rather than the next item in the row — which is why it
is pulled back off the summary's own gap.

**The state and the action swapped places.** The one control a subscription has
— Connect, or Sign out — is now in the header, reachable without opening the
card; the account it is signed in as moved into the body, where it has room to
wrap and is not competing with the title for one line — reading
`Connected · <account>`, the state and the account together, because the body
line is where a person looks to find out *which* account, and the dot answering
"connected?" in the header does not answer that one. The button is smaller
than a body button, because a full-height control on the title's line sets the
row height and dwarfs the name beside it. Two consequences that had to be
handled rather than discovered: a button inside a `<summary>` folds the card up
underneath the press unless the click stops propagating, and an error rendered
beside it would land on the title's line or inside a card the user has folded
shut — so failures go to the body, and the card opens to show them. The state
text keeps its `margin-left: auto` only while it is still a summary child, which
is the placeholder case.

**A quota can be re-read, 2026-09-04.** A **Refresh** button beside the state
line. The quota is the one thing on the card that goes stale on its own: the
models change when the backend adds one, but the quota is spent by every turn —
including turns spent from another window, or by a `/chat` call that never
touched this panel — so the bars were a reading from whenever the card happened
to be opened, and there was no way to take a new one short of collapsing the
card and reopening it. It refreshes the **quota alone**, into a box of its own:
re-reading the whole detail would also re-read the model selection, and a tick
is saved on a 400ms debounce, so a refresh pressed just after one would repaint
the checkboxes from the older stored set and undo it on screen. The box is
cleared only once the new answer is in hand, so the bars already drawn do not
blink through an empty gap for the length of a round trip — and cleared it is,
including on a failure, because a bar left standing under a failed read is a
number nobody measured. The quota sits **above** the model list, under the
button that re-reads it: what is left of the subscription is the fact the card
is opened for, while the checkboxes are a setting — changed once and scrolled
past — and with ~28 of them the bars were below the fold.

**The picker's three columns, corrected 2026-09-03.** An option now reads
`type · provider · vendor/model` — how the turn is paid for (`local`, `api`,
`subs`), whose connection carries it, and which model it is. Two of the three
were previously answering the same question: the vendor column was filled from
`entry.vendor`, which this adapter stamped `antigravity` on every model, so a
Claude model read `subs · antigravity · claude-sonnet-4-6` — the *reseller* in
the maker's slot. A subscription is not a vendor; it sells several houses'
models, and `vendorOf` now reads the maker from the model id by family prefix
(so `gemini-3.9-*` is Google the day it appears, with no edit) and answers
`null` where nothing knows — which the picker renders as the bare id rather than
a guess. The maker sits **with** the model as `google/gemini-3.8-flash-high`,
the form OpenRouter's ids already take, and an id that carries its vendor
already is not prefixed twice. A **local** provider has no middle column at all:
it carries one model and is named after it, so the slot would read
`qwen3.5-0.8b · unsloth/Qwen3.5-0.8B` — the same word twice, in two cases. Each row also carries its **context window** as the same
"`Xk ctx`" fact a hosted model like Luna shows, pushed to the right edge and
dimmed — the per-model `limits` D181 reads from the backend, now returned
alongside the model list so the tab can size a Subs model like its peers rather
than leaving it the one row with no window stated.

**The same window, where the turn is actually measured, 2026-09-04.** The chip
above put the number on the Subs *tab*; the Chat context bar still read
`— / —` for a subscription and drew nothing. The provider stated its window on
a provider-level `contextTokens` getter, and the panel reads it off the *picked
model's entry in the models list* (`usageOf`, `renderContextLimit`) and nowhere
else — the one shape a hosted provider has and this one did not. So each entry
in `get models()` now carries its own `contextTokens`, from the same stored
limits the chip draws from, `null` where the backend stated nothing. Two things
were dark because of it, not one: the `x / y tokens · z%` line, and **autocompact**
— which computes a share, and had no denominator to divide by, so a subscription
was the one provider that could fill its window without ever compacting. The
regression is guarded by lifting the panel's own `usageOf` and asking *it* for
the size, rather than asserting on the shape the provider emits: the bug was
precisely the two disagreeing about where the number lives.

**A shape the stub did not have, found live.** The real `fetchAvailableModels`
returns `models` (and levels of the sort hierarchy) as JSON **maps keyed by id**,
not arrays — which the reference's Python parser tolerates silently (iterating a
dict yields its keys) but a JS `for…of` throws on: "object is not iterable",
seen as *"Could not read models"* in the panel. Both parsers now coerce every
level (array → itself, map → its entries, a leaf paired with its key so a model
that exists only as a key is still found) and never throw; the worst case is an
empty list, and an empty parse logs the response's outline — keys and their
types, never the values — so the next unfamiliar shape is a log line rather than
a blank dropdown.

Verified: the adapter answers a turn end to end against a stubbed backend,
separating a `thought` part from the answer and reporting usage; a backend 429
becomes a wrappable error event; `setModel` refuses a model that is not ticked;
un-ticking the active model falls back; and, through the real app, ticking a
model via `PUT /subs/antigravity/models` makes it appear on `/providers` with
that model, and un-ticking removes it. The one leg left to a human is a real
turn through a live subscription — the token exchange and generation run against
Google, which a unit test stubs and this environment blocks. Recorded in
PLAN.md §0.2.

## D180
### Delete keeps the conversation; the word stays

Delete removed the session file. It was the only control in the Chat tab with
nothing behind it — no undo, no copy, nothing on disk afterwards — and it sits
two buttons from New, which is what you want most of the time. A confirmation is
a speed bump, not a safety net: it stops the misclick and does nothing about the
deliberate press you regret an hour later.

**Chosen:** the record is marked `hide: true` and kept. Everything said, every
compaction, the instruction and the memory all stay in
`.aida/sessions/<id>.json`.

**The wording deliberately does not follow the behaviour.** The button still
says Delete, the route is still `DELETE /sessions/:id`, and the dialog still
asks "Delete this conversation?". Softening it to "Hide" would invite the casual
click the confirmation exists to prevent — so the promise made is the strong one
and the thing done underneath is the safe one, which is a lie only in the
direction that cannot hurt anybody.

**Hidden is not addressable, not merely absent from the list.** Filtering
`list()` alone would leave a hidden conversation reachable by id, and the panel
remembers the last one it had open — so the next launch would quietly reopen the
thing just put away. One `visible()` gate is read by `get`, `update` and
`memoryFor` alike, which is what makes "hidden" mean the same to all of them.

**Rejected: a "Show hidden" toggle**, and with it the whole recovery surface.
The way back is to open the file and clear the flag, which takes an agent
restart to be seen because sessions are read from disk once at startup. That is
the entire cost of the feature: no second list to draw, no second delete to
write, and no question about what the *real* delete now means. A recovery path
that needs a text editor is one nobody uses by accident.

The dialog is where the truth is told, because it is the one place a person is
deciding: it says there is no way back from this panel **and** that nothing is
erased. A warning that overstates what happens is still a warning that is wrong,
and the old copy — "its messages go with it" — would have been exactly that.

The store method is named `hide`, against a route and a button that both say
delete. The layer that does the thing says what it does; the contract above it
keeps the word the user means. That is the same split `update` and `invalidPatch`
already make — the route owns the contract, the thing behind it owns its own
integrity.

## D181
### A subscription speaks the house dialect — tools, skills, and streaming

[D179](#d179) made Antigravity answer a turn. It answered in prose only: text
in, text out, no tools, and `supportsTools: false` written down as a deferral.
That flag turned out to gate more than commands.

**Chosen:** the Gemini dialect, in full, and it stops inside the adapter.
`functionDeclarations` out, `functionCall` back, `functionResponse` on the next
round — with the house tool shape staying Anthropic's, exactly as it is for
`openai-compat`.

**The model turn is replayed byte for byte, and that is the whole correctness of
it.** Gemini 3 signs its reasoning into `thoughtSignature`, and a continuation
that has lost it is refused. Measured rather than assumed, against the live
backend: echoing the parts unchanged answers 200 and the same request with the
signatures stripped answers **400** — a hard rejection, not a degradation. So
`done` carries `content` and `toContents` passes a model turn through untouched,
which is the same rule the Anthropic adapter already states about thinking
blocks. Adjacent text parts are deliberately not merged, because a part can
carry a signature as well as text.

**A result whose call cannot be named is sent as text**, never under a guessed
name. A wrong name is a 400 that loses the whole turn; text still carries the
output to the model. Where the backend names no call at all, a synthesised id
carries the name inside itself and is read back out — and is never offered back
as a reference, because inventing one is what this avoids.

**It streams now**, through `streamGenerateContent?alt=sse`. This was the only
adapter of the four that waited for a whole response and then said all of it at
once, which on a reasoning model is a minute of blank panel and, in a tool loop,
a minute per round. The SSE parser moved out of `openai-compat.js` into
`providers/sse.js` rather than being copied — the buffering is the substance of
it, and a second copy is a second place to lose a token.

**`supportsTools` was gating skills too, and that was the larger half.**
`skillsFor` reads it, so every tool-requiring skill was withheld — but turning
it on was not enough. `browser-control` also asks for 200,000 tokens of context,
and `capabilityChecks` counts a window it cannot read as unmet: **unknown is not
a pass**. Antigravity reported `null`, so a million-token model was being refused
skills a far smaller one gets.

The fix is to read the window rather than write it down. The backend states
`maxTokens` and `maxOutputTokens` per model in the same response the picker
already fetches, so `normaliseLimits` records them and the provider exposes
`contextTokens` — the model card's number, not `contextSize`, which means "the
window AIDA opens" and is a local provider's to decide ([D75](#d75)). A model
added next month arrives correctly sized with no edit here, which the
hand-maintained `api-catalog.js` cannot claim.

The same numbers fix a quieter thing: `maxOutputTokens` defaulted to 8,192,
which is not a conservative cap on this family but a truncated reply. Gemini 3
reasons on every turn and charges thinking to that same budget — a probe that
answered in 26 tokens spent 157 thinking — so the model's own ceiling is used
where it states one.

**Verified live 2026-08-26**, which closes the leg [D179](#d179) left open. A
real turn through the real route: `run_shell` called against the live backend,
the command run, exit 0, and the model answering from the output it got back.
The skills half with it — `/chat/preview` now offers Antigravity the same
`browser-control` it offers a hosted vendor, and the prompt grew from 441 to
3,262 tokens, which is the skill arriving.

## D182
### A tool loop condenses its own history while it is still running

A tool loop has no round cap by choice ([D126](#d126)) — *a model working
through a directory a file at a time is not malfunctioning at the ninth file*.
Nothing bounded what those rounds **weigh**. Each round appends two entries to
the in-flight conversation, and each result carries up to 24,000 characters of
command output (`MAX_RESULT_CHARS`). Twenty shell calls is ~480 KB, roughly
120,000 tokens, inside one turn.

**The panel's compaction structurally cannot reach this.** It fires on `done`
([D114](#d114)), and the route *withholds* `done` on every round that made a
tool call — so the one moment a long agentic run needs compacting is the moment
nothing is watching. A long run either filled the model's window mid-turn or hit
`MAX_CHARS`, and in both cases the first symptom was the turn failing.

**Chosen:** the five most recent results stay whole; everything older is
condensed to what its output established. The newest are the working set the
model is reasoning over now; older ones have already been read and acted on.

**Two constraints decided the shape, and both are measured rather than
cautious.** A model turn is replayed **byte for byte** — stripping Gemini's
`thoughtSignature` answers 400, not a degradation ([D181](#d181)) — and a result
is paired to its call by id, which Anthropic requires and the Gemini adapter
reads a `functionResponse` name from. So assistant turns are never rewritten,
reordered or dropped, and every result keeps its slot and its id. Only the text
inside a result changes.

That is why "one summary plus the last five" is delivered as five whole results
and a set of one-line digests rather than one merged message. Collapsing entries
would break the pairing and rewriting a model turn is a hard 400; the weight
saved is the same, and this is the version that is legal on the wire.

**Mechanical, not model-written.** `askForSummary` exists and would write better
prose, but it would put a whole request and its latency in front of every fifth
tool call, spend tokens against the window it is protecting, and add a failure
path inside a live turn. The seam is left so that upgrade is a later change.

`condense` is now the one rule in two places — the panel's copy ([D164](#d164))
and the agent's — because the panel cannot import from the agent. Rather than
describe the agreement, the test **lifts the panel's function and runs it**
against the agent's across nine cases including the boundary where the note's
own length decides the cut ([D139](#d139)). Two implementations of one rule that
drift are worse than either.

**Local is out of reach, and that is recorded rather than worked around.** The
local adapter calls `setChatHistory` once and then `prompt(..., { functions })`;
node-llama-cpp runs the whole tool loop inside that call against a persistent,
already-tokenised sequence. There is no array to rewrite, and rewriting
committed token positions is what a persistent sequence cannot do. It keeps the
24,000-character cap and the panel's between-turn compaction. The other three
adapters are covered: anthropic and antigravity through the route's loop,
`openai-compat` in its own, since that one answers a `tool_calls` reply itself
and the route never sees its rounds ([D173](#d173)).

**A bug the tests caught rather than the review:** `slice(0, n - keep)` with
fewer results than the keep threshold gives a *negative* end index, and
`slice(0, -2)` counts from the end instead of being empty — so a three-call turn
condensed its oldest result while still under the threshold. Found because the
test walks a loop round by round rather than checking one finished conversation,
which is the shape that reproduces how the route actually calls it.

## D183
### The Antigravity header names Go's platform, not Node's

The CloudCode backend requires a `User-Agent` and refuses a request without a
plausible one — 403 *the caller does not have permission*, which reads like a
dead credential rather than a bad header ([D178](#d178)). The one AIDA sent was
wrong on every machine that is not a Mac.

The builder read the version out of `/Applications/Antigravity IDE.app` and then
wrote `darwin` as a **literal**, with `process.arch` for the other half. On
Windows it produced `antigravity/2.5.5 darwin/x64` — a macOS build claimed by a
Windows process, at an architecture spelling no Antigravity release uses.

**The half that hid the bug is the arch.** `x64` is Node's word. The wire's word
is `amd64`, because the header is written by the language server, which is a Go
binary — the `x-goog-api-client: gl-go/1.28` sent beside it is Google's own "Go
client" token, and it is the tell. Confirmed three ways rather than assumed:
published captures show `antigravity/1.15.8 windows/amd64`,
`antigravity/1.104.0 darwin/arm64` and `antigravity/1.15.8 linux/amd64`; and the
shipped `language_server_windows_x64.exe` on this machine carries `windows/amd64`
as a literal, Go's own `GOOS/GOARCH` vocabulary, not `win32/x64`.

So the mapping is Go's, in both columns:

| `process.platform` | wire | `process.arch` | wire |
|---|---|---|---|
| `win32` | `windows` | `x64` | `amd64` |
| `darwin` | `darwin` | `arm64` | `arm64` |
| `linux` | `linux` | | |

**Two of the six spellings collide, which is the whole reason this survived.**
`darwin` and `arm64` are the same word in both tables, so on the Apple Silicon
Mac it was written on, the wrong table and the right one agree — and every check
that machine could make passed. The tests therefore fix each platform
explicitly; one that reads `process.platform` proves only the row the runner
happens to sit on.

**An unknown value claims a build that exists rather than being translated
honestly.** Antigravity ships darwin/linux × amd64/arm64 plus windows/amd64.
`freebsd` and `ppc64` have real Go names, but no Antigravity build wears them, so
they fall back to `linux` and `amd64` — the same reasoning the original arch
fallback had, applied to the platform column it was missing.

**The version lookup is cross-platform because the IDE is a VS Code fork.** On
every platform the truth is the Electron app's `resources/app/package.json`;
macOS additionally has the bundle `Info.plist`, which is still read first there
because it is what this build has always read and is known to work. Several
candidates per platform, first readable one wins — the Windows install root was
renamed from `…\Programs\Antigravity\` to `…\Programs\Antigravity IDE\`, and a
machine that upgraded through the rename can have either. Verified on this
Windows box against the real install: `antigravity/1.107.0 windows/amd64`, read
from `%LOCALAPPDATA%\Programs\Antigravity IDE\resources\app\package.json`.

**A version lookup cannot fail a request.** Every read is a candidate that
either answers or does not — a missing file, an unreadable one, a `package.json`
truncated mid-upgrade, a plist without the key. None of them throws, and no
install at all falls back to a known-good version string, because a machine with
no IDE installed is the *normal* case for AIDA: what was signed into is the
subscription, not the editor.

**Config can pin the whole header.** `subs.antigravity.userAgent` overrides it
outright and `ideVersion` overrides just the version, both bypassing the memo so
a config reload is not shadowed by whatever was computed first. That is the
escape hatch for the day the backend answers *this version of Antigravity is no
longer supported* — a documented failure mode of this header, and one more
refusal that reads like a bad token.

**Measured against the live backend, and the premise was half wrong.** The fix
was committed on the reasoning that the platform half is filtered. It is not:
`antigravity/1.107.0 windows/amd64` and `antigravity/1.107.0 darwin/x64` return
**byte-identical** responses. What the backend actually checks is that a
`User-Agent` is present and looks like Antigravity at all — absent or `curl/8.0.1`
is a **403** — and then it reads the **version**, which is the half nobody was
looking at.

**The version decides which models the subscription is offered.** `fetchAvailableModels`
against the live account, platform held constant:

| claimed version | models | newest tiers |
|---|---|---|
| `1.15.8`, `1.107.0`, `2.0.0`, `2.5.0` | 26 | 2 |
| `2.5.2` … `99.99.99` | 32 | 8 |

The cut is between `2.5.0` and `2.5.2`. The six that appear above it are
`gemini-3.7-flash-{low,medium,high}` and `gemini-3.8-flash-{low,medium,high}` —
and `gemini-3.8-flash-high` is the model this repo ships as its Antigravity
default. A malformed version reads as below the cut. Nothing above `2.5.2`
unlocks more, so this is a gate, not a ladder.

**So the fix, as first committed, was a regression.** Teaching the lookup to find
the real install replaced a claimed `2.5.5` with a detected `1.107.0` and took
the model list from 32 to 26 — including the configured default. The version in
this header is a **capability claim, not a description of the machine**, so it
is now floored: `claimedVersion()` takes whichever of the install and
`MIN_VERSION` is higher, comparing segments numerically because `1.107.0` beats
`1.15.8` and string order says otherwise. A newer IDE than the floor is still
claimed as itself, so an upgrade gets whatever it unlocks with no code change.
That `2.5.5` was already the constant here, sitting just above a cut nobody had
measured, is the tell that it was chosen by observation in the first place.

**Verified live** on Windows against the real account: `antigravity/2.5.5
windows/amd64`, 32 models, the default present. The platform half is now true
even though nothing currently checks it — the header is a claim about this
machine, and a claim that is false only stays harmless until the day it is read.


---

### The gateway's return leg, and why forwarding tools without it was worse than nothing

`/v1/messages` forwarded `model`, `max_tokens`, `temperature`, `tools`,
`system` and `effort` into the provider, and translated exactly two of the
contract's event types back out: `text` and `error`. The `for await` loop had no
branch for anything else, so `thinking`, `tool_use` and `done` fell through it
silently.

**Forwarding `tools` while dropping `tool_use` is the worst of the three
states.** With no tools forwarded, a model answers in prose and the turn is
merely limited. With both halves, it works. With only the first, the model is
told it has tools, calls one, and the client is handed a text-only stream ending
`stop_reason: end_turn` — a turn that did nothing, reported as a turn that
finished. Nothing errors, on either side. That is the shape of a bug that gets
diagnosed as the model being lazy.

Four things were fixed in the one loop, because they are all the same loop:

**Blocks are opened lazily, in the order the provider emits them.** A text block
was opened before the stream started, so every turn began with one whether or
not any text arrived — a reply that led with thinking, or that was a tool call
and no prose at all, shipped an empty text block for the client to render.
Indices are now assigned as blocks open, and each is closed before the next
opens.

**`tool_use` is one whole block.** [claude.js](agent/src/providers/claude.js)
hands over the input already parsed, so there is nothing to stream
incrementally: the block opens with `input: {}`, the arguments follow as a
single `input_json_delta`, and it closes. The empty `input` on the start frame
is not an omission — it is what the wire specifies, and a reader that trusted it
instead of the delta would call every tool with no arguments.

**`stop_reason` is derived, not copied.** A provider that runs its own tool loop
— codex.js does — finishes as `end_turn`, which is true of the provider and
wrong for the client, who is being handed a call to execute. Having relayed one
is the only reliable signal, so relaying a `tool_use` block sets `tool_use`
regardless of what the provider said. Everything else is passed through against
the wire's own list and falls back to `end_turn`; `aborted` is ours alone and
has no wire spelling.

**Usage is read rather than estimated.** `output_tokens` was
`Math.ceil(text.length / 4)` summed over the deltas, and `input_tokens` was the
`0` from `message_start` that nothing ever revised. Both real counts were
already on the `done` event and simply unread. Usage arrives in whichever
dialect the provider speaks — claude.js reports both pairs, everything else only
`prompt_tokens`/`completion_tokens` — so both are accepted, and cache counts are
passed through where they exist. A number that is guessed and a number that is
measured look identical downstream, which is the reason to stop guessing rather
than to guess better.

**Thinking is relayed only when the request asked for it.** The wire produces
thinking blocks solely under `thinking`, and several providers here reason
whether or not anyone requested it, so relaying unconditionally would send a
block type to clients with no reason to expect one. One caveat is known and
unfixed: the real API signs each thinking block, and these are unsigned, so a
client that returns them verbatim on the next turn is sending something upstream
may reject. Nothing here depends on it yet.

**Not done, and named rather than left to be discovered:** `/v1/responses` still
carries text only. Codex's own tool loop lives inside the adapter
([codex.js](agent/src/providers/codex.js) executes calls and feeds the results
back into its input list), so relaying through it needs a bypass — the client
owns the tools, runs them on the user's machine, and routing them through AIDA
would both duplicate the work and step around the client's approval flow. Its
input mapping also keeps only `role` plus the first text part, so the
`function_call_output` items a client sends back are discarded on the way in.

Covered by six tests against a stub provider: the arguments survive the relay
and belong to the tool block, prose and call are separate blocks and both close,
a relayed call overrides a provider's `end_turn`, a call-only turn opens no
empty text block, both usage dialects are read, thinking appears only when
enabled, and a turn that produced nothing still ships one block because readers
index into `content[0]`. **Not verified against a live Claude Code client** —
the stub proves the frames, not that anything consumes them.

---

### Effort is chosen beside the model, and a signed-out subscription is not a choice

Three changes to the same row, because they are the same decision: which model
answers, and how hard it thinks.

**A signed-out subscription was still being offered.** `currentModel()` falls
back to a hard-coded id when nothing is ticked — `claude-haiku-4-5-20251001`,
`gpt-5.6-turbo` — so a subscription with no stored credential still reported a
model, and the chat picker, which skips only `ok === false`, listed it. Picking
it produced `not_connected` on the first turn. The providers now publish
`connected`, the registry forwards it, and the picker drops any subscription
that answers `false`. Deliberately only the picker: the Subs tab still lists
every subscription, connected or not, because that tab is where you go to
connect one.

An api provider has no such field and must not be filtered by a question it
never answers, so the test is `connected === false` rather than falsy.

**Defaults moved to what the subscription is actually for.** Codex now ticks
`gpt-5.6-luna` at `max`, Claude `claude-opus-5` at `high`. These are the
descriptor's `defaultModels`/`defaultEffort`, applied on a fresh sign-in;
an already-connected subscription keeps whatever is ticked, since that was
chosen by a person. `config.json` carries the same two model ids so the
committed default and the sign-in default cannot drift apart.

**The unset effort is a property of the subscription, not of the store.**
`subEffort` returned a shared `'medium'` for anything unset, which claimed a
rung for Antigravity — whose request body has no effort field at all. It now
takes the descriptor's own default as a fallback, and `PUT /subs/:id/effort`
validates against that subscription's `efforts` rather than one global list, so
`high` on Antigravity is a stated 400 instead of a stored value nothing sends.

**The control itself is a second dropdown in the chat model row**, inside the
same bordered group: `[model][effort] [Apply][Cancel]`. Both halves are pending
until Apply, and either one being different is enough to enable it — an Apply
that watched only the model left a changed rung unsaveable.

Reading is uniform and writing is not, which is the shape of the underlying
storage rather than an inconsistency worth hiding. Both kinds publish `options`,
so one function answers "what rungs does this have, and which is in force" for
either. But an api provider keeps effort **per model** — Luna offers six rungs
and Gemini three, and one value across both would claim a level a model does not
have — while a subscription keeps **one rung for the whole subscription**, which
is what its wire has. So the write goes to `/subs/:id/effort` for one and
`/providers/:name/options` for the other, keyed for subscriptions by the sub id,
which is the provider's *type*: the name is whatever `config.json` called it and
is not addressable there.

Anything with no rungs — a local model, an api model whose catalog declares
none, Antigravity — shows a disabled control reading `none` rather than no
control at all, so the row does not reflow as you move down the list. A stored
rung a model does not offer is shown as `(not offered)` rather than silently
replaced, matching what the api provider's own row already did.

Covered by five tests: the defaults and the rungs each subscription publishes,
the fallback resolving per subscription rather than to `medium`, a refused rung
on Antigravity against an accepted one on Codex, the picker dropping a
signed-out subscription while leaving an api provider alone, and the rungs
resolving per model for an api provider and per subscription for a sub.
**The panel half is lifted and run, not opened in a browser** — the two
dropdowns have not been seen side by side at 345px.

---

### The gateway's second pass, and one signal that was answering two questions

Eight wire incompatibilities, found by re-reading both specs against the code
rather than by anything failing. They share a shape: each one produces a stream
that *looks* well-formed, which is why none of them announced itself.

**The biggest was not a translation bug at all.** `codex.js` read
`const useTools = Boolean(tools?.length) && typeof executeTool === 'function'`,
and used that one value to answer two different questions — *should I send these
tools*, and *should I run them myself*. The first is about the request; the
second is about who owns the machine the tool runs on. A gateway client owns its
own tools and passes no executor, so `useTools` was false and **the tools were
never sent**: the model was never told they existed, and the turn could only be
prose. The return leg was empty because there was nothing to return. Splitting it
into `sendTools` and `runTools` is the whole fix, and it makes codex behave the
way claude.js already did. Chat is unaffected — it supplies an executor, so it
keeps its internal loop.

The contract now says this out loud: `executeTool`'s **absence is meaningful**.
Given tools and no executor, an adapter yields the call and ends the turn. The
same split is in `openai-compat.js`, for the same reason.

**Streaming is opt-in, which is what both real APIs do.** Both routes called
`res.writeHead(…text/event-stream…)` before looking at the body, so `stream:
false` — and a body that said nothing — got SSE where a JSON document was
specified. Nothing in daily use hit it, because Claude Code and Codex both
stream; what hit it was everything else pointed at the endpoint, which got an
event stream where it expected JSON and failed at the parse. Both handlers now
build the same structure either way and choose the shape at the end, so the two
paths cannot drift. A non-streaming failure also gets a real HTTP status, which
SSE gives up by construction.

**Three fixes to what `/v1/responses` accepts**, all in one mapper:

- `input` may be a bare string — the shorthand every quickstart uses. It threw
  `input.map is not a function` *after* three frames had been written, so it
  read as an internal fault rather than a rejected shape.
- Only `content[0].text` survived, so a second paragraph and every image were
  dropped in silence.
- `function_call` and `function_call_output` items carry **no role**, so the
  role-defaulting branch rewrote them to `user` and the content lookup produced
  `''`. **A tool result arrived as an empty user message.** The model saw a
  blank turn where its own tool's output belonged and reissued the same call —
  which the loop guard would eventually kill as stuck, blaming the model. They
  travel as typed `items` on the contract now, because flattening them to prose
  loses the id tying a result to its call, and that id is the whole mechanism.

**And three to what it emits:** content parts are `output_text` with
`annotations` — `text` is not a part type this API has, and the deltas were
already claiming `output_text`, so a reader was being told two different things
about one piece of content. A relayed call is a real `function_call` output item
with its `added`/`arguments.delta`/`arguments.done`/`done` frames, and the turn
ends `requires_action` rather than `completed`, because a turn waiting on the
client to run something is not finished. A failure is the response object in a
`failed` state rather than a bare top-level `error`, so a client tracking the id
it opened can close it out.

`data: [DONE]` stays. It belongs to Chat Completions rather than to this wire,
but it was already being sent and removing it changes what a client waits for —
a tidiness change with a real failure mode, made for no stated reason.

**Two parameters were being dropped and one was being mangled.** `tool_choice`
now reaches the provider in the contract's spelling and each adapter puts it
back into its own: Anthropic's `{type}` object, OpenAI's bare string where `any`
is called `required`, and Gemini's `functionCallingConfig` mode — where naming a
tool is `ANY` narrowed by `allowedFunctionNames`, the one place these wires
disagree about more than spelling.

`thinking.budget_tokens` was the mangling. The gateway turned *any* budget into
the string `medium`, and claude.js turned `medium` back into **2,048** — so a
client asking for 32,000 got a sixteenth of it and one asking for 1,024 got
double, with nothing anywhere reporting the change. The number is carried as
`thinkingBudget` now and used directly by the wire that takes a number; the rung
remains the fallback for callers that only have one. Note the second effect this
had: that same code raises `max_tokens` to `budget + 2048`, so a flattened
budget also quietly lowered the output ceiling a caller had asked for.

Covered by nine tests against a request-capturing stub: the JSON document on
both wires, string input, every content part surviving, tool items arriving as
tool items with their call ids, a relayed `function_call` with its frames and
`requires_action`, `tool_choice` from either wire's spelling (and absent when
nobody asked), the budget arriving as its own number, and a failure as both a
failed response object and a real HTTP status. **Still not verified against a
live client** — the stub proves the frames, not that Codex consumes them.

---

### A compaction runs until it is done or until someone stops it

The two-minute deadline is gone, and what replaced it is a button.

The clock was there because a summary has no stream to disconnect: it is one
POST that answers when it is finished, so a model that would never finish had
nothing to stop it. But a clock cannot tell a slow model from a stuck one, and
the measurements say the difference is the whole question — one 24-message
transcript took LFM2.5-230M 1.8s, MiniCPM5-1B 55.7s, and Qwen3.5-0.8B 179s
before failing. Two minutes cut off the middle one with barely any margin while
a genuinely hung provider looked identical to a working one for the full two.

A person can tell those apart. So the compaction is registered while it runs,
`POST /chat/compact/stop` ends it by the `id` its caller gave it, and otherwise
it takes as long as it takes. Naming it matters: a stop ends the compaction that
button started rather than whichever one happens to be running. An unnamed
compaction still runs and simply cannot be interrupted — the old behaviour,
minus the clock that used to interrupt it.

The button is the same button. It used to grey itself out and write
"Compacting…" for the duration, which is the state that arrived as a bug report
about hanging; now it says `Stop`, ticks the seconds, and stays enabled. That
last part is load-bearing in a way that is easy to lose: `syncChatBar` is
redrawn at every turn boundary and set the button from `turnInFlight || empty`,
so a redraw landing mid-compaction would have disabled the only way out of one.

A stop is an outcome rather than a failure. The request answers `409
compact_stopped`, and the panel says nothing — the person watching pressed the
button and already knows. Reporting "Could not compact" would be handing them
their own decision back as an error.

What a stop does *not* do is keep what was written. That was already true of the
deadline and the reasoning is unchanged: compaction replaces the transcript, and
half a summary cut mid-sentence looks complete while missing whatever came after
the cut — worse than no summary, because nothing says anything is gone.

Covered by five tests: a compaction that never ends on its own is ended by its
stop (the test would hang if it were not — nothing bounds it any more), a stop
for an id that is not running answers `stopped: false` rather than failing, a
missing id is a 400, a stopped compaction returns no summary, and three panel
assertions that the button stays enabled while it is the stop, that one click
means both things, and that the stopped case is guarded before the notice.

---

### The Responses output is a list of items, and three statuses it does not have

Five gaps left after the second pass, all on the Responses side, and two of them
were mine from that pass.

**`requires_action` is not a status this wire has.** It belongs to the Assistants
API, where a run waits on its caller; the comment I wrote asserting otherwise was
simply wrong. The Responses statuses are `completed`, `failed`, `in_progress`,
`incomplete`, `cancelled` and `queued`, and a response carrying `function_call`
items **completes normally** — the client runs them and opens a *new* request
with the outputs, which is why nothing has to stay open waiting.

**`incomplete` does have a use, and it was going unused.** A reply cut at the
token cap was reported `completed`, so a truncated answer looked exactly like one
that had finished saying what it meant to. It is now `incomplete` with
`incomplete_details: { reason: 'max_output_tokens' }`, which is the case that
status exists for.

**The output array is a list of items in the order they were produced**, and it
was being written as though it held one. `output_index` was computed per delta
as `output.length - 1`, which is correct only while the message is the last
item — so on **text → call → text** the later deltas addressed the *function
call*. The same bug had a second face: `fullText` accumulated across the whole
turn and was written into the first message item at the end, folding prose from
after the call into an item that came before it. A message item is now opened
lazily, closed by a tool call, and reopened with its own id for whatever follows,
so the array reads in the order things happened and every frame addresses its own
item.

**A remote image was being dropped in silence.** The mapper took base64 data
URLs and inline bytes, and anything else fell off the end of the branch — so a
question with a picture in it reached the model as a question with no picture,
and the answer read as the model ignoring it. The contract's image part now
carries either inline bytes *or* a `url`, and every adapter passes the url on in
its own shape: Anthropic's `source: {type:'url'}`, `input_image.image_url` on
both OpenAI wires, and Gemini's `fileData.fileUri`.

Nothing fetches the url. That is the decision rather than a shortcut: every wire
takes one natively, and downloading on a caller's say-so would make a localhost
service that also runs shell commands issue arbitrary outbound requests —
[D7](#d7)'s ambient-authority problem with a new door. The Gemini mapping is the
weak one and is labelled as such in the code: `fileData` is documented for URIs
Google itself serves, so an arbitrary public URL may come back as a 400. Sent
anyway, because a stated rejection from the backend beats dropping the picture
here and answering as though it had never been attached.

**And `data: [DONE]` is gone.** It belongs to Chat Completions; this stream ends
at its terminal lifecycle event. It was kept through the second pass on the
grounds that removing it changes what a client waits for — which was the right
instinct and the wrong call, since no Responses client waits for it and leaving
it made an otherwise faithful stream carry one frame from a different protocol.

Four tests: two message items either side of a call with each delta addressing
its own index, a capped reply reported incomplete with its reason, an image url
surviving in both the string and object forms of `image_url` without being
fetched, and each adapter's own url shape. **Still stubs only** — no live client
has consumed any of it.

---

### "Returned nothing" was never what happened

A compaction on the Codex subscription reported `gpt-6-astra returned nothing.`
Three separate faults were hiding behind that sentence, and the sentence itself
was the first of them.

**`askForSummary` accumulated `text` and `thinking` and ignored everything
else** — `error` events and the `done` event's `stopReason` both went past the
loop unread. So an HTTP 400, a refusal, and a model that genuinely wrote nothing
all arrived at the same line of code and produced the same words. Each has a
different fix and none of them was findable from the message. All three are now
reported as themselves.

**Codex: `Unsupported parameter: max_output_tokens`, HTTP 400.** The ChatGPT
subscription backend rejects the cap outright. It arrived with the work that
started forwarding turn parameters, and the shape of the resulting bug is worth
keeping: *every* compaction sends `maxTokens`, and `/chat` sends none, so
compaction broke completely while ordinary chat kept working — which reads as a
compaction bug rather than an adapter one. The parameter is no longer sent on
that path. The platform endpoint does accept it, and this adapter only reaches
that one with an API key, which is the other branch.

**Claude: `stopReason: 'refusal'`, zero output tokens.** Not silence — a
decision. And it is about the *transcript*, not the instruction, which the
bisect settles:

| system prompt | transcript | result |
|---|---|---|
| short | short | `end_turn`, 550 chars |
| full | short | `end_turn`, 548 chars |
| short | **full** | **`refusal`, empty** |
| full | **full** | **`refusal`, empty** |

The refused transcript mentions a token file, `paired.json`, an audit log and a
loopback port; the accepted one is two lines about a Node version. Same
instruction both times. So this is content-dependent, it will land on real
conversations unpredictably, and no change here makes it go away — the message
says so, and points at the range being compacted rather than at the prompt.

**And one found on the way, unrelated to the report and larger than it.** The
three subscriptions carry `{ "model": ... }` in `config.json` with **no
`type`** — which is what the panel's model picker writes and what every hand
edit has written — while the registry keys its factories on `type` alone.
Measured on the committed config: `antigravity`, `codex` and `claude` all build
as `unknown_type`. Nothing said so, because config is read once at startup and
the running agent had been started from an earlier state; the failure was
waiting for the next restart, where every subscription would have vanished at
once and the panel would simply have stopped offering them. A provider name that
is a built subscription id now implies its type. Deliberately only those three:
`openrouter` is a label its owner chose and still has to say which wire it
speaks.

No test caught it because every fixture in the suite passes `type` explicitly —
the config shape the product actually writes was the one shape never exercised.

Five tests: a provider error reported with the provider's own code and message,
a refusal distinguished from an empty reply and naming the transcript, a plain
empty reply still saying so with its stop reason, a typeless subscription entry
building, and a non-subscription name still having to declare itself.
**Verified live** against the real accounts: Codex compaction returns notes
where it returned nothing, and all four providers were measured — openrouter
(2.2s) and antigravity (2.9s) were working throughout.

---

### A quota window is named by the length it states, and Free is a month

The Codex Subs tab drew a bar labelled **Weekly (7-Day)** that reset thirty days
out. The label was invented; the reset was real. Measured on the signed-in
account's own stored payload:

```json
"primary_window": { "used_percent": 0, "limit_window_seconds": 2592000, "reset_at": 1791502580 }
```

2,592,000 seconds is thirty days. The reader recognised exactly two lengths —
18,000 and 604,800 — and reached anything else through a positional fallback,
`else if (!fiveHour && primary)`, which pushed it under the hard-coded name
`Weekly (7-Day)`. So a window was named by **where it sat in the payload**
rather than by what it said about itself, and the one plan whose window is
neither five hours nor a week read as the plan above it.

The plans, as the backend states them:

| Plan | Windows it reports |
| --- | --- |
| Free, Go | one 30-day window (`2592000`) |
| Plus | 5-hour (`18000`) **and** weekly (`604800`) |
| Pro x5, Pro x20 | weekly (`604800`) alone |

**The fix reads the seconds.** `nameWindow()` maps a stated length to a name,
with `2592000 → Monthly (30-Day)` added to the two that were already there.
Position still decides *which* window is the long one — secondary if there is
one, else primary when primary is not the five-hour window — but the label comes
from the number. Nothing in the table is plan-specific, which is why Plus and
Pro come out byte-identical to before: their lengths were already named. Only
Free and Go change, which is the whole of the amendment asked for.

A length nobody has seen is now **described rather than renamed**: 1,209,600
reads `Rolling (14-Day)`, not `Weekly (7-Day)`. Describing the number we were
handed is uglier and cannot be wrong; the alternative is what produced this bug.

**The placeholder had the same lie in it.** With the usage endpoint down and no
cached windows, the fallback drew an empty 5-hour bar and an empty weekly bar
for everyone — two limits a Free account does not have. It now takes the plan
from the last quota that *did* answer, and draws the single monthly gauge for
Free and Go. An account of unknown plan keeps the old pair, because unknown is
not a reason to guess *differently*.

**And one found on the way.** `codex fetchQuota parses real rate limit windows
correctly` passed no `home`, so it read the real `~/.aida/subs/codex.json`, and
`fetchQuota` writes back what it reads — the fixture's `test@example.com` and a
fake `lastQuota` landed on a signed-in account's own file on every `npm test`.
It has a temp home now. The refresh token survived because `saveSub` writes the
object it was handed, but that is luck, not design.

Seven tests, and the five that matter fail without the fix while **plus and pro
pass either way** — which is the proof that this changed nothing for them: the
four plans each driven through the real `fetchQuota` against its own recorded
payload, a thirty-day window in the *secondary* slot still not called weekly, an
unheard-of length described, and the endpoint-down placeholder for a known Free
account.

## D184
### An address nobody signed in with, and the guard it satisfied

The Subs tab reported the same Claude account no matter which account was signed
in. Not a caching bug and not a stale read: the address was never that account's
in the first place.

`~/.claude/.credentials.json` states **no email**. Its `claudeAiOauth` object
carries tokens, `expiresAt`, `subscriptionType` and `scopes` — and nothing that
names a person. So auto-discovery had nothing to read, and filled the gap with a
literal:

```js
const email = oauth.email || raw.email || 'someone@example.com';  // the shape of it
```

Both alternatives are always `undefined`, which makes the third one not a
fallback but **the only value this ever produced** — on every machine, for every
account. It was written as a default for a rare case that turned out to be the
only case.

**The seed then disabled its own repair.** Three sites existed to replace it,
each gated the same way:

```js
if (!stored.email || !stored.email.includes('@')) { /* fetch the real one */ }
```

That guard asks whether the address *looks* like an address. The literal looks
exactly like one, so all three concluded the value was already good and the
profile endpoint was never called. A placeholder that fails the check is a
placeholder; one that passes it is indistinguishable from an answer.

**And the sync only carried half the credential.** `syncWithCliCredentials`
updates `accessToken`, `refreshToken`, `expiresAt` and `subscriptionType` when
the CLI file changes — so switching accounts *did* move the tokens, and requests
genuinely went to the new account. Its email line is `oauth.email || cred.email`,
which is `undefined`, so the label never moved. The panel captioned the new
account with the old name: the one part of the record that was wrong was the
only part a person can see.

**Unknown now reads as unknown**, which is what makes the existing machinery
work: the literal is `null`, so a missing address is missing and the guards fire.

**And the guard asks a question that a wrong answer can fail.** `emailIsStale`
replaces "does this look like an email" with **"was this address read using the
credential we are holding now?"** — tracked as `emailFrom`, a 16-character
SHA-256 prefix of the refresh token. A hash rather than the token or a slice of
it, because a subscription record is the file that must never carry replayable
material; it only ever needs to answer *same credential or different one*.

Signing in as somebody else writes a new refresh token, the fingerprint stops
matching, and the address is re-read once and re-stamped. A record written
before the field existed has no fingerprint, so it re-reads once and settles —
the migration needs no special case. When the credential has not changed,
nothing is fetched, so the common path costs no round trip.

The bound on the cost is worth stating: AIDA's own token refresh rotates the
credential, so the address is re-read about as often as the token is — one GET
that returns the same string. The alternative, checking on every call, is a
request per panel render for a value that almost never changes.

**Verified live**, which is the only way this class of bug is visible: the real
record held the literal and no fingerprint, was re-read from
`/api/oauth/profile`, and came back as the same address — the value was right on
this machine by coincidence, and is now right by measurement. Four tests: the
fingerprint reveals nothing of the token and is stable per credential; a changed
credential is stale where the old check saw nothing wrong; an account switch
re-reads exactly once and then settles; and no file under `agent/src` contains a
personal address at all.

**A test asserted the bug.** `connected subscriptions report user emails rather
than placeholder strings` required every connected subscription to state
something containing `@` — which, given a credential file with no email, could
only be satisfied by inventing one. It now permits an unresolved address and
forbids an invented one. A test that demands a value the system cannot honestly
produce is a test that will be satisfied dishonestly.

**One found on the way.** `readSub` syncs any `claude` record against the real
`~/.claude/.credentials.json` regardless of which AIDA home it was handed, so a
test using a temp home still read the developer's own token — the fixture's
credential was replaced by a live one and the test measured the machine it ran
on. It now points `HOME`/`USERPROFILE` at an empty directory, which `os.homedir()`
re-reads per call. The same shape as the codex fixture leak recorded just above: a temp
`home` isolates the AIDA store and nothing else.

## D185
### A card that stays where you left it, and a wait you can stop

Three things about the Subs tab, all of them about a card being where you put
it.

**The subscription is named by its maker.** `Antigravity` became **Google
Antigravity**, beside `OpenAI Codex` and `Anthropic Claude`. On its own it named
a product a lot of people have not heard of, and next to two labels that both
lead with a company it read as a different *kind* of thing rather than the third
of three. The id stays `antigravity` — it is a path segment, a filename in
`.aida/subs/`, and a provider key, and none of those are a label.

**A sign-in you can stop.** Pressing Connect opened the consent page and put the
card into `Waiting for sign-in…` for up to three minutes, with nothing to press.
The thing being waited on happens in another tab and may never happen at all —
a consent screen closed, an account picker walked away from — and until the
deadline ran out the card sat there claiming to be busy.

Cancel is **panel-side only, and deliberately**. The agent holds no pending
state for a sign-in: the callback route takes a code whenever one arrives. So
Cancel drops the *watch*, not the sign-in. The consent tab is left open rather
than closed out from under a half-typed password, and finishing it there still
connects the subscription — the panel finds out on its next refresh instead of
the moment it lands.

What made this more than a flag is the race. The poll ticks every two seconds
and each tick `await`s `/subs`, so Cancel can be pressed while a request is in
the air; a boolean cannot see that, and the reply would land afterwards and
redraw the card back into the state the person just left. The poll is held as an
**object**, and both the scheduled tick and the resumed one check they still
belong to the current poll. Cancel also clears the pending timer, because
`pollSubs` refuses to start a second poll while one is running — a Cancel that
left the old one standing would make Connect do nothing, for ever.

**The fold is stored in `.aida`.** Which cards are open survived a redraw and
nothing else: it was scraped off the DOM about to be replaced, as a set of ids
that were open. Reopen the panel and every connected card was open again,
including the one you had just folded shut. Worse, a set of *open* ids cannot
represent shut — a card collapsed a moment before a redraw sprang back.

It goes in `.aida/panel.json`, not `chrome.storage` and not the credential
record.

- **Not `chrome.storage`**, because a fold is a fact about *this agent's*
  subscriptions and one agent is looked at through several windows and more than
  one browser profile.
- **Not the credential record**, because a subscription that is signed *out* has
  no record at all and a placeholder never had one — and both are cards that
  open and shut. Nothing here is a secret either, so it has no business in the
  0600 file whose every write is a rewrite of a refresh token. (It is written
  0600 anyway: it shares a directory with one.)

**Absent is not `false`.** `/subs` reports `expanded: null` for a card nobody has
ever folded either way, and the panel's own rule then applies — a connected
subscription opens, so its checkboxes are visible without a click ([D179](#d179)).
Defaulting the field to `false` would have folded every connected card on first
sight, which is the same "where is the checkbox?" this rule exists to answer.

Two more things the shape forced. `<details>` **queues** its `toggle` event
rather than dispatching it, so the `setAttribute('open')` that paints a card
arrives at the same listener a click does; without a guard, every paint of every
card would write back the value it had just been painted from. And the panel
keeps what it last *watched happen* in a `Map` that outranks the stored value,
because a redraw can land in the gap between the click and the save — `loadSubs`
is called from a poll tick, from Sign out, from Refresh. Once the save lands the
two agree.

The route is the one thing here **not** gated on `connected`, unlike models and
quota beside it. A signed-out card and a placeholder both fold, and refusing
them would leave exactly those two springing open on every paint. The id is
still checked against the registry, so the file cannot grow an entry for a
subscription that does not exist.

## D186
### The sign-in leg had never been run, and Anthropic checks the parameter it omitted

`Invalid OAuth Request — Missing state parameter`. The Claude consent URL
carried `client_id`, `redirect_uri`, `response_type` and `scope`, and nothing
else. Anthropic rejects that before the page is drawn.

This is the leg [D178](#d178) recorded as *"the browser sign-in leg is the one
left to a human"* — everything either side of it is unit-tested against
recorded shapes, and the one hop nothing had exercised is the one that was
wrong. Codex's `authUrl` is the same four parameters; it has not been run
either, and is not fixed here because nothing has reported what OpenAI checks.

**`state` is not decoration on this flow.** The callback is a plain `GET` on a
loopback port, so without it any page the user happens to visit can drive a code
into this agent. It is minted with the URL, kept in the process, and checked
before the token request rather than after — redeeming a code that came back
under a state nobody minted is exactly what the parameter exists to prevent.

**PKCE goes with it**, in the same helper and for the same reason it is one
step: a challenge in the URL and a verifier that stays here, so a code
intercepted on the way back cannot be redeemed alone. Sending state and then
discovering the exchange wanted `code_verifier` would have been two rounds of
the same trip.

Both live in memory, not in `.aida`. Their lifetime is minutes, the process that
builds the URL serves the callback, and an agent restarted mid-sign-in cannot
complete the exchange anyway — the provider is holding a challenge whose
verifier is gone. "Start again" is a better answer than a verifier written to
disk for a sign-in nobody finished. The entry is single use, so a replayed
callback is refused too, and a second Connect replaces the first: the tab that
is open is the second one.

**The failure page says which failure it was.** A rejected state carries a
sentence a person can act on, and it is told from a token-endpoint error by its
own code (`oauth_state`) rather than by sniffing message text — the page shows
that message, and it can only do that for text this repo wrote.

**And it escapes what it echoes.** `done()` interpolated the subscription id —
a path segment off a URL anyone can hand a browser — into the markup twice,
unescaped. On loopback, but the agent's origin is the origin holding the pairing
token, so a link could have chosen the script that runs there.

What is verified is the parameter Anthropic named. `scope`, `tokenUrl` and the
loopback `redirect_uri` this client id will accept are **still unproven** — they
are the next things to fail if they are wrong, and the first two are already
overridable through `config.subs.claude`.

## D187
### The OAuth client is read off the installed extension, because a copy of it had gone stale in four places at once

[D186](#d186) added the `state` Anthropic named. Behind it sat four values that
would each have failed in turn, and every one of them was a copy of something
that had moved:

| kept here | what the installed extension states |
| --- | --- |
| `9d1c250a-e61b-449e-ba8a-5e4a50d2444a` | `9d1c250a-e61b-44d9-88ed-5944d1962f5e` |
| `https://claude.ai/oauth/authorize` | `https://claude.com/cai/oauth/authorize` |
| `https://claude.ai/api/auth/oauth/token` | `https://platform.claude.com/v1/oauth/token` |
| `openid email profile` | `user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload` |

Note the client id: same first half, different second. That is not a value that
moved — it is a value that was mistyped, and it looked right enough to survive
review.

**So it is not kept any more.** `anthropic.claude-code` bundles its production
OAuth config, `extension-version.js` already finds that install and follows it
across updates ([D183](#d183)), and the sign-in now reads the client out of the
same place the user agent comes from. Resolution order is recorded values →
installed extension → `config.subs.claude`: a floor for a machine with no VS
Code, the local client because it is the one that works today, and a stated
setting last because that is a decision.

**The bundle is minified, so the scrape is anchored on values rather than
names.** The production config is the object whose `BASE_API_URL` is
`api.anthropic.com`, and every field is read from inside that object — the
local config sitting beside it also has a plain-string `CLIENT_ID`, so anything
keyed on `CLIENT_ID:"` alone reads the wrong one. Scopes are collected from the
whole file instead, because they are assembled out of minified locals; every
scope appears there as a literal and nothing else in three megabytes matches the
shape. `org:create_api_key` is left out: creating an API key is the console
flow's business, and this is a subscription signing in to answer turns.

**A partial scrape returns `null`, not a partial answer.** A consent page opened
without `user:inference` authorises a token that cannot answer a turn, and that
failure surfaces a long way from the thing that caused it. Same for a client id
that is not a UUID, or the bundle's own all-zeroes design placeholder.

**And the redirect had to move too.** The `redirect_uri` is not free: Anthropic's
client builds `http://localhost:<port>/callback` — `localhost`, not
`127.0.0.1`, and a bare path, not one per subscription — and a registration that
pins a loopback shape rejects anything else at the consent page. Claude's auth
module states its shape, `redirectUri` reads it, and `subsCallbackRoutes`
registers the path from the same place, so the URL sent to the provider and the
route that catches it cannot disagree. Everything else keeps
`http://127.0.0.1:<port>/subs/<id>/callback`.

Codex's four parameters are the same shape of copy and are still untouched:
nothing has reported what OpenAI checks, and its extension bundles a config that
could be read the same way when something does.

## D188
### A conversation is bound to a model

The model was one setting for the whole panel, pointed at a shared provider
object by `PUT /providers/:name/model`. Three things followed from that, and
the first is the one that started this:

**A turn could change model halfway through.** A turn is not one request — a
tool-calling run re-enters `provider.stream` per round, and every adapter
resolves `reqModel || currentModel()`, where `currentModel()` reads a mutable
`active`. Nothing was passing `reqModel`. Measured against the real Antigravity
adapter: round 1 to `gemini-3.8-flash-high`, round 2 to `claude-sonnet-4-6`, one
turn. Two things made that worse than "it used a different model" — the turn
records its model at creation, so `chat_finished` reported the one it *started*
with; and the conversation being replayed carries the first model's
`thoughtSignature` parts, which the second did not write ([D181](#d181)).

**And it was not only the picker.** The provider instance is shared, so a second
conversation starting on the same provider moved the first one's later rounds
too.

**The binding.** `provider`, `model` and `effort` live on the session record in
`.aida/sessions/<id>.json`, beside `instruction`, `skills` and `tools` — all of
which are already "what this conversation is". Switching conversation switches
the model with it; two conversations hold different models at once, which one
shared setting could not express at all.

The turn carries it: `POST /chat` names the model, the route pins it **once**
and hands the same value to every round. `namedModel` falls back to
`provider.model`, so a caller that names nothing — the gateway, a `curl` — works
exactly as before. Compaction and run-description go the same way: they are
model calls made on a conversation's behalf, so they are made *as* that
conversation. Nothing writes the shared provider setting from the chat bar any
more.

**Four decisions, each the strict reading:**

- **Empty means empty.** A first run starts unbound — the picker shows *Pick a
  model…* and the composer refuses. No fallback to the default provider, and
  none to whatever is first: those are right for a panel-wide setting and wrong
  for a conversation, where answering on a guess is the whole failure.
- **New seeds from the last choice.** `lastModelChoice` in `chrome.storage` is
  the one part of this that is still panel-wide, and it is deliberately not the
  binding — it is "what you were last using", written to the new session as a
  real binding so it reads back like any other.
- **A binding outlives what it names.** Un-tick the model on the Subs tab, sign
  the subscription out, remove the key: the conversation goes on naming its
  choice, the picker marks it *unavailable*, and Send is blocked with the reason.
  Losing the binding would lose the record of a decision; silently rebinding is
  the thing being fixed.
- **Effort binds too.** It is applied by the same Apply button, so binding half
  of the pair would restore a conversation at another one's rung. What the
  subscription stores stays the default for a caller that never chose.

`whyCannotSend` is one function, read by the disabled button, the refused Enter
key and the line under the composer — three copies of that rule is how a button
ends up greyed out with nothing explaining it. And Enter is gated separately
from the button, because `requestSubmit` never goes near it.

### What this turned up: four tests were reading a real credential

`createClaudeSubProvider()` with no config resolves to the **real** `.aida`
beside this checkout. Six tests did that, and they passed or failed according to
whether the developer happened to be signed in — which is why the note in
§Tests kept calling them an "environment class". Worse than flaky: `accessToken`
rewrites the record when it refreshes, so a test run was writing to a live
credential file. The mtime proved it.

They have homes of their own now, seeded with a credential that does not expire.
Measured both ways: with `AIDA_HOME` pointed at an empty directory the suite
gives the same answer it gives against the real one, which is what it should
always have done. Two failures remain, and they are genuine — the same two fail
either way, and one of them (`rate_limited` on a 429) had been masked entirely
by the credential.

---

### The instruction goes on the control, and stays there

An unbound conversation already refused to send and already said why: `Send`
disabled with the sentence in its `title`, Enter refused with a toast, and a
line of amber under the model row. Three places, and none of them is where you
act. The line under the row is read once and then stops being read — it is
static text a few pixels from a picker it is talking about — and a `title` needs
a pointer parked on a button that is greyed out.

**The instruction is now a balloon pinned to the model row.**
`data-balloon-visible`, not hover and not focus: this is a standing condition of
the conversation, not a hint about a control, and a bubble you have to go
looking for is not there at the moment it matters. It goes up the whole time the
refusal holds and comes down when a model is applied, which is the only thing
that clears it.

**The host is the row, not the `select`.** `.model-pick` is `overflow: hidden`
so the group's border can own the corners of the two pickers inside it — and an
absolutely positioned pseudo-element inside a clipping box is clipped out of
existence. A balloon set on `#chatModel` would have every attribute correct and
would never be drawn once: a failure with no symptom, no error and nothing in
the DOM to suggest it. `.chat-model` is the nearest ancestor that does not clip,
and it now has an id for the panel to find it by. The row also carries no
`role`, so `aria-label` there is invisible to assistive technology rather than
stealing the accessible name off the picker — the sentence still reaches a
screen reader through Send's own `title`.

**The refusal was split rather than copied.** `whyCannotSend` returned one
sentence, which is too long to pin to a control and, for a first run, is the
whole message. `sendRefusal` returns the two parts it was always made of:

| | `prompt` | `detail` |
| --- | --- | --- |
| First run | Pick a model first | — |
| Binding no longer offered | Pick another to continue | This conversation is bound to *x*, which is not available. |

`whyCannotSend` is now those two joined, and returns **the same two sentences it
always did** — which is why the three tests written against it pass untouched.
The balloon takes `prompt`; the line under the row takes `detail` and is absent
on a first run, where it had been repeating the balloon word for word. One
condition, one function, four renderings.

**And the caret follows.** `newSession` and the branch path both put focus in
the composer, which on a first run is a box whose Enter is refused — an
invitation to write a message that will not go. `focusChatEntry` sends it to the
picker while the picker is what is in the way, and to the composer otherwise.
That is also what raises the balloon on a keyboard, since balloon.css shows on
`:focus` too.

Four tests, all lifted out of `panel.js` and run rather than matched as source
([D139](#d139)): the two-part refusal joining back to the exact sentences the
old one returned, the balloon pinned and then every attribute taken off again —
a stray `data-balloon-visible` left behind pins an empty bubble, which
balloon.css draws as a small blank box — the caret landing on the picker while
unbound and in the composer when not, and the `overflow: hidden` on
`.model-pick` asserted as the standing reason the host is the row. That last one
is a source assertion on purpose: it is the fact that would silently un-fix
this.

---

### Signing in took the address off the card, and the tests were reading a real credential

Connect the Claude subscription and the card went back to saying just
**Connected**, with the account it had been naming gone. The address came back
later, on its own, which is what made it read as a refresh problem rather than a
sign-in one.

It is one line in `exchangeCode`:

```js
const email = (await fetchEmail(data.access_token, deps)) || data.email || null;
```

and one rule in `saveSub`:

```js
email: record.email !== undefined ? record.email : (prior?.email ?? null),
```

A stated `null` is a decision, and silence was being stated as one. Any profile
call that did not come back — and it is called against a token issued a moment
earlier, at the noisiest point in the flow — replaced a known address with
nothing.

**Keeping the address is the right half of that trade, provided nothing claims
it was checked.** `emailFrom` now stays `null` when the profile call did not
answer, which is exactly what `emailIsStale` reads, so the next use of the
credential re-reads the profile and either confirms this address or replaces it.
[D184](#d184)'s guarantee — a card cannot go on naming an account you are no
longer signed in as — is intact; it arrives one token use later instead of
never, and without a blank in between.

**That "next use" had to be made to happen.** `exchangeCode` cached the access
token for an hour, and a cache hit returns from `accessToken` before it reaches
the staleness check — so an unconfirmed label would have sat there for the hour.
The cache is now filled only when the address was confirmed. The callback route
asks for a token a moment later to pick default models, and that ask is the
repair.

**And a third thing in the same write:** `exchangeCode` never stated
`expiresAt`, and `saveSub` merges over a prior record — so a freshly minted
token inherited the *previous* sign-in's deadline, reading as expired or as good
for an hour depending only on when that one was minted.

**What this turned up: the suite was reading a live credential and printing it.**

`readSub` reads `~/.claude/.credentials.json` and `~/.codex/auth.json` on every
call, whatever `home` it was handed — that is how a subscription the CLI signed
in gets picked up. So the homes-of-their-own work recorded on 2026-09-10 isolated
the `.aida` half and not this one. `the exchange sends the verifier for the
challenge that went out` passed a temp home throughout, read the developer's real
Anthropic refresh token, compared it against its own `r-tok` fixture, and **put
the real token on stdout** as the assertion diff.

**This was already written down.** PLAN §16 carries the row *"A temp `home`
isolates the store, not the machine"*, recorded during [D184](#d184), naming the
file, the cause and the fix — point `HOME`/`USERPROFILE` somewhere empty,
`os.homedir()` reads them per call. It was a note about a trap rather than a
change to the fixture, so the fixture kept the trap. A trap table earns its place
only where something reads it; this one is now applied where it was aimed.
`withHome` swaps `USERPROFILE` and `HOME` alongside the AIDA home and restores
both — capturing the prior values rather than deleting them, since unsetting a
variable that was set is not the same as putting it back.

Closing that unmasked one more: `all subs support multimodal vision image
content` had been passing only where `readSub` could find a live credential to
lend it an access token. Without one it spends the refresh grant on the real
`platform.claude.com` and never reaches its own stub. It stores an access token
now, which is the fixture it always needed — it had been testing the developer's
laptop ([D160](#d160)), with a real token.

Four tests, all through the real `exchangeCode`: an unanswered profile call
keeping the address and marking it unchecked, a different account replacing it on
the next use of the credential, the token cache left empty for an unconfirmed
sign-in — observed by moving the record underneath and seeing which value comes
back — and a fresh grant carrying its own expiry. Three of the four fail without
the change; the fourth is D184's guarantee, which has to keep passing either way.

**Not fixed, and it wants a decision.** `readSub` does not only *seed* from the
CLI's credential file, it **re-syncs from it on every read** — so tokens minted
by AIDA's own OAuth are replaced by the Claude CLI's within milliseconds of being
written. Measured directly: save a record with AIDA's own tokens, read it back,
and both the access and refresh token are the CLI's. `emailFrom` then never
matches the credential in hand, so `emailIsStale` is permanently true and every
token use re-reads the profile. That may well be deliberate — following a
`claude login` in the terminal is a reasonable thing to want — but if it is, then
signing in through AIDA is decorative for anyone who has the CLI installed, and
the fingerprint check cannot ever settle. It is left alone here.

---

### A subscription writes down which client it claims to be

The `User-Agent` is the one header these three backends will end a subscription
over, and it is the one nobody could see. Antigravity refuses an unrecognised
one with a 403 about permission ([D183](#d183)); Codex's `client_version` gates
which models come back; Antigravity's claimed IDE version decides whether the
model list is 26 entries or 32. All three were derived fresh on **every call**
from whatever client happened to be installed on the machine — so a VS Code
update at lunchtime changed what AIDA claimed to be that afternoon, silently,
and the only way to answer a 403 was to ship a release.

It is a stored field now: `userAgent` in `.aida/subs/<id>.json`, and for Claude
— which speaks as `claude-code` when authenticating and `claude-cli` when
calling the API — `authUserAgent` beside it. Four sources, in order:

| order | source | who moves it |
| --- | --- | --- |
| 1 | `.aida/subs/<id>.json` | signing in, Refresh, or a person in an editor |
| 2 | `config.subs.<id>` | a person, and only read when 1 has nothing |
| 3 | the installed client | itself — read at sign-in and Refresh only |
| 4 | the compiled floor | a release |

**The config value is a fallback and not a pin, and that is the whole design.**
The obvious shape — a stated setting outranks a derived one, which is what
`claudeConfig` does for everything else in that block — cancels the feature out.
If `config.subs.codex.userAgent` beat the installed client, then Refresh, whose
entire job is to go and look again, would write back the value it already had:
the setting meant to help you would be the setting that froze you. So sign-in
and Refresh write **3 into 1**, and **2** answers when 1 has been emptied. Delete
the line from the record and the stated default takes over on the next request.

Antigravity's own `userAgent` key, which predates this and meant *use this
instead of looking*, is folded into that rule — it is a fallback like the others
now. `ideVersion` is left where it was, because pinning **which install to read**
is still a question about looking.

**Two moments, and no others.** `exchangeCode` writes it in the same `saveSub`
as the credential, and `GET /subs/:id/quota` — the route the card's Refresh
button drives — re-derives before the quota call, so a header that has just been
repaired is on the request that reports whether the repair worked. Antigravity
memoises its header for the life of the process, a dozen file opens being too
much to pay per call, so Refresh forgets that first; without it Refresh would
faithfully re-record the value it already had, which is the one case Refresh
exists for.

**A header out of a file a person edits is an injection seam.** A newline in it
is a second header of the editor's choosing, and a control character is a
`TypeError` thrown from inside `fetch` — which surfaces as a dead subscription
rather than as a bad setting. `User-Agent` is printable ASCII by specification,
so anything else is ignored in favour of the next source down: a wrong setting
should cost you the setting, not the subscription. The same rule covers a record
that will not parse at all.

**The trade, stated because it is real.** A stored string names *this* machine's
OS and CPU, so a record copied to another machine claims the wrong platform —
which is exactly the bug D183 was. Storing the version alone would have been
immune, at the cost of not being able to paste in a header shape AIDA has no
formatter for. The string was chosen deliberately; Refresh re-derives it, and
that is the repair.

Also: `providers/index.js` now hands a subscription provider `home` and `subs`.
Its config entry is `config.providers.<name>`, which carries neither, so the
store lookups inside those three adapters had been falling through to
`aidaHome()` **by accident** — right in production, invisible everywhere else,
and half of why the six tests in the 2026-09-10 note could read a real `.aida`.

Thirteen tests. The precedence at each of the four levels, including the one
that matters most — a stated default failing to pin, asserted as *Refresh
records what it looked up*. Claude's two halves editable apart. A subscription
with one client sending it on both legs rather than sending none. Four
unusable values ignored, CRLF among them. `recordSubUserAgents` leaving the
address, the credential and the model list alone. Signing in, driven through the
real `exchangeCode`. And Refresh driven through the real route, asserting the
re-derived header was on the outgoing request — which caught the test's own
first draft, where a global `fetch` stub answered the request the test made *to
the agent*, returning a 200 the assertion accepted while the route never ran.

---

## D189
### The line named the model, and the model it named was the picker’s

A reply in the transcript was captioned with a model id and nothing else. Three
separate faults sat under that, and each one hid the next.

**The id does not say who answered.** `claude-opus-5` reaches the panel through
the Claude subscription and through an API key. A Luna reaches it through Codex
and through OpenRouter. Those differ in quota, in cost, and in which credential
was spent — the first things anyone asks of a reply they did not expect — and
the reply named none of them. The rung is the same kind of fact: `max` and `low`
on one model are two different answers to the same question.

The transcript was already inconsistent about this. A **compaction** record has
carried `provider` *and* `model` since it was first written, and its caption
rendered `group.model || group.provider` — so a summary knew both and showed
one, while a reply knew one. The session file's own `provider` field is no help
either: it is the *current* binding, so a conversation that ran across three
providers reports whichever the picker is on now. One of this repo's own
sessions is exactly that — fourteen assistant turns across `gpt-5.6-sol`,
`gpt-5.6-luna` and `gpt-6-astra`, with two compactions recording `antigravity`
and `codex`, and a session record saying `openrouter`.

**The model it did name was the picker's, not the turn's.** The `start` event
sent `provider.model` — the shared, mutable selection — while the turn pinned
its own two lines above ([D188](#d188)). The panel writes what that event says
into the message, so a conversation bound to a second model was captioned with
the first, and switching the picker *in another conversation* renamed this one's
reply. The turn record and `chat_finished` had the right value all along; only
the thing a person reads had the wrong one.

**And one adapter never read the binding at all.** Every other adapter resolves
`reqModel || currentModel()`. `openai-compat` destructured no `model` in
`stream` — so the id on the wire was always the provider-wide selection.
Measured against a stub before it was touched:

```
provider default : openai/gpt-5.6-luna
turn asked for   : google/gemini-3.7-flash
actually sent    : openai/gpt-5.6-luna
```

Choosing a model for a conversation on that adapter did nothing; only the
provider-wide setting moved it. It failed in the direction that hides: a
plausible answer arrives from a real model, and the caption named the provider's
default — which is what the request used — so the label and the wire agreed with
each other and neither agreed with the picker. The knobs went the same way:
rungs, output caps and whether the model can see are all per model, and all
were resolved against the selection while a different model was being sent to.
`entry()`, `knobs()` and `describe()` now take an id, and `stream` passes the
turn's.

**What a line says now.** `provider`, `model` and `effort`, written onto the
message and shown as `codex/gpt-6-astra · high` — the provider joined to the
model because they are one fact, the rung set apart because it is a setting
rather than part of the name. The row is 345px and the model id is the variable
part, so it ellipsises there and the unabbreviated reading is the row's
`title`.

`none` is normalised away at the route rather than stored. It is what the
panel's effort control reports for a model with no rungs to offer — an absent
setting, not a level — and writing it down would put a reasoning budget against
every local model the panel ever ran.

**One function sets all three**, at each of the four moments a turn learns them:
the `start` event, a `snapshot` after reattaching, a fresh bubble at a round
boundary, and a conversation reopened from disk. They had been three lines
setting one element, and the fourth existed by having been forgotten — a shape
worth naming, because the next field added would have made it four and five.

**And the loader had to be told.** Reopening a conversation rebuilds each
message field by field, and a field the store keeps and that list forgets is
written to disk, returned by the route, and dropped between the two — correct at
every step and gone by the time anyone looks. That is exactly how `rounds` was
lost once already; the comment saying so was two lines above the change.

### What this turned up: the last two failing tests, and a token in the output

[D188](#d188) left two failures called genuine, after giving six credential-
reading tests homes of their own. Both were fixture faults, and both are fixed:

- **`AIDA_HOME` isolates the store, not the machine.** `readSub` syncs every
  claude record against `~/.claude/.credentials.json`, read from the *real* home
  whatever AIDA home it was handed. So a fixture written into a temp directory
  came back holding the developer's own tokens. It surfaced as an assertion that
  printed a live `sk-ant-ort01-…` refresh token into the test output where
  `r-tok` was expected. `HOME`/`USERPROFILE` now point at an empty directory for
  that whole file — `os.homedir()` reads them per call, and `node --test` gives
  each file its own process, so nothing else is touched.
- **A fire-and-forget fetch inside the path under test.** `accessToken` refetches
  the address when the stored one is stale ([D184](#d184)), without awaiting it.
  A fixture with no `emailFrom` is stale, so that call landed on whatever stub
  the test had installed and swallowed the first scripted response — the 429 the
  retry test scripted was answered to nobody, and the turn saw the success. The
  fixture now carries the fingerprint of the credential it holds, which is what
  a signed-in account actually looks like.

Isolating the machine then exposed two more that had been passing on the
developer's own credentials — one needed the machine to be signed in to Codex to
have a subscription to set a rung on, the other borrowed a live Claude session
because its fixture had no unexpired access token. Both now carry their own.

**Verified live** against a real agent on a second port, so the one already
running was left alone: `start` names the bound model rather than the
provider's (`a-model-the-provider-is-not-on` against a provider on
`LFM2.5-230M`), carries the rung, and reports `null` for `none`; the turn record
agrees; and a message carrying `provider` and `effort` survives a PATCH and a
re-read, with a non-string provider refused at 400.

---

## D190
### The compaction budget was a fallback chain with no live link in it

In-turn tool compaction ([D182](#d182)) shrinks older tool results while a loop
is still running, measured against the model's context window. The route asked
for that window like this:

```js
const pDesc = provider.describe();
const contextLimit = pDesc.contextSize || pDesc.maxTokens || 128000;
```

**Every link in that chain was dead.** `contextSize` is hardcoded `null` in all
five hosted adapters — anthropic, antigravity, claude, codex and openai-compat —
and it is a local-runtime concept there, meaning "the window AIDA opened".
`describe()` has no `maxTokens` at all; the field is `maxOutputTokens`, which is
the reply ceiling and not the window. So the expression resolved to the literal
`128000` for every hosted provider, on every turn, and it looked like a
carefully ordered fallback while resolving to its own last resort:

```
describe() keys       : model, maxOutputTokens, stream, effort, thinking, temperature, contextSize
describe().contextSize: null
describe().maxTokens  : undefined
provider.contextTokens: 1050000      ← the right answer, on the same object
chat.js computes      : 128000
```

Both directions are wrong and only one is loud. A million-token model condensed
tool output it had eight times the room for — invisible, because the run still
finishes and the model still answers from the condensed history, which is the
feature working. A model under 128k never compacted at all and overflowed
instead, which is the shape that gets reported as "the provider rejected the
request" rather than as a budget read off the wrong number.

`contextWindowFor(provider, model)` asks in the order the facts actually exist:
the **named model's** own window, because one provider serves several and they
differ by an order of magnitude; then the provider's current one, for a
subscription that publishes one window rather than a list; then what a local
runtime opened, which is the real ceiling there rather than a number off a model
card. The flat default survives only as the answer for a provider that states
nothing at all.

The lesson is about the shape rather than the numbers. A chain of `||`
fallbacks reads as defensive and cannot report that it fell all the way
through — every link was plausible, none resolved, and the value it produced
was in range and therefore never questioned. A default that is indistinguishable
from a measurement is a default nobody will ever look at.

---

## D191
### `mode: 0o600` was documentation, and NTFS was not reading it

Every sensitive write in the agent passes a mode. The token, the paired
origins, the panel state, each API key, each subscription credential — `0o600`
on the file, `0o700` on the directory, each with a comment saying why. On
Windows all of it is ignored: `chmodSync` there toggles the read-only attribute
and nothing else. Measured on the real install:

```
.aida/token              mode 644
.aida/panel.json         mode 644
.aida/subs/claude.json   mode 644   ← holds a refresh token
.aida/subs/codex.json    mode 644   ← holds a refresh token
```

And `644` understates it, because the mode is not the mechanism. What `.aida`
actually inherited from the repository directory above it, read off the real
install:

```
BUILTIN\Administrators:(I)(OI)(CI)(F)
NT AUTHORITY\SYSTEM:(I)(OI)(CI)(F)
BUILTIN\Users:(I)(OI)(CI)(RX)
NT AUTHORITY\Authenticated Users:(I)(M)
NT AUTHORITY\Authenticated Users:(I)(OI)(CI)(IO)(M)
```

So every account on the machine could **read** a refresh token for a paid
subscription, and any authenticated one could **modify** it — a bearer token an
attacker can rewrite is worth more than one they can only read. It had been that
way for as long as the store existed. Afterwards, the same directory:

```
NT AUTHORITY\SYSTEM:(OI)(CI)(F)
MSI\Xdeck:(OI)(CI)(F)
```

with `keys/`, `sessions/`, `subs/` and every file under them inheriting exactly
those two and nothing else.

**Two tests were reporting it and being read as platform quirks.** `438 !== 384`
is `0o666` against `0o600`, and `438 !== 493` is `0o666` against `0o755`; both
sat in the "known Windows failures" bucket for weeks. A test that fails for the
right reason and is filed under the wrong one is worse than no test, because it
also consumes the attention that would have found the problem.

**The fix is one grant on the directory.** `restrictToOwner` runs from
`loadConfig`, the one thing that happens before anything reads or writes the
store: `icacls /inheritance:r` drops the entries inherited from the parent —
which is where the world-readability came from — and two grants put back the
owner and `S-1-5-18`. Owner plus SYSTEM is exactly what `0600` means: another
*user* is locked out, another process of the same user is not, and SYSTEM stays
because removing it takes the machine's own services with it. On this machine
the entries actually removed were a sandbox group with Modify and a second SID
besides.

**Two ways to write that call wrongly, both measured in a temp store before it
went near a real one.**

The obvious single call is `/inheritance:r /grant:r "user:(OI)(CI)F" /T`. `/T`
applies `/inheritance:r` to every child as well, stripping what they inherited,
while `(OI)(CI)` on a *file* is inherit-only and grants that file nothing. The
files end up with an **empty DACL** — not world-readable, not owner-readable,
unopenable. The next read was `EPERM` on the agent's own token. A hardening
step that locks the owner out is an outage wearing a security fix's clothes,
and the test that now guards it simply reads the token back.

The second is `<dir>\*` for "the children". `icacls` resolved that pattern
against sibling directories in `%TEMP%` and applied `/reset` to the store
itself, undoing the grant set one line above it. Children are named explicitly
from `readdirSync` instead, and `/reset` per child restores inheritance so each
takes the entries just set — which is the repair, since the token already on
disk is the one that is exposed.

All of it best effort: `restrictToOwner` logs and returns rather than throwing,
because it runs on the path that starts the agent.

**And two tests said the wrong thing rather than being wrong.** The mode
assertions now hold on POSIX and defer to `private-files.test.js` on Windows,
where the guarantee is an ACL; the bash-script one skips, because Windows has no
execute bit to assert and loosening it to `& 0o111` would pass vacuously
everywhere. A third, unrelated, was worse: `a skill's checkout path is filled
in` asserted that the *expanded* `browser-control` body contains no
`C:\Development`, which cannot tell a hardcoded path from a correct one —
`{{AIDA_ROOT}}` expands to wherever the repository is, and on this machine that
is `C:\Development\aida-chrome`. It failed for anyone whose checkout lives
there and passed for everyone else, whichever way the skill was written. The
absence is now asserted against the source file, where a hardcoded path would
actually be, and the expansion is checked against this repository's own root.


## D192

### A compaction is not saved until its summary reaches memory

The reported summary was 12,021 characters; short memory allowed 8,000. The
model call succeeded and the panel updated its module-level summary, but its
PATCH ignored non-OK replies. Switching conversations read the empty disk value
back over the good working copy. The summariser and store had been sized
independently, so a successful compaction looked persistent when it was not.

**The budget is output, not context.** POST /chat/compact now passes
max(floor(outputCeilingFor(provider, model) * 0.8), 1024). Resolution mirrors
contextWindowFor: named model maxOutputTokens, provider maxOutputTokens,
describe({ model }).maxOutputTokens, then 8,192 (the existing Antigravity fallback).
Only positive finite metadata participates. The caps include Luna 102,400,
Gemini 52,428, DeepSeek 307,200, Agnes 52,400, and unstated metadata 6,553.
No transcript tokenizing or context-window calculation occurs on this path.
The prompt is unchanged; askForSummary's 4,096 default and describe-run behavior
are untouched. Compact gains no size-based disable condition; automatic
compaction and its recorded group are unchanged.

**Both memory ceilings are removed.** Short and long memory remain strings,
but have no character cap, and /memory no longer returns limit. Inspection also
found a separate 40,000-character compaction-summary ceiling. That had to go:
a cap allowing roughly 410,000 characters cannot coexist with a record that
rejects them. Other transcript validation and record-count limits remain.

**A refused write is visible.** The compaction-memory PATCH reports both non-OK
responses and rejected transport promises through notice. Its successful reply
only merges into the same session, not a conversation opened while it was in
flight. The sibling branch save already reported rejection and was left alone.
The in-memory summary and compaction history remain available if saving fails;
this is notification, not an automatic retry or an atomic server transaction.

**Disk edits are read at the boundary where they matter.** Store reload(id)
validates the requested id and the file's matching session id, normalizes absent
or invalid compactions to [], and replaces the cached entry. An unreadable or
missing file logs session_unreadable and leaves the cache intact. GET
/sessions/:id reloads before get; ordinary get and list, including the per-turn
path, do not gain a disk read. An edit not yet opened can still be overwritten
by a cached save; this is reload-on-open, not filesystem watching or merging.

**Proven:** 14 added tests; 82/82 focused tests pass. Generated summaries of
12,021 and 410,000 characters survive memory PATCH, compaction-record PATCH,
GET reload, and a new store. Budgets cover metadata precedence, fallback,
rounding and the minimum. Tests execute the panel save handler's refusal and
transport-error paths and exercise cached list versus disk-edited GET, bad
JSON, mismatched ids, missing files, and hide/unhide reloads.

Root npm test: 1,010 total, 983 passing, 15 failing, 12 skipped. Fourteen failures
reproduce in unchanged HEAD; the fifteenth reproduces there using synthetic
subscription metadata matching local effort. The older supplied baseline was
not the current checkout's baseline. Details and retained logs are in PLAN.md.

**Live after restarting 8787:** Chrome 19222, dedicated test session
c-mtw50n2h-lych, codex/gpt-6-astra, wrote a 465-character summary equal to its
compaction record. It survived a swap. A direct JSON edit appeared on the next
swap, 491 characters including its marker. The exact reported conversation
c-mtw1pn8u-p4dk was absent, so its recovery remains blocked, not silently
substituted with another conversation. Test sessions and evidence were retained.

**Accepted risk:** 20% output headroom is not a proof that a full transcript fits
a small remaining context window. A provider may still refuse it. A very large
summary also rides every subsequent system prompt; there is deliberately no
fixed ceiling or length instruction. If summaries prove too large in practice,
the agreed lever is a word target in the prompt, not truncating the useful end
with a smaller cap.


## D193

### Browser context says what it is doing, and picks from the page you point at

Five reports in one pass: Page and Tabs sat silent for seconds, Escape often did
nothing during a pick, a pick only worked in one of several visible pages, a tab
got a tag that duplicated its own reference line, and subscription models were
refused images every adapter already sends.

**The wait had one cause, and it was a missing timeout.** Finding "the tab in
front" asks every open tab for `document.hasFocus()` and `visibilityState`, all
at once, and waits for all of them. No call carried a bound of its own, so each
inherited the CDP transport's twenty seconds: one tab blocked on an `alert`, a
discarded tab or a crashing renderer held Page and Tabs while every other tab
had answered in milliseconds. Each probe call now carries 1.5 seconds and a tab
that misses it is skipped, which is the treatment an unreadable tab already got.
Measured against the real browser afterwards: three tabs, about 70ms.

**And now it is visible.** `POST /browser/page/stream` and
`POST /browser/tabs/stream` run the same work as the plain routes and write
server-sent `step` frames as it happens — connecting, how many tabs, each tab
answering or being skipped by name, which one was chosen and why — then exactly
one `result` or `error`. The worker relays them on a new `PORT_BROWSER`. Page
pins its balloon open and rewrites it per step, ending on "Attached: title" or
the error; Tabs shows a spinner, elapsed seconds and the log lines, folded into
a `<details>` once the list is drawn. The plain routes remain for other callers.

**Ambiguity is broken by the last-focused tab, and says so.** While AIDA's panel
has focus no page reports `hasFocus()`, which is exactly when its buttons are
clicked, so two windows side by side meant two visible candidates and document
order choosing between them. The panel now sends the active tab of Chrome's
last-focused *normal* window as a `hint`, matched by URL then title, because a
CDP target id and a `chrome.tabs` id number the same tab differently. It is used
only to break a tie, and the step line says it was a tie-break, not a reading.

**A pick listens in every visible tab.** The overlay used to go into the focus
probe's single guess, so the page under the mouse was often not the one waiting
for the click. It is injected into each visible tab now; only the one under the
pointer draws a box, because `mousemove` only reaches that window. The first
page to answer — a click, a click on nothing, Escape — wins, and the others are
told to cancel with `elsewhere` rather than left with an overlay for forty-five
seconds. Background tabs are skipped: nobody can click them. A named tab is
still exactly that tab.

**The second press cancels, because Escape cannot be relied on.** Escape is
heard by the page, and the page does not have the keyboard when the press that
started the pick landed in the panel. `POST /browser/pick/cancel` ends the
waiting pick through the same `__aidaPickCancel` hook, and the pick resolves as
`cancelled: 'button'` — an answer, like every other cancel, not an error.

**A selector tag finds its element again.** Clicking it runs
`POST /browser/reselect`: the tab is activated first, then the page looks for
the mark, then — if a re-render dropped it — for the recorded clues. A clue
match must share the tag and score at least four across path (2), each stable
attribute (2) and the start of the text (3), so a different button in the same
place is not taken for the one picked. Found that way it gets its old number
back, or the next free one if another element has taken it, and the panel
updates the tag and swaps the reference line in the draft. Found either way, it
is scrolled to, outlined, and its reference is put back in the textbox.
`{ found: false }` — element gone or tab closed — removes the tag with a
notice, because a selector pointing at nothing is worse than none: the model
would act on it. A browser that could not be reached leaves the tag alone;
nothing looked, so nothing was learned. `RESELECT` is built by a function so
the clues travel as JSON, and like the other injected scripts carries no
backslash in its template.

**A tab is its reference line, not a tag as well.** Page never made one. Tabs
did, and the tag was a second copy of a fact that already sat in the draft and
disagreed with it as soon as either was edited. The Tabs group is gone from the
bar and the tab picker no longer writes to the attachment list — which also
retires the hazard it kept re-creating, where each new kind of attachment was
one more thing a tab attach could evict.

**Subscription models see.** `modelTakesImages` read `images === true` off the
model entry, and subscription models are stored as bare names with no entry to
carry it, so every one was refused a picture the adapters send. For `claude`,
`codex` and `antigravity` it is now true unless an entry says `images: false`.

**Ctrl+V attaches a picture** through the same resizer as Image…, including the
warning when the chosen model cannot read it. Only when the clipboard has no
plain text: spreadsheets and word processors put a rendered image beside copied
text, and attaching that on every text paste would be wrong far more often than
right. Screenshot tools and "Copy image" carry none, so they attach.

**A worker that predates the port answers nothing at all.** An MV3 worker
ignores a `connect` to a port name it has no listener for — no message and no
disconnect — so `browserSteps` treats eight seconds without a first event as
`extension_stale` rather than waiting for ever. The agent writes its first step
the moment the request arrives, so a live worker is never close to that.

**Proven:** 8 new tests in `browser-tabs.test.js` and 5 rewritten across it and
`chat-ui.test.js`; all 13 fail against the previous source. They cover the
steps in order down to the skipped tab, the probe bound on every attach and
evaluate, the last-focused tie-break and its fallback, a pick injected into
every visible tab but not a background one with the other page cancelled and
both detached, the second press resolving a waiting pick as `button`, reselect
activating the tab before it looks, both `found: false` reasons, the built
`RESELECT` parsing with no escapes, and the streamed routes' frames, error frame
and 400. Root `npm test`: 1,019 total, 997 passing, 15 failing, 7 cancelled —
the same 15 failures and 7 cancellations as a clean checkout (1,011 total),
diffed by name. Live, read-only: `list` and `read` against Chrome on 19222
reported every step, 0 focused and 1 visible with a terminal in front.

**Not yet exercised live:** the multi-tab overlay, the button cancel and
reselect in real pages, which inject into open tabs and wait for a restart of
8787 and a reload of the extension. The clue threshold is a judgment, not a
measurement: a page that rebuilds an element *and* changes its text and
attributes will lose the tag, which is the intended side to err on.


## D194

### A dropped socket was being reported as a finished turn

Switching conversations and coming back showed *"This turn ended before the
reply was written."* The turn had not ended. It was running on the agent the
whole time — found live: `n-a47a1fbc`, session `c-mu34zsnp-crct`, still running
thirty-five minutes later with **0 subscribers**, while its conversation drew
the empty line for it.

Two panel-side faults, one cause each.

**A cut socket ran the wrong ending.** `port.onDisconnect` distinguishes a clean
`closed` from a channel that went away underneath a turn, and the second branch
recorded the message and then wrote a note saying *the turn was cut, not
completed*. That sentence stopped being true on 2026-08-25, when a turn became
something the agent owns ([D173](#d173)): a disconnect is a reader leaving. The
note was the visible half. The damaging half was `finish()`, which deletes the
conversation's entry in `liveTurns` — so the one record saying "this
conversation has work in it" was thrown away for a turn that was still working.

**And the map is panel memory, which `openSession` trusted.** `attachLiveTurn`
reads `liveTurns` and nothing else, and the only thing that fills it from the
agent is `refreshLiveTurns`, called when the Chat tab opens. After the delete
above there was no path back: every swap into that conversation found no mark,
attached nothing, and rendered the stored assistant message — which is `''`
until the turn writes a word, and renders as the line at the top of this record.
The transcript was accurate about the record and wrong about the world.

**So the agent is asked, every time.** `reattachLiveTurn()` is
`refreshLiveTurns()` then `attachLiveTurn()`, and `openSession` ends with it
rather than with a map lookup. One `GET /chat/turns`, the same call the tab
already makes, against the only thing that knows.

**And a cut asks before it concludes.** The record is written first, unchanged —
whatever ran and whatever was said is on disk whichever way the answer goes.
Then the agent is asked. If it still has the turn: pick it up again when that
conversation is the one on screen, and leave the mark for the swap back when it
is not. The note claiming the turn was cut is now only reached when the turn
really is gone.

**Proven:** two tests, both failing on the previous source — that
`reattachLiveTurn` asks before it attaches and that `openSession` awaits it, and
that the cut branch records, then re-asks, then re-attaches for the current
conversation, with the retry note after the question rather than instead of it.
Root `npm test`: 1,020 total, 998 passing, 15 failing, 7 cancelled — the same
set by name as a clean checkout.

**Panel-side only.** The agent needed no change; it had been doing the right
thing throughout, which is why the turn was still there to find. A live turn
stranded by the old behaviour is recovered by reloading the extension and
opening its conversation.


## D195

### Watching the wire is a shipped tool, not a script rewritten per conversation

The strings pinned in `captured-user-agents.test.js` were found by hand: a
throwaway venv, eighty lines of mitmproxy Python written twice, `settings.json`
patched and restored, and a five-minute self-destruct. It worked. It also left a
venv, two manager scripts and a `proxy-state.txt` on disk that are still there,
and it put the part that must not be got wrong — the restore — in prose the
model re-derived each time.

So the machinery is `proxy/capture.mjs` and the skill is `traffic-capture`,
which is the division `cdp/cdp.mjs` and `browser-control` already use. The
loader requires it: *a skill never ships executable code*
([skills/index.js](agent/src/skills/index.js)).

**Only the AIDA browsers, and only by restarting one.** Routing means
`--proxy-server`, which is a launch flag — a running browser cannot be moved
onto a proxy. `start` closes the named instance with `Browser.close` (not a
kill; that profile is mid-write), relaunches it through the repository's own
launcher, and `stop` puts it back. Proxying another application, editing another
program's settings, a system-wide proxy and installing the CA into the OS trust
store were each considered and declined; the skill does not describe them
either, or the model would try them.

**Two costs, taken deliberately.** The browser runs with
`--ignore-certificate-errors`, so for the length of a capture it accepts a
forged certificate from anyone, on a profile holding real logins. And bodies are
recorded in full, so the files hold credentials. The mitigation is the deadline
and `stop`; `--redact` masks the four credential headers and writes no raw flow
file, because a flow file cannot be redacted without an addon and a
half-redacted file invites being shared.

**The launcher gained a pass-through**, `-ChromeArgs` / `--chrome-args`,
appended last. Deliberately not a `-Proxy` switch: the launcher starts Chrome,
and teaching it what a proxy is would put half of this in a PowerShell script
where it cannot be tested.

**Three things only the live run could have told us**, and all three were wrong
first:

*The readiness check asked the proxy for a URL.* Port 18889 was probed with
`GET /json/version`, the way the CDP port is — and mitmproxy answered *"Request
destination unknown"*, because a proxy is not a web server. The check never
passed, `start` reported that mitmdump had not started, and the mitmdump it had
already spawned was left holding the port with no `state.json` beside it, which
is a capture `stop` cannot find. Readiness is now a TCP connection opening, and
a failed start kills what it spawned.

*The launcher was detached, and detaching did nothing.* Not "started and
failed": nothing ran, and `launcher.log` was empty, because a shell that runs
its children in a job object takes the whole tree down when the parent exits.
The fix is to wait for the launcher — what survives is what the *launcher*
starts, and Chrome is still there when it returns. Waiting also makes a failure
legible, which is the second half of the same bug: the first version sent its
output to nowhere, so diagnosing it meant re-running the launcher by hand.

*The deadline could not be left to the watchdog* for the same reason. It is
still spawned, and every later command also stops a capture whose deadline has
passed — a browser trusting any certificate is not something to leave to a
process that may already have been killed.

**Proven:** 12 tests in `traffic-capture.test.js`, and a live pass on 19223.
Chrome came up carrying both flags, 5.2MB of decrypted HTTPS was recorded
including Chrome's own updater user-agent, `status` reported the sizes and the
deadline, and `stop` left the browser back up with **zero** capture flags on its
command line, no mitmdump running and 18889 closed. A capture planted with a
past deadline was stopped by the next command, browser restored.

**Not covered:** the watchdog surviving in a shell that does not kill it — the
opportunistic check is what this relies on here. And the `.sh` launcher's
pass-through is asserted as source, not run; this machine is Windows.


## D196

### Capture stops being about the browser

[D195](#d195) shipped a capture that could only see AIDA's own browsers, and only
by restarting one: routing meant `--proxy-server`, a launch flag, so a program
already running could never be captured as it stood. That is a narrow tool for a
question — *what does this client really send?* — that is not about browsers at
all. It is replaced rather than extended.

**mitmproxy's local redirect mode is the whole unlock.** `--mode local` takes
traffic out of the socket layer, so anything already running is recorded as it
is: nothing restarted, no proxy setting written, no environment variable set.
Measured here without administrator rights, against a named process. `--app`
names processes and repeats; with none, it is every process on the machine,
which is the default by decision. `--hosts` narrows by destination. `--system`
additionally points the Windows proxy setting at the capture — and adds a
`regular` proxy for it to reach, because a redirector listens nowhere and there
would otherwise be no address to name.

So `--app chrome.exe` is the old feature with none of the cost, and the browser
path went, taking the `-ChromeArgs` pass-through D195 opened in the launchers
with it. A hole nothing uses is a way in that nothing tests.

**What a capture now changes, and what undoes it.** mitmproxy's CA is added to
the *current user's* trust store, which is what makes intercepted TLS work at
all and is the most invasive thing in this repository: until it is removed,
anything that CA signs is trusted by every program reading the Windows store. No
administrator rights, nothing outside the account. `stop` removes it, the
deadline removes it, and any later command removes it once expired — three
routes, because leaving it is the failure that matters.

**Four things only running it could have shown.**

*A local redirector has no listener.* Readiness was a TCP probe, so `start`
reported that mitmdump had not started while it was running perfectly. Every
mode writes its CA at startup, and that file is the signal now. The log cannot
be: writing to a file, mitmdump block buffers, so its first lines take seconds
to arrive — which also explains a capture that reads as zero bytes moments after
a request.

*Spawned plainly, the proxy dies with the command that started it.* Measured
both ways in one run: plain spawn gone, detached spawn alive. So `start`
reported success and recorded nothing, with empty logs because the buffers went
with the process. The rule is not "always detach" — the launcher in D195 needed
the opposite — it is **detach what must outlive the command, wait for what must
report.**

*A per-capture CA is wrong in a way only the second capture shows.* The store is
keyed by subject and every mitmproxy CA is called `mitmproxy`, so the second
capture installed a different certificate under the same name; TLS failed with
an SSL error, with a stale CA from a capture nobody stopped sitting beside it.
One authority, in `.aida/proxy-ca`, makes trusting and untrusting idempotent and
makes `-delstore mitmproxy` mean exactly one thing.

*Some clients ignore the Windows store.* MSYS curl refused the intercepted
certificate where PowerShell accepted it; Node, Python's `requests` and Git's
bundled curl are the same class. The skill says so rather than pretending the
CA install covers everything.

**Proven:** 17 tests, and a live pass. `--app powershell.exe` intercepted a
request that returned **200 under full certificate validation** — interception
and trust together — with the flow in `capture.log`. `--app curl.exe` recorded a
real request. After `stop`: zero mitmproxy CAs in the user store, no mitmdump
running, `ProxyEnable` back at 0. Root `npm test`: 1,037 total, 1,015 passing,
15 failing, 7 cancelled — the same set by name as a clean checkout.

**Off unless a config names it.** The manifest carries no `auto` block, so
unlike every other shipped skill no model switches this one on by being capable
enough. Using it puts a certificate authority in the user's trust store, and a
capability that changes what the machine trusts is not one to acquire by being
large. `requires` stays, because it binds however the skill is switched on.
Asserted: the largest model does not get it, naming it in `config.skills.chat`
does, and `disabled` still wins.

**Not covered:** `--system` end to end (the registry pair is unit-tested and the
second mode is asserted, but no live run moved the machine's proxy setting), and
the watchdog surviving in a shell that does not kill it.


## D197

### A tick list belongs to the account that made it

Reported from a fresh install: sign in, and the model does not apply — the boxes
have to be cleared by hand first. The cause is one line of policy meeting one
line of state. `ensureDefaultSelection` seeds a connection's models **only when
it has never chosen**, and "has chosen" is `Array.isArray(record.models)`. So a
tick list left behind by a previous account is not corrected by the seeding; it
is the thing that stops the seeding running. The dropdown then fills with the
models of whoever was signed in last, which on this account do not answer.

Absence is told apart from `[]` on purpose — an emptied list is a person saying
"show me nothing" and must survive a refresh ([D162](#d162)) — so the fix is not
to seed more eagerly. It is to clear the selection at the two moments it stops
being true: **signing in and signing out.**

`clearSubSelection` removes `models` and `limits` and keeps everything else, so
a connection goes back to having never chosen without losing its credential or
its address. `limits` goes with the ticks because it describes that account's
models rather than these. The sign-in clears **before** it seeds, which is the
whole point: clearing after would be a no-op against a seeding that had already
been skipped. The sign-out clears before the record is deleted rather than
relying on the delete, because the store rebuilds a record from a CLI credential
file when it finds one, and a signed-out subscription must not come back wearing
the last account's ticks.

**GitHub Copilot and Cursor are gone from the Subs list.** They were descriptor
rows with `built: false` — cards you could fold and never sign into. Two rows
that do nothing are two rows to explain.

**A live credential was printed again, and the fixture is fixed this time.**
`withHome` in `subs.test.js` made a throwaway `.aida` and left `USERPROFILE` and
`HOME` pointing at the real ones — so `readSub`, which re-syncs from the CLI
credential files under `os.homedir()` on every call whatever home it is handed,
answered with the machine's **live Anthropic refresh token**, and an assertion
diff put it on stdout. This is the same trap as [D191](#d191)'s: it was fixed in
`subs-codex-claude.test.js` and never applied here, which is the second time
that row has cost something. Both homes are now swapped for the length of a
test. **The exposed token needs rotating.**

**Proven:** two tests. The store one asserts that clearing removes the ticks and
the limits, leaves the credential and the address alone, and is idempotent. The
route one asserts the ordering inside the callback — cleared before seeded, or
the seeding never runs — and drives a real sign-out through `POST
/subs/:id/logout` to assert the ticks are gone afterwards. Three placeholder
assertions in `subs.test.js` were rewritten to say the list is exactly the three
built subscriptions. Root `npm test`: 1,040 total, 1,018 passing, 15 failing, 7
cancelled — the same set by name as a clean checkout, in both directions.


## D198

### Ticks for the sources that never had them, and effort where it is spent

Four complaints about the Models view, and three of them are the same
complaint: a control that describes is not a control that applies.

**A local or API model is offered in Chat only once it is ticked.** A
subscription has had a tick list since it had more models than anyone wanted;
the other two sources had none, so the Chat dropdown was every model in every
catalog — a dozen OpenRouter ids beside one local weight, most of them without a
key on this machine. `.aida/models.json` holds them, keyed by provider, and
`GET /providers` reports each one's list as `selected`.

**Nothing is seeded.** That is the opposite of the subscription rule
([D162](#d162), [D197](#d197)) and it is deliberate, because the two lists
answer different questions. A subscription's models are the *point* of signing
in: all of them, until you say otherwise. An API catalog is a list of what a
vendor sells, so seeding it would fill the picker with models no request could
be paid for. The consequence is that absence and `[]` say the same thing here,
and nothing has to tell them apart — which is why that store is forty lines
where the subscription one could not be.

**The cost, stated plainly:** an existing install's Chat picker loses its local
and API entries until they are ticked. A conversation bound to one of them keeps
its binding and refuses to send, which is what an un-ticked model already did
([D188](#d188)) — the binding is a record of a choice and is not quietly moved.

**The tabs read Subs, API, Local, Web**, and which one was open is remembered in
`.aida/panel.json` beside the card folds. Web led because it was the one source
that needed nothing installed and nothing paid for, and a signed-in subscription
has taken that place. Remembered in the agent rather than `chrome.storage` for
the reason the folds are: one agent is looked at through several windows.

**Reasoning effort has left the Models view for the composer that spends it.**
There were two controls asking one question from two places, and they answered
differently — the Models one set a provider-wide *default* while Chat's sets the
rung **this conversation** runs at ([D188](#d188)). A dial on a tab that only
describes models, which then does not apply to the conversation you go back to,
is worse than no dial. The stored default survives and still seeds a
conversation that has never chosen; it just has no dial of its own. The thinking
switch stays, because it is the provider's template argument and has nowhere
else to be set.

**A stored rung outlives the ladder that offered it.** Antigravity read
"medium (not offered)" everywhere: the rung was written when this store had one
shared default and survived the descriptor narrowing to `['none']`, on a
subscription whose request body has no effort field at all. `subEffort` now
clamps to the rungs the caller names. Reporting a setting that cannot be sent is
the wrong kind of honesty — nobody chose it here.

**The suite had already written this one down.** `codex defaults to luna at max
effort, and claude to opus-5 at high` asserts `byId.antigravity.effort === 'none'`
and had been **failing on this machine** for exactly this reason — `createSubs()`
with no home reads the real `.aida/subs/antigravity.json`, stale rung and all.
It was counted among the standing failures rather than read. A test that fails
only where the bug is reachable is the test doing its job.

**A row that carries a tick is a `<label>`.** Both provider rows were `div`s —
one of them with a variable already named `label`, which is the tell — so the
only thing you could click was the 13px box beside 200px of dead model name.
The subscription list and the tab picker had been labels all along. The key chip
inside one needs `preventDefault`, not just `stopPropagation`: activating the
label is the click's *default action*, so stopping the bubble leaves it happening
anyway and pressing "no key" also toggled the model.

**Proven:** 22 tests in `model-ticks.test.js`; with the changed files stashed,
13 of them fail. Root `npm test`: 1,062 total, 1,041 passing, 14 failing, 7
cancelled — no name fails that did not fail on a clean checkout, and one that
did now passes, which is the one above.


## D199

### Stop killed the wrong process, in the wrong order, and left the window open

Asked a plain question — does `stop-aida` close its PowerShell window or leave
one sitting there? — and the answer turned out to be neither: on Windows it left
the window **and** the agent came back.

The launcher builds a tree three deep, which is what both faults turn on:

```
powershell.exe -NoExit -EncodedCommand "...AIDA agent :8787..."   <- the window
  node agent/src/supervisor.js                                    <- the watchdog
    node agent/src/index.js                                       <- the listener
```

**The window was never found.** The script took the listener's *parent* and
tested it for an `-EncodedCommand` that decodes to `AIDA agent`. That test is
right and stays; it was applied one level too shallow. The parent is the
supervisor, whose command line is a plain `node agent/src/supervisor.js`, so the
match failed every time and the "closing its console window" branch had never
once run. It walks the ancestry now.

**And the agent restarted.** `Stop-Process -Force` is a `TerminateProcess`,
which reaches Node as a non-zero exit code with **no signal** — indistinguishable
from a crash. `shouldRestart` declines only for `SIGINT`/`SIGTERM`, so the
supervisor did exactly its job and put the agent back after its 500ms backoff.
Measured this session, by accident: a force-kill of the child was how the new
code got loaded in the first place. The fix is ordering — the watchdog first,
then the thing it was watching, then the window.

**The check could not have caught it.** Step 4 slept once for 600ms and read the
port. That is 500ms of backoff plus a node start, so the usual outcome was a
free port read in the gap and `agent stopped; port 8787 is free` printed over an
agent on its way back up. It polls now, and the port has to read free twice.

**`stop-aida.sh` was right all along, for a reason worth naming.** It sends
`SIGTERM`, which is the one exit the supervisor reads as *stopped* rather than
*crashed*, so it declines to restart and then exits on its own — nothing holds
its event loop once the child is gone. Windows has no equivalent to send, which
is exactly why the `.ps1` has to reach for the supervisor by hand. The
platforms differ in what they can express, not in what they want.

**Proven:** the ancestry walk was dry-run against the live tree before anything
was killed — listener `26576`, supervisor `50932`, window `50480`, all three
found, where the old test found no window. Two tests in `chat-ui.test.js`: the
ordering and the ancestry walk, which fails with the script stashed, and a
regression guard on the `.sh` sending TERM before KILL.


## D200

### One subscription, three houses' models, and a request shaped for one of them

Antigravity resells Gemini, Claude and GPT-OSS behind one endpoint, and AIDA
built one request for all of them. Gemini answered it. Claude did not, and it
failed in three separate places — each one hidden until the one before it was
fixed, which is why this is written down in the order it was found.

**Every message: the output ceiling belonged to another model.** `describe()`
read limits for `currentModel()` — whatever the provider was pointed at — while a
turn names its own ([D188](#d188)). A conversation bound to Claude, on a
provider pointed at Gemini, went out with Gemini's `maxOutputTokens: 65536`
against Claude's 64,000 and came back `Request contains an invalid argument`.
`chat.js` had been passing `describe({ model })` all along; the adapter ignored
the argument. Limits are read for the turn's model now, and an ask above the
ceiling is clamped, because above it is only ever a 400.

**The body now matches the IDE's, from fields the backend publishes.**
`fetchAvailableModels` states a `thinkingBudget` and `supportsThinking` per model
— 1024 for Claude, 8192 for GPT-OSS, 1001 / 4000 / −1 across the Gemini
variants — and the IDE's captured requests carry exactly those numbers in
`generationConfig.thinkingConfig`. They are stored with the other limits and
sent the same way, with `includeThoughts: true`. `temperature` is **not** sent
beside them: the IDE never does, and the Anthropic side rejects a temperature
other than 1 with thinking on. `systemInstruction` carries `role: 'user'`, as
the IDE's does. A record from before these fields were stored sends exactly the
request that went out before — nothing is invented for a model that said
nothing.

**After a tool call: empty parts.** Claude streams `{ text: "" }` either side of
a function call. Replayed verbatim, the backend made each one an Anthropic text
block: `messages.1.content.0.text.text: Field required`. Gemini's side shrugs at
them, which is why every Gemini tool loop worked.

**With thinking on: fragments.** Claude's reasoning arrives as a `thought` part
per streamed chunk, with the signature on a later part of its own. Replayed as
it came, each fragment became its own thinking block and every unsigned one was
refused: `thinking.signature: Field required`. The IDE never sends fragments —
its capture shows one `thought` part per turn holding all of the reasoning,
signed, for Claude and Gemini alike. So a run of thoughts is joined at replay,
and **a signature ends a run**: two signed thoughts are never folded together,
so no signature is lost or moved onto reasoning it did not sign. That is what
keeps this inside [D181](#d181)'s verbatim rule rather than against it. Shaped
at replay rather than at collection, so a conversation already saved works again
without a rewrite.

**Not a body problem: GPT-OSS capacity.** Most attempts answered
`MODEL_CAPACITY_EXHAUSTED` (503) — and so did the IDE's own capture, for the
same model, on the same afternoon. When it had capacity it completed a full tool
loop with the new body. The backend's per-model experiments include
`retry_model_capacity_exhausted`, so the IDE retries this; AIDA reports it and
stops. That is a separate decision, not taken here.

**Proven live, through the real adapter and the real shell tool:** a first
message and a two-round tool loop on `claude-sonnet-4-6`,
`claude-opus-4-6-thinking`, `gemini-3.8-flash-high` and `gemini-3.1-pro-low` —
all pass, where both Claude models failed before — with the `generationConfig`
sent compared field by field to the IDE capture. Five tests in `subs.test.js`;
four fail with the adapter stashed, and the fifth is the guard that an old record
sends the old request. Root `npm test`: 1,069 total, 1,048 passing, 14 failing,
7 cancelled — no failing name that did not fail before.


## D201

### A tick turns an off-by-default skill on, for that conversation

`traffic-capture` was ticked in a conversation — its saved selection was exactly
`['traffic-capture']` — and never reached Overview. Two things, one of them a
rule and one of them the panel lying about the rule.

**The rule was narrowing-only.** A session's skill list could remove what
config and `auto` enabled and never add to it. That is right for a skill that
loads on its own and wrong for one that exists to be asked for: `traffic-capture`
has no `auto` block and no config entry *on purpose*, because it trusts a
certificate authority, and the only way left to ask for it was editing
`config.json` — which turns it on in every conversation rather than the one that
wanted it. **A tick is that asking, scoped to where it was asked.** A ticked
skill is now a candidate in its own right, and every gate still binds: the
surface it declares, `config.skills.disabled`, a provider pin, the requirements
floor, the shell. A tick is consent to a skill, never a way past what makes one
safe to send. Tools stay narrowing-only; this is about instructions, and a skill
still cannot grant a tool.

**The panel drew every box ticked** when a conversation had not chosen, with a
comment saying that was "what is actually true of the next turn". It was true
of every skill except the off-by-default ones — so `traffic-capture` looked
enabled and was not. Under the new rule it would have been worse than misleading:
the first click anywhere in the list saved every ticked box, which would have
switched every opt-in skill on without anyone meaning to. `/skills` now says
how each skill arrives in Chat without choosing — `config`, `auto`, or `null`
for off until ticked — and the boxes start from that, with the row saying "off
by default — tick to use it in this conversation".

**Proven:** against the live agent, with the request the panel actually sends,
the ticked conversation's Overview now lists `traffic-capture` on Codex,
Antigravity and Claude. Two tests in `chat.test.js`, both failing without the
change: the opt-in through the real `/chat/preview` — off untouched, on where
ticked, not in another conversation, and still refused for a disabled skill, a
surface it never declared, and a model under its floor — and the defaults
`/skills` reports with the panel drawing from them. The narrowing test beside
them is unchanged and passes. Root `npm test`: 1,071 total, 1,050 passing, 14
failing, 7 cancelled.

**Noticed, then fixed in [D202](#d202):** Overview's preview sent the provider and
not the conversation's model, so a requirements floor was checked against the
model the provider was pointed at.


## D202

### A skill's floor is measured against the model that will answer

The skill gate asked `provider.contextTokens` how big the model was. That is the
window of whatever the provider is **pointed at**, and a subscription serves
several models while a conversation is bound to one of them ([D188](#d188)) —
the [D200](#d200) output-ceiling fault again, this time in the skill gate. It was
not only Overview: the real turn composed the same way. The dangerous direction
is the quiet one — a conversation bound to a 32k model, on a provider pointed at
a million-token one, was handed skills written for 200k.

**Overview did not even send the model.** The panel sent the provider, and the
service worker destructures each message field by name, so a `model` added in the
panel alone would have vanished in transit — the trap `flow-ui.test.js` exists to
catch. It is threaded through panel, worker and client now, and the preview route
falls back to the conversation's own binding when the model is not named, so an
older panel still previews the right model.

**`skillWindowFor`, not `contextWindowFor`.** The existing helper answers "how
much room should compaction assume" and falls back to 128,000; a floor must treat
an unknown window as unknown or a small model gets a large skill on a guess. The
order: a local runtime's opened `contextSize`; the named model's entry in
`models`; the adapter's `describe({ model })` **only if it answers for that
model** — a subscription's `models` is just what is ticked, so an unticked model
the backend sized would otherwise read as unknown, and an adapter that ignores
the name must not lend its active model's number; and the provider-wide window
only when it is about this model. Antigravity's `describe` reports `contextTokens`
per model for this.

**One test changed on purpose.** `the session id survives every hop` pinned the
client's body as the literal `{ provider, system, sessionId }` — beside a comment
warning that pinning the exact literal fails the next time a field is correctly
added. It did. It checks for the field now, as that comment says.

**Proven live:** the same conversation previewed on Antigravity lists
`traffic-capture` for `claude-sonnet-4-6` (250k, not ticked) and
`gemini-3.8-flash-high` (1M), and not for `tab_flash_lite_preview` (16k); Codex
still lists it. The preview's output ceiling follows the named model too — 64,000
for Claude, 4,096 for the lite model. One test in `chat.test.js`, failing without
the change, drives both directions through the preview and the real `/chat` turn,
an unknown window, an unticked model sized by name, and an adapter that ignores
the name. Root `npm test`: 1,072 total, 1,051 passing, 14 failing, 7 cancelled —
no new failing name.


## D203

### A page is not one document, and the picker only ever saw one of them

The Selector button could not mark anything inside an iframe, and a mark inside
one would have been useless anyway.

`pick()` sent its overlay through a single `Runtime.evaluate` on the page
target, which runs in the **top frame's main world and nowhere else**. Three
independent consequences, each sufficient on its own:

- the overlay's listeners are on `window` in the top document, and events inside
  an iframe never reach it — so no hover box was drawn and the click went
  through to the frame's own page, which is exactly the reported symptom of the
  picker ignoring the pointer;
- `document.elementFromPoint()` stops at the frame boundary, so the best it
  could have returned is the `<iframe>` element rather than what is inside it;
- a cross-site iframe is a **separate CDP target** of type `iframe`, and `isTab`
  keeps only `page` targets, so that frame was never enumerated at all.

And `evaluateIn` had no frame selection either, so `CDP eval` — the model's only
route to a picked element — always ran in the top frame. **A selector that does
not say which document it belongs to reads as a selector that is gone**:
`querySelector` returns `null`, and the skill's instruction for a null mark is
to hunt for the element by its clues and re-stamp it, which it would then do in
the wrong document.

**Measured first, because the mechanism decides the shape.** Chrome 152, against
a page carrying a same-origin frame, a cross-origin frame on another port, a
cross-*site* frame and a frame nested inside that one:

- **Same-process frames** — same origin, *and* cross-origin but same-site,
  because a site is scheme plus registrable domain and a port is no part of one.
  `127.0.0.1:8901` and `127.0.0.1:8902` share a renderer; `localhost` and
  `127.0.0.1` do not. They appear in `Page.getFrameTree`, and `Runtime.enable`
  replays one `executionContextCreated` per frame carrying `auxData.frameId` —
  that context id is the frame's main world.
- **Out-of-process frames** are their own targets and are **absent from the
  parent's frame tree**, so the tree alone cannot find them.

`Target.setAutoAttach` is the documented way to reach the second kind and is
**not** used. On a browser with nothing attached and no auto-attach anywhere,
`Target.getTargets` already lists every out-of-process frame carrying
`parentFrameId`, including one nested inside another, and attaching by id and
evaluating in it works. One call gives the whole tree with its parent links,
where auto-attach needs a subscription per level and a `sessionId` that only
arrives on an event — which this `CdpSession` drops, because its dispatcher
passes `params` and not the envelope.

**Main world, not an isolated one.** `Page.createIsolatedWorld` is shorter and
would have worked for the picker, since an isolated world shares the DOM — and
would have quietly not worked for `eval`, where the page's own globals are the
point. That asymmetry has been paid for here once already ([D4](#d4)'s
"MUST be the main world").

**The overlay goes in the document that will receive the events**, one per
frame, which is why nothing translates coordinates: `position: fixed` inside an
iframe is relative to that iframe's viewport and `getBoundingClientRect` is
frame-local, so a box drawn by the frame that saw the event is already in the
right place. The hint chip is drawn only where `window === window.top`, or four
frames stack four copies of the same sentence.

**The agent hands out the mark number.** `mark()` minted "highest in this
document plus one", and a cross-origin frame cannot read the top document's
marks — so two frames left alone would both mint `3` and one selector would name
two elements. The agent is the only party that can see every frame, so it scans
them all and gives each the same floor. Reuse-before-mint ([D112](#d112)) is
untouched.

**And the agent decides which frames are worth an overlay**, from their size, in
the same pass. A 1×1 tracking iframe reports `clientWidth: 0` and an ad-heavy
page carries a dozen of them. This could not be a check inside the page script:
`firstAnswer` resolves on the first answer of any kind, so a frame answering
"not me" instantly would end the pick before the user had moved the mouse.

**The frame travels with the mark**, as `picked.frame = { index, url, name,
kind }` and a fourth reference line naming `--frame N` — and **only** when the
element is not in the top frame, so the ordinary pick is unchanged and costs no
extra context. The index is a deterministic walk, not a promise about document
order; the **url** is the durable identity, which is why `reselect` prefers it
and why `--frame` takes either. A `--frame` that matches nothing fails with the
frame listing rather than falling back to the top frame, for the reason above.

**Proven live** on Chrome 19222, with the click dispatched through
`Input.dispatchMouseEvent` on the page target so the browser routed it as it
routes a mouse, rather than with a scripted `element.click()` that would have
proved none of the routing. All six frames of the local page were marked in
turn: same-origin (frame 1), cross-origin same-site (2), cross-site (4) and a
frame nested inside that cross-site frame (5), with numbers 1–5 unique across
every document and the tracking pixel (3) never injected into. A top-frame pick
came back with no frame on it. Then two real third-party embeds: YouTube's
player and OpenStreetMap's export frame, both marked inside their own process —
and the video was **not playing afterwards**, which is the capture-phase swallow
proven inside somebody else's frame. `CDP eval --frame 5` read the element back
after a reload that had destroyed the attribute, `reselect` having re-stamped it
by fingerprint in that frame; the same command with no `--frame` returned
`null`, which is the fault this entry is about. No overlay node was left behind
in any frame.

Root `npm test`: 1,089 total, 1,078 passing, 11 failing — the same eleven
user-agent assertions that were failing before this work, in `subs.test.js` and
`sub-user-agent.test.js`, neither of which this touched.


## D204

### A miss falls through to the frames, and `undefined` is not a miss

[D203](#d203) made every frame reachable and left `--frame` as the way to reach
one. That is a flag the caller has to know to pass, which means knowing the
element is in a frame before looking — and the whole fault D203 describes is
that you cannot tell from the answer. `null` is what a missing element and a
framed element both return.

So the flag is no longer required. `CDP eval` runs the expression in the top
frame; when the top frame answers **`null`** or **throws**, it runs it again in
each frame of the page, nested ones included, until one answers. The frame that
answered is named on **stderr**, keeping stdout the value alone — the split
`storage` already uses for its warning.

**`undefined` is deliberately not a miss, and that is what makes this safe.**
The two shapes a miss takes are `null` (`querySelector` found nothing) and a
throw (reading a property off that `null`). `undefined` is what a *completed
statement* looks like: `el.click()` evaluates to `undefined`, and treating that
as "not in this document" would run the click again in every frame of the page.
Over the wire a returned `null` and a returned `undefined` carry the same
`value`, so this is decided on `subtype`/`type` rather than on the value — the
one place where reading the value would have been wrong in a way nothing would
report. Measured live: a statement incrementing a counter ran exactly once and
only in the top frame, while a click on an element that exists only in a frame
nested two deep fell through and fired exactly once there.

The case this cannot protect is an expression that does something and *then*
throws — the effect has happened and the fall-through will try elsewhere. That
is what `--frame` remains for, along with cost: falling through attaches to
each frame, while a hit in the top frame pays nothing and costs exactly what it
did before. A `--frame` that matches nothing still fails with the listing.

Found nowhere, the **top frame's** own answer is returned or re-thrown, not the
last frame's: the caller named a page, and a stack trace from a document they
never asked about describes the wrong thing.

`evaluateIn` takes a `connect` seam now, the one `createBrowserTabs` already
uses, so the eight tests covering this run without a browser listening on
19222 — including the two that matter most: `undefined` ending the search, and
`false`/`0`/`''` counting as answers.

**Proven live** on the same six-frame page: a read of an element in the
same-origin frame, in the cross-site frame and in the frame nested inside it,
each with no flag, each naming the frame it was found in; a throw in the top
frame falling through the same way; an element that exists nowhere reporting
that it tried all five frames and returning `null`; and the two side-effect
measurements above.


## D205

### Attach opens the machine's own file dialog, because a browser cannot name a path

Attaching a file meant typing its full path. The obvious fix is not available:
`<input type="file">` hands back a `File` with a **name and no directory**, and
the File System Access API withholds the path just as firmly. That is the thing
those APIs exist to prevent, so no amount of panel code gets around it — and a
name with no directory is not something `Get-Content` can read.

So the dialog belongs to the **agent**, which is already the half of AIDA that
lives on the machine and is already trusted with its disk. `POST /files/pick`
opens a WinForms `OpenFileDialog` with `Multiselect`, and answers with exactly
what `POST /files/stat` answers for a typed path — same four fields, same
metadata-only rule. Picking a file in a dialog does not relax
[D131](#d131): the *path* is attached, and the contents are read by the model
through the shell, behind the approval card.

**The typed box stays.** Asked for directly, and right for two reasons beyond
preference: a path already in hand is quicker pasted than navigated to, and the
dialog is Windows-only for now — `picker_unsupported` is a first-class answer
with a reason attached, exactly as `capture_unsupported` is, and the box is what
that answer sends you to. Browse *attaches* rather than filling the box, which
is the one place the shape differs from what was asked: the box holds one path
and a pick holds six, and pressing Open only to then press Attach is confirming
the same act twice.

**A single-threaded apartment, or a named failure — never a hang.** A WinForms
dialog on an MTA thread is unsupported, and what it does is hang; from the panel
a hang is indistinguishable from somebody leaving the dialog open, so no timeout
can tell those apart. Checked rather than assumed: `pwsh` 7.6 on this machine is
STA already and takes `-STA`, which is passed as a host switch before `-File`,
and the script refuses with `picker_no_sta` if it ever arrives multi-threaded
anyway.

**The dialog needs something to be in front of.** The agent is not the
foreground process — Chrome is — and Windows will not let a background process
steal the foreground, so an unowned dialog opens *behind* the browser that asked
for it. It is given an owner: a one-pixel, transparent, topmost form that exists
for its z-order and nothing else. No P/Invoke anywhere, for the reason
[D135](#d135) sets out at length.

**The worker had to be held open, and this is the case that proves it.** MV3
kills the service worker after ~30s with no extension-API activity, and **a
pending `fetch` is not activity** — the fact `agent-client.js` keeps the chat
stream alive against. Browsing to a folder passes 30s often; the worker going
down takes the socket with it, so the dialog would be answered into nothing and
the panel told the agent is unreachable. The handler ticks
`chrome.runtime.getPlatformInfo` every 15s while the call is out, the same
two-fold margin the keepalive comment settles on.

**Several files are one line each, and the line is the unit.** The three-line
form repeated four times is twelve lines of mostly-repeated instruction landing
on top of the question you came to ask; the block that first replaced it could
not be edited a file at a time. A line can be: put back, removed, or deleted
from the middle without leaving a heading describing files no longer under it.
So each line carries the path, the size and how to read it, and stands alone —
there is no plural special case, and one file is one line too.

A path already in the bar is dropped rather than doubled — the bar is a set of
things attached, and the same file twice is one badge you have to press the
cross on twice.

**Pressing a file tag again checks it, exactly as pressing a selector does.**
Both are references to something outside the conversation that can stop being
true while the tag sits in the bar — a page re-renders, a file is moved — and
the tag is where you find that out. Still there: the line goes back, replaced in
place if the size changed rather than doubled, and the size is re-read because a
log is a file that grows. **Gone: the tag is removed and its line goes with it**,
because a path pointing at nothing is worse than no path — the model would act
on it and find out a turn later, at the cost of a request and an approval.

Only *gone* removes it. A file that exists but cannot be read is a permission to
fix, not an attachment to drop, and a request that failed before it reached the
agent learned nothing about the file either way — the same three-way split
`reselectElement` makes, for the same reason. A tab tag stays unclickable on
purpose: a tab is attached as the line already in the draft, so there is nothing
to put back and nothing to check.

Dismissing is a **200 with `cancelled`**, like a cancelled capture and a
cancelled element pick, and it leaves the popover open: you pressed Escape on
the dialog, not on attaching. One unreadable file out of six does not lose the
other five — it is named in `failed`, because silently attaching five of the six
you chose is something you find out about a turn later.

**Where the dialog opens is remembered** in `panel.json` as `lastFileDir`, taken
from a file that actually resolved, and never moved by a dismissal. That needed
the three setters in `panel-state.js` to stop each writing their own key: one
file holds everything the panel remembers, so a setter that wrote only its own
field would drop the models tab every time somebody attached a file.

**Found on the way past:** the path placeholder held a literal `0x07` where the
`\a` of `\aida-chrome` was meant — a heredoc escape from an earlier session,
rendering as `C:\Developmentida-chrome`. Fixed.

**Proven live**, against the restarted agent: six files in one pick came back
with metadata and no contents; the second dialog opened in the folder the first
was left in; Escape answered `200 {"files":[],"cancelled":"dismissed"}`; and
`panel.json` kept its `subsExpanded` and `modelsTab` across the write. Eleven
new tests in `file-pick.test.js` and five in `chat-ui.test.js`, all failing with
the source stashed — including the one-element-array trap, which is the
commonest pick and the one that would have broken first. One existing test
changed on purpose: `a mistyped path is caught before it costs a turn` looked
for the attach as a literal assignment to `attachedTabsContext`, which is now
`attachFiles()`; it still asserts the ordering it exists for. Root `npm test`:
1,114 total, 1,093 passing, 14 failing, 7 cancelled — the failing set identical
by name to a clean checkout, diffed both ways.

**Not yet exercised live:** the tag re-click is panel-side, and the extension
has not been reloaded since it was written. The agent half of it — `/files/stat`
answering `not_found` for a path that has gone — is covered where it always was.


## D206

### A file dialog is prevented at every attach, because nothing can close one afterwards

Driving a page into `<input type="file">` opened a **Windows** dialog. The
script that clicked was then finished and gone, and what was left on screen was
a modal window waiting for a person who had not asked for it. No CDP command
closes an OS window, so by the time it is up, every tool here is already out of
moves.

**The obvious fix does not exist.** Assigning a path to `input.value` is
forbidden by the HTML spec — a page may not state a path it was not handed — so
no expression passed to `eval` can do this, and the failure is silent: the
assignment is ignored and the input stays empty. This is [D205](#d205)'s wall
from the other side. That one was *a browser cannot tell you a path*; this one
is *a browser will not let you tell it one*. The same rule, and both times the
way through was to go underneath the page rather than through it —
`DOM.setFileInputFiles` here, the agent's own dialog there.

**Prevention, not a cure, and at every attach rather than at upload.**
`Page.setInterceptFileChooserDialog` makes Chrome fire `Page.fileChooserOpened`
and **show nothing**. `attachToPage()` turns it on for every target this client
attaches to, not only for `upload`, because the command that hits this is
usually the one that did not know it would — an `eval` that clicks an attach
button is enough. It is **per connection**, which is what makes that safe to do
everywhere: the socket closes when the command exits and Chrome goes back to
showing dialogs, so a person using that browser by hand still gets one, nothing
has to remember to put it back, and a crash cannot leave it off.

**Two ways in, because sites are built two ways.** `--selector` names the input
and is cheapest, and works on a hidden input, which most are. `--click` names
what a person would press and answers the intercepted event — the only route for
an input built on demand by the click, one in a closed shadow root, or a site
calling `showOpenFilePicker()`, which has no input element at all. All three
were built as a page and driven for real, not reasoned about.

**Measured, after reasoning got it wrong twice.** The first read of the evidence
was that a CDP click could not open a dialog at all: `Runtime.evaluate` with
`userGesture: true` reports `navigator.userActivation.isActive === false`, and
no dialog appeared. Both halves of that were wrong in an instructive way — a
dispatched `Input.dispatchMouseEvent` click *does* carry activation and *did*
open a dialog, and the reason it looked otherwise is the same bug that made the
dismisser find nothing:

  - **A file dialog is not a top-level window.** It is *owned* by the window
    that opened it, and an owned window is a descendant of its owner in the UIA
    tree, never a child of the desktop. Enumerating the desktop's children finds
    every ordinary window and misses the dialog completely — which read exactly
    like no dialog existing. A real one had been sitting open, unseen, for
    several steps.
  - **There is no Cancel button to press.** The modern common item dialog
    exposes Help, Organize, New folder, a view slider, filter dropdowns and
    search; neither `Cancel` by name nor `IDCANCEL` (`AutomationId` 2) is among
    them. `WindowPattern.Close()` is what works, and it is better than what was
    planned: it is the title bar's cross, so the dialog cancels through its own
    code path, and Chrome reports it as an ordinary dismissal.

**`dismiss` is UI Automation, not SendKeys**, which is a change from what was
asked for and a better answer to it. Sending `{ESC}` means dragging a window to
the foreground and then hoping; if activation misses, Escape lands in whatever
the person was actually typing in, and a tool whose failure mode is "cancelled
your unsaved work somewhere else" is worse than one that does nothing. Closing
the dialog in place needs no focus change at all. It is filtered to Chrome's own
processes — another application's "New version available" is a `#32770` too, and
one was open on the machine this was built on, which is how that filter earned
its place. No P/Invoke, per [D135](#d135).

**A timer that does not hold the loop open is a silent pass.** The wait for
`fileChooserOpened` was `setTimeout(...).unref()`, copied from the codebase's
other timers where it is right. Here it meant the process could exit before the
rejection fired, so "the click opened no chooser" became a success — invisible
live, because a socket was holding the loop up, and caught immediately by a test
with no socket in it.

**Eleven tests** in `browser-upload.test.js`, all failing with `cdp.mjs`
stashed. One of them had to be fixed the same way twice: a "this file must not
contain X" assertion and a header explaining *why* X is absent cannot both read
the whole file. D205 narrowed the pattern instead and that only moved the
problem, because the next explanation quoted the narrowed form too — so the
header is now stripped before the code is searched, and the prose is free to say
what the code may not contain. The skill needed the same correction from the
other direction: its first examples carried drive-lettered paths, which
`skills.test.js` forbids for the reason [D191](#d191) records.

**Proven live** against Chrome 152: files attached to a plain input, to a hidden
one behind a styled button, and to an input built only on click; the page read
back real names and byte counts; a dispatched click with interception off opened
a real "Open" dialog which `dismiss` then closed; the same click with
interception on opened none and delivered `fileChooserOpened` instead; and an
unrelated `#32770` belonging to another application was left alone throughout.
Root `npm test`: 1,125 total, 1,104 passing, 14 failing, 7 cancelled — the
failing set identical by name to a clean checkout, diffed both ways.


## D207
### The macOS arm of the file dialog, which is `choose file` and almost nothing else

[D205](#d205) built Attach's dialog and said it was Windows-only, with
`picker_unsupported` as the honest answer everywhere else and the typed box as
the place that answer sends you. `pick.js` also said what filling the gap would
take: an entry in `PLATFORMS` and a script beside `pick.ps1`, the way
`capture.js` is built. That is what this is.

**It is not a port.** `choose file` is an AppleScript verb that already does
what the Windows file assembles out of WinForms, so three of that file's four
hard parts have no counterpart: no single-threaded apartment to demand, no
`Add-Type`, no invisible topmost owner form. What is left is passing two
arguments in and getting valid JSON out. The contract is unchanged — one line
of JSON on stdout, a dismissed dialog as `ok:true, cancelled:'dismissed'` — so
`pick.js` parses both and cannot tell which one answered.

**The JSON is built in AppleScript, not in bash.** The obvious shape is to
print one path per line and split them, and it loses on the one input that
matters: a macOS filename may contain a newline, and a path is exactly the
string that has to arrive whole. A quote and a backslash are legal in a name
too. So the answer is assembled where the strings still have their edges, by an
`esc` handler that is tested by compiling the real file and calling it —
`/Users/x/we"ird⏎na\me⇥tab.txt` goes out and comes back byte for byte.

**Two arguments, through `argv`.** `osascript` takes the script as a file and
the rest as arguments, so nothing is interpolated into the source. A folder
called `" & do shell script "` is a name somebody is allowed to give a folder;
built into the script text it would be a command.

**The AppleScript is its own file** because bash 3.2 — what macOS ships at
`/bin/bash`, and what `capture.sh` is written against — cannot parse a
here-document inside `$( )`. Found by writing it the other way first.

**`on error number -128` is not AppleScript.** There is one error clause and
the number is a parameter on it. -128 is `userCanceledErr`: Escape, or Cancel,
and an answer rather than a failure — the same rule the Windows side follows
for `DialogResult` that is not `OK`.

Two differences are stated rather than smoothed over. A symlink stays a
symlink: `DereferenceLinks` exists on Windows because a `.lnk` is a few hundred
bytes of link data the model would read instead of the file, while a Finder
alias is resolved by `choose file` itself and a POSIX symlink is followed by
every later read. And bringing the dialog forward is a request — `tell me to
activate`, which needs no Accessibility permission — where Windows needs an
owner window; if it does not take, the dialog is still real and still
answerable from the Dock.

**The route stopped enumerating.** It decided "this machine cannot" (503) from
a list of two codes, which is a trap: the next arm adds a code, nobody updates
the list, and a missing capability starts reporting as a failure worth
retrying. The picker marks those errors `absent` now and the route reads the
mark. The codes stay apart — `picker_unsupported` for no arm at all,
`no_powershell` and `no_bash` for an arm whose shell is not installed — because
they send you somewhere different.

Linux still has no arm, and still says so.

**Live testing found two things the suite could not.**

*The dialog was drawn every time, and nobody could see it.* Two five-minute
runs went unanswered before the cause was found, and it was never that the
panel failed to open — `lsappinfo` shows macOS starting the **Open and Save
Panel Service** on cue. The panel belongs to whoever dispatches `choose file`,
and dispatched by `osascript` that is a process the window server registers as
`type="UIElement"`: no Dock icon, never frontmost. A real dialog, behind
whatever you were looking at, with nothing to click to raise it.

**Every activation AppleScript can perform was tried and measured, and none of
them moved it**: `tell me to activate`, bare `activate`, either with a delay
after, and the panel hosted in Finder or in System Events. The frontmost
application was read for each; it never changed. A `UIElement` process is not
permitted to take the front, and `activate` from one is ignored rather than
refused.

**`open -a` is honoured where `activate` is not**, because it goes through
LaunchServices rather than through an Apple event. So Finder is brought forward
that way and then asked to do the choosing: the panel is the Finder's, and the
Finder raises it. Measured `before=Code → during=Finder`, and a live pick
answered in 50 seconds where the two before it ran the full five minutes out.

**Verified live on macOS, 2026-09-21**, and the three that needed a person all
needed one: the panel in front and one file back through the whole chain; five
files ⌘-clicked, back in order, logged as `count:5` and never as paths; and
Cancel answering in 4.9 seconds with `{ paths: [], cancelled: 'dismissed' }` —
the time being the assertion, because a cancel that was *not* re-raised would
have fallen through and opened a second panel rather than returning.

That costs an **Automation permission** — *… wants to control Finder* —
prompted once by macOS. So it is *tried*, not required: a refusal falls through
to asking directly, which still works and still opens behind. Worse, and much
better than nothing. The one case that must not fall through is a cancel, which
is re-raised — without that, changing your mind in the Finder's panel would
open a second one behind it.

**A caution this cost an hour to learn.** The permission is granted per pair of
applications and the prompt appears *in the middle of whatever is running*. One
probe fronted Finder and the next appeared to work, which read as "hosting in
Finder is enough" — it was the prompt being answered, not the hosting. Any
measurement of this taken while a TCC prompt may have fired is worth nothing;
the ones above were retaken from a stated baseline, `open -a` on a known app
first and the frontmost application read before and during.

*`execFile` drops `detached`, in silence.* It builds the options it hands to
`spawn` from a fixed list — cwd, env, uid, gid, shell, windowsHide — and
`detached` is not on it. So the child never led a process group, and
`killTree`'s negative pid named the group the *agent itself* is in: the kill
failed `ESRCH` and the grandchild ran on. Measured — the child's `pgid` was the
agent's. Every timeout therefore left a `bash` and an `osascript` reparented to
init, holding whatever they were holding. `pick.js` spawns now, and a test
watches for a marker file a surviving grandchild would leave; it fails without
the change.

That second one also retires a claim this file used to make on the Windows
side's behalf — *killing the process closes the window with it, which is the
whole cleanup*. True where the dialog **is** the process. Not true wherever the
script merely starts one.

## D208
### A running command follows a clock, because the position test measures what it was just given

The transcript has two automatic scrolls and they ask different questions.
`scroll()` asks about **position** — move only while the view is already
within 120px of the bottom — and `catchUp()` asks about the **clock**: has the
reader touched anything in the last ten seconds ([D123](#d123)). Tool output
was wired to the first one, and the first one cannot answer for it.

Every caller appends before it asks. `scroll()` runs after `paint()`, after
`log.append(card)`, after the `<pre>` is rewritten — so the content that just
arrived is on screen when the slack is measured, and its own height counts
against that slack. Lifted out of `panel.js` and driven against a scroller
clamped the way a real one is, reader pinned to the bottom, ten writes:

```
+ 20px per write  ->  followed 10/10, ended 0px below the fold
+ 60px per write  ->  followed 10/10, ended 0px below the fold
+119px per write  ->  followed 10/10, ended 0px below the fold
+120px per write  ->  followed  0/10, ended 1200px below the fold
+300px per write  ->  followed  0/10, ended 3000px below the fold
```

A cliff, exactly at the slack. And `scroll()` holds no state, so nothing ever
re-arms it: one write over the line and the rest of the command plays out off
screen until the round ends. Prose mostly stays under it — `PAINT_MS` is 120ms,
so a paint is a line or two in a 345px panel — but `tool_output` is not
throttled at all, and a chunk of build log clears 120px on its first line.

So output that is still arriving asks the clock instead. `readerIsAway()` is
that question, in one place, and both scrolls now go through it — `catchUp()`
at a boundary, `follow()` on every chunk. The bargain is the one [D123](#d123)
already struck and is unchanged: a scroll of your own buys ten seconds, every
wheel, drag or key restarts them, and after that the view goes back to the end.

**`follow()` is instant where `catchUp()` is smooth**, which is not a style
choice. A smooth scroll is an animation of a few hundred milliseconds towards a
target the next chunk has already invalidated; output arriving faster than the
animation never reaches the bottom at all, it slides along behind itself. A
boundary is a single jump and keeps the animation. A stream is not a jump.

`tool_started` takes it too. The card going up is the start of the result, and
`approvalCard` appends it with `scroll()` — so a card taller than 120px, or a
command that prints nothing until it finishes, would sit off screen for the
whole run.

**What this does not touch.** Streamed prose, thinking, and the approval card
still call `scroll()` and still have the cliff. That is deliberate scope, not an
oversight: the ask was about running tools. The cliff is real on those paths and
the fix there is the same shape — read the slack *before* the mutation, or hold
a follow flag that only reader input clears.

Two pinned guards moved rather than loosened. `chat-ui.test.js` pinned
`catchUp`'s condition as a literal; the comparison moved into `readerIsAway()`,
so the guard now asserts `catchUp` defers to it **and** asserts the comparison
where it went. `flow-ui.test.js` enforces a house rule — every `scrollTop =`
states its condition on its own line, so a polled list cannot scroll itself out
from under a reader — and `readerIsAway()` joins `grew` and `nearBottom` as a
third named guard rather than the rule gaining an exception.

## D209
### How long a reply took, derived from two stamps already on the record

Every turn carries the time it was said ([D148](#d148)), and the reply carries
how many tool rounds it took ([D149](#d149)) — but not how long it took, which
is the number you actually want when rereading a transcript to work out where
an afternoon went. It is now on the reply, above the actions row.

**The turn measures itself, and the stamps are the fallback.** `done` now
carries `ms`, taken end to end on the agent's own clock from `turn.startedAt`
— the moment the turn was *registered*, not the moment anyone attached — and
the panel stores it on the reply as `took`. That is what a resumed turn needs:
it began before the panel now watching it ever connected, so every stamp the
panel holds starts at the reattach. It is also one clock rather than two, where
`answer.at - question.at` is the panel's stamp minus the panel's stamp with the
agent's work in between.

Where `took` is absent the duration is still derived from the stamps, and that
is not a transitional path: a turn that was **cut** never sends `done`, and a
transcript recorded before this has only its stamps. Both keep working, and a
nonsense `took` on the record — negative, `NaN`, a string — falls back rather
than being believed.

**The fallback measures from the previous *line*, not the previous *question*,
because turns are not reliably paired.** In a paired exchange those are the same line
and the number is identical; where they differ, the previous line is the one
that stays honest. Three shapes, and the first is not hypothetical — it is in
this repo's own transcripts:

```
u a u a u a u a u a u a u u a u a u a u a u a u a
                        └┴─ asked, never answered
```

- `u u a` — a turn ended before it wrote anything, so `recordTurn` had nothing
  to record and the question stands alone. The reply measures from the question
  that actually got it, and the abandoned one reports nothing.
- `u a a` — two replies against one question, which a resumed turn can leave
  when the id it was minted with no longer matches. Measured from the previous
  question, the second reply would report the first one's time inside its own.
- `a` first — the opening line of a branched conversation, with nothing before
  it.

**The first version walked back to the nearest `role === 'user'`, and the
reason given for it was wrong.** It said a compaction summary or a note could
sit between the question and the reply. Neither can: `routes/sessions.js`
refuses any role but `user` and `assistant`, summaries are drawn from
`compactions`, and notes are never stored at all. So the walk defended a shape
that cannot occur while mismeasuring one that does. The premise now has a test
of its own, driven through the real route, because the whole rule rests on it.

**What cannot be measured says nothing.** Nothing before the reply, either
stamp missing, or a negative difference — a clock that moved, not a fast reply
— all answer `null`, and `.turn-took:empty` collapses the element so `.turn`'s
3px gap does not leave a hole where the answer was "nothing".

**Sub-second says `<1s`**, where the running hint says nothing below a second.
The ladder is shared — `duration()` — but the floors differ on purpose: the
hint ticks while the turn runs, and `<1s` becoming `1s` in the first second is
a counter reporting on itself. A finished turn that answered instantly is a
fact about that turn, and `0s` would read as a measurement that failed.

**It is measured from Send, so it includes everything.** The user message is
stamped in `ask()` at the moment it is pushed, so an approval left unanswered
for five minutes, a retry ladder's backoff and forty tool rounds are all inside
the number. That is the reading the request asked for — time consumed by the
exchange, not model time — but it means a long duration is not on its own
evidence of a slow model.

Only on the reply. The number is the distance from the question to the answer,
so under the question it would be a duration for something that had not
happened yet.

The `elapsed()` ladder that `chat-ui.test.js` pinned as three literals moved
into `duration()`; the guard follows it there and keeps, on the old line, the
one thing still true of it — the ` · ` separator `elapsed` puts in front.

## D210
### The side panel itself, served on the agent's port, behind a password you set

Supersedes [D3](#d3)'s portal. The request was to use AIDA from a phone over
Tailscale, and the portal could not be that: a second UI, written early in Vue,
that had fallen behind the panel on everything since — no sessions, no model
picker, the default provider only. The agent now serves the **real**
`extension/sidepanel/index.html` at `/`, and the portal is deleted.

**Served, not copied.** The page is the extension's own file, rewritten on the
way out with three injections: a `<base href="/ext/sidepanel/">` so its
relative paths resolve, the session's CSRF token in a `<meta>`, and
`extension/web/shim.js` ahead of `panel.js`. If the markup ever stops matching,
serving fails loudly rather than handing out a panel with no shim. `/ext/*`
serves the four directories the panel needs and nothing else — not the
manifest, not the worker, not the options page.

**The panel never talked to the agent; the worker did.** Sixty-four
`send(MSG.…)` calls and four streaming ports all went to `background.js`, which
held the token. So the handler table and the port loop moved into
`extension/lib/worker-handlers.js`, and two hosts run it: the worker, which adds
only what needs `chrome.*` (the side panel, the bridge restart, holding itself
awake through a file dialog), and the shim, which stands in for
`chrome.runtime` and `chrome.storage` in a page that has neither. One table, so
the two cannot drift; a test fails if a message is answered by one host only.

**A password, not the token.** The token is 43 characters in a file on the host
— the wrong thing to type on a phone, and the wrong thing to put in a page. The
password is an scrypt hash in `.aida/web-password` (N=2^15, per-record
parameters so the cost can be raised later), never in `config.json`. Signing in
issues the same HttpOnly, `SameSite=Strict` cookie session and CSRF pairing the
portal had; the web panel never holds the bearer token at all. Five wrong
passwords lock the login for a minute, doubling to fifteen — globally, not per
address, since every tunnelled request arrives from the same place.

**Until one is set, the panel is locked**, and says so on the page and in the
banner. **It is set from the extension's Options page**, which is paired, and
the routes refuse anything but the bearer token — a signed-in browser cannot
change the lock it came through. A "choose a password" page on the port itself
would belong to whoever reached it first. Setting or removing the password ends
every web session, and the page, on its next 401, goes to sign-in by itself.

**`host: "0.0.0.0"` is allowed now, and it is an opt-in.** This changes the
§6.1 rule "never 0.0.0.0", on request. The default stays loopback. With every
interface bound, a caller whose **socket** is not loopback gets the web panel
and nothing else: the pages, the login, and the API on a session. It is refused
the bearer token even when correct, and refused pairing, the password routes,
MCP and the bridge even with a session. Pairing matters most: an eight-character
code is about 40 bits with no rate limit of its own, open for ten minutes, and a
right guess is the token. Decided on the socket address, never on a header —
`Host`, `Origin` and `X-Forwarded-For` are the caller's to write.

**Any address works because origin is now also checked as same-origin.** The
allowlist named `127.0.0.1` and `localhost`; a page opened at a Tailscale IP
posts with that IP as its `Origin`, and was refused. `originGuard` now accepts
an `Origin` whose host equals the request's own `Host`. That lets a
DNS-rebinding page through *that* check, and it is safe only because of what
follows it: the token, or a cookie that is host-only and `SameSite=Strict` and
so never sent to the rebinding name. There is no Host allowlist, by request.

**Measured, not assumed: a page at a non-loopback http address is not a secure
context.** `http://127.0.0.1` is one; `http://100.x.y.z` and a LAN address are
not, and the browser withholds `crypto.randomUUID` there. The first Send over
the LAN address threw on the message id before anything reached the agent, and
the composer simply emptied. The shim fills `randomUUID` from
`getRandomValues`, and `navigator.clipboard` from `execCommand('copy')`, only
where absent.

**Chat, and nothing that drives this machine.** The served copy hides what acts
on the host's own browser or screen: Page, Tabs, Selector, the screenshots,
Dock — and, on request the same day, **Flow, Relay and the Models view's Web
source** (relay sites). All three start or probe tabs on the host, which a page
opened from a phone should not set off. What is left is Chat, plus Models to
choose what answers. `data-web` on `<html>`, set only by the shim, drives the
CSS; `panel.js` also opens on Chat there rather than Flow, turns a switch to
Flow or Relay into Chat, and a remembered Web source into Subs, so the hidden
views stay shut even when their buttons are clicked by script. The agent's
`/relay` and `/flow` routes are still answered to a session — this is the
panel's shape, not a new gate. Measured over the Wi-Fi address: only Chat and
Models showed, and forced clicks on Flow and on Web landed on Chat and Subs;
the extension itself, loaded unpacked, still opened on Flow with all five tabs.

Shell permission is unchanged and worth saying: a chat turn's mode follows the
provider (`shellOrigin`), not the front-end, so the web panel runs commands
exactly as the extension does. The password is the whole of the gate.

**Proven live** with a second agent on this machine bound to `0.0.0.0`, opened
in Chrome at the Wi-Fi address — a socket the agent sees as another machine.
Over that address `/health` and `/whoami` without a session were 401, `/pair`
and a correct bearer token 403; the login page, then the real panel with a green
status, Page, Selector and Dock hidden, no token in storage and no readable
cookie; a turn from the composer answered `pong`, "Took <1s". The refactored
worker, loaded into a throwaway profile, paired itself with the real agent and
streamed a turn. From Options: changing the password signed the open panel out,
the old password was refused and the new one accepted, and removing it locked
the page on its next request. Not proven: a second physical device — there is
no Tailscale adapter on this machine.

## D211
### The wordmark names the machine, not the model

The span beside **AIDA** in the panel's bar named the chosen model, from when
Chat had no picker of its own. Chat's model row says that now, and the web panel
([D210](#d210)) raised a question nothing on screen answered: opened on a phone,
*which computer* is this? So the wordmark shows the agent's hostname.

**Loaded from the agent, not guessed by the page.** `GET /whoami` returns
`machine: os.hostname()`; `status()` in `agent-client.js` already calls it to
prove the token or session, and now passes the name on. It is on `/whoami`
rather than `/health` because `/health` answers anyone on the machine without a
token, and a hostname is a small thing but not nothing. An agent too old to send
one, or a worker still on the previous build, shows "Connected" rather than
leaving "Connecting" beside a green dot. `renderProviderLabel` and its six
calls are gone; `displayModelName` stays, for the places that still name a model.

**Proven live** against a second agent: over the Wi-Fi address the web panel's
wordmark read `MSI` (this machine's hostname), and the extension, loaded
unpacked into a fresh profile and pointed at the same agent, read `MSI` with a
green dot. A profile that had loaded the extension before kept its old worker
and said "Connecting" until reloaded — the stale-worker trap PLAN.md already
lists, and the reason for the fallback.

## D212
### A capture passes through what refuses it, and decrypts what is relaunched to trust it

[D196](#d196) left one thing unsolved on purpose: a program that keeps its own
trust store (Node, Python `requests`, Git's curl, some Electron apps), or pins
its certificate, refused the interception certificate. Every call it made failed
for as long as the capture ran, and the skill said to capture something else.
Now there are two modes, because there are two situations.

**The program is running and must keep working.** `proxy/passthrough.py` is
loaded into mitmdump by default. On `tls_failed_client` it records the host,
and on every later `tls_clienthello` to that host it sets `ignore_connection`,
so the bytes go through encrypted and unmodified. The first call is lost,
because that failure is the only signal there is. Most clients retry it. The
hosts are appended to `passthrough.txt` in the capture, and `status` lists them
as *not decrypted*, so a quiet log is not read as a quiet program. It is keyed
by host rather than process, because local redirect mode does not reliably say
which process a connection came from; another program talking to the same host
is passed through too. `--skip RE` (`--ignore-hosts`) does it from the first
connection, and is refused alongside `--hosts`, which mitmproxy rejects only in
a log. `--no-passthrough` leaves the addon out.

**The program can be restarted, and its traffic is the point.** `run --
COMMAND` launches it with `NODE_EXTRA_CA_CERTS` pointing at the authority, and
`SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE` and `GIT_SSL_CAINFO`
pointing at `trust-bundle.pem`: Node's Mozilla roots with the authority added.
The bundle is the part that is easy to get wrong. Those four variables
*replace* a trust store, so pointing them at the authority alone would break
every passed-through host, and the program itself the moment `stop` ends the
redirect. `env` prints the same variables for PowerShell, cmd and bash, for a
program a person would rather start themselves. The CA's PEM is
`mitmproxy-ca-cert.pem`, never `mitmproxy-ca.pem` beside it, which holds the
key. `run` refuses without a running capture and warns when `--app` does not
cover the program, since a running mitmdump cannot be told about another
process. On Windows it goes through `cmd.exe` as one line, because `code` and
`npm` are `.cmd` files.

**The cost, stated:** a program started by `run` trusts the authority until it
exits, `stop` included. The authority's key stays in `.aida/proxy-ca`, locked
to this user ([D191](#d191)), as it already did. `stop` and `env` say to
restart it afterwards. A pinned program cannot be decrypted by either mode.

**Proven live**, with `node.exe` copied as `aidanode.exe` so nothing else on the
machine was intercepted. Plain, three fetches of `example.com` went
`UNABLE_TO_VERIFY_LEAF_SIGNATURE`, 200, 200, with the host listed as passed
through. Under `run`, `www.iana.org` answered 200 with its `x-aida-probe`
header in `capture.log`, and `example.com` still answered through the bundle.
With `--skip "example\.com"`, its first fetch answered 200 while `iana.org`,
unskipped and untrusting, failed. After `stop`, `certutil -user -store Root
mitmproxy` found nothing and no mitmdump ran. Python and Git under `run` were
not driven.

## D213
### Files and images from the web panel are uploaded, then attached by the path they land at

A file attached in Chat is attached as its path ([D131](#d131)), and the model
reads it through `run_shell` on the agent's machine. From the web panel
([D210](#d210)) on another computer that broke twice. The file was over there,
so no path the panel could give meant anything here. And **Browse…** opened the
agent's own dialog ([D205](#d205)) on a screen nobody was in front of, with no
timeout, so the button simply hung.

**So the web panel uploads.** `POST /files/upload?name=…` takes the file
itself as the body and streams it into `.aida/uploads/`, beside `index.json`. It
answers with the same description `/files/stat` gives, named as it was sent.
The panel then attaches the result through the same `attachFiles` a picked file
goes through, so the badge, the draft line and what the model does with it are
the same as for any file on the agent's machine. In the web panel, Browse…
clicks a browser file input instead of asking for the dialog. A typed path is
still a path on the agent's machine and still goes through `stat`.

**Up to 1 GB each, so the body is the file, not JSON.** A first version sent
base64 inside JSON with a 50 MB cap. At a gigabyte that cannot work on either
side: the browser would have to hold the whole file as one base64 string, and
V8 refuses a string past about 512 MB. So the page hands the `File` to `fetch`,
which streams it from disk. The handler runs in the page in the web panel, so
the object crosses without being copied. On the agent, the request is piped to
a `.part` file and hashed as it goes, so there is no second pass over a
gigabyte. A declared `Content-Length` over the cap is refused before a byte is
read, and a body that grows past it without one is cut off. Either way the
connection is closed rather than drained. The panel refuses an oversized file
before sending it. Node's default `requestTimeout` is five minutes for a whole
request, body included, so it is raised to an hour; the headers keep their own
shorter limit.

**Stored under a name the agent makes: `yyyyMMdd-HHmmss-<hash>.<ext>`.** That
is the local time it arrived, the first 16 hex characters of its SHA-256, and
the extension if it is plain (letters and digits, up to 10). The sent name
never reaches the disk. A name from another computer's browser can be long,
collide, or carry characters a shell must be careful with, and the model types
this path into commands. What each file was called goes in
**`.aida/uploads/index.json`, flat: `{ "<stored name>": "<uploaded name>" }`**,
so a person opening it reads it at a glance.

**One flat folder, not one per conversation.** The files sit beside
`index.json`, so a key is the whole address of the file in that folder. An
earlier version put each conversation's uploads in `uploads/<session>/`, which
left the flat index naming files it could not locate on its own. With no
folder to choose, the upload no longer takes a session at all, and the
session-id check that guarded the folder name went with it. Choosing the name, the rename and the index write happen together, one
upload at a time through a chain per process, and a name is taken if it is in
the index or in the folder. The same bytes twice in one second get `-2`. That
way two uploads finishing together can neither pick the same name nor erase
each other's line. The index is written beside and renamed over.
The tag shows the original name; its title and the draft line give the stored
path.

**Images too.** A picture from Image… or a paste still goes to the model inline,
resized, as before. In the web panel its original bytes are also uploaded, the
tag's title becomes the saved path, and an `Image on this machine: …` line goes
into the draft. That line is what keeps the reference once the picture itself is
spent after sending, and it tells a model that cannot see that there is a file
it could open. The original is kept rather than the resized copy because a tool
reading it wants every pixel.

**What keeps it safe.**
- **Nothing the sender says reaches the path.** The folder is fixed, and only
  a plain extension survives from the sent name.
- **A refused or cut-off upload leaves no `.part`** and no index line.
- **Metadata out, never contents**, the same rule as `/files/stat`.
- **A JSON body is refused with 415**, since the parser has already consumed
  it.
- **The folder is inside `.aida`**, so the owner-only ACL ([D191](#d191))
  covers it by inheritance.
- **A cookie session reaches it through the remote guard like any API
  route**, and a request without a credential is a 401.

Uploads belong to no conversation, so deleting one removes none. The extension
is unchanged, since there Browse… opens the dialog on the machine it is
sitting at. There is no progress bar: `fetch` reports none for a request body,
so a large upload shows "Uploading…" on the button until it lands.

**Proven live** over the Wi-Fi address, in headless Chrome signed in to the web
panel:
- `remote notes.txt`, `red.png` and a 300 MB file were stored as
  `20260922-091002-46e7f0e8bf58109b.txt`, `…-be21aef17f0baf04.png` and
  `…-17a88af83717f68b.bin`, with the tags showing the original names.
- The 300 MB upload took 2.5 s, and its stored digest matched `sha256sum` of the
  file.
- `index.json` held all three as `{ stored: uploaded }`; re-checked after flattening, with curl against the running agent.
- A 1.1 GB file was refused in the page before sending. The same file sent
  straight to the agent with curl got a 413 in 4 ms, and nothing was written.
- A real mouse click on Browse… raised `Page.fileChooserOpened`, and the agent
  logged no `file_pick`.

No turn was sent with the uploads, and paste was not driven (it shares
`keepImage` with Image…).

## D214
### The user-agent tests read the captured headers from config.json

Eleven tests had failed on every run since 0905f28, which aligned the
subscription User-Agents with traffic captured from the real clients
(`captured-user-agents.test.js`). The code was right and the tests were stale:
they spelled the headers out by hand in the shape from before. They expected
`codex/…`, `claude-cli/… (external, sdk-cli)` and `antigravity/2.5.5
windows/amd64`, where the code now sends `codex_vscode/…`, `claude-cli/…
(external, claude-vscode, agent-sdk/…)` and `antigravity/ide/2.5.5
(aidev_client; os_type=windows; arch=amd64)`. Eleven known failures is also
where a twelfth hides.

**The expected shape now comes from the repository's `config.json`**, whose
`subs.<id>.userAgent` (and Claude's `authUserAgent`) hold the captures.
`agent/test/config-user-agents.js` reads them and offers four ways to use one:
- `clientPattern` — the client's name and a version (`^codex_vscode/\d`).
- `wellFormedPattern` — a whole header of that client.
- `withVersion` — the capture with its version swapped, and `key=value` pairs
  such as `os_type` and `arch` replaced, so one capture stands for every
  platform.
- `shapeOf` — the capture with every version a pattern, for headers built from
  whatever is installed on the machine running the suite. A part the code
  leaves out rather than invent, like Claude's `agent-sdk`, can be optional.

When a client changes its header, updating `config.json` to the new capture
moves these tests with it. `captured-user-agents.test.js` stays literal on
purpose: it is the record of what was captured, and the code is checked
against that.

Tests that feed in a made-up header to test precedence (`codex/9.9.9
(from-the-record)`) are untouched. They test which source wins, not the shape.

**Proven:** the four user-agent files pass, 80 of 80, and the full suite is 1,188 total, 1,184 passing, **0 failing**, 4 skipped. The helpers reject the
old shapes (`codex/0.154.0 (x)`, `claude-cli/… (external, sdk-cli)`), so the
tests can still fail.

## D215
### The web panel fits a phone, and is a centered column on a wide screen

The served panel ([D210](#d210)) is the side panel's own page, and a side panel
has no viewport to declare. So on a phone, 8787 was laid out 980px wide and
shrunk: legible only by zooming, and the composer a sliver at the bottom.

**Decided with the user:** fit it and fix what phones get wrong, lock zoom,
center it on wide screens, and check both iPhone and Android sizes.

- **A viewport tag, in the served copy only.** `panelHtml` injects
  `width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no,
  viewport-fit=cover, interactive-widget=resizes-content` beside the
  `<base>` and CSRF meta. The extension's `index.html` is untouched, and a test
  holds both halves of that. Locking zoom was the user's call; it also stops
  iOS zooming in on a focused field.
- **Sized to what is visible.** `100vh` on a phone includes the browser's bars
  and, on iOS, the keyboard. Android resizes the page for the keyboard because
  of `interactive-widget=resizes-content`. iOS does not: it slides the page up
  under the keys. So the shim writes the visual viewport's height to
  `--aida-vh` on every resize and scroll, and undoes the scroll iOS applies.
  The body is `height: var(--aida-vh, 100dvh)`. The page itself never scrolls
  (`overflow: hidden`, `overscroll-behavior: none`); the transcript does.
- **Safe-area padding** on the body, so the bar clears a notch and the
  composer clears the home indicator.
- **16px typing fields on touch screens** (`pointer: coarse`): the textarea and
  text, password and search inputs. Selects stay as they were: at 16px the
  session and model selects towered over their row and cut the model name
  short, and a select is read, not typed into.
- **A centered 720px column on wide screens**, with a hairline either side
  from 760px up. The panel was designed at ~345px, and a chat reads best under
  ~720px.

All of it is under `html[data-web]` in `panel.css`, which only the served copy
sets, so the extension is unchanged.

**Proven** in headless Chrome over the Wi-Fi address, with device emulation,
touch and a mobile user agent:
- iPhone 390×844 and Android 412×915: the body fills the screen exactly, there
  is no sideways scroll, the composer ends at 829 and 900, the input is 16px,
  and `--aida-vh` matches the window.
- 1440×900: the body is 720px wide at x=360, the input stays at 13.5px.
- Screenshots of all three were checked, and the select rule was changed after
  the first iPhone shot.

**Not proven:** the on-screen keyboard itself. Headless Chrome has none to
raise, so the iOS `--aida-vh` path and Android's resize are reasoned from how
each browser documents them, not watched. On a real phone, opening the
composer should keep it above the keys.

## D216
### One conversation on two devices: a revision, a merge, and an idle sync

With the web panel ([D210](#d210)) on a phone and the side panel on the PC,
the same conversation could be open in both, and a message sent from one never
appeared in the other. The panel reads a conversation from the agent only when
it is opened.

Looking closer found a worse problem. **Each panel saves the whole message
list**, so a panel that had not seen the other device's new messages would
write its older list over them on its next save, and nothing would say so.

**The agent counts a revision.** `session.rev` starts at 0 and rises on every
write of messages or compactions. A rename or a model pick does not raise it:
settings do not overwrite each other the way a transcript does, and counting
them would make the other device's next save look stale for nothing. A save
may name `baseRev`, the revision it was built on. If the transcript has moved
on, the save is refused with `409 stale_session` and the current revision. A
save without `baseRev` is accepted as before. `GET /sessions/:id/rev` answers
the cheap question, `{ id, rev, updatedAt }`, from memory.

**The panel saves against it, and merges when refused.** Every transcript save
goes through `patchTranscript`, which sends `baseRev`. On a 409,
`mergeFromAgent` fetches the conversation and lays this panel's lines over the
agent's by id (`mergeById`). The agent's order is kept, since it holds lines
this panel has not seen. A line both have is taken from this panel, which is
saving because it changed something, most often a reply still being written.
Lines only this panel has go on the end. The merge is done in place, because a
running turn holds those arrays, and then the save is sent again, once. The
cost, stated: a line deleted here but still on the agent comes back.

The revision is kept in a map by conversation id, not on `session`. `session`
is replaced on every save while a running turn keeps the object it started
with, so a revision on the object would go stale in one of them and the panel
would refuse its own saves.

**An idle panel syncs.** Every 3 seconds, if the tab is visible, Chat is open,
no turn is drawing, no save is waiting or in flight, and no rename is being
typed, the panel asks for the revision. If it is past the last one it saw, it
opens the conversation again. That also attaches to a reply the other device is
still getting, so the reply streams on both.

Attaching drew the reply twice. `openSession` drew the stored line, and then
the picked-up turn drew its own bubble. The stored data was already right,
because the snapshot names the message the turn writes (`messageId`); the
screen was not. Now, when the snapshot names that message, the stored bubble
for the same id drawn before the turn's own is removed.

**Proven live**, with two separate browser contexts on the web panel over the
Wi-Fi address, the same conversation open in both:
- **Sync:** a message sent from A appeared in the idle B after about 2
  seconds, reply included. Both showed the same turns, with no duplicate
  bubbles once the snapshot fix was in. Before it, both showed the reply
  twice while the file held it once.
- **Conflict:** B was frozen (`Page.setWebLifecycleState`) while A sent and got
  its reply. B was then woken and sent at once, still holding the old list. The
  saved transcript had A's question and reply, then B's, and both screens
  matched. Without the merge, A's pair would have been overwritten.

**Found on the way, not fixed:** two local-model turns started at the same
moment crashed the agent. The first conflict attempt had both tabs send
together, and the Vulkan backend reported `ErrorDeviceLost` and the process
died. Local generation is not serialized.

Tests: `session-sync.test.js`, 10 of them. They cover the revision through the
real routes (starts at 0, rises on transcript writes only, 409 on a stale
save, accepted without `baseRev`, `baseRev` validated, the rev route refusing
unknown and malformed ids). `mergeById` is lifted from `panel.js` and run. The
wiring is checked per function body.

**Corrected 2026-09-22: the revision counts changes, not writes.** Reported as
*"the chat is reloading after a few seconds"*. `rev` rose on any save carrying
a `messages` array, whether or not it differed from the array already stored —
and a panel saves the *whole* transcript for reasons that often change nothing
in it (a run's status settled, a compaction folded, a turn ending). Every one
of those looked to every other device exactly like somebody else having said
something: the revision had moved, so the conversation was re-opened and the
whole transcript redrawn, a few seconds after nothing had happened.

The comparison is now made before anything is assigned — length first, then an
exact compare — and `rev` rises only if the transcript really differs. A rename
and a model pick still do not count, for the original reason above.

This mattered more the moment there was a socket ([D218](#d218)): the same
condition drives `announce`, so what had been a redraw within three seconds
would have become a redraw the instant nothing happened. The route now
announces on the revision having moved rather than on a transcript having been
written.

Tests: two more in `session-sync.test.js` — five identical saves in a row
leaving the revision where it was, a real change still moving it, a stale save
still refused, and a counter on `announce` proving the quiet saves push
nothing while a real one does.

**Corrected again 2026-09-22: the cheap question is about the end of the
transcript, not the counter — and a live socket is not polled at all.**
Reported as the chat still refreshing.

Two things were wrong with asking for the revision. The first is that the
revision answers *"has this been written since?"*, which is not what the panel
needs to know: re-opening a conversation throws the log away
(`renderTranscript` does `host.innerHTML = ''`) and rebuilds it, taking the
scroll position and any expanded "Show earlier" with it. Doing that for a
write that added nothing visible is a cost the reader pays and gets nothing
for. `GET /sessions/:id/rev` now also says how many lines there are, the id of
the last one, and how long its content is — which between them catch a line
appended, a line removed, and the last line being rewritten, and are every way
the end of a conversation changes. Matching all three, the panel records the
revision and redraws nothing.

The second is that a connection being heard from does not need to be asked at
all. The poll is now skipped entirely while the socket is alive, rather than
slowed to a backstop. "Alive" is a timestamp and not a flag, because the panel
cannot see the socket — the worker holds it — and a collected worker, a slept
laptop or a dropped connection all look exactly like a quiet one. The agent's
15-second heartbeat is the proof, three missed ones expire it, and the poll
resumes on its own without anything having to notice.

**And the standing subscription stopped carrying an instruction.** It was
opened with a `watch` frame naming no conversation, which is not a neutral
thing to send: on any re-open it would have revoked the room the panel had
just joined, leaving the device silent for exactly the changes it was waiting
for. It is a reader now (`conn.listen()`), and asks for nothing.

Tests: three more in `session-sync.test.js` — the route's three fields against
a line appended, dropped and rewritten and never carrying the transcript
itself; `screenMatches` lifted and run, including an older agent that sends
none of the three falling back to redrawing; and the wiring, which is the part
that matters — the first version of that test passed with a correct
`screenMatches` that nothing called.

## D217
### The transcript is written off the event loop, atomically, behind a queue

A conversation is one JSON file rewritten whole on every save, and it was
`writeFileSync`. Two problems, and the obvious fix for the first causes the
other two.

**It blocked the loop.** There is one event loop and every open stream is on
it, so writing a long transcript stalled every turn the agent was streaming —
for as long as the write took. That is the reason to go async.

**But async writes race where synchronous ones could not.** Two saves of one
conversation arriving together were previously serialized by the fact that
nothing could interleave. `await writeFile` twice and both are in flight
against one path; which lands last is the scheduler's opinion. So the queue is
not an optimisation — it buys back the guarantee being synchronous gave for
free.

**And a whole-file rewrite is not atomic.** `writeFile` truncates and then
fills, so a crash in between leaves half a transcript with the old one already
gone. The write goes to a temporary beside it and is renamed, which makes the
swap one directory operation: a reader sees the old file or the new one.

**Coalescing, and why it is safe.** A burst of saves for one conversation
collapses to a single pending write, because every save writes *all* of the
conversation — the newest state supersedes the ones queued behind it rather
than being appended to them. `produce` runs at write time, not at enqueue
time, which is what makes that true. Ten keystrokes of a title become one
write and the file still holds the tenth.

**What deliberately did not move: the mutation.** The revision check that keeps
two devices from overwriting each other ([D216](#d216)) is a read-modify-write
spanning `routes/sessions.js` and `store.js`, and it is atomic only because
nothing awaits inside it. The disk write left that path; `update()` stays
synchronous in memory.

**`write` resolves and never rejects; `flush` raises instead.** `create`,
`update` and `hide` all fire and forget, so a rejecting write promise would be
an *unhandled* rejection — which Node turns into a process exit. One transient
`ENOSPC` on a session file would have taken the agent down. The error is kept
and raised by `flush`, which puts it back where it was: the route that waits
for the save is the one that learns it failed.

**Every session route now awaits the flush**, and not out of politeness.
`GET /sessions/:id` calls `reload()`, which re-reads the file over the
in-memory conversation — so answering a save before it landed would let the
next read put the old transcript back. `DELETE` has the sharper version: a
hide that is only in memory is undone by the next reload, and the conversation
returns to the list.

**Two bugs the tests found rather than the reading.**

Clearing the in-flight marker in a `finally` **deadlocks**. A caller that
writes again from a failed write's handler runs one microtask too early: it
finds the marker still set, declines to start a drain, and is orphaned when the
marker clears with nobody looking at the queue. Clearing, answering `flush` and
re-checking the queue now happen in one synchronous callback. Reverting the fix
hangs the suite rather than failing it.

A queued write must serialise the conversation **by id at write time**. Holding
the object it was handed puts a stale title back over a `reload()`, leaving the
file and the map disagreeing — and the next reload resurrects it.

Tests: `session-writer.test.js`, 9 of them — 200 saves producing a handful of
writes with the 200th on disk, every waiter in a coalesced burst answered,
`flush` meaning the rename, no temporary left behind, a `kill -9` leftover
invisible to the loader (it does not end in `.json`), and both bugs above.
Store tests that read the disk or restart now wait for the write first, which
is the new contract rather than a weakening of them.

## D218
### Chat over a WebSocket: one turn loop, two wires, and a room per conversation

Asked for as "change chat to websocket mode, possible?" — with three things
behind it: a duplex channel, a queue for writing to file ([D217](#d217)), and
every device looking at one conversation seeing the same line, while a
different device stays free to be on a different topic.

**It was possible cheaply because the hard part was already done.** A turn is
not owned by its socket ([D173](#d173)): it is an `EventEmitter` any number of
readers attach to, and the loop runs on the turn's own controller. And both
ends already funnelled every stream through exactly one function — `openStream`
on the agent, `sseEvents` in the client. That is the seam.

**One turn loop, two shells.** `runChatTurn` and `followTurn` were lifted out
of the routes unchanged and are *imported* by the socket, not reimplemented.
They take anything with `openStream`'s four members — `signal`, `closed`,
`send`, `close` — which is the whole of what the loop needs from a wire. The
test that keeps this honest runs one turn down both transports and deep-equals
the event arrays; a second implementation would pass every other test there is.

**The socket is the default; SSE stays whole underneath it.**
`chatTransport` is `ws` unless set to `sse`, the other five `openStream`
routes are unchanged, and every chat route still serves SSE — it is what the
fallback falls back *to*.

That fallback stopped being a formality the moment this became the default. A
null connection means "use SSE this time", and a failed upgrade is now
remembered for a minute (`RETRY_AFTER_MS` in `live.js`): without that, an
agent too old to serve `/ws/chat`, a proxy that eats upgrades or a network
that blocks them would put the four-second open timeout in front of **every
reply**, rather than in front of one. A transport preference must never be the
reason chat stops working, and it must not be the reason it is slow either.

**What the socket buys.** Stop, an approval and a kill were `POST`s sent
alongside a stream that only ever talked; they are frames now, on the
connection the turn is already on. And a conversation open on two devices is
*told* when it moves, where [D216](#d216) had to poll for a revision every
three seconds. The poll stays as the SSE mechanism and as a backstop at 30s,
so a dropped socket degrades to what works rather than to nothing.

**Rooms, and what "a different topic" means.** A connection is in at most one
room, and `watch` replaces rather than adds — which is exactly the ask. A
transcript save announces to that room and **skips the device that wrote it**:
it has the change already, and telling it would make it re-open what it just
saved. That is what `x-aida-client` on the save is for, and why the agent names
each connection in its `ready` frame. What the panel does on being told is
deliberately the same thing the poll makes it do, so [D216](#d216)'s merge,
`messageId` de-duplication and attach-to-a-running-turn are reused rather than
rewritten.

**The handshake is the new security surface, and it is stricter than HTTP.**
An `upgrade` never enters Express, so `remoteGuard`, `originGuard` and
`requireAuth` do not run on it. All three are applied by hand, and two needed
tightening rather than copying:

- **A missing `Origin` is refused**, where HTTP waves it through. That rule
  exists because a header-less caller is curl or MCP and is still token-gated;
  a browser always sends `Origin` on a handshake, so an absent one here is
  something that chose not to say.
- **A WebSocket is not subject to CORS.** A hostile page's connection is made
  by the browser and carries the cookie; nothing refuses it unless the server
  does. The origin check is the control, not a courtesy — [D3](#d3)'s "do not
  relax the origin check" applied to the one transport where the browser is not
  helping.
- **The token travels as a subprotocol**, not in the query string: `new
  WebSocket(url)` can set no headers, and a URL reaches logs, process lists and
  error reports. The server echoes the protocol it accepted, which the browser
  requires.
- **A cookie proves a session, not who opened it**, so a cookie connection is
  unusable until its first frame carries the CSRF token. Anything else first,
  or nothing within ten seconds, and it is closed with 1008.

**The heartbeat stays an application message, not a protocol ping.** `ws` can
send a real one and the browser answers it in C++ without waking any
JavaScript — which is the single thing it must do here. An MV3 worker is
collected after ~30s with no extension API activity; the panel's port forwards
whatever arrives, and a port message *is* that activity. A turn that shells out
sends nothing else for as long as the command runs.

**A fifth port.** The other four each follow one thing and end when it does;
`PORT_LIVE` is open for as long as the panel is and carries what the
*connection* has to say. It yields nothing at all on SSE.

Tests: 29 across four files. `ws-auth` (8) drives the handshake and asserts
`admit` directly, because it *is* the rule; `ws-chat` (9) covers the SSE
parity, two turns on one socket, following, stop, detach and a frame the agent
does not know; `ws-rooms` (5) covers being told, not being told about your own
save, switching topic, and a rename not counting; `ws-client` (7) runs
`extension/lib/live.js` itself — it has no `chrome.*` in it — including a
reader slower than the stream. Every load-bearing claim was checked by
reverting it: telling the writer fails the room test, dropping one event type
fails the parity test, and breaking the reader queue fails three.

**Not done, and recorded rather than worked around:** the other five
`openStream` routes and both hand-rolled SSE writers still speak SSE only —
including `routes/browser.js`, which has no heartbeat and no abort wiring at
all. None of the panel-side behaviour has been seen live, which matters more
now that it is the default: whether an MV3 service worker may open a
`ws://127.0.0.1` connection without a host permission for the `ws` scheme is
**assumed, not verified**. `ws` and `wss` are not listed as valid schemes for
a `host_permissions` match pattern, so one was not added — and a WebSocket is
not subject to CORS, which is the reason to expect none is needed. If that is
wrong the symptom is not a broken panel but a quiet one: every turn falls back
to SSE and works, once per minute paying a handshake that fails.

## D219
### A turn says how long it took and what you can do with it, always; a finished command folds

Three things asked for together, and the first two had different causes that
looked like one symptom: *"sometimes time consumption and turn-action doesn't
show up"*.

**The actions row was hidden until its turn was hovered.** The original
reasoning was that a transcript of forty messages with three visible buttons on
each is a control panel with some prose in it, and that is true. It was still
wrong, because it was wrong about who pays: a control you have to already know
about before you can find it is one most readers never find — and **there is no
pointer to hover with on a touch screen**, which is what the web panel
([D210](#d210)) runs on, so on a phone the row was not quiet but unreachable.
It is kept out of the way by being small and muted instead, which costs the
reading far less than a discoverability cliff does.

**The duration row removed itself whenever it had nothing to say.** A
`:empty` rule meant the line appeared under some replies and not others with
nothing to distinguish the cases. It now always says something, and the four
things it can say are four different facts rather than one fact and three
absences: `Took 4s`; `Took 12s · stopped`, because twelve seconds of a reply
that finished and twelve of one you cut are the same number about different
things; `Not timed` for a transcript written before any of this existed; and
`Never finished` for a turn the agent lost before anything stamped an ending.

**And a cut turn had no duration to show at all.** `finish()` has always
stamped `finishedAt` for every ending — stopped and failed as much as clean —
and it was reaching nobody. A clean turn reports itself on `done`; a stopped
turn never sends `done`, so the one side that knew how long it had run kept it
to itself. It is an `ended` event now, emitted on the `event` channel both
transports forward, before the stream is told to close.

Which meant **Stop had to stop hanging up first**. It asked the agent and
disconnected in the same breath, so the answer could never arrive. The reader
stays attached until the turn closes its own stream — immediate, once the loop
unwinds — with a five-second fallback for a provider that does not honour an
abort. The button still answers instantly; only the listening outlives it.

**A finished command folds itself.** A turn that ran six commands put six
screenfuls of build log between you and the reply they were for. The card is a
`<details>` now: open while it runs, because a command you are watching is one
you chose to watch and folding it out from under you takes away the thing you
were looking at — and folded the moment it exits, which is where a live pane
becomes a record. A reopened conversation is almost all records, so they come
back folded.

The folded line carries three things, because a fold you cannot judge from the
outside only moves the problem: what ran, how it ended, and **how much it
said**. The last is what tells you whether opening it costs a glance or a
scroll.

**Folding is not compaction, and the control that does compaction was
renamed.** "Collapse" now meant two things: a fold, which is one click and
reversible and keeps every byte, and the existing control that asks a model
what a run established and puts that sentence *in place of* the output, which
cannot be undone. Two controls named the same thing, one reversible and one
not, is a mistake waiting for somebody in a hurry — so the destructive one is
`Summarise`, and its label says the output is not kept.

Tests: new `tool-fold.test.js` (8), lifting `refreshToolSummary` and running it
against a fake card — the size on the line, a trailing newline not counting as
a line, "1 line" rather than "1 lines", a still-running card keeping count, and
a non-`<details>` card left alone. Two in `turn-duration.test.js` drive a real
turn and stop it mid-flight, asserting `ended` arrives with a duration of at
least 40ms and no `done` ever sent. Nine existing tests updated for the new
frame and the new visibility.

**A guard narrowed for the second time, and the reason is worth keeping.**
`flow-ui.test.js` asserted that exactly one place in `panel.js` writes
`card.open`. It had already been narrowed once, from every `.open =` in the
file, when the transcript's thinking block tripped it; the tool cards tripped
it again. Both times it was counting a *spelling* rather than a fact. It now
asserts that `flowPolicyCard` is reached in exactly one place and that that
place writes the fold once — which is the thing it always meant.

## D220
### The socket outlives its connections: what a client watches is the client's, not the socket's

Two panels — the web panel and the extension side panel — with the same
conversation open. Send from one and **the other never changed**, not within
three seconds and not within an hour.

[D218](#d218)'s rooms were built for exactly this and the agent's half was
correct throughout: `announce` fires on every transcript-changing save and
posts to everyone in the room except the device that wrote it. Nothing on the
agent needed fixing. Four faults on the client compounded into the symptom,
and the first two are the interesting ones because they are the same mistake
seen from two sides.

**Room membership belonged to one socket, and nothing ever rejoined.** `watch`
was sent from exactly one place — the panel opening a conversation — and
`watchSession` answered `{ watching: null }` and *forgot the id* when there was
no connection at that instant. Every socket opened afterwards, and one is
opened for every turn, was in no room. The intent was being stored in the
wrong place: which conversation a client has open is a fact about the client,
not about whichever connection happened to be up when it was decided. It now
lives beside the connection and every fresh socket re-sends it on `ready`,
so a reconnect is invisible to everything above `live.js`.

**And that failure disabled the fallback that would have covered it.** The
panel stops polling while the heartbeat is arriving — correctly, since a
connection that is talking does not need to be asked. But a connection in no
room *still sends heartbeats*. So the panel was live, believed it was live,
silenced the three-second poll, and was told about nothing for the rest of the
page's life. **Connected and in-the-room are two different states**, and there
was no way to tell them apart: the agent now answers a `watch` with
`{ type: 'watching', id }`, and a connection whose watch is unacknowledged
deliberately does *not* report itself live.

The panel's poll is held to the same standard, which is the belt to the
reconnect's braces: it goes quiet only while the heartbeat is arriving **and**
the agent has confirmed a room for the conversation actually on screen. Either
mechanism alone would have been enough to fix the report; neither relies on
the other having worked, which is the property worth having in a failure whose
whole character was being silent.

**Nothing reconnected, anywhere.** `live.js` dropped its holder on close and
waited to be asked again; the panel's own live port set itself to null on
disconnect and never tried again. One MV3 worker collection, one agent
restart, one slept laptop, and the live feed was gone until the page was
reloaded. There are now two failure kinds rather than one: an upgrade that has
**never** worked keeps the minute-long cooldown, because four seconds of
handshake before every reply is what that cooldown exists to prevent; a socket
that worked and dropped takes a backoff from one second, because the transport
demonstrably works here and something merely interrupted it. Treating those
two as the same fact is what made a restarted agent cost a minute of silence.

**And nothing caught up when you came back to the page.** The sync refused to
run while `document.hidden`, and Chrome throttles a hidden tab's timers to
about once a minute — so the "three-second poll" was nothing of the kind in
the tab you had switched away from, which is precisely the tab that goes
stale. Presence is now a signal: the page becoming visible, the window taking
focus, and — throttled to one wake every five seconds — a click, a key, a
scroll or the mouse moving. Each one revives the port, forwards the fact to
the worker that holds the socket, and catches the screen up once.

**`readyState === OPEN` is not evidence, so it is no longer treated as any.**
A socket across a slept laptop or a collected worker reports itself open and
delivers nothing for as long as anybody is willing to wait. The client records
when a frame last arrived and replaces a connection that has been open and
silent for 45 seconds — three missed heartbeats. A poke checks the same thing
immediately, which is what makes moving the mouse fix a dead connection.

**One gap was found only by writing the test, and it was real.** The socket
becomes usable when `ready` lands and the caller attaches its reader a
microtask later, through a promise. A `session_changed` arriving in between
had nowhere to go — and the change arriving in exactly that window is the one
saying the conversation moved *while this client was reconnecting*. Two
corrections: the standing reader is now subscribed before the connection is
announced, and the connection holds connection-level frames until somebody
reads. Heartbeats are not held: a `ping` is evidence of the moment it arrives
and worth nothing afterwards.

**A sync no longer throws the screen away.** It used to end in a full
`openSession`, which empties the log and rebuilds it — losing the scroll
position and collapsing any expanded "Show earlier". That was survivable while
the sync was a poll that mostly found nothing; it stops being survivable the
moment the socket starts reporting every change as it happens, which is the
whole point of the socket. The two transcripts are compared and only the part
that disagrees is redrawn. The interesting case is not an appended line but
**the last line being rewritten**, which is what a reply still streaming on the
other device looks like from here.

`openSession` does the comparing rather than a second function beside it: the
field-by-field rebuild of a stored message is a list that has silently dropped
fields twice before, and a copy of it would be a third. A disagreement above
the drawn window, or a compaction that moved, still rebuilds — those change
where every summary sits and there is nothing to be clever about.

**And a mark in the chat header says which of the three states it is in** —
live, polling, offline. Its absence is the reason all of this went unnoticed:
a connection that was up and in no room looked exactly like a working one, and
nothing on screen disagreed.

One constraint that cannot be engineered away and is worth writing down: the
extension's socket lives in the MV3 service worker, and Chrome kills that
worker. "Alive all the time" is true while the panel is open — the heartbeat
through the port is what holds the worker up — and otherwise has to mean
*revived instantly*, which is what the presence signals buy.

Tests: new `live-reconnect.test.js` (11), driving `live.js` against a fake
socket — a drop that reopens and rejoins unasked, an id given with no
connection, connected-but-not-in-the-room as a distinct state, the two failure
kinds, an open-and-silent socket replaced, a poke that skips a backoff and a
poke that respects a cooldown, and the standing reader spanning a reconnect
with nothing lost across it. New `transcript-append.test.js` (10): an appended
line that does not clear the log, a rewritten last line redrawn from itself, a
save that changed nothing redrawing nothing, the same line built in a
different field order recognised as the same line, and both fallbacks. New
`live-wake.test.js` (6): the throttle, the deliberate signals that bypass it,
and the bindings. One added to `ws-rooms.test.js` for the ack.

**Two mutations were run against the new tests before they were believed** —
deleting the re-send on `ready` and deleting the reconnect on close. The first
failed seven of them and the second failed the one that matters, which is the
evidence that they are testing the fix rather than agreeing with it.

## D221
### A running turn always has a line that moves

Reported on a long Gemini run: after a few rounds the thinking stopped showing
and the panel looked stuck, while the turn was in fact still working.

**The thinking had not gone missing; the model had stopped sending it.** The
conversation that was reported holds a 24-round turn with under 4,000
characters of thinking across the whole of it. Gemini sends a thought on some
rounds and nothing on the rest, so for most of a long run the screen had
nothing on it that changed: the command had folded, the next bubble was
empty, and the only moving thing was the round counter in the composer hint.

**So a turn now always ends in one working line** (`workingRow` in
`panel.js`): what the turn is doing and for how long, and how long the whole
turn has run. `Waiting for the model`, `Thinking`, `Writing`, `Running <the
command>`, `Waiting for your approval`, `Waiting to retry`. It ticks every
second whether or not an event arrives, and it is kept as the last child of
the log, so it is always where the next thing will appear. The words
ellipsise and the clock does not, so a long command cannot push the time off
a phone's screen.

**It ends itself rather than waiting to be told.** A turn's `finish()` stops
it, but switching conversations and Stop both leave a turn without going
through `finish()`, so every tick checks that this panel still holds the turn
(`port` is still the turn's own and a turn is in flight) and removes the line
the first time it does not.

**A device that picks the turn up mid-run counts from the turn's start, not
from its own attach.** The snapshot now carries the agent's `now` beside
`startedAt`, and the follower takes the *difference* between the two, because
a phone's clock is not this machine's and `startedAt` alone would be read on
the wrong one. Verified live: the following device showed the same total as
the sender within a second of attaching.

**Verification:** live, on the web panel through two browser contexts
against a Codex model running two sleeping commands. The line went `Waiting
for the model → Thinking → Running … → Waiting for the model → Running … →
Writing` and was gone the moment the turn ended, always the last child of the
log, with the clock inside a 412px viewport. Full suite 1,280 total, 1,276
passing, 0 failing, 4 skipped.

## D222
### A finished turn always says how long it took, on every device

Reported: the duration was missing under a reply once the job finished, on
the other device especially, and appeared only after a later turn redrew the
transcript.

The row was filled from exactly two events, `done` and `ended`, and there are
two ways to finish a turn without the row hearing either:

- **A panel that attaches after the turn has finished.** Another device picks
  the turn up on the room's `session_changed`, and when it lands a moment late
  the agent answers with a snapshot of a finished turn and a close. The
  snapshot set `turnMs` and recorded it, but nothing wrote the row. Reproduced
  live against the previous panel: one run in four left the follower with an
  empty row under a finished reply.
- **A reply that ends on a command.** The empty last bubble is removed, and
  the row the duration was going to be written into went with it, so no
  bubble of that turn carried one.

**`finish()` now stamps it**, because every ending passes through there: the
last bubble of the turn that is still on screen gets `tookLabel` from the
recorded message when there is one, and from the turn's own `turnMs` and
ending when there is not.

**Verification:** the same two-context probe, seven runs with the fix, and
every reply carried its duration on both the sender and the follower. Full
suite 1,280 total, 1,276 passing, 0 failing, 4 skipped.

## D223
### After Send the transcript follows the turn to its end, and leaves you alone for ten seconds when you use the panel

Asked for: after sending, always scroll to the latest, commands and their
blocks included. When the user is scrolling, clicking or typing, stop for
ten seconds, then go to the latest.

[D208](#d208) had the clock (`readerIsAway`, ten seconds since the last
input) but only two call sites answered to it: a command's output and the
boundaries. The prose and the thinking were still on `scroll()`, the position
test that gives up once the view is 120px behind — and a paint of a throttled
bubble grows it by more than that after the event has already asked. And
nothing moved a view that had been left alone while no event arrived, so a
reader who scrolled up during a long quiet command stayed up there until the
next one. Four changes:

- **Activity is heard anywhere in the panel.** The input listeners moved from
  the transcript's wrapper to the document. Somebody using the model picker or
  the message box is somebody using the panel.
- **In the capture phase, and Send clears the clock.** `readerSent()` sets it
  back to `-Infinity` and jumps to the end. Send is itself a click or an Enter,
  and a bubble-phase listener would have heard it *after* the clear and held
  the reply off for ten seconds.
- **Every event of the turn follows, and so does every paint.** After each
  event the turn calls `follow()`, and the throttled `paint` calls it after it
  draws, which is when the bubble is actually taller.
- **The working line's one-second tick glides back** (`keepUp`): once the
  grace is over and the view is behind, it scrolls smoothly to the end whether
  or not anything arrived.

**Verification:** live, on the web panel with a command that prints for five
seconds and then sleeps for twenty-two. Sent from 4,791px above the bottom:
0px straight after. At the bottom throughout thinking and output. A real
mouse wheel up mid-run: left alone for 10.7s, then back to 0px during the
silent sleep, with no event to trigger it. Two guard tests were **followed to
the new rules** rather than loosened: `chat-ui.test.js` now asserts the
document listener, the capture phase and `readerSent` before `runTurn` in
`ask()` (and fails when `capture: true` is taken out), and `flow-ui.test.js`
exempts the send jump by name and holds it to one caller. Full suite 1,280
total, 1,276 passing, 0 failing, 4 skipped.

## D224
### What another device says is scrolled to, smoothly, on the reader clock

Asked for: when a sync brings in what another device said, scroll to it,
smoothly.

The in-place redraw ([D216](#d216)'s sync, drawn without clearing since
`redrawTranscript`) ended on `scroll()`, the near-bottom test, so the other
device's message landed below the fold whenever this one had scrolled at all.
It now ends on `catchUpSoon()`, which uses the same rule as a turn of your own
([D223](#d223)): glide to the end if you have left the panel alone for ten
seconds.

**And when you have not, it waits the grace out and asks again**, and waits
again if you moved in the meantime. A sync is very often *caused* by input on
this panel: a tap, a key or a wheel wakes it and asks the agent what it
missed. That same input starts the grace, so a catch-up that asked only at
the moment of the draw would say "not idle" for exactly the sync you had just
prompted, and never ask again.

**A second road to the same screen was found by tracing.** Instrumenting the
log's `scrollTop` setter and `scrollTo` on the following device showed one
jump to the bottom 8.6 seconds after a wheel, inside the grace, from
`renderTranscript` called by `mergeFromAgent`. The follower saves the turn
too, and when the sender's save lands first the follower's is refused as
stale, merged, and **rebuilt**, and the rebuild scrolls to the end
unconditionally. It is a sync by another road, so it now redraws in place
from a copy of what was on screen, and goes through the same catch-up.

A turn picked up from another device arrives as one snapshot. That frame
glides too; the stream after it follows instantly, because a smooth scroll
cannot keep up with text that is still arriving.

**Verification:** two browser contexts, B scrolled to the top, A sending.
Idle B glided to the end the moment the message landed (sampled mid-flight at
2,482, 1,016, 607 and 285px). Active B (a real wheel) stayed put and glided at
exactly ten seconds after the wheel, 28.1s against 18.1s on its own clock,
with no instant jump anywhere in the trace. Three new tests in
`transcript-append.test.js`: the redraw asks the catch-up after it draws, a
stale merge redraws in place from a copy taken before the merge (fails with
`renderTranscript()` put back), and the deferred catch-up waits out the grace,
waits again after a move, and then goes. Full suite 1,282 total, 1,278
passing, 0 failing, 4 skipped.

## D225
### A rename or a model pick reaches every device at once

Asked for: when the title or the model changes, switch the other connected
devices instantly — the device with that conversation open in its name box
and model picker, and every device's list of conversations.

Settings have never moved the revision ([D216](#d216)), and on purpose: two
devices renaming a conversation do not overwrite each other's work the way two
transcripts do, so they need no conflict check. But the revision was also the
only thing that told another device anything, so a rename or a model pick
reached it only when something else made it re-open the conversation, which
could be never.

**The agent compares and tells.** `PATCH /sessions/:id` reads the title,
provider, model and effort before the write and compares after it. When they
differ it sends `{ type: 'session_meta', id, title, provider, model, effort }`
to **every ready socket**, not only the room, because a title is in every
device's list of conversations. It skips the device that made the change
(`x-aida-client`, as `announce` does) and any connection that has not proved
itself yet. It carries the values rather than a "go and look", since four
short strings are cheaper than a round trip from every device at once.
Compared rather than read from the body, so a save naming the same model is
silent, and the title a conversation gives itself from its first line is told
though nobody sent one.

**The panel applies it** (`applySessionMeta`). The list entry always; the
name box and the model picker only on the device with that conversation open,
setting the same state `applyChatModel` does after its PATCH, so the next
turn is sent with the new model and Apply does not light up as if a change
were pending. The name box is left alone while it is being typed in. It
redraws only when something changed, because the poll brings the same fields
every three seconds and a redraw would close a picker that is open.

**A panel on the poll gets it too.** `GET /sessions/:id/rev` now carries the
same four fields, and the sync hands them to the same function.

**Verification:** three browser contexts on the web panel — A and B on one
conversation, C on another. A's rename was in B's name box and list after
55ms, and in C's list after 55ms with C's name box untouched. A's model pick
was in B's picker after 60ms with Apply still disabled; C's picker was
untouched. A fourth context on the poll (`chatTransport: 'sse'`) saw a rename
after 2.0s. Four new tests in `ws-rooms.test.js` — every device in any room
but the writer, the values themselves and no `session_changed`, silence for
an unchanged title or an instruction, the store's own first-line title, and
the four fields on the revision answer; three of them fail with the
announcement removed from the route. The pinned key list in
`session-sync.test.js` gained the four fields. Full suite 1,286 total, 1,282
passing, 0 failing, 4 skipped.

## D226
### A turn's commands are one bordered box, and a finished turn is drawn once from its record

Asked for: group the tool cards into one div with a border — all the tools of
a turn in one box, the prose outside it.

**`toolGroup(wrap)`** finds or makes a `div.tool-group` in a turn, after the
reasoning and before the bubble. The cards inside lose their own frame and are
divided by a rule, since a box of boxes suggests a nesting that is not there.

**Getting every turn into it meant finding that a turn had three shapes.**
Which one you saw depended on how the turn reached the screen:

- **Streamed here:** every round's card was appended to the log on its own,
  between that round's bubbles, with an "AIDA · round N" header per round.
- **Picked up from another device:** the snapshot's cards were appended to the
  end of the turn, *after* the actions row, without their run ids. Opening a
  conversation shortly after a turn finished always took this road, because
  `refreshLiveTurns` attaches to a lately finished turn to reconcile its
  answer.
- **Read back from disk:** `drawRuns` put them before the bubble.

All three now put their cards in the one box: the live cards through
`placeCard` into the first bubble's box, the snapshot's into the same box, and
the reread's through `drawRuns`. A round bubble that has only run a command is
hidden while the turn runs (`.is-quiet`) and appears once it has words,
reasoning or a wait to report.

**And a finished turn is drawn again from its record** (`settle()`, called
from `finish()`), so every device ends on the reread shape. That was also a
bug. The in-place redraw of [D224](#d224) removes nodes by the line they stand
for, and a live turn's nodes stand for none, so a stale-save merge right after
a turn drew the record *under* the live nodes. Traced live, it showed the
whole reply twice; the full rebuild it replaced had hidden this by clearing
everything. `settle` keeps the panel's own notes and errors, and puts them
back after.

**Verification:** live on the web panel. A three-command turn showed all three
commands in one box during the run, with the working line under it and no
per-round headers. The sender and a following device then ended with the
identical shape (`who > thinking > tool-group > Summarise > bubble > took >
actions`), no loose cards, no duplicates and the same duration. After a reload
the same shape. Probe hygiene: 60 pages left open by earlier probes had been
saving this conversation concurrently and producing "changed elsewhere"
refusals. They were closed, and the helper closes its page and context now.
One new test in `chat-ui.test.js` for the three roads into the box, its
border, and `settle()` in `finish()`; the spacing guard now names the box.
Full suite 1,287 total, 1,283 passing, 0 failing, 4 skipped.

## D227
### The launchers check for `ws` before deciding npm install has already run

Both start scripts skip `npm install` when a list of packages is already in
the root `node_modules`. `ws` arrived with the socket work ([D218](#d218)) and
was added to `agent/package.json` but not to either list. So a machine that
had installed before that pull saw its four older packages, skipped the
install, and the agent failed to start on a missing module.

`start-aida.ps1` and `start-aida.sh` both list `ws` now. **A new test,
`launcher-dependencies.test.js`, holds every dependency in
`agent/package.json` to both lists**, so the next one added cannot be
missed the same way; it fails naming `ws` for both scripts without the fix.

**Verification:** each script's own check code, run with `node_modules/ws`
moved aside. The PowerShell list answered not ready. The shell block ran the
script's real `npm install`, which put `ws` back, and the check then passed,
with the working tree unchanged. Full suite 1,289 total, 1,285 passing,
0 failing, 4 skipped.

## D228
### The command box folds: open while the turn runs, shut after, with a line saying how it went

Asked for: the one box of a turn's commands ([D226](#d226)) collapsible and
shut by default, with the cards inside keeping their own borders; open while
the turn is running; the shut line giving the count and the status.

**`toolGroup` makes a `<details>` now**, with a `summary.tool-group-sum` and a
`div.tool-group-body` holding the cards, which keep their own frame (a box of
boxes, each card still something you open on its own). It is opened only when
it is made: open for a live turn and for one picked up while still running,
shut for a finished one. `finish()` shuts it, so a box you close mid-turn
stays closed and every box ends closed.

**The line** (`refreshGroupSummary`) is counted from the cards, so it is
right whichever road the turn came by: `3 commands · running: npm test` while
one is going or waiting on approval, `3 commands · 1 failed` when any failed
or was denied, otherwise `3 commands · all exit 0`. A summarised batch counts
as the commands it covers and "show earlier" as the cards it holds back. It
is refreshed from `refreshToolSummary`, which every change to a card already
calls.

**Getting the line right on a reload found data loss.** Reopening a
conversation shortly after a turn finished picks that turn up to reconcile it
([D226](#d226)), and the snapshot keeps a run's command, state and exit code
but not its output, tone or id. The pick-up rebuilt every run from the
snapshot and **wrote that over the record**: every output gone, and `exit 3`
saved as a bare `exit` that read as a success. Seen on disk after a reload:
`{"status":"exit","out":0}` for all three runs of a turn with a failure. Now
a run the record already holds is kept as it is, and one it does not is
given its real `Exit N` and tone from the snapshot's exit code. Records
already damaged this way cannot be recovered.

**Verification:** live on the web panel, with a turn of `"ok-one"`, `exit 3`
and a six-second sleep. The box was open throughout, its line going `running:
"ok-one"` → `all exit 0` → `running: exit 3` → `1 failed` → `running:
Start-Sleep…` → `1 failed`. It shut when the turn ended, and after a reload
it was still shut with `3 commands · 1 failed`. On disk the three runs kept
`Exit 0/ok/8 chars`, `Exit 3/bad`, and `Exit 0/ok/10 chars`. Three new tests
in `tool-fold.test.js`: the line run against fake cards (all ok, failures and
a denial, running, awaiting approval, a batch and "show earlier" counted),
open-when-made and shut-at-finish, and the pick-up keeping the record's runs.
Full suite 1,292 total, 1,288 passing, 0 failing, 4 skipped.

## D229
### Send is the signal: the question is saved at once, and the room is told the turn has begun

Asked for: pressing Send should let the other devices know there is
something new.

**Until now the other devices heard nothing for the first part of a turn.**
The panel writes a turn down at its boundaries, and the first boundary is the
first command, or, for a reply with none, the end of it. The question sat on
this device alone until then, and a device showing the conversation found the
question and the whole answer at once, when the reply was already finished.

**Two signals now, in order.**

1. **Send saves the question immediately** (`saveTranscriptNow`, no debounce,
   through the same `flushTranscript` as every other save), and the agent's
   usual `session_changed` makes the other devices catch up and show it.
2. **Then the turn starts, and the agent tells the room**
   (`announceTurn` → `{ type: 'turn_started', id, turnId }`, sent from
   `runChatTurn` as the turn is registered). A device with that conversation
   open and no turn of its own catches up and picks the turn up, so the reply
   streams there as it is written, with its working line.

**The save is awaited before the turn starts.** If "a turn began" could
arrive before the question was saved, a device would pick up a reply whose
question it had never drawn. Busy is set first, so a second Send cannot land
in the gap. The cost is one save round trip before the turn begins.

**Verification:** live, on the web panel with two browser contexts and a
Codex reply of sixty lines with no commands. The question was on the second
device 141ms after Send, and that device was streaming the reply from 143ms,
while the first was still receiving it (the turn took 5.8s). Both ended with
the whole reply and no duplicates. Previously the first save for such a turn
came at its end. New tests: the route announcing a conversation's turn and
not a sessionless one (`chat-turn.test.js`); the frame reaching the room and
not another conversation (`ws-rooms.test.js`); and the panel saving before
`runTurn`, with a device already drawing a turn ignoring the signal
(`session-sync.test.js`). Three pinned checks followed the save into
`flushTranscript`. Full suite 1,295 total, 1,291 passing, 0 failing,
4 skipped.

## D230
### Every code block has a Copy at its bottom right, and copying works on the web panel over plain http

Asked for: a copy button at the bottom right of every `.md-pre`.

`markdown.js` gives each code block a `button.md-copy`, copying the block's
own text (`block.text`), not whatever is on screen. Its label comes from
`data-label` through CSS, so it adds nothing to the block's `textContent`,
which the rails, a quoted reply and anything else reading a bubble's words
see. It is quiet until the block is hovered or focused, always shown where
there is no hover, and the block keeps room under its last line so the button
never covers code. It says `Copied` or `Blocked` for a moment after a click.
`markdown.js` still never calls `setAttribute`, as its guard test requires,
so the two attributes it needed are set as properties.

**Copying on the web panel from another device did not work at all.** That
page is `http://<address>:8787`, which is not a secure context, so the
clipboard API is missing or refused, and the message's own Copy button had
been answering "Blocked" there. `copyText` (exported from `markdown.js`) uses
the clipboard API where it is allowed and otherwise selects an off-screen
textarea and runs `execCommand('copy')`, which works in a click outside a
secure context. The code blocks and the message's Copy both use it.

**Verification:** live on the web panel at the Wi-Fi address
(`isSecureContext` false). The button sat 7px from the right and 6px from the
bottom of the block, the bubble's text did not contain "Copy", and a real
mouse click copied exactly `Get-Date\nWrite-Output "copy-ok"` and showed
`Copied`. The message's Copy on the same page then said `Copied` and copied
the markdown source. Two new tests in `markdown.test.js`: the button is on
every block, copies the block's text and writes no text of its own; and
`copyText` falls back outside a secure context and reports a refusal rather
than claiming a copy. Two pinned checks in `chat-ui.test.js` followed the
import and the Copy handler. Full suite 1,297 total, 1,293 passing,
0 failing, 4 skipped.

## D231
### The live mark’s balloon is a log of what the connection did

The mark beside the conversation picker said where the connection stood —
live, connecting or polling — and nothing about how it got there. When a
device "didn't sync", that left no way to tell "nothing was said" from "it
was said and not acted on".

Its tooltip is now a balloon (`down-right`), and under the state it lists
the last 20 steps, each timestamped, newest last: connecting, the socket
opening, the conversation being watched, a connection error or close, the
worker's line dropping and the retry scheduled after it, and each update
another device sent — a turn started, the title or model changed, the
conversation changed — plus the panel catching up with the saved copy. A line
about a conversation that is not on screen names it. Heartbeats are left out:
one every 15 seconds would push everything else off the end in five minutes.

**Why a balloon and not `title`:** a native tooltip is drawn once and never
changes while it shows. balloon.css reads `aria-label` on every frame, so a
line that arrives while the pointer is on the mark appears at once — which is
the "step by step" the log is for. The `title` attribute is gone, or both
would show.

The balloon keeps its newlines (`white-space: pre-line`) and is allowed
300px rather than the 200px every other balloon gets. It is pinned to the
mark's right edge, so all its room is to the left: on each hover the room is
measured and capped into `--live-log-room`, less the balloon's own padding.
Without that it was cut off at the panel's left edge on a 412px phone.

**Seen along the way, not changed:** a `watching` that lands before the
conversation has loaded leaves the mark saying "connecting" until the next
event, because `socketAlive()` compares against a session that is not set
yet. The log shows it plainly — "Watching “name”" rather than "Watching this
conversation".

**Verification:** live on the web panel with two contexts on one
conversation. With the pointer resting on A's mark, B renamed the
conversation and the line "Title or model changed in this conversation"
appeared in A's open balloon 1.5 s later; B sending added "Another device
started a turn" and "Update to this conversation". Killing the agent added
"Connection error: the connection closed (1006)" and "Socket down —
reconnecting". The balloon measured 258px wide inside a 412px viewport with
no horizontal scroll. New file `live-log.test.js` (3): the cap lifted from
the source and run (fails when the cap changes), the balloon and not a title,
and each step writing a line with heartbeats excluded.

## D232
### Summarise lives in the command box: at the bottom when open, on the line when shut

The turn-level "Summarise N commands" control sat under the command box,
between it and the reply, as a row of its own. It is about the box's
contents, so it now goes in the box, and where in the box follows the fold:

- **Open:** the last thing in `.tool-group-body`, under the commands it would
  replace. `addToGroup` inserts new cards above it, so it stays last.
- **Shut:** on the right of the box's summary line. A shut box shows nothing
  but that line, so anywhere else would put the control out of reach.

`setGroupSummarize` places it and `placeGroupSummarize` moves it on the box's
`toggle` event, so it follows the fold whether the reader opened the box,
the turn's end shut it, or it was read back shut from disk. Both the live
path at `done` and `drawRuns` on a reread use it. A click on the control in
the summary line does not toggle the box: a button is interactive content,
and the summary's activation does not run for it.

The summary line became a flex row to hold it: the words moved into
`span.tool-group-said` (ellipsised, so the control is never pushed off), and
since a flex summary loses the native marker, the caret is drawn the way
the subscription cards draw theirs.

**The class is `tool-summarize` now**, on the per-card control too, which
stays inside its card. `tool-collapse` was a leftover from before
[D219](#d219) renamed the control from "Collapse" to "Summarise", and it read
like `tool-collapsed`, the class of the card a summary produces.

**A size bug under the old name, found by moving it:** `.tool-collapse
button { padding: 0; font-size: 11px }` came before `.tool-actions button {
padding: 6px 14px; font-size: 12.5px }` at the same specificity, so the
later rule won and the "quiet" control was always full size. On the
summary line that pushed the words to "2 commands · a…". The rule is
`.tool-actions.tool-summarize button` now, and it applies to the per-card
control as well, which is therefore smaller than it was.

**Verification:** live on the web panel with a real two-command turn. While
running: open, no control. After: shut, the control last in the summary
line, the line reading "2 commands · all exit 0" in full at 28px tall.
Opened by a real click on the words: the control moved to the bottom of the
body, 8px in from the right and bottom, 11px text. Shut again: back on the
line. After a reload: on the line. A real click on it started the summary
without opening the box, and 15 s later the box held one compacted card and
no control. No `.tool-collapse` in the DOM. New test in `tool-fold.test.js`:
`placeGroupSummarize` lifted and run through open → shut → open (fails when
the two homes are swapped), plus the toggle listener, the insert-above, and
the old class gone from JS and CSS. Two pinned checks in `chat-ui.test.js`
followed the control into the box. Full suite 1,301 total, 1,297 passing,
0 failing, 4 skipped.

## D233
### One clock, not a counter: a conversation syncs on a timecode

Two devices on one conversation agreed by counter: the agent raised `rev` on
every write that changed the transcript, a panel saved against the `rev` it
had read, and an idle panel polled for a higher one ([D216](#d216)). It
worked, and it said the wrong thing. A counter records **that** something was
written, in the agent's own bookkeeping. What a device actually needs to know
is **when** — so that anything stamped can be ordered against anything else
stamped, on any road it arrives by.

So the marker is a timecode now, `yyyyMMddHHmmss.ssss` in UTC, from the
agent's clock only. The agent is the sync generator and every panel locks to
it; a panel never stamps anything, because a device that merely displays a
conversation does not get a vote on when it changed.

**Fixed width, so a string comparison is a time comparison.** No parsing at
any reader, and no reader's timezone can enter into it. `20260923224506.7894`
sorts before `20260923224506.7895` and before `20270101000000.0000`.

**Strictly increasing, always** (`sessions/stamp.js`). Two writes inside one
ten-thousandth of a second would tie, and a clock put back — NTP, a laptop
waking, somebody fixing the date — would make a new write look older than the
one it replaces, which is the one thing a sync marker must never do. Each
stamp is at least one tick past the last this process issued. A conversation
read from disk raises that floor to its own stamp, so a file written by an
earlier run on a clock since put back is still followed rather than
overwritten.

**Two timecodes, because they answer different questions.**
- `at` moves when the transcript changed — still on changes and not on
  writes, which is what [D216](#d216) fixed and this keeps. It is what the
  409 is checked against (`baseAt`, replacing `baseRev`), what
  `session_changed` carries, and what an idle panel polls.
- `metaAt` moves when the title, provider, model or rung changed. Settings
  do not overwrite each other the way a transcript does, so they must not
  make another device's save look stale — but they do need an order of their
  own. Both roads (the `session_meta` event and the poll's answer) end at
  `applySessionMeta`, so a poll answer read a moment ago could arrive after
  the socket event for the rename that followed it, and applying whichever
  landed last put the old name back. Anything not newer than what is shown is
  now dropped.

**A conversation written before any of this** has no stamp, and takes the
file's own modified time when it is loaded — the moment that transcript was
last written, which is the honest answer. It can be ordered from the first
tick rather than after somebody next speaks in it.

**Names that moved:** `GET /sessions/:id/rev` → `/sessions/:id/sync` (it
answers with the two timecodes and the shape of the end of the transcript),
`MSG.SESSION_REV` → `MSG.SESSION_SYNC`, `sessionRev()` → `sessionSync()`,
and the panel's `transcriptRevs`/`noteRev` → `transcriptStamps`/`noteStamp`,
beside a new `metaStamps`. `rev` is gone from the store, the routes, the
socket and the panel.

**Two things the timecode bought immediately.** A `session_changed` naming a
stamp this panel already holds is now dropped without a round trip — it is
the announcement of its own write, or of one it has caught up with since. And
each live-log line ([D231](#d231)) names the stamp it acted on, so two
devices' logs can be laid side by side to see which is behind.

**A bug this nearly shipped with.** The panel's `isStamp` was written through
a script that ate its backslashes, leaving `/^d{14}.d{4}$/`, which matches
nothing. Every visible thing still worked — saves carried the session's own
stamp — while the poll compared `undefined` against a real stamp on every
tick and re-opened the conversation each time. It was caught live, by the log
lines coming out without the timecodes they were supposed to name. The test
now **lifts `isStamp` out of `panel.js` and runs it**, rather than matching
its source.

**Verification:** live on the web panel with two devices on one conversation.
A message on B showed on A in 206 ms and moved the transcript timecode; a
rename on A reached B in 66 ms, moved `metaAt` and left `at` exactly where it
was. A save naming `20000101000000.0000` was refused 409 and the refusal
named where the conversation really is; a save naming the current stamp and
changing nothing was taken and moved nothing. The log read
`Update to this conversation · 212550.3050z`. New file `stamp.test.js` (5):
the UTC face of a known moment, string order being time order, three stamps
inside one tick and a clock stepped back an hour, a future stamp on disk
raising the floor, and an old file taking its mtime — driven through the real
store. Plus two in `session-sync.test.js` for the panel's own `isStamp` and
for the settings stamp, with the rest of that file and `ws-rooms.test.js`
moved from the counter to the timecode. Full suite 1,307 total, 1,303
passing, 0 failing, 4 skipped.

## D234
### The agent writes the turn down; no panel has to be open

A turn has survived its reader since [D173](#d173): closing the panel means
only that somebody left, and the loop runs on. But what it *said* was written
to the conversation by whoever was watching — the panel accumulated the reply,
the commands and their output and PATCHed the whole transcript back. So the
turn kept running and nothing kept it. Its text lived in the turn record, in
memory, for the thirty minutes a finished turn stays readable; close every
panel for longer than that, or restart the agent, and an hour of work had
never been written anywhere. The shape of run this feature exists for is
exactly the shape that lost its record.

The writing moves to the agent, in `chat/scribe.js`, where the turn already
is. A turn with a conversation behind it now keeps that conversation up to
date as it runs, with no reader attached and none required.

**Written as it streams, about once a second.** The trade is disk churn for a
promise: whatever has been said is on disk within a second of being said. The
write is the store's own queued, atomic one, so ten of them collapse into one
file swap when the disk is slower than the model. A turn cut halfway keeps
what it had said, and says how it ended.

**The question goes with the turn.** `POST /chat` takes `question`
— `{ id, content, at }`, the *stored* line and not the wire one, since the
wire copy folds in evidence and carries attached images — and writes it before
a word of the answer. The `role` is the agent's to set, or a caller could
write a line as the assistant. This replaces Send-as-the-save
([D229](#d229)): the question no longer depends on the asker still being there
a moment later, and Send does not wait for a round trip before starting the
turn.

**One writer per line.** The panel stops saving what a turn produces: no save
in `recordTurn`, none at the end of a turn, and none in the four places where
it was patching up runs it had lost sight of while away — what happened to
those is the agent's to record, and it did, at the time. The panel's array is
now what the screen and the next turn are built from. It still saves what is
genuinely its own: an edit, a branch, a compaction, a rename.
`saveTranscriptNow` has no callers left and is gone.

**Quiet while it runs.** Only the question and the final write tell the other
devices ([D216](#d216)); the per-second ones do not. A device watching this
turn is streaming it already, and one that is not would re-open the
conversation on every announcement, which is the redraw storm D216 exists to
prevent.

**Rounds are counted the way the panel counts them**, one per command that
ended. `turn.rounds` counts only the rounds the loop itself drove, and an
adapter that runs its own tools — Codex does — produces the same boundaries
without the loop seeing them. Measured: a one-command turn recorded `rounds`
as absent before this, and as 1 after.

**A field dropped in transit, found live.** `chat()` in `agent-client.js`
names the fields it forwards one at a time, on purpose, so nothing arrives by
accident — and `question` had to be added in two places. It was not, so the
first live run wrote a reply with no question above it and nothing anywhere
saying why. A test now holds all three legs: taken from the caller, sent on
the socket, sent over HTTP.

**Verification:** live on the web panel, twice with the panel deliberately
shut mid-reply. A 25-line reply was on disk 60 characters in, the panel was
closed, and the turn finished alone — 972 characters, `took` 6,350 ms, and a
panel opened afterwards showed the whole thing with "Took 6s" under it. With a
command in the turn and the panel shut before it ran, the record carried
`echo written-by-the-agent`, its output, `Exit 0` and `tone: ok`. With the
panel left open the whole time, exactly two messages were added and no id
appeared twice, on that device and on a second one. New file
`turn-written.test.js` (6), driving the real routes with the response dropped
the moment the turn has a name: the question and reply written with nobody
watching, a partial reply on disk mid-turn, a stopped turn keeping its words
and its `ending`, a turn with no conversation writing nothing at all, five
bad `question` shapes refused, and the three legs above. Two mutations were
run against it — dropping the final write failed two of them, and it fails
without the scribe at all. Four pinned panel checks in `chat-ui.test.js` and
`session-sync.test.js` followed the writer. Full suite 1,313 total, 1,309
passing, 0 failing, 4 skipped.

**Still true, and deliberate:** a command that needs approval with nobody
watching parks the turn ([D173](#d173)) — a turn may work unattended, but it
may not run a command that needed a person while no person is there. And a
turn does not survive the agent *process* dying: what it had said by then is
on disk, but the turn itself is gone, because resuming a model's stream is not
something the agent can do.

## D235
### A conversation's settings reach every device, and a pane reads them when you open it

The Chat tab has six panes: Conversation, Instruction, Skill, Tools, Memory,
Overview. Five of them are drawn from the session object the panel is holding,
which is only ever as fresh as the last time it read it — and **nothing ever
made it read again**. A skill ticked on the phone, an instruction written on
the PC, an edited short-term memory: none of them reached the other device
until something unrelated made it re-open the conversation, which in practice
meant closing and reopening the panel.

The cause was one line. `metaOf` — what the store compares to decide that a
conversation's settings moved, and so to move `metaAt`
([D233](#d233)) — listed four fields: the title, the provider, the model and
the rung. Those are the four a *picker* shows. The instruction, the chosen
skills and tools, the short-term memory and whether the shared memory applies
are settings in exactly the same sense: changing one is news on every other
device, and none of them overwrites a transcript, so none may move the
transcript's timecode. They are in `metaOf` now, and the route announces on
`metaAt` moving rather than on a comparison of the four values the frame
happens to carry.

**The frame stays small.** `session_meta` carries the four short strings and
the timecode, as before — an instruction or a memory can run to thousands of
characters, and putting them on every device on every keystroke's worth of
change is not a signal, it is a copy. A moved timecode is the cue: the device
with that conversation open reads the settings back with one `GET`.

**And a pane reads them when you open it.** That is the other half, and the
one you can feel: opening Instruction, Skill, Tools, Memory or Overview
re-reads the conversation's settings first. It is the moment somebody is
actually looking at them, and it costs one round trip, which is the rule those
panes already followed for the skill catalogue and the Overview body.

**Nothing being typed into is overwritten.** The house rule the name box has
had since [D117](#d117), applied to the instruction and memory boxes: a
refresh while the caret is in one of them is skipped entirely. A stale pane is
better than a caret that jumps mid-word.

**The transcript is not taken from that answer.** The refresh reads the
settings only. The transcript has three roads of its own — the timecode, the
sync and the turn stream — and taking it from here would race all three.

**Verification:** live on the web panel with two devices on one conversation.
An instruction written on the first appeared on the second, which was sitting
on the Instruction pane, in 56 ms. A skill ticked on the first showed on the
second as soon as it opened the Skill pane, ticks identical. With the second
device's caret in its instruction box, a write from the first left the
half-typed text alone. Tests: `ws-rooms.test.js` gains one holding each of the
five settings moving `metaAt` and never `at`, and saying nothing when saved
unchanged — and the test that pinned the old silence was rewritten to the new
rule, which is that an instruction is news. `session-sync.test.js` gains one
for the panel's two triggers and for what the refresh reads and leaves alone.
Full suite 1,315 total, 1,311 passing, 0 failing, 4 skipped.

## D236
### A conversation being compacted is locked, on every device

A compaction replaces the live part of a transcript with a summary of itself.
A turn started while one is running answers lines that are about to stop
existing, and the two saves then race over which version of the conversation
survives — the reply against the old transcript, and the compaction against
the one it was built from.

On one device this was impossible by accident: the button that starts a
compaction is the same button that would have to be free to send. With two
devices it was simply unguarded, and nothing anywhere said a compaction was
running.

**The lock is the agent's** (`chat/compactions.js`, on the context beside the
turns and the jobs). `POST /chat/compact` names its conversation now, holds
the lock for as long as the summary takes, and tells the room. Both halves of
the state are reachable: the `session_compacting` frame for a device that is
connected, and a `compacting` field on `GET /sessions/:id/sync` for one that
arrives afterwards or is on the poll. A panel never decides for itself that a
conversation is locked; it is only ever told.

**Everyone in the room hears it, the starter included.** This is a state the
conversation is in, not news about something that happened — and the frame
carries the state rather than a "go and look", because there is nothing to
look at yet: the conversation on disk has not changed.

**What is locked.** Send, everywhere, with the reason said on the row it is
about — "being compacted here. Wait, or press Stop" on the device doing it,
and "being compacted on another device. Wait for it to finish" on the others,
because only one of those has a Stop button. Compact itself is locked on the
other devices too: two summaries of one conversation, written at once, end
with the loser's work thrown away. It is reported **before** the model
refusals, being the most temporary of them and the most confusing to meet
without an explanation.

**It cannot stick.** The route releases it in a `finally`, so an answer, a
refusal, a stop and a thrown error all clear it. The only case that cannot
cover is the process being killed mid-compaction, and a restart clears it
anyway since none of this is on disk; the ten-minute expiry is the backstop
for a stuck one within a single run. A conversation nobody can send to,
because of a compaction nobody is running, is the outcome worth that much
care.

**Verification:** live on the web panel with two devices on one conversation.
Starting a compaction on the first locked the second in 62 ms: its Send was
disabled reading "This conversation is being compacted on another device",
its Compact was disabled, and a click on Send added nothing to the
transcript. The first read "being compacted here. Wait, or press Stop", with
Stop pressable throughout. When the summary landed both were free again, and
the second's live log read "Compacting this conversation" then "Finished
compacting this conversation" followed by the transcript's own update. New
file `compact-lock.test.js` (5): the lock held and released through the real
route with the summariser held open, a stop releasing it, a bad session id
refused and a caller with no conversation still compacting, the expiry swept
on a clock the test owns, and the panel's two roads and its refusal wording.
Two mutations were run against it — never expiring, and not announcing the
release — and each failed one. The lifted picker harness in
`chat-model-binding.test.js` gained the two bindings the refusal now reads,
with a case for each, and the sync answer's pinned key list gained
`compacting`. Full suite 1,321 total, 1,317 passing, 0 failing, 4 skipped.

## D237
### A compaction can be stopped from any device

[D236](#d236) locked a conversation while it is being compacted, and left one
thing out: the Stop. A compaction is stopped by name — the id the device that
started it minted and sent — so every other device could see that the
conversation was held and had no way to release it. The control over a run
going nowhere sat on the one screen that might have been shut, which is the
same reasoning that put the stop there in the first place ([D219](#d219)
replaced a two-minute deadline with a person deciding, and a person who cannot
reach the button is not deciding anything).

**`POST /chat/compact/stop` takes either name now:** the compaction's, which
the device that started it holds, or the conversation's, which every device
holds. The registry answers `forSession`, so a stop finds whatever is holding
that conversation without anyone having to know what it is called.

**The button is the conversation's, not the device's.** A panel whose
conversation is locked by another device shows Stop, in the same word and the
same place as the device that started it, and pressing it names the
conversation. When the lock clears the label goes back to Compact — which
also puts it back after "Stopping…", where before only the starting device
had anything to restore it.

**Both refusals now end the same way**, "Wait, or press Stop", because Stop
works either way. The detail still says whose compaction it is, since that is
the difference between watching your own and finding somebody else's.

**Two summaries at once is still impossible:** while a conversation is locked
that button *is* the stop, so there is nothing on any screen that starts a
second one.

**A test that was passing on half a function.** The click-handler test sliced
`panel.js` from the listener to the first `});` — and the new line ends in
exactly that, so the slice cut the body in half while its assertions went on
passing against what was left. It slices to the closing line now.

**Verification:** live on the web panel with two devices on one conversation.
The second offered Stop 64 ms after the first pressed Compact, with Send
refused on both saying whose compaction it was. Pressing Stop on the second
ended the first's compaction: both went back to Compact, no summary landed,
and the first showed no error — a stop is an outcome, not a failure. Two new
tests in `compact-lock.test.js`: a stop by conversation through the real
route, idempotent when it arrives late and refused when it names neither; and
the panel's button, its stop call and the two client legs that carry the
conversation. Three pinned guards followed. Full suite 1,323 total, 1,319
passing, 0 failing, 4 skipped.

## D238
### The working line names the turn's own clock

The line under a running turn carries two durations: how long the panel has
been doing the thing it is doing now, and how long the whole turn has been
going. It read `12s · turn 1m 3s`, and "turn" does not say that — the second
figure read as a caption for the first rather than as a second measurement of
a different thing.

It says `12s · this turn 1m 3s` now. Both figures are the same kind of thing
and the only difference is what they are about, so the label names what the
figure beside it belongs to. Everything else about the line is unchanged,
including the rule that holds the whole-turn figure back until it says
something the phase figure does not — a turn one second old would otherwise
print the same number twice.

**Verification:** live, on a turn that reasoned and then ran a command: the
left figure reset at each phase while the right one kept climbing. One new
test in `chat-ui.test.js` pins the wording and the order, and fails when the
bare word is put back. Full suite 1,324 total, 1,320 passing, 0 failing, 4
skipped.

## D239
### Reasoning is open, everywhere, and nothing folds it back

A thinking block opened while it was being written and folded itself three
times over: at the first word of the reply, at every round boundary, and on a
conversation read back from disk. The reasoning was collapsed by the time
there was anything to compare it against — which is the moment it is worth
reading, because that is when you can see whether what the model *did*
follows from what it was thinking.

It is open now, on all three roads: live, picked up from another device, and
replayed from the record. The block still ends when the reply begins and is
still retired at a round boundary, so each round's reasoning still sits
directly above the command it produced; only the fold went.

**Nothing remembers a fold.** A block can be folded by hand and the next
redraw — a round settling, a sync in place, the conversation reopened — draws
it open again. Open is the default; there is nothing to store, no
per-message bookkeeping to keep in step with the record, and no state that
can disagree with the screen.

**What the fold was quietly doing.** `case 'text'` used `if
(think?.details.open)` as "this block has just ended" and banked the
reasoning inside it. That event arrives once per chunk, so with nothing
folding, the condition would be true every time and the same pass would be
banked over and over. The label was already the mark for the same fact —
`Thinking…` while it is being written, `Thinking` once it has ended — so the
branch turns on that instead, and `keepThinking`'s once-per-round arithmetic
is unchanged (still covered by the lifted test in `chat-ui.test.js`).

**Verification:** live, on a turn that reasoned and then ran a command. The
block was open while it was written, **stayed** open when the reply began and
across the round boundary, and was open again after switching conversation
away and back. The saved record was unchanged — the reasoning is still on the
message on disk. One new test asserts an open `details`, no fold left
anywhere in `panel.js`, the label-based banking, and that nothing stores a
fold; the pinned guard that required the fold on replay was followed to the
new rule. Two mutations were run: putting either fold back fails it. Full
suite 1,325 total, 1,321 passing, 0 failing, 4 skipped.

## D240
### A dot opens what it points at, and the live mark is a button

Two marks in the chat header and the column beside it looked like controls and
were not. One of them navigated to something you could not see; the other
reported a problem it could not be asked to fix.

**A dot in the commands column now opens every fold on the way to its card.**
It scrolled to the card before, which is not the same thing: a turn's commands
live in a box that shuts when the turn ends, a summarised batch is a fold
inside that box, and a card replayed from the record is folded too. Three
folds deep, the dot landed you precisely on a line reading `12 commands · all
exit 0` and called that arriving. `revealStop` walks from the stop up to the
log opening every `details` it passes — the card alone is not enough, because
a card that is open inside a box that is shut is a fold that is open and
invisible.

**Opened before the scroll, not after.** `goToStop` measures the destination
to decide whether to centre it or land on its top, and a card still folded at
that moment measures the height of its own summary line: centred, then growing
downwards off the screen the instant it opened.

**What it opens stays open** — the rule [D239](#d239) settled for reasoning
blocks, for the same reason. A fold that undid itself on the next dot would
move the transcript under a reader who had gone somewhere else, and would
overrule a fold they may have opened by hand on the way.

**The live mark is a `button`.** It was a `span` with a balloon: it said which
of the three states the panel was in and offered nothing to do about any of
them, which is a poor answer when the state it names is `connecting` and has
been for a minute. Pressing it runs, in order and awaited, everything a
presence wake does plus the one step a wake has no reason to take — revive the
port, poke the socket, **re-assert which conversation this client is
watching**, then catch the transcript up. The re-watch is the point: a socket
that is up and in no room is indistinguishable from a working one, which is
the whole of [D220](#d220), and now it can be cleared from the two pixels that
report it.

**It fixes what is broken and leaves alone what works.** `pokeLive` replaces a
socket that has gone silent and keeps one that has not, so a press on a
healthy connection is a re-watch and a catch-up rather than a drop and a
rebuild. Pressing a control should not be able to make things worse than not
pressing it.

**Each step writes a line into the balloon that is already open under the
pointer**, including its failures verbatim — the press is how you find out
*which* part is broken, and a refresh that reported only its verdict would
answer the question the mark already answers. The glyph dims while it runs,
keeping its state's colour, so a press on an already-live mark does not look
like nothing happened. (It turned, until [D243](#d243) held it still.)

**One exemption, and it is load-bearing.** `pointerdown` is a presence wake,
and it arrives before `click` — so the wake would start a sync, and the
press's own sync would find `syncing` set and return without doing anything,
reporting on somebody else's work. The wake listeners skip events inside
`#liveMark`.

**Verification:** two new files, both lifted and run
([D139](#d139)) rather than matched as source. `rail-reveal.test.js` (6) drives
`revealStop` against a tree three folds deep, an already-open fold, a fold
*outside* the log that must not be touched, a stop that is not a fold at all,
and a detached node; plus the open-before-scroll ordering at the call site.
`live-refresh.test.js` (10) drives `refreshLive` with the real `liveBusy` and
`lastWake` declarations lifted alongside it: the order of the four steps, a
second press while the first is in flight doing nothing, the mark settling on
what is true *now* rather than what it started as, each step's line including
its failure, and no room asked for when no conversation is open. Five
mutations were run before any of it was believed — a `revealStop` that opens
nothing, one that walks past the log, a missing re-entry guard, a dropped
re-watch and a mark never drawn busy each fail between one and four tests.
Full suite 1,341 total, 1,326 passing, 1 failing, 14 skipped; the failure is
the pre-existing macOS `coveredByCapture` backslash assertion in
`traffic-capture.test.js`, which this did not touch. **Not seen live** — the
same caveat D220 carries.

## D241
### Reasoning is asked for in the dialect each model speaks

Codex showed its reasoning and the other two subscriptions did not. Both were
reasoning — Opus 5 on every turn, Gemini for 460 billed thinking tokens on a
measured call — and in both cases the request was at fault, not the model.

**Claude: two dialects, and the wrong one is not an error.** Opus 4.7 and
later, the whole 5 family and Fable take *adaptive* thinking, where the model
decides how long to reason and `output_config.effort` is the only dial. Older
families take a fixed budget. `claude.js` sent `thinking: { type: 'enabled',
budget_tokens: 4096 }` to all of them — and an adaptive-only model does not
refuse it. It answers with a thinking block carrying a signature and no text,
which from the panel is indistinguishable from a model that never reasoned.
The request now branches on the model, and drops `temperature` whenever it
thinks, which the wire rejects in either dialect.

**A name rule, chosen over reading the capability.** Anthropic publishes this
per model on `GET /v1/models` and `subs/claude/api.js` keeps two numbers from
that response and discards the rest, so there is nothing in the record to read.
`thinksAdaptively` is therefore a table to maintain — recorded as a trap — and
it is arithmetic rather than a list of ids so that `claude-opus-4-9` is right
before anyone here has heard of it. It costs no Refresh and cannot be wrong
about a model that is offline.

**`none` cannot mean "do not think" on a model that always does.** It means
what it has always meant on screen: do not show me the working. So the quiet
rung sends adaptive thinking with no `display` and the lowest effort — the
model reasons, nothing is streamed, and no box is drawn. On a budget model
`none` still sends no thinking field at all.

**Antigravity: silence was being read as a refusal.** The request carried
`thinkingConfig` only where the record said `supportsThinking: true` *and*
stated a budget — and not one of the thirty-two records this subscription has
written carries either field. So every Gemini model reasoned, was billed for
it, and returned none of it, because Google streams thoughts only when they
are asked for. The default is inverted: a model is asked unless its record says
outright that it has none, and a record with no budget gets `-1` — dynamic, the
backend's own spelling, rather than a number chosen here.

**And where reasoning happens with nothing to show, the panel says so.** A
signed empty block on Anthropic, or a `thoughtsTokenCount` with no thought
parts on Google, now yields a `thinking` event carrying `stated` and no text.
The panel writes it into the Thinking box as a muted remark — **beside the
reasoning body, never inside it**, because `continueTurn` banks
`think.body.textContent` into the record and a remark written there would be
saved and reread as something the model said. It is drawn only where words
were asked for, so the quiet rung stays quiet.

**Verification:** new file `thinking-dialects.test.js` (12) drives the real
`claude.js` against a captured wire: the version boundary including
`claude-4-5-haiku`, which is not a 5 model however much its name looks like
one; both dialects built from the same call; a stated budget still beating the
rung; `none` on each; a signed empty block remarked on exactly once and the
signature still riding back for the tool loop; and the panel's remark asserted
to live outside the banked body. Four new in `subs.test.js` for the inverted
Antigravity default, the one thing that still turns it off, and thoughts billed
but not returned. **One pinned test was rewritten rather than loosened**: `a
model whose limits predate the thinking fields sends exactly the request it
used to` asserted the bug, to the field. Five mutations were run before any of
it was believed — every model back on a budget, the display dropped, the remark
suppressed, the remark ungated, and the Antigravity gate restored — each fails
one or two tests. Full suite 1,357 total, 1,342 passing, 1 failing, 14 skipped;
the failure is the pre-existing macOS `coveredByCapture` assertion.

**Not seen live, and it cannot be from here** — every one of these calls needs
the user's own credential. What is verified is the bytes of the request and the
handling of a recorded reply.

## D242
### A transcript reads in the order it was said

Messages came back in the order they reached the file, and that is not the
order they were said the moment two devices are in one conversation. The
symptom was a chat that "sometimes gets messed up during sync".

Measured before changing anything, across the 32 conversations in this
checkout: **nine pairs out of order**, and they were two different faults.

**One clock, not two.** Six of the nine were a reply stamped between 69 and
577 milliseconds *before* the question it answered. The question carried
`body.question.at` — the **panel's** clock, from whichever device typed it —
and the reply carried the agent's. Neither was wrong; they were different
clocks, and no sort over them can be right. So `writeMessage` stamps every
line itself, with the agent's clock, when it first writes it down, and holds
it still on every later write of the same line — which matters because the
scribe rewrites a reply about once a second while it arrives (D234). The
question is written before the model is asked, so it is always stamped first.
The scribe no longer sets `at` at all; there is one place that decides.

A line **already stored without a time keeps having none**. Stamping it now
would date it today and throw it to the end of a conversation it was part of
months ago — and 29 messages here are in that state.

**Sorted in both places, for different reasons.** The store keeps the record
in time order, so the file is right for anything that reads it — another
device, a later session, a person with a text editor. The panel sorts what it
draws as well, because `mergeById` lays this panel's unseen lines on the
**end** of the agent's list: right for a question just typed, wrong for one
typed while the other device was mid-reply, which is exactly what a sync looks
like.

**A line with no time holds its place.** It reads as "the same moment as the
line above", never as zero, and the sort is stable — so an old conversation is
untouched, nothing floats to the top, and a question and the reply it drew
stay in that order when both land in the same millisecond. Both copies return
the array they were handed when nothing is out of order: this runs on every
write and every draw, and a fresh array would make every line look changed to
the panel's own comparison and throw the screen away for nothing.

**In `update`, the sort comes before the comparison** that decides whether the
timecode moves. Repairing a stored order is a change to the transcript and the
other devices are owed it; saving an already-ordered list is still nothing,
which is the rule D216 exists to protect.

**One clock makes the live path unable to go wrong at all** — arrival order
*is* stamp order now. What the sort is for is everything already on disk, and
anything hand-edited.

**Verification:** live on the test agent, two parts. A real turn: the question
stamped 1,971ms before its reply, both on the agent's clock. Then a
conversation file planted out of order on disk —
`assistant@798048 user@796077`, the answer above its own question — reopened
in the panel, which drew it `u a u a`; the next turn rewrote the file in order
and left nothing out of order anywhere in it. All 125 stored messages on that
agent now read in order, against nine bad pairs before. New file
`message-order.test.js` (10) and one new test each in `chat-ui.test.js` and
`session-sync.test.js`. Five mutations were run — dropping either sort in the
store, trusting the caller's clock, and dropping either sort in the panel —
and each fails exactly the test that names it. Three pinned guards were
followed rather than loosened: two that slice `panel.js` from the loop header
that changed, and `session-sync.test.js`'s lift, which now takes the sort in
with the merge instead of stubbing the thing under test.

**Port and model, asked at the same time and needing no change.** The agent's
port is configurable four ways — `AIDA_PORT`, `port` in `config.json`,
`-AgentPort` on the launcher, and the extension's own Agent port field; 8787
is only the default. And a model change does announce: the store sees `metaOf`
differ, moves `metaAt`, and the route sends `session_meta` to the other
devices — deliberately not `session_changed`, since a model pick does not move
the transcript.

## D243
### The live mark stops turning

The mark spun while a refresh ran: a half-disc under a 1.1s linear rotation,
picked because it was already the glyph two of the three states use, so the
mark started moving rather than changing shape.

It is dimmed instead — `opacity: 0.55`, which is what the reduced-motion
branch already gave the people who had asked not to be moved. Everyone gets
that now.

**Why the spin did not earn its place.** It is an 11px glyph in the corner of
a bar nobody is looking at, and a thing that moves there takes attention it
then has nothing to do with. What it reported was already said in words
directly beside it: the balloon reads `Updates: checking — Checking the
connection and catching this conversation up`, with the log of each step under
it. The animation was a second, weaker channel for a fact the first channel
states outright.

**Removed whole**, not switched off: the rule, the `@keyframes live-mark-spin`
it named, and the `prefers-reduced-motion` branch that existed only to cancel
it. A leftover keyframe reads as though something still uses it. The
`display: inline-block` went with it — it was there for the transform, and the
mark is a `button` inside a flex row, so it was doing nothing else.

Everything else holds: the colour is still the state's own, so what is being
checked stays readable while it is checked; `.live-busy` is still drawn *over*
the state rather than instead of it; and the balloon still stops inviting a
press while it is already doing one.

**Verification:** live on the test agent, reading the computed style while a
press was in flight — `animationName: none`, `transform: none`,
`opacity: 0.55`, `getAnimations()` empty, and no rule in any loaded stylesheet
naming `live-mark-spin`. The mark went back to `●` at full opacity when the
check settled. One new test asserts no rotation reaches `.live-mark` from
anywhere in the stylesheet and that no orphan keyframe or reduced-motion
branch is left; the existing busy test follows the dimming. The mutation —
putting the spin back — fails both. Full suite 1,370 total, 1,366 passing, 0
failing, 4 skipped.

## D244
### What the official clients actually send, recaptured

Three commits (`188a7f7`, `ea6742d`, `3d30c08`) landed the 2026-09-24 capture
round without a decision entry; this is the record for all three.
`docs/user-agent-findings.md` holds the evidence and is careful about what each
observation does and does not prove — that carefulness is repeated here rather
than flattened.

**The identities moved.** The Claude VS Code extension was relaunched through
`capture.mjs run --detach`, so its children trusted the capture CA without TLS
verification being turned off, and a real login plus a real turn were observed.
The client uses **three different identities on three legs**, which is the
finding that matters: `axios/1.15.2` on `/v1/oauth/token` and
`/api/oauth/profile`, `claude-cli/2.1.280 (external, claude-vscode,
agent-sdk/0.3.280)` on `/v1/messages` and `/api/oauth/usage`, and
`claude-code/2.1.280` on bootstrap. AIDA's `authUserAgent` is what `fetchEmail`
sends to the profile endpoint, so it became `axios/1.15.2` — the bare library
default, which is what the official client leaks there. Codex became
`codex_vscode/0.155.0-alpha.16.3 (Windows 10.0.26200; x86_64) unknown (VS Code;
26.917.62051)`; **`unknown` is literal captured text**, not a placeholder left
in by mistake.

**The billing header is configuration now.** A decoded official
`POST /v1/messages` carried a `system` entry beginning
`x-anthropic-billing-header: cc_version=2.1.280.af7; cc_entrypoint=claude-vscode;`.
Only that stable prefix is kept — the suffix held per-request correlation
identifiers (`cch`, the previous request, a prompt id, a turn origin), and
**copying identifiers captured from somebody else's turn is not configuration**.
It reads from `config.subs.claude.billingHeader` with the captured prefix as the
compiled fallback, and is still inserted only for OAuth/subscription requests;
API-key requests are untouched.

**A fallback keeps the whole identity, not just a version.** `claudeUserAgent`
used to splice a version number into a compiled template. With no extension
installed it now returns the configured `userAgent`/`authUserAgent` outright,
printable-ASCII checked, falling back to the captured strings. The bug that
closes: Refresh, finding no installed extension, would overwrite a good
configured identity with an obsolete compiled one — the update ran backwards.
`extensionInstalls` is also called once and reused rather than scanned twice.

**Codex Connect is documented, not built.** The sign-in capture pinned the
redirect URI to `http://localhost:1455/auth/callback`, and OpenAI's Hydra
refuses anything else for that client: offering the agent's own port is
rejected outright. The experimental Connect code was **revoked at the user's
instruction**, leaving the protocol findings and a clean tree. Codex generation
is unaffected — it goes direct to the backend endpoint with stored credentials.

**What none of this establishes**, stated because the temptation is to read a
capture as a test: capturing the official token UA does not prove AIDA sends
it (`tokenRequest` sets only Content-Type); the new billing prefix does not
prove the old `2.1.261.a78; cc_entrypoint=sdk-cli` marker was ever rejected;
and **saved subscription records take precedence over config**, so editing
`config.json` alone does not change what a running instance sends.

**Tests and a false alarm.** Two new: Claude without an installed extension
using the full configured fallbacks, and the subscription sending the captured
billing prefix with a config override permitted. Full suite 1,373 total, 1,369
passing, 0 failing, 4 skipped — but only in a clean environment. Three
unrelated tests (`auth`, `config`, `relay`) failed on this machine until
`AIDA_RELAY_ENABLED=true`, left in the shell by the capture work, was unset:
the env override beats the isolated config those tests build, which is the
point they exist to check. Worth knowing before reading a red suite as a
regression.

## D245
### A subscription cannot be signed in from another device, so it does not offer to

> **Superseded the same day by [D247](#d247).** The behaviour stands — Connect
> and Sign out are gone from the served panel — but the loopback carve-out
> described below does not: they are hidden on *every* web panel now, and the
> machinery that told the page how remote its reader was has been removed.

On the web panel read from a phone, a subscription card offered **Connect**.
Pressing it opened the provider's consent screen, took an account, and then
redirected to `http://localhost:8787/callback` — which, on a phone, is the
phone. Nothing is listening there. The sign-in ended in a browser error after
the account had already been chosen, and the card still said "Not connected".

Every provider's callback is loopback by construction ([D244](#d244) has the
Codex evidence: OpenAI pins `localhost:1455` and refuses anything else). So
this is not a bug to fix at the callback — it is a control that cannot work
where it was being offered.

**Hidden from another device, kept on this one.** A browser tab at
`127.0.0.1:8787` on the agent's own machine completes a sign-in exactly as the
extension does, so nothing is taken away there. The rule is `data-remote`,
which is `data-web` and a caller who is not on loopback.

**The agent decides it, not the page.** `remoteGuard` has already settled
remoteness on the socket's address, which is not the caller's to write, and
the served page carries the answer in a meta tag beside the CSRF token. The
page could ask its own `location.hostname` instead and would be wrong in a
real case: somebody sitting at the machine, typing its LAN address, where
loopback still reaches the agent and the sign-in would have worked. Present or
absent, never present-and-false, so there is nothing to parse or escape.

**The whole action row goes**, so no gap is left holding nothing. It carries
Connect, Sign out and the Cancel that appears mid-sign-in, and nothing else.
**Refresh stays** — it lives in `.sub-status` and re-reading a quota works from
anywhere. Nothing replaces the row: the card still says what it is and whether
it is connected, which is what the Models view is for from a phone.

Sign out would in fact work remotely, being a plain API call. It goes anyway,
by the same rule, and the screen is better for it: the shim already renames
the toolbar's Setup to **"Sign out"** for ending the web session, so a card
saying the same words a few pixels away was two different meanings of one
word.

**Verification:** live, the same agent opened at both addresses. From the LAN
address: `data-remote="1"`, 0 of 3 action rows shown, no Connect and no Sign
out on any card, both Refresh buttons still there, and exactly one "Sign out"
on the page — the toolbar's. From `127.0.0.1`: no mark, 3 of 3 rows shown, 1
Connect and 2 Sign outs, unchanged. Two new tests in `web-panel.test.js`, one
on the page and shim and stylesheet together and one driving the real route
with a peer from another machine. Three mutations — the route not passing it,
the shim not reading it, the rule not naming the row — each fail a test. Full
suite 1,375 total, 1,371 passing, 0 failing, 4 skipped.

## D246
### Tabs works from a phone, so the web panel stops hiding it

The chat bar's four controls are Page, Tabs, Selector and Compact. The served
panel hid the first three together, under one rule: *what acts on the page you
are looking at*. Tabs was in that list by association rather than by reason.

**It does not act on the page you are looking at.** It calls
`browserSteps('tabs')`, which goes down the worker's browser port to
`agent.browserStream` — a plain call to the agent, which asks the bridge. What
comes back is the tabs of the browser on the **agent's** machine. Nothing in
that path touches `chrome.tabs`, so nothing in it is missing from the served
copy. Attaching three tabs from the desk while holding a phone is a real thing
to want, and it worked the whole time behind a `display: none`.

**Page and Selector stay hidden, and now the comment says why** rather than
lumping all three together. Selector needs you to click in the page. Page
reaches the agent too, but its "which tab is in front" hint comes from
`chrome.windows.getLastFocused`, which the shim answers with `notHere` — so
remotely it would attach whatever the bridge happened to have in front, a
guess dressed as a choice.

**Compact was never hidden.** It was checked live before anything was changed:
visible and enabled on the served panel, greyed only on a conversation with
nothing in it yet, which is the extension's own rule. Nothing to do, and this
records that it was looked at rather than assumed.

**One label, both places.** The button says "Tabs" and its balloon says
"Attach several open tabs" in the extension and on the web. A web-only wording
naming whose tabs was considered and declined: AIDA drives one browser, so
there is no second set to confuse it with, and a row that reads differently in
two places is its own small tax.

**No bridge is reported, not pre-empted.** Press it with the desktop asleep
and the picker says so, the same way it does in the extension — the same
behaviour in both places, and the message names the real problem. This is not
[D245](#d245)'s rule contradicted: that control could *never* finish remotely,
by construction; this one usually can, and says when it cannot.

**Verification:** live on the served panel. The row drew
`page (hidden), multiTabBtn, pickElement (hidden), chatCompact`, and pressing
Tabs opened the picker with **real tabs listed** from the bridged browser —
three of them by title. One new test pins Page and Selector in the hidden
block, Tabs out of it, Compact out of it, and the path that makes it possible
(`browserSteps('tabs')` → `PORT_BROWSER` → `agent.browserStream`), because it
is that path and not the button that earns the exemption. The mutation —
putting Tabs back in the list — fails it. Full suite 1,376 total, 1,372
passing, 0 failing, 4 skipped.

**An intermittent worth recording rather than rounding off.** Across ten full
runs of the suite, two ended with a single failure in `turn-written.test.js` —
a different one each time (`a question and its reply are written by the agent,
with nobody watching`, then `the reply is on disk while it is still being
written`). Neither reproduces: that file passed six times in isolation and the
whole suite five times consecutively afterwards. Both are races by
construction — the scribe writes on a 1,000ms throttle and the second test
streams five chunks 500ms apart, then asserts the turn is *still running* when
it catches a partial — so a loaded machine can miss the window. Not caused by
anything here (this change is one CSS selector), and the ordering work in
[D242](#d242) does not plausibly reach them either: what they assert is *when*
a write lands, not what order lines end up in. Left unfixed and written down,
because a flake nobody has named gets explained away the next time it fires.

## D247
### The web panel has one appearance again

[D245](#d245) hid a subscription's Connect and Sign out from a web panel read
from another device, and kept them for one opened at `127.0.0.1` on the
agent's own machine — where an OAuth callback does come back and a sign-in
does complete. The carve-out was correct and it was not worth it.

**Now: any served panel hides them; the extension keeps them.** Signing in is
the extension's job, and the web panel is for using what is already signed in.

**What the carve-out cost.** A `remote` parameter on `panelHtml`, a meta tag
in the served head, a route reading `req.aidaRemote`, a block in the shim, a
second `data-remote` attribute beside `data-web`, and two tests — all so that
one browser tab, on the machine where the extension is already installed and
already offers the same two buttons, could offer them a second time. The
loopback case is not a case anybody is in.

**Removed whole, not left switched off** — the rule this repo applied to the
live mark's keyframes ([D243](#d243)) and for the same reason. Nothing reads
`aida-remote` or `data-remote` anywhere now, and the test asserts their
absence in all three files rather than only that the new rule works: a
mechanism nothing reads is dead weight that reads as though something uses it.

The hiding joins the block that already hides Flow, Relay, Page and Selector,
with its own sentence, because the reason is different — those are
inapplicable, this one is a job that belongs elsewhere. Still the whole
`.sub-actions` row, so no gap is left holding nothing; **Refresh still stays**,
in `.sub-status`, because re-reading a quota works anywhere.

**Verification:** live, one agent read at both a LAN address and `127.0.0.1`,
which now report identically — 3 action rows, **0 shown**, no Connect, no Sign
out, both Refresh buttons present, and one "Sign out" on the page, the
toolbar's. Then the mechanism itself: with `data-web` deleted from the live
page — which is precisely what the extension is, the same panel with no shim
— the row came back at **3 of 3**, with 1 Connect and 2 Sign outs. Two
mutations, un-hiding the row and leaving the meta tag behind, each fail the
test. Full suite 1,375 total, 1,371 passing, 0 failing, 4 skipped.


## D248
### Five wrong passwords lock the web login, and only a new password opens it

The login had a lock already, and it was a *timer*: five wrong passwords bought
60 seconds, the next five 120, to a 15-minute cap. Requested instead: **five
wrong passwords and the login is shut, with removing the password and setting
it again the only way back.**

**The change that matters is where the count lives.** The old one was
`const lock = { failures, locks, until }` in `createWeb`'s closure — a lock that
a restart lifted. That is fine for a timer, whose whole promise is that it
lifts; it is nothing at all for a permanent lock, because "restart the agent"
would be a second way out, and a crash or a supervisor restart would open the
port again with nobody deciding to. So the count moved **into the password
record itself**, `.aida/web-password`, beside the scrypt hash it is counted
against.

That is also the whole implementation of "the only way back". `clearPassword`
is one `rmSync`; `setPassword` writes a whole new record. **The lock and the
password are one object**, so removing the password removes the lock, and
setting one replaces it — there is no second file to find, no unlock route, and
nothing to remember to reset.

| | |
| --- | --- |
| **Locks after** | Five wrong passwords **in a row**. A correct one clears the count, so two fumbles on Monday and three on Friday never add up |
| **The fifth attempt** | Is itself the refusal — `403 login_locked`, not a `401` that turns into a lock on the sixth try |
| **While locked** | The password is not checked at all. The lock is read first, so a guess costs no scrypt, and the count does not climb past five |
| **Says** | `401` carries `remaining`, so the page can say "2 tries left before the login locks" while it still matters |
| **Does not** | Sign anyone out. Five guesses from a stranger must not be a way to throw the owner off their own panel |
| **Way back** | Set a password again from the extension's Options — which is token-only, from the paired extension, exactly as setting one always was |

**403, not 429.** `429` means come back later and carries `retryAfterMs`; there
is no later. The sign-in page reads the new code, disables its own field, and
says the one sentence that is now true: remove the password in the extension's
Options and set a new one. A test asserts `retryAfterMs` appears nowhere in
that page — a promised wait that never ends is worse than no message.

**A failed login now writes to disk**, which it did not before, and an attacker
is what drives those writes. So the record is replaced by `writeFileSync` to a
temporary name plus `renameSync`, not written in place: a half-written record is
a lost password, and a rename either happened or did not. `clearFailures` writes
only when there is something to forget, so an ordinary sign-in still touches
nothing.

**The cost, taken deliberately.** Anyone who can reach the port can shut the
login with five guesses, and the owner then has to be at the machine with the
paired extension to open it. On a loopback or Tailscale-only port that is a
narrow door; it is still wider than the timer's, which healed itself. The
Options page is where this surfaces: it reads `locked` from the status it
already fetched and says so in red, with the way out.

**A record written before this decision reads as open** — no `failures`, no
`lockedAt`, zero and unlocked — so an existing password is not locked out by
the upgrade. Pinned by a test that strips both fields back off a fresh record.

**Verification:** new `web-login-lock.test.js` (14) — the fourth failure leaving
it open, a correct password forgetting the four behind it (eight wrong in total,
still open), the fifth being the lock, the right password refused afterwards,
three further guesses not moving the count or re-stamping the lock, **a second
process over the same home still finding it locked**, an existing session
surviving, both ways out, the status the extension reads, the record's salt and
hash untouched at 0600, and the old-record case. The two pinned tests in
`web-panel.test.js` were rewritten rather than loosened: the timed-lock test now
pins the permanent one, and the exact key list of `passwordStatus` keeps being
exact, with the four new fields named. Five mutations; four fail between two and
eleven tests, and the fifth — dropping `failures: 0` from a new record — is an
equivalent mutant, since `setPassword` replaces the record whole either way.
Full suite 1,389 total, 1,374 passing, 1 failing, 14 skipped; the failure is the
pre-existing macOS `coveredByCapture` path assertion.

**Not seen live.** Nothing here has been exercised against a real browser at
8787 — the lock, the sign-in page's locked state, and the Options page's red
line are all verified as request bytes and DOM, not as a person locked out and
letting themselves back in.

## D249
### A fresh Mac gets its prerequisites without Homebrew or Xcode

`pre-installation/install-mac.sh` installs Git, Node.js, Python, Visual Studio
Code and the Codex extension for VS Code. Requested with one constraint that
shaped all of it: **no Homebrew, no Xcode.** A first draft used Homebrew and was
replaced before it was committed.

**Everything comes from its vendor, and each vendor publishes both the latest
version and its checksum in machine-readable form** — which is what made this
possible without pinning versions that go stale:

| Tool | Source | Checksum from | Lands in |
| --- | --- | --- | --- |
| Git | `desktop/dugite-native`, latest release, arm64 or x64 | the release's own `.sha256` | `/usr/local/git`, wrapper in `/usr/local/bin` |
| Node.js | `nodejs.org/dist/index.json`, first LTS | `SHASUMS256.txt` | the universal `.pkg`, via `installer` |
| Python | python.org's release API, `is_latest` | the API's `sha256_sum` | the `macos11` universal `.pkg` |
| VS Code | `update.code.visualstudio.com`, `darwin-universal` | the API's `sha256hash`, then `codesign --verify` | `/Applications` |
| Codex | `code --install-extension openai.chatgpt` | the Marketplace | the user's extensions |

**No `jq`, no Python to read JSON** — Python is one of the things being
installed. JavaScript for Automation (`osascript -l JavaScript`) ships with
every macOS and parses the vendors' JSON; `curl`, `shasum`, `ditto`, `installer`
and `codesign` are all base-system too. Nothing the script calls needs the
Command Line Tools.

**Git is the only one without an official answer.** git-scm.com's macOS options
are Homebrew, MacPorts (which needs Xcode) and Xcode itself; the old standalone
installer stopped at 2.33. GitHub Desktop's build is the maintained standalone
Git for macOS. **It is not relocatable by itself** — found by running it before
relying on it: symlinked into PATH, and even run by its real path, it reports
`git version 2.53.0` and then fails `git ls-remote https://…` with `remote-https
is not a git command`, because its exec path resolves to `/`. GitHub Desktop sets
`GIT_EXEC_PATH`, `GIT_TEMPLATE_DIR` and `PREFIX` on every call, so the installed
`/usr/local/bin/git` is a four-line wrapper that does the same. Verified with an
HTTPS clone, hook templates present, under `env -i` with only `/usr/bin:/bin`.
It ships no `osxkeychain` credential helper, so HTTPS passwords are not
remembered: SSH, or a token.

**The Xcode stubs.** `/usr/bin/git` and `/usr/bin/python3` exist on every Mac
and exist only to offer the Command Line Tools — running one for `--version`
pops the very dialog this script avoids. They count as installed only when
`xcode-select -p` succeeds, and are never run otherwise.

**Present means present, from anywhere.** nvm's Node, python.org's Python,
MacPorts' Git, a VS Code dragged in by hand: reported and left alone, so the
script never puts a second copy on PATH. The cost is that it never upgrades —
on the machine it was written on it reports Python 3.7.9 and leaves it.

**python.org's Python does not trust the system keychain** until its `Install
Certificates.command` runs; every HTTPS request from Python fails until then.
The installer's last screen asks the user to run it; the script runs it.

**Verification.** `bash -n`; a `--dry-run` on the development Mac (all five
present, all five reported); then a copy of the script pointed at a scratch
root with `sudo` shimmed and every tool reported absent — Git and VS Code
really downloaded, checksum-verified and installed there, the `code` symlink
working, Codex installed into an empty `--extensions-dir`, and a second run
skipping what the first installed. **The Node and Python `.pkg` installers were
stubbed, not run** — their downloads and checksums were verified, but
`installer -target /` needs root and would have changed the development
machine. A run on a clean Mac is the step still owed.

## D250
### The same five prerequisites on Windows, through winget

`pre-installation/install-windows.ps1` is [D249](#d249)'s counterpart: Git,
Node.js, Python, Visual Studio Code and the Codex extension, on a machine with
none of them. `-DryRun` says what it would do. Anything already installed, from
anywhere, is reported and never installed twice.

**Double-clickable**, through `install-windows.bat` beside it, on the pattern
of the `start-aida-*` launchers: a fresh Windows install refuses to run an
unsigned `.ps1` at all, and a fresh Windows install is exactly who this script
is for — the machine least able to run it is the one it was written for.
`-ExecutionPolicy Bypass` applies to that one process, so nothing about the
machine's policy changes. `powershell`, not `pwsh`, because PowerShell 7 is one
of the things a bare machine has not got.

**Deliberately not elevated.** Running the whole thing as administrator would
buy one UAC prompt instead of a few — and would install VS Code and the Codex
extension into *the administrator's* profile, so the editor you then opened
would not have the extension. winget asks for consent itself, per package, for
the ones that install for all users.

Two small things the `start-aida` launchers do not do. It **pauses always**,
not only on failure: the last thing the script prints is what you now have and
the reminder to open a new terminal, and that is printed on success. And it
**keeps the exit code** — `pause` succeeds, so ending on it would report
success for a run that failed; fine for a double click, a lie to anything
calling it from a script. Verified both ways, 0 and 1. It is CRLF, as
`.gitattributes` requires of every `.bat`: cmd.exe is unreliable with LF-only
batch files, and this one runs where nothing else is installed yet.

**Everything comes through winget**, from the publisher's own manifest —
`Git.Git`, `OpenJS.NodeJS.LTS`, `Python.Python.3.<newest>`,
`Microsoft.VisualStudioCode`, then `code --install-extension openai.chatgpt`.
**No checksums here, and that is not a gap.** A winget manifest carries the
installer's SHA-256 and winget refuses a download that does not match it, so
the elaborate `verify_sha256` machinery the Mac script needs would only be
checking winget against itself. What that script does by hand is what winget
already is.

**Python has no "latest" package.** python.org publishes one per minor version,
`Python.Python.3.0` through `Python.Python.3.14` and counting. Sorted as text,
**"3.9" comes after "3.14"** — which would quietly install a Python five years
old and pass every check the script makes. The minor is parsed and compared as
a number, and the ids are matched wherever they appear in winget's output
rather than by column, because its table headers are localised and its widths
move while a package id is neither. A pre-release minor is skipped on its
version string, which is what the Mac script gets from `pre_release=false`.

**The Store placeholder, and the trap inside the trap.** Windows ships App
Execution Aliases for `python.exe` and `python3.exe` in
`%LOCALAPPDATA%\Microsoft\WindowsApps` whose only job is to open the Microsoft
Store page for Python. They are on PATH, `Get-Command` finds them, and running
one to find out opens the Store — the same shape as macOS's `/usr/bin/python3`
Xcode stub, down to the GUI side effect that stops you probing it. Measured on
this machine: `python3` resolved to the placeholder while the real Python sat
at `...\Programs\Python\Python312`.

The obvious guard — reject zero-length reparse points — is wrong, and it was
written and caught by running it. **winget is itself delivered as an App
Execution Alias.** Both files are 0 bytes, both `Archive, ReparsePoint`,
neither exposes a link target; the first run of the finished script declared
winget missing on the machine that was running it. What separates them is
whether a Store package stands behind the alias: App Installer provides
winget's (1 package installed), nothing provides Python's until Python is
installed from the Store (0). So an alias is taken at face value unless it is
Python's and `PythonSoftwareFoundation.Python*` is absent — which also stops a
genuine Store Python, whose alias is real, from being installed over.

**A running process keeps the PATH it was born with.** An installer writes the
machine or user PATH in the registry; this session does not see it. Without
re-reading it after each install, every tool the script just installed is still
"not found" by the time the summary runs, and the `code` command the extension
needs is invisible. It is re-read after every install, and the last line says
plainly that *other* windows still need reopening — the one thing the script
cannot do for you.

**Verification**, three runs, nothing installed:

1. On this machine, which has all five: each detected and reported with its
   path, Python correctly resolved *past* the placeholder to the real 3.12.
2. With PATH cut to `System32` and `WindowsApps` — so the placeholders are
   present and the real tools are not — all four printed their `would run`
   line, **Python resolved to `Python.Python.3.14` and not 3.9**, winget's own
   alias was accepted, and the `code` fallback found the CLI at the installer's
   user-scope path.
3. The flag set itself put to winget against a deliberately fake package id:
   accepted and parsed, failing only with `NO_APPLICATIONS_FOUND`
   (`-1978335212`) — which is also what confirms the already-installed constant
   the script tolerates, `0x8A150061` being `-1978335135` by the same
   arithmetic.

**What is not verified:** no package was actually installed, because all five
were already present on the machine that wrote this. The install path is
exercised in dry run only. No tests were added — the suite does not run
PowerShell, and the Mac script beside it has none either.

**Two failures in the suite on this machine, neither from this change**, which
touches no file under `agent/`. One is the intermittent in
`turn-written.test.js` already recorded in [D246](#d246). The other is new and
**deterministic, 3 runs of 3**: `web-login-lock.test.js`'s *counting failures
leaves the password itself untouched, at 0600* asserts `mode & 0o777 === 0o600`
and gets `0o666` — 438 against 384. That is the NTFS mode class §6.2 has
recorded since [D191](#d191): **NTFS carries no POSIX mode**, every `0o600`
this agent passes is ignored, and the guarantee on Windows is the ACL, checked
in `private-files.test.js`. The house rule from [D160](#d160) is that such an
assertion holds on POSIX and defers on Windows rather than failing there;
[D248](#d248) added this one unconditionally. Left for its author to decide,
recorded so it is not rediscovered.

## D251
### Any OpenAI-compatible endpoint, added from Models → API

Requested from a handover for a gateway that speaks the OpenAI
`/chat/completions` dialect: a person supplies a URL and a key, optionally a
model id and a token budget, and it should work. **The adapter already could** —
`openai-compat.js` takes any `baseUrl`, and reads streamed `reasoning` and
`reasoning_content` beside `content`. What did not exist was a way to *add* one:
the API list offered the catalogue's two presets and said "set a key in the
agent's environment and restart it". Adding anything else meant hand-editing
`config.json`.

**Models → API → Add endpoint.** Name, API URL, API key, model, max tokens
(default 16,384, at least 256), context window (optional). **Test**, then
**Add**; the model is ticked for Chat at once and works without a restart.
**Remove** on the row takes it all back.

**The URL does not go in `config.json`.** That file is tracked in git — it is
the one people paste into issues — and an endpoint's URL can be as private as
its key: an internal gateway, a host on a private network, a path naming the
service behind it. So endpoints live in **`.aida/endpoints.json`** (gitignored,
0600, replaced by rename), beside `.aida/keys/<name>`, where the key goes as
every provider's key does. `loadConfig` merges them into `providers` **last**, so
an endpoint is added to the zero-config set rather than counting as a written
`providers` block and suppressing it. `/providers` reports an endpoint's
**host** only, enough to tell two apart on your own screen; the path stays in
`.aida/`.

**Two ways it could have broken on the next start, both closed:**

| | |
| --- | --- |
| **A choice written to `config.json`** | The model and options routes persist by writing `{ type: 'openai-compat', model }` under the provider's name. For an endpoint that is an entry **with no URL**, which on the next start outranks the stored endpoint and fails `missing_base_url`. Both routes skip endpoints; an endpoint serves one model, which its record already holds |
| **A name shared with the catalogue** | `resolveApiEntry` looks presets up *by name*, so an endpoint called `openrouter` would silently be sent to OpenRouter. Catalogue names, subscription names and existing providers are refused |

**Test is a real message, not the provider test's one-token ping.** The gateway
this was built for reasons before it answers, and the reasoning counts against
`max_tokens` — a one-token request proves the URL and the key and nothing about
whether a reply ever arrives. Test sends one short message through the adapter's
own `stream` at `min(maxTokens, 1024)`, with a 90-second limit, and shows the
reply. A model that ran out mid-thought answers 200 with nothing said; Test
calls that `truncated` and says to raise max tokens, rather than "it works".
The 256 floor is refused in the form for the same reason.

**The form forgives how URLs get pasted.** The handover gave the base in one
place and the full `…/chat/completions` in another; both normalise to the base
(trailing slash, query and fragment dropped), so the adapter's own suffix is
not doubled. A URL with credentials in it is refused — the key belongs in the
key field, where it is stored 0600 and never shown.

**Removal is real removal.** The record, the key file and the tick go, and the
registry gained `forget(name)`: `build` records a missing entry as broken, and a
removed endpoint left as a permanent `unknown_provider` row would be a ghost
nobody could clear.

**One test-harness fix on the way.** `startTestAgent({ home })` built the config
from its *own* temporary home and swapped the given one in afterwards, so
anything stored in the given home was never read — a restart test could not be
written. It now builds from the home it is given and leaves that home alone on
close; the trap recorded for it last round is retired.

**Verification.** New `endpoints.test.js` (16), against a local fake gateway
that checks the Bearer key, streams `reasoning` before `content`, and ends in
`length` with nothing said when the budget is below what it needs to think:
URL normalisation and validation; Test's reply, reasoning and truncation; a
wrong key failing with nothing saved; the add writing URL and key where they
belong and **leaving `config.json` byte-identical**; a chat turn streaming at the
typed `max_tokens`; the endpoint surviving a restart; name collisions; removal;
the bearer requirement; the **real `agent-client.js`** calling the real routes;
and the panel's form helpers lifted and run. Six mutations — endpoints not
merged, the model route writing `config.json`, the pasted path not stripped,
`forget` not forgetting, the full URL leaking into `/providers`, truncation not
reported — each fail a test. Then the real panel, served as the web panel by a
separate agent on a throwaway home and driven in headless Chrome: form filled,
Test answered with the reply, Add listed the row with its host and ticked it,
the model appeared in Chat, the hidden form held no key, Remove took two
presses. Full suite 1,405 total, 1,390 passing, 1 failing (the pre-existing
macOS `coveredByCapture` assertion), 14 skipped.

**Not verified against the real endpoint.** The one supplied is a host on a
different private network from the development machine: its name does not
resolve there, publicly or privately — DNS itself was confirmed working, for the
machine's own network and for public names. So every claim above is against the
fake. The first real check is Add endpoint → Test from a machine that can reach
it. Neither the URL nor the key appears in this record, in `PLAN.md`, in the
tests or in any committed file.

## D252
### A provider that cannot run keeps its place in the tick column

In Models, a working provider's row leads with the box that offers its model in
Chat. A provider that cannot run — no key, no base URL — had **no box at all**,
so its text started where every other row's box sat, and the list's left edge
went ragged at exactly the rows whose whole content is an instruction to read.
Requested: a disabled checkbox on the left of every `popover-item
is-unavailable` row.

**The earlier rule was "a box that saves nothing is worse than no box"**, and
it was right about an *enabled* box: a tick that looks live and stores nothing
is a lie. A disabled one cannot make that claim, so the rule's reason does not
reach it, and the comment in `providerRow` now says so.

`unavailableTick()` is a checkbox that is unchecked, disabled, **out of the tab
order** (`tabIndex = -1` — it is a place-holder for a decision not available
yet, not a stop for the keyboard) and labelled for a screen reader. It carries
`model-tick`, so it sits in the same column, plus `is-unavailable`: half
opacity, a not-allowed cursor, and a 2px nudge down, because an unavailable
row is `align-items: flex-start` so its instruction can wrap, which would
otherwise pin the box above its first line. The row's key chip is untouched and
still opens the key dialog.

**Verification:** one new test in `model-ticks.test.js` lifts
`unavailableTick` and runs it (disabled, unchecked, out of the tab order, the
shared class, a label), and pins that the broken branch is the one that draws
it. Checked in the real panel, served as the web panel and driven in headless
Chrome: the two keyless catalogue rows show the faded box in the column of a
working row's tick, with their text aligned under its name. Full suite 1,406
total, 1,391 passing, 1 failing (the pre-existing macOS `coveredByCapture`
assertion), 14 skipped.

## D253
### An added endpoint can be edited, and every API model is offered tools

Requested: edit everything about an endpoint added from Models → API except its
key — which stays with the `key: file` chip — from an **edit** button on the
left of that chip; and allow tool calls by default for everything under API.

**Edit is the Add form, filled in.** One form rather than two, because the
fields are the same and two dialogs would be two places for them to drift. The
chip opens it with the stored URL, model, max tokens, context window and tool
setting, and takes away the two things that are not editable: the **name**,
shown but disabled, because it is also the key file's name and the ticks' key;
and the **key field**, hidden, because every keyed provider changes its key
from the same chip and an endpoint should not be the exception. The edit chip
sits left of the key chip and takes over its right-alignment; a click on it,
like one on the key chip, stops the row's `<label>` from toggling the tick on
its way past.

**Routes.** `GET /endpoints/:name` returns the stored record whole — the full
URL included, which `/providers` never sends (host only). It is the only way to
edit a URL, and it sits behind the same token as the route that stored it. It
is registered after `/endpoints/limits`, which it would otherwise swallow as a
name. `PUT /endpoints/:name` validates exactly as an add does — its own name is
not "taken" — keeps `addedAt`, rebuilds the provider, and **moves the tick** if
the model id changed, so correcting a model does not make the endpoint vanish
from Chat. A key sent to it is ignored, not saved; the extension's client
strips it before sending. `POST /endpoints/test` with no key and the name of an
added endpoint uses that endpoint's stored key, so an edited URL can still be
tested — **only an added endpoint lends its key**: a catalogued provider's key
sent to whatever URL the form holds would be a way to hand it to anyone.

**Tools.** `openai-compat`'s `supportsTools` was `entry.tools ?? config.tools
?? false`; it is now `?? true`. Every API model AIDA lists was either measured
calling tools (the catalogue's all say `tools: true` already) or added by a
person for this agent, and a model offered no tools can only describe commands
in prose. Off is a stated `tools: false`, never an absence. The endpoint form
gains a **Tool calls** checkbox, ticked by default and stored per endpoint; a
record saved before this change has no field and reads as on. The row's "tool
calls" tag said "Measured here" — true of the catalogue, not of a checkbox — so
an endpoint's model carries `stated: true` and the tag says where it came from.
The comment in the adapter that said tool use "is not mapped onto this API's
function-calling shape yet" was stale — the adapter sends `tools` and runs
its own tool loop, and `openai-tools.test.js` exercises both — and is gone.

**A test that read the developer's real home.** `with no key and no config,
Chat offers every catalogued model` called `loadConfig()` with the default
home, and since D251 that merges the endpoints stored there — so it failed on
this machine the moment an endpoint was added. It now builds from a temporary
home.

**Verification:** 11 new tests: in `endpoints.test.js`, tools on unless
unticked, an old record reading as on, `GET` returning the record without the
key and not shadowing `limits`, `PUT` changing URL/model/limits/tools but never
the key and moving the tick, an edit validated like an add and refused for a
non-endpoint, Test with the stored key and **not** with a catalogued
provider's, the real extension client reading and editing through the real
routes, and the lifted form helpers in edit mode; in `openai-tools.test.js`, an
API model that says nothing about tools is offered them. Five mutations, each
caught — the fifth (any provider lends its key) only after its test was given a
catalogued provider that actually had a key to lend. Checked in the real panel,
served as the web panel and driven in headless Chrome against a fake gateway:
edit opens filled, the tick survives the click, Test answers on the stored key,
Save stores the change and keeps the tick, and Add afterwards is Add again. The
screenshots caught the key field still showing in edit mode (the form's
`display: grid` on labels outranks `[hidden]`) and a 12px gap between the chips;
both fixed and re-checked. Full suite 1,414 total, 1,399 passing, 1 failing
(the pre-existing macOS `coveredByCapture` assertion), 14 skipped.

## D254
### A turn stopped while it was thinking can be saved

Reported: Compact on a 106-message conversation, then **"This conversation is
not being saved: each message needs valid content — content must not be
empty"**, and it did not go away.

**Two writers, two rules.** The scribe
([D234](#d234)) writes a turn down once it has words, runs **or** reasoning.
`PATCH /sessions/:id` accepted an assistant line with no words only when it
had runs — the exception that keeps a cut turn's commands. A turn **stopped
while it was still thinking** has reasoning and nothing else, so the agent put
on disk a line its own route would not take back. Nothing noticed while the
agent was the only writer; the panel writes the whole archive back only on a
compaction, a branch or an edit, and from then on **every** save of that
conversation was refused, because a save sends every line. Compact itself
succeeded — it sends `forWire(tail)`, which already drops a turn with no words
and no runs — and the save that followed it was the one refused.

**The route now takes what the scribe writes:** an empty assistant line is a
record if it carries runs *or* non-empty reasoning. It is still dropped before
the wire by `forWire`, unchanged, where an empty assistant turn is a vendor
400. An empty line with neither, an empty `thinking`, and an empty user line
are refused as before.

**Verification.** The real conversation, copied into the test agent's home and
saved the way `patchTranscript` does: with the old route **400, the reported
message word for word**, and 200 with its one thinking-only line (index 15,
`ending: "stopped"`, 7 s, 33 characters of reasoning) left out — that line is
the whole cause; the nine other empty replies carry runs and always passed.
With the fix, 200, all 106 lines kept, the stopped turn's reasoning intact.
Two new tests in `sessions.test.js`: the stopped turn saved among ordinary
lines and read back, with the refusals still in force; and the scribe's rule
and the route's pinned side by side so they cannot drift again. Mutation —
the reasoning clause removed — fails both. Full suite on Windows 1,416 total,
1,410 passing, 2 failing, 4 skipped: both failures are `0o666 !== 0o600`,
the NTFS mode class of [D191](#d191) — the known one in
`web-login-lock.test.js` ([D250](#d250)) and one new since, the same
assertion in `endpoints.test.js:184` ([D251](#d251)); neither touches this
route.

## D255
### Choosing a conversation lets go of the dropdown

Requested: after picking a conversation, take the focus off the dropdown
instead of leaving it there.

**Why it stayed.** A `select` keeps focus after a choice — the browser's
behaviour. D117 answered that by handing focus to the name box, so a rename
could start at once. That hand-off only worked when the box was enabled, and
`renderSessionPicker` disables it while a reply is running — so with a reply
running, the handler gave up and the dropdown kept the focus, one arrow key
away from opening some other conversation.

**Now nothing takes it.** `chooseSession(select)` blurs the dropdown, closes
the picker row, and only then opens the conversation — before the read, so a
slow one cannot leave the dropdown holding focus for its length. The name box
is not focused any more; renaming is a click on the name. This retires D117's
hand-off, and with it the ordering it needed: with nothing focused, the guard
in `renderSessionPicker` that protects a name being typed has nothing to guard.

**Verification:** the source-matching test that pinned the D117 hand-off is
replaced by one that lifts `chooseSession` and runs it: blur, then close the
row, then open, and the name box is never focused. Two mutations — the blur
moved after the load, and the blur removed — each fail it. Checked in the real
panel, served as the web panel in headless Chrome: after a choice the focused
element is the page body, both immediately and after the load, and the row is
back to showing the name. Full suite 1,417 total, 1,402 passing, 1 failing (the
pre-existing macOS `coveredByCapture` assertion), 14 skipped. One run in three
also failed `turn-written.test.js` "a question and its reply are written by the
agent, with nobody watching" under full-suite load; it passed eight runs out of
eight on its own, with and without this change, and touches none of it.

## D256
### A compaction belongs to the conversation it started in

Requested: Compact locks only the conversation being compacted. Send and the
rest must not be locked in any other conversation.

**It was one flag for the whole panel.** `compacting` held the running
compaction's id with no conversation attached, and every check read it as
"this conversation is being compacted". Open another conversation while one
compacts and Compact said Stop, Send was off, and the line under the model row
said "This conversation is being compacted here" — about a conversation nobody
had touched.

**And the summary went to whichever conversation was on screen.** The code that
records a finished compaction pushed the group onto `compactions`, set
`conversationSummary`, and saved `{ session, messages, compactions }` — all
module variables, all belonging to the conversation open *when the summary came
back*. Leave during the summary and the summary of A was written into B's
record, as B's memory, covering message ids B does not have.

**Now:**
- `compactingHere` maps session id → compaction id, and `ownCompaction(id =
  session?.id)` answers for one conversation. `sendRefusal`, `syncChatBar`, the
  Compact click and `stopCompacting` all ask it about the conversation on
  screen.
- `compactChat` takes hold of its conversation at the start — its id and its
  `{ session, messages, compactions }` — and everything after is about that
  one. The button's clock ticks only while it is shown. On the way back: if
  it is still on screen, the arrays on screen are used (a sync may have
  replaced them) and it is drawn as before; if not, the group goes onto its own
  arrays, saved through `saveTranscript(own)` (the path a turn running
  elsewhere already uses), its memory is PATCHed by id, the screen is left
  alone, and a notice names it: "Compacted 2 messages in “…”".
- `syncChatBar` puts Stop back on the button at once when you return to a
  conversation this panel is compacting, rather than showing Compact until the
  next tick.
- **A lock can no longer outlive its compaction.** The lock arrives as a frame
  in the conversation's room; a panel that left the room while its compaction
  ran never heard it lift, and would have found that conversation locked for
  good on its return. Both the end of a compaction and `openSession` now ask
  the agent (`SESSION_SYNC`, the cheap question the poll already asks) and take
  its answer.

A second compaction of the same conversation is still refused; one in another
conversation may run alongside — the agent already held them by id and locked
each against its own conversation only.

**Verification:** new `compact-per-conversation.test.js` lifts `compactChat`
and runs it inside a scope the test owns, so it can open another conversation
mid-summary: the record, memory and save all go to the conversation that was
compacted, the one on screen is untouched and not locked, the clock does not
write on its button, the hold is released, and the lock is asked again; the
stay-on-screen case still draws; a second compaction of one conversation is not
started. `chat-model-binding.test.js` gains the case that a compaction of
another conversation refuses nothing. Four source-matching tests that named the
old `compacting` are repointed. Five mutations — the group applied to the
screen, the lookup made panel-wide again, the memory written to the screen, the
clock drawn everywhere, the lock not re-asked — each fail a test; the clock one
only after the test was made to tick its timer after the switch. Checked in the
real panel, served as the web panel in headless Chrome against a gateway that
takes seven seconds to summarise: compacting A shows Stop and a refused Send on
A; switching to B shows Compact and an enabled Send; the summary lands in A's
record and memory while B's stay empty; the notice names A; returning to A
shows the summary block and nothing is locked. Full suite 1,420 total, 1,405
passing, 1 failing (the pre-existing macOS `coveredByCapture` assertion), 14
skipped.

## D257
### Coming back to a conversation mid-turn: the question is asked again, and the dots are true

Requested: when a long task is running and you switch conversation, Send must
be released, or follow the conversation's own state.

**Reproduced before changing anything**, in the real panel served as the web
panel, against a fake gateway that asks for a shell command and then writes
slowly. Most of it already held: switching the instant after Send, running
turns in two conversations at once, returning to one still running, and one
finishing while you were elsewhere all left Send, Stop and the composer
exactly as the conversation on screen required. (One apparent reproduction was
the harness asking the agent the wrong route and reading the panel while both
turns were still running; with the right one, nothing was stuck.) Two things
were wrong:

**1. A command awaiting approval came back as a receipt.** Leave a
conversation whose turn is waiting for you to approve a command, and come back
inside the agent's fifteen seconds of grace: the turn is still running, so the
agent sends a snapshot rather than asking again — and the snapshot's runs were
all redrawn by `replayToolCard`, which draws what *happened*: "Ran command",
no buttons. The screen said "Waiting for your approval" with nothing to
approve, Send was replaced by Stop, and Stop was the only way out — the
conversation was locked by a question it would not show. Past the fifteen
seconds the agent parks the turn and asks again on your return, which is the
case that worked.

`pendingQuestion(run, snap)` answers whether a snapshot's run is still a
question — awaiting approval, in a turn still running or parked — and returns
it as the agent first put it; the agent keeps the request whole on the run for
exactly this. The snapshot draws that with `approvalCard`, buttons and all.
And the re-ask a parked turn sends on your return no longer draws a second
card for the same command: a live question already drawn is kept, anything
else drawn for that job is replaced.

**2. Another conversation's working dot outlived its turn.** The picker marks a
conversation with a turn running (`liveTurns`), and nothing re-read that while
you were elsewhere — the panel is in the room of the conversation it shows,
so a turn ending in another sent it nothing, and the dot stayed until you
opened that conversation. `refreshOtherTurns()` asks the agent every five
seconds, and only while some conversation other than the one on screen is
marked working.

**Verification:** new `switch-mid-turn.test.js`: `pendingQuestion` lifted and
run (running, parked, finished turn, running command, an older agent with no
request); the snapshot and the re-ask pinned by shape, since `runTurn` needs a
port; `refreshOtherTurns` lifted and run (asks only when something elsewhere
is working). Five mutations — asking on a finished turn, dropping the request,
asking always, the duplicate card, the receipt again — each fail. One
source-counting test in `chat-ui.test.js` counted three `placeCard(approvalCard(`
spellings; it now asserts the fact it meant, that every `approvalCard` call is
placed. Checked in the real panel: waiting for approval in A, switch to B
(Send free), back to A — the Run button is there; approving it finishes the
turn and Send comes back. Left for twenty seconds so the agent parks it,
coming back shows one question, not two. B finishing while A is on screen
clears B's dot within five seconds. Full suite 1,423 total, 1,408 passing, 1
failing (the pre-existing macOS `coveredByCapture` assertion), 14 skipped.

## D258
### A conversation started or deleted is announced to every device

Requested: when a new conversation is started, the other devices are told.

**Nothing told them.** A rename or a model pick already reached every device
(`session_meta`, D225), and a transcript change reached the conversation's room
(D217) — but `POST /sessions` and `DELETE /sessions/:id` said nothing, so a
conversation started on the desk was absent from the phone's list until the
phone reloaded, and one deleted on the desk stayed on the phone, open, for
anyone to keep typing into.

**Now:**
- The agent's live socket has `announceSessions(id, change, writer)`: a
  `sessions_changed` frame, `{ id, change: 'created' | 'deleted' }`, to every
  ready socket except the writer's — everyone, not a room, because the list is
  on every device whatever it has open. The frame names what happened, not the
  list; a device re-reads its list, which is the one thing it must not get
  half of.
- `POST /sessions` announces after the flush, so a device told about it can
  read it at once. `DELETE` announces only when something was hidden —
  deleting what is not there changes no list.
- The panel answers with `loadSessions()`, which already keeps the open
  conversation while it is still listed and opens another when it is not. The
  worker forwards any frame without a subscription to every reader, so nothing
  in between needed changing.

Deleting is included although only starting was asked for: it is the same
change to the same list, and the stale case is the worse one. A panel on the
SSE fallback has no socket to hear this on; it picks the change up from the
sync button ([D259](#d259)).

**Verification:** a new case in `ws-rooms.test.js` with three sockets — two
other devices hear `created` and then `deleted`, whatever they are watching; the
one that made the change hears neither; the announced conversation can be read
at once; a delete of an id that is not there says nothing. Three mutations —
announcing a no-op delete, a silent create, the writer told too — each fail it.
The panel's handler and the keep-what-is-open rule it relies on are pinned in
`chat-ui.test.js`. Checked with two pages on the web panel: a conversation
started on one appears in the other's list with its own conversation still
open; deleting, on the first, the conversation the second has open moves the
second to the one that remains. (The two-page harness first failed with
`csrf_failed`: a second sign-in in the same browser rotates the first page's
CSRF token — a harness artefact, since real devices are separate browsers.)
Full suite 1,425 total, 1,410 passing, 1 failing (the pre-existing macOS
`coveredByCapture` assertion), 14 skipped.

## D259
### The sync button reloads the list of conversations too

Requested: pressing the sync button reloads the list of conversations to the
latest.

The mark in the chat header — ● live, ◐ polling, ○ offline — is a button, and
pressing it revived the worker's port, poked the socket, re-asked for the
conversation's room and re-read the open transcript. Everything but the list:
a title changed, a conversation started or deleted, or a turn ended elsewhere
while this panel was not hearing about it — a panel on the SSE fallback, one
whose socket was down at the time, or a list changed straight in the store —
stayed stale through the press, which is the one moment someone has asked for
everything to be current.

`refreshLive` now also re-reads the running turns (`refreshLiveTurns`, so the
working dots are true) and then the list (`loadSessions`, which keeps the open
conversation unless it has gone and opens one when none is), before the
transcript sync that was already last — so a conversation deleted elsewhere is
left before it is synced. The mark's balloon log says what came back:
"List: N conversations". With no conversation open there is no room to ask
for, but the list is still read, and reading it is what opens one.

**Verification:** `live-refresh.test.js` runs `refreshLive` against stubs: the
order is now port, poke, watch, turns, list, transcript; the log line is
written; with no conversation open the list is still read. Two mutations — no
list reload, no turns re-read — each fail two tests. Checked in the real panel
on the web panel: a conversation created straight in the agent's store (so no
frame announces it) is absent from the list after two and a half seconds,
present after one press, with the open conversation still open. Full suite
1,425 total, 1,410 passing, 1 failing (the pre-existing macOS
`coveredByCapture` assertion), 14 skipped.

## D260
### A moving hand and a highlight hold the transcript still

Asked: which states make the transcript go back to the bottom after ten
seconds, and does mouse movement, a touch or a highlight restart the count?

**The rule** (`READER_GRACE_MS`): the transcript is moved to
the end only after ten seconds with no reader input anywhere in the panel, and
only while something is arriving in the conversation on screen — every event
of a running turn (`follow`), each tool round and the final reply (`catchUp`),
the running turn's one-second tick when it has gone quiet (`keepUp`), and a
turn picked up or another device's change redrawn (`catchUpSoon`, which waits
the rest of the grace out). Send jumps to the end at once. A conversation with
nothing arriving never moves.

**What counted as input was four events, each once as it began:** `wheel`,
`pointerdown`, `touchstart`, `keydown`. So a hand moving the mouse bought
nothing, dragging a scrollbar or a finger bought only the moment it began, and
**highlighting with the mouse** bought ten seconds from the button going down —
stop to read what you marked, or reach for Copy, and a running reply could
slide the view away with the selection still on it.

**Now:**
- `pointermove` and `touchmove` count too (`READER_MOTION`), through
  `isReaderMotion`. Chrome sends a `pointermove` of its own when the page
  scrolls under a pointer standing still, to update hover — counting it would
  let the panel's own scrolling restart the clock it waits on, the same trap
  that keeps `scroll` off the list. Those carry no movement, so a move counts
  only when `movementX` or `movementY` is non-zero; a touch drag always counts;
  an untrusted event never does.
- `selectingInLog()`: while a non-collapsed selection starts or ends inside the
  transcript, `readerIsAway()` answers no, so none of the four automatic
  scrolls moves it, however long ago the last input was. A selection in the
  composer or a pane holds nothing. `catchUpSoon`, which asks once and is not
  otherwise asked again, re-checks every second while a highlight holds it
  rather than dropping the catch-up. Clearing a highlight by clicking is itself
  input, so following resumes ten seconds after that click.

**Known limit, left as it is on purpose:** a highlight inside the reply that is
*still being written* does not survive — that bubble is repainted up to eight
times a second while text arrives (`PAINT_MS`), and each repaint replaces its
contents and the selection with them, after which nothing holds the view.
Highlights in any finished message are kept. Holding the repaint while the
reader is selecting in it would fix it; not done.

**Verification:** `scroll-follow.test.js` gains three — a highlight in the
transcript holds `follow` and `catchUp` after the grace while a caret, a
selection elsewhere or none does not; `isReaderMotion` counts real moves,
touch drags, and not zero-movement or scripted ones; the motion listeners are
on the whole document in the capture phase. `transcript-append.test.js` gains
one: a catch-up due over a highlight re-asks and fires once it is gone. Both
harnesses now lift `selectingInLog`. Five mutations — the highlight ignored,
invented moves counted, the catch-up not held, any selection anywhere counted,
scripted moves counted — each fail. Checked in the real panel in headless
Chrome with real mouse and wheel input during an 80-second reply: wheel up then
rest the pointer on the transcript — it catches up after about ten seconds, so
Chrome's invented moves do not hold it; wheel up then move every two seconds
for fourteen — it stays, 4,878 px from the end; highlight a paragraph of an
earlier reply and wait thirteen — it stays, highlight intact; clear it — it
catches up within two seconds. The first run of that check highlighted inside
the reply still streaming and lost the selection to a repaint, which is how
the limit above was found. Full suite 1,429 total, 1,414 passing, 1 failing
(the pre-existing macOS `coveredByCapture` assertion), 14 skipped.

## D261
### A × on every tab in the Tabs picker, and the browser is never left with none

Requested: a close button for every tab in the Tabs picker (Chat → Tabs), and
at least one new tab kept if every tab is closed.

**Agent.** `createBrowserTabs().close({ port, id })` and `POST
/browser/tabs/close`. One `Target.getTargets`, then `Target.closeTarget` — and
when the tab being closed is the last one in the strip, a
`Target.createTarget` for `chrome://newtab/` **first**. The order is the point:
closing the last tab quits the browser, and the side panel asking with it, so a
new tab opened afterwards is opened in a browser that has already gone.

What counts as "in the strip" (`inStrip`) is wider than what the picker lists
(`isTab`): a new-tab page or `about:blank` offers nothing to attach, but it is
a tab and it keeps the browser open, so one already there means nothing new is
opened. DevTools and an extension's own pages — the side panel among them — are
not tabs and do not count.

Only a tab the picker lists can be closed: the same target-id space names
DevTools and extension pages, and the route refuses them (`not_a_tab`, 400). A
tab already gone is `no_tab`, 404; a close Chrome refuses is `close_failed`,
not a success. The count is browser-wide, not per window: with two windows,
closing the last tab of one closes that window, as Chrome would.

**Panel.** `closeTabButton(tab, row, port)` puts a × at the far end of each row.
One press, the way a browser's own tab × is — a confirm per tab would make
tidying ten of them twenty clicks. The row is a `<label>`, so the click
prevents its default or it would tick the row on its way. It closes on the
port the list came from, so it acts on the browser that was listed. On success
the row goes; when the agent had to open a new tab the panel says so, because
a tab appearing unasked is otherwise a surprise; an emptied list says it is
empty. On failure the row stays, the × is pressable again, and a notice says
why.

On the web panel the panel's own tab is in the list like any other, and its ×
closes the page you are using. Left as it is; noted here.

**Verification:** new `browser-close-tab.test.js` (9): against a scripted CDP
session that records calls in order — one of several closes and opens
nothing; the last one opens `chrome://newtab/` before closing; DevTools, the
side panel and a service worker do not count as tabs; an open new-tab page does
and keeps the browser open; DevTools, a gone id and an empty id are refused
with nothing closed; a refused close is an error. The route checks the id,
passes the port through, maps the codes, and needs the token. The × is lifted
and run: it prevents the label's tick, sends the id and the listed port,
removes the row, says when a new tab was opened and when the list is empty,
and on failure keeps the row. Seven mutations — never keeping one, opening
after closing, DevTools counted as a tab, the new-tab page not counted, any
target closable, the click ticking the row, the port dropped — each fail.
Checked against a real headless Chrome through the served panel: two tabs
closed from their × disappear from the browser with no other row's tick
changed, and closing the very last tab through the route opens a new tab first
and leaves the browser running. Full suite 1,438 total, 1,423 passing, 1
failing (the pre-existing macOS `coveredByCapture` assertion), 14 skipped.

## D262
### Every tab in the picker shows its URL, with a Copy beside it

Requested: show the full URL on each row of the Tabs picker — up to 250
characters, and past that a tooltip — with a copy button beside every URL.

A title is what a page calls itself, and two tabs of one site often call
themselves the same thing; the URL is what tells them apart. Each row is now
title, URL, then where it is and its id. The row is built by `tabPickRow`,
split out of the picker's click handler so it can be run on its own, and the
URL line by `tabUrlLine`:

- Up to `TAB_URL_SHOWN` (250) characters, the URL is shown whole and
  **wrapped**, never clipped to one line.
- Longer, it is cut at 250 with an ellipsis and the whole of it is the
  element's tooltip. A URL that long is a query string or a `data:` address,
  and printed whole it would push every other tab off the list.
- **Copy** copies the whole URL, never the part on screen, through the same
  `copyText` and `flash` as a message's Copy — "Copied", or "Blocked" when the
  clipboard refuses. The row is a `<label>`, so the click prevents its default
  or it would tick the row on its way.

**A rule that outranked it.** `.popover-item span` clips every span in a
popover row to one ellipsised line, and at `0,1,1` it beat the URL's own
`0,1,0` — the first screenshot showed even a 43-character URL cut short. The
URL overrides it at the same weight (`.popover-item .tab-pick-url-text`).

**Verification:** new `tab-url.test.js` (5), lifted and run against a stand-in
DOM: 250 characters exactly are shown whole with no tooltip; longer is cut at
250 with an ellipsis and the full URL as the tooltip; Copy copies the full URL,
prevents the row's tick, and says Copied or Blocked; the row carries the URL
between the title and the state line. Six mutations — the cut at 120, no
tooltip, copying what is shown, an off-by-one at 250, the click ticking the
row, the URL left off the row — each fail. Checked in the real panel in
headless Chrome: a short URL wraps whole, a 550-character one shows 250 and an
ellipsis with all 550 in its tooltip, nothing scrolls sideways, and a real
mouse click on Copy puts the exact full URL on the clipboard. (A click
dispatched from script is refused the clipboard — no user activation — which
is why the first try said Blocked.) Full suite 1,443 total, 1,428 passing, 1
failing (the pre-existing macOS `coveredByCapture` assertion), 14 skipped.


## D263

### API and local models get tools and skills by default, and the only gate left is tools

API endpoints already offered tools by default ([D253](#d253)). What still kept
skills and tool calls away from most of the models AIDA can run was three gates,
each defensible on its own and together amounting to "a local model, or an
endpoint you added yourself, gets nothing":

1. **Local tools were off unless measured.** LFM2.5 and Qwen3.5 were on;
   MiniCPM5 was off on a measurement; anything the catalog had never seen was
   off by default.
2. **`browser-control` and `traffic-capture` required a 200,000-token window.**
   Every local model opens 16k–32k, so none qualified — and an added endpoint
   that states no window is *unknown*, which fails a floor ([D73](#d73)). The
   skill itself is ~3.9k tokens: 12% of a 32k window. The floor was measuring
   something other than fit.
3. **`machine-facts` was pinned to `lfm2.5-230m` by provider name**, with no
   `auto`, so no other model ever got it and nothing but a tick switched it on.

**All three are gone, by decision, and on the terms the person chose:**

- **Local tools default on**, the rule API models have had since D253, and
  `tools: false` on the provider's config or a catalog entry is the way off.
  A model never offered tools can only describe a command in prose; one handed
  tools it uses badly at least does so where the transcript shows it.
- **MiniCPM5 included**, which was the recommended exception and was declined.
  The measurement still stands and is still recorded against the entry: its
  calls arrive as text and do not run. The catalog `note` says so where the
  model is picked, so the choice is visible where it is made.
- **No window floor at all** on either skill — not a smaller one. A model with a
  4k or 8k window will spend much of it on `browser-control` if it has tools.
- **`machine-facts` for any model that can call tools**, auto-enabled; the
  shell still decides which of the Windows and Unix variants.

**What is left is `requiresTools`, and it is the one that matters.** A skill
whose every instruction is "run this command" sent to a model that cannot run
one is the failure [D162](#d162) found when `auto` was OR'd: a large window and
no tools reached `browser-control` and could only recite it. That shape is still
refused, and still refused rather than trimmed. `browser-control` keeps an
explicit `"match": "all"` although it has one clause left, because one clause is
exactly when a second, added later, would silently inherit the wrong reading.

`traffic-capture` loses its floor but not its opt-in: it trusts a new
certificate authority for the length of a run, so it stays off until ticked.

Tests: four rewritten or added — `browser-control` reaching a 32k window and an
unknown one but not a model without tools; `machine-facts` reaching an API model
and a local one, per shell, and nothing without tools; the "refused, not
trimmed" test re-pointed at the tool-less model; and local tools defaulting on
for MiniCPM5 and for a file the catalog has never seen, with `tools: false` in
config still winning over the catalog. All four fail with the manifests and
providers stashed. Root `npm test`: 1,445 total, 1,428 passing, 6 failing,
7 cancelled — the failing set identical by name to the run taken before the
change.

## D264

### machine-facts is off until ticked, for every model

Reverses one of [D263](#d263)'s three changes, by decision: `machine-facts` and
`machine-facts-unix` no longer turn themselves on. The other two stand — local
models are still offered tools by default, and neither `browser-control` nor
`traffic-capture` has a window floor.

**Two things were switching it on, not one.** D263 gave both manifests
`auto: { requiresTools: true }`, but the shipped `config.json` had also named
both variants under `skills.chat` since [D160](#d160). A config-named skill
never consults `auto` — `candidates` is seeded from config and `auto` only adds
to it — so taking the `auto` block out alone would have changed nothing: every
model with tools would still have had it. Both go:

- the `auto` block is removed from both `skill.json` files;
- `config.json` ships `"skills": { "chat": [] }`.

**What still binds when it is ticked.** `requires.requiresTools` stays, so a
model that cannot call a tool is refused it even with the box ticked, and
`shells` still decides which of the two variants loads. No provider is named: a
tick reaches any model with tools, API or local.

**What turns it on now:** a tick in a conversation, or a user naming it in their
own `config.json`. A conversation that already ticked it keeps it; one with no
opinion (`skills: null`) loses it. The running agent reads config and skills at
start, so it takes a restart.

**Checked while deciding this — every provider type can take tools and skills.**
Tools and the system prompt reach the wire in all six adapters: `anthropic`,
`claude`, `codex` and `antigravity` report `supportsTools: true`
unconditionally; `openai-compat` endpoints and `local` models default to true,
with `tools: false` on the entry or the provider's config as the way off. Skills
travel in the system prompt, and every shipped skill `requires` tools, so a
model with tools off gets no skills at all. The shell tool itself additionally
needs `shellMode` not `off` and an installed shell. *Offered* is not *works*:
MiniCPM5's calls still arrive as text and do not run, and Flow and Relay take a
skill as instructions only.

Tests: `machine-facts is off until ticked, for every model` replaces D263's
"reaches any model" test — nothing chosen with no tick however capable the model,
the shipped `config.json` naming neither variant, a tick reaching an API model
and a local one with the right shell's variant, and a tick with no tools still
yielding neither. It fails with the `auto` block put back and, separately, with
the config entry put back. Root `npm test`: 1,444 total, 1,429 passing, 1
failing (the macOS `coveredByCapture` assertion), 14 skipped.

## D265

### Any conversation can be attached to another as a subagent

**A conversation already is an agent**, so there is no second thing to define.
It has a model, an instruction, skills, tools, memory, a working directory and a
history. A conversation now lists others in `agents`, and its model is offered
one tool, `ask_agent`, to hand any of them a task. The call is an ordinary turn
*in* the other conversation, written and answered there, and only the final
reply comes back, as the tool result. What the child read and ran on the way
stays in the child: the parent's context pays for an answer, not for the work.

**Choosing them is the Agents tab, left of Overview, and it holds two things
per row:** which conversation, and which model it answers with here. The first
option is "Its own model"; the rest are the chat picker's own list, from the
same function. A chosen model applies to calls from this parent only: the
child's own binding is left alone, and its reply still says which model wrote
it ([D188](#d188)). Nothing else is stored. The name the model calls it by is a
slug of its title (`price-scout`, `-2` on a clash, `agent` for a title with no
Latin letters) and the hint about when to use it is its title plus the first
line of its instruction, so renaming the conversation renames the agent.

**Calls are automatic.** The parent's model decides when to call, from the
names and hints in the tool's description, as it decides to call `run_shell`.

**Four rules, each a thing that otherwise goes wrong quietly:**

- **Only a free conversation is asked.** One running a turn or compacting
  answers `busy` at once rather than queueing: a queue would hold the parent's
  turn open on someone else's work with nothing saying why.
- **Depth one.** A turn running as a child is never offered `ask_agent`, even
  when its conversation has agents of its own.
- **Never more than the parent.** The child's tools are cut to the ones the
  parent's turn was offered, so attaching a conversation is not a way to a shell
  the parent was not given.
- **A failure is an answer.** `busy`, `missing`, `no_model`, `limit` (three
  children at once, `agents.maxRunning`), `stopped` and `failed` all come back
  as a result the parent's model can read; nothing throws into its turn.

**What comes back** is JSON: the status, the conversation, the model, the reply
(cut at `agents.replyChars`, 8,000, with where the rest is), the child's working
directory, and rounds and seconds.

**The child has no reader of its own, so it borrows the parent's.** An approval
the child asks for is forwarded to the parent's turn as `agent_progress` and
drawn there as "price-scout wants to run (in “Price Scout”)"; it is answered by
job id through the existing `/exec/:id/decision`. The parent's reader count is
mirrored onto the child, so the child parks exactly when nobody reads the parent
and resumes when someone comes back. Stop in the parent stops the child; Stop in
the child hands the parent `stopped` with what was written so far.

**The agent now builds a turn's messages itself, for the first time.** A child
turn has no panel, so `chat/wire.js` ports the panel's
`forWire(liveView().tail)` and `withEvidence`, and `chat/default-instruction.js`
holds the default instruction. `wire-parity.test.js` runs the port and the
lifted panel functions on the same conversations, so the two cannot drift.

**Two panel lists dropped the new fields, found live.**
- `condenseRun`, which shapes every run the panel saves, dropped `agent`. The
  panel's save overwrote the agent's correct record, and a reread drew the call
  as "Ran command".
- `openSession`'s loader, which names every message field it keeps, dropped
  `from`, so "Asked by" never showed.

Both are the trap recorded for `rounds`: a field the store keeps and a
field-by-field list forgets.

**Also:**
- One `dispatchTool` replaces the two copies of the tool switch, the adapter's
  `executeTool` and the `tool_use` loop.
- `from` on a question is written only by the agent: a caller's own `from` is
  stripped, so a panel cannot label its question as someone else's.
- A tool box with agent calls says "1 agent call · all done", not "exit 0".

**Not in this round:** fork mode (run on a copy of the child), a queue for a
busy child, parallel calls within one round, "ask me first" or "only when
mentioned" modes, and `ask_agent` for an MCP peer.

Tests, all new ones mutation-checked (25 mutations, every one caught):
- `ask-agent.test.js` (12): the whole call through `/chat` on both dispatch
  roads, the chosen model, every status, depth, the tool clamp, both Stops, the
  cap, and the parked and resumed approval.
- `agents-attach.test.js` (6): the `PATCH` shape and each refusal, the meta
  broadcast, the derived names, a deleted child, and `from` stripped from a
  caller.
- `wire-parity.test.js` (6).
- `agents-ui.test.js` (15): the tab's two controls, its lists, Add at eight, the
  card, `condenseRun`, the loader, and Asked-by.

Four older tests that matched panel or route source were repointed. One of them
found a real gap: an agent reply now catches the transcript up, as a command's
output does.

Live, in headless Chrome on a separate agent: 22 checks, all passing.

Root `npm test`: 1,483 total, 1,468 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.


## D266

### A round's agent calls run together, and an agent with no instruction is flagged and can be given one

Two follow-ups to [D265](#d265), both about how a parent splits work.

**Agent calls in one round now run at the same time.** Every dispatch road
awaited each tool call before starting the next, so a model that asked three
subagents in one round waited for the sum of their times. Two subagents are
separate conversations that cannot see each other's work; nothing was bought by
the wait. `chat/tool-round.js` holds the rule once and every road uses it: the
route's `tool_use` loop, both Codex loops, and the OpenAI-compatible adapter.

- **Only `ask_agent` runs alongside.** Commands stay in turn, deliberately:
  they depend on each other more often than not, and an approval card is a
  question put to a person, not one to put three of at once.
- **Results keep the order the model asked**, whatever order they finished in,
  because every provider pairs a result with its call by position or by id.
- **Every call that started is waited for, even when one fails.** `Promise.all`
  rejects while the rest are still running, and a subagent still running after
  its round was given up is a turn nobody is waiting on. The round settles,
  then the first failure is thrown.

**The local runtime was the other way round, found while doing this.**
node-llama-cpp starts each function handler the moment its call is parsed and
waits on them together, so on a local model two `run_shell` calls in one reply
already ran at once, with their approval cards arriving together. It now gets
the same split from the other side: `queueInTurn` puts commands on one chain in
arrival order and lets agent calls skip it.

**Two rules in `delegate.js` broke under concurrency, and both were found by
tests rather than reasoned out:**

- **The same conversation named twice in one round.** Both calls passed the
  "is it free" check before either had started a turn, which would run two
  turns in one conversation. A per-agent `claimed` set is now checked and taken
  in the same synchronous step; the second call is answered `busy`, "already
  answering another request".
- **A round asking more than `maxRunning`.** The fourth call was refused as
  `limit` by its own siblings, which would be done a moment later. A call whose
  turn already holds a slot now waits for one of them; a cap held by *other*
  conversations is still `limit` at once, which keeps the queue D265 declined
  declined. The first version of this was itself a race — it checked for room
  and returned, and the slot was taken after the `await`, so three calls all
  saw nothing running and three ran under a cap of two. Checking and taking are
  now one step inside `takeSlot`, and every early return gives the slot back.

**An attached conversation with no instruction of its own is flagged.** The
parent's model chooses between agents from one line each, and that line is the
first line of the child's instruction (`hintOf`). Without one of its own it is
the default's first line — "You are AIDA, a concise assistant…" — the same for
every such agent, so they differ only by title and routing between them is a
guess. The row now says so, under the two selects.

**↻, beside ×, writes one.** `POST /chat/draft-instruction` reads the
conversation as its own model would (`wireMessages`, so the commands it ran are
in it), keeps its start and its end up to 12,000 characters, and asks for an
instruction whose first line says what the conversation is for and what it
gives back. It uses the model this agent answers with here, else the
conversation's own, else this conversation's; a provider never travels without
its own model.

- **Drafted by the agent, saved by the panel** through the ordinary session
  `PATCH`, which is what flushes it and tells the other devices (D216, D235). A
  second way to write a setting would be a second set of those to keep right.
- **Replacing one somebody wrote takes a second press** — "Replace?", the same
  press-again-to-confirm Remove uses on an endpoint. A missing instruction has
  nothing to lose, so there it goes at once.
- An empty, untitled conversation is refused by name (`nothing_to_describe`); a
  title alone is enough, because a person who named it "Price Scout" said what
  it is for.
- **The first line is asked for at the length it is read at.** The parent's
  model sees it cut at `HINT_CHARS` (160) with an ellipsis, so the writer is
  told "at most 160 characters" from that same exported constant, not a copy.
- **A long draft is cut at its last whole line**, at 2,000 characters. It was a
  plain `.slice()`, which saved a long one ending halfway through a sentence
  with nothing to say it had been cut. `cutAtLine` falls back to a word, and
  cuts hard only when there is neither.
- Held open in the worker by `whileWaiting`, for the reason `FILE_PICK` is: one
  model call can outlast the 30-second idle timer. `worker-handlers.test.js`
  pins the worker's own handlers, and this one was added to it on purpose.

**Measured by counting, not timing.** The overlap tests first asserted a
wall-clock bound and one failed under the full suite by a millisecond — a
statement about how busy the machine was. They count how many children were
running at once instead.

Tests: `agent-parallel.test.js` (10) — the helper's order, overlap, `ready`
calls, stop, and settle-before-throw; the local queue; two conversations at once
through `/chat`; the same one twice; a round over the cap; and the real
OpenAI-compatible adapter. `draft-instruction.test.js` (8), the whole-line cut
and the 160 in the request each failing against what they replaced. `agents-ui.test.js`
gains 6, and two of its row-shape tests changed on purpose for the ↻ cell.
Mutation-checked: removing the wiring, the atomic slot, the claim, the wait for
siblings, the parallel predicate, and `allSettled` → `all` each fail a test; the
last one needed a test of its own, because the first only threw from a command.
Rendered with the real stylesheets at panel and phone width. Root `npm test`:
1,508 total, 1,489 passing, 8 failing, 7 cancelled, 4 skipped — the failing set
identical by name to the run before the change but for one: `turn-written`'s
"the reply is on disk while it is still being written", a once-a-second timing
test that fails three runs in six on its own *before* this change as well, so
it is load, not this. The D265 stop test fails on both runs.

## D267
### Flow reads ChatGPT's current layout, and types into the composer on screen

Reported: Flow stopped working on ChatGPT — "check the message class is
changed?"

**It had changed, in three places**, measured on a live signed-in
conversation over the debug port, read-only:

- **Replies.** Neither `[data-message-author-role="assistant"]` nor
  `[data-message-role="assistant"]` matched anything. A reply is now a unit
  holding a screen-reader heading, `<h4 data-conversation-role="assistant">`
  ("ChatGPT said:"), beside the answer, whose body is
  `[data-markdown-text-style="assistant-message"]`. `message` gains
  `div:has(> [data-conversation-role="assistant"])` and `text` gains the
  body. The unit's `data-content-search-unit-key` was passed over: it reads
  `fallback-turn-1:1:assistant`, and a key ChatGPT calls a fallback is not
  one to build on. The user's own lines, which `pageSubmit` counts to spot a
  refusal, gain `[data-user-message-bubble]`.
- **Two composers.** Inside a conversation ChatGPT keeps the new-chat
  composer mounted under a `display: none` parent, **ahead** of the visible
  one. `querySelector(sel.composer)` took the hidden one, so Flow typed its
  opening prompt where nobody could see it — it was found sitting there — and
  no Send button rendered for the composer you can see. The parent has no
  attribute to exclude it by, so no selector can tell them apart. Every page
  function now takes the **first match with a layout box**
  (`getClientRects().length > 0`) for the composer, Send and Stop, and the
  stop-derived `generating` flag; a site's own `generating` selector is
  still read as it was. Each page function declares its own `shown`,
  because only a page function's source is injected.
- **The paste guard** (`content/chatgpt-paste.js`) matched none of the
  current composer; it now also matches `[contenteditable]` inside a
  `form[data-composer-placement]`.

**Send itself had not changed:** with a word typed (in a fresh tab, never
sent) the control is `button[type="submit"][aria-label="Send"]`, which the
existing `aria-label*="Send"` already matches. The new-chat page has only
the home composer, visible — so "first on screen" is right on both pages.
ChatGPT also carries the home composer's draft across tabs: the stuck Flow
prompt was in the fresh tab's composer too.

**Verification.** The shipped `pageProbe`, `pageSnapshot` and `pagePoll`,
injected as source against the live conversation: 2 replies where there
were 0, the last reply's text read without its "ChatGPT said:" heading, the
visible `thread` composer picked over the hidden `home` one, 2 user lines
counted. Three new tests: `pageSubmit` against a fake page with a hidden
composer first types into the visible one and sends (the fake page now has
layout boxes and types where focus is); the selectors; and no bare
`querySelector` for composer, Send or Stop left anywhere, with `shown`
declared in each of the five page functions. Mutation — the bare lookup put
back in `pageSubmit` — fails two of them. **Not yet verified: a full Flow run
to completion**, and Stop and the generating flag during a live reply —
handed to the user, who chose to run it. Root `npm test`: 1,510 total, 1,502 passing, 4 failing, 0 cancelled, 4 skipped (Windows). None of the four is in the site or page-submit files: two are Windows' `0o666 !== 0o600` (`endpoints.test.js`, `web-login-lock.test.js`, [D191](#d191)); the D265 stop test, failing on every run since [D266](#d266); and `extension-version.test.js:192`, expecting `claude-cli/2.1.288` where the configured fallback is `2.1.280` after the user-agent refresh in 8c1367c.

## D268

### A row in the Tabs picker is as tall as its content

`.popover-item` sets `min-height: 32px`, and every popover row inherits it. A
row in the Tabs picker carries a title, a URL line and where the tab is, so the
floor added nothing there except empty space under short rows.

It is lifted for that list alone, with `#tabList .popover-item { min-height: 0; }`.
`.popover-item` itself is unchanged, because the models panel and the other
popovers share it and their one-line rows still want the height.

CSS only; no test pins a row's height.

## D269

### The transcript zooms and pans, a switch leaves focus in the name box, and the machine name is not "model"

**The transcript can be magnified and panned.** The controls are − / 100% / +,
pinned to the transcript's top right. The steps are 50, 75, 100, 125, 150, 200
and 300%, and clicking the percentage goes back to 100%. Ctrl/⌘ with the
wheel zooms as well, which is also what a trackpad pinch sends; it is summed to
a threshold, or one pinch would race through every step.

- **`zoom`, not `transform`.** Each line of `#log` is zoomed, so the scroll
  height, the follow-to-bottom arithmetic and the rails all stay true; a
  transform would have left them measuring the unscaled transcript.
- **Each line is held at its 100% width** (`--log-width`, measured from the
  transcript and re-measured when the panel resizes). Magnifying therefore makes
  the transcript wider than the panel rather than wrapping it again, and that
  is what there is to pan across.
- **Zooming keeps the middle of the view where it was.**
- **Panning:**
  - With a mouse, by dragging, once the pointer has moved 4px, and never
    starting on a control, so a click is still a click.
  - Touch and a trackpad pan natively, because the transcript scrolls both ways
    while zoomed.
  - While zoomed, a drag pans instead of selecting; a double-click still selects
    a word, and 100% gives selection back.
- **Every scroll the zoom makes goes through `panLogTo`, and only on the
  reader's input.** The flow-ui rule that no render path may scroll the
  transcript unguarded exempts it by name, as it exempts `readerSent`, and
  checks it has exactly two callers.
- **The buttons sit in a new `.log-frame` around `#log`, not in `.log-wrap`.**
  Positioning `.log-wrap` made it the containing block for the rail dots'
  balloons, which brings back the clipping the rail was rebuilt to remove; the
  test that guards that caught it.

**Choosing a conversation leaves focus in its name box.** [D255](#d255) let go
of the dropdown and focused nothing; now `#sessionName` takes focus once the
conversation has loaded.

That needed a second change. The sync and the settings refresh waited
**whenever the name box had focus**, to keep a poll from moving the caret
through a rename. With focus landing there after every switch, the open
conversation would have stopped updating until you clicked somewhere else.
They now wait only while a rename is being **typed**: `renamingSession` is set
by a keystroke in the box and cleared when it loses focus. The name box itself
is likewise refreshed from another device unless you are typing in it.

**The machine name is `#agentHost`, class `agent-host`.** It was
`class="model" id="model"` and shows the machine the agent runs on, not a
model.

Tests:
- `log-zoom.test.js`, 8 tests: the steps and their ends; the 100% width held;
  wider than the panel; the middle kept; the rails redrawn; `zoom` not
  `transform`; where the buttons sit; the typing guard; the host label.
- Three older tests that match source were repointed: the D255 focus test, the
  live-wake sync guard, and the flow-ui scroll rule.
- Mutation check: 7 mutations, 6 caught. The seventh was equivalent code (at
  an end it returns the same step either way).
- Live, in headless Chrome on a separate agent, 9 checks: the buttons at the
  top right; 150% wider than the panel; a real mouse drag panning 120px with
  nothing selected; 100% back to no horizontal overflow; `.log-wrap` still
  static; focus in the name box after a switch; a change from elsewhere arriving
  with it focused; a rename being typed protected.

Root `npm test`: 1,518 total, 1,502 passing, 2 failing, 14 skipped. Both
failures are present without this change: the macOS `coveredByCapture`
assertion, and "Claude without an extension uses full configured fallbacks" in
`extension-version.test.js`.

## D270

### Overview reports the request a turn sends: Codex and Claude build it from `describe()`, and the subs store invents no rung

**The problem.** Overview's parameters were compared with bodies captured from
the adapters themselves (model call stubbed). On a conversation set to
`codex · gpt-6-luna · max`, Overview read `gpt-6-astra · medium · 128,000 max
output · temperature 0.7`, while the body carried `gpt-6-luna`,
`reasoning.effort: max`, and no cap or temperature. Claude was wrong on effort
and thinking; at `none` it showed "adaptive · summarized" while the body sent
`{adaptive}` with `output_config.effort: low`. Antigravity matched, because its
`stream()` already builds the body from the `describe()` Overview reads
([D76](#d76)).

**The rule now: `stream()` builds its body from `describe()`** for Codex and
Claude too, so there is one resolution and Overview is a view of it.

- **The preview carries the conversation's rung (O1).** The panel sends
  `appliedEffort`, the value a turn sends, and the worker and `previewChat` pass
  it on; both had allowlists that would have dropped it. `/chat/preview`
  accepts `effort` (a string, else 400), falls back to the session's own when
  it is on this provider, and hands it to `describe`. Unset stays unset, which
  is the fallback the turn takes. This also fixes OpenRouter, which showed
  none.
- **Codex describes the model it is asked about (O2)**, under its wire name,
  including the `gpt-5.6-turbo` stand-in that `stream` used to swap on its own
  (O4).
- **Codex reports no output cap and no temperature (O3).** Neither path sends a
  cap: the subscription backend refuses `max_output_tokens`, and Chat
  Completions never set one. A temperature is reported only when a caller
  names one and the Responses path forwards it. `thinking` reads `summary auto`,
  which is what the body asks for. The ceiling moved to the `models` entries,
  where `outputCeilingFor` reads it first.
- **Claude's body takes its cap from the named model (O5)**, not the current
  one. Its temperature is reported only when passed and nothing thinks; the
  claimed `0.7` was never sent.
- **The budget lift is in `describe()` (O6).** A cap at or below the thinking
  budget becomes budget + 2,048 in both places, and the line reads
  `budget N · summarized`. `describe` returns `thinkingFields`, the exact
  `thinking`/`output_config` pair, which `stream` spreads into the body.
  `effort` is what is on the wire: `low` for `none` on an adaptive model, and
  nothing on a budget model, whose rung is `budget_tokens` instead.
- **The billing line is in Overview's system text (O7).** `withBillingHeader`
  is shared by `stream` and a new `wireSystem`, and `/chat/preview` returns the
  system text as it goes out. Overview, its character count and
  `countOutgoing` are now exact. The API-key path is told apart by the stored
  token's shape, the same test `stream` applies to the live one.
- **The subs store invents no rung (O8).** `saveSub` wrote `medium` when a
  record had none, and that stored `medium` outranked each descriptor's default
  (Codex `max`, Claude `high`). `subEffort` and `setSubEffort` default their
  fallback to `null` too. By decision, the stored `effort` was removed from the
  three existing records, so each falls back to its default.

Display only for O1–O3 and O7: no body changed. O4–O6 move where the body's
fields are decided, and the captured bodies are unchanged for every ticked
model.

**Found and not fixed**, listed for a later decision: `billingHeader`'s
`cc_version=2.1.280` against the 2.1.288 user agent; and the prompt-cache
findings. Claude bodies carry no `cache_control`, so nothing is ever cached.
In-turn compaction re-halves older results every round past half the window.
The OpenAI-dialect loops condense one aged result per round. Codex sends no
`prompt_cache_key` and hardcodes a 1,050,000 window. Memory sits ahead of the
static skill text. A turn's tool rounds are re-sent flattened. Local models
share one sequence across conversations.

Tests:
- `overview-wire.test.js`, 9 tests. Each records the body a turn sends and
  holds `describe()` to it: Codex at `max` and `none`, with no cap or
  temperature, the turbo stand-in, and the API-key branch; Claude rung by rung,
  including the budget lift, the named model's ceiling and temperature; the
  billing line on a subscription token and its absence on an API key; and the
  route's effort, the session fallback, the 400 and the wire system text.
- Changed on purpose: the budget line now names the budget
  (`thinking-dialects.test.js`); `subEffort` with no fallback is `null`, and a
  save without a rung writes none (`subs-codex-claude.test.js`); the preview
  hop forwards `effort` (`chat.test.js`).
- Mutation check: 12 mutations, 11 caught. The twelfth was equivalent code:
  computing the rung in `stream` gives the same value.
- Live, on the restarted agent: the default rungs are `max`, `high` and `none`;
  previews for Codex (named and from the session), Claude at `none` and `max`,
  and Antigravity read as their bodies do; and a stubbed capture of five real
  cases matched `describe()` field for field.

Root `npm test`: 1,528 total, 1,513 passing, 4 failing, 7 cancelled, 4
skipped. The failing set is the baseline's minus `turn-written`'s timing test,
which is flaky.

## D271

### Claude asks for prompt caching, and its system prompt reaches the model

**From the branch `claude/gallant-fermat-9h7x4c`** (one commit, built on
`6ea02a4`). The Claude subscription sent no `cache_control`, so nothing was
cached ([D270](#d270)'s first prompt-cache finding), and every turn and every
tool round paid full price for the whole prefix again.

- **A top-level `cache_control: { type: 'ephemeral' }`** puts the breakpoint on
  the last cacheable block. Each request writes the prefix and the next one
  reads it back.
- **The wire allows four breakpoints, and this one takes a slot.**
  `countCacheBreakpoints` counts those already on tools, system blocks and
  message blocks, and the top-level marker is skipped when a caller has used
  all four. Claude Code through the gateway places its own.
- **A caller's `cache_control` on a text block survives** the content rebuild,
  which used to drop it.
- **Cache read and write counts are also taken from `message_delta`**, not only
  from `message_start`.

**Found while checking it, and fixed in the same commit.**

1. **The system prompt never reached the model (pre-existing).** The billing
   line was put in front of the system *string*, and the backend discards a
   system block that carries the billing line, so it discarded the whole
   prompt with it: the instruction, memory, skills and working directory.
   Measured live on the subscription, with a 33,600-character system prompt
   asked about its own contents:

   | How the text was sent | Input counted | Answer | Cache, 2nd request |
   |---|---|---|---|
   | System string with the billing line in front (as sent until now) | 16–22 tokens | "I don't see any text" | nothing |
   | As a user message, with the top-level marker | 14,422 | correct | read 14,420 |
   | System as blocks, billing line on its own | 14,422 | correct | read 14,420 |

   `withBillingHeader` now returns two blocks, the billing line and then the
   text, which is the shape Claude Code sends. After the change the same
   system string was answered from, and read from the cache. `wireSystem`
   joins the blocks one per line, so Overview shows the same text as before.
   Unchanged when there is no system text, where the line goes alone, and on
   an API key, which carries no line.
2. **`prompt_tokens` is the whole prompt.** It was Anthropic's `input_tokens`,
   which counts only what was neither read from nor written to the cache. The
   panel's context meter and auto-compaction (at 70%) read `prompt_tokens` as
   the prompt's size, so once caching worked, a conversation 100,000 tokens
   deep would have read as a few hundred and never compacted. It is now
   `input + cache write + cache read`. `input_tokens` keeps Anthropic's
   meaning for the gateway's Claude Code clients.
3. The new `countCacheBreakpoints` comment block had landed between
   `toAnthropicToolChoice` and its own comment; each now sits above its own
   function.

**Not shown in Overview.** The marker is a request field that does not vary
between chat turns, so the parameters block has no line for it.

Tests:
- The branch's test: the top-level marker, a full set of four left alone, a
  caller's block marker kept, and the cache counts. It now also pins
  `prompt_tokens` as the sum and `input_tokens` as Anthropic's.
- `overview-wire.test.js`: the system goes as two blocks, and Overview's text is
  them joined.
- Mutation check: 2 mutations, both caught (the prompt count back to
  `input_tokens`, the billing line folded back into the text).
- Live, on the subscription with `claude-sonnet-5`, the three rows above, and
  the system-string case again after the fix.

Root `npm test`: 1,529 total, 1,514 passing, 4 failing, 7 cancelled, 4
skipped. The failing set is the baseline's minus `turn-written`'s timing test,
which is flaky.

## D272

### Loading covers for sign-in, the first view and a conversation switch; agents are `#aN`; the Chat tabs reordered

**Signing in to the web panel no longer looks like nothing happened.** The
button read "Sign in" again the moment the password was accepted: `finally`
re-enabled it while `location.reload()` was still fetching the panel. It now
says "Signing in…" during the request and "Opening AIDA…" after it, disabled
until the page goes. A wrong password hands it back as before.

**The panel opens behind a cover.** `#bootLoading` is the first thing in the
body, shown from the first paint, and comes off when the first `setView`
settles — drawn or failed, since a panel that cannot reach the agent has to
show the notice saying so — or after 20 s at the latest. Straight after a
sign-in this is the difference between an empty panel and one that says it is
arriving.

**Switching conversation covers the transcript until the new one is drawn.**
`openSession` is now a wrapper around the loader, renamed `openSessionNow`:

- Only for a switch. A sync (`inPlace`) re-reads the conversation on screen,
  and covering it would blink the transcript whenever another device writes.
- Shown after 120 ms, so a conversation that arrives at once never flashes it.
- Owned by the latest open: an older one finishing first does not uncover a
  newer one still reading.

**An attached agent is `#a1`, `#a2`, `#a3` — by its row, everywhere.** The
handle was a slug of the title, which needed `-2` the moment two titles matched
and became `agent` for a title with nothing in `[a-z0-9]`. A row number is
unique by construction, and the Agents tab prints it beside the row, so a name
in the transcript (`Asked #a2`) can be matched to its row. It is numbered by
position in `session.agents`, not among the conversations still there, so a
deleted one leaves a gap instead of renaming the rest. Title and hint still
reach the model in `ask_agent`'s description, which is what it chooses by.
`slugOf` is gone.

**The Chat tabs run Conversation, Agents, Instruction, Tools, Skill, Memory,
Overview** — in the bar, in the DOM and in `CHAT_SECTIONS`, which a test now
holds to the same order.

Tests: `loading-ui.test.js` (new, 6) runs the login page's own script against a
stubbed form and fetch, and the panel's `endBoot` and `openSession` against
stubbed elements and a loader of chosen speed. The agent tests now call agents
`#aN`; the naming test checks clashing and non-Latin titles, a rename, and the
gap. Three mutations — the login flag, the latest-open guard, the numbering —
each caught.

Root `npm test`: 1,535 total, 1,503 passing, 7 failing. The failing set is a
clean `master` worktree's, by name, with no additions.

## D273

### Capabilities and skills on two shelves, and skills installed from GitHub, a folder or a zip

**Two shelves over one mechanism.** `browser-control` and `traffic-capture`
moved to `capabilities/` — AIDA's own. `skills/` keeps `machine-facts` and
`machine-facts-unix`, and is where installed skills land. `loadSkills()` reads
both, capabilities first, and tags each `kind`; a skill folder with a
capability's id is listed as broken rather than loaded, so nothing installed
can stand in for one of AIDA's own. Ids did not change, so config names and
saved ticks still match. Gating and composition are untouched: a capability is
a skill on another shelf.

The panel's tab is **Capabilities/Skills**, with two inner tabs over the same
tick logic. A selection is still one list on the session — ticking on one tab
reads both, or it would forget what the other had.

**A bare `SKILL.md` loads.** Published skills carry `name` and `description` in
YAML frontmatter and no `skill.json`. `parseFrontmatter` reads `key: value`
lines one level deep, strips one pair of quotes and folds indented
continuations (`description: >`) — not a YAML parser, which the repository
still does not have; anything richer belongs in `skill.json`. The frontmatter is
stripped from what the model gets. With no `skill.json` a skill is chat only, has
no `auto`, and asks for `run_shell` (with `requires.requiresTools`) only when
its folder carries files besides `SKILL.md`.

**A skill that carries files is told where they are.** Published skills name
their scripts by relative path, which is wrong relative to a conversation's
working directory. `{{SKILL_DIR}}` fills in the folder, and a bundled skill
whose text does not already name it gets one line above its text saying so.
The four shipped ones carry no files, so their composed text is unchanged.

**Installing is two steps, and the second installs exactly what the first
showed** (`skills/install.js`):

- `POST /skills/preview` takes `{ url }` (GitHub only: a repository, a `tree`
  folder or a `blob` file), `{ path }` (a folder or `.zip` on the agent's
  machine) or `{ zip, name }` (an upload, base64). It unpacks into a scratch
  folder, finds every folder holding a `SKILL.md`, reads each the way the
  loader will, and returns each one's whole text with a token.
- `POST /skills/install` copies the staged folders — it never fetches again, so
  a repository that moved on in between cannot put unread text on disk. The
  token is spent either way and expires after 15 minutes.
- Flat result: `skills/<id>/`, one per skill found, with `.aida-source.json`
  recording where from and when. No update: remove and install again.
- `DELETE /skills/:id` removes only a folder with that marker; a shipped skill
  is refused. `GET /skills/:id` returns the text, for the panel's **Read**.

GitHub is fetched as the API's tarball and read by a small `untar` (ustar, pax
`path`, GNU long names); zips by a small `unzip` over the central directory
(stored and deflated; Zip64 and encryption refused by name). No dependency was
added. Links are dropped, any path leaving the archive is refused, and the
limits are 25 MB per download, 5 MB and 500 files per skill, and the existing
64,000-character backstop on the text.

**Safety is the same as a shipped skill's, and one stricter thing.** An
installed skill's `auto` is ignored — it is off until ticked whatever its own
`skill.json` says, because `auto` is the one route to a model nobody asked for.
Its scripts are only ever run by the model through `run_shell`, under the same
approval policy; the loader's "a skill never defines a handler" still holds,
reworded from "never ships executable code", which an installed skill may now
carry. Installed folders are git-ignored (`/skills/*` except the two shipped).

Checked against the real `anthropics/skills` repository (staged, not
installed): 19 skills found from its `skills/` folder, two refused by name for
size — one at 5.3 MB, one at 102,274 characters.

Tests: `skills-install.test.js` (new, 13) — frontmatter; both shelves and the
clash; bundled files and `{{SKILL_DIR}}`; `auto` ignored when installed;
tar (with a pax path) and zip (deflated and stored) built in the test and read
back; GitHub URL shapes; a multi-skill repository through a stubbed fetch,
previewed then installed, token spent, reinstall refused; folder, zip path and
upload; traversal and empty archives refused; the routes end to end against a
scratch `AIDA_SKILLS_DIR`; and the panel's own `renderSkills` against a stub
DOM. Four mutations — `auto` honoured when installed, the clash check, the
traversal check, the token kept — each caught.

Root `npm test`: 1,548 total, 1,516 passing, 7 failing. The failing set is a
clean `master` worktree's, by name, with no additions.

## D274

### OpenRouter caches the prefix, keyed by the conversation, and the gateway counts the cache once

**From the branch `feat/openrouter-prompt-caching`.** OpenRouter requests
carried no session binding and no cache directive, so a multi-turn
conversation could land on a different upstream each turn and miss whatever
the last one had cached.

- **`session_id` in the body, and nothing else.** An OpenRouter turn in a
  conversation sends the conversation's id (`c-…`) as `session_id`, so its
  rounds and turns stay on one upstream. No header carries it as well, and the
  gateway does not forward a caller's own `session_id`: the key is always an
  AIDA conversation.
- **Top-level `cache_control: { type: 'ephemeral' }`** on the same requests,
  for OpenRouter to place the breakpoint on the last cacheable block. A
  caller's own `cache_control` on a text part survives `asContent`.
- **Only where it pays.** A request with no conversation — a summary, a run
  description, `test()` — sends neither field, and no other OpenAI-compatible
  endpoint ever does.
- **Cache telemetry.** `prompt_tokens_details.cached_tokens` and
  `cache_write_tokens` are also reported as `cache_read_input_tokens` and
  `cache_creation_input_tokens` (one helper, `withCacheCounts`), and
  `turnCached` / `turnCacheWrite` sum them across a turn's rounds.

**The gateway counted a cached turn twice, and now does not.** The two
dialects disagree about the input count: OpenAI's `prompt_tokens` is the whole
prompt with the cache a breakdown inside it, and Anthropic's `input_tokens` is
the uncached part, to which a client adds the cache. `anthropicUsage` copied
`prompt_tokens` into `input_tokens` beside the new cache fields, so 800 cached
tokens of a 1,000-token prompt reached Claude Code as 1,950. It now subtracts
the cache when it falls back to `prompt_tokens`; and `responsesUsage`, which
builds on it, adds the cache back, because the Responses wire counts like
OpenAI and reports the cached part as `input_tokens_details.cached_tokens`.

Not verified against OpenRouter itself from here (openrouter.ai is outside this
environment's network): the tests pin what is sent and how usage is read. A
cached second turn — `prompt_tokens_details.cached_tokens` above zero — is the
live check.

Tests: `openai-tools.test.js` — `session_id` and `cache_control` in the body and
no header; neither without a conversation, nor on another endpoint; usage
normalized and banked across rounds; a text part's `cache_control` kept.
`subs-codex-claude.test.js` — a cached OpenAI-dialect turn adds up to the
prompt sent on `/v1/messages`, and is the whole prompt with its cached part on
`/v1/responses`; restoring the old copy fails it.

## D275

### The official clients' request fields: user agents, the billing line, and Antigravity's envelope, session and level

From the 2026-10-06 captures of Claude Code 2.1.289, the Codex extension
26.930.51102 (CLI 0.160.0) and Antigravity 2.5.5, recorded in
`docs/user-agent-findings.md`. Identity only: nothing here touches caching,
which is [D276](#d276).

**Detection is what was wrong, not `config.json`.** The pinned headers in
`config.json` matched the captures; what detection wrote into the stored
records, which win over config, did not:

| Header | Detected before | Captured, and detected now |
|---|---|---|
| Codex | `… x86_64) vscode/1.140.0 (VS Code; 26.930.51102)` | `… x86_64) unknown (VS Code; 26.930.51102)` |
| Claude, profile call | `claude-code/2.1.289` | `axios/1.15.2` |

- **Codex says `unknown`** where 0.153 named the editor: both captures since
  0.155 have it. `codexUserAgent` writes `unknown` unless an editor version is
  passed, which only the old shape's test does.
- **Claude's profile call is made by the bundle's axios**, whose default header
  names axios. Its version is read from `extension.js` by following the
  `"axios/"+<name>` the bundle sets the header with, because the minified name
  changes per build; `axios/1.15.2`, as captured, when the bundle does not say.
- **Codex's models request keeps the `(VS Code; …)` suffix.** 0.153 left it
  off and `fetchModels` stripped it; 0.155 and 0.160 send it.
- The stored records were re-recorded with `recordSubUserAgents` (what Refresh
  does), so all four headers sent now equal the captured ones.
- The `config.json` pins stay. They are the capture record the tests read
  (`config-user-agents.js`), and the compiled fallbacks now agree with them —
  which is also why "Claude without an extension uses full configured
  fallbacks", failing before, passes.

**The billing line** is `cc_version=2.1.289.81d; cc_entrypoint=claude-vscode;`.
The three characters after the version are not part of it: one capture of
2.1.289 sent `81d`, `f4d` and `69e`, the same one for the same first user
message whatever the model. It is derived from that message by a formula not
yet known; AIDA sends a fixed one, which the backend has accepted.

**Antigravity, as the IDE sends it:**

- `userAgent: "antigravity"` and `requestType: "agent"` at the top of the body.
- `request.sessionId`: the conversation's id as a signed 64-bit integer in a
  decimal string (FNV-1a, `sessionIdFor`), the same on every turn. Sent to
  match the IDE, not for caching: requests without it still read the cached
  prefix.
- `thinkingLevel` for a Claude model, from its name: `-low`, `-medium`, `-high`
  → `LOW`, `MEDIUM`, `HIGH`, with `thinkingBudget: 0` — what the IDE sent for
  `claude-sonnet-5-5-low` and `-high`. The backend turns it into Anthropic's
  effort. Gemini and GPT-OSS models with the same suffixes send their budget
  and no level, as captured for `gemini-3.8-flash-low`. Through `describe()`,
  so Overview reads `level LOW · budget 0 · signed`.

Live, one turn each through AIDA's providers: Claude, Codex (`gpt-6-astra`),
Antigravity `claude-sonnet-5-5-low` and `gemini-3.8-flash-low` — all 200 and
"OK", each with the captured user agent; Antigravity's body carried the
envelope, the session, and `{ includeThoughts, thinkingBudget: 0,
thinkingLevel: "LOW" }` for Claude and `{ includeThoughts, thinkingBudget: 1000 }`
for Gemini.

Tests: `captured-user-agents.test.js` — Codex's `unknown`, the axios version
followed through a renamed variable and its fallback, the models request's
whole header; `subs.test.js` — the level table, the session id (pinned for one
whose hash is negative, where signed and unsigned differ), the body to the
field for both families, and `describe()` agreeing. Mutation check: 10
mutations, all caught.

Root `npm test`: 1,559 total, 1,544 passing, 4 failing, 7 cancelled, 4
skipped. Against the baseline, "Claude without an extension uses full
configured fallbacks" now passes, and `turn-written.test.js`'s "a question and
its reply are written by the agent" fails — it fails on an unchanged HEAD
worktree too, run three times.

## D276

### Prompt caching: the system prompt from stable to changing, Claude's second breakpoint, every adapter's cache counts, and Overview's order

The cache work deferred from [D270](#d270) (K5, K6) and [D275](#d275), with the
decisions taken on 2026-10-06: Claude stays on five-minute breakpoints with no
`ttl` and no `scope`; Antigravity's caching is Google's own prefix match;
Codex sends `prompt_cache_key`.

**The system prompt goes from what changes least to what changes most.** It was
instruction → memory → conversation summary → skills → working directory.
Every vendor caches by prefix and misses from the first change, and memory
changes on every compaction and every long-memory edit — long memory is shared,
so an edit anywhere is a change in every conversation. Each of those re-read the
skills and the working directory at full price. Now: instruction → skills →
working directory, the stable part, then memory → conversation summary.
`composeTurn` returns the same text as labelled parts (`systemParts`), each
marked stable or not, and the turn hands both to the provider.

**Claude marks the end of the stable part.** A breakpoint is only written where
a marker is, so with D271's one at the end of the request a memory change
missed everything after the tools. `systemBlocks` sends the stable part as one
block with `cache_control: { type: 'ephemeral' }` and memory as the next; the
top-level marker stays. Two breakpoints of four, both five-minute. A gateway
caller's plain `system` goes as it came.

**Codex:**

- **Its cache count was never read.** The usage block says
  `input_tokens_details` (plural) — codex.exe's own `ResponseCompletedUsage`,
  and confirmed live — and the parser read `input_token_details`. It now reads
  both `cached_tokens` and `cache_write_tokens` into the Anthropic names the
  gateway reads, and the API-key path reads `prompt_tokens_details.cached_tokens`.
- **Banked across a turn's rounds** into `turnCached` / `turnCacheWrite`, as D274
  does for OpenRouter.
- **`prompt_cache_key`** is the conversation id, on both paths.
- **The API-key path threw on every turn.** `spent` and `bank` were declared
  inside the subscription branch, and the API-key branch called them: a
  `ReferenceError` as its first round finished. Both now sit above the branch.

**Antigravity** reports `cachedContentTokenCount` as `cache_read_input_tokens`.
`promptTokenCount` already includes it, so the prompt's size is unchanged.

**Overview** draws the system prompt as its parts, in the order they are sent —
`system · billing line`, `· instruction`, `· skills`, `· working directory`,
then `◆ cache breakpoint · end of stable system`, then `· memory` and
`· conversation so far` — and `◆ cache breakpoint · end of request` after the
messages, where the adapter places one. A **cache** line under parameters says
how each request is cached, and `none sent` when nothing asks: Claude
`ephemeral 5m · end of stable system, end of request`; Codex
`prompt_cache_key = conversation id`; Antigravity `implicit prefix match`;
OpenRouter `ephemeral · end of request · session_id = conversation id`.

**Measured live, and what is not AIDA's to fix:**

| Subscription | Identical second request |
|---|---|
| Claude, `claude-sonnet-5` and `-5-5`, `claude-haiku-4-5` | read the whole prefix, every time (9 of 9 on Sonnet) |
| Claude, `claude-opus-5` | read it about one time in four (12 of 49), whatever was sent |
| Codex, `gpt-6-astra` | read 6,272 of 6,424 once, then 0 on the next — best-effort |
| Antigravity, `gemini-3.8-flash-low` | read 3,973 of 8,210 |
| Antigravity, `claude-sonnet-5-5-low` | read 10,435 of 10,451 |

**What the second breakpoint buys**, on Sonnet, with memory changed between two
requests that are otherwise the same:

| Layout | After the memory change |
|---|---|
| D276: breakpoint at the end of the stable part | read 7,624, wrote 35 |
| D271: breakpoint at the end of the request only | read 0, wrote 7,660 |

Opus was checked against the request, not assumed: the bodies of two missing
requests are byte-identical; D271's single marker, the old billing line,
`X-Claude-Code-Session-Id` held fixed (1 of 6 against 3 of 6 without, run
interleaved) and one-hour markers (0 of 6 against 0 of 6) make no difference.
The same requests read every time on Sonnet. So it is the backend's, and the
five-minute decision stands.

Tests: `cache-order.test.js` (10) — the order through the preview and through a
real turn; Claude's blocks and markers, no `ttl` or `scope` anywhere, a gateway
string left alone; Codex reading the plural, banking across a tool round, the
key on every round and none without a conversation, and the API-key path
finishing; Antigravity's count; Overview's cache line and breakpoints. Mutation
check: 14 mutations, all caught.

Root `npm test`: 1,569 total, 1,554 passing, 4 failing, 7 cancelled, 4 skipped.
Against the baseline: the two `turn-written.test.js` timing tests fail (both
fail on an unchanged HEAD), the D275-fixed Claude fallback test and the D265
stop test pass.

## D277

### Codex Fast mode is `service_tier: "priority"`, switched per conversation

The extension's "Fast" (1.5–2× speed, more of the plan) is a request field
whose value the captures did not show: telemetry said `fast`, the models list
names the tier `priority`. Settled live before anything was built:

| `service_tier` sent | Answer |
|---|---|
| left out, or `"default"` | answered |
| `"fast"`, `"flex"` | HTTP 400 `Unsupported service_tier: fast` (and `flex`) |
| `"priority"` | answered — and faster in each of four interleaved pairs, 10.7 s against 14.4 s at the median for a 603-token reply |

So Fast is `"priority"`. The completion echoes `service_tier: "default"` either
way, so the echo cannot say which tier ran, and nothing reads it.

- **Which models have it**: the models list marks them with
  `additional_speed_tiers: ["fast"]`, now kept in the limits as `fast: true`
  (all ten listed today); `options.fastModels` is the ticked ones.
- **Per conversation**, beside the model and the rung: a `fast` flag on the
  record, written by Apply and checked as a boolean. The route reads it at the
  start of a turn — the way it reads memory and skills, so the chat relay's
  four field lists are untouched — and passes `serviceTier: 'priority'` when the
  conversation is on the provider being asked. Only Codex reads it, and only on
  the subscription backend; an API key is sent no tier.
- **The panel** shows a Fast switch in the model row only for a model that has
  the tier, checked when this conversation has it on for that model. A model
  picked but not applied is a new decision, as it is for the rung.
- **Overview** says `service tier: priority (Fast)` when it is on.
- **Other devices follow it**: the flag rides in the sync frame beside the model
  and the rung, and a panel on the poll redraws the switch when it moves.

Live through AIDA's own code, nothing injected: `service_tier: "priority"` in
the body, "OK" back, and `describe()` saying so; off, no field.

Not done: showing on a turn which tier ran — the echo does not know.

Tests: `fast-mode.test.js` (5) — the field on and off, none on an API key, the
models list read into limits and the switch's models, the record and the turn
and the preview through the agent, and the panel's switch and Overview line.
Mutation check: 12 mutations, all caught. `session-sync.test.js`'s field list
gains `fast`.

Root `npm test`: 1,574 total, 1,559 passing, 4 failing, 7 cancelled, 4 skipped,
before the sync list was updated; against the baseline the only other new
failure is `turn-written`'s timing test, which fails on an unchanged HEAD.

## D278

### In-turn compaction changes each result as few times as it can, so the cached prefix holds

Three of the KV findings listed with [D270](#d270), all in
`chat/compact-tools.js` and its callers. Every vendor caches by prefix and
misses from the first change, and compaction is a change.

- **K2 — past half the window, every older result was halved again on every
  round.** `condenseOlder` kept no memory of having done it, so each round
  rewrote the request from the turn's first result — a cache miss there every
  round — and old results wore down towards fifty tokens. Now a result that
  already carries `condense`'s note is not halved again. Only when the turn is
  still past half with every fresh result halved do the halved ones go, once,
  to the fixed 800 characters, which is a no-op the second time. A result
  changes at most twice.
- **K3 — by budget, the result that had just aged out was condensed every
  round** (the OpenAI-dialect loops and Codex's API key, which pass no window),
  moving the cache point every round and re-reading the five whole results
  after it. Now aged results are condensed in batches of three
  (`AGED_BATCH`): two rounds in three only append, and the third re-reads
  eight. At most two more results than the working set are whole.
- **K4 — Codex compacted against a flat 1,050,000 tokens**, so its half-window
  trigger sat at 525,000 whatever the model. It reads the model's own window
  from the stored limits (272,000 when none is stated, the models list's own
  default).

Tests: `tool-compaction.test.js` — the batch rule round by round, with the
first changed result on each (nothing earlier moves between batches), and a
result past half the window changing at most twice and settling at the floor;
the old "one per round" test is replaced by the first. `cache-order.test.js` —
Codex condensing against a 4,000-token model window. Mutation check: 5
mutations, all caught.

Root `npm test`: 1,576 total, 1,562 passing, 3 failing, 7 cancelled, 4 skipped;
no failure the baseline does not have.

## D279

### The Claude subscription and Antigravity retry on the shared rule; Claude's 401 refresh runs; a fallback to Haiku is said beside the reply

The rule in `rate-limit.js` is "retry every 4xx and 5xx, three attempts": a
429 or 529 waits what the server asks or 15 s then 30 s, anything else 0.4 s
then 2 s. The OpenAI-compatible adapter and Codex followed it. The other two did
not:

| | Before | Now |
|---|---|---|
| Claude subscription, 4xx other than 429 | failed at once | retried on the ladder |
| Claude subscription, dropped connection | failed at once | retried |
| Claude subscription, 401 | meant to refresh and resend — but tested the helper `isApiKey`, not its answer, so it never ran | refreshes once and resends at once |
| Antigravity, 5xx and other 4xx | failed at once, with an error saying "retryable" | retried on the ladder |
| Antigravity, dropped connection | failed at once | retried |
| Antigravity, 401 | no refresh | the cached token is dropped and a fresh one sent, once, at once |
| Antigravity, "quota exhausted" | not retried | still not: a daily quota is not a window a turn can wait through |

**Claude's fallback to Haiku** (still limited after the waits: once, three
attempts of its own) was announced by writing `*[Anthropic capacity limit on
claude-opus-5 - fell back to Claude Haiku 4.5]*` into the reply. That saved it
as something the model said, sent it back to the model on the next turn, and
left the reply under Opus's name. Now a `model_fallback` event says it: the
panel restamps the row with the model that answered — and saves the reply under
it — and adds a line beside the reply, "claude-opus-5 stayed rate limited —
answered by claude-haiku-4-5-20251001". The last error on a limit names the
model and the attempts, and no longer a plan ("your Claude Pro tier").

Left as it is, for a later decision: 400, 404 and 422 are retried like every
other 4xx, which is the rule's own choice and costs 2.4 s on a request that
cannot succeed.

Tests: `retry-rule.test.js` (9) — each row above, the bearer before and after
the refresh, the fallback's models and event, the last error's wording, and the
panel's handling. Mutation check: 9 mutations, all caught. Live: one turn each
on Claude, Codex and Antigravity (Claude and Gemini) after the change, all
answered.

Root `npm test`: 1,585 total, 1,571 passing, 3 failing, 7 cancelled, 4 skipped;
the only failure the baseline does not have is `turn-written`'s timing test,
which fails on an unchanged HEAD too.

## D280

### On a phone Enter adds a line, and no Enter that picks an input-method candidate sends

**A phone could not write a second line.** Enter sent, and the hint said
Shift+Enter adds a line, but a phone keyboard has no Shift+Enter. Every message
from a phone was one line.

**Now Enter adds a line wherever the only pointer is a finger, and Send sends.**
The test is `matchMedia('(pointer: coarse)')` without `(any-pointer: fine)`, in
`enterAddsLine()`. A tablet with a trackpad or a mouse has a fine pointer, and
most likely the keyboard that comes with it, so it keeps Enter to send. The
hint follows: "Send sends · Enter adds a line" on a phone. It is set at load,
because the page is written with the desktop line. The textarea carries
`enterkeyhint="enter"`, so the phone keyboard shows a return key rather than
"Go".

**Enter never sends while an input method is composing,** on any device. The
Enter that picks a Chinese or Japanese candidate arrived as an ordinary Enter
and sent a half-typed message. `enterSends()` now returns false for
`isComposing`, and for `keyCode` 229, which some browsers report instead.

Tests: `composer-enter.test.js` (5), lifted and run against a stand-in
`matchMedia`. It covers a desktop, a phone, a tablet with a trackpad, the
composing Enter, the hint, and the markup. Three mutations, all caught.

Live, in Chrome with touch emulation on a separate agent:
- the desktop hint, and Enter sending;
- the phone media query matching, and the phone hint;
- Enter giving `line one⏎line two` without sending, and Send sending both
  lines.

Root `npm test`: 1,589 total, 1,574 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D281

### The agent limit comes from config.json, a subagent's reply is kept whole, 400/404/422 retry once, and Codex's tier is a dropdown

Five of the checklist's easy items, each settled by a decision.

**The panel's agent limit is `agents.maxAttached` in config.json** (D265's
limit, `fix(subagents)`). The panel capped Add agent at a fixed 8, so raising
the setting changed nothing on screen. `/health` now reports
`agents: { maxAttached }`, the panel reads it on connect, and it redraws the
Agents tab if it is open. An agent too old to report it leaves the panel at 8.

**A subagent call still has no time limit, by decision.** It runs until Stop.
The checklist's `agents.maxSeconds` item is withdrawn, not done.

**A subagent's reply is kept whole, and the card opens at its end**
(`fix(subagents)`).
- **Kept whole.** The call's record cut the reply to 4,000 characters, a
  command's output budget, while the parent's model had been handed up to
  8,000 (`agents.replyChars`). An agent run now keeps up to
  `KEPT_AGENT_REPLY_CHARS`, 30,000, in both the scribe and the panel's
  `condenseRun`. That bound only keeps one run inside the session route's
  40,000 characters with its task beside it. A command's output is still cut
  to 4,000.
- **Opens at its end.** The reply box is a reversed flex column
  (`.tool-out.agent-reply { display: flex; flex-direction: column-reverse; }`
  with the text in an inner span), so it shows the last lines, where the
  conclusion is, with the rest a scroll up. No script scrolls it, so nothing
  here can fight the reader.

**400, 404 and 422 get one retry** (D279's open decision, `fix(providers)`).
They are about the request itself, so asking twice more rarely changes the
answer and costs about 2.4 s each time. `attemptsFor(status)` in
`rate-limit.js` gives these three 2 attempts in all and everything else
`MAX_ATTEMPTS` (3). The last-try check uses it in every adapter on the shared
rule: the Claude subscription, Antigravity, the Anthropic API,
OpenAI-compatible endpoints, and both Codex loops. A dropped connection, which
has no status, keeps the full count.

**Codex's tier is a dropdown beside the rung, per conversation**
(`feat(codex)`). It replaces D277's Fast tick, in the same place and on the
same models: `x1.0` sends no `service_tier`, and `x1.5` sends `"priority"`. It is
still stored as the conversation's `fast` and followed across devices.
Overview says `service tier: priority (x1.5)`. D277's item to show which tier
ran is withdrawn: the backend echoes `"default"` either way, and the dropdown
now says what was asked for. `"fast"` is not offered, because D277 measured it
as HTTP 400.

Tests:
- `agents-attach.test.js`: `/health` reports 8, and 12 when configured.
- `agents-ui.test.js`: the ceiling follows a configured 2; a 12,000-character
  agent reply survives `condenseRun` while a command's is cut; the
  reversed-column rule, with no `scrollTop` in `setAgentReply`.
- `ask-agent.test.js`: a 12,000-character reply is stored whole through the
  real route.
- `retry-rule.test.js`: `attemptsFor` for every status class; Claude sends a
  400 twice and a 503 three times; Antigravity sends a 404 twice; every
  adapter decides its last try with `attemptsFor`.
- `fast-mode.test.js`: rewritten for the dropdown, which sits after the effort
  select and reads x1.0 or x1.5 from the conversation.

10 mutations, all caught. Live in Chrome: the dropdown sits inside the model
group, after the effort select, at its height; an 81-line reply opens with its
last line in view and its first scrolled out.

Root `npm test`: 1,597 total, 1,582 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D282

### Codex's tier is asked for only on the model it was set for, and only where it is offered

A recheck of D281's dropdown found the agent less careful than the panel
(`fix(codex)`).

**The bug.** The panel binds x1.5 to a provider *and* a model: it reads x1.5
only when the conversation has `fast` on and is bound to the model shown. The
agent checked only the provider, so `service_tier: "priority"` went out in
three cases the dropdown would show as x1.0:
- **A subagent call naming another Codex model.** The child conversation's
  `fast` went along to the model the attachment chose.
- **A model changed by any path but Apply** (another device, a direct
  `PATCH`). `fast` stayed on and followed the new model.
- **A model the tier is no longer offered for.** Codex answers
  `Unsupported service_tier` with HTTP 400, which after D281's one retry fails
  the turn.

**The fix.** One rule, `serviceTierFor(session, provider, model)` in
`routes/chat.js`, decides the tier for both the turn and Overview. It is
`"priority"` only when the conversation has `fast` on, the turn runs on the
conversation's own provider and model, and the provider's
`options.fastModels` includes that model. Otherwise nothing is sent. The API
key path still drops it, as before.

**`"fast"` re-measured, still refused.** A sample request said to come from a
capture sent `service_tier: "fast"`. Sent live through AIDA's own adapter on
the subscription, a one-word prompt each:

| Model | `service_tier` sent | Answer |
|---|---|---|
| `gpt-6.1-sol` | `"fast"` | HTTP 400 `Unsupported service_tier: fast`, on the try and on D281's one retry |
| `gpt-6.1-sol` | `"priority"`, or left out | 200 |
| `gpt-6-luna` | `"fast"` | HTTP 400, the same, twice |
| `gpt-6-luna` | `"priority"`, or left out | 200 |

So D277 stands: `"fast"` is only the tier's name in the models list
(`additional_speed_tiers`) and in telemetry; the request asks for it as
`"priority"`. The sample was not what goes on the wire. No change to what is
sent.

Tests:
- `fast-mode.test.js`: another model named for the turn (turn and Overview),
  the record moved to another model with `fast` left on, a model no longer
  offered, and a provider offering no tier all send nothing.

2 mutations (drop the model check, drop the offered check), both caught.

Root `npm test`: 1,597 total, 1,582 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D283

### Codex's `prompt_cache_key` is a UUIDv7 made from the conversation id, kept on its record

The official client sends a UUIDv7 as `prompt_cache_key`; AIDA sent its own
conversation id, `c-mta0aq10-mzdj` (D276). Decided: a UUIDv7, and nothing else
on Codex — no `thread_id`, `session_id` or `turn_id` (`perf(cache)`).

**Made from the id, so it never needs syncing.** `promptCacheKeyFor(id)` in
`sessions/keys.js`: the first 48 bits are the time in the id
(`c-<base36 ms>-…`, when the conversation was made), the version 7, the rest
SHA-256 of the id under its own label. The same conversation gives the same key
on every device. `createdAt` stands in only for an id that carries no time: it
is taken a moment after the id is, and differed from it by a millisecond, which
would have made a record's key and the one made from its name disagree.

**Kept on the record** as `promptCacheKey` in `.aida/sessions/<id>.json`, so the
file says what was sent:
- written by `create()`;
- for a conversation from before, written by `ensureKeys(id)` on its next
  turn — not by rewriting every file at startup — and neither timecode moves,
  because it is neither a setting nor a line;
- a value that is not a UUIDv7 (a broken hand edit) is made again; a valid one
  is kept and sent;
- **never from a patch**: `update` copies fields one by one and this is not
  one. So a branch, which is a new conversation with the source's lines patched
  in, gets a key made from its own id. A subagent's child has its own.

**Sent** by the turn: `runChatTurn` takes the session through `ensureKeys` and
hands the adapter `promptCacheKey`. Codex sends it on both paths, subscription
and API key; a turn naming a conversation with no record gets the same key made
from the id, and a turn naming none sends none. Overview's cache line says
`prompt_cache_key = UUIDv7 of the conversation`.

**Live, on the subscription:** the UUIDv7 key answers 200 and is the same on
every request of a conversation. Cache reads are no worse than with the old key
— both 0 — and the raw usage shows why: the backend reported
`cache_write_tokens: 0` and `cached_tokens: 0` on every request, four each on
`gpt-6-astra` and on `gpt-6-luna` with an 8,000-token prompt, so nothing was
cached under either key. D276 had already found Codex's cache best-effort (one
read of 6,272, then 0).

Tests:
- `conversation-keys.test.js` (5): a v7 with the id's time, the same for the
  same id, unmoved by `createdAt`, another for another id; on the record at
  creation and on disk; a patch cannot set it; a branch gets its own; an older
  conversation gets it from `ensureKeys` with its timecodes unmoved, and a
  broken one is mended; a turn hands the provider the record's key, fills in a
  missing one, and sends none without a conversation.
- `cache-order.test.js`: the key on every round is the UUIDv7; the API-key path
  sends it too; a valid stored key is sent as stored.

9 mutations, all caught (one only after the stored-key test was added).

Root `npm test`: 1,603 total, 1,588 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D284

### Antigravity's requests carry the conversation's `labels.trajectory_id`, a UUIDv4 kept on its record

The IDE labels every `streamGenerateContent` with a trajectory id inside
`request`, beside `sessionId`; AIDA sent none (`feat(subs)`).

**Fixed per conversation, by the capture.** Six requests (`224916` Flows 12,
15; `233338` Flows 00, 03, 11, 14) carry one cascade (`280947c9-…`) and one
trajectory (`c0646383-…`) across two sessions 45 minutes apart and four model
switches — Gemini, Claude low and high, GPT-OSS. Neither time nor a model change
starts a new trajectory. A cascade is the conversation itself, so the trajectory
is one per conversation.

**Made and kept as D283's key is.** `trajectoryIdFor(id)` in `sessions/keys.js`:
SHA-256 of the conversation id under its own label, as a UUIDv4, so it never
matches the cache key past the version digit. `trajectoryId` on the record
beside `promptCacheKey`, by the same rules: written by `create()`, by
`ensureKeys` on the next turn of an older conversation (a value that is not a
v4 is made again), never from a patch, so a branch gets its own. A subagent's
child has its own.

**Sent** as `request.labels.trajectory_id`: the turn hands the adapter the
record's; a turn naming a conversation with no record gets the same one made
from the id; a turn naming none sends no labels. Overview has a `labels:` line,
`trajectory_id = UUIDv4 of the conversation`, for a provider that says it sends
some.

**Live, on the subscription**, two requests each with an 8,000-token prompt, the
label stripped in one arm:

| Model | Without the label | With it |
|---|---|---|
| `gemini-3.8-flash-low` | 200; second read 4,081 of 9,800 | 200; second read 4,081 of 9,799 |
| `claude-sonnet-5-5-low` | 200; second read 11,221 of 11,237 | 200; second read 11,220 of 11,236 |

Accepted inside `request`, the same on both requests, and the cache is
untouched, which fits D276: Google's cache is its own prefix match.

Still open, on the checklist: `requestId`, `last_step_index`, `used_claude`,
`model_enum`, and whether a compaction starts a new trajectory.

Tests:
- `conversation-keys.test.js` (7): a v4 from the id, fixed, apart from the
  cache key; on the record at creation and on disk; not from a patch; a branch
  gets its own; an older conversation gets it from `ensureKeys`, and a v7 in
  its place is mended; a turn hands it over, fills a missing one in, and sends
  none without a conversation; Overview's `labels:` line, and none when a
  provider sends none.
- `subs.test.js`: the label inside `request`, not on the envelope; none without
  a conversation; a stored one sent as stored; `describe()` names it.

9 mutations, all caught (one only after the hash-apart check compared past the
version digit, which differs on its own).

Root `npm test`: 1,605 total, 1,589 passing, 2 failing, 14 skipped: the macOS
`coveredByCapture` assertion, and `turn-written.test.js`'s known intermittent
test, which passed three times out of three when run again alone.

## D285

### Codex's subscription refuses `prompt_cache_options`, `prompt_cache_breakpoint` and `prompt_cache_retention`; its cache stays best-effort

The checklist's `decide` item from D276: notes said GPT-5.6 and later take
`prompt_cache_options: { mode, ttl }` at the root and
`prompt_cache_breakpoint: { mode: "explicit" }` on an input item, with `ttl`
replacing `prompt_cache_retention`. None is in `codex.exe`'s request schema.
Measured live on the subscription before building anything, on D283's UUIDv7
key, an 8,000-token prompt, each arm under a fresh key:

| Sent | Answer |
|---|---|
| `prompt_cache_options: { mode: "implicit", ttl: "30m" }` | 400 `prompt_cache_options is not supported on this model`, on all seven: `gpt-5.6-luna`, `-sol`, `-terra`, `gpt-6-luna`, `-sol`, `-astra`, `gpt-6.1-sol` |
| the same, `mode: "explicit"`, and `prompt_cache_breakpoint` on the system item | 400 `Unknown parameter: 'input[0].prompt_cache_breakpoint'` |
| `prompt_cache_retention: "24h"` | 400 `Unsupported parameter: prompt_cache_retention` |
| the key alone, as sent today | 200; four identical requests read 0, 6,912, 0, 0 on `gpt-6-luna`, and 0 on all four on `gpt-6.1-sol` |
| `instructions` in place of the system item, as the official client sends | 200; 0 on all eight |

**Closed, no change.** The fields do not exist on this backend, whatever the
model, and the one lever left — sending the instruction as `instructions` — is
no better. The cache is the backend's best effort, as D276 found (one read of
6,272, then 0). The item is off the checklist, and by decision stays off:
Codex sends `prompt_cache_key` alone, and neither the options nor a breakpoint
are wanted, even on a later model that would take them.

No code changed. Root `npm test` is D284's.

## D286

### The Skills tab no longer shows the Capabilities list under it

On the Capabilities & skills section, picking **Skills** (`#skillTabSkills`)
left the Capabilities list (`#capabilityList`) on screen above the skills and
the installer (`fix(styles)`).

**The script was right; the stylesheet won.** `setSkillShelf` already set
`capabilityList.hidden` for the Skills tab, but `.section-list { display: flex; }`
outranks the browser's own `[hidden] { display: none; }`, so the attribute
changed nothing on screen. The same trap as the endpoint form's labels.

**The fix** is `.section-list[hidden] { display: none; }`, placed after the rule
it overrides. It covers every `.section-list`, so any other list hidden the same
way now hides too.

Tests: `skills-install.test.js` pins the rule and that it comes after
`.section-list { display: flex`. 1 mutation (the rule removed), caught. Not
checked in Chrome.

## D287
### A conversation can hold scheduled tasks, sent by the agent when their time comes

Requested: build the Scheduler from a plan, `docs/feat-scheduler.md`, on the
branch `feat/scheduler`. The plan was removed after D291; this entry, with
[D289](#d289), [D290](#d290) and [D291](#d291), is the record. What it decided:

- **Where:** a Scheduler tab in the conversation's sections.
- **What a task sends to:** the conversation it was added in, and no other —
  a copy stays there too; a branch is a new conversation and carries none.
- **How:** as a person would — a plain user message, no chip, through the
  conversation's own model, effort, tier, skills, tools, memory and working
  directory.
- **What fires it:** a loop the agent starts at launch, ticking every second,
  so a task fires with every panel closed.
- **Where tasks live:** `.aida/scheduler.json`, one file for every
  conversation; session records are not changed.
- **Clashing times:** a queue per conversation, one at a time, in order.
- **Missed** while the agent was off or asleep: never sent late.
- **The chip:** only the last fire time, or `never`.
- **Send now:** sends at once, and the scheduled time still fires.
- **What a queued task sends:** the prompt as it was when it fired.
- **Editing:** any time, saved as you type. **Finished tasks** are kept until
  removed.
- **Left out of v1, by decision:** copying a task into another conversation,
  running a missed task late, a queue that survives a restart, and attachments
  on a task. (Repeating, also left out then, came in D289.)

Below: what was built against that, and where the build departs from it.

**What it is.** A task is a prompt and a time, in one conversation and sent
nowhere else. When the time comes the agent sends the prompt into that
conversation as an ordinary user message, through the conversation's own
model, effort, instruction, skills, tools, memory and working directory.
**Send now** sends it at once and leaves the time to fire as well.

**The agent sends it.** `chat/scheduler.js` holds the tasks, a queue per
conversation and a loop that `index.js` starts once the agent is listening,
ticking every second. A task fires on the tick whose window — after the
previous tick, at or before now — holds its `at`, and only within
`graceSeconds` (60). The first window opens when the agent starts, so a time
that passed while it was off, or while the machine slept, is **missed**, never
sent late, and nothing on the task changes. `firedFor` records the time fired
for, so a clock set back cannot fire it twice and a time moved later arms it
again.

**The queue.** Firing copies the prompt into the conversation's queue and
stamps `lastFiredAt`, which is what the chip shows; the message goes when the
conversation is free — no turn running or paused, not compacting, not held by
a subagent call. One entry runs at a time per conversation, in fire order, by
`at` then `createdAt` on the same tick; Send now goes to the front; a task has
at most one entry waiting; removing a task drops its waiting entry; a hidden or
deleted conversation's tasks stop firing and its waiting entry is dropped. A
queued entry sends the prompt as it was when it fired. A scheduled turn
**claims** its conversation as a subagent call does — the claims are one set
in `delegate.js` now — so `ask_agent` into it answers `busy`.

**One runner for both.** The part of `askAgent` that runs a turn with no panel
is `chat/headless-turn.js`: the body a panel would send, built from the
conversation's record, and `runChatTurn` with a stream nobody reads.
`runChatTurn` gains `headless`, so such a turn **does not count itself as a
reader** — with nobody attached, an approval parks it, as a detached turn's
always has — and `scheduled`, the task id, which it writes on the stored
question. Like `from`, `scheduled` is the agent's to write: one sent in a
`/chat` body is dropped, and the session route accepts it back on a save only
as a task id, so a re-saved conversation keeps it ([D254](#d254)).
`ask_agent` runs on the shared runner unchanged; its tests pass as they were.

**Stored** in `.aida/scheduler.json`, written atomically by the session
writer, which gains an optional mode for it: `0600`, because a prompt is the
user's own words. A file that will not parse is moved aside as
`scheduler.json.unreadable-<time>` rather than thrown — and rather than
skipped, because the next save would write over the only copy. Queue entries
are not stored; after a restart a waiting entry is gone, the same rule as
missed. Limits in `config.json`, validated:
`"scheduler": { "maxPerConversation": 20, "maxTasks": 200, "graceSeconds": 60 }`.

**Routes**: `GET /scheduler?sessionId=`, `POST /scheduler`, `PATCH`,
`POST …/copy`, `POST …/send-now`, `DELETE`, each answering with the task's
live state (`queued`, `running` or null), each refusal with its own code.
Every change — the routes' and the loop's — is announced as
`scheduler_changed` to the conversation's room.

**The panel.** A **Scheduler** tab, one row per task with exactly the prompt,
a `datetime-local` to the second, the chip (last fire time, `never`, red with
the reason on a failure), Send now (Queued / Sending while an entry waits or
runs), Copy and ×. Edits save 500 ms after the last keystroke; Send now saves
what is typed first. Rows are redrawn **in place, keyed by id**: a row being
typed in keeps its focus and its text through a redraw from outside, and its
chip and buttons still move. The requests go through the shared handler
table, so the web panel has them too.

**Where the build departs from the plan.**

- **The tab sits after Memory.** The plan says "directly left of Overview" and
  draws the bar as "… Agents · Scheduler · Overview", which was not the bar:
  Memory sits between Agents and Overview. Directly left of Overview won.
- **Add task makes a row only the panel has** until its prompt has words. The
  plan has Add make a row with an empty prompt and the route refuse an empty
  prompt; both stand, so the row is saved the first time it has something to
  send, into the conversation it was made in.
- **A provider failure leaves no reply on disk when the turn said nothing.**
  The plan has "the reply records the failure, as for a typed message". The
  scribe writes a reply once it has words, runs or reasoning, so a turn that
  fails before any of those leaves only the question — which is what a typed
  message that fails that way leaves too. The reason is on the task's chip.
- **A store race was found and fixed** on the way, as [D288](#d288): it lost
  one line in three of the first live runs.

**Verification.** Lift-and-run tests with a fake clock that steps the loop one
tick at a time and stub providers that can be held mid-reply: `scheduler-fire`
(12), `scheduler-queue` (11), `scheduler-store` (7, the 0600 check skipped on
Windows, [D191](#d191)), `scheduler-routes` (6) and `scheduler-ui` (13, against a small
DOM). The tab-order test in `agents-ui.test.js` names the new tab. **Nineteen
mutations, each caught** — two only after a test was written for them: one
waiting entry per task on a scheduled fire, and the scheduled turn's claim,
which no outcome showed because the turn is created in the same synchronous
step, so its test pins the claim itself. Live, on a separate agent with a temporary
home, a fake OpenAI-compatible gateway and headless Chrome on 9337, all six of
the plan's checks: four tasks added in the web panel, two 10 s apart and two at
one second, all sent within a second of their time, the pair one after the
other; a task due mid-turn shown **Queued** and asked 1 s after the slow reply;
Send now in the transcript 0.8 s after the press and the time firing later as
well; a task fired with no panel connected, its question and reply drawn on
reopening; the agent stopped across a task's time, the task missed and its chip
still `never`; a prompt edited while queued, the old one sent and the new one
kept. Root `npm test`: 1,655 total, 1,647 passing, 3 failing, 0 cancelled, 5 skipped. None of the three is in a file this touched: two are Windows' `0o666 !== 0o600` (`endpoints.test.js`, `web-login-lock.test.js`, [D191](#d191)), and the third is the D265 stop test, recorded failing before this in D266, which passed on one of these runs and failed on the others.

## D288
### Opening a conversation no longer loses a line that is still being written

Found while verifying [D287](#d287): in the first live runs, one line in three
runs went missing — a reply once, a question once — moments after the agent
had written it and announced it. No panel wrote anything; the agent's log
showed the line written and nothing after.

**The cause.** `GET /sessions/:id` calls `reload()`, which reads the file over
the in-memory conversation. A turn writes its question and its reply in the
background (`sessions/writer.js`), and a reload that landed between a line and
its write read the older file back over it — and the queued write then
serialised that older copy, because it serialises the conversation as it is
when it runs. The line was lost from memory and disk at once. The panel opens
the conversation on `turn_started` and `session_changed`, and a scheduled
turn against a fast model is over in 40 ms, so the window was hit routinely.
Any turn the panel did not start — another device's, a subagent's — could hit
it; `PATCH` and `DELETE` already waited for their own writes for this reason.

**The fix.** While a write of the file is queued or under way, `reload()`
leaves the conversation in memory standing: memory is newer than the file by
definition then. The writer says so with `pending(path)`. A hand edit is read
on the next open after the write lands. One existing test asserted the
opposite — a hand edit replacing memory mid-write — and was restated: its
invariant, that the file and the map agree after the write, holds unchanged.

**Verification.** `session-writer.test.js`: a line written and the
conversation reloaded before the write lands is kept in memory and on disk,
and a reload with nothing pending still reads a hand edit; it failed before the
fix. Live: the fresh-load run that lost a line in 2 of 7 tries kept all 48
lines in 6 of 6 afterwards.

## D289

### A scheduled task can repeat on a cron line, and can be a command run in a window

D287's tasks were a prompt at a time. Each now has two choices beside its text
(`feat(scheduler)`):

| | Choices |
|---|---|
| **When** | `at`, once, as before; or `every`, on each minute a standard five-field cron line names, in the agent machine's local time |
| **Kind** | `prompt`, sent into the conversation as a user message, as before; or `command`, run by a shell with no model, in a window the user can see |

**Cron, without a dependency** (`chat/cron.js`). `minute hour day-of-month month
day-of-week`, with `*`, lists, ranges, steps (`*/15`, `10-50/10`, and `5/20`
running to the end), month and day names, Sunday as 0 or 7, and the `@hourly`
… `@yearly` shortcuts. When day-of-month and day-of-week are both restricted,
either matching is enough, as in standard cron; when one is `*`, only the other
counts. A bad line is refused in words (`hour 25 is out of range (0-23).`).
`nextAfter` walks forward a day, then an hour, at a time past what cannot
match, and answers null for a date that never comes (`0 0 30 2 *`).

**`every` under D287's rules.** A tick looks at the minute it is in: an `every`
task fires when that minute is new since the last tick, is named by its line,
and is within the grace. So it fires at second 0, once a minute however many
ticks fall in it. After a sleep, only the minute the loop wakes in can fire;
the ones slept through are missed. `firedFor` holds the minute it fired for. An
occurrence that comes while the task's last one is still waiting is **skipped**,
not queued behind it, and is not a fire: `lastFiredAt` does not move. The view
carries `next`, which the row shows under the cron box.

**Commands, under the shell approval settings.** `runCommand` in the scheduler
makes a job with origin `local`, so the user's own `shellMode` decides: off
refuses it, `approve` asks, the allowlist and `auto` let it through. It runs
the picked shell (any the machine has, or its default) in the conversation's
working directory, from a saved script there. When the job asks, the running
entry carries `approval: { jobId, command, shell, shellLabel }`, and the row
shows **Allow** and **Deny**, which answer through `/exec/:id/decision`, the chat
card's route. An approval nobody answers is denied after the usual five
minutes. **Fire and forget**: once the window is open the agent is done with
it — no output captured, no exit code, nothing waited for. Refused, denied,
unanswered, or a window that could not open lands on `lastError`; how the
command ends does not, because it is not known. **Nothing is recorded**: no
message, no tool card, no output in the conversation, and no model. Since it
never touches the transcript, a command does not wait for the conversation to
be free, or claim it; it still waits its turn in the task queue, which moves on
as soon as the window is open.

**A window on every platform** (`shell/terminal.js`). The job system takes
`visibleTerminal`, and the runner sends such a job there before anything else —
the older Windows-PowerShell visible console, which captures and holds, is left
to the callers that use it:
- macOS: Terminal.app, by `open -a Terminal` on a `.command` file, which needs
  no Automation permission, unlike `osascript`;
- Linux: the first of `x-terminal-emulator`, `gnome-terminal`, `konsole`,
  `xfce4-terminal`, `kitty`, `alacritty`, `xterm` on the path;
- Windows: the shell started detached, which gives it a console of its own —
  PowerShell runs the script with `-NoExit`, bash through the wrapper.

The wrapper is POSIX `sh`: `cd` to the directory, run the script in the chosen
shell, then `exec "${SHELL:-/bin/sh}"` — the window stays open as the user's own
shell, the output above a prompt. **It never exits.** The first build held the
window on "Press Enter to close" and then exited, and macOS's zsh, which
Terminal runs a `.command` in, printed "Saving session… copying shared history…
saving history… truncating history files… completed." under the output — its
session-restore hook runs on exit. A Linux terminal would instead have closed
and taken the output with it. The job ends with `exit` (`exitCode: null`) as soon
as the launch has had 50 ms to fail.

**Stored** as `kind`, `text`, `shell`, `when`, `at`, `cron` in place of
`prompt` and `at`. A task saved before this is read as a prompt at a time, and
written back in the new shape on its next change.

**Panel.** Each row is now the head — Prompt or Command, the shell (commands
only), At or Every — then the timing line, then the text, then the actions:
when before what. The timing line shows the date box, or the cron box with its
next time. The chip, and the next time, read `2026-10-07 (Wed) 14:03:22` in
local time, the day spelled out rather than taken from the locale. The tab's
caption draws the five cron fields as the classic diagram under an example
(`*/15 9-18 * * 1-5`, every 15 minutes 09:00-18:45 Monday to Friday), with what
each field takes, the four field forms and the shortcuts. Switching to Every starts the box at `0 * * * *`, and to At at a
minute ahead. A command reads **Run now**, **Running** and **Waiting** (on an
approval). The worker and the client pass the new fields; the route's list
answer carries `shells: { options, defaultId }` for the picker.

Tests:
- `scheduler-cron.test.js` (8): each field form, strictly-after at second 0,
  Sunday as 0 and 7, the day rule both ways, the shortcuts, a date that never
  comes, local-time matching, and fifteen refusals in words.
- `scheduler-every.test.js` (8): once a minute however many ticks; an unnamed
  minute does not fire; missed across a restart and the next fires; after a
  sleep one fire, not four; past a smaller grace, missed; an occurrence while
  the last waits is skipped and not a fire; a bad line refused and switching
  `at` ↔ `every`; a pre-D289 file loads and is written back new.
- `scheduler-command.test.js` (7), on a fake `ctx.jobs` so no window opens: the
  job's command, origin, `visibleTerminal`, directory and default shell, no
  model and nothing written; a picked shell used and an absent one refused;
  Allow carried on the row and then run; denied and unanswered said apart;
  off and a non-zero exit written down; a command runs while the conversation is
  claimed and a prompt still waits; kind switching and copies.
- `terminal.test.js` (6): quoting; the wrapper line by line, ending in the
  user's shell with no `read` and no `exit`; the window chosen per platform,
  PowerShell with `-NoExit`; the wrapper **run for real** by `sh` in the
  terminal's place, the job over before a slower command finishes, the command
  still run in its directory; a launch error, no terminal, or no script is an
  exit with the reason, never a throw; the runner sends terminal jobs here
  first.
- `scheduler-ui.test.js` (+4), `scheduler-routes.test.js` (+1),
  `scheduler-store.test.js` (the stored keys).

20 mutations, all caught (one only after a cron-edit UI test was added): 15
on the first build, 5 on fire and forget.

Not checked live: the rows in Chrome, and a real Terminal.app window — the
browser harness was not rebuilt for this.

Root `npm test`: 1,688 total, 1,673 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped. A first run also failed
`ask-agent.test.js`'s "stopping the child alone" — 200 chunks 20 ms apart,
timing under load — which passed three times out of three alone, with and
without this change.

## D290

### Scheduled tasks are named `#t1`, `#t2`… and can be dragged into any order, for display only

Each Scheduler row's head now starts with a **`#tN` handle** (`feat(scheduler)`).

**Numbered by row,** as the Agents tab names `#a1`, `#a2`: `#t1` is the top
row, and a drag renumbers. `numberTasks` runs after every redraw and during a
drag. The unsaved new row is numbered too, last.

**Dragged by the handle, with a mouse or a finger.** Pointer events captured on
the handle, so the drag follows the pointer wherever it goes and works on a
phone, where HTML drag-and-drop does not; the handle has `touch-action: none`
so a drag is not taken as a scroll. The row moves live, in front of the first
other row whose middle is below the pointer, and is dimmed while held. It never
goes below the unsaved new row, and the new row cannot be dragged. With the
handle focused, the up and down arrows move it one place, stopping at the ends.

**Display only.** Nothing is sent to the agent: when and how a task runs is its
own time's business, and the queue's order is still by due time. The order is
kept per conversation in this browser's storage
(`aida.schedulerOrder.<conversation id>`), read and written inside try/catch: a
private window or cleared site data gives back the order the tasks were added
in, which is also where a task the stored order does not name goes — last,
oldest first. It does not follow to another device.

Tests: `scheduler-ui.test.js` (+5): the names by row; a pointer drag moving
live, renumbering, letting go of the pointer, saving the order, sending
nothing, and surviving a redraw; the arrow keys and their ends; a task the order
does not name going last and the new row staying last and undraggable; storage
refused. The fake DOM gained row boxes 100 px tall, `removeEventListener`, and a
`localStorage`. 8 mutations, all caught.

Not checked in Chrome.

Root `npm test`: 1,694 total, 1,678 passing, 2 failing, 14 skipped: the macOS
`coveredByCapture` assertion, and D289's timing-sensitive `ask-agent` test
again.

## D291

### A scheduled task can be switched off, moved with ▲ ▼, and given a description; its head is one line

Four changes to a Scheduler row (`feat(scheduler)`).

**On and off.** A checkbox right after `#tN`, stored as `enabled` (true unless
said; a task saved before reads as on). An off task is skipped by the tick, so
its time passes unfired, and it has no `next`; the row dims everything below
the head, and an Every task's next time reads `off`. **Send now still sends
it.** Turned back on, it fires from then on: an `at` whose time passed while it
was off stays missed, the same rule as the agent being off. The checkbox saves
at once, not after the typing pause, and a pending edit rides along because a
save reads the whole row. A copy keeps it.

**▲ and ▼** at the right end of the head move the row one place, the same
display-only order as D290's drag, saved in the browser. They are off at the
ends, and on the unsaved row, which always stays last.

**A description**, optional: a one-line box under the head, up to 200
characters, stored as `description` (`''` by default). A label for the person,
never sent to the model or the shell. Unlike an emptied prompt, an emptied
description is saved. A copy keeps it.

**The head is one line:** `flex-wrap: nowrap`, and its selects shrink and
truncate rather than wrap.

The row is now: head (`#tN`, on/off, kind, shell, when, ▲, ▼), description,
timing, text, actions.

Tests: `scheduler-every.test.js` (+3) — an off task skipped by the tick and
Send now still sending, back on firing from then while a passed `at` stays
missed; `enabled` and `description` checked, defaulted and copied;
`scheduler-ui.test.js` (+6) — the checkbox beside `#tN` saving at once, dimming
and reading `off`, redrawn from elsewhere; a new row added as on; ▲ ▼ moving,
renumbering, saving the order, sending nothing, off at the ends and on the new
row; a description saved and cleared; the head's one-line rule;
`scheduler-routes.test.js` (+1); `scheduler-store.test.js` (the stored keys).
11 mutations on on/off and ▲ ▼, all caught. Scheduler tests: 93 passing.

Checked in headless Chrome with `panel.css` at 360 and 300 px, a command task on
Every: the head stays one line, the selects shrink (to 49, 75 and 34 px at
300), and ▲ ▼ stay inside the row.

Root `npm test`: 1,705 total, 1,690 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D292

**An open chat panel keeps the screen on (`chrome.power` `display`); closing
it falls back to a run's `system` hold, or to none.** 2026-10-07.

[D57](#d57) held `system` only and left `display` out on purpose: a screen lit
all night is too much to do to someone's machine for an unattended run. An open
panel is different — someone is reading it — so it now holds `display` for as
long as it is open.

**One request per extension.** Chrome keeps a single keep-awake request per
extension, so the run's hold and the panel's are never sent apart: both are
stored (`keepAwake`, `panelAwake`) and every change goes through `settle` in
`extension/lib/power.js`, which asks for `display` while a panel hold is live,
else the run's level, else releases. A run refreshing `system` no longer dims
a screen someone is reading, and a run letting go leaves the panel's hold in
place.

**The panel's own port, `aida/awake` (`PORT_AWAKE`).** The panel connects it
when it opens and posts `awake` every 30 s; the worker takes the hold on
connect and refreshes it on each `awake`. Each window has its own panel, so the
worker counts open ports and drops the hold only when the last disconnects.
The worker is killed routinely: its ports go with it, the panel reconnects
after 2 s, and the new worker takes the hold again.

**Expiry.** The panel's record lasts 90 s unrefreshed. A worker killed with the
panel open never hears it close; the keepalive alarm's `restoreKeepAwake` then
drops the lapsed record and falls back, as it already did for a run's hold.

**Worker only.** `PORT_AWAKE` is served in `background.js`, not by the shared
port runner, since `chrome.power` is the worker's. The web panel's shim leaves
the port unserved, so it is a no-op there.

Tests: `power.test.js` (+5) — `display` over a run's `system`, and kept when the
run refreshes; closing falls back to `system` or releases; a run releasing
leaves `display`; a lapsed panel record dropped on restore, to the run's level
or to a release; the port wiring in the worker and the panel.
`worker-handlers.test.js` — every panel port is in the shared runner except
`PORT_AWAKE`, which the worker serves. 2 mutations on `settle`, both caught.

Root `npm test`: 1,710 total, 1,695 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D293

**A chat API: `GET /api/conversation-list` and `POST /api/<chat-id>/conversation`,
answering to the aida password and nothing else.** 2026-10-07.

For a script, a shortcut or another program to talk to a conversation the way
a person at the panel would. The spec for callers is
[docs/aida-api.md](docs/aida-api.md); the route is
`agent/src/routes/api.js`.

**The aida password is the key**, sent as `X-Aida-Password` on every call. Until
one is set (extension → Options) every call is `503 password_not_set`. It is the
web panel's password with the web panel's lock ([D248](#d248)): the lock is read
first, a wrong password counts toward the same five and is logged
(`api_password_rejected`), a right one clears the count, and a missing header is
`401 password_required` without counting. The bearer token is deliberately not
accepted: it is the extension's credential and never leaves this machine; a
password is something a person chose to hand out. A header rather than a
cookie, so there is no CSRF to answer for — a browser cannot send it
cross-site without a preflight, which is never granted.

**Mounted before the origin and token gates** (`server.js`, after the web
panel's public routes), since a caller here has neither. `remoteGuard` lets
`/api/` through for a network caller ([D210](#d210)), so with
`"host": "0.0.0.0"` the API is reachable over Tailscale on the password alone;
a bearer from the network is still refused there.

**The list** is `ctx.sessions.list()` cut to `id`, `title`, `provider`,
`model`, `messageCount`, `createdAt`, `updatedAt` — newest first, hidden ones
out, no transcripts.

**A message is sent as a scheduled task's is** ([D287](#d287)):
`headlessBody` with the conversation's own model, effort, instruction and
transcript plus one new user line, run by `runHeadless`. The scribe writes the
question and the reply, and open panels see them live. The response waits for
the turn's end: `{ status, conversation, provider, model, turnId, reply }`,
`200` for `done` or `stopped`, `502` for `failed`.

**Busy is said, not queued.** Free (`isFree`), not claimed (`isClaimed`), then
`claim` — one synchronous step — or `409 busy`. The claim is held for the turn,
so a scheduled task that comes due waits for the API's turn, and a subagent
call into it answers busy. Other refusals: `400 invalid_conversation_id` /
`invalid_request` (a blank, non-string or over-100,000-character `message`),
`404 conversation_not_found`, `409 no_model` ([D188](#d188)) /
`model_unavailable`. Nothing refused is written.

**The turn is the agent's once started:** a caller that hangs up does not stop
it. A command needing approval parks it until a panel answers, as any headless
turn's does, and the HTTP request stays open until then.

Not in v1: streaming, creating or reading conversations, a per-message model,
attachments, answering approvals, per-caller keys.

Tests: `chat-api.test.js` (7) — refused until a password is set; missing,
wrong, then locked, sharing the web panel's count, and a bearer not accepted;
the list's fields with a hidden conversation left out; a message written and
its reply returned, the next carrying the transcript; a bad id, an unknown one,
a blank or non-string message, no model, busy with a turn and busy under a
claim, with nothing refused written; a scheduled task queued behind an API
turn; `remoteGuard` passing `/api/` from the network while the rest still
needs a session and a bearer is refused. 4 mutations (no-password gate, lock
check, failure counting, the claim), all caught.

Root `npm test`: 1,717 total, 1,701 passing, 2 failing (the macOS
`coveredByCapture` assertion; `ask-agent`'s "stopping the child alone" timing
test, which passes alone), 14 skipped.

## D294

**The Agents tab's first model option reads "Its own model", with no model
named beside it.** 2026-10-07.

It read "Its own model (‹provider · model›)", from the child's record as the
row was drawn. The row is not redrawn when the child's own model changes —
changing it in the child's own picker left the old name in brackets — so the
label said one model while the call would use another. "Its own" already says
which: whatever the child has bound when it is called ([D265](#d265)), so the
name is dropped rather than kept in step. `agentModelSelect` no longer takes
the listed conversation.

Tests: `agents-ui.test.js` — the first option's text is "Its own model".

Root `npm test`: 1,717 total, 1,702 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D295
### Add task stays on screen at any panel size, and with the list scrolled

From the checklist: the Add task button (`#schedulerAdd`) could not be seen
when the panel was too small.

**Measured first**, in the web panel in headless Chrome, at eight sizes from
900×1200 to 260×700 and 300×300, with the list scrolled to the top and to the
bottom: the button was on screen and clickable in **2 of 16**. Two causes:

- **Narrow.** The head was one flex row: the title, the caption and the cron
  diagram in one column, Add beside it. The diagram is a `<pre>` that cannot
  wrap, and the column had no `min-width: 0`, so the head could not be
  narrower than about 480px. At every width up to 420 the button sat at
  x = 422, past the section's edge, and `overflow-x: hidden` clipped it.
- **Short, or just long.** The head scrolled with the tasks. It is a dozen
  lines with the diagram, and once the list scrolled, Add was gone — at every
  size, 900×1200 included.

**The fix.** The title and Add task are a row of their own, `position:
sticky` at the top of the section, opaque, with the tasks scrolling under it.
`top: -10px`, because the row's negative margin cancels the section's 10px
top padding — stuck at 0 it would hang below the edge with tasks showing above
it. The caption and the diagram move into `.scheduler-about` under the row:
read once, so they scroll away, and `min-width: 0` lets the block be
narrower than the diagram, which scrolls sideways inside itself
(`max-width: 100%`, `overflow-x: auto`) rather than widening the panel.

**Verification.** The same measurement after: **16 of 16**, the button
clickable (`elementFromPoint` lands on it) at every size and both scroll
positions, and the section no longer wider than itself at any width. At
300px the diagram shows 257 of its 400px and scrolls; the page stays 300px.
Screenshots checked at 360×640 scrolled down (title row above the tasks) and
at 300 and 900 wide at the top. `scheduler-ui.test.js`: the head holds the
title and Add and nothing that cannot wrap, the help comes after it, and the
four rules that make it work. Four mutations — not sticky, the diagram
allowed to widen, the help unable to shrink, Add put back beside the help —
each caught. Root `npm test`: 1,718 total, 1,710 passing, 2 failing, 6 skipped. Both failures are Windows' `0o666 !== 0o600` (`endpoints.test.js`, `web-login-lock.test.js`), the NTFS mode class of [D191](#d191); neither touches the scheduler.

## D296
### A scheduled command's window shows on Windows: opened by `cmd /c start`, not spawned detached

From the user: Run now on a PowerShell command task showed no window; on the
Mac it opens Terminal, and Windows should match.

**Cause.** `runTerminalCommand` ([D289](#d289)) spawned the shell itself with
`detached: true`. On Windows Node starts a detached child with
`DETACHED_PROCESS`, which is no console at all — not a new one — so
PowerShell ran windowless and `-NoExit` had nothing to stay open in.
Measured from Node on this machine: the detached `powershell -NoExit` was
gone within a second and never had a window handle; the same command through
`cmd /c start` had one, with the title it set.

**Fix.** On Windows the window is opened by `cmd.exe /d /s /c "start "AIDA"
"<shell>" <args…>"`, every part in double quotes and the line passed with
`windowsVerbatimArguments`, so the title is not taken for the program and a
space or `&` in a path stays in it. `start` gives the shell a console window
of its own. PowerShell still runs the saved script with `-NoExit`; bash still
runs the wrapper. macOS and Linux are unchanged. `ComSpec` names cmd, else
`cmd.exe`.

**Verification.** Live: a `.ps1` in a folder named `term dir&x`, run through
`runTerminalCommand`, opened a PowerShell window (found by its title).
`terminal.test.js`: the Windows launch for PowerShell and for bash, the
quoting of a path with a space and `&`, and that `runTerminalCommand` passes
the line verbatim, visible and detached.

## D297
### Manage: every conversation and every scheduled task in one tab; a new task starts off; Duplicate

From the user, with the two `feat(panel)` checklist items.

**Manage**, a workspace tab after Chat (and on the web panel), with two
sections:

- **Chat List.** Every conversation: a dot, green while a turn runs; the
  title, which opens it; provider · model; when it was last active; an agent
  chip and a scheduler chip, always shown with a count ("0 agents", "3 tasks
  · 2 on"), opening the conversation in Chat on its Agents or Scheduler tab;
  and Delete, through the same dialog as Chat's, naming that conversation.
  Not while a turn runs in it, and never the last one. Running first, then
  the most recently active (`updatedAt`).
- **Scheduler List**, two views. **Queue**: tasks that are on with a next
  fire time, across every conversation, soonest first. **By chat**: every
  task, by conversation id and then task id. Each row: On, its
  conversation (opens its Scheduler tab), kind and timing, the description or
  text, next fire, last fire, and Run now / Send now. Editing stays in the
  conversation's Scheduler tab.

**Real time.** One read, `GET /manage` (`routes/manage.js`): each
conversation's id, title, provider, model, times, message count, whether a
turn is running (`ctx.turns`), its attached-agent count and its task counts,
and every task (`scheduler.listAll()`) with its conversation's title. The
panel reads it on entering the tab, every 30 s while it shows, and 150 ms
after any of `activity`, `sessions_changed` or `session_meta`. `activity` is
new and goes to **every** device, the one that caused it included
(`announceActivity`), because the existing `turn_started` and
`scheduler_changed` reach only the conversation's room. It is sent when a
turn starts or ends (`createTurns({ onChange })`), when a task changes
(beside `scheduler_changed`), and when a conversation's attached agents
change (`PATCH /sessions/:id` with `agents`).

**Scheduler tab.**

- Add task starts **off**: the draft is `enabled: false`, so a half-written
  task never fires on its time. The agent's own default for
  `POST /scheduler` is unchanged (on).
- **Duplicate**, not Copy, and the duplicate is always off, whatever the
  original was.
- Nothing is dimmed any more: an on row is light green, an off row light pink
  (`--task-on`, `--task-off`, with dark-scheme values). Manage's task rows use
  the same tints.

**Tests.** `manage-routes.test.js` (the read, counts, running while a turn
is held, deleted conversations dropped; `activity` for tasks, turn start and
end, and agents but not a rename). `ws-rooms.test.js` (`activity` reaches a
device in another room and the device that caused it).
`manage-ui.test.js`, panel code lifted (D139): the tab's place, chat order
and chips, chip navigation, both views, On and Run now, a refused action
noted, Delete of a conversation that is not open, redraw only while showing.
`scheduler-ui.test.js` (draft off, Duplicate, no opacity, the tints) and
`scheduler-every.test.js` (a duplicate is off). Six mutations, each caught.
Root `npm test`: 1,734 total, 1,719 passing, 2 failing, 13 skipped — the
same two failing before the change (`browser-tabs.test.js` timing out
against the live debug port, and its bridge assertions).

**`#tN` on Manage's task rows** (follow-up, same day). Each row shows its
`#tN` left of the description or text — the number the conversation's
Scheduler tab gives it, its place in that conversation's order as dragged
there ([D290](#d290)), read from the same storage — so the two agree. By chat
sorts by conversation and then `#tN`, rather than by task id; Queue shows the
same numbers. `manage-ui.test.js`: numbered within each conversation, and a
dragged order followed (mutation caught).

Not checked live: the running agent was not restarted from here, so the
panel against the real agent and a real turn's dot are for the user to see
after a restart and an extension reload. PLAN.md is not updated.

## D298
### A task whose time has passed can still be saved; it never fires, and its row says so

From the user: saving a prompt was refused with "That time has already
passed." once its time had gone by — which a draft's does if it takes more
than a minute to type, since Add task starts it a minute ahead.

`checkAt` no longer refuses a past time (`time_in_past` is gone); it keeps it
to the whole second. Nothing else had to change for it to stay harmless: a
tick fires only what came due since the tick before ([D289](#d289)), so a time
already behind it is never sent — the "late is missed" rule. A later time
arms the task again, as any change of `at` does.

The Scheduler tab says it on the row: an `at` task whose time has passed
without firing for it shows "time passed; set a later one to send it" on its
next-time line, hidden otherwise. Manage already shows "nothing ahead" and
leaves it out of Queue.

Tests: `scheduler-fire.test.js` (a past time added and edited, the prompt
saved, nothing fired over five ticks, then a later time fires the edited
prompt); `scheduler-routes.test.js` (201 and 200 for a past time);
`scheduler-ui.test.js` (the prompt saved with a past time, no refusal, the
line shown, and hidden for a task that fired at that time). Two mutations —
the refusal put back, the line never shown — each caught. Scheduler and
Manage tests: 108 passing.

## D299
### TeX in an answer is drawn: `$$`, `$`, `\[ \]`, `\( \)`, as Unicode and nodes, no library

From the user: a reply's `$$\text{84} \longrightarrow \text{86} …$$` showed
as its source in the Conversation tab. The markdown renderer had no maths.

**What it does.** `markdown.js` finds maths and `math.js` draws it.

- **Delimiters.** `$$…$$` and `\[…\]` are display maths (a centred line of
  their own), `\(…\)` and `$…$` inline. A lone `$` follows pandoc's rule —
  no space after the opening, none before the closing, no digit after it,
  one line at most — so "costs $5 and $10" stays prose; `\$` is a dollar.
  An unclosed delimiter is shown as written, which is what a reply
  mid-stream shows until the close arrives. A `$$` or `\[` block on lines of
  its own may span blank lines. Code spans stay literal.
- **TeX.** Not typeset: the subset that carries the meaning. Symbols as
  Unicode (Greek, arrows, relations, operators, `\infty`, `\sum`…), spaced
  as TeX spaces relations and operators, with a minus told apart from a
  sign; `\text` and its kin as words; `^` and `_` as `<sup>`/`<sub>`, stacked
  when both are on one base; `\frac` stacked; `\sqrt` with an index;
  `\mathbb`, accents, named functions, `cases` and matrix brackets; sizing
  (`\left`, `\big`…) dropped. An unknown command is left as written, braces
  and all, and nothing throws.
- **Nodes, never HTML**, as the file has always required: text nodes and
  elements, the TeX source as the tooltip. No library: KaTeX would be about
  a megabyte with its fonts, would build its own markup, and would need
  vendoring into the extension; this handles what models write in answers.

**Verification.** The reported text, rendered in headless Chrome at panel
width with the real `markdown.js`, `panel.css` and `ui.css`: both arrow lines
centred and read "85 ⟶ 87 ⟶ …"; `$O(n^2)$`, a fraction, a stacked `\sum`,
a cube root, and "$5 and $10" left as money — screenshot checked.
`math.test.js`: symbols and spacing, signs, structure (sup, sub, subsup,
fraction, root), unknown commands and broken input, the reported list item,
the delimiters and money, a block across a blank line, and the node tree with
no HTML in either file. The inline hook removed: caught.

**`<br>` too** (follow-up, same day). A model breaks lines with `<br>` —
in a table cell, or a run of `•` lines — and it showed as the tag. `<br>`,
`<br/>` and `<br />`, any case, with nothing else inside, are now a line
break; a newline written right after one is not a second. Every other tag is
still the text it is, `<br class=…>` included, and code spans stay literal.
`markdown.test.js` covers the spellings, the cell and the refusals; the
reported lines and a table cell checked in headless Chrome beside a
`<script>` that stays text.

## D300
### A round's reasoning sits in the turn's box, right before the command it produced

From the user, choosing between two layouts after asking how a turn's
reasoning and its box of commands are drawn.

**Before.** Every command of a turn went in one box in its first bubble
([D226](#d226)), but each round's reasoning stayed above its own round's
bubble ([D172](#d172)). From round 2 on, the reasoning that produced a command
was drawn *below* the box holding that command. On a reread it was worse: the
record kept one `thinking` string for the whole turn, drawn as one block above
the box.

**Now.** The box reads in the order the turn happened — thought, command,
thought, command — and only the reasoning behind the reply stays above the
reply's bubble.

- **Agent.** `turns.js` gives each command, when it is first seen, everything
  thought since the last command was (`reasonedFor`, a `thoughtMark` into
  `thoughts`); a second command in the same round gets none. The snapshot
  says what no command has claimed as `replyThinking`; `thinking` stays the
  whole turn's. The scribe writes `thought` on each run and, once any run
  carries one, `replyThinking` on the message. `PATCH /sessions/:id` takes
  both as strings within the thinking limit.
- **Panel, live.** The round's block is moved into the box, before the first
  card the round places (`placeCard(card, jobId)`), and the run keeps its
  text; reasoning arriving after the card lands in the same block. A later
  round left with nothing of its own goes quiet again. The record gets
  `replyThinking` beside the whole-turn `thinking`, which compaction still
  reads.
- **Panel, picked up.** Runs carrying `thought` are drawn with it in the box;
  only `replyThinking` goes above the bubble. An older agent's snapshot is
  drawn as before.
- **Panel, reread.** `drawRuns` puts each run's `thought` before its card (a
  summarised batch gets its runs' thoughts before it); `drawTurns` puts
  `replyThinking` above the bubble when the runs carry thoughts, and the old
  whole-turn block otherwise — so a conversation saved before this reads as it
  did.
- The rails' `reasoningFor` finds a command's reasoning as the block right
  before its card in the box.

Blocks in the box are open like every reasoning block ([D239](#d239)), and
the box itself still shuts when the turn ends, so a finished turn's working
is one click away and its reply's reasoning stays in view.

**Tests.** `thinking-rounds.test.js`: the registry's assignment across rounds
and a command first seen finishing; the scribe's record, and none written
when no command carries reasoning; the session route's acceptance and
refusals; a reread's box order (thought, ls, pwd, thought, cat), the box still
counting commands only, and `reasoningFor`; the live path's shape. Five
mutations, each caught. Source-shape tests in `chat-ui.test.js` and
`switch-mid-turn.test.js` updated for `thinkingDetails`, the block arrays and
`placeCard`'s job id. Root `npm test`: 1,752 total, 1,735 passing, 4 failing
— the two from before, the D265 timing flake, and a Windows `EPERM` removing
a temp directory (`scheduler-every.test.js`, which passes alone 3 of 3).

Not checked live: the agent was not restarted from here.

## D301
### Markdown a model writes: links with brackets and titles, www and email, entities, tasks, callouts, `math` fences; TeX layout

From the user, after a review of `36256b9` listed nineteen markdown gaps: the
seven that are small, safe and written by models, plus advanced maths. The
rest are parked in CHECKLIST.md (`feat(chat)`); images, general HTML,
relative links and indented code stay out, for the reasons the renderer's
header gives.

**Markdown** (`markdown.js`), nodes only as before:

- **Links** are read by hand (`linkAt`) rather than by one pattern: a label
  may hold brackets, a url balanced parentheses (`…/Foo_(bar)`), `<…>` is
  accepted, and a title in `"…"`, `'…'` or `(…)` is kept and shown on hover
  above the address. A link inside a label is unwrapped — an anchor holds no
  anchor.
- **Bare addresses** (`bareUrlAt`): `https://…` and now `www.…` (as https,
  only where a word starts and before a domain), trimmed of a sentence's
  punctuation and of a closing bracket only when the address does not open
  one. **Email** addresses become `mailto:` links, never from the middle of
  a word or a url.
- **Entities**: named (a table of the common ones), decimal and hex, decoded
  to text — `&lt;` is a `<` on screen, never markup; invalid code points are
  U+FFFD; an unknown name and anything in code are left as written.
- **Task lists**: `- [ ]` / `- [x]` items carry `tasks` on the list and are
  drawn with a disabled checkbox where the bullet was.
- **Callouts**: `> [!NOTE]`, `TIP`, `IMPORTANT`, `WARNING`, `CAUTION` — a
  quote in the kind's colour (theme tokens, so dark mode follows) with its
  kind named, text at full strength.
- **`math` fences** are display maths once closed; an open one is code while
  it streams, and a `latex` fence stays code (it is LaTeX source).

**TeX layout** (`math.js`, rewritten, with escapes for every invisible
character):

- Limits under and over `\sum`, `\prod`, `\bigcup`… and `\lim`, `\max`,
  `\operatorname*{…}` in display maths, beside them inline, as TeX does;
  `\limits` forces it; `\int` keeps them beside.
- `\overset`, `\underset`, `\stackrel`, `\overbrace`/`\underbrace` with
  their label, `\xrightarrow[below]{above}` and kin (spaced as a relation),
  `\boxed`/`\fbox`.
- `\left…\right` fences what it holds with the delimiters asked for
  (`\{`, `\langle`, `.`), stretched to the formula's height (`texHeight`, a
  number — no message text reaches a style).
- Matrices (`matrix`, `pmatrix`, `bmatrix`, `Bmatrix`, `vmatrix`, `Vmatrix`),
  `cases`, `aligned`/`align`/`split`/`gather`, `array` with its column spec:
  a CSS grid, one column per cell, aligned as the environment says, with
  stretched brackets; cells parsed on their own; nested environments kept;
  a trailing `\\` adds no row.
- Dropped: colour (`\color`, `\textcolor` — a model's colour is not
  meaning, and nothing from the message reaches a style), `\label`, `\tag`,
  spacing commands. Unknown commands are still shown as written.
- On the line: a stack's base sits on the baseline — measured in headless
  Chrome, where centring every stack had lifted `lim` and `arg max` off it.

**Verification.** A page with all of it, rendered in headless Chrome at panel
width with the real `markdown.js`, `panel.css` and `ui.css`, screenshot
checked: links, www and email, entities, the two task boxes, Note and
Warning, the `math` fence, a stretched `pmatrix` and `cases`, aligned
equations, display limits, a fenced fraction, an overbrace, a box, and the
inline forms. `markdown-more.test.js` (17 tests) covers each, parsed and
drawn; nine mutations, each caught. Root `npm test`: 1,769 total, 1,753
passing, 3 failing — the two from before and the D265 timing flake.

## D302

**The screen is kept on while aida is in use, and the Setup page can keep it
on always; otherwise only the machine is held, and only while busy.**
2026-10-08.

[D57](#d57) and the agent's own hold (`desktop/awake.js`) were `system` only,
on purpose; [D292](#d292) added `display` for an open panel. Closing the panel
let the screen sleep under a turn that was still running, which is not what
"keep it awake while it works" means to the person watching it.

| When | Held at | By |
| --- | --- | --- |
| The panel is open | display | the extension (`chrome.power`, D292) |
| A chat turn is running — panel, web panel, API or scheduled prompt — after its first 15 s | display | the agent |
| A scheduled command is waiting for Allow | display | the agent |
| "Always keep the display on" is ticked on Setup | display | the extension |
| A long Flow run, a turn parked on an unread approval | system | either |
| Nothing | none | — |

**The agent's hold has levels.** `createKeepAwake` keeps a map of holder →
`system` | `display` and runs one process at the strongest: `caffeinate -s` or
`-d -s` on macOS, `SetThreadExecutionState` with or without
`ES_DISPLAY_REQUIRED` on Windows (`windowsScript(level)`; `WINDOWS_SCRIPT` is
still the system one), `systemd-inhibit --what=idle:sleep` on Linux, where idle
covers the screen already. A level change kills the process and starts one at
the new level. The old process exits *after* `kill()` returns, by signal, so
each child's handlers check it is still the current one — without that the
late exit read as the new hold lost.

**Turns ask for display** at the 15 s mark, as they asked for system before: a
quick question never touches power, and no screen sleeps inside 15 s. A turn
parked on an approval nobody is reading (`reconsiderPause`) drops to `system` —
a screen lit all night for a question nobody is there to answer is the
intrusion D57 refused — and goes back to `display` when a reader returns.
Scheduled and API turns are turns, so they are covered by the same rule, with
or without Chrome.

**A scheduled command's approval** holds `display` under
`task:<taskId>:<jobId>` from the moment it asks until it is answered or times
out, then gives it back.

**The setting** is `keepDisplayOn` in the extension's storage, with no expiry:
`settle` in `power.js` asks for `display` when it is set, whatever else holds.
The Setup page applies it itself (`setKeepDisplayOn`; an extension page has
`chrome.power` too), and every worker start and keepalive alarm re-asserts it.
It lives in Chrome, so it holds only while Chrome runs; turns are the agent's
and do not need Chrome.

Tests: `keep-awake.test.js` (+4) — each platform's display form; the strongest
level held, restarted on a change and back down on release; a replaced process
exiting late not read as a lost hold; a turn held at display after 15 s, system
when parked, display when read again. `power.test.js` (+3) — the setting over a
run's hold and a closed panel, restored by the worker, unticked back to the run
or to a release; the Setup page's box. `scheduler-command.test.js` (+1) —
display while the Allow waits, released after; the kit's keep-awake is a
recorder, so no test starts a real `caffeinate`. 5 mutations, all caught (the
late-exit one only after its test was added).

Root `npm test`: 1,785 total, 1,770 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D303

**Overview shows Now and Agents above "Sent to the model": this
conversation's turn as the agent has it, each subagent call it has out, and
the agents it can ask.** 2026-10-08.

Overview showed only the request the next send would make. A conversation
mid-turn, or one with a subagent working for it, looked exactly like an idle
one there.

**Now** is read from the agent's turn list (`MSG.TURNS`), the newest running
or parked turn of this conversation — not from this page's own stream, so a
turn started on another device, by the scheduler ([D287](#d287)) or through the
API ([D293](#d293)) shows as well. It reads `Running · ‹model› · 1m 23s · round
3`, or `Parked — waiting for someone to answer`; under it the command running
now, a command waiting for Allow (in the warning colour), and one line per
subagent call from the snapshot's `agents` — `Agent #a1 Scout — writing (1,234
chars)`, `running a command`, `waiting for Allow: ‹command›`. A subagent call's
own `ask_agent` run is left out of the commands, since it has its line among
the agents. Otherwise `Idle — no turn running.`

**Agents** is `session.agents`, numbered `#a1`… by row as the Agents tab and the
tool number them ([D265](#d265)), each with the model it answers with — "its
own model" or the chosen one — and a greyed row for an attached conversation
that is gone. `None attached` when empty.

**When it is read:** whenever `refreshSentBody` runs (opening the tab,
switching conversation, a model or agents change), on an `activity` frame
while Overview is showing, and every 2 s while a turn is live — only then, so
an idle Overview asks once.

Tests: `overview-now.test.js` (7) — the markup's order; idle; a running turn's
head, its running and waiting commands, a subagent call kept out of them; a
parked turn; each subagent phase; the agents list with its own model, a chosen
one and a gone one; the refresh reading this conversation's newest live turn,
ticking only while one runs, not asking while Overview is hidden, and saying so
when the agent cannot be asked. `manage-ui.test.js`: the `activity` handler's
shape allows the added Overview line. 3 mutations, all caught.

Root `npm test`: 1,792 total, 1,777 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D304

**"Always keep the display on" ([D302](#d302)) is on by default; unticking it
is stored and kept.** 2026-10-08.

Asked for as the default. `keepDisplayOn` in the extension's storage now reads
absent as on (`displayWanted`: anything but `false`), and `setKeepDisplayOn`
stores `true` or `false` rather than removing the key — so a person who
unticks it keeps that choice, and an install that never chose holds the
display from the worker's first start. The Setup page draws the box ticked
before the stored value is read. Everything else in D302 holds: unticked, the
screen is kept on while the panel is open, a turn runs or a scheduled command
waits for Allow, and only the machine otherwise.

Tests: `power.test.js` — a fresh store holds display from the first restore and
unticking is kept and released; the other power tests start unticked
explicitly, since they are about the other holds; the box is drawn `checked`.

## D305

**The transcript magnifier makes the text larger and wraps it to the panel's
width — no line wider than the panel, nothing to pan — and its buttons sit top
left.** 2026-10-08.

[D269](#d269) zoomed each line with CSS `zoom` and held it at its 100% width
(`--log-width`), so a magnified transcript became a strip wider than the panel,
panned by dragging. Read as a font-size change that then had to be scrolled
sideways; what was wanted is larger text that still wraps.

The width hold is gone: `.log.is-zoomed > *` keeps only
`zoom: var(--log-zoom, 1)`, and an auto-width line wraps at the panel's width
in its zoomed size. `.log` already hides the horizontal axis. `measureLogWidth`,
`panLogTo`, the drag-to-pan pointer handlers and the resize observer are
removed; the one scroll the zoom makes — keeping the middle of the view in the
middle, by height — goes through `holdLogPlace`, which the auto-scroll guard
test names as the only exemption besides `readerSent`. −, +, the level button
and Ctrl/⌘ + wheel (a trackpad pinch) work as before; the level is per panel,
not saved. The buttons moved from top right to top left (`left: 6px`).

Checked in headless Chrome at 200% in a 300 px column: text 300 px wide and
wrapped onto more lines, the transcript's scroll width equal to its client
width, a code block keeping its own scroll inside the column.

Tests: `log-zoom.test.js` — no width held, nothing scrolled sideways, no pan
code; the CSS rule has `zoom` and no width or transform; the buttons top left.
`flow-ui.test.js` — the auto-scroll guard names `holdLogPlace`, called only by
the zoom.

## D306

**Claude's prompt-cache length is chosen per conversation: a 5m / 1h dropdown
beside the rung, like Codex's tier ([D281](#d281)).** 2026-10-08.

[D276](#d276) sent both breakpoints as plain `ephemeral` — five minutes, no
`ttl`, by decision. A conversation read in bursts with longer pauses missed the
cache on every return, so the length is now a choice.

**The wire.** `cacheControl(ttl)` gives `{ type: 'ephemeral' }` for five minutes
— the same bytes as before, no `ttl` — and `{ type: 'ephemeral', ttl: '1h' }`
for an hour. Both breakpoints, the end of the stable system block
(`systemBlocks(parts, ttl)`) and the request's top-level `cache_control`, take
the same length, so a longer one never follows a shorter one, which the API
does not allow. No `scope`. `describe({ cacheTtl })` reports it: Overview's
cache line reads `ephemeral 1h · end of stable system, end of request`, and
`cacheTtl` is `5m` or `1h`.

**Where it is offered.** The Claude subscription publishes
`options.cacheTtls: ['5m', '1h']`; the panel shows `#chatModelCache` only for a
provider that does. The Anthropic key adapter sends no breakpoints at all and
is unchanged.

**Stored and sent.** The session's `cacheTtl` is `null` (five minutes) or
`'1h'`; a patch of `'5m'` is kept as `null`, anything else is a 400. It is in
`metaOf` and `sessionMeta`, so a change on one device redraws the other's row.
`cacheTtlFor(session, provider)` in `routes/chat.js` sends `'1h'` only to the
conversation's **own provider** when it offers the hour — bound to the provider
rather than the model, since the length is not a property of one model — so a
subagent call answered elsewhere does not carry it. Scheduled and API turns
read the same record. Apply saves it with the model and rung; a provider
without the choice saves five minutes.

**Cost.** Writing an hour-long cache is priced higher than a five-minute one;
reading is the same. Worth it when the gaps between messages are longer than
five minutes. Not yet sent live on the subscription: whether it is accepted as
is, and counted as an hour (`cache_creation` by length in the usage), is still
to be checked.

Tests: `cache-ttl.test.js` (4) — stored, `5m` as null, a bad value refused,
carried in the meta; a turn carrying the hour to its own provider and not to
one without it; the hour not sent through another provider that offers it too;
the panel's dropdown shown only where offered, reading 1h, enabling Apply,
saved, and drawn from another device. `cache-order.test.js` (+1) — `ttl: "1h"`
on both breakpoints, `5m` sent with no ttl, Overview's line. `fast-mode` and
`session-sync` pins updated for the new field. 4 mutations, all caught (the
provider binding after its direct test was added).

Root `npm test`: 1,798 total, 1,783 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D307

**A subscription's saved model list is fetched again when a ticked model has
no entry in it, and the hand-kept fallback list is never saved.** 2026-10-08.

`gpt-6-luna` and `gpt-6.1-sol` showed no Fast switch ([D277](#d277)) though the
backend offers both at its faster tier (`additional_speed_tiers: ["fast"]` on
every Codex model, read 2026-10-08). Both were ticked, but the saved limits —
context, output ceiling and `fast`, kept beside the subscription — had no entry
for either: the list had last been saved from a fetch that did not include
them, and it is only saved when the Subs tab loads the models or at sign-in.
No entry, no `fast`, no switch, and a guessed context.

**The refresh** (`subs/refresh.js`, `ctx.subLimits`): `check()` looks at every
built, connected subscription; if a ticked model has no saved entry, it fetches
the models with the subscription's own token and saves the limits. At most once
per `REFRESH_EVERY_MS` (10 minutes) per subscription and one fetch at a time,
so a backend that keeps leaving a model out is not asked on every read. Called
at startup, after the scheduler starts, and on every `GET /providers`, not
awaited — the panel's next read shows the result.

**The fallback.** On a failed request Codex's and Claude's `fetchModels`
returned their hand-kept catalogue, with no speed tiers, as if it were the
backend's answer — and the Subs tab and sign-in saved it, which would take Fast
from every model at once. It now comes back with `fallback: true`, and neither
the refresh, nor `GET /subs/:id/models`, nor the sign-in default selection
saves it. Antigravity's fetch throws instead and is unchanged.

Not found: what saved the shorter list while those models were ticked; an
older agent asking with an older client version, which the models endpoint may
answer with fewer, fits. The refresh covers it either way.

Tests: `sub-limits-refresh.test.js` (4) — the reported case: only `gpt-6-astra`
has Fast before, all three after one `check()`; a complete list not fetched;
a list still missing a model not asked again inside ten minutes, asked once it
has passed; a fallback not saved, both adapters marking it and both route paths
guarding it; called at startup and from `/providers`. 3 mutations, all caught.

Root `npm test`: 1,802 total, 1,787 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D308

**A turn stopped from elsewhere is over for the device that started it at
once: its stream is closed when the turn is marked stopped, not when the loop
lets go.** 2026-10-08.

Reported over the WebSocket: Stop pressed on one device, and the other still
showed the turn running. `turns.stop` marks the turn stopped and emits `ended`
then `end`; every follower (`followTurn`) closes on `end`. The device that
*started* the turn reads through `runChatTurn`'s own stream, which closed only
in its `finally` — after the provider loop noticed the abort. A model still
awaiting its next chunk, or a command still running, can take a long time to
notice, and the panel clears "running" on `closed`, not on `ended`. So that
device got `ended` and then nothing.

`runChatTurn` now listens for the turn's `end`: on `stopped` it leaves the
turn and closes this stream there and then (`onStopped`, removed again in the
`finally`). Both transports' streams close idempotently, the scribe still
writes the record when the loop ends, and a clean or failed turn closes as
before — after the scribe — so nothing reads the transcript before its last
write. It covers a Stop from another device, from `POST /chat/turns/:id/stop`,
and a parent's stop of a subagent.

Tests: `ws-chat.test.js` (+1) — a PC socket starts a turn whose model stream
ignores the abort, a phone socket follows and stops it; both get `ended` with
`stopped` and `closed` within a second while the model still holds its stream
open. Failed before the fix with `["ready","start","text","ended"]`.

## D309

**Refresh — the live mark — makes this conversation's turn agree with the
agent, and reads everything else on screen again: the models, this chat's
settings, commands left behind, and the tab showing.** 2026-10-08.

The mark already revived the worker's port, poked the socket, re-asserted the
room, re-read the working dots and the conversation list, and caught the
transcript up ([D259](#d259)). It never looked at the turn drawn here, so a
turn stopped elsewhere ([D308](#d308)) or a stream that went quiet stayed
drawn as running, and a turn running on the agent that this panel was not
drawing was not picked up.

**`reconcileOpenTurn`**, from `liveTurns` as `refreshLiveTurns` just read it:
drawn and running with the same id, left alone; drawn but ended, gone, or
replaced by another turn, ended here through `endDrawnTurn` — the drawn turn's
own handle, set in `runTurn` and cleared by its `finish`, which paints what
was said, records it and finishes, without the "cut" note — then the new one,
if any, is picked up; not drawn and running, picked up (`attachLiveTurn`); a
port with no turn id yet, still being sent, left alone. A turn ended here held
the transcript still (`syncOpenSession` skips while a port is set), so the
transcript is read again after it.

**`refreshOnScreen`**, each the call opening it makes: `loadProviders` (new
models, their Fast and cache options, [D307](#d307)'s refreshed limits, and the
rows built from them); `refreshSessionSettings` (instruction, skills, tools,
memory, agents; skipped while typing in those panels); `resumeLiveRuns`
(commands finished turns left running or waiting); and the tab on screen —
Scheduler, Agents and its "used as an agent by", Overview, Skill, Tools,
Memory, or Manage's lists. `watchResumedRun` now follows a job once
(`watchingRuns`), so pressing again does not attach a second watcher and draw
its output twice. The balloon says what each step found.

Tests: `refresh-turn.test.js` (8) — the five turn cases; Refresh's order and
the second transcript read; the extra reads by view and tab, and none of a
conversation when none is open; a left-behind command followed once and let
go on its end or the worker's. `live-refresh.test.js` — the press's order now
ends with the turn and the extra reads. 6 mutations, all caught.

Root `npm test` (D308 and D309): 1,811 total, 1,795 passing, 2 failing (the
macOS `coveredByCapture` assertion; `ask-agent`'s "stopping the child alone",
which passes alone, 5 of 5), 14 skipped.

## D310

**A conversation runs one turn at a time for panels too — a send into a busy
one is refused as `busy` and taken back — and every device is told a
conversation is busy: the picker's dots move on the agent's notice, and the
fallback poll picks up a running turn.** 2026-10-08.

What a device was told about a busy conversation, before this:

| The other device is… | Told? |
| --- | --- |
| On the same conversation, on the socket | Yes: `turn_started`, picked up, `ended`/`closed` ([D308](#d308)) |
| On the same conversation, on the fallback | Half: the poll brought the lines in, but no busy state, no Stop |
| On another conversation | No: the dot waited for the next list read |
| On Manage or Overview | Yes, on `activity` |

And nothing stopped a panel's send from starting a second turn in a
conversation already running one. The scheduler, the API ([D293](#d293)) and
subagent calls already waited or said busy; a panel did not.

**The agent refuses.** `busyReason(ctx, sessionId)` in `routes/chat.js`: a turn
running or parked (`isFree`), a claim — a scheduled prompt, an API call, a
subagent call (`isClaimed`) — or a compaction. Asked by the panel's two ways
in only: `POST /chat` answers `409 { error: 'busy', detail }` before the stream
opens, the socket's `start` answers an `error` frame with `code: 'busy'`.
Headless turns are not asked; they hold the conversation themselves. An id the
agent does not have is not refused here. Nothing is written for a refused send.

**The panel takes it back.** `ask` keeps `pendingAsk` — the line's id, its
bubble, the words and any pictures spent with it — until `start`. A `busy`
error before any answer removes the empty reply and the question, puts the
words back in the box (unless something new was typed) and the pictures back
on the bar, says why in a notice, and picks up the turn that is running
(`reattachLiveTurn`). Over HTTP the refusal's `detail` now travels on
`AgentError`, so the notice reads the same on both transports.

**Every device is told.** An `activity` frame with `change: 'turn'` reads the
working turns again and redraws the picker (`refreshTurnDotsSoon`, once per
burst), so a turn starting or ending in a conversation not on screen shows at
once. On the fallback, where no frame arrives, the poll runs `pollOpenTurn`:
the dots, and a turn running in the conversation on screen that this panel is
not drawing is picked up — only one still running, since `liveTurns` also
holds lately finished turns. A turn this panel is drawing is left to its own
stream.

So for the scheduler: a scheduled prompt already queued behind a running turn,
and now a panel's send behind a scheduled one is told it is busy rather than
running beside it. Several prompts due at once in one conversation run one
after another in order of their time, then of when they were added.

Tests: `chat-busy.test.js` (4) — a PC's turn held running, the phone's socket
send refused `busy` with the reason, an HTTP send `409`, neither written, and
the next send going once it is free; what counts as busy (turn, claim,
compaction) and what does not (another conversation, none, an unknown id);
the panel taking the question back, restoring words and pictures, and picking
the turn up; the activity dots and the fallback poll, which attaches only a
running turn and leaves a drawn one alone. `manage-ui.test.js`: the `activity`
handler's shape allows the added lines. 4 mutations, all caught.

Root `npm test`: 1,815 total, 1,800 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D311

**The chat API ([D293](#d293)) takes the agent's bearer token as well as the
aida password — from loopback and from the network — with no password needed,
a wrong token outside the lock, and the token deciding when both are sent.**
2026-10-08.

Asked for: a script on the agent's machine already has `.aida/token`, and
having to set and send a password as well was a step it did not need. Four
choices, each the person's:

| Question | Chosen |
| --- | --- |
| Where the token is taken | Anywhere: loopback, and the network with `"host": "0.0.0.0"` |
| Password still required first | No: the token works with none set |
| A wrong token | `401 invalid_token`, as everywhere else; never counted toward the lock |
| Both sent | The token decides; the password beside it is not checked or counted |

**In the route** (`routes/api.js`): an `Authorization: Bearer` header is read
first. Equal to `ctx.token` (`safeEqual`), the call goes on; otherwise `401
invalid_token` and an `api_token_rejected` log line, and nothing touches the
password's record — so a stale token in a loop cannot lock the web panel, and
a locked login does not stop the token. Without a bearer, the password path is
as D293 left it; its `password_not_set` and `password_required` details now
name the token as the other way in.

**On the network** (`middleware/remote.js`): [D210](#d210) refused a bearer from
another address everywhere. `/api/` is now let through before that refusal
(`isApi`), and the route checks the token itself; every other route still
answers a network bearer `403 token_not_accepted_remotely`, and only paths
under `/api/` are excepted. The cost, accepted: anyone holding the token can
use the chat API from wherever the agent is reachable — including sending a
message whose turn may run commands under the shell settings. The spec says to
keep the token secret, and how to replace it (delete `.aida/token`, restart,
pair again).

Docs: `docs/aida-api.md` — §1 and §2 rewritten for two keys (the token's
responses, the password's, the lock now saying the token still works, where
each can be used), a token form of the requests and examples, and the "not in
v1" line on keys reworded. README's Chat API section and security notes say
the same.

Tests: `chat-api.test.js` (+2) — the token with no password set, listing and
sending; a wrong token six times, `401` each, the password's count untouched
and nothing locked; both sent, the token deciding, an ignored wrong password
not counted, a wrong token not rescued by a right password; `remoteGuard`
passing a bearer to `/api/` only, and end to end from a network address the
token listing the conversations while `/sessions` stays `403`. 2 mutations,
both caught.

Root `npm test`: 1,817 total, 1,802 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D312

**A shell command that starts a localhost server no longer holds the chat turn
until the timeout. A run ends when its shell exits; `run_shell` takes
`background: true` for a command that keeps running; Stop kills the command
the turn is waiting on.** 2026-10-13.

**The bug.** A model ran a dev server and the turn sat on it, "running", with
the socket open. There were two ways in:

- **`server &`.** The runner (`shell/runner.js`) waited on `close`, and `close`
  waits for the pipes as well as the process. A server started with `&`
  inherits stdout and stderr and holds them for as long as it runs. The shell
  printed and exited in a second; the job waited the whole `commandTimeoutMs`
  (5 minutes), and the timeout's `killTree` then killed the server the command
  had set out to start. A child that left the process group (`setsid`) was
  never killed at all, and the turn never came back.
- **`npm run dev` in the foreground.** It never ends, so the turn waited the
  full 5 minutes. Stop ended the turn but not the command: `runShellTool`
  listened to the turn's signal only during approval, so the server ran on and
  kept the port until the timeout.

**Ending on `exit`.** The hidden runner now also listens for `exit`, the shell
process itself ending. After `PIPE_GRACE_MS` (500 ms) for the last output to
drain, it settles whether or not the pipes have closed, with `lingering: true`.
A normal command still ends on `close`, which comes first. Once the run has
ended, output is **read and dropped**, never left unread. A server writing log
lines into a pipe nobody empties blocks once the pipe buffer is full, and then
stops answering requests. The result tells the model that "the shell has
exited, but a process it started is still running".

**`background: true`.** This is a new optional field on `run_shell`, and the
description now says a command must finish. A background job:

- has no timeout (`timeoutMs: null`; both runners now guard against a null
  timeout, since `setTimeout(fn, null)` fires at once);
- is not killed by the output cap, only stops being kept;
- always runs hidden, never in the visible PowerShell console, which holds its
  window on "press Enter";
- is **handed back while it runs**. `jobs.awaitCommandExit` resolves on
  `RELEASE`: at least 2 s in, once the output has been quiet for 1.5 s, and
  15 s at most. It never resolves while the job waits for approval. The job is
  marked `released` and stays `running` in the registry.

The tool result then has the first output, "still running in the background as
process N", and how to stop it: `kill -- -N` (the job leads its own process
group) or `taskkill /PID N /T /F` on Windows. It is not an error. A background
command that exits before release (port in use) is reported as its exit, like
any other.

**Stop.** Once a command has started, an abort of the turn's signal now calls
`jobs.kill`. The listener is removed when the run ends or is handed back, so a
released background job outlives the turn, as intended.

**On screen and on disk.** `tool_finished` carries `background` and `pid`;
`turns.js` keeps them on the run, so the scribe writes "Running in the
background · pid N", tone ok, instead of "Exit none". The panel draws the same
line through one `runEnding(run)` helper, used both by the live
`tool_finished` and by picking up a turn snapshot. A timed-out command's result
now says it did not finish in time and points at `background`, instead of the
generic "stopped before finishing".

**Not done.** There's no list of running background jobs and no Stop button for
one in the panel; the model stops one with the command it was given. Their
output after release is not kept. Background jobs live as long as the agent
holds their pipes: an agent restart leaves them running with broken pipes.

Tests:

- `shell-background.test.js` (new, 16 tests, POSIX):
  - the runner ending on exit while `sleep 30 &` holds the pipes, with that
    child still alive;
  - later output dropped;
  - no `lingering` on a normal command;
  - a background runner not killed at the cap, while a foreground one still is;
  - a background run handed back with its pid, running, not an error, with
    the kill hint;
  - a fast failure reported as its exit;
  - no early hand-back without `background`;
  - the lingering wording;
  - Stop killing a waiting command and leaving a released one;
  - a background job outliving `commandTimeoutMs`;
  - the timeout wording;
  - the schema;
  - the turn snapshot and the scribe's record;
  - the panel's `runEnding`.
- Updated pins: `terminal.test.js` (the runner's visible branch now reads
  `!background &&`) and `tool-fold.test.js` (the snapshot pickup goes through
  `runEnding`).
- 16 mutations, all caught.

Root `npm test`: 1,850 total, 1,835 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D313

**A conversation's model may attach agents and add scheduled tasks itself,
while it answers.** Each is behind a tick on its tab, **off until ticked**, per
conversation. `add_agent` attaches an existing conversation or creates a new
one. `schedule_task` and `cancel_task` add and remove this conversation's tasks.
A command task the model adds is **saved off**: it can write one, never run one.
2026-10-13.

**Choices, as the user made them.** Plans to plan and remind, built from a
prompt:

1. The model may create a new conversation as an agent.
2. It may remove tasks.
3. It may create command tasks, but cannot execute them.
4. Both ticks are off by default.

**The ticks.** `autoAgents` and `autoTasks` sit on the session record next to
`agents` (default `false`).

- **Store:** they are patched as booleans, and both are in `metaOf`, so a tick
  moves `metaAt` and reaches other devices through `session_meta` →
  `refreshSessionSettings`.
- **Route:** `invalidPatch` refuses anything that isn't a boolean.
- **Panel:**
  - "Let the model add agents" sits under the Agents tab's head, and "Let the
    model add tasks" sits under the Scheduler's;
  - `renderAutoTicks` draws them from the record, where a missing field reads
    as off;
  - `saveAutoTick` patches the field and puts it back on a refusal.

**The tools (`chat/house-tools.js`, new).** `houseTools(ctx, session,
{ delegated, provider })` returns them in a fixed order, or none. As with
`ask_agent`, none are offered:

- to a subagent turn;
- to a model without tool support;
- to a conversation without the tick.

Tool by tool:

- **`add_agent`:**
  - **Inputs:** `conversation` is an enum of up to 30 visible conversations,
    newest first. It never includes this one or one already attached. Each is
    listed in the description with its title and instruction hint.
    Alternatively, `title` and `instruction` create a new one.
  - **A new conversation** is bound to this conversation's provider, model and
    effort, since one with no model could only ever answer `no_model`. It is
    announced as `created`.
  - **The attach** goes through `sessions.update({ agents })`. Then, as the
    PATCH route does, it flushes and announces `session_meta` and
    `activity: agents`.
  - **Answers:** `added` or `created` with its `#aN`, or `already_attached`
    (with its name), `limit`, `missing` or `refused` (itself, both inputs, or
    neither).
- **`schedule_task`:**
  - **Inputs:** `kind` (prompt; command only when the machine has a shell),
    `text`, `shell`, `when` (`at` | `every`), `at`, `cron` and `description`.
  - **`at` is local wall-clock time** (`2026-10-14T09:00`, a space, or seconds),
    read by `parseTaskTime`. A date that rolls over, such as 31 February, is
    refused; a time with `Z` or an offset is taken as written.
  - **Refused:** a past time, unlike the panel, which keeps one for a draft;
    invalid times, cron lines and `when` values; more than `TASKS_PER_TURN`
    (5) in one turn, counted per turn so a scheduled prompt cannot breed
    tasks; and the scheduler's own limits.
  - **Saved** through `scheduler.add` with `createdBy: { by: 'model',
    turnId }`. A prompt is `enabled: true`. **A command is `enabled: false`**,
    and the model is told it can't run it.
  - **The description** lists this conversation's tasks, so it doesn't add one
    twice.
- **`cancel_task`:**
  - It is offered only when there is a task.
  - `id` is an enum of this conversation's tasks, and an id from elsewhere is
    `missing`.

**The clock.** `schedule_task` needs to know the time now. A tool description
that changed every minute would put the whole cached prefix out of the
provider's cache on every turn, tools included. So the time goes in a last,
unstable system part: `Local time now: 2026-10-13 16:40 (Tuesday,
Asia/…)`. It is there only when `schedule_task` is offered.

**Mid-turn.** `runChatTurn` builds `ownTools` (`ask_agent` plus the house tools)
through the same function `composeTurn` uses. After any house call,
`rebuildOwnTools` rebuilds that part of `tools` **in place** and refreshes
`offered`:

- An agent attached in round 1 can be asked in round 2, because the
  OpenAI-compatible and Codex adapters and the `tool_use` loop read `tools` on
  every round.
- A task just added can be cancelled.
- The local adapter builds its functions once per turn, so there a new agent
  is available from the next turn.

`dispatchTool` routes a house tool only when the turn was offered it, and each
tool checks its tick again.

**On screen.** Each call emits `tool_started` (`h-<uuid>`, `name {json}`), its
JSON answer as `tool_output`, and `tool_finished` with a `note`, for example
"Added agent #a2 · Notes", "Scheduled command (off until you turn it on) ·
at …" or "Not scheduled: that time has passed". `turns.js` keeps `note`, and
the scribe writes it as the run's status instead of "Exit 0", tone by exit code.
The panel's `runEnding` draws the same line. A task the model added shows an
**Added by the model** chip in the Scheduler tab, `.task-by`. It has its own
class because `paintTaskStatus` finds the fire-time chip by `.task-chip`, and
the row-shape test caught the first version, which shared it.

**Stored.** `createdBy` is a stored task field, read back from disk, kept
across a user's edit, and null for a duplicate. Only `{ by: 'model', turnId }`
is accepted. The `/scheduler` route never passes it through, so only the agent
can mark a task as the model's.

**Moved.** `sessionMeta` now lives in `sessions/meta.js`, shared by the PATCH
route and `add_agent`. `routes/sessions.js` imports `routes/chat.js`, so the
house tools could not import the route without a cycle. `hintOf` is now
exported from `delegate.js`.

Tests:

- **`house-tools.test.js` (new, 19), through the real `/chat` route with a
  scripted model:**
  - off by default: nothing offered, no clock, and an unoffered call does
    nothing;
  - the PATCH validation and the `metaAt` move;
  - `add_agent`:
    - attaching, then `ask_agent` offered in the next round with `#a1`, and
      the meta and activity announced;
    - creating a conversation with an instruction and this one's model;
    - refusals: both inputs, neither, missing, over the limit, itself, and
      already attached;
  - `schedule_task` and `cancel_task`:
    - an `at` and an `every` task, the clock line, and `cancel_task` appearing
      and removing a task;
    - a command saved off with its shell, `next: null`;
    - a past time, an unreadable time, a bad cron line, a bad `when`, and the
      sixth task in a turn;
    - `cancel_task` not reaching another conversation;
  - the `executeTool` road;
  - subagent turns and non-tool models offered nothing;
  - `parseTaskTime` and `clockLine`;
  - `createdBy`: kept on disk, refused through the route, and kept across an
    edit;
  - the scribe's note;
  - the panel's `runEnding`, the ticks (drawn, saved, disabled without a
    conversation) and the chip.
- **`scheduler-ui.test.js` (+1):** the chip is hidden for a task the user
  added, and the fire-time chip stays its own.
- **Updated:**
  - the stored keys in `scheduler-store`;
  - the `renderAgents` and `renderScheduler` lifts, which now include the tick
    renderer;
  - `cache-ttl`, which calls `sessionMeta` instead of matching source text.
- **28 mutations, all caught.**

Root `npm test`: 1,870 total, 1,855 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D314

**Refresh fetches a subscription's model catalog from the backend again.** The
backend decides which models there are and what each holds. A model added to
the file by hand stays; a new model arrives marked "new" and unticked; a retired
one goes. When the backend can't be reached, the last list it gave stands in
for the hand-written one. 2026-10-13.

**The bug.** Codex's card listed an old catalog however often Refresh was
pressed. There were two causes:

- **Refresh never asked the backend.** Both Refresh buttons sent
  `?source=saved`, which since 9018c4f answered from `.aida/subs/<id>.json`
  alone. That was deliberate, so hand edits would show and not be written over.
  But once a list was saved, a model the backend added later could only appear
  by deleting the file.
- **The file started stale.** `autoDiscoverSub` builds a record from
  `~/.codex/auth.json` or `~/.claude/.credentials.json` when `.aida` has none.
  It wrote a hand-written model list into both `limits` (gpt-5.6-*, o1, gpt-4o…)
  and `models`. `models` is the **selection**, so retired models were ticked
  too, and the saved-file Refresh showed that snapshot for ever.

**The user's choices:** the backend decides (hand edits to a listed model are
overwritten, hand-added models are kept); new models are left unticked; the
fallback becomes the last catalog the backend returned.

**`subs/catalog.js` (new):**

- **`mergeCatalog(saved, previous, fetched)`:**
  - Listed models take the backend's `limits`. A file model that is not listed
    now **and was never in `previous`** (the last catalog) was added by hand,
    so it is kept with its saved entry. One that *was* in `previous` has been
    retired.
  - A file with no catalog yet was only ever written from backend answers, so
    all of it counts as the backend's.
  - It returns `added` and `retired`. A first answer is not news, so its
    `added` is empty.
- **`loadCatalog(ctx, id, sub, token)`:**
  - fetches, merges, and saves `limits` and `catalog: { models, at }` in one
    write (`setSubCatalog`, new in `store.js` with `subCatalog`);
  - on a fallback or an empty answer it saves nothing (D307), and answers with
    the file's saved list (`source: 'saved'`), or the adapter's built-in list
    only when there is none (`source: 'builtin'`).

**Every road to the list goes through it:**

- `GET /subs/:id/models`, for opening a card and for Refresh alike.
  `?source=saved` is still accepted and now means nothing.
- `ensureDefaultSelection`'s own fetch.
- The limits refresher (`subs/refresh.js`).

The route still lists a ticked model that has no entry, unless the backend has
just retired it. `ensureDefaultSelection` then drops the retired model from the
ticks. When every tick was retired, it ticks all models, as before. The answer
carries `source`, `added` and `retired`.

**Discovery.** The two records made from CLI files no longer carry `models` or
`limits`. The first read asks the backend and ticks the subscription's
defaults. The adapters' built-in `CODEX_MODELS` / Claude lists stay, as the
last resort.

**The card.** A new model has a "new" tag. A note line says "N new — tick to
show in Chat", "no longer offered: …" and, for a list not from the backend,
"the backend could not be reached; this is the last list it gave".

**Not changed.** Codex's catalog depends on `client_version`, the installed
Codex extension's version (README, Provider client versions). An out-of-date
extension can still be handed an older catalog; that is now said in the README.

Tests:

- **`sub-catalog.test.js` (new, 6):**
  - the merge: new models in, retired out, listed models taking the backend's
    values, and hand-added models kept;
  - no catalog yet, and a first answer not counting as news;
  - `loadCatalog` saving both, and a second answer adding and retiring models;
  - unreachable: built-in only when nothing was ever saved, otherwise the last
    list with Fast intact, nothing written, and an empty answer treated the
    same;
  - a CLI-made record with no list and no ticks.

  It runs in a throwaway `HOME`. A first draft didn't, and copied the
  developer's discovered Codex record into temp folders. Those were deleted.
- **`subs.test.js`:** the saved-file Refresh test is rewritten. Refresh asks the
  backend, the backend decides a listed model, the hand-added and hand-ticked
  models stay, and then one model is retired (and unticked) and one is new (and
  not ticked).
- **`subs-ui.test.js` (+2):** the "new" tag, the untouched tick, the note, and
  the stale note.
- **`sub-limits-refresh.test.js`:** the route pins now say the routes never
  save or fetch a list themselves.
- **15 mutations, all caught.**

Root `npm test`: 1,878 total, 1,863 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D315

**`CODEX_MODELS`, the list Codex falls back on when the backend has never
answered, is updated to the backend's current catalog.** 2026-10-13.

It was a gpt-5.6-era snapshot: gpt-5.6-sol/terra/luna/turbo, o3, o3-mini, o1,
o1-mini, gpt-4o and gpt-4o-mini, at 1,050k context. It is now the ten models
the backend last returned, in its order, read from the `limits` it wrote into
`.aida/subs/codex.json` (only the model ids and sizes were read):

- gpt-6.1-sol
- gpt-6-astra
- gpt-6-sol
- gpt-6-luna
- gpt-reserve
- gpt-5.6-sol
- gpt-5.6-terra
- gpt-5.6-luna
- gpt-5.5
- codex-auto-review

Each is 272k context and 128k out, as the backend states them.

The constant keeps its shape. It still carries no Fast flag, so the fallback
is still never saved (D307).

Only the constant changed. The other hard-coded Codex names are left as they
were:

- the `sol`/`terra`/`luna` aliases and the `gpt-5.6-turbo` default in
  `providers/codex.js`;
- `defaultModels: ['gpt-5.6-luna']` in `subs/index.js`;
- the gateway's `gpt-5.6-turbo` default.

Claude's `CLAUDE_MODELS` is unchanged.

Tests: `subs-codex-claude.test.js`'s fallback assertions now pin the current
catalog first (gpt-6.1-sol, gpt-6-astra, gpt-6-sol, gpt-6-luna), the fallback
mark, no turbo, and 272k/128k.

Root `npm test`: 1,878 total, 1,863 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.

## D316

**On a machine without the Codex VS Code extension, Refresh no longer
overwrites the saved Codex User-Agent with the built-in floor, and the floor is
now the newest captured client, 0.160.0.** 2026-10-13.

**The bug.** It was reported as "the catalog stays the same after Refresh, and
`CODEX_MODELS` doesn't show". It happened on a PC with no Codex extension,
using a `codex.json` that came from another PC.

- **Refresh re-derived the header.** The quota route calls
  `recordSubUserAgents`, which derives the header from the installed client
  and writes it into the record (D275). With nothing installed, the Codex
  deriver returned the compiled floor, `codex_vscode/0.153.0 (…) unknown`, and
  wrote it over the good header the record had (here
  `codex_vscode/0.162.0-alpha.2 …`).
- **The catalog follows that header.** `fetchModels` takes `client_version`
  from the header it sends, so the models list was asked for as a 0.153
  client. The backend picks its catalog by client version, so the answer was
  an old one or nothing, and the card fell back.
- **Claude already had this guard** (`claudeUserAgent` keeps a configured
  fallback when nothing is installed). Codex did not.

**Fix:**

- **Derive only from an install.** `DERIVERS.codex.api` derives only when
  `extensionInstalls('codex')` finds one, and otherwise returns null. Nothing
  derived means `recordSubUserAgents` writes nothing, so Refresh and sign-in
  leave the record's header alone.
- **A floor that is sent but never written.** The compiled floor moves to
  `FLOORS` in `user-agent.js`. It is step 4 of the table, used by
  `subUserAgent` only when there is no record value, no configured value and
  no install, and never written to the file.
- **A current floor.** `FALLBACK.codex` goes from 0.153.0 to 0.160.0, the
  newest client captured on the wire (2026-09-30,
  `docs/user-agent-findings.md`). A machine with no record value either asks
  as a current client.

Tests:

- **`sub-user-agent.test.js` (+2, 4 updated).** The updated tests now install
  a fake Codex extension (a `package.json` under the throwaway user home)
  wherever they are about derivation: a stated default not pinning, sign-in
  writing, Refresh re-reading. "With no install" now asserts nothing derived
  and the floor sent. The new tests are:
  - a record copied from a machine with Codex keeps its header through Refresh
    on one without it, and the models request carries
    `client_version=0.162.0-alpha.2` and that header;
  - a sign-in with no install writes no header, and sends `codex_vscode/0.160.0`.
- **`extension-version.test.js`:** the floor is 0.160.0.
- **3 mutations, all caught.**

Root `npm test`: 1,880 total, 1,865 passing, 1 failing (the macOS
`coveredByCapture` assertion), 14 skipped.
