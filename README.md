# pi-freehand

[Freehand](https://github.com/microsoft/FreeHand) for [Pi](https://github.com/earendil-works/pi): the model gets a short descriptive prompt, a meter after each turn, and a context it edits itself.

Pi keeps its own tools (codemode included). Only the harness changes:

| Freehand | pi-freehand |
| --- | --- |
| `prompt.md` of about 200 words, no rules | Replaces Pi's preamble, tools, rules and docs sections. Pi's AGENTS.md, skills and cwd sections stay |
| `transcript.json`: the next request's input, editable | `~/.pi/agent/freehand/<session-id>/transcript.json`, written before each request |
| An edited transcript is what gets sent next | At each `turn_end`, the edit becomes Pi `context_edit` entries |
| A meter line after each turn | A hidden `custom_message` (`customType: "freehand"`) after each turn that called a tool, and the footer status. After a final reply, it is in the footer only, so the reply stays the last message |
| No threshold compaction | Pi's threshold compaction is cancelled. `/compact` and overflow recovery still work |

## Install

```bash
pi install ./pi-freehand        # or: pi -e ./pi-freehand
```

`/freehand` shows the transcript path.

## The transcript file

`{"items": [...]}`, one item per model-visible message in Pi's own format (`user`, `assistant`, `toolResult`, `custom`, ...).
Each item has the `id` of its session entry; items Pi cannot edit (for example a compaction summary) have `"id": null`.

Pi stores an edit as `context_edit` entries, so it survives a resume and stays on its branch of the session tree. That limits what an edit can do:

- Removing an item and changing an item's `content` are kept. To view an image, add an image block to a user or toolResult item.
- New items, a new order, and changes to other fields are ignored, and the harness note says so.
- A tool result whose tool call was removed is removed too. A tool call whose result was removed gets Pi's "No result provided".

The model sees a note such as `[harness] loaded your edited transcript.json (14 -> 13 items, 1 changed).` with the next meter line.

An edit made through a tool during a turn applies before the next request. An edit made between turns applies to the next request and is stored at its `turn_end`.
