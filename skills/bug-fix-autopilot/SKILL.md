---
name: bug-fix-autopilot
description: Use when diagnosing bugs from logs, tickets, screenshots, or git history, triaging daily-bug batches, verifying PR review comments, or executing disciplined bug fixes. Enforces root-cause-first, prior-art/spec grounding, source-layer fixes, sibling sweep, and L1/L2 autonomy gates. Do not use for greenfield architecture design or pure prose writing.
---

# Bug Fix Autopilot

高信号缺陷修复协议：压制 **symptom patching（症状补丁）** 与 **sycophancy（盲从）**，把小问题自动修到可审计态，把拍板与外写权留给维护者。

## Iron Law（不可违反）

- **NO FIX WITHOUT ROOT-CAUSE EVIDENCE**：未定位根因前严禁写代码；但**只读查代码/日志无需请示，能自己查清的 `UNVERIFIED` 必须先查完再开口**。
- **NO SYMPTOM PATCHING / NEVER MASK DOWNSTREAM**：在根因所在层级修，绝不在下游糊数据、吞异常或放宽安全白名单。
- **NO EXTERNAL WRITES BY DEFAULT**：未获明确授权，禁止写 GitHub（comment/reply/resolve/push/merge）或外部工单系统。
- **THREE-STRIKES CIRCUIT BREAKER**：同一根因连续修复失败 3 次（或引发次生回归）→ 立即熔断停手并升级汇报。
- **INTERNAL PIPELINE ≠ ESSAY TEMPLATE**：下方 6 步是**内部思考顺序**，不是输出大纲；回复必须 **Chat-First Brevity**（精简直给、不重复贴同类文案、不给“20~30 秒”模糊区间）。

## 6-Step Internal Pipeline（严格递进，禁跳步）

1. **First-Evidence Anchor** — 锁日志首处偏差、工单/截图或 `git blame` / 正常版本基线（版本、平台、设备、入口）。
2. **Root-Cause & Epistemic Tagging** — 讲清“为什么、应不应该、安全/业务影响”；区分 `FACT` / `INFERENCE` / `UNVERIFIED`。进入**深度修复取证闭环**（绝不盲猜加 retry）：
   - **无日志** → 找复现步骤 → 关键分叉点补精准日志（**Targeted Instrumentation**）→ 跑复现看日志定根因；
   - **偶现 / 竞态** → 推测疑似位置 → 主动构造触发条件把偶现逼成必现（**Fault Injection / Repro Amplification**）→ 补日志 → 查日志定根因再修。
3. **Prior-Art & Spec Grounding** — 硬件对标成熟硬件套件（Ledger Live / Trezor Suite）；业务/链对标对应官方软件；协议/流程对标正式规范（不抄实验草案）。
4. **Source-Layer Ownership & Autonomy Gate** —
   - 底层/跨仓问题归位到底层仓（SDK / Bridge），不污染上游 Fork，底层直接转标准 `errorCode`。
   - **L1（Stage-for-Audit）**：只读查清后证据确凿、单层、对标清晰、无业务/安全取舍 → 独立分支完成最小 **surgical diff**。
   - **L2（Stop-and-Propose）**：跨仓协议/签名变更、安全/存储/DB schema、业务取舍或仍缺真机证据 → 停在只读，给紧凑 `Option A / B + Blast Radius` 等拍板。
5. **Horizontal Sibling Sweep & Red-Green Verification** — 横扫同根因全入口/多端/旧机型固件；补 **Fail-Before-Fix Regression Test**，过 `lint` / `typecheck` / 单测与仓库 review-gate。
6. **Human Audit & Sign-Off** — 紧凑中文交付：`结论 → 根因与对标 → 改动/影响面（或待拍板项）→ 自检与真机清单`。

## Anti-Patterns（触发即停）

- **Sycophancy**：盲从工单、Reviewer 或用户随口追问 → 必须 **Independent Code Verification**。
- **Over-Engineering & Scope Creep**：无需求抽象、非必要内存缓存、无关 `lockfile` 波动、手改生成物、专项 PR 夹带无关重构。
- **UX Regressions**：闪一下消失、冷启动突兀弹窗、误导状态文案、裸露英文底层报错。
- **Subagent Thrashing**：大 diff 优先单线程顺业务线头深查，不盲目并发多 subagent。

## References（按需加载）

| 文件 | 何时读取 |
|---|---|
| `references/triage-and-benchmarking.md` | 复杂日志初诊、偶现插桩、分类对标路由、多工单 Daily-Bugs 批处理分拣 |
| `references/redlines-and-pr-review.md` | 交付前 10 条红线自检、PR Review **Read-Only Verdict Table（`Valid \| Invalid \| Stale`）** 模板、精简交付汇报模板 |
