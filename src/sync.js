// Чистая логика синхронизации «Списки» ↔ Cloud Firestore.
// Не знает про Firebase/DOM: получает локальное состояние и снимок облака, возвращает
// новое состояние и список документов, которые нужно записать в облако.
//
// Локальное состояние хранит служебные метки в state.sync:
//   updated:  { shopping: {id: время}, tasks: {}, notes: {} }  — когда элемент менялся;
//   deleted:  { shopping: {id: время}, ... }                   — «надгробия» удалённых;
//   calendarPrefUpdatedAt: число.
// Сами элементы shopping/tasks/notes остаются прежнего формата (бэкап и тесты не ломаются).
//
// Правило разрешения конфликтов: у кого метка времени новее, тот и прав (last-write-wins
// по каждому элементу). При равных метках побеждает облако — так состояния сходятся.

export const SYNC_COLLECTIONS = ['shopping', 'tasks', 'notes'];
const CALENDAR_PREFS = ['auto', 'google', 'apple'];

/** Пустые метки синхронизации. */
export function createSyncMeta() {
  return {
    updated: { shopping: {}, tasks: {}, notes: {} },
    deleted: { shopping: {}, tasks: {}, notes: {} },
    calendarPrefUpdatedAt: 0
  };
}

/** Приводит метки из localStorage к правильному виду; старым записям ставит createdAt. */
export function normalizeSyncMeta(raw, state) {
  const meta = createSyncMeta();
  const source = raw && typeof raw === 'object' ? raw : {};
  for (const col of SYNC_COLLECTIONS) {
    const items = Array.isArray(state?.[col]) ? state[col] : [];
    const ids = new Set(items.map((x) => x.id));
    const updated = source.updated && typeof source.updated[col] === 'object' && source.updated[col] ? source.updated[col] : {};
    const deleted = source.deleted && typeof source.deleted[col] === 'object' && source.deleted[col] ? source.deleted[col] : {};
    for (const item of items) {
      const value = Number(updated[item.id]);
      meta.updated[col][item.id] = Number.isFinite(value) && value > 0 ? value : (Number(item.createdAt) || 0);
    }
    for (const [id, value] of Object.entries(deleted)) {
      const stamp = Number(value);
      if (Number.isFinite(stamp) && stamp > 0 && !ids.has(id)) meta.deleted[col][id] = stamp;
    }
  }
  const prefStamp = Number(source.calendarPrefUpdatedAt);
  meta.calendarPrefUpdatedAt = Number.isFinite(prefStamp) && prefStamp > 0 ? prefStamp : 0;
  return meta;
}

/** Новая метка времени, строго больше предыдущей (даже если часы отстают/совпали в миллисекунду). */
export function nextStamp(previous = 0, now = Date.now()) {
  return Math.max(Number(now) || 0, (Number(previous) || 0) + 1);
}

/** Запомнить, что локальный элемент изменён (для синхронизации). Мутирует state.sync. */
export function markItemChanged(state, collection, id, now = Date.now()) {
  if (!state.sync) state.sync = createSyncMeta();
  const item = (state[collection] || []).find((x) => x.id === id);
  const previous = Math.max(Number(state.sync.updated?.[collection]?.[id]) || 0, Number(item?.createdAt) || 0);
  state.sync.updated[collection][id] = nextStamp(previous, now);
  delete state.sync.deleted[collection][id];
}

/** Запомнить локальное удаление элемента (tombstone). Мутирует state.sync. */
export function markItemDeleted(state, collection, id, now = Date.now()) {
  if (!state.sync) state.sync = createSyncMeta();
  const item = (state[collection] || []).find((x) => x.id === id);
  const previous = Math.max(
    Number(state.sync.updated?.[collection]?.[id]) || 0,
    Number(state.sync.deleted?.[collection]?.[id]) || 0,
    Number(item?.createdAt) || 0
  );
  state.sync.deleted[collection][id] = nextStamp(previous, now);
  delete state.sync.updated[collection][id];
}

