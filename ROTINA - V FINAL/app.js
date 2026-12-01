/* Revezo · interface, conta e sincronização.
 * Regras de segurança deste arquivo:
 *  - nenhum handler inline (a CSP bloqueia); tudo via data-action / data-nav;
 *  - todo texto do usuário passa por esc() antes de virar HTML;
 *  - todo dado externo (nuvem, backup, localStorage) passa por C.sanitizeData().
 */
(() => {
'use strict';
const C = window.RevezoCore;
const $ = id => document.getElementById(id);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = C.escapeHTML;

const APP_URL = 'https://aline-cout.github.io/rotina/ROTINA%20-%20V%20FINAL/ROTINA.html';
// Preencha antes do lançamento (aparece em Privacidade e ajuda). Vazio = mostra o espaço reservado.
const CONTACT_EMAIL = '';

const K = {
  data: uid => `revezo:data:${uid}`,
  base: uid => `revezo:base:${uid}`,
  pending: uid => `revezo:pending:${uid}`,
  local: 'revezo:data:local',
  legacyUser: uid => `rotinaAppData:user:${uid}`,
  legacy: 'rotinaAppData',
  legacyHandled: 'revezo:legacyHandled'
};
const LEGACY_KEYS = ['appSettings', 'appTemplates', 'appOverrides', 'appChecks', 'appDayExtras'];
const store = {
  get(k) { try { const v = localStorage.getItem(k); return v === null ? null : JSON.parse(v); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
};

const TYPE_NAME = { plantao: 'Plantão', folga: 'Folga', comum: 'Dia comum' };
const MODE_NAME = { escala: 'Trabalho em escala', similar: 'Parecidos entre si', unsure: 'Ainda não sei' };
const STATUS_NAME = { todo: 'A fazer', doing: 'Em foco', done: 'Feito' };
const ICON_BELL = '<svg class="bell" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0"/></svg>';
const ICON_TRASH ='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>';

// ---------- Estado ----------
let data = C.emptyData();
let mode = 'cloud';                 // 'cloud' | 'local'
let auth = null, db = null, user = null;
let unsub = null, cloudReady = false, writeTimer = null, writePending = false, syncState = 'idle';
let pendingChoice = null;
let onboardingActive = false, onb = null;
let currentView = 'hoje', tplTab = null, selectedDate = null;
let calY, calM;
let lastToday = today();
let deleteIntent = location.hash === '#excluir-conta';

function today() { return C.toDateStr(new Date()); }
function firebaseConfigured() {
  const c = window.ROUTINA_FIREBASE_CONFIG || {};
  return !!(c.apiKey && c.authDomain && c.projectId && c.appId && !String(c.apiKey).includes('PREENCHER'));
}
function userName() { return data.settings.name || (user && user.displayName) || ''; }

// ============================================================
// Telas
// ============================================================
const SCREENS = ['welcome', 'login', 'signup', 'onbMode', 'onbScale', 'verify', 'dataChoice', 'app'];
function showScreen(id) {
  for (const s of SCREENS) $(s).hidden = s !== id;
  $('boot').classList.add('done');
  window.scrollTo(0, 0);
  if (id === 'app') { renderAll(); return; }
  const h = $(id).querySelector('h1');
  if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
}
function setMsg(id, text, error = false) { const el = $(id); el.textContent = text || ''; el.classList.toggle('error', !!error); }
function showMessage(title, text) {
  pendingChoice = null;
  $('dataChoiceTitle').textContent = title;
  $('dataChoiceText').textContent = text;
  $('choiceCloud').hidden = true; $('choiceDevice').hidden = true; $('choiceEmpty').hidden = true; $('choiceRetry').hidden = false;
  showScreen('dataChoice');
}

// ============================================================
// Inicialização
// ============================================================
function boot() {
  bindEvents();
  const now = new Date(); calY = now.getFullYear(); calM = now.getMonth();
  updateOnline();
  if (!firebaseConfigured()) { startLocal(); return; }
  if (!window.firebase) {
    showMessage('Não foi possível conectar.', 'O serviço de contas não carregou. Confira sua conexão e tente novamente. Seus dados continuam guardados.');
    return;
  }
  try {
    firebase.initializeApp(window.ROUTINA_FIREBASE_CONFIG);
    auth = firebase.auth();
    auth.languageCode = 'pt-BR';
    db = firebase.firestore();
    auth.onAuthStateChanged(onAuth);
  } catch (e) {
    showMessage('Não foi possível iniciar.', 'Recarregue a página. Se o problema continuar, fale com a gente.');
  }
  registerSW();
}

function startLocal() {
  mode = 'local';
  document.body.classList.add('is-local');
  const saved = store.get(K.local) || readLegacy();
  if (saved) { data = C.pruneHistory(C.sanitizeData(saved), today()); persist(); showScreen('app'); maybeDeleteIntent(); ensureName(); }
  else showScreen('welcome');
  registerSW();
}
function readLegacy() {
  const v = store.get(K.legacy);
  if (v) return v;
  if (!LEGACY_KEYS.some(k => { try { return localStorage.getItem(k) !== null; } catch (e) { return false; } })) return null;
  return { version: 1, settings: store.get('appSettings'), templates: store.get('appTemplates'), overrides: store.get('appOverrides'), checks: store.get('appChecks'), dayExtras: store.get('appDayExtras') };
}
function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  const okHost = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
  if (okHost) navigator.serviceWorker.register('sw.js').catch(() => {});
}

// ============================================================
// Conta (Firebase Auth)
// ============================================================
const AUTH_MSG = {
  'auth/invalid-email': 'Confira o endereço de e-mail.',
  'auth/invalid-credential': 'E-mail ou senha inválidos.',
  'auth/wrong-password': 'E-mail ou senha inválidos.',
  'auth/user-not-found': 'E-mail ou senha inválidos.',
  'auth/missing-password': 'Digite sua senha.',
  'auth/email-already-in-use': 'Este e-mail já tem conta. Use “Já tenho conta” para entrar.',
  'auth/weak-password': 'Use pelo menos 8 caracteres, com letras e números.',
  'auth/password-does-not-meet-requirements': 'A senha não atende aos requisitos. Use letras e números, com pelo menos 8 caracteres.',
  'auth/too-many-requests': 'Muitas tentativas. Aguarde alguns minutos e tente de novo.',
  'auth/network-request-failed': 'Sem conexão. Confira sua internet e tente de novo.',
  'auth/user-disabled': 'Esta conta foi desativada.',
  'auth/operation-not-allowed': 'O cadastro por e-mail está indisponível no momento.'
};
const authMsg = (e, fallback) => AUTH_MSG[e && e.code] || fallback;

function onAuth(u) {
  if (!u) {
    stopCloud(); user = null; data = C.emptyData();
    if (onboardingActive) return;
    if (deleteIntent) { $('loginLead').textContent = 'Entre na sua conta para excluí-la junto com seus dados.'; showScreen('login'); }
    else showScreen('welcome');
    return;
  }
  user = u;
  $('userEmail').textContent = u.email || '';
  if (onboardingActive) return;            // cadastro em andamento: o fluxo continua sozinho
  if (!u.emailVerified) { autoVerify(u); return; }
  startCloud();
}
// Se o e-mail foi confirmado em outra aba/aparelho, atualiza sem exigir clique.
async function autoVerify(u) {
  try {
    await u.reload();
    if (auth.currentUser && auth.currentUser.uid === u.uid && auth.currentUser.emailVerified) {
      await auth.currentUser.getIdToken(true);
      user = auth.currentUser; startCloud(); return;
    }
  } catch (e) { /* sem conexão: mostra a tela de confirmação */ }
  if (user && user.uid === u.uid) showVerify();
}

async function submitLogin(e) {
  e.preventDefault();
  const email = $('loginEmail').value.trim(), password = $('loginPassword').value;
  if (!email || !password) { setMsg('loginMsg', 'Preencha e-mail e senha.', true); return; }
  const btn = $('loginSubmit'); btn.disabled = true; setMsg('loginMsg', 'Entrando…');
  try { await auth.signInWithEmailAndPassword(email, password); setMsg('loginMsg', ''); $('loginPassword').value = ''; }
  catch (err) { setMsg('loginMsg', authMsg(err, 'Não foi possível entrar. Tente de novo.'), true); }
  finally { btn.disabled = false; }
}
async function resetPassword() {
  const email = $('loginEmail').value.trim();
  if (!email) { setMsg('loginMsg', 'Digite seu e-mail acima para receber o link.', true); $('loginEmail').focus(); return; }
  try {
    await auth.sendPasswordResetEmail(email, { url: APP_URL, handleCodeInApp: false });
    setMsg('loginMsg', 'Se houver uma conta com esse e-mail, enviamos um link para criar uma nova senha.');
  } catch (err) {
    if (err && err.code === 'auth/invalid-email') setMsg('loginMsg', AUTH_MSG['auth/invalid-email'], true);
    else if (err && err.code === 'auth/too-many-requests') setMsg('loginMsg', AUTH_MSG['auth/too-many-requests'], true);
    else setMsg('loginMsg', 'Se houver uma conta com esse e-mail, enviamos um link para criar uma nova senha.');
  }
}
function passwordProblem(pw) {
  if (pw.length < 8) return 'Use pelo menos 8 caracteres.';
  if (!/[A-Za-zÀ-ÿ]/.test(pw) || !/\d/.test(pw)) return 'Misture letras e números na senha.';
  return '';
}
async function submitSignup(e) {
  e.preventDefault();
  const name = C.cleanText($('signupName').value, C.LIMITS.name);
  if (!name) { setMsg('signupMsg', 'Como podemos te chamar?', true); $('signupName').focus(); return; }
  onb = { name, mode: 'escala', preset: '24x72', work: 1, rest: 3, anchor: today(), showOther: false };
  if (mode === 'local') { onboardingActive = true; goOnbMode(); return; }
  const email = $('signupEmail').value.trim(), password = $('signupPassword').value;
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setMsg('signupMsg', 'Confira o endereço de e-mail.', true); $('signupEmail').focus(); return; }
  const pwErr = passwordProblem(password);
  if (pwErr) { setMsg('signupMsg', pwErr, true); $('signupPassword').focus(); return; }
  const btn = $('signupSubmit'); btn.disabled = true; setMsg('signupMsg', 'Criando sua conta…');
  onboardingActive = true;
  try {
    const cred = await auth.createUserWithEmailAndPassword(email, password);
    user = cred.user;
    $('signupPassword').value = '';
    try { await cred.user.updateProfile({ displayName: name }); } catch (err) { /* opcional */ }
    try { await cred.user.sendEmailVerification({ url: APP_URL, handleCodeInApp: false }); } catch (err) { /* reenviável depois */ }
    setMsg('signupMsg', '');
    goOnbMode();
  } catch (err) {
    onboardingActive = false;
    setMsg('signupMsg', authMsg(err, 'Não foi possível criar a conta. Tente de novo.'), true);
  } finally { btn.disabled = false; }
}
function showVerify() {
  $('verifyText').textContent = `Enviamos um link para ${user && user.email ? user.email : 'o seu e-mail'}. Assim que confirmar, seu dia aparece aqui.`;
  setMsg('verifyMsg', '');
  showScreen('verify');
}
async function verifyCheck() {
  if (!user) return;
  try {
    await user.reload();
    if (auth.currentUser && auth.currentUser.emailVerified) {
      await auth.currentUser.getIdToken(true); // token novo com email_verified para as regras do Firestore
      user = auth.currentUser; startCloud();
    } else setMsg('verifyMsg', 'Ainda não encontramos a confirmação. Abra o link do e-mail e tente de novo.', true);
  } catch (e) { setMsg('verifyMsg', 'Não foi possível conferir agora. Tente em instantes.', true); }
}
async function verifyResend() {
  if (!user) return;
  try { await user.sendEmailVerification({ url: APP_URL, handleCodeInApp: false }); setMsg('verifyMsg', 'Enviamos outro link.'); }
  catch (e) { setMsg('verifyMsg', authMsg(e, 'Não foi possível enviar agora. Tente de novo.'), true); }
}
function isSynced() {
  if (mode !== 'cloud' || !user) return true;
  if (writePending) return false;
  return store.get(K.base(user.uid)) === C.hash(C.canonical(data));
}
function signOut(force) {
  if (mode !== 'cloud' || !auth) return;
  if (!force && cloudReady && !isSynced()) {
    openSheet({
      eyebrow: 'SAIR DA CONTA', title: 'Ainda sincronizando.',
      html: `<p class="muted">Algumas alterações ainda não chegaram à nuvem. Se sair agora, elas ficam só neste aparelho até você entrar de novo.</p><div class="sheet-actions"><button class="btn btn-night" data-sheet="out">Sair mesmo assim</button><button class="btn btn-sand" data-sheet="close">Continuar aqui</button></div>`,
      on: { out: () => { closeSheet(); signOut(true); } }
    });
    return;
  }
  // em aparelhos compartilhados, não deixamos a cópia local de quem saiu
  if (user && isSynced()) { store.del(K.data(user.uid)); store.del(K.base(user.uid)); }
  onboardingActive = false;
  auth.signOut();
}

// ============================================================
// Sincronização (Firestore)
// ============================================================
function docRef(uid) { return db.collection('users').doc(uid).collection('appData').doc('main'); }
function stopCloud() {
  if (unsub) { unsub(); unsub = null; }
  clearTimeout(writeTimer); writePending = false; cloudReady = false; pendingChoice = null;
}
function startCloud() {
  stopCloud();
  const uid = user.uid;
  unsub = docRef(uid).onSnapshot({ includeMetadataChanges: false }, snap => onSnap(uid, snap), err => onSnapError(uid, err));
}
function readLocalFor(uid) {
  const raw = store.get(K.data(uid)) || store.get(K.legacyUser(uid)) || store.get(K.pending(uid));
  return raw ? C.sanitizeData(raw) : null;
}
const hashOf = d => C.hash(C.canonical(d));

function onSnap(uid, snap) {
  if (!user || user.uid !== uid || pendingChoice) return;
  const fromCache = !!(snap.metadata && snap.metadata.fromCache);
  if (snap.exists) {
    const cloud = C.sanitizeData(snap.data());
    const cloudHash = hashOf(cloud);
    if (cloudReady) {                         // atualização ao vivo (outro aparelho ou eco da nossa escrita)
      if (cloudHash === hashOf(data)) { if (!snap.metadata.hasPendingWrites) { store.set(K.base(uid), cloudHash); setSync('synced'); } return; }
      if (writePending || snap.metadata.hasPendingWrites) return;
      data = cloud; persist(); store.set(K.base(uid), cloudHash); setSync('synced'); renderAll();
      return;
    }
    const local = readLocalFor(uid);
    const decision = C.resolveSync(local ? hashOf(local) : null, cloudHash, store.get(K.base(uid)));
    if (decision === 'cloud') { data = cloud; finishLoad(cloudHash, false); }
    else if (decision === 'push') { data = local; finishLoad(cloudHash, true); }
    else askChoice(local, cloud, false);
    return;
  }
  if (cloudReady) return;
  if (fromCache) {                            // sem conexão e sem documento em cache
    const local = readLocalFor(uid);
    if (local) { data = local; finishLoad(null, false); setSync('offline'); }
    else showMessage('Sem conexão.', 'Precisamos de internet para carregar sua conta pela primeira vez neste aparelho. Confira sua conexão e tente de novo.');
    return;
  }
  // Conta sem documento na nuvem
  const pending = store.get(K.pending(uid));
  if (pending) { data = C.sanitizeData(pending); finishLoad(null, true); return; }
  const local = readLocalFor(uid);
  if (local) { askChoice(local, null, false); return; }
  const legacy = store.get(K.legacyHandled) ? null : readLegacy();
  if (legacy) { askChoice(C.sanitizeData(legacy), null, true); return; }
  // conta nova (ou cadastro interrompido): segue para os passos 2 e 3
  onb = { name: C.cleanText(user.displayName || '', C.LIMITS.name), mode: 'escala', preset: '24x72', work: 1, rest: 3, anchor: today(), showOther: false };
  onboardingActive = true;
  goOnbMode();
}
function onSnapError(uid, err) {
  if (!user || user.uid !== uid) return;
  const local = readLocalFor(uid);
  if (cloudReady) { setSync('error'); return; }
  if (local) { data = local; finishLoad(null, false); setSync('error'); return; }
  const denied = err && err.code === 'permission-denied';
  showMessage(denied ? 'Acesso não liberado.' : 'Não foi possível conectar.',
    denied ? 'Confirme seu e-mail e entre de novo. Se o problema continuar, fale com a gente.' : 'Confira sua conexão e tente de novo. Seus dados continuam guardados.');
}
function finishLoad(syncedHash, push) {
  const uid = user.uid;
  C.pruneHistory(data, today());
  cloudReady = true;
  persist();
  store.del(K.pending(uid)); store.del(K.legacyUser(uid));
  if (syncedHash) store.set(K.base(uid), syncedHash);
  const changed = hashOf(data) !== syncedHash;
  setSync(changed ? 'saving' : 'synced');
  if (push || (syncedHash && changed)) scheduleWrite(0);
  showScreen('app');
  maybeDeleteIntent();
  ensureName();
}
function askChoice(local, cloud, legacy) {
  pendingChoice = { local, cloud, legacy };
  const who = user && user.email ? user.email : 'sua conta';
  $('dataChoiceTitle').textContent = cloud ? 'Qual cópia manter?' : 'Há dados neste aparelho.';
  $('dataChoiceText').textContent = cloud
    ? `A cópia deste aparelho e a da nuvem de ${who} mudaram separadamente. Escolha qual manter; a outra será substituída.`
    : legacy
      ? `Encontramos dados de uma versão anterior neste navegador. Eles só vão para ${who} se você escolher.`
      : `Encontramos uma cópia desta conta guardada só neste aparelho. Quer enviá-la para ${who}?`;
  $('choiceCloud').hidden = !cloud;
  $('choiceDevice').hidden = !local;
  $('choiceEmpty').hidden = !!cloud;
  $('choiceRetry').hidden = true;
  showScreen('dataChoice');
}
function resolveChoice(kind) {
  const p = pendingChoice; if (!p || !user) return;
  pendingChoice = null;
  if (p.legacy) store.set(K.legacyHandled, true);
  if (kind === 'cloud') { data = p.cloud; finishLoad(hashOf(p.cloud), false); }
  else if (kind === 'device') { data = p.local; finishLoad(p.cloud ? hashOf(p.cloud) : null, true); }
  else {
    store.del(K.data(user.uid)); store.del(K.legacyUser(user.uid));
    onb = { name: C.cleanText(user.displayName || '', C.LIMITS.name), mode: 'escala', preset: '24x72', work: 1, rest: 3, anchor: today(), showOther: false };
    onboardingActive = true; goOnbMode();
  }
}
function persist() {
  const key = mode === 'local' ? K.local : (user ? K.data(user.uid) : null);
  if (!key) return false;
  data.version = C.DATA_VERSION;
  const ok = store.set(key, JSON.stringify(data));
  if (!ok) toast('Não foi possível salvar neste aparelho. Exporte um backup em Ajustes.');
  return ok;
}
function save() {
  persist();
  if (mode === 'cloud' && cloudReady && user) scheduleWrite(500);
  else setSync('local');
}
function scheduleWrite(delay) {
  writePending = true; setSync(navigator.onLine ? 'saving' : 'offline');
  clearTimeout(writeTimer);
  writeTimer = setTimeout(writeCloud, delay);
}
async function writeCloud() {
  if (!user || !cloudReady) return;
  const uid = user.uid;
  const payload = JSON.parse(JSON.stringify(data));
  const h = hashOf(payload);
  try {
    await docRef(uid).set(payload);
    if (!user || user.uid !== uid) return;
    store.set(K.base(uid), h);
    if (hashOf(data) === h) { writePending = false; setSync('synced'); }
  } catch (e) {
    writePending = false;
    setSync(e && e.code === 'permission-denied' ? 'denied' : 'error');
  }
}
function setSync(state) {
  syncState = state;
  const text = {
    local: 'Salvo neste aparelho', idle: 'Salvo neste aparelho', saving: 'Sincronizando…', synced: 'Sincronizado agora',
    offline: 'Sem conexão · salvo no aparelho', error: 'Não sincronizado · salvo no aparelho', denied: 'Sem permissão para sincronizar'
  }[mode === 'local' ? 'local' : state] || '';
  $$('[data-sync-status]').forEach(el => { el.textContent = text; });
  const detail = $('syncDetail');
  if (detail) detail.textContent = mode === 'local' ? 'Modo local: seus dados ficam só neste aparelho. Faça backups com frequência.' : text;
}
function updateOnline() {
  const off = !navigator.onLine;
  $('offlineBanner').hidden = !off;
  if (mode === 'cloud' && cloudReady) setSync(off ? 'offline' : (writePending ? 'saving' : (isSynced() ? 'synced' : 'error')));
  if (!off && mode === 'cloud' && cloudReady && !isSynced()) scheduleWrite(300);
}

// ============================================================
// Cadastro · passos 2 e 3
// ============================================================
function goOnbMode() {
  $$('[data-name-suffix]').forEach(el => { el.textContent = onb.name ? ', ' + C.firstName(onb.name) : ''; });
  $$('#modeChoices .choice').forEach(b => b.setAttribute('aria-checked', String(b.dataset.mode === onb.mode)));
  syncModeButton();
  showScreen('onbMode');
}
function syncModeButton() { $('onbMode').querySelector('[data-action="onb-mode-next"]').textContent = onb.mode === 'escala' ? 'Continuar' : 'Ver meu dia'; }
function onbModeNext() {
  if (onb.mode === 'escala') { renderOnbScale(); showScreen('onbScale'); }
  else finishOnboarding();
}
function renderOnbScale(focusKey) {
  const t = today();
  const days = Array.from({ length: 7 }, (_, i) => C.addDays(t, i));
  const preview = C.emptyData();
  Object.assign(preview.settings, { mode: 'escala', work: onb.work, rest: onb.rest, anchor: onb.anchor });
  const shifts = C.nextShifts(preview, t, 4);
  const cycle = onb.work + onb.rest;
  const segs = Array.from({ length: cycle }, (_, i) => i < onb.work ? 'p' : 'f');
  const inWeek = days.includes(onb.anchor);
  $('onbScaleBody').innerHTML = `
    <p class="label-sm" id="lblPreset">Tipo de escala</p>
    <div class="pill-row" role="radiogroup" aria-labelledby="lblPreset">
      ${['24x72', '24x48', '12x36', 'outra'].map(p => `<button type="button" class="pill" role="radio" aria-checked="${onb.preset === p}" data-action="onb-preset" data-value="${p}" data-focus="preset-${p}">${p === 'outra' ? 'Outra' : p}</button>`).join('')}
    </div>
    ${onb.preset === 'outra' ? `<div class="field-row">
      <label class="field"><span>Dias de plantão</span><input type="number" inputmode="numeric" min="1" max="${C.LIMITS.cycleMax}" value="${onb.work}" data-onb="work" data-focus="work"></label>
      <label class="field"><span>Dias de folga</span><input type="number" inputmode="numeric" min="1" max="${C.LIMITS.cycleMax}" value="${onb.rest}" data-onb="rest" data-focus="rest"></label>
    </div>` : ''}
    <p class="label-sm" id="lblAnchor">Quando é o seu próximo plantão?</p>
    <div class="week-row" role="radiogroup" aria-labelledby="lblAnchor">
      ${days.map(d => `<button type="button" class="week-day" role="radio" aria-checked="${onb.anchor === d}" aria-label="${C.weekdayLong(d)}, ${C.fmtDM(d)}" data-action="onb-anchor" data-value="${d}" data-focus="day-${d}"><small>${C.weekdayShort(d)}</small><b>${Number(d.slice(8))}</b></button>`).join('')}
    </div>
    ${onb.showOther || !inWeek ? `<label class="field other-date"><span>Outra data</span><input type="date" value="${esc(onb.anchor)}" data-onb="anchor" data-focus="anchor"></label>` : `<button type="button" class="text-btn" data-action="onb-other">Escolher outra data</button>`}
    <div class="cycle-card">
      <p class="eyebrow">SEU CICLO DE ${cycle} DIAS</p>
      <div class="segs" aria-hidden="true">${segs.map(s => `<i class="${s}"></i>`).join('')}</div>
      <div class="seg-labels" aria-hidden="true">${segs.map((s, i) => `<span>${i === 0 ? 'Plantão' : i === onb.work ? 'Folga' : ''}</span>`).join('')}</div>
      <p>${shifts.length ? `Próximos plantões: <strong>${C.joinPt(shifts.map(C.fmtDM))}</strong>.` : 'Escolha a data do próximo plantão.'}</p>
    </div>`;
  if (focusKey) { const el = $('onbScaleBody').querySelector(`[data-focus="${focusKey}"]`); if (el) el.focus(); }
}
function finishOnboarding() {
  const d = C.freshData(onb.name, onb.mode);
  if (onb.mode === 'escala') {
    Object.assign(d.settings, { preset: onb.preset === 'outra' ? C.presetFor(onb.work, onb.rest) : onb.preset, work: onb.work, rest: onb.rest, anchor: C.isDateStr(onb.anchor) ? onb.anchor : today() });
  }
  data = C.sanitizeData(d);
  tplTab = null;
  onboardingActive = false;
  if (mode === 'local') { persist(); showScreen('app'); setSync('local'); toast('Tudo pronto. Seus dados ficam neste aparelho.'); return; }
  if (!user) { showScreen('welcome'); return; }
  if (unsub) { finishLoad(null, true); toast('Tudo pronto. Bom dia de trabalho.'); return; } // já conectado à nuvem
  store.set(K.pending(user.uid), JSON.stringify(data));
  if (user.emailVerified) startCloud(); else showVerify();
}

// ============================================================
// Navegação no app
// ============================================================
const VIEW_TITLES = { hoje: 'Hoje', rotinas: 'Rotinas', calendario: 'Calendário', ajustes: 'Ajustes', excluir: 'Excluir conta', privacidade: 'Privacidade e ajuda' };
function navigate(view, opts = {}) {
  if (!VIEW_TITLES[view]) return;
  currentView = view;
  $$('[data-view]').forEach(v => { v.hidden = v.dataset.view !== view; });
  const navKey = view === 'excluir' || view === 'privacidade' ? 'ajustes' : view;
  $$('[data-nav]').forEach(b => {
    if (b.closest('.side-nav') || b.closest('.tabbar')) {
      if (b.dataset.nav === navKey) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    }
  });
  document.title = `${VIEW_TITLES[view]} · Revezo`;
  renderView(view);
  if (!opts.keepScroll) window.scrollTo(0, 0);
  if (opts.focus !== false) { const h = $('view-' + view).querySelector('h1'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); } }
}
function maybeDeleteIntent() {
  if (!deleteIntent) return;
  deleteIntent = false;
  try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ }
  navigate('excluir');
}
function renderAll() { renderUser(); navigate(currentView, { focus: false, keepScroll: true }); }
function renderView(v) {
  renderUser();
  if (v === 'hoje') renderHoje();
  else if (v === 'rotinas') renderRotinas();
  else if (v === 'calendario') renderCalendar();
  else if (v === 'ajustes') renderAjustes();
  else if (v === 'excluir') resetDeleteForm();
  else if (v === 'privacidade') renderPrivacy();
}
function userInitial(name) { return (C.firstName(name) || (user && user.email) || 'R').charAt(0).toUpperCase(); }
// Figuras do avatar (constantes, sem dado do usuário). "hair" usa a cor de acento.
const AVATAR_SVG = {
  mulher: '<svg viewBox="0 0 40 40" aria-hidden="true"><path class="hair" d="M20 7.2c-6.1 0-9.6 4.5-9.6 10.6 0 4.2-.7 7.6-2.4 9.9 2.8 1.3 6.3 1.7 9.4 1.2h5.2c3.1.5 6.6.1 9.4-1.2-1.7-2.3-2.4-5.7-2.4-9.9 0-6.1-3.5-10.6-9.6-10.6z"/><circle class="skin" cx="20" cy="17.6" r="6.2"/><path class="hair" d="M13.7 16.6c1.2-4 3.6-5.7 6.3-5.7 2.9 0 5.1 1.8 6.3 5.7-.6-5.3-2.9-8-6.3-8s-5.8 2.7-6.3 8z"/><path class="skin" d="M8 40.5c1-7 6-10.8 12-10.8s11 3.8 12 10.8z"/></svg>',
  homem: '<svg viewBox="0 0 40 40" aria-hidden="true"><circle class="skin" cx="20" cy="17.4" r="6.4"/><path class="hair" d="M13.4 16.8c-.7-5.9 2.6-9.8 6.6-9.8 4.5 0 7.4 3.5 6.6 9.7-.9-2.8-2.9-4.6-6.6-4.6s-5.7 1.9-6.6 4.7z"/><path class="skin" d="M7 40.5c1.1-7.3 6.4-11 13-11s11.9 3.7 13 11z"/></svg>',
  pessoa: '<svg viewBox="0 0 40 40" aria-hidden="true"><circle class="skin" cx="20" cy="16.8" r="6.6"/><path class="skin" d="M7.5 40.5c1-7.2 6.2-11 12.5-11s11.5 3.8 12.5 11z"/></svg>'
};
function paintAvatar(el, initial, color, icon) {
  if (AVATAR_SVG[icon]) el.innerHTML = AVATAR_SVG[icon]; else el.textContent = initial;
  el.classList.toggle('has-figure', !!AVATAR_SVG[icon]);
  C.AVATAR_COLORS.forEach(c => el.classList.toggle('av-' + c, c === color));
}
function renderUser() {
  const name = userName();
  const initial = userInitial(name);
  $$('[data-avatar]').forEach(el => paintAvatar(el, initial, data.settings.avatar, data.settings.avatarIcon));
  $$('[data-user-name]').forEach(el => { el.textContent = name || 'Adicionar seu nome'; el.classList.toggle('placeholder-name', !name); });
  $('userEmail').textContent = mode === 'local' ? 'Dados só neste aparelho' : (user && user.email) || '';
  $('deleteRowLabel').textContent = mode === 'local' ? 'Apagar meus dados' : 'Excluir minha conta';
  setSync(mode === 'local' ? 'local' : syncState);
}

