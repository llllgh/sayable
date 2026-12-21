# 精读书架工程说明

Vite 将前端打包到 `www/`，Capacitor 把它同步到 Android。当前产品入口由 [main.js](../js/main.js) 管理：书架和「我的」是顶层页面，文章内复用同一份学习进度。构建、签名和测试命令见 [README](../README.md)。

## 数据在哪里

| 内容 | 实际位置与代码入口 |
| --- | --- |
| 原文、书架条目、段落解析 | WebView IndexedDB 的 `locue-reading-library / articles`；[reading-library.js](../js/reading-library.js) 管理文章哈希、旧数据迁移和删除 |
| 进度、草稿、词组问答与复述 | 同一 WebView 的 localStorage，沿用 `locue-weekly-pilot-v1`；词组按段落哈希和原文关联 |
| 下载旁白、分句时间戳、离线词句发音 | Android 应用私有数据目录下的 `weekly-reading/`；[原生读写](../js/weekly-native.js)、[文件清理](../js/reading-storage-view.js) |
| Web 开发版旁白与切点 | 项目根目录 `.locue-weekly/<哈希>.mp3` 和同名 JSON。这个目录含持久媒体，不能整体当作构建缓存删除 |
| 服务凭据 | [Android 安全存储](../src/platform/secure.ts)；Web 开发服务使用本机环境变量。旧版其他学习数据仍有 SQLite 存储，不用它查找书架正文 |

同一段落可能被多篇文章引用。删除前按仍保留的文章计算专属哈希；仅清理媒体时保留文字学习记录。归档只改变书架状态。独立测试包与正式包的数据互不相通。

## 模型和语音

- [精读配置](../js/weekly-config.js) 分别选择导师、旁白和语音地区。默认导师 Gemini 走官方接口；也可显式选方舟。地区不支持 Gemini 时提示用户，不自动转发文章给另一家。
- [Android 调用](../js/weekly-native.js) 分开处理文本分析、Seed Audio 1.5 段落旁白及核对、TTS 3.0 即时朗读。[StudyTools](../android/app/src/main/java/com/jerryl20/sayable/StudyToolsPlugin.java) 使用设备离线英文声音准备词句发音。重播可用缓存不需要重新生成。
- [本机 Web 开发服务](../scripts/weekly-reading-local.js) 只在 Vite 开发模式注册。文本默认使用 Gemini；可设置 `WEEKLY_TUTOR_PROVIDER=ark` 改走方舟。开发机旁白核对使用 Google Speech 和 ffmpeg；Android 不依赖本机开发服务。
- [用量统计](../js/reading-usage.js) 区分学习、配置测试及对应的失败次数。跨供应商对照在 [eval](../eval/weekly-tutor-comparison.mjs) 显式执行，会产生真实请求；常规回归不需要密钥。

## 仓库边界

只提交源码、可复用的测试和评测脚本、正式图标及安装所需资源。`docs/` 只维护 PRD 和工程说明。研究报告、模型原始响应、音频、截图、录像、日志和 APK 均不提交，即使已经脱敏或曾被报告引用。临时导出使用仓库外目录。旧版说明可从标签 `v0.4.14` 查看。
