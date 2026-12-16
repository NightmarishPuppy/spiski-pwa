import { parseShopping, parseTasks, parseNote, startOfDay } from './parse.js';
import { detectCalendarProvider, providerLabel, calendarUrlFor } from './calendar.js';
import {
  serializeBackup, backupFileName, summarizeBackup, readBackup,
  mergeBackup, replaceWithBackup, MAX_BACKUP_CHARS
} from './backup.js';

// ───────────────────────────── Константы и состояние ─────────────────────────────

const STORAGE_KEY = 'spiski-pwa.state.v1';
const MODES = ['shopping', 'tasks', 'notes'];
const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

const CONFIG = {
  shopping: {
    title: 'Покупки',
    emptyTitle: 'Здесь появятся покупки',
    emptyText: 'Скажите или напишите: «купить масло, хлеб и свёклу». Паузы, запятые и союз «и» разделят продукты на отдельные пункты.',
    placeholder: 'Например: купить масло, хлеб и свёклу',
    shortPlaceholder: 'Например: масло, хлеб',
    entryLabel: 'Добавить в покупки',
    hint: 'Текст или голос. Пауза, запятая и союз «и» разделяют покупки на отдельные пункты.',
    listeningHint: 'Говорите список. Пауза разделит продукты. Нажмите квадрат, когда закончите.',
    clearLabel: 'Убрать купленное',
    icon: 'basket'
  },
  tasks: {
    title: 'Дела',
    emptyTitle: 'Дел пока нет',
    emptyText: 'Скажите: «позвонить маме завтра в 10 утра». Время выделится само, а рядом появится ссылка для добавления в календарь.',
    placeholder: 'Например: позвонить маме завтра в 10 утра',
    shortPlaceholder: 'Например: позвонить маме',
    entryLabel: 'Добавить дело',
    hint: 'Назовите дело и время — появится ссылка в Google или Apple Календарь. Для Apple на iPad, для Windows и Android — Google.',
    listeningHint: 'Говорите дело. Можно сделать паузу перед временем. Нажмите квадрат, когда закончите.',
    clearLabel: 'Убрать выполненные',
    icon: 'task'
  },
  notes: {
    title: 'Заметки',
    emptyTitle: 'Здесь появятся идеи',
    emptyText: 'Запишите ценную мысль голосом или текстом. Она сохранится целиком — без разбиения на пункты, только на этом устройстве.',
    placeholder: 'Запишите мысль или идею…',
    shortPlaceholder: 'Запишите мысль…',
    entryLabel: 'Добавить заметку',
    hint: 'Мысль сохраняется целиком. Shift+Enter — новая строка. Данные остаются только на этом устройстве.',
    listeningHint: 'Говорите мысль. Она запишется одним текстом. Нажмите квадрат, чтобы сохранить.',
    icon: 'note'
  }
};

const MODE_FORMS = {
  shopping: { noun: ['пункт', 'пункта', 'пунктов'], done: 'куплено' },
  tasks: { noun: ['дело', 'дела', 'дел'], done: 'выполнено' },
  notes: { noun: ['заметка', 'заметки', 'заметок'], done: '' }
};

const $ = (id) => document.getElementById(id);
const els = {
  body: document.body,
  tabs: [...document.querySelectorAll('.tab')],
  listPanel: $('listPanel'),
  modeTitle: $('modeTitle'),
  modeSubtitle: $('modeSubtitle'),
  calendarControl: $('calendarControl'),
  calendarPref: $('calendarPref'),
  clearDone: $('clearDone'),
  empty: $('empty'),
  emptyIcon: $('emptyIcon'),
  emptyTitle: $('emptyTitle'),
  emptyText: $('emptyText'),
  items: $('items'),
  preview: $('preview'),
  status: $('status'),
  composer: $('composer'),
  micBtn: $('micBtn'),
  entry: $('entry'),
  entryLabel: $('entryLabel'),
  sendBtn: $('sendBtn'),
  voiceHint: $('voiceHint'),
  cancelVoice: $('cancelVoice'),
  installBtn: $('installBtn'),
  toast: $('toast'),
  settingsBtn: $('settingsBtn'),
  settingsDialog: $('settingsDialog'),
  settingsClose: $('settingsClose'),
  settingsBack: $('settingsBack'),
  settingsHomeView: $('settingsHomeView'),
  settingsTitle: $('settingsTitle'),
  settingsEyebrow: $('settingsEyebrow'),
  openBackup: $('openBackup'),
  backupMenuView: $('backupMenuView'),
  backupStats: $('backupStats'),
  backupSave: $('backupSave'),
  backupPick: $('backupPick'),
  backupFile: $('backupFile'),
  backupImportView: $('backupImportView'),
  backupImportStats: $('backupImportStats'),
  backupImportMeta: $('backupImportMeta'),
  backupChoiceView: $('backupChoiceView'),
  backupMerge: $('backupMerge'),
  backupReplace: $('backupReplace'),
  importCancel: $('importCancel'),
  backupReplaceView: $('backupReplaceView'),
  backupReplaceWarning: $('backupReplaceWarning'),
  backupReplaceYes: $('backupReplaceYes'),
  backupReplaceBack: $('backupReplaceBack'),
  backupError: $('backupError')
};

