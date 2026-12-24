import { safeInvoiceNumber } from '../shared/invoice-documents.mjs';
import { fileKind, safeRelativePath, extensionOf, replaceExtension } from '../shared/fit-size.mjs';
import { CATEGORIES, parseContainer, standardPath, importableFromZip, allocateBudget, SHARE_WEIGHT, isChatTranscript, safeIdentifier, uniqueOutputName, SHIPPING_DOCUMENTS } from '../shared/container.mjs';
import { shrinkFile, cancelShrink } from './shrink.js';
import { icon } from './icons.js';
import { LOADING_STAGES } from '../shared/loading-photos.mjs';
import { extractShipmentFields, shipmentSummary } from '../shared/shipment-summary.mjs';
import { analyzeShipment, shipmentAIStatus } from './shipment-ai.js';
import { fingerprintPhoto } from './photo-fingerprint.js';
import { readPhoto } from './photo-source.js';
import { mapLimit, photoConcurrency } from '../shared/parallel.mjs';
import { resolveShipmentGroup } from '../shared/shipment-detection.mjs';
import { fileNameEvidence, nameTime } from '../shared/file-names.mjs';
import { resolveChatImport } from '../shared/chat-media.mjs';

const $ = id => document.getElementById(id);
const native = window.desktop;
const KIND_ICON = { image: 'image', video: 'video', pdf: 'file', doc: 'file', other: 'file' };
const STATE = { duplicate: 'Duplicate', replaced: 'Replaced', queued: 'Pending', processing: 'Processing', done: 'Reduced', kept: 'Kept as is', error: 'Failed', cancelled: 'Cancelled' };
let outputFolder;
const replaceMode = () => $('cp-output-mode').value === 'replace';
let sourceFolder, folderReplaced = false, replacingFolder = false;
let aiController, analysisProblem = '', packageReady = false;
let items = [], busy = false, cancelled = false, epoch = 0, packs = [], nextId = 1;

const formatSize = n => !n ? '0 KB' : n < 1024 ** 2 ? `${Math.max(0.1, n / 1024).toFixed(1)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`;
const setStatus = message => { $('cp-status').textContent = message; };
const pending = () => packs.length && items.some(item => item.output && !item.saved);
const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const reference = () => $('cp-reference').value.trim().replace(/[^\w.-]+/g, '-').slice(0, 40);
// Mail servers measure the encoded message, and base64 inflates attachments by about 37%.
const emailBudget = () => {
  const mb = Number($('cp-limit').value);
  if (!Number.isFinite(mb) || mb < 1 || mb > 2048) throw Error('Choose an email limit from 1 to 2048 MB.');
  return Math.floor(mb * 1_000_000 / ($('cp-headroom').checked ? 1.37 : 1));
};
const zipBytes = files => 22 + files.reduce((sum, file) => sum + file.size + 76 + 2 * new TextEncoder().encode(file.name).length, 0);


