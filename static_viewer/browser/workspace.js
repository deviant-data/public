const maxCarBytes = 256 * 1024 + 128;
const pageSize = 25;
const get = id => document.getElementById(id);
const intakeStatus = get('intake-status');
const mineStatus = get('mine-status');
const sessionStatus = get('session-status');

let seal;
let mining;
let activeJob;
let activeDownload;
let downloadTimer;

function status(element, text = '', tone = '') {
  element.textContent = text;
  element.dataset.tone = tone;
}

function controls() {
  get('collect').disabled = !!activeJob;
  get('collect-limit').disabled = !!activeJob;
  get('import').disabled = !!activeJob;
  get('mine').disabled = !!activeJob || !seal?.records.length;
  get('export').disabled = !seal;
  get('clear').disabled = !activeJob && !seal && !intakeStatus.textContent && !mineStatus.textContent;
}

function row(cells) {
  const entry = document.createElement('tr');
  for (const content of cells) {
    const cell = entry.insertCell();
    if (content instanceof HTMLElement) cell.append(content);
    else cell.textContent = content;
  }
  return entry;
}

function recordRow(record) {
  const label = record.title || record.id;
  let name = label;
  try {
    const target = new URL(record.url);
    if ((target.protocol === 'https:' || target.protocol === 'http:') && !target.username && !target.password) {
      name = document.createElement('a');
      name.href = target.href;
      name.target = '_blank';
      name.rel = 'noopener noreferrer';
      name.textContent = label;
    }
  } catch {}
  return row([name, record.time, record.labels.join(', ') || '—']);
}

const number = new Intl.NumberFormat(undefined, {maximumFractionDigits: 3});
const percent = new Intl.NumberFormat(undefined, {style: 'percent', maximumFractionDigits: 1});
const format = (value, formatter = number) => Number.isFinite(value) ? formatter.format(value) : '—';
const labels = value => Array.isArray(value) ? value.join(' + ') : String(value ?? '—');

function ruleRow(rule) {
  return row([labels(rule.antecedent), labels(rule.consequent), format(rule.supportCount),
    format(rule.confidence, percent), format(rule.lift)]);
}

function setupTable(name, getRows, renderRow) {
  const header = get(name + '-pagination');
  const previous = header.querySelector('[data-previous]');
  const next = header.querySelector('[data-next]');
  const range = header.querySelector('[data-range]');
  const body = get(name + '-body');
  let page = 0;

  function render() {
    const all = getRows();
    const start = page * pageSize;
    const visible = all.slice(start, start + pageSize);
    header.hidden = all.length <= pageSize;
    previous.disabled = page === 0;
    next.disabled = start + pageSize >= all.length;
    range.textContent = visible.length ? `${start + 1}–${start + visible.length} of ${all.length}` : '';
    body.replaceChildren(...visible.map(renderRow));
    body.closest('.table-scroll').hidden = !all.length;
  }

  previous.addEventListener('click', () => { page -= 1; render(); });
  next.addEventListener('click', () => { page += 1; render(); });
  return () => { page = 0; render(); };
}

const resetRecords = setupTable('records', () => seal?.records || [], recordRow);
const resetRules = setupTable('rules', () => mining?.rules || [], ruleRow);

function renderSeal() {
  get('session-info').hidden = !seal;
  get('records-panel').hidden = !seal?.records.length;
  get('record-count').textContent = seal ? format(seal.records.length) : '';
  get('time-range').textContent = seal && (seal.from || seal.until) ? `${seal.from || '—'} → ${seal.until || '—'}` : '—';
  get('seal-cid').textContent = seal?.cid || '';
  resetRecords();
}

