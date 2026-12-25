// Резервная копия «Списки»: чистые функции без DOM, сети и сторонних библиотек.
//
// Формат файла (JSON):
// {
//   "format": "spiski-backup",
//   "version": 1,
//   "app": "Списки",
//   "exportedAt": "2026-12-16T20:45:00.000Z",
//   "data": { "shopping": [...], "tasks": [...], "notes": [...], "calendarPref": "auto" }
// }
//
// Импорт поддерживает два сценария:
//   mergeBackup   — добавить к текущим спискам, совпадающие записи не задваивать;
//   replaceWithBackup — заменить списки содержимым копии (как есть).
// Обе функции не изменяют переданные объекты, а возвращают новые.

export const BACKUP_FORMAT = 'spiski-backup';
export const BACKUP_VERSION = 1;
export const MAX_BACKUP_CHARS = 5 * 1024 * 1024;
const NOTE_TITLE_MAX = 70;
const NOTE_FOLDER_MAX = 32;

const CALENDAR_PREFS = ['auto', 'google', 'apple'];
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function error(code, message) {
  return { ok: false, code, error: message };
}

function fallbackId() {
  try {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
  } catch { /* crypto может быть недоступен в старых браузерах */ }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isRealDate(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = month === 2 && leap ? 29 : MONTH_DAYS[month - 1];
  return day <= days;
}

function isRealTime(value) {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function cleanCalendarPref(value) {
  return CALENDAR_PREFS.includes(value) ? value : 'auto';
}

function cleanId(value) {
  return typeof value === 'string' && value.trim() ? value : '';
}

function cleanStamp(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function cleanText(value) {
  return typeof value === 'string' && value.trim() ? value : null;
}

function cleanNoteField(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLength).trim();
}

function cleanOrder(value) {
  if (value === null || value === undefined) return null;
  const order = Number(value);
  return Number.isFinite(order) ? order : null;
}

function cloneShopping(item) {
  const copy = { id: item.id, text: item.text, done: Boolean(item.done), createdAt: Number(item.createdAt) || 0 };
  if (copy.done && Number.isFinite(item.completedAt)) copy.completedAt = item.completedAt;
  const order = cleanOrder(item.order);
  if (order !== null) copy.order = order;
  return copy;
}

function cloneTask(item) {
  const copy = {
    id: item.id, text: item.text, done: Boolean(item.done), createdAt: Number(item.createdAt) || 0,
    due: item.due ? { date: item.due.date, time: item.due.time || null } : null
  };
  if (copy.done && Number.isFinite(item.completedAt)) copy.completedAt = item.completedAt;
  const order = cleanOrder(item.order);
  if (order !== null) copy.order = order;
  return copy;
}

function cloneNote(item) {
  const copy = { id: item.id, text: item.text, createdAt: Number(item.createdAt) || 0 };
  const title = cleanNoteField(item.title, NOTE_TITLE_MAX);
  const folder = cleanNoteField(item.folder, NOTE_FOLDER_MAX);
  if (title) copy.title = title;
  if (folder) copy.folder = folder;
  return copy;
}

function cloneData(data) {
  return {
    shopping: (data.shopping || []).map(cloneShopping),
    tasks: (data.tasks || []).map(cloneTask),
    notes: (data.notes || []).map(cloneNote),
    calendarPref: cleanCalendarPref(data.calendarPref)
  };
}

/** Снимок данных приложения для файла резервной копии. */
export function buildBackup(state, now = new Date()) {
  const source = isObject(state) ? state : {};
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    app: 'Списки',
    exportedAt: now.toISOString(),
    data: {
      shopping: (Array.isArray(source.shopping) ? source.shopping : []).map(cloneShopping),
      tasks: (Array.isArray(source.tasks) ? source.tasks : []).map(cloneTask),
      notes: (Array.isArray(source.notes) ? source.notes : []).map(cloneNote),
      calendarPref: cleanCalendarPref(source.calendarPref)
    }
  };
}

/** Текст файла: читаемый JSON с отступами. */
export function serializeBackup(state, now = new Date()) {
  return `${JSON.stringify(buildBackup(state, now), null, 2)}\n`;
}

/** Имя файла с местной датой и временем: spiski-backup-2026-12-16-2345.json */
export function backupFileName(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `spiski-backup-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.json`;
}

/** Сколько чего в наборе данных. */
export function summarizeBackup(data) {
  const source = isObject(data) ? data : {};
  const shopping = Array.isArray(source.shopping) ? source.shopping : [];
  const tasks = Array.isArray(source.tasks) ? source.tasks : [];
  const notes = Array.isArray(source.notes) ? source.notes : [];
  return {
    shopping: shopping.length,
    shoppingDone: shopping.filter((x) => x && x.done).length,
    tasks: tasks.length,
    tasksDone: tasks.filter((x) => x && x.done).length,
    notes: notes.length,
    total: shopping.length + tasks.length + notes.length
  };
}

function validateShopping(raw, { nowMs, newId }) {
  const used = new Set();
  const result = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    const where = `Пункт ${i + 1} раздела «Покупки»`;
    if (!isObject(item)) return { ok: false, error: `${where} повреждён.` };
    const text = cleanText(item.text);
    if (text === null) return { ok: false, error: `${where} пуст или повреждён: у него нет текста.` };
    let id = cleanId(item.id);
    if (!id || used.has(id)) id = newId();
    used.add(id);
    const copy = { id, text, done: Boolean(item.done), createdAt: cleanStamp(item.createdAt) ?? nowMs };
    const completedAt = cleanStamp(item.completedAt);
    if (copy.done && completedAt !== null) copy.completedAt = completedAt;
    const order = cleanOrder(item.order);
    if (order !== null) copy.order = order;
    result.push(copy);
  }
  return { ok: true, items: result };
}

