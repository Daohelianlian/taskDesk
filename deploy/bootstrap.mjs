import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import mysql from 'mysql2/promise';
import webpush from 'web-push';

const root = '/data/app/taskdesk';
const target = resolve(root, '.env');
try {
  await readFile(target, 'utf8');
  console.log('复用 TaskDesk 自身配置');
  process.exit(0);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
process.loadEnvFile('/data/app/airpa-erp-api/.env');
const host = process.env.MYSQL_HOST || '127.0.0.1';
const port = Number(process.env.MYSQL_PORT || 3306);
const user = process.env.MYSQL_USER;
const password = process.env.MYSQL_PASSWORD;
if (!user || !password || !['127.0.0.1', 'localhost'].includes(host)) {
  throw new Error('缺少本机 MySQL 初始化连接');
}
const connection = await mysql.createConnection({ host, port, user, password });
try {
  await connection.query('CREATE DATABASE IF NOT EXISTS taskdesk DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci');
} finally {
  await connection.end();
}
const vapid = webpush.generateVAPIDKeys();
const env = {
  TASKDESK_STORE: 'mysql',
  TASKDESK_PORT: '3412',
  TASKDESK_DATA_DIR: root + '/data',
  TASKDESK_FRONTEND_ORIGIN: 'https://web-j.escnsoft.com',
  TASKDESK_MYSQL_HOST: host, TASKDESK_MYSQL_PORT: String(port),
  TASKDESK_MYSQL_USER: user, TASKDESK_MYSQL_PASSWORD: password,
  TASKDESK_VAPID_PUBLIC: vapid.publicKey, TASKDESK_VAPID_PRIVATE: vapid.privateKey,
};
const contents = Object.entries(env).map(([key, value]) => {
  if (/[\n\r]/.test(value)) throw new Error('不支持多行环境变量');
  if (!value.includes("'")) return key + "='" + value + "'";
  if (!value.includes('"')) return key + '="' + value + '"';
  if (!value.includes('`')) return key + '=`' + value + '`';
  throw new Error('无法安全写入环境变量 ' + key);
}).join('\n') + '\n';
await writeFile(target, contents, { mode: 0o600, flag: 'wx' });
console.log('MySQL taskdesk 库及服务配置已就绪');
