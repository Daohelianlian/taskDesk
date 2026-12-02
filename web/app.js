import { optimizeImage } from './lossless.js';
import { readUpdates } from './task-stream.js';
import { startVersionChecks, restoreVersionDraft } from './version.js';
import { openImageViewer } from './image-viewer.js';

const root = document.querySelector('#app');
const toast = document.querySelector('#toast');
const api = location.origin === 'https://web-j.escnsoft.com' ? 'https://api-erpapp.escnsoft.com/taskdesk' : '/taskdesk-api';
const sessionKey = 'taskdesk-session-v2';
const deviceKey = 'taskdesk-device';
const device = localStorage.getItem(deviceKey) || crypto.randomUUID();
localStorage.setItem(deviceKey, device);
localStorage.removeItem('taskdesk-demo-session');
const labels = { todo: '待处理', doing: '进行中', blocked: '有阻塞', review: '待确认', returned: '待修改', done: '已完成' };
const actions = { created: '派发任务', start: '开始处理', block: '反馈阻塞', reply: '补充说明', submit: '提交成果', approve: '确认完成', return: '退回修改', assign: '转派任务' };
const draft = () => ({ files: [], id: crypto.randomUUID() });
let session = readSession();
let board;
let members;
let trash;
let tab = 'inbox';
let teamGroup = '';
let newDraft = draft();
let actionDraft = draft();
let chatKind = 'message';
let taskLive;
let recorder;
let pressing;
let pendingForm;
let composingField;
let toastTimer;
let renderVersion = 0;
let routeKey;
const mediaUrls = new Set();

function readSession() {
  try { return JSON.parse(localStorage.getItem(sessionKey)) || null; } catch { return null; }
}
const escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const e = value => String(value ?? '').replace(/[&<>"']/g, character => escapeMap[character]);
const route = () => location.hash.slice(1) || '/';
const isTrashRoute = path => path === '/trash' || path?.startsWith('/trash/');
const ipad = /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
const manager = () => board?.person.role === 'manager';
const personName = id => board.people.find(person => person.id === id)?.name ||
  trash?.archivedPeople.find(person => person.id === id)?.name || '成员';
const dateText = date => date ? `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日截止` : '';
const meta = (...parts) => parts.filter(Boolean).map(e).join(' · ');
const calendar = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });
const deletedTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const eventTime = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const icons = {
  board: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11"/>',
  people: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/><circle cx="9" cy="7" r="4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  back: '<path d="m12 19-7-7 7-7m-7 7h14"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h8M4 6h.01M4 12h.01M4 18h.01"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0"/>',
};
const icon = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
const brand = '<a class="brand" href="#/"><img src="./icons/taskdesk-192.png" alt="" width="36" height="36"><span><strong>TaskDesk</strong><small>服装设计部</small></span></a>';
const back = `<a class="back" href="#/">${icon('back')} 返回工作台</a>`;
const backToTrash = `<a class="back" href="#/trash">${icon('back')} 返回回收站</a>`;
const badge = status => `<span class="status ${status}">${labels[status]}</span>`;
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const onIphone = /iPhone|iPad|iPod/.test(navigator.userAgent);
const worker = 'serviceWorker' in navigator
  ? navigator.serviceWorker.register('./sw.js', { scope: './' }).then(() => navigator.serviceWorker.ready).catch(() => null)
  : Promise.resolve(null);
let activeWorker;
void worker.then(registration => { activeWorker = registration; });

async function request(path, { token = session?.token, body, method = 'GET', file = false, stream = false, signal } = {}) {
  const headers = new Headers();
  if (token) headers.set('Authorization', 'Bearer ' + token);
  if (body && !(body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(body);
  }
  const response = await fetch(api + path, { headers, body, method, signal });
  if (!response.ok) {
    const value = await response.json().catch(() => ({}));
    throw Object.assign(new Error(value.error || '请求失败，请重试'), { status: response.status, token });
  }
  if (response.status === 204) return;
  if (stream) return response.body;
  if (file && !response.headers.get('content-type')?.includes('application/json')) return response.blob();
  return response.json();
}

function flash(message) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3000);
}

function navigate(path, replace = true) {
  if (path !== route() || replace) history[replace ? 'replaceState' : 'pushState'](null, '', '#' + path);
  showRoute();
}

function badgeCount() {
  if (board && !board.person.mustChange) void Promise.resolve(navigator.setAppBadge?.(board.badge)).catch(() => {});
}

async function refresh() {
  const snapshot = session;
  if (!snapshot) return;
  const data = await request('/board', { token: snapshot.token });
  if (session !== snapshot || data.binding !== snapshot.binding) return;
  board = data;
  badgeCount();
}

async function syncBinding(value) {
  if (!('caches' in window)) return;
  const registration = activeWorker || await Promise.race([worker, new Promise(resolve => setTimeout(resolve, 750))]);
  if (registration?.active) {
    const acknowledged = await new Promise(resolve => {
      const channel = new MessageChannel();
      const timeout = setTimeout(() => { channel.port1.close(); resolve(false); }, 750);
      channel.port1.onmessage = () => {
        clearTimeout(timeout);
        channel.port1.close();
        resolve(true);
      };
      registration.active.postMessage({ type: 'taskdesk-bind', value }, [channel.port2]);
    });
    if (acknowledged) return;
  }
  const state = await caches.open('taskdesk-device-v1');
  const address = new URL('./_device', location.href).href;
  if (value) await state.put(address, new Response(JSON.stringify(value)));
  else await state.delete(address);
  for (const notification of await registration?.getNotifications() || []) notification.close();
  await navigator.clearAppBadge?.();
}

let sessionChange = Promise.resolve();
function useSession(next, persist = true, expected) {
  const current = sessionChange.then(async () => {
    if (expected && session !== expected) return;
    if (!persist && readSession()?.binding !== next?.binding) return;
    if (session?.binding === next?.binding && board) return;
    const previous = session;
    session = next;
    board = undefined;
    members = undefined;
    trash = undefined;
    tab = 'inbox';
    teamGroup = '';
    newDraft = draft();
    actionDraft = draft();
    chatKind = 'message';
    if (!next || previous?.binding !== next.binding) history.replaceState(null, '', '#/');
    if (persist) {
      if (next) localStorage.setItem(sessionKey, JSON.stringify(next));
      else localStorage.removeItem(sessionKey);
    }
    showRoute();
    await syncBinding(next ? { id: next.binding, person: next.person.id } : null).catch(() => {});
    if (next) {
      await refresh();
      showRoute();
    }
  });
  sessionChange = current.catch(() => {});
  return current;
}

async function logout({ remote = true } = {}) {
  const previous = session;
  await useSession(null, true, previous);
  if (remote && previous) await request('/session/logout', { method: 'POST', token: previous.token }).catch(() => {});
}

function authMarkup(content) {
  return `<main class="auth">
    ${brand}
    <div class="auth-form">${content}</div>
    <div class="auth-visual">
      <img class="auth-photo" src="./studio-table.jpg" alt="" width="896" height="1120" fetchpriority="high">
    </div>
  </main>`;
}

function entryMarkup() {
  return authMarkup(`<h1>登录工作台</h1>
      <form id="login">
        <label class="field">账号<input name="phone" autocomplete="username" maxlength="20" placeholder="手机号或管理员账号" required></label>
        <div class="field">
          <label for="login-password">密码</label>
          <div class="password-input">
            <input id="login-password" name="password" type="password" autocomplete="current-password" required>
            <button id="toggle-password" type="button" aria-controls="login-password">显示密码</button>
          </div>
        </div>
        <p id="form-error" class="error" role="alert"></p>
        <button class="primary">登录</button>
      </form>
      <p class="auth-hint"><strong>首次登录</strong><span>手机号账号的初始密码为手机号。</span></p>`);
}

