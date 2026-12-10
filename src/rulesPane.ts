import { DropdownComponent, Modal, Notice, TextComponent, setIcon } from "obsidian";
import type FolderFocusPlugin from "./main";
import type { Decision } from "./engine";
import {
	RULE_ACTION_LABEL,
	RULE_TARGET_LABEL,
	RULE_TYPE_LABEL,
	Rule,
	RuleType,
	newRuleId,
} from "./types";
import { validatePattern } from "./match";

const TYPE_OPTIONS = {
	exact: RULE_TYPE_LABEL.exact,
	prefix: RULE_TYPE_LABEL.prefix,
	glob: RULE_TYPE_LABEL.glob,
	regex: RULE_TYPE_LABEL.regex,
};

function paintAction(el: HTMLElement, action: "hide" | "show"): void {
	el.toggleClass("is-hide", action === "hide");
	el.toggleClass("is-show", action === "show");
}

/** 规则管理：新增表单在上；下面是按优先级排列、可折叠可搜索可拖动排序的列表 */
export class RulesPane {
	private ff: FolderFocusPlugin;
	private onChange?: () => void;

	private headEl: HTMLElement | null = null;
	private addEl: HTMLElement | null = null;
	private barEl: HTMLElement | null = null;
	private listEl: HTMLElement | null = null;
	private previewEl: HTMLElement | null = null;
	private addInput: TextComponent | null = null;
	private addBtn: HTMLButtonElement | null = null;
	private cleanBtn: HTMLButtonElement | null = null;
	private cleanLabelEl: HTMLElement | null = null;

	private addType: RuleType = "exact";
	private addAction: "hide" | "show" = "hide";
	private addPattern = "";
	private pending: Rule | null = null;

	private editingId: string | null = null;
	private editDraft: Rule | null = null;

	private query = "";
	private lastRenderQuery = "";
	private listCollapsed = false;
	private expandedRules = new Set<string>();
	private dragId: string | null = null;
	private dragBlocked = false;
	private suppressClick = false;
	/** 设置页把标题放在分组框外时，折叠需要连同整个框一起收起 */
	private bodyEl: HTMLElement | null = null;

	constructor(plugin: FolderFocusPlugin, onChange?: () => void) {
		this.ff = plugin;
		this.onChange = onChange;
	}

	mount(parent: HTMLElement, opts: { head?: boolean; headEl?: HTMLElement } = {}): void {
		const headEl =
			opts.headEl ??
			(opts.head !== false ? parent.createDiv({ cls: "ff-group-head ff-rules-head" }) : null);
		if (headEl) {
			this.headEl = headEl;
			headEl.setAttribute(
				"aria-label",
				"同一个文件被多条规则命中时，只采用列表最靠上的那条；拖动左侧把手可调整顺序"
			);
			headEl.onclick = () => {
				this.listCollapsed = !this.listCollapsed;
				this.renderRules();
			};
		}
		if (opts.headEl) this.bodyEl = parent;

		this.addEl = this.renderAddForm(parent);

		this.barEl = parent.createDiv({ cls: "ff-rule-bar" });
		const searchWrap = this.barEl.createDiv({ cls: "ff-search" });
		setIcon(searchWrap.createSpan({ cls: "ff-search-icon" }), "search");
		const input = searchWrap.createEl("input", {
			type: "search",
			placeholder: "搜索规则（路径或作用目录）",
		});
		input.addClass("ff-search-input");
		input.oninput = () => {
			this.query = input.value.trim().toLowerCase();
			this.renderRules();
		};

		this.cleanBtn = this.barEl.createEl("button", { cls: "ff-clean-btn" });
		this.cleanBtn.type = "button";
		setIcon(this.cleanBtn.createSpan({ cls: "ff-clean-icon" }), "trash-2");
		this.cleanLabelEl = this.cleanBtn.createSpan({ cls: "ff-clean-label" });
		this.cleanBtn.onclick = () => this.confirmCleanStale();

		this.listEl = parent.createDiv({ cls: "ff-rules" });
		this.renderRules();
	}

