# Locue

Locue 是个人英语学习应用。Android 书架围绕一篇文章练听、说、读、写，原文、笔记和已准备的音频保存在本机。

品牌采用湖蓝浅色界面与墨青薄荷双引号图标。为保证已安装版本可以覆盖升级，
Android 包名、数据库名和安全存储前缀保持原值；显示名称统一为 Locue。
图标源文件为 `public/icon.svg`，在 macOS 上运行 `swift scripts/brand-assets.swift`
可重新生成 Web、Android 自适应图标和启动图资源。

## 安装 Android 版

当前公开版本：[Locue Android v0.4.18](https://github.com/llllgh/sayable/releases/tag/v0.4.18)，versionCode 31。

可直接[下载已签名 APK](https://github.com/llllgh/sayable/releases/download/v0.4.18/app-release.apk)覆盖升级。请保留正式版应用数据；独立预览包的配置与正式版不互通。

## 精读书架与工作英语

- 从手机浏览器分享 OpenAI Cookbook 或 Anthropic Research 的文章链接给 Locue，或在「导入文章」粘贴链接，预览后加入书架。已保存的原文媒体可离线查看。也可以粘贴英文或双语正文，或导入 TXT、Markdown。
- 打开文章可选「经典精读」或「直接阅读」。经典精读先盲听，再揭晓原文、学习词句；直接阅读默认打开全文。「打开文章时」可在书架上更改。
- 盲听时可点「准备生词」，按当前段落、个人资料中的英语水平和估计词汇量选词。可听发音、看简短释义；没有合适的词就直接听。同段同配置会复用已保存的词表。
- 分段和全文阅读均可长按原文，选择「查词」「讲解与追问」或「标为重点」。手动重点保存在本机。
- 从「章节」跳到该节首段，或点「选段与生成」按节挑选具体段落。
- 在 Android 上用「选段与生成」准备旁白，切到后台或锁屏也会继续。允许通知后可从通知栏查看进度或暂停，暂停会先处理完当前段。文章解析和本机词句发音需要保持应用打开。
- 精听默认播放一次；可切换为循环本句或本段，或点「重听」从头听一次。生成旁白前会提示计费，生成后点播放开始听；精读里的「系统朗读」使用设备的英语语音。
- 打开「用自己的话复述」，选同节相邻的 1–3 段，收起原文，用一到三句英语向客户解释。可以打字，也可以「开始说」后校对转写。主动点「检查表达」才会提交文字给导师；看完一条反馈可收起建议重说。词组造句另行保存。
- 值得过几天再用的观点，可加入换场景复习。到期后书架最多显示三条；「本篇学过」保留例句、复述和原段位置。阅读完成、还原原词与独立表达分别记录。
- 在「我的 → 模型与语音配置」可以更换服务。精读导师默认 Gemini（`gemini-4-neon`），也可选方舟。两个地区都可以选 Gemini，设备仍须能访问 Google API。云端语音输入使用所选地区的语音 Key 和麦克风权限；选择系统语音时，识别能力取决于设备。各项可单独测试，测试不会自动保存配置。
- 在「管理内容」里可以只清理生成的朗读并保留笔记。清理教学资源会同时移除朗读和手动重点；清理原文媒体会再移除已下载的原图和原文录音，保留正文。删除整篇前会显示影响范围并要求确认。

Android 精读原文和段落解析保存在应用 WebView 的 IndexedDB；进度、草稿、释义和追问历史保存在本机 WebView 存储。下载的旁白和词句发音在应用私有目录，API Key 通过 Android 安全存储保存。Web 开发版的旁白在本机项目的 `.locue-weekly/`。**当前书架没有学习记录的导出或云备份入口**，卸载或清除应用数据前请留意。独立测试包与正式版分别保存数据。

旧版的「今天」、表达库和召回提醒不在当前书架导航中。正式版原有的说明保存在 Git 标签 `v0.4.14`。

## 本地开发

前置条件：

- Node.js 22.12+
- JDK 21
- Android SDK Platform 36
- Android SDK Build-Tools 35.0.0
- Android Platform Tools
- Python 3 和 Gitleaks 8.30.1（macOS：`brew install gitleaks`），用于本地 Git 检查。

```bash
npm ci
cp -n .env.example .env
npm run dev
npm test
npm run check
```

构建与安装：

```bash
npm run android:debug
npm run android:release
npm run android:install
```

首次生成发布签名：

```bash
bash scripts/create-release-keystore.sh
```

必须安全备份以下两个本地文件，否则以后无法覆盖升级已安装的发布版：

- `android/sayable-release.keystore`
- `.env` 中的 `ANDROID_RELEASE_*` 参数

这两个文件均已加入 `.gitignore`。

`npm ci` 安装提交与推送钩子，保留现有公司钩子。首次开发也可手动运行 `npm run prepare`。`npm run guard` 检查暂存区完整快照；推送前检查拟推送引用的全部祖先，包括后来删除的文件。扫描器缺失或检测失败会阻止操作。密钥只填在本机配置或应用安全存储里，示例文件中的密钥字段必须为空。远端工作流在推送或 PR 后复查；阻止合并还需在 GitHub 分支规则中将 `Repository guard / scan` 设为必需检查。

## 验证

```bash
npm test
npm run check
cd android
JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home \
  ./gradlew lintDebug
```

工程与产品文档：

- [当前产品需求与发布前待修项](docs/PRD.md)
- [数据、模型、平台与本地产物约定](docs/ENGINEERING.md)
- [精读导师对照脚本](eval/weekly-tutor-comparison.mjs)：使用合成文章与真实模型接口，结果不提交到 Git。
- [即兴口语独立实验工具](eval/cold-start-speaking/README.md)：评估 ASR 是否保留原始错误，不修改应用学习记录。