function validateTasks(raw, { nowMs, newId }) {
  const used = new Set();
  const result = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    const where = `Дело ${i + 1} раздела «Дела»`;
    if (!isObject(item)) return { ok: false, error: `${where} повреждено.` };
    const text = cleanText(item.text);
    if (text === null) return { ok: false, error: `${where} пустое или повреждённое: у него нет названия.` };
    let due = null;
    if (item.due !== null && item.due !== undefined) {
      if (!isObject(item.due)) return { ok: false, error: `${where}: неверно указана дата.` };
      if (!isRealDate(item.due.date)) return { ok: false, error: `${where}: неверная дата (нужен формат ГГГГ-ММ-ДД).` };
      const rawTime = item.due.time;
      let time = null;
      if (rawTime !== null && rawTime !== undefined && rawTime !== '') {
        if (!isRealTime(rawTime)) return { ok: false, error: `${where}: неверное время (нужен формат ЧЧ:ММ).` };
        time = rawTime;
      }
      due = { date: item.due.date, time };
    }
    let id = cleanId(item.id);
    if (!id || used.has(id)) id = newId();
    used.add(id);
    const copy = { id, text, done: Boolean(item.done), createdAt: cleanStamp(item.createdAt) ?? nowMs, due };
    const completedAt = cleanStamp(item.completedAt);
    if (copy.done && completedAt !== null) copy.completedAt = completedAt;
    const order = cleanOrder(item.order);
    if (order !== null) copy.order = order;
    result.push(copy);
  }
  return { ok: true, items: result };
}

function validateNotes(raw, { nowMs, newId }) {
  const used = new Set();
  const result = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    const where = `Заметка ${i + 1} раздела «Заметки»`;
    if (!isObject(item)) return { ok: false, error: `${where} повреждена.` };
    const text = cleanText(item.text);
    if (text === null) return { ok: false, error: `${where} пустая или повреждённая: у неё нет текста.` };
    let id = cleanId(item.id);
    if (!id || used.has(id)) id = newId();
    used.add(id);
    const copy = { id, text, createdAt: cleanStamp(item.createdAt) ?? nowMs };
    const title = cleanNoteField(item.title, NOTE_TITLE_MAX);
    const folder = cleanNoteField(item.folder, NOTE_FOLDER_MAX);
    if (title) copy.title = title;
    if (folder) copy.folder = folder;
    result.push(copy);
  }
  return { ok: true, items: result };
}

