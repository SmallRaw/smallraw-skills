---
name: ui-design-craft
description: 编写、审查或精细抛光 Web/App 前端 UI、组件与 AI 产品界面，或把“看着挤、没重点、发飘发脏、动效生硬、不像成品”等模糊体感转化为精确视觉与交互修复时触发。纠偏 AI 默认常犯的间距、排版、色彩、圆角、阴影、动效、控件语义与 AI 界面模式错误。需要整体产品方向、品牌性格与内容取舍时可配合 ui-design-filipiuk-style 使用；不用于纯文字写作或无界面后端任务。
---

# UI Design Craft：把“哪儿不对劲”翻译成精确工艺修复

AI 写前端界面时，往往不是大结构崩了，而是反复栽在几十个可枚举的微工艺、控件语义和 AI 交互细节上。本 skill 把常见“看着不对”的模糊体感映射到精确的设计术语与可执行改动，既用于编码前的默认纠偏，也用于审查与抛光。

> **来源与边界**：本 skill 由两部分互补构成——`topinspo.design/vocabulary` 的 **95 项设计工艺词汇**（视觉、动效、控件与 AI 界面模式）+ **9 块通用交互工程边界规则**（浮层避让、悬停意图、细分决策树、角色曲线、中英文排版、移动端避坑及指针/焦点/状态连续性，已过滤强风格特效）。文中的 `px`、`ms`、色值均为**示意基线**，实施时优先继承项目既有的 Design Tokens、组件库与平台规范。产品方向、品牌性格与整体取舍交由 `ui-design-filipiuk-style`（若已安装）负责；本 skill 聚焦像素级工艺、控件选型与交互完成度。

## 工作方式

1. **先承接现有系统**：检查项目已有 tokens、组件与风格，不为了套用示意数值而破坏既有设计系统。
2. **先翻译症状，再动最准的杠杆**：把“挤 / 没重点 / 发脏 / 生硬”定位到具体术语，只改直接相关的属性（例如调容器 `padding` 时不误伤子项 `gap`；空间紧时优先加 `font-weight` 而不是盲目放大字号）。
3. **按需读参考表**：不要一次全读 `references/`，只按当前页面涉及的领域加载对应文件。
4. **交付前做一次“AI 味”扫描**：对照下方 6 条纠偏规则与 Gotchas 快速复查实现代码或渲染结果。

## 症状 → 精确诊断路由

收到模糊反馈或自查觉得“不像成品”时，先按体感定位候选术语，再查阅对应参考表：

