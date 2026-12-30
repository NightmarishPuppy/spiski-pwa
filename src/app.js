import { parseShopping, parseTasks, parseNote, startOfDay } from './parse.js';
import { detectCalendarProvider, providerLabel, calendarUrlFor } from './calendar.js';
import {
  serializeBackup, backupFileName, summarizeBackup, readBackup,
  mergeBackup, replaceWithBackup, MAX_BACKUP_CHARS
} from './backup.js';
import {
  SYNC_COLLECTIONS, createSyncMeta, normalizeSyncMeta, markItemChanged, markItemDeleted,
  markCalendarPrefChanged, reconcile, syncMetaFromRemote, makeLocalAuthoritative,
  updateSyncMetaAfterBulkChange, remoteToLocal
} from './sync.js';
import { FIREBASE_CONFIG } from './firebase-config.js';
import {
  TG_CHUNK_SIZE, telegramRemoteFromState, encodeTelegramPayload, decodeTelegramPayload,
  splitTelegramChunks, parseTelegramPointer, nextTelegramChunkSet, hasTelegramRemoteData
} from './telegram.js';
import { buildReminderSnapshot, localReminderTimestamp } from './reminders.js';
import {
  SHARED_NAME_MAX, SHARED_INVITE_TTL_MS,
  SHARED_LIST_ID_RE, SHARED_INVITE_TOKEN_RE,
  emptySharedStore, normalizeSharedStore, cleanSharedName, cleanSharedMemberName,
  parseSharedInviteFromLocation, buildSharedInviteUrl, sharedListMetaFromDoc,
  sharedPointerFromDoc, sharedMemberFromDoc, sharedInviteFromDoc,
  sharedListSyncState, reconcileSharedList, sharedMemberLabel, isSharedInviteActive
} from './shared.js';

// ───────────────────────────── Константы и состояние ─────────────────────────────

const STORAGE_KEY = 'spiski-pwa.state.v1';
const LAST_SYNC_KEY = 'spiski-pwa.last-sync.v1';
const SYNC_LOG_KEY = 'spiski-pwa.sync-log.v1';
const INSTALL_HINT_KEY = 'spiski-pwa.install-hint-dismissed.v1';
const SHOPPING_HISTORY_KEY = 'spiski-pwa.shopping-history.v1';
const TEXT_SIZE_KEY = 'spiski-pwa.text-size.v1';
const SHARED_STORAGE_PREFIX = 'spiski-pwa.shared.v1.';
const PENDING_SHARED_INVITE_KEY = 'spiski-pwa.shared-invite.v1';
// Заполним адресом развёрнутого Cloudflare Worker перед выпуском 0.17.0.
// window.__SPISKI_REMINDER_API_URL__ используется только локальными браузерными тестами.
const TELEGRAM_REMINDER_API = 'https://spiski-reminders.nightmarishpuppy-spiski.workers.dev';
const HAS_REMINDER_API_OVERRIDE = typeof window !== 'undefined' && typeof window.__SPISKI_REMINDER_API_URL__ === 'string';
const TELEGRAM_REMINDER_API_URL = HAS_REMINDER_API_OVERRIDE ? window.__SPISKI_REMINDER_API_URL__ : TELEGRAM_REMINDER_API;
const TELEGRAM_REMINDER_SYNC_DELAY_MS = 900;
const TELEGRAM_REMINDER_RETRY_MIN_MS = 15000;
const TELEGRAM_REMINDER_RETRY_MAX_MS = 60000;
const APP_VERSION = '0.17.0';
const MODES = ['shopping', 'tasks', 'notes'];
const NOTE_TITLE_MAX = 70;
const NOTE_FOLDER_MAX = 32;
let noteFolderFilter = 'all';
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
    listeningHint: 'Говорите список. Пауза разделит продукты. Текст добавится к уже написанному в месте курсора. Квадрат — остановить и проверить.',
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
    listeningHint: 'Говорите дело. Можно сделать паузу перед временем. Текст добавится к уже написанному в месте курсора. Квадрат — остановить и проверить.',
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
    listeningHint: 'Говорите мысль. Текст добавится к уже написанному в месте курсора. Квадрат — остановить и проверить.',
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
  shoppingListsBar: $('shoppingListsBar'),
  modeTitle: $('modeTitle'),
  modeSubtitle: $('modeSubtitle'),
  calendarControl: $('calendarControl'),
  calendarPref: $('calendarPref'),
  clearDone: $('clearDone'),
  noteFolders: $('noteFolders'),
  empty: $('empty'),
  emptyIcon: $('emptyIcon'),
  emptyTitle: $('emptyTitle'),
  emptyText: $('emptyText'),
  items: $('items'),
  preview: $('preview'),
  frequentShopping: $('frequentShopping'),
  frequentShoppingChips: $('frequentShoppingChips'),
  status: $('status'),
  composer: $('composer'),
  micBtn: $('micBtn'),
  entry: $('entry'),
  entryLabel: $('entryLabel'),
  sendBtn: $('sendBtn'),
  voiceHint: $('voiceHint'),
  cancelVoice: $('cancelVoice'),
  installBtn: $('installBtn'),
  installBanner: $('installBanner'),
  installBannerText: $('installBannerText'),
  installBannerHow: $('installBannerHow'),
  installBannerClose: $('installBannerClose'),
  openInstallGuide: $('openInstallGuide'),
  installDialog: $('installDialog'),
  installClose: $('installClose'),
  installTitle: $('installTitle'),
  installIntro: $('installIntro'),
  installSteps: $('installSteps'),
  installNote: $('installNote'),
  installNow: $('installNow'),
  installDone: $('installDone'),
  searchBtn: $('searchBtn'),
  searchDialog: $('searchDialog'),
  searchClose: $('searchClose'),
  searchInput: $('searchInput'),
  searchClear: $('searchClear'),
  searchSummary: $('searchSummary'),
  searchResults: $('searchResults'),
  toast: $('toast'),
  toastText: $('toastText'),
  toastAction: $('toastAction'),
  settingsBtn: $('settingsBtn'),
  settingsDialog: $('settingsDialog'),
  settingsClose: $('settingsClose'),
  settingsBack: $('settingsBack'),
  settingsHomeView: $('settingsHomeView'),
  settingsTelegramHomeView: $('settingsTelegramHomeView'),
  openAdvancedSettings: $('openAdvancedSettings'),
  settingsTextSection: $('settingsTextSection'),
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
  backupError: $('backupError'),
  googleSignIn: $('googleSignIn'),
  safariSignInLink: $('safariSignInLink'),
  safariHandoffNote: $('safariHandoffNote'),
  telegramSignInNote: $('telegramSignInNote'),
  syncSignedOut: $('syncSignedOut'),
  syncSignedOutIntro: $('syncSignedOutIntro'),
  syncSignedIn: $('syncSignedIn'),
  syncAvatar: $('syncAvatar'),
  syncAccountName: $('syncAccountName'),
  syncAccountEmail: $('syncAccountEmail'),
  syncStatus: $('syncStatus'),
  syncChoice: $('syncChoice'),
  syncActions: $('syncActions'),
  syncChoiceMerge: $('syncChoiceMerge'),
  syncChoiceCloud: $('syncChoiceCloud'),
  syncChoiceLocal: $('syncChoiceLocal'),
  syncNow: $('syncNow'),
  syncSignOut: $('syncSignOut'),
  syncError: $('syncError'),
  syncLast: $('syncLast'),
  syncLogDetails: $('syncLogDetails'),
  syncLogList: $('syncLogList'),
  telegramCloudNote: $('telegramCloudNote'),
  telegramRemindersStatus: $('telegramRemindersStatus'),
  checkUpdateBtn: $('checkUpdateBtn'),
  appVersionLabel: $('appVersionLabel'),
  updateStatus: $('updateStatus'),
  textSizeButtons: [...document.querySelectorAll('[data-text-size]')],
  noteReadDialog: $('noteReadDialog'),
  noteReadClose: $('noteReadClose'),
  noteReadTitle: $('noteReadTitle'),
  noteReadFolder: $('noteReadFolder'),
  noteReadDate: $('noteReadDate'),
  noteReadText: $('noteReadText'),
  noteReadEdit: $('noteReadEdit'),
  noteReadShare: $('noteReadShare'),
  editDialog: $('editDialog'),
  editTitle: $('editTitle'),
  editEyebrow: $('editEyebrow'),
  editClose: $('editClose'),
  editForm: $('editForm'),
  editNoteBlock: $('editNoteBlock'),
  editNoteTitle: $('editNoteTitle'),
  editNoteFolder: $('editNoteFolder'),
  editNoteFolderOptions: $('editNoteFolderOptions'),
  folderDialog: $('folderDialog'),
  folderForm: $('folderForm'),
  folderDialogClose: $('folderDialogClose'),
  folderNameInput: $('folderNameInput'),
  folderDialogHint: $('folderDialogHint'),
  folderError: $('folderError'),
  folderSave: $('folderSave'),
  folderCancel: $('folderCancel'),
  editTextLabel: $('editTextLabel'),
  editText: $('editText'),
  editDueBlock: $('editDueBlock'),
  editDueDate: $('editDueDate'),
  editDueTime: $('editDueTime'),
  editDayToday: $('editDayToday'),
  editDayTomorrow: $('editDayTomorrow'),
  editDayWeekend: $('editDayWeekend'),
  editDayWeek: $('editDayWeek'),
  editDueClear: $('editDueClear'),
  editDueHint: $('editDueHint'),
  editError: $('editError'),
  editSave: $('editSave'),
  editCancel: $('editCancel'),
  authWizard: $('authWizard'),
  authWizardTitle: $('authWizardTitle'),
  authWizardSpinner: $('authWizardSpinner'),
  authWizardSuccess: $('authWizardSuccess'),
  authWizardText: $('authWizardText'),
  authWizardSteps: $('authWizardSteps'),
  authWizardCountdown: $('authWizardCountdown'),
  authWizardChoice: $('authWizardChoice'),
  authWizardError: $('authWizardError'),
  authWizardPrimary: $('authWizardPrimary'),
  authWizardSecondary: $('authWizardSecondary'),
  authWizardOpenLink: $('authWizardOpenLink'),
  authWizardCancel: $('authWizardCancel'),
  wizardChoiceMerge: $('wizardChoiceMerge'),
  wizardChoiceCloud: $('wizardChoiceCloud'),
  wizardChoiceLocal: $('wizardChoiceLocal'),
  sharedDialog: $('sharedDialog'),
  sharedDialogClose: $('sharedDialogClose'),
  sharedDialogTitle: $('sharedDialogTitle'),
  sharedDialogEyebrow: $('sharedDialogEyebrow'),
  sharedDialogBody: $('sharedDialogBody'),
  sharedDialogError: $('sharedDialogError')
};

const ICONS = {
  check: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m5.4 12.5 4.1 4.1L18.9 7" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  remove: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
  calendar: '<svg class="cal-cal-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3.5" y="5.2" width="17" height="15" rx="3.2" stroke="currentColor" stroke-width="1.8"/><path d="M8 3.2v3.6M16 3.2v3.6M3.8 10h16.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  external: '<svg class="cal-go" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M7 17 17 7M9.5 7H17v7.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  arrowUp: '<svg viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="m4 11 5-5 5 5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  arrowDown: '<svg viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="m4 7 5 5 5-5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 15V4m0 0L8 8m4-4 4 4M6 12v6a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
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
  return {
    version: 1, activeTab: 'shopping', shopping: [], tasks: [], notes: [], calendarPref: 'auto',
    sync: createSyncMeta()
  };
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
        .map((x) => {
          const item = { id: String(x.id || newId()), text: x.text, done: Boolean(x.done), createdAt: Number(x.createdAt) || now };
          const completedAt = Number(x.completedAt);
          if (item.done && x.completedAt !== null && x.completedAt !== undefined && Number.isFinite(completedAt)) item.completedAt = completedAt;
          const order = Number(x.order);
          if (x.order !== null && x.order !== undefined && Number.isFinite(order)) item.order = order;
          return item;
        });
    }
    if (Array.isArray(raw.tasks)) {
      state.tasks = raw.tasks
        .filter((x) => x && typeof x.text === 'string' && x.text.trim())
        .map((x) => {
          const item = {
            id: String(x.id || newId()), text: x.text, done: Boolean(x.done), createdAt: Number(x.createdAt) || now,
            due: x.due && dateOk(x.due.date) ? { date: x.due.date, time: timeOk(x.due.time) ? x.due.time : null } : null
          };
          const completedAt = Number(x.completedAt);
          if (item.done && x.completedAt !== null && x.completedAt !== undefined && Number.isFinite(completedAt)) item.completedAt = completedAt;
          const order = Number(x.order);
          if (x.order !== null && x.order !== undefined && Number.isFinite(order)) item.order = order;
          return item;
        });
    }
    if (Array.isArray(raw.notes)) {
      state.notes = raw.notes
        .filter((x) => x && typeof x.text === 'string' && x.text.trim())
        .map((x) => {
          const note = { id: String(x.id || newId()), text: x.text, createdAt: Number(x.createdAt) || now };
          const title = cleanInline(x.title, NOTE_TITLE_MAX);
          const folder = cleanInline(x.folder, NOTE_FOLDER_MAX);
          if (title) note.title = title;
          if (folder) note.folder = folder;
          return note;
        });
    }
    state.sync = normalizeSyncMeta(raw.sync, state);
    return state;
  } catch {
    return defaultState();
  }
}