/** Запомнить изменение выбора календаря. Мутирует state.sync. */
export function markCalendarPrefChanged(state, now = Date.now()) {
  if (!state.sync) state.sync = createSyncMeta();
  state.sync.calendarPrefUpdatedAt = nextStamp(state.sync.calendarPrefUpdatedAt, now);
}

/** Элемент → документ Firestore. */
export function localToRemote(collection, item, updatedAt) {
  const doc = {
    text: item.text,
    createdAt: Number(item.createdAt) || 0,
    updatedAt
  };
  if (collection !== 'notes') {
    doc.done = Boolean(item.done);
    if (doc.done && Number.isFinite(item.completedAt)) doc.completedAt = item.completedAt;
    if (Number.isFinite(Number(item.order)) && item.order !== null && item.order !== undefined) doc.order = Number(item.order);
  }
  if (collection === 'tasks') {
    doc.due = item.due && typeof item.due.date === 'string'
      ? { date: item.due.date, time: typeof item.due.time === 'string' ? item.due.time : null }
      : null;
  }
  if (collection === 'notes') {
    if (typeof item.title === 'string' && item.title.trim()) doc.title = item.title;
    if (typeof item.folder === 'string' && item.folder.trim()) doc.folder = item.folder;
  }
  return doc;
}

/** Документ Firestore → элемент локального состояния (без служебных полей). */
export function remoteToLocal(collection, doc) {
  const base = { id: doc.id, text: String(doc.text ?? ''), createdAt: Number(doc.createdAt) || 0 };
  if (collection === 'notes') {
    const note = { ...base };
    if (typeof doc.title === 'string' && doc.title.trim()) note.title = doc.title.trim();
    if (typeof doc.folder === 'string' && doc.folder.trim()) note.folder = doc.folder.trim();
    return note;
  }
  const item = { ...base, done: Boolean(doc.done) };
  if (item.done && Number.isFinite(doc.completedAt)) item.completedAt = doc.completedAt;
  if (doc.order !== null && doc.order !== undefined && Number.isFinite(Number(doc.order))) item.order = Number(doc.order);
  if (collection === 'tasks') {
    item.due = doc.due && typeof doc.due.date === 'string'
      ? { date: doc.due.date, time: typeof doc.due.time === 'string' ? doc.due.time : null }
      : null;
  }
  return item;
}

/**
 * Сравнивает локальное состояние со снимком облака и возвращает:
 *   state  — новое локальное состояние (входные объекты не изменяются);
 *   pushes — документы, которые надо записать: {collection, id, data}.
 * collection === 'meta' и id === 'prefs' — настройки календаря.
 *
 * remote = { shopping: [{id, text, ... , updatedAt, deleted?}], tasks: [...], notes: [...],
 *            prefs: {calendarPref, updatedAt} | null }
 */