| 体感症状 | 优先排查的工艺术语 | 对应参考表 |
|---|---|---|
| **看着挤（Cramped）** | Padding、Gap、Line Height、Proximity、Whitespace、Key-Value Alignment、Bottom-Aligned CTA、Font Weight、Line Clamp、Middle Truncation、Relative Time、Nested Cards、Avatar Stack、Badge Counter、Aspect Ratio、Segmented Bar、Card Stack、Edge Fade、Floating Bar、Hover Reveal、Loading Button、Touch Target、Inline Edit、Dropzone、Progressive Disclosure、Combobox、Input Affix、Split Button、OTP Input、Thinking Disclosure、Context Chips、Ghost Text、Response Versions | `visual-craft.md` / `interaction-and-patterns.md` / `ai-ui-patterns.md` |
| **没重点（No focus）** | Hierarchy、Proximity、Whitespace、Key-Value Alignment、Bottom-Aligned CTA、Divider vs. Space、Font Weight、Baseline Alignment、Shortcut Hint、Inline Code、Relative Time、Accent、Muted Text、Semantic Color、Tint & Shade、Disabled State、Destructive Action、Status Dot、Icon Container、Segmented Bar、Scrim、Button Hierarchy、Tabs vs. Segmented、Bento Grid、Breadcrumb、Step Indicator、Selection Card、Range Slider、Progressive Disclosure、Split Button、Diff View、Approval Gate、Structured Output | `visual-craft.md` / `interaction-and-patterns.md` / `ai-ui-patterns.md` |
| **发飘发脏（Muddy）** | Concentric Radius、Border Radius、Nested Cards、Hairline Border、Icon Container、Badge Counter、Aspect Ratio、Layered Shadow、Card Stack、Drag Lift、Optical Alignment、Baseline Alignment、Tracking、Tabular Numbers、Text Balance、Contrast、Tint & Shade、Disabled State、Status Dot、Scrim、Edge Fade、Sticky Header、Scroll Snap、Inline Edit、Secret Field、Split Pane、Citation Pill | `visual-craft.md` |
| **动效生硬（Stiff）** | Easing、Origin-Aware Motion、Directional Motion、Spring、Stagger、Press State、Loading Button、Exit Motion、Scroll Snap、Number Ticker、Hold to Confirm、Drag Lift、Shared Element、Hover Reveal、Streaming Text、Undo Toast | `interaction-and-patterns.md` |
| **控件选错 / 难命名** | Switch vs. Checkbox、Tabs vs. Segmented、Popover vs. Tooltip、Modal vs. Drawer、Touch Target、Empty State、Inline Validation、Skeleton、Command Palette、Bento Grid、Breadcrumb、Step Indicator、Selection Card、OTP Input、Inline Edit、Secret Field、Range Slider、Dropzone、Split Pane、Hold to Confirm、Combobox、Input Affix、Split Button、Inline Code、Avatar Stack、Sticky Header、Floating Bar | `interaction-and-patterns.md` |
| **AI 界面粗糙（AI UI）** | Prompt Composer、Context Chips、Slash Command、Suggested Prompts、Ghost Text、Streaming Text、Thinking Disclosure、Tool Call Steps、Citation Pill、Structured Output、Response Versions、Diff View、Undo Toast、Approval Gate | `ai-ui-patterns.md` |
| **边缘崩坏 / 误触 / 移动端怪异** | 浮层越界翻转与限高内滚、避开吸顶/吸底栏、悬停热启动与安全三角区、触摸容差/滞回/手势消歧/指针捕获、乐观更新、焦点管理与滚动锚定、Toast vs. Notification、Select vs. Dropdown、空状态三级尺寸、角色动效曲线、flex `min-width: 0` 与避头尾、iOS 点击高亮与粘滞 `:hover` | `interaction-boundaries.md` |

## 纠偏 AI 默认坏习惯的 6 条核心规则

### 1. 几何与表面：拒绝卡片套娃、内外同圆角与糊成一团的边影
- **同心圆角（Concentric Radius）**：嵌套元素的圆角遵循 `内圆角 = 外圆角 - 间距`（如外 `20px`、内边距 `10px` → 内 `10px`），不要内外都写死同一个圆角。
- **压平卡片套娃（Nested Cards）**：避免卡片里再套带边框和阴影的卡片；压平成单层容器，内部优先用留白分组，必要时只留一条 `0.5px` 低对比 **极细描边（Hairline Border）**。
- **统一轮廓、画幅与占比**：列表轮廓各异的图标装进统一圆角 **图标容器（Icon Container）**；媒体卡片锁死统一 **画幅比例（Aspect Ratio）** 配 `object-fit: cover`；**数字角标（Badge Counter）** 超 `99` 封顶 `99+`、为 `0` 直接隐藏；多项容量占比合并进单条 **分段占比条（Segmented Bar）** 而非多条竖排进度条。
- **克制圆角与层次景深**：收拢圆角体系（容器略大、控件略小）；浮起表面用 **多层极淡阴影（Layered Shadow）** + 细描边；多条排队通知/卡片用逐级缩小的 **层叠堆叠（Card Stack）** 省空间；拖拽行时做 **拖拽浮起（Drag Lift）**（微放大浮起 + 原位虚线凹槽 + 邻项轻退）。
- **边界与遮罩**：弹窗必须配半透明 **遮罩层（Scrim）**；吸顶栏在内容滚到下方时浮现底边线与轻阴影（**Sticky Header**）；横向滚动容器边缘用 `mask-image` 做 **边缘渐隐（Edge Fade）**，不要生硬把字砍成一半。
- **视觉校准优先于数学居中**：播放三角等不对称图形做 **视觉对齐（Optical Alignment）** 微调；大数字配小单位（如 `$29 / month`）用 `align-items: baseline` 做 **基线对齐（Baseline Alignment）**。