let storageAvailable = true;
const state = loadState();
const drafts = { shopping: '', tasks: '', notes: '' };
const freshIds = new Set(); // какие строки только что добавлены — для анимации появления
let suppressSyncSchedule = false;
let textSize = loadTextSize();
let shoppingHistory = loadShoppingHistory();
let telegramActive = false;
let telegramWebApp = null;
let telegramCloudEnabled = false;
let telegramCloudBusy = false;
let telegramCloudQueued = false;
let telegramCloudTimer = null;
let telegramCloudRetryTimer = null;
let telegramCloudHold = false;
let telegramReminderSyncTimer = null;
let telegramReminderRetryTimer = null;
let telegramReminderSyncBusy = false;
let telegramReminderSyncQueued = false;
let telegramReminderSyncStatus = 'idle';
let telegramReminderSyncError = '';
let telegramReminderCounts = { pending: 0, sent: 0, skipped: 0, cancelled: 0 };
let telegramReminderNextDueAt = null;
let telegramReminderLastDigest = '';
let telegramReminderRetryDelay = TELEGRAM_REMINDER_RETRY_MIN_MS;

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    if (storageAvailable) {
      storageAvailable = false;
      showToast('Хранилище недоступно: изменения не сохранятся после перезагрузки');
    }
  }
  if (!suppressSyncSchedule) {
    scheduleCloudFlush();
    scheduleTelegramCloudSync(600);
    scheduleTelegramReminderSync(1100);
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
function hideToast() {
  clearTimeout(toastTimer);
  toastTimer = null;
  els.toast.classList.remove('is-visible', 'has-action');
  els.toastAction.hidden = true;
  els.toastAction.onclick = null;
}
function showToast(message, { actionLabel = '', onAction = null, duration = 3200 } = {}) {
  clearTimeout(toastTimer);
  els.toastText.textContent = message;
  if (actionLabel && onAction) {
    els.toastAction.hidden = false;
    els.toastAction.textContent = actionLabel;
    els.toastAction.onclick = () => {
      hideToast();
      onAction();
    };
    els.toast.classList.add('has-action');
    toastTimer = setTimeout(hideToast, duration);
  } else {
    els.toastAction.hidden = true;
    els.toastAction.onclick = null;
    els.toast.classList.remove('has-action');
    toastTimer = setTimeout(hideToast, duration);
  }
  els.toast.classList.add('is-visible');
}

// ───────────────────────────── Поиск по всем спискам ─────────────────────────────

let searchHighlightTimer = null;

function searchFold(value) {
  return String(value ?? '').toLocaleLowerCase('ru-RU').replace(/ё/g, 'е');
}

function searchTokens(value) {
  return searchFold(value).split(/\s+/).filter(Boolean);
}

function searchItemMatches(text, tokens) {
  const haystack = searchFold(text);
  return tokens.every((token) => haystack.includes(token));
}

function searchItemText(mode, item) {
  if (mode === 'notes') return [item.title || '', item.folder || '', item.text || ''].join('\n');
  return item.text || '';
}

function appendSearchHighlight(container, text, tokens) {
  const escaped = tokens.map((token) => [...token].map((char) => {
    if (char === 'е') return '[её]';
    return char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('')).join('|');
  const re = new RegExp(escaped, 'gi');
  let last = 0;
  let match;
  while ((match = re.exec(text))) {
    if (match.index > last) container.append(text.slice(last, match.index));
    const mark = document.createElement('mark');
    mark.textContent = match[0];
    container.append(mark);
    last = re.lastIndex;
    if (match[0] === '') re.lastIndex += 1;
  }
  if (last < text.length) container.append(text.slice(last));
}

function searchExcerpt(text, tokens, maxLength = 260) {
  if (text.length <= maxLength) return text;
  const folded = searchFold(text);
  let first = -1;
  for (const token of tokens) {
    const index = folded.indexOf(token);
    if (index >= 0 && (first < 0 || index < first)) first = index;
  }
  const start = Math.max(0, first - 60);
  const end = Math.min(text.length, start + maxLength);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

function renderSearchResults() {
  if (!els.searchResults || !els.searchInput) return;
  const raw = els.searchInput.value;
  const tokens = searchTokens(raw);
  els.searchClear.hidden = raw.length === 0;

  if (tokens.length === 0) {
    els.searchSummary.hidden = true;
    els.searchSummary.textContent = '';
    const prompt = document.createElement('p');
    prompt.className = 'search-empty';
    prompt.textContent = 'Введите слово или несколько слов — поиск идёт по покупкам, делам и заметкам.';
    els.searchResults.replaceChildren(prompt);
    return;
  }

  const groups = {};
  let total = 0;
  for (const mode of MODES) {
    const sorted = mode === 'notes'
      ? [...state.notes].sort((a, b) => b.createdAt - a.createdAt)
      : sortedModeItems(mode);
    groups[mode] = sorted.filter((item) => searchItemMatches(searchItemText(mode, item), tokens));
    total += groups[mode].length;
  }

  const nounForms = {
    shopping: ['покупка', 'покупки', 'покупок'],
    tasks: ['дело', 'дела', 'дел'],
    notes: ['заметка', 'заметки', 'заметок']
  };
  const parts = MODES.filter((mode) => groups[mode].length)
    .map((mode) => `${groups[mode].length} ${pluralRu(groups[mode].length, nounForms[mode])}`);
  els.searchSummary.hidden = total === 0;
  els.searchSummary.textContent = total ? `Найдено ${total}: ${parts.join(', ')}.` : '';

  if (total === 0) {
    const empty = document.createElement('p');
    empty.className = 'search-empty';
    empty.textContent = `Ничего не найдено по запросу «${raw.trim()}». Попробуйте другое слово или его часть.`;
    els.searchResults.replaceChildren(empty);
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const mode of MODES) {
    const found = groups[mode];
    if (!found.length) continue;
    const section = document.createElement('section');
    section.className = 'search-group';
    section.dataset.mode = mode;
    const heading = document.createElement('h3');
    heading.className = 'search-group-title';
    heading.textContent = `${CONFIG[mode].title} · ${found.length}`;
    section.append(heading);
    const list = document.createElement('div');
    list.className = 'search-group-list';
    for (const item of found) {
      const result = document.createElement('button');
      result.type = 'button';
      result.className = 'search-result';
      result.dataset.mode = mode;
      result.dataset.id = item.id;
      result.setAttribute('aria-label', mode === 'notes'
        ? `Перейти к заметке: ${noteDisplayTitle(item)}`
        : `Перейти к пункту: ${item.text}`);
      if (mode === 'notes') {
        const title = document.createElement('span');
        title.className = 'search-result-title';
        appendSearchHighlight(title, noteDisplayTitle(item), tokens);
        result.append(title);
      }
      const text = document.createElement('span');
      text.className = 'search-result-text';
      appendSearchHighlight(text, searchExcerpt(item.text, tokens), tokens);
      result.append(text);
      const meta = [];
      if (mode === 'shopping' && item.done) meta.push('✓ Куплено');
      if (mode === 'tasks') {
        if (item.done) meta.push('✓ Выполнено');
        if (item.due) meta.push(formatDue(item.due));
      }
      if (mode === 'notes') {
        if (item.folder) meta.push(item.folder);
        meta.push(formatNoteTime(item.createdAt));
      }
      if (meta.length) {
        const metaEl = document.createElement('span');
        metaEl.className = 'search-result-meta';
        metaEl.textContent = meta.join(' · ');
        result.append(metaEl);
      }
      result.addEventListener('click', () => revealSearchResult(mode, item.id));
      list.append(result);
    }
    section.append(list);
    fragment.append(section);
  }
  els.searchResults.replaceChildren(fragment);
}

function openSearchDialog() {
  if (!els.searchDialog) return;
  if (!els.searchDialog.open) els.searchDialog.showModal();
  renderSearchResults();
  setTimeout(() => {
    els.searchInput.focus();
    els.searchInput.select();
  }, 30);
}

function closeSearchDialog() {
  if (els.searchDialog && els.searchDialog.open) els.searchDialog.close();
}

function clearSearchInput() {
  els.searchInput.value = '';
  renderSearchResults();
  els.searchInput.focus();
}

function revealSearchResult(mode, id) {
  closeSearchDialog();
  setMode(mode);
  if (searchHighlightTimer) clearTimeout(searchHighlightTimer);
  const row = [...els.items.children].find((item) => item.dataset.id === id);
  if (!row) return;
  row.classList.add('is-search-hit');
  row.scrollIntoView({ block: 'center' });
  searchHighlightTimer = setTimeout(() => {
    row.classList.remove('is-search-hit');
    searchHighlightTimer = null;
  }, 2600);
}

// ───────────────────────────── Подсказки по установке ─────────────────────────────

function isStandaloneApp() {
  const mq = typeof window !== 'undefined' && window.matchMedia;
  return Boolean(
    telegramActive
    || (mq && (mq('(display-mode: standalone)').matches || mq('(display-mode: fullscreen)').matches))
    || navigator.standalone === true
  );
}

function installPlatform() {
  const ua = String(navigator.userAgent || '');
  if (/iPad|iPhone|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  if (/Windows|Macintosh|Linux|CrOS/i.test(ua)) return 'desktop';
  return 'other';
}

function installGuide() {
  const platform = installPlatform();
  if (platform === 'ios') {
    const ua = String(navigator.userAgent || '');
    const isIPad = /iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
    return {
      title: isIPad ? 'Установить на iPad' : 'Установить на iPhone',
      intro: 'Откройте «Списки» в Safari и добавьте приложение на экран «Домой». Тогда у него будет своя иконка и отдельное окно, а списки продолжат синхронизироваться.',
      steps: [
        'Откройте адрес приложения в Safari — обычном браузере Apple.',
        'Нажмите «Поделиться» (квадрат со стрелкой вверх).',
        'Выберите «На экран „Домой“» — возможно, сначала нужно пролистать список.',
        'Нажмите «Добавить».'
      ],
      note: 'Запустите «Списки» с новой иконки. При первом входе через Google откроется браузер: войдите в аккаунт и вернитесь в приложение — вход завершится сам. Если сайт открыт не в Safari, сначала скопируйте его адрес и откройте в Safari.',
      banner: 'На iPad добавьте «Списки» на экран «Домой» через Safari — будет своя иконка и отдельное окно.'
    };
  }
  if (platform === 'android') {
    return {
      title: 'Установить на Android',
      intro: 'Устанавливайте приложение из Chrome. Встроенный браузер Telegram или другого мессенджера может сделать только ярлык-ссылку.',
      steps: [
        'Откройте эту страницу в Chrome.',
        'Нажмите меню ⋮ в правом верхнем углу.',
        'Выберите «Установить приложение» или «Добавить на главный экран».',
        'Подтвердите «Установить».'
      ],
      note: 'Если в меню нет такого пункта или вместо приложения получился ярлык-ссылка — откройте сайт именно в Chrome и попробуйте ещё раз. После установки приложение появится среди приложений телефона и на главном экране.',
      banner: 'Установите «Списки» из Chrome — будет своя иконка и отдельное окно.'
    };
  }
  if (platform === 'desktop') {
    return {
      title: 'Установить на компьютер',
      intro: '«Списки» можно установить как приложение — с иконкой и отдельным окном.',
      steps: [
        'В Chrome или Edge нажмите значок установки в адресной строке справа.',
        'Или откройте меню ⋮ (в Chrome) / … (в Edge) → «Установить приложение» или «Приложения» → «Установить этот сайт как приложение».',
        'Подтвердите «Установить».'
      ],
      note: 'Кнопка «Установить» вверху окна запускает установку, если браузер её поддерживает. Если кнопки нет — откройте меню браузера.',
      banner: 'Установите «Списки» как приложение — будет своя иконка и отдельное окно.'
    };
  }
  return {
    title: 'Установить приложение',
    intro: 'Откройте меню браузера и найдите пункт установки.',
    steps: [
      'Откройте сайт в обычном браузере (Chrome, Safari, Edge), а не во встроенном браузере мессенджера.',
      'Откройте меню браузера.',
      'Выберите «Установить приложение» или «Добавить на главный экран».',
      'Подтвердите установку.'
    ],
    note: 'Если установить не получается, сайт всё равно работает в браузере.',
    banner: 'Установите приложение — будет своя иконка и работа без браузера.'
  };
}

function installHintDismissed() {
  try { return localStorage.getItem(INSTALL_HINT_KEY) === '1'; } catch { return false; }
}

function updateInstallGuide() {
  const guide = installGuide();
  els.installTitle.textContent = guide.title;
  els.installIntro.textContent = guide.intro;
  els.installNote.textContent = guide.note;
  els.installBannerText.textContent = guide.banner;
  els.installSteps.replaceChildren(...guide.steps.map((step) => {
    const li = document.createElement('li');
    li.textContent = step;
    return li;
  }));
  els.installNow.hidden = !deferredInstallPrompt || isStandaloneApp();
}

function refreshInstallUi() {
  const standalone = isStandaloneApp();
  els.installBtn.hidden = standalone;
  els.installBanner.hidden = standalone || installHintDismissed();
  updateInstallGuide();
}

function dismissInstallBanner() {
  try { localStorage.setItem(INSTALL_HINT_KEY, '1'); } catch { /* localStorage недоступен */ }
  els.installBanner.hidden = true;
}

function openInstallDialog() {
  if (!els.installDialog) return;
  updateInstallGuide();
  if (!els.installDialog.open) els.installDialog.showModal();
}

function closeInstallDialog() {
  if (els.installDialog && els.installDialog.open) els.installDialog.close();
}

async function runInstallPrompt() {
  if (!deferredInstallPrompt) {
    openInstallDialog();
    return;
  }
  const promptEvent = deferredInstallPrompt;
  deferredInstallPrompt = null;
  promptEvent.prompt();
  let accepted = false;
  try {
    const choice = await promptEvent.userChoice;
    accepted = Boolean(choice && choice.outcome === 'accepted');
  } catch { /* пользователь мог закрыть окно */ }
  if (accepted) {
    try { localStorage.setItem(INSTALL_HINT_KEY, '1'); } catch { /* localStorage недоступен */ }
    closeInstallDialog();
  }
  refreshInstallUi();
}

// ───────────────────────────── Частые покупки ─────────────────────────────

function loadShoppingHistory() {
  try {
    const raw = JSON.parse(localStorage.getItem(SHOPPING_HISTORY_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((entry) => entry && typeof entry.text === 'string' && entry.text.trim())
      .map((entry) => ({
        text: entry.text.replace(/\s+/g, ' ').trim(),
        count: Math.max(1, Number(entry.count) || 1),
        lastUsed: Number(entry.lastUsed) || 0
      }))
      .slice(0, 80);
  } catch { return []; }
}

function sortShoppingHistory() {
  shoppingHistory.sort((a, b) => b.count - a.count || b.lastUsed - a.lastUsed);
  if (shoppingHistory.length > 80) shoppingHistory.length = 80;
}

function saveShoppingHistory() {
  try { localStorage.setItem(SHOPPING_HISTORY_KEY, JSON.stringify(shoppingHistory)); } catch { /* localStorage недоступен */ }
}

function recordShoppingPurchase(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return;
  const key = lower(clean);
  const existing = shoppingHistory.find((entry) => lower(entry.text) === key);
  if (existing) {
    existing.text = clean;
    existing.count += 1;
    existing.lastUsed = Date.now();
  } else {
    shoppingHistory.push({ text: clean, count: 1, lastUsed: Date.now() });
  }
  sortShoppingHistory();
  saveShoppingHistory();
}

function seedShoppingHistoryFromDone() {
  let changed = false;
  for (const item of state.shopping) {
    if (!item.done) continue;
    const clean = String(item.text || '').replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const key = lower(clean);
    if (!shoppingHistory.some((entry) => lower(entry.text) === key)) {
      shoppingHistory.push({ text: clean, count: 1, lastUsed: Number(item.completedAt) || Date.now() });
      changed = true;
    }
  }
  if (changed) {
    sortShoppingHistory();
    saveShoppingHistory();
  }
}

function frequentShoppingSuggestions(limit = 8) {
  const active = new Set(currentShoppingItems().filter((item) => !item.done).map((item) => lower(item.text)));
  return [...shoppingHistory]
    .filter((entry) => !active.has(lower(entry.text)))
    .sort((a, b) => b.count - a.count || b.lastUsed - a.lastUsed)
    .slice(0, limit);
}

function renderFrequentShopping() {
  if (!els.frequentShopping || !els.frequentShoppingChips) return;
  const canShow = state.activeTab === 'shopping' && !String(els.entry.value || '').trim() && !listening && !recognizer;
  const suggestions = canShow ? frequentShoppingSuggestions() : [];
  if (!suggestions.length) {
    els.frequentShopping.hidden = true;
    els.frequentShoppingChips.replaceChildren();
    return;
  }
  els.frequentShopping.hidden = false;
  const fragment = document.createDocumentFragment();
  for (const suggestion of suggestions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'frequent-chip';
    button.textContent = suggestion.text;
    button.title = `Купить ещё раз · уже раз: ${suggestion.count}`;
    button.setAttribute('aria-label', `Добавить в покупки из частых: ${suggestion.text}`);
    button.addEventListener('click', () => {
      const result = addShoppingItems([suggestion.text]);
      if (result.added) {
        commit();
        setStatus(`Добавлено из частых: ${suggestion.text}.`, 'good');
      } else {
        setStatus('Это уже есть в списке покупок.', '');
      }
    });
    fragment.append(button);
  }
  els.frequentShoppingChips.replaceChildren(fragment);
}

// ───────────────────────────── Размер текста ─────────────────────────────

function loadTextSize() {
  try {
    const value = localStorage.getItem(TEXT_SIZE_KEY);
    return ['normal', 'large', 'xlarge'].includes(value) ? value : 'normal';
  } catch { return 'normal'; }
}

function applyTextSize() {
  document.documentElement.dataset.textSize = textSize;
}

function renderTextSizeUi() {
  for (const button of els.textSizeButtons) {
    const active = button.dataset.textSize === textSize;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}

function setTextSize(value) {
  if (!['normal', 'large', 'xlarge'].includes(value)) return;
  textSize = value;
  try { localStorage.setItem(TEXT_SIZE_KEY, value); } catch { /* localStorage недоступен */ }
  applyTextSize();
  renderTextSizeUi();
  renderFrequentShopping();
}

async function copyTextToClipboard(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* пробуем старый способ ниже */ }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    area.style.pointerEvents = 'none';
    document.body.append(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    return copied;
  } catch { return false; }
}

async function shareNote(id) {
  const note = state.notes.find((item) => item.id === id);
  if (!note) return;
  const title = noteDisplayTitle(note);
  const text = String(note.text || '');
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text });
      return;
    } catch (error) {
      if (error && error.name === 'AbortError') return;
    }
  }
  if (await copyTextToClipboard(text)) {
    showToast('Текст заметки скопирован — вставьте его в мессенджер или письмо.');
  } else {
    setStatus('Не получилось поделиться заметкой. Скопируйте текст из редактора вручную.', 'error');
  }
}

function lower(s) {
  return s.toLocaleLowerCase('ru-RU');
}

// Вкладка «Покупки» показывает либо личный список, либо выбранный общий.
// Эти короткие помощники позволяют остальным функциям не думать, где лежат пункты.
function activeSharedShoppingList() {
  if (!currentUser) return null;
  const id = sharedStore && sharedStore.activeListId;
  if (!id) return null;
  const list = sharedStore.lists && sharedStore.lists[id];
  return list && list.meta ? list : null;
}

function currentShoppingItems() {
  const list = activeSharedShoppingList();
  return list ? list.items : state.shopping;
}

function currentModeItems(mode) {
  if (mode === 'shopping') return currentShoppingItems();
  return state[mode];
}

function markModeItemChanged(mode, id) {
  if (mode === 'shopping') {
    const list = activeSharedShoppingList();
    if (list) {
      markSharedShoppingItemChanged(list.meta.id, id);
      return;
    }
  }
  markItemChanged(state, mode, id);
}

function markModeItemDeleted(mode, id) {
  if (mode === 'shopping') {
    const list = activeSharedShoppingList();
    if (list) {
      markSharedShoppingItemDeleted(list.meta.id, id);
      return;
    }
  }
  markItemDeleted(state, mode, id);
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
    shopping: currentShoppingItems().filter((x) => !x.done).length,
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
  const arr = mode === 'notes' ? filteredNotes() : currentModeItems(mode);
  const done = arr.filter((x) => x.done).length;
  els.body.dataset.mode = mode;
  els.modeTitle.textContent = cfg.title;
  updateEntryPlaceholder();
  els.entryLabel.textContent = cfg.entryLabel;
  els.entry.setAttribute('aria-label', cfg.entryLabel);
  if (!listening) els.voiceHint.textContent = cfg.hint;
  if (arr.length === 0) {
    els.modeSubtitle.textContent = mode === 'notes' && getNoteFolderFilter() !== 'all'
      ? 'В папке пока пусто'
      : (mode === 'shopping' && activeSharedShoppingList() ? 'Общий список пока пуст' : 'Пока пусто');
  } else {
    let text = `${arr.length} ${pluralRu(arr.length, forms.noun)}`;
    if (done > 0) text += ` · ${done} ${forms.done}`;
    if (mode === 'shopping' && activeSharedShoppingList()) text += ' · общий список';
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
  renderNoteFolders();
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

function makeShareButton(note) {
  const label = `Поделиться заметкой: ${noteDisplayTitle(note)}`;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'icon-btn note-share-btn';
  btn.setAttribute('aria-label', label);
  btn.title = label;
  btn.innerHTML = ICONS.share;
  btn.addEventListener('click', () => { shareNote(note.id); });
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

function itemOrderValue(item) {
  const order = Number(item && item.order);
  if (item && item.order !== null && item.order !== undefined && Number.isFinite(order)) return order;
  return Number(item && item.createdAt) || 0;
}

function compareItemOrder(a, b) {
  return itemOrderValue(a) - itemOrderValue(b)
    || (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0)
    || String(a.id).localeCompare(String(b.id));
}

function sortedModeItems(mode) {
  return [...currentModeItems(mode)].sort((a, b) => Number(Boolean(a.done)) - Number(Boolean(b.done)) || compareItemOrder(a, b));
}

function nextItemOrder(mode) {
  let max = 0;
  for (const item of currentModeItems(mode)) max = Math.max(max, itemOrderValue(item));
  return max + 1;
}

function moveItem(mode, id, direction) {
  if (mode === 'notes') return;
  const item = currentModeItems(mode).find((x) => x.id === id);
  if (!item) return;
  const group = sortedModeItems(mode).filter((x) => Boolean(x.done) === Boolean(item.done));
  const index = group.findIndex((x) => x.id === id);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= group.length) return;
  [group[index], group[target]] = [group[target], group[index]];
  let changed = false;
  for (let i = 0; i < group.length; i += 1) {
    const nextOrder = i + 1;
    if (Number(group[i].order) !== nextOrder || group[i].order === undefined) {
      group[i].order = nextOrder;
      markModeItemChanged(mode, group[i].id);
      changed = true;
    }
  }
  if (!changed) return;
  commit();
  setStatus(`«${shortenForToast(item.text, 28)}» перемещено.`, 'good');
}

function makeMoveControls(item, mode, canUp, canDown) {
  const wrap = document.createElement('div');
  wrap.className = 'move-controls';
  for (const [direction, label, icon, enabled] of [[-1, 'выше', ICONS.arrowUp, canUp], [1, 'ниже', ICONS.arrowDown, canDown]]) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'move-btn';
    btn.innerHTML = icon;
    btn.title = `Переместить ${label}`;
    btn.setAttribute('aria-label', `Переместить ${label}: «${item.text}»`);
    btn.disabled = !enabled;
    btn.addEventListener('click', () => moveItem(mode, item.id, direction));
    wrap.append(btn);
  }
  return wrap;
}

function cleanInline(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLength).trim();
}

function deriveNoteTitle(text) {
  const firstLine = String(text || '').split('\n').map((line) => line.trim()).find(Boolean) || '';
  const compact = firstLine.replace(/\s+/g, ' ');
  if (!compact) return 'Заметка';
  if (compact.length <= 60) return compact;
  const cut = compact.slice(0, 60);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 25 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

function noteDisplayTitle(note) {
  return cleanInline(note && note.title, NOTE_TITLE_MAX) || deriveNoteTitle(note && note.text);
}

function notePreview(note) {
  const raw = String((note && note.text) || '').trim();
  let rest = raw;
  const title = noteDisplayTitle(note);
  const foldedTitle = title.toLocaleLowerCase('ru-RU');
  const foldedRaw = raw.toLocaleLowerCase('ru-RU');
  if (foldedTitle) {
    if (foldedRaw.startsWith(foldedTitle)) {
      rest = raw.slice(title.length).replace(/^[\s:—–-]+/, '');
    } else if (foldedTitle.endsWith('…')) {
      const prefix = foldedTitle.slice(0, -1);
      if (foldedRaw.startsWith(prefix)) rest = raw.slice(prefix.length).replace(/^[\s:—–-]+/, '');
    }
  }
  rest = rest.replace(/\s+/g, ' ').trim();
  return rest.length > 150 ? `${rest.slice(0, 149).trimEnd()}…` : rest;
}

function listNoteFolders() {
  const result = [];
  const seen = new Set();
  for (const note of state.notes) {
    const folder = cleanInline(note.folder, NOTE_FOLDER_MAX);
    if (!folder) continue;
    const key = folder.toLocaleLowerCase('ru-RU');
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(folder);
  }
  return result.sort((a, b) => a.localeCompare(b, 'ru-RU'));
}

function canonicalNoteFolder(value) {
  const folder = cleanInline(value, NOTE_FOLDER_MAX);
  if (!folder) return '';
  const key = folder.toLocaleLowerCase('ru-RU');
  return listNoteFolders().find((name) => name.toLocaleLowerCase('ru-RU') === key) || folder;
}

function getNoteFolderFilter() {
  if (noteFolderFilter === 'all') return 'all';
  if (noteFolderFilter === '__unfiled') {
    if (state.notes.some((note) => !cleanInline(note.folder, NOTE_FOLDER_MAX))) return '__unfiled';
    noteFolderFilter = 'all';
    return 'all';
  }
  if (listNoteFolders().includes(noteFolderFilter)) return noteFolderFilter;
  noteFolderFilter = 'all';
  return 'all';
}

function filteredNotes() {
  const sorted = [...state.notes].sort((a, b) => b.createdAt - a.createdAt);
  const filter = getNoteFolderFilter();
  if (filter === 'all') return sorted;
  if (filter === '__unfiled') return sorted.filter((note) => !cleanInline(note.folder, NOTE_FOLDER_MAX));
  const key = filter.toLocaleLowerCase('ru-RU');
  return sorted.filter((note) => cleanInline(note.folder, NOTE_FOLDER_MAX).toLocaleLowerCase('ru-RU') === key);
}

function renderNoteFolders() {
  if (!els.noteFolders) return;
  if (state.activeTab !== 'notes' || state.notes.length === 0) {
    els.noteFolders.hidden = true;
    els.noteFolders.replaceChildren();
    return;
  }
  const folders = listNoteFolders();
  const filter = getNoteFolderFilter();
  if (!folders.length) {
    els.noteFolders.hidden = true;
    els.noteFolders.replaceChildren();
    return;
  }
  els.noteFolders.hidden = false;
  const fragment = document.createDocumentFragment();
  const addChip = (value, label, count) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `folder-chip${filter === value ? ' is-active' : ''}`;
    button.dataset.filter = value;
    button.setAttribute('aria-pressed', String(filter === value));
    const name = document.createElement('span');
    name.className = 'folder-chip-name';
    name.textContent = label;
    const countEl = document.createElement('span');
    countEl.className = 'folder-chip-count';
    countEl.textContent = String(count);
    button.append(name, countEl);
    button.addEventListener('click', () => {
      noteFolderFilter = value;
      renderAll();
      const active = [...els.noteFolders.querySelectorAll('.folder-chip')].find((chip) => chip.dataset.filter === value);
      if (active) active.focus();
    });
    fragment.append(button);
  };
  addChip('all', 'Все', state.notes.length);
  const unfiled = state.notes.filter((note) => !cleanInline(note.folder, NOTE_FOLDER_MAX)).length;
  if (unfiled > 0) addChip('__unfiled', 'Без папки', unfiled);
  for (const folder of folders) {
    const key = folder.toLocaleLowerCase('ru-RU');
    const count = state.notes.filter((note) => cleanInline(note.folder, NOTE_FOLDER_MAX).toLocaleLowerCase('ru-RU') === key).length;
    addChip(folder, folder, count);
    if (filter !== 'all' && filter !== '__unfiled' && filter.toLocaleLowerCase('ru-RU') === key) {
      const rename = document.createElement('button');
      rename.type = 'button';
      rename.className = 'folder-rename-btn';
      rename.textContent = '✎ Переименовать';
      rename.title = `Переименовать папку «${folder}»`;
      rename.setAttribute('aria-label', `Переименовать папку «${folder}»`);
      rename.addEventListener('click', () => openFolderRenameDialog(folder));
      fragment.append(rename);
    }
  }
  els.noteFolders.replaceChildren(fragment);
}

function renderItems() {
  const mode = state.activeTab;
  const arr = mode === 'notes' ? filteredNotes() : currentModeItems(mode);
  els.empty.hidden = arr.length > 0;
  if (arr.length === 0) {
    renderEmpty(mode);
    if (mode === 'notes') {
      const filter = getNoteFolderFilter();
      if (filter !== 'all') {
        els.emptyTitle.textContent = filter === '__unfiled' ? 'В «Без папки» пока пусто' : `В папке «${filter}» пока пусто`;
        els.emptyText.textContent = 'Новая заметка, добавленная при выбранной папке, попадёт сюда.';
      }
    } else if (mode === 'shopping' && activeSharedShoppingList()) {
      els.emptyTitle.textContent = 'Общий список пока пуст';
      els.emptyText.textContent = 'Добавьте покупку — её увидят все участники. Изменения появляются у них сами.';
    }
  }
  const fragment = document.createDocumentFragment();

  if (mode === 'shopping' || mode === 'tasks') {
    const sorted = sortedModeItems(mode);
    const activeIds = sorted.filter((x) => !x.done).map((x) => x.id);
    const doneIds = sorted.filter((x) => x.done).map((x) => x.id);
    const telegramRemindersConfirmed = mode === 'tasks' && telegramReminderViewConfirmed();
    for (const item of sorted) {
      const li = document.createElement('li');
      li.className = `item${item.done ? ' is-done' : ''}${freshIds.has(item.id) ? ' is-new' : ''}`;
      li.dataset.id = item.id;
      li.append(makeCheckButton(item, mode));
      const body = document.createElement('div');
      body.className = 'item-body';
      const text = document.createElement('button');
      text.type = 'button';
      text.className = 'item-text item-edit-trigger';
      text.textContent = item.text;
      text.title = 'Нажмите, чтобы изменить';
      text.setAttribute('aria-label', `Изменить: ${item.text}`);
      text.addEventListener('click', () => openEditDialog(mode, item.id));
      body.append(text);
      if (item.done) {
        const badge = document.createElement('span');
        badge.className = 'done-badge';
        badge.textContent = mode === 'shopping' ? 'Куплено' : 'Выполнено';
        body.append(badge);
      }
      if (mode === 'tasks' && item.due) {
        const link = makeCalendarLink(item);
        if (link) body.append(link);
        if (telegramRemindersConfirmed) {
          const reminderHint = makeTelegramReminderHint(item);
          if (reminderHint) body.append(reminderHint);
        }
      }
      li.append(body);
      const ids = item.done ? doneIds : activeIds;
      const position = ids.indexOf(item.id);
      li.append(makeMoveControls(item, mode, position > 0, position < ids.length - 1));
      li.append(makeDeleteButton(item, mode, `${mode === 'tasks' ? 'Удалить дело' : 'Удалить покупку'}: «${item.text}»`));
      fragment.append(li);
    }
  } else {
    for (const note of arr) {
      const li = document.createElement('li');
      li.className = `note-card${freshIds.has(note.id) ? ' is-new' : ''}`;
      li.dataset.id = note.id;
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'note-open';
      open.title = 'Нажмите, чтобы прочитать';
      open.setAttribute('aria-label', `Открыть заметку для чтения: ${noteDisplayTitle(note)}`);
      const title = document.createElement('span');
      title.className = 'note-title';
      title.textContent = noteDisplayTitle(note);
      open.append(title);
      const excerptText = notePreview(note);
      if (excerptText) {
        const excerpt = document.createElement('span');
        excerpt.className = 'note-excerpt';
        excerpt.textContent = excerptText;
        open.append(excerpt);
      }
      open.addEventListener('click', () => openNoteReadDialog(note.id));
      const meta = document.createElement('div');
      meta.className = 'note-meta';
      const metaLeft = document.createElement('div');
      metaLeft.className = 'note-meta-left';
      const folderName = cleanInline(note.folder, NOTE_FOLDER_MAX);
      if (folderName) {
        const folder = document.createElement('span');
        folder.className = 'note-folder';
        folder.textContent = folderName;
        metaLeft.append(folder);
      }
      const time = document.createElement('time');
      time.className = 'note-date';
      time.dateTime = new Date(note.createdAt).toISOString();
      time.textContent = formatNoteTime(note.createdAt);
      metaLeft.append(time);
      const actions = document.createElement('div');
      actions.className = 'note-actions';
      const deleteButton = makeDeleteButton(note, 'notes', 'Удалить заметку');
      deleteButton.classList.add('note-delete-btn');
      actions.append(makeShareButton(note), deleteButton);
      meta.append(metaLeft, actions);
      li.append(open, meta);
      fragment.append(li);
    }
  }
  els.items.replaceChildren(fragment);
  freshIds.clear();
}

function renderAll() {
  renderTabs();
  renderHeader();
  renderShoppingListsBar();
  renderItems();
  renderSyncUi();
  renderTelegramReminderStatus();
  renderFrequentShopping();
  if (els.searchDialog && els.searchDialog.open) renderSearchResults();
}

// ───────────────────────────── Действия со списками ─────────────────────────────

function commit() {
  if (state.activeTab === 'shopping' && activeSharedShoppingList()) {
    saveSharedStore();
    scheduleSharedFlush(sharedStore.activeListId);
  } else {
    saveState();
  }
  renderAll();
}

function toggleItem(mode, id) {
  const item = currentModeItems(mode).find((x) => x.id === id);
  if (!item) return;
  item.done = !item.done;
  if (item.done) {
    item.completedAt = Date.now();
    if (mode === 'shopping') recordShoppingPurchase(item.text);
  } else {
    delete item.completedAt;
  }
  markModeItemChanged(mode, id);
  commit();
}

function cloneItemForUndo(item) {
  return JSON.parse(JSON.stringify(item));
}

function shortenForToast(text, max = 44) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function offerUndoDelete(mode, items, sharedListId = null) {
  if (!items || items.length === 0) return;
  const copies = items.map(cloneItemForUndo);
  let message;
  if (copies.length === 1) {
    const noun = { shopping: 'Покупка', tasks: 'Дело', notes: 'Заметка' }[mode];
    const verb = { shopping: 'удалена', tasks: 'удалено', notes: 'удалена' }[mode];
    message = `${noun} «${shortenForToast(copies[0].text)}» ${verb}.`;
  } else {
    const forms = { shopping: ['покупка', 'покупки', 'покупок'], tasks: ['дело', 'дела', 'дел'], notes: ['заметка', 'заметки', 'заметок'] }[mode];
    message = `Убрано ${copies.length} ${pluralRu(copies.length, forms)}.`;
  }
  showToast(message, {
    actionLabel: 'Вернуть',
    duration: 8000,
    onAction: () => restoreDeletedItems(mode, copies, sharedListId)
  });
}

function restoreDeletedItems(mode, items, sharedListId = null) {
  const sharedList = sharedListId ? sharedStore.lists[sharedListId] : null;
  if (sharedListId && !sharedList) {
    setStatus('Этот общий список больше недоступен — вернуть пункт не получилось.', 'error');
    return;
  }
  const targetItems = sharedList ? sharedList.items : state[mode];
  let restored = 0;
  for (const item of items) {
    if (!item || typeof item.id !== 'string') continue;
    if (targetItems.some((x) => x.id === item.id)) continue;
    const copy = cloneItemForUndo(item);
    targetItems.push(copy);
    if (sharedList) markSharedShoppingItemChanged(sharedListId, copy.id);
    else markItemChanged(state, mode, copy.id);
    freshIds.add(copy.id);
    restored += 1;
  }
  if (!restored) {
    renderAll();
    return;
  }
  if (sharedList) {
    saveSharedStore();
    scheduleSharedFlush(sharedListId);
    renderAll();
  } else {
    commit();
  }
  setStatus(restored === 1 ? 'Удалённое возвращено.' : `Возвращено ${restored} ${pluralRu(restored, ['пункт', 'пункта', 'пунктов'])}.`, 'good');
}

function deleteItem(mode, id) {
  const sharedList = mode === 'shopping' ? activeSharedShoppingList() : null;
  const arr = sharedList ? sharedList.items : state[mode];
  const item = arr.find((x) => x.id === id);
  if (!item) return;
  markModeItemDeleted(mode, id);
  if (sharedList) sharedList.items = arr.filter((x) => x.id !== id);
  else state[mode] = arr.filter((x) => x.id !== id);
  drafts[mode] = drafts[mode] || '';
  commit();
  offerUndoDelete(mode, [item], sharedList ? sharedList.meta.id : null);
}

// ───────────────────────────── Редактирование пункта ─────────────────────────────
let editingItem = null;
let editReturnToReadId = null;
let readingNoteId = null;
let renamingFolder = null;

function showFolderError(message) {
  if (!els.folderError) return;
  els.folderError.textContent = message || '';
  els.folderError.hidden = !message;
}

function openFolderRenameDialog(folder) {
  const name = cleanInline(folder, NOTE_FOLDER_MAX);
  if (!name || !listNoteFolders().includes(name)) return;
  renamingFolder = name;
  els.folderNameInput.value = name;
  els.folderDialogHint.textContent = `Все заметки из папки «${name}» переедут в папку с новым названием.`;
  showFolderError('');
  if (!els.folderDialog.open) els.folderDialog.showModal();
  els.folderNameInput.focus();
  try { els.folderNameInput.select(); } catch { /* поле могло быть ещё не активно */ }
}

function closeFolderRenameDialog() {
  renamingFolder = null;
  showFolderError('');
  if (els.folderDialog && els.folderDialog.open) els.folderDialog.close();
}

function applyFolderRename() {
  if (!renamingFolder) return;
  const oldName = renamingFolder;
  const newName = cleanInline(els.folderNameInput.value, NOTE_FOLDER_MAX);
  if (!newName) {
    showFolderError('Название папки не может быть пустым.');
    els.folderNameInput.focus();
    return;
  }
  const oldKey = oldName.toLocaleLowerCase('ru-RU');
  const newKey = newName.toLocaleLowerCase('ru-RU');
  const sameNameFolder = listNoteFolders().find((folder) => {
    const key = folder.toLocaleLowerCase('ru-RU');
    return key === newKey && key !== oldKey;
  });
  if (sameNameFolder) {
    showFolderError(`Папка «${sameNameFolder}» уже есть. Выберите другое название.`);
    els.folderNameInput.focus();
    return;
  }
  if (newName === oldName) {
    closeFolderRenameDialog();
    return;
  }
  let changed = 0;
  for (const note of state.notes) {
    if (cleanInline(note.folder, NOTE_FOLDER_MAX).toLocaleLowerCase('ru-RU') !== oldKey) continue;
    if (note.folder === newName) continue;
    note.folder = newName;
    markItemChanged(state, 'notes', note.id);
    changed += 1;
  }
  if (!changed) {
    closeFolderRenameDialog();
    return;
  }
  noteFolderFilter = newName;
  commit();
  closeFolderRenameDialog();
  setStatus(`Папка переименована: «${oldName}» → «${newName}».`, 'good');
}

function showEditError(message) {
  if (!els.editError) return;
  els.editError.textContent = message || '';
  els.editError.hidden = !message;
}

function dateInputValue(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// ───────────────────────────── Чтение заметки ─────────────────────────────

function renderNoteReadDialog(note) {
  const title = noteDisplayTitle(note);
  // Если название не задавали отдельно, оно просто повторяет начало текста —
  // в окне чтения заголовок не нужен, начинаем сразу с полного текста.
  const explicitTitle = cleanInline(note.title, NOTE_TITLE_MAX);
  els.noteReadTitle.textContent = title;
  els.noteReadTitle.hidden = !explicitTitle || explicitTitle === deriveNoteTitle(note.text);
  els.noteReadDialog.setAttribute('aria-label', `Заметка: ${title}`);
  const folder = cleanInline(note.folder, NOTE_FOLDER_MAX);
  els.noteReadFolder.textContent = folder;
  els.noteReadFolder.hidden = !folder;
  const created = new Date(note.createdAt);
  els.noteReadDate.dateTime = created.toISOString();
  els.noteReadDate.textContent = formatNoteTime(note.createdAt);
  els.noteReadText.textContent = String(note.text || '');
}

function openNoteReadDialog(id) {
  const note = state.notes.find((x) => x.id === id);
  if (!note) return;
  readingNoteId = id;
  renderNoteReadDialog(note);
  if (!els.noteReadDialog.open) els.noteReadDialog.showModal();
  els.noteReadDialog.scrollTop = 0;
  els.noteReadDialog.focus({ preventScroll: true });
}

function closeNoteReadDialog() {
  readingNoteId = null;
  if (els.noteReadDialog.open) els.noteReadDialog.close();
}

function editReadingNote() {
  const id = readingNoteId;
  if (!id) return;
  readingNoteId = null;
  if (els.noteReadDialog.open) els.noteReadDialog.close();
  openEditDialog('notes', id, { fromRead: true });
}

function openEditDialog(mode, id, { fromRead = false } = {}) {
  const item = currentModeItems(mode).find((x) => x.id === id);
  if (!item) return;
  editingItem = { mode, id };
  editReturnToReadId = fromRead && mode === 'notes' ? id : null;
  els.editEyebrow.textContent = mode === 'notes' ? 'Заметка' : 'Редактирование';
  els.editTitle.textContent = mode === 'tasks' ? 'Изменить дело' : mode === 'shopping' ? 'Изменить покупку' : 'Изменить заметку';
  els.editTextLabel.textContent = mode === 'notes' ? 'Текст заметки' : 'Текст';
  els.editText.value = item.text;
  els.editText.classList.toggle('is-note', mode === 'notes');
  els.editText.rows = mode === 'notes' ? 6 : 1;
  els.editNoteBlock.hidden = mode !== 'notes';
  if (mode === 'notes') {
    els.editNoteTitle.value = noteDisplayTitle(item);
    els.editNoteFolder.value = cleanInline(item.folder, NOTE_FOLDER_MAX);
    els.editNoteFolderOptions.replaceChildren(...listNoteFolders().map((folder) => {
      const option = document.createElement('option');
      option.value = folder;
      return option;
    }));
  } else {
    els.editNoteTitle.value = '';
    els.editNoteFolder.value = '';
  }
  els.editDueBlock.hidden = mode !== 'tasks';
  if (mode === 'tasks') {
    els.editDueDate.value = item.due ? item.due.date : '';
    els.editDueTime.value = item.due && item.due.time ? item.due.time : '';
  }
  showEditError('');
  if (!els.editDialog.open) els.editDialog.showModal();
  els.editText.focus();
  try { els.editText.setSelectionRange(item.text.length, item.text.length); } catch { /* textarea мог быть ещё не активен */ }
}

function closeEditDialog() {
  editingItem = null;
  showEditError('');
  if (els.editDialog.open) els.editDialog.close();
}

function setEditDueDay(which) {
  const date = new Date();
  if (which === 'tomorrow') date.setDate(date.getDate() + 1);
  else if (which === 'weekend') date.setDate(date.getDate() + ((6 - date.getDay() + 7) % 7));
  else if (which === 'week') date.setDate(date.getDate() + 7);
  els.editDueDate.value = dateInputValue(date);
  showEditError('');
}

function saveEditedItem() {
  if (!editingItem) return;
  const { mode, id } = editingItem;
  const item = currentModeItems(mode).find((x) => x.id === id);
  if (!item) {
    closeEditDialog();
    return;
  }
  let text = els.editText.value;
  text = mode === 'notes' ? text.replace(/\r\n/g, '\n').trim() : text.replace(/\s+/g, ' ').trim();
  if (!text) {
    showEditError('Текст не может быть пустым.');
    els.editText.focus();
    return;
  }
  let nextDue = null;
  if (mode === 'tasks') {
    const date = els.editDueDate.value;
    const time = els.editDueTime.value;
    if (!date && time) {
      showEditError('Сначала выберите дату, а затем время.');
      els.editDueDate.focus();
      return;
    }
    if (date) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        showEditError('Не получилось прочитать дату. Выберите её ещё раз.');
        els.editDueDate.focus();
        return;
      }
      nextDue = { date, time: /^\d{2}:\d{2}$/.test(time) ? time : null };
    }
  }
  let nextNoteTitle = '';
  let nextNoteFolder = '';
  if (mode === 'notes') {
    nextNoteTitle = cleanInline(els.editNoteTitle.value, NOTE_TITLE_MAX);
    nextNoteFolder = canonicalNoteFolder(els.editNoteFolder.value);
  }
  let changed = text !== item.text;
  if (mode === 'notes') {
    const oldTitle = cleanInline(item.title, NOTE_TITLE_MAX);
    const oldFolder = cleanInline(item.folder, NOTE_FOLDER_MAX);
    if (nextNoteTitle !== oldTitle || nextNoteFolder !== oldFolder) changed = true;
  }
  if (mode === 'tasks') {
    const oldDue = item.due || null;
    if (JSON.stringify(oldDue) !== JSON.stringify(nextDue)) changed = true;
    if (changed) item.due = nextDue;
  }
  if (!changed) {
    closeEditDialog();
    return;
  }
  item.text = text;
  if (mode === 'notes') {
    if (nextNoteTitle) item.title = nextNoteTitle;
    else delete item.title;
    if (nextNoteFolder) item.folder = nextNoteFolder;
    else delete item.folder;
  }
  markModeItemChanged(mode, id);
  commit();
  closeEditDialog();
  setStatus('Изменения сохранены.', 'good');
}

function clearDone() {
  const mode = state.activeTab;
  if (mode === 'notes') return;
  const sharedList = mode === 'shopping' ? activeSharedShoppingList() : null;
  const arr = sharedList ? sharedList.items : state[mode];
  const before = arr.length;
  const removedItems = arr.filter((x) => x.done).map(cloneItemForUndo);
  for (const item of arr) {
    if (item.done) markModeItemDeleted(mode, item.id);
  }
  const remaining = arr.filter((x) => !x.done);
  if (sharedList) sharedList.items = remaining;
  else state[mode] = remaining;
  const removed = before - remaining.length;
  if (removed > 0) {
    commit();
    offerUndoDelete(mode, removedItems, sharedList ? sharedList.meta.id : null);
  }
}

function addShoppingItems(items) {
  const sharedList = activeSharedShoppingList();
  const arr = sharedList ? sharedList.items : state.shopping;
  let added = 0;
  let duplicates = 0;
  for (const name of items) {
    const existing = arr.find((x) => lower(x.text) === lower(name));
    if (existing) {
      if (existing.done) {
        existing.done = false;
        delete existing.completedAt;
        if (sharedList) markSharedShoppingItemChanged(sharedList.meta.id, existing.id);
        else markItemChanged(state, 'shopping', existing.id);
        added += 1;
      } else {
        duplicates += 1;
      }
      continue;
    }
    const item = { id: newId(), text: name, done: false, createdAt: Date.now(), order: nextItemOrder('shopping') };
    arr.push(item);
    if (sharedList) markSharedShoppingItemChanged(sharedList.meta.id, item.id);
    else markItemChanged(state, 'shopping', item.id);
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
        markItemChanged(state, 'tasks', same.id);
        added += 1;
      } else {
        duplicates += 1;
      }
      continue;
    }
    const item = { id: newId(), text: parsedTask.title, done: false, createdAt: Date.now(), due: parsedTask.due || null, order: nextItemOrder('tasks') };
    state.tasks.push(item);
    markItemChanged(state, 'tasks', item.id);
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
    commit();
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
  const note = { id: newId(), text: noteText, createdAt: Date.now(), title: deriveNoteTitle(noteText) };
  const currentFolder = getNoteFolderFilter();
  if (currentFolder !== 'all' && currentFolder !== '__unfiled') note.folder = currentFolder;
  state.notes.push(note);
  markItemChanged(state, 'notes', note.id);
  freshIds.add(note.id);
  saveState();
  renderAll();
  clearComposerDraft();
  setStatus(note.folder ? `Заметка сохранена в папку «${note.folder}» — только на этом устройстве.` : 'Заметка сохранена — только на этом устройстве.', 'good');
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
  const advanced = view === 'advanced';
  const importScreen = view === 'confirm' || view === 'replace';
  // В Telegram на первом экране только повседневные настройки; полный экран — в «Дополнительно».
  els.settingsTelegramHomeView.hidden = !(telegramActive && home);
  els.settingsHomeView.hidden = !(advanced || (!telegramActive && home));
  if (els.settingsTextSection) els.settingsTextSection.hidden = telegramActive;
  els.backupMenuView.hidden = view !== 'menu';
  els.backupImportView.hidden = !importScreen;
  els.backupChoiceView.hidden = view !== 'confirm';
  els.backupReplaceView.hidden = view !== 'replace';
  els.settingsBack.hidden = home;
  if (home) {
    els.settingsTitle.textContent = 'Настройки';
    els.settingsEyebrow.textContent = 'Приложение «Списки»';
  } else if (advanced) {
    els.settingsTitle.textContent = 'Дополнительно';
    els.settingsEyebrow.textContent = 'Настройки · ещё';
  } else {
    els.settingsTitle.textContent = 'Резервная копия';
    els.settingsEyebrow.textContent = 'Настройки · данные';
  }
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
  if (settingsView === 'advanced') {
    setSettingsView('home');
    return;
  }
  if (settingsView === 'menu') {
    setSettingsView(telegramActive ? 'advanced' : 'home');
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
  const beforeImport = JSON.parse(JSON.stringify(state));
  const nextState = result.state;
  nextState.sync = JSON.parse(JSON.stringify(beforeImport.sync));
  updateSyncMetaAfterBulkChange(beforeImport, nextState, Date.now());
  Object.assign(state, nextState);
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
  const beforeImport = JSON.parse(JSON.stringify(state));
  const nextState = result.state;
  nextState.sync = JSON.parse(JSON.stringify(beforeImport.sync));
  updateSyncMetaAfterBulkChange(beforeImport, nextState, Date.now());
  Object.assign(state, nextState);
  freshIds.clear();
  saveState();
  renderAll();
  closeSettingsDialog();
  setStatus(`Списки восстановлены из копии: ${backupCountsText(result.stats)}.`, 'good');
}

// ───────────────────────────── Синхронизация с Firebase ─────────────────────────────
// Локальное состояние остаётся главным для интерфейса и localStorage. Firebase Auth даёт аккаунт,
// Cloud Firestore хранит по документу на каждый элемент; reconcile() из sync.js решает,
// какая версия новее. Без сети приложение работает как обычно, а изменения уходят в облако позже.

let firebaseReady = false;
let fbAuth = null;
let fbDb = null;
let currentUser = null;
let authBusy = false;
let syncGeneration = 0;
let syncUnsubs = [];
let syncListenersReady = false;
let remoteCache = emptyRemoteSnapshot();
let remoteReady = new Set();
let syncStatusText = '';
let syncStatusKind = '';
let syncErrorText = '';
let pendingSyncChoice = null;
let syncFlushTimer = null;
let syncFlushQueued = false;
let syncFlushing = false;
let syncNowBusy = false;
let lastSyncAt = loadLastSyncAt();
let syncLog = loadSyncLog();
let swRegistration = null;
let updateCheckBusy = false;

function emptyRemoteSnapshot() {
  return { shopping: [], tasks: [], notes: [], prefs: null };
}

function countLocalItems() {
  return SYNC_COLLECTIONS.reduce((sum, col) => sum + state[col].length, 0);
}

function countRemoteItems(remote) {
  return SYNC_COLLECTIONS.reduce(
    (sum, col) => sum + (remote[col] || []).filter((doc) => doc && !doc.deleted && typeof doc.text === 'string' && doc.text.trim()).length,
    0
  );
}

function friendlyAuthError(error) {
  const code = error && error.code;
  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
    case 'auth/redirect-cancelled-by-user':
      return 'Вход отменён.';
    case 'auth/popup-blocked':
      return 'Браузер заблокировал окно входа. Разрешите всплывающие окна для этого сайта и попробуйте снова.';
    case 'auth/network-request-failed':
      return 'Нет связи с Google. Проверьте интернет и попробуйте снова.';
    case 'auth/unauthorized-domain':
      return 'Этот сайт пока не разрешён для входа. Напишите мне — добавлю домен в Firebase.';
    case 'auth/operation-not-allowed':
      return 'Вход через Google пока не включён в проекте Firebase.';
    default:
      return 'Не удалось войти через Google. Попробуйте ещё раз.';
  }
}

function friendlySyncError(error) {
  const code = error && error.code;
  switch (code) {
    case 'permission-denied':
      return 'Облако не разрешило доступ к данным. Попробуйте выйти и войти снова.';
    case 'unavailable':
    case 'failed-precondition':
      return 'Облако сейчас недоступно. Изменения сохранены на устройстве и отправятся позже.';
    case 'unauthenticated':
      return 'Нужно войти в аккаунт заново.';
    default:
      return 'Не удалось связаться с облаком. Проверьте интернет и попробуйте ещё раз.';
  }
}

function loadLastSyncAt() {
  try {
    const value = Number(localStorage.getItem(LAST_SYNC_KEY));
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch { return 0; }
}

function saveLastSyncAt(value) {
  try {
    if (value) localStorage.setItem(LAST_SYNC_KEY, String(value));
    else localStorage.removeItem(LAST_SYNC_KEY);
  } catch { /* localStorage недоступен */ }
}

function formatClock(ms) {
  const d = new Date(ms);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((v) => String(v).padStart(2, '0')).join(':');
}

function formatLastSyncTime(ms) {
  const d = new Date(ms);
  const now = new Date();
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dateStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const daysAgo = Math.round((dayStart - dateStart) / 86400000);
  let day;
  if (daysAgo === 0) day = 'сегодня';
  else if (daysAgo === 1) day = 'вчера';
  else day = `${d.getDate()} ${MONTHS_GEN[d.getMonth()]}${d.getFullYear() !== now.getFullYear() ? ' ' + d.getFullYear() : ''}`;
  return `${day}, ${formatClock(ms)}`;
}

function renderLastSync() {
  if (!els.syncLast) return;
  if (!currentUser) {
    els.syncLast.hidden = true;
    els.syncLast.textContent = '';
    return;
  }
  els.syncLast.hidden = false;
  els.syncLast.textContent = lastSyncAt
    ? `Последняя успешная синхронизация: ${formatLastSyncTime(lastSyncAt)}`
    : 'Синхронизация ещё не выполнялась.';
}

function loadSyncLog() {
  try {
    const raw = JSON.parse(localStorage.getItem(SYNC_LOG_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((entry) => entry && Number.isFinite(Number(entry.at)) && typeof entry.text === 'string')
      .slice(0, 15)
      .map((entry) => ({ at: Number(entry.at), kind: entry.kind === 'error' ? 'error' : entry.kind === 'ok' ? 'ok' : 'info', text: entry.text }));
  } catch { return []; }
}

function saveSyncLog() {
  try { localStorage.setItem(SYNC_LOG_KEY, JSON.stringify(syncLog)); } catch { /* localStorage недоступен */ }
}

function renderSyncLog() {
  if (!els.syncLogList) return;
  if (!syncLog.length) {
    const li = document.createElement('li');
    li.className = 'sync-log-empty';
    li.textContent = 'Пока событий нет.';
    els.syncLogList.replaceChildren(li);
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const entry of syncLog) {
    const li = document.createElement('li');
    li.className = `sync-log-event is-${entry.kind}`;
    const time = document.createElement('time');
    time.className = 'sync-log-time';
    time.dateTime = new Date(entry.at).toISOString();
    time.textContent = formatLastSyncTime(entry.at);
    const text = document.createElement('span');
    text.className = 'sync-log-text';
    text.textContent = entry.text;
    li.append(time, text);
    fragment.append(li);
  }
  els.syncLogList.replaceChildren(fragment);
}

function recordSyncEvent(text, kind = 'info') {
  if (!text) return;
  syncLog.unshift({ at: Date.now(), kind, text: String(text) });
  if (syncLog.length > 15) syncLog.length = 15;
  saveSyncLog();
  renderSyncLog();
}

function markSyncSuccess(detail = '') {
  lastSyncAt = Date.now();
  saveLastSyncAt(lastSyncAt);
  renderLastSync();
  recordSyncEvent(detail || 'Синхронизировано', 'ok');
}

function setSyncStatus(message, kind = '') {
  syncStatusText = message || '';
  syncStatusKind = kind || '';
  renderSyncStatus();
}

function renderSyncStatus() {
  if (!els.syncStatus) return;
  els.syncStatus.textContent = syncStatusText;
  els.syncStatus.className = 'sync-status' + (syncStatusKind ? ` is-${syncStatusKind}` : '');
}

function showSyncError(message) {
  syncErrorText = message || '';
  if (!els.syncError) return;
  els.syncError.textContent = syncErrorText;
  els.syncError.hidden = !syncErrorText;
}

// Вход через Safari для установленного PWA на iPad.
// iOS не делится Google-сессией с домашним экраном, поэтому PWA открывает страницу входа
// в Safari (там аккаунт уже выбран), а та передаёт одноразовый Google ID-token через Firestore
// в документ authHandoffs/{случайный код}. Правила Firestore разрешают только создать «pending»
// и один раз обновить его вошедшему пользователю; код живёт 10 минут.
const SAFARI_AUTH_URL = 'https://spiski-pwa.firebaseapp.com/auth.html';
const HANDOFF_STORAGE_KEY = 'spiski-pwa.auth-handoff.v1';
const HANDOFF_TTL_MS = 10 * 60 * 1000;
let safariHandoff = loadStoredSafariHandoff();
let handoffPollTimer = null;
let handoffPollToken = 0;
let handoffBusy = false;
let handoffPreparing = false;
let handoffRetryAfter = 0;
let handoffOpenAfterPrepare = false;
let authWizardOpen = false;
let authWizardState = 'idle';
let authWizardError = '';
let authWizardCountdownTimer = null;
let authWizardCloseTimer = null;
let authStateSettled = false;

function isIOSStandalone() {
  const nav = window.navigator || {};
  if (nav.standalone === true) return true;
  const ua = nav.userAgent || '';
  const iosLike = /iPad|iPhone|iPod/i.test(ua) || (/Macintosh/i.test(ua) && Number(nav.maxTouchPoints || 0) > 1);
  const standaloneDisplay = typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches;
  return iosLike && standaloneDisplay;
}

function makeHandoffCode() {
  const bytes = new Uint8Array(24);
  if (window.crypto && typeof window.crypto.getRandomValues === 'function') window.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function safariHelperUrl(code) {
  const embedded = isIOSStandalone() || (telegramActive && telegramIsIOS());
  return `${SAFARI_AUTH_URL}?code=${encodeURIComponent(code)}${embedded ? '&embedded=1' : ''}`;
}

function telegramIsIOS() {
  const platform = String((telegramWebApp && telegramWebApp.platform) || '').toLowerCase();
  if (platform) return /ios|iphone|ipad/.test(platform);
  const nav = window.navigator || {};
  const ua = nav.userAgent || '';
  return /iPad|iPhone|iPod/i.test(ua) || (/Macintosh/i.test(ua) && Number(nav.maxTouchPoints || 0) > 1);
}

/**
 * В Telegram обычный signInWithPopup/signInWithRedirect не годится: Google-сессия остаётся
 * в отдельном окне и не возвращается в Mini App. Открываем helper во внешнем браузере,
 * а результат он передаёт в Mini App через authHandoffs (как Safari-handoff на iPad).
 */
function openTelegramSignInInBrowser(code) {
  if (!telegramActive || !code) return false;
  const url = safariHelperUrl(code);
  try {
    if (telegramWebApp && typeof telegramWebApp.openLink === 'function') {
      telegramWebApp.openLink(url, { try_instant_view: false });
      return true;
    }
    const opened = window.open(url, '_blank', 'noopener');
    if (opened) return true;
  } catch (error) {
    console.warn('Не удалось открыть браузер из Telegram:', error && error.message ? error.message : error);
  }
  if (authWizardOpen) showToast('Не удалось открыть браузер. Нажмите «Открыть браузер ещё раз».', { duration: 5000 });
  return false;
}

function maybeOpenTelegramSignInAfterPrepare() {
  if (!telegramActive || !handoffOpenAfterPrepare || !safariHandoff || !safariHandoff.docReady) return;
  handoffOpenAfterPrepare = false;
  openTelegramSignInInBrowser(safariHandoff.code);
}

function loadStoredSafariHandoff() {
  try {
    const raw = JSON.parse(localStorage.getItem(HANDOFF_STORAGE_KEY) || 'null');
    if (raw && typeof raw.code === 'string' && Number.isFinite(Number(raw.expiresAt)) && Number(raw.expiresAt) > Date.now()) {
      return { code: raw.code, expiresAt: Number(raw.expiresAt), docReady: false };
    }
    localStorage.removeItem(HANDOFF_STORAGE_KEY);
  } catch { /* localStorage недоступен */ }
  return null;
}

function saveSafariHandoff() {
  try {
    if (safariHandoff) localStorage.setItem(HANDOFF_STORAGE_KEY, JSON.stringify({ code: safariHandoff.code, expiresAt: safariHandoff.expiresAt }));
    else localStorage.removeItem(HANDOFF_STORAGE_KEY);
  } catch { /* localStorage недоступен */ }
}

function updateSafariLinkUi() {
  if (!els.safariSignInLink) return;
  const ready = Boolean(safariHandoff && safariHandoff.docReady && safariHandoff.expiresAt > Date.now()
    && firebaseReady && !authBusy && !handoffBusy);
  if (ready) els.safariSignInLink.setAttribute('href', safariHelperUrl(safariHandoff.code));
  else els.safariSignInLink.setAttribute('href', '#');
  els.safariSignInLink.classList.toggle('is-disabled', !ready);
  els.safariSignInLink.setAttribute('aria-disabled', String(!ready));
}

function stopHandoffPolling() {
  if (handoffPollTimer) {
    clearTimeout(handoffPollTimer);
    handoffPollTimer = null;
  }
  handoffPollToken++;
}

function clearSafariHandoff() {
  stopHandoffPolling();
  safariHandoff = null;
  handoffOpenAfterPrepare = false;
  saveSafariHandoff();
  updateSafariLinkUi();
}

async function completeSafariHandoff(code, data) {
  if (handoffBusy) return;
  handoffBusy = true;
  stopHandoffPolling();
  showSyncError('');
  if (authWizardOpen) setAuthWizardState('checking');
  else setSyncStatus('Завершаем вход через Google…', 'busy');
  let succeeded = false;
  try {
    const credential = window.firebase.auth.GoogleAuthProvider.credential(data.idToken);
    await fbAuth.signInWithCredential(credential);
    succeeded = true;
    clearSafariHandoff();
    if (authWizardOpen && !currentUser) setAuthWizardState('signingIn');
    try { await fbDb.collection('authHandoffs').doc(code).delete(); } catch { /* документ истечёт сам */ }
  } catch (error) {
    console.warn('Не удалось войти по одноразовому коду из браузера:', error && error.code ? error.code : error);
    clearSafariHandoff();
    if (authWizardOpen) {
      setAuthWizardState('error', 'Не удалось завершить вход через Google. Нажмите «Попробовать снова» — мы создадим новую ссылку.');
    } else {
      showSyncError('Не удалось завершить вход через браузер. Нажмите кнопку и попробуйте ещё раз.');
      setSyncStatus('Войти не удалось', 'error');
    }
  } finally {
    handoffBusy = false;
    if (!succeeded && !authWizardOpen) renderSyncUi();
  }
}

async function checkHandoffOnce(code) {
  if (!safariHandoff || safariHandoff.code !== code) return false;
  if (Date.now() >= safariHandoff.expiresAt) {
    expireSafariHandoff();
    return false;
  }
  try {
    const snap = await fbDb.collection('authHandoffs').doc(code).get();
    if (!safariHandoff || safariHandoff.code !== code) return false;
    if (!snap.exists) {
      expireSafariHandoff();
      return false;
    }
    const data = snap.data() || {};
    if (!safariHandoff.docReady) {
      safariHandoff.docReady = true;
      updateSafariLinkUi();
      if (authWizardOpen && authWizardState === 'preparing') setAuthWizardState('waiting');
      maybeOpenTelegramSignInAfterPrepare();
    }
    if (data.status === 'ready' && typeof data.idToken === 'string') {
      await completeSafariHandoff(code, data);
      return false;
    }
    return true;
  } catch (error) {
    if (!safariHandoff || safariHandoff.code !== code) return false;
    if (error && error.code === 'permission-denied') {
      expireSafariHandoff();
      return false;
    }
    return true; // сети нет — попробуем ещё
  }
}

function startHandoffPolling(code) {
  if (!safariHandoff || safariHandoff.code !== code || currentUser || !fbDb) return;
  stopHandoffPolling();
  const token = handoffPollToken;
  const tick = async () => {
    if (token !== handoffPollToken || !safariHandoff || safariHandoff.code !== code || currentUser) return;
    const keepGoing = await checkHandoffOnce(code);
    if (keepGoing && token === handoffPollToken && safariHandoff && safariHandoff.code === code && !currentUser) {
      handoffPollTimer = setTimeout(tick, 1500);
    }
  };
  handoffPollTimer = setTimeout(tick, 250);
}

function pollHandoffNow() {
  if (!safariHandoff || currentUser || !firebaseReady || handoffBusy) return;
  if (!safariHandoff.docReady) {
    if (!handoffPreparing) restoreSafariHandoff();
    return;
  }
  startHandoffPolling(safariHandoff.code);
}

function expireSafariHandoff() {
  clearSafariHandoff();
  if (currentUser) return;
  if (authWizardOpen) {
    setAuthWizardState('expired');
    return;
  }
  showSyncError('Время входа через браузер истекло. Нажмите кнопку ещё раз.');
  setSyncStatus('', '');
  renderSyncUi();
}

async function restoreSafariHandoff() {
  if (!safariHandoff || !fbDb || currentUser) return;
  if (safariHandoff.expiresAt <= Date.now()) {
    clearSafariHandoff();
    if (authWizardOpen) setAuthWizardState('expired');
    else renderSyncUi();
    return;
  }
  const code = safariHandoff.code;
  handoffPreparing = true;
  try {
    const snap = await fbDb.collection('authHandoffs').doc(code).get();
    if (!safariHandoff || safariHandoff.code !== code) return;
    if (!safariHandoff.docReady) {
      safariHandoff.docReady = true;
      updateSafariLinkUi();
      maybeOpenTelegramSignInAfterPrepare();
    }
    const data = snap.exists ? (snap.data() || {}) : null;
    if (!data) {
      clearSafariHandoff();
      handoffPreparing = false;
      if (authWizardOpen) {
        setAuthWizardState('expired');
      } else {
        showSyncError('Ссылка для входа устарела. Вернитесь в «Списки» и нажмите кнопку входа ещё раз.');
        renderSyncUi();
      }
      return;
    }
    handoffPreparing = false;
    if (data.status === 'ready' && typeof data.idToken === 'string') {
      await completeSafariHandoff(code, data);
      return;
    }
    if (authWizardOpen && authWizardState === 'preparing') setAuthWizardState('waiting');
    maybeOpenTelegramSignInAfterPrepare();
    startHandoffPolling(code);
  } catch (error) {
    handoffPreparing = false;
    if (!safariHandoff || safariHandoff.code !== code) return;
    if (error && error.code === 'permission-denied') {
      clearSafariHandoff();
      if (authWizardOpen) {
        setAuthWizardState('expired');
      } else {
        showSyncError('Ссылка для входа устарела. Вернитесь в «Списки» и нажмите кнопку входа ещё раз.');
        renderSyncUi();
      }
      return;
    }
    // Сети нет: при её появлении повторим.
    if (authWizardOpen && authWizardState === 'preparing' && safariHandoff.docReady) setAuthWizardState('waiting');
    maybeOpenTelegramSignInAfterPrepare();
    startHandoffPolling(code);
  }
}

function ensureSafariHandoff() {
  if (!fbDb || !firebaseReady || currentUser || handoffBusy || handoffPreparing) return;
  if (safariHandoff && safariHandoff.expiresAt > Date.now() + 5000) {
    if (safariHandoff.docReady) {
      updateSafariLinkUi();
      if (!handoffPollTimer) startHandoffPolling(safariHandoff.code);
    } else {
      restoreSafariHandoff();
    }
    return;
  }
  if (Date.now() < handoffRetryAfter) return;
  const code = makeHandoffCode();
  const expiresAt = Date.now() + HANDOFF_TTL_MS;
  safariHandoff = { code, expiresAt, docReady: false };
  saveSafariHandoff();
  updateSafariLinkUi();
  handoffPreparing = true;
  const Firestore = window.firebase.firestore;
  fbDb.collection('authHandoffs').doc(code).set({
    status: 'pending',
    createdAt: Firestore.FieldValue.serverTimestamp(),
    expiresAt: Firestore.Timestamp.fromMillis(expiresAt)
  }).then(() => {
    handoffPreparing = false;
    if (!safariHandoff || safariHandoff.code !== code) return;
    safariHandoff.docReady = true;
    handoffRetryAfter = 0;
    updateSafariLinkUi();
    if (syncStatusKind === 'busy') setSyncStatus('', '');
    startHandoffPolling(code);
    if (authWizardOpen && authWizardState === 'preparing') setAuthWizardState('waiting');
    maybeOpenTelegramSignInAfterPrepare();
  }).catch((error) => {
    handoffPreparing = false;
    if (!safariHandoff || safariHandoff.code !== code) return;
    console.warn('Не удалось подготовить вход через браузер:', error && error.code ? error.code : error);
    clearSafariHandoff();
    handoffRetryAfter = Date.now() + 5000;
    if (authWizardOpen) {
      setAuthWizardState('error', 'Не удалось подготовить ссылку для входа. Проверьте интернет и нажмите «Попробовать снова».');
    } else {
      showSyncError('Не удалось подготовить вход через браузер. Проверьте интернет и нажмите кнопку ещё раз.');
      setSyncStatus('', 'error');
    }
    updateSafariLinkUi();
  });
}

// ───────────────────────────── Мастер входа ─────────────────────────────
// Блокирующие экраны: подготовка → ожидание входа в браузере → проверка → вход →
// первая синхронизация → «Готово!». Пока мастер открыт, под ним нельзя ничего нажать.
const AUTH_WIZARD_BUSY_STATES = ['preparing', 'waiting', 'checking', 'signingIn', 'syncing'];

function stopAuthWizardTimers() {
  if (authWizardCountdownTimer) {
    clearInterval(authWizardCountdownTimer);
    authWizardCountdownTimer = null;
  }
  if (authWizardCloseTimer) {
    clearTimeout(authWizardCloseTimer);
    authWizardCloseTimer = null;
  }
}

function updateAuthWizardCountdown() {
  if (!authWizardOpen || authWizardState !== 'waiting' || !els.authWizardCountdown) return;
  if (!safariHandoff) {
    els.authWizardCountdown.textContent = '';
    return;
  }
  const left = Math.max(0, safariHandoff.expiresAt - Date.now());
  if (left <= 0) {
    expireSafariHandoff();
    return;
  }
  const total = Math.ceil(left / 1000);
  const mm = String(Math.floor(total / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  els.authWizardCountdown.textContent = `Код действует ещё ${mm}:${ss}`;
}

function renderAuthWizard() {
  if (!els.authWizard) return;
  const state = authWizardState;
  if (els.authWizardSteps) {
    els.authWizardSteps.innerHTML = telegramActive
      ? '<li>В открывшемся браузере нажмите <strong>«Продолжить с Google»</strong>.</li><li>Выберите аккаунт, с которым вы уже вошли в браузере. Если Google просит пароль, откройте эту страницу в обычном браузере (Chrome, Safari или другой).</li><li>Вернитесь в Telegram — вход завершится сам.</li>'
      : '<li>В браузере нажмите <strong>«Продолжить с Google»</strong>.</li><li>Если Google просит пароль — нажмите вверху справа значок <strong>«Открыть в браузере»</strong> (кружок с компасом).</li><li>Выберите аккаунт и вернитесь в «Списки» — мы проверим всё сами.</li>';
  }
  els.authWizardSpinner.hidden = !AUTH_WIZARD_BUSY_STATES.includes(state);
  els.authWizardSuccess.hidden = state !== 'success';
  els.authWizardSteps.hidden = state !== 'waiting';
  els.authWizardCountdown.hidden = state !== 'waiting';
  els.authWizardChoice.hidden = state !== 'choice';
  els.authWizardError.hidden = state !== 'error';
  els.authWizardError.textContent = state === 'error' ? authWizardError : '';
  els.authWizardPrimary.hidden = true;
  els.authWizardSecondary.hidden = true;
  els.authWizardOpenLink.hidden = true;
  els.authWizardCancel.hidden = true;
  let title = 'Вход';
  let text = '';
  switch (state) {
    case 'preparing':
      title = 'Готовим вход…';
      text = 'Создаём одноразовую защищённую ссылку. Секунду…';
      els.authWizardCancel.hidden = false;
      break;
    case 'waiting': {
      title = 'Вход в браузере';
      text = telegramActive
        ? 'Выберите Google-аккаунт в открывшемся браузере. Затем просто вернитесь в Telegram — вход завершится сам.'
        : 'Выберите Google-аккаунт в открывшемся окне. Затем просто вернитесь в «Списки» — вход завершится сам.';
      const ready = Boolean(safariHandoff && safariHandoff.docReady && safariHandoff.expiresAt > Date.now());
      els.authWizardOpenLink.hidden = !ready;
      if (ready) els.authWizardOpenLink.setAttribute('href', safariHelperUrl(safariHandoff.code));
      els.authWizardSecondary.hidden = false;
      els.authWizardCancel.hidden = false;
      break;
    }
    case 'checking':
      title = 'Проверяем вход…';
      text = 'Получили ответ от Google. Завершаем вход…';
      break;
    case 'signingIn':
      title = 'Входим в аккаунт…';
      text = 'Осталось несколько секунд.';
      break;
    case 'syncing':
      title = 'Загружаем ваши списки…';
      text = 'Это первая синхронизация. Пожалуйста, не закрывайте приложение.';
      break;
    case 'choice':
      title = 'В облаке уже есть списки';
      text = 'Выберите, что сделать с данными на этом устройстве. Это нужно сделать один раз.';
      break;
    case 'success': {
      title = 'Готово!';
      const name = currentUser ? (currentUser.displayName || currentUser.email || 'Google-аккаунт') : 'Google-аккаунт';
      text = `Вы вошли как ${name}. Списки синхронизированы.`;
      els.authWizardPrimary.hidden = false;
      els.authWizardPrimary.textContent = 'Продолжить';
      break;
    }
    case 'expired':
      title = 'Срок кода истёк';
      text = 'Одноразовая ссылка больше не действует. Нажмите «Начать заново» — создадим новую.';
      els.authWizardPrimary.hidden = false;
      els.authWizardPrimary.textContent = 'Начать заново';
      els.authWizardCancel.hidden = false;
      break;
    case 'error':
      title = 'Не удалось войти';
      text = currentUser ? 'Вход выполнен, но синхронизация не завершилась. Проверьте интернет и попробуйте ещё раз.' : 'Попробуйте ещё раз — мы создадим новую ссылку.';
      els.authWizardPrimary.hidden = false;
      els.authWizardPrimary.textContent = currentUser ? 'Повторить синхронизацию' : 'Попробовать снова';
      els.authWizardCancel.hidden = false;
      break;
    default:
      break;
  }
  els.authWizardTitle.textContent = title;
  els.authWizardText.textContent = text;
  els.authWizardCancel.textContent = state === 'expired' || state === 'error' ? 'Закрыть' : 'Отменить';
  if (state === 'waiting') updateAuthWizardCountdown();
}

function setAuthWizardState(state, errorText = '') {
  authWizardError = errorText || '';
  const previous = authWizardState;
  authWizardState = state;
  if (state === 'waiting') {
    if (!authWizardCountdownTimer) authWizardCountdownTimer = setInterval(updateAuthWizardCountdown, 1000);
  } else if (authWizardCountdownTimer) {
    clearInterval(authWizardCountdownTimer);
    authWizardCountdownTimer = null;
  }
  if (state === 'success' && previous !== 'success') {
    if (authWizardCloseTimer) clearTimeout(authWizardCloseTimer);
    authWizardCloseTimer = setTimeout(() => {
      authWizardCloseTimer = null;
      finishAuthWizardSuccess();
    }, 5000);
  } else if (state !== 'success' && authWizardCloseTimer) {
    clearTimeout(authWizardCloseTimer);
    authWizardCloseTimer = null;
  }
  renderAuthWizard();
}

function closeAuthWizard() {
  stopAuthWizardTimers();
  authWizardOpen = false;
  authWizardState = 'idle';
  authWizardError = '';
  if (els.authWizard && els.authWizard.open) els.authWizard.close();
}

function startSafariAuthWizard() {
  if (!fbDb || !firebaseReady || currentUser || authWizardOpen) return;
  authWizardOpen = true;
  authWizardError = '';
  try {
    if (!els.authWizard.open) els.authWizard.showModal();
  } catch (error) {
    if (els.authWizard) els.authWizard.setAttribute('open', '');
  }
  if (safariHandoff && safariHandoff.docReady && safariHandoff.expiresAt > Date.now() + 2000) {
    setAuthWizardState('waiting');
    if (!handoffPollTimer) startHandoffPolling(safariHandoff.code);
  } else {
    setAuthWizardState('preparing');
    ensureSafariHandoff();
  }
}

function restartSafariAuthWizard() {
  if (!fbDb || !firebaseReady || currentUser) return;
  const oldCode = safariHandoff && safariHandoff.code;
  clearSafariHandoff();
  handoffRetryAfter = 0;
  if (oldCode) {
    try { fbDb.collection('authHandoffs').doc(oldCode).delete().catch(() => {}); } catch { /* не критично */ }
  }
  if (!authWizardOpen) {
    startSafariAuthWizard();
    return;
  }
  setAuthWizardState('preparing');
  ensureSafariHandoff();
}

function retryAuthWizard() {
  if (currentUser) {
    setAuthWizardState('syncing');
    startCloudSync(currentUser);
  } else {
    restartSafariAuthWizard();
  }
}

function finishAuthWizardSuccess() {
  if (!authWizardOpen) return;
  const name = currentUser ? (currentUser.displayName || currentUser.email || 'Google-аккаунт') : '';
  closeAuthWizard();
  closeSettingsDialog();
  if (name) showToast(`Вы вошли как ${name}. Списки синхронизированы.`);
}

function canCancelAuthWizard() {
  return authWizardOpen && ['preparing', 'waiting', 'error', 'expired'].includes(authWizardState);
}

function cancelAuthWizard() {
  if (!canCancelAuthWizard()) return;
  const signedIn = Boolean(currentUser);
  const code = safariHandoff && safariHandoff.code;
  closeAuthWizard();
  if (!signedIn) {
    clearSafariHandoff();
    if (code) {
      try { fbDb.collection('authHandoffs').doc(code).delete().catch(() => {}); } catch { /* не критично */ }
    }
    showSyncError('Вход отменён. Можно попробовать снова.');
    setSyncStatus('', '');
    renderSyncUi();
  } else {
    renderSyncUi();
  }
}

function resolveAuthWizardChoice(kind) {
  if (!authWizardOpen || authWizardState !== 'choice' || !pendingSyncChoice || authBusy) return;
  setAuthWizardState('syncing');
  resolveSyncChoice(kind);
}

function renderSyncUi() {
  if (!els.syncSignedOut) return;
  renderSyncLog();
  const signedIn = Boolean(currentUser);
  const iosStandalone = isIOSStandalone();
  const handoffMode = iosStandalone || telegramActive;
  els.syncSignedOut.hidden = signedIn;
  els.syncSignedIn.hidden = !signedIn;
  if (els.syncSignedOutIntro) {
    els.syncSignedOutIntro.textContent = telegramCloudEnabled
      ? 'Внутри Telegram списки уже сохраняются в облаке Telegram. Чтобы они были общими с обычным приложением на iPad, телефоне и компьютере, войдите через Google.'
      : 'Войдите, чтобы покупки, дела и заметки были одинаковыми на iPad, телефоне и компьютере. Без интернета приложение продолжит работать.';
  }
  els.googleSignIn.hidden = handoffMode;
  els.googleSignIn.disabled = authBusy || !firebaseReady;
  els.safariSignInLink.hidden = !handoffMode;
  els.safariHandoffNote.hidden = !iosStandalone;
  if (els.telegramSignInNote) els.telegramSignInNote.hidden = !telegramActive;
  if (!signedIn) {
    if (handoffMode && firebaseReady && authStateSettled && !authBusy && !handoffBusy && !handoffPreparing && !authWizardOpen && Date.now() >= handoffRetryAfter) {
      ensureSafariHandoff();
    }
    updateSafariLinkUi();
    showSyncError(syncErrorText);
    renderSyncStatus();
    renderLastSync();
    return;
  }
  updateSafariLinkUi();
  const name = currentUser.displayName || (currentUser.email ? currentUser.email.split('@')[0] : 'Пользователь');
  const email = currentUser.email || '';
  els.syncAccountName.textContent = name;
  els.syncAccountEmail.textContent = email;
  els.syncAccountEmail.hidden = !email;
  els.syncAvatar.textContent = (name.trim()[0] || '?').toUpperCase();
  const choosing = Boolean(pendingSyncChoice);
  els.syncChoice.hidden = !choosing;
  els.syncActions.hidden = choosing;
  els.syncNow.disabled = authBusy || choosing || syncNowBusy;
  els.syncNow.textContent = syncNowBusy ? 'Синхронизируем…' : 'Синхронизировать';
  els.syncSignOut.disabled = authBusy;
  showSyncError(syncErrorText);
  renderSyncStatus();
  renderLastSync();
}

function docsToRemote(collection, snapshot) {
  const records = [];
  snapshot.forEach((doc) => {
    const data = doc.data() || {};
    if (data.deleted) {
      const updatedAt = Number(data.updatedAt) || 0;
      if (updatedAt > 0) records.push({ id: doc.id, deleted: true, updatedAt });
      return;
    }
    if (typeof data.text !== 'string' || !data.text.trim()) return;
    const updatedAt = Number(data.updatedAt) || 0;
    if (updatedAt <= 0) return;
    const item = { id: doc.id, text: data.text, createdAt: Number(data.createdAt) || 0, updatedAt };
    if (collection !== 'notes') {
      item.done = Boolean(data.done);
      if (item.done && Number.isFinite(data.completedAt)) item.completedAt = data.completedAt;
      if (data.order !== null && data.order !== undefined && Number.isFinite(Number(data.order))) item.order = Number(data.order);
    }
    if (collection === 'tasks') {
      item.due = data.due && typeof data.due.date === 'string'
        ? { date: data.due.date, time: typeof data.due.time === 'string' ? data.due.time : null }
        : null;
    }
    if (collection === 'notes') {
      if (typeof data.title === 'string' && data.title.trim()) item.title = data.title.trim();
      if (typeof data.folder === 'string' && data.folder.trim()) item.folder = data.folder.trim();
    }
    records.push(item);
  });
  return records;
}

function snapshotPrefs(doc) {
  if (!doc.exists) return null;
  const data = doc.data() || {};
  return { calendarPref: data.calendarPref, updatedAt: Number(data.updatedAt) || 0 };
}

async function fetchRemoteSnapshot(uid) {
  const base = fbDb.collection('users').doc(uid);
  const [shopping, tasks, notes, prefsDoc] = await Promise.all([
    base.collection('shopping').get(),
    base.collection('tasks').get(),
    base.collection('notes').get(),
    base.collection('meta').doc('prefs').get()
  ]);
  return {
    shopping: docsToRemote('shopping', shopping),
    tasks: docsToRemote('tasks', tasks),
    notes: docsToRemote('notes', notes),
    prefs: snapshotPrefs(prefsDoc)
  };
}

function adoptLocalState(nextState) {
  suppressSyncSchedule = true;
  try {
    Object.assign(state, nextState);
    saveState();
  } finally {
    suppressSyncSchedule = false;
  }
  if (telegramCloudEnabled && !telegramCloudBusy) scheduleTelegramCloudSync(150);
  freshIds.clear();
  renderAll();
  scheduleTelegramReminderSync(300);
}

async function writePushes(uid, pushes) {
  if (!pushes.length) return;
  if (!fbDb || !currentUser || currentUser.uid !== uid) return;
  const base = fbDb.collection('users').doc(uid);
  const operations = pushes.map((push) => {
    if (push.collection === 'meta') return base.collection('meta').doc('prefs').set(push.data);
    return base.collection(push.collection).doc(push.id).set(push.data);
  });
  const results = await Promise.allSettled(operations);
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
}

function buildStateFromRemote(remote) {
  const next = {};
  for (const col of SYNC_COLLECTIONS) {
    next[col] = (remote[col] || [])
      .filter((doc) => doc && !doc.deleted && typeof doc.text === 'string' && doc.text.trim())
      .map((doc) => remoteToLocal(col, doc))
      .sort((a, b) => Number(Boolean(a.done)) - Number(Boolean(b.done)) || compareItemOrder(a, b));
  }
  const remotePref = remote.prefs && ['auto', 'google', 'apple'].includes(remote.prefs.calendarPref)
    ? remote.prefs.calendarPref : state.calendarPref;
  next.calendarPref = remotePref;
  return next;
}

function detachSyncListeners() {
  for (const unsubscribe of syncUnsubs) {
    try { unsubscribe(); } catch { /* слушатель уже отписан */ }
  }
  syncUnsubs = [];
  syncListenersReady = false;
  remoteCache = emptyRemoteSnapshot();
  remoteReady = new Set();
  pendingSyncChoice = null;
  if (syncFlushTimer) {
    clearTimeout(syncFlushTimer);
    syncFlushTimer = null;
  }
  syncFlushQueued = false;
}

function attachSyncListeners(uid, generation) {
  detachSyncListeners();
  const base = fbDb.collection('users').doc(uid);
  const mark = (key) => {
    if (generation !== syncGeneration) return;
    remoteReady.add(key);
    if (remoteReady.size === 4) {
      syncListenersReady = true;
      scheduleCloudFlush(0);
    }
  };
  const fail = (error) => {
    if (generation !== syncGeneration) return;
    console.warn('Синхронизация: ошибка слушателя', error && error.code ? error.code : error);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setSyncStatus('Нет сети — изменения сохранятся на устройстве и отправятся позже.', 'busy');
    } else {
      setSyncStatus('Не удалось синхронизироваться. Нажмите «Синхронизировать».', 'error');
      showSyncError(friendlySyncError(error));
    }
  };
  for (const col of SYNC_COLLECTIONS) {
    syncUnsubs.push(base.collection(col).onSnapshot((snapshot) => {
      if (generation !== syncGeneration) return;
      remoteCache[col] = docsToRemote(col, snapshot);
      mark(col);
    }, fail));
  }
  syncUnsubs.push(base.collection('meta').doc('prefs').onSnapshot((doc) => {
    if (generation !== syncGeneration) return;
    remoteCache.prefs = snapshotPrefs(doc);
    mark('prefs');
  }, fail));
}

function scheduleCloudFlush(delay = 30) {
  if (!currentUser || !fbDb || pendingSyncChoice || !syncListenersReady) return;
  if (syncFlushTimer) clearTimeout(syncFlushTimer);
  syncFlushTimer = setTimeout(() => {
    syncFlushTimer = null;
    flushCloud();
  }, delay);
}

async function flushCloud() {
  if (!currentUser || !fbDb || pendingSyncChoice || !syncListenersReady) return;
  if (syncFlushing) {
    syncFlushQueued = true;
    return;
  }
  const generation = syncGeneration;
  const uid = currentUser.uid;
  syncFlushing = true;
  setSyncStatus('Синхронизируем изменения…', 'busy');
  try {
    const snapshot = {
      shopping: remoteCache.shopping,
      tasks: remoteCache.tasks,
      notes: remoteCache.notes,
      prefs: remoteCache.prefs
    };
    const result = reconcile(state, snapshot, { now: Date.now() });
    if (generation !== syncGeneration) return;
    if (JSON.stringify(result.state) !== JSON.stringify(state)) adoptLocalState(result.state);
    if (result.pushes.length) await writePushes(uid, result.pushes);
    if (generation !== syncGeneration) return;
    setSyncStatus(`Синхронизировано в ${formatClock(Date.now())}`, 'ok');
    markSyncSuccess(syncStatusText);
    showSyncError('');
  } catch (error) {
    if (generation === syncGeneration) {
      console.warn('Синхронизация не удалась:', error && error.code ? error.code : error);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setSyncStatus('Нет сети — изменения сохранятся на устройстве и отправятся позже.', 'busy');
      } else {
        setSyncStatus('Не удалось синхронизировать. Проверьте интернет и нажмите «Синхронизировать».', 'error');
        showSyncError(friendlySyncError(error));
      }
      recordSyncEvent(
        typeof navigator !== 'undefined' && navigator.onLine === false
          ? 'Нет сети — изменения ждут подключения.'
          : `Ошибка синхронизации: ${friendlySyncError(error)}${error && error.code ? ` (${error.code})` : ''}`,
        'error'
      );
    }
  } finally {
    syncFlushing = false;
    if (syncFlushQueued) {
      syncFlushQueued = false;
      scheduleCloudFlush(0);
    }
  }
}

async function applySyncChoice(kind) {
  const choice = pendingSyncChoice;
  if (!choice) return;
  const { remote, uid, generation } = choice;
  pendingSyncChoice = null;
  telegramCloudHold = true;
  cancelTelegramCloudTimer();
  showSyncError('');
  setSyncStatus('Синхронизируем списки…', 'busy');
  renderSyncUi();
  try {
    if (kind === 'cloud') {
      const next = { ...state, ...buildStateFromRemote(remote), sync: syncMetaFromRemote(remote) };
      adoptLocalState(next);
    } else if (kind === 'local') {
      makeLocalAuthoritative(state, remote, Date.now());
      const result = reconcile(state, remote, { now: Date.now() });
      adoptLocalState(result.state);
      await writePushes(uid, result.pushes);
    } else {
      const result = reconcile(state, remote, { now: Date.now() });
      adoptLocalState(result.state);
      await writePushes(uid, result.pushes);
    }
    // Явный выбор «Взять из облака» / «Загрузить с устройства» применяем и к облаку Telegram,
    // иначе старая копия оттуда могла бы вернуть прежние записи при следующей сверке.
    if (kind === 'cloud' || kind === 'local') {
      await overwriteTelegramCloudWithState();
    }
    if (generation !== syncGeneration || !currentUser || currentUser.uid !== uid) return;
    attachSyncListeners(uid, generation);
    if (kind === 'cloud') setSyncStatus(`Данные взяты из облака в ${formatClock(Date.now())}`, 'ok');
    else if (kind === 'local') setSyncStatus(`Данные этого устройства загружены в облако в ${formatClock(Date.now())}`, 'ok');
    else setSyncStatus(`Списки объединены и синхронизированы в ${formatClock(Date.now())}`, 'ok');
    markSyncSuccess(syncStatusText);
    showSyncError('');
    if (authWizardOpen) setAuthWizardState('success');
  } catch (error) {
    if (generation === syncGeneration) {
      console.warn('Не удалось завершить первичную синхронизацию:', error && error.code ? error.code : error);
      attachSyncListeners(uid, generation);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setSyncStatus('Нет сети — изменения сохранятся на устройстве и отправятся позже.', 'busy');
      } else {
        setSyncStatus('Не удалось синхронизировать. Проверьте интернет и нажмите «Синхронизировать».', 'error');
        showSyncError(friendlySyncError(error));
      }
      recordSyncEvent(
        `Не удалось завершить первичную синхронизацию: ${friendlySyncError(error)}${error && error.code ? ` (${error.code})` : ''}`,
        'error'
      );
      if (authWizardOpen) setAuthWizardState('error', friendlySyncError(error));
    }
  } finally {
    telegramCloudHold = false;
    scheduleTelegramCloudSync(300);
    renderSyncUi();
  }
}

async function resolveSyncChoice(kind) {
  if (!pendingSyncChoice || authBusy) return;
  authBusy = true;
  renderSyncUi();
  try {
    telegramCloudHold = true;
    cancelTelegramCloudTimer();
    await applySyncChoice(kind);
  } finally {
    telegramCloudHold = false;
    scheduleTelegramCloudSync(300);
    authBusy = false;
    renderSyncUi();
  }
}

async function startCloudSync(user) {
  const generation = ++syncGeneration;
  detachSyncListeners();
  authBusy = false;
  showSyncError('');
  setSyncStatus('Подключаемся к облаку…', 'busy');
  renderSyncUi();
  try {
    const remote = await fetchRemoteSnapshot(user.uid);
    if (generation !== syncGeneration || !currentUser || currentUser.uid !== user.uid) return;
    const choice = { remote, uid: user.uid, generation };
    if (countRemoteItems(remote) > 0 && countLocalItems() > 0) {
      pendingSyncChoice = choice;
      setSyncStatus('В облаке уже есть списки — выберите, что с ними сделать.', '');
      recordSyncEvent('В облаке уже есть списки — нужен выбор', 'info');
      renderSyncUi();
      if (authWizardOpen) setAuthWizardState('choice');
      return;
    }
    // Нет конфликта (одна из сторон пуста) — сразу объединяем без вопроса.
    pendingSyncChoice = choice;
    await applySyncChoice('merge');
  } catch (error) {
    if (generation !== syncGeneration) return;
    console.warn('Не удалось прочитать облако:', error && error.code ? error.code : error);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setSyncStatus('Нет сети — списки пока на этом устройстве. Синхронизация начнётся, когда появится интернет.', 'busy');
      attachSyncListeners(user.uid, generation);
    } else {
      setSyncStatus('Не удалось связаться с облаком. Проверьте интернет и нажмите «Синхронизировать».', 'error');
      showSyncError(friendlySyncError(error));
    }
    recordSyncEvent(
      typeof navigator !== 'undefined' && navigator.onLine === false
        ? 'Нет сети — не удалось прочитать облако.'
        : `Не удалось прочитать облако: ${friendlySyncError(error)}${error && error.code ? ` (${error.code})` : ''}`,
      'error'
    );
    if (authWizardOpen) setAuthWizardState('error', friendlySyncError(error));
  }
}

async function syncNow() {
  if (!currentUser || !fbDb || authBusy || pendingSyncChoice || syncNowBusy) return;
  const uid = currentUser.uid;
  const generation = syncGeneration;
  syncNowBusy = true;
  showSyncError('');
  setSyncStatus('Проверяем облако…', 'busy');
  recordSyncEvent('Ручная синхронизация: проверяем облако…', 'info');
  renderSyncUi();
  try {
    if (!syncUnsubs.length) {
      setSyncStatus('Подключаемся к облаку…', 'busy');
      attachSyncListeners(uid, generation);
      return;
    }
    const remote = await fetchRemoteSnapshot(uid);
    if (generation !== syncGeneration) return;
    remoteCache = remote;
    remoteReady = new Set([...SYNC_COLLECTIONS, 'prefs']);
    syncListenersReady = true;
    setSyncStatus('Сверяем изменения…', 'busy');
    await flushCloud();
  } catch (error) {
    if (generation !== syncGeneration) return;
    console.warn('Синхронизация не удалась:', error && error.code ? error.code : error);
    setSyncStatus('Не удалось синхронизировать. Проверьте интернет и попробуйте ещё раз.', 'error');
    showSyncError(friendlySyncError(error));
    recordSyncEvent(`Не удалось синхронизировать: ${friendlySyncError(error)}${error && error.code ? ` (${error.code})` : ''}`, 'error');
  } finally {
    syncNowBusy = false;
    renderSyncUi();
  }
}

function handleAuthStateChanged(user) {
  const initial = !authStateSettled;
  authStateSettled = true;
  if (user) {
    if (safariHandoff) clearSafariHandoff();
    if (currentUser && currentUser.uid === user.uid) {
      currentUser = user;
      renderSyncUi();
      return;
    }
    currentUser = user;
    if (authWizardOpen) setAuthWizardState('syncing');
    renderSyncUi();
    startCloudSync(user);
    startSharedLists(user);
  } else {
    const hadStoredHandoff = Boolean(safariHandoff);
    syncGeneration++;
    detachSyncListeners();
    currentUser = null;
    authBusy = false;
    syncNowBusy = false;
    stopSharedLists();
    if (!initial) {
      lastSyncAt = 0;
      saveLastSyncAt(0);
    }
    syncStatusText = '';
    syncStatusKind = '';
    showSyncError('');
    renderSyncUi();
    renderAll();
    if (els.sharedDialog && els.sharedDialog.open) renderSharedDialog();
    if (initial && hadStoredHandoff) {
      if (isIOSStandalone() || telegramActive) startSafariAuthWizard();
      else restoreSafariHandoff();
    } else if (initial) {
      maybeShowPendingSharedInviteDialog();
    }
  }
}

async function signInWithGoogle() {
  if (!fbAuth || authBusy || !window.firebase) return;
  authBusy = true;
  showSyncError('');
  renderSyncUi();
  try {
    const provider = new window.firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try {
      await fbAuth.signInWithPopup(provider);
    } catch (error) {
      if (error && ['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(error.code)) {
        await fbAuth.signInWithRedirect(provider);
        return;
      }
      throw error;
    }
  } catch (error) {
    if (!['auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/redirect-cancelled-by-user'].includes(error && error.code)) {
      console.warn('Вход через Google не удался:', error && error.code ? error.code : error);
    }
    showSyncError(friendlyAuthError(error));
    setSyncStatus('Войти не удалось', 'error');
  } finally {
    authBusy = false;
    renderSyncUi();
  }
}

async function signOutFromSync() {
  if (!fbAuth || authBusy) return;
  clearSafariHandoff();
  authBusy = true;
  renderSyncUi();
  showSyncError('');
  try {
    await fbAuth.signOut();
  } catch (error) {
    console.warn('Не удалось выйти:', error && error.code ? error.code : error);
    showSyncError('Не удалось выйти из аккаунта. Попробуйте ещё раз.');
    authBusy = false;
    renderSyncUi();
  }
}

function initFirebase() {
  try {
    if (!window.firebase || typeof window.firebase.initializeApp !== 'function') {
      throw new Error('Firebase SDK не загрузился');
    }
    if (!window.firebase.apps.length) window.firebase.initializeApp(FIREBASE_CONFIG);
    fbAuth = window.firebase.auth();
    fbDb = window.firebase.firestore();
    firebaseReady = true;
    fbAuth.onAuthStateChanged(handleAuthStateChanged);
    fbAuth.getRedirectResult().catch((error) => {
      if (error && !['auth/no-auth-event', 'auth/redirect-cancelled-by-user'].includes(error.code)) {
        showSyncError(friendlyAuthError(error));
      }
    });
  } catch (error) {
    firebaseReady = false;
    console.warn('Firebase не инициализирован:', error && error.message ? error.message : error);
    showSyncError('Синхронизация сейчас недоступна: не удалось загрузить Firebase. Проверьте интернет и обновите страницу.');
  }
  renderSyncUi();
}

// ───────────────────────────── Общие списки покупок ─────────────────────────────
// Общий список — отдельная коллекция sharedLists/{id} с пунктами items/{id}.
// У каждого участника в его личном дереве есть «закладка» users/{uid}/shared/{id};
// правила Firestore пускают к списку только при наличии закладки. Приглашение —
// случайный ключ в sharedLists/{id}/invites/{token}, ссылка ведёт на ?join=…&key=….

let sharedStore = emptySharedStore();
let sharedGeneration = 0;
let sharedPointerUnsub = null;
let sharedListListeners = new Map();
let sharedListFlushTimers = new Map();
let sharedListFlushing = new Set();
let sharedListFlushQueued = new Set();
let sharedPointersReady = false;
let sharedSyncError = '';
let sharedDeniedIds = new Set();
let pendingSharedInvite = loadPendingSharedInvite();
let pendingSharedInviteBusy = false;
let sharedDialogView = 'home';
let sharedDialogListId = '';
let sharedDialogInvites = [];
let sharedDialogInvitesLoading = false;
let sharedDialogBusy = false;
let sharedDialogErrorText = '';
let sharedDialogInfo = '';
let sharedDialogConfirm = null;
let sharedDialogNameDraft = '';
let sharedDialogLoadSeq = 0;
let sharedKeepPendingWhenClosing = false;

function sharedStorageKey(uid) {
  return `${SHARED_STORAGE_PREFIX}${uid}`;
}

function loadPendingSharedInvite() {
  try {
    const raw = JSON.parse(localStorage.getItem(PENDING_SHARED_INVITE_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return null;
    const listId = String(raw.listId || '');
    const token = String(raw.token || '');
    if (!SHARED_LIST_ID_RE.test(listId) || !SHARED_INVITE_TOKEN_RE.test(token)) return null;
    const at = Number(raw.at) || Date.now();
    if (Date.now() - at > 30 * 24 * 60 * 60 * 1000) return null;
    return { listId, token, at };
  } catch {
    return null;
  }
}

function savePendingSharedInvite() {
  try {
    if (pendingSharedInvite) localStorage.setItem(PENDING_SHARED_INVITE_KEY, JSON.stringify(pendingSharedInvite));
    else localStorage.removeItem(PENDING_SHARED_INVITE_KEY);
  } catch { /* localStorage недоступен */ }
}

function setPendingSharedInvite(invite) {
  pendingSharedInvite = invite ? { listId: invite.listId, token: invite.token, at: Date.now() } : null;
  savePendingSharedInvite();
}

function clearPendingSharedInvite() {
  pendingSharedInvite = null;
  savePendingSharedInvite();
}

/** Забирает ?join=…&key=… из адреса в память/хранилище и очищает строку адреса. */
function capturePendingSharedInviteFromLocation() {
  const found = parseSharedInviteFromLocation(location.href);
  if (!found) return;
  setPendingSharedInvite(found);
  try {
    const url = new URL(location.href);
    url.searchParams.delete('join');
    url.searchParams.delete('key');
    history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  } catch { /* история недоступна — не страшно */ }
}

function loadSharedStoreForUid(uid) {
  try {
    return normalizeSharedStore(JSON.parse(localStorage.getItem(sharedStorageKey(uid)) || 'null'));
  } catch {
    return emptySharedStore();
  }
}

function saveSharedStore() {
  if (!currentUser) return;
  const lists = {};
  for (const [id, list] of Object.entries(sharedStore.lists)) {
    lists[id] = { meta: list.meta, role: list.role, items: list.items, sync: list.sync, members: list.members };
  }
  const activeListId = sharedStore.activeListId && lists[sharedStore.activeListId] ? sharedStore.activeListId : '';
  sharedStore.activeListId = activeListId;
  try {
    localStorage.setItem(sharedStorageKey(currentUser.uid), JSON.stringify({ version: 1, activeListId, lists }));
  } catch { /* localStorage недоступен */ }
}

function sharedMemberNameFor(user) {
  const raw = user ? (user.displayName || (user.email ? user.email.split('@')[0] : '')) : '';
  return cleanSharedMemberName(raw) || 'Участник';
}

function sharedActionError(error, fallback = 'Не получилось связаться с облаком. Проверьте интернет и попробуйте ещё раз.') {
  const code = error && error.code;
  if (code === 'permission-denied') return 'Нет доступа. Возможно, ссылка-приглашение устарела или вас исключили из списка.';
  if (code === 'unavailable' || code === 'failed-precondition') return 'Нет связи с облаком. Попробуйте, когда появится интернет.';
  if (code === 'unauthenticated') return 'Нужно снова войти через Google.';
  return fallback;
}

function markSharedShoppingItemChanged(listId, itemId, now = Date.now()) {
  const list = sharedStore.lists[listId];
  if (!list) return;
  const pseudo = sharedListSyncState(list);
  markItemChanged(pseudo, 'shopping', itemId, now);
  list.sync = pseudo.sync;
}

function markSharedShoppingItemDeleted(listId, itemId, now = Date.now()) {
  const list = sharedStore.lists[listId];
  if (!list) return;
  const pseudo = sharedListSyncState(list);
  markItemDeleted(pseudo, 'shopping', itemId, now);
  list.sync = pseudo.sync;
}

function detachSharedList(id) {
  const entry = sharedListListeners.get(id);
  if (entry) {
    sharedListListeners.delete(id);
    for (const unsubscribe of entry.unsubs) {
      try { unsubscribe(); } catch { /* слушатель уже отписан */ }
    }
  }
  const timer = sharedListFlushTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    sharedListFlushTimers.delete(id);
  }
  sharedListFlushQueued.delete(id);
}

function scheduleSharedFlush(id, delay = 40) {
  if (!currentUser || !fbDb || !sharedStore.lists[id]) return;
  const previous = sharedListFlushTimers.get(id);
  if (previous) clearTimeout(previous);
  const generation = sharedGeneration;
  const timer = setTimeout(() => {
    sharedListFlushTimers.delete(id);
    if (generation !== sharedGeneration) return;
    flushSharedList(id, generation).catch((error) => {
      console.warn('Не удалось сохранить общий список:', error && error.code ? error.code : error);
    });
  }, Math.max(0, delay));
  sharedListFlushTimers.set(id, timer);
}

async function flushSharedList(id, generation = sharedGeneration, { render = false } = {}) {
  if (!currentUser || !fbDb) return;
  const list = sharedStore.lists[id];
  if (!list) return;
  const result = reconcileSharedList(list, list.remoteItems || [], Date.now());
  if (result.needSave) {
    list.items = result.items;
    list.sync = result.sync;
    saveSharedStore();
    if (render && generation === sharedGeneration) renderAll();
  }
  if (!result.pushes.length) return;
  if (sharedListFlushing.has(id)) {
    sharedListFlushQueued.add(id);
    return;
  }
  sharedListFlushing.add(id);
  try {
    const itemsRef = fbDb.collection('sharedLists').doc(id).collection('items');
    const results = await Promise.allSettled(result.pushes.map((push) => itemsRef.doc(push.id).set(push.data)));
    const failed = results.find((entry) => entry.status === 'rejected');
    if (failed) throw failed.reason;
    list.syncError = '';
  } catch (error) {
    if (generation !== sharedGeneration) return;
    console.warn('Не удалось сохранить общий список:', error && error.code ? error.code : error);
    if (error && error.code === 'permission-denied') {
      sharedDeniedIds.add(id);
      removeSharedListLocal(id);
      return;
    }
    list.syncError = sharedActionError(error);
    if (els.sharedDialog.open && sharedDialogListId === id) {
      sharedDialogErrorText = list.syncError;
      renderSharedDialog();
    }
  } finally {
    sharedListFlushing.delete(id);
    if (sharedListFlushQueued.has(id)) {
      sharedListFlushQueued.delete(id);
      scheduleSharedFlush(id, 0);
    }
  }
}

function removeSharedListLocal(id) {
  const list = sharedStore.lists[id];
  if (!list) return;
  const wasActive = sharedStore.activeListId === id;
  detachSharedList(id);
  delete sharedStore.lists[id];
  if (wasActive) sharedStore.activeListId = '';
  if (wasActive && (listening || recognizer)) cancelDictation({ silent: true });
  saveSharedStore();
  renderAll();
  if (els.sharedDialog.open) {
    if (sharedDialogListId === id) {
      sharedDialogLoadSeq++;
      sharedDialogView = 'home';
      sharedDialogListId = '';
      sharedDialogInvites = [];
      sharedDialogInvitesLoading = false;
      sharedDialogConfirm = null;
      sharedDialogBusy = false;
      sharedDialogErrorText = '';
      sharedDialogInfo = '';
    }
    renderSharedDialog();
  }
  if (wasActive) showToast('Общий список больше недоступен. Открыт личный список покупок.', { duration: 6000 });
}

function handleSharedListenerError(id, error, generation) {
  if (generation !== sharedGeneration) return;
  console.warn('Общий список: ошибка чтения', error && error.code ? error.code : error);
  if (error && error.code === 'permission-denied') {
    sharedDeniedIds.add(id);
    removeSharedListLocal(id);
    return;
  }
  const list = sharedStore.lists[id];
  if (list) list.syncError = sharedActionError(error);
}

function attachSharedListListeners(id, generation) {
  if (!fbDb || !currentUser || sharedListListeners.has(id)) return;
  const entry = { unsubs: [] };
  sharedListListeners.set(id, entry);
  const listRef = fbDb.collection('sharedLists').doc(id);
  const active = () => generation === sharedGeneration && sharedListListeners.get(id) === entry && sharedStore.lists[id];
  entry.unsubs.push(listRef.onSnapshot((snapshot) => {
    if (!active()) return;
    const list = sharedStore.lists[id];
    if (!snapshot.exists || snapshot.data().deleted === true) {
      removeSharedListLocal(id);
      return;
    }
    const meta = sharedListMetaFromDoc(id, snapshot.data());
    const changed = JSON.stringify(meta) !== JSON.stringify(list.meta);
    list.meta = meta;
    if (!changed) return;
    saveSharedStore();
    renderAll();
    if (els.sharedDialog.open) renderSharedDialog();
  }, (error) => {
    if (generation !== sharedGeneration) return;
    handleSharedListenerError(id, error, generation);
  }));
  entry.unsubs.push(listRef.collection('members').onSnapshot((snapshot) => {
    if (!active()) return;
    const list = sharedStore.lists[id];
    list.members = snapshot.docs.map((doc) => sharedMemberFromDoc(doc.id, doc.data()));
    saveSharedStore();
    if (els.sharedDialog.open && sharedDialogView === 'invite' && sharedDialogListId === id) renderSharedDialog();
  }, (error) => {
    if (generation !== sharedGeneration) return;
    handleSharedListenerError(id, error, generation);
  }));
  entry.unsubs.push(listRef.collection('items').onSnapshot((snapshot) => {
    if (!active()) return;
    const list = sharedStore.lists[id];
    list.remoteItems = docsToRemote('shopping', snapshot);
    flushSharedList(id, generation, { render: true }).catch((error) => {
      console.warn('Не удалось сверить общий список:', error && error.code ? error.code : error);
    });
  }, (error) => {
    if (generation !== sharedGeneration) return;
    handleSharedListenerError(id, error, generation);
  }));
}

function ensureSharedListRuntime(id, pointer, metaOverride = null) {
  let list = sharedStore.lists[id];
  if (!list) {
    const meta = metaOverride
      ? sharedListMetaFromDoc(id, metaOverride)
      : { id, name: 'Общий список', ownerUid: pointer.ownerUid || '', createdAt: 0, updatedAt: 0 };
    list = { meta, role: pointer.role, items: [], sync: createSyncMeta(), members: [] };
    sharedStore.lists[id] = list;
  } else {
    list.role = pointer.role;
    if (metaOverride) list.meta = sharedListMetaFromDoc(id, metaOverride);
    else if (list.meta && !list.meta.ownerUid) list.meta.ownerUid = pointer.ownerUid || '';
  }
  attachSharedListListeners(id, sharedGeneration);
  return list;
}

function applySharedPointers(pointers, generation) {
  if (generation !== sharedGeneration) return;
  const byId = new Map(pointers.map((pointer) => [pointer.id, pointer]));
  for (const id of [...Object.keys(sharedStore.lists)]) {
    if (!byId.has(id)) detachSharedList(id);
    if (!byId.has(id)) delete sharedStore.lists[id];
  }
  for (const id of [...sharedDeniedIds]) {
    if (!byId.has(id)) sharedDeniedIds.delete(id);
  }
  for (const pointer of pointers) {
    if (sharedDeniedIds.has(pointer.id)) continue;
    ensureSharedListRuntime(pointer.id, pointer);
  }
  if (sharedStore.activeListId && !sharedStore.lists[sharedStore.activeListId]) {
    sharedStore.activeListId = '';
    if (listening || recognizer) cancelDictation({ silent: true });
  }
  saveSharedStore();
  renderAll();
  if (els.sharedDialog.open) renderSharedDialog();
}

function startSharedLists(user) {
  if (!fbDb || !user) return;
  const keepJoinView = sharedDialogView === 'join' && Boolean(pendingSharedInvite);
  stopSharedLists();
  if (keepJoinView) sharedDialogView = 'join';
  sharedStore = loadSharedStoreForUid(user.uid);
  sharedPointersReady = false;
  sharedSyncError = '';
  sharedDeniedIds = new Set();
  const generation = sharedGeneration;
  sharedPointerUnsub = fbDb.collection('users').doc(user.uid).collection('shared').onSnapshot((snapshot) => {
    if (generation !== sharedGeneration) return;
    sharedPointersReady = true;
    sharedSyncError = '';
    const pointers = snapshot.docs.map((doc) => sharedPointerFromDoc(doc.id, doc.data()));
    applySharedPointers(pointers, generation);
  }, (error) => {
    if (generation !== sharedGeneration) return;
    sharedPointersReady = true;
    sharedSyncError = sharedActionError(error, 'Не удалось загрузить общие списки. Проверьте интернет и попробуйте ещё раз.');
    console.warn('Общие списки недоступны:', error && error.code ? error.code : error);
    renderAll();
    if (els.sharedDialog.open) renderSharedDialog();
  });
  renderAll();
  if (els.sharedDialog.open) renderSharedDialog();
  if (pendingSharedInvite) acceptPendingSharedInvite();
}

function stopSharedLists() {
  sharedGeneration++;
  if (sharedPointerUnsub) {
    try { sharedPointerUnsub(); } catch { /* уже отписан */ }
    sharedPointerUnsub = null;
  }
  for (const id of [...sharedListListeners.keys()]) detachSharedList(id);
  for (const timer of sharedListFlushTimers.values()) clearTimeout(timer);
  sharedListFlushTimers.clear();
  sharedListFlushing.clear();
  sharedListFlushQueued.clear();
  sharedStore = emptySharedStore();
  sharedPointersReady = false;
  sharedSyncError = '';
  sharedDeniedIds = new Set();
  pendingSharedInviteBusy = false;
  sharedDialogInvites = [];
  sharedDialogInvitesLoading = false;
  sharedDialogConfirm = null;
  sharedDialogListId = '';
  sharedDialogView = 'home';
  sharedDialogBusy = false;
  sharedDialogErrorText = '';
  sharedDialogInfo = '';
  sharedDialogNameDraft = '';
  sharedKeepPendingWhenClosing = false;
  sharedDialogLoadSeq++;
}

function switchShoppingList(listId) {
  if (listId === 'personal') {
    if (!sharedStore.activeListId) return;
    if (listening || recognizer) cancelDictation({ silent: true });
    sharedStore.activeListId = '';
    saveSharedStore();
    renderAll();
    setStatus('Открыт личный список покупок.', '');
    return;
  }
  const list = sharedStore.lists[listId];
  if (!list || sharedStore.activeListId === listId) return;
  if (listening || recognizer) cancelDictation({ silent: true });
  sharedStore.activeListId = listId;
  saveSharedStore();
  renderAll();
  setStatus(`Открыт общий список «${list.meta.name}». Изменения видят все участники.`, 'good');
}

function renderShoppingListsBar() {
  const bar = els.shoppingListsBar;
  if (!bar) return;
  if (state.activeTab !== 'shopping') {
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }
  bar.hidden = false;
  const fragment = document.createDocumentFragment();
  const activeShared = activeSharedShoppingList();
  const addChip = (listId, label, shared) => {
    const button = document.createElement('button');
    button.type = 'button';
    const active = shared ? Boolean(activeShared && activeShared.meta.id === listId) : !activeShared;
    button.className = `shopping-list-chip${active ? ' is-active' : ''}${shared ? ' is-shared' : ''}`;
    button.dataset.listId = listId;
    button.setAttribute('aria-pressed', String(active));
    button.textContent = label;
    button.title = shared ? `Общий список: ${label}` : 'Личный список покупок';
    button.addEventListener('click', () => switchShoppingList(listId));
    fragment.append(button);
  };
  addChip('personal', 'Мой список', false);
  if (currentUser) {
    const lists = Object.values(sharedStore.lists).sort((a, b) => String(a.meta.name).localeCompare(String(b.meta.name), 'ru-RU'));
    for (const list of lists) addChip(list.meta.id, list.meta.name || 'Общий список', true);
  }
  const manage = document.createElement('button');
  manage.type = 'button';
  manage.id = 'openSharedListsBtn';
  manage.className = 'shopping-list-manage';
  manage.textContent = 'Общие списки';
  manage.title = 'Создать общий список, пригласить участников или открыть настройки';
  manage.addEventListener('click', () => openSharedDialog('home'));
  fragment.append(manage);
  bar.replaceChildren(fragment);
}

function maybeShowPendingSharedInviteDialog() {
  if (!pendingSharedInvite || currentUser || sharedDialog.open || authWizardOpen || !authStateSettled) return;
  openSharedDialog('join');
}

function makeSharedInviteToken() {
  return makeHandoffCode();
}

async function acceptPendingSharedInvite() {
  if (!pendingSharedInvite || pendingSharedInviteBusy || !currentUser || !fbDb || !firebaseReady) return;
  pendingSharedInviteBusy = true;
  const invite = pendingSharedInvite;
  const uid = currentUser.uid;
  try {
    const listRef = fbDb.collection('sharedLists').doc(invite.listId);
    const pointerRef = fbDb.collection('users').doc(uid).collection('shared').doc(invite.listId);
    const pointerSnap = await pointerRef.get();
    if (pointerSnap.exists) {
      clearPendingSharedInvite();
      const pointer = sharedPointerFromDoc(invite.listId, pointerSnap.data());
      let existingMeta = null;
      try {
        const listSnap = await listRef.get();
        if (listSnap.exists && listSnap.data().deleted !== true) existingMeta = sharedListMetaFromDoc(invite.listId, listSnap.data());
      } catch { /* список мог быть уже закрыт */ }
      ensureSharedListRuntime(invite.listId, pointer, existingMeta);
      sharedStore.activeListId = invite.listId;
      saveSharedStore();
      renderAll();
      if (sharedDialog.open) closeSharedDialog();
      showToast('Этот общий список уже открыт.');
      return;
    }
    const inviteSnap = await listRef.collection('invites').doc(invite.token).get();
    if (!inviteSnap.exists) {
      clearPendingSharedInvite();
      throw Object.assign(new Error('invite-missing'), { code: 'permission-denied' });
    }
    const invitation = sharedInviteFromDoc(invite.token, inviteSnap.data());
    if (!isSharedInviteActive(invitation, Date.now()) || !invitation.ownerUid) {
      clearPendingSharedInvite();
      throw Object.assign(new Error('invite-expired'), { code: 'permission-denied' });
    }
    const now = Date.now();
    const memberName = sharedMemberNameFor(currentUser);
    await pointerRef.set({ ownerUid: invitation.ownerUid, role: 'member', joinedAt: now, invite: invite.token });
    let memberError = null;
    try {
      await listRef.collection('members').doc(uid).set({ uid, ownerUid: invitation.ownerUid, role: 'member', name: memberName, joinedAt: now });
    } catch (error) {
      memberError = error;
      console.warn('Не удалось записать имя участника общего списка:', error && error.code ? error.code : error);
    }
    ensureSharedListRuntime(invite.listId, { id: invite.listId, ownerUid: invitation.ownerUid, role: 'member', joinedAt: now });
    sharedStore.activeListId = invite.listId;
    saveSharedStore();
    clearPendingSharedInvite();
    if (authWizardOpen && authWizardState === 'success') finishAuthWizardSuccess();
    renderAll();
    if (sharedDialog.open) closeSharedDialog();
    showToast('Вы присоединились к общему списку. Он открыт во вкладке «Покупки».', { duration: 5000 });
    if (memberError) console.warn('Общий список работает, но участник не появился в составе до повторной синхронизации.');
  } catch (error) {
    console.warn('Не удалось принять приглашение:', error && error.code ? error.code : error);
    const wasDenied = error && error.code === 'permission-denied';
    const message = wasDenied
      ? 'Ссылка-приглашение устарела или отозвана. Попросите прислать новую.'
      : sharedActionError(error, 'Не удалось присоединиться к общему списку. Проверьте интернет и попробуйте ещё раз.');
    if (wasDenied) clearPendingSharedInvite();
    sharedDialogErrorText = message;
    if (sharedDialog.open) renderSharedDialog();
    else showToast(message, { duration: 8000 });
  } finally {
    pendingSharedInviteBusy = false;
  }
}

function setSharedDialogError(message) {
  sharedDialogErrorText = message || '';
  if (!els.sharedDialogError) return;
  els.sharedDialogError.textContent = sharedDialogErrorText;
  els.sharedDialogError.hidden = !sharedDialogErrorText;
}

function sharedNode(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function sharedButton(id, label, className, onClick, { disabled = false } = {}) {
  const button = sharedNode('button', className, label);
  button.type = 'button';
  if (id) button.id = id;
  button.disabled = Boolean(disabled);
  if (onClick) button.addEventListener('click', onClick);
  return button;
}

function resetSharedDialogAfterClose() {
  sharedDialogLoadSeq++;
  sharedDialogView = 'home';
  sharedDialogListId = '';
  sharedDialogInvites = [];
  sharedDialogInvitesLoading = false;
  sharedDialogBusy = false;
  sharedDialogErrorText = '';
  sharedDialogInfo = '';
  sharedDialogConfirm = null;
  sharedDialogNameDraft = '';
  if (els.sharedDialogError) {
    els.sharedDialogError.textContent = '';
    els.sharedDialogError.hidden = true;
  }
}

function openSharedDialog(view = 'home', listId = '') {
  if (listening || recognizer) cancelDictation({ silent: true });
  sharedDialogLoadSeq++;
  sharedDialogView = view === 'invite' && listId ? 'invite' : (view === 'join' && pendingSharedInvite ? 'join' : 'home');
  sharedDialogListId = sharedDialogView === 'invite' ? listId : '';
  sharedDialogConfirm = null;
  sharedDialogErrorText = '';
  sharedDialogInfo = '';
  sharedDialogNameDraft = '';
  sharedDialogInvites = [];
  sharedDialogInvitesLoading = false;
  sharedDialogBusy = false;
  renderSharedDialog();
  if (!els.sharedDialog.open) els.sharedDialog.showModal();
  if (sharedDialogView === 'invite') loadSharedInvitesForDialog(listId, sharedDialogLoadSeq);
}

function closeSharedDialog({ keepPending = false } = {}) {
  if (!keepPending && sharedDialogView === 'join' && pendingSharedInvite) clearPendingSharedInvite();
  sharedKeepPendingWhenClosing = Boolean(keepPending);
  if (els.sharedDialog && els.sharedDialog.open) els.sharedDialog.close();
  else resetSharedDialogAfterClose();
}

function openSettingsFromSharedDialog({ keepPending = false } = {}) {
  closeSharedDialog({ keepPending });
  openSettingsDialog();
  if (telegramActive) setSettingsView('advanced');
}

function sharedDialogGoHome() {
  sharedDialogLoadSeq++;
  sharedDialogView = 'home';
  sharedDialogListId = '';
  sharedDialogConfirm = null;
  sharedDialogErrorText = '';
  sharedDialogInfo = '';
  sharedDialogInvites = [];
  sharedDialogInvitesLoading = false;
  sharedDialogBusy = false;
  renderSharedDialog();
}

async function sharedGateSignIn() {
  if (sharedDialogBusy) return;
  if (!firebaseReady) {
    setSharedDialogError('Вход сейчас недоступен: не удалось загрузить Firebase. Проверьте интернет и обновите страницу.');
    renderSharedDialog();
    return;
  }
  sharedDialogBusy = true;
  sharedDialogErrorText = '';
  renderSharedDialog();
  await signInWithGoogle();
  sharedDialogBusy = false;
  if (!els.sharedDialog.open) return;
  if (!currentUser) {
    setSharedDialogError(syncErrorText || 'Не удалось войти через Google. Попробуйте ещё раз.');
  }
  renderSharedDialog();
}

async function sharedJoinSignIn() {
  if (sharedDialogBusy) return;
  if (!firebaseReady) {
    setSharedDialogError('Вход сейчас недоступен: не удалось загрузить Firebase. Проверьте интернет и обновите страницу.');
    renderSharedDialog();
    return;
  }
  sharedDialogBusy = true;
  sharedDialogErrorText = '';
  renderSharedDialog();
  await signInWithGoogle();
  sharedDialogBusy = false;
  if (!currentUser) {
    setSharedDialogError(syncErrorText || 'Не удалось войти через Google. Попробуйте ещё раз.');
    renderSharedDialog();
    return;
  }
  if (els.sharedDialog.open && pendingSharedInvite) {
    sharedDialogView = 'join';
    renderSharedDialog();
    acceptPendingSharedInvite();
  } else if (els.sharedDialog.open) {
    renderSharedDialog();
  }
}

function renderSharedSignInGate(body) {
  els.sharedDialogTitle.textContent = 'Общие списки';
  els.sharedDialogEyebrow.textContent = 'Покупки · вместе';
  const intro = sharedNode('p', 'sheet-text',
    'Общий список покупок можно вести вдвоём или всей семьёй: покупки и отметки сразу видны всем участникам. Для этого войдите через Google — так у каждого будут только свои списки и приглашения.');
  body.append(intro);
  if (!firebaseReady) {
    body.append(sharedNode('p', 'sheet-note', 'Вход сейчас недоступен: не удалось загрузить Firebase. Проверьте интернет и обновите страницу.'));
  }
  const actions = sharedNode('div', 'backup-actions shared-gate-actions');
  if (isIOSStandalone() || telegramActive) {
    actions.append(sharedButton('sharedGateSettings', 'Открыть настройки и войти', 'btn btn-primary btn-wide',
      () => openSettingsFromSharedDialog(), { disabled: !firebaseReady }));
    body.append(sharedNode('p', 'sheet-note',
      telegramActive
        ? 'В Telegram вход выполняется в браузере: нажмите «Открыть настройки и войти» → «Войти через Google в браузере». После входа вернитесь в «Общие списки».'
        : 'На iPad вход выполняется в браузере: Настройки → Синхронизация → «Войти через Google в браузере». После входа приглашение откроется само.'));
  } else {
    actions.append(sharedButton('sharedGateSignIn', 'Войти через Google', 'btn btn-primary btn-wide',
      sharedGateSignIn, { disabled: sharedDialogBusy || !firebaseReady }));
  }
  actions.append(sharedButton('sharedGateClose', 'Закрыть', 'btn btn-ghost btn-wide', () => closeSharedDialog()));
  body.append(actions);
}

function renderSharedJoinView(body) {
  els.sharedDialogEyebrow.textContent = 'Общий список покупок';
  if (currentUser) {
    els.sharedDialogTitle.textContent = 'Присоединяемся…';
    if (pendingSharedInvite) {
      body.append(sharedNode('p', 'sheet-text', 'Открываем общий список. Это займёт пару секунд…'));
      if (sharedDialogErrorText) {
        const actions = sharedNode('div', 'backup-actions');
        actions.append(sharedButton('sharedJoinRetry', 'Попробовать снова', 'btn btn-primary btn-wide', () => {
          sharedDialogErrorText = '';
          renderSharedDialog();
          acceptPendingSharedInvite();
        }));
        actions.append(sharedButton('sharedJoinClose', 'Позже', 'btn btn-ghost btn-wide', () => closeSharedDialog()));
        body.append(actions);
      }
    } else {
      els.sharedDialogTitle.textContent = 'Приглашение';
      body.append(sharedNode('p', 'sheet-text', 'Приглашение обработано. Если общий список не открылся, вернитесь к списку покупок и попробуйте ещё раз.'));
      body.append(sharedButton('sharedJoinDone', 'Понятно', 'btn btn-ghost btn-wide', () => closeSharedDialog()));
    }
    return;
  }
  els.sharedDialogTitle.textContent = 'Вас пригласили';
  body.append(sharedNode('p', 'sheet-text',
    'Вас пригласили вести общий список покупок. Войдите через Google — после входа список появится во вкладке «Покупки», и его увидят все участники.'));
  if (isIOSStandalone() || telegramActive) {
    body.append(sharedNode('p', 'sheet-note',
      telegramActive
        ? 'В Telegram вход выполняется в браузере: в «Дополнительно» → «Синхронизация» нажмите «Войти через Google в браузере». После входа приглашение откроется само.'
        : 'На iPad войдите через браузер: откройте Настройки → Синхронизация → «Войти через Google в браузере». После входа приглашение откроется само.'));
    const actions = sharedNode('div', 'shared-gate-actions');
    actions.append(sharedButton('sharedJoinSettings', 'Открыть настройки и войти', 'btn btn-primary btn-wide',
      () => openSettingsFromSharedDialog({ keepPending: true }), { disabled: sharedDialogBusy || !firebaseReady }));
    actions.append(sharedButton('sharedJoinLater', 'Не сейчас', 'btn btn-ghost btn-wide', () => closeSharedDialog()));
    body.append(actions);
  } else {
    const actions = sharedNode('div', 'shared-gate-actions');
    actions.append(sharedButton('sharedJoinSignIn', 'Войти через Google и присоединиться', 'btn btn-primary btn-wide',
      sharedJoinSignIn, { disabled: sharedDialogBusy || !firebaseReady }));
    actions.append(sharedButton('sharedJoinLater', 'Не сейчас', 'btn btn-ghost btn-wide', () => closeSharedDialog()));
    body.append(actions);
  }
  if (!firebaseReady) body.append(sharedNode('p', 'sheet-note', 'Вход сейчас недоступен: проверьте интернет и обновите страницу.'));
}

function sortSharedMembers(members) {
  return [...members].sort((a, b) => {
    if (a.role !== b.role) return a.role === 'owner' ? -1 : 1;
    return a.name.localeCompare(b.name, 'ru-RU');
  });
}

function renderSharedHomeView(body) {
  els.sharedDialogTitle.textContent = 'Общие списки';
  els.sharedDialogEyebrow.textContent = 'Покупки · вместе';
  body.append(sharedNode('p', 'sheet-text',
    'Общий список — это отдельный список покупок для семьи или друзей. Создайте его и отправьте ссылку-приглашение: участники смогут добавлять покупки, отмечать купленное и видеть изменения друг друга.'));
  if (sharedSyncError) {
    body.append(sharedNode('p', 'settings-placeholder shared-sync-warning', sharedSyncError));
  }
  if (sharedDialogInfo) body.append(sharedNode('p', 'settings-hint is-ok shared-dialog-info', sharedDialogInfo));

  const form = sharedNode('form', 'shared-create-form');
  form.id = 'sharedCreateForm';
  const label = sharedNode('label', 'edit-label', 'Новый общий список');
  label.setAttribute('for', 'sharedListNameInput');
  const row = sharedNode('div', 'shared-create-row');
  const input = sharedNode('input', 'edit-input shared-name-input');
  input.id = 'sharedListNameInput';
  input.type = 'text';
  input.maxLength = SHARED_NAME_MAX;
  input.placeholder = 'Например: Семейные покупки';
  input.autocomplete = 'off';
  input.setAttribute('aria-label', 'Название нового общего списка');
  input.value = sharedDialogNameDraft;
  input.addEventListener('input', () => { sharedDialogNameDraft = input.value; });
  const create = sharedNode('button', 'btn btn-primary shared-create-btn', 'Создать');
  create.id = 'sharedListCreateBtn';
  create.type = 'submit';
  create.disabled = sharedDialogBusy;
  row.append(input, create);
  form.append(label, row);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    sharedDialogNameDraft = input.value;
    createSharedList(input.value);
  });
  body.append(form);

  const heading = sharedNode('h3', 'settings-heading shared-section-heading', 'Ваши общие списки');
  body.append(heading);
  const lists = Object.values(sharedStore.lists).sort((a, b) => {
    return (Number(a.meta.createdAt) || 0) - (Number(b.meta.createdAt) || 0)
      || String(a.meta.name).localeCompare(String(b.meta.name), 'ru-RU');
  });
  if (!lists.length) {
    const placeholder = sharedNode('p', 'settings-placeholder',
      currentUser && !sharedPointersReady ? 'Загружаем ваши общие списки…' : 'Пока нет общих списков. Создайте первый — и пригласите близких по ссылке.');
    body.append(placeholder);
  } else {
    const container = sharedNode('div', 'shared-list-rows');
    for (const list of lists) {
      const id = list.meta.id;
      const isOwner = list.meta.ownerUid === currentUser.uid;
      const isActive = sharedStore.activeListId === id;
      const rowEl = sharedNode('div', 'shared-list-row');
      rowEl.dataset.listId = id;
      const copy = sharedNode('div', 'shared-list-copy');
      copy.append(sharedNode('strong', '', list.meta.name || 'Общий список'));
      const metaParts = [isOwner ? 'Вы создатель' : 'Вы участник'];
      const memberCount = (list.members || []).length;
      if (memberCount > 0) metaParts.push(`${memberCount} ${pluralRu(memberCount, ['участник', 'участника', 'участников'])}`);
      if (isActive) metaParts.push('открыт');
      copy.append(sharedNode('span', '', metaParts.join(' · ')));
      const actions = sharedNode('div', 'shared-list-actions');
      const openButton = sharedButton('', isActive ? 'Открыт' : 'Открыть', 'btn btn-soft shared-row-btn', () => {
        switchShoppingList(id);
        closeSharedDialog();
      }, { disabled: isActive || sharedDialogBusy });
      openButton.dataset.action = 'open-shared';
      const inviteButton = sharedButton('', 'Пригласить', 'btn btn-ghost shared-row-btn', () => openSharedDialog('invite', id), { disabled: sharedDialogBusy });
      inviteButton.dataset.action = 'invite-shared';
      actions.append(openButton, inviteButton);
      rowEl.append(copy, actions);
      container.append(rowEl);
    }
    body.append(container);
  }
  body.append(sharedNode('p', 'sheet-note',
    'Личные списки, дела и заметки остаются только у вас. Общий список видят только приглашённые участники; владелец может в любой момент закрыть доступ или удалить список.'));
}

function renderSharedInviteView(body, list) {
  const listId = list.meta.id;
  const isOwner = list.meta.ownerUid === currentUser.uid;
  els.sharedDialogTitle.textContent = list.meta.name || 'Общий список';
  els.sharedDialogEyebrow.textContent = 'Общий список · настройки';
  const back = sharedButton('sharedInviteBack', '← Все общие списки', 'btn btn-ghost shared-back-link', sharedDialogGoHome);
  body.append(back);
  if (sharedDialogInfo) body.append(sharedNode('p', 'settings-hint is-ok shared-dialog-info', sharedDialogInfo));

  if (isOwner) {
    const renameForm = sharedNode('form', 'shared-rename-form');
    renameForm.id = 'sharedRenameForm';
    renameForm.append(sharedNode('h3', 'settings-heading shared-section-heading', 'Название списка'));
    const renameRow = sharedNode('div', 'shared-create-row');
    const renameInput = sharedNode('input', 'edit-input shared-name-input');
    renameInput.id = 'sharedRenameInput';
    renameInput.type = 'text';
    renameInput.maxLength = SHARED_NAME_MAX;
    renameInput.value = list.meta.name || '';
    renameInput.autocomplete = 'off';
    renameInput.setAttribute('aria-label', 'Название общего списка');
    const renameSave = sharedNode('button', 'btn btn-soft shared-create-btn', 'Сохранить');
    renameSave.id = 'sharedRenameSave';
    renameSave.type = 'submit';
    renameSave.disabled = sharedDialogBusy;
    renameRow.append(renameInput, renameSave);
    renameForm.append(renameRow);
    renameForm.addEventListener('submit', (event) => {
      event.preventDefault();
      renameSharedList(listId, renameInput.value);
    });
    body.append(renameForm);
  }

  const inviteHeading = sharedNode('h3', 'settings-heading shared-section-heading', 'Пригласить участника');
  body.append(inviteHeading);
  body.append(sharedNode('p', 'sheet-text shared-section-intro',
    'Отправьте эту ссылку человеку, с которым хотите вести список. Он войдёт через Google и увидит те же покупки. Ссылка работает, пока не истечёт её срок или пока вы не создадите новую.'));
  if (sharedDialogInvitesLoading) {
    body.append(sharedNode('p', 'settings-placeholder', 'Готовим ссылку-приглашение…'));
  } else {
    const activeInvite = [...sharedDialogInvites]
      .filter((invite) => isSharedInviteActive(invite, Date.now())
        && Number(invite.generation) === Number(list.meta.inviteGeneration || 0))
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (activeInvite) {
      const url = buildSharedInviteUrl(`${location.origin}${location.pathname}`, listId, activeInvite.id);
      const linkInput = sharedNode('input', 'edit-input shared-invite-input');
      linkInput.id = 'sharedInviteLink';
      linkInput.type = 'text';
      linkInput.readOnly = true;
      linkInput.value = url;
      linkInput.setAttribute('aria-label', 'Ссылка-приглашение в общий список');
      linkInput.addEventListener('focus', () => linkInput.select());
      linkInput.addEventListener('click', () => linkInput.select());
      body.append(linkInput);
      const actions = sharedNode('div', 'backup-actions shared-invite-actions');
      actions.append(sharedButton('sharedInviteCopy', 'Скопировать ссылку', 'btn btn-primary', () => copySharedInvite(listId, activeInvite), { disabled: sharedDialogBusy }));
      if (typeof navigator.share === 'function') {
        actions.append(sharedButton('sharedInviteShare', 'Поделиться', 'btn btn-soft', () => shareSharedInvite(listId, activeInvite), { disabled: sharedDialogBusy }));
      }
      body.append(actions);
      const until = formatBackupExportedAt(new Date(activeInvite.expiresAt).toISOString());
      body.append(sharedNode('p', 'settings-hint',
        `Ссылка действует до ${until}. Старую ссылку можно закрыть, создав новую.`));
      body.append(sharedButton('sharedInviteNew', 'Создать новую ссылку', 'btn btn-ghost shared-new-invite', () => renewSharedInvite(listId), { disabled: sharedDialogBusy }));
    } else {
      body.append(sharedNode('p', 'settings-placeholder', 'Ссылка-приглашение пока не готова.'));
      body.append(sharedButton('sharedInviteNew', 'Создать ссылку', 'btn btn-primary', () => renewSharedInvite(listId), { disabled: sharedDialogBusy }));
    }
  }

  const membersHeading = sharedNode('h3', 'settings-heading shared-section-heading', 'Участники');
  body.append(membersHeading);
  const members = sortSharedMembers(list.members || []);
  if (!members.length) {
    body.append(sharedNode('p', 'settings-placeholder', isOwner ? 'Пока только вы. Пригласите участника по ссылке выше.' : 'Загружаем состав участников…'));
  } else {
    const membersEl = sharedNode('div', 'shared-members');
    membersEl.id = 'sharedInviteMembers';
    for (const member of members) {
      const row = sharedNode('div', 'shared-member');
      row.dataset.uid = member.uid;
      const initial = (member.name || 'У').trim().charAt(0).toUpperCase() || 'У';
      const avatar = sharedNode('span', 'shared-member-avatar', initial);
      avatar.setAttribute('aria-hidden', 'true');
      const copy = sharedNode('span', 'shared-member-copy');
      copy.append(sharedNode('strong', '', sharedMemberLabel(member, currentUser.uid)));
      const roleText = member.role === 'owner' || member.uid === list.meta.ownerUid ? 'создатель списка' : 'участник';
      copy.append(sharedNode('span', '', roleText));
      row.append(avatar, copy);
      if (isOwner && member.uid !== currentUser.uid) {
        const remove = sharedButton('', 'Исключить', 'btn btn-ghost shared-remove-member', () => {
          sharedDialogConfirm = { type: 'remove', uid: member.uid, label: sharedMemberLabel(member, currentUser.uid) };
          sharedDialogErrorText = '';
          renderSharedDialog();
        }, { disabled: sharedDialogBusy });
        remove.dataset.action = 'remove-shared-member';
        row.append(remove);
      }
      membersEl.append(row);
    }
    body.append(membersEl);
  }

  if (sharedDialogConfirm) {
    const confirm = sharedNode('div', 'shared-confirm');
    confirm.id = 'sharedConfirm';
    let message = '';
    let yesLabel = 'Да';
    if (sharedDialogConfirm.type === 'delete') {
      message = 'Удалить общий список для всех? Он исчезнет у всех участников, и вернуть его будет нельзя.';
      yesLabel = 'Да, удалить';
    } else if (sharedDialogConfirm.type === 'leave') {
      message = 'Покинуть общий список? Он останется у остальных участников, а у вас исчезнет.';
      yesLabel = 'Да, покинуть';
    } else if (sharedDialogConfirm.type === 'remove') {
      message = `Исключить участника «${sharedDialogConfirm.label}»? Он больше не увидит этот список.`;
      yesLabel = 'Исключить';
    }
    confirm.append(sharedNode('p', 'shared-confirm-text', message));
    const actions = sharedNode('div', 'backup-actions');
    actions.append(sharedButton('sharedConfirmYes', yesLabel, 'btn btn-danger', () => {
      const current = sharedDialogConfirm;
      if (!current) return;
      if (current.type === 'delete') deleteSharedList(listId);
      else if (current.type === 'leave') leaveSharedList(listId);
      else if (current.type === 'remove') removeSharedMember(listId, current.uid);
    }, { disabled: sharedDialogBusy }));
    actions.append(sharedButton('sharedConfirmCancel', 'Отмена', 'btn btn-soft', () => {
      sharedDialogConfirm = null;
      renderSharedDialog();
    }, { disabled: sharedDialogBusy }));
    confirm.append(actions);
    body.append(confirm);
  }

  const dangerActions = sharedNode('div', 'backup-actions shared-danger-actions');
  if (isOwner) {
    dangerActions.append(sharedButton('sharedDeleteList', 'Удалить общий список', 'btn btn-ghost shared-danger-link', () => {
      sharedDialogConfirm = { type: 'delete' };
      sharedDialogErrorText = '';
      renderSharedDialog();
    }, { disabled: sharedDialogBusy }));
  } else {
    dangerActions.append(sharedButton('sharedLeaveList', 'Покинуть список', 'btn btn-ghost shared-danger-link', () => {
      sharedDialogConfirm = { type: 'leave' };
      sharedDialogErrorText = '';
      renderSharedDialog();
    }, { disabled: sharedDialogBusy }));
  }
  body.append(dangerActions);
}

function renderSharedDialog() {
  if (!els.sharedDialogBody) return;
  setSharedDialogError(sharedDialogErrorText);
  const body = els.sharedDialogBody;
  body.replaceChildren();
  if (sharedDialogView === 'join') {
    renderSharedJoinView(body);
    return;
  }
  if (!currentUser) {
    renderSharedSignInGate(body);
    return;
  }
  if (sharedDialogView === 'invite' && sharedDialogListId && sharedStore.lists[sharedDialogListId]) {
    renderSharedInviteView(body, sharedStore.lists[sharedDialogListId]);
    return;
  }
  sharedDialogView = 'home';
  renderSharedHomeView(body);
}

async function createSharedList(rawName) {
  if (sharedDialogBusy) return;
  if (!currentUser || !fbDb) return;
  const name = cleanSharedName(rawName);
  if (!name) {
    setSharedDialogError('Введите название общего списка — например, «Семейные покупки».');
    renderSharedDialog();
    return;
  }
  sharedDialogBusy = true;
  sharedDialogErrorText = '';
  renderSharedDialog();
  const uid = currentUser.uid;
  const now = Date.now();
  const listRef = fbDb.collection('sharedLists').doc();
  const id = listRef.id;
  try {
    await listRef.set({ name, ownerUid: uid, createdAt: now, updatedAt: now, deleted: false, inviteGeneration: 0 });
    try {
      // Состав можно записать только после того, как появилась личная закладка участника.
      // Поэтому это две последовательные записи, а не одна атомарная пачка.
      await fbDb.collection('users').doc(uid).collection('shared').doc(id).set({ ownerUid: uid, role: 'owner', joinedAt: now });
      let memberError = null;
      try {
        await listRef.collection('members').doc(uid).set({ uid, ownerUid: uid, role: 'owner', name: sharedMemberNameFor(currentUser), joinedAt: now });
      } catch (error) {
        memberError = error;
        console.warn('Не удалось записать владельца в состав общего списка:', error && error.code ? error.code : error);
      }
      if (memberError) console.warn('Общий список работает; состав можно восстановить повторной синхронизацией.');
    } catch (error) {
      try { await listRef.update({ deleted: true, updatedAt: Date.now() }); } catch { /* список останется недоступен */ }
      throw error;
    }
    sharedDialogNameDraft = '';
    ensureSharedListRuntime(id, { id, ownerUid: uid, role: 'owner', joinedAt: now }, { name, ownerUid: uid, createdAt: now, updatedAt: now, inviteGeneration: 0 });
    sharedStore.activeListId = id;
    saveSharedStore();
    sharedDialogBusy = false;
    sharedDialogView = 'home';
    closeSharedDialog();
    renderAll();
    setStatus(`Общий список «${name}» создан. Откройте «Общие списки» → «Пригласить», чтобы позвать участника.`, 'good');
  } catch (error) {
    sharedDialogBusy = false;
    console.warn('Не удалось создать общий список:', error && error.code ? error.code : error);
    setSharedDialogError(sharedActionError(error, 'Не удалось создать общий список. Проверьте интернет и попробуйте ещё раз.'));
    renderSharedDialog();
  }
}

async function createFreshSharedInvite(listId) {
  const list = sharedStore.lists[listId];
  if (!list || !currentUser || !fbDb) throw new Error('Список недоступен');
  const invitesRef = fbDb.collection('sharedLists').doc(listId).collection('invites');
  const existing = await invitesRef.get();
  const batch = fbDb.batch();
  for (const doc of existing.docs) batch.delete(doc.ref);
  const now = Date.now();
  const token = makeSharedInviteToken();
  const expiresAt = now + SHARED_INVITE_TTL_MS;
  const data = {
    createdAt: now, expiresAt, createdBy: currentUser.uid,
    ownerUid: list.meta.ownerUid, generation: Number(list.meta.inviteGeneration) || 0
  };
  batch.set(invitesRef.doc(token), data);
  await batch.commit();
  return sharedInviteFromDoc(token, data);
}

async function loadSharedInvitesForDialog(listId, seq = sharedDialogLoadSeq) {
  if (!fbDb || !currentUser) return;
  sharedDialogInvitesLoading = true;
  sharedDialogErrorText = '';
  renderSharedDialog();
  try {
    const snapshot = await fbDb.collection('sharedLists').doc(listId).collection('invites').get();
    if (seq !== sharedDialogLoadSeq || !els.sharedDialog.open || sharedDialogView !== 'invite' || sharedDialogListId !== listId) return;
    let invites = snapshot.docs
      .map((doc) => sharedInviteFromDoc(doc.id, doc.data()))
      .filter((invite) => isSharedInviteActive(invite, Date.now())
        && Number(invite.generation) === Number((sharedStore.lists[listId]?.meta.inviteGeneration) || 0));
    if (!invites.length) {
      const fresh = await createFreshSharedInvite(listId);
      if (seq !== sharedDialogLoadSeq || sharedDialogListId !== listId) return;
      invites = [fresh];
    }
    sharedDialogInvites = invites.sort((a, b) => b.createdAt - a.createdAt);
  } catch (error) {
    if (seq !== sharedDialogLoadSeq) return;
    console.warn('Не удалось подготовить приглашение:', error && error.code ? error.code : error);
    sharedDialogErrorText = sharedActionError(error, 'Не удалось подготовить ссылку-приглашение. Проверьте интернет и попробуйте ещё раз.');
  } finally {
    if (seq === sharedDialogLoadSeq) {
      sharedDialogInvitesLoading = false;
      if (els.sharedDialog.open && sharedDialogView === 'invite' && sharedDialogListId === listId) renderSharedDialog();
    }
  }
}

function sharedInviteUrl(listId, invite) {
  return buildSharedInviteUrl(`${location.origin}${location.pathname}`, listId, invite.id);
}

async function copySharedInvite(listId, invite) {
  const url = sharedInviteUrl(listId, invite);
  if (!url) return;
  const copied = await copyTextToClipboard(url);
  if (copied) {
    sharedDialogErrorText = '';
    showToast('Ссылка-приглашение скопирована — отправьте её участнику.');
  } else {
    setSharedDialogError('Не удалось скопировать ссылку автоматически. Выделите её в поле и скопируйте вручную.');
    renderSharedDialog();
  }
}

async function shareSharedInvite(listId, invite) {
  const url = sharedInviteUrl(listId, invite);
  const list = sharedStore.lists[listId];
  if (!url || !list) return;
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({
        title: 'Списки — общий список покупок',
        text: `Присоединяйтесь к общему списку «${list.meta.name}» в «Списках»:`,
        url
      });
      return;
    } catch (error) {
      if (error && error.name === 'AbortError') return;
    }
  }
  await copySharedInvite(listId, invite);
}

async function renewSharedInvite(listId) {
  if (sharedDialogBusy) return;
  sharedDialogBusy = true;
  sharedDialogErrorText = '';
  sharedDialogInfo = '';
  const seq = sharedDialogLoadSeq;
  renderSharedDialog();
  try {
    const fresh = await createFreshSharedInvite(listId);
    if (seq !== sharedDialogLoadSeq || sharedDialogListId !== listId) return;
    sharedDialogInvites = [fresh];
    sharedDialogInfo = 'Новая ссылка готова. Старая ссылка больше не работает.';
  } catch (error) {
    if (seq !== sharedDialogLoadSeq) return;
    console.warn('Не удалось обновить приглашение:', error && error.code ? error.code : error);
    sharedDialogErrorText = sharedActionError(error, 'Не удалось создать новую ссылку. Попробуйте ещё раз.');
  } finally {
    sharedDialogBusy = false;
    if (els.sharedDialog.open && seq === sharedDialogLoadSeq) renderSharedDialog();
  }
}

async function renameSharedList(listId, rawName) {
  if (sharedDialogBusy || !currentUser || !fbDb) return;
  const list = sharedStore.lists[listId];
  if (!list) return;
  const name = cleanSharedName(rawName);
  if (!name) {
    setSharedDialogError('Название общего списка не может быть пустым.');
    renderSharedDialog();
    return;
  }
  if (cleanSharedName(list.meta.name) === name) {
    sharedDialogErrorText = '';
    sharedDialogInfo = 'Название не изменилось.';
    renderSharedDialog();
    return;
  }
  sharedDialogBusy = true;
  sharedDialogErrorText = '';
  sharedDialogInfo = '';
  renderSharedDialog();
  try {
    const now = Date.now();
    await fbDb.collection('sharedLists').doc(listId).update({ name, updatedAt: now });
    if (sharedStore.lists[listId]) {
      sharedStore.lists[listId].meta = { ...sharedStore.lists[listId].meta, name, updatedAt: now };
      saveSharedStore();
    }
    sharedDialogInfo = 'Название сохранено.';
    renderAll();
  } catch (error) {
    console.warn('Не удалось переименовать общий список:', error && error.code ? error.code : error);
    sharedDialogErrorText = sharedActionError(error, 'Не удалось переименовать список. Попробуйте ещё раз.');
  } finally {
    sharedDialogBusy = false;
    if (els.sharedDialog.open) renderSharedDialog();
  }
}

async function removeSharedMember(listId, memberUid) {
  if (sharedDialogBusy || !currentUser || !fbDb) return;
  const list = sharedStore.lists[listId];
  if (!list) return;
  sharedDialogBusy = true;
  sharedDialogErrorText = '';
  sharedDialogInfo = '';
  let reloadInvites = false;
  renderSharedDialog();
  try {
    const listRef = fbDb.collection('sharedLists').doc(listId);
    const invitesSnapshot = await listRef.collection('invites').get();
    const nextGeneration = (Number(list.meta.inviteGeneration) || 0) + 1;
    const now = Date.now();
    const batch = fbDb.batch();
    batch.delete(fbDb.collection('users').doc(memberUid).collection('shared').doc(listId));
    batch.delete(listRef.collection('members').doc(memberUid));
    for (const doc of invitesSnapshot.docs) batch.delete(doc.ref);
    batch.update(listRef, { inviteGeneration: nextGeneration, updatedAt: now });
    await batch.commit();
    list.meta = { ...list.meta, inviteGeneration: nextGeneration, updatedAt: now };
    list.members = (list.members || []).filter((member) => member.uid !== memberUid);
    sharedDialogConfirm = null;
    sharedDialogInfo = 'Участник исключён — доступ к списку закрыт.';
    sharedDialogInvites = [];
    sharedDialogInvitesLoading = false;
    saveSharedStore();
    reloadInvites = sharedDialogView === 'invite' && sharedDialogListId === listId;
  } catch (error) {
    console.warn('Не удалось исключить участника:', error && error.code ? error.code : error);
    sharedDialogErrorText = sharedActionError(error, 'Не удалось исключить участника. Попробуйте ещё раз.');
  } finally {
    sharedDialogBusy = false;
    if (els.sharedDialog.open) {
      renderSharedDialog();
      if (reloadInvites) {
        sharedDialogInvitesLoading = true;
        renderSharedDialog();
        loadSharedInvitesForDialog(listId, sharedDialogLoadSeq);
      }
    }
  }
}

async function leaveSharedList(listId) {
  if (sharedDialogBusy || !currentUser || !fbDb) return;
  const uid = currentUser.uid;
  sharedDialogBusy = true;
  sharedDialogErrorText = '';
  sharedDialogConfirm = null;
  renderSharedDialog();
  try {
    const batch = fbDb.batch();
    batch.delete(fbDb.collection('users').doc(uid).collection('shared').doc(listId));
    batch.delete(fbDb.collection('sharedLists').doc(listId).collection('members').doc(uid));
    await batch.commit();
    sharedDialogBusy = false;
    removeSharedListLocal(listId);
    closeSharedDialog();
    showToast('Вы покинули общий список. Он остался у остальных участников.');
  } catch (error) {
    sharedDialogBusy = false;
    console.warn('Не удалось покинуть общий список:', error && error.code ? error.code : error);
    sharedDialogErrorText = sharedActionError(error, 'Не удалось покинуть список. Попробуйте ещё раз.');
    if (els.sharedDialog.open) renderSharedDialog();
  }
}

async function deleteSharedList(listId) {
  if (sharedDialogBusy || !currentUser || !fbDb) return;
  sharedDialogBusy = true;
  sharedDialogErrorText = '';
  sharedDialogInfo = '';
  sharedDialogConfirm = null;
  renderSharedDialog();
  try {
    const listRef = fbDb.collection('sharedLists').doc(listId);
    const [membersSnapshot, invitesSnapshot, itemsSnapshot] = await Promise.all([
      listRef.collection('members').get(),
      listRef.collection('invites').get(),
      listRef.collection('items').get()
    ]);
    const batch = fbDb.batch();
    let operations = 0;
    for (const doc of itemsSnapshot.docs) { batch.delete(doc.ref); operations += 1; }
    for (const doc of invitesSnapshot.docs) { batch.delete(doc.ref); operations += 1; }
    const memberIds = new Set();
    for (const doc of membersSnapshot.docs) {
      memberIds.add(doc.id);
      batch.delete(doc.ref); operations += 1;
      batch.delete(fbDb.collection('users').doc(doc.id).collection('shared').doc(listId)); operations += 1;
    }
    if (!memberIds.has(currentUser.uid)) {
      batch.delete(fbDb.collection('users').doc(currentUser.uid).collection('shared').doc(listId)); operations += 1;
    }
    batch.update(listRef, { deleted: true, updatedAt: Date.now() }); operations += 1;
    if (operations > 490) throw Object.assign(new Error('Слишком много записей для одного удаления'), { code: 'too-many' });
    await batch.commit();
    sharedDeniedIds.add(listId);
    sharedDialogBusy = false;
    removeSharedListLocal(listId);
    closeSharedDialog();
    showToast('Общий список удалён для всех участников.', { duration: 5000 });
  } catch (error) {
    if (error && error.code === 'too-many') {
      try {
        await fbDb.collection('sharedLists').doc(listId).update({ deleted: true, updatedAt: Date.now() });
        sharedDeniedIds.add(listId);
        sharedDialogBusy = false;
        removeSharedListLocal(listId);
        closeSharedDialog();
        showToast('Общий список закрыт и больше не виден участникам.', { duration: 5000 });
        return;
      } catch (fallbackError) {
        error = fallbackError;
      }
    }
    sharedDialogBusy = false;
    console.warn('Не удалось удалить общий список:', error && error.code ? error.code : error);
    sharedDialogErrorText = sharedActionError(error, 'Не удалось удалить общий список. Попробуйте ещё раз.');
    if (els.sharedDialog.open) renderSharedDialog();
  }
}

function setUpdateStatus(message, kind = '') {
  if (!els.updateStatus) return;
  els.updateStatus.textContent = message || '';
  els.updateStatus.hidden = !message;
  els.updateStatus.className = 'settings-hint' + (kind ? ` is-${kind}` : '');
}

/** Ждём, пока новый service worker возьмёт страницу под управление (или таймаут). */
function waitForServiceWorkerControllerChange(timeout = 3000) {
  let settled = false;
  let resolvePromise;
  let timer = null;
  const promise = new Promise((resolve) => { resolvePromise = resolve; });
  const supported = typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
  const onChange = () => finish(true);
  const cleanup = () => {
    if (timer) clearTimeout(timer);
    if (supported) navigator.serviceWorker.removeEventListener('controllerchange', onChange);
  };
  function finish(changed) {
    if (settled) return;
    settled = true;
    cleanup();
    resolvePromise(changed);
  }
  if (supported) {
    navigator.serviceWorker.addEventListener('controllerchange', onChange);
    timer = setTimeout(() => finish(false), timeout);
  } else {
    finish(false);
  }
  return { promise, cancel: () => finish(false) };
}

async function checkForAppUpdate() {
  if (updateCheckBusy) return;
  updateCheckBusy = true;
  els.checkUpdateBtn.disabled = true;
  setUpdateStatus('Проверяем обновления…', 'busy');
  try {
    let latest = '';
    try {
      const response = await fetch(`./sw.js?check=${Date.now()}`, { cache: 'no-store' });
      if (response.ok) {
        const text = await response.text();
        const match = text.match(/spiski-shell-v([0-9][0-9.]*)/);
        if (match) latest = match[1];
      }
    } catch { /* покажем ошибку ниже */ }
    if (!latest) {
      setUpdateStatus('Не удалось проверить обновления. Проверьте интернет и попробуйте ещё раз.', 'error');
      return;
    }
    if (latest === APP_VERSION) {
      setUpdateStatus(`У вас последняя версия ${APP_VERSION}.`, 'ok');
      return;
    }
    setUpdateStatus(`Найдена версия ${latest}. Обновляем приложение…`, 'busy');
    // 1. Устанавливаем новый service worker и ждём, пока он возьмёт страницу под управление.
    let waiter = null;
    try {
      const reg = swRegistration || (navigator.serviceWorker ? await navigator.serviceWorker.getRegistration() : null);
      if (reg) {
        waiter = waitForServiceWorkerControllerChange(3000);
        await reg.update();
        await waiter.promise;
      }
    } catch { /* всё равно перезагрузим — свежие файлы придут по сети */ }
    if (waiter) waiter.cancel();

    // 2. Убеждаемся, что сервер уже раздаёт новые app.js и index.html, а не только sw.js.
    // Это важно для GitHub Pages/Telegram WebView, где кэш может обновляться частями.
    let freshApp = false;
    try {
      const response = await fetch(`./src/app.js?update=${Date.now()}`, { cache: 'no-store' });
      if (response.ok) freshApp = (await response.text()).includes(`APP_VERSION = '${latest}'`);
    } catch { /* покажем сообщение ниже */ }
    let freshIndex = false;
    if (freshApp) {
      try {
        const response = await fetch(`./index.html?update=${Date.now()}`, { cache: 'no-store' });
        if (response.ok) {
          const escaped = latest.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          freshIndex = new RegExp(`<meta\\s+name=["']app-version["']\\s+content=["']${escaped}["']`).test(await response.text());
        }
      } catch { /* покажем сообщение ниже */ }
    }
    if (!freshApp || !freshIndex) {
      setUpdateStatus('Новая версия уже объявлена, но её файлы ещё не доехали до сервера. Подождите минуту и нажмите «Проверить обновления» ещё раз.', 'busy');
      return;
    }

    // 3. Обновляем HTTP-кэш основных файлов (на случай Telegram WebView, где service worker
    // может не контролировать страницу) и переходим по адресу с меткой, обходящей кэш документа.
    try {
      await Promise.allSettled([
        './styles.css', './src/app.js', './src/parse.js', './src/calendar.js', './src/backup.js',
        './src/sync.js', './src/telegram.js', './src/reminders.js', './src/shared.js', './src/firebase-config.js'
      ].map((asset) => fetch(asset, { cache: 'reload' })));
    } catch { /* переход ниже всё равно попробует свежий адрес */ }
    const nextUrl = new URL(location.href);
    nextUrl.searchParams.set('v', `${latest}-${Date.now()}`);
    setUpdateStatus(`Версия ${latest} готова. Перезапускаем приложение…`, 'busy');
    window.location.replace(nextUrl.href);
  } finally {
    updateCheckBusy = false;
    els.checkUpdateBtn.disabled = false;
  }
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
    renderFrequentShopping();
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
  renderFrequentShopping();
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
let dictationPrefix = '';
let dictationSuffix = '';

function composeDictation(transcript) {
  if (!transcript) return dictationPrefix + dictationSuffix;
  const mode = state.activeTab;
  const sep = mode === 'notes' ? ' ' : '\n';
  let before = dictationPrefix;
  if (before && (mode === 'notes' ? !/\s$/.test(before) : !/\n$/.test(before))) before += sep;
  let after = dictationSuffix;
  if (after && (mode === 'notes' ? !/^\s/.test(after) : !/^\n/.test(after))) after = sep + after;
  return before + transcript + after;
}

function currentTranscript() {
  return [...finalPieces, interimText].filter(Boolean).join('\n').trim();
}

function updateListeningUi() {
  els.micBtn.classList.toggle('is-listening', listening);
  els.composer.classList.toggle('is-listening', listening);
  els.cancelVoice.hidden = !listening;
  els.micBtn.setAttribute('aria-label', listening ? 'Остановить голосовой ввод — текст останется в поле' : 'Начать голосовой ввод');
  els.micBtn.title = listening ? 'Остановить голосовой ввод — текст останется в поле' : 'Голосовой ввод';
  els.voiceHint.textContent = listening ? CONFIG[state.activeTab].listeningHint : CONFIG[state.activeTab].hint;
  updateSendState();
  renderFrequentShopping();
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
  dictationPrefix = '';
  dictationSuffix = '';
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
  const baseValue = els.entry.value;
  draftBeforeListening = baseValue;
  let insertStart = Number.isFinite(els.entry.selectionStart) ? els.entry.selectionStart : baseValue.length;
  let insertEnd = Number.isFinite(els.entry.selectionEnd) ? els.entry.selectionEnd : insertStart;
  if (insertStart > insertEnd) [insertStart, insertEnd] = [insertEnd, insertStart];
  insertStart = Math.max(0, Math.min(baseValue.length, insertStart));
  insertEnd = Math.max(insertStart, Math.min(baseValue.length, insertEnd));
  dictationPrefix = baseValue.slice(0, insertStart);
  dictationSuffix = baseValue.slice(insertEnd);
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
    const nextValue = composeDictation(transcript);
    els.entry.value = nextValue;
    autoGrow();
    updateComposerPreview(nextValue);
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
    const composed = transcript ? composeDictation(transcript) : els.entry.value;
    const error = speechError;
    const wasDiscarding = discarding;
    resetDictationState({ restoreDraft: wasDiscarding });
    if (wasDiscarding) return;
    if (transcript) {
      // Не отправляем распознанное автоматически: оставляем в поле, чтобы можно было
      // проверить и исправить текст с клавиатуры, а затем нажать «Добавить» или Enter.
      els.entry.value = composed;
      drafts[state.activeTab] = composed;
      autoGrow();
      updateComposerPreview(composed);
    }
    if (error) {
      setStatus(error, 'error');
      return;
    }
    if (transcript) {
      setStatus('Текст распознан. Проверьте его, при необходимости исправьте и нажмите «Добавить».', 'good');
      try {
        els.entry.focus();
        els.entry.setSelectionRange(els.entry.value.length, els.entry.value.length);
      } catch { /* фокус недоступен — можно просто нажать на поле */ }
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
  markCalendarPrefChanged(state);
  saveState();
  renderAll();
  const provider = effectiveProvider();
  setStatus(`События будут добавляться в ${providerLabel(provider)}.`, 'good');
});

els.settingsBtn.addEventListener('click', openSettingsDialog);
els.searchBtn.addEventListener('click', openSearchDialog);
els.searchClose.addEventListener('click', closeSearchDialog);
els.searchInput.addEventListener('input', renderSearchResults);
els.searchInput.addEventListener('search', renderSearchResults);
els.searchClear.addEventListener('click', clearSearchInput);
els.searchDialog.addEventListener('click', (event) => {
  // Клик по затемнённому фону вокруг окна закрывает поиск.
  if (event.target !== els.searchDialog) return;
  const rect = els.searchDialog.getBoundingClientRect();
  const inside = event.clientX >= rect.left && event.clientX <= rect.right
    && event.clientY >= rect.top && event.clientY <= rect.bottom;
  if (!inside) closeSearchDialog();
});
els.settingsClose.addEventListener('click', closeSettingsDialog);
els.settingsBack.addEventListener('click', settingsGoBack);
els.openBackup.addEventListener('click', openBackupFromSettings);
els.openAdvancedSettings.addEventListener('click', () => setSettingsView('advanced'));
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
els.editForm.addEventListener('submit', (event) => {
  event.preventDefault();
  saveEditedItem();
});
els.editClose.addEventListener('click', closeEditDialog);
els.editCancel.addEventListener('click', closeEditDialog);
els.editDayToday.addEventListener('click', () => setEditDueDay('today'));
els.editDayTomorrow.addEventListener('click', () => setEditDueDay('tomorrow'));
els.editDayWeekend.addEventListener('click', () => setEditDueDay('weekend'));
els.editDayWeek.addEventListener('click', () => setEditDueDay('week'));
els.editDueClear.addEventListener('click', () => {
  els.editDueDate.value = '';
  els.editDueTime.value = '';
  showEditError('');
});
els.editDialog.addEventListener('close', () => {
  // Событие close приходит асинхронно: если редактор уже успели открыть снова,
  // не сбрасываем состояние нового редактирования.
  if (els.editDialog.open) return;
  editingItem = null;
  showEditError('');
  // Если редактировали заметку из режима чтения — возвращаемся к ней с обновлённым текстом.
  const returnId = editReturnToReadId;
  editReturnToReadId = null;
  if (returnId && state.notes.some((x) => x.id === returnId)) openNoteReadDialog(returnId);
});
els.editDialog.addEventListener('click', (event) => {
  // Клик по затемнённому фону закрывает редактор без сохранения.
  if (event.target !== els.editDialog) return;
  const rect = els.editDialog.getBoundingClientRect();
  const inside = event.clientX >= rect.left && event.clientX <= rect.right
    && event.clientY >= rect.top && event.clientY <= rect.bottom;
  if (!inside) closeEditDialog();
});
els.noteReadClose.addEventListener('click', closeNoteReadDialog);
els.noteReadEdit.addEventListener('click', editReadingNote);
els.noteReadShare.addEventListener('click', () => {
  if (readingNoteId) shareNote(readingNoteId);
});
els.noteReadDialog.addEventListener('close', () => {
  if (!els.noteReadDialog.open) readingNoteId = null;
});
els.noteReadDialog.addEventListener('click', (event) => {
  // Клик по затемнённому фону закрывает окно чтения.
  if (event.target !== els.noteReadDialog) return;
  const rect = els.noteReadDialog.getBoundingClientRect();
  const inside = event.clientX >= rect.left && event.clientX <= rect.right
    && event.clientY >= rect.top && event.clientY <= rect.bottom;
  if (!inside) closeNoteReadDialog();
});
els.folderForm.addEventListener('submit', (event) => {
  event.preventDefault();
  applyFolderRename();
});
els.folderDialogClose.addEventListener('click', closeFolderRenameDialog);
els.folderCancel.addEventListener('click', closeFolderRenameDialog);
els.folderNameInput.addEventListener('input', () => showFolderError(''));
els.folderDialog.addEventListener('close', () => {
  renamingFolder = null;
  showFolderError('');
});
els.folderDialog.addEventListener('click', (event) => {
  if (event.target !== els.folderDialog) return;
  const rect = els.folderDialog.getBoundingClientRect();
  const inside = event.clientX >= rect.left && event.clientX <= rect.right
    && event.clientY >= rect.top && event.clientY <= rect.bottom;
  if (!inside) closeFolderRenameDialog();
});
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
els.sharedDialogClose.addEventListener('click', () => closeSharedDialog());
els.sharedDialog.addEventListener('cancel', (event) => {
  event.preventDefault();
  closeSharedDialog();
});
els.sharedDialog.addEventListener('close', () => {
  if (sharedDialogView === 'join' && pendingSharedInvite && !sharedKeepPendingWhenClosing) clearPendingSharedInvite();
  sharedKeepPendingWhenClosing = false;
  resetSharedDialogAfterClose();
});
els.sharedDialog.addEventListener('click', (event) => {
  if (event.target !== els.sharedDialog) return;
  const rect = els.sharedDialog.getBoundingClientRect();
  const inside = event.clientX >= rect.left && event.clientX <= rect.right
    && event.clientY >= rect.top && event.clientY <= rect.bottom;
  if (!inside) closeSharedDialog();
});

els.googleSignIn.addEventListener('click', signInWithGoogle);
els.checkUpdateBtn.addEventListener('click', checkForAppUpdate);
els.safariSignInLink.addEventListener('click', (event) => {
  if (!firebaseReady || authBusy || handoffBusy || currentUser) {
    event.preventDefault();
    return;
  }
  if (!safariHandoff || safariHandoff.expiresAt <= Date.now() + 5000) {
    if (safariHandoff) clearSafariHandoff();
    ensureSafariHandoff();
  }
  if (!safariHandoff || !safariHandoff.docReady) {
    event.preventDefault();
    if (telegramActive) handoffOpenAfterPrepare = true;
    startSafariAuthWizard();
    return;
  }
  // Ссылка готова: открываем блокирующий экран ожидания и даём якорю открыть браузер.
  startSafariAuthWizard();
  if (telegramActive) {
    // В Telegram нельзя полагаться на popup/redirect Firebase: открываем helper через
    // Telegram.WebApp.openLink во внешнем браузере, а результат возвращаем через authHandoffs.
    event.preventDefault();
    openTelegramSignInInBrowser(safariHandoff.code);
  }
});
els.authWizardOpenLink.addEventListener('click', (event) => {
  if (!telegramActive || !safariHandoff || !safariHandoff.docReady) return;
  if (openTelegramSignInInBrowser(safariHandoff.code)) event.preventDefault();
});
els.authWizardPrimary.addEventListener('click', () => {
  if (authWizardState === 'success') finishAuthWizardSuccess();
  else if (authWizardState === 'expired') restartSafariAuthWizard();
  else if (authWizardState === 'error') retryAuthWizard();
});
els.authWizardSecondary.addEventListener('click', restartSafariAuthWizard);
els.authWizardCancel.addEventListener('click', cancelAuthWizard);
els.wizardChoiceMerge.addEventListener('click', () => resolveAuthWizardChoice('merge'));
els.wizardChoiceCloud.addEventListener('click', () => resolveAuthWizardChoice('cloud'));
els.wizardChoiceLocal.addEventListener('click', () => resolveAuthWizardChoice('local'));
els.authWizard.addEventListener('cancel', (event) => {
  // Закрытие по Esc: не даём случайно бросить вход посреди операции.
  event.preventDefault();
  if (authWizardState === 'success') finishAuthWizardSuccess();
  else if (canCancelAuthWizard()) cancelAuthWizard();
});
els.syncChoiceMerge.addEventListener('click', () => resolveSyncChoice('merge'));
els.syncChoiceCloud.addEventListener('click', () => resolveSyncChoice('cloud'));
els.syncChoiceLocal.addEventListener('click', () => resolveSyncChoice('local'));
els.syncNow.addEventListener('click', syncNow);
els.syncSignOut.addEventListener('click', signOutFromSync);
window.addEventListener('online', () => {
  if (currentUser && !pendingSyncChoice) syncNow();
  else if (safariHandoff) pollHandoffNow();
  if (currentUser) for (const id of Object.keys(sharedStore.lists)) scheduleSharedFlush(id, 0);
});
window.addEventListener('offline', () => {
  if (currentUser && !pendingSyncChoice) {
    setSyncStatus('Нет сети — изменения сохранятся на устройстве и отправятся позже.', 'busy');
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (currentUser && !pendingSyncChoice && syncListenersReady) scheduleCloudFlush(0);
  else if (safariHandoff && !currentUser) pollHandoffNow();
  if (currentUser) for (const id of Object.keys(sharedStore.lists)) scheduleSharedFlush(id, 0);
});
window.addEventListener('resize', updateEntryPlaceholder);

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && (listening || recognizer)) {
    event.preventDefault();
    cancelDictation();
  }
});

// Установка PWA: системное предложение, если оно есть, иначе — пошаговая инструкция.
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  refreshInstallUi();
});
els.installBtn.addEventListener('click', () => { runInstallPrompt(); });
els.installNow.addEventListener('click', () => { runInstallPrompt(); });
els.installDone.addEventListener('click', closeInstallDialog);
els.installClose.addEventListener('click', closeInstallDialog);
els.installBannerHow.addEventListener('click', openInstallDialog);
els.installBannerClose.addEventListener('click', dismissInstallBanner);
els.openInstallGuide.addEventListener('click', openInstallDialog);
els.installDialog.addEventListener('click', (event) => {
  // Клик по затемнённому фону вокруг окна закрывает инструкцию.
  if (event.target !== els.installDialog) return;
  const rect = els.installDialog.getBoundingClientRect();
  const inside = event.clientX >= rect.left && event.clientX <= rect.right
    && event.clientY >= rect.top && event.clientY <= rect.bottom;
  if (!inside) closeInstallDialog();
});
window.addEventListener('appinstalled', () => {
  try { localStorage.setItem(INSTALL_HINT_KEY, '1'); } catch { /* localStorage недоступен */ }
  deferredInstallPrompt = null;
  closeInstallDialog();
  refreshInstallUi();
  showToast('Приложение установлено — его можно открыть с домашнего экрана');
});
for (const button of els.textSizeButtons) button.addEventListener('click', () => setTextSize(button.dataset.textSize));