	/* 类型下拉：套一层容器画箭头，避免主题把 select 的箭头吃掉 */
	private typeSelect(
		parent: HTMLElement,
		value: RuleType,
		onChange: (v: RuleType) => void
	): void {
		const wrap = parent.createDiv({ cls: "ff-select-wrap" });
		const dd = new DropdownComponent(wrap);
		dd.addOptions(TYPE_OPTIONS)
			.setValue(value)
			.onChange((v) => onChange(v as RuleType));
		dd.selectEl.addClass("ff-select");
	}

	/* 隐藏 / 放行：跟类型下拉同一套样式，靠文字颜色区分，不再占一整行 */
	private actionSelect(
		parent: HTMLElement,
		value: "hide" | "show",
		onChange: (v: "hide" | "show") => void
	): void {
		const wrap = parent.createDiv({ cls: "ff-select-wrap" });
		const dd = new DropdownComponent(wrap);
		dd.addOptions({ hide: RULE_ACTION_LABEL.hide, show: RULE_ACTION_LABEL.show })
			.setValue(value)
			.onChange((v) => {
				const action = v === "show" ? "show" : "hide";
				paintAction(dd.selectEl, action);
				onChange(action);
			});
		dd.selectEl.addClass("ff-select");
		dd.selectEl.addClass("ff-action-select");
		paintAction(dd.selectEl, value);
	}

	refresh(): void {
		this.renderRules();
	}

	/* ------------------------------ 规则列表 ------------------------------ */

	private renderRules(): void {
		if (!this.listEl) return;
		this.renderHead();
		// 重排/展开都会重建 DOM，先记下各层滚动位置；必须在清空之前读，否则已经归零
		const snaps = this.query === this.lastRenderQuery ? this.captureScroll() : [];
		this.listEl.empty();
		this.onChange?.();

		const all = this.ff.settings.rules;
		this.updateCleanButton(all);
		const q = this.query;
		const match = (r: Rule) =>
			!q ||
			r.pattern.toLowerCase().includes(q) ||
			(r.scope ?? "").toLowerCase().includes(q);

		// 搜索时强制展开，避免输入了却看不到结果
		const collapsed = this.listCollapsed && !q;
		this.bodyEl?.toggleClass("is-collapsed", collapsed);
		this.addEl?.toggleClass("is-collapsed", collapsed);
		this.barEl?.toggleClass("is-collapsed", collapsed);

		if (collapsed) {
			this.restoreScroll(snaps);
			this.lastRenderQuery = this.query;
			return;
		}

		// 单列表按数组顺序展示：越靠上优先级越高，跟引擎的判定顺序一致
		const rules = all.filter(match);
		if (!rules.length) {
			this.listEl.createDiv({
				cls: "ff-empty",
				text: q ? `没有匹配「${this.query}」的规则` : "还没有规则。可在文件上右键隐藏，或用上方表单新增。",
			});
			this.restoreScroll(snaps);
			this.lastRenderQuery = this.query;
			return;
		}

		const decisions = this.ff.engine.compute();
		for (const rule of rules) {
			const index = all.findIndex((r) => r.id === rule.id) + 1;
			if (this.editingId === rule.id) this.renderEditRow(rule, index);
			else this.renderRow(rule, index, decisions);
		}

		this.restoreScroll(snaps);
		this.lastRenderQuery = this.query;
	}

	private updateCleanButton(rules: Rule[]): void {
		if (!this.cleanBtn || !this.cleanLabelEl) return;
		const stale = rules.filter((r) => this.ff.isRuleStale(r)).length;
		this.cleanBtn.toggleClass("is-hidden", stale === 0);
		this.cleanBtn.disabled = stale === 0;
		this.cleanLabelEl.setText(stale ? `清理失效 ${stale}` : "清理失效");
		this.cleanBtn.title =
			stale > 0 ? `一次删除 ${stale} 条指向不存在路径的规则` : "没有失效规则";
		this.cleanBtn.setAttribute(
			"aria-label",
			stale > 0 ? `清理 ${stale} 条失效规则` : "没有失效规则"
		);
	}