// ---------- HOJE ----------
function heroSubtitle(t, type) {
  const s = data.settings;
  const vac = s.vacations.find(v => t >= v.start && t <= v.end);
  if (data.overrides[t]) return 'Definido manualmente para hoje';
  if (vac) return `Férias até ${C.fmtDM(vac.end)}`;
  if (type === 'plantao') {
    const tomorrow = C.dayType(data, C.addDays(t, 1));
    return `Escala ${esc(C.scaleLabel(s))} · ${tomorrow === 'plantao' ? 'plantão continua amanhã' : 'folga a partir de amanhã'}`;
  }
  if (type === 'folga') {
    const next = C.nextShifts(data, C.addDays(t, 1), 1)[0];
    if (!next) return 'Sem plantões nos próximos dias';
    if (next === C.addDays(t, 1)) return 'Próximo plantão amanhã';
    const wd = C.weekdayLong(next);
    return `Próximo plantão ${wd === 'sábado' || wd === 'domingo' ? 'no' : 'na'} ${wd}, ${C.fmtDM(next)}`;
  }
  if (s.mode === 'escala') return 'Defina sua escala para ver plantões e folgas';
  if (s.mode === 'similar') return 'Uma rotina que se repete todo dia';
  return 'Monte sua rotina no seu ritmo';
}
function renderHoje() {
  const t = today(), now = new Date(), s = data.settings;
  const type = C.dayType(data, t);
  const name = C.firstName(userName());
  $('todayEyebrow').textContent = `${C.weekdayShort(t).toUpperCase()} · ${t.slice(8)} ${C.MONTHS[now.getMonth()].slice(0, 3).toUpperCase()}`;
  $('greeting').textContent = `${C.greeting(now.getHours())}${name ? ', ' + name : ''}.`;

  // cartão principal
  const vac = C.isVacation(s, t) && !data.overrides[t];
  const info = C.cycleInfo(s, t);
  const showCycle = info && !data.overrides[t] && !vac && info.cycle <= 10;
  const hero = $('heroCard');
  hero.className = 'hero ' + type;
  let segs = '';
  if (showCycle) {
    segs = `<div class="segs" aria-hidden="true">${info.pattern.map((p, i) => `<i class="${i < info.index ? 'past' : i === info.index ? 'now' : ''}"></i>`).join('')}</div>
      <div class="seg-labels" aria-hidden="true">${info.pattern.map(p => `<span>${p === 'plantao' ? 'P' : 'F'}</span>`).join('')}</div>`;
  }
  let action = '';
  if (s.mode === 'escala' && !s.anchor) action = '<div class="hero-actions"><button type="button" class="text-btn" data-action="edit-scale">Definir minha escala</button></div>';
  else if (!(data.templates[type] || []).length && !(data.dayExtras[t] || []).length) action = '<div class="hero-actions"><button type="button" class="text-btn" data-nav="rotinas">Montar a rotina deste tipo de dia</button></div>';
  hero.innerHTML = `<div class="hero-top"><span class="eyebrow">HOJE</span>${showCycle ? `<span class="mono">Dia ${info.index + 1} de ${info.cycle}</span>` : ''}</div>
    <h2 class="hero-type">${vac ? 'Férias' : TYPE_NAME[type]}</h2>
    <p class="hero-sub">${heroSubtitle(t, type)}</p>${segs}${action}`;

  // quadro
  const tasks = C.tasksForDay(data, t);
  const cols = ['todo', 'doing', 'done'];
  const empty = {
    todo: tasks.length ? 'Tudo encaminhado.' : 'Nada por aqui ainda. Toque em + Tarefa.',
    doing: 'Arraste um cartão para cá',
    done: 'Concluídos ficam aqui'
  };
  $('board').innerHTML = cols.map(st => {
    const items = tasks.filter(x => x.status === st);
    return `<section class="col" data-status="${st}" aria-label="${STATUS_NAME[st]}, ${items.length}">
      <div class="col-head">${STATUS_NAME[st]}<span>${items.length}</span></div>
      <div class="col-list">${items.map(x => taskCard(x, t, st)).join('') || `<div class="empty-col">${empty[st]}</div>`}</div>
    </section>`;
  }).join('');
  const p = C.progress(tasks);
  const ptxt = `${p.done} de ${p.total} feitas`;
  $('progressText').textContent = ptxt; $('progressTextDesk').textContent = ptxt;
  $('progressBarDesk').style.width = p.pct + '%';

  // próximos dias
  const rows = [1, 2, 3, 4].map(i => {
    const d = C.addDays(t, i), ty = C.dayType(data, d), v = C.isVacation(s, d) && !data.overrides[d];
    const tag = v ? '<span class="tag ferias">Férias</span>' : ty === 'plantao' ? '<span class="tag plantao">Plantão</span>' : `<span class="tag">${TYPE_NAME[ty]}</span>`;
    return `<button type="button" class="nd-row ${ty === 'plantao' ? 'is-plantao' : ''}" data-action="open-date" data-date="${d}"><span class="nd-day">${C.weekdayShort(d)}, ${Number(d.slice(8))}</span>${tag}</button>`;
  }).join('');
  $('nextDays').innerHTML = `<p class="eyebrow" id="nextDaysTitle">PRÓXIMOS DIAS</p>${rows}`;
}
function taskCard(x, date, st) {
  const bell = x.time && x.remind !== undefined;
  const label = `${x.title}${x.time ? ', ' + x.time : ''}${bell ? ', lembrete ' + C.remindLabel(x.remind).toLowerCase() : ''}. ${STATUS_NAME[st]}. Toque para mover.`;
  return `<button type="button" class="card-task ${st}${x.extra ? ' extra' : ''}" data-task="${esc(x.id)}" data-date="${date}" aria-label="${esc(label)}">
    ${x.time ? `<span class="t-time">${esc(x.time)}${bell ? ICON_BELL : ''}</span>` : ''}<span class="t-title">${esc(x.title)}</span>${x.detail ? `<span class="t-detail">${esc(x.detail)}</span>` : ''}<i class="t-mark" aria-hidden="true"></i></button>`;
}
function findTask(date, id) { return C.tasksForDay(data, date).find(x => x.id === id); }
function moveTask(date, id, status, announce) {
  if (!C.setStatus(data, date, id, status)) return;
  save(); renderHoje();
  if (announce) toast(`Movido para ${STATUS_NAME[status]}.`);
}
function openMoveSheet(date, id) {
  const task = findTask(date, id); if (!task) return;
  const opt = st => `<button type="button" class="opt" data-sheet="move" data-status="${st}" ${task.status === st ? 'aria-current="true"' : ''}><span>${STATUS_NAME[st]}${task.status === st ? '<small>Onde está agora</small>' : ''}</span></button>`;
  openSheet({
    eyebrow: 'MOVER CARTÃO', title: task.title,
    html: `<div class="opt-list">${opt('todo')}${opt('doing')}${opt('done')}
      <button type="button" class="opt" data-sheet="postpone"><span>Adiar para amanhã</span></button>
      <button type="button" class="opt" data-sheet="agenda"><span>Adicionar à agenda do celular<small>${task.time && task.remind !== undefined ? `Com alarme ${C.remindLabel(task.remind).toLowerCase()}` : 'Avisa mesmo com o Revezo fechado'}</small></span></button>
      ${task.extra ? '<button type="button" class="opt" data-sheet="edit"><span>Editar tarefa</span></button><button type="button" class="opt danger" data-sheet="delete"><span>Excluir tarefa</span></button>' : ''}
      </div><div class="sheet-actions"><button type="button" class="btn btn-sand" data-sheet="close">Cancelar</button></div>`,
    on: {
      move: el => { closeSheet(); if (el.dataset.status !== task.status) moveTask(date, id, el.dataset.status, true); },
      postpone: () => { closeSheet(); const moved = C.postpone(data, date, id); if (moved) { save(); renderHoje(); toast('Adiada para amanhã.'); } },
      edit: () => openTaskForm({ title: 'Editar tarefa', task, onSave: v => { const list = data.dayExtras[date] || []; const it = list.find(z => z.id === id); if (it) applyTask(it, v); save(); renderHoje(); } }),
      agenda: () => { closeSheet(); exportToCalendar([{ date, task }], `revezo-${C.fmtDM(date).replace('/', '-')}-${task.title}`); },
      delete: () => {
        closeSheet();
        const list = data.dayExtras[date] || []; const idx = list.findIndex(z => z.id === id); if (idx < 0) return;
        const [removed] = list.splice(idx, 1); if (!list.length) delete data.dayExtras[date];
        save(); renderHoje();
        toast('Tarefa excluída.', 'Desfazer', () => { (data.dayExtras[date] || (data.dayExtras[date] = [])).splice(idx, 0, removed); save(); renderHoje(); });
      }
    }
  });
}
// Atualiza campos de uma tarefa; lembrete removido quando o formulário não traz um.
function applyTask(target, v) { delete target.remind; Object.assign(target, v); }