// ───────────────────────────── Telegram Mini App ─────────────────────────────
// Приложение открывается и как обычный сайт/PWA, и как мини-приложение Telegram.
// SDK грузится только внутри Telegram (telegram.org); там же включаются кнопка «Назад»,
// отступы под кнопки Telegram и облако Telegram (CloudStorage) для списков.

const TG_SDK_URL = 'https://telegram.org/js/telegram-web-app.js';
const TG_CLOUD_POINTER_KEY = 'spiski-p';
const TG_CLOUD_CHUNK_PREFIX = 'spiski';
const TG_CLOUD_MAX_CHUNKS = 500;
let telegramBackVisible = null;

function detectTelegramClient() {
  if (typeof window === 'undefined') return false;
  try {
    if (window.Telegram && window.Telegram.WebApp && typeof window.Telegram.WebApp.ready === 'function') return true;
    if (/tgWebApp/i.test(window.location.hash)) return true;
    if (window.TelegramWebviewProxy) return true;
    if (window.sessionStorage.getItem('__telegram__initParams')) return true;
  } catch { /* sessionStorage бывает недоступен */ }
  return false;
}

function telegramVersionAtLeast(version) {
  const tg = window.Telegram && window.Telegram.WebApp;
  if (!tg) return false;
  if (typeof tg.isVersionAtLeast === 'function') {
    try { return Boolean(tg.isVersionAtLeast(version)); } catch { return false; }
  }
  return true;
}

