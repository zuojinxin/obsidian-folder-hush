import { Rule } from "./types";

/** 统一成 POSIX 分隔符、去掉首尾斜杠 */
export function normalizePath(p: string): string {
	return String(p || "")
		.replace(/\\/g, "/")
		.replace(/^\/+/, "")
		.replace(/\/+$/, "");
}

export function isUnder(path: string, scope: string): boolean {
	const s = normalizePath(scope).toLowerCase();
	const p = normalizePath(path).toLowerCase();
	if (!s) return true;
	return p === s || p.startsWith(s + "/");
}

/** glob 里的字面量字符转义（用于把文件夹名拼成 glob） */
export function escapeGlob(s: string): string {
	return String(s).replace(/([\\*?[\]{}()!])/g, "\\$1");
}

/**
 * gitignore 风格 glob → RegExp
 *   *  不跨层
 *   ** 跨层；`**\/` 可匹配零层
 * 结尾 `/` 由调用方处理为「只匹配目录」
 */
export function globToRegExp(glob: string): RegExp {
	const s = normalizePath(glob);
	let re = "";
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (c === "\\") {
			re += "\\" + (s[++i] || "");
			continue;
		}
		if (c === "*") {
			if (s[i + 1] === "*") {
				if (s[i + 2] === "/") {
					re += "(?:.*/)?";
					i += 2;
				} else {
					re += ".*";
					i += 1;
				}
			} else {
				re += "[^/]*";
			}
		} else if (c === "?") {
			re += "[^/]";
		} else if ("^$.|+()[]{}".includes(c)) {
			re += "\\" + c;
		} else {
			re += c;
		}
	}
	return new RegExp("^" + re + "$", "i");
}

export type Matcher = (path: string, isFolder: boolean) => boolean;

/** 编译规则；正则语法错误时返回 null，并把错误挂在 rule 上 */
export function buildMatcher(rule: Rule): Matcher | null {
	const raw = String(rule.pattern || "");

	if (rule.type === "regex") {
		const src = raw.trim();
		if (!src) return null;
		let re: RegExp;
		try {
			re = new RegExp(src, "i");
		} catch (e) {
			return null; // 语法错误：由 validatePattern 给出提示，这里视为不匹配
		}
		return (path: string) => {
			const p = normalizePath(path);
			if (!p) return false;
			return re.test(p);
		};
	}

	const folderOnly = raw.trim().endsWith("/");
	const p = normalizePath(raw).toLowerCase();
	if (!p) return null;

	if (rule.type === "exact") {
		return (path: string) => normalizePath(path).toLowerCase() === p;
	}
	if (rule.type === "prefix") {
		return (path: string) => {
			const x = normalizePath(path).toLowerCase();
			return x === p || x.startsWith(p + "/");
		};
	}

	let re: RegExp;
	try {
		re = globToRegExp(p);
	} catch (e) {
		return null;
	}
	return (path: string, isFolder: boolean) => {
		if (folderOnly && !isFolder) return false;
		return re.test(normalizePath(path).toLowerCase());
	};
}

/** 冲突裁决用的特异度打分 */
export function specificity(rule: Rule): number {
	const depth = normalizePath(rule.pattern).split("/").length;
	if (rule.type === "exact") return 100 + depth;
	if (rule.type === "prefix") return 60 + depth;
	if (rule.type === "regex") return 70;
	const nonWild = normalizePath(rule.pattern).replace(/[*?]/g, "").length;
	return 40 + Math.floor(nonWild / 10);
}

export function validatePattern(rule: Rule): string | null {
	if (!String(rule.pattern || "").trim()) return "模式不能为空";
	if (rule.type === "regex") {
		try {
			new RegExp(rule.pattern, "i");
		} catch (e) {
			return "正则语法错误：" + (e as Error).message;
		}
	}
	return null;
}
