/* MACHBERET_APP — מחברת: הקלטה, עריכה ב-Claude, מגירה, אישור לכספת */
const WEB_VERSION = '2026-12-20.1';
'use strict';

const Cap = window.capacitorExports || window.Capacitor;
const Vault = Cap.registerPlugin('Vault');
const Dict = Cap.registerPlugin('Dictation');
const Prefs = Cap.registerPlugin('Preferences');
const AppP = Cap.registerPlugin('App');
const Kbd = Cap.registerPlugin('Keyboard');
const Notif = Cap.registerPlugin('LocalNotifications');

const FOLDERS = { source: 'מקורות', idea: 'הגינה', course: 'קורסים', inbox: 'זמני', gate: 'שערים', journal: 'יומן' };
const DRAWER = '_מחברת/מגירה';
const LOG = '_מחברת/יומן';
const STATUS_TAGS = ['לפיתוח', 'לבדוק-מקור', 'לשאלה'];

const state = {
  apiKey: '', model: 'claude-sonnet-5-5', vaultName: null,
  drafts: [], current: null,
  rec: { active: false, committed: '', partial: '' },
};

/* ---------- עזרים ---------- */
const $ = (id) => document.getElementById(id);
function show(id) { document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === id)); }
let toastTimer;
function toast(msg, ms = 2800) { const t = $('toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), ms); }
const pad = (n) => String(n).padStart(2, '0');
function isoDate(d = new Date()) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function stamp(d = new Date()) { return `${isoDate(d)}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`; }
function heDate(d = new Date()) { return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`; }
function safeName(s) { return (s || 'ללא כותרת').replace(/[\\/:*?"<>|#^\[\]]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 90); }
function esc(s) { return String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function quoteLines(text, prefix = '> ') { return String(text).split('\n').map(l => prefix + l).join('\n'); }

async function getPref(k) { const r = await Prefs.get({ key: k }); return r.value; }
async function setPref(k, v) { await Prefs.set({ key: k, value: v }); }

/* ---------- כספת ---------- */
async function vaultReady() { try { const r = await withTimeout(Vault.getFolder(), 4000, 'כספת'); state.vaultName = r.name; return !!r.uri; } catch { return false; } }
async function readNote(path) { try { return (await Vault.readFile({ path })).content; } catch { return null; } }
async function writeNote(path, content) { await Vault.writeFile({ path, content }); }
async function noteExists(path) { try { return (await Vault.exists({ path })).exists; } catch { return false; } }
async function listNotes(folder = '') { try { return (await Vault.listNotes({ folder })).files || []; } catch { return []; } }

/** מפת הכספת ל-Claude: כותרות לפי תיקייה, כותרות-משנה בדפי מקור וקורס, ותגיות קיימות. */
async function buildVaultMap() {
  const files = (await listNotes()).filter(f => !f.path.startsWith('_'));
  const map = { sources: [], ideas: [], courses: [], gates: [], journal: [], other: [], tags: new Set() };
  for (const f of files.slice(0, 400)) {
    const parts = f.path.split('/');
    const title = parts[parts.length - 1].replace(/\.md$/i, '');
    const top = parts.length > 1 ? parts[0] : '';
    let content = '';
    if (files.length <= 250 || top === FOLDERS.source || top === FOLDERS.course) content = (await readNote(f.path)) || '';
    (content.match(/(^|\s)#([\p{L}\p{N}_\-\/]+)/gu) || []).forEach(t => map.tags.add(t.trim().slice(1)));
    const fm = content.match(/^---\n([\s\S]*?)\n---/);
    if (fm) (fm[1].match(/tags:\s*\[([^\]]*)\]/) || [, ''])[1].split(',').map(s => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean).forEach(t => map.tags.add(t));
    const headings = (content.match(/^##\s+.+$/gm) || []).map(h => h.replace(/^##\s+/, '')).slice(0, 40);
    if (top === FOLDERS.source) map.sources.push({ title, headings });
    else if (top === FOLDERS.course) map.courses.push({ title, headings: headings.slice(-5) });
    else if (top === FOLDERS.idea) map.ideas.push(title);
    else if (top === FOLDERS.gate) map.gates.push(title);
    else if (top === FOLDERS.journal) map.journal.push(title);
    else if (top !== FOLDERS.inbox) map.other.push(title);
  }
  map.journal = map.journal.sort().reverse().slice(0, 80);
  map.tags = [...map.tags].filter(t => !/^\d+$/.test(t)).slice(0, 150);
  return map;
}

/* ---------- Claude ---------- */
const SYSTEM_PROMPT = `אתה העורך של הערות קוליות שהמשתמש מקליט בזמן קריאה ולימוד, ומכניס לכספת אובסידיאן שלו. המשתמש עורך ספרים בעברית, ומקפיד על לשון מדויקת.

משימה: לקבל תמלול גולמי (STT, עם שגיאות זיהוי, מילות מילוי וחזרות) ולהחזיר הצעה מובנית בפורמט JSON בלבד.

כללי עריכה:
- ערוך לעברית כתובה, רהוטה וקולחת, בלשונו ובסגנונו של המשתמש. שמור על כל התוכן ועל כוונתו.
- אל תוסיף רעיונות, טענות, מקורות או הסברים משלך. אל תקצר עד כדי איבוד תוכן.
- תקן שגיאות זיהוי דיבור ברורות (במיוחד מונחים תורניים, שמות ספרים וארמית). אם אינך בטוח במילה, השאר אותה וסמן [?].
- הסר מילות מילוי, היסוסים וחזרות.
- ציטוטים שהמשתמש מצטט — סמן במירכאות.
- הוראות מפורשות שהמשתמש אומר בהקלטה ("כותרת:", "תגיות:", "תוסיף ל...", "תקשר ל...", "זה לגינה", "לזמני") — בצע אותן והסר אותן מהטקסט הערוך. הוראה מפורשת גוברת תמיד.

קביעת יעד (kind):
- "source": ההערה עוסקת בספר או במאמר מסוים. target = שם דף המקור הקיים מהרשימה אם מתאים (בדיוק כפי שהוא), אחרת שם הספר כפי שנאמר. section = פרק/חלק אם הוזכר (למשל "פרק ז׳"), התאם לכותרות קיימות בדף אם יש.
- "course": רק אם המשתמש הזכיר במפורש קורס/סמינריון/שיעור מהרשימה. target = שם הקורס בדיוק. section ריק.
- "inbox" (תיקיית זמני): ברירת המחדל לכל הערה שאינה על מקור או קורס מסוים. כל מחשבה כללית נכנסת לכאן, ומשם המשתמש יעביר אותה בסקירה השבועית.
- "journal" (יומן): הרהור אישי — מה עבר עליו, מה הוא מרגיש או חושב על חייו, על עבודתו ועל עצמו, כשזה לא מחשבה על ספר או קורס מסוים. רוב ההרהורים האישיים הם יומן ולא זמני. title = עיקר ההרהור, 2–7 מילים. target ריק.
- "idea" (הגינה): רק אם המשתמש אמר במפורש "לגינה", "זה רעיון לגינה" או דומה. title = המחשבה עצמה כמשפט קצר. target ריק.
- אם המשתמש הזכיר בתחילת ההקלטה שם של ספר, מאמר או קורס מהרשימה (גם בקיצור, למשל מילה ראשונה מהשם) — זו הוראה מפורשת, והיעד הוא אותו מקור.
- why: משפט קצר אחד שמסביר למה נבחר היעד (למשל: אמרת "בתניא פרק ז׳").

כותרת (title): חובה תמיד, גם בהערה קצרה. 2–7 מילים שמנסחות את עיקר ההערה. בהערת "idea" — המחשבה עצמה כמשפט.

תגיות: רק מתוך רשימת התגיות הקיימות ותגיות המצב (לפיתוח, לבדוק-מקור, לשאלה). מותר להציע לכל היותר תגית חדשה אחת, ב-newTag. אל תוסיף תגיות נושא בכוח; עדיף מעט.

קשרים:
- כל קישור שהמשתמש ביקש במפורש: requested=true, title כשם ההערה הקיימת אם יש התאמה, אחרת כפי שנאמר.
- הצעות שלך: עד 3, רק להערות שמופיעות ברשימות (כותרת מדויקת), ורק אם יש קשר ממשי. reason = סוג הקשר (מחזק / סותר / מרחיב / מקביל) ומשפט קצר למה.
- ברשומת יומן: חפש קשרים גם להערות בגינה (תובנה שההרהור נוגע בה) וגם לרשומות יומן קודמות (אותו עניין, אותה התלבטות, המשך). השתמש בשם הרשומה בדיוק כפי שהוא ברשימה, כולל התאריך.

החזר JSON בלבד, ללא טקסט נוסף, במבנה:
{"kind":"source|idea|course|inbox|journal","target":"","section":"","title":"","text":"","tags":[],"newTag":"","links":[{"title":"","reason":"","requested":false}],"why":""}`;

/** שם ספר/קורס שנאמר בתחילת ההקלטה הוא הוראה מפורשת — מזהים אותו בקוד, לא משאירים לניחוש. */
function detectExplicitTarget(transcript, map) {
  const norm = (x) => String(x || '').replace(/[״"׳'.,:;!?\-–—()]/g, ' ').replace(/\s+/g, ' ').trim();
  const head = ' ' + norm(transcript).split(' ').slice(0, 8).join(' ') + ' ';
  const cands = [
    ...map.sources.map(x => ({ kind: 'source', title: x.title })),
    ...map.courses.map(x => ({ kind: 'course', title: x.title })),
  ];
  let best = null;
  for (const c of cands) {
    const t = norm(c.title);
    const words = t.split(' ').filter(w => w.length >= 3);
    // התאמה לשם המלא, או למילה הראשונה המשמעותית בשם (למשל "קייסמנט")
    const keys = [t, words[0], words.slice(0, 2).join(' ')].filter(k => k && k.length >= 3);
    for (const k of keys) {
      const variants = [k, 'ב' + k, 'ה' + k, 'ל' + k];
      if (variants.some(v => head.includes(' ' + v + ' '))) {
        if (!best || k.length > best.len) best = { ...c, len: k.length };
      }
    }
  }
  return best;
}

async function callClaude(transcript, map) {
  const explicit = detectExplicitTarget(transcript, map);
  const isJournal = /^\s*(יומן|ליומן)[\s:,.\-–—]/.test(transcript + ' ');
  if (!state.apiKey) throw new Error('חסר מפתח API — הוסף אותו בהגדרות');
  const user = `רשימות הכספת:
דפי מקורות (וכותרות בתוכם): ${JSON.stringify(map.sources)}
קורסים: ${JSON.stringify(map.courses.map(c => c.title))}
הערות בגינה: ${JSON.stringify(map.ideas)}
רשומות יומן (האחרונות): ${JSON.stringify(map.journal)}
שערים: ${JSON.stringify(map.gates)}
הערות אחרות: ${JSON.stringify(map.other.slice(0, 100))}
תגיות קיימות: ${JSON.stringify(map.tags)}
תאריך היום: ${heDate()}
${await personalContext()}${explicit ? `\nהוראה מפורשת: המשתמש פתח את ההקלטה בשם "${explicit.title}". היעד הוא kind="${explicit.kind}" ו-target="${explicit.title}" — גם אם ההערה קצרה או נראית כבדיקה. הסר את שם המקור מתחילת הטקסט הערוך.\n` : ''}${isJournal ? '\nהוראה מפורשת: המשתמש פתח במילה "יומן" — kind="journal". הסר את המילה מהטקסט.\n' : ''}
התמלול:
"""
${transcript}
"""`;
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': state.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({ model: state.model, max_tokens: 2500, system: SYSTEM_PROMPT, messages: [{ role: 'user', content: user }] }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const m = data?.error?.message || res.status;
    if (res.status === 401) throw new Error('המפתח לא תקין או שפג תוקפו — עדכן אותו בהגדרות');
    throw new Error('שגיאה מ-Claude: ' + m);
  }
  const txt = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  const m = txt.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('Claude לא החזיר תשובה במבנה הצפוי');
  const p = JSON.parse(m[0]);
  if (p.kind === 'idea' && !/לגינה|לגן|לתיקיית הגינה/.test(transcript)) p.kind = 'inbox';
  if (isJournal) p.kind = 'journal';
  if (explicit && !isJournal) { p.kind = explicit.kind; p.target = explicit.title; if (!p.why || /לא ברור/.test(p.why)) p.why = `אמרת "${explicit.title.split(' ')[0]}" בתחילת ההקלטה`; }
  return {
    kind: ['source', 'idea', 'course', 'inbox', 'journal'].includes(p.kind) ? p.kind : 'inbox',
    target: p.target || '', section: p.section || '', title: p.title || '', text: p.text || transcript,
    tags: Array.isArray(p.tags) ? p.tags : [], newTag: p.newTag || '',
    links: (Array.isArray(p.links) ? p.links : []).map(l => ({ title: l.title, reason: l.reason || '', requested: !!l.requested, accepted: !!l.requested })),
    why: p.why || '',
  };
}

/* ---------- טיוטות במגירה (קבצים בכספת, כדי שיסתנכרנו) ---------- */
/* טיוטות ויומן נשמרים בתוך האפליקציה — לא בכספת, כדי לא להעמיס עליך קבצים פנימיים באובסידיאן */
function fileToDraft(content) {
  const m = content.match(/^---\nmachberet: (.*)\n---/);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}
async function readJSON(key) { try { return JSON.parse((await getPref(key)) || '[]'); } catch { return []; } }
async function writeJSON(key, v) { await setPref(key, JSON.stringify(v)); }
async function saveDraft(d) {
  const all = (await readJSON('drafts')).filter(x => x.id !== d.id);
  all.push(d); await writeJSON('drafts', all);
}
async function loadDrafts() {
  const out = await readJSON('drafts');
  out.sort((a, b) => (b.created || '').localeCompare(a.created || ''));
  state.drafts = out;
  return out;
}
async function deleteDraft(d) { await writeJSON('drafts', (await readJSON('drafts')).filter(x => x.id !== d.id)); }

/** העברה חד-פעמית: קבצים פנימיים שנכתבו בעבר לתיקייה _מחברת בכספת עוברים לאפליקציה, והתיקייה נמחקת. */
async function migrateFromVault() {
  if ((await getPref('migrated1')) === 'yes') return;
  for (const [folder, key] of [[DRAWER, 'drafts'], [LOG, 'log']]) {
    const files = await listNotes(folder);
    if (!files.length) continue;
    const list = await readJSON(key);
    for (const f of files) {
      const c = await readNote(f.path); const e = c && fileToDraft(c);
      if (e && !list.some(x => x.id === e.id)) list.push(e);
    }
    await writeJSON(key, list);
  }
  try { await Vault.deleteFile({ path: '_מחברת' }); } catch { }
  await setPref('migrated1', 'yes');
}

/** תיקון חד-פעמי: הערות שהאפליקציה שמה בגינה בלי שביקשת — עוברות לזמני. רק כאלה שהאפליקציה עצמה כתבה (לפי היומן). */
async function moveMisplacedIdeas() {
  if ((await getPref('migrated2')) === 'yes') return 0;
  const log = await readJSON('log');
  let moved = 0;
  for (const e of log) {
    if (e.kind !== 'idea' || !e.path || !e.path.startsWith(FOLDERS.idea + '/')) continue;
    if (/לגינה|לגן/.test(e.transcript || '')) continue;
    const content = await readNote(e.path);
    if (content == null) continue;
    const name = e.path.split('/').pop().replace(/\.md$/i, '');
    const dest = await uniquePath(FOLDERS.inbox, safeName(`${isoDate(new Date(e.created))} ${name}`));
    await writeNote(dest, content);
    await Vault.deleteFile({ path: e.path });
    e.path = dest; e.kind = 'inbox';
    moved++;
  }
  await writeJSON('log', log);
  await setPref('migrated2', 'yes');
  return moved;
}

function destLabel(p) {
  if (!p) return 'ממתין לעריכה';
  if (p.kind === 'source') return `תוספת ל״${p.target}״${p.section ? ' ← ' + p.section : ''}`;
  if (p.kind === 'course') return `תוספת לקורס ״${p.target}״`;
  if (p.kind === 'idea') return 'הערה חדשה בגינה';
  if (p.kind === 'journal') return 'רשומה ביומן';
  return 'לתיקיית זמני';
}

async function refreshWidget() {
  const log = state.log || [];
  const last = log[0]?.title || '';
  try { await Vault.setWidgetInfo({ count: log.length, last }); } catch { }
}

/* ---------- יומן: מה נכנס לכספת השבוע (בשביל הסקירה השבועית) ---------- */
async function writeLog(d, path) {
  const p = d.proposal;
  const entry = { id: d.id, created: d.created, inserted: new Date().toISOString(), path, kind: p.kind, target: p.target, section: p.section,
    title: p.title, text: p.text, tags: p.tags, links: p.links.filter(l => l.accepted).map(l => ({ title: l.title, reason: l.reason })),
    suggested: p.links.filter(l => !l.accepted).map(l => ({ title: l.title, reason: l.reason })), newTag: p.newTag, why: p.why, transcript: d.transcript, reviewed: false };
  const cutoff = Date.now() - 60 * 864e5;
  // הערה שעוד לא נסקרה נשמרת תמיד — עד הסקירה הבאה, גם אם עברו שבועות
  const all = (await readJSON('log')).filter(x => (!x.reviewed || new Date(x.inserted).getTime() >= cutoff) && x.id !== entry.id);
  all.push(entry);
  await writeJSON('log', all);
}
/** כל מה שנכנס מאז הסקירה הקודמת — בלי הגבלת זמן. */
async function loadUnreviewed() {
  return (await readJSON('log')).filter(e => !e.reviewed).sort((a, b) => (b.inserted || '').localeCompare(a.inserted || ''));
}
async function loadLog(days = 7) {
  const since = Date.now() - days * 864e5;
  const out = (await readJSON('log')).filter(e => new Date(e.inserted).getTime() >= since);
  out.sort((a, b) => (b.inserted || '').localeCompare(a.inserted || ''));
  state.log = out;
  return out;
}

let renderGen = 0;
async function renderHome() {
  const gen = ++renderGen;
  const ready = await vaultReady();
  const hint = $('setup-hint');
  if (!ready || !state.apiKey) {
    hint.classList.remove('hidden');
    hint.innerHTML = !ready ? 'כדי להתחיל, בחר את תיקיית הכספת בהגדרות.' : 'כדי שהעריכה תעבוד, הדבק את מפתח ה-API בהגדרות.';
    hint.onclick = openSettings;
  } else hint.classList.add('hidden');
  if (ready) { await loadDrafts(); await loadLog().catch(() => { state.log = []; }); } else { state.drafts = []; state.log = []; }
  const list = document.createElement('div');
  const n = state.log.length;
  $('drawer-count').textContent = n ? (n === 1 ? 'הערה אחת השבוע' : `${n} הערות השבוע`) : '';
  $('drawer-empty').classList.toggle('hidden', state.drafts.length + n > 0);
  const pendingReview = (await loadUnreviewed()).length;
  $('review-sub').textContent = pendingReview ? (pendingReview === 1 ? 'הערה אחת מחכה לסקירה' : `${pendingReview} הערות מחכות לסקירה`) : 'הכול נסקר';
  const tab = state.tab || 'notes';
  for (const t of ['notes', 'tasks', 'rem']) { $('tab-' + t).classList.toggle('on', tab === t); $('tab-' + t).setAttribute('aria-selected', tab === t); }
  $('list-title').textContent = tab === 'tasks' ? 'נשלח לצלול השבוע' : tab === 'rem' ? 'תזכורות' : 'השבוע';
  const draftTab = (d) => (d.route === 'tzalul' || isTaskRecording(d.transcript)) ? 'tasks' : (d.route === 'reminder' || isReminderRecording(d.transcript)) ? 'rem' : 'notes';
  for (const d of state.drafts.filter(d => !d.pad && draftTab(d) === tab)) {
    const b = document.createElement('button');
    b.className = (tab === 'tasks' ? 'task-card' : 'note-card') + (d.error ? ' err' : '');
    const pend = tab === 'tasks' ? '⏳ נשלח לצלול…' : tab === 'rem' ? '⏳ קובע תזכורת…' : 'בעיבוד…';
    b.innerHTML = `<div class="top"><span>${esc(d.error ? (tab === 'tasks' ? '✕ לא נשלח לצלול — ' : 'עוד לא הצליח — ') + d.error + ' · הקש לניסיון חוזר' : pend)}</span></div><div class="ex">${esc(d.transcript)}</div>`;
    b.onclick = () => processPending();
    list.appendChild(b);
  }
  if (tab === 'tasks') {
    const all = await readJSON('taskLog');
    const tl = all.filter(x => Date.now() - new Date(x.inserted).getTime() < 7 * 864e5).sort((a, b) => b.inserted.localeCompare(a.inserted));
    for (const x of tl) {
      const shown = x.tasks.map((t, i) => ({ t, i })).filter(o => !o.t.hidden);
      if (!shown.length) continue;
      const c = document.createElement('div'); c.className = 'task-card';
      c.innerHTML = `<div class="top"><span class="sent-ok">✓ נכנס לצלול</span><span>${esc(whenText(x.inserted))}</span></div>`;
      for (const { t, i } of shown) {
        const where = [t.focus ? '★ פוקוס' : '', t.project ? 'פרויקט ' + t.project : '', TZ_LISTS[t.list] || '', t.due ? 'עד ' + t.due.split('-').reverse().slice(0, 2).join('.') : ''].filter(Boolean).join(' · ');
        const row = document.createElement('div'); row.className = 'task-item';
        row.innerHTML = `<span class="box"></span><div class="ti"><div class="tt">${esc(t.title)}</div><div class="where">${esc(where)}</div></div>
          <button class="ti-del" aria-label="הסרה מהרשימה"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;
        row.querySelector('.ti-del').onclick = async () => {
          const log = await readJSON('taskLog'); const e = log.find(z => z.id === x.id && z.inserted === x.inserted);
          if (e && e.tasks[i]) e.tasks[i].hidden = true;
          await writeJSON('taskLog', log); renderHome();
        };
        c.appendChild(row);
      }
      list.appendChild(c);
    }
    $('drawer-empty').textContent = 'עוד לא נשלחו משימות השבוע. התחל הקלטה במילה "משימה".';
    $('drawer-empty').classList.toggle('hidden', list.children.length > 0);
  } else if (tab === 'rem') {
    await renderReminders(list);
    $('drawer-empty').textContent = 'אין תזכורות. התחל הקלטה ב"תזכיר לי", למשל: "תזכיר לי ב-2:40 את השיחה עם נועה".';
    $('drawer-empty').classList.toggle('hidden', list.children.length > 0);
  } else {
    for (const e of state.log) {
      const b = document.createElement('button');
      b.className = 'note-card';
      b.innerHTML = `<div class="top"><span class="chip-dest ${e.kind}">${esc(shortDest(e))}</span><span class="when">${esc(whenText(e.inserted))}</span></div>
        <div class="t">${esc(e.title || 'הערה')}</div>
        <div class="ex">${esc(e.text)}</div>`;
      b.onclick = () => openNote(e);
      list.appendChild(b);
    }
    $('drawer-empty').textContent = 'עוד לא נכנסו הערות השבוע. הקש על המיקרופון ודבר.';
    $('drawer-empty').classList.toggle('hidden', list.children.length > 0);
  }
  if (gen !== renderGen) return;
  $('drawer-list').replaceChildren(...list.childNodes);
  refreshWidget();
}

