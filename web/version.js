const release = document.querySelector('meta[name="taskdesk-version"]')?.content;
const versionPattern = /^[a-f0-9]{20}$/;
const draftKey = 'taskdesk-update-draft';

async function drafts(operation) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('taskdesk-update', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('drafts');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('无法保存更新前的草稿'));
  });
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('drafts', 'readwrite');
      const result = operation(transaction.objectStore('drafts'));
      transaction.oncomplete = () => resolve(result?.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export async function restoreVersionDraft(binding) {
  try {
    const id = sessionStorage.getItem(draftKey);
    if (!id) return;
    const snapshot = await drafts(store => {
      const record = store.get(id);
      store.delete(id);
      return record;
    });
    sessionStorage.removeItem(draftKey);
    if (snapshot?.binding === binding && snapshot.path === location.hash) {
      return { ...snapshot, newTask: restoreFiles(snapshot.newTask), chat: restoreFiles(snapshot.chat) };
    }
  } catch { /* 草稿存储失败时仍可进入工作台 */ }
}

async function storeFiles({ files, ...fields }) {
  // 用字节保存附件，兼容部分 WebKit 环境的 IndexedDB 文件写入限制。
  const attachments = await Promise.all(files.map(async ({ file, ...entry }) => ({ ...entry,
    name: file.name, type: file.type, lastModified: file.lastModified, bytes: await file.arrayBuffer(),
  })));
  return { ...fields, files: attachments };
}

function restoreFiles({ files, ...fields }) {
  return { ...fields, files: files.map(({ bytes, name, type, lastModified, ...entry }) => ({ ...entry,
    file: new File([bytes], name, { type, lastModified }),
  })) };
}

function sameDraft(left, right) {
  if (left === right) return true;
  if (!left || !right || left.signature !== right.signature || left.files.length !== right.files.length) return false;
  return left.files.every((file, index) => file === right.files[index]);
}

export function startVersionChecks(getDraft) {
  if (!versionPattern.test(release || '')) return;
  const key = 'taskdesk-version-retry';
  let nextVersion;
  let running = false;
  let retry;

  async function update() {
    if (running || document.hidden) return;
    running = true;
    clearTimeout(retry);
    try {
      if (!nextVersion) {
        const url = new URL('./version.json', location.href);
        url.searchParams.set('t', Date.now());
        const response = await fetch(url, { cache: 'no-store' });
        if (!response.ok) return;
        const { version } = await response.json();
        if (!versionPattern.test(version || '') || version === release) return;
        nextVersion = version;
      }
      const snapshot = getDraft();
      if (snapshot === undefined) return;
      const last = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (last?.version === nextVersion && Date.now() - last.at < 60_000) return;
      if (snapshot) {
        const id = crypto.randomUUID();
        const [newTask, chat] = await Promise.all([storeFiles(snapshot.newTask), storeFiles(snapshot.chat)]);
        if (!sameDraft(snapshot, getDraft())) return;
        const record = { binding: snapshot.binding, path: snapshot.path, kind: snapshot.kind, newTask, chat };
        await drafts(store => store.put(record, id));
        if (!sameDraft(snapshot, getDraft())) {
          await drafts(store => store.delete(id));
          return;
        }
        sessionStorage.setItem(draftKey, id);
      }
      sessionStorage.setItem(key, JSON.stringify({ version: nextVersion, at: Date.now() }));
      const target = new URL(location.href);
      target.searchParams.set('v', nextVersion);
      location.replace(target.href);
    } catch { /* 网络或存储暂不可用时由下一轮重试 */ }
    finally {
      running = false;
      if (nextVersion) retry = setTimeout(update, 3500);
    }
  }

  setInterval(update, 60_000);
  document.addEventListener('visibilitychange', update);
  window.addEventListener('online', update);
  void update();
}
