# Locue 设计规范

Locue 的主要阅读对象是文章。界面应让读者一眼找到当前位置与下一步，又能把注意力留在英文上。保留瓷白底、湖蓝引号和 Locue 字标；阅读界面不再重复展示品牌。

## 先选页面，再选组件

| 场景 | 模板与层级 | 现有范例 |
|---|---|---|
| 一级入口 | 品牌栏 → 一个左对齐 H1 → 内容；底部「精读／我的」 | 书架、我的 |
| 二级页面 | 同一个返回栏：左侧父级名称、中间 H1；正文不重复页名 | 导入、归档、资料、用量、存储 |
| 临时子页 | 复用二级栏，返回回调恢复父视图及栏位；不创建第二个返回按钮 | 选择文章、准备文章 |
| 阅读 | 返回书架／阅读模式／更多 → 文章 H1 → 段落位置与目录 → 正文；分段和精听使用底部操作区，全文使用独立滚动区 | `weekly-reading.js` |
| 单篇文章操作 | 文章右上角或列表行末的竖三点打开贴近按钮的菜单；菜单项直接写动作，删除放末项，进入独立确认 | 最近阅读、书架、归档 |
| 局部任务 | 短任务打开底部弹层。标题及关闭留在顶部，内容滚动；重大删除保留独立确认 | 修改标题、阅读偏好、服务配置 |
| 原生系统界面 | 使用系统文件选择器、键盘、权限提示。原站手动导入使用独立原生 WebView，保留来源域名及显式导入按钮 | `ArticleWebPage.java` |

首页只有当前文章使用浅湖蓝底。普通列表用分隔线分组；连续阅读、长表单不用逐项加卡。内容少时允许留白，不将确认按钮固定到远离输入内容的屏底。

## Tokens：修改一个角色，而非一处像素

`css/tokens.css` 是 WebView 视觉取值的入口。Android 系统栏与启动背景在 `android/app/src/main/res/values/styles.xml`，网页主题色在 `index.html`；更改品牌底色时一起核对。

| 角色 | Token / 约定 |
|---|---|
| 背景／输入与弹层／轻填充 | `--bg`、`--surface`、`--surface-2` |
| 正文／次要信息／占位符 | `--fg`、`--fg-2`、`--fg-3`。说明不使用低透明度的正文色 |
| 主动作／文字动作／选中底 | `--acc`、`--acc-d`、`--acc-bg`。危险操作使用 `--rose` 和明确动词 |
| 页标题／节标题／正文 | `--page-type`（26–32px）、`--section-type`（18px）、`--body-type`（16px） |
| 按钮／说明／元数据 | `--control-type`（15px）、`--note-type`（14px）、`--meta-type`（13px）。计数等变化数字使用等宽数字 |
| 英文原文 | 本地 Inter（拉丁字符），其余字符回退系统字体。分段、精听揭晓后为 20px / 1.55，全文为 19px / 1.65（默认字号）；原文不加粗，文章标题使用 600。代码保持等宽 |
| 中文译文 | 分段、全文与精听共用系统黑体，17px / 1.75，左侧细线区分译文。正文的字号随根字号缩放。中文控件仍用系统字，阅读区次操作字重 500，主操作 600 |
| 留白 | `--s1/2/3/4/5/6/8` 对应 4/8/12/16/20/24/32px。标签和控件间通常 8px，不同字段 24px |
| 栏与边缘 | 内容最大宽度 620px；`--gutter` 随宽度从 16 到 28px。顶栏、正文、阅读底栏、弹层正文共用这一条边线 |
| 交互与形状 | 常规目标至少 `--touch`（48px），控件圆角 12px，大片填充及弹层 16px；内嵌控件 8px。内文标记例外，不扩撑文本行高 |

## 组件调用

`js/design-system.js` 负责页面、标题、动作、表单、列表和导航。`js/ui.js` 提供 `openSheet`、`closeSheet`、`toast`。`css/app.css` 固定加载顺序：Tokens → 组件 → 阅读及服务专用规则。不要在业务 JS 中异步导入全局皮肤。

```js
const id = 'article-title';
app.innerHTML = page(`<form class="ds-form">
  ${field('文章标题', `<input id="${id}" aria-describedby="${id}-hint" required>`,
    { forId: id, hint: '可稍后在书架修改。' })}
  ${actionRow(action('保存标题', { variant: 'primary', submit: true }) +
              action('取消', { id: 'cancel' }))}
</form>`);
```

