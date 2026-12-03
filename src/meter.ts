import type { SessionEntry } from "@earendil-works/pi-coding-agent";

interface Totals {
	turns: number;
	input: number;
	cached: number;
	output: number;
	cost: number;
	context: number;
}

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

function totals(branch: SessionEntry[]): Totals {
	const t: Totals = { turns: 0, input: 0, cached: 0, output: 0, cost: 0, context: 0 };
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
		if (input > 0) t.context = input;
	}
	return t;
}

export function meterLine(branch: SessionEntry[], startedAt: number, contextWindow: number | undefined): string {
	const t = totals(branch);
	const window = contextWindow ? ` / ${fmt(contextWindow)}` : "";
	const minutes = ((Date.now() - startedAt) / 60000).toFixed(1);
	return (
		`[harness] turn ${t.turns} | context ${fmt(t.context)}${window} tokens | total in ${fmt(t.input)} ` +
		`(cached ${fmt(t.cached)}) out ${fmt(t.output)} | $${t.cost.toFixed(2)} | ${minutes} min elapsed`
	);
}