	private confirmCleanStale(): void {
		const stale = this.ff.settings.rules.filter((r) => this.ff.isRuleStale(r));
		if (!stale.length) {
			new Notice("没有失效规则需要清理");
			this.renderRules();
			return;
		}

		const modal = new Modal(this.ff.app);
		modal.titleEl.setText("清理失效规则");
		modal.contentEl.createEl("p", {
			text: `有 ${stale.length} 条规则指向的路径或作用目录已不存在。清理后无法撤销。`,
		});
		const list = modal.contentEl.createDiv({ cls: "ff-clean-list" });
		for (const rule of stale.slice(0, 10)) {
			const item = list.createDiv({ cls: "ff-clean-item" });
			item.createSpan({
				cls: "ff-clean-pattern",
				text: rule.pattern || "（空规则）",
			});
			item.createSpan({
				cls: "ff-clean-meta",
				text: `${RULE_TYPE_LABEL[rule.type]} · ${RULE_ACTION_LABEL[rule.action]}`,
			});
		}
		if (stale.length > 10) {
			list.createDiv({
				cls: "ff-clean-more",
				text: `还有 ${stale.length - 10} 条未列出`,
			});
		}

		const actions = modal.contentEl.createDiv({ cls: "ff-clean-actions" });
		const cancel = actions.createEl("button", { text: "取消" });
		cancel.onclick = () => modal.close();
		const confirm = actions.createEl("button", {
			cls: "mod-warning",
			text: `清理 ${stale.length} 条`,
		});
		confirm.onclick = async () => {
			const ids = new Set(stale.map((r) => r.id));
			this.ff.settings.rules = this.ff.settings.rules.filter((r) => !ids.has(r.id));
			await this.ff.saveSettings();
			modal.close();
			new Notice(`已清理 ${stale.length} 条失效规则`);
			this.renderRules();
		};
		modal.open();
	}

	/** 规则区标题：条数和折叠状态放在这里，新增表单在它下面 */
	private renderHead(): void {
		if (!this.headEl) return;
		this.headEl.empty();
		const twisty = this.headEl.createSpan({ cls: "ff-group-twisty" });
		setIcon(twisty, this.listCollapsed && !this.query ? "chevron-right" : "chevron-down");
		this.headEl.createSpan({ cls: "ff-sec-title", text: "规则" });
		this.headEl.createSpan({
			cls: "ff-sec-count",
			text: `${this.ff.settings.rules.length} 条 · 越靠上越优先`,
		});
	}

	/** 记下列表本身和所有可滚动祖先的滚动位置 */
	private captureScroll(): Array<{ el: HTMLElement; top: number }> {
		const out: Array<{ el: HTMLElement; top: number }> = [];
		let node: HTMLElement | null = this.listEl;
		while (node) {
			if (node.scrollTop > 0) out.push({ el: node, top: node.scrollTop });
			node = node.parentElement;
		}
		return out;
	}

	private restoreScroll(snaps: Array<{ el: HTMLElement; top: number }>): void {
		if (!snaps.length) return;
		const apply = () => {
			for (const s of snaps) s.el.scrollTop = s.top;
		};
		apply();
		// DOM 重建后高度要等一帧才稳定，再补一次
		window.requestAnimationFrame(apply);
	}