function passwordMarkup() {
  return authMarkup(`
    <h1>设置新密码</h1><p class="meta">设置好密码后即可进入工作台</p>
    <form id="password">
      <label class="field">新密码<input name="password" type="password" autocomplete="new-password" minlength="6" required placeholder="至少 6 个字符"></label>
      <label class="field">确认密码<input name="confirmation" type="password" autocomplete="new-password" required placeholder="再次输入新密码"></label>
      <p id="form-error" class="error" role="alert"></p>
      <button class="primary">保存密码</button>
      <button class="plain" id="logout" type="button">换一个账号</button>
    </form>`);
}

function taskList(tasks, empty = '暂无任务', inTrash = false) {
  if (!tasks.length) return `<p class="empty task-empty">${icon('list')}${e(empty)}</p>`;
  return `<div class="list-labels" aria-hidden="true"><span>任务</span><span>${inTrash ? '删除时间' : '截止日期'}</span><span>状态</span></div>
    <ul class="task-list">${tasks.map(task => {
      const date = inTrash ? task.deletedAt : task.due;
      return `<li><a class="task-row" href="#/${inTrash ? 'trash' : 'task'}/${e(task.id)}">
      <span class="task-name"><strong>${e(task.title)}</strong><small>${meta(manager() ? personName(task.assignee) + '执行' : null, personName(task.creator) + '派单')}</small></span>
      <span class="task-due">${date ? `<time datetime="${e(date)}">${e(inTrash ? deletedTime.format(new Date(date)) : dateText(date))}</time>` : ''}</span>
      ${badge(task.status)}${icon('right')}</a></li>`;
    }).join('')}</ul>`;
}

function employees() {
  return board.people.filter(person => person.role === 'employee' && person.active);
}
function workFor(id) {
  return board.tasks.filter(task => task.assignee === id && task.status !== 'done');
}
function employeeGroups(excluded) {
  const available = employees().filter(person => person.id !== excluded);
  return board.groups.map(group => ({ group, people: available.filter(person => person.group === group) }))
    .filter(entry => entry.people.length);
}
function employeeOptions(value = '') {
  return employeeGroups().map(({ group, people }) => {
    const options = people.map(person => `<option value="${e(person.id)}"${person.id === value ? ' selected' : ''}>${e(person.name)} · ${workFor(person.id).length} 项未完成</option>`).join('');
    return `<optgroup label="${e(group)}">${options}</optgroup>`;
  }).join('');
}

function notificationHint() {
  if (board.pushEnabled || !board.pushKey) return '';
  const hint = onIphone && !standalone() ? ['添加到主屏幕，接收任务通知', '查看']
    : globalThis.Notification?.permission === 'denied' ? ['通知已关闭', '设置'] : ['接收任务通知'];
  return `<div class="notice">${icon('bell')}<span>${hint[0]}</span>
    ${hint[1] ? `<a href="#/settings">${hint[1]}</a>` : '<button type="button" class="plain" id="enable-push">开启</button>'}</div>`;
}

function teamTaskList() {
  const groups = board.groups.filter(group => !teamGroup || teamGroup === group).map(group => {
    const people = board.people.filter(person => person.role === 'employee' && person.group === group &&
      (person.active || workFor(person.id).length));
    return `<section class="team"><h2>${e(group)}</h2>${people.map(person => `<details>
      <summary>${e(person.name)} <span class="meta">${workFor(person.id).length} 项未完成</span></summary>${taskList(workFor(person.id))}
    </details>`).join('') || '<p class="meta">暂无成员</p>'}</section>`;
  });
  return groups.join('') || '<p class="empty task-empty">暂无部门</p>';
}

function boardTaskView() {
  const tasks = board.tasks;
  const managing = manager();
  const pending = managing ? tasks.filter(task => task.status === 'review' && task.reviewer === board.person.id)
    : tasks.filter(task => ['todo', 'returned'].includes(task.status));
  const working = managing ? [] : tasks.filter(task => ['doing', 'blocked', 'review'].includes(task.status));
  const options = managing ? [['inbox', '待我确认', pending.length], ['team', '团队任务'], ['all', '全部', tasks.length]]
    : [['inbox', '待处理', pending.length], ['working', '进行中', working.length], ['all', '全部', tasks.length]];
  let list;
  if (tab === 'team' && managing) {
    list = `<div class="filter"><label for="team-group">部门</label><select id="team-group"><option value="">全部</option>${board.groups.map(group =>
      `<option value="${e(group)}"${teamGroup === group ? ' selected' : ''}>${e(group)}</option>`).join('')}</select></div>
      <div id="team-task-list">${teamTaskList()}</div>`;
  } else if (tab === 'all') list = taskList(tasks);
  else if (tab === 'working' && !managing) list = taskList(working, '暂无进行中的任务');
  else list = taskList(pending, managing ? '暂无待确认任务' : '暂无待处理任务');
  return { options, list };
}

function boardMarkup() {
  const managing = manager();
  const { options, list } = boardTaskView();
  const blocked = managing ? board.tasks.filter(task => task.status === 'blocked' && task.creator === board.person.id) : [];
  return `<main class="board ${managing ? 'with-board-footer' : ''}">
    <div class="board-heading">
      <div class="board-intro"><p class="board-date">${e(calendar.format(new Date()))}</p>
        <h1>${managing ? '任务工作台' : '我的任务'}</h1>
        ${managing ? '<div class="mobile-management"><a class="plain" href="#/people">人员管理</a><a class="plain" href="#/trash">回收站</a></div>' : ''}
        ${managing ? `<div class="board-action"><a class="primary" href="#/new">${icon('plus')}新建任务</a></div>` : ''}
      </div>
      <img class="board-photo" src="./studio-table.jpg" alt="" width="896" height="1120">
    </div>
    ${notificationHint()}
    <section class="task-section" aria-labelledby="task-list-heading">
      <h2 id="task-list-heading">任务清单</h2>
      <nav class="tabs" aria-label="任务范围">${options.map(([id, name, count]) =>
        `<button type="button" data-tab="${id}" aria-controls="board-task-list" aria-pressed="${tab === id}">${name}${count === undefined ? '' : ` <span>${count}</span>`}</button>`).join('')}</nav>
      <div id="board-task-list">${list}</div>
    </section>
    ${blocked.length ? `<section id="board-follow-up" class="task-section follow-up" aria-labelledby="follow-up-heading"${tab === 'inbox' ? '' : ' hidden'}>
      <h2 id="follow-up-heading">待跟进</h2>${taskList(blocked)}</section>` : ''}
  </main>`;
}

function fileInputs() {
  return `<input hidden type="file" id="camera" accept="image/*" capture="environment">
    <input hidden type="file" id="video" accept="video/*" capture="environment">
    <input hidden type="file" id="media" accept="image/*,video/*,audio/*" multiple>`;
}
function picker() {
  return `<div class="actions"><button class="plain" type="button" data-picker="camera">拍照</button>
    <button class="plain" type="button" data-picker="video">拍视频</button>
    <button class="plain" type="button" data-picker="media">选附件</button></div>`;
}

function attachmentDraftMarkup(value) {
  return value.files.map(({ file, state, voice }, index) => `<div class="picked-item"><span>${e(file.name)}${state === 'working' ? ' · 正在压缩' : ''}</span>
    ${voice ? `<button class="plain" type="button" data-transcribe="${index}">转写</button>` : ''}
    <button class="plain" type="button" data-remove="${index}" aria-label="移除${e(file.name)}">移除</button></div>`).join('');
}

function workloadMarkup(id) {
  if (!id) return '';
  const list = workFor(id);
  return `<details class="workload" open><summary>${e(personName(id))}手上有 ${list.length} 项未完成任务</summary>
    ${list.map(task => `<div class="task-row"><span><strong>${e(task.title)}</strong><small>${meta(personName(task.creator) + '派单', dateText(task.due))}</small></span>${badge(task.status)}</div>`).join('')}
  </details>`;
}

