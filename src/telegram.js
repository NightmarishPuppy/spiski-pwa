// Telegram Mini App: снимок состояния для Telegram CloudStorage, упаковка в куски и разбор.
// Чистые функции без DOM и Telegram: их можно проверить в Node (tests/telegram.test.mjs).
//
// В облако Telegram пишем те же документы, что и в Firestore: {id, text, updatedAt, ...}
// плюс надгробия удалённых. Поэтому слияние (reconcile) работает одинаково для обоих хранилищ.
import { SYNC_COLLECTIONS, localToRemote } from './sync.js';

export const TG_PAYLOAD_VERSION = 1;
export const TG_CHUNK_SIZE = 3000;

const validCalendarPref = (value) => ['auto', 'google', 'apple'].includes(value);

/** Локальное состояние → снимок в формате remote (как его понимает reconcile). */
export function telegramRemoteFromState(state) {
  const src = state && typeof state === 'object' ? state : {};
  const remote = { shopping: [], tasks: [], notes: [], prefs: null };
  for (const col of SYNC_COLLECTIONS) {
    const docs = [];
    const items = (Array.isArray(src[col]) ? src[col] : []).filter((item) => item && typeof item.id === 'string'
      && typeof item.text === 'string' && item.text.trim());
    const present = new Set(items.map((item) => item.id));
    for (const item of items) {
      const fromSync = Number(src.sync && src.sync.updated && src.sync.updated[col]
        && src.sync.updated[col][item.id]);
      const updatedAt = (Number.isFinite(fromSync) && fromSync > 0 ? fromSync : (Number(item.createdAt) || 0)) || 1;
      docs.push({ id: item.id, ...localToRemote(col, item, updatedAt) });
    }
    const deleted = src.sync && src.sync.deleted && src.sync.deleted[col] && typeof src.sync.deleted[col] === 'object'
      ? src.sync.deleted[col] : {};
    for (const [id, value] of Object.entries(deleted)) {
      const stamp = Number(value) || 0;
      if (!id || present.has(id) || stamp <= 0) continue;
      docs.push({ id, deleted: true, updatedAt: stamp });
    }
    docs.sort((a, b) => String(a.id).localeCompare(String(b.id)));
    remote[col] = docs;
  }
  const prefTime = Number(src.sync && src.sync.calendarPrefUpdatedAt) || 0;
  if (prefTime > 0 && validCalendarPref(src.calendarPref)) {
    remote.prefs = { calendarPref: src.calendarPref, updatedAt: prefTime };
  }
  return remote;
}

/** Проверенный снимок из облака; повреждённые/чужие данные не ломают синхронизацию. */
export function normalizeTelegramRemote(raw) {
  if (!raw || typeof raw !== 'object' || Number(raw.v) !== TG_PAYLOAD_VERSION) return null;
  const remote = { shopping: [], tasks: [], notes: [], prefs: null };
  for (const col of SYNC_COLLECTIONS) {
    for (const doc of Array.isArray(raw[col]) ? raw[col] : []) {
      if (!doc || typeof doc !== 'object' || typeof doc.id !== 'string' || !doc.id) continue;
      const updatedAt = Number(doc.updatedAt) || 0;
      if (!Number.isFinite(updatedAt) || updatedAt <= 0) continue;
      if (doc.deleted) {
        remote[col].push({ id: doc.id, deleted: true, updatedAt });
      } else if (typeof doc.text === 'string' && doc.text.trim()) {
        remote[col].push(doc);
      }
    }
    remote[col].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  }
  const prefs = raw.prefs;
  if (prefs && typeof prefs === 'object' && validCalendarPref(prefs.calendarPref) && Number(prefs.updatedAt) > 0) {
    remote.prefs = { calendarPref: prefs.calendarPref, updatedAt: Number(prefs.updatedAt) };
  }
  return remote;
}

/** Снимок → строка для CloudStorage. Вся кириллица/эмодзи экранированы, поэтому куски — чистый ASCII
 *  и не могут разрезать суррогатную пару или многобайтовый символ. */
export function encodeTelegramPayload(remote) {
  const payload = {
    v: TG_PAYLOAD_VERSION,
    shopping: (remote && remote.shopping) || [],
    tasks: (remote && remote.tasks) || [],
    notes: (remote && remote.notes) || [],
    prefs: (remote && remote.prefs) || null
  };
  return JSON.stringify(payload).replace(/[\u007f-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** Строка из CloudStorage → снимок remote или null, если данные непонятны. */
export function decodeTelegramPayload(text) {
  if (typeof text !== 'string' || !text) return null;
  try {
    return normalizeTelegramRemote(JSON.parse(text));
  } catch {
    return null;
  }
}

export function splitTelegramChunks(text, size = TG_CHUNK_SIZE) {
  const source = String(text || '');
  const step = Math.max(1, Math.floor(Number(size) || TG_CHUNK_SIZE));
  const result = [];
  for (let i = 0; i < source.length; i += step) result.push(source.slice(i, i + step));
  return result;
}

/** Указатель на активный набор кусков: «a:5» или «b:5». */
export function parseTelegramPointer(value) {
  const match = /^([ab]):(\d{1,4})$/.exec(String(value || ''));
  if (!match) return null;
  const count = Number(match[2]);
  if (!Number.isInteger(count) || count <= 0 || count > 500) return null;
  return { set: match[1], count };
}

/** Новый набор пишется в другой слот (a↔b), чтобы обрыв посреди записи не испортил старый. */
export function nextTelegramChunkSet(pointer) {
  const parsed = parseTelegramPointer(pointer);
  return parsed && parsed.set === 'a' ? 'b' : 'a';
}

export function hasTelegramRemoteData(remote) {
  if (!remote || typeof remote !== 'object') return false;
  return SYNC_COLLECTIONS.some((col) => Array.isArray(remote[col]) && remote[col].length > 0)
    || Boolean(remote.prefs);
}
