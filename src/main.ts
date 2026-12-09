import {
	Menu,
	Notice,
	Plugin,
	TAbstractFile,
	TFile,
	TFolder,
} from "obsidian";
import {
	DEFAULT_SETTINGS,
	FolderFocusSettings,
	RULE_TYPE_LABEL,
	Rule,
	SCHEMA_VERSION,
	newRuleId,
} from "./types";
import { Decision, Engine, parentPath } from "./engine";
import { isUnder, normalizePath } from "./match";
import { FolderFocusSettingTab } from "./settings";
import { InventoryModal } from "./inventory";

type AppWithSettings = {
	setting?: {
		activeTab?: unknown;
		open?: () => void;
		openTabById?: (id: string) => void;
	};
};

export default class FolderFocusPlugin extends Plugin {
	settings: FolderFocusSettings;
	engine: Engine;
	settingsTab!: FolderFocusSettingTab;

	decisions: Map<string, Decision> = new Map();
	revealAll = false;

	/** 用户手动「临时显示」的路径 */
	pins = new Set<string>();

	/** 因为打开了隐藏文件而临时展开的路径：跟着活动文件走，切走就释放 */
	activePins = new Set<string>();

	/** 启动时恢复的活动文件不算“用户打开”，避免重启后还被临时显示 */
	private startupActivePath: string | null = null;
	private hasNavigatedSinceLoad = false;
	private layoutReady = false;

	/** 本会话内被明确「藏起来」的路径：自动展开不得把它们顶出来 */
	manualHide = new Set<string>();

	private statusEl: HTMLElement | null = null;
	private observer: MutationObserver | null = null;
	private observedEls: HTMLElement[] = [];
	private timer: number | null = null;
	private applying = false;

	async onload() {
		await this.loadSettings();
		this.engine = new Engine(this.app, () => this.settings.rules);

		this.settingsTab = new FolderFocusSettingTab(this.app, this);
		this.addSettingTab(this.settingsTab);
		this.registerEvents();
		this.registerCommands();
		this.syncStatusBar();
		this.addRibbonIcon("eye-off", `${this.manifest.name}：隐藏清单`, () => this.openInventory());
		this.register(() => {
			this.observer?.disconnect();
			this.observer = null;
			this.observedEls = [];
		});

		this.app.workspace.onLayoutReady(() => {
			this.layoutReady = true;
			// 记录启动时恢复的笔记：它没有经过用户这次会话的“打开”动作
			this.startupActivePath = this.app.workspace.getActiveFile()?.path ?? null;
			this.attachObserver();
			this.scheduleApply(150);
		});
	}

	onunload() {
		this.observer?.disconnect();
		this.observer = null;
		this.observedEls = [];
		if (this.timer) window.clearTimeout(this.timer);
		document
			.querySelectorAll<HTMLElement>(".ff-hidden")
			.forEach((el) => el.classList.remove("ff-hidden"));
		document
			.querySelectorAll<HTMLElement>(".ff-pinned")
			.forEach((el) => el.classList.remove("ff-pinned"));
		activeDocument.querySelectorAll(".ff-badge").forEach((el) => el.remove());
	}

	/* ------------------------------ 设置 ------------------------------ */

	async loadSettings() {
		const raw = (await this.loadData()) as Partial<FolderFocusSettings> | null;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, raw ?? {});
		this.settings.ui = Object.assign({}, DEFAULT_SETTINGS.ui, raw?.ui ?? {});
		this.settings.rules = (raw?.rules ?? []).map((r) => ({
			id: r.id || newRuleId(),
			enabled: r.enabled !== false,
			action: r.action === "show" ? "show" : "hide",
			target: r.target === "folder" || r.target === "file" ? r.target : "both",
			type: r.type || "glob",
			pattern: r.pattern || "",
			scope: r.scope,
			note: r.note,
			createdAt: r.createdAt || Date.now(),
		}));

		// 同一条件重复的规则没有意义，加载时自动去重，避免计数虚高
		const seen = new Set<string>();
		this.settings.rules = this.settings.rules.filter((r) => {
			const key = [r.action, r.target, r.type, r.pattern, r.scope ?? ""].join("\u0000");
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});