function renderMining() {
  get('rules-panel').hidden = !mining;
  const shapes = get('rule-shapes');
  const groups = mining?.shapes || [];
  shapes.hidden = !groups.length;
  shapes.replaceChildren(...groups.map(group => {
    const item = document.createElement('div');
    const shape = document.createElement('dt');
    shape.textContent = `${group.antecedentSize} → ${group.consequentSize}`;
    const count = document.createElement('dd');
    count.textContent = format(group.count);
    item.append(shape, count);
    return item;
  }));
  if (mining) {
    const windowCount = mining.totalWindows > mining.windows ? `${format(mining.windows)} of ${format(mining.totalWindows)}` : format(mining.windows);
    const parts = [`${windowCount} time windows`, `${format(mining.labelCount)} labels`,
      `${format(mining.examined)} candidates examined`];
    if (mining.inputTruncated) parts.push('Input limit reached');
    if (mining.searchTruncated) parts.push('Search limit reached. Counts are partial.');
    if (mining.previewTruncated) parts.push(`${format(mining.rules.length)} rules in preview`);
    get('rules-summary').textContent = parts.join(' · ');
  } else {
    get('rules-summary').textContent = '';
  }
  resetRules();
}

function finish(job) {
  if (activeJob !== job) return;
  job.worker?.terminate();
  activeJob = null;
  controls();
}

function start(message, source) {
  const job = {worker: null};
  activeJob = job;
  status(source, message);
  controls();
  return job;
}

function fail(job, output, message) {
  if (activeJob !== job) return;
  status(output, message, 'error');
  finish(job);
}

function runWorker(job, path, request, transfers, output, onResult) {
  if (activeJob !== job) return;
  try {
    const worker = new Worker(new URL(path, import.meta.url), {type: 'module'});
    job.worker = worker;
    worker.onerror = () => fail(job, output, 'The worker stopped before returning a result.');
    worker.onmessageerror = () => fail(job, output, 'The worker returned an unreadable result.');
    worker.onmessage = ({data}) => {
      if (activeJob !== job) return;
      if (data?.type === 'progress') {
        if (typeof data.message === 'string') status(output, data.message);
        return;
      }
      if (data?.type === 'error') {
        fail(job, output, data.message || 'The worker could not complete this request.');
        return;
      }
      try {
        onResult(data);
        finish(job);
      } catch (error) {
        fail(job, output, error.message);
      }
    };
    worker.postMessage(request, transfers);
  } catch {
    fail(job, output, 'This browser could not start a worker for the workspace.');
  }
}

function receivedSeal(result) {
  if (result?.type !== 'sealed' || !Array.isArray(result.records) || !(result.car instanceof ArrayBuffer) ||
      !/^[a-z2-7]{50,100}$/.test(result.cid) || result.car.byteLength > maxCarBytes) {
    throw new Error('The worker did not return a readable CAR seal.');
  }
  seal = result;
  mining = null;
  renderSeal();
  renderMining();
  status(mineStatus);
  status(intakeStatus, seal.truncated ? 'Seal checked. The intake worker reached its collection limit.' : 'Seal checked.');
  status(sessionStatus, seal.records.length ? 'Source records are ready for mining.' : 'This seal contains no source records.');
}

function receivedMining(result) {
  if (result?.type !== 'mined' || !Array.isArray(result.rules)) throw new Error('The worker did not return readable mining results.');
  mining = result;
  renderMining();
  const count = result.ruleCount ?? result.rules.length;
  const noun = count === 1 ? 'rule' : 'rules';
  status(mineStatus, count ? `${format(count)} ${noun} met the thresholds.` : 'No rules met the thresholds.');
}

get('collect-form').addEventListener('submit', event => {
  event.preventDefault();
  if (activeJob) return;
  const limit = get('collect-limit').valueAsNumber;
  const job = start('Collecting recent records and preparing a CAR seal…', intakeStatus);
  runWorker(job, './intake-worker.js', {type: 'collect', limit}, [], intakeStatus, receivedSeal);
});

