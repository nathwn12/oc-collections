<p align="center"><img src="assets/icon.svg" width="120" alt="oc-talk icon" /></p>
<h1 align="center">oc-talk</h1>
<p align="center"><strong>Two-way cross-session messaging for OpenCode: send an addressed synthetic note to a live session and read the reply.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/oc-talk"><img src="https://img.shields.io/npm/v/oc-talk" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/platform-any-2b3137" alt="Any platform the host runs on" />
  <img src="https://img.shields.io/badge/tools-2-brightgreen" alt="2 tools" />
  <a href="https://github.com/nathwn12/oc-collections/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="MIT licence" /></a>
</p>

## Install

Install with the official OpenCode command, then restart OpenCode:

```sh
opencode plugin add oc-talk
```

### Wire it yourself

```json
{ "plugins": ["oc-talk"] }
```

Config file: `~/.config/opencode/opencode.jsonc`.

## Use it

Send a message, then read the session:

- Call `talk_send` with `{"session":"build lane","text":"Run the tests and report failures."}`. It returns `{"id":"msg_0f3c…","sessionID":"ses_9a1…","title":"build lane","from":{"sessionID":"ses_caller","title":"dispatcher"},"replyTo":"ses_caller","delivered":true,"delivery":"steer"}`.
- Call `talk_inbox` with `{"session":"ses_caller"}`. It returns `{"sessionID":"ses_caller","messages":[…]}`.

The message enters the peer as synthetic session input: it schedules the peer, is filed in its inbox as `type: synthetic`, and never renders as a user turn. The text carries an envelope with the sender id, sender title and reply target; the same fields ride in `metadata.ocTalk`. Metadata is not guaranteed to reach the model, so the envelope lives in the text.

The plugin uses the host's `ctx.session` APIs and needs no other config; hosts without them fall back to the local OpenCode service state file. The [guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-talk/docs/GUIDE.md) covers board coordination.

## Tools

A default install registers two tools: `talk_send` and `talk_inbox`. The board pair (`talk_board`, `talk_claim`) is opt-in; see the [guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-talk/docs/GUIDE.md).

The messaging tools enforce this access matrix: a parent reads its own child or another parent, and a child reads only its own parent.

| Caller | Allowed targets |
| --- | --- |
| Parent | Its own child or any other parent |
| Child (subagent) | Its own parent only |

All other targets are refused, including siblings and another parent's child. A child never contacts other sessions directly: it asks its parent to relay. `talk_inbox` session defaults to the calling session for a parent caller; a child must name its parent explicitly.

## Requirements

- Node `^22.23.4 || ^24.22.1 || >=26.12.1`.
- OpenCode V2 host with `@opencode/plugin` >=2.3.2 <3 exposing `ctx.session` (list, get, context, synthetic). Hosts without it fall back to the local OpenCode service state file. No telemetry.
- Any platform the host runs on.

## Status

**Active** — maintained, issues welcome.

## Links

- [Issues](https://github.com/nathwn12/oc-collections/issues)
- [Releases](https://github.com/nathwn12/oc-collections/releases)
- [Guide](https://github.com/nathwn12/oc-collections/blob/main/packages/oc-talk/docs/GUIDE.md)
- [MIT licence](https://github.com/nathwn12/oc-collections/blob/main/LICENSE)