### 2. 间距与排版：用间距差分组，用字重与排版特性提精度
- **亲密性（Proximity）、键值对齐与卡片底对齐**：同一组内紧贴、不同组间拉开；详情元数据用 **键值对齐（Key-Value Alignment）** 去冒号分两列对齐；并排卡片用等高纵向 flex + `margin-top: auto` 实现 **卡片底对齐（Bottom-Aligned CTA）**，避免按钮高低错位。
- **留白优先于分割线（Divider vs. Space）**：同类行靠留白分开，只在跨分组处保留极淡细线，不要每行下面画横线。
- **紧空间加字重不放大字号**：列表或高密面板中优先用 `font-weight`（如 600）建立层级，而不是把字号撑大挤坏行高。
- **排版精度检查**：数值/价格/实时指标必开 `tabular-nums`（**Tabular Numbers**）；短标题加 `text-wrap: balance`（**Text Balance**）；大标题微收负字距、小号全大写放宽正字距（**Tracking**）；长文件名/ID 用 **中间截断（Middle Truncation）**，多行摘要用 **Line Clamp**；正文命令/路径做成浅灰等宽 **行内代码（Inline Code）**；动态流用 **相对时间（Relative Time）** 并在悬停展示精确时刻；菜单快捷键独立右对齐（**Shortcut Hint**）。

### 3. 色彩分工：收紧强调色，用同色明暗阶与清晰状态分清边界
- **唯一强调色（Accent）与按钮主次（Button Hierarchy）**：同一区域只留一个实心主按钮承接强调色，筛选/次级动作退成中性描边或文字链接。
- **同色明暗阶（Tint & Shade）与状态指示点（Status Dot）**：普通标签/提示条用同色浅底 + 极细边 + 深字替代刺眼实色块；高密列表状态行进一步收敛为 `6px` 语义圆点 + 中性文字，避免彩色胶囊喧宾夺主。
- **语义色与对比度底线**：**语义色（Semantic Color）** 只用于状态；**弱化文字（Muted Text）** 退后但常规可读文字仍须守住对比度底线（≥ 4.5:1）。
- **禁用态（Disabled State）与危险操作（Destructive Action）**：禁用控件压平成哑光浅灰底并去掉投影，不要只靠半透明 `opacity`；删除等不可逆菜单项用细线隔开落到底部并配克制警示红。

### 4. 控件语义与密度：按生效时机选控件，把低频动作收起来
- **四组极易用反的控件语义**：
  - **Switch vs. Checkbox**：立刻生效用开关，点提交/保存才生效用复选框；不要用两个 Radio 表示开/关。
  - **Tabs vs. Segmented**：切换页面/频道用标签页，切换同一份数据的视图或时间范围用分段器（2–5 项）；更多项用 `Select / Combobox`，并区分 **Select（选值）vs. Dropdown（执行动作）**。
  - **Popover vs. Tooltip**：纯文字短说明用 Tooltip，含可点控件用 Popover；系统异步消息用持久 **Notification**，当前操作轻反馈用 **Toast**，必须修复的错误留在原地。
  - **Modal vs. Drawer**：阻断式确认用 Modal（局部不可逆可用 **Popconfirm**），看详情或长表单用侧边 **Drawer**（移动端改自下而上的通栏底部抽屉）。
- **浮层边界与悬停意图**：浮层经 Portal 渲染并保留视窗边距，**避开吸顶/吸底固定栏**，超长时翻转+限高内滚、外部滚动即关；弹窗锁死头尾只滚正文。悬停浮层按遮挡体量定延时，工具栏做组内 0ms 热启动，触发器与浮层间留桥接区，级联菜单配安全三角区。
- **导航、输入与工作区控件**：深层页面用 **面包屑（Breadcrumb）**；多步流程用三态 **步骤条（Step Indicator）**；带价格/说明的单选项用 **选项卡片（Selection Card）**；6 位验证码用 `3+3` **分格验证码（OTP Input）**；可改名标题平时纯文字、点击再 **就地编辑（Inline Edit）**；API 密钥用内置查看/复制微图标的 **密钥脱敏框（Secret Field）**；连续区间用带实时读数和边界刻度的 **区间滑块（Range Slider）**；文件上传用标清格式/上限的虚线 **文件投放区（Dropzone）**；可调分栏用 `1px` 细线配宽隐形热区的 **分栏拖拽条（Split Pane）**。
- **控制视觉噪音与表单闭环**：图标 **点击热区（Touch Target）** ≥ `40×40px`；行级操作做 **悬停显现（Hover Reveal）**；多选批处理用底部 **悬浮操作栏（Floating Bar）**；同组变体收进 **组合按钮（Split Button）**；低频设置用 **渐进式披露（Progressive Disclosure）**；多人头像用 **叠加头像组（Avatar Stack）**；固定单位做 **输入框前后缀（Input Affix）**；长列表下拉用 **可搜下拉框（Combobox）**；错误紧贴字段 **即时校验（Inline Validation）**；加载用 **骨架屏（Skeleton）**、零数据用 **空状态（Empty State）**。

