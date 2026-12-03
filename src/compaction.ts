import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Settings = ReturnType<ExtensionAPI["getSettings"]>;

interface ModelRef {
	provider: string;
	id: string;
	contextWindow?: number;
}

/**
 * The context size at which Pi compacts automatically, when the person set one.
 *
 * Pi's built-in reserve (16,384) compacts just before the window is full; Freehand cancels that, since
 * the model manages its own context. A reserveTokens the person wrote in settings.json (globally or in
 * compaction.modelOverrides for this model) is their choice, for example compacting a 1M-token model at
 * 200k, so it is respected. Returns undefined when no such threshold applies.
 */
export function configuredThreshold(settings: Settings, model: ModelRef | undefined): number | undefined {
	const compaction = settings.compaction;
	if (!model?.contextWindow || compaction?.enabled === false) return undefined;
	const reserve = compaction?.modelOverrides?.[`${model.provider}/${model.id}`]?.reserveTokens ?? compaction?.reserveTokens;
	if (reserve === undefined) return undefined;
	return Math.max(0, model.contextWindow - reserve);
}