const ICONS = {
  check: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m5.4 12.5 4.1 4.1L18.9 7" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  remove: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
  calendar: '<svg class="cal-cal-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3.5" y="5.2" width="17" height="15" rx="3.2" stroke="currentColor" stroke-width="1.8"/><path d="M8 3.2v3.6M16 3.2v3.6M3.8 10h16.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  external: '<svg class="cal-go" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M7 17 17 7M9.5 7H17v7.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  sparkle: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3.2c.55 4.6 2.8 6.85 7.4 7.4-4.6.55-6.85 2.8-7.4 7.4-.55-4.6-2.8-6.85-7.4-7.4 4.6-.55 6.85-2.8 7.4-7.4Z" fill="currentColor"/><path d="M18.5 16.2c.2 1.35.85 2 2.2 2.2-1.35.2-2 .85-2.2 2.2-.2-1.35-.85-2-2.2-2.2 1.35-.2 2-.85 2.2-2.2Z" fill="currentColor" opacity=".6"/></svg>',
  basket: '<svg viewBox="0 0 48 48" fill="none"><path d="M8.5 18.5h31l-3 16.2a4.4 4.4 0 0 1-4.3 3.6H15.8a4.4 4.4 0 0 1-4.3-3.6l-3-16.2Z" stroke="currentColor" stroke-width="2.8" stroke-linejoin="round"/><path d="m16.2 18.2 7.8-11 7.8 11" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M18 26.5h12M18 31.5h7.5" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" opacity=".7"/></svg>',
  task: '<svg viewBox="0 0 48 48" fill="none"><circle cx="24" cy="24" r="17" stroke="currentColor" stroke-width="2.8"/><path d="m16 24.5 5.6 5.6L32.5 19" stroke="currentColor" stroke-width="3.1" stroke-linecap="round" stroke-linejoin="round"/><path d="M38 9v7M34.5 12.5h7" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" opacity=".65"/></svg>',
  note: '<svg viewBox="0 0 48 48" fill="none"><path d="M24 7.5c-7.7 0-13 5-13 11.8 0 4.2 1.8 7 4.9 10.3 1.4 1.5 2.3 3.3 2.5 6.2h11.2c.2-2.9 1.1-4.7 2.5-6.2 3.1-3.3 4.9-6.1 4.9-10.3 0-6.8-5.3-11.8-13-11.8Z" stroke="currentColor" stroke-width="2.8" stroke-linejoin="round"/><path d="M19 41h10M19.8 31.5h8.4" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/><path d="M39 8v6.5M35.8 11.2h6.5" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" opacity=".65"/></svg>'
};

function newId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function defaultState() {
  return { version: 1, activeTab: 'shopping', shopping: [], tasks: [], notes: [], calendarPref: 'auto' };
}

function loadState() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return defaultState();
    const state = defaultState();
    state.activeTab = MODES.includes(raw.activeTab) ? raw.activeTab : 'shopping';
    state.calendarPref = ['auto', 'google', 'apple'].includes(raw.calendarPref) ? raw.calendarPref : 'auto';
    const now = Date.now();
    const dateOk = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
    const timeOk = (v) => typeof v === 'string' && /^\d{2}:\d{2}$/.test(v);
    if (Array.isArray(raw.shopping)) {
      state.shopping = raw.shopping
        .filter((x) => x && typeof x.text === 'string' && x.text.trim())
        .map((x) => ({ id: String(x.id || newId()), text: x.text, done: Boolean(x.done), createdAt: Number(x.createdAt) || now }));
    }
    if (Array.isArray(raw.tasks)) {
      state.tasks = raw.tasks
        .filter((x) => x && typeof x.text === 'string' && x.text.trim())
        .map((x) => ({
          id: String(x.id || newId()), text: x.text, done: Boolean(x.done), createdAt: Number(x.createdAt) || now,
          due: x.due && dateOk(x.due.date) ? { date: x.due.date, time: timeOk(x.due.time) ? x.due.time : null } : null
        }));
    }
    if (Array.isArray(raw.notes)) {
      state.notes = raw.notes
        .filter((x) => x && typeof x.text === 'string' && x.text.trim())
        .map((x) => ({ id: String(x.id || newId()), text: x.text, createdAt: Number(x.createdAt) || now }));
    }
    return state;
  } catch {
    return defaultState();
  }
}

let storageAvailable = true;
const state = loadState();
const drafts = { shopping: '', tasks: '', notes: '' };
const freshIds = new Set(); // какие строки только что добавлены — для анимации появления

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    if (storageAvailable) {
      storageAvailable = false;
      showToast('Хранилище недоступно: изменения не сохранятся после перезагрузки');
    }
  }
}

try {
  const probe = '__spiski_probe__';
  localStorage.setItem(probe, '1');
  localStorage.removeItem(probe);
  localStorage.removeItem(STORAGE_KEY + '.probe');
} catch {
  storageAvailable = false;
}

// ───────────────────────────── Вспомогательные функции ─────────────────────────────

function pluralRu(n, forms) {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return forms[2];
  if (last === 1) return forms[0];
  if (last >= 2 && last <= 4) return forms[1];
  return forms[2];
}

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function formatDue(due, now = new Date()) {
  if (!due) return '';
  const [y, m, d] = due.date.split('-').map(Number);
  const target = new Date(y, m - 1, d);
  const diff = Math.round((startOfDay(target).getTime() - startOfDay(now).getTime()) / 86400000);
  let label;
  if (diff === 0) label = 'Сегодня';
  else if (diff === 1) label = 'Завтра';
  else if (diff === 2) label = 'Послезавтра';
  else if (diff === -1) label = 'Вчера';
  else label = `${d} ${MONTHS_GEN[m - 1]}${y !== now.getFullYear() ? ` ${y}` : ''}`;
  return due.time ? `${label}, ${due.time}` : label;
}

