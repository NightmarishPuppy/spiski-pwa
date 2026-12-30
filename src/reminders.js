// Общая логика будущих Telegram-напоминаний. Модуль ничего не знает о DOM, Telegram SDK,
// сети и конкретном хостинге: его используют и приложение, и будущий обработчик бота.
//
// Клиент собирает снимок дел (buildReminderSnapshot). Будущий сервер применяет снимок
// к своим строкам (reconcileReminderRows), выбирает срок (selectDueReminders) и после
// успешной отправки помечает строку (markRemindersSent). Реальной отправки здесь нет.

export const REMINDER_PAYLOAD_VERSION = 1;
export const REMINDER_DEFAULT_TIME = '09:00';
export const REMINDER_MAX_ENTRIES = 10000;
export const REMINDER_TEXT_LIMIT = 5000;
export const TELEGRAM_MESSAGE_LIMIT = 4096;

const MAX_TASK_ID = 256;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const ROW_STATUSES = ['pending', 'sent', 'skipped', 'cancelled'];

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isStamp = (value) => Number.isSafeInteger(value) && value > 0;
const compareIds = (a, b) => (a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0);

function positiveStamp(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.min(Math.max(1, Math.floor(number)), Number.MAX_SAFE_INTEGER);
}

function dateParts(value) {
  if (typeof value !== 'string') return null;
  const match = DATE_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(year, month - 1, day);
  if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) return null;
  return { year, month, day };
}

/**
 * Локальные дата/время дела → момент времени (epoch, миллисекунды).
 * Для дела без времени берётся время по умолчанию (09:00) в текущем часовом поясе.
 * Если время попало в «дырку» перевода часов, JavaScript сдвинет его на ближайшее
 * существующее время тех же суток; это допустимо.
 */
export function localReminderTimestamp(due, { defaultTime = REMINDER_DEFAULT_TIME } = {}) {
  if (!isRecord(due)) return null;
  const parts = dateParts(due.date);
  if (!parts) return null;
  const rawTime = due.time;
  const allDay = rawTime === null || rawTime === undefined || rawTime === '';
  const time = allDay ? defaultTime : rawTime;
  if (typeof time !== 'string') return null;
  const timeMatch = TIME_RE.exec(time);
  if (!timeMatch) return null;
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const when = new Date(parts.year, parts.month - 1, parts.day, hour, minute, 0, 0);
  const timestamp = when.getTime();
  if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
  if (when.getFullYear() !== parts.year || when.getMonth() !== parts.month - 1 || when.getDate() !== parts.day) return null;
  return { dueAt: timestamp, date: due.date, time, allDay };
}

/**
 * Локальное состояние → снимок для будущего сервера.
 *
 * В снимок входят ВСЕ живые дела (с напоминанием или с reminder: null), а также
 * надгробия удалённых дел. Благодаря меткам revision сервер может отличить свежее
 * изменение от старого снимка с другого устройства. Прошлые сроки не отбрасываются:
 * сервер сам решит, что делать с новым для него просроченным делом.
 */
export function buildReminderSnapshot(state, { now = Date.now(), defaultTime = REMINDER_DEFAULT_TIME } = {}) {
  const source = isRecord(state) ? state : {};
  const generatedAt = positiveStamp(now) || positiveStamp(Date.now()) || 1;
  const entries = [];
  const seen = new Set();

  for (const task of Array.isArray(source.tasks) ? source.tasks : []) {
    if (!isRecord(task) || typeof task.id !== 'string' || !task.id || task.id.length > MAX_TASK_ID) continue;
    if (seen.has(task.id)) continue;
    seen.add(task.id);

    const synced = source.sync && source.sync.updated && source.sync.updated.tasks
      && source.sync.updated.tasks[task.id];
    const revision = positiveStamp(synced) || positiveStamp(task.createdAt) || 1;
    let reminder = null;
    if (!task.done && isRecord(task.due) && typeof task.text === 'string' && task.text.trim()) {
      const when = localReminderTimestamp(task.due, { defaultTime });
      if (when) reminder = { text: task.text.trim().slice(0, REMINDER_TEXT_LIMIT), ...when };
    }
    entries.push({ taskId: task.id, revision, reminder });
  }

  const deleted = source.sync && source.sync.deleted && source.sync.deleted.tasks;
  if (isRecord(deleted)) {
    for (const [taskId, value] of Object.entries(deleted)) {
      if (seen.has(taskId) || typeof taskId !== 'string' || !taskId || taskId.length > MAX_TASK_ID) continue;
      const revision = positiveStamp(value);
      if (!revision) continue;
      seen.add(taskId);
      entries.push({ taskId, revision, deleted: true });
    }
  }

  entries.sort(compareIds);
  if (entries.length > REMINDER_MAX_ENTRIES) throw new RangeError('Слишком много дел для снимка напоминаний');
  return { v: REMINDER_PAYLOAD_VERSION, generatedAt, entries };
}

function normalizeEntry(raw) {
  if (!isRecord(raw)) return null;
  if (typeof raw.taskId !== 'string' || !raw.taskId || raw.taskId.length > MAX_TASK_ID || raw.taskId !== raw.taskId.trim()) return null;
  if (!isStamp(raw.revision)) return null;
  if (raw.deleted === true) return { taskId: raw.taskId, revision: raw.revision, deleted: true };
  if (raw.reminder === null) return { taskId: raw.taskId, revision: raw.revision, reminder: null };
  const reminder = raw.reminder;
  if (!isRecord(reminder) || typeof reminder.text !== 'string') return null;
  const text = reminder.text.trim();
  if (!text || text.length > REMINDER_TEXT_LIMIT) return null;
  if (!isStamp(reminder.dueAt)) return null;
  if (!dateParts(reminder.date)) return null;
  if (typeof reminder.time !== 'string' || !TIME_RE.test(reminder.time)) return null;
  if (typeof reminder.allDay !== 'boolean') return null;
  return {
    taskId: raw.taskId,
    revision: raw.revision,
    reminder: {
      text,
      dueAt: reminder.dueAt,
      date: reminder.date,
      time: reminder.time,
      allDay: reminder.allDay
    }
  };
}

