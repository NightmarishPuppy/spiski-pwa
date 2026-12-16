// Чистые функции разбора русского текста. Ни DOM, ни сети — их легко тестировать.

const pad2 = (n) => String(n).padStart(2, '0');
const lowerRu = (s) => s.toLocaleLowerCase('ru-RU');

export function dateKey(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function addDays(d, n) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
}

export function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function capFirst(s) {
  return s ? s.charAt(0).toLocaleUpperCase('ru-RU') + s.slice(1) : s;
}

// ───────────────────────────── Покупки ─────────────────────────────

// Небольшой словарь приводит часто встречающиеся продукты к именительному падежу.
// Незнакомые слова сохраняются как сказаны — это сознательно простой прототип.
const PRODUCT_CANON = new Map(Object.entries({
  'масло': 'масло', 'масла': 'масло', 'маслица': 'масло',
  'хлеб': 'хлеб', 'хлеба': 'хлеб', 'хлебушек': 'хлеб',
  'свёклу': 'свёкла', 'свеклу': 'свёкла', 'свёклы': 'свёкла', 'свеклы': 'свёкла', 'свёкла': 'свёкла', 'свекла': 'свёкла', 'свекольку': 'свёкла',
  'морковку': 'морковь', 'моркови': 'морковь', 'морковь': 'морковь',
  'картошку': 'картошка', 'картошки': 'картошка', 'картошка': 'картошка', 'картофель': 'картофель', 'картофеля': 'картофель',
  'курицу': 'курица', 'курицы': 'курица', 'курица': 'курица',
  'яйца': 'яйца', 'яиц': 'яйца', 'яйцо': 'яйца',
  'молоко': 'молоко', 'молока': 'молоко',
  'сыр': 'сыр', 'сыра': 'сыр',
  'яблоки': 'яблоки', 'яблок': 'яблоки', 'яблоко': 'яблоки', 'яблочки': 'яблоки',
  'помидоры': 'помидоры', 'помидоров': 'помидоры', 'помидор': 'помидоры',
  'огурцы': 'огурцы', 'огурцов': 'огурцы', 'огурец': 'огурцы',
  'сметану': 'сметана', 'сметаны': 'сметана', 'сметана': 'сметана',
  'творог': 'творог', 'творога': 'творог',
  'макароны': 'макароны', 'макарон': 'макароны',
  'гречку': 'гречка', 'гречки': 'гречка', 'гречка': 'гречка',
  'рис': 'рис', 'риса': 'рис',
  'чай': 'чай', 'чая': 'чай', 'кофе': 'кофе',
  'сахар': 'сахар', 'сахара': 'сахар', 'соль': 'соль', 'соли': 'соль',
  'бананы': 'бананы', 'бананов': 'бананы', 'банан': 'бананы',
  'апельсины': 'апельсины', 'апельсинов': 'апельсины', 'апельсин': 'апельсины',
  'колбасу': 'колбаса', 'колбасы': 'колбаса', 'колбаса': 'колбаса',
  'сосиски': 'сосиски', 'сосисок': 'сосиски', 'сосиску': 'сосиски',
  'рыбу': 'рыба', 'рыбы': 'рыба', 'рыба': 'рыба',
  'майонез': 'майонез', 'кетчуп': 'кетчуп',
  'шоколад': 'шоколад', 'шоколада': 'шоколад', 'шоколадку': 'шоколадка',
  'печенье': 'печенье', 'печенья': 'печенье',
  'йогурт': 'йогурт', 'йогурта': 'йогурт',
  'воду': 'вода', 'воды': 'вода', 'вода': 'вода',
  'сок': 'сок', 'сока': 'сок',
  'овсянку': 'овсянка', 'овсянки': 'овсянка', 'овсянка': 'овсянка',
  'фрукты': 'фрукты', 'фруктов': 'фрукты', 'овощи': 'овощи', 'овощей': 'овощи',
  'зелень': 'зелень', 'зелени': 'зелень',
  'лук': 'лук', 'лука': 'лук', 'чеснок': 'чеснок', 'чеснока': 'чеснок',
  'капусту': 'капуста', 'капусты': 'капуста', 'капуста': 'капуста',
  'пельмени': 'пельмени', 'пельменей': 'пельмени',
  'мороженое': 'мороженое', 'мороженого': 'мороженое',
  'муку': 'мука', 'муки': 'мука', 'мука': 'мука'
}));

