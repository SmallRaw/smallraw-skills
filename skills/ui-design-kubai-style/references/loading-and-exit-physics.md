# 生成等待与物理离场特效配方

提炼自 `@Kubai087`《999 Design Tips》（EP 014 / 024）的高级动效架构，覆盖 AI 生图等待揭示与列表卡片物理删除反馈。

---

## 一、程序化点阵加载与图片光学揭示（Procedural Dot Matrix & Reveal）

专为 AI 图像/媒体生成场景设计，替代呆板转圈或生硬闪现。

### 1. 时序与状态机（防闪烁是关键）
- 点阵 `500ms` 淡入；上方状态行带柔和扫光窗（用双层反向 `transform` 移动光窗与文案副本，避免每帧重绘文字），按阶段切换文案（如“构思初稿…” → 1.3s 后“细化细节…” → 就绪“完成”）。
- **必须等图片真正解码后再触发揭示**：`await image.decode()`，不要仅凭网络响应就开动画；揭示时长约 `1400ms`，曲线 `cubic-bezier(0.16, 1, 0.3, 1)`（快入长收）。
- **极速就绪直接跳过**：若请求 `<300ms` 完成，直接淡入图片不播点阵，防止加载态一闪而过；失败时定格点阵、说明原因并给重试。
- 多图网格并发完成时用不均匀延迟（如 `0 / 560 / 220 / 820 / 380ms`）错开揭示，避免死板齐刷刷扫过。

### 2. 两趟 GPU 架构（绝不每像素算噪声）
- **Pass 1（低成本点阵纹理）**：按方格点距（默认 `20px`）分配 **1 texel / 点** 的极小离屏纹理，只对每个点计算一次亮度 `v ∈ [0, 1]`。
- **Pass 2（主画布合成）**：读 Pass 1 纹理画圆点（半径 `0.55px → 15% pitch`，边缘加渐隐暗角；深色模式可选点微光与双层异周期呼吸边光，浅色模式去掉发光保持清爽）。
- **9 种数学等待模式**：`fBm breath`（4 阶呼吸，最百搭）、`Ripple`（同心涟漪）、`Double helix`（双螺旋）、`Static grain`（平滑随机噪点，须用 `smoothstep` 防频闪）、`Spiral arms`（三旋臂）、`Domain warp`（烟雾域扭曲）、`Sine plasma`（四正弦叠加）、`Light band`（斜向光带）、`Snowflakes`（六角雪花，将角度折进 1/12 圈复用单臂绘制）。

### 3. 9 种光学揭示 + 冲击波
所有揭示共享四项微光学处理：
1. **轻微缩放落定**：从 `1.10x` 缓落回 `1.0x`（图片框本身不缩放）。
2. **Mipmap 由糊变清**：起始读低 3 级 mipmap 随进度变锐利（Halftone/Denoise 自带清晰化则跳过）。
3. **边缘与前沿玻璃弯折**：靠近圆角边缘 `26px` 与揭示前沿 `20px` 内轻微折射弯折，进度过 `0.85` 淡出平整。
4. **随弯折触发的色散**：仅在像素发生位移的地方让红通道多移 30%、蓝通道少移 30%，静止区不出现脏彩边。

- **9 种揭示与推荐配对**：`fBm breath → Halftone grow`（最通用，圆点吸取格内均色胀满相连再变锐）、`Ripple → Fisheye lens`、`Double helix → Unzip`、`Static grain → Denoise`（模拟扩散模型去噪）、`Spiral arms → Spiral wipe`、`Domain warp → Noise dissolve`、`Sine plasma → Interference wipe`、`Light band → Top-down stream`（顶部行块逐行细化）、`Snowflakes → Cell bloom`（Voronoi 细胞绽放）。
- **冲击波（可选，配 Halftone / Denoise / Cell bloom）**：中心扩散的高斯波环推挤画面并带极淡四色光晕，只作用于已揭示图像，绝不照亮未揭示点阵。
- **零空闲成本与降级**：揭示完成后画终帧即停 GPU；`reduced-motion` 定格静止点阵 + `200ms` 纯淡入；无 WebGL2 时退回 Canvas 2D 点阵 + CSS `mask-image / scale / blur`。

---