/* ---------- הקלטה ---------- */
let doneResolver = null;

async function startRecording() {
  // הקלטה "פעילה" רק אם מסך ההקלטה באמת פתוח; אחרת זו שארית של הקלטה שנקטעה (מעבר אפליקציה, ווידג'ט) — מאפסים
  if (state.rec.active && document.querySelector('.screen.active')?.id === 'recording') return;
  if (state.rec.active) { try { await Dict.cancel(); } catch { } state.rec = { active: false, committed: '', partial: '' }; }
  if (!(await vaultReady())) { toast('קודם בחר את תיקיית הכספת בהגדרות'); openSettings(); return; }
  try {
    const avail = await Dict.available();
    if (!avail.available) { toast('זיהוי דיבור לא זמין במכשיר'); return; }
  } catch { }
  state.rec = { active: true, committed: '', partial: '' };
  $('rec-text').textContent = '';
  $('rec-status').textContent = 'מקשיב…';
  show('recording');
  const mode = (await getPref('inputMode')) || 'keyboard';
  if (mode === 'keyboard') { keyboardMode(); return; }
  if (mode === 'popup') { popupLoop(); return; }
  $('recording').classList.remove('kbd'); $('rec-input').classList.add('hidden'); $('rec-text').classList.remove('hidden');
  try {
    const r = await Dict.start({ language: (await getPref('speechLang')) || 'iw-IL', engine: (await getPref('speechEngine')) || '' });
    state.rec.service = (r && r.service) || '';
  }
  catch (e) {
    state.rec.active = false; show('home');
    toast(e.message === 'permission-denied' ? 'צריך הרשאת מיקרופון כדי להקליט' : 'לא הצלחתי להתחיל הקלטה: ' + e.message, 4000);
  }
}

function recText() { return (state.rec.committed + ' ' + state.rec.partial).trim(); }

async function setupSpeechListeners() {
  await Dict.removeAllListeners().catch(() => { });
  Dict.addListener('partial', ({ text }) => { state.rec.partial = text || ''; $('rec-text').textContent = recText(); });
  Dict.addListener('final', ({ text }) => {
    if (text) state.rec.committed = (state.rec.committed + ' ' + text).trim();
    state.rec.partial = '';
    $('rec-text').textContent = recText();
  });
  const ERR = { 1: 'רשת: זמן קצוב', 2: 'רשת', 3: 'שמע', 4: 'שרת', 5: 'לקוח', 6: 'שקט ארוך', 7: 'לא זוהו מילים', 8: 'המנוע עסוק', 9: 'אין הרשאה', 10: 'יותר מדי בקשות', 11: 'שרת התנתק', 12: 'השפה לא נתמכת', 13: 'השפה לא זמינה' };
  Dict.addListener('engine', ({ service, language }) => { setPref('speechEngine', service); setPref('speechLang', language); });
  Dict.addListener('ready', () => { $('rec-status').textContent = 'מקשיב…'; });
  Dict.addListener('status', ({ what, code }) => {
    if (what === 'speech') $('rec-status').textContent = 'שומע אותך…';
    else if (what === 'error') { state.rec.lastErr = code; $('rec-status').textContent = 'מקשיב… (' + (ERR[code] || ('קוד ' + code)) + ')'; }
  });
  Dict.addListener('error', async ({ code, message }) => {
    if (message === 'no-hebrew-engine') {
      // אף מנוע רציף לא תומך בעברית — עוברים לחלון ההכתבה של גוגל, וזוכרים את הבחירה
      await setPref('inputMode', 'keyboard');
      state.rec.active = false;
      toast('המנוע המובנה לא תומך בעברית — עובר למיקרופון של המקלדת', 4000);
      keyboardMode();
      return;
    }
    toast('שגיאת זיהוי דיבור (' + code + ')', 3500);
  });
  Dict.addListener('done', () => { if (doneResolver) { doneResolver(); doneResolver = null; } });
}

function keyboardMode() {
  state.rec = { active: true, committed: '', partial: '', kbd: true };
  const box = $('rec-input');
  box.innerHTML = '';
  // טקסט שנכתב ולא נשמר (יציאה, קריסה) — מוחזר לתיבה
  try {
    const d = JSON.parse(localStorage.getItem('mb_recdraft') || 'null');
    if (d && d.html && Date.now() - d.t < 7 * 864e5) {
      box.innerHTML = d.html;
      if (d.pad && !state.recPad && padS.tabs.some(t => t.name === d.pad)) state.recPad = d.pad;
      setTimeout(() => toast(`שוחזר טקסט שלא נשמר${d.pad ? ` (ל״${padLeaf(d.pad)}״)` : ''}`, 3500), 300);
    }
  } catch { }
  box.oninput = () => { clearTimeout(box._sv); box._sv = setTimeout(() => { try { if (box.innerText.trim()) localStorage.setItem('mb_recdraft', JSON.stringify({ html: box.innerHTML, pad: state.recPad || null, t: Date.now() })); else localStorage.removeItem('mb_recdraft'); } catch { } }, 400); };
  $('recording').classList.add('kbd');
  $('recording').classList.toggle('to-pad', !!state.recPad);
  box.classList.remove('hidden');
  $('rec-text').classList.add('hidden');
  $('rec-status').textContent = 'הקש על המיקרופון במקלדת ודבר. כשתסיים — לחץ "סיום".';
  show('recording');
  setTimeout(() => { box.focus(); try { Kbd.show(); } catch { } }, 150);
}

async function popupLoop() {
  state.rec = { active: true, committed: state.rec.committed || '', partial: '', popup: true };
  show('recording');
  $('rec-status').textContent = 'דבר בחלון של גוגל. כשתסיים — סגור את החלון.';
  $('rec-text').textContent = state.rec.committed;
  const lang = (await getPref('speechLang')) || 'iw-IL';
  while (state.rec.active) {
    let r;
    try { r = await Dict.prompt({ language: lang, prompt: 'דבר עכשיו' }); }
    catch (e) { toast('חלון ההכתבה לא זמין: ' + e.message, 5000); break; }
    if (!r || r.cancelled || !r.text) break;
    state.rec.committed = (state.rec.committed + ' ' + r.text).trim();
    $('rec-text').textContent = state.rec.committed;
  }
  state.rec.active = false;
  const transcript = state.rec.committed.trim();
  if (!transcript) { show(afterRecScreen()); state.recPad = null; toast('לא נקלט דיבור'); return; }
  await processTranscript(transcript);
}

async function stopRecording(cancel = false) {
  if (state.rec.popup) { state.rec.active = false; return; }
  if (state.rec.kbd) {
    state.rec.active = false;
    try { Kbd.hide(); } catch { }
    const box = $('rec-input');
    // לפנקס — שומרים הדגשה ושורות (markdown); להגיגית — טקסט רגיל, Claude יערוך
    const t = state.recPad ? padHtmlToMd(box) : box.innerText.replace(/\u00a0/g, ' ').trim();
    try { localStorage.removeItem('mb_recdraft'); } catch { }
    if (cancel || !t) { show(afterRecScreen()); state.recPad = null; if (!cancel) toast('לא נכתב כלום'); return; }
    await processTranscript(t, !!state.recPad);
    return;
  }
  if (!state.rec.active && !cancel) return;
  state.rec.active = false;
  if (cancel) { try { await Dict.cancel(); } catch { } show(afterRecScreen()); state.recPad = null; return; }
  $('rec-status').textContent = 'מסיים…';
  const done = new Promise(r => { doneResolver = r; setTimeout(r, 3500); });
  try { await Dict.stop(); } catch { }
  await done;
  if (state.rec.partial) { state.rec.committed = (state.rec.committed + ' ' + state.rec.partial).trim(); state.rec.partial = ''; }
  const transcript = state.rec.committed.trim();
  if (!transcript) {
    show(afterRecScreen()); state.recPad = null;
    const ERRM = { 7: 'לא זוהו מילים', 6: 'לא נשמע דיבור', 12: 'השפה עברית לא נתמכת במנוע', 13: 'עברית לא זמינה במנוע', 9: 'אין הרשאת מיקרופון', 2: 'אין חיבור רשת', 3: 'בעיית שמע', 5: 'שגיאת לקוח' };
    toast('לא נקלט דיבור' + (state.rec.lastErr ? ' — ' + (ERRM[state.rec.lastErr] || 'קוד ' + state.rec.lastErr) : '') + (state.rec.service ? ' · מנוע: ' + state.rec.service : ''), 9000);
    return;
  }
  await processTranscript(transcript);
}

/** אחרי "סיום": שומרים מיד וחוזרים — העריכה ב-Claude רצה ברקע, בלי שום פעולה מצדך. */
async function processTranscript(transcript, isMd = false) {
  const d = { id: stamp(), created: new Date().toISOString(), transcript, proposal: null, error: null };
  if (isMd) d.md = true;
  const toPad = state.recPad; state.recPad = null;
  if (toPad) {
    d.pad = toPad;
    try { await padAddDraft(d); toast(`נכנס ל״${padLeaf(toPad)}״`, 1800); show('pad'); renderPad(); return; }
    catch { /* הכספת לא זמינה כרגע — נשמר כטיוטה וייכנס אחר כך */ }
  }
  try { await saveDraft(d); }
  catch (e) { toast('לא הצלחתי לשמור: ' + e.message, 5000); show(toPad ? 'pad' : 'home'); return; }
  state.drafts.unshift(d);
  if (toPad) { toast('נשמר — ייכנס לפנקס כשהכספת תהיה זמינה', 2500); show('pad'); renderPad(false); return; }
  toast(isTaskRecording(transcript) ? 'נשמר ✓ — נשלח לצלול בעוד רגע' : isReminderRecording(transcript) ? 'נשמר ✓ — קובע תזכורת…' : 'נשמר ✓ — ייכנס לכספת בעוד רגע', 2200);
  await renderHome().catch(() => { });
  show('home');
  if (state.fromWidget) { state.fromWidget = false; setTimeout(() => { try { AppP.minimizeApp(); } catch { } }, 700); }
  processPending();
}


/* ===================== פנקס ===================== */
/* כל לשונית = קובץ רשימת סימון ב-_הגיגית/פנקס. הקלטה מתוך לשונית נכנסת אליה (לפי מיקום בלבד). */
const PAD_DIR = '_הגיגית/פנקס';
const PAD_COLORS = {
  orange: { name: 'כתום', bg: '#FCE9D7', ink: '#7A3E0C', line: '#F3D9BF', box: '#C9A783', dot: '#F2B27A' },
  green: { name: 'ירוק', bg: '#D9ECE6', ink: '#1F5A4D', line: '#BFDDD3', box: '#7FA99C', dot: '#7FBFAE' },
  blue: { name: 'כחול', bg: '#DCE7F8', ink: '#1D4F92', line: '#C9D9F2', box: '#8DA8D3', dot: '#8DB1E8' },
  purple: { name: 'סגול', bg: '#ECE5F6', ink: '#4B2A6B', line: '#DCCFEE', box: '#A893C6', dot: '#B9A3DB' },
  pink: { name: 'ורוד', bg: '#F9E1E7', ink: '#8A2846', line: '#F0C9D3', box: '#CF94A5', dot: '#E9A3B5' },
  gray: { name: 'אפור', bg: '#E9ECF0', ink: '#3E444B', line: '#D5DAE1', box: '#9AA3AE', dot: '#B5BCC6' },
};
const PAD_DEFAULTS = [['הדרכה', 'orange'], ['משפחה', 'green'], ['רעיונות עבודה', 'blue']];
const PAD_ITEM = /^\s*[-*]\s+\[( |x|X)\]\s+(.*?)\s*(?:<!--\s*(.*?)\s*-->)?\s*$/;
const padS = { tabs: [], groups: {}, top: [], cur: null, undo: null, sendTimer: null };
/* לשוניות ותת-לשוניות: מפתח של לשונית = הנתיב היחסי שלה, "משפחה" או "טיפול/יוסף".
   לשונית ראשית עם תת-לשוניות = תיקייה; הצבע והסדר שלה בקובץ _לשונית.md שבתוכה. */
const PAD_GMETA = '_לשונית';
const padLeaf = (key) => String(key || '').split('/').pop();
const padGroupOf = (key) => String(key || '').includes('/') ? String(key).split('/')[0] : null;
const padLabel = (key) => String(key || '').replace('/', ' › ');
const padGroupMetaPath = (g) => `${PAD_DIR}/${g}/${PAD_GMETA}.md`;
function padColorOf(key) {
  const g = padGroupOf(key);
  if (g && padS.groups[g]) return PAD_COLORS[padS.groups[g].color] || PAD_COLORS.purple;
  const t = padS.tabs.find(x => x.name === key);
  return PAD_COLORS[t && t.color] || PAD_COLORS.blue;
}
/** בונה את רשימת הלשוניות הראשיות (לשונית רגילה או קבוצה), לפי הסדר. */
function padBuildTop() {
  const top = [], seen = new Set();
  for (const t of padS.tabs) {
    const g = padGroupOf(t.name);
    if (!g) top.push({ type: 'tab', key: t.name, order: t.order });
    else if (!seen.has(g)) { seen.add(g); top.push({ type: 'group', name: g, order: (padS.groups[g] || {}).order ?? 99 }); }
  }
  for (const g of Object.keys(padS.groups)) if (!seen.has(g)) top.push({ type: 'group', name: g, order: padS.groups[g].order ?? 99 });
  top.sort((a, b) => a.order - b.order || (a.key || a.name).localeCompare(b.key || b.name, 'he'));
  for (const e of top) if (e.type === 'group') e.children = padS.tabs.filter(t => padGroupOf(t.name) === e.name).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'he')).map(t => t.name);
  padS.top = top;
  return top;
}
function padSaveCache() {
  try { localStorage.setItem('mb_pad', JSON.stringify({ cur: padS.cur, groups: padS.groups, tabs: padS.tabs.map(t => ({ name: t.name, color: t.color, order: t.order, items: t.items.filter(i => !i.done) })) })); } catch { }
}
/** אחרי שינוי מבנה: מעדכנים מהזיכרון מיד (מהיר), ומאמתים מול הכספת ברקע. */
function padCommit() {
  padBuildTop(); padSaveCache();
  clearTimeout(padS.bgT);
  padS.bgT = setTimeout(() => { padLoad().then(() => { if ($('pad-sheet').classList.contains('hidden')) renderPad(false); }).catch(() => { }); }, 3000);
}
async function padWriteGroupMeta(g, meta) {
  padS.groups[g] = { ...(padS.groups[g] || {}), ...meta };
  await writeNote(padGroupMetaPath(g), `---\nצבע: ${meta.color || 'purple'}\nסדר: ${meta.order ?? 99}\n---\nקובץ הגדרות של הלשונית "${g}" בפנקס. התת-לשוניות הן הקבצים שבתיקייה הזו.\n`);
}

/* ארגון חד-פעמי (ביקש המשתמש, 16.12): הדרכה, קבוצה, הלל, יוסף, אייל, איתן → תת-לשוניות של "טיפול", בראש הפנקס. */
async function padGroupTipul() {
  if (await getPref('padGroupTipul1')) return false;
  const kids = ['הדרכה', 'קבוצה', 'הלל', 'יוסף', 'אייל', 'איתן'];
  const files = (await listNotes(PAD_DIR)).map(f => f.path);
  const present = kids.filter(n => files.includes(padPath(n)));
  if (!present.length || files.some(p => p.startsWith(PAD_DIR + '/טיפול/'))) { await setPref('padGroupTipul1', 'skip'); return false; }
  await padWriteGroupMeta('טיפול', { color: 'purple', order: 0 });
  let k = 1;
  for (const n of present) {
    const tab = parsePad(await readNote(padPath(n)), n);
    tab.order = k++;
    await writeNote(padPath('טיפול/' + n), serializePad(tab));
    await Vault.deleteFile({ path: padPath(n) });
  }
  const last = await getPref('padTab');
  if (present.includes(last)) { await setPref('padTab', 'טיפול/' + last); padS.cur = 'טיפול/' + last; }
  else if (present.includes(padS.cur)) padS.cur = 'טיפול/' + padS.cur;
  // הקלטות שעוד מחכות להיכנס ללשונית שהועברה
  try { for (const d of await readJSON('drafts')) if (d.pad && present.includes(d.pad)) { d.pad = 'טיפול/' + d.pad; await saveDraft(d); } } catch { }
  await setPref('padGroupTipul1', new Date().toISOString());
  return present.length;
}
let padGroupDone = false;

function padEnabled() { return state.padHome !== 'off'; }
function padPath(name) { return `${PAD_DIR}/${name}.md`; }

function parsePad(content, name) {
  const tab = { name, color: 'blue', order: 99, items: [], other: [] };
  let body = content || '';
  const fm = body.match(/^---\n([\s\S]*?)\n---\n?/);
  if (fm) {
    const c = fm[1].match(/צבע:\s*(\w+)/); if (c && PAD_COLORS[c[1]]) tab.color = c[1];
    const o = fm[1].match(/סדר:\s*(\d+)/); if (o) tab.order = +o[1];
    body = body.slice(fm[0].length);
  }
  // גם טקסט שנכתב ידנית באובסידיאן נחשב לפריט: "- [ ] x", "- x" / "* x", או פסקה רגילה (שורות רצופות = פריט אחד, שורה ריקה מפרידה)
  let para = null;
  const flush = () => { if (para && para.length) tab.items.push({ text: para.join('<br>'), done: false, added: '', doneAt: '' }); para = null; };
  for (const line of body.split('\n')) {
    const m = line.match(PAD_ITEM);
    if (m) {
      flush();
      const meta = m[3] || '';
      tab.items.push({ text: m[2].trim(), done: m[1] !== ' ', added: (meta.match(/נוסף\s+([\d-]+)/) || [])[1] || '', doneAt: (meta.match(/טופל\s+([\d-]+)/) || [])[1] || '' });
      continue;
    }
    const t = line.trim();
    if (!t) { flush(); continue; }
    if (/^#{1,6}\s/.test(t) || /^(---|```|>)/.test(t)) { flush(); tab.other.push(line); continue; }
    const bullet = t.match(/^[-*+]\s+(.*)$/) || t.match(/^\d+[.)]\s+(.*)$/);
    if (bullet) { flush(); tab.items.push({ text: bullet[1].trim(), done: false, added: '', doneAt: '' }); continue; }
    (para = para || []).push(t);
  }
  flush();
  return tab;
}

function serializePad(tab) {
  const items = [...tab.items.filter(i => !i.done), ...tab.items.filter(i => i.done)];
  const lines = items.map(i => `- [${i.done ? 'x' : ' '}] ${i.text.replace(/\n+/g, ' ')} <!-- ${[i.added ? 'נוסף ' + i.added : '', i.done && i.doneAt ? 'טופל ' + i.doneAt : ''].filter(Boolean).join(' · ')} -->`.replace(' <!--  -->', ''));
  return `---\nצבע: ${tab.color}\nסדר: ${tab.order}\n---\n${lines.join('\n')}${lines.length ? '\n' : ''}${tab.other.length ? '\n' + tab.other.join('\n') + '\n' : ''}`;
}

/* ארגון חד-פעמי (ביקש המשתמש, 15.12): הערות שמתחילות ב"הלל"/"יוסף" יוצאות מ"הדרכה" ללשוניות משלהן;
   ב"יוסף" כל פסקה הופכת לפריט נפרד; נוספות לשוניות "אייל" ו"איתן" (ו"קבוצה" אם חסרה); סדר: הדרכה, קבוצה, הלל, יוסף, אייל, איתן, ואחריהן השאר. */
let padReorgP = null, padReorgDone = false;
async function padReorgKids() {
  if (await getPref('padReorgKids1')) return false;
  const files = (await listNotes(PAD_DIR)).filter(f => f.path.split('/').length === 3);
  const names = files.map(f => f.path.split('/').pop().replace(/\.md$/i, ''));
  if (!names.includes('הדרכה')) { await setPref('padReorgKids1', 'no-tab'); return false; }
  const kids = ['הלל', 'יוסף'];
  const moved = { 'הלל': [], 'יוסף': [] };
  await padMutate('הדרכה', (t) => {
    t.items = t.items.filter(it => {
      const first = padPlain(it.text).trim().split(/[\s:,.\-–—]+/)[0];
      const k = kids.find(n => first === n);
      if (k) { moved[k].push(it); return false; }
      return true;
    });
  });
  const splitParas = (md) => {
    let parts = md.split(/(?:\s*<br>\s*){2,}/i);
    if (parts.length === 1) parts = md.split(/\s*<br>\s*/i);
    return parts.map(x => x.trim()).filter(x => padPlain(x).trim());
  };
  const colors = { 'קבוצה': 'purple', 'הלל': 'pink', 'יוסף': 'green', 'אייל': 'blue', 'איתן': 'gray' };
  for (const name of ['קבוצה', 'הלל', 'יוסף', 'אייל', 'איתן']) {
    const exists = names.includes(name);
    const tab = exists ? parsePad(await readNote(padPath(name)), name) : { name, color: colors[name], order: 99, items: [], other: [] };
    for (const it0 of (moved[name] || [])) {
      // שורה ראשונה שהיא רק השם ("יוסף" / "יוסף:") מיותרת בלשונית שנקראת כך — מסירים
      const it = { ...it0, text: it0.text.replace(new RegExp('^\\s*(?:\\*\\*)?' + name + '(?:\\*\\*)?\\s*[:：.\\-–—]?\\s*<br>\\s*', 'i'), '') };
      if (name === 'יוסף') for (const para of splitParas(it.text)) tab.items.push({ text: para, done: false, added: it.added, doneAt: '' });
      else if (padPlain(it.text).trim()) tab.items.push({ ...it });
    }
    await writeNote(padPath(name), serializePad(tab));
    if (!exists) names.push(name);
  }
  // סדר הלשוניות
  const first = ['הדרכה', 'קבוצה', 'הלל', 'יוסף', 'אייל', 'איתן'];
  const rest = [];
  for (const n of names.filter(n => !first.includes(n))) { const t = parsePad(await readNote(padPath(n)), n); rest.push(t); }
  rest.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'he'));
  const order = [...first, ...rest.map(t => t.name)];
  for (let i = 0; i < order.length; i++) await padMutate(order[i], (t) => { t.order = i + 1; }).catch(() => { });
  await setPref('padReorgKids1', new Date().toISOString());
  return { hillel: moved['הלל'].length, yosef: moved['יוסף'].length };
}

