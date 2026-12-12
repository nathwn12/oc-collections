
export class OutputRing {
  #chunks = [];
  #cap;

  constructor(capBytes) {
    this.#cap = capBytes;
    this.base = 0;
    this.total = 0;
  }

  get cap() {
    return this.#cap;
  }

  get available() {
    return this.total - this.base;
  }

  append(text) {
    if (!text || (typeof text === 'string' && text.length === 0)) return;
    const chunk = Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8');
    if (chunk.length === 0) return;
    this.#chunks.push(chunk);
    this.total += chunk.length;

    let over = this.total - this.base - this.#cap;
    while (over > 0 && this.#chunks.length > 0) {
      const head = this.#chunks[0];
      if (head.length <= over) {
        this.#chunks.shift();
        this.base += head.length;
        over -= head.length;
        continue;
      }
      this.#chunks[0] = head.subarray(over);
      this.base += over;
      over = 0;
    }
  }

  read(cursor, maxBytes, options = {}) {
    const wanted = Number.isFinite(cursor) ? Math.max(0, Math.floor(cursor)) : this.base;
    const clamped = Math.min(wanted, this.total);
    const from = Math.max(clamped, this.base);
    const dropped = from - clamped;
    const limit = Math.min(this.total, from + Math.max(0, Math.floor(maxBytes)));
    const boundary = this.#characterBoundary(from, limit, options.atEnd === true);
    return {
      data: this.#slice(from, boundary.end),
      dropped,
      start: from,
      end: boundary.end,
      incomplete: boundary.incomplete,
      truncated: boundary.truncated,
    };
  }

  #characterBoundary(from, limit, atEnd) {
    if (limit <= from) return { end: limit, incomplete: false, truncated: false };
    let stop = limit - 1;
    while (stop > this.base && (this.#byteAt(stop) & 0xc0) === 0x80) stop -= 1;
    const lead = this.#byteAt(stop);
    if ((lead & 0xc0) === 0x80) {
      return { end: limit, incomplete: false, truncated: false };
    }
    const width = lead < 0x80 ? 1 : lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : lead < 0xf8 ? 4 : 1;
    const characterEnd = stop + width;
    if (characterEnd <= limit) {
      return { end: limit, incomplete: false, truncated: false };
    }
    if (characterEnd <= this.total) {
      return { end: characterEnd, incomplete: false, truncated: false };
    }
    if (atEnd) return { end: this.total, incomplete: false, truncated: true };
    return { end: Math.max(from, stop), incomplete: true, truncated: false };
  }

  #byteAt(offset) {
    let at = this.base;
    for (const chunk of this.#chunks) {
      if (offset < at + chunk.length) return chunk[offset - at];
      at += chunk.length;
    }
    return 0;
  }

  #slice(start, end) {
    if (end <= start) return Buffer.alloc(0);
    const out = Buffer.allocUnsafe(end - start);
    let offset = this.base;
    let written = 0;
    for (const chunk of this.#chunks) {
      const chunkStart = offset;
      const chunkEnd = offset + chunk.length;
      offset = chunkEnd;
      if (chunkEnd <= start) continue;
      if (chunkStart >= end) break;
      const from = Math.max(start, chunkStart) - chunkStart;
      const to = Math.min(end, chunkEnd) - chunkStart;
      chunk.copy(out, written, from, to);
      written += to - from;
    }
    return out.subarray(0, written);
  }
}
