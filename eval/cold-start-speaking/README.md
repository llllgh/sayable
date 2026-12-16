# Cold Start Speaking 实验工具

这是独立研究工具，不修改 Locue 数据、凭据、UI 或复习调度。当前 API 适配器为 BytePlus WebSocket、Gemini 原生音频/文本分析和本地 faster-whisper。云端适配器本轮只走到 HTTP 401，协议编码有离线测试，成功响应处理与质量仍须真实服务验收。

## 安装与离线运行

Python 3.11+；生成诊断音频需要 macOS `say` 和 `ffmpeg`。实际录音可以直接提供符合下面格式的 manifest，无需 `say`。工具读取项目根目录 `.env`，环境变量覆盖同名配置，不解析被注释的凭据。

```bash
python3 -m venv /tmp/locue-speaking-venv
/tmp/locue-speaking-venv/bin/python -m pip install -r eval/cold-start-speaking/requirements.txt
/tmp/locue-speaking-venv/bin/python -m pip install 'faster-whisper>=1.1,<2'
PYTHONDONTWRITEBYTECODE=1 /tmp/locue-speaking-venv/bin/python -m unittest discover -s eval/cold-start-speaking -p 'test_*.py'

PYTHONDONTWRITEBYTECODE=1 /tmp/locue-speaking-venv/bin/python eval/cold-start-speaking/cli.py prepare \
  --work /tmp/locue-speaking-data --public-sample

PYTHONDONTWRITEBYTECODE=1 HF_HOME=/tmp/locue-speaking-hf \
LOCUE_MODEL_CACHE=/tmp/locue-speaking-models LOCUE_WHISPER_MODEL=base.en \
/tmp/locue-speaking-venv/bin/python eval/cold-start-speaking/cli.py run \
  --manifest /tmp/locue-speaking-data/manifest.json \
  --routes whisper --output /tmp/locue-speaking-base-run
```

用 `LOCUE_WHISPER_MODEL=large-v3-turbo` 对比更强模型；采用新的输出目录。首次运行需下载模型，不把下载时间当作稳定推理时延。相同 WAV 文件经过 SHA-256 校验，所有路线使用 16 kHz、单声道、16-bit PCM。Whisper 直接读取相同 PCM，避开音频解码器隐式处理差异。

## 显式云端实验

`--live` 是实际上传与调用的开关；只上传 manifest 标注 `external_upload_allowed: true` 的语料。默认每次运行最多 60 次云端调用、900 秒输入音频。这是调用量边界，不是美元账单硬限额；供应商计费、最低时长、文本 token 和服务端预算需独立核对。不自动重试、充值或切换供应商。401/403/404 和缺失凭据后停止该路线后续调用。

```bash
# 先冒烟：ASR_API_KEY、ASR_BASE_URL；可选 ASR_RESOURCE_ID
python3 eval/cold-start-speaking/cli.py run \
  --manifest /tmp/locue-speaking-data/manifest.json \
  --routes byte-baseline --ids did-bad,did-good \
  --output /tmp/locue-speaking-byte-smoke --live

# 验证成功后分开跑，控制每次调用量
python3 eval/cold-start-speaking/cli.py run \
  --manifest /tmp/locue-speaking-data/manifest.json \
  --routes byte-baseline,byte-nostream \
  --output /tmp/locue-speaking-byte-comparison --live

# GEMINI_API_KEY / GEMINI_BASE_URL / GEMINI_MODEL_ID
python3 eval/cold-start-speaking/cli.py run \
  --manifest /tmp/locue-speaking-data/manifest.json \
  --routes gemini-audio --ids did-bad,did-good \
  --output /tmp/locue-speaking-audio-smoke --live

# 对同一 ASR 输出做文本 GEC；只发送文本，不重传音频
python3 eval/cold-start-speaking/cli.py analyze \
  --results /tmp/locue-speaking-base-run/results.json \
  --output /tmp/locue-speaking-text-gec --live
```

