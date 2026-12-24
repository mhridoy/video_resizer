// Which chat messages belong to which photos. One WhatsApp group carries many containers, so
// the whole transcript cannot name every file: a photo belongs to the messages sent around it.
// The transcript is data only; nothing in it is executed.
import { detectShipmentText } from './shipment-detection.mjs';

const plain = value => String(value || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').normalize('NFKC');
const westernDigits = value => value.replace(/[٠-٩]/g, n => String(n.charCodeAt(0) - 1632)).replace(/[۰-۹]/g, n => String(n.charCodeAt(0) - 1776));
const key = name => plain(name).split('/').pop().trim().toLowerCase();

// "[13/10/26, 1:05:00 PM] Name: text" (iPhone) or "13/10/2026, 13:05 - Name: text" (Android).
const DATE = String.raw`([\d٠-٩۰-۹]{1,4})[./-]([\d٠-٩۰-۹]{1,2})[./-]([\d٠-٩۰-۹]{1,4}),?\s+([\d٠-٩۰-۹]{1,2})[:.]([\d٠-٩۰-۹]{2})(?:[:.]([\d٠-٩۰-۹]{2}))?\s*([ap]\.?\s?m\.?)?`;
const HEADERS = [new RegExp(String.raw`^\[${DATE}\]\s*(.*)$`, 'i'), new RegExp(String.raw`^${DATE}\s+[-–]\s+(.*)$`, 'i')];

function times(rows) {
  // 03/04 is ambiguous. A chat only moves forward, so take the order that goes backwards least.
  const read = order => rows.map(({ date: [a, b, c], clock: [hour, minute, second, half] }) => {
    const [year, month, day] = a > 31 ? [a, b, c] : order === 'dmy' ? [c, b, a] : [c, a, b];
    if (month < 1 || month > 12 || day < 1 || day > 31) return NaN;
    return Date.UTC(year < 100 ? 2000 + year : year, month - 1, day, half ? hour % 12 + (half === 'p' ? 12 : 0) : hour, minute, second);
  });
  const faults = list => list.filter((time, i) => Number.isNaN(time) || time < list[i - 1]).length;
  const dmy = read('dmy'), mdy = read('mdy');
  return faults(mdy) < faults(dmy) ? mdy : dmy;
}

export function parseChat(transcript) {
  const rows = [];
  for (const line of plain(transcript).split(/\r?\n/)) {
    const match = HEADERS.map(pattern => line.match(pattern)).find(Boolean);
    if (!match) { if (rows.length) rows.at(-1).lines.push(line); continue; }
    const number = value => Number(westernDigits(value || '0'));
    // Without "Name: " it is a system notice. The sender's name is not evidence either.
    const said = match[8].match(/^[^:]{1,80}:\s?(.*)$/);
    rows.push({ date: match.slice(1, 4).map(number), clock: [...match.slice(4, 7).map(number), match[7]?.[0].toLowerCase()], lines: [said ? said[1] : ''] });
  }
  const sent = times(rows);
  return rows.map(({ lines }, index) => {
    // "<attached: NAME>" on iPhone, "NAME (file attached)" on Android, in any language.
    const attached = lines[0].match(/<[^:<>]+:\s*([^<>]+\.\w{2,5})\s*>/) || lines[0].match(/^\s*(.+?\.\w{2,5}) \([^()]*\)\s*$/);
    const text = attached ? [lines[0].replace(attached[0], ''), ...lines.slice(1)] : lines;
    return { index, time: sent[index], attachment: attached ? key(attached[1]) : '', text: text.join('\n').trim() };
  });
}

const GAP = 4 * 60 * 60 * 1000;
const idsIn = text => /\d{3}/.test(text) ? [...new Set(detectShipmentText(text).containers.filter(value => value.valid).map(value => value.id))] : [];

/**
 * Sorts files into the conversations they were sent in.
 * Returns { groups: [{ files, text }], captions: Map(file → text), order: Map(file → position) }.
 * Files the transcript does not mention come back in one group with the whole transcript.
 */
export function groupChatMedia(files, transcript, nameOf = file => file.name) {
  const byName = new Map(files.map(file => [key(nameOf(file)), file]));
  const messages = parseChat(transcript);
  const captions = new Map(), order = new Map(), groups = new Map();
  const bursts = [];
  for (const message of messages) {
    const last = bursts.at(-1)?.at(-1);
    if (!last || message.time - last.time > GAP) bursts.push([]);
    message.file = byName.get(message.attachment);
    message.ids = message.attachment ? [] : idsIn(message.text);
    bursts.at(-1).push(message);
  }
  for (const [number, burst] of bursts.entries()) {
    const named = burst.filter(message => message.ids.length), media = burst.filter(message => message.file);
    if (!media.length) continue;
    let sectionOf = () => 'all';
    if (new Set(named.flatMap(message => message.ids)).size > 1) {
      // Several containers in one sitting. Whether the number is written above or below its
      // photos shows at the ends; when it does not, only photos between two mentions of the
      // same number are certain, and the rest are left for review.
      const above = named[0].index < media[0].index && named.at(-1).index < media.at(-1).index;
      const below = named[0].index > media[0].index && named.at(-1).index > media.at(-1).index;
      const label = message => message?.ids.join('+') || '';
      sectionOf = message => {
        const before = label(named.findLast(value => value.index <= message.index));
        const after = label(named.find(value => value.index >= message.index));
        return above ? before : below ? after : before === after ? before : '';
      };
    }
    for (const message of burst) {
      const section = sectionOf(message), id = `${number}:${section}`;
      if (!groups.has(id)) groups.set(id, { files: [], lines: [], unsure: !section, burst });
      const group = groups.get(id);
      if (!message.attachment) group.lines.push(message.text);
      if (!message.file || order.has(message.file)) continue;
      group.files.push(message.file); order.set(message.file, message.index);
      if (message.text) captions.set(message.file, message.text);
    }
  }
  const result = [...groups.values()].filter(group => group.files.length)
    // Unsure photos see every number of the conversation, so they are flagged, not guessed.
    .map(({ files: list, lines, unsure, burst }) => ({ files: list, text: (unsure ? burst.map(message => message.text) : lines).join('\n') }));
  const rest = files.filter(file => !order.has(file));
  if (rest.length) result.push({ files: rest, text: transcript });
  return { groups: result, captions, order };
}

/** Resolves one import: as a whole when it is one container, otherwise conversation by conversation. */
export function resolveChatImport(records, transcript, resolve, nameOf) {
  const { groups, captions, order } = groupChatMedia(records, transcript, nameOf);
  const merge = (a, b) => [...new Map([...(a || []), ...b].map(value => [value.id, value])).values()];
  const withCaption = record => {
    if (!captions.has(record)) return record;
    const said = detectShipmentText(captions.get(record)), own = record.evidence;
    return { ...record, evidence: { ...own, containers: merge(own.containers, said.containers), seals: merge(own.seals, said.seals.filter(value => value.explicit)), trailers: merge(own.trailers, said.trailers) } };
  };
  const captioned = new Map(records.map(record => [record, withCaption(record)]));
  const ids = new Set([...idsIn(transcript), ...[...captioned.values()].flatMap(record => record.evidence.containers.filter(value => value.valid && !value.corrected).map(value => value.id))]);
  const resolved = new Map();
  for (const group of ids.size > 1 ? groups : [{ files: records, text: transcript }]) {
    resolve(group.files.map(file => captioned.get(file)), group.text).forEach((value, index) => resolved.set(group.files[index], value));
  }
  return records.map(record => ({ ...resolved.get(record), chatOrder: order.get(record) }));
}
