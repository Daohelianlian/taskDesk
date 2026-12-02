import { execFile } from 'node:child_process';
import { openAsBlob } from 'node:fs';
import { stat, unlink } from 'node:fs/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const prefix = 'taskdesk/attachments/';
const limit = 15 * 1024 * 1024;
const extensions = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic',
  'image/heif': '.heif', 'image/gif': '.gif', 'audio/mpeg': '.mp3', 'video/mp4': '.mp4',
};
const inputFormats = {
  'audio/webm': 'matroska', 'audio/mp4': 'mov', 'audio/x-m4a': 'mov', 'audio/ogg': 'ogg',
  'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/3gpp': 'mov',
  'video/quicktime': 'mov', 'video/webm': 'matroska', 'video/3gpp': 'mov',
};
const failure = (status, message) => Object.assign(new Error(message), { status, public: true });
const remove = path => unlink(path).catch(() => {});

function httpsUrl(value, name) {
  let url;
  try { url = new URL(value); } catch {}
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error(name + ' 必须是 HTTPS 地址');
  }
  return url;
}

async function normalize(file, ffmpeg) {
  const inputFormat = inputFormats[file.mimetype];
  if (!inputFormat) return file;
  const audio = file.mimetype.startsWith('audio/');
  const suffix = audio ? '.mp3' : '.mp4';
  const output = file.path + suffix;
  const input = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-protocol_whitelist', 'file,pipe',
    '-threads', '2', '-f', inputFormat, '-i', file.path];
  const convert = args => run(ffmpeg, [...input, ...args, output], { timeout: 45_000, windowsHide: true });
  const tracks = ['-map', '0:v:0', '-map', '0:a:0?', '-movflags', '+faststart'];
  try {
    if (audio) {
      await convert(['-map', '0:a:0', '-c:a', 'libmp3lame', '-q:a', '3']);
    } else {
      const encode = () => convert([...tracks, '-c:v', 'libx264', '-threads', '2', '-preset', 'fast', '-crf', '20',
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k']);
      if (inputFormat === 'mov') {
        // MOV 优先复用音视频轨道，只有封装失败时才重新编码。
        try { await convert([...tracks, '-c', 'copy']); }
        catch (error) { if (error.code === 'ENOENT') throw error; await encode(); }
      } else {
        await encode();
      }
    }
    const { size } = await stat(output);
    if (size > limit) throw failure(413, '转换后的附件超过 15 MB，请缩短视频或录音');
    const stem = file.originalname.replace(/\.[^.]+$/, '') || '附件';
    return { ...file, path: output, size, originalname: stem + suffix, mimetype: audio ? 'audio/mpeg' : 'video/mp4' };
  } catch (error) {
    await remove(output);
    if (error.public) throw error;
    if (error.code === 'ENOENT') throw failure(503, '本机尚未配置 FFmpeg，请先使用 MP3 或 MP4 附件');
    throw failure(422, '音视频转换失败，请重新录制或上传 MP3、MP4 文件');
  }
}

export function publicQiniuStorage(env) {
  const tokenUrl = httpsUrl(env.TASKDESK_QINIU_TOKEN_URL, 'TASKDESK_QINIU_TOKEN_URL');
  const uploadUrl = httpsUrl(env.TASKDESK_QINIU_UPLOAD_URL, 'TASKDESK_QINIU_UPLOAD_URL');
  const domain = httpsUrl(env.TASKDESK_QINIU_DOMAIN, 'TASKDESK_QINIU_DOMAIN');
  const password = env.TASKDESK_QINIU_TOKEN_PASSWORD;
  const bucket = env.TASKDESK_QINIU_BUCKET;
  const ffmpeg = env.TASKDESK_FFMPEG_PATH || 'ffmpeg';
  if (!bucket || !password || domain.pathname !== '/' || domain.search) {
    throw new Error('七牛令牌模式需要目标桶、令牌口令和 HTTPS 读取域名');
  }

  let pending;
  let cached;
  async function requestToken() {
    try {
      const response = await fetch(tokenUrl, {
        method: 'POST', body: new URLSearchParams({ pwd: password }),
        headers: { 'Escn-Language': '%E4%B8%AD%E6%96%87' }, redirect: 'error', signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const { status, data } = await response.json();
      if (status !== 'success' || typeof data !== 'string') throw new Error('令牌缺失');
      // 共享令牌以桶为范围，对象前缀由下方上传逻辑固定。
      const policy = JSON.parse(Buffer.from(data.split(':').at(-1), 'base64url').toString('utf8'));
      if (policy.scope !== bucket || policy.forceSaveKey || policy.saveKey) throw new Error('上传策略与 TaskDesk 目录不匹配');
      const expires = Math.min(Date.now() + 60_000, Number(policy.deadline) * 1000 - 30_000);
      cached = { token: data, expires };
      return data;
    } catch {
      throw failure(502, '获取七牛上传令牌失败，请核对令牌配置和目标桶');
    }
  }
  function token() {
    if (cached?.expires > Date.now()) return Promise.resolve(cached.token);
    pending ??= requestToken().finally(() => { pending = undefined; });
    return pending;
  }

  return {
    async put(file) {
      if (!/^[a-f0-9-]{36}$/.test(file.filename)) throw failure(400, '附件标识格式有误');
      const prepared = await normalize(file, ffmpeg);
      try {
        const suffix = extensions[prepared.mimetype];
        if (!suffix) throw failure(400, '七牛暂不支持该附件格式');
        const name = file.filename + suffix;
        const key = prefix + name;
        const body = new FormData();
        body.append('key', key);
        body.append('token', await token());
        body.append('file', await openAsBlob(prepared.path, { type: prepared.mimetype }), name);
        const response = await fetch(uploadUrl, {
          method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(30_000),
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw failure(502, '七牛上传失败（HTTP ' + response.status + '）');
        }
        const result = await response.json();
        if (result?.key !== key) throw failure(502, '七牛返回的对象路径与 TaskDesk 附件路径不一致');
        file.originalname = prepared.originalname;
        file.mimetype = prepared.mimetype;
        file.size = prepared.size;
        return key;
      } finally {
        if (prepared !== file) await remove(prepared.path);
      }
    },
    url(key, preview) {
      if (!key.startsWith(prefix)) throw failure(400, '附件路径无效');
      const path = key.split('/').map(encodeURIComponent).join('/');
      return domain.origin + '/' + path + (preview ? '?imageView2/2/w/720' : '');
    },
  };
}