export function reconcile(state, remote, { now = Date.now() } = {}) {
  const source = state && typeof state === 'object' ? state : {};
  const sync = normalizeSyncMeta(source.sync, source);
  const remoteInput = remote && typeof remote === 'object' ? remote : {};
  const next = {
    ...source,
    sync: {
      updated: { shopping: {}, tasks: {}, notes: {} },
      deleted: { shopping: {}, tasks: {}, notes: {} },
      calendarPrefUpdatedAt: Number(sync.calendarPrefUpdatedAt) || 0
    }
  };
  const pushes = [];

  for (const col of SYNC_COLLECTIONS) {
    const localItems = new Map((Array.isArray(source[col]) ? source[col] : []).map((item) => [item.id, item]));
    const localUpdated = sync.updated[col] || {};
    const localDeleted = sync.deleted[col] || {};
    const remoteDocs = new Map();
    for (const doc of Array.isArray(remoteInput[col]) ? remoteInput[col] : []) {
      if (doc && typeof doc.id === 'string' && doc.id) remoteDocs.set(doc.id, doc);
    }
    const result = new Map(localItems);
    const nextUpdated = next.sync.updated[col];
    const nextDeleted = next.sync.deleted[col];
    const ids = new Set([...localItems.keys(), ...Object.keys(localDeleted), ...remoteDocs.keys()]);

    for (const id of ids) {
      const localItem = localItems.get(id);
      const localTomb = Number(localDeleted[id] || 0);
      const localIsDeleted = !localItem && localTomb > 0;
      const localTime = localItem
        ? Math.max(Number(localUpdated[id] || 0), Number(localItem.createdAt) || 0)
        : localTomb;
      const remoteDoc = remoteDocs.get(id);
      const remoteDeleted = Boolean(remoteDoc && remoteDoc.deleted);
      const remoteTextOk = Boolean(remoteDoc && typeof remoteDoc.text === 'string' && remoteDoc.text.trim());
      const remoteTime = remoteDoc ? Number(remoteDoc.updatedAt) || 0 : 0;
      const hasRemote = Boolean(remoteDoc) && remoteTime > 0 && (remoteDeleted || remoteTextOk);

      // При равных метках побеждает удаление: запись, удалённая на одном устройстве,
      // не должна воскресать из-за одновременного изменения на другом. Более позднее
      // изменение (или явное возвращение через «Вернуть») по-прежнему важнее старого удаления.
      const remoteWins = hasRemote && (remoteTime > localTime
        || (remoteTime === localTime && (remoteDeleted || !localIsDeleted)));
      if (remoteWins) {
        if (remoteDeleted) {
          result.delete(id);
          nextDeleted[id] = remoteTime;
        } else {
          result.set(id, remoteToLocal(col, remoteDoc));
          nextUpdated[id] = remoteTime;
        }
        continue;
      }

      // Локальная версия новее (или облако молчит) — отправляем её в облако.
      if (localItem) {
        const stamp = localTime > remoteTime ? localTime : nextStamp(localTime, now);
        result.set(id, localItem);
        nextUpdated[id] = stamp;
        pushes.push({ collection: col, id, data: localToRemote(col, localItem, stamp) });
      } else if (localTomb > 0) {
        nextDeleted[id] = localTomb;
        pushes.push({ collection: col, id, data: { deleted: true, updatedAt: localTomb } });
      }
    }

    // Сохраняем локальный порядок, новые облачные элементы — в конце по createdAt.
    const arr = [];
    for (const original of Array.isArray(source[col]) ? source[col] : []) {
      if (result.has(original.id)) {
        arr.push(result.get(original.id));
        result.delete(original.id);
      }
    }
    const extra = [...result.values()].sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
    next[col] = [...arr, ...extra];
  }

  // Выбор календаря.
  let pref = CALENDAR_PREFS.includes(source.calendarPref) ? source.calendarPref : 'auto';
  let prefTime = Number(sync.calendarPrefUpdatedAt) || 0;
  const remotePref = remoteInput.prefs;
  const remotePrefTime = remotePref ? Number(remotePref.updatedAt) || 0 : 0;
  if (remotePref && remotePrefTime >= prefTime && CALENDAR_PREFS.includes(remotePref.calendarPref)) {
    pref = remotePref.calendarPref;
    prefTime = remotePrefTime;
  } else if (prefTime > remotePrefTime) {
    pushes.push({ collection: 'meta', id: 'prefs', data: { calendarPref: pref, updatedAt: prefTime } });
  }
  next.calendarPref = pref;
  next.sync.calendarPrefUpdatedAt = prefTime;

  return { state: next, pushes };
}

/** Метки синхронизации по снимку облака (например, когда берём данные из облака целиком). */
export function syncMetaFromRemote(remote) {
  const meta = createSyncMeta();
  const remoteInput = remote && typeof remote === 'object' ? remote : {};
  for (const col of SYNC_COLLECTIONS) {
    for (const doc of Array.isArray(remoteInput[col]) ? remoteInput[col] : []) {
      if (!doc || typeof doc.id !== 'string' || !doc.id) continue;
      const stamp = Number(doc.updatedAt) || 0;
      if (stamp <= 0) continue;
      if (doc.deleted) meta.deleted[col][doc.id] = stamp;
      else meta.updated[col][doc.id] = stamp;
    }
  }
  const pref = remoteInput.prefs;
  if (pref && CALENDAR_PREFS.includes(pref.calendarPref)) meta.calendarPrefUpdatedAt = Number(pref.updatedAt) || 0;
  return meta;
}

