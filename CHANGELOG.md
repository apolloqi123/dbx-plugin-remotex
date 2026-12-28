# Changelog

本文件记录 RemoteX 的面向用户的版本变更。

This file records user-facing changes for RemoteX.

## [0.1.9] — 2026-12-28

- 修复 macOS 中文输入法（简体拼音等）组合中途按 Caps Lock 导致的预输入提前发送 / 重复输入（如 `dock` → `dockdock`）：组合期间吞掉所有非 229 的普通 keydown（Caps Lock、功能键、Esc 等），不再让 xterm 同步提交未上屏的拼音；同时识别 WKWebView 用 macOS 虚拟键码 57 上报的 Caps Lock，大小写切换照常生效。
- 修复终端中文输入法提交后（切换中英文、提交候选词）的重复输入（`dockdock`），覆盖主终端与分屏终端。
- 终端底部不再被命令状态行 / AI 排查条遮挡：命令行标记与 AI 修复条改为独立布局行，始终为终端视口预留高度。
- 智能建议与命令历史按使用频次排序，历史面板显示使用次数；持久化历史进一步收紧敏感信息过滤。
- 新增无会话首页：欢迎区、快捷操作（本地终端、新建连接指引、设置）、SSH/RDP/VNC/Telnet 快速连接表单以及已保存/最近连接列表。
- AI 助手空状态与输入框工具栏重设计：空状态更简洁，工具栏通过容器查询在窄面板下自适应；输入法组合中的回车不再误发送消息或误选 `/` 命令；模型回复超时改为 15 分钟无输出/无进展的停滞超时。
- 远程桌面：RDP 支持 100%–500% 缩放因子；RDP/VNC 画布输入法组合安全（候选回车不再发往远端）；VNC 新增只读观赏模式。

**Fixes Chinese IME input in terminal: pressing Caps Lock or any other non-IME key while pinyin pre-edit is composing no longer leaks or duplicates the text (e.g. dock → dockdock), including WKWebView's macOS virtual key code 57 shape; also fixes duplicate commits after IME switches in main and split terminals. The terminal viewport is no longer occluded by the command marker / AI fix bar. Command suggestions and history are ranked by usage with count badges and stricter secret filtering. Adds a no-session home page with quick actions, quick connect and recent connections. Redesigns the AI assistant empty state and composer toolbar and makes Enter during IME composition safe; model replies use a 15-minute inactivity timeout. RDP gains a 100–500% scale factor, RDP/VNC handle IME composition safely and VNC adds view-only mode.**

## [0.1.8] — 2026-12-17

- 新增内置 AI 助手侧栏：支持只读 / 受限 / 完全访问三档执行权限、命令审批卡片与「记住此连接」、审批后立即显示执行中反馈、历史会话、DBX 模型与本机 Agent（ACP）选择、`@` 文件与本地 Skill、`/` 命令、消息复制/重试与 Markdown 展示；命令在当前工作台会话（SSH 或本地 Shell）执行并写入审计日志。
- 终端命令失败后显示 AI 排查条（SSH 的 bash/zsh 通过 OSC 633 上报退出码），点击后打开 AI 助手并发送脱敏输出快照，首次发送前提供预览确认。
- AI 助手与失败排查的回复语言跟随 DBX 界面语言（简体中文、繁体中文、English、Español、Italiano、日本語、Português）。
- 新增首次使用指引：连接建立后先提示 AI 助手入口（1/4），点击打开面板后继续功能介绍（2/4–4/4）；完成或跳过后只展示一次，可从面板顶部重新查看。
- Docker 面板新增「容器 / 镜像 / 卷 / 网络」资源页签与搜索、容器状态筛选与命令行展示；镜像、卷、网络按需读取且不影响容器轮询，旧版 Docker CLI 自动回退。
- SFTP 文件行改为文件名优先显示，修改时间与权限码在悬停时所有行同步完整显示，详情图标不再占用列宽并覆盖权限码位置。
- 设置弹窗改为更紧凑的布局；工具条图标支持拖拽重排并持久化顺序。
- 改进终端命令提交采集（键盘输入、快速命令、批量发送、换行粘贴与快速键入回显滞后兜底），减少失败命令 AI 排查漏判。

