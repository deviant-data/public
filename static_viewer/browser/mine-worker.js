/* Run exact association mining for a bounded sample in a disposable browser worker. */
'use strict';

const limits = Object.freeze({records: 4096, windows: 512, labels: 256, labelsPerRecord: 24,
  work: 2_000_000, milliseconds: 4000, preview: 250});

function setting(value, fallback, minimum, maximum, name, integer = false) {
  const number = value === undefined ? fallback : value;
  if (!Number.isFinite(number) || number < minimum || number > maximum || (integer && !Number.isInteger(number))) {
    throw new Error(`Invalid ${name}.`);
  }
  return number;
}

function timestamp(value) {
  // The worker contract accepts Unix seconds or an ISO-8601 timestamp.
  if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= 8.64e12 ? value : NaN;
  if (typeof value !== 'string' || value.length > 48) return NaN;
  return Date.parse(value) / 1000;
}

function sizeOfBits(mask) {
  let count = 0;
  while (mask) {
    mask &= mask - 1n;
    count += 1;
  }
  return count;
}

function ratio(number) {
  const [digits, exponent = '0'] = String(number).split('e');
  const [whole, fractional = ''] = digits.split('.');
  const scale = fractional.length - Number(exponent);
  const numerator = BigInt(whole + fractional);
  return scale >= 0 ? [numerator, 10n ** BigInt(scale)] : [numerator * 10n ** BigInt(-scale), 1n];
}

function threshold(value, windows) {
  const [numerator, denominator] = ratio(value);
  const safe = BigInt(Math.floor(Number.MAX_SAFE_INTEGER / Math.max(1, windows ** 2)));
  if (numerator <= safe && denominator <= safe) {
    const num = Number(numerator), den = Number(denominator);
    return (left, right) => left * den >= right * num;
  }
  return (left, right) => BigInt(left) * denominator >= BigInt(right) * numerator;
}

function prepare(records, bucketSeconds, minSupportCount) {
  if (!Array.isArray(records)) throw new Error('Expected an array of source records.');
  const observed = new Map();
  let invalidRecords = 0;
  let invalidLabels = 0;
  let duplicateRecords = 0;
  let inputTruncated = records.length > limits.records;
  for (const record of records.slice(0, limits.records)) {
    const time = timestamp(record?.time);
    if (typeof record?.id !== 'string' || !record.id.trim() || record.id.length > 512 ||
        !Number.isFinite(time) || !Array.isArray(record.labels)) {
      invalidRecords += 1;
      continue;
    }
    if (record.labels.length > limits.labelsPerRecord) inputTruncated = true;
    const limited = record.labels.slice(0, limits.labelsPerRecord);
    const text = limited.filter(label => typeof label === 'string' && label.length <= 128)
      .map(label => label.trim()).filter(Boolean);
    invalidLabels += limited.length - text.length;
    const labels = [...new Set(text)].sort();
    if (!labels.length) {
      invalidRecords += 1;
      continue;
    }
    const id = record.id.trim();
    const key = JSON.stringify(labels);
    const previous = observed.get(id);
    if (previous) duplicateRecords += 1;
    if (!previous || previous.time < time || (previous.time === time && previous.key > key)) {
      observed.set(id, {time, labels, key});
    }
  }
  const windows = new Map();
  const members = new Map();
  for (const {time, labels} of observed.values()) {
    const bucket = Math.floor(time / bucketSeconds);
    if (!windows.has(bucket)) windows.set(bucket, new Set());
    members.set(bucket, (members.get(bucket) ?? 0) + 1);
    for (const label of labels) windows.get(bucket).add(label);
  }
  const buckets = [...windows.keys()].sort((a, b) => b - a).slice(0, limits.windows);
  inputTruncated ||= buckets.length !== windows.size;
  const masks = new Map();
  for (const [index, bucket] of buckets.entries()) {
    for (const label of windows.get(bucket)) masks.set(label, (masks.get(label) ?? 0n) | (1n << BigInt(index)));
  }
  const frequent = [...masks].map(([label, mask]) => ({label, mask, count: sizeOfBits(mask)}))
    .filter(entry => entry.count >= minSupportCount);
  inputTruncated ||= frequent.length > limits.labels;
  const lexical = (a, b) => a.label < b.label ? -1 : a.label > b.label ? 1 : 0;
  const used = frequent.sort((a, b) => b.count - a.count || lexical(a, b)).slice(0, limits.labels).sort(lexical);
  return {used, windows: buckets.length, totalWindows: windows.size, observedLabels: masks.size,
    eligibleLabels: frequent.length, usedRecords: buckets.reduce((total, bucket) => total + members.get(bucket), 0),
    invalidRecords, invalidLabels, duplicateRecords, inputTruncated};
}

