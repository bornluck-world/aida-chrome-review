# aida Chat API

Version 1. Two endpoints for talking to aida conversations from a script, a
shortcut or another program:

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/conversation-list` | Lists the conversations. |
| `POST` | `/api/{chatId}/conversation` | Sends a message to one conversation and returns the reply. |

The base URL is the agent's address. By default that is
`http://127.0.0.1:8787`; the port is `port` in the agent's `config.json`.

---

## 1. Before you start

Every call needs one of two keys:

- **The agent's bearer token.** It's the token the extension pairs with,
  stored on the agent's machine in `.aida/token`. It works on its own; no
  password has to be set.
- **The aida password.** To set it, open the aida extension's **Options** page
  and set the web panel password. It must be at least 8 characters. You can't
  set it through the API or the web panel. It is the **same password as the
  web panel**, with the same lock (see §2.3).

With neither key working, calls are refused. Without a password set and
without the token, every call returns `503 password_not_set`.

## 2. Authentication

Send **one** of these headers on every request:

```
Authorization: Bearer <the contents of .aida/token>
```

```
X-Aida-Password: <the aida password>
```

There are no cookies or sessions.

**If both are sent, the token decides.** A valid token is enough, and the
password header beside it is ignored: it isn't checked and isn't counted. A
wrong token is refused even if the password beside it is right.

**Keep the token secret.** It is the agent's full credential: the extension
uses it for everything, including running commands. Anyone who has it can use
this API from any machine that can reach the agent. To replace it, delete
`.aida/token`, restart the agent and pair the extension again.

### 2.1 Bearer token responses

| Status | `error` | When |
| --- | --- | --- |
| `401` | `invalid_token` | The token is wrong. It is **not** counted toward the lock in §2.3, so a stale token in a script can't lock the web panel. |

### 2.2 Password responses

The agent checks the lock before it checks the password: once the login is
locked, every password call returns `403 login_locked`, even with the right
password.

| Status | `error` | When |
| --- | --- | --- |
| `503` | `password_not_set` | No aida password is set yet, and no token was sent. |
| `401` | `password_required` | Neither header was sent, or the password header is empty. |
| `401` | `invalid_password` | The password is wrong. `remaining` says how many more wrong tries are allowed before the lock. |
| `403` | `login_locked` | Five wrong passwords in a row have locked the login. |

A missing header is not counted as a wrong try. A correct password resets the
count of wrong tries to zero.

### 2.3 The lock

The API and the web panel's login share the same count of wrong passwords. After
**five wrong passwords in a row**, from either place, the login locks:

- The API and the web panel both refuse every password, including the right
  one. The bearer token still works on the API.
- Waiting doesn't unlock it, and neither does restarting the agent.
- To unlock, set the password again, or remove it and set it again, on the
  extension's Options page.

A script with the wrong password will therefore lock the web panel too. Check the
password before putting a call in a loop.

### 2.4 Where the API can be reached

- **From the same machine (loopback):** always, with either key.
- **From other machines:** only when the agent is started with
  `"host": "0.0.0.0"`, for example over Tailscale, and then with either key.
  `/api/` is the one place the bearer token is accepted from another machine;
  every other route on the port still refuses it from the network and needs a
  web panel session.

Send requests over an encrypted link such as Tailscale, or keep them on the
same machine. The agent speaks plain HTTP, so on an open network the token or
the password travels in clear text.

Browsers can't call the API from another site. Either header triggers a CORS
preflight, and the agent never grants one.

---

## 3. `GET /api/conversation-list`

Lists every visible conversation, newest first (by `updatedAt`). Hidden
conversations are not included.

### Request

```sh
curl -s http://127.0.0.1:8787/api/conversation-list \
  -H "X-Aida-Password: $AIDA_PASSWORD"

# or with the agent's token
curl -s http://127.0.0.1:8787/api/conversation-list \
  -H "Authorization: Bearer $AIDA_TOKEN"
```

The request has no parameters and no body.

### Response `200`

```json
{
  "conversations": [
    {
      "id": "c-mg3k1x2a-7f2q",
      "title": "Release notes",
      "provider": "codex",
      "model": "gpt-5.5",
      "messageCount": 14,
      "createdAt": 1791354000000,
      "updatedAt": 1791357600000
    }
  ]
}
```

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | The conversation id, the `{chatId}` in §4. Shape: `c-<1–12 of a-z0-9>-<1–8 of a-z0-9>`. |
| `title` | string \| null | The conversation's title. |
| `provider` | string \| null | The provider its model comes from. `null` means no model is chosen, so it can't be sent to (§4, `no_model`). An id, not the panel's label: Google's Antigravity CLI is `agy` here, shown in the panel as `antigravity-agy`. |
| `model` | string \| null | The model bound to the conversation. `null` means the provider's default is used. |
| `messageCount` | number | Messages in the transcript, both questions and replies. |
| `createdAt` | number \| null | When the conversation was created, in epoch milliseconds. |
| `updatedAt` | number \| null | When it last changed, in epoch milliseconds. |

