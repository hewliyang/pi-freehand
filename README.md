# pi-freehand

[Freehand](https://github.com/microsoft/FreeHand) for [Pi](https://github.com/earendil-works/pi): a short descriptive prompt, a usage meter after each turn, and a context the model edits itself. Pi's tools stay as they are.

![A real session log: the model trims a 20,285-char tool result by editing transcript.json, and the meter reports the cache cost](docs/freehand-trace.svg)

## Install

```bash
pi install git:github.com/hewliyang/pi-freehand
```

For one session from a local clone: `pi -e ./pi-freehand`. To uninstall: `pi remove git:github.com/hewliyang/pi-freehand`.

## What it changes

- **Prompt.** Pi's preamble, tools, rules and docs sections are replaced with Freehand's ~200-word prompt. AGENTS.md, skills and cwd stay.
- **Transcript.** Before each request the context is written to `~/.pi/agent/freehand/<session-id>/transcript.json`. If the model edits it, the edit is what gets sent next.
- **Meter.** After each turn that called a tool, a hidden `custom_message` (`customType: "freehand"`) reports context size, totals, cost, elapsed time and the last request's cache use (`last request: 29% from cache, 21,315 written to it`). The first request after a transcript edit is flagged, so the model sees what the edit cost in cache writes. It is also in the footer. After a final reply it is footer-only, so the reply stays last.
- **Compaction.** Pi's threshold compaction is off. A `compaction.reserveTokens` you set is respected and shown in the meter. `/compact` and overflow recovery still work.
- **Prompt cache.** On `anthropic-messages` models, up to 2 extra breakpoints go at the ends of earlier requests whose prefix is unchanged, so an edit far back re-caches from the last unedited request, not from the system prompt.
- **TUI.** With no compaction the chat view would grow without limit, so past ~6,000 rendered lines the oldest components are dropped down to ~4,000 (`PI_FREEHAND_CHAT_LINES`). Only the view changes.

## On and off

On by default while the extension is loaded. `/freehand` toggles it for the session; `/freehand on|off|status` are explicit. The choice is stored in the session. Off restores Pi's prompt and compaction; stored edits stay. A switch mid-session reaches the model as a system-prompt patch, so switch before the first message for a clean start.

## Editing the transcript

`transcript.json` is `{"items": [...]}`, one item per model-visible message in Pi's format, each with the `id` of its session entry (`null` if Pi cannot edit it, e.g. a compaction summary).

Edits are stored as Pi `context_edit` entries, so they survive a resume and stay on their branch. That allows:

- removing items and changing an item's `content` (add an image block to a user or toolResult item to view an image);
- not new items, reordering, or other fields; these are ignored and the meter note says so.

Removing a tool call removes its result; removing a result gives the call Pi's "No result provided". The next meter line confirms the edit, e.g. `[harness] loaded your edited transcript.json (45 -> 45 items, 1 changed).` Edits made during a turn apply to the next request; edits made between turns apply to the next one and are stored at its `turn_end`.