function formatNoteTime(timestamp, now = new Date()) {
  const d = new Date(timestamp);
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const diff = Math.round((startOfDay(now).getTime() - startOfDay(d).getTime()) / 86400000);
  if (diff === 0) return `Сегодня, ${hhmm}`;
  if (diff === 1) return `Вчера, ${hhmm}`;
  return `${d.getDate()} ${MONTHS_GEN[d.getMonth()]}${d.getFullYear() !== now.getFullYear() ? ` ${d.getFullYear()}` : ''}, ${hhmm}`;
}

function effectiveProvider() {
  return state.calendarPref === 'auto' ? detectCalendarProvider(navigator) : state.calendarPref;
}

let statusTimer = null;
function setStatus(message, kind = '') {
  clearTimeout(statusTimer);
  if (!message) {
    els.status.hidden = true;
    els.status.textContent = '';
    els.status.className = 'status';
    return;
  }
  els.status.hidden = false;
  els.status.textContent = message;
  els.status.className = 'status' + (kind ? ` is-${kind}` : '');
  if (kind !== 'error') statusTimer = setTimeout(() => setStatus(''), 6500);
}

let toastTimer = null;
function showToast(message) {
  clearTimeout(toastTimer);
  els.toast.textContent = message;
  els.toast.classList.add('is-visible');
  toastTimer = setTimeout(() => els.toast.classList.remove('is-visible'), 3200);
}

function lower(s) {
  return s.toLocaleLowerCase('ru-RU');
}

// ───────────────────────────── Отрисовка ─────────────────────────────

function setMode(mode, { save = true } = {}) {
  if (!MODES.includes(mode)) return;
  if (mode !== state.activeTab) {
    if (listening || recognizer) cancelDictation({ silent: true });
    state.activeTab = mode;
    els.entry.value = drafts[mode] || '';
    setStatus('');
    autoGrow();
    updateComposerPreview();
    if (save) saveState();
  }
  renderAll();
}

function renderTabs() {
  const mode = state.activeTab;
  for (const tab of els.tabs) {
    const active = tab.dataset.mode === mode;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  els.listPanel.setAttribute('aria-labelledby', `tab-${mode}`);
  const counts = {
    shopping: state.shopping.filter((x) => !x.done).length,
    tasks: state.tasks.filter((x) => !x.done).length,
    notes: state.notes.length
  };
  for (const m of MODES) {
    const badge = $(`count-${m}`);
    badge.hidden = counts[m] === 0;
    badge.textContent = counts[m] > 99 ? '99+' : String(counts[m]);
  }
}

function renderHeader() {
  const mode = state.activeTab;
  const cfg = CONFIG[mode];
  const forms = MODE_FORMS[mode];
  const arr = state[mode];
  const done = arr.filter((x) => x.done).length;
  els.body.dataset.mode = mode;
  els.modeTitle.textContent = cfg.title;
  updateEntryPlaceholder();
  els.entryLabel.textContent = cfg.entryLabel;
  els.entry.setAttribute('aria-label', cfg.entryLabel);
  if (!listening) els.voiceHint.textContent = cfg.hint;
  if (arr.length === 0) {
    els.modeSubtitle.textContent = 'Пока пусто';
  } else {
    let text = `${arr.length} ${pluralRu(arr.length, forms.noun)}`;
    if (done > 0) text += ` · ${done} ${forms.done}`;
    els.modeSubtitle.textContent = text;
  }
  els.calendarControl.hidden = mode !== 'tasks';
  if (mode === 'tasks') {
    const auto = detectCalendarProvider(navigator);
    els.calendarPref.options[0].textContent = `Авто · ${auto === 'apple' ? 'Apple' : 'Google'}`;
    els.calendarPref.value = state.calendarPref;
  }
  const canClear = mode !== 'notes' && done > 0;
  els.clearDone.hidden = !canClear;
  if (canClear) els.clearDone.textContent = `${cfg.clearLabel} (${done})`;
}

function updateEntryPlaceholder() {
  const cfg = CONFIG[state.activeTab];
  const compact = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width: 440px)').matches;
  els.entry.setAttribute('placeholder', compact ? cfg.shortPlaceholder : cfg.placeholder);
}

function renderEmpty(mode) {
  const cfg = CONFIG[mode];
  els.emptyIcon.innerHTML = ICONS[cfg.icon];
  els.emptyTitle.textContent = cfg.emptyTitle;
  els.emptyText.textContent = cfg.emptyText;
}

function makeCheckButton(item, mode) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'check';
  btn.setAttribute('aria-pressed', String(item.done));
  btn.setAttribute('aria-label', item.done
    ? `${mode === 'tasks' ? 'Вернуть дело' : 'Вернуть покупку'} «${item.text}» в активные`
    : `${mode === 'tasks' ? 'Отметить дело выполненным' : 'Отметить купленным'}: «${item.text}»`);
  btn.innerHTML = ICONS.check;
  btn.addEventListener('click', () => toggleItem(mode, item.id));
  return btn;
}

function makeDeleteButton(item, mode, label) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'icon-btn';
  btn.setAttribute('aria-label', label);
  btn.title = label;
  btn.innerHTML = ICONS.remove;
  btn.addEventListener('click', () => deleteItem(mode, item.id));
  return btn;
}

function makeCalendarLink(task) {
  const provider = effectiveProvider();
  const url = calendarUrlFor(task, provider, new Date());
  if (!url) return null;
  const a = document.createElement('a');
  a.className = 'cal-link';
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.setAttribute('aria-label', `Добавить «${task.text}» в ${providerLabel(provider)}`);
  a.innerHTML = `${ICONS.calendar}<span class="cal-when"></span><span class="cal-dot">·</span><span class="cal-dest"></span>${ICONS.external}`;
  a.querySelector('.cal-when').textContent = formatDue(task.due);
  a.querySelector('.cal-dest').textContent = providerLabel(provider);
  return a;
}

