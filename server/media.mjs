import { randomUUID } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import multer from 'multer';
import qiniu from 'qiniu';
import { rateLimit } from 'express-rate-limit';
import { publicQiniuStorage } from './qiniu-public.mjs';

const limit = 15 * 1024 * 1024;
const accepted = /^(image\/(jpeg|png|webp|heic|heif|gif)|audio\/(webm|mp4|mpeg|ogg|aac|wav|x-wav|x-m4a|3gpp)|video\/(mp4|quicktime|webm|3gpp))$/;
const audioFormats = {
  'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg', 'audio/aac': 'aac', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
};
const removeLocal = file => unlink(file.path).catch(() => {});

function qiniuStorage(env) {
  const { TASKDESK_QINIU_ACCESS_KEY: access, TASKDESK_QINIU_SECRET_KEY: secret,
    TASKDESK_QINIU_BUCKET: bucket, TASKDESK_QINIU_DOMAIN: domain } = env;
  if (!access || !secret || !bucket || !domain) throw new Error('七牛附件缺少服务端配置');
  const url = new URL(domain);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('TASKDESK_QINIU_DOMAIN 必须是七牛私有空间的 HTTPS 下载域名');
  }
  const mac = new qiniu.auth.digest.Mac(access, secret);
  const config = new qiniu.conf.Config({ useHttpsDomain: true });
  const uploader = new qiniu.form_up.FormUploader(config);
  const manager = new qiniu.rs.BucketManager(mac, config);
  let privateUntil = 0;
  let checking;
  return {
    async confirmPrivate() {
      if (Date.now() < privateUntil) return;
      checking ??= manager.getBucketInfo(bucket).then(({ data, resp }) => {
        if (resp.statusCode !== 200 || data.private !== 1) throw new Error('七牛空间状态有误');
        privateUntil = Date.now() + 60_000;
      }).catch(() => {
        throw Object.assign(new Error('七牛附件空间暂不可用，请联系管理员核对私有空间配置'), { status: 503, public: true });
      }).finally(() => { checking = undefined; });
      await checking;
    },
    async put(file) {
      const key = 'taskdesk/attachments/' + file.filename;
      const policy = new qiniu.rs.PutPolicy({ scope: bucket + ':' + key, insertOnly: 1, fsizeLimit: limit, expires: 300 });
      const extra = new qiniu.form_up.PutExtra();
      extra.mimeType = file.mimetype;
      const { resp } = await uploader.putFile(policy.uploadToken(mac), key, file.path, extra);
      if (resp.statusCode !== 200) throw new Error('七牛附件上传失败');
      return key;
    },
    async remove(key) {
      const { resp } = await manager.delete(bucket, key);
      if (![200, 612].includes(resp.statusCode)) console.warn('七牛附件清理失败', resp.statusCode);
    },
    url(key, preview) {
      const deadline = Math.floor(Date.now() / 1000) + 300;
      return manager.privateDownloadUrl(url.origin, key + (preview ? '?imageView2/2/w/720' : ''), deadline);
    },
  };
}

