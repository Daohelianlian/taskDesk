import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import COS from 'cos-nodejs-sdk-v5';

const Bucket = 'web-j-1306092557';
const Region = 'ap-shanghai';
const Prefix = 'taskdesk/';
const Marker = Prefix + '.taskdesk-release.json';
const MarkerBody = '{"app":"taskdesk","path":"/taskdesk/"}';
const directory = resolve('web');

async function credentials() {
  if (!process.argv.includes('--stdin')) {
    try {
      loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    return { id: process.env.TASKDESK_COS_SECRET_ID, key: process.env.TASKDESK_COS_SECRET_KEY };
  }
  process.stdout.write('等待通过标准输入提交 COS 凭证（输入已隐藏）\n');
  process.stdin.setRawMode?.(true);
  return new Promise((resolve, reject) => {
    let buffer = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', function read(chunk) {
      buffer += chunk;
      if (!/[\n\r]/.test(buffer)) return;
      process.stdin.off('data', read);
      process.stdin.setRawMode?.(false);
      process.stdin.pause();
      try { resolve(JSON.parse(buffer.trim())); }
      catch { reject(new Error('COS 凭证输入格式有误')); }
    });
  });
}

async function files(path) {
  const entries = await readdir(path, { withFileTypes: true });
  const groups = await Promise.all(entries.map(entry => {
    const fullPath = join(path, entry.name);
    if (entry.isDirectory()) return files(fullPath);
    return entry.isFile() ? [fullPath] : [];
  }));
  return groups.flat();
}

const contentTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.jpg': 'image/jpeg',
};

try {
  const { id, key } = await credentials();
  if (!id || !key) throw new Error('缺少 TASKDESK_COS_SECRET_ID 或 TASKDESK_COS_SECRET_KEY');
  const cos = new COS({ SecretId: id.trim(), SecretKey: key.trim() });
  const existing = await cos.getBucket({ Bucket, Region, Prefix, MaxKeys: 25 });
  if (existing.Contents?.length) {
    const marker = await cos.getObject({ Bucket, Region, Key: Marker }).catch(error => {
      if (error.statusCode === 404) return null;
      throw error;
    });
    if (marker?.Body?.toString() !== MarkerBody) {
      throw new Error('目标前缀已含有对象且未识别为 TaskDesk，请确认归属');
    }
  }
  console.log('COS 前缀已确认：' + Bucket + '/' + Prefix);
  if (!process.argv.includes('--check')) {
    if (!existing.Contents?.length) {
      await cos.putObject({
        Bucket, Region, Key: Marker, ContentType: 'application/json',
        Body: MarkerBody, CacheControl: 'no-cache',
      });
    }
    const release = createHash('sha256');
    const objects = [];
    for (const path of (await files(directory)).sort()) {
      const ContentType = contentTypes[extname(path)];
      if (!ContentType) throw new Error('不能发布未知静态文件：' + relative(directory, path));
      const Key = Prefix + relative(directory, path).replaceAll('\\', '/');
      const bytes = await readFile(path);
      release.update(Key).update('\0').update(String(bytes.length)).update('\0').update(bytes);
      objects.push({ Key, ContentType, bytes });
    }
    const version = release.digest('hex').slice(0, 20);
    const index = Prefix + 'index.html';
    for (const { Key, ContentType, bytes } of objects.sort((a, b) => Number(a.Key === index) - Number(b.Key === index))) {
      const Body = Key === index ? Buffer.from(bytes.toString('utf8').replaceAll('__TASKDESK_RELEASE__', version)) : bytes;
      await cos.putObject({
        Bucket, Region, Key, ContentType, CacheControl: 'no-cache',
        Body, ContentLength: Body.length,
      });
      console.log('已上传 ' + Key);
    }
    await cos.putObject({ Bucket, Region, Key: Prefix + 'version.json', ContentType: 'application/json',
      CacheControl: 'no-store', Body: JSON.stringify({ version }) });
    console.log('前端版本 ' + version);
    console.log('https://web-j.escnsoft.com/taskdesk/#/');
  }
} catch (error) {
  if (error.statusCode || error.code) console.error('COS 发布失败：' + (error.code || error.statusCode));
  else console.error(error.message);
  process.exitCode = 1;
}