function composeMarkup() {
  return `<main class="page with-footer">${back}<h1>新建任务</h1>
    <form id="new-task" class="compose panel">
      <label class="field">执行人<select name="assignee" required><option value="">按部门选择员工</option>${employeeOptions(newDraft.assignee)}</select></label>
      <div id="workload">${workloadMarkup(newDraft.assignee)}</div>
      <label class="field">任务说明<textarea name="description" rows="6" maxlength="2000" placeholder="例如：调整样衣袖口宽度，并提交修改前后的对比照片">${e(newDraft.description)}</textarea></label>
      <label class="field title-field">任务标题<input name="title" maxlength="100" value="${e(newDraft.title)}" placeholder="自动生成，可修改"></label>
      <label class="due">截止日期 <input type="date" name="due" value="${e(newDraft.due)}"></label>
      <div id="picked" class="file-list">${attachmentDraftMarkup(newDraft)}</div>${fileInputs()}
      <p id="form-error" class="error" role="alert"></p>
      <div class="composer-foot">
        <p id="voice-status" class="meta" role="status"></p>
        <div class="composer-actions">
          <button class="secondary" id="focus-text" type="button">打字</button>
          <button class="secondary hold" id="hold" type="button" aria-label="按住说话，或用键盘开始与结束录音">按住说话</button>
          <button class="secondary more" id="toggle-picker" type="button" aria-label="添加附件" aria-expanded="false">＋</button>
          <button class="primary" id="send-task">派单</button>
        </div>
        <div id="picker-menu" hidden>${picker()}</div>
      </div>
    </form></main>`;
}

function fileMarkup(task, files) {
  return files.length ? `<div class="file-list">${files.map(file => `<div class="file-item">
    <button class="secondary" type="button" data-file="${e(file.id)}" data-task="${e(task.id)}" data-type="${e(file.type)}" data-name="${e(file.name)}">查看 ${e(file.name || '附件')}</button>
  </div>`).join('')}</div>` : '';
}

function chatActions(task) {
  const id = board.person.id;
  if (task.status === 'review' && task.reviewer === id) return ['approve', 'return'];
  if (task.status === 'blocked' && task.creator === id) return ['reply'];
  if (task.assignee !== id || !['todo', 'doing', 'returned', 'blocked'].includes(task.status)) return [];
  return ['submit', ...(task.status !== 'doing' ? ['start'] : []), ...(task.status !== 'blocked' ? ['block'] : [])];
}

const canChat = task => [task.assignee, task.creator, task.reviewer].includes(board.person.id);
const canAssign = task => manager() && task.status !== 'done';
const chatHints = { submit: '填写交稿说明或添加附件', return: '填写退回原因或添加附件', block: '说明遇到的阻塞',
  reply: '填写补充说明或添加附件', approve: '可填写验收意见', start: '可填写处理说明' };

function chatMenu(task, inTrash) {
  const buttons = inTrash ? '' : chatActions(task).map(kind =>
    `<button type="button" data-chat-kind="${kind}" class="${kind === 'return' ? 'danger' : 'secondary'}">${actions[kind]}</button>`).join('');
  const visibility = manager() ? `<form id="task-visibility" data-task="${e(task.id)}">
    <button class="${inTrash ? 'secondary' : 'danger'}" name="kind" value="${inTrash ? 'restore' : 'delete'}">${inTrash ? '恢复任务' : '删除任务'}</button>
    <p class="error" role="alert"></p></form>` : '';
  if (!buttons && !visibility) return '';
  return `<details class="chat-menu"><summary aria-label="任务操作">任务操作</summary><div class="chat-menu-items">
    ${buttons}${!inTrash && canAssign(task) ? '<button class="secondary" type="button" id="open-assign" aria-haspopup="dialog" aria-controls="assign-dialog">转派任务</button>' : ''}${visibility}
  </div></details>`;
}

function chatFacts(task, inTrash) {
  return `${badge(task.status)} <span class="meta">${meta(personName(task.creator) + '派单', personName(task.assignee) + '执行',
    task.reviewer !== task.creator && personName(task.reviewer) + '验收', dateText(task.due),
    inTrash && '删除于 ' + deletedTime.format(new Date(task.deletedAt)))}</span>`;
}

function chatEvent(task, event) {
  const own = board.person.id === event.by;
  const created = event.kind === 'created';
  const content = created ? { text: task.description, attachments: task.attachments } : event;
  const action = event.kind === 'message' ? '' : actions[event.kind] || '更新任务';
  const time = `<time datetime="${e(event.at)}">${eventTime.format(new Date(event.at))}</time>`;
  const name = e(personName(event.by));
  if (!content.text && !content.attachments?.length) {
    return `<li class="chat-system">${name} · ${action} · ${time}</li>`;
  }
  return `<li class="chat-message ${own ? 'chat-own' : ''}">
    <span class="avatar" aria-hidden="true">${e([...personName(event.by)][0])}</span>
    <div class="chat-entry"><div class="meta">${name} · ${time}</div>
      <div class="chat-bubble">${action ? `<strong class="chat-action">${action}</strong>` : ''}
        ${content.text ? `<p class="description">${e(content.text)}</p>` : ''}${fileMarkup(task, content.attachments || [])}</div></div></li>`;
}

function chatComposer(task) {
  return `<form id="task-action" class="chat-composer" data-task="${e(task.id)}">
    <input type="hidden" name="version" value="${task.version}">
    ${fileInputs()}<div class="chat-draft-extras">
      <p id="voice-status" class="meta" role="status"></p>
      <div id="picked" class="file-list">${attachmentDraftMarkup(actionDraft)}</div>
      <p id="form-error" class="error" role="alert"></p>
      <div id="chat-mode" class="chat-mode" hidden><strong></strong><button class="plain" id="cancel-chat-kind" type="button">取消操作</button></div>
    </div>
    <div class="chat-input-row">
      <button class="secondary more" id="toggle-picker" type="button" aria-label="添加附件" aria-expanded="false">＋</button>
      <textarea name="note" aria-label="输入消息" rows="1" maxlength="2000" placeholder="输入消息">${e(actionDraft.note)}</textarea>
      <button class="primary" id="send-chat" name="kind" value="message">发送</button>
    </div><div id="picker-menu" class="chat-picker" hidden><div class="actions">${picker()}<button id="record" type="button" class="plain">录语音</button></div></div>
  </form>`;
}

function assignDialog(task) {
  const groups = employeeGroups(task.assignee);
  const choices = groups.map(({ group, people }) => `<fieldset class="assign-group"><legend class="meta">${e(group)}</legend>
    ${people.map(person => `<label class="assign-person"><input type="radio" name="assignee" value="${e(person.id)}" required>
      <span>${e(person.name)}</span><span class="meta">${workFor(person.id).length} 项未完成</span></label>`).join('')}</fieldset>`).join('');
  return `<dialog id="assign-dialog" class="assign-dialog" aria-labelledby="assign-heading">
    <form id="assign" data-task="${e(task.id)}">
      <h2 id="assign-heading" tabindex="-1" autofocus>选择新执行人</h2>
      <input type="hidden" name="version" value="${task.version}">
      ${choices ? `<div class="assign-people">${choices}</div>` : '<p class="meta">暂无其他在岗员工</p>'}
      <p class="error" role="alert"></p>
      <div class="actions"><button class="secondary" type="button" id="cancel-assign">${choices ? '取消' : '关闭'}</button>
        ${choices ? '<button class="primary" type="submit">确认转派</button>' : ''}</div>
    </form></dialog>`;
}

