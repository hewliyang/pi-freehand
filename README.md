# pi-freehand

[Freehand](https://github.com/microsoft/FreeHand) for [Pi](https://github.com/earendil-works/pi): the model gets a short descriptive prompt, a meter after each turn, and a context it edits itself.

Pi keeps its own tools (codemode included). Only the harness changes:

| Freehand | pi-freehand |
| --- | --- |
| `prompt.md` of about 200 words, no rules | Replaces Pi's preamble, tools, rules and docs sections. Pi's AGENTS.md, skills and cwd sections stay |
| `transcript.json`: the next request's input, editable | `~/.pi/agent/freehand/<session-id>/transcript.json`, written before each request |
| An edited transcript is what gets sent next | At each `turn_end`, the edit becomes Pi `context_edit` entries |
| A meter line after each turn | A hidden `custom_message` (`customType: "freehand"`) after each turn that called a tool, and the footer status. After a final reply, it is in the footer only, so the reply stays the last message. It ends with the last request's cache hit rate and cache write, and flags the first request after a transcript edit |
| Prompt-cache breakpoints where the last requests ended (Claude) | On `anthropic-messages` models, `before_provider_request` adds up to 2 breakpoints at the ends of earlier requests whose prefix is unchanged, freeing slots from the tools and the first OAuth system block. An edit more than ~20 blocks back then re-caches from the last unedited request, not from the system prompt |
| (Pi only) | Without compaction, Pi's chat view would grow forever and every frame re-walks it, so long sessions lag. In the TUI, Freehand wraps the chat container's render and drops the oldest chat components once the view passes ~6,000 rendered lines, keeping the newest ~4,000 (`PI_FREEHAND_CHAT_LINES` sets the kept size) behind a one-line note. This also applies before the first frame of a resumed session, so its whole history is never rendered. Only the view changes: the session file, the model's context and `/resume` are untouched |
| No threshold compaction | Pi's default threshold compaction is cancelled. A `compaction.reserveTokens` you set in settings (globally or in `compaction.modelOverrides`) is respected, and the meter shows that point. `/compact` and overflow recovery still work |

## Install

```bash
pi install ./pi-freehand        # or: pi -e ./pi-freehand
```

## On and off

Freehand is on in every session while the extension is loaded.

- `/freehand` toggles it for the current session; `/freehand on`, `/freehand off` and `/freehand status` are explicit.
- The choice is stored in the session (a `freehand-state` entry), so a resumed session keeps it.
- Off restores Pi's own prompt and compaction, and stops the transcript file and the meter. Edits already stored stay.
- To turn it off everywhere, remove the extension (`pi remove ./pi-freehand`) or load it only when you want it (`pi -e ./pi-freehand`).

A switch in the middle of a session reaches the model as a system-prompt patch after the earlier prompt, as Pi does for any prompt change. For a clean start, switch before the first message or start a new session.

## The transcript file

`{"items": [...]}`, one item per model-visible message in Pi's own format (`user`, `assistant`, `toolResult`, `custom`, ...).
Each item has the `id` of its session entry; items Pi cannot edit (for example a compaction summary) have `"id": null`.

Pi stores an edit as `context_edit` entries, so it survives a resume and stays on its branch of the session tree. That limits what an edit can do:

- Removing an item and changing an item's `content` are kept. To view an image, add an image block to a user or toolResult item.
- New items, a new order, and changes to other fields are ignored, and the harness note says so.
- A tool result whose tool call was removed is removed too. A tool call whose result was removed gets Pi's "No result provided".

The model sees a note such as `[harness] loaded your edited transcript.json (14 -> 13 items, 1 changed).` with the next meter line.

An edit made through a tool during a turn applies before the next request. An edit made between turns applies to the next request and is stored at its `turn_end`.