### 5. 微动效：快起步慢收尾、零布局跳动、响应手感即时
- **曲线、手感与防误触**：进场用 `ease-out`（如 `cubic-bezier(0.32, 0.72, 0, 1)`）取代 `linear`；滑块落位用克制 **Spring**；按下即时给 `scale(0.97)`（**Press State**）；异步提交用锁宽 **加载态按钮（Loading Button）** 防顶歪邻键；高危按钮可用 ~1s **长按确认（Hold to Confirm）** 替代多弹一次确认框。
- **空间连贯性与数值过渡**：浮层从触发角展开（**Origin-Aware Motion**）；进退页用左右 **方向过渡（Directional Motion）** 或 **共享元素过渡（Shared Element）**；移除条目先轻滑淡出再平滑补位（**Exit Motion**）；横向轮播加 **滚动吸附（Scroll Snap）**；实时指标变化只滚动变化数位（**Number Ticker**）；首屏列表适度 **错峰（Stagger）**。
- **必守偏好**：所有非必要位移动效遵循 `prefers-reduced-motion: reduce`。

### 6. AI 产品界面：把过程结构化，按风险分级确认
- **输入体验**：用多行 **Prompt Composer** 收纳附件/模型/发送键，引用文件收成上方可删 **Context Chips**，光标处提供 **Slash Command**，行内预测续写用浅灰 **幽灵补全（Ghost Text）** 配 `Tab` 提示（不弹框遮挡下文），空对话给 2–3 个 **Suggested Prompts**。
- **输出、版本与透明度**：首字快速 **Streaming Text**；推理折成一行 **Thinking Disclosure**；Agent 动作展示为带状态的 **Tool Call Steps**；来源用编号 **Citation Pill** + 卡片；提取出的实体直接渲染为带动作的 **结构化输出（Structured Output）** 卡片；重新生成用单卡内 `‹ 2/3 ›` **生成版本切换（Response Versions）** 不刷屏；改写用单行 **Diff View**。
- **执行风险分级与人机协作**：遵循**混合主动性**（允许直接改 AI 输出局部）、**可调节自主性**与**信任校准**；可逆动作直接执行 + 5 秒 **Undo Toast**；外发、删改等不可逆或外部生效动作必须停在结构化 **Approval Gate** 卡片等待人工确认。

## Gotchas