function advance(path, supported, labelCount) {
  if (supported && path.at(-1) + 1 < labelCount) return [...path, path.at(-1) + 1];
  for (let offset = path.length - 1; offset >= 0; offset -= 1) {
    if (path[offset] + 1 < labelCount) return [...path.slice(0, offset), path[offset] + 1];
  }
  return [];
}

function mine(records, options = {}) {
  const start = performance.now();
  const deadline = start + limits.milliseconds;
  const bucketSeconds = setting(options.bucketSeconds, 3600, 1, 604800, 'bucket length', true);
  const minSupportCount = setting(options.minSupportCount, 1, 1, limits.windows, 'minimum support count', true);
  const minConfidence = setting(options.minConfidence, 0.4, 0, 1, 'minimum confidence');
  const minLift = setting(options.minLift, 1, 0, 1000, 'minimum lift');
  const {
    used, windows, totalWindows, observedLabels, eligibleLabels, usedRecords,
    invalidRecords, invalidLabels, duplicateRecords, inputTruncated
  } = prepare(records, bucketSeconds, minSupportCount);
  const confidencePasses = threshold(minConfidence, windows);
  const liftPasses = threshold(minLift, windows);
  const counts = new Map();
  const rules = [];
  const shapes = new Map();
  let ruleCount = 0;
  let examined = 0;
  let path = used.length ? [0] : [];
  // The total work cap keeps every visited partition below 2^31. For an
  // itemset with more bits than that, the unvisited high bits stay zero.
  let partition = 1;
  let unionCount = 0;
  let fullMask = 0;

  function support(labels) {
    const key = labels.join(',');
    const cached = counts.get(key);
    if (cached !== undefined) return cached;
    let mask = used[labels[0]].mask;
    for (let index = 1; mask && index < labels.length; index += 1) mask &= used[labels[index]].mask;
    const count = sizeOfBits(mask);
    if (counts.size === 4096) counts.delete(counts.keys().next().value);
    counts.set(key, count);
    return count;
  }

  while (path.length && examined < limits.work && (examined % 64 !== 0 || performance.now() < deadline)) {
    examined += 1;
    if (partition === 1) {
      unionCount = support(path);
      fullMask = 2 ** path.length - 1;
    }
    if (unionCount < minSupportCount || partition >= fullMask) {
      path = advance(path, unionCount >= minSupportCount, used.length);
      partition = 1;
      continue;
    }
    const antecedent = [];
    const consequent = [];
    for (let index = 0, sides = partition; index < path.length; index += 1, sides >>>= 1) {
      (sides & 1 ? antecedent : consequent).push(path[index]);
    }
    partition += 1;
    const nA = support(antecedent);
    const nB = support(consequent);
    if (!confidencePasses(unionCount, nA) || !liftPasses(unionCount * windows, nA * nB)) continue;
    ruleCount += 1;
    const shape = antecedent.length * (limits.labels + 1) + consequent.length;
    shapes.set(shape, (shapes.get(shape) ?? 0) + 1);
    if (rules.length < limits.preview) {
      rules.push({antecedent: antecedent.map(index => used[index].label), consequent: consequent.map(index => used[index].label),
        supportCount: unionCount, support: unionCount / windows, confidence: unionCount / nA, lift: unionCount * windows / (nA * nB)});
    }
  }
  const searchTruncated = path.length > 0;
  const previewTruncated = ruleCount > rules.length;
  return {type: 'mined', windows, totalWindows, labelCount: used.length, observedLabels, eligibleLabels, usedRecords,
    invalidRecords, invalidLabels, duplicateRecords, rules, ruleCount, examined,
    elapsedMs: Math.round(performance.now() - start), windowKind: 'observed-source-time-buckets',
    shapes: [...shapes].map(([shape, count]) => {
      const antecedentSize = Math.floor(shape / (limits.labels + 1));
      const consequentSize = shape % (limits.labels + 1);
      return {antecedentSize, consequentSize, count};
    }).sort((a, b) => a.antecedentSize - b.antecedentSize || a.consequentSize - b.consequentSize),
    truncated: inputTruncated || searchTruncated || previewTruncated, inputTruncated, searchTruncated, previewTruncated,
    settings: {bucketSeconds, minSupportCount, minConfidence, minLift}, limits};
}

self.onmessage = ({data}) => {
  if (data?.type !== 'mine') return;
  try {
    self.postMessage({...mine(data.records, data.settings), requestId: data.requestId});
  } catch (error) {
    self.postMessage({type: 'error', message: error.message, requestId: data.requestId});
  }
};