// ============================================================
// Lembretes (notificações locais) e agenda do celular
// ============================================================
// Os lembretes rodam no próprio aparelho, enquanto o app está aberto (mesmo minimizado).
// Nada é enviado a servidores. Para avisar com o app fechado: "Adicionar à agenda do celular".
const NOTIFY_KEY = 'revezo:notify', NOTIFIED_KEY = 'revezo:notified';
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
const notifySupported = () => 'Notification' in window;
const notifyOn = () => notifySupported() && Notification.permission === 'granted' && store.get(NOTIFY_KEY) === true;
let offeredNotify = false;
function notifyStatus() {
  if (!notifySupported()) return { text: isIOS && !isStandalone() ? 'No iPhone, adicione o Revezo à tela inicial para ativar' : 'Este navegador não mostra notificações', action: null };
  if (Notification.permission === 'denied') return { text: 'Bloqueados no navegador. Libere nas permissões do site.', action: null };
  if (notifyOn()) return { text: 'Ativados neste aparelho', action: 'Desativar' };
  return { text: 'Desativados neste aparelho', action: 'Ativar' };
}
async function enableNotifications() {
  if (!notifySupported()) { toast(notifyStatus().text); return false; }
  let perm = Notification.permission;
  if (perm === 'default') { try { perm = await Notification.requestPermission(); } catch (e) { perm = 'denied'; } }
  if (perm !== 'granted') { toast('Sem permissão para notificar. Você pode liberar nas configurações do site.'); if (currentView === 'ajustes') renderAjustes(); return false; }
  store.set(NOTIFY_KEY, true);
  showSystemNotification('Lembretes ativados', 'Vamos avisar no horário das atividades com lembrete.', 'revezo-teste');
  toast('Lembretes ativados neste aparelho.');
  if (currentView === 'ajustes') renderAjustes();
  checkReminders();
  return true;
}
function disableNotifications() { store.set(NOTIFY_KEY, false); toast('Lembretes desativados neste aparelho.'); if (currentView === 'ajustes') renderAjustes(); }
function offerNotifications() {
  if (notifyOn() || offeredNotify || !notifySupported() || Notification.permission === 'denied') return;
  offeredNotify = true;
  setTimeout(() => openSheet({
    eyebrow: 'LEMBRETES', title: 'Quer receber o aviso?',
    html: `<p class="muted">Ative as notificações para o Revezo avisar no horário. Elas funcionam com o app aberto, mesmo minimizado.</p>
      <p class="hint">Para ser avisado com o app fechado, use “Adicionar à agenda do celular” no cartão da atividade.</p>
      <div class="sheet-actions"><button type="button" class="btn btn-night" data-sheet="on">Ativar notificações</button><button type="button" class="btn btn-sand" data-sheet="close">Agora não</button></div>`,
    on: { on: () => { closeSheet(); enableNotifications(); } }
  }), 250);
}
function showSystemNotification(title, body, tag) {
  const opts = { body, tag, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', lang: 'pt-BR', data: { url: location.href.split('#')[0] } };
  const fallback = () => { try { new Notification(title, opts); } catch (e) { /* Android exige service worker */ } };
  if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
    navigator.serviceWorker.getRegistration().then(reg => { if (reg && reg.showNotification) reg.showNotification(title, opts).catch(fallback); else fallback(); }).catch(fallback);
  } else fallback();
}
function checkReminders() {
  if ($('app').hidden) return;
  const notified = new Set(store.get(NOTIFIED_KEY) || []);
  const due = C.dueReminders(data, new Date(), notified);
  if (!due.length) return;
  due.forEach(r => notified.add(r.key));
  store.set(NOTIFIED_KEY, [...notified].slice(-300));
  for (const r of due) {
    const when = r.task.remind === 0 ? `Agora, ${r.task.time}` : `${C.remindLabel(r.task.remind).replace(' antes', '')} · às ${r.task.time}`;
    const body = r.date === today() ? when : `${when} de ${C.weekdayLong(r.date)}`;
    const focused = document.visibilityState === 'visible' && document.hasFocus();
    if (notifyOn() && !focused) showSystemNotification(r.task.title, body + (r.task.detail ? `\n${r.task.detail}` : ''), r.key);
    if (document.visibilityState === 'visible') { toast(`Lembrete: ${r.task.title} · ${when}`); if (navigator.vibrate) try { navigator.vibrate([60, 40, 60]); } catch (e) { /* ignore */ } }
  }
}
function exportToCalendar(events, name) {
  const list = events.filter(e => e.task && e.task.title);
  if (!list.length) { toast('Nada para adicionar à agenda.'); return; }
  const ics = C.buildICS(list);
  const safe = (name || 'revezo-agenda').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9-]+/g, '-').replace(/-+/g, '-').slice(0, 60).replace(/-$/, '');
  const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = `${safe || 'revezo-agenda'}.ics`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast(list.length === 1 ? 'Abra o arquivo para incluir na sua agenda.' : `Abra o arquivo para incluir ${list.length} atividades na sua agenda.`);
}

