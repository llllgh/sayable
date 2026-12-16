"""Export this pilot using an allowlist; exclude credentials and model caches."""
import argparse
import importlib.metadata
import json
from pathlib import Path
import shutil
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2)+"\n")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--work", required=True)
    p.add_argument("--output", required=True)
    p.add_argument("--report", required=True)
    args = p.parse_args()
    source, target = Path(args.work), Path(args.output)
    if target.exists():
        raise SystemExit("Choose a new output directory")
    target.mkdir(parents=True)
    tools = target/"eval"/"cold-start-speaking"
    tools.mkdir(parents=True)
    for name in ("cli.py", "metrics.py", "evidence_gate.py", "test_metrics.py",
                 "cases.json", "requirements.txt", "README.md", "package_results.py"):
        shutil.copy2(HERE/name, tools/name)
    shutil.copy2(args.report, target/"report.md")
    manifest = json.loads((source/"data"/"manifest.json").read_text())
    audio_dir = target/"data"/"audio"
    audio_dir.mkdir(parents=True)
    for case in manifest["cases"]:
        path = Path(case["audio"])
        shutil.copy2(path, audio_dir/path.name)
        case["audio"] = "audio/"+path.name
    save(target/"data"/"manifest.json", manifest)
    shutil.copy2(source/"data"/"lxc.TextGrid", target/"data"/"lxc.TextGrid")
    comparison = {}
    for run in ("whisper-base", "whisper-turbo", "byte-smoke", "gemini-smoke", "whisper-smoke"):
        dest = target/"results"/run
        dest.mkdir(parents=True)
        for path in (source/run).glob("*.json"):
            body = json.loads(path.read_text())
            # Keep original outputs and measurements; only remove machine paths.
            rows = body if isinstance(body, list) else [body]
            for row in rows:
                if isinstance(row, dict) and isinstance(row.get("case"), dict):
                    row["case"]["audio"] = "data/audio/"+Path(row["case"]["audio"]).name
            save(dest/path.name, body)
        if run in ("whisper-base", "whisper-turbo"):
            comparison[run] = json.loads((dest/"summary.json").read_text())
    save(target/"comparison.json", comparison)
    save(target/"service-probes.json", {
        "byteplus": {"http_status": 401, "stage": "websocket_handshake", "audio_sent": False},
        "gemini": {"http_status": 401, "stage": "generateContent_inline_audio", "processed_unknown": True},
        "modelark": {"http_status": 401, "stage": "short_text_chat_completions"},
        "quality_evaluation": "not_available",
        "billing": "no_account_usage_evidence"})
    names = ["requests", "websockets", "python-dotenv", "numpy", "faster-whisper",
             "ctranslate2", "av", "huggingface-hub", "tokenizers", "onnxruntime"]
    versions = {name: importlib.metadata.version(name) for name in names}
    save(target/"dependency-versions.json", versions)
    (target/"README.md").write_text(
        "# Locue 即兴口语实验包\n\n"
        "report.md 是技术调研与架构建议。comparison.json 汇总两个 Whisper 模型；"
        "results 保留逐条结果、参数、时延及失败探针。data/audio 含本轮所有 23 条 WAV，"
        "其中 22 条合成数据、1 条公开学习者朗读。脚本参考尚未人工声学核对，不能作最终质量结论。\n\n"
        "解压后在本目录执行；源码用法见 eval/cold-start-speaking/README.md。"
        "使用 data/manifest.json 可直接复跑同一批音频，不需要重新合成。"
        "先安装 requirements，Whisper 可选安装 faster-whisper。"
        "云端配置通过本目录私有 .env 或环境变量提供；本包没有 Key 或私有服务地址。\n\n"
        "可执行：\n\n"
        "```bash\n"
        "PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s eval/cold-start-speaking -p 'test_*.py'\n"
        "PYTHONDONTWRITEBYTECODE=1 HF_HOME=/tmp/locue-hf LOCUE_MODEL_CACHE=/tmp/locue-models "
        "LOCUE_WHISPER_MODEL=base.en python3 eval/cold-start-speaking/cli.py run "
        "--manifest data/manifest.json --routes whisper --output /tmp/locue-replay\n"
        "```\n\n"
        "L2-ARCTIC 公开样本：LXC / arctic_a0018，CC BY-NC 4.0，非商业研究；"
        "署名 Guanlong Zhao, Sinem Sonsaat, Alif Silpachai, Ivana Lucic, "
        "Evgeny Chukharev-Hudilainen, John Levis, Ricardo Gutierrez-Osuna，"
        "L2-ARCTIC: A Non-native English Speech Corpus, Interspeech 2018, "
        "DOI 10.21437/Interspeech.2018-1110。\n\n"
        "来源：https://psi.engr.tamu.edu/l2-arctic-corpus/\n\n"
        "许可：https://creativecommons.org/licenses/by-nc/4.0/\n\n"
        "合成脚本为本轮原创；Samantha 合成声音仅用于技术诊断，"
        "不代表自然学习者表现。whisper-smoke 是已修复的解码器兼容性失败记录，"
        "不是模型质量结果。首条 turbo 耗时包含下载/加载，不能作稳定推理延迟。\n")
    archive = target.with_suffix(".zip")
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
        for path in sorted(target.rglob("*")):
            if path.is_file():
                z.write(path, path.relative_to(target.parent))
    print(json.dumps({"directory": str(target), "archive": str(archive),
                      "files": sum(p.is_file() for p in target.rglob("*"))}))


if __name__ == "__main__":
    main()
