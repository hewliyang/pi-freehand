import { join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { CacheBreakpoints } from "./cache.ts";
import { ChatTrim } from "./chat-trim.ts";
import { configuredThreshold } from "./compaction.ts";
import { meterLine, meterStatus } from "./meter.ts";
import { freehandPrompt } from "./prompt.ts";
import { applyEdit, type Edit, EditableIds, TranscriptView } from "./transcript.ts";

const MESSAGE_TYPE = "freehand";
const STATE_TYPE = "freehand-state";

export default function freehand(pi: ExtensionAPI) {
	let view: TranscriptView | undefined;
	let pending: Edit | undefined;
	let enabled = true;
	// The next completed request is the first to carry a transcript edit; its cache write is reported.
	let editInRequest = false;
	const breakpoints = new CacheBreakpoints();
	// No compaction means Pi's chat view never clears; keep it bounded so the TUI stays responsive.
	const chatTrim = new ChatTrim();

	const transcriptPath = (ctx: ExtensionContext) =>
		join(getAgentDir(), "freehand", ctx.sessionManager.getSessionId(), "transcript.json");

	const startedAt = (ctx: ExtensionContext) => {
		const stamp = ctx.sessionManager.getHeader()?.timestamp;
		return stamp ? Date.parse(stamp) : Date.now();
	};

	const setEnabled = (on: boolean, ctx: ExtensionContext) => {
		enabled = on;
		pending = undefined;
		view?.adopt();
		ctx.ui.setStatus(MESSAGE_TYPE, on ? ctx.ui.theme.fg("dim", "freehand") : undefined);
	};

	pi.on("session_start", (_event, ctx) => {
		view = new TranscriptView(transcriptPath(ctx));
		const saved = ctx.sessionManager
			.getBranch()
			.findLast((e) => e.type === "custom" && e.customType === STATE_TYPE);
		const on = saved?.type === "custom" ? (saved.data as { enabled?: boolean })?.enabled !== false : true;
		setEnabled(on, ctx);
		chatTrim.attach(ctx, () => enabled);
	});

	pi.on("before_agent_start", (event, ctx) => {
		if (!enabled) return;
		const options = event.systemPromptOptions;
		const tools = options.selectedTools.filter((name) => !options.hiddenTools.includes(name));
		const interactive = ctx.mode === "tui" || ctx.mode === "rpc";
		options.customPrompt = freehandPrompt(transcriptPath(ctx), tools, interactive);
	});

	// Edits made between turns (by the person) apply to this request now and are stored at the next turn_end.
	pi.on("context", (event, ctx) => {
		if (!view || !enabled) return;
		const ids = new EditableIds(ctx.sessionManager.buildSessionProjection());
		const edit = view.takeEdit();
		if (edit) {
			pending = pending ? merge(pending, edit) : edit;
			editInRequest = true;
		}
		const messages: AgentMessage[] = pending ? applyEdit(event.messages, ids, pending) : event.messages;
		view.write(messages, ids);
		return pending ? { messages } : undefined;
	});

	// Edits made during the turn (through a tool) are stored before the next request, as Freehand does.
	pi.on("turn_end", (event, ctx) => {
		if (!view || !enabled) return;
		const fromTool = view.takeEdit();
		const edits = [pending, fromTool].filter((e): e is Edit => !!e);
		pending = undefined;
		const afterEdit = editInRequest;
		editInRequest = !!fromTool;
		const lines = edits.map((e) => e.note);
		for (const line of lines) ctx.ui.notify(line.replace("[harness] ", "freehand: "), "info");
		if (event.outcome === "completed") {
			const threshold = configuredThreshold(pi.getSettings(), ctx.model);
			const meter = meterLine(ctx.sessionManager.getBranch(), startedAt(ctx), ctx.model?.contextWindow, threshold, afterEdit);
			const status = meterStatus(ctx.sessionManager.getBranch(), startedAt(ctx), ctx.model?.contextWindow, threshold);
			ctx.ui.setStatus(MESSAGE_TYPE, ctx.ui.theme.fg("dim", status));
			// After a final reply, a message would follow the reply that Pi shows and prints as the answer.
			if (event.toolResults.length > 0) lines.push(meter);
		}
		if (!lines.length) return;
		const note = { type: "custom_message" as const, customType: MESSAGE_TYPE, content: lines.join("\n"), display: false };
		return { entries: [...event.entries, ...edits.flatMap((e) => e.drafts), note] };
	});

	// Anthropic: breakpoints where earlier requests ended, so an edit further back than ~20 blocks still reads the cache.
	pi.on("before_provider_request", (event, ctx) => {
		if (!enabled || ctx.model?.api !== "anthropic-messages") return;
		return breakpoints.apply(event.payload);
	});

	// The model manages its own context: no compaction at Pi's default threshold.
	// A threshold the person configured (compaction.reserveTokens, globally or per model) still applies.
	pi.on("session_before_compact", (event, ctx) => {
		if (!enabled || event.reason !== "threshold") return;
		if (configuredThreshold(pi.getSettings(), ctx.model) === undefined) return { cancel: true };
	});

	pi.registerCommand("freehand", {
		description: "Turn Freehand on or off for this session: /freehand [on|off|status]",
		getArgumentCompletions: (prefix) =>
			["on", "off", "status"].filter((v) => v.startsWith(prefix)).map((value) => ({ value, label: value })),
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			if (arg === "status") {
				const state = enabled ? "on" : "off";
				ctx.ui.notify(`freehand is ${state}; transcript: ${transcriptPath(ctx)}`, "info");
				return;
			}
			if (arg && arg !== "on" && arg !== "off") {
				ctx.ui.notify("Usage: /freehand [on|off|status]", "warning");
				return;
			}
			const on = arg ? arg === "on" : !enabled;
			setEnabled(on, ctx);
			pi.appendEntry(STATE_TYPE, { enabled: on });
			ctx.ui.notify(on ? `freehand on; transcript: ${transcriptPath(ctx)}` : "freehand off: Pi's own prompt is back", "info");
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