export function createMedia(env, directory) {
  const kind = env.TASKDESK_ATTACHMENT_STORE || 'local';
  if (!['local', 'qiniu', 'qiniu-public'].includes(kind)) {
    throw new Error('TASKDESK_ATTACHMENT_STORE 必须为 local、qiniu 或 qiniu-public');
  }
  const remote = kind === 'qiniu-public' ? publicQiniuStorage(env) :
    kind === 'qiniu' ? qiniuStorage(env) : undefined;
  const upload = multer({
    defParamCharset: 'utf8',
    storage: multer.diskStorage({
      destination: directory,
      filename: (req, file, done) => done(null, randomUUID()),
    }),
    limits: { fileSize: limit, files: 3, fields: 8, fieldSize: 12 * 1024 },
    fileFilter: (req, file, done) => accepted.test(file.mimetype)
      ? done(null, true) : done(new Error('不支持该图片、音频或视频格式')),
  });
  return {
    kind,
    upload: upload.array('files', 3),
    async commit(req) {
      const files = req.files || [];
      if (remote && files.length) {
        await remote.confirmPrivate?.();
        const results = await Promise.allSettled(files.map(async file => {
          file.remoteKey = await remote.put(file);
          await removeLocal(file);
        }));
        const failed = results.find(result => result.status === 'rejected');
        if (failed) {
          if (failed.reason?.public) throw failed.reason;
          throw Object.assign(new Error('附件上传失败，请重试'), { status: 502 });
        }
      }
      return files.map(file => ({
        id: file.filename, name: file.originalname.trim().slice(0, 120), type: file.mimetype, size: file.size,
        ...(file.remoteKey ? { key: file.remoteKey } : {}),
        ...(file.remoteKey && kind === 'qiniu-public' ? { storage: kind } : {}),
      }));
    },
    async discard(req) {
      await Promise.allSettled((req.files || []).map(async file => {
        await removeLocal(file);
        if (file.remoteKey) await remote?.remove?.(file.remoteKey);
      }));
    },
    async deliver(file, req, res) {
      if (file.key) {
        // 七牛签名模式的记录省略 storage 字段，磁盘附件省略 key。
        const storedKind = file.storage === 'qiniu-public' ? 'qiniu-public' : 'qiniu';
        if (!remote || kind !== storedKind) return res.status(503).json({ error: '附件存储暂时不可用' });
        await remote.confirmPrivate?.();
        const preview = req.query.preview === '1' && /^image\/(jpeg|png|webp)$/.test(file.type);
        return res.json({ url: remote.url(file.key, preview), type: file.type });
      }
      res.set('Content-Type', file.type).sendFile(file.id, { root: directory, cacheControl: false });
    },
  };
}

export function describeTitle(description) {
  const cleaned = description.replace(/^(麻烦|请帮忙|请|然后|那个)[，、\s]*/u, '').trim();
  const first = cleaned.split(/[。！？；\n]/u)[0].replace(/[，、：,.\s]+$/u, '');
  return Array.from(first || cleaned).slice(0, 32).join('');
}

export function installTranscription(api, env, directory) {
  const endpoint = env.TASKDESK_DASHSCOPE_ENDPOINT;
  const key = env.TASKDESK_DASHSCOPE_API_KEY;
  const enabled = Boolean(endpoint && key);
  const receive = multer({
    dest: directory, limits: { fileSize: limit, files: 1, fields: 0, parts: 2 },
    fileFilter: (req, file, done) => Object.hasOwn(audioFormats, file.mimetype)
      ? done(null, true) : done(new Error('不支持该图片、音频或视频格式')),
  }).single('audio');
  api.post('/asr', rateLimit({
    windowMs: 60_000, limit: 12, keyGenerator: req => req.person.id,
    message: { error: '录音转写太频繁，请稍后重试' },
  }), (req, res, next) => enabled ? next() : res.status(503).json({ error: '语音转写暂未配置，录音仍可附在任务里' }),
  receive, async (req, res) => {
    const file = req.file;
    if (!file) return res.status(400).json({ error: '请上传录音' });
    try {
      const audio = await readFile(file.path);
      const response = await fetch(endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'X-DashScope-SSE': 'disable' },
        body: JSON.stringify({
          model: 'qwen-audio-3.1-asr-flash',
          input: { messages: [{ role: 'user', content: [{ type: 'input_audio',
            input_audio: { data: 'data:' + file.mimetype + ';base64,' + audio.toString('base64') },
          }] }] },
          parameters: { format: audioFormats[file.mimetype] },
        }),
      });
      if (!response.ok) {
        console.warn('百炼转写响应失败', response.status);
        return res.status(502).json({ error: '语音转写失败，录音已保留' });
      }
      const payload = await response.json();
      const output = payload.output?.text;
      const text = typeof output === 'string' ? output.trim().slice(0, 2000) : '';
      if (!text) return res.status(422).json({ error: '未识别到文字，录音已保留' });
      res.json({ text, title: describeTitle(text) });
    } catch (error) {
      console.warn('百炼转写请求失败', error.name);
      res.status(502).json({ error: '语音转写暂时不可用，录音已保留' });
    } finally {
      await removeLocal(file);
    }
  });
  return enabled;
}