/**
 * Проверяет уже разобранный объект резервной копии.
 * Возвращает { ok: true, backup, summary } либо { ok: false, code, error }.
 */
export function validateBackup(raw, { now = new Date(), newId = fallbackId } = {}) {
  const nowMs = now.getTime();
  if (!isObject(raw) || raw.format !== BACKUP_FORMAT) {
    return error('format', 'Это не резервная копия «Списки». Выберите файл, который сохранили кнопкой «Сохранить файл».');
  }
  if (!Number.isInteger(raw.version) || raw.version < 1) {
    return error('version', 'Файл резервной копии повреждён: не указана версия формата.');
  }
  if (raw.version > BACKUP_VERSION) {
    return error('version', `Резервная копия сделана более новой версией приложения (версия ${raw.version}), а эта версия умеет читать только версию ${BACKUP_VERSION}. Обновите приложение и попробуйте снова.`);
  }
  if (raw.version !== BACKUP_VERSION) {
    return error('version', `Эта версия приложения не поддерживает резервные копии версии ${raw.version}.`);
  }
  if (!isObject(raw.data)) {
    return error('structure', 'Файл резервной копии повреждён: в нём нет раздела с данными.');
  }
  const data = raw.data;
  if (!Array.isArray(data.shopping)) return error('structure', 'Файл резервной копии повреждён: нет списка «Покупки».');
  if (!Array.isArray(data.tasks)) return error('structure', 'Файл резервной копии повреждён: нет списка «Дела».');
  if (!Array.isArray(data.notes)) return error('structure', 'Файл резервной копии повреждён: нет списка «Заметки».');

  const options = { nowMs, newId };
  const shopping = validateShopping(data.shopping, options);
  if (!shopping.ok) return error('structure', shopping.error);
  const tasks = validateTasks(data.tasks, options);
  if (!tasks.ok) return error('structure', tasks.error);
  const notes = validateNotes(data.notes, options);
  if (!notes.ok) return error('structure', notes.error);

  const normalized = {
    shopping: shopping.items,
    tasks: tasks.items,
    notes: notes.items,
    calendarPref: cleanCalendarPref(data.calendarPref)
  };
  return {
    ok: true,
    backup: {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      app: 'Списки',
      exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : null,
      data: normalized
    },
    summary: summarizeBackup(normalized)
  };
}

/**
 * Разбирает текст файла и проверяет его. Ничего не меняет и никуда не отправляет.
 * Возвращает { ok: true, backup, summary } либо { ok: false, code, error }.
 */
export function readBackup(text, options = {}) {
  if (typeof text !== 'string') {
    return error('json', 'Не удалось прочитать файл. Выберите резервную копию «Списки» (файл .json).');
  }
  if (text.length > MAX_BACKUP_CHARS) {
    return error('too-large', 'Файл слишком большой для резервной копии «Списки» — больше 5 МБ. Проверьте, тот ли это файл.');
  }
  let raw;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return error('json', 'Не удалось прочитать файл: он повреждён или это не резервная копия «Списки». Выберите файл, сохранённый кнопкой «Сохранить файл».');
  }
  return validateBackup(raw, options);
}

function lower(value) {
  return String(value).toLocaleLowerCase('ru-RU');
}

function uniqueId(candidate, used, newId) {
  let id = candidate && !used.has(candidate) ? candidate : '';
  while (!id || used.has(id)) id = newId();
  used.add(id);
  return id;
}

function emptyStats() {
  return {
    shopping: { added: 0, changed: 0, skipped: 0 },
    tasks: { added: 0, changed: 0, skipped: 0 },
    notes: { added: 0, changed: 0, skipped: 0 }
  };
}

function taskKey(item) {
  return `${lower(item.text)}\u0000${item.due ? `${item.due.date}|${item.due.time || ''}` : ''}`;
}