**Adds the built-in AI assistant side panel with three permission tiers, approval cards with immediate running feedback, per-server history, DBX models or local ACP agents, @ file/skill context, / commands, retry/copy and Markdown rendering; commands run in the current workbench session and are audited. Adds terminal failed-command troubleshooting that opens the assistant with a redacted output snapshot and a first-send preview, with replies following the DBX UI locale. Adds a one-time first-connection guide (toolbar entry 1/4 → panel features 2/4–4/4). The Docker panel gains Images, Volumes and Networks tabs with search plus container filtering and command display; SFTP rows prioritize filenames with hover-expanded metadata; settings are more compact and toolbar icons can be reordered by drag.**

## [0.1.7] — 2026-12-08

- SFTP 上传不再看起来「传了两遍、进度条跑了两次」：传输行与进度条只跟随真实网络字节数，本机缓冲/压缩阶段改用「缓冲中 / 压缩中 / 解压中 / 准备中」状态标签区分（issue #5）。文件仍只上传一次；若远端真的出现 `name (1).ext`，说明是重复拖入/重复点击触发了同名重命名。
- SFTP 文件树行尾的大小、修改时间、权限码整体右对齐并收紧列间距；详情图标不再占用行内宽度，鼠标悬停时覆盖在权限码位置显示，文件名因此可以多显示约 20px。
- RDP 连接表单新增「交互式登录」：不自动登录，停在 Windows 登录界面由用户手动输入密码，并关闭 NLA。用于 Windows 一直停在「请稍等」这一已知的远端会话/配置文件问题（issue #6）；已在故障排查文档补充该场景的处理步骤。

