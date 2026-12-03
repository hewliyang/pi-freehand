import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

/**
 * Keeps Pi's interactive chat view bounded.
 *
 * Pi's TUI shows every message since the session started and only clears it when it compacts. Freehand cancels
 * compaction, so the chat container grows without end, and every frame walks all of it: long sessions turn laggy,
 * and resuming one renders its whole history. Context edits do not shrink it either, since the chat renders session
 * entries, not the edited context.
 *
 * Pi has no API for this, so the chat container is found in the TUI tree (document container -> header, loaded
 * resources, chat) and its render is wrapped: before a frame, once the chat is over the trigger size, its oldest
 * components are dropped behind a one-line note. Trimming at render time also covers a resumed session, whose history
 * Pi adds after session_start, before its first frame. Only the view changes: the session file, the model's context
 * and /resume are untouched. If the tree is not shaped as expected, nothing is done.
 */

type Component = { render(width: number): string[]; invalidate?(): void };
type ContainerLike = Component & { children: Component[]; childLines?: { width: number; parts: string[][] } };
type TuiLike = ContainerLike & { requestRender?(force?: boolean): void };

/** Rendered lines kept after a trim, and the size that triggers one (trims come in batches, not every frame). */
const KEEP_LINES = Number(process.env.PI_FREEHAND_CHAT_LINES) || 4000;
const TRIGGER_LINES = Math.round(KEEP_LINES * 1.5);
/** Used when line counts are not known yet (before the first frame, as when a session is resumed). */
const KEEP_CHILDREN = 300;
const TRIGGER_CHILDREN = 450;
/** The newest components are always kept, whatever their size. */
const MIN_CHILDREN = 20;
const PATCHED = Symbol.for("pi-freehand.chat-trim");

const isContainer = (c: unknown): c is ContainerLike =>
	!!c && typeof c === "object" && Array.isArray((c as ContainerLike).children) && typeof (c as ContainerLike).render === "function";

class TrimNote implements Component {
	private readonly hidden: () => number;
	private readonly style: (s: string) => string;
	constructor(hidden: () => number, style: (s: string) => string) {
		this.hidden = hidden;
		this.style = style;
	}
	render(width: number): string[] {
		const n = this.hidden();
		const text = `… ${n.toLocaleString("en-US")} earlier chat item${n === 1 ? "" : "s"} hidden by freehand (view only; the session is unchanged)`;
		const max = Math.max(0, width - 2);
		return [` ${this.style(text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text)}`, ""];
	}
	invalidate(): void {}
}

export class ChatTrim {
	private note: TrimNote | undefined;
	private hidden = 0;
	private active: () => boolean = () => true;
	private style: (s: string) => string = (s) => s;
	private checkedLength = -1;

	/**
	 * Finds the chat container through the TUI handed to a widget factory (called at once, then removed) and wraps
	 * its render. Interactive mode only; call from session_start, before Pi renders a resumed session.
	 */
	attach(ctx: ExtensionContext, active: () => boolean): void {
		this.active = active;
		this.style = (s) => ctx.ui.theme.fg("dim", s);
		if (ctx.mode !== "tui") return;
		let tui: TuiLike | undefined;
		try {
			ctx.ui.setWidget("freehand-chat-trim", (t) => {
				tui = t as unknown as TuiLike;
				return { render: () => [], invalidate() {} };
			}, { placement: "belowEditor" });
			ctx.ui.setWidget("freehand-chat-trim", undefined);
		} catch {
			return;
		}
		const document = tui?.children?.[0];
		if (!isContainer(document) || document.children.length < 3) return;
		const chat = document.children[2];
		if (!isContainer(chat)) return;
		const holder = chat as ContainerLike & { [PATCHED]?: ChatTrim };
		const already = holder[PATCHED];
		holder[PATCHED] = this; // after /reload, the new extension instance takes over the wrapper
		if (already) return;
		const render = chat.render.bind(chat);
		chat.render = (width: number) => {
			try {
				holder[PATCHED]?.trim(chat);
			} catch {
				// A view optimisation must never break rendering.
			}
			return render(width);
		};
	}

	private trim(chat: ContainerLike): void {
		const children = chat.children;
		if (children.length === this.checkedLength) return; // nothing added since the last check
		this.checkedLength = children.length;
		if (!this.active()) return;
		const offset = this.note && children[0] === this.note ? 1 : 0;
		if (!offset) this.hidden = 0; // Pi rebuilt the chat (resume, tree navigation, compaction)
		const count = children.length - offset;
		if (count <= MIN_CHILDREN) return;

		let cut: number;
		const lines = chat.childLines;
		const parts = lines?.parts;
		const known = parts && lines.parts.length <= children.length ? parts : undefined;
		if (known && children.length - known.length < 50) {
			// Lines of the last frame; components added since count as one line each until the next.
			const total = known.reduce((sum, p) => sum + p.length, 0) + (children.length - known.length);
			if (total <= TRIGGER_LINES) return;
			let kept = children.length - known.length;
			let i = known.length;
			while (i > offset && (children.length - i < MIN_CHILDREN || kept + known[i - 1].length <= KEEP_LINES)) {
				kept += known[--i].length;
			}
			cut = i - offset;
		} else {
			if (count <= TRIGGER_CHILDREN) return;
			cut = count - KEEP_CHILDREN;
		}
		if (cut <= 0) return;

		this.note ??= new TrimNote(() => this.hidden, (s) => this.style(s));
		this.hidden += cut;
		children.splice(0, offset + cut, this.note);
		this.checkedLength = children.length;
	}
}