function initTelegramMiniApp() {
  if (telegramActive || !detectTelegramClient()) return;
  telegramActive = true;
  document.documentElement.classList.add('is-telegram');
  refreshInstallUi();
  if (window.Telegram && window.Telegram.WebApp) {
    setupTelegramWebApp();
    return;
  }
  const script = document.createElement('script');
  script.src = TG_SDK_URL;
  script.async = true;
  script.dataset.telegramSdk = '1';
  script.addEventListener('load', () => setupTelegramWebApp(), { once: true });
  script.addEventListener('error', () => {
    console.warn('Telegram WebApp SDK не загрузился — приложение работает без кнопки «Назад» и облака Telegram.');
  }, { once: true });
  document.head.append(script);
  // Если telegram.org отвечает медленно, не ждём его: приложение уже работает.
  setTimeout(() => setupTelegramWebApp(), 5000);
}

function setupTelegramWebApp() {
  if (telegramWebApp) return;
  const tg = window.Telegram && window.Telegram.WebApp;
  if (!tg || typeof tg.ready !== 'function') return;
  telegramWebApp = tg;
  try { tg.ready(); } catch { /* не обязательно */ }
  try { tg.expand(); } catch { /* не обязательно */ }
  try {
    if (telegramVersionAtLeast('7.7') && typeof tg.disableVerticalSwipes === 'function') tg.disableVerticalSwipes();
  } catch { /* есть не во всех клиентах */ }
  try {
    if (typeof tg.onEvent === 'function') {
      for (const name of ['safeAreaChanged', 'contentSafeAreaChanged', 'fullscreenChanged', 'viewportChanged', 'themeChanged']) {
        tg.onEvent(name, handleTelegramViewportEvent);
      }
    }
  } catch { /* не обязательно */ }
  applyTelegramChrome();
  applyTelegramInsets();
  setupTelegramBackButton();
  if (els.openInstallGuide) els.openInstallGuide.hidden = true;
  telegramCloudEnabled = Boolean(tg.CloudStorage
    && typeof tg.CloudStorage.getItem === 'function'
    && typeof tg.CloudStorage.getItems === 'function'
    && typeof tg.CloudStorage.setItem === 'function'
    && telegramVersionAtLeast('6.9'));
  if (telegramCloudEnabled) {
    updateTelegramCloudNote('ok');
    scheduleTelegramCloudSync(0);
    document.addEventListener('visibilitychange', () => {
      if (!telegramCloudEnabled) return;
      if (document.hidden) {
        cancelTelegramCloudTimer();
        syncTelegramCloud();
      } else {
        scheduleTelegramCloudSync(300);
      }
    });
    window.addEventListener('online', () => {
      if (telegramCloudEnabled) scheduleTelegramCloudSync(300);
    });
  }
  if (telegramReminderAvailable()) scheduleTelegramReminderSync(50);
  document.addEventListener('visibilitychange', () => {
    if (!telegramReminderAvailable()) return;
    if (document.hidden) {
      cancelTelegramReminderSyncTimer();
      syncTelegramReminders();
    } else {
      scheduleTelegramReminderSync(250);
    }
  });
  window.addEventListener('online', () => {
    if (telegramReminderAvailable()) scheduleTelegramReminderSync(250);
  });
  // Полноэкранный режим (Telegram 8.0+). Если Telegram откажет — остаёмся в обычном окне.
  try {
    if (telegramVersionAtLeast('8.0') && typeof tg.requestFullscreen === 'function' && !tg.isFullscreen) tg.requestFullscreen();
  } catch { /* необязательно */ }
  refreshInstallUi();
  renderSyncUi();
}