async function padLoad() {
  if (!padReorgDone) try { padReorgP = padReorgP || padReorgKids(); const r = await padReorgP; if (padReorgDone) { } else if ((padReorgDone = true) && r) toast(`סידרתי את הלשוניות: הלל (${r.hillel}), יוסף (${r.yosef}), ונוספו אייל ואיתן`, 4500); } catch (e) { toast('סידור הלשוניות לא הצליח: ' + e.message, 5000); }
  if (!padGroupDone) { padGroupDone = true; try { const n = await padGroupTipul(); if (n) toast(`${n} לשוניות הועברו לתוך "טיפול"`, 3500); } catch (e) { toast('ההעברה ל"טיפול" לא הצליחה: ' + e.message, 5000); } }
  const all = (await listNotes(PAD_DIR)).filter(f => f.path.startsWith(PAD_DIR + '/'));
  const rel = (f) => f.path.slice(PAD_DIR.length + 1).replace(/\.md$/i, '');
  const groups = {};
  for (const f of all) { const r = rel(f).split('/'); if (r.length === 2 && r[1] === PAD_GMETA) { const c = await readNote(f.path) || ''; groups[r[0]] = { color: ((c.match(/צבע:\s*(\w+)/) || [])[1]) || 'purple', order: +((c.match(/סדר:\s*(\d+)/) || [])[1] ?? 99) }; } }
  let files = all.filter(f => { const r = rel(f).split('/'); return (r.length === 1 || r.length === 2) && !r[r.length - 1].startsWith('_'); });
  if (!files.length && !(await getPref('padInit'))) {
    let k = 1;
    for (const [name, color] of PAD_DEFAULTS) await writeNote(padPath(name), serializePad({ name, color, order: k++, items: [], other: [] }));
    await setPref('padInit', '1');
    files = (await listNotes(PAD_DIR)).filter(f => f.path.split('/').length === 3 && !f.path.split('/').pop().startsWith('_'));
  }
  const week = isoDate(new Date(Date.now() - 7 * 864e5));
  const tabs = [];
  for (const f of files) {
    const name = rel(f);
    const g = padGroupOf(name); if (g && !groups[g]) groups[g] = { color: 'purple', order: 99 };
    const content = await readNote(f.path);
    const tab = parsePad(content, name);
    const before = tab.items.length;
    tab.items = tab.items.filter(i => !(i.done && i.doneAt && i.doneAt < week));
    if (tab.items.length !== before) await writeNote(f.path, serializePad(tab)).catch(() => { });
    tabs.push(tab);
  }
  tabs.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'he'));
  padS.tabs = tabs; padS.groups = groups; padS.loaded = true; padBuildTop();
  padSaveCache();
  if (!padS.cur || !tabs.some(t => t.name === padS.cur)) {
    const last = await getPref('padTab');
    const firstKey = padS.top[0] ? (padS.top[0].type === 'tab' ? padS.top[0].key : padS.top[0].children[0]) : null;
    padS.cur = tabs.some(t => t.name === last) ? last : (firstKey || (tabs[0] ? tabs[0].name : null));
  }
  return tabs;
}

/** שינוי בטוח: קורא את הקובץ מחדש (אולי נערך באובסידיאן), משנה, וכותב. */
async function padMutate(name, fn) {
  const tab = parsePad(await readNote(padPath(name)), name);
  const r = await fn(tab);
  await writeNote(padPath(name), serializePad(tab));
  return r;
}
const sameItem = (a, b) => a.text === b.text && a.done === b.done;

/** הפנקס לא עובר דרך Claude: הטקסט נכנס כמו שהוא, פריט אחד להקלטה. */
async function padAddDraft(d) {
  const texts = [d.md ? String(d.transcript).trim() : padFromPlain(d.transcript)].filter(Boolean);
  const today = isoDate();
  await padMutate(d.pad, (tab) => { for (const t of texts) tab.items.push({ text: t, done: false, added: today, doneAt: '' }); });
  return texts.length;
}

/* ---------- תצוגה ---------- */
const PAD_MIC = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/></svg>';
const PAD_CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L19 7"/></svg>';

let padGen = 0;
async function renderPad(reload = true) {
  if (padEditing && document.activeElement === padEditing) return; // לא לדרוס עריכה פתוחה
  if ($('pad-page').classList.contains('reorder')) return;
  // פתיחה מהירה: מציירים מיד את מה שנשמר בפעם הקודמת, ואז קוראים מהכספת (איטי) ומעדכנים
  if (reload && !padS.tabs.length && !padS.fromCache) {
    try {
      const c = JSON.parse(localStorage.getItem('mb_pad') || 'null');
      if (c && c.tabs && c.tabs.length) { padS.tabs = c.tabs.map(t => ({ ...t, other: [] })); padS.groups = c.groups || {}; padBuildTop(); padS.cur = padS.cur || c.cur || c.tabs[0].name; padS.fromCache = true; await renderPad(false); }
    } catch { }
  }
  const gen = ++padGen;
  if (reload) {
    if (!(await vaultReady())) { $('pad-page').innerHTML = '<div class="pad-empty">כדי להתחיל, בחר את תיקיית הכספת בהגדרות.</div>'; return; }
    try { padS.loading = padS.loading || padLoad().finally(() => { padS.loading = null; }); await padS.loading; } catch (e) { toast('הפנקס: ' + e.message, 4000); }
    if (gen !== padGen) return;
    if (padEditing && document.activeElement === padEditing) return;
  }
  const tabsBox = $('pad-tabs'); tabsBox.innerHTML = '';
  const curGroup = padGroupOf(padS.cur);
  for (const e of padS.top) {
    const isGroup = e.type === 'group';
    const label = isGroup ? e.name : e.key;
    const c = isGroup ? (PAD_COLORS[(padS.groups[e.name] || {}).color] || PAD_COLORS.purple) : padColorOf(e.key);
    const on = isGroup ? curGroup === e.name : padS.cur === e.key;
    const b = document.createElement('button');
    b.className = 'pad-tab' + (on ? ' on' : '');
    b.style.background = c.bg; b.style.color = c.ink;
    b.style.height = Math.max(72, Math.min(170, 34 + label.length * 15)) + 'px';
    b.textContent = label;
    b.setAttribute('aria-pressed', on);
    b.onclick = () => {
      if (isGroup) {
        if (!e.children.length) { padGroupEditor(e.name); return; }
        let sub = null; try { sub = localStorage.getItem('mb_padsub_' + e.name); } catch { }
        padS.cur = e.children.includes(sub) ? sub : e.children[0];
      } else padS.cur = e.key;
      setPref('padTab', padS.cur).catch(() => { }); renderPad(false);
    };
    onLongPress(b, () => { padS.fromPage = true; isGroup ? padGroupActions(e.name) : padTabActions(e.key); });
    tabsBox.appendChild(b);
  }
  const add = document.createElement('button'); add.className = 'pad-tab pad-tab-add'; add.setAttribute('aria-label', 'לשונית חדשה');
  add.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
  add.onclick = () => { padS.fromPage = true; padTabEditor(null, ''); };
  tabsBox.appendChild(add);

  const page = $('pad-page'); page.innerHTML = '';
  const tab = padS.tabs.find(t => t.name === padS.cur);
  padRenderDividers(tab ? padGroupOf(tab.name) : null);
  if (!tab) { page.innerHTML = '<div class="pad-empty">אין עדיין לשוניות. הוסף לשונית ב-+.</div>'; $('pad-mic-label').textContent = ''; return; }
  const c = padColorOf(tab.name);
  page.style.borderRightColor = c.bg;
  if (padGroupOf(tab.name)) { try { localStorage.setItem('mb_padsub_' + padGroupOf(tab.name), tab.name); } catch { } }
  const open = tab.items.filter(i => !i.done), done = tab.items.filter(i => i.done);
  const head = document.createElement('div'); head.className = 'pad-head'; head.style.borderBottomColor = c.line;
  head.innerHTML = `<div class="pad-title-wrap">${padGroupOf(tab.name) ? `<div class="pad-crumb" style="color:${c.ink}">${esc(padGroupOf(tab.name))}</div>` : ''}<div class="pad-title" style="color:${c.ink}">${esc(padLeaf(tab.name))}</div></div><div class="pad-count">${open.length ? (open.length === 1 ? 'פריט אחד' : open.length + ' פריטים') : ''}</div>`;
  page.appendChild(head);
  const pending = (state.drafts || []).filter(d => d.pad === tab.name);
  for (const d of pending) {
    const r = document.createElement('button'); r.className = 'pad-item pending';
    r.innerHTML = `<span class="pad-box" style="border-color:${c.box}"></span><span class="pad-txt">${esc(d.error ? 'עוד לא נכנס — ' + d.error + ' · הקש לניסיון חוזר' : 'ממתין לכספת…')}<span class="pad-sub">${esc(d.transcript)}</span></span>`;
    r.onclick = () => processPending();
    page.appendChild(r);
  }
  const row = (it) => {
    const r = document.createElement('div'); r.className = 'pad-item'; r.style.borderBottomColor = c.line;
    r._item = it;
    const txt = document.createElement('div'); txt.className = 'pad-txt' + (padOpenSet.has(it.text) ? '' : ' clamp'); txt.innerHTML = padMdToHtml(it.text);
    txt.addEventListener('focus', () => padEditStart(txt));
    txt.addEventListener('blur', () => { txt.contentEditable = 'false'; r.classList.remove('editing'); if (!padOpenSet.has(it.text)) txt.classList.add('clamp'); padEditEnd(tab.name, it, txt).then(() => r._fit && r._fit()); });
    const body = document.createElement('div'); body.className = 'pad-body-txt';
    const moreBtn = document.createElement('button'); moreBtn.className = 'pad-readmore hidden';
    moreBtn.onclick = (ev) => {
      ev.stopPropagation();
      if (padOpenSet.has(it.text)) { padOpenSet.delete(it.text); txt.classList.add('clamp'); moreBtn.textContent = 'המשך קריאה'; }
      else { padOpenSet.add(it.text); txt.classList.remove('clamp'); moreBtn.textContent = 'הצג פחות'; }
    };
    moreBtn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    body.append(txt, moreBtn); r.appendChild(body);
    r._fit = () => {
      const long = txt.classList.contains('clamp') ? txt.scrollHeight > txt.clientHeight + 2 : padOpenSet.has(it.text);
      moreBtn.classList.toggle('hidden', !long);
      moreBtn.textContent = padOpenSet.has(it.text) ? 'הצג פחות' : 'המשך קריאה';
    };
    r.addEventListener('contextmenu', (e) => { if (txt.isContentEditable) return; e.preventDefault(); });
    swipeItem(r, () => { }, () => padDelete(tab.name, it), () => { if (!txt.isContentEditable) padActBar(r, tab, it, txt); });
    return r;
  };
  open.forEach(it => page.appendChild(row(it)));
  requestAnimationFrame(() => page.querySelectorAll('.pad-item').forEach(r => r._fit && r._fit()));
  if (!open.length && !pending.length) { const e = document.createElement('div'); e.className = 'pad-empty'; e.textContent = 'הלשונית ריקה. הקש על המיקרופון ודבר — זה ייכנס לכאן.'; page.appendChild(e); }
  if (open.length) { const h = document.createElement('div'); h.className = 'pad-hint'; h.textContent = 'לחיצה ארוכה על פריט או על לשונית — אפשרויות · החלקה הצידה — מחיקה'; page.appendChild(h); }
  $('pad-mic').style.background = '';
  $('pad-mic-label').textContent = `הקלטה ל״${padLeaf(tab.name)}״`;
}

/** לחיצה ארוכה על כפתור (לשונית/מחיצה) — בלי להפעיל גם את הלחיצה הרגילה. */
function onLongPress(el, fn) {
  let t = null, fired = false, x0 = 0, y0 = 0;
  el.addEventListener('pointerdown', (e) => { fired = false; x0 = e.clientX; y0 = e.clientY; clearTimeout(t); t = setTimeout(() => { fired = true; try { navigator.vibrate && navigator.vibrate(12); } catch { } fn(); }, 480); });
  el.addEventListener('pointermove', (e) => { if (Math.abs(e.clientX - x0) > 8 || Math.abs(e.clientY - y0) > 8) clearTimeout(t); });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(ev, () => clearTimeout(t));
  el.addEventListener('click', (e) => { if (fired) { e.stopImmediatePropagation(); e.preventDefault(); fired = false; } }, true);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}
padS.fromPage = false;

/** שורת המחיצות בראש הדף (רק בתוך לשונית ראשית שיש לה תת-לשוניות). */
function padRenderDividers(g) {
  const row = $('pad-divs');
  const e = g && padS.top.find(x => x.type === 'group' && x.name === g);
  $('pad-page').classList.toggle('with-divs', !!e);
  if (!e) { row.classList.add('hidden'); row.innerHTML = ''; return; }
  row.classList.remove('hidden'); row.innerHTML = '';
  const c = PAD_COLORS[(padS.groups[g] || {}).color] || PAD_COLORS.purple;
  row.style.setProperty('--dv-fill', c.bg); row.style.setProperty('--dv-line', c.line); row.style.setProperty('--dv-ink', c.ink); row.style.setProperty('--dv-accent', c.dot);
  e.children.forEach((key, i) => {
    const b = document.createElement('button');
    b.className = 'dv' + (key === padS.cur ? ' on' : '') + (i === 0 ? ' first' : '');
    b.style.zIndex = key === padS.cur ? 50 : 40 - i;
    b.innerHTML = `<svg aria-hidden="true"><path/></svg><span>${esc(padLeaf(key))}</span>`;
    b.setAttribute('aria-pressed', key === padS.cur);
    b.onclick = () => { padS.cur = key; setPref('padTab', key).catch(() => { }); renderPad(false); };
    onLongPress(b, () => { padS.fromPage = true; padTabActions(key); });
    row.appendChild(b);
  });
  const add = document.createElement('button'); add.className = 'dv-add'; add.setAttribute('aria-label', `תת-לשונית חדשה ב"${g}"`);
  add.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
  add.onclick = () => { padS.fromPage = true; padQuickAdd(g); };
  row.appendChild(add);
  // צורות המחיצות לפי הרוחב האמיתי: לוכסן קבוע בצד הפנימי; הפעילה — מקבילית
  requestAnimationFrame(() => {
    const S = 14;
    row.querySelectorAll('.dv').forEach(b => {
      const w = b.offsetWidth, h = b.offsetHeight, svg = b.querySelector('svg'), p = svg.querySelector('path');
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      const straightRight = b.classList.contains('first');
      const right = straightRight ? `H${w - 6} Q${w - 0.5} 0.5 ${w - 0.5} 6 V${h}` : (b.classList.contains('on') ? `H${w} L${w - S} ${h}` : `H${w - 6} Q${w - 0.5} 0.5 ${w - 0.5} 6 V${h}`);
      p.setAttribute('d', `M${S} 0.5 ${right} H0 Z`);
    });
    const on = row.querySelector('.dv.on'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
}

async function padToggle(name, it) {
  try {
    await padMutate(name, (tab) => { const x = tab.items.find(i => sameItem(i, it)); if (x) { x.done = !x.done; x.doneAt = x.done ? isoDate() : ''; } });
    renderPad();
  } catch (e) { toast('לא הצליח: ' + e.message, 4000); }
}

/* ---------- גיליון תחתון ---------- */
function openSheet(html) {
  const s = $('pad-sheet'); $('pad-sheet-body').innerHTML = html; s.classList.remove('hidden');
  return $('pad-sheet-body');
}
function closeSheet() { $('pad-sheet').classList.add('hidden'); $('pad-sheet-body').innerHTML = ''; }

function padItemSheet(tab, it) {
  const body = openSheet(`<div class="sh-preview">${esc(it.text)}</div>
    <button class="sh-act" data-a="move"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h11M4 12h8M4 17h11M17 14l3 3-3 3"/></svg>העברה ללשונית אחרת</button>
    <button class="sh-act primary" data-a="send"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>שליחה להגיגית<span class="sh-hint">לכספת, ליומן או לצלול</span></button>
    <button class="sh-act danger" data-a="del"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13"/></svg>מחיקה</button>`);
  body.querySelectorAll('.sh-act').forEach(b => b.onclick = async () => {
    const a = b.dataset.a;
    try {
      if (a === 'done') { closeSheet(); return padToggle(tab.name, it); }
      if (a === 'edit') return padEditSheet(tab, it);
      if (a === 'move') return padMoveSheet(tab, it);
      if (a === 'send') { closeSheet(); return padSend([{ tab: tab.name, items: [it] }]); }
      if (a === 'del') { closeSheet(); return padDelete(tab.name, it); }
    } catch (e) { toast('לא הצליח: ' + e.message, 4000); }
  });
}

/* ---------- עיצוב: **מודגש** ומעבר שורה (<br>) בתוך פריט ---------- */
function padMdToHtml(md) {
  return esc(md).replace(/&lt;br\s*\/?&gt;/gi, '<br>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
}
function padHtmlToMd(el) {
  let out = '';
  const walk = (n, bold) => {
    for (const ch of n.childNodes) {
      if (ch.nodeType === 3) { out += ch.nodeValue.replace(/\n/g, ' '); continue; }
      if (ch.nodeType !== 1) continue;
      const tag = ch.tagName;
      if (tag === 'BR') { out += '<br>'; continue; }
      const block = tag === 'DIV' || tag === 'P';
      if (block && out && !out.endsWith('<br>')) out += '<br>';
      const b = !bold && (tag === 'B' || tag === 'STRONG' || /bold|[6-9]00/.test(ch.style?.fontWeight || ''));
      if (b) { const start = out.length; walk(ch, true); const inner = out.slice(start); out = out.slice(0, start) + (inner.trim() ? '**' + inner + '**' : inner); }
      else walk(ch, bold);
    }
  };
  walk(el, false);
  return out.replace(/\u00a0/g, ' ').replace(/(<br>\s*){3,}/g, '<br><br>').replace(/^(\s*<br>)+|(<br>\s*)+$/g, '').replace(/\*\*\*\*/g, '').trim();
}
/** טקסט שהודבק מווטסאפ: *מודגש* → **מודגש**, שורות → <br> */
function padFromPlain(t) {
  return String(t || '').trim().replace(/\r/g, '').replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s.,:;!?)]|$)/gm, '$1**$2**').replace(/\n{3,}/g, '\n\n').replace(/\n/g, '<br>');
}

let padEditing = null;
function padEditStart(el) {
  padEditing = el; el.dataset.orig = el.innerHTML;
  $('pad-fmt').classList.remove('hidden');
  $('pad-fab-wrap').classList.add('hidden');
}
async function padEditEnd(name, it, el) {
  setTimeout(() => { if (document.activeElement?.classList?.contains('pad-txt')) return; $('pad-fmt').classList.add('hidden'); $('pad-fab-wrap').classList.remove('hidden'); }, 120);
  if (padEditing === el) padEditing = null;
  const md = padHtmlToMd(el);
  if (md === it.text) return;
  if (!md) { el.innerHTML = padMdToHtml(it.text); return padDelete(name, it); }
  try {
    await padMutate(name, (t) => { const x = t.items.find(i => sameItem(i, it)); if (x) x.text = md; else t.items.push({ ...it, text: md }); });
    it.text = md;
  } catch (e) { toast('לא נשמר: ' + e.message, 4000); el.innerHTML = padMdToHtml(it.text); }
}

function padEditSheet(tab, it) {
  const body = openSheet(`<label class="label" for="pad-edit-in">עריכת פריט</label><textarea id="pad-edit-in" class="pad-edit-in" rows="4">${esc(it.text)}</textarea>
    <div class="sh-row"><button class="btn primary" id="pad-edit-save">שמירה</button><button class="btn ghost" id="pad-edit-cancel">ביטול</button></div>`);
  body.querySelector('#pad-edit-cancel').onclick = closeSheet;
  body.querySelector('#pad-edit-save').onclick = async () => {
    const v = body.querySelector('#pad-edit-in').value.trim(); if (!v) return;
    try { await padMutate(tab.name, (t) => { const x = t.items.find(i => sameItem(i, it)); if (x) x.text = v.replace(/\n+/g, ' '); }); closeSheet(); renderPad(); }
    catch (e) { toast('לא הצליח: ' + e.message, 4000); }
  };
}

function padMoveSheet(tab, it) {
  const others = padS.tabs.filter(t => t.name !== tab.name);
  const body = openSheet(`<div class="label">להעביר ל…</div>${others.map((t, i) => `<button class="sh-act" data-i="${i}"><span class="sh-dot" style="background:${padColorOf(t.name).dot}"></span>${esc(padLabel(t.name))}</button>`).join('') || '<div class="pad-empty">אין לשוניות אחרות.</div>'}`);
  body.querySelectorAll('.sh-act').forEach(b => b.onclick = async () => {
    const to = others[+b.dataset.i];
    try {
      await padMutate(to.name, (t) => { t.items.push({ ...it }); });
      await padMutate(tab.name, (t) => { t.items = t.items.filter(i => !sameItem(i, it)); });
      closeSheet(); renderPad(); toast('הועבר ל״' + padLeaf(to.name) + '״');
    } catch (e) { toast('לא הצליח: ' + e.message, 4000); }
  });
}