function defaultContainer() {
  const parsed = parseContainer($('cp-container').value);
  return parsed?.id || '';
}
const sealOf = item => item.seal || safeIdentifier($('cp-seal').value);
const trailerOf = item => item.trailer || safeIdentifier($('cp-trailer').value);
const containerOf = item => item.container?.id || defaultContainer() || 'Unassigned';
// The typed seal wins; otherwise the seal read most often in this container (a typed or
// photographed seal photo counts double), never a mix of several.
function containerSeal(list) {
  const typed = safeIdentifier($('cp-seal').value);
  if (typed) return typed;
  const votes = new Map();
  for (const item of list) if (item.seal) votes.set(item.seal, (votes.get(item.seal) || 0) + (item.manualSeal || item.category === 'seals' ? 2 : 1));
  return [...votes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || '';
}

export function activateContainerTool() {
  $('cp-hint').textContent = native ? 'Photos, videos, PDF, Office files, or a WhatsApp chat-export ZIP' : 'Photos, videos (up to 1 GB each), PDF, Office files, or a WhatsApp chat-export ZIP';
  syncContainerField(); syncPresets(); render(); refreshAIStatus();
}

async function refreshAIStatus() {
  const local = $('cp-ai-engine').value === 'local';
  for (const id of ['cp-ai-access','cp-ai-access-label','cp-ai-access-note']) $(id).hidden = local;
  if(local) {
    $('cp-ai-state').textContent = 'Free local ML + OCR + QR. No API key. First use downloads about 154 MB of model weights; photos stay on this device. Loading estimates may need review.';
    $('cp-ai-state').classList.remove('warn'); $('cp-local-mode').hidden = false; return;
  }
  try {
    const service = await shipmentAIStatus();
    if ($('cp-ai-engine').value !== 'cloud') return;
    $('cp-ai-state').textContent = service.available ? 'AI service configured. Enter your access code to analyze shipment previews.' : 'Pro AI is not configured. With Pro AI on, preparation stops and original files are not replaced. Configure the server or choose local mode below.';
    $('cp-ai-state').classList.toggle('warn', !service.available);
    $('cp-local-mode').hidden = service.available;
  } catch {
    if ($('cp-ai-engine').value !== 'cloud') return;
    $('cp-ai-state').textContent = 'AI service could not be reached. Preparation with Pro AI cannot finish until it reconnects. Local mode is available.';
    $('cp-ai-state').classList.add('warn'); $('cp-local-mode').hidden = false;
  }
}
$('cp-local-mode').onclick = () => {
  if (busy) return;
  $('cp-ai').checked = false; $('cp-ai').dispatchEvent(new Event('change'));
  setStatus('Local mode selected. Click Prepare files to read numbers and invoice references locally, then save using the selected output mode. Loading stages need manual selection; uncertain photos are kept.');
};

let importWarnings = [], importNotes = [];
// ---------- Import ----------
// A WhatsApp "Export chat" archive (or any ZIP of files) is unpacked instead of being queued.
async function expandArchives(list) {
  const out = [];
  for (const file of list) {
    if (!/\.zip$/i.test(file.name)) { out.push(file); continue; }
    setStatus(`Opening ${file.name}…`);
    try {
      const { listZipEntries, zipEntryBlob } = await import('../shared/read-zip-blob.mjs');
      const all = await listZipEntries(file);
      const chats = all.filter(entry => !entry.directory && entry.size <= 5 * 1024 ** 2 && isChatTranscript(entry.name));
      const transcript = (await Promise.all(chats.map(async entry => (await zipEntryBlob(file, entry)).text()))).join('\n');
      const entries = all.filter(entry => !entry.directory && entry.size && importableFromZip(entry.name));
      const children = [];
      const stem = file.name.replace(/\.zip$/i, '');
      for (const [index, entry] of entries.entries()) {
        if (index % 20 === 0) { setStatus(`Opening ${file.name}: ${index + 1} of ${entries.length}…`); await new Promise(resolve => setTimeout(resolve, 0)); }
        if (cancelled) { importWarnings.push(`Import of ${file.name} was cancelled. Re-import this ZIP to include every video and document.`); break; }
        const child = new File([await zipEntryBlob(file, entry)], entry.name.split('/').pop());
        child.relativeName = `${stem}/${entry.name}`;
        child.shipmentSource = file; child.transcript = transcript;
        children.push(child);
      }
      out.push(...children);
    } catch (error) { importWarnings.push(`Could not open ${file.name}: ${error.message}`); }
  }
  return out;
}

async function addFiles(input) {
  if (busy) return;
  cancelled = false; importWarnings = []; importNotes = []; analysisProblem = ''; setBusy(true);
  const addedItems = [];
  try {
    const list = input.some(file => /\.zip$/i.test(file.name)) ? await expandArchives(input) : input;
    const known = new Set(items.map(item => `${item.path}|${item.file.size}`));
    for (const file of list) {
      const path = safeRelativePath(file.relativeName || file.webkitRelativePath || file.name);
      const kind = fileKind(path);
      if (kind === 'skip' || !file.size || isChatTranscript(path) || (!sourceFolder && known.has(`${path}|${file.size}`))) continue;
      known.add(`${path}|${file.size}`);
      // Only the name itself: the ZIP around it is named after a chat, not after its contents.
      const { evidence, ...named } = fileNameEvidence(path);
      const item = { id: nextId++, file, path, kind, ...named, hasQrCode: named.category === 'vat', evidence, seal: '', status: 'queued', progress: 0, included: true };
      items.push(item); addedItems.push(item);
    }
    await markDuplicates(addedItems);
    clearPacks(); render();
    if (!$('cp-ai').checked) await readLocalItems(addedItems.filter(item => !item.duplicateOf));
    if ($('cp-ai').checked && !cancelled) {
      try { await readAI(); } catch (error) { analysisProblem = cancelled ? 'AI analysis cancelled.' : error.message; }
    }
    resolveSources();
    const detected = new Set(addedItems.map(item => item.container?.id).filter(Boolean));
    renderChecklist();
    setStatus(`${addedItems.length} files imported · ${detected.size} container numbers detected. ${cancelled ? 'Photo reading cancelled; some files need manual review. ' : ''}${addedItems.filter(item => !item.included).length} similar / extra photos excluded. ${analysisProblem || 'Selection complete.'} ${[...importNotes, ...importWarnings].join(' ')}`);
  } finally {
    sortItems(); setBusy(false); render();
  }
  if ($('cp-auto').checked && !cancelled && !analysisProblem && !importWarnings.length) await prepareFiles(true);
}

// The same photo or video is often forwarded twice in a WhatsApp group ("IMG-…(1).jpg").
// Identical bytes are sent once: the copy is kept in the list but left out of the email.
async function contentKey(file) {
  const edge = 256 * 1024;
  const head = await file.slice(0, edge).arrayBuffer();
  const tail = file.size > edge ? await file.slice(Math.max(edge, file.size - edge)).arrayBuffer() : new ArrayBuffer(0);
  const digest = await crypto.subtle.digest('SHA-256', await new Blob([head, tail]).arrayBuffer());
  return `${file.size}:${[...new Uint8Array(digest)].slice(0, 12).map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
}
async function markDuplicates(added) {
  const seen = new Map();
  for (const item of items) {
    if (!crypto?.subtle) return;
    try { item.contentKey ||= await contentKey(item.file); } catch { continue; }
    const first = seen.get(item.contentKey);
    if (!first) { seen.set(item.contentKey, item); continue; }
    if (!added.includes(item)) continue;
    Object.assign(item, { duplicateOf: first.id, status: 'duplicate', included: false, manualIncluded: false, selectionReason: `Same file as ${first.path.split('/').pop()}: sent once` });
  }
  const count = added.filter(item => item.duplicateOf).length;
  if (count) importNotes.push(`${count} duplicate ${count === 1 ? 'file was' : 'files were'} left out (identical copies).`);
}

const SCANNED = ['weight', 'invoices', 'vat', 'packing', 'shipping', 'documents'];
const scannable = item => item.kind === 'image' && SCANNED.includes(item.category);

async function readLocalItems(list) {
  const reading = $('cp-detect').checked;
  // Fingerprints and previews only serve photo selection and the vision model; without
  // either, decoding every photo would buy nothing, so the default import skips it.
  const needsPixels = reading || $('cp-ai').checked;
  if (!needsPixels) return;
  const pending = list.filter(item => ['image', 'pdf'].includes(item.kind) && !item.localRead);
  if (!pending.length || cancelled) return;
  let scanner, done = 0;
  const lanes = photoConcurrency();
  if (reading) setStatus(`Loading local photo reader (${lanes} at a time)…`);
  try {
    if (reading) scanner = await (await import('./shipment-ocr.js')).createShipmentScanner(lanes);
    const check = () => { if (cancelled) throw Error('Cancelled'); };
    await mapLimit(pending, lanes, async item => {
      if (cancelled) return;
      // Decode the photo once here: OCR, QR, the seal crop and the duplicate
      // fingerprint all read from this one copy instead of decoding it again each.
      let source;
      try {
        if (item.kind === 'image' && (reading || $('cp-ai').checked)) source = await readPhoto(item.file);
        if (source && $('cp-ai').checked) {
          try { item.fingerprint = await fingerprintPhoto(source); } catch { item.review = 'Photo preview unavailable.'; }
          // Keep a small copy for the classifier so it never decodes the original again.
          try { item.mlPreview = await source.previewBlob(); } catch { item.mlPreview = undefined; }
        }
        if (!reading) return;
        const found = item.kind === 'pdf'
          ? await (await import('./shipment-pdf.js')).readShipmentPdf(item.file, scanner, check)
          : await scanner.scan(source || item.file, check);
        item.evidence = {
          containers: [...new Map([...item.evidence.containers, ...found.containers].map(value => [value.id, value])).values()],
          seals: [...new Map([...item.evidence.seals, ...found.seals].map(value => [value.id, value])).values()],
          trailers: [...new Map([...(item.evidence.trailers || []), ...(found.trailers || [])].map(value => [value.id, value])).values()],
        };
        if (found.category) item.category = found.category;
        item.sealDigits = found.sealDigits || [];
        item.sealCrop = found.sealCrop;
        item.fields = extractShipmentFields(found.text);
        if (found.documentType) item.documentType = found.documentType;
        item.invoiceNumber = found.invoiceNumber || item.invoiceNumber || ''; item.hasQrCode = found.hasQrCode === true;
        if (found.invoiceConflict) item.review = 'Multiple invoice numbers: verify the reference.';
        if (found.possibleSeal) item.review = 'Seal photo kept. Number is optional.';
        item.localRead = true;
      } catch (error) { if (!cancelled) item.review = error?.timedOut ? 'Photo too busy to read quickly. Verify its category and numbers.' : 'Could not read this file. Verify its category and numbers manually.'; }
      finally {
        source?.close();
        if (reading) setStatus(`Reading files: ${++done} of ${pending.length}`);
      }
    });
  } finally { await scanner?.close(); }
}

async function readAI() {
  const pendingImages = items.filter(item => ['image', 'pdf'].includes(item.kind) && !item.ai);
  if (!pendingImages.length) { analysisProblem = ''; return; }
  aiController = new AbortController();
  try {
    const local = $('cp-ai-engine').value === 'local';
    if(local) await readLocalItems(pendingImages);
    aiController.signal.throwIfAborted();
    const analyze = local ? (await import('./shipment-local.js')).analyzeLocalShipment : analyzeShipment;
    await analyze(pendingImages, {
      accessCode: $('cp-ai-access').value.trim(), signal: aiController.signal, status: setStatus,
      onResult: found => {
        const item = items.find(value => String(value.id) === found.id);
        item.ai = found;
        // Uncertain evidence must not cause automatic deletion or stage assignment.
        if (found.confidence >= .7 || found.category === 'seals') item.category = found.category;
        item.documentType = found.documentType;
        item.invoiceNumber = found.invoiceNumber || ''; item.hasQrCode = found.hasQrCode;
        item.evidence = {
          containers: [...new Map([...item.evidence.containers, ...(found.container ? [found.container] : [])].map(value => [value.id, value])).values()],
          seals: [...new Map([...item.evidence.seals, ...(found.seal ? [{ id: found.seal, explicit: true }] : [])].map(value => [value.id, value])).values()],
          trailers: item.evidence.trailers || [],
        };
        item.review = found.category === 'seals' && !found.seal ? 'Seal photo kept. Number is optional.' : found.reason;
      },
    });
    analysisProblem = '';
  } finally { aiController = undefined; }
}

function resolveSources() {
  const sources = new Map();
  for (const item of items) {
    const source = item.file.shipmentSource || (item.path.includes('/') ? item.path.split('/')[0] : 'Selected files');
    if (!sources.has(source)) sources.set(source, []);
    sources.get(source).push(item);
  }
  for (const group of sources.values()) resolveChatImport(group, group[0].file.transcript || '', resolveShipmentGroup, item => item.path).forEach((value, index) => {
    const item = group[index];
    if (!item.manualContainer) item.container = value.container;
    if (!item.manualSeal) item.seal = value.seal;
    item.trailer = value.trailer;
    item.chatOrder = value.chatOrder;
    item.review = value.review || item.review;
  });
  // A second seal photo whose serial was only partly legible ("8936" of AKS48936).
  for (const item of items) {
    const serial = (item.seal || '').replace(/\D/g, '');
    if (item.category === 'photos' && serial.length >= 4 && item.sealDigits?.some(digits => serial.includes(digits) || digits.includes(serial))) item.category = 'seals';
  }
}
// Files are numbered in the order they were sent: by the chat, else by the time in the name.
const sentRank = item => item.chatOrder !== undefined ? [0, item.chatOrder] : nameTime(item.path) ? [1, nameTime(item.path)] : [2, 0];
function sortItems() {
  const sent = new Map(items.map(item => [item, sentRank(item)]));
  const order = Object.fromEntries(CATEGORIES.map((category, index) => [category.id, index]));
  items.sort((a, b) => containerOf(a).localeCompare(containerOf(b)) || order[a.category] - order[b.category] || sent.get(a)[0] - sent.get(b)[0] || sent.get(a)[1] - sent.get(b)[1] || a.path.localeCompare(b.path, undefined, { numeric: true }));
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = filename; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// ---------- Table ----------
function resultText(item) {
  if (item.status === 'error') return item.error;
  if (item.status === 'processing') return `${Math.round(item.progress)}%`;
  if (item.output && item.appliedScan && item.scanned) return `${formatSize(item.output.size)} · PDF scan`;
  if (item.output) return ['kept', 'replaced'].includes(item.status) ? formatSize(item.output.size) : `${formatSize(item.output.size)} · −${Math.max(0, Math.round((1 - item.output.size / item.file.size) * 100))}%`;
  return '—';
}

function rowFor(item) {
  if (!item.row) {
    const tr = el('tr');
    const fileCell = el('td'), file = el('div', 'cell-file'); fileCell.append(file);
    const fileIcon = el('span', `file-icon ${item.kind}`); fileIcon.innerHTML = icon(KIND_ICON[item.kind]);
    const names = el('div', 'file-names');
    const name = el('strong', '', item.path.split('/').pop()); name.title = item.path;
    const folder = el('small', '', item.path.includes('/') ? item.path.slice(0, item.path.lastIndexOf('/')) : 'Selected file');
    names.append(name, folder);
    if (item.kind === 'image') {
      item.previewUrl = URL.createObjectURL(item.file);
      const preview = el('a'); preview.href = item.previewUrl; preview.target = '_blank'; preview.rel = 'noopener'; preview.title = 'Open photo to verify numbers and loading stage';
      const thumb = el('img', 'shipment-thumb'); thumb.src = item.previewUrl; thumb.alt = item.file.name; thumb.loading = 'lazy'; preview.append(thumb); file.append(preview);
    } else file.append(fileIcon);
    file.append(names);
    const container = el('td', 'cell-container');
    const containerInput = el('input', 'table-id'); containerInput.placeholder = 'Container number';
    containerInput.setAttribute('aria-label', `Container for ${item.path}`);
    containerInput.onchange = () => {
      const value = containerInput.value.trim(), parsed = parseContainer(value);
      if (value && !parsed) { setStatus('Container number must have 4 letters and 7 digits.'); rowFor(item); return; }
      item.manualContainer = true; item.container = parsed; item.review = parsed && !parsed.valid ? 'Container check digit does not match.' : '';
      clearPacks(); sortItems(); render();
    };
    const sealInput = el('input', 'table-id'); sealInput.placeholder = 'Seal number';
    sealInput.setAttribute('aria-label', `Seal for ${item.path}`);
    sealInput.onchange = () => { item.manualSeal = true; item.seal = safeIdentifier(sealInput.value); clearPacks(); rowFor(item); renderChecklist(); };
    const detectionNote = el('small', 'detection-note');
    container.append(containerInput, sealInput, detectionNote);
    const category = el('td');
    const select = el('select', 'table-select'); select.setAttribute('aria-label', `Category for ${item.path}`);
    for (const option of CATEGORIES) select.append(new Option(option.label, option.id));
    select.onchange = () => { item.category = item.kind === 'video' ? 'videos' : select.value; if (item.category !== 'photos') { item.included = true; item.stage = ''; } clearPacks(); sortItems(); render(); };
    const documentSelect = el('select', 'table-select'); documentSelect.setAttribute('aria-label', `Document type for ${item.path}`);
    for (const type of SHIPPING_DOCUMENTS) documentSelect.append(new Option(type.label, type.id));
    documentSelect.onchange = () => { item.documentType = documentSelect.value; clearPacks(); render(); };
    const invoiceInput = el('input', 'table-id'); invoiceInput.placeholder = 'Invoice number';
    invoiceInput.setAttribute('aria-label', `Invoice number for ${item.path}`);
    invoiceInput.onchange = () => { item.invoiceNumber = safeInvoiceNumber(invoiceInput.value); clearPacks(); render(); };
    const stageSelect = el('select', 'table-select'); stageSelect.setAttribute('aria-label', `Loading stage for ${item.path}`);
    stageSelect.append(new Option('Loading stage: review', ''));
    for (const stage of LOADING_STAGES) stageSelect.append(new Option(`${stage}% loaded`, String(stage)));
    stageSelect.onchange = () => {
      item.stage = stageSelect.value === '' ? '' : Number(stageSelect.value); item.included = true;
      item.manualStage = item.stage; clearPacks(); render();
    };
    const includeLabel = el('label', 'include-photo'), included = el('input'); included.type = 'checkbox';
    included.setAttribute('aria-label', `Include ${item.path}`);
    included.onchange = () => { item.manualIncluded = included.checked; item.included = included.checked; clearPacks(); render(); };
    includeLabel.append(included, document.createTextNode(' Keep photo'));
    const selectionNote = el('small', 'detection-note');
    category.append(select, invoiceInput, documentSelect, stageSelect, includeLabel, selectionNote);
    const size = el('td', 'num');
    const result = el('td', 'cell-result');
    const badge = el('span', 'status-badge'); const detail = el('span', 'result-detail');
    const bar = el('progress'); bar.max = 100;
    result.append(badge, detail, bar);
    const send = el('td', 'cell-send');
    const download = el('button', 'btn btn-secondary btn-sm');
    download.innerHTML = `${icon('arrow-down')}<span>Save</span>`;
    download.onclick = () => { saveBlob(item.output, item.sendName.split('/').pop()); item.saved = true; setStatus(`Saved ${item.sendName.split('/').pop()}.`); };
    send.append(download);
    tr.append(fileCell, container, category, size, result, send);
    item.row = { tr, container, containerInput, sealInput, detectionNote, name, folder, invoiceInput, documentSelect, stageSelect, included, includeLabel, selectionNote, select, size, badge, detail, bar, download };
  }
  const { tr, container, containerInput, sealInput, detectionNote, name, folder, invoiceInput, documentSelect, stageSelect, included, includeLabel, selectionNote, select, size, badge, detail, bar, download } = item.row;
  const id = containerOf(item);
  containerInput.value = id === 'Unassigned' ? '' : id; containerInput.disabled = busy || folderReplaced;
  sealInput.value = sealOf(item); sealInput.disabled = busy || folderReplaced;
  detectionNote.textContent = [item.review || (!item.container && !defaultContainer() ? 'Container not detected' : !sealOf(item) ? 'Seal number optional' : 'Verify detected numbers'), trailerOf(item) && `Trailer ${trailerOf(item)}`].filter(Boolean).join(' · ');
  // Once prepared, the name it is sent under leads and the original one follows it.
  const original = item.path.split('/').pop();
  name.textContent = item.sendName || original;
  folder.textContent = item.sendName ? `was ${original}` : item.path.includes('/') ? item.path.slice(0, item.path.lastIndexOf('/')) : '';
  folder.title = item.path;
  invoiceInput.hidden = !['invoices','vat','packing'].includes(item.category); invoiceInput.value = item.invoiceNumber || ''; invoiceInput.disabled = busy || folderReplaced;
  documentSelect.hidden = item.category !== 'shipping'; documentSelect.disabled = busy || folderReplaced; documentSelect.value = item.documentType || 'SHIPPING_DOC';
  const selecting = false;
  stageSelect.hidden = item.category !== 'photos' || !selecting; stageSelect.disabled = busy || folderReplaced; stageSelect.value = String(item.stage ?? '');
  includeLabel.hidden = item.category !== 'photos' || !selecting; included.checked = item.included !== false; included.disabled = busy || folderReplaced;
  selectionNote.textContent = item.duplicateOf ? item.selectionReason : item.category === 'photos' ? item.selectionReason || '' : '';
  select.value = item.category; select.disabled = busy || folderReplaced || item.kind === 'video';
  size.textContent = formatSize(item.file.size);
  badge.className = `status-badge ${item.status}`; badge.textContent = STATE[item.status];
  detail.textContent = resultText(item); detail.title = item.note || item.error || '';
  bar.hidden = item.status !== 'processing'; bar.value = item.progress;
  download.hidden = !item.output || !item.sendName; download.disabled = busy;
  if (item.sendName) download.title = `Save ${item.sendName.split('/').pop()}`;
  tr.className = item.status === 'error' ? 'row-error' : item.included === false ? 'row-excluded' : '';
  return tr;
}

function render() {
  $('cp-rows').replaceChildren(...items.map(rowFor));
  renderChecklist();
  $('cp-table-wrap').hidden = !items.length; $('cp-empty').hidden = items.length > 0;
  $('cp-dropzone').classList.toggle('compact', items.length > 0);
  const counts = Object.fromEntries(CATEGORIES.map(category => [category.id, 0]));
  items.forEach(item => { counts[item.category]++; });
  $('cp-categories').replaceChildren(...CATEGORIES.filter(category => counts[category.id]).map(category => {
    const chip = el('span', 'chip'); chip.append(el('b', '', String(counts[category.id])), document.createTextNode(` ${category.label}`)); return chip;
  }));
  $('cp-categories').hidden = !items.length;
  const containers = new Set(items.map(containerOf));
  $('cp-total').textContent = items.length ? `${items.filter(item => item.included !== false).length} kept / ${items.length} files · ${containers.size} ${containers.size === 1 ? 'container' : 'containers'} · ${formatSize(items.reduce((sum, item) => sum + item.file.size, 0))}` : 'No files imported';
  $('cp-start').disabled = busy || folderReplaced || !items.some(item => item.included !== false);
  $('cp-clear').disabled = busy || (!items.length && !sourceFolder);
  $('cp-pick-files').disabled = busy || Boolean(sourceFolder);
  $('cp-folder-mode').textContent = folderReplaced ? 'Original folder replaced successfully' : replaceMode() && sourceFolder ? `Will replace files in ${sourceFolder.name} after successful preparation` : outputFolder ? `Save to ${outputFolder.name} · originals kept` : 'Choose an output folder · originals kept';
}

function setBusy(value) {
  busy = value;
  $('container-panel').setAttribute('aria-busy', String(value));
  for (const id of ['cp-pick-folder', 'cp-pick-files', 'cp-limit', 'cp-headroom', 'cp-container', 'cp-seal', 'cp-reference', 'cp-forwarder', 'cp-rename', 'cp-scan', 'cp-mute', 'cp-detect', 'cp-trailer', 'cp-ai', 'cp-auto', 'cp-ai-access', 'cp-ai-engine', 'cp-local-mode', 'cp-output-mode', 'cp-pick-output']) $(id).disabled = value || (folderReplaced && !['cp-pick-folder', 'cp-pick-files'].includes(id));
  document.querySelectorAll('[data-cp-limit], #cp-results button').forEach(button => { button.disabled = value; });
  $('cp-start').hidden = value; $('cp-cancel').hidden = !value; $('cp-progress-wrap').hidden = !value;
  items.forEach(rowFor); render();
  window.dispatchEvent(new CustomEvent('container-busy', { detail: value }));
}

function syncPresets() {
  document.querySelectorAll('[data-cp-limit]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.cpLimit === String(Number($('cp-limit').value)))));
}

function syncContainerField() {
  const raw = $('cp-container').value.trim(), parsed = parseContainer(raw), note = $('cp-container-state');
  note.className = 'field-note';
  if (!raw) note.textContent = 'Used for files whose folder or file name has no container number.';
  else if (!parsed) { note.textContent = 'Use 4 letters and 7 digits, for example MSCU 123456-7.'; note.classList.add('warn'); }
  else if (!parsed.valid) { note.textContent = `${parsed.id}: the ISO 6346 check digit does not match. Please verify the number.`; note.classList.add('warn'); }
  else { note.textContent = `${parsed.id} · valid ISO 6346 number`; note.classList.add('ok'); }
  $('cp-name-example').textContent = `${parsed?.id || 'MSCU1234567'}_SEAL-123456_WEIGHT_01.jpg`;
}

// ---------- Processing ----------
$('cp-start').onclick = () => prepareFiles(false).catch(error => { setBusy(false); setStatus(error.message); });
async function prepareFiles(automatic = false) {
  if (busy || folderReplaced || !items.length) return;
  let budget;
  try { budget = emailBudget(); } catch (error) { setStatus(error.message); $('cp-limit').focus(); return; }
  if (!automatic && pending() && !confirm('Prepare the files again? Downloads you have not saved will be replaced.')) return;
  if ($('cp-ai').checked) {
    cancelled = false; setBusy(true);
    try { await readAI(); resolveSources(); sortItems(); }
    catch (error) { analysisProblem = cancelled ? 'AI analysis cancelled.' : error.message; setStatus(analysisProblem); return; }
    finally { setBusy(false); }
    if (cancelled) return;
  } else {
    analysisProblem = ''; cancelled = false; setBusy(true);
    try { await readLocalItems(items); resolveSources(); sortItems(); renderChecklist(); }
    catch (error) { setStatus(`Local reading unavailable: ${error.message}`); return; }
    finally { setBusy(false); }
    if (cancelled) return;
  }
  if (importWarnings.length) { setStatus(importWarnings.join(' ') + ' Re-import the missing files before preparing.'); return; }
  const mute = $('cp-mute').checked;
  cancelled = false; const token = ++epoch;
  // One budget for the entire import, including all containers and every video.
  const included = items.filter(item => item.included !== false);
  const reserve = 65_536 + included.length * 2048;
  if (budget <= reserve) { setStatus('Too many files for this email limit.'); return; }
  const targets = allocateBudget(included.map(item => item.file.size), budget - reserve, included.map(item => SHARE_WEIGHT[item.kind] || 1));
  included.forEach((item, index) => { item.plan = targets[index]; });
  const scan = $('cp-scan').checked;
  const queue = items.filter(item => item.included !== false && (!item.output || item.appliedTarget !== item.plan || item.mute !== mute || item.appliedScan !== scan));
  queue.forEach(item => Object.assign(item, { status: 'queued', progress: 0, output: undefined, sendName: '', error: '', note: '' }));
  clearPacks(); setBusy(true);
  let last = 0;
  for (const [index, item] of queue.entries()) {
    if (cancelled || token !== epoch) { item.status = 'cancelled'; rowFor(item); continue; }
    item.status = 'processing'; rowFor(item); item.row.tr.scrollIntoView({ block: 'nearest' });
    setStatus(`Processing ${index + 1} of ${queue.length}: ${item.path}`);
    $('cp-progress').value = index / queue.length * 100;
    const job = {
      mute,
      check: () => { if (cancelled || token !== epoch) throw Error('Cancelled'); },
      progress: value => { item.progress = value; const now = performance.now(); if (now - last > 120) { last = now; rowFor(item); } },
      status: setStatus,
    };
    await new Promise(resolve => setTimeout(resolve, 0));
    try {
      // A phone photo of a weight ticket or invoice becomes a clean, straightened PDF scan.
      let source = item;
      if (scan && scannable(item)) {
        if (!item.scanned) {
          setStatus(`Scanning ${item.path.split('/').pop()} like a document scanner…`);
          const { scanToPdf } = await import('./doc-scan.js');
          const { pdf, found } = await scanToPdf([item.file]);
          job.check();
          item.scanned = new File([pdf], replaceExtension(item.file.name, 'pdf'), { type: 'application/pdf' });
          item.scanFound = found;
        }
        source = { ...item, file: item.scanned, kind: 'pdf', path: replaceExtension(item.path, 'pdf') };
      }
      const result = await shrinkFile(source, item.plan, job);
      if (result.blob.size > item.plan) throw Error('Still above its share of the email.');
      const scanNote = source !== item ? `Scanned to PDF${item.scanFound ? ' · page straightened' : ''}` : '';
      Object.assign(item, { output: result.blob, outputExtension: extensionOf(result.path) || extensionOf(item.path), note: [scanNote, result.kept ? '' : result.note].filter(Boolean).join(' · ') || result.note, appliedTarget: item.plan, appliedScan: scan, mute, status: result.kept && source === item ? 'kept' : 'done' });
    } catch (error) {
      item.status = cancelled ? 'cancelled' : 'error';
      item.error = cancelled ? '' : error.message || 'Out of memory. Use the desktop app for very large files.';
    }
    item.progress = 100; rowFor(item);
  }
  $('cp-progress').value = 100;
  setBusy(false); buildPacks(budget);
  if (packageReady && replaceMode() && sourceFolder) await replaceOriginalFolder();
  else if (packageReady && !replaceMode() && outputFolder) await savePreparedToFolder();
  else if (packageReady) setStatus(replaceMode() ? 'This import has no writable source folder. Choose Save to chosen folder to save the results.' : 'Ready. Click Save to chosen folder to select where these files go.');
}

$('cp-cancel').onclick = async () => {
  if (replacingFolder) return;
  cancelled = true; ++epoch; aiController?.abort(); setStatus('Cancelling…');
  try { await cancelShrink(); } catch (error) { setStatus(error.message); }
};

// ---------- Packaging ----------
function clearPacks() { packageReady = false; items.forEach(item => { item.sendName = ''; if (item.row) rowFor(item); }); packs = []; $('cp-results').hidden = true; $('cp-packs').replaceChildren(); }

function buildPacks(budget) {
  const rename = $('cp-rename').checked, ref = reference();
  const groups = new Map();
  for (const item of items.filter(entry => entry.output && entry.included !== false)) {
    const container = containerOf(item);
    if (!groups.has(container)) groups.set(container, []);
    groups.get(container).push(item);
  }
  const usedNames = new Set();
  packs = [...groups].map(([container, list]) => {
    const files = [];
    // Every file of one container carries the same seal, so the names sort together
    // instead of switching between "…_SEAL-X_…" and no seal from one photo to the next.
    const seal = containerSeal(list);
    for (const category of CATEGORIES) {
      const inCategory = list.filter(item => item.category === category.id);
      inCategory.forEach((item, index) => {
        const path = uniqueOutputName(standardPath(container, category.id, index + 1, inCategory.length, item.outputExtension, item.path.replace(/\.[^./]+$/, `.${item.outputExtension}`), rename, seal, item.category === 'photos' ? item.stage : '', item.documentType, item.invoiceNumber, item.hasQrCode), usedNames);
        item.sendName = path;
        files.push({ item, name: path, blob: item.output, size: item.output.size });
      });
    }
    const base = `${container}${ref ? `_${ref}` : ''}`;
    return { container, base, files };
  });
  items.forEach(rowFor);
  renderPacks(budget);
}

function renderPacks(budget) {
  const failed = items.filter(item => item.included !== false && item.status === 'error');
  const ready = packs.reduce((sum, pack) => sum + pack.files.length, 0);
  const allFiles = packs.flatMap(pack => pack.files);
  const totalBytes = zipBytes(allFiles);
  const missing = items.filter(item => item.included !== false && !item.output);
  packageReady = Boolean(ready && !missing.length && !cancelled && !analysisProblem && !importWarnings.length && totalBytes <= budget);
  const reduced = items.filter(item => item.included !== false && item.status === 'done');
  const before = reduced.reduce((sum, item) => sum + item.file.size, 0), after = reduced.reduce((sum, item) => sum + item.output.size, 0);
  $('cp-results-title').textContent = packageReady ? `${ready} files ready · one email` : 'Package incomplete — needs attention';
  $('cp-results-sub').textContent = `Whole batch: ${(totalBytes / 1_000_000).toFixed(2)} / ${(budget / 1_000_000).toFixed(2)} MB, including ZIP headers. ${packageReady ? `${before ? `${Math.round((1 - after / before) * 100)}% smaller than the originals.` : ""}` : totalBytes > budget ? 'Above the total limit; increase the limit or reduce the selection.' : `${missing.length} files unfinished. ${analysisProblem}`}`;
  const cards = packs.map(pack => {
    const card = el('article', 'pack');
    const head = el('div', 'pack-head');
    const total = pack.files.reduce((sum, file) => sum + file.size, 0);
    const title = el('div'); title.append(el('h3', 'mono', pack.container), el('p', '', `${pack.files.length} files · ${formatSize(total)} · part of the combined email`));
    const actions = el('div', 'pack-actions');
    const each = el('button', 'btn btn-secondary'); each.innerHTML = `${icon('arrow-down')}<span>Save ${pack.files.length} files</span>`;
    each.onclick = () => saveFiles(pack.files, `${pack.container}: `);
    const zip = el('button', 'btn btn-secondary'); zip.innerHTML = `${icon('file')}<span>ZIP</span>`;
    zip.title = 'One ZIP of this container, for upload portals';
    zip.onclick = () => downloadPack(pack, pack.files, `${pack.base}.zip`);
    actions.append(each, zip); head.append(title, actions);
    const counts = el('div', 'pack-counts');
    for (const category of CATEGORIES) {
      const count = pack.files.filter(file => file.item.category === category.id).length;
      if (count) counts.append(el('span', 'chip', `${count} ${category.label}`));
    }
    card.append(head, counts);
    return card;
  });
  if (failed.length) {
    const box = el('div', 'alert');
    box.append(el('strong', '', `${failed.length} ${failed.length === 1 ? 'file' : 'files'} could not be reduced`));
    const list = el('ul'); failed.forEach(item => list.append(el('li', '', `${item.path} — ${item.error}`))); box.append(list);
    cards.push(box);
  }
  $('cp-packs').replaceChildren(...cards);
  $('cp-replace-folder').hidden = !replaceMode() || !packageReady || !sourceFolder || folderReplaced;
  $('cp-save-folder').hidden = folderReplaced || !packageReady || !(native?.pickSaveFolder || window.showDirectoryPicker);
  // One main action: saving to a folder where that is possible, downloading where it is not.
  $('cp-download-all').classList.toggle('btn-primary', $('cp-save-folder').hidden);
  $('cp-download-all').classList.toggle('btn-secondary', !$('cp-save-folder').hidden);
  $('cp-download-all').hidden = !packageReady; $('cp-zip-all').hidden = !packageReady;
  $('cp-results').hidden = false;
  $('cp-results').scrollIntoView({ behavior: 'smooth', block: 'start' });
  setStatus(cancelled ? 'Cancelled. Completed files are available below.' : failed.length ? `Finished. ${failed.length} ${failed.length === 1 ? 'file needs' : 'files need'} attention.` : packageReady ? 'Ready. All selected files and every video fit the total email limit.' : 'Package incomplete. Review the results.');
}

async function downloadPack(pack, files, filename) {
  setBusy(true); setStatus(`Preparing ${filename}…`);
  try {
    const { createZip } = await import('../shared/download-zip.mjs');
    const blob = await createZip(files, { keepFolders: true });
    if (blob.size > emailBudget()) throw Error('ZIP exceeds the total email limit.');
    saveBlob(blob, filename);
    files.forEach(file => { if (file.item) file.item.saved = true; });
    setStatus(`${filename} download started.`);
  } catch (error) { setStatus(`Could not create the ZIP: ${error.message}`); }
  finally { setBusy(false); }
}

// Saves each file on its own, so they can be attached to an email directly.
async function saveFiles(files, prefix = '') {
  setBusy(true);
  try {
    for (const [index, file] of files.entries()) {
      setStatus(`${prefix}saving ${index + 1} of ${files.length}: ${file.name.split('/').pop()}`);
      saveBlob(file.blob, file.name.split('/').pop());
      if (file.item) file.item.saved = true;
      await new Promise(resolve => setTimeout(resolve, 350));
    }
    setStatus(`${files.length} ${files.length === 1 ? 'file' : 'files'} sent to your Downloads folder. Your browser may ask to allow multiple downloads.`);
  } finally { setBusy(false); }
}

$('cp-zip-all').onclick = () => packageReady && downloadPack(null, packs.flatMap(pack => pack.files), 'Container-Load-Pack.zip');

$('cp-download-all').onclick = () => packageReady && saveFiles(packs.flatMap(pack => pack.files));

$('cp-save-folder').onclick = () => savePreparedToFolder();
async function savePreparedToFolder() {
  if (!packageReady) return;
  const files = packs.flatMap(pack => pack.files);
  if (native?.pickSaveFolder) {
    let root = outputFolder?.nativePath;
    try { if (!root) root = await native.pickSaveFolder(); } catch (error) { setStatus(error.message); return; }
    if (!root) return;
    setBusy(true);
    try {
      for (const [index, file] of files.entries()) {
        setStatus(`Saving ${index + 1} of ${files.length}: ${file.name}`);
        await native.saveInto(file.name, new Uint8Array(await file.blob.arrayBuffer()));
        if (file.item) file.item.saved = true;
      }
      setStatus(`Saved ${files.length} files in ${root}, all together in the root folder.`);
      native.openSaveFolder?.().catch(() => {});
    } catch (error) { setStatus(`Could not save: ${error.message}`); }
    finally { setBusy(false); }
    return;
  }
  let root;
  try { root = outputFolder?.handle || await window.showDirectoryPicker({ mode: 'readwrite', id: 'container-pack' }); } catch { return; }
  setBusy(true);
  try {
    const existing = new Set();
    for await (const name of root.keys()) existing.add(name.toLowerCase());
    const collision = files.find(file => existing.has(file.name.toLowerCase()));
    if (collision) throw Error(`A file named ${collision.name} already exists. Choose an empty output folder.`);
    for (const [index, file] of files.entries()) {
      setStatus(`Saving ${index + 1} of ${files.length}: ${file.name}`);
      const segments = file.name.split('/'), name = segments.pop();
      let directory = root;
      for (const segment of segments) directory = await directory.getDirectoryHandle(segment, { create: true });
      const writable = await (await directory.getFileHandle(name, { create: true })).createWritable();
      try { await writable.write(file.blob); await writable.close(); } catch (error) { await writable.abort().catch(() => {}); throw error; }
      if (file.item) file.item.saved = true;
    }
    setStatus(`Saved ${files.length} files to “${root.name}”, all together in the root folder.`);
  } catch (error) { setStatus(`Could not save: ${error.message}`); }
  finally { setBusy(false); }
}

async function replaceOriginalFolder() {
  if (!replaceMode() || !packageReady || !sourceFolder || folderReplaced || busy) return;
  setBusy(true); replacingFolder = true; $('cp-cancel').hidden = true;
  try {
    const prepared = packs.flatMap(pack => pack.files);
    const outputs = [];
    for (const file of prepared) {
      const bytes = new Uint8Array(await file.blob.arrayBuffer());
      file.blob = new Blob([bytes], { type: file.blob.type });
      file.item.output = file.blob;
      outputs.push({ name: file.name, data: native ? bytes : file.blob });
    }
    setStatus(`Replacing files in ${sourceFolder.name}…`);
    const result = sourceFolder.token
      ? await native.replaceShipmentFolder(sourceFolder.token, outputs)
      : await (await import('./source-folder.js')).replaceSourceFolder(sourceFolder, outputs, { status: setStatus });
    folderReplaced = true;
    for (const item of items) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    items = prepared.map(({ item, name, blob }) => {
      item.file = new File([blob], name, { type: blob.type });
      item.path = `${sourceFolder.name}/${name}`; item.saved = true; item.status = 'replaced'; item.row = undefined; item.previewUrl = undefined;
      return item;
    });
    $('cp-replace-folder').hidden = true; $('cp-save-folder').hidden = true;
    $('cp-results-title').textContent = `${prepared.length} files replaced in ${sourceFolder.name}`;
    setStatus(result.cleanupWarning || `Done. Prepared files are in ${sourceFolder.name}. Replaced originals and excluded photos were removed. No CSV or extra output folder.`);
  } catch (error) {
    setStatus(`Folder replacement did not finish: ${error.message}`);
    $('cp-replace-folder').hidden = false;
  } finally { replacingFolder = false; setBusy(false); }
}
$('cp-replace-folder').onclick = replaceOriginalFolder;

async function importFolder(root) {
  if (busy) return;
  if (items.length || sourceFolder) { setStatus('Clear the current batch before choosing a replacement folder.'); return; }
  let selected;
  cancelled = false; setBusy(true);
  const check = () => { if (cancelled) throw Error('Folder import cancelled. Originals were not changed.'); };
  try {
    // The picker runs directly from the user's gesture, before loading modules.
    if (!root && native?.pickShipmentFolder) selected = await native.pickShipmentFolder();
    else if (!root && window.showDirectoryPicker) root = await window.showDirectoryPicker({ mode: replaceMode() ? 'readwrite' : 'read', id: 'shipment-source' });
    else if (!root) {
      if (replaceMode()) setStatus('This browser cannot replace local files. Use the desktop app or choose the output-folder mode.');
      else $('cp-folder-input').click();
      return;
    }
    if (!selected && !root) return;
    check();
    let files;
    if (selected) {
      files = [];
      for (const [index, entry] of selected.files.entries()) {
        check(); setStatus(`Opening folder: ${index + 1} of ${selected.files.length}…`);
        const data = await native.readShipmentFile(selected.token, entry.id);
        const file = new File([data], entry.path.split('/').pop(), { lastModified: entry.lastModified });
        file.relativeName = `${selected.name}/${entry.path}`; file.shipmentSource = selected; files.push(file);
      }
      selected.files = files;
    } else selected = await (await import('./source-folder.js')).openSourceFolder(root, check, replaceMode());
    files = selected.files;
    const transcripts = await Promise.all(files.filter(file => isChatTranscript(file.name) && file.size <= 5 * 1024 ** 2).map(file => file.text()));
    check();
    for (const file of files) file.transcript = transcripts.join('\n');
    sourceFolder = selected; folderReplaced = false;
  } finally { setBusy(false); }
  await addFiles(selected.files);
}

$('cp-pick-output').onclick = async () => {
  if (busy) return;
  try {
    if (native?.pickSaveFolder) {
      const path = await native.pickSaveFolder();
      if (!path) return;
      outputFolder = { name: path, nativePath: path };
    } else if (window.showDirectoryPicker) {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite', id: 'container-output' });
      outputFolder = { name: handle.name, handle };
    } else { setStatus('This browser cannot write to a chosen folder. Use the desktop app or download a ZIP.'); return; }
    $('cp-output-state').textContent = `Destination: ${outputFolder.name}`;
    render();
    if (packageReady && !replaceMode()) await savePreparedToFolder();
  } catch (error) { if (error.name !== 'AbortError') setStatus(error.message); }
};
$('cp-output-mode').onchange = async () => {
  if (replaceMode() && sourceFolder?.root) {
    try {
      if (await sourceFolder.root.requestPermission({mode:'readwrite'}) !== 'granted') throw Error('Write access was not granted; originals will be kept.');
    } catch (error) { $('cp-output-mode').value = 'folder'; setStatus(error.message); }
  }
  $('cp-pick-output').hidden = replaceMode();
  $('cp-output-state').textContent = replaceMode() ? 'Replaces imported originals only after all files are prepared successfully.' : outputFolder ? `Destination: ${outputFolder.name}` : 'Choose your output folder. Originals are kept.';
  if (packs.length) renderPacks(emailBudget());
  render();
};

// ---------- Inputs ----------
$('cp-pick-folder').onclick = () => importFolder().catch(error => { if (error.name !== 'AbortError') setStatus(error.message); });
$('cp-pick-files').onclick = () => { if (!busy && !sourceFolder) $('cp-files-input').click(); };
for (const id of ['cp-files-input', 'cp-folder-input']) $(id).onchange = event => { const picked = [...event.target.files]; event.target.value = ''; addFiles(picked).catch(error => setStatus(error.message)); };
$('cp-clear').onclick = () => {
  if (busy || (pending() && !confirm('Clear all files? Downloads you have not saved will be lost.'))) return;
  $('cp-forwarder').value = '';
  items.forEach(item => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); }); items = []; sourceFolder = undefined; folderReplaced = false; analysisProblem = ''; importWarnings = []; clearPacks(); setBusy(false); setStatus(''); renderChecklist();
};
$('cp-limit').addEventListener('input', () => { syncPresets(); clearPacks(); });
$('cp-headroom').addEventListener('change', clearPacks);
$('cp-scan').addEventListener('change', clearPacks);
$('cp-ai').addEventListener('change', () => { analysisProblem = ''; clearPacks(); setStatus($('cp-ai').checked ? 'Automatic detection enabled with the selected engine.' : 'Local mode: loading percentages require manual selection.'); });
// What an email for a loaded container is expected to carry. Missing items are warned
// about, never blocked: the files that are there are still prepared and sent.
function renderChecklist() {
  const list = $('cp-checklist');
  const notes = [];
  const byContainer = new Map();
  for (const item of items.filter(entry => entry.included !== false)) {
    const id = containerOf(item);
    if (!byContainer.has(id)) byContainer.set(id, []);
    byContainer.get(id).push(item);
  }
  for (const [id, group] of byContainer) {
    const name = byContainer.size > 1 ? `${id}: ` : '';
    if (id === 'Unassigned' && group.some(item => item.kind === 'image')) notes.push(`${name}No container number found. Type it under Shipment or check the photos.`);
    if (!group.some(item => item.category === 'seals')) notes.push(`${name}No seal photo. Add a photo of the seal before sending.`);
    else if (!containerSeal(group)) notes.push({ text: `${name}Seal photo found, but the number could not be read. Type it under Shipment — here is the seal:`, crops: group.map(item => item.sealCrop).filter(Boolean).slice(0, 3) });
    if (!group.some(item => item.category === 'weight')) notes.push(`${name}No weight ticket. Add the weight ticket before sending.`);
    // The invoice bills the weight the ticket measured; a difference is a typing slip in one of them.
    const billed = group.find(item => ['invoices', 'vat'].includes(item.category) && item.fields?.weightMt)?.fields.weightMt;
    // A truck head's own weighing (a few hundred kg) is added by hand to the load's ticket;
    // it is never the load's weight itself.
    const ticket = group.find(item => item.category === 'weight' && item.fields?.weightMt && !item.fields.headTicket)?.fields;
    const head = group.find(item => item.category === 'weight' && item.fields?.headTicket)?.fields;
    const weighed = ticket?.weightMt;
    if (billed && weighed && Math.abs(billed - weighed) >= 0.0005) notes.push(ticket.weightHandwritten
      ? `${name}Invoice says ${billed.toFixed(3)} MT; the handwritten figure on the weight ticket reads ${weighed.toFixed(3)} MT (handwriting may be misread). Check the ticket.`
      : `${name}Invoice says ${billed.toFixed(3)} MT, weight ticket ${weighed.toFixed(3)} MT. Check which is right before sending.`);
    else if (!billed && ticket?.weightCheck) {
      const read = ticket.ticket || {}, printed = (read.net / 1000).toFixed(3);
      notes.push(read.handwrittenUnread
        ? `${name}Weight ticket: something is written by hand under the net weight but could not be read. Using the printed net ${printed} MT — check the ticket.`
        : read.handwritten
          ? `${name}Weight ticket: the handwritten total reads ${weighed.toFixed(3)} MT (printed net ${printed} MT). Check the ticket.`
          : `${name}Weight ticket: the printed weighings did not add up when read. Using ${weighed.toFixed(3)} MT — check the ticket.`);
    }
    if (head && ticket && !ticket.ticket?.adjustment) notes.push(`${name}There is a truck-head weighing of ${Math.round(head.weightMt * 1000)} kg; the load's ticket shows no handwritten addition for it. Check the total.`);
  }
  list.replaceChildren(...notes.map(note => {
    if (typeof note === 'string') return el('li', '', note);
    const item = el('li', '', note.text);
    if (note.crops.length) {
      const strip = el('div', 'seal-crops');
      for (const src of note.crops) {
        const image = el('img'); image.src = src; image.alt = 'Seal close-up. Click to turn it.'; image.title = 'Click to turn';
        let turn = 0;
        image.onclick = () => { turn = (turn + 90) % 360; image.style.transform = `rotate(${turn}deg)`; };
        strip.append(image);
      }
      item.append(strip);
    }
    return item;
  }));
  list.hidden = !notes.length;
  renderEmailText(byContainer);
}