`byte-baseline` 镜像当前 Android 参数：async、双遍、ITN 开、标点开、DDC 关、600 ms 分段。`byte-onepass` 只关闭双遍，`byte-ddc` 只打开顺滑，`byte-noitn` 只关闭 ITN。`byte-nostream` 切换非流式模式，同时指定文档仅该模式支持的 `en-US`，因此它测量的是“非流式+语言固定”组合；不能把差异全部归于非流式。所有 BytePlus 路线按实际音频时长每 200 ms 发送，保存全部返回事件及终止帧；未收到终止结果不能冒充成功。

Gemini 使用已有 `generateContent` 协议和 inline WAV，避免新增文件托管。代理能成功处理文本不代表支持音频；本轮 401 未能验证这一点。Audio LLM 输出的时间戳与 certainty 不构成声学事实。没有 OpenAI、Deepgram、Azure 或 Qwen 授权时不自动探测这些服务。

## 测试数据与标注

`cases.json` 为原创诊断脚本。`prepare` 生成 18 条基础音频、4 条声学变体，加上可选的 1 条公开学习者样本。脚本含七类正确/错误对照、自我修正、口语省略、专业术语和长篇表达。合成音频的 reference_status 是 `script_unverified_audio`，必须与人工核对的真实语音分开汇总。SNR/低通/音量/加速不是口音模拟，不代表实际非母语表达。

公开样本来自 L2-ARCTIC 的 LXC / arctic_a0018（普通话母语、朗读）。依据发布的 words tier 生成参考转写，保留原 TextGrid 与音素替换注释。许可 CC BY-NC 4.0，非商业研究；[来源与署名](https://psi.engr.tamu.edu/l2-arctic-corpus/)。它只有五个词，没有口语语法标签，不能据此评价真实语法纠错能力。完整 L2-ARCTIC 和 Speak & Improve 的授权另行办理。

人工 manifest 的每条 case 包含：

```json
{
  "id": "unique-case-id",
  "audio": "/absolute/private/path/recording.wav",
  "audio_sha256": "sha256-of-wav",
  "duration_s": 42.1,
  "reference": "human checked verbatim transcript",
  "reference_status": "human_verified",
  "source": "consented personal recording",
  "external_upload_allowed": false,
  "errors": [
    {"family": "auxiliary_base", "quote": "didn't knew", "replacement": "didn't know"}
  ]
}
```

参考转写必须从音频独立标注，不能由任一参评模型生成。错误 quote 必须在参考中唯一；重复短语需改用更长上下文，或者在未来引入明确 token span。对于听不清的词尾，记录人工不确定性并从确定标签分母排除，不凭语义补词。完成自我修正的放弃片段不标为未解决语法错误。专业措辞优化独立标 style，不进入 grammar。

## 指标与输出

每条 JSON 保存音频哈希、数据来源、模型参数、转写、词级信息（供应商返回时）、时延和错误短语保留情况；summary 按路线和 reference_status 分组。WER 是小写、标点移除后的 Levenshtein，保留词尾差异，不使用供应商标准化参考。

错误保留要求原错误短语精确存在；另记“原短语消失且正确短语出现”，它只能证明输出差异，未经音频独立核查不能判断由 TTS 还是 ASR 引起。GEC 的 TP 要求 family 与参考一致，quote 在输入中唯一，映射到参考的 token 位置双向重叠均不少于 50%。它是宽松的检测定位指标，尚不评价 replacement 的正确性；上线前需人工 edit 审核或 ERRANT 风格多参考编辑匹配。未执行 GEC 时 Precision/Recall 为 null，不能将空 findings 描述为零误报。

`evidence_gate.py` 是归档门禁 PoC：唯一原文、可回放音频、合法片段时间、转写版本、已排除自我修正/ASR 争议，以及明确的回听确认与错误确认，才产生 user_confirmed。它不修改现有问题档案。人工确认也不是客观正确率，应另外衡量复核推翻率。

生成音频、模型缓存、测试日志和全部原始输出放 `/tmp` 或私有目录，不放应用 public/www 或通用备份。进程日志只含路线、样本 ID、时延、HTTP 类别；不打印 URL、Key、请求头或服务端错误正文。不要在不可信或含客户秘密的语料上运行此工具。交付结果包只含本轮原创合成音频、带许可的公开样本和脱敏结果。
