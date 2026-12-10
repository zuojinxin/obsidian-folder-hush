# Changelog

## 1.0.6

- 规则行不再留下大片纯空白：拖拽把手与编辑/删除图标默认以低透明度常驻显示，鼠标悬停或键盘聚焦时恢复高亮，空白区域变成可发现的控件。

## 1.0.5

- 恢复 1.0.3 的紧凑开关：眼睛图标在实际列表中偏轻，开关的启用/停用状态更直观。规则行仍使用 30×16 尺寸，不再使用原生大开关。

## 1.0.4

- 规则行的启用开关改为眼睛图标按钮：启用时显示强调色 `eye`，停用时显示灰色 `eye-off`；鼠标悬停有浅色背景，保留键盘焦点和 `aria-pressed` 状态。

## 1.0.3

- 规则行的启用开关从原生 40×22 改为紧凑的 30×16 开关：启用时保留主题强调色，停用时为灰色，降低规则列表的视觉重量；保留键盘焦点和 `aria-pressed` 状态。

## 1.0.2

- 修复规则失效、出现警告图标时删除按钮被挤到下一行左下角的问题；警告、编辑、删除图标改为统一放在行尾操作区。
- 新增「清理失效」按钮：存在指向不存在路径的规则时显示，可一次删除全部失效规则，删除前会弹出确认并列出规则。

## 1.0.1

- Use Obsidian's native settings heading so the settings page passes the community UI check.
- Remove the obsolete `builtin-modules` dependency and keep the build output reproducible.
- Clean up internal settings access and use `activeDocument` for popout-window compatibility.

## 1.0.0

- Initial public release as Folder Hush.
- Rule-based hiding for files and folders with exact, prefix, glob, and regex matching.
- Optional folder scopes, temporary reveal, hidden-item inventory, status bar count, and rename tracking.
- Display-only behavior: no file contents are changed.
