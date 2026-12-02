import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import express from 'express';
import multer from 'multer';
import { rateLimit } from 'express-rate-limit';
import { openStore } from './store.mjs';
import { departmentKey, departments, initializeAccounts, installAccounts, publicPerson, writeLock } from './accounts.mjs';
import { createMedia, describeTitle, installTranscription } from './media.mjs';
import { createPush, endpointHash, taskNotice, validateSubscription } from './push.mjs';
import { createTaskLive } from './live.mjs';

const env = process.env;
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
const dataDir = resolve(env.TASKDESK_DATA_DIR || '.taskdesk');
const filesDir = resolve(dataDir, 'attachments');
await mkdir(filesDir, { recursive: true, mode: 0o700 });
const store = await openStore(env, dataDir);
await initializeAccounts(store, env);
const api = express.Router();
const mutate = writeLock();
const media = createMedia(env, filesDir);
const frontendOrigin = env.TASKDESK_FRONTEND_ORIGIN || 'https://web-j.escnsoft.com';
const canRead = (task, person) => person.role === 'manager' || task.assignee === person.id;
const participants = task => new Set([task.creator, task.reviewer, task.assignee]);
const requiresAction = (task, id) => (task.status === 'review' && task.reviewer === id) ||
  (task.assignee === id && ['todo', 'returned'].includes(task.status));