function detailMarkup(task, inTrash = false) {
  if (!task) return `<main class="page">${inTrash ? backToTrash : back}<h1>找不到这项任务</h1></main>`;
  if (!inTrash && chatKind !== 'message' && !chatActions(task).includes(chatKind)) chatKind = 'message';
  const events = task.events.length ? task.events : [{ kind: 'created', by: task.creator, at: task.updatedAt }];
  return `<main class="conversation" data-task="${e(task.id)}" data-version="${task.version}" data-events="${task.events.length}"
    data-status="${e(task.status)}" data-assignee="${e(task.assignee)}">
    <header class="chat-header">
      <a class="chat-back" href="#/${inTrash ? 'trash' : ''}" aria-label="${inTrash ? '返回回收站' : '返回工作台'}">${icon('back')}</a>
      <div class="chat-title"><h1 title="${e(task.title)}">${e(task.title)}</h1><div id="chat-facts">${chatFacts(task, inTrash)}</div></div>
      <div id="chat-tools">${chatMenu(task, inTrash)}</div>
    </header>
    <section class="chat-thread" aria-label="任务对话" tabindex="0">
      <ol class="chat-events" role="log" aria-live="polite">${events.map(event => chatEvent(task, event)).join('')}</ol>
    </section>
    ${!inTrash && canChat(task) ? chatComposer(task) : ''}
    ${!inTrash && canAssign(task) ? assignDialog(task) : ''}
  </main>`;
}

function trashMarkup(path) {
  if (trash && path.startsWith('/trash/')) return detailMarkup(trash.tasks.find(task => task.id === path.slice(7)), true);
  const content = trash ? taskList(trash.tasks, '回收站为空', true)
    : trash === null ? '<div class="loading"><p>回收站暂时无法加载</p><button class="secondary" id="retry-trash">重试</button></div>'
      : '<p class="loading" role="status">正在读取回收站…</p>';
  return `<main class="page">${back}<h1>回收站</h1><p class="meta">显示最近三个月内删除的最新 100 条任务</p>
    <section class="task-section" aria-label="已删除任务">${content}</section></main>`;
}

function memberFields(person = {}) {
  return `<label class="field">姓名<input name="name" value="${e(person.name)}" maxlength="30" required></label>
    <label class="field">手机号<input name="phone" value="${e(person.phone)}" type="tel" inputmode="tel" maxlength="20" required></label>
    ${person.role === 'manager' ? '' : `<div class="department-field">
      <label class="field">部门<input name="group" value="${e(person.group)}" maxlength="40" autocomplete="off" required placeholder="输入部门名称"></label>
      <div class="department-suggestions" role="group" aria-label="已有部门" hidden></div>
    </div>`}`;
}

function departmentSuggestions(field) {
  const panel = field.closest('.department-field').querySelector('.department-suggestions');
  const key = value => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
  const query = key(field.value);
  const options = (members?.groups || []).filter(name => key(name).includes(query));
  options.sort((left, right) => Number(key(right).startsWith(query)) - Number(key(left).startsWith(query)));
  panel.innerHTML = options.slice(0, 6).map(name =>
    `<button class="secondary" type="button" data-department="${e(name)}">${e(name)}</button>`).join('');
  panel.hidden = !options.length;
}
function membersMarkup() {
  const { people: list, groups, roles = [] } = members;
  const managers = list.filter(person => person.role === 'manager');
  const editor = person => `<details class="panel"><summary>${e(person.name)} <span class="meta">${e(person.phone || '未开通')} · ${person.active ? '在岗' : '已停用'}</span></summary>
      <form data-member="${e(person.id)}">${memberFields(person)}<p class="error" role="alert"></p><div class="actions">
        <button class="primary" name="kind" value="edit">保存</button><button class="secondary" name="kind" value="reset" formnovalidate>重置密码</button>
        ${person.role === 'employee' ? `<button class="${person.active ? 'danger' : 'secondary'}" name="kind" value="${person.active ? 'disable' : 'enable'}" formnovalidate>${person.active ? '停用' : '启用'}</button>` : ''}
      </div></form></details>`;
  return `<main class="page members">${back}<h1>人员管理</h1>
    <details class="panel" ${list.length ? '' : 'open'}><summary>${board.person.superAdmin ? '新增人员' : '新增员工'}</summary><form id="member-new">
      ${roles.length ? `<label class="field">角色<select name="role"><option value="employee">员工</option>${roles.map(role =>
        `<option value="${e(role.id)}">${e(role.name)}</option>`).join('')}</select></label>` : ''}
      ${memberFields()}<p class="meta">首次登录用手机号作为密码</p><p class="error" role="alert"></p><button class="primary">开通账号</button></form></details>
    ${managers.length ? `<section class="team"><h2>管理者</h2>${managers.map(editor).join('')}</section>` : ''}
    ${groups.map(group => `<section class="team"><h2>${e(group)}</h2>${list.filter(person => person.group === group).map(editor).join('')}</section>`).join('')}</main>`;
}

function settingsMarkup() {
  const hint = onIphone && !standalone() ? 'Safari → 分享 → 添加到主屏幕，再打开工作台。'
    : globalThis.Notification?.permission === 'denied' ? '请在系统设置里允许 TaskDesk 通知。'
      : board.pushEnabled ? '通知已开启' : '开启后接收派单与交稿提醒';
  return `<main class="page">${back}<h1>账号与通知</h1><section class="panel"><h2>${e(board.person.name)}</h2><p class="meta">${e(hint)}</p>
    <div class="actions">
      ${board.pushKey && !(onIphone && !standalone()) ? `<button class="secondary" id="${board.pushEnabled ? 'test-push' : 'enable-push'}">${board.pushEnabled ? '测试通知' : '开启通知'}</button>` : ''}
      <button class="secondary" id="logout">退出账号</button>
    </div></section></main>`;
}

function currentDraft() {
  return route() === '/new' ? newDraft : actionDraft;
}

function workspaceMarkup(path, content) {
  const person = board.person.name;
  let page = '';
  if (path.startsWith('/task/')) page = '任务详情';
  else if (path === '/settings') page = '账号与通知';
  else if (path === '/new' && manager()) page = '新建任务';
  else if (path === '/people' && manager()) page = '人员管理';
  else if (isTrashRoute(path) && manager()) page = '回收站';
  const nav = (href, label, glyph, current) => `<a href="#${href}"${current ? ` aria-current="${current}"` : ''}>${icon(glyph)}${label}</a>`;
  const boardCurrent = !page ? 'page' : path === '/new' || path.startsWith('/task/') ? 'location' : '';
  return `<div class="workspace">
    <aside class="sidebar">${brand}<nav class="side-nav" aria-label="工作区">
      ${nav('/', '任务工作台', 'board', boardCurrent)}
      ${manager() ? nav('/people', '人员管理', 'people', path === '/people' ? 'page' : '') : ''}
      ${manager() ? nav('/trash', '回收站', 'list', isTrashRoute(path) ? (path === '/trash' ? 'page' : 'location') : '') : ''}
      ${nav('/settings', '账号与通知', 'bell', path === '/settings' ? 'page' : '')}
    </nav></aside>
    <div class="workspace-body"><header class="top">
      <div class="top-brand">${brand}</div>
      <div class="breadcrumbs">${page ? `<a href="#/">工作台</a>${icon('right')}<span>${page}</span>` : '<span>工作台</span>'}</div>
      <a class="person" href="#/settings" aria-label="${e(person)}，账号与通知">
        <span class="avatar" aria-hidden="true">${e([...person][0])}</span><span class="person-name">${e(person)}</span>${icon('right')}
      </a>
    </header>${content}</div>
  </div>`;
}

