// Чистая логика общих списков покупок.
// Здесь нет DOM, Firebase и localStorage: только разбор ссылок-приглашений,
// аккуратная нормализация локального кэша и сверка элементов через sync.js.

import { createSyncMeta, normalizeSyncMeta, reconcile } from './sync.js';

export const SHARED_STORE_VERSION = 1;
export const SHARED_NAME_MAX = 40;
export const SHARED_MEMBER_NAME_MAX = 80;
export const SHARED_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SHARED_INVITE_TOKEN_RE = /^[0-9a-f]{48}$/;
export const SHARED_LIST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

export function emptySharedStore() {
  return { version: SHARED_STORE_VERSION, activeListId: '', lists: {} };
}

/** Название общего списка: одна строка без лишних пробелов, не длиннее 40 знаков. */
export function cleanSharedName(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, SHARED_NAME_MAX).trim();
}

export function cleanSharedMemberName(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, SHARED_MEMBER_NAME_MAX).trim();
}

export function isSharedInviteActive(invite, now = Date.now()) {
  return Boolean(invite && Number(invite.expiresAt) > Number(now));
}

/** Достаёт из адреса приложения пару «список + ключ приглашения». */
export function parseSharedInviteFromLocation(href) {
  try {
    const url = new URL(href);
    const listId = url.searchParams.get('join') || '';
    const token = url.searchParams.get('key') || '';
    if (!SHARED_LIST_ID_RE.test(listId) || !SHARED_INVITE_TOKEN_RE.test(token)) return null;
    return { listId, token };
  } catch {
    return null;
  }
}

/** Ссылка-приглашение всегда ведёт на корень приложения, без старых параметров и Telegram-hash. */
export function buildSharedInviteUrl(baseHref, listId, token) {
  try {
    if (!SHARED_LIST_ID_RE.test(listId) || !SHARED_INVITE_TOKEN_RE.test(token)) return '';
    const url = new URL(baseHref);
    url.search = '';
    url.hash = '';
    url.searchParams.set('join', listId);
    url.searchParams.set('key', token);
    return url.href;
  } catch {
    return '';
  }
}

export function sharedListMetaFromDoc(id, data) {
  const raw = data && typeof data === 'object' ? data : {};
  return {
    id: String(id),
    name: cleanSharedName(raw.name) || 'Общий список',
    ownerUid: typeof raw.ownerUid === 'string' ? raw.ownerUid : '',
    createdAt: Number(raw.createdAt) || 0,
    updatedAt: Number(raw.updatedAt) || 0,
    inviteGeneration: Math.max(0, Math.floor(Number(raw.inviteGeneration) || 0))
  };
}

export function sharedPointerFromDoc(id, data) {
  const raw = data && typeof data === 'object' ? data : {};
  return {
    id: String(id),
    ownerUid: typeof raw.ownerUid === 'string' ? raw.ownerUid : '',
    role: raw.role === 'owner' ? 'owner' : 'member',
    joinedAt: Number(raw.joinedAt) || 0
  };
}

export function sharedMemberFromDoc(id, data) {
  const raw = data && typeof data === 'object' ? data : {};
  return {
    uid: String(id),
    role: raw.role === 'owner' ? 'owner' : 'member',
    name: cleanSharedMemberName(raw.name) || 'Участник',
    joinedAt: Number(raw.joinedAt) || 0
  };
}

export function sharedInviteFromDoc(id, data) {
  const raw = data && typeof data === 'object' ? data : {};
  return {
    id: String(id),
    createdAt: Number(raw.createdAt) || 0,
    expiresAt: Number(raw.expiresAt) || 0,
    createdBy: typeof raw.createdBy === 'string' ? raw.createdBy : '',
    ownerUid: typeof raw.ownerUid === 'string' ? raw.ownerUid : '',
    generation: Math.max(0, Math.floor(Number(raw.generation) || 0))
  };
}

function normalizeSharedItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  return rawItems
    .filter((item) => item && typeof item.text === 'string' && item.text.trim())
    .map((item) => {
      const normalized = {
        id: String(item.id || `shared-${Math.random().toString(36).slice(2)}`),
        text: item.text,
        done: Boolean(item.done),
        createdAt: Number(item.createdAt) || Date.now()
      };
      if (normalized.done && item.completedAt !== null && item.completedAt !== undefined && Number.isFinite(Number(item.completedAt))) {
        normalized.completedAt = Number(item.completedAt);
      }
      if (item.order !== null && item.order !== undefined && Number.isFinite(Number(item.order))) {
        normalized.order = Number(item.order);
      }
      return normalized;
    });
}

function normalizeSharedMembers(rawMembers) {
  if (!Array.isArray(rawMembers)) return [];
  const seen = new Set();
  const result = [];
  for (const raw of rawMembers) {
    if (!raw || typeof raw.uid !== 'string' || !raw.uid || seen.has(raw.uid)) continue;
    seen.add(raw.uid);
    result.push({
      uid: raw.uid,
      role: raw.role === 'owner' ? 'owner' : 'member',
      name: cleanSharedMemberName(raw.name) || 'Участник',
      joinedAt: Number(raw.joinedAt) || 0
    });
  }
  return result;
}

/** Приводит локальный кэш общих списков к безопасному виду (испорченные поля не ломают приложение). */
export function normalizeSharedStore(raw) {
  const store = emptySharedStore();
  if (!raw || typeof raw !== 'object' || !raw.lists || typeof raw.lists !== 'object') return store;
  for (const [id, value] of Object.entries(raw.lists)) {
    if (!SHARED_LIST_ID_RE.test(id) || !value || typeof value !== 'object') continue;
    const metaInput = value.meta && typeof value.meta === 'object' ? value.meta : value;
    const meta = sharedListMetaFromDoc(id, metaInput);
    const items = normalizeSharedItems(value.items);
    const sync = normalizeSyncMeta(value.sync, { shopping: items, tasks: [], notes: [] });
    store.lists[id] = {
      meta,
      role: value.role === 'owner' ? 'owner' : 'member',
      items,
      sync,
      members: normalizeSharedMembers(value.members)
    };
  }
  const active = typeof raw.activeListId === 'string' ? raw.activeListId : '';
  store.activeListId = active && store.lists[active] ? active : '';
  return store;
}

/** Состояние списка в форме, которую понимает reconcile() из sync.js (только коллекция shopping). */
export function sharedListSyncState(list) {
  const items = Array.isArray(list && list.items) ? list.items : [];
  const sync = normalizeSyncMeta(list && list.sync, { shopping: items, tasks: [], notes: [] });
  return { shopping: items, tasks: [], notes: [], calendarPref: 'auto', sync };
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

/**
 * Сверяет локальные пункты общего списка с документами его коллекции items.
 * Возвращает обновлённые items/sync, needSave и pushes (уже только по shopping).
 */
export function reconcileSharedList(list, remoteItems, now = Date.now()) {
  const before = sharedListSyncState(list);
  const beforeItems = stableStringify(before.shopping);
  const beforeSync = stableStringify(before.sync);
  const remote = {
    shopping: Array.isArray(remoteItems) ? remoteItems : [],
    tasks: [],
    notes: [],
    prefs: null
  };
  const result = reconcile(before, remote, { now });
  const items = result.state.shopping;
  const sync = normalizeSyncMeta(result.state.sync, { shopping: items, tasks: [], notes: [] });
  const needSave = stableStringify(items) !== beforeItems || stableStringify(sync) !== beforeSync;
  const pushes = result.pushes
    .filter((push) => push.collection === 'shopping')
    .map((push) => ({ id: push.id, data: push.data }));
  return { items, sync, needSave, pushes };
}

export function isSharedOwner(list, uid) {
  return Boolean(list && uid && list.meta && list.meta.ownerUid === uid);
}

export function sharedMemberLabel(member, uid) {
  if (!member) return 'Участник';
  if (member.uid === uid) return 'Вы';
  return cleanSharedMemberName(member.name) || 'Участник';
}

export function makeEmptySharedSync() {
  return createSyncMeta();
}