const badgeFor = (tasks, id) => tasks.filter(task => requiresAction(task, id)).length;
const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const fail = (status, message) => Object.assign(new Error(message), { status, public: true });
const isAppropriateAssignee = account => account?.role === 'employee' && !account.deletedAt &&
  (account.active || env.TASKDESK_ENABLE_DEMO === '1' && !account.phone);

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  if (req.get('Origin') === frontendOrigin) {
    res.set('Access-Control-Allow-Origin', frontendOrigin);
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.vary('Origin');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
api.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
// 登录请求还携带账号和设备信息，需容纳改密接口接收的密码。
api.post('/session', express.json({ limit: '33kb' }));
api.use(express.json({ limit: '32kb' }));
api.get('/health', async (req, res) => {
  await store.ping();
  res.json({ service: 'taskdesk', status: 'ok', store: store.type, webPush: Boolean(push.publicKey), media: media.kind, asr: asr.enabled });
});
const { activeSession } = installAccounts(api, store, env, mutate);
const push = createPush(store, env, async id => badgeFor(await store.list(), id), activeSession);
const live = createTaskLive(canRead, activeSession);
const asr = installTranscription(api, env, filesDir);
// 合并同一附件的并发转写，成功结果保存在任务附件里。
const transcriptJobs = new Map();

api.get('/board', async (req, res) => {
  const person = publicPerson(req.person, true);
  if (person.mustChange && !req.session.demo) return res.json({ person, binding: req.session.id, tasks: [], people: [], badge: 0 });
  const tasks = (await store.list()).filter(task => canRead(task, req.person)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const relevant = new Set([person.id]);
  for (const task of tasks) {
    [task.assignee, task.creator, task.reviewer, ...task.events.map(event => event.by)].forEach(id => relevant.add(id));
  }
  const visible = (await store.accounts()).filter(item => relevant.has(item.id) || (person.role === 'manager' && !item.deletedAt));
  const names = departments(visible);
  const people = visible.map(item => ({ ...publicPerson(item), group: item.deletedAt ? '' : names.get(departmentKey(item.group)) || item.group,
    active: !item.deletedAt && (item.active || (req.session.demo && !item.phone)) }));
  const bound = (await store.subscriptions(person.id)).some(subscription => subscription.binding === req.session.id);
  res.json({ person, binding: req.session.id, client: req.session.client, people, groups: [...names.values()],
    badge: badgeFor(tasks, person.id), pushKey: push.publicKey, pushEnabled: bound, tasks });
});

function notify(person, task, options) {
  const eventId = task.id + '-' + task.version;
  const { title, body } = taskNotice(task, options);
  void live.seenBy(person, task.id, task.version).then(seen => {
    if (!seen) return push.send(person, title, body, task.id, eventId);
  })
    .catch(error => console.warn('通知处理失败', error.code || error.name));
}

async function requireSession(req) {
  if (!await activeSession(req.session.token)) throw fail(401, '请重新登录工作台');
}

function requireTaskManager(req, res, next) {
  if (req.person.role !== 'manager') return res.status(403).json({ error: '当前账号没有任务管理权限' });
  next();
}

function trashCutoff() {
  const date = new Date();
  const month = date.getUTCMonth() - 3;
  const day = date.getUTCDate();
  date.setUTCMonth(month + 1, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()));
  return date.toISOString();
}

api.get('/tasks/trash', requireTaskManager, async (req, res) => {
  const tasks = await store.listDeleted(trashCutoff(), 100);
  const archivedPeople = (await store.accounts()).filter(person => person.deletedAt).map(({ id, name }) => ({ id, name }));
  res.json({ tasks, archivedPeople });
});

async function currentTask(req) {
  const task = await store.get(req.params.id);
  if (!task || task.deletedAt || !canRead(task, req.person)) throw fail(404, '未找到任务');
  if (req.person.mustChange && !req.session.demo) throw fail(403, '请先设置新密码');
  return task;
}

api.get('/tasks/:id', async (req, res) => {
  const task = await currentTask(req);
  const ids = new Set([...participants(task), ...task.events.map(event => event.by)]);
  const people = (await store.accounts()).filter(person => ids.has(person.id)).map(person => ({ id: person.id, name: person.name }));
  res.json({ task, people });
});

api.get('/tasks/:id/live', (req, res) => mutate(async () => {
  const task = await currentTask(req);
  await requireSession(req);
  if (!res.destroyed) live.open(req, res, task);
}));

api.post('/tasks/:id/live/read', (req, res) => {
  live.confirm(req.session.id, req.params.id, req.body?.stream, req.body?.version);
  res.sendStatus(204);
});

async function setTaskDeleted(req, res, deleting) {
  await mutate(async () => {
    await requireSession(req);
    const previous = await store.get(req.params.id);
    if (!previous) throw fail(404, '未找到任务');
    if (Boolean(previous.deletedAt) === deleting) return;
    const task = { ...previous, version: previous.version + 1 };
    if (deleting) {
      task.deletedAt = new Date().toISOString();
      task.deletedBy = req.person.id;
    } else {
      delete task.deletedAt;
      delete task.deletedBy;
      task.updatedAt = new Date().toISOString();
    }
    if (!await store.save(task)) throw fail(409, '任务已更新，请刷新后重试');
    live.publish(task);
  });
  res.sendStatus(204);
}

api.post('/tasks/:id/delete', requireTaskManager, (req, res) => setTaskDeleted(req, res, true));
api.post('/tasks/:id/restore', requireTaskManager, (req, res) => setTaskDeleted(req, res, false));

api.post('/tasks', (req, res, next) => {
  if (req.person.role !== 'manager') return res.status(403).json({ error: '当前身份不能派单' });
  next();
}, media.upload, async (req, res, next) => {
  let task;
  try {
    const title = text(req.body?.title, 100);
    const description = text(req.body?.description, 2000);
    const assignee = text(req.body?.assignee, 36);
    const due = text(req.body?.due, 16);
    const clientId = text(req.body?.id, 36);
    if ((!description && !req.files?.length) || !assignee || (clientId && !uuid.test(clientId)) ||
        (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || !Number.isFinite(Date.parse(due)) || new Date(due).toISOString().slice(0, 10) !== due))) {
      throw fail(400, '请选择执行人，并填写任务内容或添加附件');
    }
    const id = clientId || randomUUID();
    const existing = await store.get(id);
    if (existing) {
      await media.discard(req);
      if (existing.deletedAt || existing.creator !== req.person.id) throw fail(409, '请重新新建任务');
      return res.json({ task: existing });
    }
    if (!isAppropriateAssignee(await store.account(assignee))) throw fail(400, '请选择在岗员工');
    const attachments = await media.commit(req);
    const saved = await mutate(async () => {
      await requireSession(req);
      const existing = await store.get(id);
      if (existing) return { existing };
      if (!isAppropriateAssignee(await store.account(assignee))) throw fail(400, '请选择在岗员工');
      const now = new Date().toISOString();
      task = {
        id, title: title || describeTitle(description) || '附件任务', description, assignee,
        reviewer: req.person.id, creator: req.person.id, due, status: 'todo', version: 1, updatedAt: now, attachments,
        events: [{ kind: 'created', by: req.person.id, at: now, text: '', attachments: [] }],
      };
      await store.insert(task);
      return {};
    });
    if (saved.existing) {
      await media.discard(req);
      if (saved.existing.deletedAt || saved.existing.creator !== req.person.id) throw fail(409, '请重新新建任务');
      return res.json({ task: saved.existing });
    }
  } catch (error) {
    await media.discard(req);
    return next(error);
  }
  notify(task.assignee, task);
  res.status(201).json({ task });
});

