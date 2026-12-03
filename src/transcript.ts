import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ContextEditEntryDraft, SessionProjection } from "@earendil-works/pi-coding-agent";

type Content = unknown;

interface Known {
	id: string;
	role: string;
	content: string;
	toolCallIds: string[];
	toolCallId?: string;
}

export interface Edit {
	drafts: ContextEditEntryDraft[];
	note: string;
	omitted: Set<string>;
	replaced: Map<string, Content>;
}

const sha = (data: string) => createHash("sha256").update(data).digest("hex");
function keyOf(m: AgentMessage): string {
	const { toolCallId, timestamp } = m as { toolCallId?: string; timestamp?: number };
	return m.role === "toolResult" && toolCallId ? `toolResult|${toolCallId}` : `${m.role}|${timestamp ?? ""}`;
}

function toolCallIds(content: unknown): string[] {
	if (!Array.isArray(content)) return [];
	return content.flatMap((b) => (b && b.type === "toolCall" && typeof b.id === "string" ? [b.id] : []));
}

function validContent(role: string, content: unknown): boolean {
	const blocks = Array.isArray(content) && content.every((b) => b && typeof b === "object" && typeof b.type === "string");
	if (role === "assistant" || role === "toolResult") return blocks;
	return typeof content === "string" || blocks;
}

/** Entry ids of model-visible messages a context_edit can target; equal keys resolve in order. */
export class EditableIds {
	private readonly ids = new Map<string, string[]>();

	constructor(projection: SessionProjection) {
		for (const { sourceEntry, messages } of projection.entries) {
			if (sourceEntry.type !== "message" && sourceEntry.type !== "custom_message") continue;
			if (messages.length !== 1 || messages[0].role === "system") continue;
			const key = keyOf(messages[0]);
			this.ids.set(key, [...(this.ids.get(key) ?? []), sourceEntry.id]);
		}
	}

	resolver(): (m: AgentMessage) => string | undefined {
		const used = new Map<string, number>();
		return (m) => {
			const key = keyOf(m);
			const n = used.get(key) ?? 0;
			used.set(key, n + 1);
			return this.ids.get(key)?.[n];
		};
	}
}

export class TranscriptView {
	private hash: string | undefined;
	private known: Known[] = [];

	constructor(readonly path: string) {}

	/** Takes up a file someone wrote after the view was last written, without treating it as an edit. */
	adopt(): void {
		try {
			this.hash = sha(readFileSync(this.path, "utf8"));
		} catch {
			this.hash = undefined;
		}
	}

	write(messages: AgentMessage[], ids: EditableIds): void {
		this.known = [];
		const idOf = ids.resolver();
		const items = messages.map((m) => {
			const id = idOf(m);
			if (!id) return { id: null, ...m };
			const content = (m as { content?: unknown }).content;
			this.known.push({
				id,
				role: m.role,
				content: JSON.stringify(content),
				toolCallIds: toolCallIds(content),
				toolCallId: (m as { toolCallId?: string }).toolCallId,
			});
			return { id, ...m };
		});
		const raw = `${JSON.stringify({ items }, null, 1)}\n`;
		mkdirSync(dirname(this.path), { recursive: true });
		writeFileSync(this.path, raw);
		this.hash = sha(raw);
	}

	/** The edit made to the file since the last write, as context_edit drafts, or undefined when there is none. */
	takeEdit(): Edit | undefined {
		let raw: string;
		try {
			raw = readFileSync(this.path, "utf8");
		} catch {
			return undefined;
		}
		const hash = sha(raw);
		if (hash === this.hash) return undefined;
		this.hash = hash;
		const empty = { drafts: [], omitted: new Set<string>(), replaced: new Map<string, Content>() };
		let items: unknown;
		try {
			const data = JSON.parse(raw);
			items = Array.isArray(data) ? data : data?.items;
			if (!Array.isArray(items) || !items.every((i) => i && typeof i === "object")) {
				throw new Error('expected {"items": [ {...}, ... ]}');
			}
		} catch (error) {
			const why = error instanceof Error ? error.message : String(error);
			return { ...empty, note: `[harness] transcript.json was edited but could not be loaded (${why}); the previous transcript is used.` };
		}
		return this.diff(items as Record<string, unknown>[]);
	}

	private diff(items: Record<string, unknown>[]): Edit {
		const byId = new Map(this.known.map((k) => [k.id, k]));
		const kept = new Map<string, Record<string, unknown>>();
		const problems: string[] = [];
		let added = 0;
		let order = -1;
		let reordered = false;
		for (const item of items) {
			if (item.id === null) continue;
			const known = typeof item.id === "string" ? byId.get(item.id) : undefined;
			if (!known || kept.has(known.id)) {
				added++;
				continue;
			}
			const index = this.known.indexOf(known);
			if (index < order) reordered = true;
			order = Math.max(order, index);
			kept.set(known.id, item);
		}

		const omitted = new Set<string>();
		const replaced = new Map<string, Content>();
		const liveCalls = new Set<string>();
		for (const known of this.known) {
			const item = kept.get(known.id);
			if (!item) {
				omitted.add(known.id);
				continue;
			}
			const content = "content" in item ? item.content : undefined;
			const changed = content !== undefined && JSON.stringify(content) !== known.content;
			if (changed && !validContent(known.role, content)) {
				problems.push(`the content of item ${known.id} is not valid for a ${known.role} message and was left as it was`);
			} else if (changed) {
				replaced.set(known.id, content);
			}
			const calls = replaced.has(known.id) ? toolCallIds(content) : known.toolCallIds;
			for (const id of calls) liveCalls.add(id);
		}
		let orphans = 0;
		for (const known of this.known) {
			if (known.role !== "toolResult" || omitted.has(known.id) || liveCalls.has(known.toolCallId ?? "")) continue;
			omitted.add(known.id);
			replaced.delete(known.id);
			orphans++;
		}
		if (orphans) problems.push(`${orphans} tool result(s) whose tool call you removed were removed too`);
		if (added) problems.push(`${added} item(s) without a known id were ignored: only removing items and changing their content is kept`);
		if (reordered) problems.push("the new order of items was ignored");

		const drafts: ContextEditEntryDraft[] = [
			...[...omitted].map((id) => ({ type: "context_edit" as const, targetId: id, replacement: null })),
			...[...replaced].map(([id, content]) => ({
				type: "context_edit" as const,
				targetId: id,
				replacement: { content: content as never },
			})),
		];
		const after = this.known.length - omitted.size;
		const extra = problems.length ? `; ${problems.join("; ")}` : "";
		const note = `[harness] loaded your edited transcript.json (${this.known.length} -> ${after} items, ${replaced.size} changed${extra}).`;
		return { drafts, note, omitted, replaced };
	}
}

/** Applies an edit to messages for one request, before Pi has stored it. */
export function applyEdit(messages: AgentMessage[], ids: EditableIds, edit: Edit): AgentMessage[] {
	const idOf = ids.resolver();
	return messages.flatMap((m) => {
		const id = idOf(m);
		if (!id) return [m];
		if (edit.omitted.has(id)) return [];
		if (edit.replaced.has(id)) return [{ ...m, content: edit.replaced.get(id) } as AgentMessage];
		return [m];
	});
}