// Atividade avulsa em um dia específico (hoje, pelo quadro, ou qualquer dia, pelo calendário).
function dayLabel(d) { return d === today() ? 'hoje' : d === C.addDays(today(), 1) ? 'amanhã' : `${C.weekdayLong(d)}, ${C.fmtDM(d)}`; }
function refreshDay(d) { if (d === today()) renderHoje(); if (currentView === 'calendario') renderCalendar(); }
function addExtra(date) {
  const d = C.isDateStr(date) ? date : today();
  openTaskForm({
    eyebrow: `SÓ PARA ${dayLabel(d).toUpperCase()}`, title: 'Nova atividade',
    onSave: v => {
      const list = data.dayExtras[d] || (data.dayExtras[d] = []);
      if (list.length >= C.LIMITS.extrasPerDay) { toast('Limite de atividades avulsas neste dia atingido.'); return; }
      list.push({ id: C.newId('x'), ...v }); save(); refreshDay(d);
      toast(`“${v.title}” incluída em ${dayLabel(d)}.`);
    }
  });
}
function editExtra(date, id) {
  const list = data.dayExtras[date] || [], task = list.find(z => z.id === id); if (!task) return;
  openTaskForm({
    eyebrow: `SÓ PARA ${dayLabel(date).toUpperCase()}`, title: 'Editar atividade', task,
    onSave: v => { applyTask(task, v); save(); refreshDay(date); },
    onDelete: () => deleteExtra(date, id)
  });
}
function deleteExtra(date, id) {
  const list = data.dayExtras[date] || [], idx = list.findIndex(z => z.id === id); if (idx < 0) return;
  const [removed] = list.splice(idx, 1); if (!list.length) delete data.dayExtras[date];
  if (data.checks[date]) { delete data.checks[date][id]; if (!Object.keys(data.checks[date]).length) delete data.checks[date]; }
  save(); refreshDay(date);
  toast(`“${removed.title}” excluída.`, 'Desfazer', () => { (data.dayExtras[date] || (data.dayExtras[date] = [])).splice(idx, 0, removed); save(); refreshDay(date); });
}

