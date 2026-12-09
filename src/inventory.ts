import { Modal, Notice, TFolder, setIcon } from "obsidian";
import type FolderFocusPlugin from "./main";
import { RulesPane } from "./rulesPane";

interface InvNode {
	name: string;
	path: string;
	isFolder: boolean;
	/** 这一项本身被规则藏着；false 表示只是为了还原目录结构而补出来的上级目录，或藏在上级里面的内容 */
	hidden: boolean;
	/** 被规则直接命中的节点才有操作按钮；随上级隐藏的内容只能看 */
	own: boolean;
	children: InvNode[];
}

export class InventoryModal extends Modal {
	private ff: FolderFocusPlugin;
	private onlyUnder?: string;
	private treeEl: HTMLElement | null = null;
	private summaryEl: HTMLElement | null = null;
	private itemsEl: HTMLElement | null = null;
	private rulesEl: HTMLElement | null = null;
	private footerEl: HTMLElement | null = null;
	private tabItemsEl: HTMLElement | null = null;
	private tabRulesEl: HTMLElement | null = null;
	private pane: RulesPane | null = null;
	private view: "items" | "rules" = "items";
	/** 默认全部收起；这里记的是被用户点开过的目录 */
	private expanded = new Set<string>();
	private itemQuery = "";

	constructor(plugin: FolderFocusPlugin, onlyUnder?: string) {
		super(plugin.app);
		this.ff = plugin;
		this.onlyUnder = onlyUnder;
	}

	onOpen() {
		const { contentEl, modalEl } = this;
		contentEl.empty();
		contentEl.addClass("ff-inventory");
		modalEl.addClass("ff-inv-modal");
		const folderName = this.onlyUnder ? this.onlyUnder.split("/").pop() : "";
		this.titleEl.setText(folderName ? `隐藏清单 · ${folderName}` : "隐藏清单");

		// 两个页签：隐藏内容 / 规则。规则就在这个窗口里改，不再跳去设置页
		const tabs = contentEl.createDiv({ cls: "ff-inv-tabs" });
		this.tabItemsEl = tabs.createEl("button", { cls: "ff-inv-tab is-active", text: "隐藏内容" });
		this.tabRulesEl = tabs.createEl("button", { cls: "ff-inv-tab", text: "规则" });
		this.tabItemsEl.onclick = () => this.switchView("items");
		this.tabRulesEl.onclick = () => this.switchView("rules");

		this.itemsEl = contentEl.createDiv({ cls: "ff-inv-view" });
		this.summaryEl = this.itemsEl.createDiv({ cls: "ff-inv-summary" });

		const bar = this.itemsEl.createDiv({ cls: "ff-inv-bar" });
		const searchWrap = bar.createDiv({ cls: "ff-search" });
		setIcon(searchWrap.createSpan({ cls: "ff-search-icon" }), "search");
		const searchInput = searchWrap.createEl("input", {
			type: "search",
			placeholder: "搜索隐藏的路径",
		});
		searchInput.addClass("ff-search-input");
		searchInput.oninput = () => {
			this.itemQuery = searchInput.value.trim().toLowerCase();
			this.render();
		};

		const barBtns = bar.createDiv({ cls: "ff-inv-bar-btns" });
		const expandBtn = barBtns.createEl("button", { cls: "ff-btn-ghost", text: "展开" });
		expandBtn.onclick = () => this.expandAll();
		const collapseBtn = barBtns.createEl("button", { cls: "ff-btn-ghost", text: "收起" });
		collapseBtn.onclick = () => {
			this.expanded.clear();
			this.render();
		};

		this.treeEl = this.itemsEl.createDiv({ cls: "ff-inv-tree" });

		this.rulesEl = contentEl.createDiv({ cls: "ff-inv-view ff-inv-rules-view is-hidden" });

		this.footerEl = contentEl.createDiv({ cls: "ff-inv-footer" });
		const left = this.footerEl.createDiv({ cls: "ff-inv-footer-left" });
		const scoped = !!this.onlyUnder;
		const b1 = left.createEl("button", {
			cls: "ff-btn-soft",
			text: scoped ? "临时显示此目录" : "临时显示全部",
		});
		b1.onclick = () => {
			if (this.onlyUnder) {
				for (const p of this.ff.getHiddenTopLevel(this.onlyUnder)) {
					if (!this.ff.isPinned(p)) this.ff.pinWithAncestors(p);
				}
			} else {
				this.ff.revealAll = true;
			}
			this.ff.apply();
			this.render();
		};
		const b2 = left.createEl("button", {
			cls: "ff-btn-soft",
			text: scoped ? "撤销此目录的临时显示" : "撤销全部临时显示",
		});
		b2.onclick = () => {
			if (this.onlyUnder) {
				for (const p of this.ff.getHiddenTopLevel(this.onlyUnder)) {
					this.ff.unpinPath(p);
				}
				// unpinPath 会把每条隐藏项重新标成 manualHide；这里再把
				// 目录自身和祖先链上的临时 pin 清掉，避免留下悬空 pin
				this.ff.clearTemporaryUnder(this.onlyUnder);
			} else {
				this.ff.revealAll = false;
				this.ff.pins.clear();
				this.ff.activePins.clear();
				this.ff.manualHide.clear();
				// 和命令面板的“撤销全部临时显示”保持一致：当前活动文件
				// 不该被 autoRevealActive 又顶出来
				const active = this.app.workspace.getActiveFile();
				if (active) this.ff.manualHide.add(active.path);
			}
			this.ff.apply();
			this.render();
		};
		this.footerEl.createSpan({
			cls: "ff-inv-foot-hint",
			text: scoped
				? "只作用于当前目录；临时显示只影响当前会话，重启后自动隐藏"
				: "临时显示只影响当前会话，重启后自动隐藏",
		});

		this.render();
	}