/* ---------- פס פעולות (לחיצה ארוכה) ---------- */
function padPlain(md) { return String(md || '').replace(/<br\s*\/?>/gi, '\n').replace(/\*\*(.+?)\*\*/g, '$1'); }
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch { }
  try { const ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok; } catch { return false; }
}
const padOpenSet = new Set(); // פריטים ארוכים שנפתחו לקריאה
function padStartEdit(r, txt) {
  if (!r.isConnected) { // המסך צויר מחדש בינתיים — מאתרים את השורה החיה של אותו פריט
    const live = [...document.querySelectorAll('#pad-page .pad-item')].find(x => x._item && sameItem(x._item, r._item));
    if (!live) return; r = live; txt = live.querySelector('.pad-txt');
  }
  txt.contentEditable = 'true'; txt.setAttribute('role', 'textbox'); r.classList.add('editing');
  txt.classList.remove('clamp'); r.querySelector('.pad-readmore')?.classList.add('hidden');
  txt.focus();
  try { const rg = document.createRange(); rg.selectNodeContents(txt); rg.collapse(false); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(rg); } catch { }
}
function closeActBar() { $('pad-actbar').classList.add('hidden'); document.querySelectorAll('.pad-item.selected').forEach(x => x.classList.remove('selected')); }
function padActBar(r, tab, it, txt) {
  closeActBar();
  r.classList.add('selected');
  const bar = $('pad-actbar');
  const acts = [
    ['edit', 'עריכה', '<path d="M4 20h4L19 9l-4-4L4 16z"/>'],
    ['copy', 'העתקה', '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>'],
    ['order', 'סידור', '<path d="M8 4v16M8 4l-3 3M8 4l3 3M16 20V4M16 20l-3-3M16 20l3-3"/>'],
    ['move', 'ללשונית', '<path d="M4 7h11M4 12h8M4 17h11M17 14l3 3-3 3"/>'],
    ['send', 'להגיגית', '<path d="M19 12H5M11 6l-6 6 6 6"/>'],
    ['del', 'מחיקה', '<path d="M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13"/>'],
  ];
  $('pad-actbar-row').innerHTML = acts.map(([k, l, ic]) => `<button data-a="${k}" class="${k === 'del' ? 'danger' : ''}"><svg viewBox="0 0 24 24" aria-hidden="true">${ic}</svg><span>${l}</span></button>`).join('');
  bar.classList.remove('hidden');
  const row = $('pad-actbar-row'), rc = r.getBoundingClientRect(), h = row.offsetHeight || 64;
  row.style.top = (rc.top - h - 8 < 70 ? rc.bottom + 8 : rc.top - h - 8) + 'px';
  $('pad-actbar-row').querySelectorAll('button').forEach(b => b.onclick = async () => {
    const a = b.dataset.a; closeActBar();
    if (a === 'edit') return padStartEdit(r, txt);
    if (a === 'order') return padReorderStart(tab);
    if (a === 'copy') { toast(await copyText(padPlain(it.text)) ? 'הועתק' : 'ההעתקה לא הצליחה'); return; }
    if (a === 'move') return padMoveSheet(tab, it);
    if (a === 'send') return padSend([{ tab: tab.name, items: [it] }]);
    if (a === 'del') return padDelete(tab.name, it);
  });
}

/* ---------- סידור פריטים בגרירה ---------- */
function padReorderStart(tab) {
  const page = $('pad-page'); page.classList.add('reorder');
  $('pad-reorder').classList.remove('hidden'); $('pad-fab-wrap').classList.add('hidden');
  page.querySelectorAll('.pad-item').forEach(r => {
    if (!r._item) return;
    const h = document.createElement('span'); h.className = 'pm-handle pad-handle'; h.setAttribute('aria-label', 'גרירה');
    h.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>';
    r.prepend(h);
    dragRow(h, r, page, () => { });
  });
  $('btn-reorder-done').onclick = async () => {
    const order = [...page.querySelectorAll('.pad-item')].map(r => r._item).filter(Boolean);
    try {
      await padMutate(tab.name, (t) => {
        const rest = t.items.slice(), out = [];
        for (const it of order) { const k = rest.findIndex(i => sameItem(i, it)); if (k >= 0) out.push(rest.splice(k, 1)[0]); }
        t.items = [...out, ...rest];
      });
    } catch (e) { toast('הסידור לא נשמר: ' + e.message, 4000); }
    padReorderEnd();
  };
}
function padReorderEnd() {
  $('pad-page').classList.remove('reorder'); $('pad-reorder').classList.add('hidden'); $('pad-fab-wrap').classList.remove('hidden');
  renderPad();
}

/* ---------- מחיקה בהחלקה (עם ביטול) ---------- */
async function padDelete(name, it) {
  try {
    const idx = await padMutate(name, (t) => { const k = t.items.findIndex(i => sameItem(i, it)); if (k >= 0) t.items.splice(k, 1); return k; });
    renderPad();
    snack('נמחק', 'ביטול', async () => { await padMutate(name, (t) => { if (!t.items.some(i => sameItem(i, it))) t.items.splice(idx >= 0 ? Math.min(idx, t.items.length) : t.items.length, 0, { ...it }); }).catch(() => { }); renderPad(); }, 5000);
  } catch (e) { toast('לא הצליח: ' + e.message, 4000); renderPad(); }
}

/** החלקה אופקית על פריט: מעבר לסף — מחיקה; הקשה קצרה — פתיחת אפשרויות. גלילה אנכית נשארת רגילה. */
function swipeItem(el, onTap, onSwipe, onLong) {
  el.style.touchAction = 'pan-y';
  let x0 = 0, y0 = 0, dx = 0, mode = null, id = null, lp = null;
  el.addEventListener('pointerdown', (e) => {
    if (el.querySelector('[contenteditable="true"]') || el.closest('.reorder')) return;
    x0 = e.clientX; y0 = e.clientY; dx = 0; mode = null; id = e.pointerId; el.style.transition = 'none';
    clearTimeout(lp); lp = setTimeout(() => { if (!mode && id !== null) { mode = 'long'; el.classList.add('pressed'); setTimeout(() => el.classList.remove('pressed'), 180); onLong && onLong(); } }, 480);
  });
  el.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    const mx = e.clientX - x0, my = e.clientY - y0;
    if (!mode && (Math.abs(mx) > 10 || Math.abs(my) > 10)) clearTimeout(lp);
    if (!mode) { if (Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my)) { mode = 'swipe'; try { el.setPointerCapture(id); } catch { } } else if (Math.abs(my) > 10) mode = 'scroll'; }
    if (mode === 'swipe') { dx = mx; el.style.transform = `translateX(${dx}px)`; el.style.opacity = String(Math.max(0.25, 1 - Math.abs(dx) / 260)); }
  });
  const end = (e) => {
    if (e.pointerId !== id) return; id = null; clearTimeout(lp);
    if (mode === 'swipe') {
      if (Math.abs(dx) > 90) { el.style.transition = 'transform .18s, opacity .18s'; el.style.transform = `translateX(${dx > 0 ? 420 : -420}px)`; el.style.opacity = '0'; setTimeout(onSwipe, 170); }
      else { el.style.transition = 'transform .18s, opacity .18s'; el.style.transform = ''; el.style.opacity = ''; }
    } else if (!mode && e.type === 'pointerup') onTap();
    mode = null;
  };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
}

/* ---------- שליחה להגיגית (עם ביטול) ---------- */
async function padSend(groups) {
  const all = groups.flatMap(g => g.items.filter(i => !i.done).map(i => ({ tab: g.tab, item: i })));
  if (!all.length) { toast('אין פריטים פתוחים לשליחה'); return; }
  const hold = Date.now() + 7000, ids = [];
  let k = 0;
  for (const { item } of all) {
    const d = { id: stamp() + '-p' + (k++), created: new Date().toISOString(), transcript: item.text.replace(/<br\s*\/?>/gi, '\n'), proposal: null, error: null, from: 'pad', holdUntil: hold };
    await saveDraft(d); ids.push(d.id);
  }
  for (const g of groups) await padMutate(g.tab, (t) => { t.items = t.items.filter(i => i.done || !g.items.some(x => sameItem(x, i))); });
  padS.undo = { ids, groups };
  renderPad();
  snack(all.length === 1 ? 'נשלח להגיגית' : `${all.length} פריטים נשלחו להגיגית`, 'ביטול', padUndo, 6500);
  clearTimeout(padS.sendTimer); padS.sendTimer = setTimeout(() => { padS.undo = null; processPending(); }, 7200);
}

async function padUndo() {
  const u = padS.undo; if (!u) return; padS.undo = null; clearTimeout(padS.sendTimer);
  for (const id of u.ids) await deleteDraft({ id }).catch(() => { });
  for (const g of u.groups) await padMutate(g.tab, (t) => { for (const it of g.items) if (!t.items.some(i => sameItem(i, it))) t.items.push({ ...it }); }).catch(() => { });
  renderPad(); toast('השליחה בוטלה');
}

let snackTimer = null;
function snack(msg, actionLabel, action, ms = 6000) {
  const s = $('snack'); $('snack-msg').textContent = msg;
  const b = $('snack-btn'); b.textContent = actionLabel; b.onclick = () => { s.classList.add('hidden'); action(); };
  s.classList.remove('hidden'); clearTimeout(snackTimer); snackTimer = setTimeout(() => s.classList.add('hidden'), ms);
}

/* ---------- ניהול לשוניות ---------- */
const ICON_TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13"/></svg>';
const ICON_PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const ICON_PEN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>';
const ICON_IN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6H9v12h11M4 12h9M10 9l3 3-3 3"/></svg>';
const ICON_OUT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h11v12H4M20 12h-9M14 9l-3 3 3 3"/></svg>';
const ICON_GROUP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h7v6H4zM13 5h7v6h-7zM4 13h16v6H4z"/></svg>';
const ICON_SEND = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>';

function padManage() {
  if (padS.fromPage) { padS.fromPage = false; closeSheet(); renderPad(false); return; }
  const body = openSheet(`<div class="sh-title"><span>הלשוניות שלי</span><button class="link-btn" id="pm-done">סיום</button></div>
    <div class="pm-help">הקשה על לשונית — כל האפשרויות שלה (שם, צבע, העברה, מחיקה) · ⋮⋮ — גרירה לסידור</div>
    <div id="pm-list" class="pm-list"></div>
    <button class="pm-add" id="pm-add">${ICON_PLUS}לשונית ראשית חדשה</button>
    <button class="link-btn pm-all" id="pm-all">שליחת כל הפנקס להגיגית</button>`);
  body.querySelector('#pm-done').onclick = () => { closeSheet(); renderPad(); };
  body.querySelector('#pm-add').onclick = () => padTabEditor(null, '');
  body.querySelector('#pm-all').onclick = async () => {
    const n = padS.tabs.reduce((s, t) => s + t.items.filter(i => !i.done).length, 0);
    if (!n) { toast('אין פריטים פתוחים'); return; }
    if (!confirm(`לשלוח להגיגית את כל ${n} הפריטים הפתוחים בפנקס?`)) return;
    closeSheet(); padSend(padS.tabs.map(t => ({ tab: t.name, items: t.items })));
  };
  const list = body.querySelector('#pm-list');
  const HANDLE = '<span class="pm-handle" aria-label="גרירה לסידור"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg></span>';
  const count = (key) => { const t = padS.tabs.find(x => x.name === key); return t ? t.items.filter(i => !i.done).length : 0; };
  const saveTop = async () => {
    let k = 1;
    for (const blk of list.children) {
      const o = k++;
      if (blk.dataset.group) { const g = blk.dataset.group; const m = padS.groups[g] || { color: 'purple' }; if (m.order !== o) { m.order = o; padS.groups[g] = m; await padWriteGroupMeta(g, m).catch(() => { }); } }
      else { const t = padS.tabs.find(x => x.name === blk.dataset.key); if (t && t.order !== o) { t.order = o; await padMutate(t.name, (tb) => { tb.order = o; }).catch(() => { }); } }
    }
    padBuildTop();
  };
  const saveKids = (box) => async () => {
    let k = 1;
    for (const r of box.querySelectorAll('.pm-kid')) { const t = padS.tabs.find(x => x.name === r.dataset.key); const o = k++; if (t && t.order !== o) { t.order = o; await padMutate(t.name, (tb) => { tb.order = o; }).catch(() => { }); } }
    padBuildTop();
  };
  const mkRow = (cls, dot, label, sub, onOpen, onDelete) => {
    const r = document.createElement('div'); r.className = 'pm-row ' + cls;
    r.innerHTML = `${HANDLE}<span class="sh-dot" style="background:${dot}"></span><button class="pm-name">${esc(label)}</button><span class="pm-count">${sub}</span><button class="pm-icon pm-del" aria-label="מחיקה">${ICON_TRASH}</button>`;
    r.querySelector('.pm-name').onclick = onOpen;
    r.querySelector('.pm-del').onclick = onDelete;
    return r;
  };
  padBuildTop();
  for (const e of padS.top) {
    const blk = document.createElement('div'); blk.className = 'pm-block';
    let row;
    if (e.type === 'group') {
      blk.dataset.group = e.name;
      const c = PAD_COLORS[(padS.groups[e.name] || {}).color] || PAD_COLORS.purple;
      row = mkRow('pm-grouprow', c.dot, e.name, `${e.children.length} תת־לשוניות`, () => padGroupActions(e.name), () => padDeleteGroup(e.name));
      blk.appendChild(row);
      const kids = document.createElement('div'); kids.className = 'pm-kids';
      for (const key of e.children) {
        const r = mkRow('pm-kid', c.dot, padLeaf(key), count(key), () => padTabActions(key), () => padDeleteTab(key));
        r.dataset.key = key;
        kids.appendChild(r);
        dragRow(r.querySelector('.pm-handle'), r, kids, saveKids(kids));
      }
      const addKid = document.createElement('button'); addKid.className = 'pm-addkid'; addKid.innerHTML = `${ICON_PLUS}תת-לשונית חדשה ב"${esc(e.name)}"`;
      addKid.onclick = () => padTabEditor(null, e.name);
      blk.append(kids, addKid);
    } else {
      blk.dataset.key = e.key;
      row = mkRow('', padColorOf(e.key).dot, e.key, count(e.key), () => padTabActions(e.key), () => padDeleteTab(e.key));
      blk.appendChild(row);
    }
    list.appendChild(blk);
    dragRow(row.querySelector('.pm-handle'), blk, list, saveTop);
  }
}

/** פעולות על קבצי הכספת איטיות בטלפון — מראים מיד שמשהו קורה, וחוסמים לחיצה כפולה. */
let padBusyNow = false;
function padBusy(msg) { padBusyNow = true; openSheet(`<div class="sh-busy"><div class="spinner" aria-hidden="true"></div><div>${esc(msg)}</div></div>`); }
function padIdle() { padBusyNow = false; }

/** הוספה מהירה של תת-לשונית — רק שם. */
function padQuickAdd(g) {
  const body = openSheet(`<div class="sh-title"><span>תת-לשונית חדשה ב"${esc(g)}"</span></div>
    <input id="qa-name" placeholder="שם (מילה או שתיים)" maxlength="30">
    <div class="sh-row"><button class="btn primary" id="qa-ok">הוספה</button><button class="btn ghost" id="qa-cancel">ביטול</button></div>`);
  const inp = body.querySelector('#qa-name');
  setTimeout(() => inp.focus(), 50);
  body.querySelector('#qa-cancel').onclick = () => { padS.fromPage = false; closeSheet(); };
  const ok = async () => {
    const name = safeName(inp.value).replace(/^_+/, '');
    if (!name) { toast('חסר שם'); return; }
    const key = g + '/' + name;
    if (padS.tabs.some(x => x.name === key)) { toast('כבר יש תת-לשונית בשם הזה'); return; }
    const nt = { name: key, color: (padS.groups[g] || {}).color || 'purple', order: padS.tabs.filter(x => padGroupOf(x.name) === g).length + 1, items: [], other: [] };
    padS.tabs.push(nt); padS.cur = key; padCommit(); padS.fromPage = false; closeSheet(); renderPad(false);
    try { await writeNote(padPath(key), serializePad(nt)); setPref('padTab', key).catch(() => { }); }
    catch (e) { toast('לא נשמר: ' + e.message, 5000); padS.tabs = padS.tabs.filter(x => x !== nt); padCommit(); renderPad(false); }
  };
  body.querySelector('#qa-ok').onclick = ok;
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } });
}

/** תפריט פעולות ברור ללשונית (רגילה או תת-לשונית). */
function padTabActions(key) {
  const t = padS.tabs.find(x => x.name === key); if (!t) return;
  const g = padGroupOf(key), leaf = padLeaf(key);
  const groups = Object.keys(padS.groups).filter(x => x !== g);
  const acts = [['edit', ICON_PEN, 'שינוי שם וצבע']];
  if (g) {
    acts.push(['out', ICON_OUT, `הוצאה מ"${g}" — תהיה לשונית ראשית רגילה`]);
    if (groups.length) acts.push(['into', ICON_IN, 'העברה ללשונית ראשית אחרת…']);
  } else {
    acts.push(['into', ICON_IN, 'הכנסה לתוך לשונית ראשית אחרת (כתת-לשונית)…']);
    acts.push(['group', ICON_GROUP, 'הוספת תת-לשוניות לתוכה']);
  }
  acts.push(['send', ICON_SEND, 'שליחת כל הלשונית להגיגית']);
  acts.push(['del', ICON_TRASH, 'מחיקת הלשונית']);
  const body = openSheet(`<div class="sh-title"><span>${esc(leaf)}</span><button class="link-btn" id="pa-back">חזרה</button></div>
    ${g ? `<div class="pm-help">תת-לשונית בתוך "${esc(g)}"</div>` : ''}
    ${acts.map(([k, ic, l]) => `<button class="sh-act${k === 'del' ? ' danger' : ''}" data-a="${k}">${ic}${esc(l)}</button>`).join('')}`);
  body.querySelector('#pa-back').onclick = () => padS.fromPage ? (closeSheet(), padS.fromPage = false) : padManage();
  body.querySelectorAll('.sh-act').forEach(b => b.onclick = async () => {
    const a = b.dataset.a;
    try {
      if (a === 'edit') return padTabEditor(t);
      if (a === 'send') { closeSheet(); return padSend([{ tab: key, items: t.items }]); }
      if (a === 'del') return padDeleteTab(key);
      if (a === 'out') {
        if (padS.tabs.some(x => x.name === leaf) || padS.groups[leaf]) { toast(`כבר יש לשונית ראשית בשם "${leaf}"`, 3500); return; }
        padBusy(`מוציא את "${leaf}"…`);
        await padMoveTab(key, leaf, (tb) => { tb.color = (padS.groups[g] || {}).color || tb.color; tb.order = padS.top.length + 1; });
        await padCleanEmptyGroup(g);
        padCommit(); padIdle(); padManage(); renderPad(false); toast(`"${leaf}" היא עכשיו לשונית ראשית`); return;
      }
      if (a === 'into') return padPickGroup(key);
      if (a === 'group') {
        if (padS.groups[leaf]) { toast('כבר יש לשונית ראשית בשם הזה', 3500); return; }
        padBusy('רגע…');
        const had = t.items.some(i => !i.done);
        await padMakeGroup(key);
        padCommit(); padIdle(); toast(had ? `"${leaf}" יכולה עכשיו להכיל תת-לשוניות. הפריטים שהיו בה נמצאים בתת-לשונית "כללי".` : `"${leaf}" יכולה עכשיו להכיל תת-לשוניות`, 4500);
        return padTabEditor(null, leaf);
      }
    } catch (e) { padIdle(); toast('לא הצליח: ' + e.message, 5000); padManage(); }
  });
}

/** בחירת לשונית ראשית שאליה תיכנס הלשונית. */
function padPickGroup(key) {
  const g0 = padGroupOf(key), leaf = padLeaf(key);
  const groups = Object.keys(padS.groups).filter(x => x !== g0);
  // גם לשונית רגילה יכולה לשמש יעד: היא תהפוך ללשונית ראשית, והפריטים שלה יעברו לתת-לשונית "כללי"
  const plains = padS.tabs.filter(t => !padGroupOf(t.name) && t.name !== key).map(t => t.name);
  const body = openSheet(`<div class="sh-title"><span>להכניס את "${esc(leaf)}" לתוך…</span><button class="link-btn" id="pp-back">חזרה</button></div>
    ${groups.map((g, i) => `<button class="sh-act" data-i="${i}"><span class="sh-dot" style="background:${(PAD_COLORS[(padS.groups[g] || {}).color] || PAD_COLORS.purple).dot}"></span>${esc(g)}</button>`).join('')}
    ${plains.map((n, i) => `<button class="sh-act" data-p="${i}"><span class="sh-dot" style="background:${padColorOf(n).dot}"></span>${esc(n)}<span class="sh-hint">הפריטים שלה יעברו ל"כללי"</span></button>`).join('')}
    <button class="sh-act" data-i="new">${ICON_PLUS}לשונית ראשית חדשה…</button>
    <input id="pp-new" class="hidden" placeholder="שם הלשונית הראשית החדשה" maxlength="30">
    <button class="btn primary hidden" id="pp-new-ok">יצירה והכנסה</button>
    <div class="pm-help">לשונית שיש לה תת-לשוניות משלה אי אפשר להכניס לתוך אחרת — רק לשונית רגילה.</div>`);
  body.querySelector('#pp-back').onclick = () => padTabActions(key);
  const go = async (g) => {
    const nk = g + '/' + leaf;
    if (padS.tabs.some(x => x.name === nk)) { toast(`כבר יש ב"${g}" תת-לשונית בשם "${leaf}"`, 3500); padIdle(); return; }
    padBusy(`מעביר את "${leaf}" לתוך "${g}"…`);
    try {
      await padMoveTab(key, nk, (tb) => { tb.order = padS.tabs.filter(x => padGroupOf(x.name) === g).length + 1; });
      if (g0) await padCleanEmptyGroup(g0);
      padCommit(); padIdle(); padManage(); renderPad(false); toast(`"${leaf}" עברה לתוך "${g}"`);
    } catch (e) { padIdle(); toast('לא הצליח: ' + e.message, 5000); padManage(); }
  };
  body.querySelectorAll('.sh-act').forEach(b => b.onclick = async () => {
    if (padBusyNow) return;
    if (b.dataset.p !== undefined) {
      const n = plains[+b.dataset.p], t = padS.tabs.find(x => x.name === n);
      padBusy(`מכין את "${n}" לקבל תת-לשוניות…`);
      try {
        await padMakeGroup(n);
      } catch (e) { padIdle(); toast('לא הצליח: ' + e.message, 5000); padManage(); return; }
      return go(n);
    }
    if (b.dataset.i === 'new') { body.querySelector('#pp-new').classList.remove('hidden'); body.querySelector('#pp-new-ok').classList.remove('hidden'); body.querySelector('#pp-new').focus(); return; }
    go(groups[+b.dataset.i]);
  });
  body.querySelector('#pp-new-ok').onclick = async () => {
    const g = safeName(body.querySelector('#pp-new').value).replace(/^_+/, '');
    if (!g) { toast('חסר שם'); return; }
    if (g === leaf && !g0) { /* הלשונית עצמה הופכת לראשית — כמו "הוספת תת-לשוניות" */ }
    if (padBusyNow) return;
    if (padS.groups[g] || (padS.tabs.some(x => x.name === g) && g !== key)) { toast('כבר יש לשונית בשם הזה', 3500); return; }
    const t = padS.tabs.find(x => x.name === key);
    await padWriteGroupMeta(g, { color: (t && t.color) || 'purple', order: padS.top.length + 1 });
    padS.groups[g] = { color: (t && t.color) || 'purple', order: padS.top.length + 1 };
    go(g);
  };
}

