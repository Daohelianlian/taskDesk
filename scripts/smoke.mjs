import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import qiniu from 'qiniu';
import webpush from 'web-push';
import { createMedia } from '../server/media.mjs';
import { createPush, taskNotice } from '../server/push.mjs';
import { optimizeImage } from '../web/lossless.js';
import { readUpdates } from '../web/task-stream.js';

const root = new URL('../', import.meta.url);
const directory = await mkdtemp(join(tmpdir(), 'taskdesk-smoke-'));
const phones = { admin: 'admin', owner: '13900001001', lead: '13900001002', lin: '13900001003', zhou: '13900001004' };
const password = '246810';
const adminInitial = 'boot2026';
const device = randomUUID();
const demoAssignee = { id: 'designer', name: '小林', role: 'employee', group: '羽绒组', active: false, revision: 2 };
const archiveDate = index => new Date(Date.now() - 86400000 - index * 1000).toISOString();
const recentTrash = Array.from({ length: 101 }, (_, index) => ({
  id: `archived-${index}`, title: '回收站测试任务', assignee: demoAssignee.id, creator: 'owner', reviewer: 'owner',
  status: 'done', version: 2, updatedAt: archiveDate(index), deletedAt: archiveDate(index), attachments: [], events: [],
}));
const oldTrash = { ...recentTrash[0], id: 'archived-old', deletedAt: new Date(Date.now() - 120 * 86400000).toISOString() };
await writeFile(join(directory, 'store.json'), JSON.stringify({
  tasks: Object.fromEntries([...recentTrash, oldTrash].map(task => [task.id, task])),
  accounts: { [demoAssignee.id]: { ...demoAssignee, deletedAt: archiveDate(0) } },
}));
let lastAsr;
let asrCalls = 0;
const asr = createServer(async (req, res) => {
  const parts = [];
  for await (const chunk of req) parts.push(chunk);
  lastAsr = { auth: req.headers.authorization, ...JSON.parse(Buffer.concat(parts)) };
  asrCalls++;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ output: { text: '绿色羽绒服袖口收窄。改完请拍图。' } }));
});
asr.listen(0, '127.0.0.1');
await once(asr, 'listening');
const vapid = webpush.generateVAPIDKeys();
const capturePush = `import webpush from ${JSON.stringify(import.meta.resolve('web-push'))};
webpush.sendNotification = async (_subscription, payload) => process.send(JSON.parse(payload));`;
const child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(capturePush), 'server/main.mjs'], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  env: {
    ...process.env, TASKDESK_PORT: '0', TASKDESK_STORE: 'file', TASKDESK_DATA_DIR: directory,
    TASKDESK_ENABLE_DEMO: '0', TASKDESK_ATTACHMENT_STORE: 'local',
    TASKDESK_INITIAL_ADMIN_PASSWORD: adminInitial,
    TASKDESK_INITIAL_OWNER_PHONE: '', TASKDESK_INITIAL_OWNER_PASSWORD: '',
    TASKDESK_INITIAL_LEAD_PHONE: '', TASKDESK_INITIAL_LEAD_PASSWORD: '',
    TASKDESK_DASHSCOPE_ENDPOINT: `http://127.0.0.1:${asr.address().port}/asr`,
    TASKDESK_DASHSCOPE_API_KEY: 'mock-only', TASKDESK_VAPID_PUBLIC: vapid.publicKey, TASKDESK_VAPID_PRIVATE: vapid.privateKey,
  },
});
const notices = [];
child.on('message', notice => notices.push(notice));
let base;
const sessions = new Map();
async function request(path, { person, token = sessions.get(person)?.token, method = 'GET', body, status = 200, userAgent } = {}) {
  const headers = new Headers();
  if (token) headers.set('Authorization', 'Bearer ' + token);
  if (userAgent) headers.set('User-Agent', userAgent);
  if (body && !(body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(body);
  }
  const response = await fetch(base + path, { method, body, headers, signal: AbortSignal.timeout(8000) });
  if (response.status !== status) assert.fail(`${path} HTTP ${response.status}，预期 ${status}。${(await response.text()).slice(0, 180)}`);
  if (response.headers.get('content-type')?.includes('application/json')) return response.json();
  if (response.status === 200) return Buffer.from(await response.arrayBuffer());
}
const post = (path, person, body, status = 200) => request(path, { person, method: 'POST', body, status });
const subscriptionFor = device => ({ endpoint: 'https://web.push.apple.com/smoke-' + device,
  keys: { p256dh: 'a'.repeat(87), auth: 'a'.repeat(22) } });
async function verifyTaskNotice(taskId, version, recipient, title, body) {
  const eventId = `${taskId}-${version}`;
  const signal = AbortSignal.timeout(5000);
  let notice;
  while (!(notice = notices.find(item => item.eventId === eventId))) {
    await once(child, 'message', { signal });
  }
  const { person, binding } = sessions.get(recipient);
  assert.deepEqual([notice.person, notice.binding, notice.taskId, notice.title, notice.body],
    [person.id, binding, taskId, title, body]);
}
const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
async function login(person, secret = password, currentDevice = randomUUID(), userAgent, ipad = false) {
  const value = await request('/session', { method: 'POST', userAgent, body: { phone: phones[person], password: secret, device: currentDevice, ipad } });
  sessions.set(person, value);
  return value;
}
async function firstLogin(person, initial = phones[person], newPassword = password) {
  const start = await login(person, initial);
  assert.equal(start.person.mustChange, true);
  assert.deepEqual((await request('/board', { person })).tasks, []);
  const tooShort = await post('/session/password', person, { password: '12345' }, 400);
  assert.equal(tooShort.error, '新密码至少需要 6 个字符');
  const ready = await post('/session/password', person, { password: newPassword });
  await request('/board', { token: start.token, status: 401 });
  sessions.set(person, ready);
  assert.equal(ready.person.mustChange, false);
  assert.equal((await request('/board', { person })).person.id, ready.person.id);
  return ready.person.id;
}
const form = data => {
  const result = new FormData();
  for (const [key, value] of Object.entries(data)) result.set(key, value);
  return result;
};

try {
  base = await new Promise((resolve, reject) => {
    let output = '';
    child.stdout.on('data', chunk => {
      output += chunk;
      const port = /127\.0\.0\.1:(\d+)/.exec(output)?.[1];
      if (port) resolve(`http://127.0.0.1:${port}/taskdesk-api`);
    });
    child.stderr.on('data', chunk => process.stderr.write(chunk));
    child.once('error', reject);
    child.once('exit', code => reject(new Error('TaskDesk 启动失败，退出码 ' + code)));
  });
  assert.equal((await request('/health')).asr, true);
  await request('/board', { status: 401 });
  await post('/session/password', undefined, { password }, 401);
  const longPassword = 'a'.repeat(32 * 1024 - 48);
  assert.equal(await firstLogin('admin', adminInitial, longPassword), 'admin');
  await login('admin', longPassword);
  assert.equal(sessions.get('admin').person.superAdmin, true);
  assert.deepEqual((await request('/accounts', { person: 'admin' })).roles.map(role => role.id), ['owner', 'lead']);
  await post('/accounts', 'admin', { role: 'owner', name: '老板娘', phone: phones.owner }, 201);
  await post('/accounts', 'admin', { role: 'lead', name: '设计负责人', phone: phones.lead }, 201);
  assert.equal((await request('/accounts', { person: 'admin' })).roles.length, 0);
  await firstLogin('owner');
  const missingCurrent = await post('/session/password', 'owner', { password }, 400);
  assert.equal(missingCurrent.error, '当前密码有误');
  await firstLogin('lead');
  await post('/accounts', 'owner', { role: 'lead', name: '另一个负责人', phone: '13900001005' }, 403);
  assert.deepEqual((await request('/accounts', { person: 'owner' })).groups, []);
  await post('/accounts', 'owner', { name: '小林', group: '设计 Lab', phone: phones.lin }, 201);
  const reused = await post('/accounts', 'lead', { name: '小周', group: '　设计 ＬＡＢ　', phone: phones.zhou }, 201);
  assert.equal(reused.person.group, '设计 Lab');
  assert.deepEqual((await request('/accounts', { person: 'lead' })).groups, ['设计 Lab']);
  await post('/accounts', 'owner', { name: '同名员工', group: '针织组', phone: phones.lin }, 409);
  const lin = await firstLogin('lin', phones.lin, phones.lin);
  assert.equal((await login('lin', phones.lin)).person.mustChange, false);
  const zhou = await firstLogin('zhou');
  await request('/accounts', { person: 'lin', status: 403 });
  await post('/accounts/' + zhou, 'lead', { kind: 'edit', name: '小周', phone: phones.zhou, group: '针织组' });
  assert.equal((await request('/accounts', { person: 'owner' })).people.find(person => person.id === zhou).group, '针织组');
  assert.deepEqual(new Set((await request('/board', { person: 'lead' })).groups), new Set(['设计 Lab', '针织组']));

  for (const recipient of ['owner', 'lead', 'lin']) {
    await post('/push/subscribe', recipient, subscriptionFor(recipient), 204);
  }

  const picture = await readFile(new URL('web/icons/taskdesk-192.png', root));
  const create = form({ id: randomUUID(), description: '绿色羽绒服袖口收窄。\n  拍照交稿。', assignee: lin });
  create.append('files', new Blob([picture], { type: 'image/png' }), '样衣.png');
  const { task } = await post('/tasks', 'owner', create, 201);
  assert.equal(task.title, '绿色羽绒服袖口收窄');
  assert.equal(task.reviewer, 'owner');
  await verifyTaskNotice(task.id, 1, 'lin', task.title, '绿色羽绒服袖口收窄。 拍照交稿。');
  assert.equal((await post('/tasks', 'owner', create)).task.id, task.id);
  const { task: other } = await post('/tasks', 'lead', form({ description: '短款羽绒服初稿', assignee: lin }), 201);
  const fileUrl = '/tasks/' + task.id + '/files/' + task.attachments[0].id;
  assert.deepEqual(await request(fileUrl, { person: 'lin' }), picture);
  await request(fileUrl, { person: 'zhou', status: 404 });
  assert.equal((await request('/board', { person: 'lin' })).badge, 2);
  assert.equal((await request('/board', { person: 'lead' })).tasks.length, 2);
  assert.deepEqual((await request('/board', { person: 'zhou' })).tasks, []);

  const step = (person, kind, version, note, status = 200, taskId = task.id, extra) =>
    post('/tasks/' + taskId + '/actions', person, { kind, version, note, ...extra }, status);
  await step('lin', 'start', 1);
  await step('lin', 'start', 1, '', 409);
  await step('lin', 'block', 2, '等补一张照片');
  await step('owner', 'reply', 3, '照片已补');
  await step('lin', 'submit', 4, '已改完');
  await verifyTaskNotice(task.id, 5, 'owner', `交稿待确认 · ${task.title}`, '已改完');
  assert.equal((await request('/board', { person: 'owner' })).badge, 1);
  assert.equal((await request('/board', { person: 'lead' })).badge, 0);
  await step('lead', 'approve', 5, '', 403);
  await step('owner', 'return', 5, '', 400);
  await step('owner', 'return', 5, '请保持两边对称');
  await verifyTaskNotice(task.id, 6, 'lin', `退回修改 · ${task.title}`, '请保持两边对称');
  assert.equal((await request('/board', { person: 'lin' })).badge, 2);
  await step('lin', 'submit', 6, '已重新量过');
  await verifyTaskNotice(task.id, 7, 'owner', `交稿待确认 · ${task.title}`, '已重新量过');
  assert.equal((await step('owner', 'approve', 7, '确认对称')).task.status, 'done');
  await verifyTaskNotice(task.id, 8, 'lin', `已完成 · ${task.title}`, '确认对称');
  await post('/accounts/' + lin, 'owner', { kind: 'disable' }, 409);
  await step('lead', 'assign', 1, '', 200, other.id, { assignee: zhou });
  await post('/accounts/' + lin, 'owner', { kind: 'disable' });
  await request('/board', { person: 'lin', status: 401 });
  await post('/accounts/' + lin, 'owner', { kind: 'enable' });
  const zhouMobile = await login('zhou', password, randomUUID(), iphone);
  const zhouPc = await login('zhou');
  await post('/accounts/' + zhou, 'lead', { kind: 'reset' });
  await request('/session/current', { token: zhouMobile.token, status: 401 });
  await request('/session/current', { token: zhouPc.token, status: 401 });
  await request('/push/active/' + zhouMobile.binding, { status: 404 });
  await request('/board', { person: 'zhou', status: 401 });
  await post('/session', undefined, { phone: phones.zhou, password, device: randomUUID() }, 401);
  const zhouPassword = phones.zhou + '8';
  await firstLogin('zhou', phones.zhou, zhouPassword);
  assert.equal((await login('zhou', zhouPassword)).person.mustChange, false);

  const trash = person => request('/tasks/trash', { person });
  const visibility = (person, id, kind, status = 204) => post(`/tasks/${id}/${kind}`, person, undefined, status);
  await request('/tasks/trash', { person: 'zhou', status: 403 });
  await visibility('zhou', other.id, 'delete', 403);
  await visibility('zhou', other.id, 'restore', 403);
  await visibility('lead', task.id, 'delete');
  await visibility('lead', task.id, 'delete');
  await visibility('owner', other.id, 'delete');
  const deleted = await trash('admin');
  assert.equal(deleted.tasks.length, 100);
  assert.deepEqual(deleted.tasks.slice(2).map(item => item.id), recentTrash.slice(0, 98).map(item => item.id));
  assert.equal(deleted.tasks.find(item => item.id === task.id).deletedBy, 'lead');
  assert.deepEqual(deleted.archivedPeople, [{ id: demoAssignee.id, name: demoAssignee.name }]);
  assert.deepEqual((await request('/board', { person: 'owner' })).tasks, []);
  assert.equal((await request('/board', { person: 'zhou' })).badge, 0);
  await login('lin', phones.lin);
  await request(fileUrl, { person: 'lin', status: 404 });
  assert.deepEqual(await request(fileUrl, { person: 'lead' }), picture);
  await step('owner', 'approve', 8, '', 404);
  await post('/tasks', 'owner', create, 409);
  await visibility('admin', task.id, 'restore');
  await visibility('lead', other.id, 'restore');
  const restored = (await request('/board', { person: 'lin' })).tasks.find(item => item.id === task.id);
  assert.equal(restored.status, 'done');
  assert.deepEqual(restored.attachments, task.attachments);
  assert.equal(restored.events.at(-1).kind, 'approve');
  assert.deepEqual(await request(fileUrl, { person: 'lin' }), picture);
  await visibility('admin', other.id, 'delete');
  await visibility('owner', other.id, 'restore');
  for (const item of recentTrash.slice(0, 2)) await visibility('admin', item.id, 'restore');
  assert.deepEqual((await trash('admin')).tasks.map(item => item.id), recentTrash.slice(2).map(item => item.id));
  assert.equal((await request('/accounts', { person: 'admin' })).people.some(item => item.id === demoAssignee.id), false);
  await verifyTaskLive(restored);
  await verifyVoiceTranscript(restored);

  const speech = new FormData();
  speech.set('audio', new Blob(['fixture M4A'], { type: 'audio/mp4' }), 'fixture.m4a');
  const transcript = await post('/asr', 'owner', speech);
  assert.equal(transcript.title, '绿色羽绒服袖口收窄');
  assert.equal(lastAsr.auth, 'Bearer mock-only');
  assert.equal(lastAsr.model, 'qwen-audio-3.1-asr-flash');
  assert.equal(lastAsr.parameters.format, 'm4a');
  assert.match(lastAsr.input.messages[0].content[0].input_audio.data, /^data:audio\/mp4;base64,/);

  const old = await login('owner', password, device);
  const subscription = subscriptionFor('device');
  await post('/push/subscribe', 'owner', subscription, 204);
  assert.equal((await request('/board', { person: 'owner' })).pushEnabled, true);
  const mobile = await login('owner', password, randomUUID(), iphone);
  await request('/session/current', { token: old.token, status: 204 });
  assert.equal((await request('/board', { token: mobile.token })).client, 'mobile');
  await request('/push/active/' + mobile.binding, { status: 204 });
  const ipad = await login('owner', password, randomUUID(), 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Safari/605.1.15', true);
  await request('/session/current', { token: mobile.token, status: 401 });
  await request('/push/active/' + mobile.binding, { status: 404 });
  await request('/session/current', { token: old.token, status: 204 });
  assert.equal((await request('/board', { token: ipad.token })).client, 'mobile');
  const replacementPc = await login('owner');
  await request('/session/current', { token: old.token, status: 401 });
  await request('/session/current', { token: ipad.token, status: 204 });
  await request('/push/active/' + old.binding, { status: 404 });
  assert.equal((await request('/board', { token: replacementPc.token })).client, 'pc');
  const ownerOnSharedDevice = await login('owner', password, device);
  await post('/push/subscribe', 'owner', subscription, 204);
  await post('/push/subscribe', 'lead', subscription, 409);
  const next = await login('lead', password, device);
  await request('/board', { token: ownerOnSharedDevice.token, status: 401 });
  await request('/session/current', { token: ipad.token, status: 204 });
  assert.notEqual(old.binding, next.binding);
  await post('/push/subscribe', 'lead', subscription, 204);
  assert.equal((await request('/board', { person: 'lead' })).pushEnabled, true);
  await post('/session/logout', 'lead', undefined, 204);
  await request('/board', { token: next.token, status: 401 });

  const notice = await verifyPush(old, next, task);
  await verifyWorker(old, next, notice);
  await verifyCompression(picture);
  await verifyQiniu();
  await verifyQiniuPublic(picture);
  console.log('通过：派单验收、即时对话、在线回执与离线通知、会话隔离、语音转写复用、回收站和七牛附件。');
} finally {
  if (child.exitCode === null) {
    child.kill();
    await once(child, 'exit');
  }
  await new Promise(resolve => asr.close(resolve));
  await rm(directory, { recursive: true, force: true });
}

async function verifyTaskLive(task) {
  const path = '/tasks/' + task.id;
  await post('/push/subscribe', 'lin', subscriptionFor('lin-chat'), 204);
  await request(path, { person: 'zhou', status: 404 });
  await post(path + '/actions', 'lead', { kind: 'message', id: randomUUID(), note: '权限测试' }, 403);
  const controller = new AbortController();
  const response = await fetch(base + path + '/live', {
    headers: { Authorization: 'Bearer ' + sessions.get('lin').token }, signal: controller.signal,
  });
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  const frames = new EventEmitter();
  const nextFrame = async () => (await once(frames, 'frame', { signal: AbortSignal.timeout(5000) }))[0];
  const listening = readUpdates(response.body, controller, frame => frames.emit('frame', frame));
  try {
    const first = await nextFrame();
    assert.equal(first.version, task.version);
    const send = (note, id = randomUUID()) => post(path + '/actions', 'owner', { kind: 'message', id, note });
    const id = randomUUID();
    const received = nextFrame();
    const { task: updated } = await send('客户端已显示这条消息', id);
    const frame = await received;
    assert.equal(frame.version, updated.version);
    const read = await request(path, { person: 'lin' });
    assert.equal(read.task.events.at(-1).text, '客户端已显示这条消息');
    assert.equal(read.task.status, 'done');
    await post(path + '/live/read', 'lin', frame, 204);
    assert.equal((await send('重复请求', id)).task.version, updated.version);

    const another = nextFrame();
    const { task: unseen } = await send('客户端未确认显示这条消息');
    await post(path + '/live/read', 'owner', await another, 204);
    await verifyTaskNotice(task.id, unseen.version, 'lin', task.title, '[老板娘]客户端未确认显示这条消息');
    assert.equal(notices.some(notice => notice.eventId === `${task.id}-${updated.version}`), false);
  } finally {
    controller.abort();
    await listening.catch(error => { if (error.name !== 'AbortError') throw error; });
  }
}

async function verifyVoiceTranscript(task) {
  const path = '/tasks/' + task.id;
  await post('/push/subscribe', 'owner', subscriptionFor('owner-chat'), 204);
  const payload = form({ kind: 'message', id: randomUUID() });
  payload.set('files', new Blob(['mock voice'], { type: 'audio/mp4' }), '语音留言.m4a');
  const { task: spoken } = await post(path + '/actions', 'lin', payload);
  await verifyTaskNotice(task.id, spoken.version, 'owner', task.title, '[小林]发来附件');
  const file = spoken.events.at(-1).attachments[0];
  const transcript = path + '/files/' + file.id + '/transcript';
  const calls = asrCalls;
  await post(transcript, 'zhou', undefined, 404);
  await post(path + '/files/' + task.attachments[0].id + '/transcript', 'owner', undefined, 404);
  assert.equal(asrCalls, calls);
  const results = await Promise.all(['owner', 'lin'].map(person => post(transcript, person)));
  assert.deepEqual(results, Array(2).fill({ text: '绿色羽绒服袖口收窄。改完请拍图。' }));
  assert.equal(asrCalls, calls + 1);
  const { task: saved } = await request(path, { person: 'lead' });
  assert.equal(saved.version, spoken.version + 1);
  assert.equal(saved.events.length, spoken.events.length);
  assert.equal(saved.events.at(-1).attachments[0].transcript, results[0].text);
  const persisted = JSON.parse(await readFile(join(directory, 'store.json'), 'utf8'));
  assert.equal(persisted.tasks[task.id].events.at(-1).attachments[0].transcript, results[0].text);
  assert.deepEqual(await post(transcript, 'owner'), results[0]);
  assert.equal(asrCalls, calls + 1);
}

async function verifyPush(old, next, task) {
  const { title, body } = taskNotice(task);
  assert.equal(title, '绿色羽绒服袖口收窄');
  assert.equal(body, '绿色羽绒服袖口收窄。 拍照交稿。');
  assert.equal(taskNotice({ ...task, description: '' }).body, '打开任务查看附件。');
  assert.equal(taskNotice({ ...task, description: '🧵'.repeat(121) }).body, '🧵'.repeat(119) + '…');

  const subscriptions = [
    { hash: 'before', binding: old.binding, person: 'owner', token: 'expired', subscription: 'old' },
    { hash: 'after', binding: next.binding, person: 'lead', token: 'current', subscription: 'new' },
  ];
  const store = {
    subscriptions: async person => subscriptions.filter(item => item.person === person),
    subscription: async hash => subscriptions.find(item => item.hash === hash),
  };
  const calls = [];
  const send = webpush.sendNotification;
  webpush.sendNotification = async (subscription, payload) => calls.push({ subscription, ...JSON.parse(payload) });
  try {
    const push = createPush(store, { TASKDESK_VAPID_PUBLIC: vapid.publicKey, TASKDESK_VAPID_PRIVATE: vapid.privateKey }, async () => 1,
      async token => token === 'current' ? { person: { id: 'lead' }, session: { id: next.binding } } : undefined);
    await push.send('owner', title, body, task.id, 'e1');
    await push.send('lead', title, body, task.id, 'e2');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].person, 'lead');
    assert.equal(calls[0].binding, next.binding);
    return calls[0];
  } finally { webpush.sendNotification = send; }
}

