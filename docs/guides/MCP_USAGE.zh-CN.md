# MCP 快速开始

RemoteX 提供 16 个 MCP 工具，覆盖远程执行、后台任务、SFTP 与连接查询。本文只讲
接入和常用调用；完整语义、权限档与错误处理见 [MCP 参考](MCP.zh-CN.md)。

## 选择接入方式

| 你的情况 | 用哪种 |
| --- | --- |
| 已安装 DBX，想让 AI 使用保存的连接 | **DBX MCP 桥**（推荐） |
| 客户端可以直接拉起进程，没有 DBX | **独立 stdio** |
| 有 DBX，但客户端只支持 stdio | 独立 stdio + 桥接兜底 |

## 方式一：DBX MCP 桥（推荐）

RemoteX 0.1.5 起在 manifest 中声明了 `mcp` 工具贡献（`external_tools: true`），由官方
`dbx-mcp` 合并进工具目录，因此不需要为 RemoteX 单独配置 `--mcp` 进程，也不会把密码
放进工具参数。

### 1. 安装 dbx-mcp

macOS / Linux：

```bash
curl -fsSL https://dbxio.com/install-mcp | sh
```

Windows PowerShell：

```powershell
irm https://dbxio.com/install-mcp.ps1 | iex
```

Homebrew：`brew install t8y2/tap/dbx-mcp`。

脚本会打印客户端配置。`command` 使用展开后的绝对路径（GUI 客户端不一定继承 PATH）：

```json
{
  "mcpServers": {
    "dbx": {
      "command": "/Users/you/.dbx/bin/dbx-mcp"
    }
  }
}
```

### 2. 在 DBX 中授权

**设置 → MCP → 能力（Capabilities）**：

1. 启用 RemoteX 卡片。
2. 勾选允许 RemoteX 使用的已保存连接（或全部连接）。
3. 选择授权上限：只读（默认）/ 写入 / 完全访问。
   - 只读工具：`sftp_list_dir`、`sftp_stat`、`sftp_read_file`、`ssh_task_status`、
     `ssh_list_connections`、`ssh_list_known_hosts`。
   - 写入工具：写文件、上传/下载、移除 known_hosts、关闭连接。
   - 完全访问：`ssh_exec`、`ssh_exec_sudo`、`ssh_multi_exec`、`ssh_run_bg`、
     `ssh_terminal_input`。
4. 若启用了「高危工具调用执行前请求人工确认」，完全访问工具每次调用都会先弹窗。

### 3. 发现与调用

```text
dbx_plugin_list
  → 找到 io.dbx.remotex
dbx_plugin_tools { "plugin_id": "io.dbx.remotex" }
  → 确认可用工具、访问级别与参数 Schema
dbx_plugin_call {
  "plugin_id": "io.dbx.remotex",
  "tool": "ssh_exec",
  "dbx_connection": "<connection id>",
  "arguments": { "command": "uptime" }
}
```

- 只有一个允许连接时可省略 `dbx_connection`。
- 平铺模式（默认）可直接调用 `dbx_remotex__ssh_exec`。
- 工具参数里不要传 `connectionId` / `connectionName`，宿主会移除并绑定。
- 凭据由 DBX 解析，不出现在工具参数里。
- 连接配置（跳板、sudo、TOTP）与工作台共用。
- 首次连接未知主机需确认主机密钥。

## 方式二：独立 stdio

```bash
dbx-plugin-sshx --mcp
```

客户端配置：

```json
{
  "mcpServers": {
    "remotex": {
      "type": "stdio",
      "command": "/absolute/path/backend/target/release/dbx-plugin-sshx",
      "args": ["--mcp"]
    }
  }
}
```

特点：

- 无 DBX 连接存储，凭据内联传入。
- 未知主机 TOFU：首次记录，之后变化拒绝。
- 数据目录可用 `DBX_PLUGIN_DATA_DIR` 重定向。
- 传 `connectionId` 但本会话未注册时，会尝试转发给运行中的 DBX 应用。

内联凭据示例：

```json
{
  "host": "10.0.0.12",
  "port": 22,
  "username": "ops",
  "password": "..."
}
```

私钥可用 `privateKeyPath` 或 `privateKey`。凭据会进入工具参数与模型上下文，仅限
本机可信会话。

### 只读入口

```bash
DBX_SSH_MCP_READ_ONLY=1 dbx-plugin-sshx --mcp
```

整个进程强制只读，适合生产环境。

## 工具速览

### 远程执行