function showRoute() {
  const path = route();
  if (path !== routeKey) {
    if (pressing) pressing.released = true;
    if (recorder?.state === 'recording') recorder.stop();
    if (routeKey?.startsWith('/task/') && path !== routeKey) {
      actionDraft = draft();
      chatKind = 'message';
    }
    if (isTrashRoute(routeKey) && !isTrashRoute(path)) trash = undefined;
    routeKey = path;
    root.scrollTop = 0;
  }
  renderVersion++;
  document.querySelector('.photo-viewer')?.close();
  chatImages.disconnect();
  mediaUrls.forEach(url => URL.revokeObjectURL(url));
  mediaUrls.clear();
  if (!session) root.innerHTML = entryMarkup();
  else if (!board) root.innerHTML = '<p class="loading">正在打开工作台…</p>';
  else if (board.person.mustChange) root.innerHTML = passwordMarkup();
  else {
    let content;
    if (path === '/new' && manager()) content = composeMarkup();
    else if (path === '/people' && manager()) content = members ? membersMarkup() : `<main class="page">${back}<h1>人员管理</h1><p class="loading">正在读取人员…</p></main>`;
    else if (isTrashRoute(path) && manager()) content = trashMarkup(path);
    else if (path === '/settings') content = settingsMarkup();
    else if (path.startsWith('/task/')) content = detailMarkup(board.tasks.find(task => task.id === path.slice(6)));
    else content = boardMarkup();
    root.innerHTML = workspaceMarkup(path, content);
  }
  if (root.querySelector('.conversation')) {
    setChatKind(chatKind);
    scrollChat();
    observeChatImages();
  }
  syncTaskLive();
}

function scrollChat() {
  const thread = root.querySelector('.chat-thread');
  if (thread) thread.scrollTop = thread.scrollHeight;
}

const nearChatEnd = thread => thread && thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
const chatImages = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    chatImages.unobserve(target);
    if (target.isConnected && !target.dataset.full) void showFile(target).catch(() => {});
  }
});

function observeChatImages() {
  for (const button of root.querySelectorAll('.chat-events [data-type^="image/"]:not([data-preview])')) {
    button.dataset.preview = '1';
    chatImages.observe(button);
  }
}

function sizeChatInput() {
  const field = root.querySelector('.chat-composer textarea');
  if (!field) return;
  field.style.height = '';
  field.style.height = field.scrollHeight + 2 + 'px';
}

function setChatKind(kind) {
  chatKind = kind;
  const form = root.querySelector('.chat-composer');
  if (!form) return;
  const mode = form.querySelector('#chat-mode');
  mode.hidden = kind === 'message';
  mode.querySelector('strong').textContent = actions[kind] || '';
  const send = form.querySelector('#send-chat');
  send.value = kind;
  send.textContent = kind === 'message' ? '发送' : actions[kind];
  form.elements.note.placeholder = chatHints[kind] || '输入消息';
  sizeChatInput();
}

function updateChatTask(task, people = []) {
  const previous = board.tasks.find(item => item.id === task.id);
  if (previous?.version > task.version) task = previous;
  board.tasks = [task, ...board.tasks.filter(item => item.id !== task.id)];
  for (const person of people) {
    const known = board.people.find(item => item.id === person.id);
    if (known) known.name = person.name;
    else board.people.push(person);
  }
  const id = board.person.id;
  board.badge = board.tasks.filter(item => (item.status === 'review' && item.reviewer === id) ||
    (item.assignee === id && ['todo', 'returned'].includes(item.status))).length;
  badgeCount();

  if (route() !== '/task/' + task.id) return;
  const view = root.querySelector('.conversation');
  if (!view || view.dataset.task !== task.id) return showRoute();
  if (task.version <= Number(view.dataset.version)) return;
  const thread = view.querySelector('.chat-thread');
  const follow = nearChatEnd(thread);
  const start = Number(view.dataset.events);
  view.querySelector('.chat-events').insertAdjacentHTML('beforeend', task.events.slice(start).map(event => chatEvent(task, event)).join(''));
  view.dataset.events = task.events.length;
  view.dataset.version = task.version;
  view.querySelector('#chat-facts').innerHTML = chatFacts(task, false);
  if (view.dataset.status !== task.status || view.dataset.assignee !== task.assignee) {
    view.querySelector('#chat-tools').innerHTML = chatMenu(task, false);
    if (!canAssign(task) || view.dataset.assignee !== task.assignee) view.querySelector('#assign-dialog')?.remove();
    if (canAssign(task) && !view.querySelector('#assign-dialog')) view.insertAdjacentHTML('beforeend', assignDialog(task));
    if (chatKind !== 'message' && !chatActions(task).includes(chatKind)) setChatKind('message');
    view.dataset.status = task.status;
    view.dataset.assignee = task.assignee;
  }
  for (const form of view.querySelectorAll('#task-action, #assign')) form.elements.version.value = task.version;
  observeChatImages();
  if (follow) scrollChat();
}

function syncTaskLive() {
  const id = /^\/task\/([a-z0-9-]{1,40})$/.exec(route())?.[1];
  const watching = id && board && session && !board.person.mustChange && !document.hidden && navigator.onLine;
  if (watching && taskLive?.id === id && taskLive.session === session) return;
  taskLive?.controller.abort();
  taskLive = undefined;
  if (!watching) return;
  const watch = { id, session, controller: new AbortController() };
  taskLive = watch;
  void followTask(watch);
}

async function followTask(watch) {
  const { controller, id, session: user } = watch;
  const path = '/tasks/' + id;
  const isWatching = () => taskLive === watch && !controller.signal.aborted && !document.hidden && route() === '/task/' + id;
  const options = { token: user.token, signal: controller.signal };
  let retry = true;
  try {
    const body = await request(path + '/live', { ...options, stream: true });
    await readUpdates(body, controller, async frame => {
      if (!isWatching()) return false;
      if (frame.removed) throw Object.assign(new Error('任务已移除'), { status: 404 });
      const displayed = Number(root.querySelector('.conversation')?.dataset.version) || 0;
      if (frame.version > displayed) {
        const data = await request(path, options);
        if (!isWatching()) return false;
        updateChatTask(data.task, data.people);
      }
      const view = root.querySelector('.conversation');
      if (isWatching() && view?.dataset.task === id && Number(view.dataset.version) >= frame.version) {
        void request(path + '/live/read', { ...options, method: 'POST', body: { stream: frame.stream, version: frame.version } }).catch(() => {});
      }
    });
  } catch (error) {
    if (!isWatching()) return;
    if ([403, 404].includes(error.status)) {
      retry = false;
      board.tasks = board.tasks.filter(task => task.id !== id);
      showRoute();
    } else if (error.status === 401) {
      retry = false;
      await handleError(error);
    }
  } finally {
    if (retry && taskLive === watch) setTimeout(() => {
      if (taskLive !== watch) return;
      taskLive = undefined;
      syncTaskLive();
    }, 1500);
  }
}

async function fetchMembers() {
  if (!manager() || route() !== '/people') return;
  const user = session;
  try {
    const result = await request('/accounts');
    if (session === user && route() === '/people') {
      members = result;
      showRoute();
    }
  } catch (error) { await handleError(error); }
}

async function fetchTrash() {
  if (!manager() || !isTrashRoute(route())) return;
  const user = session;
  try {
    const result = await request('/tasks/trash');
    if (session === user && isTrashRoute(route())) {
      trash = result;
      showRoute();
    }
  } catch (error) {
    if (session !== user || !isTrashRoute(route())) return;
    if (!trash && error.status !== 401) { trash = null; showRoute(); }
    else await handleError(error);
  }
}

function showFiles() {
  const picked = document.querySelector('#picked');
  if (picked) picked.innerHTML = attachmentDraftMarkup(currentDraft());
}

