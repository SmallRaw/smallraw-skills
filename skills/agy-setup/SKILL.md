---
name: agy-setup
description: "User types /agy-setup to interactively configure Antigravity CLI (agy) settings — stacked quota statusLine (5h/7d usage bar with hybrid stdin.quota + ultra-low-frequency /usage fallback) and future extensions."
user-invocable: true
disable-model-invocation: true
---

# Antigravity CLI 配置向导

交互式配置 Antigravity CLI（`agy`）的 `statusLine` 等设置。每个配置项独立，可单独开关或重新设置。

## 核心规则

1. **先检测再提问**。每个配置项先读取当前状态（已开启/已关闭/未配置），展示给用户后再问是否修改
2. **仅全局作用域**。Antigravity CLI 的 `settings.json` 只有全局文件 `~/.gemini/antigravity-cli/settings.json`（没有项目级 `settings.json`），无需询问项目级/全局级
3. **合并不覆盖**。写入 `~/.gemini/antigravity-cli/settings.json` 时必须 merge 现有内容，不能丢失 `permissions`、`trustedWorkspaces`、`model` 等已有配置
4. **脚本能做的不用 AI**。`statusLine` 与后台抓取脚本用纯 bash/jq，且 `agy --output-format json -p /usage` 实测耗 0 token

## 配置项

启动后依次询问以下配置项（用户可跳过任何一项）：

### 1. 额度状态栏（Stacked Quota StatusLine）

在 `agy` 原生状态栏下方叠加一行极简额度条（`stack_with_default: true`），自动跟随当前模型组（Gemini / Claude·GPT）展示 **5 小时（5h）与一周（7d）已用比例及重置倒计时**。

**检测**：检查 `~/.gemini/antigravity-cli/settings.json` 中是否存在 `statusLine` 配置，以及 `~/.gemini/antigravity-cli/hud-config.json` 中的当前参数。

**开启时**：将以下对象合并写入 `~/.gemini/antigravity-cli/settings.json`（`command` 必须为本 skill 下 `scripts/statusline.sh` 的**绝对路径**）：

```json
{
  "statusLine": {
    "type": "command",
    "command": "<ABS_PATH_TO_SKILL>/scripts/statusline.sh",
    "enabled": true,
    "stack_with_default": true
  }
}
```

**关闭时**：删除 `~/.gemini/antigravity-cli/settings.json` 中的 `statusLine` 字段（或在用户希望保留命令时将 `statusLine.enabled` 设为 `false`）。

**额度子选项**（开启状态栏后可按需调整，写入 `~/.gemini/antigravity-cli/hud-config.json`）：

| 子选项 | 配置字段 | 默认值 | 说明 |
|--------|----------|--------|------|
| 数据源策略 | `quota.source` | `"hybrid"` | `hybrid`（优先读 `stdin.quota`，缺 5h/7d 桶时才超低频调 `agy -p /usage` 补齐）/ `usage-cmd`（仅用低频 `/usage` 缓存）/ `stdin-only`（只读原生 `stdin.quota`，永不启外部进程） |
| 显示模型组标签 | `quota.showGroupLabel` | `true` | 在进度条前显示当前模型组标签（`Gemini` 或 `Claude/GPT`） |
| 百分比方向 | `quota.showPercentMode` | `"used"` | `used`（已用 %，与 `cc-setup` 进度条一致，≥80% 紫、100% 红）/ `remaining`（剩余 %，与 `/usage` 一致） |
| 刷新最小间隔 | `refresh.usageRefreshSeconds` | `7200` | 全局两次 `agy -p /usage` 抓取之间的最小间隔秒数（默认 2 小时） |
| 每日调用硬上限 | `refresh.maxDailyFetches` | `9` | 全局每天最多调用 `agy -p /usage` 的次数（UTC+8 日历日，默认 9 次，对应 7:00–24:00 每 2 小时一次，无论成败均计次） |
| 活跃时段 | `refresh.usageActiveHoursUTC8` | `[7, 24]` | 仅在 UTC+8 该左闭右开小时段内触发后台抓取（默认 07:00–24:00，凌晨 0:00–7:00 完全静默） |

**配置文件结构**（`~/.gemini/antigravity-cli/hud-config.json`，所有字段可省略）：

```json
{
  "quota": {
    "source": "hybrid",
    "showGroupLabel": true,
    "showPercentMode": "used"
  },
  "refresh": {
    "usageRefreshSeconds": 7200,
    "maxDailyFetches": 9,
    "usageActiveHoursUTC8": [7, 24]
  }
}
```

**首次预热（可选）**：开启后如果选择了 `hybrid` 或 `usage-cmd`，可询问用户是否立即手动执行一次 `<ABS_PATH_TO_SKILL>/scripts/usage-fetch.sh --force` 验证并填充初始缓存。

**多 Agent / 多 `agy` 实例单数据源保障**：所有并发运行的 `agy` 实例、子 Agent 与工作区严格共享同一份全局状态目录（`~/.gemini/antigravity-cli/hud/`，可用环境变量 `AGY_HUD_DIR` 覆盖）：
`usage-cache.json`（缓存与 `lastGoodData`）、`usage-last-fetch`（全局冷却时间戳）、`usage-daily-count`（全局每日计数 `YYYY-MM-DD <n>`）、`usage-fetch.lock/`（内核级原子锁目录 + PID 存活检测）。即使同时打开几十个 `agy` 窗口，同一时间窗口内也只会由抢到锁的 1 个实例调用一次 `agy -p /usage`，其余实例直接复用同一份缓存。**脚本绝不能往项目目录写任何文件**。

## Gotchas

1. **settings.json 语法错误会导致 agy 启动报错**。修改后必须 `jq -e . ~/.gemini/antigravity-cli/settings.json` 验证
2. **不要把 `statusLine` 设为布尔值**。`agy` 文档明确说明设成 `true`/`false` 会被解析成无 `command` 的对象导致脚本不运行；必须保持对象结构
3. **statusLine 脚本有 5 秒硬超时，连续失败 30 次会被自动禁用**。后台触发 `usage-fetch.sh` 时必须关闭标准流（`</dev/null >/dev/null 2>&1 & disown`），避免子进程继承 stdout 管道拖住主脚本；若被禁用可在 TUI 执行 `/statusline enable`
4. **`agy -p /usage` 耗时约 5–15 秒且可能因 PATH 精简找不到二进制**。`usage-fetch.sh` 已内置 `/opt/homebrew/bin/agy` 等常见路径兜底、`--print-timeout 25s` 及 `AGY_HUD_IN_FETCH=1` 防递归保护
5. **未消耗过的模型组 `reset_time` 为 `1970-01-01T00:00:00Z`**。例如从未用过 Claude/GPT 桶时 `remaining_fraction` 为 `1` 且重置时间为 Unix 纪元零点，脚本已过滤该值避免显示异常倒计时
6. **在 `agy` 中修改 `settings.json` 后需重启会话或执行 `/statusline enable` 刷新生效**。完成后提醒用户

## 交互流程

```
1. 读取 ~/.gemini/antigravity-cli/settings.json 与 ~/.gemini/antigravity-cli/hud-config.json
2. 展示当前状态（statusLine 是否开启、stack_with_default、数据源策略、间隔与每日上限、缓存状态）
3. 询问：开启 / 修改参数 / 关闭 / 跳过？
4. 执行修改，用 jq -e . 验证 JSON
5. （开启且非 stdin-only 时）询问是否执行一次 usage-fetch.sh --force 做初始验证
6. 汇总变更，提醒用户重启 agy 会话或运行 /statusline enable 生效
```