// ---------- Arrastar cartões (mouse e toque) ----------
const drag = { s: null, suppressClick: false };
function onBoardPointerDown(e) {
  const card = e.target.closest('.card-task');
  if (!card || e.button !== 0 || !e.isPrimary) return;
  drag.s = { card, id: card.dataset.task, date: card.dataset.date, from: card.closest('.col').dataset.status, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, pid: e.pointerId, touch: e.pointerType !== 'mouse', active: false, timer: null, target: null };
  if (drag.s.touch) drag.s.timer = setTimeout(() => { if (drag.s && !drag.s.active) startDrag(); }, 260);
}
function onPointerMove(e) {
  const s = drag.s; if (!s || e.pointerId !== s.pid) return;
  s.x = e.clientX; s.y = e.clientY;
  if (!s.active) {
    const dist = Math.hypot(s.x - s.x0, s.y - s.y0);
    if (s.touch) { if (dist > 10) { clearTimeout(s.timer); drag.s = null; } return; } // é rolagem
    if (dist < 6) return;
    startDrag();
  }
  e.preventDefault();
  positionGhost(); updateDropTarget();
  const edge = 70;
  if (s.y < edge) window.scrollBy(0, -12); else if (s.y > window.innerHeight - edge) window.scrollBy(0, 12);
}
function startDrag() {
  const s = drag.s; if (!s) return;
  s.active = true;
  const r = s.card.getBoundingClientRect();
  s.dx = s.x0 - r.left; s.dy = s.y0 - r.top;
  const g = s.card.cloneNode(true);
  g.removeAttribute('data-task'); g.setAttribute('aria-hidden', 'true'); g.classList.add('drag-ghost');
  g.style.width = r.width + 'px';
  document.body.appendChild(g); s.ghost = g;
  s.card.classList.add('is-dragging'); document.body.classList.add('dragging');
  if (navigator.vibrate) try { navigator.vibrate(8); } catch (e) { /* ignore */ }
  positionGhost(); updateDropTarget();
}
function positionGhost() { const s = drag.s; if (s && s.ghost) s.ghost.style.transform = `translate(${s.x - s.dx}px, ${s.y - s.dy}px) rotate(-4deg)`; }
function updateDropTarget() {
  const s = drag.s; const el = document.elementFromPoint(s.x, s.y);
  const col = el && el.closest ? el.closest('#board .col') : null;
  if (col === s.target) return;
  if (s.target) { s.target.classList.remove('drop-target'); const slot = s.target.querySelector('.drop-slot'); if (slot) slot.remove(); const em = s.target.querySelector('.empty-col'); if (em) em.hidden = false; }
  s.target = col;
  if (col && col.dataset.status !== s.from) {
    col.classList.add('drop-target');
    const em = col.querySelector('.empty-col'); if (em) em.hidden = true;
    const slot = document.createElement('div'); slot.className = 'drop-slot'; slot.textContent = 'Solte aqui';
    col.querySelector('.col-list').prepend(slot);
  }
}
function endDrag(e, cancel) {
  const s = drag.s; if (!s || (e && e.pointerId !== s.pid)) return;
  clearTimeout(s.timer); drag.s = null;
  if (!s.active) return;
  drag.suppressClick = true; setTimeout(() => { drag.suppressClick = false; }, 50);
  if (s.ghost) s.ghost.remove();
  document.body.classList.remove('dragging');
  s.card.classList.remove('is-dragging');
  const to = !cancel && s.target ? s.target.dataset.status : null;
  if (to && to !== s.from) moveTask(s.date, s.id, to, false);
  else renderHoje();
}

