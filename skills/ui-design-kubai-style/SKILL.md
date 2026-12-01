---
name: ui-design-kubai-style
description: 仅在用户明确要求采用枯白（Kubai087）风格的精密材质、创意卡片、官网滚动编排或物理微特效时触发——如拟物手感按钮、液态玻璃折射、Dither/ASCII 滤镜、翻书卡片、动态特性 Bento、滚动驱动卡片交互、景深环形轮播、程序化点阵揭示或物理离场删除动效。这是特定设计师的个人质感与特效配方，不是通用 UI 规范；严禁在普通后台、CRUD 表单或日常 UI 抛光中自动启用（日常通用工艺用 ui-design-craft，整体产品品味与取舍可用 ui-design-filipiuk-style）。
---

# 枯白 Kubai Style：精密材质与物理动效配方

提炼自枯白（`@Kubai087`）《999 Design Tips》中偏 Apple / iOS / Lumno 精密设计工程取向的个人质感与特效配方，把炫酷材质和物理动效做成**可落到真实产品代码、60fps、可降级、不抢主流程**的工程实现。

> **定位与分工**：本 skill 属于**个人风格与特效配方**（并非行业通用规范），与 [ui-design-filipiuk-style](../ui-design-filipiuk-style/SKILL.md)（Michael Filipiuk 的整体品味与取舍）及 [ui-design-craft](../ui-design-craft/SKILL.md)（通用 UI 工艺与交互工程底线）分工明确——**本 skill 仅按需显式启用**，绝不给普通工具页面强加炫技特效。

## 效果选型矩阵

先按页面场景与产品气质选对效果，**同一页面只保留 1–2 个视觉主角**，不要堆砌：

| 效果配方 | 核心视觉特征 | 适合场景 | 不适合场景 | 查阅配方 |
|---|---|---|---|---|
| **拟物手感按钮** | 5 层顶光物理材质 + 按压翻转内影 + 随字号等比缩放 | 工具型产品核心按钮、克制精密风组件库 | 纯扁平/线框极简系统 | `references/materials-and-shaders.md` |
| **液态玻璃** | 低模糊高饱和透底 + SVG 边缘折射/色散 + 背景亮度自适应 | 盖在图片、壁纸、视频或复杂画布上的浮层/播放器/顶栏 | 纯白/纯灰单色背景（只会显脏灰） | `references/materials-and-shaders.md` |
| **Dither / ASCII 滤镜** | 4×4 Bayer 有序抖动 / 17 阶字符网格 + 竖向降噪遮罩 | 登录页背景、实验感/复古科技风主视觉媒体 | 需要看清细节的产品截图 | `references/materials-and-shaders.md` |
| **翻书卡片** | 静止即普通卡片，悬停时封面与内页按 `0.7ⁿ` 衰减角逐层翻开 | 文档集、作品集、功能导航卡 | 高密数据列表 | `references/cards-bento-and-scroll.md` |
| **动态特性 Bento** | 抽象线框微场景（2–4 步展示“操作→结果”），入视播放、悬停重播 | 产品官网功能矩阵（替代冗长图文介绍） | 真实数据仪表盘 | `references/cards-bento-and-scroll.md` |
| **滚动驱动卡片（5 种）** | 纯 `scrollY` 映射的层叠、飞卡、横向展廊、Cover Flow、图片展开 | 长篇产品官网、品牌叙事、作品集 | 用户需要快速扫读/对比/搜索的区域 | `references/cards-bento-and-scroll.md` |
| **景深环形卡片** | 22 卡闭合圆环，内视角玻璃边折射 ↔ 外视角逐像素景深模糊 | 沉浸式画廊、品牌展厅、媒体挑选 | 移动端主业务列表 | `references/cards-bento-and-scroll.md` |
| **程序化点阵与揭示** | 9 种数学点阵呼吸等待 × 9 种光学揭示 + 冲击波，解码后才入场 | AI 生图、高耗时媒体生成占位 | 常规 <300ms 瞬时加载图片 | `references/loading-and-exit-physics.md` |
| **物理离场删除（4 种）** | 燃烧 / 柔和火焰 / 像素碎块 / 撕贴纸 + 邻项联动 + 弹簧补位 | 强情绪/强仪式感删除、归档、任务完成反馈 | 批量高频删除、超小行项（<200×60px） | `references/loading-and-exit-physics.md` |

## 实施前的 6 条工程铁律

