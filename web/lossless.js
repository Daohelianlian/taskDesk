const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function imageDataChunk(data) {
  const chunk = new Uint8Array(data.length + 12);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set([73, 68, 65, 84], 4);
  chunk.set(data, 8);
  view.setUint32(chunk.length - 4, crc32(chunk.subarray(4, chunk.length - 4)));
  return chunk;
}

// Recompress the original PNG scanlines without touching dimensions, pixels or metadata.
export async function optimizeImage(file) {
  if (file.type !== 'image/png' || file.size < 45 || !globalThis.CompressionStream || !globalThis.DecompressionStream) return file;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!pngSignature.every((byte, i) => bytes[i] === byte)) return file;
    const view = new DataView(bytes.buffer);
    const chunks = [];
    let offset = 8;
    let first = 0;
    let last = 0;
    while (offset + 12 <= bytes.length) {
      const length = view.getUint32(offset);
      const kind = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
      const end = offset + length + 12;
      if (end > bytes.length) return file;
      if (kind === 'IDAT') {
        if (last && last !== offset) return file;
        first ||= offset;
        last = end;
        chunks.push(bytes.subarray(offset + 8, end - 4));
      }
      offset = end;
      if (kind === 'IEND') break;
    }
    if (!chunks.length || offset !== bytes.length) return file;
    const inflater = new DecompressionStream('deflate');
    const deflater = new CompressionStream('deflate');
    let size = 0;
    const cap = new TransformStream({
      transform(chunk, controller) {
        size += chunk.length;
        if (size > 48 * 1024 * 1024) throw new Error('PNG too large to optimize');
        controller.enqueue(chunk);
      },
    });
    const output = new Blob(chunks).stream().pipeThrough(inflater).pipeThrough(cap).pipeThrough(deflater);
    const compressed = new Uint8Array(await new Response(output).arrayBuffer());
    if (compressed.length + 12 >= last - first) return file;
    return new File([bytes.subarray(0, first), imageDataChunk(compressed), bytes.subarray(last)],
      file.name, { type: file.type, lastModified: file.lastModified });
  } catch {
    return file;
  }
}
