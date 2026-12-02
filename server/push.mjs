import { createHash } from 'node:crypto';
import webpush from 'web-push';

const oneLine = value => (value ?? '').replace(/\s+/gu, ' ').trim();

export function taskNotice(task, { action, senderName } = {}) {
  const event = task.events.at(-1);
  const assignment = event.kind === 'created' || event.kind === 'assign';
  const content = assignment ? { text: task.description, attachments: task.attachments } : event;
  const title = oneLine(task.title) || '任务提醒';
  const description = oneLine(content.text);
  const characters = Array.from(description);
  const preview = characters.length > 120 ? characters.slice(0, 119).join('') + '…' : description;
  const sender = oneLine(senderName);
  if (sender) return { title, body: `[${sender}]${preview || '发来附件'}` };

  return {
    title: action ? `${action} · ${title}` : title,
    body: preview || (content.attachments?.length ? '打开任务查看附件。' : '打开任务查看详情。'),
  };
}

export function endpointHash(endpoint) {
  return createHash('sha256').update(endpoint).digest('hex');
}

export function validateSubscription(value) {
  if (typeof value?.endpoint !== 'string' || value.endpoint.length > 2048) return false;
  try {
    const url = new URL(value.endpoint);
    const allowed = url.hostname.endsWith('.push.apple.com') ||
      ['fcm.googleapis.com', 'updates.push.services.mozilla.com'].includes(url.hostname);
    return url.protocol === 'https:' && allowed && !url.username && !url.password && !url.port &&
      /^[\w-]{87}$/.test(value.keys?.p256dh ?? '') && /^[\w-]{22}$/.test(value.keys?.auth ?? '');
  } catch {
    return false;
  }
}

export function createPush(store, env, getBadge, activeSession) {
  const publicKey = env.TASKDESK_VAPID_PUBLIC;
  const privateKey = env.TASKDESK_VAPID_PRIVATE;
  if (publicKey && privateKey) webpush.setVapidDetails('https://web-j.escnsoft.com/taskdesk/', publicKey, privateKey);
  return {
    publicKey: privateKey ? publicKey || '' : '',
    async send(person, title, body, taskId, eventId, onlyBinding) {
      if (!publicKey || !privateKey) return { sent: 0, failed: 0 };
      const subscriptions = (await store.subscriptions(person)).filter(item => !onlyBinding || item.binding === onlyBinding);
      const badge = await getBadge(person);
      const stamped = Date.now();
      const results = await Promise.all(subscriptions.map(async ({ hash, binding, token, subscription }) => {
        // 订阅读取后可能已换绑，发出消息前重新核对账号和会话。
        const current = await activeSession(token);
        if (!current || current.person.id !== person || current.session.id !== binding ||
            (await store.subscription(hash))?.binding !== binding) return null;
        const payload = JSON.stringify({ person, binding, title, body, taskId, badge, eventId, stamped });
        try {
          await webpush.sendNotification(subscription, payload, { TTL: 3600, timeout: 5000 });
          return true;
        } catch (error) {
          if ([404, 410].includes(error.statusCode)) await store.unsubscribe(hash, binding);
          console.warn('Web Push 投递失败', error.statusCode || error.code || 'UNKNOWN');
          return false;
        }
      }));
      return { sent: results.filter(Boolean).length, failed: results.filter(value => !value).length };
    },
  };
}
