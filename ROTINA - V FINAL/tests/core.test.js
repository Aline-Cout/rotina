// Testes da lógica do Revezo. Rode com:  node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../core.js');

const escala = (over = {}) => {
  const d = C.freshData('Aline', 'escala');
  Object.assign(d.settings, { preset: '24x72', work: 1, rest: 3, anchor: '2026-11-18' }, over);
  return C.sanitizeData(d);
};

test('datas: validação, soma e diferença (inclusive horário de verão e anos bissextos)', () => {
  assert.equal(C.isDateStr('2026-02-29'), false);
  assert.equal(C.isDateStr('2028-02-29'), true);
  assert.equal(C.isDateStr('2026-13-01'), false);
  assert.equal(C.isDateStr('<script>'), false);
  assert.equal(C.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(C.daysBetween('2026-11-18', '2026-11-22'), 4);
  assert.equal(C.daysBetween('2026-11-22', '2026-11-18'), -4);
  assert.equal(C.daysBetween('2026-03-01', '2026-11-01'), 245);
  assert.equal(C.isTimeStr('07:00'), true);
  assert.equal(C.isTimeStr('24:00'), false);
});

test('escala 24x72: ciclo de 4 dias, inclusive antes da data de referência', () => {
  const d = escala();
  assert.equal(C.dayType(d, '2026-11-18'), 'plantao');
  assert.equal(C.dayType(d, '2026-11-19'), 'folga');
  assert.equal(C.dayType(d, '2026-11-21'), 'folga');
  assert.equal(C.dayType(d, '2026-11-22'), 'plantao');
  assert.equal(C.dayType(d, '2026-11-14'), 'plantao');
  assert.equal(C.dayType(d, '2026-11-13'), 'folga');
  assert.deepEqual(C.nextShifts(d, '2026-11-16', 4), ['2026-11-18', '2026-11-22', '2026-11-26', '2026-11-30']);
  assert.deepEqual(C.cycleInfo(d.settings, '2026-11-19'), { cycle: 4, index: 1, pattern: ['plantao', 'folga', 'folga', 'folga'] });
});

test('escala 12x36 e personalizada', () => {
  const d = escala({ preset: '12x36', work: 1, rest: 1 });
  assert.equal(C.dayType(d, '2026-11-19'), 'folga');
  assert.equal(C.dayType(d, '2026-11-20'), 'plantao');
  const o = escala({ preset: 'outra', work: 2, rest: 2 });
  assert.equal(C.scaleLabel(o.settings), '2 de plantão × 2 de folga');
  assert.deepEqual(['18', '19', '20', '21'].map(x => C.dayType(o, '2026-11-' + x)), ['plantao', 'plantao', 'folga', 'folga']);
});

test('ajuste manual e férias têm prioridade sobre a escala', () => {
  const d = escala();
  d.settings.vacations = [{ start: '2026-11-20', end: '2026-11-25' }];
  assert.equal(C.dayType(d, '2026-11-22'), 'folga');   // seria plantão
  d.overrides['2026-11-22'] = 'plantao';
  assert.equal(C.dayType(d, '2026-11-22'), 'plantao');
  d.overrides['2026-11-19'] = 'comum';
  assert.equal(C.dayType(d, '2026-11-19'), 'comum');
});

test('modos "parecidos" e "ainda não sei" usam o dia comum', () => {
  const s = C.sanitizeData(C.freshData('A', 'similar'));
  assert.equal(C.dayType(s, '2026-11-18'), 'comum');
  assert.ok(s.templates.comum.length > 0);
  const u = C.sanitizeData(C.freshData('A', 'unsure'));
  assert.equal(C.dayType(u, '2026-11-18'), 'comum');
  assert.equal(u.templates.comum.length, 0);
});

test('quadro: mover, adiar e progresso', () => {
  const d = escala();
  const day = '2026-11-18';
  const tasks = C.tasksForDay(d, day);
  assert.equal(tasks.length, 5);
  assert.deepEqual(tasks.map(t => t.time), [...tasks.map(t => t.time)].sort());
  assert.equal(C.setStatus(d, day, tasks[0].id, 'done'), true);
  assert.equal(C.setStatus(d, day, tasks[1].id, 'doing'), true);
  assert.equal(C.setStatus(d, day, tasks[1].id, 'invalido'), false);
  assert.deepEqual(C.progress(C.tasksForDay(d, day)), { done: 1, total: 5, pct: 20 });
  // adiar tarefa fixa: some hoje e aparece amanhã como avulsa
  const moved = C.postpone(d, day, tasks[2].id);
  assert.ok(moved);
  assert.equal(C.tasksForDay(d, day).length, 4);
  assert.ok(C.tasksForDay(d, '2026-11-19').some(t => t.extra && t.title === tasks[2].title));
  // voltar para "a fazer" limpa o registro
  C.setStatus(d, day, tasks[0].id, 'todo');
  assert.equal(d.checks[day][tasks[0].id], undefined);
});

test('adiar tarefa avulsa move para o dia seguinte', () => {
  const d = escala();
  d.dayExtras['2026-11-18'] = [{ id: 'x1', time: '', title: 'Ligar', detail: '' }];
  C.postpone(d, '2026-11-18', 'x1');
  assert.equal(d.dayExtras['2026-11-18'], undefined);
  assert.equal(d.dayExtras['2026-11-19'].length, 1);
});

test('sanitização: descarta campos desconhecidos, ids perigosos e tamanhos abusivos', () => {
  const evil = {
    version: 2, hacker: true,
    settings: { name: 'A'.repeat(500), mode: 'root', work: 9999, rest: -5, anchor: '"><img src=x onerror=alert(1)>', vacations: [{ start: 'x', end: 'y' }] },
    templates: {
      plantao: [{ id: "a');alert(1);//", time: '25:99', title: '<b>oi</b>', detail: 7 }, { title: '' }, null, 'texto'],
      folga: 'não é lista',
      outro: [{ id: 'z', title: 'z' }]
    },
    overrides: { '2026-11-18': 'plantao', 'x': 'folga', '2026-11-19': 'admin' },
    checks: { '2026-11-18': { 'ok_id': { status: 'done', time: '07:00' }, 'bad id!': { status: 'done' }, legacy: true } },
    dayExtras: { '2026-11-18': Array.from({ length: 500 }, (_, i) => ({ id: 'e' + i, title: 'x' })) }
  };
  const d = C.sanitizeData(evil);
  assert.deepEqual(Object.keys(d).sort(), ['checks', 'dayExtras', 'overrides', 'settings', 'templates', 'version']);
  assert.equal(d.settings.name.length, C.LIMITS.name);
  assert.equal(d.settings.mode, 'unsure');
  assert.equal(d.settings.work, C.LIMITS.cycleMax);
  assert.equal(d.settings.rest, 1);
  assert.equal(d.settings.anchor, '');
  assert.deepEqual(d.settings.vacations, []);
  assert.equal(d.templates.plantao.length, 1);
  assert.ok(C.isId(d.templates.plantao[0].id), 'id inseguro foi trocado');
  assert.equal(d.templates.plantao[0].time, '');
  assert.equal(d.templates.plantao[0].title, '<b>oi</b>'); // texto preservado; o escape é feito ao exibir
  assert.equal(d.templates.plantao[0].detail, '');
  assert.deepEqual(d.templates.folga, []);
  assert.equal(d.templates.outro, undefined);
  assert.deepEqual(d.overrides, { '2026-11-18': 'plantao' });
  assert.deepEqual(Object.keys(d.checks['2026-11-18']).sort(), ['legacy', 'ok_id']);
  assert.equal(d.dayExtras['2026-11-18'].length, C.LIMITS.extrasPerDay);
  assert.equal(C.sanitizeData(null).version, C.DATA_VERSION);
  assert.equal(C.sanitizeData('lixo').settings.mode, 'unsure');
});

test('escapeHTML neutraliza HTML e atributos', () => {
  assert.equal(C.escapeHTML(`<img src=x onerror="a('b')">&`), '&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;');
});

test('migração dos dados da versão anterior (Minha Rotina v1)', () => {
  const v1 = {
    version: 1,
    settings: { turno: 'Delta', work: 1, rest: 3, anchor: '2026-11-18', vacStart: '2026-12-20', vacEnd: '2026-12-31' },
    templates: { folga: [{ id: 'f1', time: '07:00', title: '☀️ Começar o dia', detail: '' }], plantao: [{ id: 'p1', time: '06:00', title: 'Sair', detail: '' }] },
    overrides: {}, checks: { '2026-11-18': { p1: true, f1: { done: false, time: '08:00' } } }, dayExtras: {}
  };
  const d = C.sanitizeData(v1);
  assert.equal(d.version, 2);
  assert.equal(d.settings.mode, 'escala');
  assert.equal(d.settings.preset, '24x72');
  assert.deepEqual(d.settings.vacations, [{ start: '2026-12-20', end: '2026-12-31' }]);
  assert.equal(d.templates.comum.length, 1);
  assert.equal(d.templates.comum[0].title, '☀️ Começar o dia');
  assert.deepEqual(d.checks['2026-11-18'].p1, { status: 'done' });
  assert.deepEqual(d.checks['2026-11-18'].f1, { status: 'todo', time: '08:00' });
  // reaplicar a sanitização não muda nada (idempotente)
  assert.equal(C.canonical(C.sanitizeData(d)), C.canonical(d));
});

test('histórico antigo é podado para caber na cota gratuita', () => {
  const d = escala();
  d.checks['2024-01-01'] = { a: { status: 'done' } };
  d.checks['2026-11-01'] = { a: { status: 'done' } };
  C.pruneHistory(d, '2026-12-01');
  assert.equal(d.checks['2024-01-01'], undefined);
  assert.ok(d.checks['2026-11-01']);
});

test('comparação canônica ignora a ordem das chaves', () => {
  assert.equal(C.canonical({ b: 1, a: { d: 2, c: [1, { y: 1, x: 2 }] } }), C.canonical({ a: { c: [1, { x: 2, y: 1 }], d: 2 }, b: 1 }));
  assert.notEqual(C.hash('a'), C.hash('b'));
});

test('decisão de sincronização nunca perde alterações em silêncio', () => {
  assert.equal(C.resolveSync('L', 'L', null), 'cloud');      // iguais
  assert.equal(C.resolveSync(null, 'N', null), 'cloud');     // aparelho novo
  assert.equal(C.resolveSync('B', 'N', 'B'), 'cloud');       // só a nuvem mudou
  assert.equal(C.resolveSync('L', 'B', 'B'), 'push');        // só o aparelho mudou (offline)
  assert.equal(C.resolveSync('L', 'N', 'B'), 'ask');         // as duas mudaram
  assert.equal(C.resolveSync('L', 'N', null), 'ask');        // sem histórico: pergunta
  assert.equal(C.resolveSync('L', null, null), 'ask');       // nuvem vazia com dados locais: pergunta
});

test('saudação e nomes', () => {
  assert.equal(C.greeting(7), 'Bom dia');
  assert.equal(C.greeting(14), 'Boa tarde');
  assert.equal(C.greeting(21), 'Boa noite');
  assert.equal(C.greeting(2), 'Boa noite');
  assert.equal(C.firstName('  Aline Silva '), 'Aline');
  assert.equal(C.joinPt(['18/11', '22/11', '26/11']), '18/11, 22/11 e 26/11');
});

test('cor do avatar: aceita só cores da paleta', () => {
  const d = C.freshData('A', 'similar');
  d.settings.avatar = 'latao';
  assert.equal(C.sanitizeData(d).settings.avatar, 'latao');
  d.settings.avatar = 'red;background:url(x)';
  assert.equal(C.sanitizeData(d).settings.avatar, '');
  assert.equal(C.sanitizeData({ version: 2 }).settings.avatar, '');
});

test('estilo do avatar: aceita só mulher, homem ou pessoa', () => {
  const d = C.freshData('A', 'similar');
  for (const ok of ['mulher', 'homem', 'pessoa']) { d.settings.avatarIcon = ok; assert.equal(C.sanitizeData(d).settings.avatarIcon, ok); }
  d.settings.avatarIcon = '<svg onload=alert(1)>';
  assert.equal(C.sanitizeData(d).settings.avatarIcon, '');
});

test('lembrete: só com horário e valores permitidos', () => {
  const d = C.freshData('A', 'similar');
  d.templates.comum = [
    { id: 'a', time: '09:00', title: 'Com lembrete', remind: 15 },
    { id: 'b', time: '', title: 'Sem horário', remind: 15 },
    { id: 'c', time: '10:00', title: 'Valor estranho', remind: 7 },
    { id: 'e', time: '10:00', title: 'Texto', remind: '15' }
  ];
  const s = C.sanitizeData(d).templates.comum;
  assert.equal(s[0].remind, 15);
  assert.equal('remind' in s[1], false);
  assert.equal('remind' in s[2], false);
  assert.equal('remind' in s[3], false);
  assert.equal(C.remindLabel(0), 'Na hora');
  assert.equal(C.remindLabel(15), '15 min antes');
  assert.equal(C.remindLabel(60), '1 h antes');
});

test('lembretes devidos: janela, concluídas, já avisados e virada do dia', () => {
  const d = C.sanitizeData(C.freshData('A', 'similar'));
  d.templates.comum = [
    { id: 'a', time: '09:00', title: 'Remédio', detail: '', remind: 15 },
    { id: 'b', time: '09:00', title: 'Na hora', detail: '', remind: 0 },
    { id: 'c', time: '00:05', title: 'Madrugada', detail: '', remind: 10 }
  ];
  const at = (s) => new Date(s);
  assert.deepEqual(C.dueReminders(d, at('2026-12-01T08:44:00'), new Set()).map(x => x.task.id), []);
  assert.deepEqual(C.dueReminders(d, at('2026-12-01T08:45:00'), new Set()).map(x => x.task.id), ['a']);
  assert.deepEqual(C.dueReminders(d, at('2026-12-01T08:54:00'), new Set()).map(x => x.task.id), ['a']);
  assert.deepEqual(C.dueReminders(d, at('2026-12-01T09:00:00'), new Set()).map(x => x.task.id), ['b']); // 'a' passou da tolerância
  assert.deepEqual(C.dueReminders(d, at('2026-12-01T09:30:00'), new Set()).map(x => x.task.id), []); // passou da tolerância
  const key = C.reminderKey('2026-12-01', d.templates.comum[0]);
  assert.deepEqual(C.dueReminders(d, at('2026-12-01T08:50:00'), new Set([key])).map(x => x.task.id), []);
  C.setStatus(d, '2026-12-01', 'b', 'done');
  assert.deepEqual(C.dueReminders(d, at('2026-12-01T09:00:00'), new Set()).map(x => x.task.id), []);
  // 00:05 com 10 min de antecedência toca às 23:55 do dia anterior
  const late = C.dueReminders(d, at('2026-12-01T23:56:00'), new Set());
  assert.deepEqual(late.map(x => [x.task.id, x.date]), [['c', '2026-12-02']]);
});

test('arquivo de agenda (.ics) com alarme e texto escapado', () => {
  const ics = C.buildICS([
    { date: '2026-12-10', task: { id: 'x1', time: '14:30', title: 'Consulta; retorno, sala 2', detail: 'linha1\nlinha2', remind: 30 } },
    { date: '2026-12-11', task: { id: 'x2', time: '', title: 'Dia todo' } },
    { date: 'invalida', task: { id: 'x3', time: '10:00', title: 'Ignorada' } }
  ], new Date('2026-12-01T12:00:00Z'));
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.ok(ics.includes('DTSTART:20261210T143000'));
  assert.ok(ics.includes(String.raw`SUMMARY:Consulta\; retorno\, sala 2`));
  assert.ok(ics.includes(String.raw`DESCRIPTION:linha1\nlinha2`));
  assert.ok(ics.includes('TRIGGER:-PT30M'));
  assert.ok(ics.includes('DTSTART;VALUE=DATE:20261211'));
  assert.ok(ics.includes('DTEND;VALUE=DATE:20261212'));
  assert.ok(!ics.includes('Ignorada'));
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 2);
  assert.equal((ics.match(/BEGIN:VALARM/g) || []).length, 1);
  assert.ok(ics.split('\r\n').every(l => l.length <= 75));
});