The list does not include transcripts.

---

## 4. `POST /api/{chatId}/conversation`

Sends one message into a conversation and returns the reply once the turn has
ended.

The message is handled exactly as if someone had typed it in the panel:

- It is answered by the conversation's own provider, model, effort and
  instruction.
- The model sees the conversation's transcript and memory.
- The model can use the conversation's tools, under the same shell approval
  settings as a typed message.
- The question and the reply are saved in the conversation, and any open panel
  shows them as they arrive.

### Request

```sh
curl -s -X POST http://127.0.0.1:8787/api/c-mg3k1x2a-7f2q/conversation \
  -H "X-Aida-Password: $AIDA_PASSWORD" \
  -H 'Content-Type: application/json' \
  -d '{"message":"Summarise what changed today"}'
```

| Part | Value |
| --- | --- |
| Path `chatId` | A conversation id from §3. |
| Header `Content-Type` | `application/json` |
| Body `message` | Required. A non-empty string (whitespace alone is not enough), at most 100,000 characters. |

The body has no other fields in v1. The API does not take a model override,
attachments, or a system prompt.

### Response `200`: the turn ended

```json
{
  "status": "done",
  "conversation": { "id": "c-mg3k1x2a-7f2q", "title": "Release notes" },
  "provider": "codex",
  "model": "gpt-5.5",
  "turnId": "n-…",
  "reply": "Today: …"
}
```

| Field | Type | Meaning |
| --- | --- | --- |
| `status` | `"done"` \| `"stopped"` \| `"failed"` | `done`: the model finished. `stopped`: someone pressed Stop in a panel; `reply` holds what was written before that. `failed`: see the `502` response below. |
| `conversation` | object | The conversation's `id` and its `title` as it is now. |
| `provider`, `model` | string | Which model answered. |
| `turnId` | string | The turn's id in the agent. It is useful for matching the agent's log. |
| `reply` | string | The model's final text for this turn. It doesn't include thinking, and it doesn't include the output of commands that ran. |
| `detail` | string | Present only when the turn ended with an error. |

### Response `502`: the turn failed

The body has the same shape, with `"status": "failed"`, whatever `reply` was
written, and a `detail`, for example when the provider returned an error. If the
turn could not start at all, the body is
`{ "error": "turn_failed", "detail": "…" }`.

### Errors

The authentication errors in §2.1 and §2.2 apply first. After those:

| Status | `error` | When |
| --- | --- | --- |
| `400` | `entity.parse.failed` | The body is not valid JSON. The agent reads the body before it checks the password, so this can come back even with a wrong password. |
| `400` | `invalid_conversation_id` | `chatId` doesn't have the shape of a conversation id. |
| `400` | `invalid_request` | `message` is missing, not a string, blank, or longer than 100,000 characters. `detail` says which. |
| `404` | `conversation_not_found` | No visible conversation has that id. |
| `409` | `no_model` | The conversation has no model chosen. Choose one in the panel first. |
| `409` | `model_unavailable` | The conversation's provider is not registered any more. |
| `409` | `busy` | The conversation is running a turn, being compacted, or held by a scheduled task or another conversation calling it as a subagent. |
| `502` | `turn_failed` | The turn could not be started. |

Nothing is written to the conversation when a request is refused.

---

## 5. Behaviour

### One turn at a time

A conversation runs one turn at a time. A request that arrives while it is busy
gets `409 busy` at once. The API doesn't queue it, so the caller decides whether
to wait and try again. While an API turn is running it holds the conversation:
a scheduled task that comes due waits for it, and another API call gets `busy`.

Different conversations can be called at the same time.

### The request waits for the whole turn

The response arrives only when the turn ends. A turn that runs commands or
several tool rounds can take minutes, so give the HTTP client a long enough
timeout.

If the model asks to run a command that needs approval under the shell
settings, the turn waits until someone answers **Allow** or **Deny** in a panel
with that conversation open. The HTTP request stays open until then.

### Hanging up does not stop the turn

Once a turn has started, it belongs to the agent. If the caller times out or
disconnects:

