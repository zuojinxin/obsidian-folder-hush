export type RuleAction = "hide" | "show";
export type RuleTarget = "folder" | "file" | "both";
export type RuleType = "exact" | "prefix" | "glob" | "regex";

export interface Rule {
	id: string;
	enabled: boolean;
	action: RuleAction;
	target: RuleTarget;
	type: RuleType;
	pattern: string;
	/** 只在某个目录子树内生效（相对库根） */
	scope?: string;
	note?: string;
	createdAt: number;
}

export interface FolderFocusSettings {
	schemaVersion: number;
	enabled: boolean;
	rules: Rule[];
	ui: {
		statusBar: boolean;
		badges: boolean;
		autoRevealActive: boolean;
		followRename: boolean;
	};
}

export const SCHEMA_VERSION = 1;

export const RULE_TYPE_LABEL: Record<RuleType, string> = {
	exact: "精确路径",
	prefix: "路径前缀",
	glob: "通配匹配",
	regex: "正则表达式",
};

export const RULE_ACTION_LABEL: Record<RuleAction, string> = {
	hide: "隐藏",
	show: "放行",
};

export const RULE_TARGET_LABEL: Record<RuleTarget, string> = {
	folder: "目录",
	file: "文件",
	both: "目录和文件",
};

export const DEFAULT_SETTINGS: FolderFocusSettings = {
	schemaVersion: SCHEMA_VERSION,
	enabled: true,
	rules: [],
	ui: {
		statusBar: true,
		badges: false,
		autoRevealActive: true,
		followRename: true,
	},
};

export function newRuleId(): string {
	return "r" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
}