function renderItems() {
  const mode = state.activeTab;
  const arr = state[mode];
  els.empty.hidden = arr.length > 0;
  if (arr.length === 0) renderEmpty(mode);
  const fragment = document.createDocumentFragment();

  if (mode === 'shopping' || mode === 'tasks') {
    const sorted = [...arr].sort((a, b) => Number(a.done) - Number(b.done) || a.createdAt - b.createdAt);
    for (const item of sorted) {
      const li = document.createElement('li');
      li.className = `item${item.done ? ' is-done' : ''}${freshIds.has(item.id) ? ' is-new' : ''}`;
      li.append(makeCheckButton(item, mode));
      const body = document.createElement('div');
      body.className = 'item-body';
      const text = document.createElement('p');
      text.className = 'item-text';
      text.textContent = item.text;
      body.append(text);
      if (mode === 'tasks' && item.due) {
        const link = makeCalendarLink(item);
        if (link) body.append(link);
      }
      li.append(body);
      li.append(makeDeleteButton(item, mode, `${mode === 'tasks' ? 'Удалить дело' : 'Удалить покупку'}: «${item.text}»`));
      fragment.append(li);
    }
  } else {
    const sorted = [...arr].sort((a, b) => b.createdAt - a.createdAt);
    for (const note of sorted) {
      const li = document.createElement('li');
      li.className = `note-card${freshIds.has(note.id) ? ' is-new' : ''}`;
      const text = document.createElement('p');
      text.className = 'note-text';
      text.textContent = note.text;
      const meta = document.createElement('div');
      meta.className = 'note-meta';
      const time = document.createElement('time');
      time.className = 'note-date';
      time.dateTime = new Date(note.createdAt).toISOString();
      time.textContent = formatNoteTime(note.createdAt);
      meta.append(time, makeDeleteButton(note, 'notes', 'Удалить заметку'));
      li.append(text, meta);
      fragment.append(li);
    }
  }
  els.items.replaceChildren(fragment);
  freshIds.clear();
}

function renderAll() {
  renderTabs();
  renderHeader();
  renderItems();
}

// ───────────────────────────── Действия со списками ─────────────────────────────

function commit() {
  saveState();
  renderAll();
}

function toggleItem(mode, id) {
  const item = state[mode].find((x) => x.id === id);
  if (!item) return;
  item.done = !item.done;
  if (item.done) item.completedAt = Date.now();
  else delete item.completedAt;
  commit();
}

function deleteItem(mode, id) {
  state[mode] = state[mode].filter((x) => x.id !== id);
  drafts[mode] = drafts[mode] || '';
  commit();
}

function clearDone() {
  const mode = state.activeTab;
  if (mode === 'notes') return;
  const before = state[mode].length;
  state[mode] = state[mode].filter((x) => !x.done);
  const removed = before - state[mode].length;
  if (removed > 0) {
    commit();
    setStatus(`Убрано ${removed} ${pluralRu(removed, ['выполненный пункт', 'выполненных пункта', 'выполненных пунктов'])}.`, 'good');
  }
}

function addShoppingItems(items) {
  let added = 0;
  let duplicates = 0;
  for (const name of items) {
    const existing = state.shopping.find((x) => lower(x.text) === lower(name));
    if (existing) {
      if (existing.done) {
        existing.done = false;
        delete existing.completedAt;
        added += 1;
      } else {
        duplicates += 1;
      }
      continue;
    }
    const item = { id: newId(), text: name, done: false, createdAt: Date.now() };
    state.shopping.push(item);
    freshIds.add(item.id);
    added += 1;
  }
  return { added, duplicates };
}

function addTaskItems(parsed) {
  let added = 0;
  let duplicates = 0;
  for (const parsedTask of parsed) {
    const same = state.tasks.find((x) => lower(x.text) === lower(parsedTask.title)
      && JSON.stringify(x.due || null) === JSON.stringify(parsedTask.due || null));
    if (same) {
      if (same.done) {
        same.done = false;
        delete same.completedAt;
        added += 1;
      } else {
        duplicates += 1;
      }
      continue;
    }
    const item = { id: newId(), text: parsedTask.title, done: false, createdAt: Date.now(), due: parsedTask.due || null };
    state.tasks.push(item);
    freshIds.add(item.id);
    added += 1;
  }
  return { added, duplicates };
}

function clearComposerDraft() {
  drafts[state.activeTab] = '';
  els.entry.value = '';
  autoGrow();
  updateComposerPreview();
}