// ---------- ROTINAS ----------
function renderRotinas() {
  const s = data.settings;
  if (!tplTab) tplTab = s.mode === 'escala' ? 'plantao' : 'comum';
  const name = C.firstName(userName());
  $('rotinasTitle').textContent = name ? `Rotinas de ${name}.` : 'Suas rotinas.';
  $$('#tplTabs [data-tpl]').forEach(b => { const on = b.dataset.tpl === tplTab; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
  const list = [...data.templates[tplTab]].sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
  $('tplList').setAttribute('aria-label', `Tarefas do modelo ${TYPE_NAME[tplTab]}`);
  $('tplList').innerHTML = list.map(x => `<div class="tpl-row">
      <span class="t-time">${esc(x.time || '—')}</span>
      <button type="button" class="tpl-main" data-action="tpl-edit" data-id="${esc(x.id)}" aria-label="Editar ${esc(x.title)}"><strong>${esc(x.title)}</strong>${x.detail ? `<small>${esc(x.detail)}</small>` : ''}${x.time && x.remind !== undefined ? `<small class="remind-tag">${ICON_BELL} Lembrete ${C.remindLabel(x.remind).toLowerCase()}</small>` : ''}</button>
      <button type="button" class="icon-btn" data-action="tpl-del" data-id="${esc(x.id)}" aria-label="Excluir ${esc(x.title)}">${ICON_TRASH}</button>
    </div>`).join('') || `<div class="empty-state">Nenhuma tarefa no modelo ${TYPE_NAME[tplTab] === 'Dia comum' ? 'de dia comum' : 'de ' + TYPE_NAME[tplTab].toLowerCase()} ainda.</div>`;
  const have = new Set(data.templates[tplTab].map(x => x.title.toLowerCase()));
  const sugg = C.SUGGESTIONS.map((sg, i) => ({ sg, i })).filter(({ sg }) => !have.has(sg[0].toLowerCase()));
  $('suggestions').innerHTML = sugg.map(({ sg, i }) => `<button type="button" data-action="tpl-suggest" data-index="${i}" aria-label="Adicionar ${esc(sg[0])}">${esc(sg[0])}</button>`).join('') || '<p class="hint">Você já usa todas as sugestões.</p>';
}
function openTaskForm({ eyebrow, title, task, onSave, onDelete }) {
  openSheet({
    eyebrow: eyebrow || (task ? 'EDITAR' : 'NOVA TAREFA'), title,
    html: `<form class="form-stack" data-sheet-form="save" novalidate>
      <label class="field"><span>Tarefa</span><input name="title" type="text" required maxlength="${C.LIMITS.title}" value="${esc(task ? task.title : '')}" placeholder="Ex.: Preparar a mochila"></label>
      <div class="field-row">
        <label class="field"><span>Horário <small class="muted">(opcional)</small></span><input name="time" type="time" value="${esc(task ? task.time || '' : '')}"></label>
        <label class="field"><span>Lembrete</span><select name="remind">
          <option value="">Sem lembrete</option>
          ${C.REMIND_OPTIONS.map(m => `<option value="${m}" ${task && task.remind === m ? 'selected' : ''}>${C.remindLabel(m)}</option>`).join('')}
        </select></label>
      </div>
      <label class="field"><span>Detalhe <small class="muted">(opcional)</small></span><input name="detail" type="text" maxlength="${C.LIMITS.detail}" value="${esc(task ? task.detail || '' : '')}" placeholder="O que vale lembrar?"></label>
      <p class="form-msg" data-msg role="status" aria-live="polite"></p>
      <div class="sheet-actions two"><button type="button" class="btn btn-sand" data-sheet="close">Cancelar</button><button type="submit" class="btn btn-night">Salvar</button></div>
      ${onDelete ? '<button type="button" class="text-btn center" data-sheet="delete">Excluir tarefa</button>' : ''}
    </form>`,
    focus: 'input[name=title]',
    on: {
      save: form => {
        const v = { title: C.cleanText(form.title.value, C.LIMITS.title), time: C.isTimeStr(form.time.value) ? form.time.value : '', detail: C.cleanText(form.detail.value, C.LIMITS.detail) };
        const msg = form.querySelector('[data-msg]');
        if (!v.title) { msg.textContent = 'Dê um nome para a tarefa.'; msg.classList.add('error'); form.title.focus(); return; }
        const remind = form.remind.value === '' ? null : Number(form.remind.value);
        if (remind !== null && C.REMIND_OPTIONS.includes(remind)) {
          if (!v.time) { msg.textContent = 'Escolha um horário para receber o lembrete.'; msg.classList.add('error'); form.time.focus(); return; }
          v.remind = remind;
        }
        closeSheet(); onSave(v);
        if (v.remind !== undefined) offerNotifications();
      },
      delete: () => { closeSheet(); onDelete(); }
    }
  });
}
function tplAdd() {
  if (data.templates[tplTab].length >= C.LIMITS.tasksPerTemplate) { toast('Limite de tarefas deste modelo atingido.'); return; }
  openTaskForm({ eyebrow: TYPE_NAME[tplTab].toUpperCase(), title: 'Nova tarefa', onSave: v => { data.templates[tplTab].push({ id: C.newId(tplTab[0]), ...v }); save(); renderRotinas(); } });
}
function tplEdit(id) {
  const task = data.templates[tplTab].find(x => x.id === id); if (!task) return;
  openTaskForm({ eyebrow: TYPE_NAME[tplTab].toUpperCase(), title: 'Editar tarefa', task, onSave: v => { applyTask(task, v); save(); renderRotinas(); }, onDelete: () => tplDelete(id) });
}
function tplDelete(id) {
  const type = tplTab, list = data.templates[type], idx = list.findIndex(x => x.id === id); if (idx < 0) return;
  const [removed] = list.splice(idx, 1); save(); renderRotinas();
  toast(`“${removed.title}” removida.`, 'Desfazer', () => { data.templates[type].splice(idx, 0, removed); save(); if (currentView === 'rotinas') renderRotinas(); });
}
function tplSuggest(i) {
  const sg = C.SUGGESTIONS[i]; if (!sg) return;
  if (data.templates[tplTab].length >= C.LIMITS.tasksPerTemplate) { toast('Limite de tarefas deste modelo atingido.'); return; }
  data.templates[tplTab].push({ id: C.newId(tplTab[0]), time: sg[2], title: sg[0], detail: sg[1] });
  save(); renderRotinas(); toast(`“${sg[0]}” adicionada em ${TYPE_NAME[tplTab]}.`);
}

// ---------- CALENDÁRIO ----------
function renderCalendar() {
  const t = today();
  if (!selectedDate) selectedDate = t;
  const nowY = new Date().getFullYear();
  $('calTitle').textContent = C.MONTHS[calM] + (calY !== nowY ? ' ' + calY : '');
  const first = new Date(calY, calM, 1).getDay();
  const days = new Date(calY, calM + 1, 0).getDate();
  let html = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'].map((w, i) => `<div class="cal-wd" role="columnheader" aria-label="${C.WEEK_SHORT[i]}">${w}</div>`).join('');
  for (let i = 0; i < first; i++) html += '<div class="cal-day outside" aria-hidden="true"></div>';
  for (let d = 1; d <= days; d++) {
    const ds = `${calY}-${String(calM + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const ty = C.dayType(data, ds), vac = C.isVacation(data.settings, ds);
    const cls = ['cal-day', ty, ds === t ? 'today' : '', ds === selectedDate ? 'selected' : '', vac ? 'ferias' : '', data.overrides[ds] ? 'override' : ''].join(' ');
    html += `<button type="button" class="${cls}" data-action="cal-day" data-date="${ds}" aria-pressed="${ds === selectedDate}" aria-label="${C.weekdayLong(ds)}, ${d} de ${C.MONTHS[calM]}: ${TYPE_NAME[ty]}${vac ? ', férias' : ''}${(data.dayExtras[ds] || []).length ? ', com atividade avulsa' : ''}${ds === t ? ', hoje' : ''}">${d}${(data.dayExtras[ds] || []).length ? '<i class="cal-extra" aria-hidden="true"></i>' : ''}</button>`;
  }
  $('calGrid').innerHTML = html;
  renderDayCard();
}
function renderDayCard() {
  const d = selectedDate, ty = C.dayType(data, d), tasks = C.tasksForDay(data, d), s = data.settings;
  const auto = C.autoType(s, d);
  const followLabel = s.mode === 'escala' && auto ? `Seguir a escala (${TYPE_NAME[auto]})` : `Seguir o padrão (${TYPE_NAME[C.isVacation(s, d) ? (s.mode === 'escala' ? 'folga' : 'comum') : 'comum']})`;
  const wd = C.weekdayLong(d);
  $('dayCard').innerHTML = `<div class="day-card-head"><h2>${wd.charAt(0).toUpperCase() + wd.slice(1)}, ${Number(d.slice(8))}</h2><span class="badge ${ty}">${TYPE_NAME[ty]}</span></div>
    <p class="hint">${tasks.length} ${tasks.length === 1 ? 'tarefa' : 'tarefas'} no dia${C.isVacation(s, d) ? ' · férias' : ''}</p>
    <label class="field"><span>Definir manualmente</span><select data-action-change="override" data-date="${d}">
      <option value="">${esc(followLabel)}</option>
      ${C.DAY_TYPES.map(k => `<option value="${k}" ${data.overrides[d] === k ? 'selected' : ''}>${TYPE_NAME[k]}</option>`).join('')}
    </select></label>
    ${tasks.length ? `<ul class="day-tasks">${tasks.map(x => x.extra
      ? `<li class="is-extra"><span>${esc(x.time || '—')}</span><button type="button" class="day-task-btn" data-action="day-extra-edit" data-date="${d}" data-id="${esc(x.id)}" aria-label="Editar ${esc(x.title)}">${esc(x.title)}${x.time && x.remind !== undefined ? ICON_BELL : ''}<small>avulsa</small></button><button type="button" class="icon-btn sm" data-action="day-extra-del" data-date="${d}" data-id="${esc(x.id)}" aria-label="Excluir ${esc(x.title)}">${ICON_TRASH}</button></li>`
      : `<li><span>${esc(x.time || '—')}</span><span class="day-task-title">${esc(x.title)}${x.time && x.remind !== undefined ? ICON_BELL : ''}</span></li>`).join('')}</ul>` : ''}
    <button type="button" class="btn btn-sand" data-action="add-extra" data-date="${d}">+ Adicionar atividade${d === today() ? ' hoje' : ''}</button>
    ${tasks.length ? `<button type="button" class="text-btn strong" data-action="day-agenda" data-date="${d}">Adicionar o dia à agenda do celular</button>` : ''}
    ${d === today() ? '<button type="button" class="text-btn strong" data-nav="hoje">Abrir o dia de hoje</button>' : ''}`;
}
function openDate(d) {
  selectedDate = d;
  const dt = C.parseDate(d); calY = dt.getFullYear(); calM = dt.getMonth();
  navigate('calendario');
}

// ---------- AJUSTES ----------
function renderAjustes() {
  const s = data.settings;
  const vacText = s.vacations.length ? s.vacations.filter(v => v.end >= today()).map(v => `${C.fmtDM(v.start)} a ${C.fmtDM(v.end)}`).slice(0, 2).join(', ') || 'Nenhuma programada' : 'Nenhuma programada';
  const row = (label, value, action, btn = 'Alterar') => `<div class="set-row"><span>${label}<small>${value}</small></span><button type="button" class="text-btn strong" data-action="${action}">${btn}</button></div>`;
  $('routineRows').innerHTML = [
    row('Como são os dias', esc(MODE_NAME[s.mode]), 'edit-mode'),
    s.mode === 'escala' ? row('Tipo de escala', esc(C.scaleLabel(s)), 'edit-scale') : '',
    s.mode === 'escala' ? row('Primeiro plantão', s.anchor ? `${cap(C.weekdayLong(s.anchor))}, ${C.fmtDM(s.anchor)}` : 'Não definido', 'edit-anchor') : '',
    row('Pausas e férias', esc(vacText), 'edit-vacations', 'Adicionar'),
    (() => { const n = notifyStatus(); return `<div class="set-row"><span>Lembretes${'<small>' + esc(n.text) + '</small>'}</span>${n.action ? `<button type="button" class="text-btn strong" data-action="notify-toggle">${n.action}</button>` : ''}</div>`; })()
  ].join('');
  renderUser();
}
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const AVATAR_NAME = { '': 'Automática', noite: 'Noite', latao: 'Latão', areia: 'Areia', marfim: 'Marfim', tinta: 'Tinta' };
function editName(opts = {}) {
  let color = data.settings.avatar || '';
  let icon = data.settings.avatarIcon || '';
  const STYLE_NAME = { '': 'Inicial', mulher: 'Mulher', homem: 'Homem', pessoa: 'Pessoa' };
  const styles = () => ['', ...C.AVATAR_ICONS].map(s => `<button type="button" class="style-opt" role="radio" aria-checked="${s === icon}" data-sheet="icon" data-value="${s}"><span class="avatar avatar-night mini" data-mini="${s}"></span><small>${STYLE_NAME[s]}</small></button>`).join('');
  const swatches =() => ['', ...C.AVATAR_COLORS].map(c => `<button type="button" class="swatch ${c ? 'av-' + c : 'av-auto'}" role="radio" aria-checked="${c === color}" aria-label="Cor ${AVATAR_NAME[c]}" data-sheet="color" data-value="${c}">${c ? '' : 'A'}</button>`).join('');
  openSheet({
    eyebrow: 'PERFIL', title: opts.first ? 'Como podemos te chamar?' : 'Seu perfil',
    html: `<form class="form-stack" data-sheet-form="save" novalidate>
      ${opts.first ? '<p class="muted">Seu nome aparece na saudação e no seu perfil. Só você vê.</p>' : ''}
      <div class="profile-preview"><span class="avatar avatar-night big" id="avatarPreview">${esc(userInitial(userName()))}</span></div>
      <label class="field"><span>Nome</span><input name="name" type="text" maxlength="${C.LIMITS.name}" required value="${esc(userName())}" autocomplete="given-name" placeholder="Seu nome"></label>
      <div class="field"><span id="styleLabel">Avatar</span><div class="style-row" role="radiogroup" aria-labelledby="styleLabel" id="styleRow">${styles()}</div></div>
      <div class="field"><span id="swatchLabel">Cor do avatar</span><div class="swatches" role="radiogroup" aria-labelledby="swatchLabel" id="swatches">${swatches()}</div></div>
      <p class="form-msg" data-msg role="status" aria-live="polite"></p>
      <div class="sheet-actions two"><button type="button" class="btn btn-sand" data-sheet="close">${opts.first ? 'Agora não' : 'Cancelar'}</button><button type="submit" class="btn btn-night">Salvar</button></div></form>`,
    focus: 'input[name=name]',
    on: {
      color: el => {
        color = el.dataset.value;
        $$('#swatches .swatch').forEach(b => b.setAttribute('aria-checked', String(b === el)));
        paintPreview();
      },
      icon: el => {
        icon = el.dataset.value;
        $$('#styleRow .style-opt').forEach(b => b.setAttribute('aria-checked', String(b === el)));
        paintPreview();
      },
      save: f => {
        const n = C.cleanText(f.name.value, C.LIMITS.name);
        if (!n) { f.querySelector('[data-msg]').textContent = 'Digite como podemos te chamar.'; f.querySelector('[data-msg]').classList.add('error'); f.name.focus(); return; }
        const changedName = n !== data.settings.name;
        data.settings.name = n; data.settings.avatar = C.AVATAR_COLORS.includes(color) ? color : '';
        data.settings.avatarIcon = C.AVATAR_ICONS.includes(icon) ? icon : '';
        save(); closeSheet(); renderAll(); toast('Perfil atualizado.');
        if (user && changedName) user.updateProfile({ displayName: n }).catch(() => {});
      }
    }
  });
  const preview = $('avatarPreview'), input = $('sheetBody').querySelector('input[name=name]');
  function paintPreview() {
    const initial = userInitial(input.value);
    paintAvatar(preview, initial, color, icon);
    $$('#styleRow [data-mini]').forEach(m => paintAvatar(m, initial, color, m.dataset.mini));
  }
  input.addEventListener('input', paintPreview);
  paintPreview();
}
// Conta sem nome (versão antiga ou cadastro interrompido): usa o nome do perfil ou pergunta uma vez.
let askedName = false;
function ensureName() {
  if (data.settings.name) return;
  const fromProfile = C.cleanText((user && user.displayName) || '', C.LIMITS.name);
  if (fromProfile) { data.settings.name = fromProfile; save(); renderUser(); return; }
  if (askedName || deleteIntent) return;
  askedName = true;
  setTimeout(() => { if (!$('app').hidden && !data.settings.name && !$('sheet').open) editName({ first: true }); }, 400);
}
function editMode() {
  const s = data.settings;
  openSheet({
    eyebrow: 'SUA ROTINA', title: 'Como são os seus dias?',
    html: `<div class="opt-list">${C.MODES.map(m => `<button type="button" class="opt" data-sheet="pick" data-value="${m}" ${s.mode === m ? 'aria-current="true"' : ''}><span>${MODE_NAME[m]}<small>${{ escala: 'Plantão, turnos ou folgas alternadas', similar: 'Uma rotina que se repete todo dia', unsure: 'Ajustar aos poucos' }[m]}</small></span></button>`).join('')}</div>
      <div class="sheet-actions"><button type="button" class="btn btn-sand" data-sheet="close">Cancelar</button></div>`,
    on: {
      pick: el => {
        const m = el.dataset.value; closeSheet(); if (m === s.mode) return;
        s.mode = m; tplTab = null;
        if (m === 'escala' && !s.anchor) s.anchor = today();
        if (m !== 'unsure' && !data.templates.comum.length && !data.templates.plantao.length && !data.templates.folga.length) data.templates = C.defaultTemplates();
        save(); renderAjustes(); toast('Rotina atualizada.');
      }
    }
  });
}
function editScale() {
  const s = data.settings; let preset = s.preset, work = s.work, rest = s.rest;
  const body = () => `<div class="pill-row" role="radiogroup" aria-label="Tipo de escala">${['24x72', '24x48', '12x36', 'outra'].map(p => `<button type="button" class="pill" role="radio" aria-checked="${preset === p}" data-sheet="preset" data-value="${p}">${p === 'outra' ? 'Outra' : p}</button>`).join('')}</div>
    <form class="form-stack" data-sheet-form="save" novalidate>
      ${preset === 'outra' ? `<div class="field-row"><label class="field"><span>Dias de plantão</span><input name="work" type="number" inputmode="numeric" min="1" max="${C.LIMITS.cycleMax}" value="${work}"></label><label class="field"><span>Dias de folga</span><input name="rest" type="number" inputmode="numeric" min="1" max="${C.LIMITS.cycleMax}" value="${rest}"></label></div>` : `<p class="hint">${preset === '12x36' ? '12 horas de trabalho e 36 de descanso: um dia de plantão, um de folga.' : `Um dia de plantão e ${C.PRESETS[preset].rest} de folga.`}</p>`}
      <div class="sheet-actions two"><button type="button" class="btn btn-sand" data-sheet="close">Cancelar</button><button type="submit" class="btn btn-night">Salvar</button></div></form>`;
  const rerender = () => { $('sheetBody').innerHTML = body(); };
  openSheet({
    eyebrow: 'SUA ROTINA', title: 'Tipo de escala', html: body(),
    on: {
      preset: el => { preset = el.dataset.value; if (preset !== 'outra') ({ work, rest } = C.PRESETS[preset]); rerender(); const b = $('sheetBody').querySelector(`[data-value="${preset}"]`); if (b) b.focus(); },
      save: f => {
        if (preset === 'outra') { work = clamp(f.work.value, work); rest = clamp(f.rest.value, rest); }
        Object.assign(s, { mode: 'escala', preset: preset === 'outra' ? C.presetFor(work, rest) : preset, work, rest });
        if (!s.anchor) s.anchor = today();
        closeSheet(); save(); renderAjustes(); if (currentView !== 'ajustes') renderView(currentView); toast('Escala atualizada.');
      }
    }
  });
}
const clamp = (v, fb) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(C.LIMITS.cycleMax, Math.max(1, n)) : fb; };
function editAnchor() {
  const s = data.settings;
  openSheet({
    eyebrow: 'SUA ROTINA', title: 'Um dia de plantão',
    html: `<form class="form-stack" data-sheet-form="save" novalidate><p class="hint">Escolha qualquer dia em que você está (ou esteve) de plantão. O calendário segue o ciclo a partir dele.</p>
      <label class="field"><span>Data</span><input name="anchor" type="date" required value="${esc(s.anchor || today())}"></label>
      <div class="sheet-actions two"><button type="button" class="btn btn-sand" data-sheet="close">Cancelar</button><button type="submit" class="btn btn-night">Salvar</button></div></form>`,
    focus: 'input[name=anchor]',
    on: { save: f => { if (!C.isDateStr(f.anchor.value)) return; s.anchor = f.anchor.value; closeSheet(); save(); renderAjustes(); toast('Escala atualizada.'); } }
  });
}
function editVacations() {
  const s = data.settings;
  const body = () => `${s.vacations.length ? `<div class="opt-list">${s.vacations.map((v, i) => `<div class="opt"><span>${C.fmtDM(v.start)}/${v.start.slice(0, 4)} a ${C.fmtDM(v.end)}/${v.end.slice(0, 4)}</span><button type="button" class="icon-btn" data-sheet="remove" data-index="${i}" aria-label="Remover férias de ${C.fmtDM(v.start)} a ${C.fmtDM(v.end)}">${ICON_TRASH}</button></div>`).join('')}</div>` : '<p class="hint">Nenhuma pausa programada. Nos dias de férias, os plantões da escala ficam como folga.</p>'}
    <form class="form-stack" data-sheet-form="save" novalidate><div class="field-row"><label class="field"><span>Início</span><input name="start" type="date" required></label><label class="field"><span>Fim</span><input name="end" type="date" required></label></div>
    <p class="form-msg" data-msg role="status" aria-live="polite"></p>
    <div class="sheet-actions two"><button type="button" class="btn btn-sand" data-sheet="close">Fechar</button><button type="submit" class="btn btn-night">Adicionar</button></div></form>`;
  openSheet({
    eyebrow: 'SUA ROTINA', title: 'Pausas e férias', html: body(),
    on: {
      remove: el => { s.vacations.splice(Number(el.dataset.index), 1); save(); $('sheetBody').innerHTML = body(); renderAjustes(); },
      save: f => {
        const a = f.start.value, b = f.end.value, msg = f.querySelector('[data-msg]');
        if (!C.isDateStr(a) || !C.isDateStr(b)) { msg.textContent = 'Escolha o início e o fim.'; msg.classList.add('error'); return; }
        if (s.vacations.length >= 20) { msg.textContent = 'Limite de 20 períodos atingido.'; return; }
        s.vacations.push(a <= b ? { start: a, end: b } : { start: b, end: a });
        s.vacations.sort((x, y) => x.start.localeCompare(y.start));
        save(); $('sheetBody').innerHTML = body(); renderAjustes(); toast('Férias adicionadas.');
      }
    }
  });
}

// ---------- Backup ----------
function exportData() {
  const backup = { app: 'Revezo', exportedAt: new Date().toISOString(), ...JSON.parse(JSON.stringify(data)) };
  const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = `revezo-backup-${today()}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('Backup baixado.');
}
function openBackup() {
  openSheet({
    eyebrow: 'DADOS', title: 'Backup e restauração',
    html: `<p class="muted">Guarde uma cópia da sua rotina em um arquivo. Ele fica no seu aparelho; trate-o como um documento pessoal.</p>
      <div class="sheet-actions"><button type="button" class="btn btn-night" data-sheet="export">Exportar backup (.json)</button>
      <label class="btn btn-sand" for="restoreFile">Restaurar de um arquivo</label><input type="file" id="restoreFile" accept="application/json,.json" hidden data-action-change="restore">
      <button type="button" class="text-btn center" data-sheet="close">Fechar</button></div>`,
    on: { export: () => exportData() }
  });
}
function restoreFile(input) {
  const file = input.files && input.files[0]; input.value = '';
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) { toast('Arquivo grande demais para ser um backup do Revezo.'); return; }
  const reader = new FileReader();
  reader.onload = () => {
    let raw;
    try { raw = JSON.parse(reader.result); } catch (e) { toast('Não foi possível ler esse arquivo.'); return; }
    if (!raw || !['Revezo', 'Minha Rotina'].includes(raw.app) || !raw.settings || !raw.templates) { toast('Esse arquivo não é um backup do Revezo.'); return; }
    const restored = C.sanitizeData(raw);
    const when = typeof raw.exportedAt === 'string' && C.isDateStr(raw.exportedAt.slice(0, 10)) ? ` de ${C.fmtDM(raw.exportedAt.slice(0, 10))}` : '';
    openSheet({
      eyebrow: 'RESTAURAR', title: `Usar o backup${when}?`,
      html: `<p class="muted">Seus dados atuais serão substituídos pelo conteúdo do arquivo. Se quiser, exporte uma cópia antes.</p>
        <div class="sheet-actions"><button type="button" class="btn btn-night" data-sheet="ok">Substituir meus dados</button><button type="button" class="btn btn-sand" data-sheet="close">Cancelar</button></div>`,
      on: { ok: () => { const prevName = data.settings.name; data = restored; if (!data.settings.name) data.settings.name = prevName; tplTab = null; save(); closeSheet(); renderAll(); toast('Backup restaurado.'); } }
    });
  };
  reader.readAsText(file);
}

// ---------- Excluir conta ----------
function resetDeleteForm() {
  $('deletePassword').value = ''; $('deleteConfirm').checked = false; setMsg('deleteMsg', '');
  $('excluirTitle').textContent = mode === 'local' ? 'Apagar dados.' : 'Excluir conta.';
  $('deleteSubmit').textContent = mode === 'local' ? 'Apagar meus dados' : 'Excluir minha conta';
  updateDeleteButton();
}
function updateDeleteButton() {
  $('deleteSubmit').disabled = !($('deleteConfirm').checked && (mode === 'local' || $('deletePassword').value.length > 0));
}
async function submitDelete(e) {
  e.preventDefault();
  if ($('deleteSubmit').disabled) return;
  if (mode === 'local') {
    store.del(K.local); store.del(K.legacy); LEGACY_KEYS.forEach(store.del);
    data = C.emptyData(); currentView = 'hoje'; showScreen('welcome'); toast('Seus dados foram apagados deste aparelho.');
    return;
  }
  const u = auth && auth.currentUser; if (!u) return;
  const btn = $('deleteSubmit'); btn.disabled = true; setMsg('deleteMsg', 'Excluindo…');
  try {
    const cred = firebase.auth.EmailAuthProvider.credential(u.email, $('deletePassword').value);
    await u.reauthenticateWithCredential(cred);
    const uid = u.uid;
    if (unsub) { unsub(); unsub = null; }
    clearTimeout(writeTimer); writePending = false; cloudReady = false;
    await docRef(uid).delete();
    await u.delete();
    [K.data(uid), K.base(uid), K.pending(uid), K.legacyUser(uid)].forEach(store.del);
    data = C.emptyData(); currentView = 'hoje';
    toast('Conta e dados excluídos.');
  } catch (err) {
    const m = {
      'auth/wrong-password': 'Senha incorreta.', 'auth/invalid-credential': 'Senha incorreta.', 'auth/missing-password': 'Digite sua senha.',
      'auth/too-many-requests': AUTH_MSG['auth/too-many-requests'], 'auth/network-request-failed': AUTH_MSG['auth/network-request-failed'],
      'auth/requires-recent-login': 'Por segurança, saia e entre de novo antes de excluir.'
    };
    setMsg('deleteMsg', m[err && err.code] || 'Não foi possível excluir agora. Confira sua conexão e tente de novo.', true);
    if (user && !unsub && auth.currentUser) startCloud();
    btn.disabled = false;
  }
}
function renderPrivacy() {
  const link = $('contactLink');
  if (CONTACT_EMAIL) { link.href = 'mailto:' + encodeURIComponent(CONTACT_EMAIL).replace('%40', '@'); $('contactLabel').textContent = CONTACT_EMAIL; link.hidden = false; }
  else { link.removeAttribute('href'); link.setAttribute('aria-disabled', 'true'); $('contactLabel').textContent = 'Em breve'; }
}

// ============================================================
// Folha inferior e avisos
// ============================================================
let sheetHandlers = {};
function openSheet({ eyebrow, title, html, on, focus }) {
  const sh = $('sheet');
  $('sheetEyebrow').textContent = eyebrow || '';
  $('sheetTitle').textContent = title || '';
  $('sheetBody').innerHTML = html;
  sheetHandlers = on || {};
  if (!sh.open) sh.showModal();
  const f = focus && $('sheetBody').querySelector(focus);
  (f || $('sheetBody').querySelector('button,input,select')).focus();
}
function closeSheet() { const sh = $('sheet'); if (sh.open) sh.close(); sheetHandlers = {}; }
let toastTimer = null;
function toast(text, actionLabel, fn) {
  const el = $('toast'), btn = $('toastAction');
  $('toastText').textContent = text;
  btn.hidden = !actionLabel; btn.textContent = actionLabel || '';
  btn.onclick = actionLabel ? () => { el.hidden = true; fn(); } : null;
  el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, actionLabel ? 6000 : 3200);
}

// ============================================================
// Eventos (delegação; sem handlers inline)
// ============================================================
const ACTIONS = {
  'go-signup': () => { setMsg('signupMsg', ''); showScreen('signup'); },
  'go-login': () => { setMsg('loginMsg', ''); showScreen('login'); },
  'go-welcome': () => { onboardingActive = false; showScreen('welcome'); },
  'reset-password': resetPassword,
  'onb-mode-next': onbModeNext,
  'onb-back-1': () => { if (mode === 'local' || !user) showScreen('signup'); else toast('Sua conta já foi criada. Continue de onde parou.'); },
  'onb-back-2': () => goOnbMode(),
  'onb-preset': el => { onb.preset = el.dataset.value; if (onb.preset !== 'outra') Object.assign(onb, C.PRESETS[onb.preset]); renderOnbScale('preset-' + onb.preset); },
  'onb-anchor': el => { onb.anchor = el.dataset.value; renderOnbScale('day-' + onb.anchor); },
  'onb-other': () => { onb.showOther = true; renderOnbScale('anchor'); },
  'onb-finish': finishOnboarding,
  'verify-check': verifyCheck,
  'verify-resend': verifyResend,
  'sign-out': () => signOut(false),
  'choice-cloud': () => resolveChoice('cloud'),
  'choice-device': () => resolveChoice('device'),
  'choice-empty': () => resolveChoice('empty'),
  'choice-retry': () => location.reload(),
  'add-extra': el => addExtra(el.dataset.date),
  'day-agenda': el => { const d = el.dataset.date; if (C.isDateStr(d)) exportToCalendar(C.tasksForDay(data, d).map(task => ({ date: d, task })), `revezo-${d}`); },
  'notify-toggle': () => { if (notifyOn()) disableNotifications(); else enableNotifications(); },
  'day-extra-edit':el => editExtra(el.dataset.date, el.dataset.id),
  'day-extra-del': el => deleteExtra(el.dataset.date, el.dataset.id),
  'open-date': el => openDate(el.dataset.date),
  'tpl-add': tplAdd,
  'tpl-edit': el => tplEdit(el.dataset.id),
  'tpl-del': el => tplDelete(el.dataset.id),
  'tpl-suggest': el => tplSuggest(Number(el.dataset.index)),
  'cal-prev': () => { calM--; if (calM < 0) { calM = 11; calY--; } renderCalendar(); },
  'cal-next': () => { calM++; if (calM > 11) { calM = 0; calY++; } renderCalendar(); },
  'cal-day': el => { selectedDate = el.dataset.date; renderCalendar(); const b = $('calGrid').querySelector(`[data-date="${selectedDate}"]`); if (b) b.focus(); },
  'edit-name': () => editName(),
  'edit-mode': editMode,
  'edit-scale': editScale,
  'edit-anchor': editAnchor,
  'edit-vacations': editVacations,
  'backup': openBackup,
  'export': exportData
};
function bindEvents() {
  document.addEventListener('click', e => {
    const card = e.target.closest('.card-task[data-task]');
    if (card) { if (drag.suppressClick) { e.preventDefault(); return; } openMoveSheet(card.dataset.date, card.dataset.task); return; }
    const nav = e.target.closest('[data-nav]');
    if (nav && !nav.closest('#sheet')) { e.preventDefault(); navigate(nav.dataset.nav); return; }
    if (nav) { closeSheet(); navigate(nav.dataset.nav); return; }
    const act = e.target.closest('[data-action]');
    if (act && ACTIONS[act.dataset.action]) { ACTIONS[act.dataset.action](act, e); return; }
    const tab = e.target.closest('#tplTabs [data-tpl]');
    if (tab) { tplTab = tab.dataset.tpl; renderRotinas(); tab.focus(); }
  });
  // escolha do modo (passo 2)
  $('modeChoices').addEventListener('click', e => {
    const b = e.target.closest('.choice'); if (!b) return;
    onb.mode = b.dataset.mode;
    $$('#modeChoices .choice').forEach(x => x.setAttribute('aria-checked', String(x === b)));
    syncModeButton();
  });
  $('modeChoices').addEventListener('keydown', e => arrowNav(e, '#modeChoices .choice', b => b.click()));
  $('tplTabs').addEventListener('keydown', e => arrowNav(e, '#tplTabs [data-tpl]', b => b.click()));
  // campos do passo 3
  $('onbScaleBody').addEventListener('change', e => {
    const f = e.target.dataset.onb; if (!f) return;
    if (f === 'anchor') { if (C.isDateStr(e.target.value)) onb.anchor = e.target.value; }
    else onb[f] = clamp(e.target.value, onb[f]);
    renderOnbScale(e.target.dataset.focus);
  });
  document.addEventListener('change', e => {
    const a = e.target.dataset && e.target.dataset.actionChange;
    if (a === 'override') {
      const d = e.target.dataset.date;
      if (C.DAY_TYPES.includes(e.target.value)) data.overrides[d] = e.target.value; else delete data.overrides[d];
      save(); renderCalendar(); const sel = $('dayCard').querySelector('select'); if (sel) sel.focus();
    } else if (a === 'restore') restoreFile(e.target);
  });
  $('loginForm').addEventListener('submit', submitLogin);
  $('signupForm').addEventListener('submit', submitSignup);
  $('deleteForm').addEventListener('submit', submitDelete);
  $('deleteConfirm').addEventListener('change', updateDeleteButton);
  $('deletePassword').addEventListener('input', updateDeleteButton);
  // folha inferior
  const sh = $('sheet');
  sh.addEventListener('click', e => {
    if (e.target === sh) { const r = sh.getBoundingClientRect(); if (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right) { closeSheet(); return; } }
    const b = e.target.closest('[data-sheet]'); if (!b) return;
    if (b.dataset.sheet === 'close') { closeSheet(); return; }
    const fn = sheetHandlers[b.dataset.sheet]; if (fn) fn(b, e);
  });
  sh.addEventListener('submit', e => { e.preventDefault(); const f = e.target.closest('[data-sheet-form]'); const fn = f && sheetHandlers[f.dataset.sheetForm]; if (fn) fn(f); });
  sh.addEventListener('close', () => { sheetHandlers = {}; });
  // arrastar
  $('board').addEventListener('pointerdown', onBoardPointerDown);
  $('board').addEventListener('contextmenu', e => { if (e.target.closest('.card-task')) e.preventDefault(); });
  window.addEventListener('pointermove', onPointerMove, { passive: false });
  window.addEventListener('pointerup', e => endDrag(e, false));
  window.addEventListener('pointercancel', e => endDrag(e, true));
  document.addEventListener('touchmove', e => { if (drag.s && drag.s.active) e.preventDefault(); }, { passive: false });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && drag.s && drag.s.active) endDrag(null, true); });
  // conexão, troca de dia e abas
  window.addEventListener('online', updateOnline);
  window.addEventListener('offline', updateOnline);
  const tick = () => { const t = today(); if (t !== lastToday) { lastToday = t; if (!$('app').hidden) renderAll(); } };
  setInterval(tick, 60000);
  setInterval(checkReminders, 20000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkReminders(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  window.addEventListener('storage', e => { if (mode === 'local' && e.key === K.local && e.newValue) { data = C.sanitizeData(store.get(K.local)); if (!$('app').hidden) renderAll(); } });
  window.addEventListener('beforeunload', e => { if (mode === 'cloud' && writePending && navigator.onLine) { e.preventDefault(); e.returnValue = ''; } });
}
function arrowNav(e, sel, activate) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
  const items = $$(sel), i = items.indexOf(document.activeElement); if (i < 0) return;
  e.preventDefault();
  const n = items[(i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length];
  n.focus(); activate(n);
}

boot();
})();