function handleTelegramViewportEvent() {
  applyTelegramChrome();
  applyTelegramInsets();
  syncTelegramBackButton();
}

function applyTelegramChrome() {
  const tg = telegramWebApp;
  if (!tg) return;
  try {
    if (tg.colorScheme) document.documentElement.dataset.tgTheme = tg.colorScheme === 'dark' ? 'dark' : 'light';
  } catch { /* не обязательно */ }
  let dark = Boolean(tg.colorScheme === 'dark');
  try { dark = dark || Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches); } catch { /* ... */ }
  const color = dark ? '#0f161a' : '#f3eee5';
  try { if (typeof tg.setHeaderColor === 'function') tg.setHeaderColor(color); } catch { /* не обязательно */ }
  try { if (typeof tg.setBackgroundColor === 'function') tg.setBackgroundColor(color); } catch { /* не обязательно */ }
  try { if (typeof tg.setBottomBarColor === 'function') tg.setBottomBarColor(color); } catch { /* не обязательно */ }
  try { document.documentElement.classList.toggle('tg-fullscreen', Boolean(tg.isFullscreen)); } catch { /* ... */ }
}

function readCssEnvInsets() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;visibility:hidden;pointer-events:none;'
    + 'padding-top:env(safe-area-inset-top,0px);padding-right:env(safe-area-inset-right,0px);'
    + 'padding-bottom:env(safe-area-inset-bottom,0px);padding-left:env(safe-area-inset-left,0px);';
  document.body.append(probe);
  const cs = getComputedStyle(probe);
  const result = {
    top: parseFloat(cs.paddingTop) || 0,
    right: parseFloat(cs.paddingRight) || 0,
    bottom: parseFloat(cs.paddingBottom) || 0,
    left: parseFloat(cs.paddingLeft) || 0
  };
  probe.remove();
  return result;
}

