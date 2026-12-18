# Locue

离线优先的个人英语表达训练器。Android MVP 使用 Capacitor 原生外壳，学习数据写入应用沙箱内的 SQLite，API Key 写入 Android Keystore。

品牌采用湖蓝浅色界面与墨青薄荷双引号图标。为保证已安装版本可以覆盖升级，
Android 包名、数据库名和安全存储前缀保持原值；显示名称统一为 Locue。
图标源文件为 `public/icon.svg`，在 macOS 上运行 `swift scripts/brand-assets.swift`
可重新生成 Web、Android 自适应图标和启动图资源。

## 安装 Android 版

当前公开版本：[Locue Android v0.4.14](https://github.com/llllgh/sayable/releases/tag/v0.4.14)，versionCode 27。所有更早的 APK 已撤回，请覆盖升级。

从「今天 → 继续精读」导入英文或双语文章。可以直接读全文，也可以先看整篇准备的预计总价，再生成旁白并逐句精听。
可直接[下载已签名 APK](https://github.com/llllgh/sayable/releases/download/v0.4.14/app-release.apk)覆盖升级，沿用已保存的凭据和学习记录。

在「设置 → 模型与语音配置 → 每周精读」可分别填写精读辅导和旁白的模型 ID 或接入点 ID。留空会使用输入框显示的模型，账号仍须有调用权限。可以逐项测试；精读辅导会用固定短句试做提取重点，并区分连接失败和返回内容不可用。测试不会保存配置。

本地已签名的 APK：

`android/app/build/outputs/apk/release/app-release.apk`

通过 USB 安装：

```bash
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

也可以把 APK 发送到手机后直接打开。Android 可能要求允许当前文件管理器“安装未知应用”。
如果此前安装过 Debug APK，需要先卸载；Debug 与 Release 的签名不同，不能互相覆盖。

首次打开时选择“中国大陆 / 海外”，并分别填写空白的模型 API Key 和语音 API Key。应用会验证文本模型、ASR 鉴权和 TTS，全部成功后才保存凭证并进入主界面。协议、公共 Base URL 和公共模型名由区域 Profile 管理，不会从本机构建环境读取私人接入参数。高级自定义配置默认折叠，其中的用户输入框在首次启动时为空。

应用支持 Chat Completions、Responses API、Anthropic Messages 和 Google Gemini 原生协议。需要使用自定义服务时，在「模型与语音配置」把文本服务设为「自定义接入点」，再填写接入点详情。

Google 原生协议从 0.4.7 / versionCode 20 开始提供。海外的 Google Gemini 默认配置已切换至原生接口；高级配置中也可选择：

- 协议：`Google Gemini`
- Base URL：`https://generativelanguage.googleapis.com/v1beta`
- 模型名：填写 Google AI Studio 中当前可用的模型标识，无需附加请求路径
- API Key：Google AI Studio 创建的 Gemini API Key

应用自动拼接 `models/{模型名}:generateContent`，通过请求头传递 Key。使用中转服务时，协议、地址、模型名和 Key 必须与该服务匹配；OpenAI 兼容中转继续选择 Chat Completions。

0.4.7 的 221 项自动化测试、配置保存/刷新恢复，以及中转和 Google 原厂直连的 Gemini 原生协议词汇回归已通过。Android 16 模拟器已从 0.4.4 覆盖升级到 0.4.7，验证旧数据保留、原厂自检、导入选词、理解学习闭环和冷启动后的草稿/安全凭据恢复。实体设备及完整主动产出交互仍待验收，具体范围见 `docs/PRD.md` 第 11.6 节。

## 表达问题档案与针对性练习

从“表达库 → 表达问题档案”进入。模型首答中有证据的反馈按“语法与句式、用词准确、固定搭配、表达精简、目标表达调用”归类；同类至少出现在两次不同练习中才列为重复反馈。可以展开原题和答案，确认、修改归类或忽略。旧反馈没有可靠分类时不会猜测语言错误。

确认至少两次不同练习的证据后，点击“开始针对性练习”，使用相关表达或词汇完成新的场景句子。原题保持原样，任务和草稿可以续做；重答仅结算一次，只查看答案不计为完成，完成次数不代表问题已解决。今天页面也提供档案或未完成任务的紧凑入口。

0.4.8 的 237 项自动化、类型检查、生产构建、真实 Gemini 中转模型闭环及隔离浏览器交互已通过。Google 原厂本轮受地区限制，Android 升级、语音和软键盘交互尚待设备验收。完整范围见 `docs/PRD.md` 第 11.8 节。

显式运行真实模型回归（使用本地 `.env`，不打印凭据）：

```bash
LOCUE_PROBLEMS_LIVE=1 LOCUE_PROBLEMS_PROVIDER=relay npx vitest run scripts/problems-cloud.test.ts
```

## 语音模式

- 系统语音：无需凭证，朗读使用 Android TTS；语音输入不可用时聚焦输入框，由系统输入法提供语音输入。
- 云端增强：首启时填写独立的语音 API Key，使用当前区域 Profile 的流式 ASR 和自然语音 TTS；后续可在设置页更换。
- 云端语音失败、离线或未配置时，朗读自动回退到系统 TTS；录音原始数据不写入数据库或备份。
- 语音输入只提供可编辑转写，不把文本匹配、语速或停顿启发式包装成口语能力评分。

## Android 权限

在设置页开启召回通知后：

1. 允许通知。
2. 点击“精确提醒权限”，允许精确闹钟。
3. 点击“电池优化白名单”，允许后台提醒。
4. 国产 ROM 还需在系统设置里允许自启动。

设置页的“发送测试通知”可立即检查通知和快捷回复。正式通知只在存在到期条目时排程，答案在下次打开应用时判卷。长按桌面图标可使用“快速记录”快捷入口；其他 App 分享文本时可选择“存入 Locue”。

## 数据与隐私

- 学习数据：原生 SQLite；Web 版使用 IndexedDB。
- 模型与语音 API Key：按区域分别写入 Android Keystore，不进入 SQLite、Capacitor 日志、备份或 APK。
- 模型与云端语音请求：从设备直接发送到当前区域 Profile 的服务。
- 自动备份：每天一次，应用私有目录保留最近 7 份。
- 手动备份：设置 → 导出 JSON，只包含学习数据。导入旧备份也会保留本机的模型地址、API Key 和提醒设置。
- 系统云备份：关闭，避免 SQLite 和安全配置进入 Android 云备份。

卸载应用会删除 SQLite 和私有自动备份。需要重装前应先导出 JSON。

## 本地开发

前置条件：

- Node.js 22.12+
- JDK 21
- Android SDK Platform 36
- Android SDK Build-Tools 35.0.0
- Android Platform Tools

```bash
npm install
cp .env.example .env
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

## 验证

```bash
npm test
npm run check
cd android
JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home \
  ./gradlew testDebugUnitTest lintDebug
```

工程与产品文档：

- [`docs/PRD.md`](docs/PRD.md)：产品需求、完整功能路线、完成状态与当前实施起点
- [`docs/ENGINEERING.md`](docs/ENGINEERING.md)：工程架构、数据和平台约束
- [`docs/MVP-TODO.md`](docs/MVP-TODO.md)：早期 Android MVP 实施记录，仅作历史参考

提示词质量基线需要把 [`eval/cases.jsonl`](eval/cases.jsonl) 中的占位样例替换为 20 至 30 条真实语料后再建立，避免用合成样例制造虚假的质量结论。

即兴口语技术探索的独立工具见 [`eval/cold-start-speaking/README.md`](eval/cold-start-speaking/README.md)。它用于对照原始错误保留、ASR 参数和归档门禁，不修改应用学习记录；产品范围与未验收条件见 PRD 11.10。
