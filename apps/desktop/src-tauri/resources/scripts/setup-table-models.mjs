// 取「随包表格模型」到 office_service/models/（与 bin / dsh 同层，都是**构建期输入、不入库**）。
//
//   office_service/models/layout_table.onnx                   表**定位**（PP-Layout 的表格那一档）
//   office_service/models/ch_ppstructure_mobile_v2_SLANet.onnx 表**结构**（SLANet，中文）
//
// 「扫描件转 Excel」三件套的第 1、3 件：RapidLayout 用上面那个在整页上找到表格框，
// 裁出来交给下面这个认行列与合并格；中间那件是 RapidOCR（它自带的模型随 pip 包走）。
// 少了这两个文件，引擎会**直接报清楚**、不会去联网下（rapid_layout / rapid_table 默认
// 会自己去 ModelScope 拉，离线环境就挂在那儿）。
//
// 用法：node resources/scripts/setup-table-models.mjs
//   参数 --dev  额外同步一份到 src-tauri/target/debug/office-service（dev 侧车读的是那份副本）
import { existsSync, mkdirSync, copyFileSync, renameSync, rmSync, statSync, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));            // resources/scripts
const RESOURCES = join(HERE, '..');                              // resources/
const MODELS = join(RESOURCES, 'office-service', 'office_service', 'models');

// 与 rapid_layout / rapid_table 各自 `default_models.yaml` 里那两条一致（版本与 SHA256 都抄自那里）
const FILES = [
  {
    name: 'layout_table.onnx',
    url: 'https://www.modelscope.cn/models/RapidAI/RapidLayout/resolve/v1.2.0/onnx/pp_layout/layout_table.onnx',
    sha256: '5b07ba6df1d1889bed2877c9d7501235c6fb6e2212aca8f2f56f4b1b8d0e37b5',
  },
  {
    name: 'ch_ppstructure_mobile_v2_SLANet.onnx',
    url: 'https://www.modelscope.cn/models/RapidAI/RapidTable/resolve/v2.0.0/ch_ppstructure_mobile_v2_SLANet.onnx',
    sha256: 'ddfc6c97ee4db2a5e9de4de8b6a14508a39d42d228503219fdfebfac364885e3',
  },
];

const withDev = process.argv.includes('--dev');
const devDir = join(RESOURCES, '..', 'target', 'debug', 'office-service', 'office_service', 'models');

mkdirSync(MODELS, { recursive: true });

async function sha256Of(p) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(p)) h.update(chunk);   // 别整个读进内存
  return h.digest('hex');
}

for (const f of FILES) {
  const dst = join(MODELS, f.name);
  if (existsSync(dst) && (await sha256Of(dst)) === f.sha256) {
    console.log(`已存在且校验通过，跳过：${f.name}（${(statSync(dst).size / 1e6).toFixed(1)} MB）`);
  } else {
    const tmp = dst + '.part';
    console.log('下载', f.name);
    const res = await fetch(f.url);
    if (!res.ok) {
      console.error(`下载失败：HTTP ${res.status} —— ${f.name}`);
      process.exit(1);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    (await import('node:fs')).writeFileSync(tmp, buf);
    const got = await sha256Of(tmp);
    if (got !== f.sha256) {
      rmSync(tmp, { force: true });
      console.error(`SHA256 对不上，已删除临时文件\n  期望 ${f.sha256}\n  实际 ${got}`);
      process.exit(1);
    }
    renameSync(tmp, dst);
    console.log(`已落位（${(statSync(dst).size / 1e6).toFixed(1)} MB，SHA256 校验通过）`);
  }

  if (withDev && existsSync(join(devDir, '..'))) {
    mkdirSync(devDir, { recursive: true });
    const d = join(devDir, f.name);
    if (!existsSync(d) || statSync(d).size !== statSync(dst).size) {
      copyFileSync(dst, d);
      console.log('  已同步到 dev 副本：', f.name);
    }
  }
}
