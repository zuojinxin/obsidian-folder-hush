# Changelog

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
