# DESIGN.md — Steam 库管家桌面视觉规范

## 1. 视觉气质：Neutral Studio（浅 / 深双主题）
- **使用模式**：`Operate`（桌面效率与库管理工具），追求清晰扫描性、一致控件语言与零冗余装饰。
- **默认主题策略**：首次启动跟随系统 `prefers-color-scheme`，并通过 `localStorage["app-theme"]` 持久化用户选择（支持 `light` / `dark` / `system`），`<head>` 首屏同步脚本杜绝白闪/黑闪（FOUC）；原生 `pywebview` 窗口背景色同步读取 Windows `AppsUseLightTheme` 注册表。
- **浅色基线（Light）**：纯净微灰画布 `#f7f7f8` + 纯白表面 `#ffffff` + 1px 极细边界 `rgba(15, 23, 42, 0.08)` + 深石板灰正文 `#111318`。
- **深色基线（Dark）**：纯粹中性炭黑 `#0d0d0f` + 灰黑表面 `#141417` + 1px 极细边界 `rgba(255, 255, 255, 0.08)` + 纯净浅灰正文 `#f4f4f5`（零冷蓝偏色）。
- **克制强调色**：浅色 `#2563eb` / 深色 `#3b82f6`，仅用于主强调操作（每视口最多 1 个 `.btn-primary`）、当前激活态与键盘焦点环。

## 2. 排版与数据对齐
- **无衬线字体栈**：`"Segoe UI Variable", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", system-ui, -apple-system, sans-serif`。
- **等宽字体**：`"Cascadia Mono", Consolas, monospace`，仅用于日志终端、AppID 等数据标识。
- **数字对齐**：计数徽章、统计标签、游戏数量、时长、版本号全面启用 `font-variant-numeric: tabular-nums`。
- **层级**：页面主标题 `16px / 600`、区块标题 `13.5px / 600`、正文与控件 `13px`、辅助元信息 `11.5–12px`。

## 3. 布局与控件规范
- **桌面壳层**：固定左侧导航栏（`216px`，窄窗 `<= 780px` 自动收起为 `64px` 图标栏）+ 紧凑单行顶栏（`52px`）+ 可滚动主工作区。
- **控件一致度**：`.btn` / `.input` / `.select` / `.icon-btn` 统一 `32px` 高度（`.btn-sm` `28px`），明确提供 `default / hover / active / disabled / focus-visible` 状态；选区 `::selection` 与滚动条均绑定语义变量。
- **图标规范**：全界面零 Emoji 与文字充当图标，统一采用单色 `1.75px` 线框内联 SVG（`stroke="currentColor"`，`14px / 16px`）。

## 4. 明确拒绝的反模式
- 拒绝偏蓝暗色底色配霓虹渐变发光装饰或无意义毛玻璃。
- 拒绝大横幅营销式顶栏、梯度文字与单侧竖条装饰。
- 拒绝阻塞式纯文字加载提示，使用结构化骨架屏与轻量 Toast。
