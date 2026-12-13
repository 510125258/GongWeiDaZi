# -*- coding: utf-8 -*-
"""客户端 sidecar 的冒烟：起真服务，把**不依赖本机 Office/WPS** 的那几条命令各走一遍。

这一份管的是「格式转换」那一族——`convert` / `to-xlsm` / `legacy-to-x`（走随包 LibreOffice）。
COM 那几条（snapshot / real-open / real-exec / x-to-legacy）已随本机 Office/WPS 依赖一起退役，
这里只确认它们不会再把服务带崩。

跑法：`bin/python-win-x64/python.exe tests/test_sidecar_smoke.py`（退出码非 0 即失败）。
"""
import io
import json
import os
import pathlib
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

_HERE = pathlib.Path(__file__).resolve().parent
_RESOURCES = _HERE.parent.parent  # resources/
BUNDLED_PY = str(_RESOURCES / 'bin' / 'python-win-x64' / 'python.exe')
SERVICE_DIR = str(_RESOURCES / 'office-service')

tmp = tempfile.mkdtemp(prefix='sidecar-smoke-')
env = {
    **os.environ,
    'OFFICE_HOST': 'localhost',
    'OFFICE_PORT': '32412',
    'SANDBOX_ROOT': os.path.join(tmp, 'sandbox'),
    'AGENT_WORK_ROOT': os.path.join(tmp, 'agent-work'),
    'OFFICE_SHARE_DIR': os.path.join(tmp, 'office-share'),
}
bootstrap = "import sys; sys.path.insert(0, r'%s'); import runpy; runpy.run_module('office_service', run_name='__main__')" % SERVICE_DIR
proc = subprocess.Popen([BUNDLED_PY, '-c', bootstrap], cwd=SERVICE_DIR, env=env,
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(60):
        s = socket.socket(); s.settimeout(0.5)
        try:
            s.connect(('localhost', 32412)); s.close(); break
        except OSError:
            s.close(); time.sleep(0.2)
    else:
        raise SystemExit('sidecar 起不来（60 次重试都没连上）')
    base = 'http://localhost:32412/'

    def post(cmd, payload=None):
        body = json.dumps({'cmd': cmd, **(payload or {})}).encode('utf-8')
        req = urllib.request.Request(base, data=body, headers={'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                return json.loads(r.read().decode('utf-8'))
        except urllib.error.HTTPError as e:
            return json.loads(e.read().decode('utf-8'))

    import openpyxl

    # 1) 认不出的命令 → 400 BAD_REQUEST（不再是 500/静默）
    r = post('render-html', {'data': '', 'name': 'a.xlsx'})
    assert r.get('category') == 'BAD_REQUEST', r
    print('render-html（已退役）→', r['message'])

    for cmd in ('cancel-run', 'run-script', 'data-exec'):
        r = post(cmd, {})
        assert r.get('category') == 'BAD_REQUEST', f'{cmd} 应当已退役: {r}'
    print('三条已退役命令 → 全部 BAD_REQUEST')

    # 2) 已退役的 COM 命令：统一 BAD_REQUEST，不启动任何本机 Office/WPS
    for cmd in ('snapshot', 'real-open', 'real-exec', 'close-workbook', 'real-close',
                'detect-office', 'engine-alive', 'x-to-legacy'):
        r = post(cmd, {})
        assert r.get('category') == 'BAD_REQUEST', f'{cmd} 应当已退役: {r}'
    print('八条已退役 COM 命令 → 全部 BAD_REQUEST')

    # 3) convert：xlsx → csv（openpyxl 读，含中文与逗号字段）
    src = os.path.join(tmp, 'src.xlsx')
    wb = openpyxl.Workbook(); ws = wb.active
    ws.append(['名称', '备注']); ws.append(['甲', '含,逗号']); ws.append(['乙', ''])
    wb.save(src)
    b64 = __import__('base64').b64encode(pathlib.Path(src).read_bytes()).decode('ascii')

    r = post('convert', {'name': 'src.xlsx', 'data': b64, 'dst': 'csv'})
    assert r.get('ok') is True, r
    csv_text = __import__('base64').b64decode(r['data']).decode('utf-8-sig')
    assert r['name'] == 'src.csv', r
    assert '含,逗号' in csv_text and '"含,逗号"' in csv_text, repr(csv_text)
    print('convert xlsx→csv →', repr(csv_text))

    # 4) convert：csv → xlsx（pandas/openpyxl 那条路），再读回来核对
    csv_bytes = ('名称,数量\n甲,3\n乙,12\n').encode('utf-8')
    r = post('convert', {'name': 'a.csv', 'data': __import__('base64').b64encode(csv_bytes).decode('ascii'), 'dst': 'xlsx'})
    assert r.get('ok') is True, r
    back = io.BytesIO(__import__('base64').b64decode(r['data']))
    wb2 = openpyxl.load_workbook(back); ws2 = wb2.active
    vals = [[c.value for c in row] for row in ws2.iter_rows()]
    assert vals[0] == ['名称', '数量'] and vals[1] == ['甲', 3], vals
    print('convert csv→xlsx →', vals)

    # 5) convert 的护栏：同名目标 / 不支持的源后缀
    r = post('convert', {'name': 'a.csv', 'data': 'eA==', 'dst': 'csv'})
    assert r.get('category') == 'BAD_REQUEST', r
    r = post('convert', {'name': 'a.docx', 'data': 'eA==', 'dst': 'xlsx'})
    assert r.get('category') == 'BAD_REQUEST', r
    print('convert 护栏 → 同名 / 不支持后缀 都 BAD_REQUEST')

    # 6) to-xlsm：空的 VBA 工程，改的是后缀与内容（xlsx 重打成 xlsm）
    r = post('to-xlsm', {'name': 'src.xlsx', 'data': b64, 'codePage': 936})
    assert r.get('ok') is True, r
    assert r['xlsmName'] == 'src.xlsm', r
    xlsm_bytes = __import__('base64').b64decode(r['data'])
    assert xlsm_bytes[:2] == b'PK', 'xlsm 不是 zip 容器'
    open(os.path.join(tmp, 'out.xlsm'), 'wb').write(xlsm_bytes)
    wb3 = openpyxl.load_workbook(os.path.join(tmp, 'out.xlsm'), keep_vba=True)
    assert wb3.active['A2'].value == '甲', wb3.active['A2'].value
    print('to-xlsm →', r['xlsmName'], len(xlsm_bytes), 'bytes；数据保真')

    # 7) to-xlsm 的护栏：缺 name/data
    r = post('to-xlsm', {'name': '', 'data': b64})
    assert r.get('category') == 'BAD_REQUEST', r
    r = post('to-xlsm', {'name': 'a.xlsx', 'data': '不是base64!!'})
    assert r.get('category') == 'BAD_REQUEST', r
    print('to-xlsm 护栏 → 缺 name / 坏 base64 都 BAD_REQUEST')

    print('SIDECAR SMOKE ALL PASS')
finally:
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except Exception:
        proc.kill()