async function verifyWorker(old, next, notice) {
  const events = {};
  const records = new Map();
  const shown = [];
  const displayed = [];
  const invalidated = new Set();
  let badge = 0;
  const cache = {
    match: async address => records.get(address)?.clone(),
    put: async (address, response) => { records.set(address, response); },
    delete: async address => records.delete(address),
  };
  const worker = {
    registration: {
      scope: 'https://example.invalid/taskdesk/',
      getNotifications: async options => displayed.filter(item => !item.closed && (!options?.tag || item.tag === options.tag)),
      showNotification: async (title, options) => {
        const item = { title, ...options, close() { this.closed = true; } };
        shown.push(item);
        displayed.push(item);
      },
    },
    navigator: { setAppBadge: async count => { badge = count; }, clearAppBadge: async () => { badge = 0; } },
    clients: { matchAll: async () => [] },
    addEventListener: (type, listener) => { events[type] = listener; },
  };
  vm.runInNewContext(await readFile(new URL('web/sw.js', root), 'utf8'),
    { self: worker, URL, Response, AbortSignal, fetch: async url => ({ status: invalidated.has(url.split('/').at(-1)) ? 404 : 204 }),
      caches: { open: async () => cache } });
  const fire = (type, detail) => new Promise(resolve => { events[type]({ ...detail, waitUntil: resolve }); });
  const bind = value => fire('message', { data: { type: 'taskdesk-bind', value }, ports: [] });
  const push = (account, eventId) => fire('push', { data: { json: () =>
    ({ ...notice, person: account.person.id, binding: account.binding, eventId }) } });
  await bind({ id: old.binding, person: old.person.id });
  await push(old, 'one');
  await push(old, 'one');
  assert.equal(shown.length, 1);
  assert.equal(badge, notice.badge);
  await bind({ id: next.binding, person: next.person.id });
  assert.equal(shown[0].closed, true);
  assert.equal(badge, 0);
  await push(old, 'late');
  assert.equal(shown.length, 1);
  await push(next, 'two');
  assert.equal(shown.length, 2);
  assert.equal(shown[1].title, notice.title);
  assert.equal(shown[1].body, notice.body);
  assert.equal(shown[1].data.id, notice.taskId);
  assert.equal(badge, notice.badge);
  invalidated.add(next.binding);
  await push(next, 'after-replacement');
  assert.equal(shown.length, 2);
  assert.equal(shown[1].closed, true);
  assert.equal(badge, 0);
  await bind(null);
  await push(next, 'after-logout');
  assert.equal(shown.length, 2);
  assert.equal(badge, 0);
}

