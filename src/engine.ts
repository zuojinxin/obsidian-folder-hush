import { App, TAbstractFile, TFolder } from "obsidian";
import { Rule } from "./types";
import { buildMatcher, isUnder, Matcher } from "./match";

export type DecisionKind = "visible" | "hidden-self" | "hidden-inherited";

export interface Decision {
	kind: DecisionKind;
	/** 生效的规则（visible 时为 undefined） */
	rule?: Rule;
	/** 触发隐藏的最上层祖先路径 */
	hiddenBy?: string;
	/** 自己被规则隐藏，但后代里有被放行的项 → 不能整棵隐藏 */
	partial?: boolean;
}

interface Prepared {
	rule: Rule;
	match: Matcher;
}

export function parentPath(path: string): string {
	const i = path.lastIndexOf("/");
	return i < 0 ? "" : path.slice(0, i);
}

export class Engine {
	constructor(private app: App, private getRules: () => Rule[]) {}

	private prepare(): Prepared[] {
		const out: Prepared[] = [];
		for (const rule of this.getRules()) {
			if (!rule.enabled) continue;
			const match = buildMatcher(rule);
			if (!match) continue;
			out.push({ rule, match });
		}
		return out;
	}

	/** 全量计算：两遍（自顶向下算命中，自底向上标 partial） */
	compute(): Map<string, Decision> {
		const prepared = this.prepare();
		const decisions = new Map<string, Decision>();
		const root = this.app.vault.getRoot();

		// 同一路径被多条规则命中时，规则列表越靠上优先级越高：第一条命中的说了算
		const selfMatch = (file: TAbstractFile, isFolder: boolean): Prepared | null => {
			for (const p of prepared) {
				if (p.rule.target === "folder" && !isFolder) continue;
				if (p.rule.target === "file" && isFolder) continue;
				if (p.rule.scope && !isUnder(file.path, p.rule.scope)) continue;
				if (!p.match(file.path, isFolder)) continue;
				return p;
			}
			return null;
		};

		const walk = (file: TAbstractFile, inherited: Rule | null, hiddenRoot: string | null) => {
			const isFolder = file instanceof TFolder;
			const self = selfMatch(file, isFolder);

			let kind: DecisionKind = "visible";
			let rule: Rule | null = inherited;
			let root: string | null = hiddenRoot;

			if (self && self.rule.action === "show") {
				kind = "visible";
				rule = null;
				root = null;
			} else if (self) {
				if (inherited && inherited.id === self.rule.id) {
					kind = "hidden-inherited";
				} else {
					kind = "hidden-self";
					rule = self.rule;
					root = file.path;
				}
			} else if (inherited) {
				kind = "hidden-inherited";
			}

			decisions.set(file.path, {
				kind,
				rule: rule ?? undefined,
				hiddenBy: root ?? undefined,
			});

			if (isFolder) {
				for (const child of (file as TFolder).children) {
					walk(child, kind === "visible" ? null : rule, kind === "visible" ? null : root);
				}
			}
		};

		for (const child of root.children) walk(child, null, null);

		const post = (file: TAbstractFile): boolean => {
			let anyVisibleDesc = false;
			if (file instanceof TFolder) {
				for (const child of file.children) {
					if (post(child)) anyVisibleDesc = true;
				}
			}
			const d = decisions.get(file.path);
			if (!d) return anyVisibleDesc;
			if (d.kind !== "visible" && anyVisibleDesc) d.partial = true;
			return anyVisibleDesc || d.kind === "visible" || !!d.partial;
		};
		post(root);

		return decisions;
	}

	/** 是否真的不显示 */
	static isHidden(d: Decision | undefined): boolean {
		if (!d) return false;
		return d.kind !== "visible" && !d.partial;
	}

	/** 最上层隐藏节点（用于统计 / 清单） */
	static topLevelHidden(decisions: Map<string, Decision>): string[] {
		const out: string[] = [];
		decisions.forEach((d, path) => {
			if (!Engine.isHidden(d)) return;
			const pp = parentPath(path);
			const pd = pp ? decisions.get(pp) : undefined;
			if (pd && Engine.isHidden(pd)) return;
			out.push(path);
		});
		return out.sort();
	}

	/** dry-run：一条候选规则会命中多少项 */
	countMatches(rule: Rule, preset?: Map<string, Decision>): { hit: number; visible: number } {
		const match = buildMatcher(rule);
		if (!match) return { hit: 0, visible: 0 };
		const decisions = preset ?? this.compute();
		let hit = 0;
		let visible = 0;
		this.app.vault.getAllLoadedFiles().forEach((f) => {
			const isFolder = f instanceof TFolder;
			if (rule.target === "folder" && !isFolder) return;
			if (rule.target === "file" && isFolder) return;
			if (rule.scope && !isUnder(f.path, rule.scope)) return;
			if (!match(f.path, isFolder)) return;
			hit++;
			const d = decisions.get(f.path);
			if (!d || d.kind === "visible") visible++;
		});
		return { hit, visible };
	}

	/** dry-run 明细：命中的前 limit 项，用来在表单里直接列出文件名 */
	previewMatches(
		rule: Rule,
		limit = 20,
		preset?: Map<string, Decision>
	): {
		hit: number;
		visible: number;
		items: Array<{ path: string; isFolder: boolean; visible: boolean }>;
	} {
		const match = buildMatcher(rule);
		if (!match) return { hit: 0, visible: 0, items: [] };
		const decisions = preset ?? this.compute();
		const all: Array<{ path: string; isFolder: boolean; visible: boolean }> = [];
		this.app.vault.getAllLoadedFiles().forEach((f) => {
			const isFolder = f instanceof TFolder;
			if (rule.target === "folder" && !isFolder) return;
			if (rule.target === "file" && isFolder) return;
			if (rule.scope && !isUnder(f.path, rule.scope)) return;
			if (!match(f.path, isFolder)) return;
			const d = decisions.get(f.path);
			const visible = !d || d.kind === "visible";
			all.push({ path: f.path, isFolder, visible });
		});
		all.sort((a, b) => a.path.localeCompare(b.path, "zh"));
		const visible = all.filter((x) => x.visible).length;
		return { hit: all.length, visible, items: all.slice(0, limit) };
	}
}
