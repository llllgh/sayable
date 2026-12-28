"""Bundle the fixed walkthrough's screenshots into one offline comparison (requires Pillow)."""
from base64 import b64encode
from io import BytesIO
import json
from pathlib import Path
from PIL import Image

root = Path(__file__).resolve().parents[1] / "artifacts/design"
screens = {
    "import": "导入文章", "import-preview": "导入预览", "import-error": "导入错误",
    "home-empty": "书架 · 首次使用", "home": "书架 · 最近阅读", "archive": "归档",
    "entry": "打开方式", "paragraph": "分段阅读", "full": "阅读全文", "listen": "逐段精听",
    "contents": "目录", "speed": "播放选项与倍速", "tools": "本段工具", "retell": "复述输入",
    "word-drawer": "原文讲解抽屉", "drawer-expanded": "展开抽屉", "prepare": "准备文章",
    "prepare-empty": "准备文章 · 未选择", "account": "我的", "profile": "个人资料",
    "keyboard": "系统键盘", "preferences": "阅读偏好", "service": "模型与语音配置",
    "usage": "调用用量", "usage-detail": "用量明细", "storage": "存储空间",
    "manage": "管理文章", "selection-empty": "多选 · 未选择", "selection": "多选 · 已选择",
    "confirm": "删除确认", "gallery": "组件展示",
}
notes = {
    "import": "返回与标题移到统一顶栏。格式说明紧跟输入框，自动准备的费用提示放在提交之前；主次按钮同为 48px。",
    "profile": "资料改用上标签布局。长字段名不再挤进五个汉字宽的左栏，输入框、下拉和保存按钮使用相同边线。",
    "paragraph": "文章标题、段落位置和目录形成固定顺序。正文独占阅读栏，底部将湖蓝色留给下一步。",
    "prepare": "临时子页沿用返回栏，返回到当前精读状态。清空选择后，准备按钮禁用。",
    "account": "一级页保留品牌，设置项以分隔线分组。整行可点，副标题跟随主标签。",
    "confirm": "保留文章名、释放空间和不可撤销提示。取消与永久删除等高，危险动作使用独立颜色。",
    "selection": "只显示当前选择层级的标题。顶栏返回和系统返回退出选择，操作随选择数量启用。",
    "keyboard": "Android 系统键盘打开时不显示底部导航。按一次返回收起键盘，再按一次回到「我的」。",
    "service": "在可滚动弹层中复用表单标签、帮助文字及按钮尺度，保存区保持可达。截图使用空凭据。",
}
sets = {"android": ("Android 16 · Pixel 10", "after/android", "before/android"),
        "chrome": ("Chrome · 390 × 844", "after/390", "before/390"),
        "compact": ("Android 16 · 360dp", "after/android-360", None)}
for w, h in [(320,640),(360,740),(390,844),(430,932),(768,1024)]:
    sets[str(w)] = (f"布局验收 · {w} × {h}", f"sizes/{w}", None)


def picture(path):
    if not path or not path.exists():
        return None
    with Image.open(path) as img:
        img.thumbnail((860, 1700))
        buf = BytesIO()
        img.convert("RGB").save(buf, "WEBP", quality=88, method=4)
    return "data:image/webp;base64," + b64encode(buf.getvalue()).decode()


data = {}
for key, (label, new, old) in sets.items():
    entries = {}
    for name in screens:
        after = picture(root / new / (name+".png"))
        if after:
            before = picture(root / old / (name+".png")) if old else None
            entries[name] = [before, after]
    if entries:
        data[key] = {"label": label, "screens": entries}
if not all(k in data for k in ("android", "chrome", "compact")):
    raise SystemExit("Missing device or Chrome evidence; run the walkthrough first.")

