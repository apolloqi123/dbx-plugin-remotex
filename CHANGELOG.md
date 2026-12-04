# Changelog

本文件记录 RemoteX 的面向用户的版本变更。

This file records user-facing changes for RemoteX.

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