const STOP_ITEMS = new Set(['всё', 'все', 'готово', 'хватит', 'спасибо', 'пока', 'ничего', 'отмена', 'да', 'нет', 'точка']);

const LEADING_FILLERS = [
  /^(?:ну|так|пожалуйста|плиз|ладно|короче|слушай)\s+/iu,
  /^(?:надо|нужно|можно|давай|давайте)\s+(?:купить|закупить|добавить|записать)\s*/iu,
  /^(?:я\s+)?(?:хочу|буду)\s+купить\s+/iu,
  /^(?:купить|купи|куплю|закупить|закуплю|добавь|добавить|запиши|записать|занеси|внеси|положи|кинь)\s*[:\-]?\s*/iu,
  /^(?:в\s+)?(?:список\s+покупок|список\s+дел|покупки|список)\s*[:\-]?\s*/iu,
  /^(?:а\s+также|а\s+ещё|а\s+еще|и|а|ещё|еще|плюс|или)\s+/iu,
  /^(?:пожалуйста|ещё|еще)\s+/iu
];

function stripLead(word) {
  let s = word.trim();
  for (let pass = 0; pass < 8; pass++) {
    const before = s;
    for (const re of LEADING_FILLERS) s = s.replace(re, '').trim();
    if (s === before) break;
  }
  return s;
}

/**
 * Превращает поток слов в отдельные покупки.
 * Границы: перевод строки (пауза голосового ввода), запятая, точка с запятой,
 * точка/восклицательный знак с пробелом, а также союзы «и», «а», «ещё», «плюс», «или».
 */
export function parseShopping(input) {
  if (typeof input !== 'string') return [];
  const pieces = input
    .replace(/\r/g, '\n')
    .split(/\n+|,|;|•|\s+[—–-]\s+|(?<=[.!?])\s+/u)
    .map((x) => x.trim())
    .filter(Boolean);

  const out = [];
  const seen = new Set();
  for (const piece of pieces) {
    let clause = stripLead(piece);
    if (!clause) continue;
    // Союзы внутри одной фразы: «хлеб и свёклу», «сыр а ещё зелень».
    const parts = clause.split(/\s+(?:а\s+также|а\s+ещё|а\s+еще|и|а|ещё|еще|плюс|или)\s+/iu);
    for (const part of parts) {
      let item = stripLead(part);
      item = item
        .replace(/\s+(?:пожалуйста|тоже|также)\s*$/iu, '')
        .replace(/^[\s.:;\-—–]+|[\s.:;\-—–]+$/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!item) continue;
      const lower = lowerRu(item).replace(/ё/g, 'ё');
      if (STOP_ITEMS.has(lower)) continue;
      if (lower.split(/\s+/).length === 1 && STOP_ITEMS.has(lower.replace(/ё/g, 'е'))) continue;
      const canonical = PRODUCT_CANON.get(lower) || PRODUCT_CANON.get(lower.replace(/ё/g, 'е')) || lower;
      const display = capFirst(canonical);
      const key = lowerRu(display);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(display);
    }
  }
  return out;
}

// ───────────────────────────── Дела и время ─────────────────────────────

const MONTHS = new Map(Object.entries({
  января: 0, февраля: 1, марта: 2, апреля: 3, мая: 4, июня: 5,
  июля: 6, августа: 7, сентября: 8, октября: 9, ноября: 10, декабря: 11
}));

const WEEKDAYS = new Map(Object.entries({
  воскресенье: 0, воскресение: 0,
  понедельник: 1, вторник: 2, среду: 3, четверг: 4, пятницу: 5, субботу: 6
}));

const NUM_WORDS = new Map(Object.entries({
  один: 1, одна: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6,
  семь: 7, восемь: 8, девять: 9, десять: 10, пятнадцать: 15, двадцать: 20, тридцать: 30
}));

function normDaypart(raw) {
  return (raw || '').toLocaleLowerCase('ru-RU').replace(/ё/g, 'е').trim();
}