// One line per container for the email subject, and a short block for the body, from the
// invoice first and the weight ticket after it. Edits made in the boxes survive re-renders
// until the detected text itself changes.
const DOCUMENTS = ['invoices', 'vat', 'packing', 'shipping', 'documents'];
function renderEmailText(byContainer) {
  const box = $('cp-email');
  const cards = [];
  for (const [id, group] of byContainer) {
    const field = name => {
      const from = list => list.map(item => item.fields?.[name]).find(Boolean);
      return from(group.filter(item => DOCUMENTS.includes(item.category))) || from(group.filter(item => item.category === 'weight')) || from(group);
    };
    const weightFrom = [...group.filter(item => DOCUMENTS.includes(item.category)), ...group.filter(item => item.category === 'weight' && !item.fields?.headTicket)].find(item => item.fields?.weightMt);
    const po = field('po');
    const forwarder = $('cp-forwarder').value.trim() || rememberedForwarder(po) || field('forwarder');
    const text = shipmentSummary({
      container: id === 'Unassigned' ? '' : id,
      weightMt: weightFrom?.fields.weightMt, weightBasis: weightFrom?.fields.weightBasis,
      seal: containerSeal(group), po, forwarder,
      material: field('material'), sequence: field('sequence'),
      trailer: group.map(trailerOf).find(Boolean),
    });
    if (!text.subject) continue;
    const key = `${text.subject}\n${text.body}`;
    const old = box.querySelector(`[data-container="${CSS.escape(id)}"]`);
    if (old && old.dataset.key === key) { cards.push(old); continue; }
    const card = el('div', 'email-text'); card.dataset.container = id; card.dataset.key = key;
    const subject = el('textarea', 'mono-input'); subject.value = text.subject; subject.rows = 1; subject.setAttribute('aria-label', `Email subject for ${id}`);
    const body = el('textarea', 'mono-input'); body.value = text.body; body.rows = text.body.split('\n').length; body.setAttribute('aria-label', `Email body for ${id}`);
    const copy = (label, field) => {
      const button = el('button', 'btn btn-secondary btn-sm', label);
      button.onclick = async () => {
        try { await navigator.clipboard.writeText(field.value); }
        catch { field.select(); document.execCommand('copy'); }
        button.textContent = 'Copied'; setTimeout(() => { button.textContent = label; }, 1400);
      };
      return button;
    };
    const actions = el('div', 'email-actions'); actions.append(copy('Copy subject', subject), copy('Copy body', body));
    card.append(el('span', 'field-label', byContainer.size > 1 ? `Email subject for ${id}` : 'Email subject'), subject, el('span', 'field-label', 'Email body'), body, actions);
    cards.push(card);
  }
  box.replaceChildren(...cards);
  box.hidden = !cards.length;
}

