import { createHash } from "node:crypto";

/**
 * Extra Anthropic prompt-cache breakpoints where earlier requests ended.
 *
 * Pi marks the system prompt, the last tool and the last message. A cache read only finds an entry written at an
 * earlier breakpoint within about 20 content blocks of a breakpoint, so when the model edits its transcript further
 * back than that, nothing after the system prompt is found and the whole conversation is written to the cache again.
 * An entry from an earlier request that ended before the edit is still valid; a breakpoint on that request's last
 * message finds it. (Measured: an edit 26 blocks back re-cached 20k tokens with Pi's breakpoints, 9.7k with these.)
 */

const MAX_BREAKPOINTS = 4; // the API's limit per request
const EXTRA = 2; // breakpoints added at earlier request ends
const HISTORY = 16; // earlier requests remembered

type Block = { type?: string; text?: string; cache_control?: unknown; [k: string]: unknown };
type Message = { role?: string; content?: string | Block[] };
type Payload = { system?: string | Block[]; tools?: Block[]; messages?: Message[]; [k: string]: unknown };

// Pi sends the last message's string content as a text block (to mark it), and earlier ones as strings: hash both alike.
const strip = (value: unknown) =>
	JSON.stringify(value, (k, v) =>
		k === "cache_control" ? undefined : k === "content" && typeof v === "string" ? [{ type: "text", text: v }] : v,
	);

function prefixHashes(payload: Payload, messages: Message[]): string[] {
	let h = createHash("sha256").update(strip([payload.system, payload.tools, payload.model])).digest("hex");
	return messages.map((m) => (h = createHash("sha256").update(h).update(strip(m)).digest("hex")));
}

const blocks = (v: unknown): Block[] => (Array.isArray(v) ? (v as Block[]) : []);

function cacheable(m: Message): boolean {
	if (typeof m.content === "string") return m.content.length > 0;
	const last = m.content?.at(-1);
	if (!last || last.type === "thinking" || last.type === "redacted_thinking") return false;
	return !(last.type === "text" && !last.text);
}

function mark(m: Message, cacheControl: unknown): void {
	if (typeof m.content === "string") m.content = [{ type: "text", text: m.content, cache_control: cacheControl }];
	else if (m.content?.length) m.content[m.content.length - 1] = { ...m.content.at(-1), cache_control: cacheControl };
}

export class CacheBreakpoints {
	private ends: { index: number; hash: string }[] = [];

	/** The payload with breakpoints added where valid earlier requests ended, or undefined to leave it unchanged. */
	apply(payload: unknown): Payload | undefined {
		const p = payload as Payload;
		if (!p || !Array.isArray(p.messages) || p.messages.length === 0) return;
		const hashes = prefixHashes(p, p.messages);
		const last = p.messages.length - 1;
		const valid = [...new Set(this.ends.filter((e) => e.index < last && hashes[e.index] === e.hash).map((e) => e.index))]
			.sort((a, b) => b - a);
		this.ends.push({ index: last, hash: hashes[last] });
		this.ends = this.ends.slice(-HISTORY);

		const lastBlock = blocks(p.messages[last].content).at(-1);
		const cacheControl = lastBlock?.cache_control;
		if (!cacheControl) return; // caching is off, or Pi did not mark this request
		const picks = valid.filter((i) => cacheable(p.messages![i])).slice(0, EXTRA);
		if (!picks.length) return;

		const out: Payload = structuredClone(p);
		const messages = out.messages!;
		// Free slots: the system breakpoint covers the tools (they come first), and a system block that is not the last
		// one only adds an entry the last system block's entry already contains.
		const tools = blocks(out.tools);
		const system = blocks(out.system);
		const count = () =>
			[...tools, ...system, ...messages.flatMap((m) => blocks(m.content))].filter((b) => b.cache_control).length;
		const lastSystem = system.findLastIndex((b) => b.cache_control);
		const dropTools = lastSystem >= 0;
		for (const [i, b] of system.entries()) if (i !== lastSystem && b.cache_control && count() + picks.length > MAX_BREAKPOINTS) delete b.cache_control;
		for (const t of tools) if (dropTools && t.cache_control && count() + picks.length > MAX_BREAKPOINTS) delete t.cache_control;
		for (const i of picks) {
			if (count() >= MAX_BREAKPOINTS) break;
			mark(messages[i], cacheControl);
		}
		return out;
	}

	reset(): void {
		this.ends = [];
	}
}