| 工具 | 用途 |
| --- | --- |
| `ssh_exec` | 执行非交互命令；只读连接只放行巡检命令 |
| `ssh_exec_sudo` | sudo 执行，自动应答 TOTP/2FA |
| `ssh_multi_exec` | 在 1–10 个连接上执行同一命令 |
| `ssh_run_bg` | 长命令后台运行，返回 taskId/logPath |
| `ssh_task_status` | 轮询后台任务状态与输出 |
| `ssh_terminal_input` | 向已打开的终端注入输入 |

### 文件传输

| 工具 | 用途 |
| --- | --- |
| `sftp_list_dir` | 列目录 |
| `sftp_stat` | 查看路径信息；也用于判断存在性 |
| `sftp_read_file` | 读文件，支持 offset 分页 |
| `sftp_write_file` | 写文件，父目录需已存在 |
| `sftp_upload` | 本地 → 远端单文件 |
| `sftp_download` | 远端 → 本地单文件 |

### 连接与主机

| 工具 | 用途 |
| --- | --- |
| `ssh_list_connections` | 列出已保存连接的元数据 |
| `ssh_list_known_hosts` | 列出插件 known_hosts |
| `ssh_remove_known_host` | 移除 known_hosts 条目 |
| `ssh_close` | 关闭缓存连接 |

## 典型用法

### 服务器巡检

```text
ssh_list_connections
→ ssh_exec { connectionId, command: "uptime; free -m; df -h /data" }
```

### 长任务

```text
ssh_run_bg { connectionId, command: "apt upgrade -y" }
→ 返回 taskId/logPath
→ ssh_task_status { connectionId, logPath }
```

后台命令用 nohup 运行，日志在远端 `/tmp/.dbx-ssh-tasks/`，断线后可继续查询。

### 多机执行

```text
ssh_multi_exec {
  targets: ["<id1>", "<id2>"],
  command: "systemctl is-active nginx",
  mode: "parallel"
}
```

一次最多 10 个目标；`targets` 填 connectionId 或 connectionName。不提供 sudo。

### 文件分发

```text
sftp_upload { connectionId, localPath: "/tmp/app.tar.gz", remotePath: "/tmp/app.tar.gz" }
→ ssh_exec { connectionId, command: "tar -xzf /tmp/app.tar.gz -C /opt/app" }
```

本地路径必须落在允许根内；敏感路径一律拒绝。

## 安全边界

调用在执行前经过：

1. **连接范围**：`connectionScope` 允许清单。
2. **只读连接**：写操作与 sudo 拒绝。
3. **只读命令白名单**：只放行可证明只读的巡检命令。
4. **敏感路径**：只读连接上拒绝凭据与私钥位置。
5. **sudo 白名单**：提权命令必须命中连接配置。
6. **危险命令确认**：灾难模式要求 `confirmDestructive: true`。
7. **人工审批**：`execPermissionMode=confirm` 时再请求一次确认。

这些门都在网络 I/O 之前执行。

## 常见问题

### 找不到工具

先用 `dbx_plugin_list` 确认 RemoteX 出现在目录中，再调用
`dbx_plugin_tools { "plugin_id": "io.dbx.remotex" }` 查看 16 个工具。没有出现在目录里时：

- 确认 DBX 为 0.6.78 或更高（本插件要求 `host_api >= 1.5.0`）；
- 确认插件版本为 0.1.5 或更高；
- 在 **设置 → MCP → 能力** 中启用 RemoteX。

### 工具看得见但调用被拒

- `AboveCeiling` / 工具不在列表里：在能力页把授权上限调到 `write` 或 `full`。
- `PendingApproval`：新工具或提升过权限级别，需要在能力页确认。
- 被全局 MCP 工具白名单或连接 allowlist 过滤：检查 **设置 → MCP** 的对应设置。

### 连接 id 解析失败

用 `ssh_list_connections` 取 id；连接名重复时补 `host`/`port`/`username`。

### 工具被拒绝

按错误文案区分只读、白名单、危险命令、路径或权限档。详见
[MCP 参考的常见错误](MCP.zh-CN.md#常见错误)。

### 命令执行很久

改用 `ssh_run_bg` + `ssh_task_status`。宿主等待有上限，后台任务不受影响。

## 验证

```bash
cargo build --release --manifest-path backend/Cargo.toml
python3 scripts/smoke/smoke_mcp.py --binary backend/target/release/dbx-plugin-sshx
```

真机回环：

```bash
DBX_SSH_SMOKE_PASSWORD=... python3 scripts/smoke/smoke_mcp.py \
  --host <host> --port <port> --username <user>
```

## 下一步

- 完整工具语义与权限档：[MCP 参考](MCP.zh-CN.md)
- 产品功能：[功能指南](../features.zh-CN.md)
- 安全模型：[安全模型](../security.zh-CN.md)
