const FORMAT = 'streamlearn-browser-feed/v1';
const API = 'https://api.crossref.org/works';
const MAX_RECORDS = 180;
const MAX_BLOCK = 256 * 1024;
const MAX_RESPONSE = 2 * 1024 * 1024;
const HOUR = 3600000;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});

function concatenate(...parts) {
  const bytes = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function varint(value) {
  const bytes = [];
  while (value >= 128) {
    bytes.push((value & 127) | 128);
    value >>>= 7;
  }
  return new Uint8Array([...bytes, value]);
}

function frame(data) {
  return concatenate(varint(data.length), data);
}

function readSize(bytes, offset) {
  let value = 0;
  for (let bits = 0; bits <= 21 && offset < bytes.length; bits += 7) {
    const byte = bytes[offset++];
    value |= (byte & 127) << bits;
    if (!(byte & 128)) return [value, offset];
  }
  throw new Error('Invalid IPFS CAR frame length.');
}

function base32(bytes) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let out = 'b', held = 0, bits = 0;
  for (const byte of bytes) {
    held = (held << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alphabet[(held >>> bits) & 31];
    }
  }
  if (bits) out += alphabet[(held << (5 - bits)) & 31];
  return out;
}

async function cidBytes(data) {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return concatenate(Uint8Array.of(1, 0x55, 0x12, 32), new Uint8Array(digest));
}

function header(cid) {
  // DAG-CBOR { roots: [CID], version: 1 }. Tag 42 carries a leading zero.
  return concatenate(Uint8Array.of(0xa2, 0x65), encoder.encode('roots'),
    Uint8Array.of(0x81, 0xd8, 42, 0x58, 37, 0), cid,
    Uint8Array.of(0x67), encoder.encode('version'), Uint8Array.of(1));
}

function same(left, right) {
  return left.length === right.length && left.every((byte, i) => byte === right[i]);
}

export async function seal(payload) {
  verifyPayload(payload);
  const data = encoder.encode(JSON.stringify(payload));
  if (data.length > MAX_BLOCK) throw new Error('This feed exceeds the workspace block limit.');
  const cid = await cidBytes(data);
  const car = concatenate(frame(header(cid)), frame(concatenate(cid, data)));
  return {...payload, cid: base32(cid), car: car.buffer};
}

export async function restore(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength > MAX_BLOCK + 128)
    throw new Error('Choose a StreamLearn feed CAR within the workspace size limit.');
  const bytes = new Uint8Array(buffer);
  const [headSize, headStart] = readSize(bytes, 0);
  if (headSize !== header(new Uint8Array(36)).length) throw new Error('Unsupported IPFS CAR header.');
  const [blockSize, blockStart] = readSize(bytes, headStart + headSize);
  if (blockSize <= 36 || blockStart + blockSize !== bytes.length)
    throw new Error('The CAR must contain one complete feed block.');
  const cid = bytes.subarray(blockStart, blockStart + 36);
  const data = bytes.subarray(blockStart + 36);
  if (data.length > MAX_BLOCK || !same(cid, await cidBytes(data)) ||
      !same(bytes.subarray(headStart, headStart + headSize), header(cid)))
    throw new Error('The feed bytes do not match their IPFS CID.');
  const payload = JSON.parse(decoder.decode(data));
  verifyPayload(payload);
  return {...payload, cid: base32(cid), car: buffer};
}

function text(value, size) {
  return typeof value === 'string' ? value.trim().slice(0, size) : '';
}

function iso(value) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : '';
}

function address(value) {
  try {
    const url = new URL(text(value, 400));
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 400 ? url.href : '';
  } catch {
    return '';
  }
}

function normalize(work) {
  const id = text(work.DOI, 200).toLowerCase();
  const time = iso(work.indexed?.['date-time']);
  const title = text(work.title?.[0], 220);
  if (!id || !time || !title) return null;
  const labels = [];
  const add = (prefix, value) => {
    const item = text(value, 70).toLowerCase();
    if (item) labels.push(prefix + item);
  };
  add('type: ', work.type);
  add('publisher: ', work.publisher);
  if (Array.isArray(work.subject)) for (const subject of work.subject.slice(0, 4)) add('subject: ', subject);
  return {id, time, title, labels: [...new Set(labels)].sort(), url: address(work.URL)};
}