**SFTP uploads no longer look like they run twice — the row and progress bar follow only the real network bytes, and local buffering/compression is shown as a phase label (issue #5). SFTP rows right-align and tighten the size/date/permission columns, and the details icon now overlays the permission code on hover instead of reserving width, leaving more room for names. RDP gains an "Interactive sign-in" option that opens the Windows sign-in screen instead of auto-logon and turns NLA off, for hosts that hang on "Please wait" (issue #6).**

## [0.1.6] — 2026-12-08

- 简体和繁体中文界面中，插件名称显示为「终端远程X」；其他语言保持 `RemoteX`。连接入口、工作台与本地终端入口的中文标签同步更新。
- 无功能变更。

**Simplified and Traditional Chinese UI now shows the plugin name as 终端远程X; every other locale keeps RemoteX. No functional changes.**

## [0.1.5] — 2026-12-08

- MCP：manifest 新增 `mcp` 贡献并声明 `external_tools: true`。官方 `dbx-mcp` / Cursor 等外部客户端现在能发现 RemoteX 的 16 个工具，并通过 `dbx_plugin_call`（或平铺的 `dbx_remotex__<tool>`）复用 DBX 已保存连接；凭据由宿主注入，工具参数不再需要密码（issue #4）。
- 16 个工具按 `read` / `write` / `full` 声明访问级别，并分为远程执行、SFTP、连接三组；宿主的「设置 → MCP → 能力」可按连接授权、设置授权上限、逐工具关闭，`full` 工具还可叠加高危调用确认。
- 宿主要求提升到 `host_api >= 1.5.0`（DBX 0.6.78+）。旧宿主无法解析 `mcp` 贡献，会按不兼容处理，而不是静默显示「没有工具」。
- 文档对齐当前 DBX 工具名与安装方式：`dbx-mcp`、`dbx_plugin_list` / `dbx_plugin_tools` / `dbx_plugin_call`。

**Adds the manifest `mcp` contribution with `external_tools: true`, so Cursor and other clients of the official `dbx-mcp` server can discover RemoteX's 16 tools and call them through saved DBX connections without passwords in tool arguments. Every tool declares a `read`/`write`/`full` access level and a toolset; the host Capabilities page can grant connections, set the ceiling, and disable individual tools. Requires `host_api >= 1.5.0` (DBX 0.6.78+).**

## [0.1.4] — 2026-12-07

- SFTP 文件夹上传按顶层文件夹逐个上传：传输面板里每个文件夹一条任务，不再整批只显示一个文件夹；同名文件夹的覆盖确认复用「文件已存在」弹窗，可选择**覆盖 / 重命名 / 取消**，并勾选「应用到本批」让后续同名文件夹沿用当前选择。
- SFTP 文件行在名称右侧用「小字 + 低对比度」右对齐显示文件大小、修改时间与八进制权限码（如 `0644`）：今天只显示时分，今年显示月日 + 时分，更早显示年月日；目录大小显示占位符。面板较窄时先隐藏权限码、再隐藏时间，保证文件名可读；深浅主题下都保持次要层级。
- SFTP 多文件/文件夹上传改为逐项容错：单个文件失败不再中止整批，其余选中项继续传输，并在提示里给出「已上传 N 个，M 个失败」。远端文件传输窗口同样逐个文件继续，并在完成提示里显示失败数；此前一次失败会让后续已选文件/文件夹静默不上传。同批重名文件（含远端解析后的名字）自动让位为 `name (1).ext`，文件夹内单个不可读/超限条目只跳过自身，不再拖垮整个文件夹。
- 文件夹上传的裸文件（混合拖入的单个文件）会按同名策略询问/重命名，不再被归档解包静默覆盖；同名预检失败时不再当成「不存在」而直接覆盖。
- VNC 新增「铺满窗口」缩放：等比放大到铺满画布，超出部分滚动查看，不再留下黑边；修复工具栏「适应窗口」按钮未重新触发分辨率协商的问题。铺满/原始尺寸下可用滚轮或 Alt+方向键/翻页键平移本地视口，到边缘后按键再交给远端。
- VNC 会话不再保留空的右侧 SFTP/指标分栏：与 RDP 一样进入画布会话时收起右栏和批量发送栏，终端占满工作台宽度（含恢复态与从 SSH 切换过来的场景）。
- VNC 密码记住：首次连接成功后写入插件加密凭据库（宿主数据目录，0600 密钥封装的 AES-GCM），下次直连自动复用；首次直连无密码时直接弹出连接框，不再先报一次认证失败再自动重连。瞬时网络中断也不再闪现“连接失败”，而是显示重连中直到成功或重试耗尽。
- VNC 画面帧改为按 8ms 周期批量下发，并对每个矩形做 zlib 压缩后再过插件桥：macOS 屏幕共享一次刷新产生的数百个小瓦片合并为一条二进制消息，显著降低 IPC 与内存带宽压力，画面不再逐块“像素动画”式刷新（RDP 与 VNC 共用同一批量帧解码）。
- VNC 新增 macOS 账号登录（Apple ARD，RFB 安全类型 30）：填写 macOS 账号后可直接进入桌面，不再像纯 VNC 认证那样停在登录窗口；密码不再受 8 字节传统 VNC 限制。
- VNC 不再在后台轮询宿主剪贴板（避免宿主反复弹出 Paste 授权气泡），仅在显式 Ctrl/Cmd+V 时读取；远端剪贴板复制到本地不受影响。远端显示器休眠/无信号导致画面极小或无画面时会发送唤醒输入并提示。
- VNC 会识别服务端是否支持动态分辨率：macOS 屏幕共享等不支持 `SetDesktopSize` 的服务端不再反复重试，并在分辨率菜单与提示中给出说明；手动分辨率结果按请求号归因，自动协商不会误报失败。

**SFTP folder uploads now create one task per top-level folder with overwrite/rename/cancel prompts, files upload independently so one failure no longer aborts the batch, and rows show size, modified time and permission bits. Adds a VNC “Fill window” scale mode that zooms to cover the pane (overflow scrolls, no distortion) and makes the toolbar fit button renegotiate the desktop size again. VNC also remembers passwords, supports macOS Apple ARD login, batches compressed frame updates, and detects servers that cannot resize (macOS Screen Sharing) instead of retrying silently.**

## [0.1.3] — 2026-12-04

- 修复 RDP/VNC/Telnet 连接被当成 SSH 拨号的问题：连接表单不保存密码时，协议信息不再随凭据一起丢弃，工作台能正确路由到远程桌面（issue #1）。
- 统一圆角与主产品外观：标签页、批量发送条、弹层、侧栏面板的圆角改为跟随宿主 `--radius` 派生，不再使用明显偏大的固定值（issue #2）。

**Fixes RDP/VNC/Telnet connections being dialed as SSH when the connection form has no saved password (the protocol now survives an empty password), and scales plugin corner radii from the host `--radius` so tabs, popovers and panels match DBX instead of using oversized fixed values.**

## [0.1.2] — 2026-12-02

- 修复命令历史在方向键召回命令、修改后执行时丢失前半截的问题（重定向/变量/别名补齐后不再按提示符裁断）。
- 服务器 shell 历史导入补全执行时间：zsh `EXTENDED_HISTORY` / bash `HISTTIMEFORMAT` 的时间戳会显示在历史面板；调大历史条数后时间/时长/退出码列不再缺失。
- 修正多连接并发导入时历史串桶、`tail` 截断导入半条命令、已打开历史面板不刷新等问题。
- 凭据/验证码/选择提示（`sudo` 密码、OTP、`y/n` 等）的应答不再写入命令历史。

**Fixes command-history corruption after recalling and editing a command with ↑/↓ (redirects and variables no longer truncate the entry). Remote shell history now imports zsh/bash timestamps, history metadata stays aligned with the configurable history limit, concurrent imports are scoped to the right connection, truncated `tail` lines are dropped, and open panels refresh in place. Answers typed into password/OTP/selection prompts are never recorded.**

## [0.1.1] — 2026-11-21

- 更新插件描述，增加 SFTP 管理、Docker 面板、主机监控、命令管理等功能介绍。
- SFTP 编辑器为 Shell、Nginx、Tcl、Makefile 内置语法高亮并修正这些模式的注释识别；其他语言按需加载，加载失败时降级为纯文本。
- 版本号升级至 0.1.1。

**Updated store description to call out SFTP management, Docker panel, host monitoring, and command management. The SFTP editor now ships its own Shell, Nginx, Tcl and Makefile highlighting with correct comment detection, loads other languages on demand, and falls back to plain text when a grammar fails to load. Version bumped to 0.1.1.**

## [0.1.0] — 2026-11-16

首个准备上架 DBX 商店的稳定版（`0.0.1-beta` 为预发布，未进入商店）。

- SFTP 上传遇到同名文件时，选择「覆盖」或「重命名」并勾选「应用到全部」后，同批已排队的文件不再逐个询问。
- 编辑器页签栏新增「关闭全部」按钮；有未保存修改时只确认一次。
- 修正插件描述中的协议列表（`serial and local shell`）。
- 发布构建固定从 release tag 构建，保证 `source` 与安装包字节可追溯。

**First stable release prepared for the DBX Store** (`0.0.1-beta` was a
pre-release and was never listed). Batch "apply to all" now answers the rest of
the queued conflict prompts; the editor gains a Close all button; the plugin
description lists local shell correctly; release builds are produced from the
release tag itself.

## [0.0.1-beta] — 2026-11-15

- **RemoteX 品牌首个版本**：该插件基于插件市场里的“终端”（[**dbx-plugin-ssh**](https://github.com/jinpy666/dbx-plugin-ssh)）进行开发。插件标识切换为 `io.dbx.remotex`，首个版本`0.0.1-beta`。
- 连接入口、工作台、文件系统贡献点、转发菜单与 Scheduler Task Provider 的标识同步更新。
- 插件数据目录、Known Hosts、录制、传输历史与 MCP 设置随新标识使用独立目录；旧版本数据不会自动迁移。
- 文档与 README 更新为 RemoteX 当前能力与仓库地址。

**First RemoteX-branded release.** The plugin id is now `io.dbx.remotex`, and the first version is`0.0.1-beta`. Contribution ids, the plugin
data directory, Known Hosts, recordings, transfer history, and MCP settings follow
the new identity; data from the previous id is not migrated automatically.