function applyTelegramInsets() {
  const tg = telegramWebApp;
  if (!tg) return;
  const num = (value) => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : 0; };
  const env = readCssEnvInsets();
  const safe = tg.safeAreaInset || {};
  const content = tg.contentSafeAreaInset || {};
  const top = Math.max(env.top, num(safe.top)) + num(content.top);
  const right = Math.max(env.right, num(safe.right)) + num(content.right);
  const bottom = Math.max(env.bottom, num(safe.bottom)) + num(content.bottom);
  const left = Math.max(env.left, num(safe.left)) + num(content.left);
  const style = document.documentElement.style;
  style.setProperty('--tg-safe-top', `${Math.round(top)}px`);
  style.setProperty('--tg-safe-right', `${Math.round(right)}px`);
  style.setProperty('--tg-safe-bottom', `${Math.round(bottom)}px`);
  style.setProperty('--tg-safe-left', `${Math.round(left)}px`);
}

function openDialogsTop() {
  const dialogs = [...document.querySelectorAll('dialog[open]')];
  return dialogs.length ? dialogs[dialogs.length - 1] : null;
}

function syncTelegramBackButton() {
  const bb = telegramWebApp && telegramWebApp.BackButton;
  if (!bb) return;
  const needed = Boolean(openDialogsTop());
  if (telegramBackVisible === needed) return;
  telegramBackVisible = needed;
  try { if (needed) bb.show(); else bb.hide(); } catch { /* не обязательно */ }
}