	private renderRow(rule: Rule, index: number, decisions: Map<string, Decision>): void {
		if (!this.listEl) return;
		const expanded = this.expandedRules.has(rule.id);
		const row = this.listEl.createDiv({ cls: "ff-row" });
		if (!rule.enabled) row.addClass("is-off");
		if (expanded) row.addClass("is-expanded");

		const top = row.createDiv({ cls: "ff-row-top" });

		const grip = top.createSpan({ cls: "ff-row-grip" });
		setIcon(grip, "grip-vertical");
		grip.setAttribute("aria-label", "拖动调整优先级");

		const chev = top.createSpan({ cls: "ff-row-chev" });
		setIcon(chev, expanded ? "chevron-down" : "chevron-right");
		chev.setAttribute("aria-label", expanded ? "收起详情和命中清单" : "展开详情和命中清单");

		top.createSpan({ cls: "ff-row-idx", text: `${index}` });

		const toggle = top.createEl("button", { cls: "ff-row-toggle" });
		toggle.type = "button";
		const toggleIcon = toggle.createSpan({ cls: "ff-row-toggle-icon" });
		const paintToggle = () => {
			toggle.toggleClass("is-on", rule.enabled);
			setIcon(toggleIcon, rule.enabled ? "eye" : "eye-off");
			toggle.setAttribute("aria-pressed", String(rule.enabled));
			const label = rule.enabled ? "已启用，点击停用此规则" : "已停用，点击启用此规则";
			toggle.setAttribute("aria-label", label);
			toggle.title = label;
		};
		paintToggle();
		toggle.onclick = async (e) => {
			e.stopPropagation();
			rule.enabled = !rule.enabled;
			row.toggleClass("is-off", !rule.enabled);
			paintToggle();
			await this.ff.saveSettings();
		};

		const name = top.createSpan({ cls: "ff-row-name", text: rule.pattern || "（空）" });
		name.setAttribute("title", rule.pattern || "（空）");

		top.createSpan({
			cls: `ff-pill ${rule.action === "show" ? "is-show" : "is-hide"}`,
			text: RULE_ACTION_LABEL[rule.action],
		});

		const hit = this.ff.engine.countMatches(rule, decisions).hit;
		const hitEl = top.createSpan({ cls: "ff-row-hit", text: `命中 ${hit}` });
		hitEl.setAttribute("aria-label", expanded ? "收起命中的文件清单" : "展开查看命中的文件和文件夹");
		hitEl.setAttribute("title", expanded ? "收起详情" : "展开详情和命中清单");

		const beginEdit = (e: MouseEvent) => {
			e.stopPropagation();
			this.editingId = rule.id;
			this.editDraft = { ...rule };
			this.renderRules();
		};

		const actions = top.createDiv({ cls: "ff-row-actions" });

		if (this.ff.isRuleStale(rule)) {
			const warn = actions.createSpan({ cls: "ff-row-icon ff-row-warn" });
			setIcon(warn, "alert-triangle");
			warn.setAttribute("aria-label", "规则指向的路径已不存在");
			warn.setAttribute(
				"title",
				"规则指向的路径已不存在：可能是改名时未跟随，或路径已被删除。点此编辑规则"
			);
			warn.onclick = beginEdit;
		}

		const edit = actions.createSpan({ cls: "ff-row-icon" });
		setIcon(edit, "pencil");
		edit.setAttribute("aria-label", "编辑");
		edit.onclick = beginEdit;

		const del = actions.createSpan({ cls: "ff-row-icon ff-row-del" });
		setIcon(del, "x");
		del.setAttribute("aria-label", "删除");
		del.onclick = async (e) => {
			e.stopPropagation();
			this.ff.settings.rules = this.ff.settings.rules.filter((r) => r.id !== rule.id);
			await this.ff.saveSettings();
			this.renderRules();
		};

		const toggleExpand = (e: MouseEvent) => {
			e.stopPropagation();
			if (expanded) this.expandedRules.delete(rule.id);
			else this.expandedRules.add(rule.id);
			this.renderRules();
		};
		chev.onclick = toggleExpand;
		hitEl.onclick = toggleExpand;

		// 整行都能点开，但开关、图标、箭头、命中数和展开区自己处理点击
		const ownsClick = (target: EventTarget | null) => {
			const el = target as HTMLElement | null;
			return !!el?.closest(
				".ff-row-grip, .ff-row-chev, .ff-row-hit, .ff-row-icon, .ff-row-detail, .checkbox-container, input, button, label, a"
			);
		};
		row.onclick = (e) => {
			if (this.suppressClick) {
				this.suppressClick = false;
				return;
			}
			if (ownsClick(e.target)) return;
			toggleExpand(e);
		};

		if (expanded) {
			const detail = row.createDiv({ cls: "ff-row-detail" });
			detail.createSpan({ cls: "ff-chip", text: RULE_TYPE_LABEL[rule.type] });
			detail.createSpan({ cls: "ff-chip", text: RULE_TARGET_LABEL[rule.target] });
			if (rule.scope) detail.createSpan({ cls: "ff-chip", text: `只在 ${rule.scope}` });
			if (this.ff.isRuleStale(rule)) {
				detail.createSpan({ cls: "ff-chip is-warn", text: "路径不存在" });
			}

			this.renderRuleMatches(row, rule, decisions);
		}

		// 拖动排序：搜索过滤时顺序没有意义，禁用
		if (!this.query) this.enableDrag(row, rule, grip, name);
	}

