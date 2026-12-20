#!/usr/bin/env node
// 실물 참고 사진 받기 — 교사의 허락을 받은 이미지 파일만 <수업 폴더>/refs/에 내려받고 출처를 기록한다.
//
//   node scripts/fetch-ref.mjs <lesson.json 또는 수업 폴더> <이미지 URL> --as <파일이름> [--page <제품·도움말 페이지 URL>] --check
//   node scripts/fetch-ref.mjs <lesson.json 또는 수업 폴더> <이미지 URL> --as <파일이름> [--page <페이지 URL>]
//
// --check: 내려받지 않고 리디렉션을 따라간 최종 주소·형식·크기만 알려 준다. 교사에게 "무엇을, 어디서,
//          얼마나" 받을지 물을 때 이 출력을 그대로 쓴다(SKILL.md "참고 사진이 필요할 때").
// --check 없이 실행하면 실제로 내려받는다. 교사가 대화에서 그 파일을 받아도 된다고 답한 뒤에만 실행한다 —
// 이 스크립트는 허락 여부를 알 수 없으므로 그 판단은 실행하는 쪽의 몫이다.
//
// 받은 파일은 이미지 서명(png·jpg·webp)과 크기 상한을 검사하고, refs/sources.json에 원래 주소·페이지·
// 받은 시각·sha256을 남긴다. 슬라이드 캡션의 출처 표기와 나중의 저작권 확인에 쓴다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MAX_BYTES = 15 * 1024 * 1024;
const EXT_BY_TYPE = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' };

function usage(msg) {
  if (msg) console.error(msg);
  console.error('사용법: node scripts/fetch-ref.mjs <lesson.json|수업 폴더> <이미지 URL> --as <파일이름> [--page <페이지 URL>] [--check]');
  process.exit(2);
}

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };
const flags = new Set(args.filter(a => a.startsWith('--')));
const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--as', '--page'].includes(args[i - 1])));
const [target, url] = positional;
if (!target || !url) usage();
if (!/^https:\/\//i.test(url)) usage('https 주소만 받습니다.');
const page = opt('page');
const check = flags.has('--check');

const lessonDir = fs.existsSync(target) && fs.statSync(target).isDirectory() ? target : path.dirname(target);
if (!fs.existsSync(lessonDir)) usage(`수업 폴더가 없습니다: ${lessonDir}`);
const refsDir = path.join(lessonDir, 'refs');

let name = opt('as');
if (!name) usage('--as <파일이름>이 필요합니다(예: pasco-ps3212-current.png).');
if (name !== path.basename(name) || name.startsWith('.')) usage('--as에는 폴더 없이 파일 이름만 씁니다.');

const signature = buf => {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
};

if (check) {
  let res = await fetch(url, { method: 'HEAD', redirect: 'follow' });
  if (!res.ok) res = await fetch(url, { method: 'GET', redirect: 'follow', headers: { Range: 'bytes=0-0' } });
  const type = (res.headers.get('content-type') || '').split(';')[0].trim();
  const len = Number(res.headers.get('content-length')) || null;
  const total = Number((res.headers.get('content-range') || '').split('/')[1]) || len;
  console.log(JSON.stringify({
    file: path.join('refs', name), url, finalUrl: res.url, page, status: res.status, type,
    bytes: total, size: total ? `${(total / 1024).toFixed(1)} KB` : '알 수 없음',
    ok: res.ok && !!EXT_BY_TYPE[type],
  }, null, 2));
  process.exit(res.ok && EXT_BY_TYPE[type] ? 0 : 1);
}

const res = await fetch(url, { redirect: 'follow' });
if (!res.ok) { console.error(`받기 실패: HTTP ${res.status} ${res.url}`); process.exit(1); }
const buf = Buffer.from(await res.arrayBuffer());
if (buf.length > MAX_BYTES) { console.error(`파일이 너무 큽니다(${buf.length} bytes, 상한 ${MAX_BYTES}).`); process.exit(1); }
const type = signature(buf);
if (!type) { console.error('png·jpg·webp 이미지가 아닙니다 — 저장하지 않았습니다.'); process.exit(1); }
if (path.extname(name).toLowerCase() !== EXT_BY_TYPE[type] && !(type === 'image/jpeg' && /\.jpe?g$/i.test(name)))
  name = name.replace(/\.[^.]*$/, '') + EXT_BY_TYPE[type];

fs.mkdirSync(refsDir, { recursive: true });
const file = path.join(refsDir, name);
if (fs.existsSync(file)) { console.error(`이미 있습니다: ${file} — 다른 이름을 쓰거나 지운 뒤 다시 받으세요.`); process.exit(1); }
fs.writeFileSync(file, buf);

const ledgerPath = path.join(refsDir, 'sources.json');
const ledger = fs.existsSync(ledgerPath) ? JSON.parse(fs.readFileSync(ledgerPath, 'utf8')) : [];
ledger.push({
  file: name, url, finalUrl: res.url, page, type, bytes: buf.length,
  sha256: crypto.createHash('sha256').update(buf).digest('hex'), fetchedAt: new Date().toISOString(),
});
fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + '\n');
console.log(`저장: ${path.join('refs', name)} (${(buf.length / 1024).toFixed(1)} KB, ${type}) — 출처는 refs/sources.json에 기록했습니다.`);
