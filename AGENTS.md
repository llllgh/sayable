# Locue · Coding Agent 约定

当前 App 是 Capacitor + Vite 的本地优先精读工具。先从 `js/main.js` 确认可达入口；旧的 `views.js`、`views2.js` 属于历史训练界面，不是新功能的视觉范本。需求见 `docs/PRD.md`，运行与存储见 `docs/ENGINEERING.md`。

1. **改 UI 前**读 [设计规范](docs/DESIGN.md)，在 `npm run dev` 的 `/#design` 查看组件。复用 `js/design-system.js`、`js/ui.js` 和 `css/components.css`。页面只负责内容、状态和事件。
2. 新二级页先登记 `detailRoutes`，共用返回栏。多选等临时子页面用 `navigation({onBack})`，退出时恢复父栏。系统返回与页面返回必须回到同一层。不要在正文拼 `← 返回` 或重复标题。
3. 新颜色、字级、控件尺寸和间距先查 `css/tokens.css`；新增一种视觉角色必须解释适用场景，并同时更新组件展示和规范。禁止用内联视觉样式、路由专属按钮高度或全局 `!important` 修局部排版。运行时测量得到的位置或高度是例外。
4. 英文原文能长按选择；按钮不能选中文字。保留中英文原文、学习进度、音频准备和凭据流程。UI 重构不要顺带改变教学逻辑、服务配置、计费选择或持久数据。
5. 动态文本要转义，HTML 插槽只接受本地可信模板。不要把学习原文、真实账号、Key、`.env`、设备截图或 APK 加进版本库。视觉基准只允许固定合成样文和空配置。
6. **验收**：`npm run check`、`npm test`、`npm run design:check`；涉及外观时在 macOS 运行 `npm run design:visual`。有意修改视觉基准须先查看差异，再显式更新。动到底栏、键盘、返回、弹层或阅读器，再运行 `npm run design:android`。不要用一次构建成功替代设备验收。
7. 保留工作区已有改动；未经要求不提交、推送或发布。汇报中区分 Web 验证、模拟器验证和已发布版本。