	/** 规则行展开后的命中清单 */
	private renderRuleMatches(row: HTMLElement, rule: Rule, decisions: Map<string, Decision>): void {
		const res = this.ff.engine.previewMatches(rule, 50, decisions);
		const panel = row.createDiv({ cls: "ff-rule-matches" });

		if (res.hit === 0) {
			panel.createDiv({ cls: "ff-preview-more", text: "这条规则当前没有命中任何项" });
			return;
		}

		for (const it of res.items) {
			const item = panel.createDiv({ cls: "ff-preview-item" });
			const icon = item.createSpan({ cls: "ff-preview-icon" });
			setIcon(icon, it.isFolder ? "folder" : "file-text");
			const pathEl = item.createSpan({
				cls: "ff-preview-path",
				text: it.isFolder ? `${it.path}/` : it.path,
			});
			pathEl.setAttribute("title", it.path);
			item.createSpan({
				cls: `ff-preview-state${it.visible ? "" : " is-off"}`,
				text: it.visible ? "可见" : "已隐藏",
			});
		}

		if (res.hit > res.items.length) {
			panel.createDiv({
				cls: "ff-preview-more",
				text: `共 ${res.hit} 项，这里只列前 ${res.items.length} 项`,
			});
		}
	}

	private enableDrag(row: HTMLElement, rule: Rule, grip: HTMLElement, anchor: HTMLElement): void {
		// 把手和规则本体都能拖；开关、图标、箭头、命中数和展开区不触发拖动
		row.setAttribute("draggable", "true");
		grip.setAttribute("title", "拖动调整优先级；也可直接拖规则行");
		row.addEventListener("mousedown", (e) => {
			const el = e.target as HTMLElement | null;
			this.dragBlocked = !!el?.closest(
				".ff-row-detail, .ff-row-icon, .ff-row-chev, .ff-row-hit, .checkbox-container, input, button, label, a"
			);
		}, true);

		row.addEventListener("dragstart", (e) => {
			if (this.dragBlocked) {
				this.dragBlocked = false;
				e.preventDefault();
				return;
			}
			this.dragId = rule.id;
			this.suppressClick = true;
			row.addClass("is-dragging");
			if (e.dataTransfer) {
				e.dataTransfer.effectAllowed = "move";
				e.dataTransfer.setData("text/plain", rule.id);
			}
		});
		row.addEventListener("dragend", () => {
			this.dragId = null;
			this.dragBlocked = false;
			row.removeClass("is-dragging");
			// 拖完浏览器不一定会补 click；有的话吞掉，避免顺手展开
			window.setTimeout(() => {
				this.suppressClick = false;
			}, 0);
		});
		row.addEventListener("dragover", (e) => {
			if (!this.dragId || this.dragId === rule.id) return;
			e.preventDefault();
			// 展开后的行很高，落点按第一行判断，不然中点会跑到命中清单里
			const rect = anchor.getBoundingClientRect();
			const after = e.clientY > rect.top + rect.height / 2;
			row.toggleClass("drop-after", after);
			row.toggleClass("drop-before", !after);
		});
		row.addEventListener("dragleave", () => {
			row.removeClass("drop-after");
			row.removeClass("drop-before");
		});
		row.addEventListener("drop", (e) => {
			e.preventDefault();
			const from = this.dragId;
			const rect = anchor.getBoundingClientRect();
			const after = e.clientY > rect.top + rect.height / 2;
			row.removeClass("drop-after");
			row.removeClass("drop-before");
			if (!from || from === rule.id) return;
			void this.moveRule(from, rule.id, after);
		});
	}

	private async moveRule(fromId: string, toId: string, after: boolean): Promise<void> {
		const rules = this.ff.settings.rules;
		const from = rules.findIndex((r) => r.id === fromId);
		if (from < 0) return;
		const [moved] = rules.splice(from, 1);
		let idx = rules.findIndex((r) => r.id === toId);
		if (idx < 0) {
			rules.splice(from, 0, moved);
			return;
		}
		if (after) idx += 1;
		rules.splice(idx, 0, moved);
		await this.ff.saveSettings();
		this.renderRules();
	}