- `page()` / `heading()`：根页面渲染一级标题；二级页的标题由 `routeNavigation()` 渲染。阅读器中的文章名是正文标题。
- `action()`：`primary`、`secondary`、`quiet`、`danger`。只有显式 `submit:true` 才提交表单。导航用 `href`，命令用按钮。并列提交动作用 `actionRow()` 等高铺排，小空间允许堆叠；不要让主色改变按钮高度。
- `field()` / `choiceRow()`：长字段名独占一行，帮助直接跟在输入框或选择项下面。不要只用 placeholder 充当标签。动态反馈使用 `role="status"`、`.ds-feedback`；错误用文字说明怎么恢复，并保留输入。
- `group()` / `navRow()`：一整行可点，副标题紧贴主标签，箭头不参加无障碍名称计算。`content`、`control`、`data` 等 HTML 插槽只能使用受信模板；用户输入使用 `esc()` 或纯文本参数。
- `overflowMenu()` / `bindOverflow()`：收纳同一对象的次要操作，触发器的无障碍名称包含对象名称。菜单不触发键盘；可点外部、按 Esc 或 Android 返回关闭。只有选择编辑命令后才显示输入框。
- `openSheet()`：提供可读标题，背景不可交互，打开时焦点进入弹层，关闭归还触发点。长表单可在弹层内滚动，保存区不盖住末项。保留词组学习抽屉独有的拖动、半屏和全屏状态。
- `bindSelection()` / `selectionTools`：英文标题与正文保留系统选区。选中同一段原文后，在可见选区行旁显示「讲解与追问」；正文可标重点，短词组可查词。操作条随滚动移动，越出可见区域或取消选择即收起，留出触屏手柄空间。标题讲解使用标题本身作为上下文。
- 全文正文保留原生惯性滚动和双指缩放；纵向滚到边界就停住，避免 Android 的回弹效果拉伸字形。验收时要快速甩到开头、末尾并继续拖动，停稳后的截图看不出这个问题。
- Android 系统返回按键盘、选区／抽屉／菜单、普通弹层、当前导航层级的次序处理。软键盘弹出时收起底部导航和阅读操作区；原文、草稿始终可选可编辑。

## 本轮走查与迁移

走查以当前 `main.js` 可达路由及其子状态为准。此前 `.btn-pri` 的 52px 覆盖与 `.btn` 的 48px 冲突；读者页和账户页各有一套顶栏，导入页又在正文中手写返回；资料字段被限制在五个汉字宽的一列；旧三栏底部导航与新两栏导航、键盘规则同时加载。上述职责现已归到公共组件或壳层。

阅读、精听、全文、目录、复述、词组抽屉、选段准备、书架与归档、导入及预览、账户设置、资料、用量、存储、多选和删除确认均使用当前壳层或组件。旧版表达训练模块不在本版路由里；保留业务代码和测试，移除其不再使用的全局 CSS。若恢复这些入口，须按当前模板重新接入。

## 开发预览与回归

| 命令 | 实际检查 |
|---|---|
| `npm run dev` → `/#design` | 使用生产组件展示按钮、表单、说明、错误、禁用、列表、弹层；路由仅开发环境可达 |
| `npx playwright install chromium --only-shell` | 安装与 lockfile 匹配的测试浏览器。Linux CI 同时安装系统依赖 |
| `npm run design:check` | 320×640、360×740、390×844、430×932、768×1024；真实导入到学习、管理直至归档，检查横向溢出、点击高度、同行等高、标题、弹层焦点、失败恢复及草稿 |
| `npm run design:visual` | 在 macOS、固定 Chromium、390×844、DPR 1 下逐像素比对七个合成场景。失败时查看 `test-results/design/` 下的实际、期望、差异图；其他系统仍运行布局门禁 |
| `npm run design:visual -- --update-snapshots` | 仅在设计变化已人工审阅后更新 `tests/design-goldens/darwin/`。不要通过放宽容差来修布局 |
| `npm run design:android` | 使用 JDK 21、Android SDK 和一台已启动的模拟器，构建并安装 `.designqa` 独立包，检查设备截图、系统返回与键盘 |
| `npm run design:android -- --compact` | 临时调整模拟器到 360dp 宽；结束时恢复原尺寸和硬键盘设置。两个命令仅清空测试包数据 |

测试只用固定样文和空凭据；Web 测试拦截学习服务，不验证真实模型。截图证据在忽略的 `artifacts/design/`；历史设备截图、外部文章和真实凭据不作基准。生产 APK 不包含组件展示、测试脚本或基准图。新页面须将实际入口和关键状态加入 `scripts/design-walkthrough.mjs`。

制作前后对比时，在改动前后的相同浏览器运行 `node scripts/design-capture.mjs --before` 和 `node scripts/design-capture.mjs`；Android 加 `--android`，并确保已经安装对应阶段的 `.designqa` APK。`DESIGN_EVIDENCE=1 npm run design:check` 可保留所有尺寸的实图。采集完两个 Android 尺寸后，`python3 scripts/design-report.py`（需 Pillow）会生成可离线打开的 `artifacts/design/comparison.html`。
