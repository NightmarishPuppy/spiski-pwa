// Ссылки «добавить событие в календарь» без API-ключей и сервера.

import { addDays, dateKey } from './parse.js';

const pad2 = (n) => String(n).padStart(2, '0');

function localDateTime(due) {
  const [year, month, day] = due.date.split('-').map(Number);
  if (due.time) {
    const [hour, minute] = due.time.split(':').map(Number);
    return new Date(year, month - 1, day, hour, minute, 0, 0);
  }
  return new Date(year, month - 1, day, 0, 0, 0, 0);
}

function icsUtc(date) {
  return `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`;
}

function compactDate(date) {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`;
}

function googleUtc(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Автоопределение по платформе:
 * iPad/iOS/macOS → Apple Календарь, Windows/Android/Linux → Google Календарь.
 * iPadOS 13+ может представляться как Macintosh — тогда спасает maxTouchPoints.
 */
export function detectCalendarProvider(navLike = {}) {
  const ua = String(navLike.userAgent || '');
  const platform = String(navLike.platform || '');
  const touchPoints = Number(navLike.maxTouchPoints || 0);
  const isIPadOS = /iPad|iPhone|iPod/i.test(ua) || (/Macintosh|Mac OS X/i.test(ua) && touchPoints > 1);
  if (isIPadOS) return 'apple';
  if (/Macintosh|Mac OS X/i.test(ua + ' ' + platform) && !/Windows/i.test(ua)) return 'apple';
  if (/Android|Windows|Linux|CrOS/i.test(ua + ' ' + platform)) return 'google';
  return 'google';
}

export function providerLabel(provider) {
  return provider === 'apple' ? 'Apple Календарь' : 'Google Календарь';
}

/** Ссылка на форму создания события в Google Календаре. */
export function googleCalendarUrl(task) {
  if (!task || !task.due) return null;
  const start = localDateTime(task.due);
  let dates;
  if (task.due.time) {
    const end = new Date(start.getTime() + 60 * 60000);
    dates = `${googleUtc(start)}/${googleUtc(end)}`;
  } else {
    // Событие на весь день: конечная дата не включается, поэтому +1 день.
    dates = `${compactDate(start)}/${compactDate(addDays(start, 1))}`;
  }
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: task.title || task.text || 'Дело',
    dates,
    details: 'Создано в приложении «Списки»'
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function escapeIcsText(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/** RFC 5545: строки не длиннее 75 октетов UTF-8, перенос — CRLF + пробел. */
function foldIcsLine(line) {
  const encoder = new TextEncoder();
  const chunks = [];
  let current = '';
  let used = 0;
  let limit = 75;
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (used + size > limit && current) {
      chunks.push(current);
      current = ' ' + char;
      used = 1 + size;
      limit = 75;
    } else {
      current += char;
      used += size;
    }
  }
  chunks.push(current);
  return chunks.join('\r\n');
}

/** Собирает стандартный файл iCalendar для события. */
export function buildIcs(task, now = new Date()) {
  if (!task || !task.due) return null;
  const start = localDateTime(task.due);
  const uid = `${String(task.id || 'event').replace(/[^a-zA-Z0-9-]/g, '') || 'event'}@spiski.local`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Spiski PWA//RU',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${icsUtc(now)}`
  ];
  if (task.due.time) {
    const end = new Date(start.getTime() + 60 * 60000);
    lines.push(`DTSTART:${icsUtc(start)}`, `DTEND:${icsUtc(end)}`);
  } else {
    lines.push(`DTSTART;VALUE=DATE:${compactDate(start)}`, `DTEND;VALUE=DATE:${compactDate(addDays(start, 1))}`);
  }
  lines.push(
    `SUMMARY:${escapeIcsText(task.title || task.text || 'Дело')}`,
    `DESCRIPTION:${escapeIcsText('Создано в приложении «Списки»')}`,
    'END:VEVENT',
    'END:VCALENDAR',
    ''
  );
  return lines.map(foldIcsLine).join('\r\n');
}

/** Data-URL с .ics: на iPhone/iPad открывает системный Календарь. */
export function appleCalendarUrl(task, now = new Date()) {
  const ics = buildIcs(task, now);
  if (!ics) return null;
  return `data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}`;
}

export function calendarUrlFor(task, provider, now = new Date()) {
  return provider === 'apple' ? appleCalendarUrl(task, now) : googleCalendarUrl(task);
}