/**
 * «Данные этого устройства — главные»: делает все локальные элементы свежее облака,
 * а отсутствующие локально облачные элементы — удалёнными. После этого reconcile
 * отправит в облако ровно локальную картину. Мутирует state.sync.
 */
export function makeLocalAuthoritative(state, remote, now = Date.now()) {
  if (!state.sync) state.sync = createSyncMeta();
  const remoteInput = remote && typeof remote === 'object' ? remote : {};
  for (const col of SYNC_COLLECTIONS) {
    const localIds = new Set((state[col] || []).map((x) => x.id));
    const remoteById = new Map(
      (Array.isArray(remoteInput[col]) ? remoteInput[col] : [])
        .filter((doc) => doc && doc.id)
        .map((doc) => [doc.id, doc])
    );
    for (const item of state[col] || []) {
      const previous = Math.max(
        Number(state.sync.updated[col]?.[item.id]) || 0,
        Number(item.createdAt) || 0,
        Number(remoteById.get(item.id)?.updatedAt) || 0
      );
      state.sync.updated[col][item.id] = nextStamp(previous, now);
      delete state.sync.deleted[col][item.id];
    }
    for (const doc of Array.isArray(remoteInput[col]) ? remoteInput[col] : []) {
      if (!doc || !doc.id || localIds.has(doc.id)) continue;
      const previous = Math.max(Number(state.sync.deleted[col]?.[doc.id]) || 0, Number(doc.updatedAt) || 0);
      state.sync.deleted[col][doc.id] = nextStamp(previous, now);
      delete state.sync.updated[col][doc.id];
    }
  }
  const remotePrefTime = remoteInput.prefs ? Number(remoteInput.prefs.updatedAt) || 0 : 0;
  state.sync.calendarPrefUpdatedAt = nextStamp(Math.max(state.sync.calendarPrefUpdatedAt || 0, remotePrefTime), now);
  return state;
}

/**
 * Обновляет метки после массовой операции (импорт резервной копии, полная замена):
 * новые/изменённые элементы получают новую метку, исчезнувшие — tombstone,
 * нетронутые сохраняют прежние метки. Возвращает after (мутирует after.sync).
 */
export function updateSyncMetaAfterBulkChange(before, after, now = Date.now()) {
  const beforeMeta = normalizeSyncMeta(before.sync, before);
  const afterMeta = normalizeSyncMeta(after.sync || beforeMeta, after);
  for (const col of SYNC_COLLECTIONS) {
    const beforeItems = new Map((Array.isArray(before[col]) ? before[col] : []).map((item) => [item.id, item]));
    for (const item of Array.isArray(after[col]) ? after[col] : []) {
      const previous = beforeItems.get(item.id);
      const previousStamp = Math.max(
        Number(beforeMeta.updated[col][item.id]) || 0,
        Number(beforeMeta.deleted[col][item.id]) || 0,
        Number(previous?.createdAt) || 0
      );
      if (!previous || JSON.stringify(previous) !== JSON.stringify(item)) {
        afterMeta.updated[col][item.id] = nextStamp(previousStamp, now);
        delete afterMeta.deleted[col][item.id];
      }
      beforeItems.delete(item.id);
    }
    for (const [id, previousItem] of beforeItems) {
      const previousStamp = Math.max(
        Number(beforeMeta.updated[col][id]) || 0,
        Number(beforeMeta.deleted[col][id]) || 0,
        Number(previousItem.createdAt) || 0
      );
      afterMeta.deleted[col][id] = nextStamp(previousStamp, now);
      delete afterMeta.updated[col][id];
    }
  }
  if (before.calendarPref !== after.calendarPref) {
    afterMeta.calendarPrefUpdatedAt = nextStamp(beforeMeta.calendarPrefUpdatedAt, now);
  }
  after.sync = afterMeta;
  return after;
}