function applyDaypart(hour, raw) {
  const dp = normDaypart(raw);
  if (!dp) return hour;
  if (/^ут(?:ро|ра|ром)$/.test(dp)) return hour === 12 ? 0 : hour;
  if (/^д(?:ень|ня|нем|нем)$/.test(dp)) return hour < 12 ? hour + 12 : hour;
  if (/^веч(?:ер|ера|ером)$/.test(dp)) return hour < 12 ? hour + 12 : hour;
  if (/^ноч(?:ь|и|ью)$/.test(dp)) return hour === 12 ? 0 : hour >= 6 ? hour + 12 : hour;
  return hour;
}

const RE_DURATION = /(?:^|\s)через\s+(?:(полчаса|четверть\s+часа)|((?:\d+(?:[.,]\d+)?|один|одна|два|две|три|четыре|пять|шесть|семь|восемь|девять|десять|пятнадцать|двадцать|тридцать)\s*)?(минут(?:у|ы)?|мин|час(?:а|ов)?|день|дня|дней|недел(?:ю|и)?|месяц(?:а|ев)?|год(?:а)?))(?=$|[\s,.;!?])/iu;
const RE_EXPLICIT_DATE = /(?:^|\s)(?:(?:на|к|ко|до)\s+)?(\d{1,2})(?:-?(?:го|е|ое))?\s+(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?:\s+(\d{4})(?:\s*(?:года|г\.?))?)?(?=$|[\s,.;!?])/iu;
const RE_REL_DAY = /(?:^|\s)(?:(?:на|до)\s+)?(послезавтра|после\s+завтра|сегодня|завтра)(?=$|[\s,.;!?])/iu;
const RE_WEEKDAY = /(?:^|\s)(?:(?:в|во|на)\s+)?(?:(следующ(?:ую|ий|ее)|ближайш(?:ую|ий|ее)|эт(?:у|от|о|ой))\s+)?(понедельник|вторник|среду|четверг|пятницу|субботу|воскресенье|воскресение)(?=$|[\s,.;!?])/iu;
const RE_CLOCK = /(?:^|\s)(?:(?:на|к|ко|в|во)\s+)?(\d{1,2})\s*[:.]\s*(\d{2})(?:\s+(утра|утро|утром|дня|день|днём|днем|вечера|вечер|вечером|ночи|ночь|ночью))?(?=$|[\s,.;!?])/iu;
const RE_HOUR_DAYPART = /(?:^|\s)(?:(?:на|к|ко|в|во)\s+)?(\d{1,2})(?:\s*(?:часов|часа|час))?\s+(утра|утро|утром|дня|день|днём|днем|вечера|вечер|вечером|ночи|ночь|ночью)(?=$|[\s,.;!?])/iu;
const RE_HOUR_PREP = /(?:^|\s)(?:(?:к|ко|в|во)\s+)(\d{1,2})(?:\s*(?:часов|часа|час))?(?!\s*(?:минут|мин|раз|раза|дн|день|дня|недел|месяц|год|руб|тыс|процент))(?=$|[\s,.;!?])/iu;
const RE_DAYPART_ALONE = /(?:^|\s)(утром|днём|днем|вечером|ночью|в\s+полдень|в\s+полночь|в\s+обед)(?=$|[\s,.;!?])/iu;

function daysInMonth(year, month) {
  return new Date(year, month + 1, 0).getDate();
}

function formatTime(hour, minute) {
  return `${pad2(hour)}:${pad2(minute)}`;
}

function cleanTitle(s) {
  return s
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/gu, '$1')
    .replace(/^[\s,.;:—–\-]+|[\s,.;:—–\-]+$/gu, '')
    .replace(/^[«(]\s*|\s*[») ]+$/gu, '')
    .trim();
}

/**
 * Разбирает одну задачу: отделяет текст дела от даты/времени.
 * Поддерживает: сегодня/завтра/послезавтра, дни недели, «25 декабря [2026]»,
 * «через час / 30 минут / 2 дня», «в 15:30», «в 10 утра», «вечером» и т. п.
 */