/** תפריט פעולות ללשונית ראשית שיש לה תת-לשוניות. */
function padGroupActions(g) {
  const body = openSheet(`<div class="sh-title"><span>${esc(g)}</span><button class="link-btn" id="ga-back">חזרה</button></div>
    <div class="pm-help">לשונית ראשית עם תת-לשוניות</div>
    <button class="sh-act" data-a="edit">${ICON_PEN}שינוי שם וצבע</button>
    <button class="sh-act" data-a="add">${ICON_PLUS}תת-לשונית חדשה</button>
    <button class="sh-act" data-a="split">${ICON_OUT}פירוק — כל התת-לשוניות יהפכו ללשוניות ראשיות רגילות</button>
    <button class="sh-act danger" data-a="del">${ICON_TRASH}מחיקת "${esc(g)}" עם כל התת-לשוניות שבה</button>`);
  body.querySelector('#ga-back').onclick = () => padS.fromPage ? (closeSheet(), padS.fromPage = false) : padManage();
  body.querySelectorAll('.sh-act').forEach(b => b.onclick = () => {
    const a = b.dataset.a;
    if (a === 'edit') return padGroupEditor(g);
    if (a === 'add') return padTabEditor(null, g);
    if (a === 'split') return padSplitGroup(g);
    if (a === 'del') return padDeleteGroup(g);
  });
}

async function padDeleteTab(key) {
  const t = padS.tabs.find(x => x.name === key); if (!t) return;
  const n = t.items.filter(i => !i.done).length, leaf = padLeaf(key);
  if (!confirm(n ? `בלשונית "${leaf}" יש ${n} פריטים. למחוק אותה יחד איתם?` : `למחוק את הלשונית "${leaf}"?`)) return;
  padBusy('מוחק…');
  try {
    await Vault.deleteFile({ path: padPath(key) });
    padS.tabs = padS.tabs.filter(x => x.name !== key);
    if (padS.cur === key) padS.cur = (padS.tabs.find(x => padGroupOf(x.name) === padGroupOf(key) && padGroupOf(key)) || padS.tabs[0] || {}).name || null;
    await padCleanEmptyGroup(padGroupOf(key));
    padCommit(); padIdle(); padManage(); renderPad(false); toast('הלשונית נמחקה');
  } catch (e) { padIdle(); toast('לא הצליח: ' + e.message, 5000); padManage(); }
}
async function padDeleteGroup(g) {
  const kids = padS.tabs.filter(t => padGroupOf(t.name) === g);
  const n = kids.reduce((s, t) => s + t.items.filter(i => !i.done).length, 0);
  if (!confirm(`למחוק את "${g}" עם ${kids.length} התת-לשוניות שבה${n ? ` ו-${n} הפריטים שבהן` : ''}? אי אפשר לבטל.`)) return;
  padBusy('מוחק…');
  try {
    await Vault.deleteFile({ path: `${PAD_DIR}/${g}` });
    padS.tabs = padS.tabs.filter(x => padGroupOf(x.name) !== g);
    if (padGroupOf(padS.cur) === g) padS.cur = (padS.tabs[0] || {}).name || null;
    delete padS.groups[g];
    padCommit(); padIdle(); padManage(); renderPad(false); toast(`"${g}" נמחקה`);
  } catch (e) { padIdle(); toast('לא הצליח: ' + e.message, 5000); padManage(); }
}
async function padSplitGroup(g) {
  const kids = padS.tabs.filter(t => padGroupOf(t.name) === g);
  if (!confirm(`לפרק את "${g}"? התת-לשוניות שלה יישארו, כלשוניות ראשיות רגילות.`)) return;
  const outName = (t) => padLeaf(t.name) === 'כללי' ? g : padLeaf(t.name); // "כללי" חוזרת להיות הלשונית המקורית
  for (const t of kids) { const leaf = outName(t); if (padS.tabs.some(x => x.name === leaf) || (leaf !== g && padS.groups[leaf])) { toast(`כבר יש לשונית בשם "${leaf}" — לא פירקתי`, 4000); return; } }
  padBusy(`מפרק את "${g}"…`);
  try {
    const color = (padS.groups[g] || {}).color || 'purple';
    let k = padS.top.length + 1;
    await Vault.deleteFile({ path: padGroupMetaPath(g) }).catch(() => { });
    for (const t of kids) await padMoveTab(t.name, outName(t), (tb) => { tb.color = color; tb.order = k++; });
    await Vault.deleteFile({ path: `${PAD_DIR}/${g}` }).catch(() => { });
    delete padS.groups[g];
    padCommit(); padIdle(); padManage(); renderPad(false); toast(`"${g}" פורקה`);
  } catch (e) { padIdle(); toast('לא הצליח: ' + e.message, 5000); padManage(); }
}
/** לשונית ראשית שלא נשארו בה תת-לשוניות — נמחקת. */
async function padCleanEmptyGroup(g) {
  if (!g) return;
  if (!padS.tabs.some(t => padGroupOf(t.name) === g)) { await Vault.deleteFile({ path: `${PAD_DIR}/${g}` }).catch(() => { }); delete padS.groups[g]; }
}

/** גרירה אנכית של שורה בעזרת הידית (מגע ועכבר). */
function dragRow(handle, row, list, onDone) {
  handle.style.touchAction = 'none';
  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault(); handle.setPointerCapture(e.pointerId);
    row.classList.add('dragging');
    let lastY = e.clientY;
    const move = (ev) => {
      const y = ev.clientY;
      const prev = row.previousElementSibling, next = row.nextElementSibling;
      if (prev && y < lastY && y < prev.getBoundingClientRect().top + prev.offsetHeight / 2) { list.insertBefore(row, prev); }
      else if (next && y > lastY && y > next.getBoundingClientRect().top + next.offsetHeight / 2) { list.insertBefore(next, row); }
      lastY = y;
    };
    const up = () => { row.classList.remove('dragging'); handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up); onDone(); };
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
  });
}

/** מעביר קובץ לשונית למפתח חדש (שם/לשונית ראשית אחרת). */
async function padMoveTab(oldKey, newKey, mutate) {
  // מה שכבר נטען מהכספת בפתיחה הזו — משתמשים בו ולא קוראים שוב (כל קריאה בטלפון איטית)
  const mem = padS.tabs.find(t => t.name === oldKey);
  const tab = (mem && padS.loaded) ? { ...mem, items: mem.items.map(i => ({ ...i })), other: mem.other || [] } : parsePad(await readNote(padPath(oldKey)), oldKey);
  if (mutate) mutate(tab);
  tab.name = newKey;
  await writeNote(padPath(newKey), serializePad(tab));
  if (newKey !== oldKey) await Vault.deleteFile({ path: padPath(oldKey) });
  if (mem) Object.assign(mem, tab); else padS.tabs.push(tab);
  if (padS.cur === oldKey) { padS.cur = newKey; setPref('padTab', newKey).catch(() => { }); }
}
/** הופך לשונית רגילה לראשית. הפריטים שהיו בה עוברים ל"כללי" — רק אם היו בה פריטים. */
async function padMakeGroup(n) {
  const t = padS.tabs.find(x => x.name === n); if (!t) return;
  await padWriteGroupMeta(n, { color: t.color, order: t.order });
  if (t.items.some(i => !i.done)) await padMoveTab(n, n + '/כללי', (tb) => { tb.order = 1; });
  else { await Vault.deleteFile({ path: padPath(n) }); padS.tabs = padS.tabs.filter(x => x !== t); }
}

function padTabEditor(t, presetParent) {
  const isNew = !t;
  const groups = Object.keys(padS.groups);
  const parent0 = t ? padGroupOf(t.name) : (presetParent ?? '');
  let color = t ? (padGroupOf(t.name) ? (padS.groups[padGroupOf(t.name)] || {}).color : t.color) : Object.keys(PAD_COLORS)[padS.top.length % 6];
  const body = openSheet(`<div class="sh-title"><span>${isNew ? (presetParent ? `תת-לשונית חדשה ב"${esc(presetParent)}"` : 'לשונית חדשה') : 'שינוי שם וצבע'}</span></div>
    <label class="label" for="pt-name">שם (מילה או שתיים)</label><input id="pt-name" value="${esc(t ? padLeaf(t.name) : '')}" maxlength="30">
    <label class="label" for="pt-parent">שייכת ל…</label>
    <select id="pt-parent" class="card-select"><option value="">ללא — לשונית ראשית</option>${groups.map(g => `<option value="${esc(g)}"${g === parent0 ? ' selected' : ''}>${esc(g)}</option>`).join('')}<option value="__new">+ לשונית ראשית חדשה…</option></select>
    <input id="pt-newgroup" class="hidden" placeholder="שם הלשונית הראשית החדשה" maxlength="30">
    <div class="label" id="pt-color-label">צבע</div><div class="pt-colors">${Object.entries(PAD_COLORS).map(([k, c]) => `<button class="pt-color${k === color ? ' on' : ''}" data-k="${k}" aria-label="${c.name}" style="background:${c.dot}"></button>`).join('')}</div>
    <div class="sh-row"><button class="btn primary" id="pt-save">שמירה</button><button class="btn ghost" id="pt-cancel">ביטול</button></div>
`);
  const sel = body.querySelector('#pt-parent'), ng = body.querySelector('#pt-newgroup');
  const syncColorLabel = () => { body.querySelector('#pt-color-label').textContent = sel.value && sel.value !== '__new' ? `צבע (של "${sel.value}")` : 'צבע'; ng.classList.toggle('hidden', sel.value !== '__new'); };
  sel.onchange = () => { if (sel.value && sel.value !== '__new') { color = (padS.groups[sel.value] || {}).color || color; body.querySelectorAll('.pt-color').forEach(x => x.classList.toggle('on', x.dataset.k === color)); } syncColorLabel(); };
  syncColorLabel();
  body.querySelectorAll('.pt-color').forEach(b => b.onclick = () => { color = b.dataset.k; body.querySelectorAll('.pt-color').forEach(x => x.classList.toggle('on', x === b)); });
  body.querySelector('#pt-cancel').onclick = () => t ? padTabActions(t.name) : padManage();
  body.querySelector('#pt-save').onclick = async () => {
    const name = safeName(body.querySelector('#pt-name').value).replace(/^_+/, '');
    if (!name) { toast('חסר שם'); return; }
    let parent = sel.value;
    try {
      if (parent === '__new') {
        parent = safeName(ng.value).replace(/^_+/, '');
        if (!parent) { toast('חסר שם ללשונית הראשית'); return; }
        if (padS.tabs.some(x => x.name === parent)) { toast('כבר יש לשונית רגילה בשם הזה'); return; }
        if (!padS.groups[parent]) { padS.groups[parent] = { color, order: padS.top.length + 1 }; await padWriteGroupMeta(parent, padS.groups[parent]); }
      }
      const key = parent ? parent + '/' + name : name;
      if (padS.tabs.some(x => x.name === key && x !== t)) { toast('כבר יש לשונית בשם הזה'); return; }
      if (!parent && padS.groups[name]) { toast('כבר יש לשונית ראשית בשם הזה'); return; }
      if (parent) { const m = padS.groups[parent]; if (m.color !== color) { m.color = color; await padWriteGroupMeta(parent, m); } }
      const kidsOrder = parent ? padS.tabs.filter(x => padGroupOf(x.name) === parent).length + 1 : padS.top.length + 1;
      if (isNew) {
        const nt = { name: key, color, order: kidsOrder, items: [], other: [] };
        await writeNote(padPath(key), serializePad(nt));
        padS.tabs.push(nt);
        padS.cur = key; setPref('padTab', key).catch(() => { });
      } else {
        const moving = padGroupOf(t.name) !== (parent || null);
        await padMoveTab(t.name, key, (tb) => { if (!parent) tb.color = color; if (moving) tb.order = kidsOrder; });
        // לשונית ראשית שהתרוקנה — מוחקים את התיקייה שלה
        const oldG = padGroupOf(t.name);
        if (oldG && oldG !== parent) await padCleanEmptyGroup(oldG);
      }
      padCommit(); padManage(); renderPad(false);
    } catch (e) { toast('לא הצליח: ' + e.message, 4000); }
  };

}

/** עריכת לשונית ראשית שיש לה תת-לשוניות: שם, צבע, הוספת תת-לשונית, פירוק. */
function padGroupEditor(g) {
  const m = padS.groups[g] || { color: 'purple', order: 99 };
  let color = m.color;
  const kids = padS.tabs.filter(t => padGroupOf(t.name) === g);
  const body = openSheet(`<div class="sh-title"><span>לשונית ראשית</span></div>
    <label class="label" for="pg-name">שם</label><input id="pg-name" value="${esc(g)}" maxlength="30">
    <div class="label">צבע (לכל התת-לשוניות)</div><div class="pt-colors">${Object.entries(PAD_COLORS).map(([k, c]) => `<button class="pt-color${k === color ? ' on' : ''}" data-k="${k}" aria-label="${c.name}" style="background:${c.dot}"></button>`).join('')}</div>
    <div class="sh-row"><button class="btn primary" id="pg-save">שמירה</button><button class="btn ghost" id="pg-cancel">ביטול</button></div>
`);
  body.querySelectorAll('.pt-color').forEach(b => b.onclick = () => { color = b.dataset.k; body.querySelectorAll('.pt-color').forEach(x => x.classList.toggle('on', x === b)); });
  body.querySelector('#pg-cancel').onclick = () => padGroupActions(g);
  body.querySelector('#pg-save').onclick = async () => {
    const name = safeName(body.querySelector('#pg-name').value).replace(/^_+/, '');
    if (!name) { toast('חסר שם'); return; }
    try {
      if (name !== g) {
        if (padS.groups[name] || padS.tabs.some(x => x.name === name)) { toast('כבר יש לשונית בשם הזה'); return; }
        await padWriteGroupMeta(name, { color, order: m.order });
        for (const t of kids) await padMoveTab(t.name, name + '/' + padLeaf(t.name));
        await Vault.deleteFile({ path: `${PAD_DIR}/${g}` }).catch(() => { });
        delete padS.groups[g];
        try { const v = localStorage.getItem('mb_padsub_' + g); if (v) localStorage.setItem('mb_padsub_' + name, name + '/' + padLeaf(v)); } catch { }
      } else if (color !== m.color) await padWriteGroupMeta(g, { color, order: m.order });
      padCommit(); padManage(); renderPad(false);
    } catch (e) { toast('לא הצליח: ' + e.message, 4000); }
  };
}

function openPad() { if (!padEnabled()) { renderHome(); show('home'); return; } show('pad'); renderPad(); }
function recordToPad() { if (!padS.cur) { toast('קודם בחר או הוסף לשונית'); return; } state.recPad = padS.cur; startRecording(); }
function afterRecScreen() { return state.recPad ? 'pad' : 'home'; }

/* ===================== קליטה מהאייפד ===================== */
const IPAD_INBOX = '_הגיגית/מהאייפד.md';
const IPAD_MARK = /^<<הגיגית(?:\s+([^>]*))?>>\s*$/;

/** קורא את קובץ הקליטה שקיצור הדרך באייפד מוסיף אליו, הופך כל קטע להקלטה, ומרוקן את הקובץ. */
async function pullIpadInbox() {
  const content = await readNote(IPAD_INBOX);
  if (!content || !content.trim()) return 0;
  const entries = []; let cur = null;
  for (const line of content.split('\n')) {
    const m = line.trim().match(IPAD_MARK);
    if (m) { if (cur && cur.text.trim()) entries.push(cur); cur = { when: m[1] || '', text: '' }; }
    else if (cur) cur.text += line + '\n';
    else if (line.trim()) { cur = { when: '', text: line + '\n' }; }
  }
  if (cur && cur.text.trim()) entries.push(cur);
  if (!entries.length) return 0;
  let n = 0;
  for (const e of entries) {
    const d = { id: stamp() + '-' + (n++), created: new Date().toISOString(), transcript: e.text.trim(), proposal: null, error: null, from: 'ipad' };
    await saveDraft(d);
  }
  await writeNote(IPAD_INBOX, '');
  return n;
}

let processing = false;
/** מעבד ברקע כל טיוטה שעוד לא נערכה (גם כאלה שנשארו מפעם קודמת, למשל בלי רשת). */
async function processPending() {
  if (processing || !state.apiKey) return;
  processing = true;
  try {
    try { const n = await pullIpadInbox(); if (n) toast(n === 1 ? 'הגיעה הקלטה מהאייפד' : `הגיעו ${n} הקלטות מהאייפד`, 2500); } catch { }
    const drafts = await loadDrafts();
    const pending = drafts.filter(d => !d.proposal && !(d.holdUntil && d.holdUntil > Date.now()));
    if (!pending.length) return;
    const map = await buildVaultMap();
    for (const d of pending) {
      if (d.pad) {
        try { await padAddDraft(d); await deleteDraft(d); }
        catch (e) { d.error = e.message; await saveDraft(d).catch(() => { }); }
        continue;
      }
      if (isReminderRecording(d.transcript)) {
        try { const r = await createReminder(d); await deleteDraft(d); await confirmReminder(r); }
        catch (e) { d.error = e.message; d.route = 'reminder'; await saveDraft(d).catch(() => { }); }
        continue;
      }
      if (isTaskRecording(d.transcript)) {
        try { const sent = await sendToTzalul(d); await deleteDraft(d); toast(sent.length === 1 ? 'משימה נכנסה לצלול' : `${sent.length} משימות נכנסו לצלול`, 2500); }
        catch (e) { d.error = e.message; d.route = 'tzalul'; await saveDraft(d).catch(() => { }); }
        continue;
      }
      try { d.proposal = await callClaude(d.transcript, map); d.error = null; }
      catch (e) { d.error = e.message; await saveDraft(d).catch(() => { }); continue; }
      // נכנס לכספת מיד — בלי אישור. הסקירה השבועית תאפשר לתקן בדיעבד.
      try {
        if ((d.proposal.kind === 'source' || d.proposal.kind === 'course') && !d.proposal.target) d.proposal.kind = 'inbox';
        const path = await approve(d);
        await writeLog(d, path);
        await deleteDraft(d);
      } catch (e) { d.error = 'כתיבה לכספת: ' + e.message; await saveDraft(d).catch(() => { }); }
    }
    if (document.querySelector('.screen.active')?.id === 'pad') { await loadDrafts(); await renderPad(); }
    if (document.querySelector('.screen.active')?.id === 'home') await renderHome();
    else { await loadDrafts(); refreshWidget(); }
  } finally { processing = false; }
}

/* ---------- מסך טיוטה ---------- */
async function openDraft(d) {
  if (!d.proposal) { toast(d.error ? 'עוד לא נערכה: ' + d.error : 'Claude עדיין עורך את ההערה…', 3500); processPending(); return; }
  state.current = JSON.parse(JSON.stringify(d));
  const p = state.current.proposal;
  $('draft-status').textContent = 'נשמר במגירה · יחכה לאישורך';
  $('draft-kind').value = p.kind;
  $('draft-dest').value = p.target;
  $('draft-section').value = p.section;
  $('draft-why').textContent = p.why;
  $('draft-title').value = p.title;
  $('draft-text').value = p.text;
  $('draft-transcript').textContent = state.current.transcript;
  updateDestFields();
  fillDestOptions();
  renderTags();
  renderLinks();
  show('draft');
}

async function fillDestOptions() {
  const kind = $('draft-kind').value;
  const folder = kind === 'course' ? FOLDERS.course : FOLDERS.source;
  const files = await listNotes(folder);
  $('dest-options').innerHTML = files.map(f => `<option value="${esc(f.path.split('/').pop().replace(/\.md$/i, ''))}">`).join('');
}
function updateDestFields() {
  const k = $('draft-kind').value;
  $('draft-dest').classList.toggle('hidden', !(k === 'source' || k === 'course'));
  $('draft-section').classList.toggle('hidden', k !== 'source');
}

function renderTags() {
  const p = state.current.proposal;
  const box = $('draft-tags');
  box.innerHTML = '';
  const all = [...p.tags.map(t => ({ t, isNew: false }))];
  if (p.newTag) all.push({ t: p.newTag, isNew: true });
  for (const { t, isNew } of all) {
    const c = document.createElement('span');
    c.className = 'chip' + (isNew ? ' new' : '');
    c.innerHTML = `${isNew ? 'הצעה: ' : ''}#${esc(t)} <button aria-label="הסרת תגית">×</button>`;
    c.querySelector('button').onclick = () => { if (isNew) p.newTag = ''; else p.tags = p.tags.filter(x => x !== t); renderTags(); };
    if (isNew) c.ondblclick = () => { p.tags.push(t); p.newTag = ''; renderTags(); };
    box.appendChild(c);
  }
}

function renderLinks() {
  const p = state.current.proposal;
  const box = $('draft-links');
  box.innerHTML = p.links.length ? '' : '<div class="muted small">אין הצעות קישור להערה הזו.</div>';
  p.links.forEach((l) => {
    const row = document.createElement('div');
    row.className = 'link-card' + (l.accepted ? '' : ' off');
    row.innerHTML = `<div class="info"><div class="lt">${esc(l.title)}</div><div class="lr">${l.requested ? 'ביקשת לקשר · ' : 'הצעה של Claude · '}${esc(l.reason)}</div></div>
      <button class="toggle ${l.accepted ? 'on' : ''}" aria-label="${l.accepted ? 'בטל קישור' : 'אשר קישור'}">${l.accepted ? '✓' : '+'}</button>`;
    row.querySelector('button').onclick = () => { l.accepted = !l.accepted; renderLinks(); };
    box.appendChild(row);
  });
}

function collectDraft() {
  const p = state.current.proposal;
  p.kind = $('draft-kind').value;
  p.target = $('draft-dest').value.trim();
  p.section = $('draft-section').value.trim();
  p.title = $('draft-title').value.trim();
  p.text = $('draft-text').value.trim();
  return state.current;
}

/* ---------- כתיבה לכספת ---------- */
function sourceTemplate(title) {
  return `---\nסוג: מקור\nמחבר:\nשנה:\nהוצאה:\nסטטוס: בקריאה\nהפניה:\n---\n# ${title}\n`;
}
function courseTemplate(title) { return `---\nסוג: קורס\n---\n# ${title}\n`; }

function blockFor(d) {
  // הערה סופית ונקייה: כותרת, הטקסט, קישורים ותגיות. בלי תיבה, בלי תאריך ובלי תמלול.
  const p = d.proposal;
  const links = p.links.filter(l => l.accepted).map(l => `[[${l.title}]]`);
  const tags = p.tags.map(t => '#' + t.replace(/\s+/g, '-'));
  let b = `### ${p.title || 'הערה'}\n\n${p.text}`;
  if (links.length) b += `\n\nראו גם: ${links.join(' · ')}`;
  if (tags.length) b += `\n${tags.join(' ')}`;
  return b;
}