function handleTelegramBack() {
  const dialog = openDialogsTop();
  if (!dialog) return;
  if (dialog.id === 'settingsDialog') {
    if (settingsView !== 'home') settingsGoBack();
    else closeSettingsDialog();
  } else if (dialog.id === 'editDialog') closeEditDialog();
  else if (dialog.id === 'searchDialog') closeSearchDialog();
  else if (dialog.id === 'noteReadDialog') closeNoteReadDialog();
  else if (dialog.id === 'installDialog') closeInstallDialog();
  else if (dialog.id === 'folderDialog') closeFolderRenameDialog();
  else if (dialog.id === 'sharedDialog') {
    if (sharedDialogView === 'invite' && !sharedDialogBusy) sharedDialogGoHome();
    else closeSharedDialog();
  }
  else if (dialog.id === 'authWizard') {
    if (typeof canCancelAuthWizard === 'function' && canCancelAuthWizard()) cancelAuthWizard();
  } else {
    try { dialog.close(); } catch { /* не получилось */ }
  }
  setTimeout(syncTelegramBackButton, 0);
}

function setupTelegramBackButton() {
  const bb = telegramWebApp && telegramWebApp.BackButton;
  if (!bb) return;
  try {
    if (typeof bb.onClick === 'function') bb.onClick(handleTelegramBack);
    const observer = new MutationObserver(syncTelegramBackButton);
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
    syncTelegramBackButton();
  } catch { /* кнопка недоступна — приложение работает как обычно */ }
}