async function verifyCompression(picture) {
  function pngParts(buffer) {
    let offset = 8;
    const parts = [];
    while (offset < buffer.length) {
      const length = buffer.readUInt32BE(offset);
      parts.push({ name: buffer.toString('ascii', offset + 4, offset + 8),
        bytes: buffer.subarray(offset, offset + length + 12), data: buffer.subarray(offset + 8, offset + length + 8) });
      offset += length + 12;
    }
    return parts;
  }
  const oldParts = pngParts(picture);
  const pixels = inflateSync(Buffer.concat(oldParts.filter(chunk => chunk.name === 'IDAT').map(chunk => chunk.data)));
  const stored = deflateSync(pixels, { level: 0 });
  const header = Buffer.alloc(8);
  header.writeUInt32BE(stored.length);
  header.write('IDAT', 4);
  const chunk = Buffer.concat([header, stored]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(chunk.subarray(4)));
  const before = Buffer.concat([picture.subarray(0, 8), ...oldParts.filter(part => part.name !== 'IDAT').slice(0, -1).map(part => part.bytes),
    chunk, checksum, oldParts.at(-1).bytes]);
  const compressed = Buffer.from(await (await optimizeImage(new File([before], 'test.png', { type: 'image/png' }))).arrayBuffer());
  assert.ok(compressed.length < before.length);
  const after = pngParts(compressed);
  assert.deepEqual(inflateSync(Buffer.concat(after.filter(part => part.name === 'IDAT').map(part => part.data))), pixels);
  assert.deepEqual(after.filter(part => part.name !== 'IDAT').map(part => part.bytes), oldParts.filter(part => part.name !== 'IDAT').map(part => part.bytes));
}