// The forwarder is not on the invoice, but it stays the same for every container of an order:
// remember what was typed for each PO number (on this device only).
const FORWARDER_KEY = po => `binary-beat.forwarder.${po}`;
function rememberedForwarder(po) {
  if (!po) return '';
  try { return localStorage.getItem(FORWARDER_KEY(po)) || ''; } catch { return ''; }
}
function currentPos() {
  return [...new Set(items.filter(item => ['invoices', 'vat'].includes(item.category)).map(item => item.fields?.po).filter(Boolean))];
}
$('cp-forwarder').addEventListener('change', () => {
  const value = $('cp-forwarder').value.trim();
  for (const po of currentPos()) { try { if (value) localStorage.setItem(FORWARDER_KEY(po), value); else localStorage.removeItem(FORWARDER_KEY(po)); } catch { /* storage unavailable */ } }
  renderChecklist();
});
$('cp-forwarder').addEventListener('input', renderChecklist);

function groupByAllSources() {
  const groups = new Map();
  for (const item of items) {
    const source = item.file.shipmentSource || (item.path.includes('/') ? item.path.split('/')[0] : 'Selected files');
    // A known container shares one quota even across multiple ZIPs. Ambiguous
    // shipments do not lose evidence merely because their IDs are unresolved.
    const id = containerOf(item);
    const key = id !== 'Unassigned' ? id : /Multiple container/.test(item.review || '') ? item : source;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.values()];
}
$('cp-seal').addEventListener('input', () => { clearPacks(); render(); });
$('cp-trailer').addEventListener('input', () => { renderChecklist(); items.forEach(rowFor); });
$('cp-container').addEventListener('input', () => { syncContainerField(); clearPacks(); sortItems(); items.forEach(rowFor); render(); });
for (const id of ['cp-reference', 'cp-rename']) $(id).addEventListener('input', () => { if (packs.length) buildPacks(emailBudget()); });
document.querySelectorAll('[data-cp-limit]').forEach(button => { button.onclick = () => { $('cp-limit').value = button.dataset.cpLimit; syncPresets(); clearPacks(); }; });