1. **把示意数值当成硬规则覆盖项目系统** — 参考表里的 `20px`、`12px`、`240ms`、`#171717` 是解释原理的示意值；项目已有 spacing/radius/color tokens 时，必须先对齐项目系统再微调。
2. **用 `opacity: 0.5` 糊弄禁用态，或提交加载时撑宽按钮** — 半透明黑底带投影仍像可点，禁用态应压平为哑光浅灰零投影；异步提交切 `"Saving..."` 会把旁边取消按钮顶歪，**Loading Button** 必须锁宽并原地切换加载环。
3. **并排卡片文案长度不一却让 CTA 随内容上下参差** — 网格卡片容器必须等高纵向 flex，在底部动作区加 `margin-top: auto` 锁齐底边（**Bottom-Aligned CTA**）。
4. **Hover Reveal / Split Pane 导致键盘与触屏不可达** — 隐藏行操作或拖拽微柄时，必须兼顾 `:focus-within` 与宽热区（如 Split Pane 用 14px 隐形热区），并在触屏保留可达入口。
5. **Weakened ≠ 看不清** — 做 Muted Text 时一味调浅颜色或叠 `opacity`，容易跌破 4.5:1 可读对比度；用明确的中性灰阶并核对背景对比度。
6. **给数字忘开 `tabular-nums`，或把 0/大数字硬塞进圆角标** — 数值与 **Number Ticker** 默认开 `tabular-nums`；角标数量为 `0` 直接隐藏，超 `99` 封顶 `99+` 并随宽度撑成胶囊。
7. **给高频列表加过长 Stagger，或 0ms 硬删条目** — 错峰只用于首屏少量条目且总延迟封顶（≤ 250–300ms）；移除卡片时用简短 **Exit Motion** 避免下方条目瞬间硬跳。
8. **在可逆操作上滥用 Modal，却把高危动作藏在普通列表或纯文本里** — 归档/删除草稿优先用 **Undo Toast**；高危按钮可用 **Hold to Confirm** 或常规菜单底部的 **Destructive Action**；不可逆 Agent 外发必须用 **Approval Gate**。
9. **无脑末尾截断（甚至截断金额/日期），或明文裸露 API 密钥** — 空间不够先按优先级退让（Container Queries 缩次要信息/按钮改图标/胶囊转圆点），最后才截断；**精确数值与日期永不 `...` 截断**（同列联动缩放/紧凑格式化）；同类项隐藏重复部分并按字素簇截断，Flex/Grid 子项截断必加 `min-width: 0` 且仅溢出时出 Tooltip；密钥用 **Secret Field** 脱敏；禁止用 `line-break: anywhere` 破坏中文避头尾。
10. **浮层写死方向、撞上吸顶栏，或把整个弹窗一起滚飞** — 浮层统一 Portal + 翻转平移 + 避开固定顶/底栏 + 菜单外部滚动即关；弹窗锁死标题与底栏只滚中间正文。
11. **悬停无缓冲 / iOS 触屏粘住 `:hover` / 拖拽丢追踪** — 工具栏 Tooltip 缺首次延时与组内热启动、浮层缺桥接缓冲极易闪烁断触；移动端关掉 WebKit 点击灰块并将 `:hover` 隔离在 `@media (hover: hover)`；拖拽控件加触摸容差、`setPointerCapture` 与 `pointercancel` 清理，嵌套滚动加 `overscroll-behavior: contain`。
12. **漏做焦点回焦、滚动锚定与乐观更新** — Modal/Drawer 关闭必须把焦点还给触发按钮；向上加载历史或插入顶部消息必须锁住滚动锚点不跳屏；点赞/切换开关等轻操作优先乐观更新（失败回滚），异步搜索/切 Tab 必须防过期响应覆盖新结果。
13. **动一个参数顺手改坏别的参数** — 用户说“卡片太挤”往往缺的是 `padding` 或 `proximity` 分组差，不要顺手把圆角、阴影、配色全重写一遍。

## 参考资料索引

按当前任务涉及的问题按需读取，无需全量加载：

| 文件 | 覆盖范围 | 何时读 |
|---|---|---|
| `references/visual-craft.md` | 间距(8)、排版(11)、颜色(8)、形状(10)、层次(7) — 共 44 项视觉与几何工艺词条 | 解决看着挤、没重点、发飘发脏、圆角/阴影/排版/色彩/禁用态/景深精度问题时 |
| `references/interaction-and-patterns.md` | 动效(13)、布局与通用组件(24) — 共 37 项动效与控件语义词条 | 调整动效曲线/加载防跳动/退场/数字滚动/长按确认，或选型控件模式时 |
| `references/ai-ui-patterns.md` | AI 交互三原则 + 14 项 AI 界面模式（输入、幽灵补全、流式、思考折叠、工具步骤、引用、结构化卡片、版本切换、Diff、撤销与审批门禁） | 设计或优化 Chat、Copilot、Agent、AI 编辑器界面时 |
| `references/interaction-boundaries.md` | 9 块通用交互工程边界 — 浮层避让、悬停意图与安全三角区、反馈/空态决策树、角色动效曲线、UI 连续性、中英文排版与动态字号、移动端 WebKit 避坑、功能图标状态、指针手势/焦点/滚动锚定/乐观更新与认知防错 | 处理浮层极限位置、级联菜单/悬停延时、复杂控件选型、手势/焦点/状态连续性、CJK 排版或移动端 Safari 适配时 |