## 二、物理离场删除特效与邻项联动（Signature Delete Effects）

适合强情绪或强仪式感的单条删除/归档；**每款产品只选一种风格**，批量删除或超过 3 个并发动画时自动退回轻淡出。

### 1. 所有离场效果共享的工程底盘
1. **同步快照先于状态变更**：在删除回调修改 state **之前**，立刻读取目标项 `getBoundingClientRect()` 并同步绘制高分快照（2x，预乘 alpha），再立即执行真实数据删除（绝不阻塞输入或延后提交）。
2. **外挂覆盖层（防虚拟列表卸载）**：将 `pointer-events: none` 特效画布挂载在滚动容器外层（层级位于列表之上、顶栏/导航之下），滚动时同步位移；这样即使虚拟列表瞬间销毁原节点，特效依然完整播完。
3. **首帧严丝无缝**：快照必须精确匹配原卡片圆角曲线（含超椭圆）与深浅模式底色；毛玻璃卡片先拍平到真实背景再截图。
4. **纯 Transform 弹簧补位**：下方卡片的空缺收拢只能用 `transform`（如阻尼弹簧 `1 - exp(-7t) * cos(6t)`，约 `520ms`），**绝不动画 `height` 或 `margin`**；在特效进行到中段就提前开始补位（Burn 900ms / Plume 720ms / Blocks 240ms / Peel 640ms）。
5. **撤销与无障碍**：点击 Undo 立刻终止对应特效并按产品常规方式恢复条目；焦点自动移到下一项并向读屏器播报；`reduced-motion` 或 WebGL 不可用时统一退回 `220ms` 淡出 + `4%` 微缩。

### 2. 四种离场物理模型
| 效果 | 气质定位 | 核心物理与渲染机制 | 邻项联动 |
|---|---|---|---|
| **Burn（燃烧，2.0s）** | 彻底、不可逆的戏剧删除 | 从删除按钮出发的 5 阶 fBm 燃烧前沿；纸面依次焦黄→深褐→窄黑炭边→细灰线后干净消失（无脏烟边）；前沿升起动态火舌与 64 颗火星/灰屑；6px 网格纸面受热微卷 | 邻卡面向火源侧映出跳动暖光、微退 3px，热浪轻扭曲邻项（SVG `feTurbulence` 或 WebGL） |
| **Plume（柔焰，1.4s）** | 柔和/正向离场（完成、归档） | 从底边中点自下而上窄根宽冠升起单股 Voronoi 柔焰，卡片被吸入火焰根部，末尾从底部瓦解而非整块飞走 | 邻卡映出柔粉橙火光并轻退 7px |
| **Blocks（碎块，1.5s）** | 轻快、游戏化删除（兼容小行项） | 先 `70ms` 膨胀 4% 闪白击打感，再按 36/18/9px 网格切分原图切片四散爆开（重力 `2300 px/s²`），落到列表底沿弹跳一次后缩小淡出 | 邻卡受冲击波外推并阻尼震荡回位（`exp(-6.5t) * sin(24t)`） |
| **Peel（撕贴纸，1.2s）** | 便签、贴纸、卡片感 | 5px 真实网格沿半径 20px 圆柱卷起（严格保弧长不拉伸），背面亮化显色配 `6px` 白色模切边，原位留短暂胶痕；撕脱后沿末速度加空气阻力抛飞旋转 | 撕拉时邻卡被轻拉 6px，松脱瞬间弹性回震 |

### 3. 平台落地路径速查
- **Web**：单层 WebGL2 画布（Instanced Quads 画碎块/粒子，Shader 画 Burn/Plume，真实 Mesh 画 Peel）；无 WebGL2 时仅 Blocks 可走 Canvas 2D 切片，其余退回淡出。
- **iOS**：`ImageRenderer` 截图 + SwiftUI `.layerEffect`（iOS 17+）/ Metal Mesh（Peel）。
- **Android**：`GraphicsLayer.toImageBitmap()` + Compose `Modifier.animateItem()` + AGSL `RuntimeShader`（API 33+）/ `drawBitmapMesh`。
- **Flutter**：`RenderRepaintBoundary.toImage` + `Overlay` + Impeller `FragmentProgram` / `Canvas.drawAtlas` / `drawVertices`。