// 每种动作声明允许的操作人和需要通知的收件人。
const transitions = {
  start: { from: ['todo', 'returned', 'blocked'], to: 'doing', actor: 'assignee' },
  block: { from: ['todo', 'doing', 'returned'], to: 'blocked', actor: 'assignee', note: true, notice: ['creator', '待跟进'] },
  reply: { from: ['blocked'], to: 'blocked', actor: 'creator', note: true, notice: ['assignee', '补充说明'] },
  submit: { from: ['todo', 'doing', 'blocked', 'returned'], to: 'review', actor: 'assignee', note: true, notice: ['reviewer', '交稿待确认'] },
  approve: { from: ['review'], to: 'done', actor: 'reviewer', notice: ['assignee', '已完成'] },
  return: { from: ['review'], to: 'returned', actor: 'reviewer', note: true, notice: ['assignee', '退回修改'] },
  assign: { from: ['todo', 'doing', 'blocked', 'returned', 'review'], to: 'todo', actor: 'manager', notice: ['assignee', '转派任务'] },
  message: { actor: 'participant', note: true },
};

function validateAction(task, person, version, action) {
  if (!task || task.deletedAt || !canRead(task, person)) throw fail(404, '未找到任务');
  if (action?.actor === 'participant') {
    if (!participants(task).has(person.id)) throw fail(403, '当前账号不能发送消息');
    return;
  }
  if (!action?.from.includes(task.status) || task.version !== version) throw fail(409, '任务已更新，请刷新后重试');
  if (action.actor === 'manager' ? person.role !== 'manager' : task[action.actor] !== person.id) {
    throw fail(403, '当前账号不能操作这项任务');
  }
}

api.post('/tasks/:id/actions', media.upload, async (req, res, next) => {
  let task;
  let duplicate = false;
  const kind = text(req.body?.kind, 20);
  const action = Object.hasOwn(transitions, kind) ? transitions[kind] : undefined;
  const version = Number(req.body?.version);
  const note = text(req.body?.note, 2000);
  const messageId = kind === 'message' ? text(req.body?.id, 36) : '';
  const hasMessage = previous => messageId && previous.events.some(event => event.id === messageId && event.by === req.person.id);
  try {
    const original = await currentTask(req);
    validateAction(original, req.person, version, action);
    if (kind === 'message' && !uuid.test(messageId)) throw fail(400, '请重试发送消息');
    if (hasMessage(original)) {
      await media.discard(req);
      return res.json({ task: original });
    }
    if (action.note && !note && !req.files?.length) throw fail(400, '请填写说明或添加附件');
    const attachments = await media.commit(req);
    await mutate(async () => {
      await requireSession(req);
      const previous = await store.get(req.params.id);
      validateAction(previous, req.person, version, action);
      if (hasMessage(previous)) {
        duplicate = true;
        task = previous;
        return;
      }
      let assignee = previous.assignee;
      let message = note;
      if (kind === 'assign') {
        const recipient = await store.account(text(req.body?.assignee, 36));
        if (!isAppropriateAssignee(recipient) || recipient.id === assignee) throw fail(400, '请选择另一位在岗员工');
        assignee = recipient.id;
        message = '转派给' + recipient.name;
      }
      const now = new Date().toISOString();
      task = {
        ...previous, assignee, version: previous.version + 1, status: action.to || previous.status, updatedAt: now,
        events: [...previous.events, { ...(messageId ? { id: messageId } : {}), kind, by: req.person.id, at: now, text: message, attachments }],
      };
      if (!await store.save(task)) throw fail(409, '任务已更新，请刷新后重试');
      live.publish(task);
    });
  } catch (error) {
    await media.discard(req);
    return next(error);
  }
  if (duplicate) await media.discard(req);
  else if (kind === 'message') {
    for (const person of participants(task)) {
      if (person !== req.person.id) notify(person, task, { senderName: req.person.name });
    }
  } else if (action.notice) notify(task[action.notice[0]], task, { action: action.notice[1] });
  res.json({ task });
});

