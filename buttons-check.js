// tests/buttons-check.js — проверка работоспособности кнопок без браузера:
// сверяет id из HTML с обращениями из JS, data-атрибуты делегирования,
// уникальность id и наличие доступных имён у кнопок. Запуск: node tests/buttons-check.js
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import assert from 'assert';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

const html = read('index.html');
const appJs = read('js/app.js');
const uiJs = read('js/ui.js');
const playerJs = read('js/player.js');
const allJs = appJs + uiJs + playerJs;

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('ok  ' + name); }
  catch (e) { failed++; console.error('FAIL ' + name + '\n    ' + (e && e.message)); }
}

// 1. Уникальность id в HTML
check('HTML: все id уникальны', () => {
  const ids = [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert(dup.length === 0, 'дубликаты: ' + dup.join(', '));
});

// 2. Каждый getElementById из JS существует в HTML или создаётся динамически в шаблонах JS
check('JS: каждый getElementById существует в HTML или в шаблонах', () => {
  const missing = [];
  for (const m of allJs.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const id = m[1];
    const inHtml = new RegExp(`id="${id}"`).test(html);
    const inTemplates = new RegExp(`id="${id}"`).test(allJs);
    if (!inHtml && !inTemplates) missing.push(id);
  }
  assert(missing.length === 0, 'нигде не найдены: ' + missing.join(', '));
});

// 3. Каждая кнопка btn-* из HTML привязана к обработчику в app.js
check('Кнопки: каждая btn-* имеет обработчик', () => {
  const unbound = [];
  for (const m of html.matchAll(/id="(btn-[a-z-]+)"/g)) {
    const id = m[1];
    if (!appJs.includes(`bind('${id}'`)) unbound.push(id);
  }
  assert(unbound.length === 0, 'без обработчика: ' + unbound.join(', '));
});

// 4. data-атрибуты делегирования: каждый используется в app.js, каждый селектор app.js где-то рендерится
check('Делегирование: data-* согласованы между HTML, шаблонами и app.js', () => {
  const rendered = new Set();
  for (const m of (html + allJs).matchAll(/data-([a-z-]+)/g)) rendered.add('data-' + m[1]);
  const used = new Set();
  for (const m of appJs.matchAll(/closest\(\s*['"](\[data-[a-z-]+[^'"]*)['"]/g)) {
    const attr = m[1].match(/data-([a-z-]+)/);
    if (attr) used.add('data-' + attr[1]);
  }
  const unused = [...used].filter((a) => !rendered.has(a));
  assert(unused.length === 0, 'обрабатывается, но не рендерится: ' + unused.join(', '));
});

// 5. Элементы навигации: табы, чипы фильтра, закрытие диалогов
check('Навигация: табы, чипы и кнопки закрытия присутствуют', () => {
  assert((html.match(/class="tab[^"]*" data-nav=/g) || []).length >= 5, 'нужно минимум 5 табов');
  assert((html.match(/data-filter=/g) || []).length >= 3, 'нужно 3 фильтра поиска');
  assert(html.includes('[data-close]') || /data-close/.test(html), 'кнопки закрытия диалогов');
  assert((html.match(/data-back/g) || []).length >= 3, 'кнопки «назад» на вложенных экранах');
});

// 6. Доступность: у каждой кнопки в HTML есть aria-label или текст
check('Доступность: у всех кнопок HTML есть имя (aria-label или текст)', () => {
  const nameless = [];
  for (const m of html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)) {
    const tag = m[0], inner = m[1];
    const label = /aria-label="[^"]+"/.test(tag) || inner.replace(/<[^>]+>/g, '').trim().length > 0;
    if (!label) nameless.push(tag.slice(0, 80));
  }
  assert(nameless.length === 0, 'безымянные: ' + nameless.join(' | '));
});

// 7. Кнопки плеера обязательны
check('Плеер: ключевые кнопки на месте', () => {
  for (const id of ['btn-play', 'btn-next', 'btn-prev', 'btn-like', 'btn-shuffle', 'btn-repeat',
    'btn-add-playlist', 'np-seek', 'np-volume', 'np-viz', 'btn-continue', 'btn-listen']) {
    assert(new RegExp(`id="${id}"`).test(html), 'нет элемента ' + id);
  }
});

// 8. Горячие клавиши зарегистрированы
check('Горячие клавиши: Space, стрелки, L, Ctrl+K, Esc обработаны', () => {
  assert(appJs.includes("e.code === 'Space'"));
  assert(appJs.includes('ArrowRight') && appJs.includes('ArrowLeft'));
  assert(appJs.includes("'l'") || appJs.includes("toLowerCase() === 'l'"));
  assert(appJs.includes("e.ctrlKey"));
  assert(appJs.includes("'Escape'"));
});

// 9. player.js: onStateChange доступен как свойство (иконка и визуализатор обновляются)
check('Плеер: onStateChange переопределяем и вызывается', () => {
  assert(playerJs.includes('p.onStateChange'), 'notify должен смотреть на свойство p.onStateChange');
  assert(playerJs.includes('notify(); // иконка'), 'после успешного запуска нужно notify()');
});

// 10. Поиск: отдельная верхняя строка ввода, старые артефакты удалены
check('Поиск: верхняя строка ввода, без остатков старой кнопки', () => {
  assert(/id="search-top"/.test(html), 'нет верхней строки поиска');
  assert(!appJs.includes("'btn-search'"), 'ссылка на удалённую кнопку btn-search');
  assert(!html.includes('btn-search-close'), 'остаток btn-search-close в HTML');
  assert(!html.includes('search-head'), 'остаток search-head в HTML');
  assert(!/getElementById\(\s*['"]search-input['"]/.test(allJs), 'JS ссылается на старый id search-input');
  assert(appJs.includes("currentScreen !== 'search'") || appJs.includes("currentScreen !== 'search'"), 'набор должен открывать экран поиска');
});

// 11. Таббар: делегирование на nav, а не только на отдельных кнопках
check('Таббар: делегирование кликов на контейнер', () => {
  assert(appJs.includes("querySelector('.tabbar')"), 'нужен слушатель на .tabbar');
  assert(appJs.includes("closest('.tab[data-nav]')"), 'должен ловить клики по вложенным элементам таба');
  assert(/touch-action/.test(read('css/styles.css')), 'тапы должны работать без задержки');
});

// 12. Диагностика загрузки: баннер и флаг готовности приложения
check('Диагностика: баннер boot-error и флаг __srazuReady', () => {
  assert(/id="boot-error"/.test(html));
  assert(appJs.includes('__srazuReady = true'), 'app.js должен сообщать о запуске');
  assert(/__srazuReady/.test(html), 'в HTML должна быть проверка флага');
});

console.log('\nКнопки и разметка: ' + passed + ' ok, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