/** מוסיף בלוק תחת כותרת ## מתאימה (יוצר אותה אם חסרה) — בלי לגעת בתוכן הקיים. */
function insertUnderHeading(content, heading, block) {
  if (!heading) return content.replace(/\s*$/, '') + '\n\n' + block + '\n';
  const lines = content.split('\n');
  const norm = (s) => s.replace(/^##\s+/, '').replace(/[׳'"״]/g, '').trim();
  const idx = lines.findIndex(l => /^##\s+/.test(l) && norm(l) === norm('## ' + heading));
  if (idx === -1) return content.replace(/\s*$/, '') + `\n\n## ${heading}\n\n${block}\n`;
  let end = lines.length;
  for (let i = idx + 1; i < lines.length; i++) if (/^#{1,2}\s+/.test(lines[i])) { end = i; break; }
  const before = lines.slice(0, end).join('\n').replace(/\s*$/, '');
  const after = lines.slice(end).join('\n');
  return before + '\n\n' + block + '\n' + (after ? '\n' + after : '');
}

async function uniquePath(folder, name) {
  let path = `${folder}/${name}.md`; let n = 2;
  while (await noteExists(path)) { path = `${folder}/${name} ${n}.md`; n++; }
  return path;
}

async function approve(d) {
  const p = d.proposal;
  if ((p.kind === 'source' || p.kind === 'course') && !p.target) { toast('חסר שם יעד'); return false; }
  if (p.kind === 'source' || p.kind === 'course') {
    const folder = p.kind === 'source' ? FOLDERS.source : FOLDERS.course;
    const path = `${folder}/${safeName(p.target)}.md`;
    let content = await readNote(path);
    if (content == null) content = p.kind === 'source' ? sourceTemplate(p.target) : courseTemplate(p.target);
    const heading = p.kind === 'course' ? heDate(new Date(d.created)) : p.section;
    await writeNote(path, insertUnderHeading(content, heading, blockFor(d)));
    return path;
  }
  if (p.kind === 'idea') {
    const links = p.links.filter(l => l.accepted);
    const tags = p.tags.map(t => `"${t}"`).join(', ');
    let c = `---\nסוג: רעיון\nנוצר: ${isoDate(new Date(d.created))}\ntags: [${tags}]\n---\n# ${p.title}\n\n${p.text}\n`;
    if (links.length) c += `\n## קשרים\n${links.map(l => `- [[${l.title}]] — ${l.reason}`).join('\n')}\n`;
    const path = await uniquePath(FOLDERS.idea, safeName(p.title));
    await writeNote(path, c);
    return path;
  }
  if (p.kind === 'journal') {
    const links = p.links.filter(l => l.accepted);
    const tags = p.tags.map(t => `"${t}"`).join(', ');
    let c = `---\nסוג: יומן\nנוצר: ${isoDate(new Date(d.created))}\ntags: [${tags}]\n---\n# ${p.title}\n\n${p.text}\n`;
    if (links.length) c += `\n## קשרים\n${links.map(l => `- [[${l.title}]] — ${l.reason}`).join('\n')}\n`;
    const path = await uniquePath(FOLDERS.journal, safeName(`${isoDate(new Date(d.created))} ${p.title}`));
    await writeNote(path, c);
    return path;
  }
  const path = await uniquePath(FOLDERS.inbox, safeName(`${isoDate(new Date(d.created))} ${p.title}`));
  await writeNote(path, `# ${p.title}\n\n${p.text}\n`);
  return path;
}

function openObsidian(path) {
  const vault = state.vaultName || '';
  const url = `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(path.replace(/\.md$/i, ''))}`;
  window.location.href = url;
}

/* ---------- הגדרות ---------- */
async function openSettings() {
  const ready = await vaultReady();
  $('vault-name').textContent = ready ? state.vaultName : 'לא נבחרה תיקייה';
  $('api-key').value = state.apiKey;
  $('model').value = state.model;
  $('speech-mode').value = (await getPref('inputMode')) || 'keyboard';
  $('start-screen').value = state.padHome || 'on';
  renderDictionary();
  renderTzStatus();
  $('key-status').textContent = state.apiKey ? 'יש מפתח שמור' : '';
  show('settings');
}

async function testKey() {
  $('key-status').textContent = 'בודק…';
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': $('api-key').value.trim(), 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({ model: $('model').value, max_tokens: 5, messages: [{ role: 'user', content: 'שלום' }] }),
    });
    const data = await res.json().catch(() => ({}));
    $('key-status').textContent = res.ok ? '✓ המפתח עובד' : ('לא עובד: ' + (data?.error?.message || res.status));
  } catch (e) { $('key-status').textContent = 'לא עובד: ' + e.message; }
}