export function parseTask(input, now = new Date()) {
  if (typeof input !== 'string') return null;
  let work = input.replace(/\s+/g, ' ').trim();
  if (!work) return null;
  const original = work;

  let date = null;          // локальная полночь даты
  let time = null;          // { hour, minute }
  let directDue = null;     // для «через …» — сразу готовые дата и время
  let weekdaySameDay = false;

  // 1. Относительный интервал: «через час», «через 15 минут», «через неделю».
  let m = RE_DURATION.exec(work);
  if (m) {
    let ms = 0;
    let dateOnly = false;
    let amount = 1;
    let unit = '';
    if (m[1]) {
      const special = lowerRu(m[1]);
      if (special === 'полчаса') ms = 30 * 60000;
      else ms = 15 * 60000;
    } else {
      const rawAmount = (m[2] || '').trim();
      if (rawAmount) {
        const clean = rawAmount.replace(',', '.');
        amount = /^\d/.test(clean) ? Number(clean) : (NUM_WORDS.get(lowerRu(rawAmount)) ?? 1);
      }
      unit = lowerRu(m[3]);
      if (unit.startsWith('мин')) ms = amount * 60000;
      else if (unit.startsWith('час')) ms = amount * 3600000;
      else {
        dateOnly = true;
        const base = startOfDay(now);
        if (unit.startsWith('дн') || unit === 'день') date = addDays(base, amount);
        else if (unit.startsWith('недел')) date = addDays(base, amount * 7);
        else if (unit.startsWith('месяц')) date = new Date(base.getFullYear(), base.getMonth() + amount, base.getDate());
        else if (unit.startsWith('год')) date = new Date(base.getFullYear() + amount, base.getMonth(), base.getDate());
      }
    }
    if (ms > 0) {
      const at = new Date(now.getTime() + ms);
      at.setSeconds(0, 0);
      directDue = { date: dateKey(at), time: formatTime(at.getHours(), at.getMinutes()) };
    }
    work = work.slice(0, m.index) + ' ' + work.slice(m.index + m[0].length);
  }

  // 2. Дата: «25 декабря», затем относительные дни, затем день недели.
  if (!date && !directDue) {
    m = RE_EXPLICIT_DATE.exec(work);
    if (m) {
      const day = Number(m[1]);
      const month = MONTHS.get(lowerRu(m[2]));
      let year = m[3] ? Number(m[3]) : now.getFullYear();
      if (month !== undefined && day >= 1 && day <= daysInMonth(year, month)) {
        let candidate = new Date(year, month, day);
        if (!m[3] && startOfDay(candidate).getTime() < startOfDay(now).getTime()) {
          year += 1;
          candidate = new Date(year, month, day);
        }
        date = candidate;
        work = work.slice(0, m.index) + ' ' + work.slice(m.index + m[0].length);
      }
    }
  }
  if (!date && !directDue) {
    m = RE_REL_DAY.exec(work);
    if (m) {
      const word = lowerRu(m[1]).replace(/\s+/g, ' ').replace(/ё/g, 'е');
      const shift = word === 'сегодня' ? 0 : (word === 'завтра' ? 1 : 2);
      date = addDays(startOfDay(now), shift);
      work = work.slice(0, m.index) + ' ' + work.slice(m.index + m[0].length);
    }
  }
  if (!date && !directDue) {
    m = RE_WEEKDAY.exec(work);
    if (m) {
      const modifier = lowerRu(m[1] || '');
      const target = WEEKDAYS.get(lowerRu(m[2]));
      if (target !== undefined) {
        let diff = (target - now.getDay() + 7) % 7;
        if (modifier.startsWith('следующ')) diff = diff === 0 ? 7 : diff + 7;
        weekdaySameDay = diff === 0;
        date = addDays(startOfDay(now), diff);
        work = work.slice(0, m.index) + ' ' + work.slice(m.index + m[0].length);
      }
    }
  }

  // 3. Время: «15:30», «в 10 утра», «в 18», «вечером».
  if (!directDue && !time) {
    m = RE_CLOCK.exec(work);
    if (m) {
      const hour = applyDaypart(Number(m[1]), m[3]);
      const minute = Number(m[2]);
      if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
        time = { hour, minute };
        work = work.slice(0, m.index) + ' ' + work.slice(m.index + m[0].length);
      }
    }
  }
  if (!directDue && !time) {
    m = RE_HOUR_DAYPART.exec(work);
    if (m) {
      const hour = applyDaypart(Number(m[1]), m[2]);
      if (hour >= 0 && hour <= 23) {
        time = { hour, minute: 0 };
        work = work.slice(0, m.index) + ' ' + work.slice(m.index + m[0].length);
      }
    }
  }
  if (!directDue && !time) {
    m = RE_HOUR_PREP.exec(work);
    if (m) {
      const hour = Number(m[1]);
      if (hour >= 0 && hour <= 23) {
        time = { hour, minute: 0 };
        work = work.slice(0, m.index) + ' ' + work.slice(m.index + m[0].length);
      }
    }
  }
  if (!directDue && !time) {
    m = RE_DAYPART_ALONE.exec(work);
    if (m) {
      const word = lowerRu(m[1]).replace(/\s+/g, ' ').replace(/ё/g, 'е');
      const defaults = {
        'утром': 9, 'днем': 13, 'вечером': 18, 'ночью': 22,
        'в полдень': 12, 'в полночь': 0, 'в обед': 13
      };
      let hour = defaults[word];
      if (word === 'в полдень') hour = 12;
      if (typeof hour === 'number') {
        time = { hour, minute: 0 };
        work = work.slice(0, m.index) + ' ' + work.slice(m.index + m[0].length);
      }
    }
  }

  // 4. Собираем результат.
  let due = directDue;
  if (!due && date && time) {
    let at = new Date(date.getFullYear(), date.getMonth(), date.getDate(), time.hour, time.minute, 0, 0);
    if (weekdaySameDay && at.getTime() <= now.getTime()) {
      at = addDays(at, 7);
    }
    due = { date: dateKey(at), time: formatTime(time.hour, time.minute) };
  } else if (!due && date && !time) {
    due = { date: dateKey(date), time: null };
  } else if (!due && !date && time) {
    let at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), time.hour, time.minute, 0, 0);
    if (at.getTime() < now.getTime()) at = addDays(at, 1);
    due = { date: dateKey(at), time: formatTime(time.hour, time.minute) };
  }

  const title = cleanTitle(work);
  if (!title || !/[\p{L}\p{N}]/u.test(title)) return null;
  const finalTitle = capFirst(title);
  return { title: finalTitle, due, raw: original };
}