template = """<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Locue · 界面重构实录</title><style>
*{box-sizing:border-box}body{margin:0;background:#f6f8f5;color:#18282d;font:16px/1.55 system-ui,sans-serif}
main{max-width:1050px;margin:auto;padding:28px clamp(16px,4vw,48px) 48px}.brand{color:#066875;font-size:14px;font-weight:700}
h1{font-size:clamp(26px,4vw,38px);line-height:1.2;margin:.25em 0}.intro,p,figcaption,footer{color:#526368}.controls{display:flex;flex-wrap:wrap;align-items:end;gap:12px;padding:16px 0;border-block:1px solid #cad7d4}
label{display:grid;gap:4px;color:#526368;font-size:13px}select,button{min-height:44px;background:white;border:1px solid #bacac8;border-radius:9px;padding:7px 12px;color:#18282d;font:inherit}button{cursor:pointer}h2{margin:20px 0 4px;font-size:21px}p{margin:4px 0 16px}
.pair{display:flex;justify-content:center;gap:clamp(8px,3vw,32px);padding:16px 0;background:#eaf0ed;border-radius:12px}.pair figure{min-width:0;margin:0;text-align:center;max-width:47%}.pair img{display:block;margin:auto;max-width:100%;max-height:74vh;cursor:zoom-in}.pair figcaption{margin-bottom:6px;font-size:14px}
dialog{max-width:98vw;max-height:95dvh;padding:8px;border:0;background:white}dialog img{display:block;width:min(740px,90vw)}dialog button{position:sticky;top:0;float:right}footer{font-size:13px;border-top:1px solid #cad7d4;margin-top:22px;padding-top:12px}
</style><main><div class="brand">Locue / 设计验收</div><h1>界面重构实录</h1>
<p class="intro">从同一篇样文出发，对照真实操作中的界面。点击截图可放大。</p>
<div class="controls"><label>验收环境<select id="device"></select></label><label>页面或状态<select id="screen"></select></label>
<button id="prev" aria-label="上一项">‹</button><button id="next" aria-label="下一项">›</button></div>
<h2 id="title"></h2><p id="note"></p><div id="images" class="pair"></div>
<footer>重构前来自本次修改前的工作区，包含当时尚未提交的功能。Android 为独立调试 APK 的设备截屏；浏览器使用独立上下文及固定样文。新增检查状态仅展示重构后实况。未提交删除、模型调用或语音生成；本报告不验证云服务效果。</footer>
<dialog id="zoom"><button aria-label="关闭大图">关闭</button><img alt=""></dialog></main><script>
const data=DATA, titles=TITLES, notes=NOTES,$=s=>document.querySelector(s), dev=$('#device'),scr=$('#screen'),zoom=$('#zoom');
for(const k of ['android','chrome','compact','320','360','390','430','768']){if(data[k])dev.add(new Option(data[k].label,k))}
dev.value='android';function set(){const prior=scr.value;scr.replaceChildren();for(const k of Object.keys(titles)){if(data[dev.value].screens[k])scr.add(new Option(titles[k],k))}
scr.value=data[dev.value].screens[prior]?prior:'import';draw()}
function draw(){const k=scr.value,imgs=data[dev.value].screens[k];$('#title').textContent=titles[k];$('#note').textContent=notes[k]||(imgs[0]?'同一环境与操作状态下的前后对照。':'重构后的实际界面。');
const host=$('#images');host.replaceChildren();imgs.forEach((src,i)=>{if(!src)return;const fig=document.createElement('figure'),txt=document.createElement('figcaption'),im=new Image();txt.textContent=i?'重构后':'重构前';im.src=src;im.alt=titles[k]+' · '+txt.textContent;im.tabIndex=0;im.onclick=()=>{zoom.querySelector('img').src=src;zoom.querySelector('img').alt=im.alt;zoom.showModal()};im.onkeydown=e=>{if(e.key==='Enter')im.click()};fig.append(txt,im);host.append(fig)})}
dev.onchange=set;scr.onchange=draw;$('#prev').onclick=()=>{scr.selectedIndex=(scr.selectedIndex+scr.length-1)%scr.length;draw()};$('#next').onclick=()=>{scr.selectedIndex=(scr.selectedIndex+1)%scr.length;draw()};zoom.querySelector('button').onclick=()=>zoom.close();set();
</script></html>"""
out = root / "comparison.html"
out.write_text(template.replace("TITLES",json.dumps(screens,ensure_ascii=False)).replace("NOTES",json.dumps(notes,ensure_ascii=False)).replace("DATA",json.dumps(data,separators=(",",":"))),encoding="utf-8")
print(out)
