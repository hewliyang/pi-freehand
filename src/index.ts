import { join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { meterLine } from "./meter.ts";
import { freehandPrompt } from "./prompt.ts";
import { applyEdit, type Edit, EditableIds, TranscriptView } from "./transcript.ts";

const MESSAGE_TYPE = "freehand";

export default function freehand(pi: ExtensionAPI) {
	let view: TranscriptView | undefined;
	let pending: Edit | undefined;

	const transcriptPath = (ctx: ExtensionContext) =>
		join(getAgentDir(), "freehand", ctx.sessionManager.getSessionId(), "transcript.json");

	const startedAt = (ctx: ExtensionContext) => {
		const stamp = ctx.sessionManager.getHeader()?.timestamp;
		return stamp ? Date.parse(stamp) : Date.now();
	};

	pi.on("session_start", (_event, ctx) => {
		view = new TranscriptView(transcriptPath(ctx));
		view.adopt();
		pending = undefined;
	});

	pi.on("before_agent_start", (event, ctx) => {
		const options = event.systemPromptOptions;
		const tools = options.selectedTools.filter((name) => !options.hiddenTools.includes(name));
		const interactive = ctx.mode === "tui" || ctx.mode === "rpc";
		options.customPrompt = freehandPrompt(transcriptPath(ctx), tools, interactive);
	});

	// Edits made between turns (by the person) apply to this request now and are stored at the next turn_end.
	pi.on("context", (event, ctx) => {
		if (!view) return;
		const ids = new EditableIds(ctx.sessionManager.buildSessionProjection());
		const edit = view.takeEdit();
		if (edit) pending = pending ? merge(pending, edit) : edit;
		const messages: AgentMessage[] = pending ? applyEdit(event.messages, ids, pending) : event.messages;
		view.write(messages, ids);
		return pending ? { messages } : undefined;
	});

	// Edits made during the turn (through a tool) are stored before the next request, as Freehand does.
	pi.on("turn_end", (event, ctx) => {
		if (!view) return;
		const edits = [pending, view.takeEdit()].filter((e): e is Edit => !!e);
		pending = undefined;
		const lines = edits.map((e) => e.note);
		for (const line of lines) ctx.ui.notify(line.replace("[harness] ", "freehand: "), "info");
		if (event.outcome === "completed") {
			const meter = meterLine(ctx.sessionManager.getBranch(), startedAt(ctx), ctx.model?.contextWindow);
			ctx.ui.setStatus(MESSAGE_TYPE, meter.replace("[harness] ", ""));
			// After a final reply, a message would follow the reply that Pi shows and prints as the answer.
			if (event.toolResults.length > 0) lines.push(meter);
		}
		if (!lines.length) return;
		const note = { type: "custom_message" as const, customType: MESSAGE_TYPE, content: lines.join("\n"), display: false };
		return { entries: [...event.entries, ...edits.flatMap((e) => e.drafts), note] };
	});

	// The model manages its own context: no compaction at a fixed threshold.
	pi.on("session_before_compact", (event) => {
		if (event.reason === "threshold") return { cancel: true };
	});

	pi.registerCommand("freehand", {
		description: "Show the path of the editable transcript",
		handler: async (_args, ctx) => {
			ctx.ui.notify(`freehand transcript: ${transcriptPath(ctx)}`, "info");
		},
	});
}

function merge(a: Edit, b: Edit): Edit {
	return {
		drafts: [...a.drafts, ...b.drafts],
		note: `${a.note}\n${b.note}`,
		omitted: new Set([...a.omitted, ...b.omitted]),
		replaced: new Map([...a.replaced, ...b.replaced]),
	};
}