/** Возвращает true, если ввод распознан и его можно очищать. */
function submitRaw(raw) {
  const mode = state.activeTab;
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return false;

  if (mode === 'shopping') {
    const items = parseShopping(text);
    if (items.length === 0) {
      setStatus('Не нашёл, что добавить. Попробуйте: «купить масло, хлеб и свёклу».', 'error');
      return false;
    }
    const { added, duplicates } = addShoppingItems(items);
    saveState();
    renderAll();
    clearComposerDraft();
    if (added > 0) {
      const parts = [`Добавлено ${added} ${pluralRu(added, ['пункт', 'пункта', 'пунктов'])}.`];
      if (duplicates > 0) parts.push(`Уже было в списке: ${duplicates}.`);
      setStatus(parts.join(' '), 'good');
    } else {
      setStatus('Это уже есть в списке покупок.', '');
    }
    return true;
  }

  if (mode === 'tasks') {
    const parsed = parseTasks(text, new Date());
    if (parsed.length === 0) {
      setStatus('Не нашёл дела. Попробуйте: «позвонить маме завтра в 10 утра».', 'error');
      return false;
    }
    const { added, duplicates } = addTaskItems(parsed);
    saveState();
    renderAll();
    clearComposerDraft();
    if (added > 0) {
      const parts = [`Добавлено ${added} ${pluralRu(added, ['дело', 'дела', 'дел'])}.`];
      if (duplicates > 0) parts.push(`Уже было: ${duplicates}.`);
      if (state.tasks.some((x) => x.due && parsed.some((p) => lower(p.title) === lower(x.text)))) {
        parts.push(`Ссылка на ${providerLabel(effectiveProvider())} уже рядом с делом.`);
      }
      setStatus(parts.join(' '), 'good');
    } else {
      setStatus('Это дело уже есть в списке.', '');
    }
    return true;
  }

  const noteText = parseNote(text);
  if (!noteText) {
    setStatus('Пустая заметка. Напишите или продиктуйте мысль.', 'error');
    return false;
  }
  const note = { id: newId(), text: noteText, createdAt: Date.now() };
  state.notes.push(note);
  freshIds.add(note.id);
  saveState();
  renderAll();
  clearComposerDraft();
  setStatus('Заметка сохранена — только на этом устройстве.', 'good');
  return true;
}

// ───────────────────────────── Резервная копия ─────────────────────────────
// Файл собирается и читается только здесь, на устройстве: сеть не используется.

let pendingBackup = null;
let settingsView = 'home';

function backupCountsText(counts) {
  return [
    `${counts.shopping} ${pluralRu(counts.shopping, ['покупка', 'покупки', 'покупок'])}`,
    `${counts.tasks} ${pluralRu(counts.tasks, ['дело', 'дела', 'дел'])}`,
    `${counts.notes} ${pluralRu(counts.notes, ['заметка', 'заметки', 'заметок'])}`
  ].join(' · ');
}

function backupPartText(n, kind) {
  if (kind === 'shopping') return `${n} ${pluralRu(n, ['покупка', 'покупки', 'покупок'])}`;
  if (kind === 'tasks') return `${n} ${pluralRu(n, ['дело', 'дела', 'дел'])}`;
  return `${n} ${pluralRu(n, ['заметка', 'заметки', 'заметок'])}`;
}

function fillBackupStats(container, data, emptyText) {
  const counts = summarizeBackup(data);
  container.replaceChildren();
  container.classList.toggle('is-empty', counts.total === 0);
  const main = document.createElement('span');
  main.textContent = counts.total === 0 ? emptyText : backupCountsText(counts);
  container.append(main);
  const details = [];
  if (counts.shoppingDone > 0) details.push(`куплено ${counts.shoppingDone} из ${counts.shopping}`);
  if (counts.tasksDone > 0) details.push(`выполнено ${counts.tasksDone} из ${counts.tasks}`);
  if (counts.total > 0 && details.length > 0) {
    const small = document.createElement('small');
    small.textContent = details.join(' · ');
    container.append(small);
  }
}

