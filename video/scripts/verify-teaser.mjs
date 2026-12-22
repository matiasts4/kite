import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const VIDEO_ROOT = path.resolve(__dirname, '..');
const COMPOSITOR = path.join(VIDEO_ROOT, 'node_modules', '@remotion', 'compositor-win32-x64-msvc');
const FFPROBE = path.join(COMPOSITOR, 'ffprobe.exe');
const FFMPEG = path.join(COMPOSITOR, 'ffmpeg.exe');

const mp4Path = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(VIDEO_ROOT, 'out', 'spots', 'KiteTeaser01.mp4');
const outDir = process.argv[3]
  ? path.resolve(process.argv[3])
  : path.join(VIDEO_ROOT, 'out', 'qa', 'teaser01');
const frames = (process.argv[4] ?? '8,14,32,50,68,126,240,380,550,599')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isFinite(n) && n >= 0);

fs.mkdirSync(outDir, { recursive: true });

const probe = JSON.parse(
  execFileSync(FFPROBE, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', mp4Path], {
    windowsHide: true,
    encoding: 'utf8',
  }),
);
const vs = probe.streams.find((s) => s.codec_type === 'video');
const as = probe.streams.find((s) => s.codec_type === 'audio');
console.log(
  'VIDEO:',
  JSON.stringify({
    codec: vs?.codec_name,
    width: vs?.width,
    height: vs?.height,
    r_frame_rate: vs?.r_frame_rate,
    nb_frames: vs?.nb_frames,
    pix_fmt: vs?.pix_fmt,
    color_space: vs?.color_space,
    duration: vs?.duration,
  }),
);
console.log(
  'AUDIO:',
  JSON.stringify({
    codec: as?.codec_name,
    sample_rate: as?.sample_rate,
    channels: as?.channels,
    bit_rate: as?.bit_rate,
    duration: as?.duration,
  }),
);
console.log(
  'FORMAT:',
  JSON.stringify({
    sizeBytes: Number(probe.format?.size ?? 0),
    duration: probe.format?.duration,
  }),
);

const loudRes = spawnSync(
  FFMPEG,
  ['-hide_banner', '-nostats', '-y', '-i', mp4Path, '-vn', '-af', 'loudnorm=I=-14.0:TP=-1.0:LRA=11:print_format=json', '-f', 'null', '-'],
  { windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
);
const jm = (loudRes.stderr ?? '').match(/\{[\s\S]*?"input_i"[\s\S]*?\}/);
if (jm) {
  const m = JSON.parse(jm[0]);
  console.log('LOUDNORM:', JSON.stringify({ input_i: m.input_i, input_tp: m.input_tp, input_lra: m.input_lra }));
} else {
  console.log('LOUDNORM: PARSE_FAIL');
}

const tmpWav = path.join(outDir, '_pcm_check.wav');
execFileSync(FFMPEG, ['-hide_banner', '-y', '-i', mp4Path, '-vn', '-c:a', 'pcm_s24le', tmpWav], {
  windowsHide: true,
});
const buf = fs.readFileSync(tmpWav);
let pos = 12;
let dOff = 44;
let dSize = buf.length - 44;
while (pos + 8 <= buf.length) {
  const id = buf.toString('ascii', pos, pos + 4);
  const sz = buf.readUInt32LE(pos + 4);
  if (id === 'data') {
    dOff = pos + 8;
    dSize = Math.min(sz, buf.length - dOff);
    break;
  }
  pos += 8 + sz + (sz & 1);
}
let maxAbs = 0;
let clipped = 0;
const totalSamples = Math.floor(dSize / 3);
for (let i = 0; i < totalSamples; i += 1) {
  const v = buf.readIntLE(dOff + i * 3, 3) / 8388608;
  const a = Math.abs(v);
  if (a > maxAbs) maxAbs = a;
  if (a >= 0.999) clipped += 1;
}
fs.unlinkSync(tmpWav);
console.log(
  'PCM24:',
  JSON.stringify({
    totalSamples,
    peakDbfs: (20 * Math.log10(Math.max(1e-12, maxAbs))).toFixed(2),
    clippedSamples: clipped,
  }),
);

for (const f of frames) {
  const t = (f / 60).toFixed(4);
  const pngOut = path.join(outDir, `f${f}.png`);
  execFileSync(FFMPEG, ['-hide_banner', '-y', '-i', mp4Path, '-ss', t, '-frames:v', '1', pngOut], {
    windowsHide: true,
    stdio: 'ignore',
  });
}
console.log('SPOT_FRAMES:', JSON.stringify(frames.map((f) => path.join(outDir, `f${f}.png`))));