function addFile(file, voice = false) {
  const value = currentDraft();
  if (value.files.length >= 3) { flash('最多添加 3 个附件'); return; }
  if (file.size > 45 * 1024 * 1024) { flash('附件过大'); return; }
  const entry = { file, voice: voice || file.type.startsWith('audio/'), state: file.type === 'image/png' ? 'working' : '' };
  value.files.push(entry);
  showFiles();
  entry.ready = optimizeImage(file).then(result => {
    entry.file = result;
    entry.state = '';
    if (value === currentDraft()) showFiles();
  });
  return entry;
}

function voiceStatus(message) {
  const status = root.querySelector('#voice-status');
  if (status) status.textContent = message;
}

async function transcribe(entry) {
  if (!entry?.voice || entry.transcribing) return;
  const value = currentDraft();
  const user = session;
  const field = route() === '/new' ? 'description' : 'note';
  entry.transcribing = true;
  voiceStatus('正在转写…');
  try {
    const data = new FormData();
    data.append('audio', entry.file, entry.file.name);
    const result = await request('/asr', { method: 'POST', body: data });
    if (session !== user || value !== currentDraft() || !value.files.includes(entry)) return;
    if (entry.transcript) { voiceStatus('这段录音已转写'); return; }
    entry.transcript = true;
    value[field] = [value[field], result.text].filter(Boolean).join('\n').slice(0, 2000);
    const description = root.querySelector('[name="' + field + '"]');
    if (description) description.value = value[field];
    if (field === 'note') sizeChatInput();
    if (field === 'description' && !value.title) {
      value.title = result.title;
      root.querySelector('[name="title"]').value = result.title;
    }
    voiceStatus('已转写，可修改');
  } catch (error) {
    if (session === user && value === currentDraft()) {
      if (error.status === 401) await handleError(error);
      else voiceStatus(error.message + '，可手动填写');
    }
  } finally { entry.transcribing = false; }
}

async function startRecording(button, hold) {
  if (!navigator.mediaDevices?.getUserMedia || !globalThis.MediaRecorder) {
    return flash('麦克风不可用，可以上传已有录音');
  }
  const version = renderVersion;
  const form = currentDraft();
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  if (version !== renderVersion || hold?.released) {
    stream.getTracks().forEach(track => track.stop());
    return;
  }
  let local;
  try {
    local = new MediaRecorder(stream);
    recorder = local;
    const chunks = [];
    local.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    const timeout = setTimeout(() => { if (local.state === 'recording') local.stop(); }, 90_000);
    local.onstop = () => {
      clearTimeout(timeout);
      stream.getTracks().forEach(track => track.stop());
      if (recorder === local) recorder = undefined;
      button.textContent = button.id === 'hold' ? '按住说话' : '录语音';
      if (version !== renderVersion || form !== currentDraft()) return;
      if (!chunks.length) return voiceStatus(hold?.cancelled ? '已取消录音' : '录音太短，请再试一次');
      if (hold?.cancelled) return voiceStatus('已取消录音');
      const type = (local.mimeType || chunks[0].type || 'audio/mp4').split(';')[0];
      const ext = type.includes('webm') ? 'webm' : type.includes('ogg') ? 'ogg' : 'm4a';
      const entry = addFile(new File(chunks, '语音留言.' + ext, { type }), true);
      void transcribe(entry);
    };
    local.start();
    button.textContent = hold ? '松开结束' : '结束录音';
    voiceStatus(hold ? '正在录音，上滑松开可取消' : '正在录音…');
  } catch (error) {
    stream.getTracks().forEach(track => track.stop());
    throw error;
  }
}

function stopRecording() {
  if (recorder?.state === 'recording') recorder.stop();
}

function pushKey(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), char => char.charCodeAt(0));
}

async function enablePush() {
  if (!globalThis.Notification || !globalThis.PushManager) throw new Error('请添加到主屏幕，再打开工作台开启通知');
  if (!activeWorker) throw new Error('正在准备通知，请稍后再试');
  const snapshot = session;
  if (Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') {
    throw new Error('请在系统设置里允许 TaskDesk 通知');
  }
  if (session !== snapshot) return;
  let subscription = await activeWorker.pushManager.getSubscription();
  if (!subscription) {
    subscription = await activeWorker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushKey(board.pushKey) });
  }
  if (session !== snapshot) return;
  await syncBinding({ id: snapshot.binding, person: snapshot.person.id });
  await request('/push/subscribe', { token: snapshot.token, method: 'POST', body: subscription.toJSON() });
  await refresh();
  showRoute();
  flash('通知已开启');
}

async function showFile(button, full = false) {
  const { task, file, type, name } = button.dataset;
  const image = /^image\/(jpeg|png|webp|gif|heic|heif)$/.test(type);
  const path = '/tasks/' + task + '/files/' + file;
  if (image && full && button.closest('.chat-thread')) {
    openImageViewer(button, name, button.querySelector('img')?.src, () => request(path, { file: true }));
    return;
  }
  if (button.dataset.loading) return;
  button.dataset.loading = '1';
  let response;
  try { response = await request(path + (image && !full ? '?preview=1' : ''), { file: true }); }
  finally { delete button.dataset.loading; }
  if (!button.isConnected) return;
  const url = response instanceof Blob ? URL.createObjectURL(response) : response.url;
  if (response instanceof Blob) mediaUrls.add(url);
  const kind = type.split('/')[0];
  const item = document.createElement(image ? 'img' : ['audio', 'video'].includes(kind) ? kind : 'a');
  if (item.tagName === 'A') {
    item.href = url;
    item.download = name;
    item.textContent = '下载附件';
  } else {
    item.src = url;
    if (image) {
      item.alt = name;
      const thread = button.closest('.chat-thread');
      if (nearChatEnd(thread)) {
        const top = thread.scrollTop;
        item.addEventListener('load', () => { if (thread.isConnected && thread.scrollTop >= top - 24) scrollChat(); }, { once: true });
      }
    }
    else { item.controls = true; item.playsInline = true; item.preload = 'metadata'; }
  }
  if (image && !full) {
    button.textContent = '查看原图';
    button.dataset.full = '1';
    if (button.closest('.chat-thread')) {
      button.classList.add('chat-preview');
      button.setAttribute('aria-label', '查看原图 ' + (name || '图片'));
      button.replaceChildren(item);
      item.addEventListener('error', () => {
        button.classList.remove('chat-preview');
        button.textContent = '查看原图';
      }, { once: true });
      return;
    }
    const previous = button.parentElement.querySelector('img');
    if (previous) previous.replaceWith(item);
    else button.before(item);
  } else if (image && full) {
    button.parentElement.querySelector('img')?.replaceWith(item);
    button.remove();
  } else button.replaceWith(item);
}

async function handleError(error, form) {
  if (error.status === 401 && error.token && error.token !== session?.token) return;
  if (error.status === 401 && session) {
    await logout({ remote: false });
    flash('当前登录已失效，请重新登录');
  } else {
    const output = form?.querySelector('.error');
    if (output) output.textContent = error.message;
    else flash(error.message || '操作失败，请重试');
  }
}

