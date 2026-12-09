import { App, PluginSettingTab, Setting } from "obsidian";
import type FolderFocusPlugin from "./main";
import { RulesPane } from "./rulesPane";

export class FolderFocusSettingTab extends PluginSettingTab {
	private ff: FolderFocusPlugin;
	private pane: RulesPane | null = null;

	constructor(app: App, plugin: FolderFocusPlugin) {
		super(app, plugin);
		this.ff = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass("ff-settings");

		new Setting(containerEl)
			.setName(`${this.ff.manifest.name} · 目录轻隐`)
			.setHeading()
			.settingEl.addClass("ff-settings-title");
		containerEl.createEl("p", {
			cls: "ff-settings-intro setting-item-description",
			text: "把不常看的文件和文件夹从文件列表隐藏；只影响显示，搜索和链接照常。",
		});

		const general = containerEl.createDiv({ cls: "ff-section ff-section-general" });
		const head = general.createDiv({ cls: "ff-section-head" });
		head.createSpan({ cls: "ff-sec-title", text: "常规" });
		head.createSpan({ cls: "ff-sec-count", text: "设置改动立即生效" });

		const generalBody = general.createDiv({ cls: "ff-group-body" });

		new Setting(generalBody)
			.setName("启用")
			.setDesc("关闭后，所有隐藏项立即恢复显示。")
			.addToggle((t) =>
				t.setValue(this.ff.settings.enabled).onChange(async (v) => {
					this.ff.settings.enabled = v;
					if (!v) this.ff.revealAll = false;
					await this.ff.saveSettings();
				})
			);

		new Setting(generalBody)
			.setName("目录名后显示隐藏数量")
			.setDesc("在目录名后显示「⋯N」，标出该目录隐藏了多少项。")
			.addToggle((t) =>
				t.setValue(this.ff.settings.ui.badges).onChange(async (v) => {
					this.ff.settings.ui.badges = v;
					await this.ff.saveSettings();
				})
			);

		new Setting(generalBody)
			.setName("状态栏显示隐藏数量")
			.setDesc("在底部状态栏显示隐藏总数；关闭后仍可点眼睛图标打开隐藏清单。")
			.addToggle((t) =>
				t.setValue(this.ff.settings.ui.statusBar).onChange(async (v) => {
					this.ff.settings.ui.statusBar = v;
					await this.ff.saveSettings();
					this.ff.syncStatusBar();
				})
			);

		new Setting(generalBody)
			.setName("重命名时自动更新规则")
			.setDesc("重命名时自动更新相关规则；关闭后改名不再同步。")
			.addToggle((t) =>
				t.setValue(this.ff.settings.ui.followRename).onChange(async (v) => {
					this.ff.settings.ui.followRename = v;
					await this.ff.saveSettings();
					this.ff.notifyRenameFollowChange(v);
					this.renderRules();
				})
			);

		new Setting(generalBody)
			.setName("打开笔记时临时展开所在目录")
			.setDesc("打开被隐藏目录中的笔记时，临时展开所在目录；离开后自动收起。")
			.addToggle((t) =>
				t.setValue(this.ff.settings.ui.autoRevealActive).onChange(async (v) => {
					this.ff.settings.ui.autoRevealActive = v;
					await this.ff.saveSettings();
				})
			);

		const rules = containerEl.createDiv({ cls: "ff-section ff-rules-section" });
		const rulesHead = rules.createDiv({ cls: "ff-section-head" });
		const rulesBody = rules.createDiv({ cls: "ff-group-body ff-rules-body" });
		this.pane = new RulesPane(this.ff);
		this.pane.mount(rulesBody, { head: false, headEl: rulesHead });
	}

	/** 菜单里改了规则后，让已打开的设置页同步刷新 */
	renderRules(): void {
		this.pane?.refresh();
	}
}