const zone = $('cp-dropzone');
zone.addEventListener('dragover', event => { event.preventDefault(); if (!busy) zone.classList.add('dragging'); });
zone.addEventListener('dragleave', () => zone.classList.remove('dragging'));
zone.addEventListener('drop', async event => {
  event.preventDefault(); zone.classList.remove('dragging'); if (busy) return;
  if (sourceFolder) { setStatus('Clear this folder batch before importing other files.'); return; }
  const transferItems = [...event.dataTransfer.items];
  const fallback = [...event.dataTransfer.files];
  const legacyDirectories = transferItems.some(entry => entry.webkitGetAsEntry?.()?.isDirectory);
  const handles = transferItems.map(entry => entry.getAsFileSystemHandle?.());
  try {
    const resolved = (await Promise.all(handles)).filter(Boolean);
    const directories = resolved.filter(handle => handle.kind === 'directory');
    if (directories.length) {
      if (directories.length !== 1 || resolved.length !== 1) throw Error('Choose one shipment folder at a time for replacement.');
      await importFolder(directories[0]);
    } else if (legacyDirectories) setStatus('Use Choose folder to grant access for replacing files in that folder.');
    else await addFiles(fallback);
  } catch (error) { if (error.name !== 'AbortError') setStatus(error.message); }
});
window.addEventListener('beforeunload', event => { if (busy || pending()) { event.preventDefault(); event.returnValue = ''; } });

$('cp-ai-engine').addEventListener('change', () => { for (const item of items) item.ai = undefined; analysisProblem = ''; clearPacks(); refreshAIStatus(); render(); });