	private switchView(view: "items" | "rules") {
		this.view = view;
		// 规则面板等真正点开时再建，避免打开窗口就被表单抢走焦点
		if (view === "rules" && !this.pane && this.rulesEl) {
			this.pane = new RulesPane(this.ff, () => this.refreshTabCounts());
			this.pane.mount(this.rulesEl);
		}
		this.tabItemsEl?.toggleClass("is-active", view === "items");
		this.tabRulesEl?.toggleClass("is-active", view === "rules");
		this.itemsEl?.toggleClass("is-hidden", view !== "items");
		this.rulesEl?.toggleClass("is-hidden", view !== "rules");
		this.footerEl?.toggleClass("is-hidden", view !== "items");
		if (view === "items") this.render();
		else this.refreshTabCounts();
	}

	private render() {
		if (!this.treeEl || !this.summaryEl) return;
		this.treeEl.empty();

		const all = this.ff.getHiddenTopLevel(this.onlyUnder);
		const shown = all.filter((p) => this.ff.isPinned(p)).length;
		this.refreshTabCounts(all.length);

		const q = this.itemQuery;
		const items = q ? all.filter((p) => p.toLowerCase().includes(q)) : all;

		this.summaryEl.empty();
		this.summaryEl.createSpan({ cls: "ff-inv-num", text: String(all.length) });
		this.summaryEl.createSpan({ text: " 项被隐藏" });
		if (shown) {
			this.summaryEl.createSpan({ cls: "ff-inv-dot", text: "·" });
			this.summaryEl.createSpan({ cls: "ff-inv-num is-live", text: String(shown) });
			this.summaryEl.createSpan({ text: " 项临时显示中" });
		}
		if (q) {
			this.summaryEl.createSpan({ cls: "ff-inv-dot", text: "·" });
			this.summaryEl.createSpan({ cls: "ff-inv-num", text: String(items.length) });
			this.summaryEl.createSpan({ text: " 项匹配" });
		}
		if (this.onlyUnder) {
			this.summaryEl.createSpan({ cls: "ff-inv-dot", text: "·" });
			this.summaryEl.createSpan({ cls: "ff-inv-scope", text: `只看 ${this.onlyUnder}` });
		}

		if (!items.length) {
			const empty = this.treeEl.createDiv({ cls: "ff-inv-empty" });
			setIcon(empty.createDiv({ cls: "ff-inv-empty-icon" }), q ? "search" : "eye-off");
			empty.createDiv({
				cls: "ff-inv-empty-text",
				text: q ? `没有匹配「${q}」的隐藏内容` : "当前没有隐藏内容",
			});
			return;
		}

		// 搜索时全部展开，否则命中的东西还锁在折叠的目录里
		this.renderNodes(this.buildTree(items), this.treeEl, !!q);
	}

	private refreshTabCounts(hiddenCount?: number) {
		const n = hiddenCount ?? this.ff.getHiddenTopLevel(this.onlyUnder).length;
		this.tabItemsEl?.setText(`隐藏内容 ${n}`);
		this.tabRulesEl?.setText(`规则 ${this.ff.settings.rules.length}`);
	}

	private expandAll() {
		const items = this.ff.getHiddenTopLevel(this.onlyUnder);
		const tree = this.buildTree(items);
		for (const node of tree) {
			if (node.isFolder) this.expanded.add(node.path);
		}
		this.render();
	}