function telegramCloudCall(method, ...args) {
  return new Promise((resolve, reject) => {
    try {
      const storage = telegramWebApp && telegramWebApp.CloudStorage;
      if (!storage || typeof storage[method] !== 'function') throw new Error('Облако Telegram недоступно');
      storage[method](...args, (error, value) => {
        if (error) reject(new Error(String(error)));
        else resolve(value);
      });
    } catch (error) {
      reject(error);
    }
  });
}

function updateTelegramCloudNote(status) {
  const note = els.telegramCloudNote;
  if (!note) return;
  if (!telegramCloudEnabled) {
    note.hidden = true;
    return;
  }
  note.hidden = false;
  if (status === 'error') {
    note.classList.add('is-error');
    note.textContent = 'Облако Telegram сейчас недоступно — изменения сохранены на устройстве и отправятся позже.';
  } else {
    note.classList.remove('is-error');
    note.textContent = '☁ Покупки, дела и заметки сохраняются в вашем облаке Telegram.';
  }
}

function cancelTelegramCloudTimer() {
  if (telegramCloudTimer) {
    clearTimeout(telegramCloudTimer);
    telegramCloudTimer = null;
  }
}

function scheduleTelegramCloudSync(delay = 600) {
  if (!telegramCloudEnabled || !telegramWebApp || telegramCloudHold) return;
  if (telegramCloudTimer) clearTimeout(telegramCloudTimer);
  telegramCloudTimer = setTimeout(() => {
    telegramCloudTimer = null;
    syncTelegramCloud();
  }, Math.max(0, delay));
}

async function telegramCloudRead() {
  const pointer = await telegramCloudCall('getItem', TG_CLOUD_POINTER_KEY);
  const parsed = parseTelegramPointer(pointer);
  if (!parsed) return { pointer: '', text: '' };
  const keys = Array.from({ length: parsed.count }, (_, i) => `${TG_CLOUD_CHUNK_PREFIX}-${parsed.set}-${i}`);
  const values = (await telegramCloudCall('getItems', keys)) || {};
  const text = keys.map((key) => (typeof values[key] === 'string' ? values[key] : '')).join('');
  return { pointer: String(pointer), text };
}

async function telegramCloudWrite(text, pointer) {
  const chunks = splitTelegramChunks(text, TG_CHUNK_SIZE);
  if (chunks.length > TG_CLOUD_MAX_CHUNKS) throw new Error('Слишком много данных для облака Telegram');
  const set = nextTelegramChunkSet(pointer);
  for (let i = 0; i < chunks.length; i += 1) {
    await telegramCloudCall('setItem', `${TG_CLOUD_CHUNK_PREFIX}-${set}-${i}`, chunks[i]);
  }
  await telegramCloudCall('setItem', TG_CLOUD_POINTER_KEY, `${set}:${chunks.length}`);
  return { set, count: chunks.length };
}

async function syncTelegramCloud() {
  if (!telegramCloudEnabled || !telegramWebApp) return;
  if (telegramCloudBusy) {
    telegramCloudQueued = true;
    return;
  }
  telegramCloudBusy = true;
  telegramCloudQueued = false;
  try {
    const { pointer, text } = await telegramCloudRead();
    let remote = decodeTelegramPayload(text);
    if (!remote) remote = { shopping: [], tasks: [], notes: [], prefs: null };
    const result = reconcile(state, remote, { now: Date.now() });
    const changed = JSON.stringify(result.state) !== JSON.stringify(state);
    if (changed) {
      adoptLocalState(result.state);
      if (currentUser && syncListenersReady) scheduleCloudFlush(200);
    }
    const nextRemote = telegramRemoteFromState(result.state);
    const nextText = encodeTelegramPayload(nextRemote);
    if (hasTelegramRemoteData(nextRemote) && text !== nextText) {
      await telegramCloudWrite(nextText, pointer);
    }
    updateTelegramCloudNote('ok');
  } catch (error) {
    console.warn('Облако Telegram не синхронизировано:', error && error.message ? error.message : error);
    updateTelegramCloudNote('error');
    if (telegramCloudRetryTimer) clearTimeout(telegramCloudRetryTimer);
    telegramCloudRetryTimer = setTimeout(() => {
      telegramCloudRetryTimer = null;
      scheduleTelegramCloudSync(0);
    }, 30000);
  } finally {
    telegramCloudBusy = false;
    if (telegramCloudQueued) {
      telegramCloudQueued = false;
      scheduleTelegramCloudSync(50);
    }
  }
}

/** После явного выбора «Взять из облака» / «Загрузить с устройства» этим состоянием
 *  заменяем и облако Telegram, чтобы старое содержимое не вернулось при следующей сверке. */
async function overwriteTelegramCloudWithState() {
  if (!telegramCloudEnabled || !telegramWebApp) return;
  if (telegramCloudBusy) {
    telegramCloudQueued = true;
    return;
  }
  telegramCloudBusy = true;
  try {
    const pointer = await telegramCloudCall('getItem', TG_CLOUD_POINTER_KEY);
    const nextRemote = telegramRemoteFromState(state);
    await telegramCloudWrite(encodeTelegramPayload(nextRemote), typeof pointer === 'string' ? pointer : '');
    updateTelegramCloudNote('ok');
  } catch (error) {
    console.warn('Облако Telegram не перезаписано:', error && error.message ? error.message : error);
    updateTelegramCloudNote('error');
  } finally {
    telegramCloudBusy = false;
    if (telegramCloudQueued) {
      telegramCloudQueued = false;
      scheduleTelegramCloudSync(50);
    }
  }
}

// ───────────────────────────── Напоминания в Telegram ─────────────────────────────
// Необязательный Cloudflare Worker (cloudflare/worker.js). Если адрес не задан, раздел
// не показывается и сетевых запросов нет. Worker присылает сообщение через бота в срок.

function telegramReminderAvailable() {
  return Boolean(telegramActive && TELEGRAM_REMINDER_API_URL && telegramWebApp
    && typeof telegramWebApp.initData === 'string' && telegramWebApp.initData);
}

function cancelTelegramReminderSyncTimer() {
  if (telegramReminderSyncTimer) {
    clearTimeout(telegramReminderSyncTimer);
    telegramReminderSyncTimer = null;
  }
}

function cancelTelegramReminderRetryTimer() {
  if (telegramReminderRetryTimer) {
    clearTimeout(telegramReminderRetryTimer);
    telegramReminderRetryTimer = null;
  }
}

function scheduleTelegramReminderRetry() {
  if (!telegramReminderAvailable()) return;
  cancelTelegramReminderRetryTimer();
  const delay = telegramReminderRetryDelay;
  telegramReminderRetryDelay = Math.min(TELEGRAM_REMINDER_RETRY_MAX_MS, telegramReminderRetryDelay * 2);
  telegramReminderRetryTimer = setTimeout(() => {
    telegramReminderRetryTimer = null;
    syncTelegramReminders({ force: true });
  }, delay);
}

function scheduleTelegramReminderSync(delay = TELEGRAM_REMINDER_SYNC_DELAY_MS) {
  if (!telegramReminderAvailable()) return;
  cancelTelegramReminderSyncTimer();
  telegramReminderSyncTimer = setTimeout(() => {
    telegramReminderSyncTimer = null;
    syncTelegramReminders();
  }, Math.max(0, delay));
}

/** Совпадает ли текущее состояние дел с тем, что сервер уже подтвердил. */
function telegramReminderViewConfirmed() {
  if (!telegramReminderAvailable() || telegramReminderSyncStatus !== 'ok' || !telegramReminderLastDigest) return false;
  try {
    return JSON.stringify(buildReminderSnapshot(state, { now: Date.now() }).entries) === telegramReminderLastDigest;
  } catch {
    return false;
  }
}

function makeTelegramReminderHint(item) {
  if (!item || item.done || !item.due) return null;
  const when = localReminderTimestamp(item.due);
  if (!when || when.dueAt <= Date.now()) return null;
  const hint = document.createElement('span');
  hint.className = 'tg-reminder';
  hint.textContent = `🔔 Напомню в Telegram — ${formatDue({ date: item.due.date, time: when.time })}`;
  hint.title = 'Бот пришлёт сообщение в этот чат в указанное время.';
  return hint;
}

function renderTelegramReminderStatus() {
  const el = els.telegramRemindersStatus;
  if (!el) return;
  if (!telegramActive || !TELEGRAM_REMINDER_API_URL) {
    el.hidden = true;
    el.textContent = '';
    el.className = 'settings-telegram-reminders';
    return;
  }
  el.hidden = false;
  el.className = 'settings-telegram-reminders';
  if (telegramReminderSyncStatus === 'ok') {
    el.classList.add('is-ok');
    const pending = Number(telegramReminderCounts.pending) || 0;
    if (pending > 0) {
      const noun = pluralRu(pending, ['дело', 'дела', 'дел']);
      const verb = pluralRu(pending, ['ждёт', 'ждут', 'ждут']);
      el.textContent = `🔔 Напоминания в Telegram включены: ${pending} ${noun} ${verb} срока.`;
    } else {
      el.textContent = '🔔 Напоминания в Telegram включены. Добавьте дело с датой — напомню в этот чат.';
    }
  } else if (telegramReminderSyncStatus === 'error') {
    el.classList.add('is-error');
    el.textContent = `🔔 ${telegramReminderSyncError || 'Не удалось передать напоминания. Попробую ещё раз автоматически.'}`;
  } else {
    el.textContent = '🔔 Напоминания в Telegram подключаются…';
  }
}

async function syncTelegramReminders({ force = false } = {}) {
  if (!telegramReminderAvailable()) return;
  if (telegramReminderSyncBusy) {
    telegramReminderSyncQueued = true;
    return;
  }
  let snapshot;
  let digest;
  try {
    snapshot = buildReminderSnapshot(state, { now: Date.now() });
    digest = JSON.stringify(snapshot.entries);
  } catch (error) {
    telegramReminderSyncStatus = 'error';
    telegramReminderSyncError = 'Не удалось подготовить напоминания. Попробуйте ещё раз позже.';
    renderTelegramReminderStatus();
    return;
  }
  if (!force && telegramReminderSyncStatus === 'ok' && digest === telegramReminderLastDigest) return;

  telegramReminderSyncBusy = true;
  cancelTelegramReminderSyncTimer();
  cancelTelegramReminderRetryTimer();
  let timedOut = false;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => { timedOut = true; controller.abort(); }, 12000) : null;
  let retryable = false;
  try {
    const endpoint = `${TELEGRAM_REMINDER_API_URL.replace(/\/+$/, '')}/api/reminders/sync`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData: telegramWebApp.initData, snapshot }),
      signal: controller ? controller.signal : undefined
    });
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok || !data || data.ok !== true) {
      const error = new Error('Reminder sync was not accepted');
      error.status = response.status;
      error.code = data && data.error ? data.error : '';
      throw error;
    }
    const counts = data.counts || {};
    telegramReminderCounts = {
      pending: Math.max(0, Number(counts.pending) || 0),
      sent: Math.max(0, Number(counts.sent) || 0),
      skipped: Math.max(0, Number(counts.skipped) || 0),
      cancelled: Math.max(0, Number(counts.cancelled) || 0)
    };
    telegramReminderNextDueAt = Number.isFinite(data.nextDueAt) ? data.nextDueAt : null;
    telegramReminderSyncStatus = 'ok';
    telegramReminderSyncError = '';
    telegramReminderLastDigest = digest;
    telegramReminderRetryDelay = TELEGRAM_REMINDER_RETRY_MIN_MS;
  } catch (error) {
    const status = Number(error && error.status) || 0;
    telegramReminderSyncStatus = 'error';
    if (status === 401) {
      telegramReminderSyncError = 'Не удалось подтвердить вход в Telegram. Закройте и откройте мини-приложение заново — напоминания подключатся снова.';
    } else if (status === 400) {
      telegramReminderSyncError = 'Сервис не принял данные напоминаний. Закройте и откройте мини-приложение заново.';
    } else if (!navigator.onLine) {
      telegramReminderSyncError = 'Нет связи с интернетом — напоминания передадутся, когда сеть вернётся.';
      retryable = true;
    } else {
      telegramReminderSyncError = timedOut
        ? 'Сервис напоминаний не ответил вовремя. Попробую ещё раз автоматически.'
        : 'Не удалось передать напоминания. Попробую ещё раз автоматически.';
      retryable = true;
    }
    if (retryable) scheduleTelegramReminderRetry();
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    telegramReminderSyncBusy = false;
    renderTelegramReminderStatus();
    if (state.activeTab === 'tasks') renderItems();
    if (telegramReminderSyncQueued) {
      telegramReminderSyncQueued = false;
      scheduleTelegramReminderSync(50);
    }
  }
}

// ───────────────────────────── Старт и service worker ─────────────────────────────

capturePendingSharedInviteFromLocation();
els.entry.value = drafts[state.activeTab] || '';
els.entry.readOnly = false;
if (!SpeechRecognitionCtor) els.micBtn.classList.add('is-unsupported');
els.appVersionLabel.textContent = `Версия ${APP_VERSION}`;
applyTextSize();
renderTextSizeUi();
seedShoppingHistoryFromDone();
renderAll();
autoGrow();
updateComposerPreview();
updateListeningUi();
refreshInstallUi();
initTelegramMiniApp();
initFirebase();
if (!storageAvailable) {
  setStatus('Локальное хранилище недоступно: списки будут работать до перезагрузки страницы.', 'error');
}

if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      swRegistration = reg;
    }).catch((error) => {
      console.warn('Service worker не зарегистрирован:', error);
    });
  });
}