		this.settings.schemaVersion = SCHEMA_VERSION;
	}

	async saveSettings() {
		await this.saveData(this.settings);
		this.apply();
	}

	/** 规则在别处（右键 / 清单）被改动时，若设置页正开着，刷新它的规则列表 */
	private refreshOpenSettings() {
		const setting = (this.app as unknown as AppWithSettings).setting;
		if (setting?.activeTab === this.settingsTab) this.settingsTab.renderRules();
	}

	/* ------------------------------ 应用 ------------------------------ */

	getExplorerContainers(): HTMLElement[] {
		const out: HTMLElement[] = [];
		for (const leaf of this.app.workspace.getLeavesOfType("file-explorer")) {
			const view = leaf.view as unknown as { containerEl?: HTMLElement };
			if (view?.containerEl) out.push(view.containerEl);
		}
		return out;
	}

	private resolveContainer(el: HTMLElement): HTMLElement | null {
		if (el.classList.contains("nav-folder") || el.classList.contains("nav-file")) return el;
		if (
			el.classList.contains("nav-folder-title") ||
			el.classList.contains("nav-file-title")
		) {
			return el.parentElement;
		}
		return el.closest(".nav-folder, .nav-file") as HTMLElement | null;
	}

	scheduleApply(delay = 50) {
		if (this.timer) window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = null;
			this.apply();
		}, delay);
	}

	/** 当前是否因为「临时显示」而看得见 */
	isPinned(path: string): boolean {
		return this.pins.has(path) || this.activePins.has(path);
	}

	apply() {
		const containers = this.getExplorerContainers();
		if (containers.length) this.attachObserver();

		if (!this.settings.enabled) {
			this.decisions = new Map();
			this.activePins.clear();
			containers.forEach((c) => this.clearContainer(c));
			this.refreshStatus();
			return;
		}

		const decisions = this.engine.compute();

		// 守卫：根级可见项不能变成 0（防止误规则把整个树藏空）
		if (!this.revealAll) {
			const root = this.app.vault.getRoot();
			let visible = 0;
			for (const child of root.children) {
				const d = decisions.get(child.path);
				if (!Engine.isHidden(d) || this.isPinned(child.path)) visible++;
			}
			if (root.children.length > 0 && visible === 0) {
				this.settings.enabled = false;
				this.saveData(this.settings).catch(() => undefined);
				this.decisions = new Map();
				this.activePins.clear();
				containers.forEach((c) => this.clearContainer(c));
				new Notice(`${this.manifest.name}：当前规则会让文件树变空，已自动停用。请检查规则。`);
				this.refreshStatus();
				return;
			}
		}

		// 自动展开只跟随当前活动文件，切走即释放
		this.recomputeActivePins(decisions);

		this.decisions = decisions;

		this.applying = true;
		try {
			for (const container of containers) this.applyToContainer(container, decisions);
		} catch (e) {
			console.error(`[${this.manifest.id}] apply failed, restoring all`, e);
			containers.forEach((c) => this.clearContainer(c));
		} finally {
			this.applying = false;
			this.refreshStatus();
		}
	}

	private clearContainer(container: HTMLElement) {
		container
			.querySelectorAll<HTMLElement>(".ff-hidden")
			.forEach((el) => el.classList.remove("ff-hidden"));
		container
			.querySelectorAll<HTMLElement>(".ff-pinned")
			.forEach((el) => el.classList.remove("ff-pinned"));
		container.querySelectorAll(".ff-badge").forEach((el) => el.remove());
	}

	private applyToContainer(container: HTMLElement, decisions: Map<string, Decision>) {
		this.clearContainer(container);
		if (!this.settings.enabled || this.revealAll) return;

		const nodes = container.querySelectorAll<HTMLElement>("[data-path]");
		nodes.forEach((el) => {
			const path = el.getAttribute("data-path");
			if (!path) return;
			const d = decisions.get(path);
			if (!Engine.isHidden(d)) return;
			const target = this.resolveContainer(el);
			if (!target) return;
			if (this.isPinned(path)) {
				// 本该隐藏，却被临时放出来 → 留个记号，别让人以为是规则没生效
				if (!target.classList.contains("ff-pinned")) target.classList.add("ff-pinned");
				return;
			}
			if (!target.classList.contains("ff-hidden")) target.classList.add("ff-hidden");
		});

		if (this.settings.ui.badges) this.renderBadges(container, decisions);
	}

	private renderBadges(container: HTMLElement, decisions: Map<string, Decision>) {
		container
			.querySelectorAll<HTMLElement>(".nav-folder-title[data-path]")
			.forEach((title) => {
				const path = title.getAttribute("data-path") || "";
				if (!path) return;
				const folder = this.app.vault.getAbstractFileByPath(path);
				if (!(folder instanceof TFolder)) return;

				let count = 0;
				let pinned = 0;
				for (const child of folder.children) {
					if (!Engine.isHidden(decisions.get(child.path))) continue;
					count++;
					if (this.isPinned(child.path)) pinned++;
				}
				if (!count) return;

				const badge = activeDocument.createElement("span");
				badge.className = "ff-badge";
				badge.setText("⋯" + count);
				badge.setAttribute(
					"aria-label",
					pinned
						? `${count} 项被规则隐藏，其中 ${pinned} 项临时显示中，点击查看`
						: `${count} 项已隐藏，点击查看`
				);
				badge.addEventListener("mousedown", (evt) => {
					evt.preventDefault();
					evt.stopPropagation();
				});
				badge.addEventListener("click", (evt) => {
					evt.preventDefault();
					evt.stopPropagation();
					this.openInventory(path);
				});
				title.appendChild(badge);
			});
	}

	private recomputeActivePins(decisions: Map<string, Decision>) {
		this.activePins.clear();
		if (!this.settings.ui.autoRevealActive) return;
		// 重启后恢复的活动笔记不自动顶出来，否则「临时显示」会跨会话残留
		if (!this.hasNavigatedSinceLoad) return;
		const file = this.app.workspace.getActiveFile();
		if (!file) return;
		if (this.isManualHidden(file.path)) return;
		const d = decisions.get(file.path);
		if (!d || d.kind === "visible") return;
		let p = file.path;
		while (p) {
			this.activePins.add(p);
			p = parentPath(p);
		}
	}

	private isManualHidden(path: string): boolean {
		for (const m of this.manualHide) {
			if (path === m || path.startsWith(m + "/")) return true;
		}
		return false;
	}

	refreshStatus() {
		if (!this.statusEl) return;
		if (!this.settings.enabled) {
			this.statusEl.setText(`${this.manifest.name}：已关闭`);
			this.statusEl.addClass("ff-status-off");
			return;
		}
		this.statusEl.removeClass("ff-status-off");
		if (this.revealAll) {
			this.statusEl.setText(`${this.manifest.name}：已临时显示全部`);
			return;
		}
		const list = Engine.topLevelHidden(this.decisions);
		const pinned = list.filter((p) => this.isPinned(p)).length;
		this.statusEl.setText(
			pinned
				? `${this.manifest.name}：已隐藏 ${list.length} 项 · ${pinned} 项临时显示`
				: `${this.manifest.name}：已隐藏 ${list.length} 项`
		);
	}

	/* ------------------------------ 交互 ------------------------------ */

	syncStatusBar() {
		if (this.settings.ui.statusBar) {
			if (!this.statusEl) this.setupStatusBar();
			else this.refreshStatus();
			return;
		}
		this.statusEl?.remove();
		this.statusEl = null;
	}

	private setupStatusBar() {
		const el = this.addStatusBarItem();
		el.addClass("ff-status");
		this.statusEl = el;
		el.addEventListener("click", (evt) => this.showStatusMenu(evt));
		this.refreshStatus();
	}

	private showStatusMenu(evt: MouseEvent) {
		const menu = new Menu();
		menu.addItem((i) =>
			i
				.setTitle(this.revealAll ? "撤销全部临时显示" : "临时显示全部")
				.setIcon(this.revealAll ? "eye-off" : "eye")
				.onClick(() => {
					this.revealAll = !this.revealAll;
					this.apply();
				})
		);
		menu.addItem((i) =>
			i
				.setTitle("隐藏清单")
				.setIcon("list")
				.onClick(() => this.openInventory())
		);
		menu.addItem((i) =>
			i
				.setTitle("规则设置")
				.setIcon("settings")
				.onClick(() => this.openSettings())
		);
		menu.showAtMouseEvent(evt);
	}

	openSettings() {
		const setting = (this.app as unknown as AppWithSettings).setting;
		setting?.open?.();
		setting?.openTabById?.(this.manifest.id);
	}

	openInventory(folderPath?: string) {
		new InventoryModal(this, folderPath).open();
	}

	/** 临时显示：本级 + 祖先链 +（目录时）全部后代 */
	pinWithAncestors(path: string) {
		this.manualHide.delete(path);
		let p = path;
		while (p) {
			this.pins.add(p);
			p = parentPath(p);
		}
		const af = this.app.vault.getAbstractFileByPath(path);
		if (af instanceof TFolder) this.pinDescendants(af);
	}

	private pinDescendants(folder: TFolder) {
		for (const child of folder.children) {
			this.pins.add(child.path);
			if (child instanceof TFolder) this.pinDescendants(child);
		}
	}

	/** 结束临时显示：重新藏回去，并阻止自动展开再把它顶出来 */
	unpinPath(path: string) {
		this.clearPinsUnder(path);
		this.manualHide.add(path);
	}

	/** 只清掉这一棵子树里的临时显示，不额外改 manualHide */
	clearTemporaryUnder(path: string) {
		this.clearPinsUnder(path);
	}

	private clearPinsUnder(path: string): number {
		let n = 0;
		const drop = (set: Set<string>) => {
			for (const p of Array.from(set)) {
				if (p === path || p.startsWith(path + "/")) {
					set.delete(p);
					n++;
				}
			}
		};
		drop(this.pins);
		drop(this.activePins);
		for (const m of Array.from(this.manualHide)) {
			if (m.startsWith(path + "/")) this.manualHide.delete(m);
		}
		return n;
	}

	getHiddenTopLevel(onlyUnder?: string): string[] {
		let list = Engine.topLevelHidden(this.decisions);
		if (onlyUnder) list = list.filter((p) => p === onlyUnder || p.startsWith(onlyUnder + "/"));
		return list;
	}

	describe(path: string): { kind: string; rule?: string; via?: string } {
		const d = this.decisions.get(path);
		if (!d) return { kind: "未计算" };
		if (d.kind === "visible") return { kind: "可见" };
		if (d.partial) return { kind: "部分隐藏（含放行项）", rule: d.rule?.pattern };
		if (d.kind === "hidden-self") {
			return { kind: "本身命中规则", rule: d.rule ? `${RULE_TYPE_LABEL[d.rule.type]} ${d.rule.pattern}` : undefined };
		}
		return { kind: "因上级隐藏", via: d.hiddenBy };
	}

	async hideFile(file: TAbstractFile) {
		if (!this.settings.enabled) {
			new Notice(`${this.manifest.name} 已关闭，请先在设置中启用`);
			return;
		}
		if (file === this.app.vault.getRoot() || file.path === "/") {
			new Notice("不能隐藏库根目录");
			return;
		}
		const isFolder = file instanceof TFolder;
		const type: Rule["type"] = "exact";
		const pattern = file.path;
		const target: Rule["target"] = isFolder ? "folder" : "file";

		// 关键：手动隐藏必须压过临时显示，否则「点了没反应」
		this.clearPinsUnder(file.path);
		this.manualHide.add(file.path);

		const existing = this.settings.rules.find(
			(r) =>
				r.action === "hide" &&
				r.type === type &&
				r.pattern === pattern &&
				r.target === target &&
				(!r.scope || isUnder(pattern, r.scope))
		);
		if (existing) {
			existing.enabled = true;
			await this.saveSettings();
			this.refreshOpenSettings();
			this.confirmHidden(file);
			return;
		}

		const rule: Rule = {
			id: newRuleId(),
			enabled: true,
			action: "hide",
			target,
			type,
			pattern,
			note: "右键创建",
			createdAt: Date.now(),
		};
		// 新规则放最前：优先级最高，点了立刻生效，而不是被上面的宽规则盖掉
		this.settings.rules.unshift(rule);
		await this.saveSettings();
		this.refreshOpenSettings();
		this.confirmHidden(file);
	}

	/** 规则存了但没藏成，要当场说清楚，而不是让用户对着目录发呆 */
	private confirmHidden(file: TAbstractFile) {
		const d = this.decisions.get(file.path);
		if (Engine.isHidden(d)) return;
		if (d?.partial) {
			new Notice(`规则已保存，但 ${file.path} 内部还有放行项，只隐藏了部分内容`);
			return;
		}
		new Notice(`规则已保存，但 ${file.path} 仍可见：被更高优先级的「放行」规则覆盖`);
	}

	async unhidePath(path: string, knownRule?: Rule) {
		// 现场重算，别拿打开菜单那一刻的旧决策做判断
		const d = this.engine.compute().get(path);
		if (!d || d.kind === "visible") {
			new Notice("这一项当前没有被隐藏");
			return;
		}
		const rule = d.rule ?? knownRule;
		if (!rule) {
			new Notice("没有找到对应的规则");
			return;
		}

		// 精确命中自己的规则可以直接停用；glob/prefix/regex 这类宽规则必须用
		// 精确「放行」覆盖，否则会把同规则命中的其他项一起放出来。
		const exactSelf =
			d.kind === "hidden-self" &&
			rule.type === "exact" &&
			normalizePath(rule.pattern).toLowerCase() === normalizePath(path).toLowerCase();
		const inherited = d.kind === "hidden-inherited";
		if (inherited || (d.kind === "hidden-self" && !exactSelf)) {
			const af = this.app.vault.getAbstractFileByPath(path);
			const isFolder = af instanceof TFolder;
			const target: Rule["target"] = isFolder ? "folder" : "file";
			const existing = this.settings.rules.find(
				(r) =>
					r.action === "show" &&
					r.type === "exact" &&
					r.pattern === path &&
					r.target === target &&
					(!r.scope || isUnder(path, r.scope))
			);
			if (existing) {
				existing.enabled = true;
				// 现有放行规则可能排在隐藏规则下面，提到最前才真的生效
				const at = this.settings.rules.indexOf(existing);
				if (at > 0) {
					this.settings.rules.splice(at, 1);
					this.settings.rules.unshift(existing);
				}
			} else {
				this.settings.rules.unshift({
					id: newRuleId(),
					enabled: true,
					action: "show",
					target,
					type: "exact",
					pattern: path,
					note: "取消隐藏",
					createdAt: Date.now(),
				});
			}
			this.manualHide.delete(path);
			this.clearPinsUnder(path);
			await this.saveSettings();
			this.refreshOpenSettings();
			const name = path.split("/").pop() || path;
			new Notice(
				`已取消隐藏「${name}」：只放行${isFolder ? "该目录及其内容" : "这一项"}，${
					inherited ? "上级隐藏规则保持不变" : "原隐藏规则继续作用于其他项"
				}`
			);
			return;
		}

		rule.enabled = false;
		this.manualHide.delete(path);
		this.clearPinsUnder(path);
		await this.saveSettings();
		this.refreshOpenSettings();
	}

	/* ------------------------------ 事件 ------------------------------ */

	private registerEvents() {
		this.registerEvent(this.app.workspace.on("layout-change", () => this.scheduleApply()));
		this.registerEvent(
			this.app.workspace.on("file-open", (file) => {
				if (this.layoutReady && file && file.path !== this.startupActivePath) {
					this.hasNavigatedSinceLoad = true;
				}
				if (!file || !this.settings.ui.autoRevealActive) return;
				// 只有「隐藏状态可能变化」时才重算，避免每次点开笔记都全树重算
				const d = this.decisions.get(file.path);
				const targetHidden = !!d && d.kind !== "visible";
				if (!targetHidden && this.activePins.size === 0) return;
				this.apply();
			})
		);
		this.registerEvent(this.app.vault.on("create", () => this.scheduleApply()));
		this.registerEvent(this.app.vault.on("delete", () => this.scheduleApply()));
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				this.handleRename(oldPath, file.path);
				this.scheduleApply();
			})
		);

		this.registerEvent(
			this.app.workspace.on("file-menu", (menu: Menu, file: TAbstractFile) => {
				// 插件关闭时不参与任何右键菜单，避免“已关闭却还能隐藏”的错觉
				if (!this.settings.enabled) return;
				if (!(file instanceof TFile) && !(file instanceof TFolder)) return;

				// 文件树空白处右键拿到的是库根目录，不是用户选中的文件夹
				const isRoot = file === this.app.vault.getRoot() || file.path === "/";

				// 现场重算一次，不用缓存：右键那一刻的状态才是准的
				const decisions = this.engine.compute();
				const d = decisions.get(file.path);
				const ruleHidden = !!d && d.kind !== "visible" && !d.partial;
				const shown = this.isPinned(file.path);
				const hidingRule = d?.rule;

				// 这个文件夹底下（含多层）被规则藏起来的全部路径
				const hiddenUnder: string[] = [];
				const shownUnder: string[] = [];
				decisions.forEach((dd, p) => {
					if (!isRoot && !p.startsWith(file.path + "/")) return;
					if (dd.kind !== "visible" && !dd.partial) {
						hiddenUnder.push(p);
						if (this.isPinned(p)) shownUnder.push(p);
					}
				});
				const toReveal = this.revealAll ? [] : hiddenUnder.filter((p) => !this.isPinned(p));

				// 先把"此刻能做的事"列出来，再决定平铺还是收进二级菜单
				const cmds: { title: string; icon: string; run: () => void }[] = [];

				const addUnhide = () => {
					if (!hidingRule) return;
					const rule = hidingRule;
					cmds.push({
						title: "取消隐藏",
						icon: "eye",
						run: () => {
							void this.unhidePath(file.path, rule);
						},
					});
				};

				const addInspect = () => {
					if (!hiddenUnder.length) return;
					cmds.push({
						title: "查看隐藏项…",
						icon: "list",
						run: () => this.openInventory(file.path),
					});
				};

				if (file instanceof TFile) {
					if (ruleHidden) {
						cmds.push({
							title: shown ? "撤销临时显示" : "临时显示",
							icon: shown ? "eye-off" : "eye",
							run: () => {
								if (shown) this.unpinPath(file.path);
								else this.pinWithAncestors(file.path);
								this.apply();
							},
						});
						addUnhide();
					} else {
						cmds.push({
							title: "隐藏此文件",
							icon: "eye-off",
							run: () => void this.hideFile(file),
						});
					}
				} else if (ruleHidden) {
					cmds.push({
						title: shown ? "撤销临时显示" : "临时显示",
						icon: shown ? "eye-off" : "eye",
						run: () => {
							if (shown) this.unpinPath(file.path);
							else this.pinWithAncestors(file.path);
							this.apply();
						},
					});
					addUnhide();
					addInspect();
				} else {
					if (toReveal.length) {
						cmds.push({
							title: "临时显示隐藏内容",
							icon: "eye",
							run: () => {
								for (const p of toReveal) this.pinWithAncestors(p);
								this.apply();
							},
						});
					}
					if (shownUnder.length || (isRoot && this.revealAll)) {
						cmds.push({
							title: isRoot ? "撤销全部临时显示" : "撤销临时显示",
							icon: "eye-off",
							run: () => {
								if (isRoot) {
									// 空白处就是全库，撤销时连祖先链上的临时显示一起清掉
									this.pins.clear();
									this.activePins.clear();
									this.manualHide.clear();
									const active = this.app.workspace.getActiveFile();
									if (active) this.manualHide.add(active.path);
									this.revealAll = false;
								} else {
									for (const p of shownUnder) this.unpinPath(p);
								}
								this.apply();
							},
						});
					}
					if (!isRoot) {
						addInspect();
						cmds.push({
							title: "隐藏此文件夹",
							icon: "eye-off",
							run: () => void this.hideFile(file),
						});
					}
				}

				if (!cmds.length) return;

				const addCmd = (target: Menu, c: { title: string; icon: string; run: () => void }) => {
					target.addItem((i) => i.setTitle(c.title).setIcon(c.icon).onClick(() => c.run()));
				};

				menu.addSeparator();

				// 一条就平铺；两条以上收进插件名二级菜单，别把右键占满
				if (cmds.length === 1) {
					addCmd(menu, cmds[0]);
					return;
				}

				menu.addItem((i) => {
					i.setTitle(this.manifest.name).setIcon("folder-cog");
					const sub = (i as unknown as { setSubmenu?: () => Menu }).setSubmenu?.();
					if (!sub) {
						// 兜底：万一这个版本没有二级菜单，就平铺回去
						for (const c of cmds) addCmd(menu, c);
						return;
					}
					for (const c of cmds) addCmd(sub, c);
				});
			})
		);
	}

	/** 规则里写死的路径（或作用域）是否已经不存在 */
	isRuleStale(rule: Rule): boolean {
		const missing = (p?: string) => {
			if (!p) return false;
			const n = normalizePath(p);
			if (!n) return false;
			return !this.app.vault.getAbstractFileByPath(n);
		};
		if ((rule.type === "exact" || rule.type === "prefix") && missing(rule.pattern)) {
			return true;
		}
		return missing(rule.scope);
	}

	countStaleRules(): number {
		return this.settings.rules.filter((r) => this.isRuleStale(r)).length;
	}

	notifyRenameFollowChange(enabled: boolean): void {
		if (!enabled) {
			new Notice("已关闭自动跟随：之后改名不会更新规则；重新开启只对之后生效");
			return;
		}
		const stale = this.countStaleRules();
		if (stale > 0) {
			new Notice(
				`已开启自动跟随（只对之后生效）。有 ${stale} 条规则指向不存在的路径，可在规则列表查看`
			);
		}
	}

	private handleRename(oldPath: string, newPath: string) {
		if (!this.settings.ui.followRename) return;
		const touched = new Set<Rule>();
		for (const rule of this.settings.rules) {
			let did = false;

			// 目录改名后，scope（规则生效范围）也要跟着走；glob/regex 规则
			// 同样可能有 scope，不能因为类型不是 exact/prefix 就跳过。
			if (rule.scope) {
				if (rule.scope === oldPath) {
					rule.scope = newPath;
					did = true;
				} else if (rule.scope.startsWith(oldPath + "/")) {
					rule.scope = newPath + rule.scope.slice(oldPath.length);
					did = true;
				}
			}

			if (rule.type === "exact" || rule.type === "prefix") {
				const p = rule.pattern;
				if (p === oldPath) {
					rule.pattern = newPath;
					did = true;
				} else if (p.startsWith(oldPath + "/")) {
					rule.pattern = newPath + p.slice(oldPath.length);
					did = true;
				}
			}

			if (did) touched.add(rule);
		}
		if (touched.size) {
			this.saveSettings();
			new Notice(`已跟随重命名更新 ${touched.size} 条规则`);
		}
	}

	private attachObserver() {
		const containers = this.getExplorerContainers();
		if (!containers.length) return;
		const same =
			this.observer &&
			containers.length === this.observedEls.length &&
			containers.every((el, i) => el === this.observedEls[i]);
		if (same) return;
		this.observer?.disconnect();
		this.observedEls = containers;
		this.observer = new MutationObserver((mutations) => {
			if (this.applying) return;
			// 忽略我们自己加/删徽标造成的变更，否则会自激成死循环
			const meaningful = mutations.some((m) => {
				const nodes = [
					...(Array.from(m.addedNodes) as Node[]),
					...(Array.from(m.removedNodes) as Node[]),
				];
				return nodes.some(
					(n) =>
						!(n instanceof HTMLElement) ||
						!n.classList.contains("ff-badge")
				);
			});
			if (meaningful) this.scheduleApply(40);
		});
		for (const container of containers) {
			this.observer.observe(container, { childList: true, subtree: true });
		}
	}

	/* ------------------------------ 命令 ------------------------------ */

	private registerCommands() {
		this.addCommand({
			id: "toggle-reveal-all",
			name: "临时显示全部 / 撤销全部临时显示",
			callback: () => {
				this.revealAll = !this.revealAll;
				this.apply();
			},
		});
		this.addCommand({
			id: "open-inventory",
			name: "打开隐藏清单",
			callback: () => this.openInventory(),
		});
		this.addCommand({
			id: "open-rules",
			name: "打开规则设置",
			callback: () => this.openSettings(),
		});
		this.addCommand({
			id: "hide-active-file",
			name: "隐藏当前文件",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file) return false;
				if (!checking) this.hideFile(file);
				return true;
			},
		});
		this.addCommand({
			id: "hide-active-folder",
			name: "隐藏当前文件所在目录",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file) return false;
				const parent = this.app.vault.getAbstractFileByPath(parentPath(file.path));
				if (!(parent instanceof TFolder)) return false;
				if (!checking) this.hideFile(parent);
				return true;
			},
		});
		this.addCommand({
			id: "inspect-active",
			name: "检查当前文件为何被隐藏",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!file) return false;
				if (!checking) {
					const info = this.describe(file.path);
					new Notice(
						`${file.path}\n判定：${info.kind}` +
							(info.rule ? `\n规则：${info.rule}` : "") +
							(info.via ? `\n上级：${info.via}` : "") +
							(this.isPinned(file.path) ? "\n当前为临时显示中" : "")
					);
				}
				return true;
			},
		});
		this.addCommand({
			id: "clear-pins",
			name: "撤销全部临时显示",
			callback: () => {
				this.pins.clear();
				this.activePins.clear();
				this.manualHide.clear();
				// 当前打开的隐藏笔记也要一起收回去，否则 apply 会立刻把它自动顶出来
				const active = this.app.workspace.getActiveFile();
				if (active) this.manualHide.add(active.path);
				this.revealAll = false;
				this.apply();
				new Notice("已撤销全部临时显示");
			},
		});
	}
}




