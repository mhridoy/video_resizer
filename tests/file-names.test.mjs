import test from 'node:test';
import assert from 'node:assert/strict';
import { fileNameEvidence, isDeviceName, nameTime } from '../shared/file-names.mjs';
import { parseChat, resolveChatImport } from '../shared/chat-media.mjs';
import { detectShipmentText, resolveShipmentGroup } from '../shared/shipment-detection.mjs';

test('the chat a ZIP is named after never decides what its photos are', () => {
  for (const chat of ['Billal Bhai', 'Kolkata Team', 'AKS Invoice Group', 'Cambridge Scale Co', 'Seal 445566']) {
    const found = fileNameEvidence(`WhatsApp Chat with ${chat}/IMG-20261013-WA0001.jpg`);
    assert.equal(found.category, 'photos', chat);
    assert.deepEqual(found.evidence, { containers: [], seals: [], trailers: [] }, chat);
  }
  assert.equal(fileNameEvidence('WhatsApp Chat with TLLU2949292/IMG-20261013-WA0001.jpg').container.id, 'TLLU2949292');
});

test('camera and WhatsApp counters are not seal, container or invoice numbers', () => {
  for (const name of ['IMG20261013.jpg', 'DSC0012345.jpg', 'FOTO-20261013-1.jpg', 'PXL_20261013_120000.jpg', '00000012-PHOTO-2026-10-13-12-00-00.jpg', 'WhatsApp Image 2026-10-13 at 1.05.00 PM.jpeg', '20261013_120000.jpg']) {
    assert.equal(isDeviceName(name), true, name);
    const found = fileNameEvidence(`chat/${name}`);
    assert.equal(found.category, 'photos', name); assert.deepEqual(found.evidence.seals, [], name);
  }
  assert.deepEqual(fileNameEvidence('SADMM2600430.jpg').evidence.seals.map(value => value.id), ['SADMM2600430']);
});

test('reads invoice numbers from names, but not a container or a date', () => {
  const read = name => { const { category, invoiceNumber } = fileNameEvidence(name); return [category, invoiceNumber]; };
  assert.deepEqual(read('x/INV123456.pdf'), ['invoices', '123456']);
  assert.deepEqual(read('x/00000023-Invoice 551.pdf'), ['invoices', '551']);
  assert.deepEqual(read('x/inv-2041.pdf'), ['invoices', '2041']);
  assert.deepEqual(read('x/Commercial Invoice TLLU2949292.pdf'), ['invoices', '']);
  assert.equal(detectShipmentText('INVOICE\nInvoice No\n12/10/2026').invoiceNumber, '');
});

test('names this app wrote read back as what they are', () => {
  const photo = fileNameEvidence('out/KMTU9344936_SEAL-SADMM2600430_LOADING_25PCT_01.jpg');
  assert.deepEqual([photo.category, photo.stage, photo.container.id, photo.evidence.seals[0].id], ['photos', 25, 'KMTU9344936', 'SADMM2600430']);
  for (const [name, category] of [['KMTU9344936_SEAL-SADMM2600430_WEIGHT_01.jpg', 'weight'], ['KMTU9344936_CLOSED_DOORS_02.jpg', 'closed'], ['Unassigned_PHOTO_03.jpg', 'photos'], ['KMTU9344936_BILL_OF_LADING_01.pdf', 'shipping'], ['VAT 000123.pdf', 'vat'], ['Packing List Inv 000123.pdf', 'packing'], ['Inv Number unknown 01.pdf', 'invoices']]) {
    assert.equal(fileNameEvidence(`out/${name}`).category, category, name);
  }
  assert.equal(fileNameEvidence('VAT 000123.pdf').invoiceNumber, '000123');
});

test('orders names by the time in them, afternoon after morning', () => {
  const names = ['WhatsApp Image 2026-10-13 at 1.05.00 PM (2).jpeg', 'WhatsApp Image 2026-10-13 at 1.05.00 PM.jpeg', 'WhatsApp Image 2026-10-13 at 11.00.00 AM.jpeg'];
  assert.deepEqual([...names].sort((a, b) => nameTime(a) - nameTime(b)), [...names].reverse());
  assert.equal(nameTime('loading.jpg'), null);
});