	private renderEditRow(rule: Rule, index: number): void {
		if (!this.listEl || !this.editDraft) return;
		const draft = this.editDraft;
		const row = this.listEl.createDiv({ cls: "ff-row ff-row-editing" });

		const line0 = row.createDiv({ cls: "ff-edit-line" });
		line0.createSpan({ cls: "ff-row-idx", text: `${index}` });
		line0.createSpan({ cls: "ff-sec-count", text: "编辑规则（优先级不变）" });

		const line1 = row.createDiv({ cls: "ff-edit-line" });
		this.typeSelect(line1, draft.type, (v) => {
			draft.type = v;
		});
		this.actionSelect(line1, draft.action, (v) => {
			draft.action = v;
		});

		const input = new TextComponent(line1);
		input.setValue(draft.pattern);
		input.onChange((v) => {
			draft.pattern = v;
		});
		input.inputEl.addClass("ff-edit-input");

		const line2 = row.createDiv({ cls: "ff-edit-line" });
		const scope = new TextComponent(line2);
		scope.setPlaceholder("只在某个目录内生效（可留空）");
		scope.setValue(draft.scope ?? "");
		scope.onChange((v) => {
			draft.scope = v.trim() || undefined;
		});
		scope.inputEl.addClass("ff-edit-scope");

		const btns = line2.createDiv({ cls: "ff-edit-btns" });
		const save = btns.createEl("button", { cls: "mod-cta", text: "保存" });
		save.onclick = async () => {
			const err = validatePattern(draft);
			if (err) {
				new Notice(err);
				return;
			}
			const i = this.ff.settings.rules.findIndex((r) => r.id === rule.id);
			if (i >= 0) this.ff.settings.rules[i] = draft;
			this.editingId = null;
			this.editDraft = null;
			await this.ff.saveSettings();
			this.renderRules();
		};
		const cancel = btns.createEl("button", { text: "取消" });
		cancel.onclick = () => {
			this.editingId = null;
			this.editDraft = null;
			this.renderRules();
		};
	}

	/* ------------------------------ 新增表单 ------------------------------ */

	private renderAddForm(parent: HTMLElement): HTMLElement {
		const box = parent.createDiv({ cls: "ff-add" });
		const title = box.createDiv({ cls: "ff-add-title" });
		title.createSpan({ text: "新增规则" });
		title.createSpan({ cls: "ff-add-hint", text: "置顶，优先匹配" });

		const line1 = box.createDiv({ cls: "ff-add-line" });
		this.typeSelect(line1, this.addType, (v) => {
			this.addType = v;
			this.updatePreview();
		});
		this.actionSelect(line1, this.addAction, (v) => {
			this.addAction = v;
			this.updatePreview();
		});

		const input = new TextComponent(line1);
		input.setPlaceholder("如 附件/ 或 **/99-归档/");
		input.setValue(this.addPattern);
		input.onChange((v) => {
			this.addPattern = v;
			this.schedulePreview();
		});
		input.inputEl.addClass("ff-add-input");
		this.addInput = input;

		const btn = line1.createEl("button", { cls: "mod-cta ff-add-btn", text: "添加规则" });
		btn.onclick = () => void this.addRule();
		this.addBtn = btn;

		this.previewEl = box.createDiv({
			cls: "ff-add-preview",
			text: "输入路径或通配符，下方会显示受影响的文件和文件夹。",
		});

		this.updatePreview();
		return box;
	}

	private previewTimer: number | null = null;

	private schedulePreview(): void {
		if (this.previewTimer !== null) window.clearTimeout(this.previewTimer);
		this.previewTimer = window.setTimeout(() => {
			this.previewTimer = null;
			this.updatePreview();
		}, 120);
	}

	private setPreview(text: string, isError = false): void {
		if (!this.previewEl) return;
		this.previewEl.empty();
		this.previewEl.toggleClass("is-error", isError);
		this.previewEl.createDiv({ cls: "ff-preview-msg", text });
	}

	private makeDraft(pattern: string): Rule {
		return {
			id: "draft",
			enabled: true,
			action: this.addAction,
			target: "both",
			type: this.addType,
			pattern,
			createdAt: Date.now(),
		};
	}