const fileInput = get('car-file');
get('import').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', async () => {
  const file = fileInput.files[0];
  fileInput.value = '';
  if (!file || activeJob) return;
  if (file.size > maxCarBytes || file.size === 0) {
    status(intakeStatus, `Choose a CAR file no larger than ${format(maxCarBytes)} bytes.`, 'error');
    controls();
    return;
  }
  const job = start('Verifying the CAR seal…', intakeStatus);
  try {
    const car = await file.arrayBuffer();
    runWorker(job, './intake-worker.js', {type: 'import', car}, [car], intakeStatus, receivedSeal);
  } catch {
    fail(job, intakeStatus, 'The selected file could not be read.');
  }
});

get('mine-form').addEventListener('submit', event => {
  event.preventDefault();
  if (activeJob || !seal?.records.length) return;
  const settings = Object.fromEntries([...new FormData(event.currentTarget)].map(([key, value]) => [key, Number(value)]));
  const job = start('Mining relationships in the selected time windows…', mineStatus);
  runWorker(job, './mine-worker.js', {type: 'mine', records: seal.records, settings}, [], mineStatus, receivedMining);
});

function releaseDownload() {
  if (activeDownload) URL.revokeObjectURL(activeDownload);
  activeDownload = null;
  clearTimeout(downloadTimer);
}

get('export').addEventListener('click', () => {
  if (!seal) return;
  releaseDownload();
  activeDownload = URL.createObjectURL(new Blob([seal.car], {type: 'application/vnd.ipld.car'}));
  const link = document.createElement('a');
  link.href = activeDownload;
  link.download = `streamlearn-${seal.cid}.car`;
  document.body.append(link);
  link.click();
  link.remove();
  downloadTimer = setTimeout(releaseDownload, 3000);
});

function clear(message = '') {
  if (activeJob) finish(activeJob);
  releaseDownload();
  seal = null;
  mining = null;
  fileInput.value = '';
  status(intakeStatus);
  status(mineStatus);
  status(sessionStatus, message || 'No records loaded.');
  renderSeal();
  renderMining();
  controls();
}

get('clear').addEventListener('click', () => clear('Workspace cleared.'));
window.addEventListener('pagehide', () => clear());
controls();

async function readSnapshot() {
  const target = get('snapshot-status');
  const deadline = new AbortController();
  const timeout = setTimeout(() => deadline.abort(), 8000);
  const root = new URL('../', import.meta.url);
  async function jsonAt(path, maxBytes) {
    const res = await fetch(new URL(path, root), {cache: 'no-store', signal: deadline.signal, redirect: 'error'});
    if (!res.ok || !res.body) throw new Error('snapshot unavailable');
    const reader = res.body.getReader();
    const bytes = new Uint8Array(maxBytes);
    let size = 0;
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        if (size + value.byteLength > maxBytes) throw new Error('snapshot exceeds bound');
        bytes.set(value, size);
        size += value.byteLength;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const body = bytes.subarray(0, size);
    return {body, value: JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(body))};
  }

  try {
    const {value: head} = await jsonAt('head.json', 32 * 1024);
    const digest = /^[a-f0-9]{64}$/;
    if (!digest.test(head.epoch_id) || !digest.test(head.manifest_sha256) || head.path !== `epochs/${head.epoch_id}`) {
      throw new Error('snapshot head invalid');
    }
    const {body, value: bundle} = await jsonAt(`${head.path}/bundle.json`, 1024 * 1024);
    const hashed = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
    const hex = Array.from(hashed, byte => byte.toString(16).padStart(2, '0')).join('');
    if (hex !== head.manifest_sha256 || bundle.complete !== true || bundle.epoch_id !== head.epoch_id) {
      throw new Error('snapshot manifest invalid');
    }
    target.textContent = `Published snapshot ${head.epoch_id.slice(0, 12)} · manifest verified`;
  } catch {
    target.textContent = 'Published snapshot unavailable. You can still use this workspace.';
  } finally {
    clearTimeout(timeout);
  }
}

readSnapshot();
