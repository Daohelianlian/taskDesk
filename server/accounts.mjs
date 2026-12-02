import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { rateLimit } from 'express-rate-limit';
import { people } from './store.mjs';

const derive = promisify(scrypt);
const tokenHash = token => createHash('sha256').update(token).digest('hex');
const phoneNumber = value => typeof value === 'string' ? value.trim().replace(/[ -]/g, '') : '';
const validPhone = value => /^\+?\d{8,15}$/.test(value);
const validPassword = value => typeof value === 'string' && value.length >= 6;
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fallbackSalt = randomBytes(16).toString('hex');
const departmentName = value => typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/gu, ' ') : '';
export const departmentKey = value => departmentName(value).toLowerCase().replace(/\s+/gu, '');
const validDepartment = value => value.length > 0 && value.length <= 40 && !/[\p{Cc}\p{Cf}]/u.test(value);
const managerSlots = people.filter(person => person.role === 'manager');

export function departments(people) {
  const entries = new Map();
  const names = people.filter(person => person.role === 'employee' && !person.deletedAt).map(person => departmentName(person.group))
    .filter(validDepartment).sort((left, right) => left.localeCompare(right, 'zh-CN'));
  for (const name of names) {
    const key = departmentKey(name);
    if (!entries.has(key)) entries.set(key, name);
  }
  return entries;
}

function clientType(req) {
  const userAgent = req.get('User-Agent') || '';
  return /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(userAgent) ||
    (/Macintosh/i.test(userAgent) && req.body?.ipad === true) ? 'mobile' : 'pc';
}

async function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  return salt + ':' + (await derive(password, salt, 64)).toString('hex');
}

async function passwordMatches(password, stored) {
  if (typeof password !== 'string') return false;
  const candidate = await passwordHash(password, stored?.split(':')[0] || fallbackSalt);
  return Boolean(stored) && timingSafeEqual(Buffer.from(stored), Buffer.from(candidate));
}

export function publicPerson(person, privateFields = false) {
  const { id, name, role, group, active } = person;
  return { id, name, role, group, active, ...(privateFields ? {
    phone: person.phone, mustChange: Boolean(person.mustChange), superAdmin: Boolean(person.superAdmin),
  } : {}) };
}

export async function initializeAccounts(store, env) {
  // 初始密码只用于开通账号。后续启动沿用数据库中的密码。
  const adminPassword = env.TASKDESK_INITIAL_ADMIN_PASSWORD;
  if (adminPassword && !(await store.account('admin'))?.passwordHash) {
    if (adminPassword.length < 8 || adminPassword.length > 128) throw new Error('管理员初始密码长度须为 8 至 128 个字符');
    const account = {
      id: 'admin', name: '超级管理员', role: 'manager', superAdmin: true, group: '',
      phone: '', active: true, revision: 1, mustChange: true, passwordHash: await passwordHash(adminPassword),
    };
    await store.insertAccount(account);
  }
  // 保留历史任务引用的人员标识，使旧任务与事件仍能显示姓名。
  const existingEmployees = new Set((await store.list()).flatMap(task => [task.assignee, ...task.events.map(event => event.by)]));
  for (const person of people) {
    const key = 'TASKDESK_INITIAL_' + person.id.toUpperCase();
    const phone = phoneNumber(env[key + '_PHONE']);
    const password = env[key + '_PASSWORD'] || phone;
    if (Boolean(phone) !== Boolean(password) || (phone && (!validPhone(phone) || (password !== phone && !validPassword(password))))) {
      throw new Error(key + ' 的手机号或密码配置有误');
    }
    const existing = await store.account(person.id);
    if (existing?.deletedAt || existing?.passwordHash || (existing && !phone)) continue;
    if (!phone && person.role === 'employee' && env.TASKDESK_ENABLE_DEMO !== '1' && !existingEmployees.has(person.id)) continue;
    const account = { ...person, phone, active: Boolean(phone), revision: 1, mustChange: Boolean(phone) };
    if (phone) account.passwordHash = await passwordHash(password);
    if (existing) await store.updateAccount(account);
    else await store.insertAccount(account);
  }
}

export function writeLock() {
  let tail = Promise.resolve();
  return function mutate(fn) {
    const result = tail.then(fn);
    tail = result.catch(() => {});
    return result;
  };
}