- the turn keeps running;
- the reply is still saved in the conversation;
- a later `GET /api/conversation-list` shows the new `messageCount`.

To stop a turn, use Stop in a panel.

### The same conversation everywhere

An API message is an ordinary message in the conversation's history. The panel,
the web panel, scheduled tasks and subagent calls all see it, and it is part
of the transcript the model receives on later turns.

### A dropped connection is not continued for you

In the panel, a turn that fails because the connection to the model dropped
is continued on the same model up to three times before anyone is asked
(D526). An API turn is not: it ends with `502`, `"status": "failed"` and a
`detail` such as "Could not reach the provider.", with whatever `reply` was
written. To carry on, send another message — the question again if `reply`
is empty, or "Continue from where you stopped." if it is not.

### Agents and handovers

When the conversation has agents (the panel's Agents tab), its model may hand
them work during an API turn, as in a typed one. Each hand-off goes through a
handover file the model writes first (`write_handover`), kept in the
conversation's folder under `handover/` (D525). The agent's work happens in
its own conversation; `reply` holds only this conversation's final text.

### Conversations on `agy`

A conversation whose model is Google's Antigravity CLI (`provider` `agy`) is
answered by `agy` on the agent's machine. A `message` is at most 100,000
characters, under `agy`'s own limit. The first turn after the conversation
moves to `agy` from another model sends it the conversation so far; past
150,000 characters that goes as a file `agy` reads in parts (D524), which
can add about a minute to that one turn.

### Agents waiting for one another

An API turn whose model hands a task to an agent (`ask_agent`) waits when
that agent is being compacted or working on another conversation's task,
instead of the call being refused (D528). The request is open as long as
that takes, which can be the length of the other task. Only an agent
running a turn of its own answers its caller `busy` at once. The API's own
`409 busy` for the conversation you post to is unchanged.

### Conversation ids in an endpoint's headers

An endpoint whose custom headers hold `{{ conversation.<key> }}` (D527)
sends that conversation's id on an API turn too, as it does from the panel:
`routerSessionId`, `trajectoryId`, `promptCacheKey` or `id` (the `chatId` in
the path). Nothing in the request sets them.

---

## 6. Examples

### Shell: send and print the reply

With the password, as below; or with the token, by replacing each
`-H "X-Aida-Password: $AIDA_PASSWORD"` with
`-H "Authorization: Bearer $AIDA_TOKEN"` after
`export AIDA_TOKEN="$(cat /path/to/aida-chrome/.aida/token)"`.

```sh
export AIDA_PASSWORD='…'
BASE=http://127.0.0.1:8787

ID=$(curl -s "$BASE/api/conversation-list" -H "X-Aida-Password: $AIDA_PASSWORD" \
  | jq -r '.conversations[] | select(.title=="Release notes") | .id')

curl -s -X POST "$BASE/api/$ID/conversation" \
  -H "X-Aida-Password: $AIDA_PASSWORD" -H 'Content-Type: application/json' \
  -d "$(jq -n --arg m "What's left on the checklist?" '{message:$m}')" \
  | jq -r .reply
```

### JavaScript (Node 18+)

```js
const base = 'http://127.0.0.1:8787';
const headers = { 'X-Aida-Password': process.env.AIDA_PASSWORD, 'Content-Type': 'application/json' };

const { conversations } = await (await fetch(`${base}/api/conversation-list`, { headers })).json();
const id = conversations[0].id;

for (;;) {
  const res = await fetch(`${base}/api/${id}/conversation`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ message: 'hello' }),
  });
  const body = await res.json();
  if (res.status === 409 && body.error === 'busy') {
    await new Promise((r) => setTimeout(r, 5000));
    continue;
  }
  if (!res.ok) throw new Error(`${res.status} ${body.error}: ${body.detail ?? ''}`);
  console.log(body.reply);
  break;
}
```

### Python

```python
import os, requests

base = "http://127.0.0.1:8787"
h = {"X-Aida-Password": os.environ["AIDA_PASSWORD"]}

convs = requests.get(f"{base}/api/conversation-list", headers=h).json()["conversations"]
r = requests.post(f"{base}/api/{convs[0]['id']}/conversation",
                  headers=h, json={"message": "hello"}, timeout=600)
print(r.status_code, r.json().get("reply"))
```

---

## 7. Not in v1

- Streaming the reply as it is written (SSE or WebSocket).
- Creating, renaming or deleting conversations.
- Reading a conversation's transcript.
- Choosing a model, attaching files or images, or overriding the instruction
  per message.
- Answering a command approval through the API.
- Keys of its own, separate from the aida password and the agent's token, or
  one key per caller.
