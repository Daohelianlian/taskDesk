import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import mysql from 'mysql2/promise';

export const people = [
  { id: 'owner', name: '老板娘', role: 'manager' },
  { id: 'lead', name: '设计负责人', role: 'manager' },
  { id: 'designer', name: '小林', role: 'employee', group: '羽绒组' },
  { id: 'designer2', name: '小周', role: 'employee', group: '四季组' },
];

const taskDeletedAt = "NULLIF(JSON_UNQUOTE(JSON_EXTRACT(data, '$.deletedAt')), 'null')";

function seed() {
  const now = new Date().toISOString();
  const date = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  return [
    ['sample-review', '双十二活动主视觉', '主图试稿已提交，等确认配色和主标题。', 'designer', 'owner', 'review', 0],
    ['sample-doing', '秋冬新品详情页', '补齐面料特写和三张搭配图。', 'designer', 'lead', 'doing', 2],
    ['sample-todo', '橱窗海报尺寸调整', '请按门店发来的尺寸重排一版。', 'designer2', 'lead', 'todo', 3],
    ['sample-returned', '新品上架图', '提交白底图和搭配图各两张。', 'designer', 'lead', 'returned', 1],
  ].map(([id, title, description, assignee, reviewer, status, offset]) => ({
    id, title, description, assignee, reviewer, creator: reviewer, status, due: date(offset),
    updatedAt: now, version: 1, attachments: [], events: [
      { kind: 'created', by: reviewer, at: now, text: '', attachments: [] },
      ...(status === 'review' ? [{ kind: 'submit', by: assignee, at: now, text: '第一版已完成，可以确认。', attachments: [] }] : []),
      ...(status === 'returned' ? [{ kind: 'return', by: reviewer, at: now, text: '搭配图请改成竖版。', attachments: [] }] : []),
    ],
  }));
}

async function mysqlStore(env) {
  const pool = mysql.createPool({
    host: env.TASKDESK_MYSQL_HOST ?? '127.0.0.1',
    port: Number(env.TASKDESK_MYSQL_PORT ?? 3306),
    user: env.TASKDESK_MYSQL_USER,
    password: env.TASKDESK_MYSQL_PASSWORD,
    database: 'taskdesk',
    connectionLimit: 4,
  });
  await pool.query('CREATE TABLE IF NOT EXISTS tasks (id VARCHAR(36) PRIMARY KEY, version INT NOT NULL, data JSON NOT NULL)');
  await pool.query('CREATE TABLE IF NOT EXISTS accounts (id VARCHAR(36) PRIMARY KEY, phone VARCHAR(20) UNIQUE, data JSON NOT NULL)');
  await pool.query(`CREATE TABLE IF NOT EXISTS device_sessions (
    device CHAR(36) PRIMARY KEY, token CHAR(64) NOT NULL UNIQUE, binding CHAR(36) NOT NULL UNIQUE,
    person VARCHAR(36) NOT NULL, client_type ENUM('mobile', 'pc') NOT NULL, data JSON NOT NULL,
    UNIQUE KEY one_device_per_client (person, client_type)
  )`);
  await pool.query('CREATE TABLE IF NOT EXISTS account_push (hash CHAR(64) PRIMARY KEY, person VARCHAR(36) NOT NULL, binding CHAR(36) NOT NULL, data JSON NOT NULL, INDEX (person), INDEX (binding))');
  if (env.TASKDESK_ENABLE_DEMO === '1') {
    for (const task of seed()) {
      await pool.execute('INSERT IGNORE INTO tasks (id, version, data) VALUES (?, ?, ?)', [task.id, task.version, JSON.stringify(task)]);
    }
  }
  const json = value => typeof value === 'string' ? JSON.parse(value) : value;
  const rows = async (statement, args) => (await pool.execute(statement, args))[0].map(row => json(row.data));
  async function transaction(work) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await work(connection);
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
  return {
    type: 'mysql',
    ping: () => pool.query('SELECT 1'),
    list: () => rows(`SELECT data FROM tasks WHERE ${taskDeletedAt} IS NULL`),
    listDeleted: (since, limit) => rows(`SELECT data FROM tasks WHERE ${taskDeletedAt} >= ?
      ORDER BY ${taskDeletedAt} DESC, id DESC LIMIT ?`, [since, limit]),
    async get(id) {
      const [rows] = await pool.execute('SELECT data FROM tasks WHERE id = ?', [id]);
      return rows.length ? json(rows[0].data) : undefined;
    },
    async insert(task) {
      await pool.execute('INSERT INTO tasks (id, version, data) VALUES (?, ?, ?)', [task.id, task.version, JSON.stringify(task)]);
    },
    async save(task) {
      const [result] = await pool.execute('UPDATE tasks SET data = ?, version = ? WHERE id = ? AND version = ?', [JSON.stringify(task), task.version, task.id, task.version - 1]);
      return result.affectedRows === 1;
    },
    accounts: () => rows('SELECT data FROM accounts'),
    account: async id => (await rows('SELECT data FROM accounts WHERE id = ?', [id]))[0],
    accountByPhone: async phone => (await rows('SELECT data FROM accounts WHERE phone = ?', [phone]))[0],
    async insertAccount(account) {
      await pool.execute('INSERT INTO accounts (id, phone, data) VALUES (?, ?, ?)', [account.id, account.phone || null, JSON.stringify(account)]);
    },
    async updateAccount(account) {
      await pool.execute('UPDATE accounts SET phone = ?, data = ? WHERE id = ?', [account.phone || null, JSON.stringify(account), account.id]);
    },
    async login(session) {
      // 同浏览器换号和同账号同端换设备都要替换会话，并在同一事务里清理旧订阅。
      await transaction(async connection => {
        const identity = [session.device, session.person, session.client];
        const match = 'device = ? OR (person = ? AND client_type = ?)';
        const [previous] = await connection.execute('SELECT binding FROM device_sessions WHERE ' + match + ' FOR UPDATE', identity);
        await connection.execute('DELETE FROM device_sessions WHERE ' + match, identity);
        await connection.execute('INSERT INTO device_sessions (device, token, binding, person, client_type, data) VALUES (?, ?, ?, ?, ?, ?)',
          [session.device, session.token, session.id, session.person, session.client, JSON.stringify(session)]);
        for (const { binding } of previous) await connection.execute('DELETE FROM account_push WHERE binding = ?', [binding]);
      });
    },
    session: async token => (await rows('SELECT data FROM device_sessions WHERE token = ?', [token]))[0],
    sessionById: async id => (await rows('SELECT data FROM device_sessions WHERE binding = ?', [id]))[0],
    async logout(session) {
      await transaction(async connection => {
        await connection.execute('DELETE FROM device_sessions WHERE device = ? AND token = ?', [session.device, session.token]);
        await connection.execute('DELETE FROM account_push WHERE binding = ?', [session.id]);
      });
    },
    async subscribe(item) {
      await pool.execute('REPLACE INTO account_push (hash, person, binding, data) VALUES (?, ?, ?, ?)',
        [item.hash, item.person, item.binding, JSON.stringify(item)]);
    },
    subscriptions: person => rows('SELECT data FROM account_push WHERE person = ?', [person]),
    subscription: async hash => (await rows('SELECT data FROM account_push WHERE hash = ?', [hash]))[0],
    async unsubscribe(hash, binding) {
      await pool.execute('DELETE FROM account_push WHERE hash = ? AND binding = ?', [hash, binding]);
    },
  };
}