function verifyPayload(payload) {
  if (payload?.schema !== FORMAT || payload.source !== API || !payload.from || !payload.until ||
      iso(payload.from) !== payload.from || iso(payload.until) !== payload.until ||
      payload.from >= payload.until || typeof payload.truncated !== 'boolean' ||
      !Array.isArray(payload.records) || payload.records.length > MAX_RECORDS)
    throw new Error('Unsupported StreamLearn feed seal.');
  const seen = new Set();
  for (const row of payload.records) {
    if (typeof row?.id !== 'string' || !row.id || row.id.length > 200 || seen.has(row.id) ||
        iso(row.time) !== row.time || row.time < payload.from || row.time > payload.until ||
        typeof row.title !== 'string' || !row.title || row.title.length > 220 ||
        !Array.isArray(row.labels) || row.labels.length > 6 ||
        row.labels.some(label => typeof label !== 'string' || !label || label.length > 82) ||
        typeof row.url !== 'string' || (row.url && address(row.url) !== row.url))
      throw new Error('Invalid record in the sealed workspace.');
    seen.add(row.id);
  }
}

async function boundedResponse(response) {
  if (!response.ok || !response.body) throw new Error(`Crossref returned HTTP ${response.status}.`);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_RESPONSE) throw new Error('The Crossref response exceeded the workspace limit.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const result = JSON.parse(decoder.decode(concatenate(...chunks)));
  if (!Array.isArray(result?.message?.items)) throw new Error('Crossref did not return an item list.');
  return result.message;
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function collect(limit, now = Date.now(), pause = delay) {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RECORDS) throw new Error('Choose 1 to 180 records.');
  const current = Math.floor(now / HOUR) * HOUR;
  const hours = Math.min(limit, 6);
  const from = new Date(current - (hours - 1) * HOUR).toISOString();
  const until = new Date(now).toISOString();
  const quota = Math.floor(limit / hours);
  const records = new Map();
  const signal = AbortSignal.timeout(30000);
  let truncated = false;
  for (let step = 0; step < hours; step++) {
    if (step) await pause(1100);
    const first = current - step * HOUR;
    const last = step ? first + HOUR - 1000 : now;
    const rows = quota + Number(step < limit % hours);
    const query = new URLSearchParams({ rows: String(rows), sort: 'indexed', order: 'desc',
      select: 'DOI,title,subject,type,publisher,indexed,URL',
      filter: `from-index-date:${new Date(first).toISOString().slice(0,19)},until-index-date:${new Date(last).toISOString().slice(0,19)}` });
    const options = {signal, cache: 'no-store', credentials: 'omit'};
    let response = await fetch(`${API}?${query}`, options);
    if (response.status === 429) {
      const wait = Number(response.headers.get('Retry-After')) * 1000;
      if (Number.isFinite(wait) && wait <= 5000) {
        await pause(Math.max(1100, wait));
        response = await fetch(`${API}?${query}`, options);
      }
    }
    const page = await boundedResponse(response);
    truncated ||= Number(page['total-results']) > page.items.length;
    for (const item of page.items.slice(0, rows)) {
      const record = normalize(item);
      if (record && record.time >= from && record.time <= until && !records.has(record.id)) records.set(record.id, record);
    }
  }
  const selected = [...records.values()].sort((a, b) => b.time.localeCompare(a.time) || a.id.localeCompare(b.id));
  const payload = {schema: FORMAT, source: API, from, until, truncated, records: selected};
  while (encoder.encode(JSON.stringify(payload)).length > MAX_BLOCK) {
    selected.pop();
    payload.truncated = true;
  }
  return seal(payload);
}

if (typeof DedicatedWorkerGlobalScope !== 'undefined' && globalThis instanceof DedicatedWorkerGlobalScope) {
  self.onmessage = async ({data}) => {
    self.onmessage = null;
    try {
      const result = data?.type === 'collect' ? await collect(data.limit) : data?.type === 'import' ? await restore(data.car) : null;
      if (!result) throw new Error('Unsupported intake operation.');
      self.postMessage({type: 'sealed', ...result}, [result.car]);
    } catch (error) {
      self.postMessage({type: 'error', message: error instanceof Error ? error.message : 'Intake failed.'});
    } finally {
      self.close();
    }
  };
}
