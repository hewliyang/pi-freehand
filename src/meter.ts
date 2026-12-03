import type { SessionEntry } from "@earendil-works/pi-coding-agent";

interface Totals {
	turns: number;
	input: number;
	cached: number;
	output: number;
	cost: number;
	context: number;
	/** The last request's cache: tokens read from it and written to it. */
	lastRead: number;
	lastWrite: number;
}

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

function totals(branch: SessionEntry[]): Totals {
	const t: Totals = { turns: 0, input: 0, cached: 0, output: 0, cost: 0, context: 0, lastRead: 0, lastWrite: 0 };
	for (const entry of branch) {
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		const { usage: u, stopReason } = entry.message;
		if (!u || stopReason === "error" || stopReason === "aborted") continue;
		const input = u.input + u.cacheRead + u.cacheWrite;
		t.turns++;
		t.input += input;
		t.cached += u.cacheRead;
		t.output += u.output;
		t.cost += u.cost?.total ?? 0;
		if (input > 0) {
			t.context = input;
			t.lastRead = u.cacheRead;
			t.lastWrite = u.cacheWrite;
		}
	}
	return t;
}

const hit = (t: Totals) => (t.context ? Math.round((100 * t.lastRead) / t.context) : 0);

const short = (n: number) =>
	n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}k` : `${Math.round(n)}`;

/** Compact footer status: Pi's own footer already shows tokens and cost, so only what it lacks. */
export function meterStatus(
	branch: SessionEntry[],
	startedAt: number,
	contextWindow: number | undefined,
	compactAt?: number,
): string {
	const t = totals(branch);
	const limit = compactAt ?? contextWindow;
	const minutes = Math.round((Date.now() - startedAt) / 60000);
	const elapsed = minutes >= 60 ? `${Math.floor(minutes / 60)}h${minutes % 60}m` : `${minutes}m`;
	const ctxPart = `ctx ${short(t.context)}${limit ? `/${short(limit)}` : ""}`;
	const cache = t.context ? [`cache ${hit(t)}%`] : [];
	return [`freehand`, `turn ${t.turns}`, ctxPart, ...cache, elapsed].join(" · ");
}

export function meterLine(
	branch: SessionEntry[],
	startedAt: number,
	contextWindow: number | undefined,
	compactAt?: number,
	afterEdit = false,
): string {
	const t = totals(branch);
	const window =
		compactAt !== undefined
			? ` / ${fmt(compactAt)} (auto-compacts there; window ${fmt(contextWindow ?? 0)})`
			: contextWindow
				? ` / ${fmt(contextWindow)}`
				: "";
	const minutes = ((Date.now() - startedAt) / 60000).toFixed(1);
	return (
		`[harness] turn ${t.turns} | context ${fmt(t.context)}${window} tokens | total in ${fmt(t.input)} ` +
		`(cached ${fmt(t.cached)}) out ${fmt(t.output)} | $${t.cost.toFixed(2)} | ${minutes} min elapsed | ` +
		`last request: ${hit(t)}% from cache, ${fmt(t.lastWrite)} written to it` +
		(afterEdit ? " (the first request after the transcript edit, so that write is the edit's cache cost)" : "")
	);
}