function isOnlyTemporal(fragment, now) {
  const parsed = parseTask(fragment, now);
  return parsed === null && /\p{L}/u.test(fragment);
}

/**
 * Разбирает поток дел. Отдельные дела разделяются переводом строки, «;»
 * или знаком конца предложения с пробелом. Если голосовая пауза разорвала
 * одно дело («позвонить маме» / «завтра в 10 утра»), продолжение-время
 * приклеивается к предыдущему делу. Союз «и» в начале фрагмента — тоже продолжение.
 */
export function parseTasks(input, now = new Date()) {
  if (typeof input !== 'string') return [];
  const fragments = input
    .replace(/\r/g, '\n')
    .split(/\n+|;|(?<=[.!?])\s+/u)
    .map((s) => s.trim())
    .filter(Boolean);

  const merged = [];
  for (const fragment of fragments) {
    const continuesWithAnd = /^(?:и|а|ещё|еще|плюс)\s+/iu.test(fragment);
    if (merged.length && (continuesWithAnd || isOnlyTemporal(fragment, now))) {
      merged[merged.length - 1] += ' ' + fragment;
      continue;
    }
    // Фрагмент, состоящий только из времени и не имеющий предыдущего дела,
    // всё равно пробуем разобрать: пусть вызывающий код покажет, что дело не найдено.
    merged.push(fragment);
  }

  const out = [];
  for (const raw of merged) {
    const parsed = parseTask(raw, now);
    if (parsed) out.push(parsed);
  }
  return out;
}

// ───────────────────────────── Заметки ─────────────────────────────

/** Заметка не дробится по паузам и союзам: это одна цельная мысль. */
export function parseNote(input) {
  if (typeof input !== 'string') return '';
  return input
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