1. **就地改造，拒绝 Demo 壳**：先读现有技术栈、设计 tokens、组件与主题切换方式，在真实组件上叠加效果；不抄样板页壳子，不未经同意新增重型图形库。
2. **只动合成层，不每帧算模糊**：动画只操作 `transform / opacity / clip-path / filter`；**绝不每帧动画 `blur()`、`box-shadow`、`width / height`**。阴影软化用“两层预模糊实体形状交叉淡入淡出”，列表补位用 FLIP/transform 弹簧。
3. **单循环与零空闲消耗**：多个卡片或画布共用一个 `requestAnimationFrame` 循环；弹簧归位、图片揭示完成、元素离屏（`IntersectionObserver`）或标签页隐藏时**立刻停跑**并释放缓冲；DPR 上限控制在 `1.6x–2x`。
4. **滚动绝不劫持，移动用 `svh`**：滚动驱动效果必须严格由滚动位置 `p ∈ [0, 1]` 决定（停半路即停半路、回滚即倒放），禁止平滑滚动劫持；吸顶锁屏高度用 `100svh`（不用 `vh`/`dvh`），忽略 `<120px` 地址栏显隐 resize，视窗高度 `<560px` 取消锁定。
5. **不阻塞主流程与完整无障碍**：删除/提交数据在点击瞬间立即生效，视觉特效只挂载在 `pointer-events: none` 覆盖层上；装饰图层标 `aria-hidden="true"`；`prefers-reduced-motion: reduce` 退化为简洁淡入淡出或直接展示终态；`prefers-reduced-transparency` 玻璃退回实色。
6. **跨浏览器诚实降级**：先做特性检测（如 `backdrop-filter: url(#id)` 仅 Chromium 生效，需排除解析却画空的 Firefox；WebGL2 不可用时退回 CSS/2D Canvas 简化版），不要让降级环境白屏或错位。

## Gotchas

1. **在纯白/纯灰背景上硬套液态玻璃** — 背后没有色彩与纹理变化时，玻璃只会显得发灰发脏；只用于图片、视频或彩色背景之上。
2. **悬停翻开/倾斜卡片直接在变形层监听 hover** — 封面旋转后边缘移出光标会导致反复开关闪烁；必须把 hover 监听挂在静止外框上，所有运动子层设 `pointer-events: none`。
3. **拟物按钮按压态阴影层数与静止态不一致** — 层数不同会让 CSS `box-shadow` 过渡直接硬跳；用 `inset 0 0 0 transparent` 补齐相同层数，且所有内阴影写在元素自身 `box-shadow`（外阴影之前）才能严丝贴合内圆角。
4. **滚动锁屏用 `100vh` 或 `100dvh`** — 移动端 `vh` 会钻到地址栏下面，`dvh` 在工具栏收起时会让卡片中途猛跳；统一用 `100svh` 并忽略小幅高度抖动。
5. **点阵加载每像素算噪声，或不等图片解码就开始揭示** — 必须在 Pass 1 按“每点 1 texel”算好点阵纹理再采样；揭示动画必须等 `await image.decode()` 完成后启动，且 `<300ms` 就绪时直接跳过等待防闪烁。
6. **在虚拟列表里把删除特效挂在被删 Item 内部** — 状态一更新 DOM 就被卸载，特效直接截断；必须在 state 变更前同步读取 rect 并截图，将特效画布挂载在滚动容器外的独立覆层。
7. **把动画初始帧写成静止 CSS** — 一旦触发 `reduced-motion` 或动画被打断就会卡在半隐形丑态；像动态 Bento 这类展示动画应**以最终完成态作为静止 CSS**，动画只描述从哪来。

## 参考资料索引

只读取当前要实现的效果对应的配方文件：

| 文件 | 包含配方 | 何时读 |
|---|---|---|
| `references/materials-and-shaders.md` | 拟物手感按钮、液态玻璃（含边缘折射与亮度自适应）、Dither/ASCII 参数化滤镜、3D 镭射卡预设说明 | 做材质质感、光学玻璃、复古像素/字符滤镜或卡片表面材质时 |
| `references/cards-bento-and-scroll.md` | 翻书卡片、官网动态特性 Bento、5 种滚动驱动卡片交互、景深环形卡片与流体渐变 | 做产品官网 Hero/功能矩阵、作品集长页滚动编排或 3D 卡片展示时 |
| `references/loading-and-exit-physics.md` | 程序化点阵生图加载与 9 种揭示（含冲击波）、4 种物理离场删除特效与邻项联动 | 做 AI 生成等待体验或强仪式感删除/归档物理反馈时 |