	private updatePreview(): void {
		this.pending = null;
		this.addBtn?.setText("添加规则");

		const pattern = this.addPattern.trim();
		if (!pattern) {
			this.setPreview("输入路径或通配符，下方会显示受影响的文件和文件夹。");
			return;
		}
		const draft = this.makeDraft(pattern);
		const err = validatePattern(draft);
		if (err) {
			this.setPreview("✗ " + err, true);
			return;
		}

		if (!this.previewEl) return;
		const res = this.ff.engine.previewMatches(draft, 20);
		this.previewEl.empty();
		this.previewEl.removeClass("is-error");

		if (res.hit === 0) {
			this.previewEl.createDiv({
				cls: "ff-preview-msg",
				text: "没有匹配到任何文件或文件夹，检查一下路径或匹配方式",
			});
			return;
		}

		const change = this.addAction === "hide" ? res.visible : res.hit - res.visible;
		const head = this.previewEl.createDiv({ cls: "ff-preview-head" });
		head.createSpan({ text: `命中 ${res.hit} 项` });
		head.createSpan({
			cls: "ff-preview-sub",
			text:
				change > 0
					? `，其中 ${change} 项会${this.addAction === "hide" ? "被隐藏" : "被显示"}`
					: "，都已经处于该状态",
		});

		const list = this.previewEl.createDiv({ cls: "ff-preview-list" });
		for (const it of res.items) {
			const changed = this.addAction === "hide" ? it.visible : !it.visible;
			const row = list.createDiv({ cls: "ff-preview-item" });
			if (!changed) row.addClass("is-same");

			const icon = row.createSpan({ cls: "ff-preview-icon" });
			setIcon(icon, it.isFolder ? "folder" : "file-text");

			const pathEl = row.createSpan({
				cls: "ff-preview-path",
				text: it.isFolder ? `${it.path}/` : it.path,
			});
			pathEl.setAttribute("title", it.path);

			const state = row.createSpan({ cls: "ff-preview-state" });
			if (changed) {
				state.setText(this.addAction === "hide" ? "将隐藏" : "将显示");
				state.addClass(this.addAction === "hide" ? "is-hide" : "is-show");
			} else {
				state.setText(this.addAction === "hide" ? "已隐藏" : "已显示");
			}
		}

		if (res.hit > res.items.length) {
			this.previewEl.createDiv({
				cls: "ff-preview-more",
				text: `共 ${res.hit} 项，这里只列前 ${res.items.length} 项`,
			});
		}
	}

	private async addRule(): Promise<void> {
		const pattern = this.addPattern.trim();
		if (!pattern) {
			this.setPreview("✗ 请先填写规则内容", true);
			return;
		}

		const draft = this.makeDraft(pattern);
		const err = validatePattern(draft);
		if (err) {
			this.setPreview("✗ " + err, true);
			return;
		}

		const { hit, visible } = this.ff.engine.countMatches(draft);

		// 正则命中过广时，第二次点击才真正保存（不弹窗）
		if (this.addType === "regex" && hit > 30 && this.pending?.pattern !== pattern) {
			this.pending = draft;
			this.setPreview(`⚠ 会命中 ${hit} 项（其中 ${visible} 项目前可见），再点一次确认`, true);
			this.addBtn?.setText("确认添加");
			return;
		}

		const dup = this.ff.settings.rules.find(
			(r) => r.action === draft.action && r.type === draft.type && r.pattern === draft.pattern
		);
		if (dup) {
			this.setPreview(`已经有同样的规则：${pattern}`, true);
			this.pending = null;
			this.addBtn?.setText("添加规则");
			return;
		}

		// 新规则放最前面，默认拿最高优先级，加完立刻生效
		this.ff.settings.rules.unshift({ ...draft, id: newRuleId(), createdAt: Date.now() });
		this.pending = null;
		this.addPattern = "";
		this.addInput?.setValue("");
		this.addBtn?.setText("添加规则");

		await this.ff.saveSettings();

		this.setPreview(`已添加「${pattern}」，命中 ${hit} 项（已置顶）`);
		this.listCollapsed = false;
		this.renderRules();
	}
}


