// What a file's own name says about it. Names are weak evidence: phones and WhatsApp number
// their files, and the ZIP or folder around them is usually named after a person or a group.
import { SHIPPING_DOCUMENTS, CATEGORIES, categorize, detectContainer } from './container.mjs';
import { detectShipmentText, KNOWN_SEAL_PREFIXES } from './shipment-detection.mjs';
import { invoiceEvidence, safeInvoiceNumber } from './invoice-documents.mjs';

const baseName = path => String(path).split(/[\\/]/).pop();
// iOS chat exports put a running number before every name: "00000012-PHOTO-2026-10-13-…".
const withoutExportNumber = name => name.replace(/^\d{8}-/, '');

// IMG-20261013-WA0001, PHOTO-2026-10-13-12-00-00, WhatsApp Image 2026-10-13 at …, IMG20261013120000,
// DSC0012345, PXL_20261013_…: a counter or a clock, never a shipment number.
const DEVICE_NAME = /^(?:(?:IMG|VID|AUD|PTT|STK|DOC|GIF|PHOTO|VIDEO|AUDIO|STICKER|DSC[NF]?|PXL|MVIMG|P|FOTO|PIC|CAM|SAVE|SCREENSHOT|SCREEN RECORDING)[\s_-]*\d|WHATSAPP (?:IMAGE|VIDEO|AUDIO|DOCUMENT|PTT)\b|\d[\d\s_().-]*$)/i;
export const isDeviceName = path => DEVICE_NAME.test(withoutExportNumber(baseName(path)).replace(/\.[^.]+$/, ''));

// Names this app wrote itself, so a prepared folder can be imported again unchanged.
function preparedName(name) {
  const stem = name.replace(/\.[^.]+$/, '');
  const document = stem.match(/^(Packing List Inv|VAT|Inv) (.+)$/);
  if (document) {
    const number = /^Number unknown/i.test(document[2]) ? '' : safeInvoiceNumber(document[2].replace(/_\d+$/, ''));
    return { category: { 'Packing List Inv': 'packing', VAT: 'vat', Inv: 'invoices' }[document[1]], invoiceNumber: number };
  }
  const media = stem.match(/^(?:[A-Z]{4}\d{7}|Unassigned)(?:_SEAL-([A-Z0-9-]+))?_([A-Z]+(?:_[A-Z0-9]+)*?)_\d{2,}(?:_\d+)?$/);
  if (!media) return null;
  const seal = media[1] || '', code = media[2], stage = code.match(/^LOADING_(0|25|50|75|100)PCT$/);
  if (stage) return { category: 'photos', stage: Number(stage[1]), seal };
  const category = CATEGORIES.find(value => value.code === code);
  if (category) return { category: category.id, seal };
  return SHIPPING_DOCUMENTS.some(type => type.id === code) ? { category: 'shipping', documentType: code, seal } : null;
}

export function fileNameEvidence(path) {
  const name = withoutExportNumber(baseName(path));
  const folder = String(path).split(/[\\/]/).slice(0, -1).join('/');
  // The file's own number is about this file; the folder's is about everything in it.
  const container = detectContainer(name) || detectContainer(folder);
  const result = { container, category: categorize(path), documentType: '', invoiceNumber: '', stage: '',
    evidence: { containers: container ? [container] : [], seals: [], trailers: [] } };
  const prepared = preparedName(name);
  if (prepared) {
    const { seal, ...rest } = prepared;
    if (seal) result.evidence.seals.push({ id: seal, explicit: true });
    return { ...result, ...rest };
  }
  if (isDeviceName(name)) return result;
  // "INV123456", "inv-2041" and "Weight_Ticket" read as words, the way they are printed.
  const words = name.replace(/\.[^.]+$/, '').replace(/_+/g, ' ').replace(/\b(INV(?:OICE)?)[-.\s]*(?=\d)/gi, '$1 ');
  const found = detectShipmentText(words);
  result.evidence.trailers = found.trailers;
  result.evidence.seals = found.seals.filter(value => value.explicit || KNOWN_SEAL_PREFIXES.some(prefix => prefix.length > 2 && new RegExp(`^${prefix}\\d`).test(value.id)));
  if (found.documentType) Object.assign(result, { category: found.category, documentType: found.documentType });
  else if (result.category === 'photos' && result.evidence.seals.length) result.category = 'seals';
  if (['invoices', 'packing'].includes(result.category)) result.invoiceNumber = invoiceEvidence(words).invoiceNumber;
  return result;
}

// When a file was taken or sent, as far as its name tells. "1.05.00 PM" comes after "11.00.00 AM".
export function nameTime(path) {
  const name = withoutExportNumber(baseName(path)).normalize('NFKC');
  const match = name.match(/(20\d{2})[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?:(?:\s+at\s+|[-_\s]?)(\d{1,2})[-_.:]?(\d{2})[-_.:]?(\d{2})(?:\s*([AP])\.?M)?)?/i);
  if (!match) return null;
  let hour = Number(match[4] || 0);
  if (match[7]) hour = hour % 12 + (/p/i.test(match[7]) ? 12 : 0);
  // Several photos in one second are told apart by "(2)"; WhatsApp numbers a day's files WA0001….
  const extra = Number(name.match(/-WA(\d+)/i)?.[1] || name.match(/\((\d+)\)\.[^.]+$/)?.[1] || 0);
  return Date.UTC(match[1], match[2] - 1, match[3], hour, match[5] || 0, match[6] || 0) + Math.min(extra, 9999) / 10_000;
}
