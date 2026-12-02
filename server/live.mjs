import { randomUUID } from 'node:crypto';

export function createTaskLive(canRead, activeSession) {
  const streams = new Map();
  const waiting = new Set();

  function send(stream, version) {
    stream.version = version;
    stream.response.write(`data: ${JSON.stringify({ stream: stream.id, version })}\n\n`);
  }

  return {
    open(req, res, task) {
      const person = req.person;
      const { id: binding, token } = req.session;
      const id = randomUUID();
      const stream = { id, binding, person, task: task.id, response: res, seen: 0 };
      const previous = [...streams.values()].filter(item => item.binding === binding);
      if (previous.length >= 4) previous[0].response.end();
      streams.set(id, stream);
      res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no', 'Cache-Control': 'no-store, no-transform' });
      res.flushHeaders();
      send(stream, task.version);
      const timer = setInterval(async () => {
        const current = await activeSession(token).catch(() => null);
        if (res.writableEnded || res.destroyed) return;
        if (!current || (current.person.mustChange && !current.session.demo)) return res.end();
        res.write(': heartbeat\n\n');
      }, 15_000);
      res.once('close', () => {
        clearInterval(timer);
        streams.delete(id);
      });
    },

    publish(task) {
      for (const stream of streams.values()) {
        if (stream.task !== task.id || stream.response.writableEnded || stream.response.destroyed) continue;
        if (task.deletedAt || !canRead(task, stream.person)) {
          stream.response.end('data: {"removed":true}\n\n');
        } else if (task.version > stream.version) send(stream, task.version);
      }
    },

    confirm(binding, task, id, version) {
      const stream = streams.get(id);
      if (!stream || stream.binding !== binding || stream.task !== task || !Number.isSafeInteger(version) ||
          version < 1 || version > stream.version || stream.response.writableEnded) return;
      stream.seen = Math.max(stream.seen, version);
      for (const check of waiting) check(stream);
    },

    seenBy(person, task, version) {
      const matches = stream => stream.person.id === person && stream.task === task && !stream.response.writableEnded;
      const candidates = [...streams.values()].filter(matches);
      if (candidates.some(stream => stream.seen >= version)) return Promise.resolve(true);
      if (!candidates.length) return Promise.resolve(false);
      return new Promise(resolve => {
        const finish = seen => {
          clearTimeout(timeout);
          waiting.delete(check);
          resolve(seen);
        };
        const check = stream => {
          if (matches(stream) && stream.seen >= version) finish(true);
        };
        const timeout = setTimeout(() => finish(false), 2200);
        waiting.add(check);
      });
    },
  };
}