/* ===================== למידה מתיקונים ===================== */
const words = (t) => String(t || '').trim().split(/\s+/).filter(Boolean);
const clean = (w) => w.replace(/^[״"׳'(\[«]+|[.,:;!?״"׳')\]»]+$/g, '');

/** משווה מילה-מילה ומחלץ החלפות קצרות (1–3 מילים) — אלה כנראה טעויות תמלול חוזרות. */
function extractSubs(a, b) {
  const A = words(a), B = words(b), n = A.length, m = B.length;
  if (!n || !m || n * m > 250000) return [];
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    L[i][j] = clean(A[i]) === clean(B[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const subs = []; let i = 0, j = 0, da = [], db = [];
  const flush = () => {
    if (da.length && db.length && da.length <= 3 && db.length <= 3) {
      const w = da.map(clean).join(' '), r = db.map(clean).join(' ');
      if (w && r && w !== r) subs.push([w, r]);
    }
    da = []; db = [];
  };
  while (i < n && j < m) {
    if (clean(A[i]) === clean(B[j])) { flush(); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) da.push(A[i++]); else db.push(B[j++]);
  }
  while (i < n) da.push(A[i++]); while (j < m) db.push(B[j++]); flush();
  return subs;
}

async function learnFromEdit(before, after) {
  before = String(before || '').trim(); after = String(after || '').trim();
  if (!before || !after || before === after) return;
  const dict = await readJSON('dictionary');
  for (const [w, r] of extractSubs(before, after)) {
    const x = dict.find(d => d.wrong === w && d.right === r);
    if (x) x.count++; else dict.push({ wrong: w, right: r, count: 1 });
  }
  await writeJSON('dictionary', dict.slice(-300));
  const ex = await readJSON('styleExamples');
  ex.push({ before: before.slice(0, 600), after: after.slice(0, 600), at: new Date().toISOString() });
  await writeJSON('styleExamples', ex.slice(-8));
}

/** הנוסח הנוכחי של הערה בכספת (אחרי עריכה ידנית באובסידיאן), או null אם לא נמצאה במקומה. */
async function currentText(e) {
  const content = await readNote(e.path);
  if (content == null) return null;
  const strip = (body) => body.split('\n').filter(l => !/^ראו גם:/.test(l) && !/^(#[^\s#]+\s*)+$/.test(l.trim()) && !/^>/.test(l)).join('\n').trim();
  if (e.kind === 'source' || e.kind === 'course') {
    const lines = content.split('\n');
    const idx = lines.findIndex(l => l.trim() === `### ${e.title}`);
    if (idx === -1) return null;
    let end = lines.length;
    for (let i = idx + 1; i < lines.length; i++) if (/^#{1,3}\s/.test(lines[i])) { end = i; break; }
    return strip(lines.slice(idx + 1, end).join('\n'));
  }
  let body = content.replace(/^---\n[\s\S]*?\n---\n?/, '');
  body = body.replace(/^\s*#\s+.*\n/, '');
  body = body.split(/\n##\s+קשרים/)[0];
  return strip(body);
}

/** עובר על ההערות של החודשיים האחרונים: אם תיקנת באובסידיאן — לומד, ומעדכן את היומן לנוסח שלך. */
async function scanObsidianEdits() {
  const all = await readJSON('log');
  let changed = 0;
  for (const e of all) {
    if (!e.path || !e.text) continue;
    let cur;
    try { cur = await currentText(e); } catch { cur = null; }
    if (!cur || cur === e.text.trim()) continue;
    await learnFromEdit(e.text, cur);
    e.text = cur; changed++;
  }
  if (changed) await writeJSON('log', all);
  await setPref('lastScan', String(Date.now()));
  return changed;
}

async function personalContext() {
  const dict = (await readJSON('dictionary')).filter(d => d.manual || d.count >= 2);
  const ex = (await readJSON('styleExamples')).slice(-5);
  let t = '';
  if (dict.length) t += `\nמילון אישי — טעויות תמלול חוזרות אצל המשתמש (תקן תמיד):\n${dict.map(d => `"${d.wrong}" → "${d.right}"`).join('\n')}\n`;
  if (ex.length) t += `\nדוגמאות לתיקונים שהמשתמש עשה בעריכות קודמות שלך — למד מהן את הסגנון שלו (מה הוא משנה, מוחק ומשאיר):\n${ex.map((x, i) => `${i + 1}. לפני: ${x.before}\n   אחרי: ${x.after}`).join('\n')}\n`;
  return t;
}

async function renderDictionary() {
  const box = $('dict-list'); if (!box) return;
  const dict = await readJSON('dictionary');
  const shown = dict.filter(d => d.manual || d.count >= 2);
  box.innerHTML = shown.length ? '' : '<div class="muted small">עדיין אין. המילון יתמלא מהתיקונים שלך.</div>';
  shown.forEach(d => {
    const row = document.createElement('div'); row.className = 'dict-row';
    row.innerHTML = `<span>${esc(d.wrong)} ← <b>${esc(d.right)}</b></span><button class="dict-del" aria-label="הסרה">×</button>`;
    row.querySelector('button').onclick = async () => { await writeJSON('dictionary', (await readJSON('dictionary')).filter(x => !(x.wrong === d.wrong && x.right === d.right))); renderDictionary(); };
    box.appendChild(row);
  });
}




/* ===================== תזכורות ===================== */
/** תזכורת: פתיחה ב"תזכיר/תזכורת…", או "תזכיר לי" בכל מקום בהקלטה (אלא אם היא נפתחת ב"משימה"). */
function isReminderRecording(t) {
  const c = cleanLead(t) + ' ';
  if (/^(תזכיר|תזכירי|תזכרי|תזכורת|הזכר|להזכיר|תזכור)[\s:,.\-–—]/.test(c)) return true;
  return !isTaskRecording(t) && /(^|[\s,.;:!?(])(ו?תזכיר|ו?תזכירי|ו?תזכרי|ו?תזכור)\s+לי[\s,.:!?]/.test(c);
}

const REMINDER_PROMPT = `אתה ממיר הקלטה קולית לתזכורת בטלפון.
החזר JSON בלבד: {"at":"YYYY-MM-DDTHH:MM","title":"","body":""}
כללים:
- at: הזמן המקומי (שעון ישראל) שבו להזכיר. חשב לפי התאריך והשעה הנוכחיים שתקבל.
- שעה בלי "בבוקר/בצהריים/בערב/בלילה" (למשל "ב-2:40"): בחר את המועד הקרוב ביותר בעתיד מבין שתי האפשרויות (02:40 או 14:40). אם שתיהן עברו היום — מחר.
- "בעוד רבע שעה", "בעוד שעתיים", "מחר בבוקר" (= 08:00), "בערב" (= 20:00), "יום חמישי ב-10" — חשב בהתאם.
- אם נאמר יום בלי שעה — 09:00 באותו יום.
- title: מה להזכיר, קצר ובלשונו, בלי "תזכיר לי" ובלי הזמן ("השיחה עם נועה אלזס").
- body: פרטים נוספים שאמר, אם יש. אחרת ריק.
- אם לא נאמר שום זמן — at ריק.`;

async function parseReminder(transcript) {
  const days = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
  const now = new Date();
  const user = `עכשיו: יום ${days[now.getDay()]}, ${isoDate(now)}, השעה ${pad(now.getHours())}:${pad(now.getMinutes())}\n${await personalContext()}\nההקלטה:\n"""\n${transcript}\n"""`;
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': state.apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    body: JSON.stringify({ model: state.model, max_tokens: 400, system: REMINDER_PROMPT, messages: [{ role: 'user', content: user }] }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(res.status === 401 ? 'המפתח לא תקין או שפג תוקפו' : 'שגיאה מ-Claude: ' + (data?.error?.message || res.status));
  const txt = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  const m = txt.match(/\{[\s\S]*\}/);
  return m ? JSON.parse(m[0]) : {};
}

/** "2026-11-19T14:40" → Date בשעון המכשיר; אם יצא בעבר — מקדמים ב-12 שעות (עד פעמיים). */
function reminderDate(at) {
  const m = String(at || '').match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})/);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], 0, 0);
  for (let i = 0; i < 2 && d.getTime() < Date.now() - 60000; i++) d.setTime(d.getTime() + 12 * 3600e3);
  return d.getTime() < Date.now() - 60000 ? null : d;
}

function reminderWhen(t) {
  const d = new Date(t), now = new Date();
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diff = Math.floor((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - day0) / 864e5);
  const days = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
  if (diff === 0) return 'היום ב-' + hm;
  if (diff === 1) return 'מחר ב-' + hm;
  if (diff === -1) return 'אתמול ב-' + hm;
  if (diff > 1 && diff < 7) return `יום ${days[d.getDay()]} ב-${hm}`;
  return `${d.getDate()}.${d.getMonth() + 1} ב-${hm}`;
}

let remReady = null;
async function setupReminders() {
  if (remReady) return remReady;
  remReady = (async () => {
    let p = await Notif.checkPermissions();
    if (p.display !== 'granted') p = await Notif.requestPermissions();
    try {
      await Notif.createChannel({ id: 'reminders', name: 'תזכורות', description: 'תזכורות שהקלטת בהגיגית', importance: 5, visibility: 1, vibration: true });
      await Notif.createChannel({ id: 'confirm', name: 'אישור תזכורת', description: 'הודעה שקטה שהתזכורת נקבעה', importance: 2, visibility: 1, vibration: false });
    } catch { }
    if (p.display === 'granted') await scheduleWeeklyReview().catch(() => { });
    if (p.display === 'granted') await rescheduleReminders().catch(() => { });
    return p.display === 'granted';
  })().catch((e) => { remReady = null; throw e; });
  return remReady;
}

function notifErr(e) {
  const m = String(e?.message || e);
  return /not implemented|not available|unimplemented/i.test(m) ? 'צריך להתקין את הגרסה החדשה של הגיגית (APK) כדי לקבוע תזכורות' : 'לא הצלחתי לקבוע תזכורת: ' + m;
}

async function createReminder(d) {
  let ok;
  try { ok = await setupReminders(); } catch (e) { throw new Error(notifErr(e)); }
  if (!ok) throw new Error('הגיגית צריכה הרשאה להתראות — אשר אותה בהגדרות הטלפון');
  const existing = (await readJSON('reminders')).find(x => x.id === d.id);
  if (existing) return existing;
  const r = await parseReminder(d.transcript);
  const when = reminderDate(r.at);
  if (!when) throw new Error('לא הבנתי מתי להזכיר — הקלט שוב עם שעה');
  const notifId = Math.floor(Date.now() / 1000) % 2000000000;
  const title = (r.title || d.transcript).trim();
  await scheduleReminder({ notifId, title, body: r.body || '', at: when.getTime() });
  const rem = { id: d.id, notifId, at: when.getTime(), title, body: r.body || '', transcript: d.transcript, created: new Date().toISOString() };
  const list = await readJSON('reminders');
  list.push(rem);
  await writeJSON('reminders', list.filter(x => x.at > Date.now() - 7 * 864e5));
  return rem;
}

/** אישור: הודעה קצרה בתוך האפליקציה, או התראה שקטה אם האפליקציה כבר ממוזערת. */
async function confirmReminder(r) {
  const msg = `תזכורת ${reminderWhen(r.at)}: ${r.title}`;
  let active = true;
  try { active = (await AppP.getState()).isActive; } catch { }
  if (active) { toast(msg, 4000); return; }
  try { await Notif.schedule({ notifications: [{ id: (r.notifId + 1) % 2000000000, title: 'נקבעה ' + msg.replace(/^תזכורת/, 'תזכורת'), body: '', channelId: 'confirm', smallIcon: 'ic_stat_hagigit', iconColor: '#4886D8' }] }); } catch { }
}

/* תזכורת קבועה לסקירה השבועית: מוצאי שבת 21:00 (אותו מזהה — מחליף ולא מכפיל) */
const REVIEW_NOTIF_ID = 1999999901, REVIEW_SNOOZE_ID = 1999999902;
const reviewNotif = (extra) => ({ title: 'סקירה שבועית', body: 'הגיע הזמן לעבור על הגיגי השבוע', channelId: 'reminders',
  smallIcon: 'ic_stat_hagigit', iconColor: '#4886D8', actionTypeId: 'review', extra: { action: 'review' }, ...extra });
async function scheduleWeeklyReview() {
  try {
    await Notif.registerActionTypes({ types: [{ id: 'review', actions: [
      { id: 'snooze1h', title: 'בעוד שעה' }, { id: 'tomorrow', title: 'מחר ב-21:00' }, { id: 'other', title: 'מועד אחר…' }] }] });
  } catch { }
  await Notif.schedule({ notifications: [reviewNotif({ id: REVIEW_NOTIF_ID, schedule: { on: { weekday: 7, hour: 21, minute: 0 }, allowWhileIdle: true } })] });
}

/** דחיית הסקירה למועד מסוים (התראה חד-פעמית, עם אותם כפתורי דחייה). */
async function snoozeReview(at, fromNotif) {
  try { await Notif.cancel({ notifications: [{ id: REVIEW_SNOOZE_ID }] }); } catch { }
  await Notif.schedule({ notifications: [reviewNotif({ id: REVIEW_SNOOZE_ID, body: 'דחית את הסקירה לעכשיו', schedule: { at: new Date(at), allowWhileIdle: true } })] });
  toast('הסקירה נדחתה: ' + reminderWhen(at), 2500);
  if (fromNotif) setTimeout(() => { try { AppP.minimizeApp(); } catch { } }, 1200);
}
function at2100(daysAhead) { const d = new Date(); d.setDate(d.getDate() + daysAhead); d.setHours(21, 0, 0, 0); return d.getTime(); }
function at0900(daysAhead) { const d = new Date(); d.setDate(d.getDate() + daysAhead); d.setHours(9, 0, 0, 0); return d.getTime(); }

async function onReviewNotif(actionId) {
  if (actionId === 'snooze1h') return snoozeReview(Date.now() + 3600e3, true);
  if (actionId === 'tomorrow') return snoozeReview(at2100(1), true);
  if (actionId === 'other') return openSnoozeScreen();
  if (actionId === 'dismiss') return;
  return openReview();
}

function openSnoozeScreen() {
  const opts = [['בעוד שעתיים', Date.now() + 2 * 3600e3], ['מחר ב-9:00', at0900(1)], ['מחר ב-21:00', at2100(1)], ['בעוד יומיים ב-21:00', at2100(2)], ['בעוד שבוע', at2100(7)]];
  const box = $('snooze-opts'); box.innerHTML = '';
  for (const [label, at] of opts) {
    const b = document.createElement('button'); b.className = 'btn ghost'; b.textContent = label;
    b.onclick = async () => { await snoozeReview(at, false); await renderHome(); show('home'); };
    box.appendChild(b);
  }
  const t = new Date(at2100(1));
  $('snooze-date').value = isoDate(t); $('snooze-time').value = '21:00';
  show('snooze');
}

/** אנדרואיד מוחק תזכורות מתוזמנות כשמעדכנים את האפליקציה (התקנת APK חדש), וכשהיא נעצרת בכוח.
 *  לכן בכל פתיחה קובעים מחדש את כל התזכורות העתידיות — אותו מזהה, כך שאין כפילויות. */
async function rescheduleReminders() {
  const list = await readJSON('reminders');
  const future = list.filter(r => r.at > Date.now() + 5000);
  for (const r of future) await scheduleReminder(r).catch(() => { });
}

async function scheduleReminder(r) {
  try {
    await Notif.schedule({ notifications: [{ id: r.notifId, title: '⏰ ' + r.title, body: r.body || reminderWhen(r.at), channelId: 'reminders',
      smallIcon: 'ic_stat_hagigit', iconColor: '#4886D8', schedule: { at: new Date(r.at), allowWhileIdle: true } }] });
  } catch (e) { throw new Error(notifErr(e)); }
}

/* ---------- עריכת תזכורת ---------- */
let remEdit = null;
function openReminder(r) {
  remEdit = r;
  const d = new Date(r.at);
  $('rem-title').value = r.title;
  $('rem-body').value = r.body || '';
  $('rem-date').value = isoDate(d);
  $('rem-time').value = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  $('rem-orig').textContent = r.transcript || '';
  show('reminder');
}
async function saveReminder() {
  const r = remEdit; if (!r) return;
  const [y, mo, da] = $('rem-date').value.split('-').map(Number);
  const [h, mi] = $('rem-time').value.split(':').map(Number);
  const at = new Date(y, mo - 1, da, h, mi, 0, 0);
  const title = $('rem-title').value.trim();
  if (!title) { toast('חסר נושא לתזכורת'); return; }
  if (isNaN(at) || at.getTime() < Date.now()) { toast('השעה שבחרת כבר עברה'); return; }
  try { await Notif.cancel({ notifications: [{ id: r.notifId }] }); } catch { }
  const upd = { ...r, title, body: $('rem-body').value.trim(), at: at.getTime() };
  try { await scheduleReminder(upd); } catch (e) { toast(e.message, 5000); return; }
  const list = (await readJSON('reminders')).filter(x => x.id !== r.id);
  list.push(upd); await writeJSON('reminders', list);
  toast('התזכורת עודכנה: ' + reminderWhen(upd.at));
  remEdit = null; await renderHome(); show('home');
}
async function openNotifSettings() {
  try { await Vault.openNotificationSettings({ channel: 'reminders' }); }
  catch { toast('בהגדרות הטלפון: אפליקציות ← הגיגית ← התראות ← תזכורות', 6000); }
}

async function deleteReminder(r) {
  try { await Notif.cancel({ notifications: [{ id: r.notifId }] }); } catch { }
  const list = await readJSON('reminders');
  await writeJSON('reminders', list.filter(x => x.id !== r.id));
}

async function renderReminders(list) {
  const all = (await readJSON('reminders')).filter(x => x.at > Date.now() - 864e5);
  const up = all.filter(x => x.at >= Date.now()).sort((a, b) => a.at - b.at);
  const past = all.filter(x => x.at < Date.now()).sort((a, b) => b.at - a.at);
  for (const r of [...up, ...past]) {
    const c = document.createElement('div'); c.className = 'task-card rem-card' + (r.at < Date.now() ? ' past' : '');
    c.innerHTML = `<div class="top"><span class="rem-when">${esc(reminderWhen(r.at))}</span><button class="rem-del" aria-label="מחיקת התזכורת"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13"/></svg></button></div><div class="rem-t">${esc(r.title)}</div>${r.body ? `<div class="ex">${esc(r.body)}</div>` : ''}`;
    c.querySelector('.rem-del').onclick = async (ev) => { ev.stopPropagation(); await deleteReminder(r); toast('התזכורת נמחקה'); renderHome(); };
    c.onclick = () => openReminder(r);
    list.appendChild(c);
  }
}

/* ===================== צלול ===================== */
const TZ = { apiKey: 'AIzaSyA2tDkYASuqqOnUiR19EqBu7QiaT7NgpxY', project: 'tzalul-b75d5' };
const TZ_LISTS = { inbox: 'תיבת דואר נכנס', next: 'הפעולה הבאה', waiting: 'ממתין ל…', scheduled: 'מתוזמן', someday: 'יום מן הימים', later: 'מאוחר יותר' };

/** מנקה תווים בלתי נראים (סימוני כיוון, רווחים ברוחב אפס) שמקלדות מוסיפות לפעמים בתחילת הטקסט. */
function cleanLead(t) { return String(t || '').replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/^[\s"'„“”«»\-–—•*]+/, ''); }
function isTaskRecording(t) { return /^(משימה|משימות|משימת|לצלול|צלול)[\s:,.\-–—]/.test(cleanLead(t) + ' '); }
/** "משימת פוקוס …" / "משימת פעולה הבאה …" — קובע במפורש לאן המשימה נכנסת בצלול. */
function taskTarget(t) {
  const c = cleanLead(t);
  if (/^(משימת|משימות|משימה)\s+(ל?פוקוס)(?=[\s:,.\-–—]|$)/.test(c)) return { list: 'next', focus: true, label: 'פוקוס' };
  if (/^(משימת|משימות|משימה)\s+(ל?ה?פעולה\s+ה?באה)(?=[\s:,.\-–—]|$)/.test(c)) return { list: 'next', focus: false, label: 'הפעולה הבאה' };
  return null;
}

async function tzLogin(email, password) {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${TZ.apiKey}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = d?.error?.message || '';
    throw new Error(/INVALID|PASSWORD|EMAIL_NOT_FOUND/.test(m) ? 'האימייל או הסיסמה שגויים' : 'ההתחברות נכשלה: ' + m);
  }
  await setPref('tzAuth', JSON.stringify({ uid: d.localId, email: d.email, refresh: d.refreshToken, token: d.idToken, exp: Date.now() + (+d.expiresIn - 60) * 1000 }));
}
async function tzAuth() {
  let a; try { a = JSON.parse((await getPref('tzAuth')) || 'null'); } catch { a = null; }
  if (!a) return null;
  if (Date.now() < a.exp) return a;
  const r = await fetch(`https://securetoken.googleapis.com/v1/token?key=${TZ.apiKey}`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(a.refresh)}` });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('החיבור לצלול פג — התחבר מחדש בהגדרות');
  a.token = d.id_token; a.refresh = d.refresh_token; a.exp = Date.now() + (+d.expires_in - 60) * 1000;
  await setPref('tzAuth', JSON.stringify(a));
  return a;
}
const tzDocs = (uid) => `https://firestore.googleapis.com/v1/projects/${TZ.project}/databases/(default)/documents/users/${uid}/items`;

function toFs(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFs) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
}
function fromFs(f) {
  if (!f) return null;
  if ('stringValue' in f) return f.stringValue; if ('booleanValue' in f) return f.booleanValue;
  if ('integerValue' in f) return +f.integerValue; if ('doubleValue' in f) return f.doubleValue;
  if ('nullValue' in f) return null;
  if ('arrayValue' in f) return (f.arrayValue.values || []).map(fromFs);
  if ('mapValue' in f) return Object.fromEntries(Object.entries(f.mapValue.fields || {}).map(([k, x]) => [k, fromFs(x)]));
  return null;
}

/** הפרויקטים הפעילים בצלול — כדי ש-Claude ישייך משימות לפרויקט קיים. */
async function tzProjects(a) {
  const out = []; let page = '';
  for (let i = 0; i < 10; i++) {
    const r = await fetch(`${tzDocs(a.uid)}?pageSize=300${page ? '&pageToken=' + page : ''}`, { headers: { authorization: 'Bearer ' + a.token } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('אין גישה לצלול: ' + (d?.error?.message || r.status));
    for (const doc of d.documents || []) {
      const it = Object.fromEntries(Object.entries(doc.fields || {}).map(([k, x]) => [k, fromFs(x)]));
      if (it.type === 'project' && !it.done && it.list !== 'trash') out.push({ id: doc.name.split('/').pop(), title: it.title });
    }
    if (!d.nextPageToken) break; page = d.nextPageToken;
  }
  return out;
}

const TASK_PROMPT = `אתה מפרק הקלטה קולית למשימות עבור אפליקציית ניהול המשימות "צלול" (שיטת GTD).
החזר JSON בלבד: {"tasks":[{"title":"","note":"","list":"inbox","due":"","start":"","project":"","tags":[],"focus":false}]}
כללים:
- כל פעולה נפרדת שהמשתמש אמר = משימה נפרדת. title: פעולה קצרה וברורה שמתחילה בפועל, בלשונו ("להתקשר לדפוס בנוגע להגהות"). note: פרטים נוספים שאמר, אם יש.
- התעלם ממילות הפתיחה ("משימה", "משימת פוקוס", "משימת פעולה הבאה", "לצלול").
- list: "next" אם זו פעולה ברורה לביצוע בהקדם; "waiting" אם הוא מחכה למישהו אחר; "scheduled" אם אמר מתי להתחיל (אז start); "someday" ל"אולי פעם"; "later" ל"לא עכשיו אבל בטוח"; "inbox" אם לא ברור.
- due: תאריך יעד (דדליין) בפורמט YYYY-MM-DD, רק אם נאמר. start: תאריך התחלה, רק אם נאמר. חשב תאריכים יחסיים ("יום חמישי", "מחר", "בעוד שבוע") לפי התאריך של היום שתקבל.
- project: רק אם הוזכר פרויקט מהרשימה — כתוב את שמו בדיוק כמו ברשימה. אחרת ריק.
- focus: true רק אם אמר "היום", "דחוף" או "לפוקוס".
- tags: רק אם אמר במפורש תגית.`;

async function parseTasks(transcript, projects) {
  const days = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
  const now = new Date();
  const user = `היום: יום ${days[now.getDay()]}, ${isoDate(now)}\nפרויקטים פעילים בצלול: ${JSON.stringify(projects.map(p => p.title))}\n${await personalContext()}\nההקלטה:\n"""\n${transcript}\n"""`;
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': state.apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    body: JSON.stringify({ model: state.model, max_tokens: 2000, system: TASK_PROMPT, messages: [{ role: 'user', content: user }] }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(res.status === 401 ? 'המפתח לא תקין או שפג תוקפו' : 'שגיאה מ-Claude: ' + (data?.error?.message || res.status));
  const txt = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  const m = txt.match(/\{[\s\S]*\}/);
  const tasks = (m ? JSON.parse(m[0]).tasks : []) || [];
  return tasks.filter(t => t && t.title).map(t => ({ ...t, list: TZ_LISTS[t.list] ? t.list : 'inbox' }));
}

async function sendToTzalul(d) {
  const a = await tzAuth();
  if (!a) throw new Error('לא מחובר לצלול — התחבר בהגדרות');
  const projects = await tzProjects(a);
  const tasks = await parseTasks(d.transcript, projects);
  const target = taskTarget(d.transcript);
  if (target) for (const t of tasks) { t.list = target.list; t.focus = target.focus; if (target.focus) t.start = ''; }
  if (!tasks.length) throw new Error('לא זוהו משימות בהקלטה');
  const sent = [];
  let k = 0;
  for (const t of tasks) {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const proj = t.project ? projects.find(p => p.title === t.project) : null;
    const item = { type: 'task', title: t.title, note: t.note || '', list: t.list, parent: proj ? proj.id : '', area: '', tags: t.tags || [],
      due: t.due || '', start: t.start || '', focus: !!t.focus, energy: '', time: 0, repeat: null, done: false, completedAt: 0,
      created: Date.now(), order: Date.now() + (k++), updated: Date.now() };
    const r = await fetch(`${tzDocs(a.uid)}/${id}`, { method: 'PATCH',
      headers: { authorization: 'Bearer ' + a.token, 'content-type': 'application/json' },
      body: JSON.stringify({ fields: Object.fromEntries(Object.entries(item).map(([x, v]) => [x, toFs(v)])) }) });
    if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error('הכתיבה לצלול נכשלה: ' + (e?.error?.message || r.status)); }
    sent.push({ id, title: t.title, list: t.list, focus: !!t.focus, due: t.due || '', project: proj ? proj.title : '' });
  }
  const log = await readJSON('taskLog');
  log.push({ id: d.id, created: d.created, inserted: new Date().toISOString(), transcript: d.transcript, tasks: sent });
  await writeJSON('taskLog', log.filter(x => Date.now() - new Date(x.inserted).getTime() < 60 * 864e5));
  return sent;
}

async function renderTzStatus() {
  let a = null; try { a = JSON.parse((await getPref('tzAuth')) || 'null'); } catch { }
  $('tz-status').textContent = a ? `✓ מחובר לצלול (${a.email})` : 'לא מחובר';
  $('tz-form').classList.toggle('hidden', !!a);
  $('btn-tz-logout').classList.toggle('hidden', !a);
}

/* ===================== מסך קריאה ועריכה ===================== */
function shortDest(e) {
  if (e.kind === 'source' || e.kind === 'course') return e.target + (e.section ? ' ← ' + e.section : '');
  return e.kind === 'idea' ? 'הגינה' : e.kind === 'journal' ? 'יומן' : 'זמני';
}
function whenText(iso) {
  const d = new Date(iso), now = new Date();
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 864e5);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (diff === 0) return 'היום, ' + hm;
  if (diff === 1) return 'אתמול, ' + hm;
  return heDate(d);
}
const nt = { e: null, editable: true, editing: false };

async function openNote(e) {
  nt.e = e; nt.editing = false; nt.editable = true;
  $('note-warn').classList.add('hidden');
  try {
    const cur = await currentText(e);
    if (cur == null) { nt.editable = false; }
    else if (cur !== (e.text || '').trim()) { await learnFromEdit(e.text, cur); e.text = cur; await updateLogEntry(e); }
  } catch { nt.editable = false; }
  renderNote();
  show('note');
}

function renderNote() {
  const e = nt.e;
  const where = e.kind === 'source' ? `${e.target}${e.section ? ' ← ' + e.section : ''}` : e.kind === 'course' ? `קורס: ${e.target}` : e.kind === 'idea' ? 'הגינה' : e.kind === 'journal' ? 'יומן' : 'זמני';
  $('note-meta').textContent = `${where} · ${heDate(new Date(e.inserted))}`;
  $('note-title').textContent = e.title || 'הערה';
  $('note-text').textContent = e.text || '';
  const links = e.links || [];
  $('note-links').innerHTML = links.length ? 'ראו גם: ' + links.map(l => `<b>${esc(l.title)}</b>`).join(' · ') : '';
  $('note-tags').innerHTML = (e.tags || []).map(t => `<span>#${esc(t)}</span>`).join('');
  $('note-orig').textContent = e.transcript || '';
  const ed = nt.editing;
  $('note-title').classList.toggle('hidden', ed); $('note-text').classList.toggle('hidden', ed);
  $('note-title-in').classList.toggle('hidden', !ed); $('note-text-in').classList.toggle('hidden', !ed);
  $('note-actions').classList.toggle('hidden', !ed);
  $('btn-note-edit').classList.toggle('hidden', ed);
  $('btn-note-delete').classList.toggle('hidden', ed);
  if (!nt.editable) {
    const w = $('note-warn'); w.classList.remove('hidden');
    w.textContent = 'לא מצאתי את ההערה במקום שבו נשמרה — אולי הועברה או ששינית לה כותרת באובסידיאן. אפשר לערוך אותה שם.';
  }
}

function startNoteEdit() {
  if (!nt.editable) { toast('את ההערה הזאת אפשר לערוך רק באובסידיאן', 3500); return; }
  nt.editing = true;
  $('note-title-in').value = nt.e.title || '';
  $('note-text-in').value = nt.e.text || '';
  renderNote();
  // בלי focus אוטומטי: ב-WebView של אנדרואיד הוא מקבע אצל המקלדת את הסמן בסוף הטקסט,
  // ואז מילים שמוקלדות באמצע נכנסות בסוף. נותנים לך להקיש בעצמך במקום שרוצים לתקן.
}

async function deleteNote() {
  if (!confirm('למחוק את ההערה? היא תימחק גם מהכספת באובסידיאן.')) return;
  try {
    await removeEntry(nt.e);
    await dropLogEntry(nt.e);
    toast('ההערה נמחקה');
    nt.editing = false;
    await renderHome(); show('home');
  } catch (err) {
    const w = $('note-warn'); w.classList.remove('hidden'); w.textContent = err.message;
  }
}

async function saveNote() {
  const title = $('note-title-in').value.trim(), text = $('note-text-in').value.trim();
  if (!text) { toast('הנוסח ריק'); return; }
  if (title === nt.e.title && text === nt.e.text) { nt.editing = false; renderNote(); return; }
  $('btn-note-save').disabled = true;
  try {
    nt.e = await rewriteEntry(nt.e, { title, text });
    nt.editing = false; renderNote(); toast('נשמר בכספת');
  } catch (err) {
    const w = $('note-warn'); w.classList.remove('hidden'); w.textContent = err.message;
  }
  $('btn-note-save').disabled = false;
}

/* ===================== סקירה שבועית ===================== */
const KIND_LABEL = { source: 'מקורות', course: 'קורסים', idea: 'הגינה', inbox: 'זמני', journal: 'יומן' };
const rv = { entries: [], analysis: null, busy: false };

function weekRange() {
  const oldest = rv.entries.reduce((m, e) => Math.min(m, new Date(e.inserted || e.created).getTime()), Date.now() - 6 * 864e5);
  const end = new Date(), start = new Date(oldest);
  return `${pad(start.getDate())}.${pad(start.getMonth() + 1)}–${pad(end.getDate())}.${pad(end.getMonth() + 1)}`;
}

/** מאתר את ההערה בכספת: בלוק ### בתוך דף מקור/קורס, או קובץ שלם בזמני/בגינה. מחזיר null אם שונתה ידנית. */
async function locateEntry(e) {
  const content = await readNote(e.path);
  if (content == null) return { missing: true };
  const probe = (e.text || '').trim();
  if (e.kind === 'source' || e.kind === 'course') {
    const lines = content.split('\n');
    const idx = lines.findIndex(l => l.trim() === `### ${e.title}`);
    if (idx === -1) return { edited: true };
    let end = lines.length;
    for (let i = idx + 1; i < lines.length; i++) if (/^#{1,3}\s/.test(lines[i])) { end = i; break; }
    const block = lines.slice(idx, end).join('\n');
    if (probe && !block.includes(probe)) return { edited: true };
    return { content, lines, idx, end, file: false };
  }
  if (probe && !content.includes(probe)) return { edited: true };
  return { content, file: true };
}

async function removeEntry(e) {
  const loc = await locateEntry(e);
  if (loc.missing) return true;
  if (loc.edited) throw new Error('ההערה שונתה ידנית באובסידיאן — לא נוגע בה');
  if (loc.file) { await Vault.deleteFile({ path: e.path }); return true; }
  const before = loc.lines.slice(0, loc.idx).join('\n').replace(/\s*$/, '');
  const after = loc.lines.slice(loc.end).join('\n').replace(/^\s*/, '');
  await writeNote(e.path, before + (after ? '\n\n' + after : '') + '\n');
  return true;
}

async function insertEntry(e) {
  const d = { id: e.id, created: e.created, transcript: e.transcript,
    proposal: { kind: e.kind, target: e.target || '', section: e.section || '', title: e.title, text: e.text,
      tags: e.tags || [], newTag: '', links: (e.links || []).map(l => ({ ...l, accepted: true })), why: e.why } };
  return await approve(d);
}

async function updateLogEntry(e) {
  const all = await readJSON('log');
  const i = all.findIndex(x => x.id === e.id);
  if (i >= 0) all[i] = e; else all.push(e);
  await writeJSON('log', all);
}
async function dropLogEntry(e) { await writeJSON('log', (await readJSON('log')).filter(x => x.id !== e.id)); }

/** שינוי הערה: מוציאים אותה ממקומה ומכניסים מחדש (אותו יעד או יעד חדש). */
async function rewriteEntry(e, changes) {
  if (changes.text && changes.text !== e.text) await learnFromEdit(e.text, changes.text);
  await removeEntry(e);
  const ne = { ...e, ...changes };
  ne.path = await insertEntry(ne);
  await updateLogEntry(ne);
  const from = linkName(e), to = linkName(ne);
  if (from !== to) await relinkVault(from, to).catch(() => { });
  return ne;
}

/** כשהערה עוברת או נמחקת: מעדכן קישורים אליה בהערות אחרות ([[ישן]] → [[חדש]]); במחיקה — מסיר את שורת הקישור. */
async function relinkVault(from, to) {
  if (!from) return 0;
  const esc2 = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('\\[\\[' + esc2 + '(\\|[^\\]]*)?\\]\\]', 'g');
  let n = 0;
  for (const folder of [FOLDERS.idea, FOLDERS.journal, FOLDERS.inbox, FOLDERS.gate, FOLDERS.source, FOLDERS.course]) {
    for (const f of await listNotes(folder)) {
      const c = await readNote(f.path); if (!c || !c.includes('[[' + from)) continue;
      re.lastIndex = 0; if (!re.test(c)) continue; re.lastIndex = 0;
      const out = to ? c.replace(re, (m, alias) => '[[' + to + (alias || '') + ']]')
        : c.split('\n').filter(l => !(/^\s*-\s*\[\[/.test(l) && (re.lastIndex = 0, re.test(l)))).join('\n').replace(re, from);
      if (out !== c) { await writeNote(f.path, out); n++; }
    }
  }
  return n;
}

const REVIEW_PROMPT = `אתה עוזר למשתמש בסקירה שבועית של ההערות שהקליט מאז הסקירה הקודמת (בדרך כלל שבוע, לפעמים יותר) ונכנסו לכספת אובסידיאן שלו (שיטת תיבת הפתקים של זונקה אהרנס).
קבל את רשימת ההערות של השבוע ואת מפת הכספת, והחזר JSON בלבד:
{"threads":[{"title":"","ids":[],"why":"","draft":""}],"moves":[{"id":"","kind":"source|course|idea|journal","target":"","section":"","why":""}],"links":[{"id":"","title":"","reason":""}],"summary":""}

- threads: רעיון שחזר ביותר מהערה אחת השבוע (גם במקורות שונים). ids = כל ההערות שבהן הרעיון מופיע. draft = הערה חדשה שמאחדת את מה שנאמר בכל ההערות שב-ids — לא העתקה של אחת מהן — ומנסחת את הרעיון המשותף. או תובנה כללית שהתגבשה בתוך רשומת יומן אחת וראויה להערה עצמאית בגינה (אז ids = אותה רשומה). title = הרעיון כמשפט קצר. draft = טיוטה קצרה (3–6 משפטים) של הערה עצמאית בלשונו של המשתמש, שמגבשת את החוט — רק ממה שכתוב בהערות, בלי להוסיף תוכן. אם אין חוט אמיתי — מערך ריק. עד 2.
- moves: רק להערות שנמצאות בזמני (kind=inbox). הצע יעד אם ברור: מקור/קורס קיים מהרשימה (target בדיוק כמו ברשימה), "journal" ליומן אם זה הרהור אישי, או "idea" לגינה אם זו מחשבה עצמאית ומגובשת. אם לא ברור — אל תציע. רשומות יומן לא מעבירים.
- links: קישור מהערה של השבוע להערה קיימת בכספת (כותרת מדויקת מהרשימה, כולל תאריך ברשומות יומן) שיש ביניהן קשר ממשי. ברשומות יומן חפש גם קישור לגינה וגם לרשומות יומן אחרות — גם בין רשומות של השבוע עצמו. reason = סוג הקשר (מחזק/סותר/מרחיב/מקביל/המשך) ומשפט קצר. עד 8 בסך הכול.
- summary: משפט אחד על מה עסק השבוע.`;

async function analyzeWeek(entries, map) {
  const notes = entries.map(e => ({ id: e.id, kind: e.kind, where: e.path.replace(/\.md$/, ''), title: e.title, text: e.text }));
  const user = `מפת הכספת:
מקורות: ${JSON.stringify(map.sources.map(x => x.title))}
קורסים: ${JSON.stringify(map.courses.map(x => x.title))}
הגינה: ${JSON.stringify(map.ideas)}
יומן: ${JSON.stringify(map.journal)}
שערים: ${JSON.stringify(map.gates)}
אחרות: ${JSON.stringify(map.other.slice(0, 100))}

ההערות של השבוע:
${JSON.stringify(notes)}`;
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': state.apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    body: JSON.stringify({ model: state.model, max_tokens: 3000, system: REVIEW_PROMPT, messages: [{ role: 'user', content: user }] }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || res.status);
  const txt = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  const m = txt.match(/\{[\s\S]*\}/);
  const a = m ? JSON.parse(m[0]) : {};
  return { threads: a.threads || [], moves: a.moves || [], links: a.links || [], summary: a.summary || '' };
}

async function openReview() {
  try { Notif.cancel({ notifications: [{ id: REVIEW_SNOOZE_ID }] }); } catch { }
  if (!(await vaultReady())) { toast('קודם בחר את תיקיית הכספת בהגדרות'); return; }
  try { const n = await scanObsidianEdits(); if (n) toast(n === 1 ? 'למדתי מתיקון אחד שעשית באובסידיאן' : `למדתי מ-${n} תיקונים שעשית באובסידיאן`, 3500); } catch { }
  rv.entries = await loadUnreviewed();
  rv.analysis = null;
  $('review-range').textContent = weekRange();
  show('review');
  renderReview();
  if (rv.entries.length && state.apiKey) {
    try { const map = await buildVaultMap(); rv.analysis = await analyzeWeek(rv.entries, map); }
    catch (e) { rv.analysis = { threads: [], moves: [], links: [], summary: '', error: e.message }; }
    renderReview();
  }
}

function renderReview() {
  const box = $('review-content');
  box.innerHTML = '';
  const E = rv.entries;
  if (!E.length) { box.innerHTML = '<div class="empty">אין השבוע הערות שמחכות לסקירה.</div>'; return; }

  // סיכום
  const counts = {};
  for (const e of E) { const k = e.kind === 'source' || e.kind === 'course' ? e.target : KIND_LABEL[e.kind]; counts[k] = (counts[k] || 0) + 1; }
  const max = Math.max(...Object.values(counts));
  const sum = document.createElement('div'); sum.className = 'rv-card';
  sum.innerHTML = `<h3>במה עסקת השבוע · ${E.length === 1 ? 'הערה אחת' : E.length + ' הערות'}</h3>
    ${rv.analysis?.summary ? `<div class="rv-why">${esc(rv.analysis.summary)}</div>` : ''}
    ${Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<div><div class="rv-row"><span>${esc(k)}</span><span>${n}</span></div><div class="rv-bar"><span style="width:${Math.round(n / max * 100)}%"></span></div></div>`).join('')}`;
  box.appendChild(sum);

  if (!rv.analysis) { const l = document.createElement('div'); l.className = 'rv-loading'; l.textContent = state.apiKey ? 'Claude עובר על ההערות מאז הסקירה הקודמת…' : ''; box.appendChild(l); }
  else if (rv.analysis.error) { const l = document.createElement('div'); l.className = 'rv-loading'; l.textContent = 'הניתוח לא הצליח: ' + rv.analysis.error; box.appendChild(l); }

  // חוטים
  for (const t of (rv.analysis?.threads || [])) {
    if (t.closed) continue;
    box.appendChild(threadCard(t, E));
  }

  // הערות
  for (const e of E) box.appendChild(reviewCard(e));
}

const baseName = (e) => e.path ? e.path.split('/').pop().replace(/\.md$/i, '') : e.title;
const linkName = (e) => e.kind === 'source' || e.kind === 'course' ? e.target : baseName(e);

/** תיבת חוט: מראה את כל ההערות שהחוט נבנה מהן, טיוטה מאחדת, ואחרי היצירה — מה לעשות עם המקורות שבזמני. */
function threadCard(t, E) {
  const related = E.filter(e => (t.ids || []).includes(e.id));
  const c = document.createElement('div'); c.className = 'rv-card rv-thread';
  if (!t.created) {
    c.innerHTML = `<div class="rv-dest">חוט שחזר ב${related.length === 1 ? 'הערה אחת' : related.length + ' הערות'}</div><h3>${esc(t.title)}</h3><div class="rv-why">${esc(t.why || '')}</div>
      <div class="th-src-label">ההערות שהחוט נבנה מהן:</div>
      <div class="th-srcs">${related.map(e => `<details class="th-src"><summary><span class="chip-dest ${e.kind}">${esc(shortDest(e))}</span> ${esc(e.title)}</summary><div class="th-src-text">${esc(e.text)}</div></details>`).join('')}</div>
      <div class="th-src-label">טיוטה של הערה חדשה לגינה, שמאחדת את כולן (אפשר לערוך):</div>
      <textarea aria-label="טיוטת הערה לגינה">${esc(t.draft || '')}</textarea>
      <div class="rv-actions"><button class="sbtn primary th-mk">יצירת הערה בגינה</button><button class="sbtn th-skip">לא עכשיו</button></div>
      <div class="rv-warn hidden"></div>`;
    c.querySelector('.th-skip').onclick = () => { t.closed = true; renderReview(); };
    c.querySelector('.th-mk').onclick = async () => {
      const text = c.querySelector('textarea').value.trim(); if (!text) return;
      const links = [...new Map(related.map(e => [linkName(e), { title: linkName(e), reason: 'מקור החוט' }])).values()];
      const ne = { id: 'thread-' + stamp(), created: new Date().toISOString(), kind: 'idea', title: t.title, text, tags: [], links, transcript: '', why: 'חוט מהסקירה' };
      try { ne.path = await insertEntry(ne); ne.inserted = new Date().toISOString(); ne.reviewed = true; await updateLogEntry(ne); t.created = ne; toast('נוצרה הערה בגינה'); renderReview(); }
      catch (err) { const w = c.querySelector('.rv-warn'); w.textContent = 'לא הצליח: ' + err.message; w.classList.remove('hidden'); }
    };
    return c;
  }
  // אחרי היצירה: מה לעשות עם ההערות המקוריות שבזמני
  const inboxSrc = related.filter(e => e.kind === 'inbox' && !e._threadDone);
  if (!inboxSrc.length) { t.closed = true; return document.createComment(''); }
  c.innerHTML = `<div class="rv-dest">✓ נוצרה בגינה: ${esc(t.created.title)}</div>
    <div class="rv-why">ההערות האלה עדיין בזמני. התוכן שלהן כבר מאוחד בהערה החדשה — מה לעשות איתן? (הקישורים בהערה החדשה יתעדכנו בהתאם)</div>`;
  for (const e of inboxSrc) {
    const row = document.createElement('div'); row.className = 'th-row';
    row.innerHTML = `<div class="th-row-t">${esc(e.title)}</div><div class="rv-actions"><button class="sbtn th-del">מחיקה</button><button class="sbtn th-jr">ליומן</button><button class="sbtn th-keep">להשאיר</button></div>`;
    const done = (msg) => { e._threadDone = true; toast(msg); renderReview(); };
    row.querySelector('.th-del').onclick = async () => {
      try { await removeEntry(e); await dropLogEntry(e); await relinkVault(linkName(e), null); rv.entries = rv.entries.filter(x => x.id !== e.id); done('נמחק מזמני'); }
      catch (err) { toast(err.message, 4000); }
    };
    row.querySelector('.th-jr').onclick = async () => {
      try { const ne = await rewriteEntry(e, { kind: 'journal', target: '', section: '' }); const i = rv.entries.findIndex(x => x.id === e.id); ne._threadDone = true; rv.entries[i] = ne; done('הועבר ליומן'); }
      catch (err) { toast(err.message, 4000); }
    };
    row.querySelector('.th-keep').onclick = () => done('נשאר בזמני');
    c.appendChild(row);
  }
  return c;
}

function reviewCard(e) {
  const c = document.createElement('div'); c.className = 'rv-card' + (e._done ? ' rv-done' : '');
  const where = e.kind === 'source' || e.kind === 'course' ? `${KIND_LABEL[e.kind]} ← ${e.target}${e.section ? ' ← ' + e.section : ''}` : KIND_LABEL[e.kind];
  const move = (rv.analysis?.moves || []).find(m => m.id === e.id && !m.done);
  const links = (rv.analysis?.links || []).filter(l => l.id === e.id && !l.done);
  const sugg = (e.suggested || []).filter(l => !(e.links || []).some(x => x.title === l.title));
  c.innerHTML = `<div class="rv-dest">${esc(where)} · ${heDate(new Date(e.inserted))}</div>
    <input class="rv-title" value="${esc(e.title)}" aria-label="כותרת">
    <textarea class="rv-text" aria-label="נוסח">${esc(e.text)}</textarea>
    ${move ? `<div class="rv-suggest"><span>להעביר ל${esc(move.kind === 'idea' ? 'גינה' : move.kind === 'journal' ? 'יומן' : move.target + (move.section ? ' ← ' + move.section : ''))}? <span class="rv-why">${esc(move.why || '')}</span></span><button class="sbtn primary mv-acc">העברה</button></div>` : ''}
    ${(links.length || sugg.length) ? `<div class="rv-why">קשרים מוצעים:</div><div class="rv-chips">${[...links, ...sugg].map((l, i) => `<button class="rv-chip" data-i="${i}" title="${esc(l.reason || '')}">+ ${esc(l.title)}</button>`).join('')}</div>` : ''}
    <div class="rv-move hidden">
      <select class="mv-kind" aria-label="יעד"><option value="inbox">זמני</option><option value="source">מקור</option><option value="course">קורס</option><option value="idea">הגינה</option><option value="journal">יומן</option></select>
      <input class="mv-target" placeholder="שם הספר / הקורס" list="dest-options">
      <input class="mv-section" placeholder="פרק (לא חובה)">
      <button class="sbtn primary mv-go">העבר לשם</button>
    </div>
    <div class="rv-warn hidden"></div>
    <div class="rv-actions">
      <button class="sbtn primary b-ok">✓ נסקר</button>
      <button class="sbtn b-save">שמירת שינויים</button>
      <button class="sbtn b-move">העברה</button>
      <button class="sbtn b-open">פתיחה באובסידיאן</button>
      <button class="sbtn danger b-del">מחיקה</button>
    </div>`;
  const warn = (m) => { const w = c.querySelector('.rv-warn'); w.textContent = m; w.classList.remove('hidden'); };
  const run = async (fn) => { try { await fn(); } catch (err) { warn(err.message); } };
  const replace = (ne) => { const i = rv.entries.findIndex(x => x.id === e.id); rv.entries[i] = ne; renderReview(); };

  c.querySelector('.b-ok').onclick = () => run(async () => { e.reviewed = true; await updateLogEntry(e); e._done = true; c.classList.add('rv-done'); });
  c.querySelector('.b-open').onclick = () => openObsidian(e.path);
  c.querySelector('.b-save').onclick = () => run(async () => {
    const title = c.querySelector('.rv-title').value.trim(), text = c.querySelector('.rv-text').value.trim();
    if (title === e.title && text === e.text) { toast('אין שינויים'); return; }
    replace(await rewriteEntry(e, { title, text })); toast('נשמר בכספת');
  });
  c.querySelector('.b-del').onclick = () => run(async () => {
    if (!confirm('למחוק את ההערה מהכספת?')) return;
    await removeEntry(e); await dropLogEntry(e);
    rv.entries = rv.entries.filter(x => x.id !== e.id); renderReview(); toast('נמחק');
  });
  c.querySelector('.b-move').onclick = () => { c.querySelector('.rv-move').classList.toggle('hidden'); fillDestOptionsFor('source'); };
  c.querySelector('.mv-kind').onchange = (ev) => fillDestOptionsFor(ev.target.value);
  c.querySelector('.mv-go').onclick = () => run(async () => {
    const kind = c.querySelector('.mv-kind').value, target = c.querySelector('.mv-target').value.trim(), section = c.querySelector('.mv-section').value.trim();
    if ((kind === 'source' || kind === 'course') && !target) { warn('חסר שם ספר או קורס'); return; }
    replace(await rewriteEntry(e, { kind, target, section, title: c.querySelector('.rv-title').value.trim(), text: c.querySelector('.rv-text').value.trim() }));
    toast('הועבר');
  });
  if (move) c.querySelector('.mv-acc').onclick = () => run(async () => {
    replace(await rewriteEntry(e, { kind: move.kind, target: move.target || '', section: move.section || '' })); move.done = true; toast('הועבר');
  });
  c.querySelectorAll('.rv-chip').forEach(b => b.onclick = () => run(async () => {
    const l = [...links, ...sugg][+b.dataset.i];
    replace(await rewriteEntry(e, { links: [...(e.links || []), { title: l.title, reason: l.reason || '' }] })); l.done = true; toast('הקישור נוסף');
  }));
  return c;
}

async function fillDestOptionsFor(kind) {
  const folder = kind === 'course' ? FOLDERS.course : FOLDERS.source;
  const files = await listNotes(folder);
  $('dest-options').innerHTML = files.map(f => `<option value="${esc(f.path.split('/').pop().replace(/\.md$/i, ''))}">`).join('');
}

async function finishReview() {
  const all = await readJSON('log');
  const ids = new Set(rv.entries.map(e => e.id));
  for (const x of all) if (ids.has(x.id)) x.reviewed = true;
  await writeJSON('log', all);
  await setPref('lastReview', new Date().toISOString());
  toast('הסקירה הושלמה', 2500);
  await renderHome(); show('home');
}

/* ---------- חיבור אירועים ---------- */
function wire() {
  $('btn-record').onclick = () => { state.recPad = null; startRecording(); };
  $('pad-mic').onclick = recordToPad;
  $('pad-actbar-scrim').addEventListener('pointerdown', (e) => { e.preventDefault(); closeActBar(); });
  for (const b of document.querySelectorAll('#pad-fmt button')) b.addEventListener('pointerdown', (e) => e.preventDefault());
  $('fmt-bold').onclick = () => { try { document.execCommand('bold'); } catch { } };
  $('rec-bold').addEventListener('pointerdown', (e) => e.preventDefault());
  $('rec-bold').onclick = () => { try { document.execCommand('bold'); } catch { } };
  $('fmt-done').onclick = () => { if (document.activeElement) document.activeElement.blur(); };
  $('btn-pad-hagigit').onclick = async () => { await renderHome(); show('home'); };
  $('btn-pad-manage').onclick = () => { padS.fromPage = false; padManage(); };
  $('btn-to-pad').onclick = openPad;
  $('pad-sheet-scrim').onclick = () => { closeSheet(); renderPad(); };
  $('start-screen').onchange = async (ev) => { state.padHome = ev.target.value; await setPref('padHome', state.padHome); try { localStorage.setItem('mb_padHome', state.padHome); } catch { } $('btn-to-pad').classList.toggle('hidden', !padEnabled()); toast(padEnabled() ? 'הגיגית תיפתח בפנקס' : 'הגיגית תיפתח במסך ההערות, כמו קודם'); };
  $('btn-rec-stop').onclick = () => stopRecording(false);
  $('btn-rec-cancel').onclick = () => {
    const t = state.rec.kbd ? $('rec-input').innerText.trim() : '';
    if (t.length > 40 && !confirm('לבטל ולמחוק את מה שכתבת?')) return;
    stopRecording(true);
  };
  $('btn-settings').onclick = openSettings;
  $('btn-review').onclick = openReview;
  $('tab-notes').onclick = () => { state.tab = 'notes'; renderHome(); };
  $('tab-tasks').onclick = () => { state.tab = 'tasks'; renderHome(); };
  $('tab-rem').onclick = () => { state.tab = 'rem'; renderHome(); };
  $('btn-rem-back').onclick = async () => { remEdit = null; await renderHome(); show('home'); };
  $('btn-rem-save').onclick = saveReminder;
  $('btn-snooze-back').onclick = async () => { await renderHome(); show('home'); };
  $('btn-snooze-now').onclick = () => openReview();
  $('btn-snooze-save').onclick = async () => {
    const [y, mo, da] = $('snooze-date').value.split('-').map(Number); const [h, mi] = $('snooze-time').value.split(':').map(Number);
    const at = new Date(y, mo - 1, da, h, mi, 0, 0);
    if (isNaN(at) || at.getTime() < Date.now()) { toast('המועד שבחרת כבר עבר'); return; }
    await snoozeReview(at.getTime(), false); await renderHome(); show('home');
  };
  $('btn-rem-delete').onclick = async () => { if (!remEdit) return; await deleteReminder(remEdit); remEdit = null; toast('התזכורת נמחקה'); await renderHome(); show('home'); };
  $('btn-rem-sound').onclick = openNotifSettings;
  $('btn-notif-settings').onclick = openNotifSettings;
  $('btn-tz-login').onclick = async () => {
    const em = $('tz-email').value.trim(), pw = $('tz-pass').value;
    if (!em || !pw) { toast('צריך אימייל וסיסמה'); return; }
    try { await tzLogin(em, pw); $('tz-pass').value = ''; await renderTzStatus(); toast('מחובר לצלול'); processPending(); }
    catch (e) { $('tz-status').textContent = e.message; }
  };
  $('btn-tz-logout').onclick = async () => { await setPref('tzAuth', ''); renderTzStatus(); };
  $('btn-note-back').onclick = async () => { await renderHome(); show('home'); };
  $('btn-note-edit').onclick = startNoteEdit;
  $('btn-note-save').onclick = saveNote;
  $('btn-note-cancel').onclick = () => { nt.editing = false; renderNote(); };
  $('btn-note-delete').onclick = deleteNote;
  $('btn-note-obsidian').onclick = () => openObsidian(nt.e.path);
  $('btn-review-back').onclick = async () => { await renderHome(); show('home'); };
  $('btn-review-done').onclick = finishReview;
  $('btn-settings-back').onclick = async () => { await renderHome(); show('home'); };
  $('btn-draft-back').onclick = async () => { await saveDraft(collectDraft()).catch(() => { }); await renderHome(); show('home'); };
  $('draft-kind').onchange = () => { updateDestFields(); fillDestOptions(); };
  $('btn-tag-add').onclick = () => {
    const v = $('tag-input').value.trim().replace(/^#/, '').replace(/\s+/g, '-');
    if (v && !state.current.proposal.tags.includes(v)) state.current.proposal.tags.push(v);
    $('tag-input').value = ''; renderTags();
  };
  $('btn-keep').onclick = async () => { await saveDraft(collectDraft()); toast('נשמר במגירה'); await renderHome(); show('home'); };
  $('btn-delete').onclick = async () => {
    if (!confirm('למחוק את הטיוטה?')) return;
    await deleteDraft(state.current); toast('נמחק'); await renderHome(); show('home');
  };
  $('btn-approve').onclick = async () => {
    const d = collectDraft();
    $('btn-approve').disabled = true;
    try {
      const path = await approve(d);
      if (path) {
        await deleteDraft(d);
        await renderHome(); show('home');
        toast('נכנס לכספת: ' + path.replace(/\.md$/, ''), 3500);
      }
    } catch (e) { toast('שגיאה בכתיבה לכספת: ' + e.message, 4500); }
    $('btn-approve').disabled = false;
  };
  $('btn-pick-vault').onclick = async () => {
    try { const r = await Vault.pickFolder(); state.vaultName = r.name; $('vault-name').textContent = r.name; toast('הכספת נבחרה'); }
    catch (e) { if (e.message !== 'cancelled') toast('לא נבחרה תיקייה: ' + e.message); }
  };
  $('btn-save-key').onclick = async () => { state.apiKey = $('api-key').value.trim(); await setPref('apiKey', state.apiKey); $('key-status').textContent = 'נשמר'; };
  $('btn-test-key').onclick = testKey;
  $('btn-dict-add').onclick = async () => {
    const w = $('dict-wrong').value.trim(), r = $('dict-right').value.trim();
    if (!w || !r) return;
    const dict = await readJSON('dictionary'); dict.push({ wrong: w, right: r, count: 99, manual: true });
    await writeJSON('dictionary', dict); $('dict-wrong').value = ''; $('dict-right').value = ''; renderDictionary();
  };
  $('speech-mode').onchange = async () => { await setPref('inputMode', $('speech-mode').value); };
  $('model').onchange = async () => { state.model = $('model').value; await setPref('model', state.model); };

  try {
  AppP.addListener('appUrlOpen', (e) => handleUrl(e.url));
  AppP.addListener('backButton', async () => {
    const active = document.querySelector('.screen.active')?.id;
    if (active === 'recording') {
      // "חזרה" עם טקסט כתוב שומרת אותו (לא מוחקת); בלי טקסט — ביטול
      const hasText = state.rec.kbd && $('rec-input').innerText.trim();
      return stopRecording(!hasText);
    }
    if (active === 'pad') { if (!$('pad-sheet').classList.contains('hidden')) { closeSheet(); renderPad(); return; } return AppP.exitApp(); }
    if (active === 'home') { if (padEnabled()) return openPad(); return AppP.exitApp(); }
    if (active === 'draft') { await saveDraft(collectDraft()).catch(() => { }); }
    if (active === 'review') { await renderHome(); show('home'); return; }
    if (active === 'note' && nt.editing) { nt.editing = false; renderNote(); return; }
    await renderHome(); show('home');
  });
  try { Notif.addListener('localNotificationActionPerformed', (ev) => { if (ev?.notification?.extra?.action === 'review') onReviewNotif(ev.actionId); }); } catch { }
  AppP.addListener('resume', () => { const a = document.querySelector('.screen.active')?.id; if (a === 'home') renderHome(); if (a === 'pad' && $('pad-sheet').classList.contains('hidden')) renderPad(); processPending(); });
  } catch (e) { showError('אירועי מערכת', e); }
}

function handleUrl(url) {
  if (!url) return;
  if (url.startsWith('machberet://record')) { state.fromWidget = true; state.recPad = null; startRecording(); }
  else if (url.startsWith('machberet://pad') || url.startsWith('machberet://drawer')) { openPad(); }
  else if (url.startsWith('machberet://home')) { state.homeFromWidget = true; renderHome(); show('home'); }
}

function showError(where, e) {
  const hint = $('setup-hint');
  hint.classList.remove('hidden');
  hint.textContent = `תקלה (${where}): ${e && e.message ? e.message : e}`;
}

function withTimeout(p, ms, label) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('לא הגיבה תשובה: ' + label)), ms))]);
}

async function init() {
  // הפנקס מופיע מיד (מהמטמון), לפני כל שאר האתחול
  try { if (localStorage.getItem('mb_padHome') !== 'off' && document.querySelector('.screen.active')?.id === 'home') { state.padHome = 'on'; show('pad'); renderPad().catch(() => { }); } } catch { }
  // קודם מחברים את הכפתורים — כדי שהממשק יגיב גם אם משהו אחר נתקע
  try { wire(); } catch (e) { showError('חיבור כפתורים', e); }
  $('drawer-empty').classList.remove('hidden');
  try {
    state.apiKey = (await withTimeout(getPref('apiKey'), 4000, 'הגדרות')) || '';
    state.model = (await withTimeout(getPref('model'), 4000, 'הגדרות')) || 'claude-sonnet-5-5';
  } catch (e) { showError('הגדרות', e); }
  try { const info = await withTimeout(AppP.getInfo(), 3000, 'גרסה'); $('version').textContent = 'גרסה ' + info.version + ' · ממשק ' + WEB_VERSION + ' (' + (window.MACHBERET_SOURCE || '') + ')'; } catch { }
  try { await withTimeout(setupSpeechListeners(), 4000, 'מיקרופון'); } catch (e) { showError('מיקרופון', e); }
  try {
    if (await vaultReady()) {
      await withTimeout(migrateFromVault(), 15000, 'העברה');
      const n = await withTimeout(moveMisplacedIdeas(), 15000, 'העברה');
      if (n) toast(n === 1 ? 'הערה אחת הועברה מהגינה לזמני' : `${n} הערות הועברו מהגינה לזמני`, 4000);
    }
  } catch { }
  try { state.padHome = (await getPref('padHome')) || 'on'; localStorage.setItem('mb_padHome', state.padHome); } catch { state.padHome = 'on'; }
  try { await withTimeout(renderHome(), 8000, 'מסך הבית'); } catch (e) { showError('מסך הבית', e); }
  $('btn-to-pad').classList.toggle('hidden', !padEnabled());
  // אם בינתיים נפתחה הקלטה מהווידג'ט (או מסך אחר) — לא לדרוס אותה בפנקס
  if (padEnabled()) { if (document.querySelector('.screen.active')?.id === 'home' && !state.homeFromWidget) { show('pad'); renderPad().catch(e => showError('פנקס', e)); } }
  else if (document.querySelector('.screen.active')?.id === 'pad') show('home');
  setupReminders().catch(() => { });
  processPending();
  try { const l = await withTimeout(AppP.getLaunchUrl(), 3000, 'קישור'); if (l && l.url) handleUrl(l.url); } catch { }
}
window.addEventListener('error', (e) => showError('כללי', e.error || e.message));
window.addEventListener('unhandledrejection', (e) => showError('כללי', e.reason));

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