function taskFile(task, id) {
  return [...task.attachments, ...task.events.flatMap(event => event.attachments)].find(item => item.id === id);
}

api.get('/tasks/:id/files/:fileId', async (req, res) => {
  const task = await store.get(req.params.id);
  if (!task || !canRead(task, req.person) || (task.deletedAt && req.person.role !== 'manager')) {
    return res.status(404).json({ error: '找不到附件' });
  }
  const file = taskFile(task, req.params.fileId);
  if (!file) return res.status(404).json({ error: '找不到附件' });
  return media.deliver(file, req, res);
});

async function transcribeTaskFile(taskId, fileId) {
  const task = await store.get(taskId);
  if (!task || task.deletedAt) throw fail(404, '未找到任务');
  const file = taskFile(task, fileId);
  if (!file) throw fail(404, '找不到录音');
  if (file.transcript) return file.transcript;
  const { text } = await asr.recognize(file.type, () => media.readAudio(file));
  return mutate(async () => {
    const previous = await store.get(taskId);
    if (!previous || previous.deletedAt) throw fail(404, '未找到任务');
    const updated = structuredClone(previous);
    const audio = taskFile(updated, fileId);
    if (!audio) throw fail(404, '找不到录音');
    if (audio.transcript) return audio.transcript;
    audio.transcript = text;
    updated.version++;
    if (!await store.save(updated)) throw fail(409, '任务已更新，请再试一次');
    live.publish(updated);
    return text;
  });
}

api.post('/tasks/:id/files/:fileId/transcript', asr.guard, async (req, res) => {
  const task = await currentTask(req);
  const file = taskFile(task, req.params.fileId);
  if (!file?.type?.startsWith('audio/')) throw fail(404, '找不到录音');
  if (file.transcript) return res.json({ text: file.transcript });

  const key = task.id + '/' + file.id;
  let job = transcriptJobs.get(key);
  if (!job) {
    job = transcribeTaskFile(task.id, file.id).finally(() => transcriptJobs.delete(key));
    transcriptJobs.set(key, job);
  }
  const text = await job;
  await requireSession(req);
  await currentTask(req);
  res.json({ text });
});

api.post('/push/subscribe', async (req, res) => {
  if (!push.publicKey) return res.status(503).json({ error: '当前尚未配置 Web Push' });
  if (!validateSubscription(req.body)) return res.status(400).json({ error: '当前浏览器的推送订阅不可用' });
  const { endpoint, keys } = req.body;
  await mutate(async () => {
    await requireSession(req);
    const hash = endpointHash(endpoint);
    const previous = await store.subscription(hash);
    if (previous && previous.binding !== req.session.id && await activeSession(previous.token)) {
      throw fail(409, '此设备仍绑定了其他账号，请先退出该账号');
    }
    await store.subscribe({ hash, person: req.person.id, binding: req.session.id, token: req.session.token,
      subscription: { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } } });
  });
  res.sendStatus(204);
});
api.post('/push/test', rateLimit({
  windowMs: 60_000, limit: 5, keyGenerator: req => req.person.id,
  message: { error: '测试次数过多，请稍后再试' },
}), async (req, res) => {
  const result = await push.send(req.person.id, 'TaskDesk 测试通知', '打开 TaskDesk 查看。', null, randomUUID(), req.session.id);
  if (!result.sent) return res.status(502).json({ error: '推送服务未接受测试，请重新开启通知' });
  res.json(result);
});

app.use('/taskdesk-api', api);
app.get('/', (req, res) => res.redirect('/taskdesk/'));
app.use('/taskdesk', express.static(resolve('web'), { maxAge: 0 }));
app.use(api);
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof multer.MulterError) return res.status(400).json({ error: '最多 3 个附件，每个不超过 15 MB' });
  if (error.public || error.message === '不支持该图片、音频或视频格式' || error.message === '附件上传失败，请重试') {
    return res.status(error.status || 400).json({ error: error.message });
  }
  if ([400, 413].includes(error.status)) return res.status(error.status).json({ error: '请求格式或大小有误' });
  console.error('TaskDesk 请求失败', error.code || error.name);
  res.status(500).json({ error: '服务暂时不可用，请稍后重试' });
});
const port = Number(env.TASKDESK_PORT || 3412);
const server = app.listen(port, '127.0.0.1', () => {
  console.log('TaskDesk http://127.0.0.1:' + server.address().port + '/taskdesk/ (' + store.type + ')');
});
