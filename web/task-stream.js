export async function readUpdates(body, controller, receive) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let timeout;
  const resetTimeout = () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => controller.abort(), 40_000);
  };
  resetTimeout();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      resetTimeout();
      text += decoder.decode(value, { stream: true });
      const lines = text.split('\n');
      text = lines.pop();
      for (const line of lines) {
        if (line.startsWith('data: ') && await receive(JSON.parse(line.slice(6))) === false) return;
      }
    }
  } finally {
    clearTimeout(timeout);
    await reader.cancel().catch(() => {});
  }
}