root.addEventListener('input', event => {
  const field = event.target;
  if (field.name === 'group') departmentSuggestions(field);
  if (field.form?.id === 'new-task') newDraft[field.name] = field.value;
  if (field.form?.id === 'task-action' && field.name === 'note') {
    actionDraft.note = field.value;
    const follow = nearChatEnd(root.querySelector('.chat-thread'));
    sizeChatInput();
    if (follow) scrollChat();
  }
});
root.addEventListener('compositionstart', event => { composingField = event.target; });
root.addEventListener('compositionend', event => { if (composingField === event.target) composingField = undefined; });
root.addEventListener('change', event => {
  const field = event.target;
  if (field.type === 'file') {
    Array.from(field.files).forEach(file => addFile(file));
    field.value = '';
  } else if (field.id === 'team-group') {
    teamGroup = field.value;
    root.querySelector('#team-task-list').innerHTML = teamTaskList();
  } else if (field.name === 'role' && field.form?.id === 'member-new') {
    const department = field.form.querySelector('.department-field');
    const input = department.querySelector('input');
    department.hidden = input.disabled = field.value !== 'employee';
  } else if (field.name === 'assignee' && field.form?.id === 'new-task') {
    newDraft.assignee = field.value;
    root.querySelector('#workload').innerHTML = workloadMarkup(field.value);
  }
});
root.addEventListener('focusin', event => {
  if (event.target.name === 'group') departmentSuggestions(event.target);
});
root.addEventListener('focusout', event => {
  const field = event.target.closest('.department-field');
  if (field && !field.contains(event.relatedTarget)) field.querySelector('.department-suggestions').hidden = true;
});
root.addEventListener('keydown', event => {
  const field = event.target.closest('.department-field');
  if (field && event.key === 'Escape') {
    field.querySelector('[name="group"]').focus();
    field.querySelector('.department-suggestions').hidden = true;
  }
});
root.addEventListener('pointerdown', event => {
  if (event.target.closest('[data-department]')) {
    event.preventDefault();
    return;
  }
  const button = event.target.closest('#hold');
  if (!button || event.button !== 0 || pressing || recorder?.state === 'recording') return;
  event.preventDefault();
  button.setPointerCapture(event.pointerId);
  const gesture = { y: event.clientY };
  pressing = gesture;
  voiceStatus('正在开启麦克风…');
  void startRecording(button, gesture).catch(() => voiceStatus('请允许使用麦克风'));
});
function release(event, cancelled = false) {
  if (!pressing || !event.target.closest('#hold')) return;
  pressing.released = true;
  pressing.cancelled = cancelled || pressing.y - event.clientY > 55;
  if (!recorder) voiceStatus('按住说话');
  pressing = undefined;
  stopRecording();
}
root.addEventListener('pointerup', event => release(event));
root.addEventListener('pointercancel', event => release(event, true));
root.addEventListener('contextmenu', event => { if (event.target.closest('#hold')) event.preventDefault(); });
root.addEventListener('cancel', event => {
  if (event.target.id === 'assign-dialog' && pendingForm?.id === 'assign') event.preventDefault();
}, true);

root.addEventListener('click', async event => {
  const menu = root.querySelector('.chat-menu[open]');
  if (menu && !menu.contains(event.target)) menu.open = false;
  const link = event.target.closest('a[href^="#"]');
  if (link) {
    event.preventDefault();
    const path = link.hash.slice(1);
    navigate(path);
    if (path === '/people') await fetchMembers();
    if (isTrashRoute(path) && (!trash || path === '/trash')) await fetchTrash();
    if (path === '/') await checkSession(true);
    return;
  }
  const button = event.target.closest('button');
  if (!button) return;
  if (button.id === 'toggle-password') {
    const input = button.form.elements.password;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    button.textContent = show ? '隐藏密码' : '显示密码';
    return;
  }
  if (button.dataset.department) {
    const field = button.closest('.department-field');
    const input = field.querySelector('[name="group"]');
    input.value = button.dataset.department;
    input.focus();
    field.querySelector('.department-suggestions').hidden = true;
    return;
  }
  const { tab: selected, picker: target, remove, file, transcribe: voice } = button.dataset;
  try {
    if (button.dataset.chatKind) {
      if (pendingForm) return;
      setChatKind(button.dataset.chatKind);
      if (menu) menu.open = false;
      if (['submit', 'return', 'block', 'reply'].includes(chatKind)) root.querySelector('.chat-composer textarea')?.focus();
      else root.querySelector('#send-chat')?.focus();
    }
    if (button.id === 'cancel-chat-kind' && !pendingForm) {
      setChatKind('message');
      root.querySelector('.chat-composer textarea')?.focus();
    }
    if (button.id === 'open-assign') {
      if (pendingForm) return;
      if (recorder || pressing) return flash('请先结束录音');
      const dialog = root.querySelector('#assign-dialog');
      dialog.querySelector('form').reset();
      dialog.querySelector('.error').textContent = '';
      if (menu) menu.open = false;
      (menu?.querySelector('summary') || button).focus({ preventScroll: true });
      dialog.showModal();
    }
    if (button.id === 'cancel-assign') button.closest('dialog').close();
    if (selected && selected !== tab) {
      tab = selected;
      root.querySelector('#board-task-list').innerHTML = boardTaskView().list;
      const followUp = root.querySelector('#board-follow-up');
      if (followUp) followUp.hidden = tab !== 'inbox';
      for (const option of button.closest('.tabs').querySelectorAll('[data-tab]')) {
        option.setAttribute('aria-pressed', option === button);
      }
    }
    if (target) root.querySelector('#' + target)?.click();
    if (remove !== undefined) { currentDraft().files.splice(Number(remove), 1); showFiles(); }
    if (voice !== undefined) await transcribe(currentDraft().files[Number(voice)]);
    if (file) await showFile(button, button.dataset.full === '1' || Boolean(button.closest('.chat-thread')));
    if (button.id === 'focus-text') root.querySelector('[name="description"]').focus();
    if (button.id === 'toggle-picker') {
      const follow = nearChatEnd(root.querySelector('.chat-thread'));
      const menu = root.querySelector('#picker-menu');
      menu.hidden = !menu.hidden;
      button.setAttribute('aria-expanded', !menu.hidden);
      if (follow) scrollChat();
    }
    if (button.id === 'record' || (button.id === 'hold' && event.detail === 0)) {
      if (recorder?.state === 'recording') stopRecording();
      else await startRecording(button);
    }
    if (button.id === 'enable-push') {
      button.disabled = true;
      try { await enablePush(); }
      finally { button.disabled = false; }
    }
    if (button.id === 'test-push') {
      await request('/push/test', { method: 'POST' });
      flash('已发送测试通知');
    }
    if (button.id === 'logout') await logout();
    if (button.id === 'retry-trash') await fetchTrash();
    if (button.id === 'reload') location.reload();
  } catch (error) { await handleError(error); }
});

