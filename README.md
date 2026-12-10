# Folder Hush

**Folder Hush** hides rarely used files and folders from the Obsidian file explorer without deleting, moving, or modifying anything. Hidden items stay in the vault and remain searchable and linkable.

中文名：**目录轻隐**

![Folder Hush settings](screenshots/settings-general.png)

## Features

- Hide files or folders with exact paths, path prefixes, globs, and regular expressions.
- Add rules from the file explorer context menu or from the settings page.
- Limit a rule to a folder with an optional scope.
- Temporarily reveal hidden items without disabling the plugin.
- Inspect which rule hides a file and open a full inventory of hidden items.
- Show an optional hidden-count badge in the file explorer or status bar.
- Follow renames automatically, with a global on/off switch.
- Everything is display-only: no files are deleted, moved, renamed, or rewritten.

## Installation

### From the Obsidian Community plugins directory

Once the plugin is published, open **Settings → Community plugins → Browse**, search for **Folder Hush**, and install it.

### Manual installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest GitHub release](https://github.com/zuojinxin/obsidian-folder-hush/releases/latest).
2. Create a folder named `folder-hush` inside your vault's `.obsidian/plugins/` directory.
3. Copy the three files into that folder.
4. Reload Obsidian and enable **Folder Hush** in **Settings → Community plugins**.

## Usage

1. Right-click a file or folder in the file explorer and choose **Folder Hush → Hide this file/folder**.
2. Or open **Settings → Folder Hush** and add a rule manually.
3. Hidden items can be revealed temporarily from the ribbon eye icon, the status bar, or the command palette.
4. Expand a rule with the arrow at its left to edit it inline and see what it matches; drag the arrow or the row to change priority.
5. If rules point to paths that no longer exist, use **Clean up invalid** next to the rule search box to remove them all at once.

### Rule types

| Type | Example | Matches |
| --- | --- | --- |
| Exact path | `Archive/old-note.md` | That exact file or folder |
| Path prefix | `Archive/` | The folder and everything below it |
| Glob | `**/attachments/` | Any matching path in the vault |
| Regular expression | `^private/.*\.md$` | Paths matching the pattern |

A rule can also have a **scope**: the rule only applies inside that folder.

## Settings

- **Enabled** — turn all hiding on or off.
- **Show hidden count after folder names** — display `⋯N` next to rows with hidden children.
- **Show hidden count in the status bar** — show the total in the bottom status bar.
- **Update rules when renaming** — keep exact and prefix rules in sync when files or folders move.
- **Temporarily reveal the active note's folder** — expand the folder when you open a note inside a hidden folder.

## Privacy

Folder Hush works entirely offline. It has no network requests, no telemetry, no accounts, and no external services. It only changes CSS classes in the file explorer; it never reads or writes file contents.

## Compatibility

- Obsidian 1.5.0 or newer.
- Desktop and mobile.

## Development

```bash
npm install
npm run dev    # watch mode
npm run build  # production build
```

The build outputs `main.js`. Release assets are `main.js`, `manifest.json`, and `styles.css`.

## License

MIT. See [LICENSE](LICENSE).

---

## 中文说明

**Folder Hush（目录轻隐）** 把不常看的文件和文件夹从侧边栏文件列表里隐藏，只影响显示，不删除、不移动、不改写任何文件。隐藏项仍然可以被搜索、被链接，也可以随时临时显示。

- 支持精确路径、路径前缀、glob 和正则规则。
- 可在文件右键菜单或插件设置里添加规则。
- 支持作用目录、临时显示、隐藏清单、重命名跟随和规则优先级。
- 点击规则左侧箭头即可展开，直接修改规则并查看命中的目录/文件；拖动箭头或整行可调整优先级。
- 规则指向的路径失效时会显示警告，可点搜索框右侧的「清理失效」一次删除全部失效规则。
- 完全离线，无网络请求、无遥测、无账号。

安装：将 Release 中的 `main.js`、`manifest.json`、`styles.css` 放入 `.obsidian/plugins/folder-hush/`，重载 Obsidian 后在第三方插件中启用。
