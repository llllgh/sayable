# 精读书架工程说明

Vite 将前端打包到 `www/`，Capacitor 把它同步到 Android。当前产品入口由 [main.js](../js/main.js) 管理：书架和「我的」是顶层页面，文章内复用同一份学习进度。构建、签名和测试命令见 [README](../README.md)。

`npm run android:release` 和 `npm run android:install` 在 Gradle 出包后会打开正式 APK，逐文件比对 `www/` 与同步后的 Android assets；缺失、内容过期或混入旧前端文件均会报错。设备验收时核对正式包名 `com.jerryl20.sayable` 和版本号，`.designqa` 是独立测试包。

## 数据在哪里

| 内容 | 实际位置与代码入口 |
| --- | --- |
| 原文、书架条目、段落解析 | WebView IndexedDB 的 `locue-reading-library / articles`；[reading-library.js](../js/reading-library.js) 管理文章哈希、旧数据迁移和删除 |
| 进度、草稿、词组问答与复述 | 同一 WebView 的 localStorage，沿用 `locue-weekly-pilot-v1`；词组按段落哈希和原文关联 |
| 下载旁白、分句时间戳、离线词句发音 | Android 应用私有数据目录下的 `weekly-reading/`；[原生读写](../js/weekly-native.js)、[文件清理](../js/reading-storage-view.js) |
| Web 开发版旁白与切点 | 项目根目录 `.locue-weekly/<哈希>.mp3` 和同名 JSON。这个目录含持久媒体，不能整体当作构建缓存删除 |
| 服务凭据 | [Android 安全存储](../src/platform/secure.ts)；Web 开发服务使用本机环境变量。旧版其他学习数据仍有 SQLite 存储，不用它查找书架正文 |

新导入先由 `reading-units.js` 在原解析器结果上生成精读单元，只把版本和原练习段的结束位置写入 `meta.layout.units`。没有该字段的旧文章仍按原逻辑读取。章节、附表/图片/代码、配对译文、显式按行切分和旁白的 105 词／1,000 字符限制优先；连续两个已展开的长段保留边界。全文按原块展示，查词和重点的位置换算为合并单元内偏移。

“AI 辅助分段”是显式操作，复用精读导师及凭据，不调用 TTS。每批最多 8 个有合法切口的单元，每次最多 4 批。一次模型决定只能在一个单元中选一处候选切口，或保持不变；遇到非法响应或服务故障，已复核的批次保留，其余采用本地结果。关闭预览不会采用正在生成的方案。Gemini 不可用且已配方舟时，只有点击“本次改用方舟复核”才换服务，不改全局偏好。

旧文章从书架三点菜单进入“精读分段”并另存为独立精读版；每篇原文最多生成一个副本。原文媒体索引与正文保留，副本中缺失的媒体可补下载；进度和学习记录不会从旧版挪动。常规测试不产生模型费用。`eval/reading-unit-live.mjs --live` 在独立 Web 上下文测试公开材料，会实际请求服务，详见脚本用法。

同一段落可能被多篇文章引用。删除前按仍保留的文章计算专属哈希；仅清理媒体时保留文字学习记录。归档只改变书架状态。独立测试包与正式包的数据互不相通。

新入架文章的自动预备由 [reading-preparation.js](../js/reading-preparation.js) 负责，队列只存文章、段落位置、旁白版本、进度和错误，不存 Key。普通文章（不超过 2,000 词、64 个练习段）准备全篇；其余按章节截成不超过 900 词、32 段的批次。当前批次后半段预备下一批，跳读可直接预备目标章节。文本和旁白使用独立队列，分别复用 IndexedDB 文本与已核对的录音。安卓沿用原生前台服务的提交记录：下载失败恢复同一个链接，生成结果未知不自动重交。已暂停或失败的批次不会因翻页或重启反复付费。

## 模型和语音

- [精读配置](../js/weekly-config.js) 分别选择导师、旁白和语音地区。默认导师 Gemini 走官方接口；也可显式选方舟。地区不支持 Gemini 时提示用户，不自动转发文章给另一家。
- [Android 调用](../js/weekly-native.js) 分开处理文本分析、Seed Audio 1.5 段落旁白及核对、TTS 3.0 即时朗读。[StudyTools](../android/app/src/main/java/com/jerryl20/sayable/StudyToolsPlugin.java) 使用设备离线英文声音准备词句发音。重播可用缓存不需要重新生成。
- [本机 Web 开发服务](../scripts/weekly-reading-local.js) 只在 Vite 开发模式注册。文本默认使用 Gemini；可设置 `WEEKLY_TUTOR_PROVIDER=ark` 改走方舟。开发机旁白核对使用 Google Speech 和 ffmpeg；Android 不依赖本机开发服务。
- [用量统计](../js/reading-usage.js) 区分学习、配置测试及对应的失败次数。跨供应商对照在 [eval](../eval/weekly-tutor-comparison.mjs) 显式执行，会产生真实请求；常规回归不需要密钥。

## 仓库边界

提交源码、可复用测试和评测脚本、安装所需资源（含 Inter 字体及许可）和 `docs/` 内的 PRD、工程说明、设计规范。截图仅允许 `tests/design-goldens/darwin/` 下七张固定合成样文与空配置的 Web 基准图；设备截屏、研究报告、模型原始响应、学习材料、录音、日志和 APK 不进入 Git。对外交付的 APK 只作为 GitHub Release 附件。旧版说明可从标签 `v0.4.14` 查看。