root.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  if (pendingForm === form) return;
  const submitter = event.submitter;
  const values = new FormData(form);
  if (submitter?.name) values.set(submitter.name, submitter.value);
  if (form.id === 'task-action' && !values.has('kind')) values.set('kind', chatKind);
  const body = Object.fromEntries(values);
  const buttons = [...form.querySelectorAll('button')];
  if (recorder || pressing) return flash('请先结束录音');
  if (form.id === 'task-action' && ['message', 'submit', 'return', 'block', 'reply'].includes(body.kind) &&
      !body.note?.trim() && !actionDraft.files.length) {
    return handleError(new Error(chatHints[body.kind] || '请输入消息或添加附件'), form);
  }
  if (form.dataset.member && ['reset', 'disable'].includes(body.kind) &&
      !confirm(body.kind === 'reset' ? '将密码重置为此人的手机号？' : '停用这位员工的账号？')) return;
  if (form.id === 'task-visibility' && body.kind === 'delete' && !confirm('将这项任务移入回收站？')) return;
  pendingForm = form;
  buttons.forEach(button => { button.disabled = true; });
  const snapshot = session;
  try {
    if (form.id === 'login') {
      const data = await request('/session', { method: 'POST', body: { ...body, device, ipad } });
      await useSession(data);
      return;
    }
    if (form.id === 'password') {
      const { password, confirmation } = body;
      if (password !== confirmation) throw new Error('两次输入的密码不一致');
      const data = await request('/session/password', { method: 'POST', body: { password } });
      if (session !== snapshot) return;
      await useSession(data);
      flash('密码已更新');
      return;
    }
    if (form.id === 'member-new' || form.dataset.member) {
      const id = form.dataset.member;
      await request(id ? '/accounts/' + id : '/accounts', { method: 'POST', body });
      if (session !== snapshot) return;
      await refresh();
      await fetchMembers();
      flash(form.id === 'member-new' ? '账号已开通' : body.kind === 'reset' ? '已重置为手机号' : '已保存');
      return;
    }
    if (form.id === 'task-visibility') {
      const { task: id } = form.dataset;
      const shown = route();
      const deleting = body.kind === 'delete';
      await request('/tasks/' + id + '/' + body.kind, { method: 'POST' });
      if (session !== snapshot) return;
      if (deleting) board.tasks = board.tasks.filter(task => task.id !== id);
      else if (trash) trash.tasks = trash.tasks.filter(task => task.id !== id);
      if (route() === shown) navigate(deleting ? '/' : '/trash');
      flash(deleting ? '任务已移入回收站' : '任务已恢复');
      if (isTrashRoute(route())) void fetchTrash();
      void refresh().then(() => {
        if (session === snapshot && route() === '/' && !pendingForm) showRoute();
      }).catch(() => {});
      return;
    }
    const creating = form.id === 'new-task';
    const assigning = form.id === 'assign';
    if (!creating && form.id !== 'task-action' && !assigning) return;
    const sentDraft = !assigning && currentDraft();
    const sentFiles = sentDraft ? [...sentDraft.files] : [];
    const shown = route();
    if (assigning) values.set('kind', 'assign');
    else {
      if (sentFiles.some(entry => entry.transcribing)) throw new Error('正在转写，请稍候');
      if (creating || body.kind === 'message') values.set('id', sentDraft.id);
      for (const entry of sentFiles) {
        await entry.ready;
        if (entry.file.size > 15 * 1024 * 1024) throw new Error(entry.file.name + '超过 15 MB');
        values.append('files', entry.file, entry.file.name);
      }
    }
    if (session !== snapshot) return;
    const result = await request(creating ? '/tasks' : '/tasks/' + form.dataset.task + '/actions', { method: 'POST', body: values });
    if (session !== snapshot) return;
    if (creating) {
      newDraft = draft();
      updateChatTask(result.task);
      navigate('/task/' + result.task.id, true);
      flash('任务已派发');
      return;
    }
    updateChatTask(result.task);
    if (route() === shown && shown === '/task/' + result.task.id) {
      if (assigning) {
        form.closest('dialog')?.close();
        const tools = root.querySelector('.chat-menu');
        if (tools) tools.open = false;
        tools?.querySelector('summary')?.focus({ preventScroll: true });
      } else if (actionDraft === sentDraft) {
        actionDraft = { ...draft(), note: sentDraft.note === body.note ? '' : sentDraft.note,
          files: sentDraft.files.filter(entry => !sentFiles.includes(entry)) };
        form.elements.note.value = actionDraft.note || '';
        form.querySelector('.error').textContent = '';
        showFiles();
        setChatKind('message');
        const pickerMenu = form.querySelector('#picker-menu');
        pickerMenu.hidden = true;
        form.querySelector('#toggle-picker').setAttribute('aria-expanded', 'false');
      }
      scrollChat();
    }
    if (assigning) flash('任务已转派');
  } catch (error) {
    await handleError(error, form);
  } finally {
    if (pendingForm === form) pendingForm = undefined;
    buttons.forEach(button => { button.disabled = false; });
  }
});

async function locationChanged() {
  showRoute();
  if (route() === '/people') await fetchMembers();
  else if (isTrashRoute(route())) await fetchTrash();
  else if (session && board && route() !== '/new' && !route().startsWith('/task/')) {
    const shown = route();
    try {
      await refresh();
      if (shown === route() && !pendingForm && !root.querySelector('#assign-dialog[open]') && document.activeElement?.tagName !== 'TEXTAREA') showRoute();
    }
    catch (error) { if (error.status === 401) await handleError(error); }
  }
}
window.addEventListener('popstate', locationChanged);
window.addEventListener('hashchange', () => { if (routeKey !== route()) void locationChanged(); });
window.addEventListener('storage', event => {
  if (event.key === sessionKey) void useSession(readSession(), false).catch(handleError);
});
navigator.serviceWorker?.addEventListener('message', event => {
  const data = event.data;
  if (!session || data?.binding !== session.binding || data.person !== session.person.id) return;
  if (data.type === 'taskdesk-revoked') {
    void handleError({ status: 401, token: session.token });
    return;
  }
  if (data.type !== 'taskdesk-open') return;
  navigate('/task/' + data.id);
  void locationChanged();
});
async function checkSession(refreshHome = false) {
  if (!session || document.visibilityState !== 'visible') return;
  try {
    if (refreshHome && board && route() === '/' && !pendingForm) {
      const current = session;
      await refresh();
      if (current === session && route() === '/') showRoute();
    } else {
      await request('/session/current');
    }
  } catch (error) {
    if (error.status === 401) await handleError(error);
  }
}
const resume = () => { syncTaskLive(); void checkSession(true); };
document.addEventListener('visibilitychange', resume);
window.addEventListener('online', resume);
window.addEventListener('offline', syncTaskLive);
window.addEventListener('pagehide', () => { taskLive?.controller.abort(); taskLive = undefined; });
window.addEventListener('pageshow', syncTaskLive);
setInterval(() => { void checkSession(); }, 15_000);
if (window.visualViewport) {
  const resize = () => {
    const follow = nearChatEnd(root.querySelector('.chat-thread'));
    document.documentElement.style.setProperty('--viewport-top', Math.max(0, visualViewport.offsetTop) + 'px');
    document.documentElement.style.setProperty('--viewport-height', visualViewport.height + 'px');
    document.documentElement.style.setProperty('--keyboard',
      Math.max(0, window.innerHeight - visualViewport.height - visualViewport.offsetTop) + 'px');
    if (follow) requestAnimationFrame(scrollChat);
  };
  visualViewport.addEventListener('resize', resize);
  visualViewport.addEventListener('scroll', resize);
  resize();
}

function updateDraftSnapshot() {
  const drafts = [newDraft, actionDraft];
  if (pendingForm || recorder || pressing || composingField?.isConnected ||
      drafts.some(value => value.files.some(entry => entry.transcribing || entry.state === 'working'))) return;
  const [newTask, chat] = drafts.map(({ files, ...fields }) => ({ ...fields,
    files: files.map(({ file, voice, transcript }) => ({ file, voice, transcript })) }));
  if (!newTask.files.length && !newTask.description && !newTask.title && !newTask.assignee && !newTask.due &&
      !chat.files.length && !chat.note && chatKind === 'message') return null;
  const binding = session?.binding;
  const path = location.hash;
  return { binding, path, kind: chatKind, newTask, chat,
    signature: JSON.stringify([binding, path, chatKind, newTask, chat]),
    files: [...newTask.files, ...chat.files].map(entry => entry.file) };
}

try {
  if (session) {
    const user = session;
    await syncBinding({ id: user.binding, person: user.person.id }).catch(() => {});
    await refresh();
    const restored = session === user ? await restoreVersionDraft(user.binding) : undefined;
    if (restored && session === user) {
      newDraft = restored.newTask;
      actionDraft = restored.chat;
      chatKind = restored.kind;
    }
    showRoute();
    if (route() === '/people') await fetchMembers();
    else if (isTrashRoute(route())) await fetchTrash();
  } else {
    await syncBinding(null).catch(() => {});
    navigate('/', true);
  }
} catch (error) {
  if (error.status === 401) await logout({ remote: false });
  else root.innerHTML = '<main class="login"><p>工作台暂时连不上</p><button class="primary" id="reload">重新加载</button></main>';
}
startVersionChecks(updateDraftSnapshot);