async function verifyQiniu() {
  const uploads = [];
  const put = qiniu.form_up.FormUploader.prototype.putFile;
  const bucketInfo = qiniu.rs.BucketManager.prototype.getBucketInfo;
  let privacy = 1;
  qiniu.rs.BucketManager.prototype.getBucketInfo = async () => ({ data: { private: privacy }, resp: { statusCode: 200 } });
  qiniu.form_up.FormUploader.prototype.putFile = async (token, key, path, extra) => {
    uploads.push({ policy: JSON.parse(Buffer.from(token.split(':').at(-1), 'base64url')), key, mime: extra.mimeType });
    return { resp: { statusCode: 200 } };
  };
  try {
    const env = { TASKDESK_ATTACHMENT_STORE: 'qiniu', TASKDESK_QINIU_ACCESS_KEY: 'example',
      TASKDESK_QINIU_SECRET_KEY: 'test-only', TASKDESK_QINIU_BUCKET: 'private-test', TASKDESK_QINIU_DOMAIN: 'https://qiniu.example.invalid' };
    const media = createMedia(env, directory);
    const [file] = await media.commit({ files: [{ path: join(directory, 'test'), filename: randomUUID(),
      mimetype: 'image/png', originalname: '样衣.png', size: 24 }] });
    assert.match(file.key, /^taskdesk\/attachments\//);
    assert.equal(uploads[0].policy.scope, 'private-test:' + file.key);
    assert.equal(uploads[0].mime, 'image/png');
    const result = await media.deliver(file, { query: { preview: '1' } }, { json: value => value });
    assert.match(result.url, /^https:\/\/qiniu\.example\.invalid\/taskdesk\/attachments\/.+\?imageView2\/2\/w\/720&e=\d+&token=example:/);
    privacy = 0;
    await assert.rejects(createMedia(env, directory).deliver(file, { query: {} }, { json: value => value }), { status: 503 });
  } finally {
    qiniu.form_up.FormUploader.prototype.putFile = put;
    qiniu.rs.BucketManager.prototype.getBucketInfo = bucketInfo;
  }
}

async function verifyQiniuPublic(picture) {
  const env = {
    TASKDESK_ATTACHMENT_STORE: 'qiniu-public', TASKDESK_QINIU_BUCKET: 'test-bucket',
    TASKDESK_QINIU_DOMAIN: 'https://assets.example.invalid',
    TASKDESK_QINIU_TOKEN_URL: 'https://token.example.invalid/',
    TASKDESK_QINIU_TOKEN_PASSWORD: 'test-only', TASKDESK_QINIU_UPLOAD_URL: 'https://upload.example.invalid/',
  };
  const originalFetch = globalThis.fetch;
  const policy = { scope: 'test-bucket', deadline: Math.ceil(Date.now() / 1000) + 300 };
  const remoteVoice = Buffer.from('mock cloud voice');
  const voiceId = randomUUID();
  const voiceKey = 'taskdesk/attachments/' + voiceId + '.mp3';
  let uploads = 0;
  globalThis.fetch = async (url, options) => {
    if (String(url) === env.TASKDESK_QINIU_TOKEN_URL) {
      assert.equal(options.body.get('pwd'), 'test-only');
      return Response.json({ status: 'success', data: 'test:signature:' + Buffer.from(JSON.stringify(policy)).toString('base64url') });
    }
    if (String(url) === env.TASKDESK_QINIU_DOMAIN + '/' + voiceKey) {
      assert.equal(options.redirect, 'error');
      return new Response(remoteVoice);
    }
    assert.equal(String(url), env.TASKDESK_QINIU_UPLOAD_URL);
    uploads++;
    const key = options.body.get('key');
    assert.match(key, /^taskdesk\/attachments\/[a-f0-9-]{36}\.png$/);
    assert.equal(options.body.get('file').type, 'image/png');
    return Response.json({ key });
  };
  async function request() {
    const filename = randomUUID();
    const path = join(directory, filename);
    await writeFile(path, picture);
    return { files: [{ filename, path, mimetype: 'image/png', originalname: '样衣.png', size: picture.length }] };
  }
  try {
    const media = createMedia(env, directory);
    const [file] = await media.commit(await request());
    assert.equal(file.storage, 'qiniu-public');
    const result = await media.deliver(file, { query: {} }, { json: value => value });
    assert.equal(result.url, env.TASKDESK_QINIU_DOMAIN + '/' + file.key);
    assert.deepEqual(await media.readAudio({ id: voiceId, type: 'audio/mpeg', size: remoteVoice.length, key: voiceKey, storage: 'qiniu-public' }), remoteVoice);
    const forced = createMedia(env, directory);
    policy.forceSaveKey = true;
    policy.saveKey = 'airpa/existing.png';
    await assert.rejects(forced.commit(await request()), { status: 502 });
    assert.equal(uploads, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
}
