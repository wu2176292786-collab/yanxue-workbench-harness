"""Reproducible job overlay. The checked-in 0.2.5 shell lacks the dual-document
features of the released package. Refuse any unreviewed host or client bundle.
"""
import gzip
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile

root = Path(__file__).resolve().parent
base = Path(sys.argv[1]).read_bytes()
if hashlib.sha256(base).hexdigest() != 'fbabe41748367cc444d89c8542ab44cd0d87cf0f277131d269104ba44816fa40':
    raise ValueError('Only the audited 0.3.5 package is supported')
with tarfile.open(fileobj=io.BytesIO(base)) as tar:
    files = {f.name: tar.extractfile(f).read() for f in tar if f.isfile()}


def once(s, a, b):
    if s.count(a) != 1:
        raise ValueError('Unexpected bundle: ' + a[:80])
    return s.replace(a, b)


def section(s, a, b, replacement):
    i = s.index(a)
    return s[:i] + replacement + s[s.index(b, i+len(a)):]


def fragment(name, factory, bindings):
    source = (root/'jobs'/(name+'.js')).read_text()
    source = once(source, 'export function '+factory, 'function '+factory)
    return source + 'const { ' + bindings + ' } = ' + factory + '();\n'


host = files['package/lib/index.js'].decode()
host = once(host, 'const deckSummary =', fragment('host', 'generationTools', 'progress, startJob') + '\nconst deckSummary =')
host = once(host, 'text: docName(doc) + (state.paper', '''job: state.job,
                text: (state.job ? progress(state.job) + "\\n" : "") + docName(doc) + (state.paper''')
host = section(host, 'const r = await call("POST", "/api/content/generate"', '\n\t\t}\n\t});', '''
            return startJob(doc,args.projectId,"content",{brief,pageCount:countOf(args)},exec.signal);''')
host = once(host, 'revision, doc = "proposal", paper) {','revision, doc = "proposal", paper, receipt) {')
host = once(host,'const r = await call("POST", "/api/content/generate", projectId, {',
            'return startJob(doc,projectId,"content",{')
host = section(host, '}, signal, 12e4);', '\n\t}\n\ttool({', '},signal,receipt);')
host = once(host,'documentKind(body.document), body.paper);','documentKind(body.document), body.paper, body);')
host = once(host,'const gen = await call("POST", "/api/photos/generate", args.projectId, {',
            'return startJob(doc,args.projectId,"photos",{')
host = section(host, '}, exec.signal, 15e4);', '\n\t\t}\n\t});','},exec.signal);')
host = once(host,'读取一个研学项目的 PPT 工作区状态','查询后台文案及配图任务进度，勿重复提交。读取一个研学项目的 PPT 工作区状态')
files['package/lib/index.js'] = host.encode()

client = files['package/lib/client.js'].decode()
client = section(client,'const write = async () => {','const waiting = stage ===',
                 fragment('wizard', 'useGeneration', 'activeJob, notice, plan, sceneLabel, replacements, write, draw, observe, haltBatch') + '\n')
client = once(client,'intent.photos ? showPlan(d) : setDeck(d);','''if (d.job?.status==="running") {
                    setDeck(d);
                    setCount('');
                    return observe(d.job);
                }
                intent.photos ? showPlan(d) : setDeck(d);''')
client = client.replace('if (!stop) setError(message(e));', 'if (!stop) {setError(message(e));setStage("return")}', 1)
client = once(client,'!waiting && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {',
              '/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {')
client = once(client,'children: stage === "choose" ? "继续编辑原稿"',
              'children: waiting ? "回工作台看进度" : stage === "choose" ? "继续编辑原稿"')
client = section(client, '"正在生成 ",', '] }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ElapsedTime, {})',
                 'count ? "正在生成 "+count+" 页文案" : "正在生成文案"')
client = once(client, '正在读取项目资料并编排内容，请勿重复提交。"', '正在生成…"')
client = once(client,'children: "正在生成…"','children: notice+" · 可关闭窗口，稍后查看进度。"')
client = once(client,'disabled: halt,','disabled: halt || !activeJob.current || batch?.completed+1>=batch?.total,')
client = section(client, 'onClick: () => {\n\t\t\t\t\t\t\t\t\t\tstopped.current = true;', 'children: halt ?',
                 'onClick: haltBatch, ')
client = once(client, 'onClick: close,', 'onClick: () => { if(waiting || stage==="return")refresh(); close() },')
client = once(client, 'const stopped = (0, react.useRef)(false);','')
client = once(client, 'stopped.current = true;','')
files['package/lib/client.js'] = client.encode()

skill = 'package/skills/yanxue-photo-deck/SKILL.md'
files[skill] = once(files[skill].decode(), '## 设计流程', '''## 后台生成

文案和配图提交后先返回任务信息。只有进度显示完成才能告诉用户已生成。
用 study_deck_status 查询当前项目对应稿件的进度。断线、超时、失败或结果待核实，都不要再次调用付费工具。
请用户先查看工作台、图库与扣费。需要重新生成时在工作台单独确认。已提交的图片无法撤回，可停止后续配图。

## 设计流程''').encode()
manifest = json.loads(files['package/package.json'])
manifest['version'] = '0.3.6'
files['package/package.json'] = (json.dumps(manifest, ensure_ascii=False, indent=2)+'\n').encode()
output = io.BytesIO()
with gzip.GzipFile(fileobj=output, mode='wb', mtime=0) as gz:
    with tarfile.open(fileobj=gz, mode='w', format=tarfile.USTAR_FORMAT) as archive:
        for name, data in sorted(files.items()):
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
out = Path(sys.argv[2])
out.write_bytes(output.getvalue())
print(hashlib.sha256(out.read_bytes()).hexdigest(), out.name)