export function installAccounts(api, store, env, mutate) {
  function newSession(account, device, client, demo = false) {
    const token = randomBytes(32).toString('base64url');
    const session = {
      id: randomUUID(), token: tokenHash(token), person: account.id, device, client, revision: account.revision,
      expires: Date.now() + 30 * 24 * 60 * 60 * 1000, demo,
    };
    return { session, response: { token, binding: session.id, person: publicPerson(account, true) } };
  }

  async function resolveSession(session) {
    if (!session || session.expires <= Date.now()) return;
    const person = await store.account(session.person);
    if (person?.deletedAt) return;
    // 改密、重置和停用会更新账号版本，使两端的旧会话失效。
    if (person?.active && person.revision === session.revision) return { session, person };
    if (env.TASKDESK_ENABLE_DEMO === '1' && session.demo && person?.revision === session.revision) return { session, person };
  }
  async function activeSession(token) {
    return resolveSession(await store.session(token));
  }

  api.get('/push/active/:binding', async (req, res) => {
    if (!idPattern.test(req.params.binding)) return res.sendStatus(404);
    const account = await resolveSession(await store.sessionById(req.params.binding));
    return res.sendStatus(account && (!account.person.mustChange || account.session.demo) ? 204 : 404);
  });

  api.post('/session', rateLimit({
    windowMs: 15 * 60_000, limit: 30,
    message: { error: '登录尝试过多，请稍后再试' },
  }), async (req, res) => {
    const device = req.body?.device;
    if (typeof device !== 'string' || !idPattern.test(device)) return res.status(400).json({ error: '请刷新页面后登录' });
    const loginName = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const phone = phoneNumber(loginName);
    const demo = env.TASKDESK_ENABLE_DEMO === '1' && Boolean(env.TASKDESK_DEMO_CODE) &&
      req.body?.code === env.TASKDESK_DEMO_CODE && people.some(person => person.id === req.body?.person);
    const id = demo ? req.body.person : loginName.toLowerCase() === 'admin' ? 'admin' : undefined;
    const account = id ? await store.account(id) : await store.accountByPhone(phone || 'invalid');
    if (account?.deletedAt || (!demo && (!await passwordMatches(req.body?.password, account?.passwordHash) || !account.active))) {
      return res.status(401).json({ error: '账号或密码有误' });
    }
    await mutate(async () => {
      const current = await store.account(account.id);
      if (!current || current.deletedAt || current.revision !== account.revision || (!current.active && !demo)) {
        return res.status(401).json({ error: '请使用最新手机号和密码登录' });
      }
      const login = newSession(current, device.toLowerCase(), clientType(req), demo);
      await store.login(login.session);
      res.json(login.response);
    });
  });

  api.use(async (req, res, next) => {
    const token = req.get('Authorization')?.match(/^Bearer ([\w-]{43})$/)?.[1];
    const authenticated = token && await activeSession(tokenHash(token));
    if (!authenticated) return res.status(401).json({ error: '请重新登录工作台' });
    Object.assign(req, authenticated);
    next();
  });

  api.post('/session/logout', async (req, res) => {
    await mutate(() => store.logout(req.session));
    res.sendStatus(204);
  });
  api.get('/session/current', (req, res) => res.sendStatus(204));

  api.post('/session/password', async (req, res) => {
    const password = req.body?.password;
    if (!validPassword(password)) return res.status(400).json({ error: '新密码至少需要 6 个字符' });
    const needsCurrent = !req.person.mustChange || req.session.demo;
    if (needsCurrent && !await passwordMatches(req.body?.current, req.person.passwordHash)) {
      return res.status(400).json({ error: '当前密码有误' });
    }
    const hashed = await passwordHash(password);
    await mutate(async () => {
      const current = await activeSession(req.session.token);
      if (!current) return res.status(401).json({ error: '请重新登录工作台' });
      const person = { ...current.person, passwordHash: hashed, mustChange: false, revision: current.person.revision + 1 };
      const login = newSession(person, req.session.device, req.session.client);
      await store.updateAccount(person);
      await store.login(login.session);
      res.json(login.response);
    });
  });

  api.use((req, res, next) => {
    if (req.person.mustChange && !req.session.demo && req.path !== '/board') {
      return res.status(403).json({ error: '请先更改临时密码' });
    }
    next();
  });

  const manager = (req, res, next) => req.person.role === 'manager' ? next()
    : res.status(403).json({ error: '当前账号没有人员管理权限' });

  api.get('/accounts', manager, async (req, res) => {
    const accounts = await store.accounts();
    const people = accounts.filter(person => !person.deletedAt && (person.role === 'employee' ||
      (req.person.superAdmin && person.role === 'manager' && !person.superAdmin && person.phone)));
    const names = departments(people);
    const roles = req.person.superAdmin ? managerSlots.filter(slot => !accounts.some(person => person.id === slot.id && person.phone))
      .map(({ id, name }) => ({ id, name })) : [];
    res.json({ roles, groups: [...names.values()], people: people.map(person => ({
      ...publicPerson(person, true), group: names.get(departmentKey(person.group)) || person.group,
    })) });
  });

  api.post('/accounts', manager, async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const phone = phoneNumber(req.body?.phone);
    const group = departmentName(req.body?.group);
    const role = req.body?.role ?? 'employee';
    const slot = managerSlots.find(person => person.id === role);
    if (role !== 'employee' && (!slot || !req.person.superAdmin)) {
      return res.status(403).json({ error: '只有超级管理员可以开通管理者账号' });
    }
    if (!name || name.length > 30 || !validPhone(phone) || (!slot && !validDepartment(group))) {
      return res.status(400).json({ error: slot ? '请填写姓名和有效手机号' : '请填写姓名、有效手机号和部门名称（最多 40 个字符）' });
    }
    const hashed = await passwordHash(phone);
    await mutate(async () => {
      if (!await activeSession(req.session.token)) return res.status(401).json({ error: '请重新登录工作台' });
      if (await store.accountByPhone(phone)) return res.status(409).json({ error: '这个手机号已有账号' });
      const previous = slot && await store.account(slot.id);
      if (previous?.phone) return res.status(409).json({ error: '这个管理者账号已开通' });
      const known = slot ? new Map() : departments(await store.accounts());
      const account = { id: slot?.id || randomUUID(), name, phone, group: slot ? '' : known.get(departmentKey(group)) || group,
        role: slot?.role || 'employee', active: true, revision: (previous?.revision || 0) + 1, passwordHash: hashed, mustChange: true };
      if (previous) await store.updateAccount(account);
      else await store.insertAccount(account);
      res.status(201).json({ person: publicPerson(account, true) });
    });
  });

  api.post('/accounts/:id', manager, async (req, res) => {
    const { kind } = req.body ?? {};
    await mutate(async () => {
      if (!await activeSession(req.session.token)) return res.status(401).json({ error: '请重新登录工作台' });
      const account = await store.account(req.params.id);
      if (!account || account.deletedAt || account.superAdmin || (account.role === 'manager' && !req.person.superAdmin)) {
        return res.status(404).json({ error: '找不到该人员' });
      }
      const employee = account.role === 'employee';
      if (kind === 'edit') {
        const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
        const phone = phoneNumber(req.body.phone);
        const group = departmentName(req.body.group);
        if (!name || name.length > 30 || !validPhone(phone) || (employee && !validDepartment(group))) {
          return res.status(400).json({ error: employee ? '请填写姓名、有效手机号和部门名称（最多 40 个字符）' : '请填写姓名和有效手机号' });
        }
        const existing = await store.accountByPhone(phone);
        if (existing && existing.id !== account.id) return res.status(409).json({ error: '这个手机号已有账号' });
        if (phone !== account.phone) {
          if (account.mustChange) account.passwordHash = await passwordHash(phone);
          account.revision++;
        }
        const known = departments(await store.accounts());
        Object.assign(account, { name, phone, group: employee ? known.get(departmentKey(group)) || group : '' });
      } else if (kind === 'reset') {
        if (!account.phone) return res.status(400).json({ error: '请先填写员工手机号' });
        Object.assign(account, { passwordHash: await passwordHash(account.phone), revision: account.revision + 1, mustChange: true });
      } else if (employee && (kind === 'disable' || kind === 'enable')) {
        if (kind === 'disable' && (await store.list()).some(task => task.assignee === account.id && task.status !== 'done')) {
          return res.status(409).json({ error: '请先转派这个员工的未完成任务' });
        }
        if (kind === 'enable' && !account.passwordHash) return res.status(400).json({ error: '请先设置临时密码' });
        Object.assign(account, { active: kind === 'enable', revision: account.revision + 1 });
      } else {
        return res.status(400).json({ error: '暂不支持此操作' });
      }
      await store.updateAccount(account);
      res.json({ person: publicPerson(account, true) });
    });
  });

  return { activeSession };
}