	/** 把零散的隐藏路径补成目录树 */
	private buildTree(paths: string[]): InvNode[] {
		const root: InvNode = {
			name: "",
			path: "",
			isFolder: true,
			hidden: false,
			own: false,
			children: [],
		};

		for (const p of paths) {
			const segs = p.split("/");
			let cur = root;
			let acc = "";
			for (const seg of segs) {
				acc = acc ? `${acc}/${seg}` : seg;
				let next = cur.children.find((c) => c.name === seg);
				if (!next) {
					next = { name: seg, path: acc, isFolder: false, hidden: false, own: false, children: [] };
					cur.children.push(next);
				}
				cur = next;
			}
			cur.hidden = true;
			cur.own = true;
			cur.isFolder = this.ff.app.vault.getAbstractFileByPath(cur.path) instanceof TFolder;
		}

		return this.sortNodes(root.children);
	}

	private sortNodes(nodes: InvNode[]): InvNode[] {
		nodes.sort((a, b) => {
			if (a.isFolder !== b.isFolder) return a.isFolder ? -1 : 1;
			return a.name.localeCompare(b.name, "zh");
		});
		nodes.forEach((n) => this.sortNodes(n.children));
		return nodes;
	}

	/** 被藏的文件夹默认没展开：点开时按真实目录结构补出下一层，方便"看一眼里面有什么" */
	private childNodes(node: InvNode): InvNode[] {
		if (node.children.length || !node.isFolder) return node.children;
		const af = this.ff.app.vault.getAbstractFileByPath(node.path);
		if (!(af instanceof TFolder)) return [];
		const kids: InvNode[] = af.children.map((c) => ({
			name: c.name,
			path: c.path,
			isFolder: c instanceof TFolder,
			hidden: true,
			own: false,
			children: [],
		}));
		return this.sortNodes(kids);
	}

	private renderNodes(nodes: InvNode[], host: HTMLElement, forceExpand = false) {
		for (const node of nodes) {
			const row = host.createDiv({ cls: "ff-inv-row" });
			if (!node.hidden) row.addClass("is-group");
			else if (!node.own) row.addClass("is-inherited");
			if (node.own && this.ff.isPinned(node.path)) row.addClass("is-pinned");

			const kids = this.childNodes(node);
			const hasKids = kids.length > 0;
			// 默认全部折叠，否则项一多就铺满一屏；点开的状态只记在本次窗口里
			const isCollapsed = forceExpand ? false : !this.expanded.has(node.path);

			const toggle = () => {
				if (isCollapsed) this.expanded.add(node.path);
				else this.expanded.delete(node.path);
				this.render();
			};

			const twisty = row.createSpan({ cls: "ff-inv-twisty" });
			if (hasKids) {
				setIcon(twisty, isCollapsed ? "chevron-right" : "chevron-down");
				twisty.onclick = (e) => {
					e.stopPropagation();
					toggle();
				};
			}

			const icon = row.createSpan({ cls: "ff-inv-icon" });
			setIcon(icon, node.isFolder ? "folder" : "file-text");

			const nameEl = row.createSpan({ cls: "ff-inv-name", text: node.name });
			nameEl.setAttr("title", node.path);
			if (hasKids) nameEl.onclick = toggle;

			if (!node.own && !node.hidden && hasKids) {
				const badges = row.createSpan({ cls: "ff-inv-badges" });
				badges.createSpan({ cls: "ff-chip", text: `${kids.length} 项` });
			}

			if (node.own) {
				const badges = row.createSpan({ cls: "ff-inv-badges" });
				if (node.isFolder) {
					const af = this.ff.app.vault.getAbstractFileByPath(node.path);
					const n = af instanceof TFolder ? af.children.length : 0;
					badges.createSpan({ cls: "ff-chip", text: `含 ${n} 项` });
				}
				if (this.ff.isPinned(node.path)) {
					badges.createSpan({ cls: "ff-chip is-live", text: "临时显示中" });
				}

				const actions = row.createDiv({ cls: "ff-inv-actions" });
				const isPinned = this.ff.isPinned(node.path);
				const peek = actions.createEl("button", {
					cls: "ff-btn-ghost",
					text: isPinned ? "撤销临时显示" : "临时显示",
				});
				peek.onclick = () => {
					if (isPinned) {
						this.ff.unpinPath(node.path);
						this.ff.apply();
						new Notice("已撤销临时显示：" + node.path);
					} else {
						this.ff.pinWithAncestors(node.path);
						this.ff.apply();
						new Notice("已临时显示：" + node.path);
					}
					this.render();
				};

				const off = actions.createEl("button", { cls: "ff-btn-ghost", text: "取消隐藏" });
				off.onclick = () => {
					void this.ff.unhidePath(node.path).then(() => this.render());
				};
			}

			if (hasKids && !isCollapsed) {
				const kidsEl = host.createDiv({ cls: "ff-inv-kids" });
				this.renderNodes(kids, kidsEl, forceExpand);
			}
		}
	}

	onClose() {
		this.contentEl.empty();
	}
}
