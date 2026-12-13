# Steam 库管家 (Steam Tidy)

一款面向中文 Steam 玩家的轻量化独立桌面工具，提供 **Steam 库游戏名汉化**、**同系列 / 单作自动中文建夹**、**极速拖拽手动分类**，以及 **收藏夹一键按中文拼音首字母排序**。

> **AI 生成说明**：本项目的新增核心逻辑、后端服务、现代桌面前端界面、打包配置与文档均**完全由 Google Gemini 生成**。  
> **开源致谢**：本项目复用了开源项目 **[moutou232/steam-unify](https://github.com/moutou232/steam-unify)（Steam 统译 v3，MIT License）** 的底层 Steam 缓存与收藏集读写模块（详见 [LICENSE.steam-unify](./LICENSE.steam-unify) 与 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)）。

---

## 核心功能

### 1. 游戏名汉化与原生拼音排序
- **多来源自动抓取中文名**：复用 `steam-unify` 多源翻译能力（Steam 官方中文、Steam 商店、小黑盒、3DM、SteamDB、内置词典、机翻），侧滑抽屉可一键切换任意来源译名或手动修改并锁定。
- **新旧 Steam 缓存兼容**：自动识别单文件 `appcache/appinfo.vdf` 与新版分片 `appcache/appinfo/appinfo_XX.vdf`。
- **同步写入 `sortas` 拼音排序键**：写入中文名时可选同步写入 Steam 原生 `sortas` 拼音排序键，让收藏夹**内部的游戏**也按拼音 A–Z 顺序排列，且不污染显示名称。
- **防覆盖守护**：写入后支持只读锁定 `appinfo` 缓存，防止 Steam 重启更新元数据覆盖中文名，并支持一键检测与补写被覆盖条目。

### 2. 自动按「系列 + 单作」中文建夹
- **同系列自动聚合**：内置 150+ 高频游戏系列中文词典，结合中/英文主标题结构解析（自动剥离重制版/决定版/年度版/副标题/续作编号），自动将同系列游戏归入同一个中文收藏夹（如 `生化危机`、`刺客信条`、`巫师`、`仙剑奇侠传`）。
- **单作独立成夹**：非系列独立游戏自动归入以**该游戏完整中文名称**命名的专属收藏夹（如 `艾尔登法环`、`赛博朋克 2077`）。
- **写入前可视化预览与微调**：支持在线修改系列名、将误合并游戏一键拆出为独立游戏、将漏网单作一键并入指定系列；若存在未汉化游戏会自动提示先一键汉化以保证收藏夹全中文。

### 3. 极速手动分类工作台
- 左侧收藏夹列表 + 右侧游戏卡片视图（离线秒读本地 `librarycache` 封面图）。
- 支持多选游戏**直接拖拽**至左侧收藏夹，或通过底部悬浮操作条一键加入 / 移动到 / 移出收藏夹。
- 支持按「未分类 / 已安装 / 从未玩过 (0h) / 关键词」快筛，支持**合并收藏夹**、**一键清理空收藏夹**、**一键汉化已有英文收藏夹名**。
- 所有修改在本地草稿中即时预览，确认后一次性原子写入 Steam，避免反复重启客户端。

### 4. 收藏夹一键排序（支持无损还原）
- 针对 Steam 侧边栏默认按字符编码排序（纯中文不按拼音排）的限制，基于 `pypinyin` 提供：
  - **一键按中文拼音首字母排序（A → Z / Z → A）**
  - **按游戏数量排序**、**鼠标拖拽自定义顺序**、**星标置顶（`#` 区）**
- 多种前缀风格自由切换并支持**幂等重排（绝不叠前缀）**与**一键剥离还原纯中文原名**：
  - `A01.` 首字母+序号（默认推荐，确保 Steam 同字母组内严格按全拼音序显示）
  - `01.` 纯数字序号
  - `A -` 简洁首字母
  - 还原纯原名（剥离全部排序前缀）

### 5. 安全与隐私
- **纯本地运行**：仅读写本机 Steam 缓存（`appinfo`）与收藏集配置（`cloud-storage-namespace-1.json` / `cloud-storage-namespaces.json`），**不读取、不保存、不上传任何 Steam 账号密码或登录令牌**。
- **自动备份与回滚**：每次写入 Steam 前自动创建带时间戳的备份，随时可一键还原；绝不触碰 Steam 动态智能收藏集与系统“我的最爱 / 已隐藏”。
- **多账号与方案迁移**：支持多 Steam 账号下拉切换，支持导出/导入中文译名与配置方案（`.json`）。

---

## 快速开始

### 方式一：直接运行独立 EXE（推荐）
从本仓库 Releases 下载（或自行打包）`Steam库管家.exe`，放入任意独立文件夹后双击运行。首次运行会在同级自动生成 `data/` 与 `backups/`。

### 方式二：从源码运行（Windows + Python 3.10+）

```powershell
pip install -r requirements.txt
python run.py
```

或直接双击 `启动.bat`。如需在默认浏览器中打开（而非独立 WebView2 窗口），可运行：

```powershell
python run.py --browser
```

### 自行打包单文件 EXE

```powershell
pip install pyinstaller
powershell -ExecutionPolicy Bypass -File .\build_exe.ps1
```

产物位于 `dist\Steam库管家.exe`。

---

## 项目结构

```text
steam-tidy/
├── steam_zh/                  # 复用的 steam-unify v3 底层读写与多源翻译模块
├── core/
│   ├── pinyin_util.py         # 拼音首字母与 sortas 排序键工具
│   ├── series_grouper.py      # 同系列 / 单作中文自动分组引擎与英文夹名汉化建议
│   ├── collection_sorter.py   # 收藏夹拼音排序与幂等前缀格式化引擎
│   ├── collection_manager.py  # 新版 Steam 收藏集快照读取与原子批量写入
│   ├── cover_resolver.py      # Steam 本地 librarycache 封面定位
│   └── playtime.py            # 本地 localconfig.vdf 游玩时长读取
├── app/
│   ├── server.py              # 本地回环 REST API（含会话 Token 鉴权）
│   └── desktop.py             # pywebview (Edge WebView2) 独立桌面窗口
├── web/                       # 现代深色分栏/卡片前端（原生 ES Modules + CSS）
├── data/                      # 默认内置中文词典与分类静态资源
├── tests/                     # 单元测试与上游后端兼容性测试
├── run.py                     # 主程序入口
└── build_exe.ps1              # PyInstaller 单文件打包脚本
```

---

## 基于以下开源项目与组件开发

- **[moutou232/steam-unify](https://github.com/moutou232/steam-unify)**（Steam 统译 v3，MIT License）：复用其 `steam_zh/` 核心底层模块（新旧版 `appinfo` 二进制解析与写回、多源中文译名抓取、防覆盖只读锁定、新版 `cloud-storage-namespace-1.json` 同步与备份机制）及 `data/` 内置词典数据。
- **[pywebview](https://github.com/r0x0r/pywebview)**（BSD-3-Clause）：调用 Windows 系统自带 Edge WebView2 呈现轻量化独立桌面窗口。
- **[pypinyin](https://github.com/mozillazg/python-pinyin)**（MIT License）：提供中文拼音转换与首字母提取能力。

---

## 免责声明与许可协议

- 本项目完全由 **Google Gemini** 在 [moutou232/steam-unify](https://github.com/moutou232/steam-unify)（MIT）的底层基础上生成与改造。
- 本项目采用 **MIT License** 开源，详见 [LICENSE](./LICENSE) 及 [LICENSE.steam-unify](./LICENSE.steam-unify)。
- 修改 Steam 本地缓存前请确保退出正在运行的游戏；尽管工具每次写入前都会自动备份，仍建议定期自行备份 Steam `userdata` 目录。