function formatBackupExportedAt(value) {
  if (typeof value !== 'string') return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${date.getDate()} ${MONTHS_GEN[date.getMonth()]} ${date.getFullYear()}, ${hh}:${mm}`;
}

function showBackupError(message) {
  els.backupError.textContent = message;
  els.backupError.hidden = !message;
}

function setSettingsView(view) {
  settingsView = view;
  const home = view === 'home';
  const importScreen = view === 'confirm' || view === 'replace';
  els.settingsHomeView.hidden = !home;
  els.backupMenuView.hidden = view !== 'menu';
  els.backupImportView.hidden = !importScreen;
  els.backupChoiceView.hidden = view !== 'confirm';
  els.backupReplaceView.hidden = view !== 'replace';
  els.settingsBack.hidden = home;
  els.settingsTitle.textContent = home ? 'Настройки' : 'Резервная копия';
  els.settingsEyebrow.textContent = home ? 'Приложение «Списки»' : 'Настройки · данные';
  showBackupError('');
}

function openSettingsDialog() {
  // Открытое окно поверх диктовки не должно приводить к неожиданному добавлению.
  if (listening || recognizer) cancelDictation({ silent: true });
  pendingBackup = null;
  els.backupFile.value = '';
  setSettingsView('home');
  if (!els.settingsDialog.open) els.settingsDialog.showModal();
}

function openBackupFromSettings() {
  pendingBackup = null;
  els.backupFile.value = '';
  fillBackupStats(els.backupStats, state, 'Пока пусто — в файле будут пустые списки.');
  setSettingsView('menu');
}

function closeSettingsDialog() {
  if (els.settingsDialog.open) els.settingsDialog.close();
}

function settingsGoBack() {
  if (settingsView === 'menu') {
    setSettingsView('home');
    return;
  }
  // Из подтверждения импорта возвращаемся в меню резервной копии.
  pendingBackup = null;
  els.backupFile.value = '';
  setSettingsView('menu');
}

function saveBackupFile() {
  try {
    const now = new Date();
    const filename = backupFileName(now);
    const text = serializeBackup(state, now);
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    closeSettingsDialog();
    setStatus(`Файл резервной копии сохранён: ${filename}`, 'good');
  } catch (error) {
    console.warn('Не удалось сохранить резервную копию:', error);
    setSettingsView('menu');
    showBackupError('Не удалось сохранить файл. Попробуйте ещё раз или откройте приложение в Chrome, Edge или Safari.');
  }
}

async function handleBackupFile(file) {
  if (!file) return;
  showBackupError('');
  if (file.size > MAX_BACKUP_CHARS) {
    pendingBackup = null;
    setSettingsView('menu');
    showBackupError('Файл слишком большой для резервной копии «Списки» — больше 5 МБ. Проверьте, тот ли это файл.');
    return;
  }
  let text;
  try {
    text = await file.text();
  } catch {
    if (!els.settingsDialog.open) return;
    pendingBackup = null;
    setSettingsView('menu');
    showBackupError('Не удалось прочитать файл. Попробуйте ещё раз или выберите другой файл.');
    return;
  }
  // Пока файл читался, окно могли закрыть — тогда ничего не показываем.
  if (!els.settingsDialog.open) return;
  const result = readBackup(text);
  if (!result.ok) {
    pendingBackup = null;
    setSettingsView('menu');
    showBackupError(result.error);
    return;
  }
  pendingBackup = result;
  fillBackupStats(els.backupImportStats, result.backup.data, 'В файле нет записей.');
  const created = formatBackupExportedAt(result.backup.exportedAt);
  els.backupImportMeta.textContent = created ? `Файл создан: ${created}.` : 'Дата создания файла не указана.';
  setSettingsView('confirm');
}

function cancelBackupImport() {
  pendingBackup = null;
  setSettingsView('menu');
}

function applyBackupMerge() {
  if (!pendingBackup) return;
  const result = mergeBackup(state, pendingBackup.backup.data);
  const { stats } = result;
  const added = stats.shopping.added + stats.tasks.added + stats.notes.added;
  const changed = stats.shopping.changed + stats.tasks.changed;
  closeSettingsDialog();
  if (added === 0 && changed === 0) {
    setStatus('В копии нет ничего нового: все её записи уже есть в списках.', '');
    return;
  }
  Object.assign(state, result.state);
  saveState();
  renderAll();
  const parts = [];
  if (added > 0) {
    const addedParts = [];
    if (stats.shopping.added > 0) addedParts.push(backupPartText(stats.shopping.added, 'shopping'));
    if (stats.tasks.added > 0) addedParts.push(backupPartText(stats.tasks.added, 'tasks'));
    if (stats.notes.added > 0) addedParts.push(backupPartText(stats.notes.added, 'notes'));
    parts.push(`Добавлено из копии: ${addedParts.join(', ')}.`);
  }
  if (changed > 0) {
    const changedParts = [];
    if (stats.shopping.changed > 0) changedParts.push(backupPartText(stats.shopping.changed, 'shopping'));
    if (stats.tasks.changed > 0) changedParts.push(backupPartText(stats.tasks.changed, 'tasks'));
    parts.push(`Возвращено в активные: ${changedParts.join(', ')}.`);
  }
  parts.push('Совпадающие записи не задвоились.');
  setStatus(parts.join(' '), 'good');
}

function showBackupReplaceConfirm() {
  if (!pendingBackup) return;
  const current = summarizeBackup(state);
  const incoming = pendingBackup.summary;
  els.backupReplaceWarning.textContent = current.total === 0
    ? `Сейчас списки пусты. В них будут данные из файла: ${backupCountsText(incoming)}.`
    : `Сейчас у вас: ${backupCountsText(current)}. Эти записи будут удалены без возможности отмены. Вместо них будут данные из файла: ${backupCountsText(incoming)}.`;
  setSettingsView('replace');
}

function applyBackupReplace() {
  if (!pendingBackup) return;
  const result = replaceWithBackup(state, pendingBackup.backup.data);
  Object.assign(state, result.state);
  freshIds.clear();
  saveState();
  renderAll();
  closeSettingsDialog();
  setStatus(`Списки восстановлены из копии: ${backupCountsText(result.stats)}.`, 'good');
}

// ───────────────────────────── Превью распознавания и поле ввода ─────────────────────────────

function autoGrow() {
  const input = els.entry;
  input.style.height = 'auto';
  input.style.height = `${Math.min(Math.max(input.scrollHeight, 44), 132)}px`;
}

function updateSendState(raw = els.entry.value) {
  els.sendBtn.disabled = listening || !raw.trim();
}

function chip(text, small) {
  const span = document.createElement('span');
  span.className = 'chip';
  span.textContent = text;
  if (small) {
    const detail = document.createElement('small');
    detail.textContent = small;
    span.append(detail);
  }
  return span;
}

function updateComposerPreview(raw = els.entry.value) {
  const mode = state.activeTab;
  const text = raw.trim();
  updateSendState(raw);
  if (!text) {
    els.preview.hidden = true;
    els.preview.replaceChildren();
    return;
  }
  let chips = [];
  let emptyText = '';
  if (mode === 'shopping') {
    const items = parseShopping(text);
    chips = items.map((name) => chip(name));
    emptyText = 'Пока не вижу покупок. Попробуйте: «масло, хлеб и свёклу».';
  } else if (mode === 'tasks') {
    const parsed = parseTasks(text, new Date());
    chips = parsed.map((task) => chip(task.title, task.due ? formatDue(task.due) : ''));
    emptyText = 'Пока не вижу названия дела. Добавьте, что нужно сделать.';
  } else {
    const noteText = parseNote(text);
    if (noteText) {
      const c = document.createElement('span');
      c.className = 'chip is-long';
      c.textContent = noteText;
      chips = [c];
    }
  }
  const fragment = document.createDocumentFragment();
  const head = document.createElement('div');
  head.className = 'preview-head';
  head.innerHTML = ICONS.sparkle;
  head.append(document.createTextNode('Распознано'));
  fragment.append(head);
  if (chips.length > 0) {
    const box = document.createElement('div');
    box.className = 'preview-chips';
    box.append(...chips);
    fragment.append(box);
  } else {
    const p = document.createElement('p');
    p.className = 'preview-empty';
    p.textContent = emptyText;
    fragment.append(p);
  }
  els.preview.replaceChildren(fragment);
  els.preview.hidden = false;
}

// ───────────────────────────── Голосовой ввод (Web Speech API) ─────────────────────────────

const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition || null;
let recognizer = null;
let listening = false;
let finalPieces = [];
let finalizedIndices = new Set();
let interimText = '';
let speechError = '';
let discarding = false;
let draftBeforeListening = '';

function currentTranscript() {
  return [...finalPieces, interimText].filter(Boolean).join('\n').trim();
}

function updateListeningUi() {
  els.micBtn.classList.toggle('is-listening', listening);
  els.composer.classList.toggle('is-listening', listening);
  els.cancelVoice.hidden = !listening;
  els.micBtn.setAttribute('aria-label', listening ? 'Завершить голосовой ввод и добавить' : 'Начать голосовой ввод');
  els.micBtn.title = listening ? 'Готово — добавить сказанное' : 'Голосовой ввод';
  els.voiceHint.textContent = listening ? CONFIG[state.activeTab].listeningHint : CONFIG[state.activeTab].hint;
  updateSendState();
}

function speechErrorMessage(code) {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Микрофон недоступен. Разрешите доступ к микрофону в браузере или откройте приложение в Chrome, Edge или Safari.';
    case 'audio-capture':
      return 'Не удалось получить звук с микрофона. Проверьте, что он подключён и не занят другим приложением.';
    case 'network':
      return 'Распознавание речи сейчас не отвечает (нужен интернет). Можно ввести текст или воспользоваться микрофоном на клавиатуре.';
    case 'language-not-supported':
      return 'Русский язык не поддерживается распознаванием на этом устройстве. Введите текст или используйте диктовку клавиатуры.';
    case 'no-speech':
      return 'Ничего не услышал. Попробуйте ещё раз или введите текст.';
    case 'aborted':
      return '';
    default:
      return 'Голосовой ввод сейчас недоступен. Можно ввести текст или использовать диктовку клавиатуры.';
  }
}

function resetDictationState({ restoreDraft = false } = {}) {
  recognizer = null;
  listening = false;
  finalPieces = [];
  finalizedIndices = new Set();
  interimText = '';
  speechError = '';
  discarding = false;
  els.entry.readOnly = false;
  updateListeningUi();
  if (restoreDraft) {
    els.entry.value = draftBeforeListening;
    drafts[state.activeTab] = draftBeforeListening;
    autoGrow();
    updateComposerPreview();
  }
}

function startListening() {
  if (listening || recognizer) return;
  if (!SpeechRecognitionCtor) {
    els.micBtn.classList.add('is-unsupported');
    setStatus('Этот браузер не поддерживает голосовой ввод. Напишите текстом или нажмите микрофон на клавиатуре устройства.', 'error');
    return;
  }
  setStatus('');
  draftBeforeListening = els.entry.value;
  finalPieces = [];
  finalizedIndices = new Set();
  interimText = '';
  speechError = '';
  discarding = false;
  let rec;
  try {
    rec = new SpeechRecognitionCtor();
  } catch {
    setStatus('Не удалось запустить распознавание речи в этом браузере. Введите текст или используйте диктовку клавиатуры.', 'error');
    return;
  }
  rec.lang = 'ru-RU';
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  recognizer = rec;
  listening = true;
  els.entry.readOnly = true;
  updateListeningUi();

  rec.onresult = (event) => {
    if (recognizer !== rec) return;
    let interim = '';
    for (let i = 0; i < event.results.length; i++) {
      const result = event.results[i];
      const piece = String(result[0]?.transcript || '').trim();
      if (result.isFinal) {
        if (!finalizedIndices.has(i)) {
          finalizedIndices.add(i);
          if (piece) finalPieces.push(piece);
        }
      } else if (piece) {
        interim += (interim ? ' ' : '') + piece;
      }
    }
    interimText = interim.trim();
    const transcript = currentTranscript();
    els.entry.value = transcript;
    autoGrow();
    updateComposerPreview(transcript);
    els.entry.scrollTop = els.entry.scrollHeight;
  };

  rec.onerror = (event) => {
    if (recognizer !== rec) return;
    if (discarding || event.error === 'aborted') return;
    const message = speechErrorMessage(event.error);
    if (message) speechError = message;
  };

  rec.onend = () => {
    if (recognizer !== rec) return;
    const transcript = currentTranscript();
    const error = speechError;
    const wasDiscarding = discarding;
    resetDictationState({ restoreDraft: wasDiscarding });
    if (wasDiscarding) return;
    if (error) {
      if (transcript) {
        els.entry.value = transcript;
        drafts[state.activeTab] = transcript;
        autoGrow();
        updateComposerPreview(transcript);
      }
      setStatus(error, 'error');
      return;
    }
    if (transcript) {
      const accepted = submitRaw(transcript);
      if (!accepted) {
        // Не удалось разобрать — оставляем текст в поле, чтобы можно было поправить вручную.
        els.entry.value = transcript;
        drafts[state.activeTab] = transcript;
        autoGrow();
        updateComposerPreview(transcript);
      }
    } else {
      setStatus('Ничего не услышал. Попробуйте ещё раз или введите текст.', '');
    }
  };

  try {
    rec.start();
  } catch {
    resetDictationState({ restoreDraft: true });
    els.micBtn.classList.add('is-unsupported');
    setStatus('Не удалось запустить микрофон. Введите текст или используйте диктовку клавиатуры.', 'error');
  }
}

function finishDictation() {
  if (!recognizer) return;
  try {
    recognizer.stop();
  } catch {
    // Если браузер уже завершил сессию, onend всё равно сработает.
  }
}

function cancelDictation({ silent = false } = {}) {
  if (!recognizer) {
    if (listening) resetDictationState({ restoreDraft: true });
    return;
  }
  discarding = true;
  const rec = recognizer;
  // Сначала снимаем ссылку, чтобы поздние события отменённой сессии ничего не меняли.
  resetDictationState({ restoreDraft: true });
  if (!silent) setStatus('');
  try {
    rec.abort();
  } catch {
    // Сессия уже завершена.
  }
}

function toggleListening() {
  if (listening || recognizer) finishDictation();
  else startListening();
}

// ───────────────────────────── События интерфейса ─────────────────────────────

for (const tab of els.tabs) {
  tab.addEventListener('click', () => setMode(tab.dataset.mode));
  tab.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = MODES.indexOf(state.activeTab);
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % MODES.length;
    if (event.key === 'ArrowLeft') next = (index - 1 + MODES.length) % MODES.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = MODES.length - 1;
    const nextMode = MODES[next];
    setMode(nextMode);
    document.getElementById(`tab-${nextMode}`)?.focus();
  });
}

els.entry.addEventListener('input', () => {
  if (listening) return;
  drafts[state.activeTab] = els.entry.value;
  autoGrow();
  if (!els.status.hidden && els.status.classList.contains('is-error')) setStatus('');
  updateComposerPreview();
});

els.entry.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  if (listening || recognizer) return;
  if (els.entry.value.trim()) submitRaw(els.entry.value);
});

els.composer.addEventListener('submit', (event) => {
  event.preventDefault();
  if (listening || recognizer) return;
  if (els.entry.value.trim()) submitRaw(els.entry.value);
});

els.micBtn.addEventListener('click', toggleListening);
els.cancelVoice.addEventListener('click', () => cancelDictation());

els.clearDone.addEventListener('click', clearDone);
els.calendarPref.addEventListener('change', () => {
  state.calendarPref = els.calendarPref.value;
  saveState();
  renderAll();
  const provider = effectiveProvider();
  setStatus(`События будут добавляться в ${providerLabel(provider)}.`, 'good');
});

els.settingsBtn.addEventListener('click', openSettingsDialog);
els.settingsClose.addEventListener('click', closeSettingsDialog);
els.settingsBack.addEventListener('click', settingsGoBack);
els.openBackup.addEventListener('click', openBackupFromSettings);
els.backupSave.addEventListener('click', saveBackupFile);
els.backupPick.addEventListener('click', () => els.backupFile.click());
els.backupFile.addEventListener('change', async () => {
  const file = els.backupFile.files && els.backupFile.files[0];
  try {
    await handleBackupFile(file);
  } finally {
    // Сбрасываем выбор, чтобы тот же файл можно было выбрать повторно.
    els.backupFile.value = '';
  }
});
els.backupMerge.addEventListener('click', applyBackupMerge);
els.backupReplace.addEventListener('click', showBackupReplaceConfirm);
els.importCancel.addEventListener('click', cancelBackupImport);
els.backupReplaceYes.addEventListener('click', applyBackupReplace);
els.backupReplaceBack.addEventListener('click', () => setSettingsView('confirm'));
els.settingsDialog.addEventListener('close', () => {
  pendingBackup = null;
  els.backupFile.value = '';
  setSettingsView('home');
});
els.settingsDialog.addEventListener('click', (event) => {
  // Клик по затемнённому фону вокруг окна закрывает его.
  if (event.target !== els.settingsDialog) return;
  const rect = els.settingsDialog.getBoundingClientRect();
  const inside = event.clientX >= rect.left && event.clientX <= rect.right
    && event.clientY >= rect.top && event.clientY <= rect.bottom;
  if (!inside) closeSettingsDialog();
});
window.addEventListener('resize', updateEntryPlaceholder);

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && (listening || recognizer)) {
    event.preventDefault();
    cancelDictation();
  }
});

// Установка PWA: на Chrome/Edge/Android появится кнопка «Установить».
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  els.installBtn.hidden = false;
});
els.installBtn.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  try { await deferredInstallPrompt.userChoice; } catch { /* пользователь мог закрыть окно */ }
  deferredInstallPrompt = null;
  els.installBtn.hidden = true;
});
window.addEventListener('appinstalled', () => {
  els.installBtn.hidden = true;
  deferredInstallPrompt = null;
  showToast('Приложение установлено — его можно открыть с домашнего экрана');
});

// ───────────────────────────── Старт и service worker ─────────────────────────────

els.entry.value = drafts[state.activeTab] || '';
els.entry.readOnly = false;
if (!SpeechRecognitionCtor) els.micBtn.classList.add('is-unsupported');
renderAll();
autoGrow();
updateComposerPreview();
updateListeningUi();
if (!storageAvailable) {
  setStatus('Локальное хранилище недоступно: списки будут работать до перезагрузки страницы.', 'error');
}

if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((error) => {
      console.warn('Service worker не зарегистрирован:', error);
    });
  });
}