test('parses iPhone and Android chats, whichever way round the date is', () => {
  const [photo] = parseChat('\u200e[13/10/26, 1:05:00\u202fPM] Seal Team 123456: \u200e<attached: 00000012-PHOTO-2026-10-13-13-05-00.jpg>');
  assert.equal(photo.attachment, '00000012-photo-2026-10-13-13-05-00.jpg');
  assert.equal(photo.text, ''); assert.equal(photo.time, Date.UTC(2026, 9, 13, 13, 5));
  const chat = parseChat('10/12/26, 23:00 - Ali: IMG-20261012-WA0001.jpg (file attached)\nTLLU 294929 2\n10/13/26, 01:00 - Ali: next\n10/13/26, 01:01 - Ali joined');
  assert.deepEqual(chat.map(message => message.time), [Date.UTC(2026, 9, 12, 23), Date.UTC(2026, 9, 13, 1), Date.UTC(2026, 9, 13, 1, 1)]);
  assert.equal(chat[0].text, 'TLLU 294929 2'); assert.equal(chat[2].text, '');
});

const chatOf = lines => lines.map(([time, text]) => `13/10/2026, ${time} - Rahim: ${text}`).join('\n');
const photo = (n, text = '') => ({ path: `chat/IMG-20261013-WA000${n}.jpg`, evidence: detectShipmentText(text) });
const sent = n => `IMG-20261013-WA000${n}.jpg (file attached)`;
const resolve = (records, lines) => resolveChatImport(records, chatOf(lines), resolveShipmentGroup, record => record.path);
const ids = result => result.map(value => value.container?.id || null);

test('a group chat with several containers gives each photo its own container and seal', () => {
  const photos = [photo(1), photo(2), photo(3), photo(4)];
  const above = resolve(photos, [['10:00', 'TLLU2949292 seal no ML0098812'], ['10:01', sent(1)], ['10:02', sent(2)], ['10:30', 'CSQU3054383 seal no AKS48936'], ['10:31', sent(3)], ['10:32', sent(4)]]);
  assert.deepEqual(ids(above), ['TLLU2949292', 'TLLU2949292', 'CSQU3054383', 'CSQU3054383']);
  assert.deepEqual(above.map(value => value.seal), ['ML0098812', 'ML0098812', 'AKS48936', 'AKS48936']);
  assert.deepEqual(above.map(value => value.chatOrder), [1, 2, 4, 5]);
  const below = resolve(photos, [['10:01', sent(1)], ['10:02', sent(2)], ['10:03', 'TLLU2949292'], ['10:31', sent(3)], ['10:32', sent(4)], ['10:33', 'CSQU3054383']]);
  assert.deepEqual(ids(below), ['TLLU2949292', 'TLLU2949292', 'CSQU3054383', 'CSQU3054383']);
});

test('sittings hours apart do not mix, and a number read off a photo names its own sitting', () => {
  const result = resolve([photo(1), photo(2, 'TLLU2949292'), photo(3), photo(4)], [['08:00', sent(1)], ['08:05', sent(2)], ['16:00', 'CSQU3054383'], ['16:01', sent(3)], ['23:00', sent(4)]]);
  assert.deepEqual(ids(result), ['TLLU2949292', 'TLLU2949292', 'CSQU3054383', null]);
});

test('captions name their own photo; an unclear order is flagged, never guessed', () => {
  const caption = resolve([photo(1), photo(2)], [['10:00', `${sent(1)}\nTLLU2949292`], ['10:01', `${sent(2)}\nCSQU3054383`]]);
  assert.deepEqual(ids(caption), ['TLLU2949292', 'CSQU3054383']);
  const unclear = resolve([photo(1), photo(2), photo(3)], [['10:00', sent(1)], ['10:01', 'TLLU2949292'], ['10:02', sent(2)], ['10:03', 'CSQU3054383'], ['10:04', sent(3)]]);
  assert.deepEqual(ids(unclear), [null, null, null]);
  assert.ok(unclear.every(value => /Multiple/.test(value.review)));
});

test('a chat about one container still names every file in it', () => {
  const result = resolve([photo(1), photo(2), photo(3)], [['08:00', 'TLLU2949292'], ['08:05', sent(1)], ['20:00', sent(2)]]);
  assert.deepEqual(ids(result), ['TLLU2949292', 'TLLU2949292', 'TLLU2949292']);
});