function noteKey(item) {
  return `${item.createdAt}\u0000${lower(item.text)}`;
}

/**
 * Добавляет содержимое копии к текущим спискам, не задваивая совпадающие записи.
 * - покупки совпадают по названию без учёта регистра; активная покупка важнее купленной;
 * - дела — по названию и сроку; активное дело важнее выполненного;
 * - заметки — по времени и тексту (или id), поэтому повторный импорт той же копии ничего не задваивает;
 * - настройка календаря и активная вкладка остаются текущими.
 * Исходные state и data не изменяются.
 */
export function mergeBackup(currentState, backupData, { newId = fallbackId } = {}) {
  const source = isObject(currentState) ? currentState : {};
  const incoming = isObject(backupData) ? backupData : {};
  const next = {
    ...source,
    shopping: (Array.isArray(source.shopping) ? source.shopping : []).map((x) => ({ ...x })),
    tasks: (Array.isArray(source.tasks) ? source.tasks : []).map((x) => ({ ...x, due: x.due ? { ...x.due } : null })),
    notes: (Array.isArray(source.notes) ? source.notes : []).map((x) => ({ ...x }))
  };
  next.calendarPref = cleanCalendarPref(source.calendarPref);
  const stats = emptyStats();

  // Покупки.
  const shoppingById = new Set(next.shopping.map((x) => x.id));
  const shoppingByText = new Map(next.shopping.map((x) => [lower(x.text), x]));
  for (const raw of Array.isArray(incoming.shopping) ? incoming.shopping : []) {
    const item = cloneShopping(raw);
    const same = shoppingByText.get(lower(item.text));
    if (same) {
      if (same.done && !item.done) {
        same.done = false;
        delete same.completedAt;
        stats.shopping.changed += 1;
      } else {
        stats.shopping.skipped += 1;
      }
      continue;
    }
    item.id = uniqueId(item.id, shoppingById, newId);
    next.shopping.push(item);
    shoppingByText.set(lower(item.text), item);
    stats.shopping.added += 1;
  }

  // Дела.
  const tasksById = new Set(next.tasks.map((x) => x.id));
  const tasksByKey = new Map(next.tasks.map((x) => [taskKey(x), x]));
  for (const raw of Array.isArray(incoming.tasks) ? incoming.tasks : []) {
    const item = cloneTask(raw);
    const same = tasksByKey.get(taskKey(item));
    if (same) {
      if (same.done && !item.done) {
        same.done = false;
        delete same.completedAt;
        stats.tasks.changed += 1;
      } else {
        stats.tasks.skipped += 1;
      }
      continue;
    }
    item.id = uniqueId(item.id, tasksById, newId);
    next.tasks.push(item);
    tasksByKey.set(taskKey(item), item);
    stats.tasks.added += 1;
  }

  // Заметки.
  const notesById = new Set(next.notes.map((x) => x.id));
  const notesByKey = new Set(next.notes.map(noteKey));
  for (const raw of Array.isArray(incoming.notes) ? incoming.notes : []) {
    const item = cloneNote(raw);
    if (notesByKey.has(noteKey(item))) {
      stats.notes.skipped += 1;
      continue;
    }
    item.id = uniqueId(item.id, notesById, newId);
    next.notes.push(item);
    notesByKey.add(noteKey(item));
    stats.notes.added += 1;
  }

  return { state: next, stats };
}

/**
 * Полностью заменяет списки содержимым копии (без слияния).
 * Активная вкладка остаётся текущей; настройка календаря берётся из копии.
 */
export function replaceWithBackup(currentState, backupData) {
  const source = isObject(currentState) ? currentState : {};
  const incoming = isObject(backupData) ? backupData : {};
  const data = cloneData(incoming);
  const next = {
    ...source,
    shopping: data.shopping,
    tasks: data.tasks,
    notes: data.notes,
    calendarPref: data.calendarPref
  };
  return { state: next, stats: summarizeBackup(data) };
}
