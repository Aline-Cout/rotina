/*
 * Revezo — lógica pura (sem DOM). Usada pelo app e pelos testes (node --test).
 * Tudo aqui deve ser determinístico e não depender de window/document.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RevezoCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DATA_VERSION = 2;
  const DAY_TYPES = ['plantao', 'folga', 'comum'];
  const STATUSES = ['todo', 'doing', 'done', 'postponed'];
  const MODES = ['escala', 'similar', 'unsure'];
  // cores do avatar, todas da paleta Revezo ('' = automático)
  const AVATAR_COLORS = ['noite', 'latao', 'areia', 'marfim', 'tinta'];
  // estilo do avatar ('' = inicial do nome)
  const AVATAR_ICONS = ['mulher', 'homem', 'pessoa'];
  // lembrete: minutos antes do horário da tarefa
  const REMIND_OPTIONS = [0, 5, 10, 15, 30, 60, 120];
  const PRESETS = {
    '24x72': { work: 1, rest: 3 },
    '24x48': { work: 1, rest: 2 },
    '12x36': { work: 1, rest: 1 }
  };
  const LIMITS = {
    title: 120, detail: 240, name: 60, turno: 40,
    tasksPerTemplate: 60, extrasPerDay: 60, historyDays: 400, cycleMax: 14
  };

  // ---------- Datas (sempre "YYYY-MM-DD" no fuso local) ----------
  const pad = n => String(n).padStart(2, '0');
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  function toDateStr(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parseDate(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
  function isDateStr(s) {
    if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
    const d = parseDate(s); return toDateStr(d) === s;
  }
  function isTimeStr(s) { return typeof s === 'string' && TIME_RE.test(s); }
  function addDays(s, n) { const d = parseDate(s); d.setDate(d.getDate() + n); return toDateStr(d); }
  // Diferença em dias de calendário; usa UTC para não sofrer com horário de verão.
  function daysBetween(a, b) {
    const [y1, m1, d1] = a.split('-').map(Number), [y2, m2, d2] = b.split('-').map(Number);
    return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
  }
  const WEEK_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const WEEK_LONG = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  function fmtDM(s) { return s.slice(8, 10) + '/' + s.slice(5, 7); }
  function weekdayShort(s) { return WEEK_SHORT[parseDate(s).getDay()]; }
  function weekdayLong(s) { return WEEK_LONG[parseDate(s).getDay()]; }
  function joinPt(list) {
    if (list.length <= 1) return list.join('');
    return list.slice(0, -1).join(', ') + ' e ' + list[list.length - 1];
  }

  // ---------- Texto ----------
  function cleanText(v, max) {
    if (typeof v !== 'string') return '';
    // remove caracteres de controle e limita tamanho
    return v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
  }
  function escapeHTML(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function greeting(hour) { return hour < 5 ? 'Boa noite' : hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite'; }
  function firstName(name) { return cleanText(name || '', LIMITS.name).split(/\s+/)[0] || ''; }

  // ---------- IDs ----------
  let idCounter = 0;
  function newId(prefix) {
    idCounter = (idCounter + 1) % 1e6;
    let rand = '';
    try {
      const buf = new Uint32Array(2); (globalThis.crypto || {}).getRandomValues(buf);
      rand = buf[0].toString(36) + buf[1].toString(36);
    } catch (e) { rand = Math.random().toString(36).slice(2); }
    return (prefix || 't') + Date.now().toString(36) + idCounter.toString(36) + rand.slice(0, 6);
  }
  const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
  function isId(v) { return typeof v === 'string' && ID_RE.test(v); }

  // ---------- Modelos padrão ----------
  function defaultTemplates() {
    return {
      plantao: [
        { id: 'p1', time: '06:30', title: 'Café da manhã', detail: 'Comer com calma antes de sair' },
        { id: 'p2', time: '06:40', title: 'Separar o jaleco', detail: 'Uniforme e crachá' },
        { id: 'p3', time: '07:00', title: 'Preparar a mochila', detail: 'Confira o que precisa levar' },
        { id: 'p4', time: '08:00', title: 'Revisar a passagem', detail: 'Priorize o que não pode esperar' },
        { id: 'p5', time: '12:30', title: 'Pausa e hidratação', detail: 'Faça uma pausa quando puder' }
      ],
      folga: [
        { id: 'f1', time: '08:00', title: 'Caminhar 20 minutos', detail: 'No seu ritmo' },
        { id: 'f2', time: '10:00', title: 'Ligar para a família', detail: 'Um momento sem pressa' },
        { id: 'f3', time: '11:30', title: 'Preparar a marmita', detail: 'Deixe o próximo plantão mais leve' }
      ],
      comum: [
        { id: 'c1', time: '07:00', title: 'Começar o dia', detail: 'Água, luz natural e calma' },
        { id: 'c2', time: '09:00', title: 'Prioridade do dia', detail: 'Uma coisa importante por vez' },
        { id: 'c3', time: '12:30', title: 'Pausa para almoço', detail: 'Longe das telas' },
        { id: 'c4', time: '21:30', title: 'Desacelerar', detail: 'Preparar o dia seguinte' }
      ]
    };
  }
  const SUGGESTIONS = [
    ['Alongar', 'Dez minutos antes de sair', '06:50'],
    ['Ligar para a família', 'Um momento sem pressa', '10:00'],
    ['Preparar a marmita', 'Deixe o próximo dia mais leve', '11:30'],
    ['Beber água', 'Uma pausa para se hidratar', '09:00'],
    ['Caminhar 20 minutos', 'No seu ritmo', '08:00'],
    ['Dormir cedo', 'Descanso também é parte da escala', '22:00'],
    ['Organizar a casa', 'Uma pequena tarefa só', '15:00'],
    ['Ler um pouco', 'Dez páginas já contam', '20:30']
  ];

  function defaultSettings() {
    return { name: '', mode: 'unsure', preset: '24x72', work: 1, rest: 3, anchor: '', turno: '', avatar: '', avatarIcon: '', vacations: [] };
  }
  function emptyData() {
    return { version: DATA_VERSION, settings: defaultSettings(), templates: { plantao: [], folga: [], comum: [] }, overrides: {}, checks: {}, dayExtras: {} };
  }
  function freshData(name, mode) {
    const d = emptyData();
    d.settings.name = cleanText(name || '', LIMITS.name);
    d.settings.mode = MODES.includes(mode) ? mode : 'unsure';
    if (d.settings.mode !== 'unsure') d.templates = defaultTemplates();
    return d;
  }

  // ---------- Sanitização / migração ----------
  // Aceita dados de qualquer origem (nuvem, backup, versão antiga) e devolve
  // apenas campos conhecidos, com tipos e tamanhos válidos. Nunca lança.
  function sanitizeTask(t, prefix) {
    if (!t || typeof t !== 'object') return null;
    const title = cleanText(t.title, LIMITS.title);
    if (!title) return null;
    const out = {
      id: isId(t.id) ? t.id : newId(prefix),
      time: isTimeStr(t.time) ? t.time : '',
      title,
      detail: cleanText(t.detail, LIMITS.detail)
    };
    // lembrete só faz sentido com horário; minutos antes do horário
    if (out.time && REMIND_OPTIONS.includes(t.remind)) out.remind = t.remind;
    return out;
  }
  function sanitizeList(list, prefix, max) {
    if (!Array.isArray(list)) return [];
    const seen = new Set(), out = [];
    for (const raw of list) {
      const t = sanitizeTask(raw, prefix);
      if (!t) continue;
      if (seen.has(t.id)) t.id = newId(prefix);
      seen.add(t.id); out.push(t);
      if (out.length >= max) break;
    }
    return out;
  }
  function sanitizeVacations(s) {
    const list = [];
    if (Array.isArray(s.vacations)) {
      for (const v of s.vacations) if (v && isDateStr(v.start) && isDateStr(v.end)) list.push({ start: v.start, end: v.end });
    }
    // formato v1: vacStart / vacEnd
    if (isDateStr(s.vacStart) && isDateStr(s.vacEnd)) list.push({ start: s.vacStart, end: s.vacEnd });
    return list
      .map(v => v.start <= v.end ? v : { start: v.end, end: v.start })
      .filter((v, i, a) => a.findIndex(o => o.start === v.start && o.end === v.end) === i)
      .sort((a, b) => a.start.localeCompare(b.start))
      .slice(0, 20);
  }
  function clampInt(v, min, max, fallback) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  }
  function presetFor(work, rest) {
    for (const [k, p] of Object.entries(PRESETS)) if (p.work === work && p.rest === rest) return k;
    return 'outra';
  }
  function sanitizeSettings(s, hadVersion) {
    s = s && typeof s === 'object' ? s : {};
    const work = clampInt(s.work, 1, LIMITS.cycleMax, 1);
    const rest = clampInt(s.rest, 1, LIMITS.cycleMax, 3);
    const anchor = isDateStr(s.anchor) ? s.anchor : '';
    let mode = MODES.includes(s.mode) ? s.mode : null;
    // dados v1 não tinham "mode": quem usava o app antigo trabalhava em escala
    if (!mode) mode = hadVersion >= 2 ? 'unsure' : 'escala';
    return {
      name: cleanText(s.name, LIMITS.name),
      mode,
      preset: ['24x72', '24x48', '12x36', 'outra'].includes(s.preset) && (s.preset === 'outra' || presetFor(work, rest) === s.preset) ? s.preset : presetFor(work, rest),
      work, rest, anchor,
      turno: cleanText(s.turno, LIMITS.turno),
      avatar: AVATAR_COLORS.includes(s.avatar) ? s.avatar : '',
      avatarIcon: AVATAR_ICONS.includes(s.avatarIcon) ? s.avatarIcon : '',
      vacations: sanitizeVacations(s)
    };
  }
  function sanitizeOverrides(o) {
    const out = {};
    if (!o || typeof o !== 'object') return out;
    for (const [k, v] of Object.entries(o)) if (isDateStr(k) && DAY_TYPES.includes(v)) out[k] = v;
    return out;
  }
  function sanitizeChecks(c) {
    const out = {};
    if (!c || typeof c !== 'object') return out;
    for (const [date, entries] of Object.entries(c)) {
      if (!isDateStr(date) || !entries || typeof entries !== 'object') continue;
      const day = {};
      for (const [id, e] of Object.entries(entries)) {
        if (!isId(id)) continue;
        if (typeof e === 'boolean') { if (e) day[id] = { status: 'done' }; continue; }
        if (!e || typeof e !== 'object') continue;
        const status = STATUSES.includes(e.status) ? e.status : (e.done ? 'done' : 'todo');
        const entry = { status };
        if (isTimeStr(e.time)) entry.time = e.time;
        if (status !== 'todo' || entry.time) day[id] = entry;
      }
      if (Object.keys(day).length) out[date] = day;
    }
    return out;
  }
  function sanitizeExtras(x) {
    const out = {};
    if (!x || typeof x !== 'object') return out;
    for (const [date, list] of Object.entries(x)) {
      if (!isDateStr(date)) continue;
      const clean = sanitizeList(list, 'x', LIMITS.extrasPerDay);
      if (clean.length) out[date] = clean;
    }
    return out;
  }
  function sanitizeData(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    // objeto sem "version" = formato v1 (Minha Rotina); qualquer outra coisa = vazio atual
    const version = typeof r.version === 'number' ? r.version : (r === raw ? 1 : DATA_VERSION);
    const tpl = r.templates && typeof r.templates === 'object' ? r.templates : {};
    const templates = {
      plantao: sanitizeList(tpl.plantao, 'p', LIMITS.tasksPerTemplate),
      folga: sanitizeList(tpl.folga, 'f', LIMITS.tasksPerTemplate),
      comum: Array.isArray(tpl.comum) ? sanitizeList(tpl.comum, 'c', LIMITS.tasksPerTemplate) : null
    };
    // v1 não tinha "Dia comum": dias sem escala usavam a lista de folga
    if (templates.comum === null) templates.comum = version >= 2 ? [] : templates.folga.map(t => ({ ...t, id: newId('c') }));
    return {
      version: DATA_VERSION,
      settings: sanitizeSettings(r.settings, version),
      templates,
      overrides: sanitizeOverrides(r.overrides),
      checks: sanitizeChecks(r.checks),
      dayExtras: sanitizeExtras(r.dayExtras)
    };
  }
  // Remove histórico muito antigo para manter o documento pequeno (cota gratuita).
  function pruneHistory(data, today) {
    const limit = addDays(today, -LIMITS.historyDays);
    for (const key of ['checks', 'dayExtras', 'overrides']) {
      for (const date of Object.keys(data[key])) if (date < limit) delete data[key][date];
    }
    return data;
  }

  // Serialização canônica (chaves ordenadas) para comparar cópias de forma estável.
  function canonical(v) {
    if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
    return JSON.stringify(v === undefined ? null : v);
  }
  function hash(str) { // cyrb53
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) { const ch = str.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }

  // Decide o que fazer quando a nuvem e o aparelho divergem.
  // base = hash da última versão que sabemos estar igual nas duas pontas.
  function resolveSync(localHash, cloudHash, baseHash) {
    if (!cloudHash && !localHash) return 'init';
    if (!cloudHash) return 'ask'; // nunca envia sozinho dados locais sem confirmação
    if (!localHash || localHash === cloudHash) return 'cloud';
    if (baseHash && localHash === baseHash) return 'cloud';   // só a nuvem mudou
    if (baseHash && cloudHash === baseHash) return 'push';    // só o aparelho mudou (ex.: offline)
    return 'ask';                                              // as duas mudaram
  }

  // ---------- Escala ----------
  function isVacation(settings, date) {
    return settings.vacations.some(v => date >= v.start && date <= v.end);
  }
  function autoType(settings, date) {
    if (settings.mode !== 'escala' || !settings.anchor) return null;
    const cycle = settings.work + settings.rest;
    const diff = ((daysBetween(settings.anchor, date) % cycle) + cycle) % cycle;
    return diff < settings.work ? 'plantao' : 'folga';
  }
  function dayType(data, date) {
    if (data.overrides[date]) return data.overrides[date];
    if (isVacation(data.settings, date)) return data.settings.mode === 'escala' ? 'folga' : 'comum';
    return autoType(data.settings, date) || 'comum';
  }
  function cycleInfo(settings, date) {
    if (settings.mode !== 'escala' || !settings.anchor) return null;
    const cycle = settings.work + settings.rest;
    const pos = ((daysBetween(settings.anchor, date) % cycle) + cycle) % cycle;
    const pattern = Array.from({ length: cycle }, (_, i) => (i < settings.work ? 'plantao' : 'folga'));
    return { cycle, index: pos, pattern };
  }
  function nextShifts(data, from, count, horizon) {
    const out = [];
    for (let i = 0; i < (horizon || 120) && out.length < count; i++) {
      const d = addDays(from, i);
      if (dayType(data, d) === 'plantao') out.push(d);
    }
    return out;
  }
  function scaleLabel(settings) {
    if (settings.preset !== 'outra') return settings.preset;
    return `${settings.work} de plantão × ${settings.rest} de folga`;
  }

  // ---------- Tarefas do dia ----------
  function getState(data, date, id) {
    const e = (data.checks[date] || {})[id];
    return { status: e && STATUSES.includes(e.status) ? e.status : 'todo', time: e && e.time ? e.time : '' };
  }
  function tasksForDay(data, date) {
    const type = dayType(data, date);
    const base = (data.templates[type] || []).map(t => ({ ...t, extra: false }));
    const extra = (data.dayExtras[date] || []).map(t => ({ ...t, extra: true }));
    return [...base, ...extra]
      .map(t => { const st = getState(data, date, t.id); return { ...t, status: st.status, time: st.time || t.time }; })
      .filter(t => t.status !== 'postponed')
      .sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99') || a.title.localeCompare(b.title));
  }
  function setStatus(data, date, id, status) {
    if (!STATUSES.includes(status) || !isDateStr(date) || !isId(id)) return false;
    const day = data.checks[date] || (data.checks[date] = {});
    const cur = day[id] || {};
    if (status === 'todo' && !cur.time) delete day[id];
    else day[id] = { ...cur, status };
    if (!Object.keys(day).length) delete data.checks[date];
    return true;
  }
  // Adiar: tarefa fixa some de hoje e entra como avulsa amanhã; avulsa é movida.
  function postpone(data, date, id) {
    const tomorrow = addDays(date, 1);
    const extras = data.dayExtras[date] || [];
    const idx = extras.findIndex(t => t.id === id);
    let task;
    if (idx >= 0) {
      task = extras.splice(idx, 1)[0];
      if (!extras.length) delete data.dayExtras[date];
      if (data.checks[date]) { delete data.checks[date][id]; if (!Object.keys(data.checks[date]).length) delete data.checks[date]; }
    } else {
      const tpl = data.templates[dayType(data, date)] || [];
      const t = tpl.find(x => x.id === id);
      if (!t) return null;
      task = { ...t };
      setStatus(data, date, id, 'postponed');
    }
    const moved = { id: newId('x'), time: task.time || '', title: task.title, detail: task.detail || '' };
    (data.dayExtras[tomorrow] || (data.dayExtras[tomorrow] = [])).push(moved);
    return moved;
  }
  function progress(tasks) {
    const done = tasks.filter(t => t.status === 'done').length;
    return { done, total: tasks.length, pct: tasks.length ? Math.round((done / tasks.length) * 100) : 0 };
  }

  // ---------- Lembretes ----------
  // Momento (Date local) em que o lembrete de uma tarefa deve tocar.
  function reminderAt(date, task) {
    if (!task.time || !REMIND_OPTIONS.includes(task.remind)) return null;
    const [h, m] = task.time.split(':').map(Number);
    const d = parseDate(date); d.setHours(h, m - task.remind, 0, 0);
    return d;
  }
  function reminderKey(date, task) { return `${date}|${task.id}|${task.time}|${task.remind}`; }
  // Lembretes que já deveriam ter tocado nos últimos `graceMin` minutos e ainda não tocaram.
  // Tarefas concluídas ou adiadas não avisam. Olha ontem/hoje/amanhã por causa da virada do dia.
  function dueReminders(data, now, notified, graceMin) {
    const grace = (graceMin == null ? 10 : graceMin) * 60000;
    const today = toDateStr(now), out = [];
    for (const date of [addDays(today, -1), today, addDays(today, 1)]) {
      for (const t of tasksForDay(data, date)) {
        if (t.status === 'done') continue;
        const at = reminderAt(date, t);
        if (!at) continue;
        const diff = now - at, key = reminderKey(date, t);
        if (diff >= 0 && diff <= grace && !(notified && notified.has(key))) out.push({ key, date, task: t, at });
      }
    }
    return out.sort((a, b) => a.at - b.at);
  }
  function remindLabel(min) {
    return min === 0 ? 'Na hora' : min < 60 ? `${min} min antes` : `${min / 60} h antes`;
  }

  // ---------- Exportar para a agenda do celular (iCalendar / .ics) ----------
  function icsEscape(s) { return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n'); }
  function icsFold(line) { // linhas de no máx. 75 caracteres (RFC 5545)
    const parts = []; let rest = line;
    while (rest.length > 74) { parts.push(rest.slice(0, 74)); rest = ' ' + rest.slice(74); }
    parts.push(rest); return parts.join('\r\n');
  }
  function buildICS(events, stamp) {
    const st = stamp || new Date();
    const dtstamp = st.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Revezo//Rotina//PT-BR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
    for (const { date, task } of events) {
      if (!isDateStr(date) || !task || !task.title) continue;
      const d = date.replace(/-/g, '');
      lines.push('BEGIN:VEVENT', `UID:${task.id}-${d}@revezo`, `DTSTAMP:${dtstamp}`);
      if (task.time) {
        lines.push(`DTSTART:${d}T${task.time.replace(':', '')}00`, 'DURATION:PT30M');
      } else {
        lines.push(`DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${addDays(date, 1).replace(/-/g, '')}`);
      }
      lines.push(`SUMMARY:${icsEscape(task.title)}`);
      if (task.detail) lines.push(`DESCRIPTION:${icsEscape(task.detail)}`);
      if (task.time && REMIND_OPTIONS.includes(task.remind)) {
        lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(task.title)}`, `TRIGGER:-PT${task.remind}M`, 'END:VALARM');
      }
      lines.push('END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return lines.map(icsFold).join('\r\n') + '\r\n';
  }

  return {
    DATA_VERSION, DAY_TYPES, STATUSES, MODES, AVATAR_COLORS, AVATAR_ICONS, PRESETS, LIMITS, SUGGESTIONS, MONTHS, WEEK_SHORT,
    toDateStr, parseDate, isDateStr, isTimeStr, addDays, daysBetween, fmtDM, weekdayShort, weekdayLong, joinPt,
    cleanText, escapeHTML, greeting, firstName, newId, isId,
    defaultTemplates, defaultSettings, emptyData, freshData,
    sanitizeData, pruneHistory, canonical, hash, resolveSync, presetFor,
    isVacation, autoType, dayType, cycleInfo, nextShifts, scaleLabel,
    getState, tasksForDay, setStatus, postpone, progress,
    REMIND_OPTIONS, reminderAt, reminderKey, dueReminders, remindLabel, buildICS
  };
});