/** Проверка и очистка снимка, пришедшего по сети. null означает «данные негодные». */
export function normalizeReminderSnapshot(raw) {
  if (!isRecord(raw) || raw.v !== REMINDER_PAYLOAD_VERSION) return null;
  if (typeof raw.generatedAt !== 'number' || !Number.isFinite(raw.generatedAt) || raw.generatedAt <= 0) return null;
  if (!Array.isArray(raw.entries) || raw.entries.length > REMINDER_MAX_ENTRIES) return null;
  const entries = [];
  const seen = new Set();
  for (const item of raw.entries) {
    const entry = normalizeEntry(item);
    if (!entry || seen.has(entry.taskId)) return null;
    seen.add(entry.taskId);
    entries.push(entry);
  }
  return { v: REMINDER_PAYLOAD_VERSION, generatedAt: Math.floor(raw.generatedAt), entries };
}

/**
 * Серверная часть «без площадки»: применяет снимок к строкам пользователя.
 *
 * Строка: { taskId, revision, status, sentAt } и, если напоминание уже известно,
 * ещё { text, dueAt, date, time, allDay }. Для задачи без напоминания тоже хранится
 * служебная строка cancelled с её revision — иначе запоздавший старый снимок мог бы
 * создать напоминание, которого в новом состоянии уже нет.
 * Статусы: pending — ждёт срока; sent — уже отправлено; skipped — срок уже прошёл
 * в момент появления/переноса; cancelled — напоминание отменено (строка сохраняется,
 * чтобы старый снимок с другого устройства не мог вернуть отменённое).
 *
 * Часы берутся серверные (now). generatedAt клиента для решения не используется.
 */
export function reconcileReminderRows(rows, snapshot, { now = Date.now() } = {}) {
  const incomingSnapshot = normalizeReminderSnapshot(snapshot);
  if (!incomingSnapshot) throw new TypeError('Некорректный снимок напоминаний');
  const clock = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const incoming = new Map(incomingSnapshot.entries.map((entry) => [entry.taskId, entry]));
  const previous = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!isRecord(row) || typeof row.taskId !== 'string' || !row.taskId || !isStamp(row.revision)
      || !ROW_STATUSES.includes(row.status)) continue;
    previous.set(row.taskId, { ...row });
  }

  const result = new Map();
  for (const [taskId, current] of previous) {
    const entry = incoming.get(taskId);
    if (!entry || entry.revision < current.revision) {
      result.set(taskId, current);
      continue;
    }
    if (entry.deleted || entry.reminder === null) {
      result.set(taskId, { ...current, revision: entry.revision, status: 'cancelled', sentAt: null });
      continue;
    }
    const reminder = entry.reminder;
    const base = { taskId, revision: entry.revision, ...reminder };
    if (current.dueAt !== reminder.dueAt || current.status === 'cancelled') {
      result.set(taskId, {
        ...base,
        status: reminder.dueAt > clock ? 'pending' : 'skipped',
        sentAt: null
      });
    } else {
      result.set(taskId, {
        ...base,
        status: current.status,
        sentAt: current.status === 'sent' ? (current.sentAt ?? null) : null
      });
    }
  }

  for (const entry of incomingSnapshot.entries) {
    if (previous.has(entry.taskId)) continue;
    if (entry.deleted || entry.reminder === null) {
      result.set(entry.taskId, { taskId: entry.taskId, revision: entry.revision, status: 'cancelled', sentAt: null });
      continue;
    }
    const reminder = entry.reminder;
    result.set(entry.taskId, {
      taskId: entry.taskId,
      revision: entry.revision,
      ...reminder,
      status: reminder.dueAt > clock ? 'pending' : 'skipped',
      sentAt: null
    });
  }

  return [...result.values()].sort(compareIds);
}

/** Кого пора будить сейчас. Статус sent и skipped сюда не попадают. */
export function selectDueReminders(rows, now = Date.now()) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => row && row.status === 'pending' && Number.isFinite(row.dueAt) && row.dueAt <= now)
    .map((row) => ({ ...row }))
    .sort((a, b) => a.dueAt - b.dueAt || compareIds(a, b));
}

/** После успешного ответа Telegram пометить отправленные строки; повторный вызов безвреден. */
export function markRemindersSent(rows, taskIds, sentAt = Date.now()) {
  const ids = new Set((Array.isArray(taskIds) ? taskIds : [taskIds]).filter((id) => typeof id === 'string'));
  const stamp = positiveStamp(sentAt) || positiveStamp(Date.now()) || 1;
  return (Array.isArray(rows) ? rows : []).map((row) => {
    if (!isRecord(row)) return row;
    if (row.status === 'pending' && ids.has(row.taskId)) {
      return { ...row, status: 'sent', sentAt: stamp };
    }
    return { ...row };
  });
}

/** Текст сообщения бота. Без Markdown/HTML — чтобы символы в тексте дела не ломали разметку. */
export function reminderMessageText(row) {
  const text = String(row && row.text ? row.text : '').trim();
  if (!text) return '';
  const header = '⏰ Напоминание\n\n';
  const room = TELEGRAM_MESSAGE_LIMIT - header.length;
  const letters = Array.from(text);
  if (letters.length <= room) return `${header}${text}`;
  return `${header}${letters.slice(0, room - 1).join('').trimEnd()}…`;
}