async function fileStore(directory, demo) {
  await mkdir(directory, { recursive: true });
  const file = resolve(directory, 'store.json');
  let state;
  try {
    state = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    state = { tasks: demo ? Object.fromEntries(seed().map(task => [task.id, task])) : {} };
    await writeFile(file, JSON.stringify(state), { mode: 0o600 });
  }
  state.accounts ||= {};
  state.sessions ||= {};
  state.accountPush ||= {};
  for (const session of Object.values(state.sessions)) {
    if (session.client === 'mobile' || session.client === 'pc') continue;
    delete state.sessions[session.device];
    for (const item of Object.values(state.accountPush)) {
      if (item.binding === session.id) delete state.accountPush[item.hash];
    }
  }
  let pending = Promise.resolve();
  function update(edit) {
    const job = pending.then(async () => {
      const next = structuredClone(state);
      const result = edit(next);
      if (result === false) return result;
      await writeFile(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
      await rename(file + '.tmp', file);
      state = next;
      return result;
    });
    pending = job.catch(() => {});
    return job;
  }
  return {
    type: 'file', ping: async () => {},
    list: async () => Object.values(state.tasks).filter(task => !task.deletedAt),
    listDeleted: async (since, limit) => Object.values(state.tasks).filter(task => task.deletedAt >= since)
      .sort((left, right) => right.deletedAt.localeCompare(left.deletedAt) || right.id.localeCompare(left.id)).slice(0, limit),
    get: async id => state.tasks[id],
    insert: task => update(next => { next.tasks[task.id] = task; }),
    save: task => update(next => {
      if (next.tasks[task.id]?.version !== task.version - 1) return false;
      next.tasks[task.id] = task;
      return true;
    }),
    accounts: async () => Object.values(state.accounts),
    account: async id => Object.hasOwn(state.accounts, id) ? structuredClone(state.accounts[id]) : undefined,
    accountByPhone: async phone => Object.values(state.accounts).find(account => account.phone === phone),
    insertAccount: account => update(next => { next.accounts[account.id] = account; }),
    updateAccount: account => update(next => { next.accounts[account.id] = account; }),
    login: session => update(next => {
      const replaced = new Set();
      for (const item of Object.values(next.sessions)) {
        if (item.device === session.device || (item.person === session.person && item.client === session.client)) {
          delete next.sessions[item.device];
          replaced.add(item.id);
        }
      }
      next.sessions[session.device] = session;
      for (const item of Object.values(next.accountPush)) {
        if (replaced.has(item.binding)) delete next.accountPush[item.hash];
      }
    }),
    session: async token => Object.values(state.sessions).find(session => session.token === token),
    sessionById: async id => Object.values(state.sessions).find(session => session.id === id),
    logout: session => update(next => {
      if (next.sessions[session.device]?.token === session.token) delete next.sessions[session.device];
      for (const item of Object.values(next.accountPush)) {
        if (item.binding === session.id) delete next.accountPush[item.hash];
      }
    }),
    subscribe: item => update(next => { next.accountPush[item.hash] = item; }),
    subscriptions: async person => Object.values(state.accountPush).filter(item => item.person === person),
    subscription: async hash => state.accountPush[hash],
    unsubscribe: (hash, binding) => update(next => {
      if (next.accountPush[hash]?.binding === binding) delete next.accountPush[hash];
    }),
  };
}

export function openStore(env, directory) {
  if (env.TASKDESK_STORE === 'mysql') return mysqlStore(env);
  if (!env.TASKDESK_STORE || env.TASKDESK_STORE === 'file') return fileStore(directory, env.TASKDESK_ENABLE_DEMO === '1');
  throw new Error('TASKDESK_STORE 必须为 mysql 或 file');
}
