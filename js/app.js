// app.js — Main entry point
import * as store from './store.js';
import { searchCommonFoods, searchFoodsFromAPI, lookupBarcode, debounce, getCommonFood, normalizeFoodKey, findLowerSodiumSwap, partitionByMatch } from './api.js';
import * as ui from './ui.js';
import * as fb from './firebase.js';
import * as opp from './opportunity.js';
import { buildCompareContext, getComparison } from './compare.js';
import * as glu from './glucose.js';
import * as gdmUi from './gdm-ui.js';
import { initSW } from './sw-manager.js';
import * as usage from './usage.js';
import { initGestures } from './gestures.js';
import { initErrorLog, logError, setErrorSink, flushErrors } from './errorlog.js';
import { isSearchable } from './text-key.js';
import { lookupFoodText, lookupFoodPhoto, findCachedAnswers, fillMissingNutrients, missingNutrients, AiLookupError, MAX_HINT as AI_MAX_HINT } from './ai-lookup.js';

// Always-on error log (no personal data) + opt-in usage recording. The Firestore
// writes are injected so these modules stay import-light and testable.
initErrorLog();
setErrorSink(fb.pushErrors);
usage.setUsageSink(fb.pushUsageDay);
// A failed localStorage write means a change was not saved — say so, once per burst.
let lastStorageWarn = 0;
store.setStorageErrorHandler((e) => {
  logError('storage write', e);
  if (Date.now() - lastStorageWarn < 10000) return;
  lastStorageWarn = Date.now();
  showToast('Storage is full — that change was not saved');
});

let currentDate = ui.todayStr();
let currentView = 'daily'; // daily | trends | goals (the "You" tab)
let activeCameraStream = null; // track live camera so closeModal can stop it
let activeScanTimer = null; // barcode poll loop — cleared alongside the camera
let activeScanVideo = null; // <video> preview element — paused/detached on stop
let currentUser = null; // tracked separately from button rendering

// Names the screen currently in the sheet (#modal-body) for gesture instrumentation
// (js/gestures.js). Cheap attribute write; harmless when recording is off.
function setModalSurface(name) {
  try { ui.$('#modal-body').setAttribute('data-usage-surface', name); } catch { /* ignore */ }
}

// ── Init ──

document.addEventListener('DOMContentLoaded', () => {
  // Deduplicate favorites that accumulated from the add-without-check bug
  store.replaceFavorites(store.getFavorites());
  initTheme();
  usage.initUsage();
  initGestures();
  initSW(ui.$);
  if (store.isUnderage()) {
    renderAgeGate();
    return;
  }
  render();
  bindNav();
  initAuth();
});

// ── Theme ──

function initTheme() {
  // pulse-theme.js already applies the theme before paint.
  // This is a no-op kept for structural symmetry.
}

function getCurrentTheme() {
  const root = document.documentElement;
  if (root.classList.contains('light')) return 'light';
  if (root.classList.contains('dark')) return 'dark';
  return 'auto';
}

function setTheme(theme) {
  if (window.Pulse) {
    window.Pulse.applyTheme(theme);
  } else {
    const root = document.documentElement;
    root.classList.remove('dark', 'light');
    if (theme !== 'auto') {
      root.classList.add(theme);
      localStorage.setItem('mt_theme', theme);
    } else {
      localStorage.removeItem('mt_theme');
    }
  }
}

// ── Auth ──

function initAuth() {
  renderProfileButton();
  fb.onUserChange(async user => {
    currentUser = user;
    renderProfileButton();
    if (user) {
      // A different account used this device last: erase its data before syncing.
      if (store.claimLocalData(user.uid)) render();
      showToast('Signed in — syncing...');
      await fb.pullFromCloud(store);
      render();
      showToast('Synced');
      // Push anything buffered while signed out (after the pull, so the synced
      // usageEnabled flag is already known).
      usage.flushUsage();
      flushErrors();
    }
  });
}

function renderProfileButton() {
  const btn = ui.$('#btn-profile');
  if (!btn) return;
  if (currentUser) {
    const name = currentUser.displayName?.split(' ')[0] || 'Account';
    // Show single initial in the round button, full name on screen reader
    btn.textContent = name.charAt(0).toUpperCase();
    btn.setAttribute('aria-label', name);
  } else {
    btn.textContent = '';
    btn.appendChild(ui.svgIcon('i-user', 18));
    btn.setAttribute('aria-label', 'Sign in');
  }
  btn.onclick = openProfileSheet;
}

function openProfileSheet() {
  const modal = ui.$('#modal');
  const modalBody = ui.$('#modal-body');
  modalBody.innerHTML = '';
  setModalSurface('profile-sheet');

  const sheet = ui.el('div', { className: 'profile-sheet' });

  // Theme row — use Pulse.renderThemeToggle if available, fall back to inline
  const themeRow = ui.el('div', { className: 'profile-sheet-row' }, [
    ui.el('span', { className: 'label', textContent: 'Theme' }),
  ]);
  const themeContainer = ui.el('div');
  if (window.Pulse) {
    window.Pulse.renderThemeToggle(themeContainer);
  } else {
    const current = getCurrentTheme();
    const toggleGroup = ui.el('div', { className: 'toggle-group' });
    ['light', 'dark', 'auto'].forEach(opt => {
      const btn = ui.el('button', {
        className: `toggle-btn${current === opt ? ' active' : ''}`,
        textContent: opt[0].toUpperCase() + opt.slice(1),
        onClick: () => { setTheme(opt); openProfileSheet(); },
      });
      toggleGroup.appendChild(btn);
    });
    themeContainer.appendChild(toggleGroup);
  }
  themeRow.appendChild(themeContainer);
  sheet.appendChild(themeRow);

  // Accent picker row
  const accentRow = ui.el('div', { className: 'sheet-row sheet-row--block' }, [
    ui.el('div', { className: 'sheet-row__label', textContent: 'ACCENT' }),
  ]);
  const accentContainer = ui.el('div', { className: 'accent-picker' });
  if (window.Pulse) {
    window.Pulse.renderAccentPicker(accentContainer);
  }
  accentRow.appendChild(accentContainer);
  sheet.appendChild(accentRow);

  // Account row
  if (currentUser) {
    sheet.appendChild(ui.el('div', { className: 'profile-sheet-row' }, [
      ui.el('span', { className: 'label', textContent: 'Account' }),
      ui.el('span', { className: 'value', textContent: currentUser.email || currentUser.displayName || 'Signed in' }),
    ]));
    sheet.appendChild(ui.el('button', {
      className: 'btn-secondary',
      textContent: 'Sign out',
      onClick: async () => {
        await fb.signOutUser();
        showToast('Signed out');
        closeModal();
      },
    }));
    sheet.appendChild(ui.el('button', {
      className: 'profile-sheet__delete', type: 'button',
      textContent: 'Delete account',
      onClick: openDeleteAccountSheet,
    }));
  } else {
    sheet.appendChild(ui.el('div', { className: 'profile-sheet-row' }, [
      ui.el('span', { className: 'label', textContent: 'Account' }),
      ui.el('span', { className: 'value', textContent: 'Sync across devices' }),
    ]));
    sheet.appendChild(ui.el('button', {
      className: 'btn-primary',
      textContent: 'Sign in with Google',
      onClick: async () => {
        try {
          await fb.signInWithGoogle();
          closeModal();
        } catch (e) {
          showToast('Sign in failed: ' + (e.code || e.message || 'unknown error'));
        }
      },
    }));
  }

  modalBody.appendChild(ui.el('h2', { textContent: 'Profile' }));
  modalBody.appendChild(sheet);
  modal.classList.add('open');
  ui.$('#modal-close').onclick = closeModal;
  modal.onclick = (e) => { if (e.target === modal) closeModal(); };
}

// Account deletion: says exactly what goes, then a fresh Google sign-in confirms it.
function openDeleteAccountSheet() {
  const modalBody = ui.$('#modal-body');
  modalBody.innerHTML = '';
  setModalSurface('delete-account');
  const status = ui.el('p', { className: 'delete-account__status', role: 'status' });
  const cancelBtn = ui.el('button', { className: 'btn-secondary', type: 'button', textContent: 'Keep my account', onClick: closeModal });
  const deleteBtn = ui.el('button', {
    className: 'btn-danger', type: 'button', textContent: 'Delete everything',
    onClick: async () => {
      deleteBtn.disabled = cancelBtn.disabled = true;
      status.textContent = 'Confirm with Google to finish\u2026';
      try {
        await fb.deleteAccount();
        store.wipeLocalData();
        modalBody.replaceChildren(
          ui.el('h2', { textContent: 'Account deleted' }),
          ui.el('p', { className: 'delete-account__body', textContent: 'Your account and everything in it have been erased, here and on our server.' }),
          ui.el('button', { className: 'btn-primary', type: 'button', textContent: 'Done', onClick: () => location.reload() }),
        );
        ui.$('#modal-close').onclick = () => location.reload();
        ui.$('#modal').onclick = null;
      } catch (e) {
        status.textContent = e.message;
        deleteBtn.disabled = cancelBtn.disabled = false;
      }
    },
  });
  modalBody.appendChild(ui.el('h2', { textContent: 'Delete your account?' }));
  modalBody.appendChild(ui.el('div', { className: 'delete-account' }, [
    ui.el('p', { className: 'delete-account__body', textContent: 'This permanently erases your food log, weight, blood sugar readings, saved foods and meals, goals and profile, on this device and on our server. It can\u2019t be undone.' }),
    ...(store.getGlucoseReadings().length ? [ui.el('p', { className: 'delete-account__body', textContent: 'Want to keep your blood sugar log? Export it from Trends first.' })] : []),
    ui.el('p', { className: 'delete-account__body', textContent: 'You\u2019ll sign in with Google once more to confirm it\u2019s you.' }),
    deleteBtn, cancelBtn, status,
  ]));
}

function bindNav() {
  // btn-prev and btn-next are rendered dynamically inside the hero card —
  // use event delegation on .app so the handlers survive re-renders.
  ui.$('.app').addEventListener('click', (e) => {
    const prev = e.target.closest('#btn-prev');
    const next = e.target.closest('#btn-next');
    if (prev) {
      currentDate = ui.shiftDate(currentDate, -1);
      usage.track('date_nav', { dir: 'prev' });
      render();
    } else if (next && !next.disabled) {
      currentDate = ui.shiftDate(currentDate, 1);
      usage.track('date_nav', { dir: 'next' });
      render();
    }
  });
  ui.$('#btn-today').addEventListener('click', () => {
    currentDate = ui.todayStr();
    usage.track('date_nav', { dir: 'today' });
    render();
  });
  ui.$('#nav-daily').addEventListener('click', () => switchView('daily'));
  ui.$('#nav-goals').addEventListener('click', () => switchView('goals'));
  ui.$('#nav-trends').addEventListener('click', () => switchView('trends'));
  // Persistent Log button: straight into the meal for this time of day; the sheet shows a switcher.
  ui.$('#btn-log').addEventListener('click', () => openAddFoodModal(mealForNow(), { from: 'log-btn', switchable: true }));
}

function switchView(view) {
  if (view !== currentView) usage.track('tab', { to: view });
  currentView = view;
  ui.$$('.nav-btn').forEach(b => b.classList.toggle('active', b.id === `nav-${view}`));
  render();
}

// ── Age Gate ──

function renderAgeGate() {
  ui.$('.app').innerHTML = '';
  ui.$('.bottom-nav').style.display = 'none';
  ui.$('#btn-log').style.display = 'none';

  const gate = ui.el('div', { className: 'age-gate' }, [
    ui.el('h1', { textContent: 'Meal Tracker' }),
    ui.el('p', { textContent: 'This app is designed for adults 20 and older. It is not intended for use by children or teenagers.' }),
    ui.el('p', { className: 'age-gate-sub', textContent: 'If you believe this is an error, update your birth year in your profile.' }),
  ]);
  ui.$('.app').appendChild(gate);
}

// ── Render ──

function render() {
  const today = ui.todayStr();
  const isToday = currentDate === today;

  // Date nav — title is compact date (no year), eyebrow is day-of-week or "TODAY"
  const dateObj = new Date(currentDate + 'T12:00:00');
  const dayName = dateObj.toLocaleDateString('en-US', { weekday: 'long' }).toUpperCase();

  const titleEl = ui.$('#date-display');
  const eyebrowEl = ui.$('#date-eyebrow');
  const onDaily = currentView === 'daily';
  if (titleEl) {
    if (currentView === 'trends') {
      titleEl.textContent = 'Trends';
      if (eyebrowEl) eyebrowEl.textContent = 'LAST 7 DAYS';
    } else if (currentView === 'goals') {
      titleEl.textContent = 'You';
      if (eyebrowEl) eyebrowEl.textContent = 'GOALS & SETTINGS';
    } else {
      // Title is "Today" or the compact date (no year); eyebrow is the day name.
      titleEl.textContent = isToday
        ? 'Today'
        : dateObj.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      if (eyebrowEl) eyebrowEl.textContent = dayName;
    }
  }
  // Day arrows only make sense on Daily.
  ui.$$('.date-nav__arrow').forEach(b => b.classList.toggle('hidden', !onDaily));

  // "TODAY" button hides when on today
  const todayBtn = ui.$('#btn-today');
  if (todayBtn) todayBtn.classList.toggle('hidden', isToday || !onDaily);

  // Streak pill — show when streak > 0
  const streakPill = ui.$('#streak-pill');
  if (streakPill) {
    const streak = store.getStreak();
    // Off today the TODAY button takes this slot, so the header never crowds.
    const show = streak > 0 && (isToday || !onDaily);
    streakPill.classList.toggle('hidden', !show);
    const boldEl = streakPill.querySelector('b');
    if (boldEl) boldEl.textContent = streak;
  }

  if (currentView === 'daily') renderDaily();
  else if (currentView === 'goals') renderGoals();
  else if (currentView === 'trends') renderTrends();

  const nextBtn = ui.$('#btn-next');
  if (nextBtn) nextBtn.disabled = currentDate >= today;
}

// ── Daily View ──

function renderDaily() {
  const container = ui.$('#view-content');
  container.innerHTML = '';
  container.setAttribute('data-usage-surface', 'daily');

  const goals  = store.getGoals();
  const totals = store.getDayTotals(currentDate);
  const day    = store.getDay(currentDate);

  // Compact hero: ring + headline macros + carbs/fat footer. (The weekly
  // opportunity statement lives on Trends.)
  const nursing = !!goals.nursing;
  const addWater = () => {
    store.addGlass(currentDate);
    fb.pushDay(currentDate, store.getDay(currentDate));
    render();
  };
  container.appendChild(ui.renderDailySummary(totals, goals, { water: day.water || 0, onAddWater: addWater }));

  // GDM mode: today's readings + "+ Reading" right under the hero.
  const gdm = !nursing && !!goals.gdm;
  const gdmCtx = gdm ? gdmState() : null;
  if (gdm) {
    container.appendChild(gdmUi.renderGlucoseStrip(gdmCtx.timed(store.getGlucoseForDate(currentDate)), gdmCtx.targets, {
      onAdd: () => openReadingSheet(),
      onOpen: (r) => openReadingSheet(r),
      showGuidance: currentDate === ui.todayStr(),
    }));
    if (!store.hasCarbBudgets() && !goals.carbNoteHidden && currentDate === ui.todayStr()) {
      container.appendChild(gdmUi.renderCarbSetupNote({
        onEnter: () => {
          switchView('goals');
          ui.$('[data-usage-section="goals-gdm"]')?.scrollIntoView({ block: 'start' });
        },
        onHide: () => {
          const updated = { ...store.getGoals(), carbNoteHidden: true };
          store.saveGoals(updated);
          fb.pushGoals(updated);
          render();
        },
      }));
    }
  }

  if (nursing) {
    const logged = Object.values(day.meals || {}).some(arr => arr && arr.length > 0);
    const note = ui.getFloorNote(totals, goals, { isToday: currentDate === ui.todayStr(), hour: new Date().getHours(), logged });
    if (note) container.appendChild(ui.renderFloorNote(note));
  }

  // Meals
  const favorites = store.getFavorites();
  const mealCallbacks = {
    onAdd:        (mealType, from) => openAddFoodModal(mealType, { from: from || 'meal-card' }),
    onRemove:     (mealType, foodId) => {
      usage.track('food_remove', { mealType, from: 'card' });
      store.removeFoodFromMeal(currentDate, mealType, foodId);
      fb.pushDay(currentDate, store.getDay(currentDate));
      render();
    },
    onToggleFav:  (food, adding, mealType) => {
      usage.track('fav', { on: !!adding });
      if (adding) {
        store.addFavorite({ ...usage.stripUsageFields(food), mealType });
        showToast('Added to favorites');
      } else {
        const fav = store.getFavorites().find(f => f.name === food.name);
        if (fav) store.removeFavorite(fav.favId);
        showToast('Removed from favorites');
      }
      fb.pushFavorites(store.getFavorites());
    },
    onFoodClick:  (mealType, food) => openFoodDetailsModal(mealType, food),
    onSaveMeal:   (mealType) => openSaveMealModal(mealType),
  };

  for (const mealType of ['breakfast', 'lunch', 'dinner', 'snacks']) {
    const enrichedFoods = day.meals[mealType].map(food => {
      const commonFood = getCommonFood(food.name);
      return commonFood ? { ...commonFood, ...food } : food;
    });
    let gdmMeal = null;
    if (gdm) {
      const pair = gdmCtx.pairs.find(p => p.date === currentDate && p.mealType === mealType);
      gdmMeal = {
        budget: store.getMealCarbTarget(mealType),
        reading: pair ? { value: pair.reading.value, high: pair.high, low: pair.low, off: pair.status === 'off', raw: pair.reading } : null,
        onReading: (r) => openReadingSheet(r.raw),
      };
    }
    container.appendChild(ui.renderMealSection(mealType, enrichedFoods, mealCallbacks, favorites, { showCaffeine: nursing, gdm: gdmMeal }));
  }

  // Quiet row under the meals: water chip | scan. (Log is the persistent button by the nav.)
  const waterChip = ui.renderWaterChip(store.getWater(currentDate), {
    goalText: nursing ? `/${goals.waterGoal > 0 ? goals.waterGoal : 12} cups` : undefined,
    onAdd: addWater,
    onSet: (count) => {
      store.setWater(currentDate, count);
      fb.pushDay(currentDate, store.getDay(currentDate));
      render();
    },
  });

  const scanBtn = ui.el('button', {
    className: 'action-btn',
    type: 'button',
    onClick: () => openBarcodeScanner(null),  // no meal preselected — scanner picks up from here
  });
  // SVG scan icon
  const scanSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  scanSvg.setAttribute('width', '16'); scanSvg.setAttribute('height', '16');
  const scanUse = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  scanUse.setAttribute('href', '#i-scan');
  scanSvg.appendChild(scanUse);
  const scanIconEl = ui.el('span', { className: 'ico ico--accent' });
  scanIconEl.appendChild(scanSvg);
  scanBtn.appendChild(scanIconEl);
  scanBtn.appendChild(document.createTextNode(' Scan'));

  const actionRow = ui.el('div', { className: 'action-row', 'data-usage-section': 'action-row' }, [waterChip, scanBtn]);
  container.appendChild(actionRow);
}

// ── GDM: blood sugar readings ──

// Every after-meal reading paired with its meal, and what each food has taught
// so far. Recomputed per render (a few hundred readings at most).
function gdmState() {
  const targets = store.getGlucoseTargets();
  const pairs = glu.pairAll(store.getGlucoseReadings(), store.getDay, targets);
  // Every reading a view colours or counts goes through `timed` first, so one taken
  // away from her test time is never shown as in range.
  const timed = (readings) => readings.map(r => glu.timeReading(r, store.getDay, targets));
  return { targets, pairs, timed, learned: glu.learnFoods(pairs) };
}

function isGdmMode(goals = store.getGoals()) {
  return !!goals.gdm && !goals.nursing;
}

// Trends lead for GDM: the food that most reliably runs high (beside one that
// stayed in range), else the one that most reliably keeps her in range. Null until a food
// has enough paired meals — the regular weekly opportunity shows instead.
function gdmOpportunity({ learned, targets }) {
  const groups = glu.groupLearned(learned);
  const mealWord = (m) => (m === 'snacks' ? 'snack' : m);
  const top = groups.high[0];
  if (top) {
    const other = glu.findComparison(top, top.mainMeal, learned);
    return {
      tone: 'warn',
      eyebrow: `BIGGEST SPIKE \u00B7 AFTER ${mealWord(top.mainMeal).toUpperCase()}`,
      headline: `${top.name} has run high for you`,
      sub: `Over ${targets.postMeal} after ${top.high} of ${top.n} meals (avg ${top.avg}).`
        + (other ? ` ${other.name}: in range after ${other.inRange} of ${other.n} (avg ${other.avg}).` : ''),
      series: null,
    };
  }
  const best = groups.good[0];
  if (best) {
    return {
      tone: 'good',
      eyebrow: `STAYED IN RANGE \u00B7 AFTER ${mealWord(best.mainMeal).toUpperCase()}`,
      headline: `${best.name} has stayed in range for you`,
      sub: `Under ${targets.postMeal} after ${best.inRange} of ${best.n} meals (avg ${best.avg}).`,
      series: null,
    };
  }
  return null;
}

// ── Care-team report ──
// A printable page (Print \u2192 Save as PDF on iPhone) plus a CSV, over the last
// 7 / 14 / 28 days. Foods are named so a dietitian can see what was eaten.
function buildReportData(days) {
  const { targets, pairs, learned, timed } = gdmState();
  const since = Date.now() - days * 864e5;
  const recent = timed(glu.readingsSince(store.getGlucoseReadings(), since));
  const patterns = [...glu.groupLearned(learned).high, ...glu.groupLearned(learned).good].map(r => ({
    name: r.name, meal: r.mainMeal === 'snacks' ? 'snack' : r.mainMeal, n: r.n, high: r.high, low: r.low, avg: r.avg, verdict: r.verdict,
  }));
  const pairByReading = new Map(pairs.map(p => [p.reading.id, p]));
  const rows = [];
  const csv = [];
  const today = ui.todayStr();
  for (let i = days - 1; i >= 0; i--) {
    const date = ui.shiftDate(today, -i);
    const dayReadings = recent.filter(r => glu.dateKeyForTs(r.ts) === date);
    const day = store.getDay(date);
    const label = gdmUi.fmtDateKey(date);
    for (const r of dayReadings.filter(x => x.type === 'fasting')) {
      const high = glu.isHigh(r, targets);
      const low = glu.isLow(r);
      rows.push({ date: label, when: `Fasting \u00B7 ${gdmUi.fmtTime(r.ts)}`, foods: '', carbs: '', reading: `${r.value}${high ? ' \u25B2' : low ? ' \u25BC' : ''}`, high, low, fasting: true });
      csv.push([date, 'fasting', gdmUi.fmtTime(r.ts), '', '', r.value, '', high ? 'yes' : 'no', low ? 'yes' : 'no', '']);
    }
    for (const mealType of ['breakfast', 'lunch', 'dinner', 'snacks']) {
      const foods = (day.meals && day.meals[mealType]) || [];
      const ofMeal = dayReadings.filter(r => glu.mealTypeForReading(r.type) === mealType);
      const reading = ofMeal.find(r => pairByReading.has(r.id)) || ofMeal[0];
      if (!foods.length && !reading) continue;
      const eaten = glu.mealTime(foods);
      const carbs = Math.round(foods.reduce((s, f) => s + (f.carbs || 0) * (f.servings || 1), 0));
      const names = foods.map(f => (f.servings && f.servings !== 1 ? `${f.name} \u00D7${f.servings}` : f.name)).join(', ');
      const mealName = ui.capitalize(mealType === 'snacks' ? 'snack' : mealType);
      // One row for the meal, then one for each further reading after it: a second
      // test (or a low) must not go missing from what her care team sees.
      const extra = ofMeal.filter(r => r !== reading).sort((a, b) => a.ts - b.ts);
      [reading, ...extra].forEach((r, i) => {
        const status = r ? glu.statusOf(r, targets) : '';
        const mark = { high: ' \u25B2', low: ' \u25BC' }[status] || '';
        const after = r && r.minutesAfter != null ? ` \u00B7 ${r.minutesAfter} m${r.offTime ? '*' : ''}` : '';
        rows.push({
          date: label,
          when: i ? `${mealName} \u00B7 tested ${gdmUi.fmtTime(r.ts)}` : `${mealName}${eaten ? ` \u00B7 ${gdmUi.fmtTime(eaten)}` : ''}`,
          foods: i ? 'Another reading' : names || '\u2014',
          carbs: !i && foods.length ? `${carbs} g` : '',
          reading: r ? `${r.value}${mark}${after}` : '\u2014',
          high: status === 'high',
          low: status === 'low',
        });
        csv.push([date, mealType, i ? gdmUi.fmtTime(r.ts) : eaten ? gdmUi.fmtTime(eaten) : '', i ? '' : names, !i && foods.length ? carbs : '',
          r ? r.value : '', r?.minutesAfter ?? '',
          !r || status === 'off' ? '' : status === 'high' ? 'yes' : 'no', r ? (status === 'low' ? 'yes' : 'no') : '',
          r?.minutesAfter != null ? (r.offTime ? 'no' : 'yes') : '']);
      });
    }
  }
  const user = fb.getCurrentUser();
  return {
    name: user && user.displayName ? user.displayName : '',
    from: gdmUi.fmtDateKey(ui.shiftDate(today, -(days - 1))),
    to: gdmUi.fmtDateKey(today),
    targets,
    summary: glu.summarize(recent, targets),
    patterns,
    rows,
    csv,
  };
}

function openCareReport(days = 14) {
  closeModal();
  document.querySelector('.care-report')?.remove();
  usage.track('glucose_export', { days });
  const data = buildReportData(days);
  const close = () => { overlay.remove(); document.body.classList.remove('report-open'); };
  const rangeBtns = [7, 14, 28].map(d => ui.el('button', {
    className: `toggle-btn${d === days ? ' active' : ''}`, type: 'button', textContent: `${d} days`,
    onClick: () => openCareReport(d),
  }));
  const downloadCsv = async () => {
    const name = `blood-sugar-${ui.todayStr()}.csv`;
    const blob = new Blob([gdmUi.reportCsv(data)], { type: 'text/csv' });
    const file = typeof File === 'function' ? new File([blob], name, { type: 'text/csv' }) : null;
    try {
      if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Blood sugar & meals' });
        return;
      }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    const url = URL.createObjectURL(blob);
    const a = ui.el('a', { href: url, download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const overlay = ui.el('div', { className: 'care-report', 'data-usage-section': 'care-report' }, [
    ui.el('div', { className: 'care-report__bar' }, [
      ui.el('button', { className: 'btn-secondary', type: 'button', textContent: 'Close', onClick: close }),
      ui.el('div', { className: 'toggle-group' }, rangeBtns),
      ui.el('div', { className: 'care-report__actions' }, [
        ui.el('button', { className: 'btn-secondary', type: 'button', textContent: 'CSV', onClick: downloadCsv }),
        ui.el('button', { className: 'btn-primary', type: 'button', textContent: 'Print / PDF', onClick: () => window.print() }),
      ]),
    ]),
    gdmUi.renderReport(data),
  ]);
  document.body.appendChild(overlay);
  document.body.classList.add('report-open');
}

// Add (no argument) or edit a reading. Shows the target verdict and the meal it
// will count toward as she types, so the pairing is never a black box.
function openReadingSheet(existing = null) {
  const modal = ui.$('#modal');
  const modalBody = ui.$('#modal-body');
  modalBody.innerHTML = '';
  setModalSurface('glucose-reading');
  const targets = store.getGlucoseTargets();
  const date = existing ? glu.dateKeyForTs(existing.ts) : currentDate;
  const isToday = date === ui.todayStr();
  const start = existing ? new Date(existing.ts) : new Date();
  let type = existing ? existing.type : (isToday ? glu.suggestType() : 'fasting');
  const hhmm = `${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}`;

  const valueInput = ui.el('input', {
    type: 'number', className: 'bs-value', inputmode: 'numeric', min: '20', max: '600',
    placeholder: '\u2014', 'aria-label': 'Blood sugar (mg/dL)',
    onInput: () => refresh(),
  });
  if (existing) valueInput.value = String(existing.value);
  const timeInput = ui.el('input', { type: 'time', className: 'input-search bs-time', 'aria-label': 'Time of reading', onInput: () => refresh() });
  timeInput.value = hhmm;
  const typeRow = ui.el('div', { className: 'bs-types' });
  const targetSlot = ui.el('div');
  const pairSlot = ui.el('div');
  const saveBtn = ui.el('button', { className: 'btn-primary', type: 'button', textContent: existing ? 'Save' : 'Add reading', onClick: () => save() });

  const tsNow = () => {
    const [h, m] = (timeInput.value || hhmm).split(':').map(Number);
    const [y, mo, d] = date.split('-').map(Number);
    return new Date(y, mo - 1, d, h, m).getTime();
  };
  const value = () => {
    const v = Math.round(parseFloat(valueInput.value));
    return v >= 20 && v <= 600 ? v : null;
  };

  function save({ quiet = false } = {}) {
    const v = value();
    if (!v) { valueInput.focus(); return false; }
    if (existing) store.removeGlucoseReading(existing.id);
    existing = store.addGlucoseReading({ value: v, type, ts: tsNow(), note: existing?.note || '' });
    fb.pushGlucose(store.getGlucoseReadings());
    usage.track('glucose_add', { type });
    if (!quiet) {
      closeModal();
      render();
      showToast(glu.isInRange(glu.timeReading(existing, store.getDay, targets), targets) ? `${v} \u2014 in range` : glu.isLow(existing) ? `${v} saved \u2014 that\u2019s low` : `${v} saved`);
    }
    return true;
  }

  function renderTypes() {
    typeRow.innerHTML = '';
    for (const t of glu.GLUCOSE_TYPES) {
      typeRow.appendChild(ui.el('button', {
        className: `toggle-btn${t === type ? ' active' : ''}`, type: 'button',
        textContent: glu.typeLabel(t),
        onClick: () => { type = t; renderTypes(); refresh(); },
      }));
    }
  }

  function refresh() {
    const v = value();
    const mealType = glu.mealTypeForReading(type);
    const mealFoods = mealType ? (store.getDay(date).meals[mealType] || []) : [];
    const candidate = { type, value: v || 0, ts: tsNow() };
    const pair = mealType ? glu.pairReading(candidate, store.getDay, targets) : null;
    targetSlot.replaceChildren(gdmUi.targetLine(v, type, targets, glu.timeReading(candidate, store.getDay, targets)));
    pairSlot.replaceChildren(gdmUi.pairedMealCard({
      type, pair, mealType, mealFoods, readingTs: candidate.ts,
      // Keep the reading, then log the meal it follows.
      onSearch: () => { if (save({ quiet: true })) { render(); openAddFoodModal(mealType, { from: 'glucose-reading' }); } },
      onPhoto: () => { if (save({ quiet: true })) { render(); pickAiPhoto(mealType, ''); } },
    }));
  }

  const actions = [ui.el('button', { className: 'btn-secondary', type: 'button', textContent: 'Cancel', onClick: closeModal })];
  if (existing) {
    actions.unshift(ui.el('button', {
      className: 'btn-secondary bs-delete', type: 'button', textContent: 'Delete',
      onClick: () => {
        store.removeGlucoseReading(existing.id);
        fb.pushGlucose(store.getGlucoseReadings());
        closeModal();
        render();
        showToast('Reading deleted');
      },
    }));
  }
  actions.push(saveBtn);

  modalBody.appendChild(ui.el('h2', { textContent: existing ? 'Blood sugar reading' : 'Add blood sugar' }));
  modalBody.appendChild(ui.el('div', { className: 'bs-sheet', 'data-usage-section': 'glucose-reading' }, [
    ui.el('div', { className: 'bs-value-row' }, [valueInput, ui.el('span', { className: 'bs-unit', textContent: 'mg/dL' })]),
    targetSlot,
    typeRow,
    ui.el('div', { className: 'bs-time-row' }, [
      ui.el('label', { textContent: isToday ? 'Time' : `Time \u00B7 ${gdmUi.fmtDateKey(date)}` }),
      timeInput,
    ]),
    pairSlot,
    ui.el('div', { className: 'serving-actions' }, actions),
  ]));
  renderTypes();
  refresh();
  modal.classList.add('open');
  ui.$('#modal-close').onclick = closeModal;
  modal.onclick = (e) => { if (e.target === modal) closeModal(); };
  if (!existing) setTimeout(() => valueInput.focus(), 50);
}

// ── Goals View ──

function renderGoals() {
  const container = ui.$('#view-content');
  container.innerHTML = '';
  container.setAttribute('data-usage-surface', 'goals');

  const profile = store.getProfile();
  const goals = store.getGoals();
  const profileFilled = !!(profile.sex && profile.birthYear && profile.heightFt);

  // ── Profile Section ──
  const activityOptions = [
    ['sedentary', 'Sedentary (desk job)'],
    ['light', 'Light (1-3 days/wk)'],
    ['moderate', 'Moderate (3-5 days/wk)'],
    ['active', 'Active (6-7 days/wk)'],
    ['very_active', 'Very Active (2x/day)'],
  ];

  const saveProfile = (input) => {
    const updated = {};
    const activeSex = ui.$('.toggle-btn.active', container);
    updated.sex = activeSex ? activeSex.dataset.value : null;
    const byInput = ui.$('[data-profile="birthYear"]', container);
    updated.birthYear = byInput.value ? parseInt(byInput.value) : null;
    const ftInput = ui.$('[data-profile="heightFt"]', container);
    updated.heightFt = ftInput.value ? parseInt(ftInput.value) : null;
    const inInput = ui.$('[data-profile="heightIn"]', container);
    updated.heightIn = inInput.value ? parseInt(inInput.value) : null;
    const actInput = ui.$('[data-profile="activityLevel"]', container);
    updated.activityLevel = actInput.value;
    const profileBefore = store.getProfile();
    store.saveProfile(updated);
    fb.pushProfile(updated);
    // Usage: which profile fields actually changed (field names only, never values)
    for (const k of ['sex', 'birthYear', 'heightFt', 'heightIn', 'activityLevel']) {
      if ((profileBefore[k] ?? null) !== (updated[k] ?? null)) usage.track('goals_change', { field: k });
    }

    const weightInput = ui.$('[data-profile="weight"]', container);
    if (weightInput && weightInput.value) {
      if (parseFloat(weightInput.value) !== store.getWeight(ui.todayStr())) usage.track('goals_change', { field: 'weight' });
      store.saveWeight(ui.todayStr(), weightInput.value);
      fb.pushWeight(store.getAllWeightEntries());
    }

    if (store.isUnderage()) {
      renderAgeGate();
      return;
    }

    // Auto-apply TDEE the first time profile is fully filled in (still at defaults)
    const suggested = store.getSuggestedGoals();
    let toastMsg = 'Saved';
    if (suggested && store.goalsAreDefaults()) {
      const newGoals = { ...store.getGoals(), calories: suggested.calories, protein: suggested.protein, carbs: suggested.carbs, fat: suggested.fat };
      store.saveGoals(newGoals);
      fb.pushGoals(newGoals);
      toastMsg = 'Goals updated from TDEE';
      // Re-render so updated nutrition values appear
      renderGoals();
      showToast(toastMsg);
      return;
    }
    flashSaved(input);
  };

  const activitySelect = ui.el('select', {
    className: 'input-select',
    dataset: { profile: 'activityLevel' },
    onChange: (e) => saveProfile(e.target),
  },
    activityOptions.map(([val, label]) => {
      const opt = ui.el('option', { value: val, textContent: label });
      if (profile.activityLevel === val) opt.selected = true;
      return opt;
    })
  );

  // ── Mode: Standard · GDM · Nursing (account-level, syncs with goals) ──
  // Nursing re-reads `calories` as a floor and sets starting targets; the numbers
  // it replaced are kept so leaving it puts them back. GDM (gestational diabetes)
  // adds blood sugar readings, per-meal carb budgets and the food learning.
  // Both hide weight-loss framing. Only one can be on.
  const nursingOn = !!goals.nursing;
  const gdmOn = !nursingOn && !!goals.gdm;
  const modeNow = nursingOn ? 'nursing' : gdmOn ? 'gdm' : 'standard';
  const setMode = (mode) => {
    const current = store.getGoals();
    const was = current.nursing ? 'nursing' : current.gdm ? 'gdm' : 'standard';
    if (was === mode) return;
    const updated = store.goalsForMode(current, mode, store.estimateTDEE());
    store.saveGoals(updated);
    fb.pushGoals(updated);
    usage.track('goals_change', { field: 'mode' });
    renderGoals();
    showToast(mode === 'nursing' ? `Nursing mode on \u2014 calorie floor ${updated.calories}`
      : mode === 'gdm' ? (updated.preGdm?.calories ? `GDM mode on \u2014 calories raised to ${updated.calories}, no deficit` : 'GDM mode on \u2014 log blood sugar from Daily')
      : 'Standard mode');
  };
  const modeHints = {
    standard: 'Nursing or managing gestational diabetes? Switch modes to re-read the app for it.',
    gdm: 'Blood sugar readings, per-meal carb budgets, and patterns in your own log to share with your care team. Weight-loss goals are off. Use the calorie, carb and blood sugar numbers your care team gave you.',
    nursing: 'Calories are a floor to reach, not a limit. Water and caffeine are tracked; weight-loss goals are hidden.',
  };
  container.appendChild(ui.el('div', { className: 'usage-setting nursing-setting', 'data-usage-section': 'goals-nursing' }, [
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Mode' }),
      ui.el('div', { className: 'toggle-group usage-toggle' }, [
        ['standard', 'Standard'], ['gdm', 'GDM'], ['nursing', 'Nursing'],
      ].map(([m, label]) => ui.el('button', {
        className: `toggle-btn ${modeNow === m ? 'active' : ''}`, type: 'button', textContent: label, onClick: () => setMode(m),
      }))),
    ]),
    ui.el('p', { className: 'usage-setting__hint', textContent: modeHints[modeNow] }),
  ]));

  const currentWeight = store.getWeight(ui.todayStr());
  const profileSummary = profileFilled
    ? `${profile.sex === 'male' ? 'M' : 'F'} · ${profile.heightFt}'${profile.heightIn || 0}"${currentWeight ? ` · ${currentWeight} lbs` : ''}`
    : null;

  const profileContent = ui.el('div', { className: 'collapsible-content' }, [
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Sex' }),
      ui.el('div', { className: 'toggle-group' }, [
        ui.el('button', {
          className: `toggle-btn ${profile.sex === 'male' ? 'active' : ''}`,
          textContent: 'Male',
          dataset: { profile: 'sex', value: 'male' },
          onClick: (e) => { selectToggle(e.target); saveProfile(e.target); },
        }),
        ui.el('button', {
          className: `toggle-btn ${profile.sex === 'female' ? 'active' : ''}`,
          textContent: 'Female',
          dataset: { profile: 'sex', value: 'female' },
          onClick: (e) => { selectToggle(e.target); saveProfile(e.target); },
        }),
      ]),
    ]),
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Birth year' }),
      ui.el('input', {
        type: 'number',
        className: 'input-goal',
        value: profile.birthYear || '',
        placeholder: 'e.g. 1990',
        dataset: { profile: 'birthYear' },
        onBlur: (e) => saveProfile(e.target),
      }),
    ]),
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Height' }),
      ui.el('div', { className: 'height-inputs' }, [
        ui.el('input', {
          type: 'number',
          className: 'input-height',
          value: profile.heightFt || '',
          placeholder: 'ft',
          dataset: { profile: 'heightFt' },
          onBlur: (e) => saveProfile(e.target),
        }),
        ui.el('span', { textContent: 'ft' }),
        ui.el('input', {
          type: 'number',
          className: 'input-height',
          value: profile.heightIn || '',
          placeholder: 'in',
          dataset: { profile: 'heightIn' },
          onBlur: (e) => saveProfile(e.target),
        }),
        ui.el('span', { textContent: 'in' }),
      ]),
    ]),
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Activity' }),
      activitySelect,
    ]),
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Current weight' }),
      ui.el('div', { className: 'height-inputs' }, [
        ui.el('input', {
          type: 'number',
          className: 'input-height',
          style: 'width:72px',
          value: store.getWeight(ui.todayStr()) || '',
          placeholder: 'lbs',
          step: '0.1',
          dataset: { profile: 'weight' },
          onBlur: (e) => saveProfile(e.target),
        }),
        ui.el('span', { textContent: 'lbs' }),
      ]),
    ]),
  ]);

  container.appendChild(ui.collapsible('Profile', profileSummary, profileContent, { startOpen: !profileFilled, usageSection: 'goals-profile' }));

  // ── TDEE Suggestion ──
  const suggested = store.getSuggestedGoals();
  if (suggested) {
    const isAdjusted = suggested.description !== 'maintenance';
    const tdeeSummary = `TDEE ${suggested.tdee} cal/day`;

    const tdeeContent = ui.el('div', { className: 'collapsible-content tdee-suggestion-inner' }, [
      ui.el('div', { className: 'tdee-header' }, [
        ui.el('span', { className: 'tdee-label', textContent: 'Estimated TDEE' }),
        ui.el('span', { className: 'tdee-value', textContent: `${suggested.tdee} cal/day` }),
      ]),
      isAdjusted
        ? ui.el('div', { className: 'tdee-adjusted' }, [
            ui.el('span', { className: 'tdee-adjusted-label', textContent: 'Suggested intake' }),
            ui.el('span', { className: 'tdee-adjusted-value', textContent: `${suggested.targetCals} cal/day` }),
            ui.el('span', { className: 'tdee-adjusted-desc', textContent: suggested.description }),
          ])
        : null,
      ui.el('div', { className: 'tdee-detail', textContent: `BMR: ${suggested.bmr} cal — Macros: ${suggested.protein}g protein, ${suggested.carbs}g carbs, ${suggested.fat}g fat` }),
      ...(goals.gdm && !goals.nursing ? [ui.el('p', { className: 'usage-setting__hint', textContent: 'Pregnancy often needs more than this estimate. Use the calorie number your care team gave you.' })] : []),
      ui.el('button', {
        className: 'btn-secondary btn-apply-tdee',
        textContent: 'Apply as my goals',
        onClick: () => {
          const current = store.getGoals();
          const tdeeGoals = {
            ...current,
            calories: suggested.calories,
            protein: suggested.protein,
            carbs: suggested.carbs,
            fat: suggested.fat,
          };
          store.saveGoals(tdeeGoals);
          fb.pushGoals(tdeeGoals);
          usage.track('goals_change', { field: 'tdee-apply' });
          showToast('Goals updated from TDEE');
          renderGoals();
        },
      }),
    ]);

    container.appendChild(ui.collapsible('TDEE Estimate', tdeeSummary, tdeeContent, { startOpen: false, usageSection: 'goals-tdee' }));
  }

  // ── Nutrition Goals ──
  const goalsCustomized = goals.calories !== 2000 || goals.protein !== 150 || goals.carbs !== 200 || goals.fat !== 65;
  const goalsSummary = nursingOn
    ? `${goals.calories} cal floor · ${goals.protein}p · ${goals.waterGoal || 12} cups`
    : `${goals.calories} cal · ${goals.protein}p · ${goals.carbs}c · ${goals.fat}f`;

  const saveNutritionGoals = (input) => {
    const before = store.getGoals();
    const updated = { ...before };
    ui.$$('.input-goal[data-key]', container).forEach(inp => {
      const k = inp.dataset.key;
      if (k === 'weightGoal') return; // handled in its own section
      const val = inp.value.trim();
      updated[k] = parseInt(val) || 0;
      if (/^carbs[A-Z]/.test(k) && updated[k] > 0) updated.carbsEntered = true;
      if (updated[k] !== (before[k] ?? store.DEFAULT_GOALS[k])) usage.track('goals_change', { field: k });
    });
    store.saveGoals(updated);
    fb.pushGoals(updated);
    flashSaved(input);
  };

  // Sodium goal — one-tap preset toggle between the standard DASH-adjacent
  // 2300mg default and a tighter 1500mg "blood-pressure" target, plus the
  // usual autosave-on-blur numeric input for a custom value.
  const applySodiumPreset = (mg, btnEl) => {
    if (mg !== (store.getGoals().sodiumGoal || 2300)) usage.track('goals_change', { field: 'sodiumGoal' });
    const updated = { ...store.getGoals(), sodiumGoal: mg };
    store.saveGoals(updated);
    fb.pushGoals(updated);
    const sodiumInput = ui.$('.input-goal[data-key="sodiumGoal"]', container);
    if (sodiumInput) sodiumInput.value = String(mg);
    flashSaved(btnEl);
  };
  const currentSodiumGoal = goals.sodiumGoal || 2300;
  const currentFiberGoal = goals.fiberGoal || 30;
  const currentSatFatGoal = goals.satFatGoal || 20;

  const nutritionContent = ui.el('div', { className: 'collapsible-content' }, [
    ...['calories', 'protein', 'carbs', 'fat'].map(key => {
      const unitLabel = key === 'calories' ? 'cal' : 'g';
      const label = nursingOn && key === 'calories' ? 'Calorie floor (cal)' : `${ui.capitalize(key)} (${unitLabel})`;
      return ui.el('div', { className: 'goal-row' }, [
        ui.el('label', { textContent: label }),
        ui.el('input', {
          type: 'number',
          className: 'input-goal',
          value: String(goals[key]),
          dataset: { key },
          onBlur: (e) => saveNutritionGoals(e.target),
        }),
      ]);
    }),
    ...(nursingOn ? [
      ui.el('p', { className: 'usage-setting__hint', textContent: `The floor starts at your estimated maintenance + ${store.NURSING_EXTRA_KCAL}. If your doctor or lactation consultant gave you a number, use theirs.` }),
      ui.el('div', { className: 'goal-divider' }),
      ui.el('div', { className: 'goal-row' }, [
        ui.el('label', { textContent: 'Water (cups)' }),
        ui.el('input', { type: 'number', className: 'input-goal', value: String(goals.waterGoal || 12), dataset: { key: 'waterGoal' }, onBlur: (e) => saveNutritionGoals(e.target) }),
      ]),
      ui.el('div', { className: 'goal-row' }, [
        ui.el('label', { textContent: 'Caffeine limit (mg)' }),
        ui.el('input', { type: 'number', className: 'input-goal', value: String(goals.caffeineGoal || 300), dataset: { key: 'caffeineGoal' }, onBlur: (e) => saveNutritionGoals(e.target) }),
      ]),
    ] : []),
    ui.el('div', { className: 'goal-divider' }),
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Sodium (mg)' }),
      ui.el('input', {
        type: 'number',
        className: 'input-goal',
        value: String(currentSodiumGoal),
        dataset: { key: 'sodiumGoal' },
        onBlur: (e) => saveNutritionGoals(e.target),
      }),
    ]),
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Sodium target' }),
      ui.el('div', { className: 'toggle-group' }, [
        ui.el('button', {
          className: `toggle-btn ${currentSodiumGoal === 2300 ? 'active' : ''}`,
          textContent: 'Standard · 2300mg',
          onClick: (e) => { selectToggle(e.target); applySodiumPreset(2300, e.target); },
        }),
        ui.el('button', {
          className: `toggle-btn ${currentSodiumGoal === 1500 ? 'active' : ''}`,
          textContent: 'Blood-pressure · 1500mg',
          onClick: (e) => { selectToggle(e.target); applySodiumPreset(1500, e.target); },
        }),
      ]),
    ]),
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Fiber (g)' }),
      ui.el('input', {
        type: 'number',
        className: 'input-goal',
        value: String(currentFiberGoal),
        dataset: { key: 'fiberGoal' },
        onBlur: (e) => saveNutritionGoals(e.target),
      }),
    ]),
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Saturated fat (g)' }),
      ui.el('input', {
        type: 'number',
        className: 'input-goal',
        value: String(currentSatFatGoal),
        dataset: { key: 'satFatGoal' },
        onBlur: (e) => saveNutritionGoals(e.target),
      }),
    ]),
  ]);

  container.appendChild(ui.collapsible('Nutrition Goals', goalsSummary, nutritionContent, { startOpen: !goalsCustomized, usageSection: 'goals-nutrition' }));

  // ── Weight Goal ──
  const weightSummary = goals.weightGoal ? `Target: ${goals.weightGoal} lbs` : null;

  const saveWeightGoal = (input) => {
    const val = input.value.trim();
    const current = store.getGoals();
    const wGoals = { ...current, weightGoal: val ? parseFloat(val) : null };
    if (wGoals.weightGoal !== (current.weightGoal ?? null)) usage.track('goals_change', { field: 'weightGoal' });
    store.saveGoals(wGoals);
    fb.pushGoals(wGoals);
    flashSaved(input);
  };

  const weightContent = ui.el('div', { className: 'collapsible-content' }, [
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Target weight (lbs)' }),
      ui.el('input', {
        type: 'number',
        className: 'input-goal',
        value: goals.weightGoal ? String(goals.weightGoal) : '',
        placeholder: '—',
        step: '0.1',
        dataset: { key: 'weightGoal' },
        onBlur: (e) => saveWeightGoal(e.target),
      }),
    ]),
  ]);

  // ── Blood sugar & carbs (GDM mode) ──
  if (gdmOn) {
    const t = store.getGlucoseTargets();
    const numRow = (label, key, value) => ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: label }),
      ui.el('input', { type: 'number', className: 'input-goal', value: String(value), placeholder: 'Not set', 'aria-label': label, dataset: { key }, onBlur: (e) => saveNutritionGoals(e.target) }),
    ]);
    const setWindow = (hrs, btn) => {
      const cur = store.getGoals();
      if ((cur.postMealWindow === 2 ? 2 : 1) === hrs) return;
      const updated = { ...cur, postMealWindow: hrs };
      // The common targets differ by test time: <140 at 1 hour, <120 at 2 hours.
      const post = cur.glucosePostMeal || 140;
      if (hrs === 2 && post === 140) updated.glucosePostMeal = 120;
      if (hrs === 1 && post === 120) updated.glucosePostMeal = 140;
      store.saveGoals(updated);
      fb.pushGoals(updated);
      usage.track('goals_change', { field: 'postMealWindow' });
      flashSaved(btn);
      renderGoals();
    };
    const gdmContent = ui.el('div', { className: 'collapsible-content' }, [
      ui.el('div', { className: 'goal-row' }, [
        ui.el('label', { textContent: 'Test after meals' }),
        ui.el('div', { className: 'toggle-group' }, [
          ui.el('button', { className: `toggle-btn ${t.window === 1 ? 'active' : ''}`, type: 'button', textContent: '1 hour', onClick: (e) => setWindow(1, e.target) }),
          ui.el('button', { className: `toggle-btn ${t.window === 2 ? 'active' : ''}`, type: 'button', textContent: '2 hours', onClick: (e) => setWindow(2, e.target) }),
        ]),
      ]),
      numRow('Fasting target (under, mg/dL)', 'glucoseFasting', t.fasting),
      numRow(`After-meal target (under, mg/dL)`, 'glucosePostMeal', t.postMeal),
      ui.el('p', { className: 'usage-setting__hint', textContent: 'The blood sugar targets above are common starting points. Use your care team\u2019s numbers if they differ.' }),
      ui.el('div', { className: 'goal-divider' }),
      ui.el('p', { className: 'carb-setup__hed', textContent: 'Carb budgets' }),
      ui.el('p', { className: 'carb-setup__body', textContent: 'Ask your OB, dietitian or diabetes educator how many grams of carbs to have at each meal, and for all your snacks together. Enter their numbers here. Until then, meals show carbs without a budget.' }),
      ui.el('p', { className: 'carb-setup__body', textContent: 'Don\u2019t cut carbs on your own. Pregnancy guidelines set a minimum of 175 g a day.' }),
      numRow('Breakfast carbs (g)', 'carbsBreakfast', store.getMealCarbTarget('breakfast') ?? ''),
      numRow('Lunch carbs (g)', 'carbsLunch', store.getMealCarbTarget('lunch') ?? ''),
      numRow('Dinner carbs (g)', 'carbsDinner', store.getMealCarbTarget('dinner') ?? ''),
      numRow('All snacks together (g)', 'carbsSnack', store.getMealCarbTarget('snacks') ?? ''),
    ]);
    const gdmSummary = `Fasting <${t.fasting} · after meals <${t.postMeal} · ${t.window} hr`;
    container.appendChild(ui.collapsible('Blood Sugar & Carbs', gdmSummary, gdmContent, { startOpen: true, usageSection: 'goals-gdm' }));
  }

  // Nursing and GDM modes hide the weight goal (and with it the projection on Trends).
  if (!nursingOn && !gdmOn) container.appendChild(ui.collapsible('Weight Goal', weightSummary, weightContent, { startOpen: !goals.weightGoal, usageSection: 'goals-weight' }));

  // ── Usage recording (opt-in, account-level) ──
  // Autosaves on change like the rest of Goals. The flag lives on the synced goals
  // object, so it follows the account to every device. Off by default.
  const usageOn = usage.isUsageEnabled();
  const setUsageEnabled = (on, btnEl) => {
    if (usage.isUsageEnabled() === on) return; // tapping the already-active side
    if (!on) usage.prepareUsageDisable(); // lets gestures.js emit its summary while recording is still on
    const updated = { ...store.getGoals(), usageEnabled: on };
    store.saveGoals(updated);
    fb.pushGoals(updated);
    usage.onUsageEnabledChanged(on);
    flashSaved(btnEl.parentElement);
  };
  container.appendChild(ui.el('div', { className: 'usage-setting', 'data-usage-section': 'goals-usage' }, [
    ui.el('div', { className: 'goal-row' }, [
      ui.el('label', { textContent: 'Record how I use the app' }),
      ui.el('div', { className: 'toggle-group usage-toggle' }, [
        ui.el('button', {
          className: `toggle-btn ${usageOn ? '' : 'active'}`,
          type: 'button',
          textContent: 'Off',
          onClick: (e) => { selectToggle(e.target); setUsageEnabled(false, e.target); },
        }),
        ui.el('button', {
          className: `toggle-btn ${usageOn ? 'active' : ''}`,
          type: 'button',
          textContent: 'On',
          onClick: (e) => { selectToggle(e.target); setUsageEnabled(true, e.target); },
        }),
      ]),
    ]),
    ui.el('p', {
      className: 'usage-setting__hint',
      textContent: 'Saves which features you use and when — to your account only — to help improve the app.',
    }),
  ]));

}

function selectToggle(btn) {
  const group = btn.parentElement;
  ui.$$('.toggle-btn', group).forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
}

// ── Weight View ──

// Trends: the weekly opportunity statement, then weight, then 7-day bars for
// the headline nutrients, then the raw weigh-in log. Always the week ending
// today, whatever day Daily is showing.
function renderTrends() {
  const container = ui.$('#view-content');
  container.innerHTML = '';
  container.setAttribute('data-usage-surface', 'trends');
  const today = ui.todayStr();

  const goals = store.getGoals();
  const gdm = isGdmMode(goals);
  const gdmCtx = gdm ? gdmState() : null;

  let opportunity = null;
  try {
    // GDM: her own food \u2194 blood sugar pattern leads when there is one.
    opportunity = (gdm && gdmOpportunity(gdmCtx)) || opp.getOpportunity(today, 7);
  } catch (e) { logError('opportunity', e); }
  container.appendChild(ui.renderOpportunityCard(opportunity));

  const { section, log } = buildWeightSection();
  const days = store.getLast7Days(today).map(date => {
    const day = store.getDay(date);
    const logged = Object.values(day.meals || {}).some(arr => arr && arr.length > 0);
    return { date, logged, totals: { ...store.getDayTotals(date), water: day.water || 0 } };
  });
  const bars = ui.renderWeekBars(days, goals);
  let compare = null;
  try {
    compare = ui.renderCompareCard(getComparison(buildCompareContext(today)));
  } catch (e) { logError('compare', e); }

  if (gdm) {
    // Blood sugar first; weight is a plain log, lower down.
    const days14 = 14;
    const recent = gdmCtx.timed(glu.readingsSince(store.getGlucoseReadings(), Date.now() - days14 * 864e5));
    container.appendChild(gdmUi.renderGlucoseStats(glu.summarize(recent, gdmCtx.targets), days14, gdmCtx.targets));
    container.appendChild(gdmUi.renderFoodsCard(glu.groupLearned(gdmCtx.learned), { onExport: () => openCareReport() }));
    if (compare) container.appendChild(compare);
    container.appendChild(bars);
    const readingsLog = gdmUi.renderReadingsLog(recent, gdmCtx.targets, { onOpen: (r) => openReadingSheet(r) });
    if (readingsLog) container.appendChild(readingsLog);
    container.appendChild(section);
  } else if (goals.nursing) {
    // Eating and drinking enough first; weight is a plain log, lower down.
    if (compare) container.appendChild(compare);
    container.appendChild(bars);
    container.appendChild(ui.renderNursingFoodsCard());
    container.appendChild(section);
  } else {
    if (compare) container.appendChild(compare);
    container.appendChild(section);
    container.appendChild(bars);
  }

  if (log) container.appendChild(log);
}

// Weigh-in, projection, stats and trend chart (`section`) plus the raw
// weigh-in log (`log`, null when there are no entries).
function buildWeightSection() {
  const stats = store.getWeightStats();
  const series = store.getWeightSeries(0);
  const goals = store.getGoals();
  // Nursing and GDM modes: no goal, no projection, and a change is not coloured
  // as good or bad — weigh-ins are just a log.
  const nursing = !!goals.nursing || !!goals.gdm;
  const weightGoal = nursing ? null : (goals.weightGoal || null);
  const dirClass = (n) => (nursing ? '' : n > 0 ? 'up' : n < 0 ? 'down' : '');

  const section = ui.el('div', { className: 'weight-view' });

  section.appendChild(ui.el('h2', { textContent: 'Weight' }));

  // Weight entry for today
  const todayWeight = store.getWeight(ui.todayStr());
  const weightInput = ui.el('div', { className: 'weight-today-entry', 'data-usage-section': 'weigh-in' }, [
    ui.el('label', { textContent: "Today's weight" }),
    ui.el('div', { className: 'weight-today-row' }, [
      ui.el('input', {
        type: 'number',
        className: 'input-weight',
        placeholder: '—',
        value: todayWeight || '',
        step: '0.1',
        onChange: (e) => {
          store.saveWeight(ui.todayStr(), e.target.value);
          fb.pushWeight(store.getAllWeightEntries());
          render();
        },
      }),
      ui.el('span', { textContent: 'lbs' }),
    ]),
  ]);
  section.appendChild(weightInput);

  // Projection
  const projection = nursing ? null : store.getWeightProjection();
  if (nursing) {
    // no projection block at all
  } else if (projection) {
    let projMsg;
    if (projection.reached) {
      projMsg = `You've reached your goal of ${projection.target} lbs!`;
    } else if (projection.noProgress) {
      const dir = projection.target < projection.current ? 'losing' : 'gaining';
      projMsg = `Your trend isn't currently headed toward ${projection.target} lbs. Keep ${dir === 'losing' ? 'at a deficit' : 'at a surplus'} to start making progress.`;
    } else {
      projMsg = `At your recent ${projection.windowDays}-day trend of ${Math.abs(projection.lbsPerWeek)} lbs/week, you'll reach ${projection.target} lbs around ${ui.formatDate(projection.estDate)} (~${projection.daysToGoal} days).`;
    }
    section.appendChild(ui.el('div', { className: 'weight-projection', 'data-usage-section': 'weight-projection' }, [
      ui.el('span', { className: 'projection-label', textContent: 'Projection' }),
      ui.el('span', { className: 'projection-msg', textContent: projMsg }),
    ]));
  } else {
    if (goals.weightGoal) {
      section.appendChild(ui.el('div', { className: 'weight-projection muted', 'data-usage-section': 'weight-projection' }, [
        ui.el('span', { textContent: 'Log at least 2 days of weight to see a projection.' }),
      ]));
    } else {
      section.appendChild(ui.el('div', { className: 'weight-projection muted', 'data-usage-section': 'weight-projection' }, [
        ui.el('span', { textContent: 'Set a weight goal in You to see a projection.' }),
      ]));
    }
  }

  if (stats) {
    const statsEl = ui.el('div', { className: 'weight-stats', 'data-usage-section': 'weight-stats' }, [
      ui.el('div', { className: 'stat', 'data-usage-el': 'weight-stat' }, [
        ui.el('span', { className: 'stat-value', textContent: `${stats.current} lbs` }),
        ui.el('span', { className: 'stat-label', textContent: 'Trend weight' }),
      ]),
      stats.weekChange !== null
        ? ui.el('div', { className: 'stat', 'data-usage-el': 'weight-stat' }, [
            ui.el('span', {
              className: `stat-value ${dirClass(stats.weekChange)}`,
              textContent: `${stats.weekChange > 0 ? '+' : ''}${stats.weekChange} lbs`,
            }),
            ui.el('span', { className: 'stat-label', textContent: '7-day change' }),
          ])
        : null,
      ui.el('div', { className: 'stat', 'data-usage-el': 'weight-stat' }, [
        ui.el('span', {
          className: `stat-value ${dirClass(stats.totalChange)}`,
          textContent: `${stats.totalChange > 0 ? '+' : ''}${stats.totalChange} lbs`,
        }),
        ui.el('span', { className: 'stat-label', textContent: `Since ${ui.formatDate(stats.startDate)}` }),
      ]),
    ]);
    section.appendChild(statsEl);
  }

  // Trend chart — EMA line is the signal, raw dailies faint, goal dashed
  // Chart parts share one named section; the inline flex/gap mirrors .weight-view so layout is unchanged.
  const chartSection = ui.el('div', { 'data-usage-section': 'weight-chart', style: 'display:flex;flex-direction:column;gap:12px' });
  section.appendChild(chartSection);
  chartSection.appendChild(ui.el('h3', { textContent: 'Trend' }));
  chartSection.appendChild(ui.el('div', { className: 'weight-legend' }, [
    ui.el('span', { className: 'legend-item legend-trend', textContent: 'Trend' }),
    ui.el('span', { className: 'legend-item legend-daily', textContent: 'Daily' }),
    weightGoal ? ui.el('span', { className: 'legend-item legend-goal', textContent: 'Goal' }) : null,
  ]));
  chartSection.appendChild(ui.renderWeightChart(series.slice(-90), weightGoal));
  chartSection.appendChild(ui.el('p', { className: 'weight-hint', textContent: 'Daily weight bounces a few pounds on water and food — the line is the real signal.' }));

  // Weight log table (raw daily entries)
  let log = null;
  if (series.length > 0) {
    log = ui.el('div', { className: 'weight-log', 'data-usage-section': 'weight-log' }, [
      ...series.slice(-30).reverse().map((entry, i, arr) => {
        const prev = arr[i + 1];
        const diff = prev ? +(entry.weight - prev.weight).toFixed(1) : null;
        return ui.el('div', { className: 'weight-log-row', 'data-usage-el': 'weight-log-row' }, [
          ui.el('span', { textContent: ui.formatDate(entry.date) }),
          ui.el('span', { textContent: `${entry.weight} lbs` }),
          ui.el('span', {
            className: dirClass(diff),
            textContent: diff !== null ? `${diff > 0 ? '+' : ''}${diff}` : '—',
          }),
        ]);
      }),
    ]);
  }

  return { section, log };
}

// ── Usage helpers (all no-ops when recording is off) ──

// One entry per time the add-food sheet is opened. Re-opens that are part of the
// same flow (after adding, Back, Search instead…) pass { resume: true } and keep
// the session, so open counts and abandon detection stay honest.
let addSession = null; // { mealType, qLen, results, added }

function endAddSession() {
  const s = addSession;
  addSession = null;
  // Sheet closed after a real query with nothing added.
  if (s && !s.added && s.qLen >= 3) usage.track('search_abandon', { qLen: s.qLen, results: s.results });
}

// Single funnel for every "food lands on the day" path: stamps addedAt + via
// (only when recording is on — foods are untouched otherwise), adds, and tracks.
function logFoodToDay(mealType, food, via, source) {
  // When it was eaten (GDM pairing): a meal photo's capture time if it's on this
  // day, else now when logging today. Never carried over from a recent/favorite.
  const { eatenAt: _prev, ...clean } = food;
  const eatenAt = eatenAtFor(via);
  const stamped = usage.stampFood(eatenAt ? { ...clean, eatenAt } : clean, via);
  store.addFoodToMeal(currentDate, mealType, stamped);
  if (addSession) addSession.added = true;
  usage.track('food_add', {
    via,
    mealType,
    source: source || food.source || 'unknown',
    name: food.name,
    servings: stamped.servings,
  });
}

function eatenAtFor(via) {
  if (via === 'ai-photo' && aiPhotoTakenAt && glu.dateKeyForTs(aiPhotoTakenAt) === currentDate) return aiPhotoTakenAt;
  return currentDate === ui.todayStr() ? Date.now() : null;
}

// ── Add Food Modal ──

// The meal someone is most likely logging right now (the Log button's default).
function mealForNow(now = new Date()) {
  const h = now.getHours() + now.getMinutes() / 60;
  if (h >= 4 && h < 10.5) return 'breakfast';
  if (h >= 10.5 && h < 15) return 'lunch';
  if (h >= 17 && h < 21) return 'dinner';
  return 'snacks';
}

function openAddFoodModal(mealType, opts = {}) {
  stopActiveCamera();
  const modal = ui.$('#modal');
  const modalBody = ui.$('#modal-body');

  modalBody.innerHTML = '';
  setModalSurface(mealType ? 'add-sheet' : 'meal-picker');

  // If mealType is null (from the global "Log" button), show a meal picker first
  if (!mealType) {
    const mealPickerHead = ui.el('h2', { textContent: 'Log to…' });
    const mealPickerGrid = ui.el('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:8px' });
    for (const mt of ['breakfast', 'lunch', 'dinner', 'snacks']) {
      const btn = ui.el('button', {
        className: 'btn-secondary',
        style: 'padding:14px;font-size:15px;font-weight:600;border-radius:14px;',
        textContent: ui.capitalize(mt),
        onClick: () => openAddFoodModal(mt, { from: opts.from, resume: opts.resume }),
      });
      mealPickerGrid.appendChild(btn);
    }
    modalBody.appendChild(mealPickerHead);
    modalBody.appendChild(mealPickerGrid);
    modal.classList.add('open');
    ui.$('#modal-close').onclick = closeModal;
    modal.onclick = (e) => { if (e.target === modal) closeModal(); };
    return;
  }

  // Usage session: a fresh open counts as one add_sheet; a resume continues the last one.
  // switchable: opened from the Log button, so the sheet offers a meal switcher.
  if (opts.resume) {
    if (!addSession || addSession.mealType !== mealType) {
      const switchable = !!opts.switchable || !!(addSession && addSession.switchable);
      addSession = { mealType, qLen: 0, results: 0, added: false, switchable };
    }
  } else {
    endAddSession();
    addSession = { mealType, qLen: 0, results: 0, added: false, switchable: !!opts.switchable };
    usage.track('add_sheet', { mealType, from: opts.from || 'unknown' });
  }

  // Extract recent foods for this meal type
  const recents = store.getRecentFoodsByMealType(mealType, 20);

  // origins: where each result came from (for search_pick); apiArrived: phase-2 landed
  // settled: phase 2 finished (or was skipped) for the current query.
  // aiCached: shared saved AI answers matching the query; looseOpen: loose matches unfolded.
  // shown: the single-food rows in display order (for search_pick rank).
  const state = {
    results: [], savedMeals: [], loading: false, origins: new Map(), apiArrived: false, settled: false,
    aiCached: [], looseOpen: false, shown: [], looseSet: new Set(), localCount: 0,
  };

  // Multi-select state for recents/favorites — keyed by food name (lowercased) so the same
  // food can't be selected twice across both lists. Value is the food object to add.
  const selected = new Map();
  let multiBar = null; // sticky bottom action bar (created lazily when first item picked)

  function updateMultiBar() {
    const count = selected.size;
    if (count === 0) {
      if (multiBar) { multiBar.remove(); multiBar = null; }
      return;
    }
    if (!multiBar) {
      multiBar = ui.el('div', { className: 'multi-add-bar' });
      modalBody.appendChild(multiBar);
    }
    multiBar.innerHTML = '';
    multiBar.appendChild(ui.el('span', {
      className: 'multi-count',
      textContent: `${count} selected`,
    }));
    multiBar.appendChild(ui.el('button', {
      className: 'btn-secondary',
      textContent: 'Clear',
      onClick: () => {
        selected.clear();
        // Visually uncheck all rows + drop highlight
        modalBody.querySelectorAll('.multi-check').forEach(c => { c.checked = false; });
        modalBody.querySelectorAll('.result-row.is-selected').forEach(r => r.classList.remove('is-selected'));
        updateMultiBar();
      },
    }));
    multiBar.appendChild(ui.el('button', {
      className: 'btn-primary',
      textContent: `Add ${count} to ${ui.capitalize(mealType)}`,
      onClick: () => {
        const items = Array.from(selected.values());
        items.forEach(food => {
          logFoodToDay(mealType, { ...food, servings: 1 }, 'multi-add');
        });
        fb.pushDay(currentDate, store.getDay(currentDate));
        showToast(`Added ${items.length} item${items.length === 1 ? '' : 's'}`);
        closeModal();
        render();
      },
    }));
  }

  function makeMultiCheckbox(food) {
    const key = food.name.toLowerCase();
    return ui.el('input', {
      type: 'checkbox',
      className: 'multi-check',
      onClick: (e) => e.stopPropagation(),
      onChange: (e) => {
        const row = e.target.closest('.result-row');
        if (e.target.checked) {
          selected.set(key, food);
          row?.classList.add('is-selected');
        } else {
          selected.delete(key);
          row?.classList.remove('is-selected');
        }
        updateMultiBar();
      },
    });
  }

  const searchInput = ui.el('input', {
    type: 'text',
    className: 'input-search',
    placeholder: 'Search foods…',
    onFocus: () => {
      // On mobile, keyboard covers input. Scroll search row to top so user can see input + results.
      setTimeout(() => {
        const searchRow = searchInput.closest('.search-row');
        if (searchRow) searchRow.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 100); // wait for keyboard to appear
    },
  });

  const scanBtn = ui.el('button', {
    className: 'btn-scan',
    title: 'Scan barcode',
    onClick: () => openBarcodeScanner(mealType),
  });
  scanBtn.appendChild(ui.svgIcon('i-scan', 20));

  const photoBtn = ui.el('button', {
    className: 'btn-scan',
    title: 'Look up a photo with AI',
    'aria-label': 'Look up a photo with AI',
    onClick: () => pickAiPhoto(mealType, searchInput.value.trim()),
  });
  photoBtn.appendChild(ui.svgIcon('i-camera', 20));

  const resultsList = ui.el('div', { className: 'search-results' });

  let apiSearchToken = 0; // cancels stale API responses when query changes
  let cacheToken = 0;     // same, for the saved-AI-answer lookup

  const doSearch = debounce((query) => {
    ++cacheToken;
    if (!isSearchable(query)) {
      ++apiSearchToken;
      resultsList.innerHTML = '';
      state.results = [];
      state.savedMeals = [];
      state.aiCached = [];
      state.settled = false;
      return;
    }
    state.apiArrived = false;
    state.settled = false;
    state.aiCached = [];
    state.looseOpen = false;

    // Saved AI answers (shared across accounts, free, no quota) — runs alongside both
    // phases; silently empty when signed out or offline.
    if (fb.getCurrentUser()) {
      const ct = cacheToken;
      findCachedAnswers(query).then((answers) => {
        if (ct !== cacheToken || !answers.length) return;
        state.aiCached = answers;
        renderResults();
      });
    }

    // ── Phase 1: instant local results ──
    const myFoodResults = store.searchMyFoods(query);
    const historyResults = store.searchHistory(query);
    const commonResults = searchCommonFoods(query);

    const seen = new Set(myFoodResults.map(f => normalizeFoodKey(f.name)));
    const historyDeduped = historyResults.filter(f => !seen.has(normalizeFoodKey(f.name)));
    historyDeduped.forEach(f => seen.add(normalizeFoodKey(f.name)));
    const commonDeduped = commonResults.filter(f => !seen.has(normalizeFoodKey(f.name)));
    commonDeduped.forEach(f => seen.add(normalizeFoodKey(f.name)));

    state.results = [...myFoodResults, ...historyDeduped, ...commonDeduped];
    state.savedMeals = store.searchSavedMeals(query); // all meal types, shown first
    state.origins = new Map();
    myFoodResults.forEach(f => state.origins.set(f, 'myfoods'));
    historyDeduped.forEach(f => state.origins.set(f, 'history'));
    commonDeduped.forEach(f => state.origins.set(f, 'common'));
    if (addSession) { addSession.qLen = query.length; addSession.results = state.savedMeals.length + state.results.length; }
    // Plenty of local matches -> phase 2 is skipped, so the list is already final.
    state.settled = state.results.length >= 8;
    renderResults();
    setTimeout(() => { resultsList.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 50);

    // ── Phase 2: augment with API results in the background ──
    // Skip API entirely if we already have plenty of local matches
    if (state.results.length >= 8) return;

    const token = ++apiSearchToken; // renderResults shows "Searching online…" until settled

    searchFoodsFromAPI(query, 15, seen).then(apiResults => {
      if (token !== apiSearchToken) return; // query changed, discard
      state.settled = true;
      if (apiResults.length > 0) {
        state.results = [...state.results, ...apiResults];
        state.apiArrived = true;
        apiResults.forEach(f => state.origins.set(f, f.source === 'openfoodfacts' ? 'off' : (f.source || 'api')));
        if (addSession) addSession.results = state.savedMeals.length + state.results.length;
      }
      renderResults(); // also (re)draws the "Look it up with AI" row now that search has settled
    }).catch(() => {
      if (token !== apiSearchToken) return;
      state.settled = true;
      renderResults();
    });
  }, 300);

  searchInput.addEventListener('input', () => doSearch(searchInput.value.trim()));

  // Result order: saved meals → strong matches (your foods, history, common foods, saved
  // AI answers, then online results that match every word) → "Look it up with AI" →
  // loose online matches, folded behind one row. When nothing matches strongly, the AI
  // option moves to the top instead of sitting under a pile of loose results.
  function renderResults() {
    resultsList.innerHTML = '';
    const query = searchInput.value.trim();
    const isOnline = (f) => !['myfoods', 'history', 'common'].includes(state.origins.get(f));
    const local = state.results.filter(f => !isOnline(f));
    const { strong: strongApi, loose } = partitionByMatch(query, state.results.filter(isOnline));
    const strong = [...local, ...strongApi];
    // A saved AI answer you've already logged shows up as history — don't list it twice.
    const listed = new Set(state.results.map(f => normalizeFoodKey(f.name)));
    const aiCached = state.aiCached.filter(a => !listed.has(normalizeFoodKey(a.items[0].name)));
    const hasStrong = strong.length > 0 || state.savedMeals.length > 0 || aiCached.length > 0;
    state.shown = [...strong, ...(state.looseOpen ? loose : [])];
    state.localCount = local.length;
    state.looseSet = new Set(loose);

    if (!hasStrong) {
      // Top slot: prominent AI card. Below it, any loose matches stay folded.
      resultsList.appendChild(buildAiRow(true, loose.length > 0));
    }

    // Saved meals whose name matches float to the top, ahead of single foods
    state.savedMeals.forEach((meal, i) => {
      resultsList.appendChild(buildSavedMealRow(meal, () => {
        state.savedMeals = state.savedMeals.filter(m => m.myFoodId !== meal.myFoodId);
        renderResults();
        renderSavedMealsSection();
      }, i + 1));
    });
    local.forEach(food => resultsList.appendChild(buildFoodRow(food)));
    aiCached.forEach((answer, i) => resultsList.appendChild(buildCachedAiRow(answer, i)));
    strongApi.forEach(food => resultsList.appendChild(buildFoodRow(food)));

    if (!state.settled) {
      resultsList.appendChild(ui.el('div', { className: 'search-hint', textContent: 'Searching online…' }));
    }
    if (hasStrong) resultsList.appendChild(buildAiRow(false));

    if (loose.length) {
      resultsList.appendChild(ui.el('button', {
        className: 'loose-toggle',
        type: 'button',
        'aria-expanded': String(state.looseOpen),
        onClick: () => {
          state.looseOpen = !state.looseOpen;
          if (state.looseOpen) usage.track('search_loose_open', { qLen: query.length, loose: loose.length });
          renderResults();
        },
      }, [
        ui.el('span', { textContent: state.looseOpen ? 'Hide loose matches' : `Show ${loose.length} loose match${loose.length === 1 ? '' : 'es'}` }),
        ui.svgIcon('i-chevron-right', 14),
      ]));
      if (state.looseOpen) loose.forEach(food => resultsList.appendChild(buildFoodRow(food)));
    } else if (!hasStrong && state.settled) {
      resultsList.appendChild(ui.el('div', { className: 'no-results', textContent: 'Nothing in the food database for that' }));
    }
  }

  function buildFoodRow(food) {
    const isMyFood = food.source === 'myfoods';
    const label = food.brand ? `${food.name} (${food.brand})` : food.name;
    const nameEl = ui.el('span', { className: 'result-name' });
    nameEl.textContent = label;
    if (isMyFood) {
      const badge = ui.el('span', { className: 'my-food-badge', textContent: 'My Food' });
      nameEl.appendChild(badge);
    }
    const plusBtn = () => {
      const b = ui.el('button', { className: 'btn-icon' });
      b.appendChild(ui.svgIcon('i-plus', 16));
      return b;
    };
    let actions;
    if (isMyFood) {
      const removeBtnSearch = ui.el('button', {
        className: 'btn-icon btn-remove',
        title: 'Remove from My Foods',
        onClick: (e) => {
          e.stopPropagation();
          store.deleteMyFood(food.myFoodId);
          fb.pushMyFoods(store.getMyFoods());
          state.results = state.results.filter(f => f.myFoodId !== food.myFoodId);
          renderResults();
        },
      });
      removeBtnSearch.appendChild(ui.svgIcon('i-close', 14));
      actions = ui.el('div', { className: 'result-actions' }, [removeBtnSearch, plusBtn()]);
    } else {
      actions = plusBtn();
    }
    return ui.el('div', { className: 'result-row', onClick: () => selectFood(food) }, [
      ui.el('div', { className: 'result-info' }, [
        nameEl,
        ui.el('span', {
          className: 'result-macros',
          textContent: `${ui.formatMacroLine(food)}${ui.formatServing(food) ? `  per ${ui.formatServing(food)}` : ''}`,
        }),
      ]),
      actions,
    ]);
  }

  // A saved AI answer (someone looked these words up before). Opens the same review
  // sheet a fresh lookup would — nothing is ever added without that look.
  function buildCachedAiRow(answer, index) {
    const item = answer.items[0];
    const label = item.brand ? `${item.name} (${item.brand})` : item.name;
    const nameEl = ui.el('span', { className: 'result-name' }, [label, ui.el('span', { className: 'my-food-badge', textContent: 'AI' })]);
    const serving = ui.formatServing(item);
    const plus = ui.el('button', { className: 'btn-icon' });
    plus.appendChild(ui.svgIcon('i-plus', 16));
    return ui.el('div', {
      className: 'result-row',
      onClick: () => {
        const typed = searchInput.value.trim();
        usage.track('search_pick', {
          qLen: typed.length,
          rank: state.savedMeals.length + state.localCount + index + 1,
          source: 'ai-cache',
          phase2: state.apiArrived,
        });
        showAiReview(answer.items, {
          mode: 'text', mealType, query: answer.query, cached: true, cachedAt: answer.cachedAt,
          onBack: () => openAddFoodModal(mealType, { resume: true, query: typed }),
        });
      },
    }, [
      ui.el('div', { className: 'result-info' }, [
        nameEl,
        ui.el('span', {
          className: 'result-macros',
          textContent: `${ui.formatMacroLine(item)}${serving ? `  per ${serving}` : ''} · saved answer`,
        }),
      ]),
      plus,
    ]);
  }

  // "Look it up with AI": a prominent card in the top slot when nothing matches every
  // word you typed; otherwise a quiet row right under the strong matches.
  function buildAiRow(prominent, hasLoose = false) {
    const go = () => startAiTextLookup(mealType, searchInput.value.trim());
    if (prominent) {
      const sub = !state.settled ? 'Searches the web, fills every field for you'
        : hasLoose ? 'Nothing here matches all your words'
          : 'Not in the food database. Searches the web, fills every field';
      return ui.el('button', { className: 'ai-cta', type: 'button', onClick: go }, [
        ui.el('span', { className: 'ai-cta__title' }, ['Look it up with AI', ui.el('span', { className: 'my-food-badge', textContent: 'AI' })]),
        ui.el('span', { className: 'ai-cta__sub', textContent: sub }),
      ]);
    }
    return ui.el('button', { className: 'ai-link ai-link--row', type: 'button', onClick: go }, [
      'Not it? ',
      ui.el('b', { textContent: 'Look it up with AI' }),
    ]);
  }

  function selectFood(food) {
    // rank = 1-based position as displayed (saved meals are listed above single foods)
    usage.track('search_pick', {
      qLen: searchInput.value.trim().length,
      rank: state.savedMeals.length + state.shown.indexOf(food) + 1,
      source: state.origins.get(food) || food.source || 'unknown',
      phase2: state.apiArrived,
      loose: state.looseSet.has(food),
    });
    showServingPicker(food, mealType, { via: 'search' });
  }

  // Manual entry section
  const saveToLibraryCheckbox = ui.el('input', { type: 'checkbox', id: 'save-to-library' });
  // Replace-confirm for "Save to My Foods" when the name is already taken:
  // first Add tap warns, a second tap (same name) replaces.
  const manualNote = ui.el('div', { className: 'meal-sheet-note' });
  let manualConfirmFor = null;
  saveToLibraryCheckbox.addEventListener('change', () => {
    manualConfirmFor = null;
    manualNote.textContent = '';
    manualNote.classList.remove('is-warn');
  });
  // Collapsed behind one quiet row until asked for — the form is eight fields.
  const manualBody = ui.el('div', { className: 'manual-body is-collapsed' });
  const manualToggle = ui.el('button', {
    className: 'show-more-recents',
    type: 'button',
    textContent: 'Add manually',
    onClick: () => {
      const open = manualBody.classList.toggle('is-collapsed') === false;
      manualToggle.textContent = open ? 'Hide manual entry' : 'Add manually';
      if (open) manualBody.querySelector('.input-manual')?.focus();
    },
  });
  const manualSection = ui.el('div', { className: 'manual-entry' }, [
    manualToggle,
    manualBody,
  ]);
  [
    ui.el('input', { type: 'text', className: 'input-manual', placeholder: 'Food name', dataset: { field: 'name' } }),
    ui.el('div', { className: 'manual-row' }, [
      ui.el('input', { type: 'number', className: 'input-manual', placeholder: 'Cal', dataset: { field: 'calories' } }),
      ui.el('input', { type: 'number', className: 'input-manual', placeholder: 'Protein', dataset: { field: 'protein' } }),
      ui.el('input', { type: 'number', className: 'input-manual', placeholder: 'Carbs', dataset: { field: 'carbs' } }),
      ui.el('input', { type: 'number', className: 'input-manual', placeholder: 'Fat', dataset: { field: 'fat' } }),
    ]),
    ui.el('div', { className: 'manual-row manual-row--pair' }, [
      ui.el('input', { type: 'number', className: 'input-manual', placeholder: 'Fiber (g)', dataset: { field: 'fiber' } }),
      ui.el('input', { type: 'number', className: 'input-manual', placeholder: 'Sat fat (g)', dataset: { field: 'saturatedFat' } }),
      ui.el('input', { type: 'number', className: 'input-manual', placeholder: 'Sugar (g)', dataset: { field: 'addedSugars' } }),
      ui.el('input', { type: 'number', className: 'input-manual', placeholder: 'Sodium (mg)', dataset: { field: 'sodium' } }),
    ]),
    ...(store.getGoals().nursing ? [ui.el('div', { className: 'manual-row manual-row--pair' }, [
      ui.el('input', { type: 'number', className: 'input-manual', placeholder: 'Caffeine (mg)', dataset: { field: 'caffeine' } }),
    ])] : []),
    ui.el('label', { className: 'save-to-library-label' }, [
      saveToLibraryCheckbox,
      ui.el('span', { textContent: 'Save to My Foods library' }),
    ]),
    manualNote,
    ui.el('button', {
      className: 'btn-primary',
      textContent: 'Add',
      onClick: () => {
        const fields = {};
        ui.$$('.input-manual', modalBody).forEach(input => {
          const val = input.value.trim();
          if (input.type !== 'number') { fields[input.dataset.field] = val; return; }
          // Sodium/fiber/saturated fat left blank = unknown (never fake a zero); other numerics default to 0.
          if (['sodium', 'fiber', 'saturatedFat', 'caffeine'].includes(input.dataset.field) && val === '') return;
          fields[input.dataset.field] = parseFloat(val) || 0;
        });
        if (!fields.name) {
          showToast('Please enter a food name');
          return;
        }
        const food = { ...fields, servingSize: '', servingUnit: '', servings: 1, source: 'manual' };
        if (saveToLibraryCheckbox.checked) {
          const key = food.name.trim().toLowerCase();
          const existing = store.findMyFoodByName(food.name);
          if (existing && manualConfirmFor !== key) {
            manualConfirmFor = key;
            manualNote.textContent = `You already have ${describeMyFood(existing)}. Tap Add again to replace it, or uncheck “Save to My Foods” to just log it.`;
            manualNote.classList.add('is-warn');
            return;
          }
          if (existing) store.deleteMyFood(existing.myFoodId);
          store.saveMyFood(food);
          fb.pushMyFoods(store.getMyFoods());
        }
        logFoodToDay(mealType, food, 'manual');
        fb.pushDay(currentDate, store.getDay(currentDate));
        closeModal();
        render();
      },
    }),
  ].forEach(node => manualBody.appendChild(node));

  // Saved meals — named combos for this meal type, above recents. Hidden when none.
  // `searchRank` is set only for rows shown as search results (for search_pick).
  function buildSavedMealRow(meal, onRemoved, searchRank = null) {
    const totals = store.getMealTemplateTotals(meal);
    const n = totals.count;
    const removeBtn = ui.el('button', {
      className: 'btn-icon btn-remove',
      title: 'Remove saved meal',
      onClick: (e) => {
        e.stopPropagation();
        store.deleteSavedMeal(meal.myFoodId);
        fb.pushMyFoods(store.getMyFoods());
        onRemoved();
      },
    });
    removeBtn.appendChild(ui.svgIcon('i-close', 14));
    // + does the same as tapping the row (opens the checklist) — it's there so the
    // row reads as addable like every other result.
    const addBtn = ui.el('button', { className: 'btn-icon', title: 'Add this meal' });
    addBtn.appendChild(ui.svgIcon('i-plus', 16));
    // Same pill as "My Food" (accent-colored), so the two read as siblings.
    const nameEl = ui.el('span', { className: 'result-name', textContent: meal.name });
    nameEl.appendChild(ui.el('span', { className: 'my-food-badge', textContent: 'My Meal' }));
    const r = (v) => Math.round(v);
    return ui.el('div', {
      className: 'result-row',
      onClick: () => {
        if (searchRank !== null) {
          usage.track('search_pick', { qLen: searchInput.value.trim().length, rank: searchRank, source: 'saved-meal', phase2: state.apiArrived });
        }
        openSavedMealSheet(meal, mealType);
      },
    }, [
      ui.el('div', { className: 'result-info' }, [
        nameEl,
        ui.el('span', {
          className: 'result-macros',
          textContent: `${n} food${n === 1 ? '' : 's'} · ${r(totals.calories)} cal · ${r(totals.protein)}p · ${r(totals.carbs)}c · ${r(totals.fat)}f`,
        }),
      ]),
      ui.el('div', { className: 'result-actions' }, [removeBtn, addBtn]),
    ]);
  }

  const savedMealsHost = ui.el('div', { className: 'saved-meals-section' });
  function renderSavedMealsSection() {
    savedMealsHost.innerHTML = '';
    const meals = store.getSavedMeals(mealType);
    if (meals.length === 0) return;
    savedMealsHost.appendChild(ui.el('div', { className: 'divider', textContent: '— saved meals —' }));
    meals.forEach(meal => savedMealsHost.appendChild(buildSavedMealRow(meal, () => {
      renderSavedMealsSection();
      // keep any matching search results in sync
      state.savedMeals = state.savedMeals.filter(m => m.myFoodId !== meal.myFoodId);
      if (isSearchable(searchInput.value)) renderResults();
    })));
  }
  renderSavedMealsSection();

  // Recents section — foods previously logged in this meal type, most recent first
  const recentsSection = recents.length > 0
    ? (() => {
        const section = ui.el('div', { className: 'recents-section' });
        section.appendChild(ui.el('div', { className: 'divider', textContent: '— recent —' }));

        let showingMore = false;

        function renderRecents() {
          const items = section.querySelectorAll('.result-row');
          items.forEach((item, idx) => {
            item.style.display = (idx < 5 || showingMore) ? 'flex' : 'none';
          });

          let moreBtn = section.querySelector('.show-more-recents');
          if (recents.length > 5) {
            if (!moreBtn) {
              moreBtn = ui.el('button', {
                className: 'show-more-recents',
                textContent: `Show ${recents.length - 5} more`,
                onClick: () => {
                  showingMore = !showingMore;
                  moreBtn.textContent = showingMore ? 'Show less' : `Show ${recents.length - 5} more`;
                  renderRecents();
                },
              });
              section.appendChild(moreBtn);
            }
          }
        }

        recents.forEach(food => {
          const checkbox = makeMultiCheckbox(food);
          section.appendChild(
            ui.el('div', { className: 'result-row', onClick: () => showServingPicker(food, mealType, { via: 'recent' }) }, [
              checkbox,
              ui.el('div', { className: 'result-info' }, [
                ui.el('span', { className: 'result-name', textContent: food.name }),
                ui.el('span', {
                  className: 'result-macros',
                  textContent: ui.formatMacroLine(food),
                }),
              ]),
              ui.el('div', { className: 'fav-actions' }, [
                (() => {
                  const b = ui.el('button', {
                    className: 'btn-icon btn-remove',
                    title: "Don't show this again",
                    onClick: (e) => {
                      e.stopPropagation();
                      store.removeRecentFood(mealType, food.name);
                      usage.track('recent_dismiss', { mealType });
                      openAddFoodModal(mealType, { resume: true });
                    },
                  });
                  b.appendChild(ui.svgIcon('i-close', 14));
                  return b;
                })(),
              ]),
            ])
          );
        });

        renderRecents();
        return section;
      })()
    : null;

  // Favorites section — only show favorites tagged to this meal type (or untagged legacy ones)
  const favs = store.getFavorites().filter(f => !f.mealType || f.mealType === mealType);
  const favsSection = favs.length > 0
    ? ui.el('div', { className: 'favorites-section' }, [
        ui.el('div', { className: 'divider', textContent: '— favorites —' }),
        ...favs.map(fav => {
          const checkbox = makeMultiCheckbox(fav);
          return ui.el('div', { className: 'result-row', onClick: () => showServingPicker(fav, mealType, { via: 'favorite' }) }, [
            checkbox,
            ui.el('div', { className: 'result-info' }, [
              ui.el('span', { className: 'result-name', textContent: fav.name }),
              ui.el('span', {
                className: 'result-macros',
                textContent: ui.formatMacroLine(fav),
              }),
            ]),
            ui.el('div', { className: 'fav-actions' }, [
              (() => {
                const b = ui.el('button', {
                  className: 'btn-icon btn-remove',
                  title: "Remove favorite and don't show again",
                  onClick: (e) => {
                    e.stopPropagation();
                    store.removeFavorite(fav.favId);
                    usage.track('fav', { on: false });
                    // Also suppress from recents in this meal type so the food doesn't pop
                    // back tomorrow as a "recent" — matches the user's expectation that X means gone.
                    store.removeRecentFood(mealType, fav.name);
                    fb.pushFavorites(store.getFavorites());
                    openAddFoodModal(mealType, { resume: true });
                  },
                });
                b.appendChild(ui.svgIcon('i-close', 14));
                return b;
              })(),
            ]),
          ]);
        }),
      ])
    : null;

  // Assemble modal
  modalBody.appendChild(ui.el('h2', { textContent: `Add to ${ui.capitalize(mealType)}` }));
  if (addSession && addSession.switchable) {
    modalBody.appendChild(ui.el('div', { className: 'toggle-group meal-switch' },
      ['breakfast', 'lunch', 'dinner', 'snacks'].map(mt => ui.el('button', {
        type: 'button',
        className: `toggle-btn${mt === mealType ? ' active' : ''}`,
        textContent: ui.capitalize(mt),
        onClick: () => {
          if (mt === mealType) return;
          openAddFoodModal(mt, { resume: true, switchable: true, query: searchInput.value.trim() || undefined });
        },
      }))));
  }
  // Search row first (sticky), then results immediately below for better UX
  modalBody.appendChild(ui.el('div', { className: 'search-row', 'data-usage-section': 'add-search' }, [searchInput, photoBtn, scanBtn]));
  resultsList.setAttribute('data-usage-section', 'add-results');
  savedMealsHost.setAttribute('data-usage-section', 'add-saved-meals');
  manualSection.setAttribute('data-usage-section', 'add-manual');
  if (recentsSection) recentsSection.setAttribute('data-usage-section', 'add-recents');
  if (favsSection) favsSection.setAttribute('data-usage-section', 'add-favorites');
  modalBody.appendChild(resultsList);
  // Recents/favorites/manual below, only shown when search is empty
  modalBody.appendChild(savedMealsHost);
  if (recentsSection) modalBody.appendChild(recentsSection);
  if (favsSection) modalBody.appendChild(favsSection);
  modalBody.appendChild(manualSection);

  modal.classList.add('open');

  // Close handlers
  ui.$('#modal-close').onclick = closeModal;
  modal.onclick = (e) => { if (e.target === modal) closeModal(); };

  // Coming back from an AI lookup: restore the search that led there.
  if (opts.query) {
    searchInput.value = opts.query;
    doSearch(opts.query);
  }
}

function closeModal() {
  cancelAiLookup(); // an AI lookup still in flight is abandoned (logged as cancelled)
  releaseAiPhotoUrl();
  endScan('cancel'); // no-op unless a scan was still in flight
  endAddSession();
  stopActiveCamera();
  ui.$('#modal').classList.remove('open');
}

function stopActiveCamera() {
  if (activeScanTimer) {
    clearInterval(activeScanTimer);
    activeScanTimer = null;
  }
  if (activeScanVideo) {
    activeScanVideo.pause();
    activeScanVideo.srcObject = null;
    activeScanVideo = null;
  }
  if (activeCameraStream) {
    activeCameraStream.getTracks().forEach(t => t.stop());
    activeCameraStream = null;
  }
}

// ── Food Details Modal (edit quantity and view nutrition) ──

function openFoodDetailsModal(mealType, food) {
  const modal = ui.$('#modal');
  const modalBody = ui.$('#modal-body');
  const goals = store.getGoals();

  modalBody.innerHTML = '';
  setModalSurface('food-details');

  const foodModal = ui.renderFoodModal(food, goals, {
    onSave: (newServings, nutritionEdits) => {
      if (nutritionEdits) {
        usage.track('food_edit', { kind: 'nutrition' });
        const perServing = (val) => (parseFloat(newServings) || 1) > 0
          ? val / (parseFloat(newServings) || 1)
          : 0;
        const updates = {
          servings: newServings,
          calories: perServing(nutritionEdits.calories),
          protein: perServing(nutritionEdits.protein),
          carbs: perServing(nutritionEdits.carbs),
          fat: perServing(nutritionEdits.fat),
        };
        if (nutritionEdits.addedSugars !== undefined) {
          updates.addedSugars = perServing(nutritionEdits.addedSugars);
        }
        if (nutritionEdits.sodium !== undefined) {
          updates.sodium = perServing(nutritionEdits.sodium);
        }
        // Fiber: undefined = left blank/unknown in the editor — leave it unknown.
        if (nutritionEdits.fiber !== undefined) {
          updates.fiber = perServing(nutritionEdits.fiber);
        }
        // Saturated fat: same rule — undefined = blank/unknown, stays unknown.
        if (nutritionEdits.saturatedFat !== undefined) {
          updates.saturatedFat = perServing(nutritionEdits.saturatedFat);
        }
        if (nutritionEdits.caffeine !== undefined) {
          updates.caffeine = perServing(nutritionEdits.caffeine);
        }
        store.updateFoodInMeal(currentDate, mealType, food.id, updates);
        if (nutritionEdits.saveToMyFoods) {
          // Updating your own custom food by name is the point of this checkbox, so
          // a same-name custom food is replaced. A same-name saved meal is not —
          // that would silently delete a whole combo.
          const existing = store.findMyFoodByName(food.name);
          if (existing && store.isMealTemplate(existing)) {
            showToast(`A saved meal is already named “${food.name}” — not added to My Foods`);
          } else {
            if (existing) store.deleteMyFood(existing.myFoodId);
            store.saveMyFood(usage.stripUsageFields({ ...food, ...updates }));
            fb.pushMyFoods(store.getMyFoods());
            showToast('Saved to My Foods');
          }
        }
      } else {
        if (Number(newServings) !== Number(food.servings || 1)) usage.track('food_edit', { kind: 'servings' });
        store.updateFoodQuantity(currentDate, mealType, food.id, newServings);
      }
      fb.pushDay(currentDate, store.getDay(currentDate));
      closeModal();
      render();
    },
    onDelete: () => {
      usage.track('food_remove', { mealType, from: 'details' });
      store.removeFoodFromMeal(currentDate, mealType, food.id);
      fb.pushDay(currentDate, store.getDay(currentDate));
      closeModal();
      render();
    },
  });

  modalBody.appendChild(foodModal);
  modal.classList.add('open');

  // Close handlers
  ui.$('#modal-close').onclick = closeModal;
  modal.onclick = (e) => { if (e.target === modal) closeModal(); };
}

// ── Saved meals (named combos of foods stored in My Foods) ──

// One-line description of a food row inside the checklist sheets
function mealItemDetail(item) {
  const base = ui.formatServing(item);
  const servings = item.servings || 1;
  const serv = servings !== 1 ? `${servings} × ${base}`.trim() : base;
  const cals = Math.round((item.calories || 0) * servings);
  return serv ? `${serv} — ${cals} cal` : `${cals} cal`;
}

function mealTotalsText(items) {
  const t = store.getMealTemplateTotals({ items });
  return `${Math.round(t.calories)} cal · ${Math.round(t.protein)}g protein`;
}

// Checklist of foods (all checked by default). Returns { list, checkedIndexes() }.
function buildMealChecklist(items, onChange) {
  const checked = new Set(items.map((_, i) => i));
  const list = ui.el('div', { className: 'meal-checklist' });
  items.forEach((item, i) => {
    const checkbox = ui.el('input', {
      type: 'checkbox',
      className: 'multi-check',
      onChange: (e) => {
        if (e.target.checked) checked.add(i); else checked.delete(i);
        e.target.closest('.result-row')?.classList.toggle('is-selected', e.target.checked);
        onChange();
      },
    });
    checkbox.checked = true;
    list.appendChild(ui.el('label', { className: 'result-row meal-item-row is-selected' }, [
      checkbox,
      ui.el('div', { className: 'result-info' }, [
        ui.el('span', { className: 'result-name', textContent: item.name }),
        ui.el('span', { className: 'result-macros', textContent: mealItemDetail(item) }),
      ]),
    ]));
  });
  return { list, checkedIndexes: () => items.map((_, i) => i).filter(i => checked.has(i)) };
}

// Daily meal card -> "Save as meal" sheet
// Human description of an existing My Foods entry, for replace prompts:
// "a custom food called “Oatmeal+” (300 cal)" / "a saved meal called “Oatmeal+” (3 foods, 343 cal)"
function describeMyFood(entry) {
  if (store.isMealTemplate(entry)) {
    const t = store.getMealTemplateTotals(entry);
    return `a saved meal called “${entry.name}” (${t.count} food${t.count === 1 ? '' : 's'}, ${Math.round(t.calories)} cal)`;
  }
  return `a custom food called “${entry.name}” (${Math.round(entry.calories || 0)} cal)`;
}

function openSaveMealModal(mealType) {
  const foods = store.getDay(currentDate).meals[mealType] || [];
  if (foods.length < 2) return;
  const modal = ui.$('#modal');
  const modalBody = ui.$('#modal-body');
  modalBody.innerHTML = '';
  setModalSurface('save-as-meal');

  const nameInput = ui.el('input', {
    type: 'text',
    className: 'input-search meal-name-input',
    placeholder: 'e.g. Oatmeal+',
    maxlength: '60',
    'aria-label': 'Meal name',
  });
  const totalsEl = ui.el('div', { className: 'meal-sheet-totals' });
  const noteEl = ui.el('div', { className: 'meal-sheet-note' });
  const saveBtn = ui.el('button', { className: 'btn-primary', type: 'button' });
  const renameBtn = ui.el('button', { className: 'btn-secondary', type: 'button', textContent: 'Rename' });
  renameBtn.style.display = 'none';
  // Lowercased name the user has already been warned about. While set, the
  // primary button reads "Replace it"; editing the name clears it.
  let confirmFor = null;

  const checklist = buildMealChecklist(foods, refresh);

  function refresh() {
    const idx = checklist.checkedIndexes();
    totalsEl.textContent = mealTotalsText(idx.map(i => foods[i]));
    const name = nameInput.value.trim();
    if (confirmFor !== null && name.toLowerCase() !== confirmFor) confirmFor = null;
    const clash = confirmFor !== null ? store.findMyFoodByName(name) : null;
    if (clash) {
      noteEl.textContent = `You already have ${describeMyFood(clash)}. Replace it with this meal?`;
      noteEl.classList.remove('is-error');
      noteEl.classList.add('is-warn');
      saveBtn.textContent = 'Replace it';
      renameBtn.style.display = '';
      return;
    }
    confirmFor = null;
    saveBtn.textContent = name ? `Save "${name}"` : 'Save meal';
    renameBtn.style.display = 'none';
    noteEl.textContent = '';
    noteEl.classList.remove('is-error', 'is-warn');
  }
  nameInput.addEventListener('input', refresh);

  renameBtn.addEventListener('click', () => {
    confirmFor = null;
    refresh();
    nameInput.focus();
    nameInput.select();
  });

  saveBtn.addEventListener('click', () => {
    const name = nameInput.value.trim();
    const idx = checklist.checkedIndexes();
    if (!name) {
      noteEl.textContent = 'Give this meal a name.';
      noteEl.classList.add('is-error');
      nameInput.focus();
      return;
    }
    if (idx.length < 2) {
      noteEl.textContent = 'Pick at least 2 foods to save as a meal.';
      noteEl.classList.add('is-error');
      return;
    }
    // Names are unique across My Foods (custom foods AND saved meals): ask first.
    const existing = store.findMyFoodByName(name);
    if (existing && confirmFor !== name.toLowerCase()) {
      confirmFor = name.toLowerCase();
      refresh(); // shows the replace prompt
      return;
    }
    if (existing && !store.isMealTemplate(existing)) store.deleteMyFood(existing.myFoodId);
    store.saveMealTemplate({ name, mealType, items: idx.map(i => foods[i]) });
    usage.track('saved_meal_save', { items: idx.length, replaced: !!existing });
    fb.pushMyFoods(store.getMyFoods());
    closeModal();
    showToast(existing ? `Replaced ${name}` : `Saved ${name}`);
  });

  modalBody.appendChild(ui.el('h2', { textContent: 'Save as meal' }));
  modalBody.appendChild(nameInput);
  modalBody.appendChild(checklist.list);
  modalBody.appendChild(totalsEl);
  modalBody.appendChild(noteEl);
  modalBody.appendChild(ui.el('div', { className: 'serving-actions' }, [renameBtn, saveBtn]));
  refresh();

  modal.classList.add('open');
  ui.$('#modal-close').onclick = closeModal;
  modal.onclick = (e) => { if (e.target === modal) closeModal(); };
  setTimeout(() => nameInput.focus(), 50);
}

// Tapping a saved meal: checklist of its foods -> add the checked ones as separate foods
function openSavedMealSheet(meal, mealType) {
  const modal = ui.$('#modal');
  const modalBody = ui.$('#modal-body');
  modalBody.innerHTML = '';
  setModalSurface('saved-meal');
  const items = meal.items || [];

  const totalsEl = ui.el('div', { className: 'meal-sheet-totals' });
  const noteEl = ui.el('div', { className: 'meal-sheet-note' });
  const addBtn = ui.el('button', { className: 'btn-primary', type: 'button' });
  const checklist = buildMealChecklist(items, refresh);

  function refresh() {
    const idx = checklist.checkedIndexes();
    totalsEl.textContent = mealTotalsText(idx.map(i => items[i]));
    addBtn.textContent = `Add ${idx.length} to ${ui.capitalize(mealType)}`;
    addBtn.classList.toggle('is-disabled', idx.length === 0);
    addBtn.setAttribute('aria-disabled', idx.length === 0 ? 'true' : 'false');
    noteEl.textContent = '';
    noteEl.classList.remove('is-error');
  }

  addBtn.addEventListener('click', () => {
    const idx = checklist.checkedIndexes();
    if (idx.length === 0) {
      noteEl.textContent = 'Check at least one food to add.';
      noteEl.classList.add('is-error');
      return;
    }
    const skipped = items.map((_, i) => i).filter(i => !idx.includes(i));
    store.mealTemplateToFoods(meal, skipped).forEach(food => {
      logFoodToDay(mealType, food, 'saved-meal', 'saved-meal');
    });
    usage.track('saved_meal_add', { items: items.length - skipped.length, unchecked: skipped.length });
    fb.pushDay(currentDate, store.getDay(currentDate));
    closeModal();
    render();
    showToast(`Added ${meal.name}`);
  });

  modalBody.appendChild(ui.el('h2', { textContent: meal.name }));
  modalBody.appendChild(checklist.list);
  modalBody.appendChild(totalsEl);
  modalBody.appendChild(noteEl);
  modalBody.appendChild(ui.el('div', { className: 'serving-actions' }, [
    ui.el('button', {
      className: 'btn-secondary',
      type: 'button',
      textContent: 'Back',
      onClick: () => openAddFoodModal(mealType, { resume: true }),
    }),
    addBtn,
  ]));
  refresh();

  modal.classList.add('open');
  ui.$('#modal-close').onclick = closeModal;
  modal.onclick = (e) => { if (e.target === modal) closeModal(); };
}

// ── Serving Picker (shared by text search and barcode scanner) ──

function showServingPicker(food, mealType, ctx = {}) {
  // If no meal type yet (from action-row scan/log), redirect to picker then come back
  if (!mealType) {
    const modalBody = ui.$('#modal-body');
    modalBody.innerHTML = '';
    setModalSurface('meal-picker');
    const modal = ui.$('#modal');
    modalBody.appendChild(ui.el('h2', { textContent: 'Add to…' }));
    const grid = ui.el('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:8px' });
    for (const mt of ['breakfast', 'lunch', 'dinner', 'snacks']) {
      const btn = ui.el('button', {
        className: 'btn-secondary',
        style: 'padding:14px;font-size:15px;font-weight:600;border-radius:14px;',
        textContent: ui.capitalize(mt),
        onClick: () => showServingPicker(food, mt, ctx),
      });
      grid.appendChild(btn);
    }
    modalBody.appendChild(grid);
    modal.classList.add('open');
    ui.$('#modal-close').onclick = closeModal;
    modal.onclick = (e) => { if (e.target === modal) closeModal(); };
    return;
  }

  const modalBody = ui.$('#modal-body');
  modalBody.innerHTML = '';
  setModalSurface('serving-picker');
  let servings = 1;

  const preview = ui.el('div', { className: 'serving-preview' });

  function updatePreview() {
    const cals = Math.round(food.calories * servings);
    const p = Math.round(food.protein * servings);
    const c = Math.round(food.carbs * servings);
    const f = Math.round(food.fat * servings);
    preview.textContent = '';
    preview.appendChild(ui.el('strong', { textContent: `${cals} cal` }));
    preview.appendChild(document.createTextNode(` · ${p}p · ${c}c · ${f}f`));
  }

  // ── Sodium flag — soft, non-blocking note when this pick runs salty ──
  // Threshold: per-serving sodium ≥ 460mg (FDA "high sodium" = 20% DV) OR
  // ≥ 20% of today's remaining sodium budget. Never fires on unknown sodium
  // (undefined/null) — see the "never fake a zero" guardrail in CLAUDE.md.
  const sodiumNote = ui.el('div', { className: 'sodium-note hidden' });
  const goalsForNote = store.getGoals();
  const sodiumGoal = goalsForNote.sodiumGoal && goalsForNote.sodiumGoal > 0 ? goalsForNote.sodiumGoal : 2300;
  const todaySodium = store.getDayTotals(currentDate).sodium || 0;
  const remainingBudget = sodiumGoal - todaySodium;
  const NOTE_RESERVE_SERVINGS = 5;

  function updateSodiumNote() {
    sodiumNote.innerHTML = '';
    sodiumNote.classList.add('hidden');
    sodiumNote.classList.remove('sodium-note--reserved');
    if (food.sodium == null) return;
    const loggedSodium = Math.round(food.sodium * servings);
    const isSalty = (mg) => mg >= 460 || (remainingBudget > 0 && mg >= remainingBudget * 0.2);
    if (!isSalty(loggedSodium)) {
      // Not salty at this amount. If a plausible amount would be, keep the note's
      // space (invisibly) so the sheet doesn't jump while the quantity changes.
      if (!isSalty(food.sodium * NOTE_RESERVE_SERVINGS)) return;
      sodiumNote.classList.add('sodium-note--reserved');
    }

    const wouldExceed = loggedSodium > remainingBudget;
    const pctOfGoal = sodiumGoal > 0 ? Math.round((loggedSodium / sodiumGoal) * 100) : null;
    const headline = wouldExceed
      ? `Salty pick — ${loggedSodium} mg would push you over today's sodium budget.`
      : `Salty pick — ${loggedSodium} mg, about ${pctOfGoal}% of today's sodium budget.`;

    sodiumNote.classList.remove('hidden');
    sodiumNote.appendChild(ui.el('p', { className: 'sodium-note__headline', textContent: headline }));

    // GDM: no named swap — it ignores carbs, and the app doesn't tell her what to eat.
    const swap = isGdmMode(goalsForNote) ? null : findLowerSodiumSwap(food);
    if (swap) {
      sodiumNote.appendChild(ui.el('p', {
        className: 'sodium-note__swap',
        textContent: `Lower-sodium swap: ${swap.name} (${swap.sodium} mg, ${swap.protein}g protein per ${ui.formatServing(swap) || 'serving'}).`,
      }));
    }
  }

  const servingInput = ui.el('input', {
    type: 'number',
    className: 'input-servings',
    value: '1',
    min: '0.25',
    step: '0.25',
    onInput: (e) => {
      servings = parseFloat(e.target.value) || 1;
      updatePreview();
      updateSodiumNote();
    },
  });

  updatePreview();
  updateSodiumNote();

  // GDM: what her own readings show about this food. A pattern, not advice: there
  // is deliberately no "swap to" button (removed Dec 2026).
  let gdmNote = null;
  if (isGdmMode(goalsForNote)) {
    const insight = glu.insightFor(food.name, mealType, gdmState().learned);
    if (insight) {
      gdmNote = gdmUi.renderGlucoseNote(insight, mealType);
    }
  }

  // ── Fill in missing nutrients with AI ──
  // Database foods often lack sodium / fiber / sat fat (the "~" on Daily). One quiet
  // line offers to look up only those fields for this serving. Filled values are
  // marked (aiFilled) and anything the AI can't find stays unknown — never a fake 0.
  const fillLine = ui.el('div', { className: 'ai-fill' });
  const FILL_LABELS = { sodium: 'sodium', fiber: 'fiber', saturatedFat: 'sat fat', addedSugars: 'added sugar' };
  const FILL_UNITS = { sodium: 'mg', fiber: 'g', saturatedFat: 'g', addedSugars: 'g' };
  const listLabels = (keys) => {
    const names = keys.map(k => FILL_LABELS[k]);
    return names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  };
  function renderFillLine() {
    fillLine.innerHTML = '';
    const missing = food.source === 'ai' ? [] : missingNutrients(food);
    // Added sugar alone isn't worth a line (USDA generic foods almost never list it);
    // it rides along when sodium / fiber / sat fat is also unknown.
    if (!missing.some(k => k !== 'addedSugars') || !food.name) return;
    const label = listLabels(missing);
    fillLine.appendChild(ui.el('button', {
      className: 'ai-link',
      type: 'button',
      onClick: () => runFill(missing),
    }, [`${ui.capitalize(label)} unknown · `, ui.el('b', { textContent: 'Fill in with AI' })]));
  }
  async function runFill(missing) {
    cancelAiLookup();
    const ctrl = new AbortController();
    aiAbort = ctrl;
    fillLine.innerHTML = '';
    fillLine.appendChild(ui.el('div', { className: 'ai-fill__done', textContent: `Looking up ${listLabels(missing)}…` }));
    try {
      const res = await fillMissingNutrients(food, missing, { signal: ctrl.signal });
      if (ctrl.signal.aborted) return;
      const found = missing.filter(k => res.values[k] != null);
      fillLine.innerHTML = '';
      if (!found.length) {
        fillLine.appendChild(ui.el('div', { className: 'ai-fill__done', textContent: `AI couldn't find ${listLabels(missing)} for this one either. It stays unknown.` }));
        return;
      }
      const filled = {};
      found.forEach(k => { filled[k] = res.values[k]; });
      food = { ...food, ...filled, aiFilled: [...new Set([...(food.aiFilled || []), ...found])], aiFillConfidence: res.confidence };
      const parts = found.map(k => `${Math.round(res.values[k] * 10) / 10} ${FILL_UNITS[k]} ${FILL_LABELS[k]}`);
      const still = missing.filter(k => res.values[k] == null);
      const done = ui.el('div', { className: 'ai-fill__done' }, [
        ui.el('span', { className: 'my-food-badge', textContent: 'AI' }),
        document.createTextNode(`${parts.join(' · ')} per serving (${res.confidence} confidence)`),
      ]);
      if (still.length) done.appendChild(document.createTextNode(`. ${ui.capitalize(listLabels(still))} still unknown.`));
      if (res.source) {
        done.appendChild(document.createTextNode(' · '));
        done.appendChild(ui.el('a', { className: 'ai-source', href: res.source.url, target: '_blank', rel: 'noopener', textContent: res.source.title }));
      }
      fillLine.appendChild(done);
      updateSodiumNote(); // a now-known sodium can trip the salty flag
    } catch (e) {
      if (ctrl.signal.aborted || (e && e.code === 'cancelled')) return;
      fillLine.innerHTML = '';
      const msg = e instanceof AiLookupError ? e.message : "AI lookup didn't work this time.";
      fillLine.appendChild(ui.el('div', { className: 'ai-fill__done', textContent: msg }));
      if (!(e instanceof AiLookupError) || e.code === 'failed' || e.code === 'offline') {
        fillLine.appendChild(ui.el('button', { className: 'ai-link', type: 'button', onClick: () => runFill(missing) }, [ui.el('b', { textContent: 'Try again' })]));
      }
    } finally {
      if (aiAbort === ctrl) aiAbort = null;
    }
  }
  renderFillLine();

  const label = food.brand ? `${food.name} (${food.brand})` : food.name;
  modalBody.appendChild(ui.el('div', { className: 'serving-picker' }, [
    ui.el('h3', { textContent: label }),
    ui.el('div', { className: 'serving-size-info', textContent: `Serving: ${ui.formatServing(food) || '—'}` }),
    ui.el('div', { className: 'serving-input-row' }, [
      ui.el('label', { textContent: 'Servings:' }),
      servingInput,
    ]),
    preview,
    sodiumNote,
    ...(gdmNote ? [gdmNote] : []),
    fillLine,
    ui.el('div', { className: 'serving-actions' }, [
      ui.el('button', {
        className: 'btn-secondary',
        textContent: 'Back',
        onClick: () => { cancelAiLookup(); openAddFoodModal(mealType, { resume: true }); },
      }),
      ui.el('button', {
        className: 'btn-primary',
        textContent: 'Add',
        onClick: () => {
          cancelAiLookup();
          logFoodToDay(mealType, { ...food, servings }, ctx.via || 'search');
          fb.pushDay(currentDate, store.getDay(currentDate));
          render();
          openAddFoodModal(mealType, { resume: true });
        },
      }),
    ]),
  ]));
}

// ── Barcode Scanner ──

// Usage: exactly one `scan` outcome per scanner opening. closeModal() settles an
// unfinished scan as 'cancel'.
let activeScan = null;
function endScan(outcome) {
  if (activeScan && !activeScan.done) {
    activeScan.done = true;
    usage.track('scan', { outcome });
  }
}

async function openBarcodeScanner(mealType) {
  endScan('cancel'); // a previous scanner left without finishing
  activeScan = { done: false };
  stopActiveCamera();
  const modalBody = ui.$('#modal-body');
  modalBody.innerHTML = '';
  setModalSurface('scanner');

  const scannerTitle = mealType ? `Scan for ${ui.capitalize(mealType)}` : 'Scan Barcode';
  modalBody.appendChild(ui.el('h2', { textContent: scannerTitle }));

  const statusEl = ui.el('div', { className: 'scanner-status', textContent: 'Starting camera…' });
  const video = document.createElement('video');
  video.setAttribute('autoplay', '');
  video.setAttribute('muted', '');
  video.setAttribute('playsinline', '');  // required on iOS
  video.className = 'scanner-video';
  activeScanVideo = video;

  const container = ui.el('div', { className: 'scanner-container' }, [
    video,
    ui.el('div', { className: 'scanner-viewfinder' }),
    statusEl,
  ]);
  modalBody.appendChild(container);
  modalBody.appendChild(ui.el('button', {
    className: 'btn-secondary scanner-back',
    textContent: '← Search instead',
    onClick: () => { endScan('cancel'); stopActiveCamera(); openAddFoodModal(mealType, { resume: true }); },
  }));

  // Load BarcodeDetector polyfill on first use if not natively available
  if (!('BarcodeDetector' in window)) {
    try {
      await import('https://cdn.jsdelivr.net/npm/barcode-detector@3/dist/es/polyfill.min.js');
    } catch (e) {
      logError('scan-polyfill', e);
      endScan('error');
      statusEl.textContent = 'Barcode scanning not supported on this browser.';
      return;
    }
  }

  let detector;
  try {
    detector = new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
  } catch (e) {
    logError('scan-detector-init', e);
    endScan('error');
    statusEl.textContent = 'Barcode scanning not supported on this device.';
    return;
  }

  // Request rear camera
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
    });
    activeCameraStream = stream;
    video.srcObject = stream;
    await video.play().catch(() => {}); // autoplay may already be playing

    statusEl.textContent = 'Point camera at barcode';
    statusEl.className = 'scanner-status scanning';

    // Poll every 250ms — gives CPU a break vs rAF
    let detectErrors = 0;
    activeScanTimer = setInterval(async () => {
      if (!activeCameraStream || video.readyState < 2) return;

      let barcodes;
      try {
        barcodes = await detector.detect(video);
        detectErrors = 0;
      } catch (e) {
        // One failure is usually just a not-ready frame. Repeated failures mean
        // the detector itself is broken (e.g. the polyfill's WASM never loaded) —
        // surface it and stop, so the camera doesn't hang on with no feedback.
        if (++detectErrors >= 8) {
          logError('scan-detect', e);
          endScan('error');
          clearInterval(activeScanTimer);
          activeScanTimer = null;
          stopActiveCamera();
          statusEl.textContent = `Scanner error: ${e.message || e.name || 'barcode detector failed to start'}. Use “← Search instead.”`;
          statusEl.className = 'scanner-status error';
        }
        return;
      }
      if (!barcodes.length) return;

      const code = barcodes[0].rawValue;
      clearInterval(activeScanTimer);
      activeScanTimer = null;
      if (navigator.vibrate) navigator.vibrate(60);

      statusEl.textContent = `Found ${code} — looking up…`;
      statusEl.className = 'scanner-status found';

      try {
        const food = await lookupBarcode(code);
        stopActiveCamera();

        if (food) {
          endScan('found');
          showServingPicker(food, mealType, { via: 'scan' });
        } else {
          endScan('not-found');
          statusEl.textContent = `Barcode ${code} not found in database.`;
          statusEl.className = 'scanner-status error';
          modalBody.appendChild(ui.el('button', {
            className: 'btn-primary',
            textContent: 'Search manually',
            onClick: () => openAddFoodModal(mealType, { resume: true }),
            style: 'margin-top:12px',
          }));
        }
      } catch (e) {
        // Lookup threw (network, etc.) — release the camera and let the user recover.
        logError('scan-lookup', e);
        endScan('error');
        stopActiveCamera();
        statusEl.textContent = `Lookup failed: ${e.message || 'network error'}.`;
        statusEl.className = 'scanner-status error';
        modalBody.appendChild(ui.el('button', {
          className: 'btn-primary',
          textContent: 'Search manually',
          onClick: () => openAddFoodModal(mealType, { resume: true }),
          style: 'margin-top:12px',
        }));
      }
    }, 250);

  } catch (err) {
    const denied = err.name === 'NotAllowedError';
    // A denied permission is the user's choice, not a fault — only log real failures.
    if (!denied) logError('scan-camera', err);
    endScan('error');
    statusEl.textContent = denied
      ? 'Camera access denied — please allow camera in your device settings.'
      : `Camera unavailable: ${err.message}`;
    statusEl.className = 'scanner-status error';
  }
}

// ── AI lookup ("Look it up with AI") ──
//
// Text: add-sheet CTA -> loading -> review -> add. Photo: camera button -> optional
// note -> loading -> review -> add. The review sheet is mandatory: nothing the AI
// returns reaches the day without the user looking at (and being able to edit) it.
// Every add still goes through logFoodToDay (via 'ai-lookup' | 'ai-photo').

let aiAbort = null;       // AbortController for the in-flight lookup (Cancel / closeModal)
let aiPhotoUrl = null;    // object URL for the photo thumbnail
let aiPhotoInput = null;  // one persistent hidden file input, reused per pick
let aiPhotoTakenAt = null; // when the picked photo was taken (EXIF), used as the meal time

function cancelAiLookup() {
  if (aiAbort) { aiAbort.abort(); aiAbort = null; }
}

function releaseAiPhotoUrl() {
  if (aiPhotoUrl) { try { URL.revokeObjectURL(aiPhotoUrl); } catch { /* ignore */ } aiPhotoUrl = null; }
}

function aiSheetHead(mealType) {
  return ui.el('h2', { textContent: `Add to ${ui.capitalize(mealType)}` });
}

function openAiSheet(mealType, surface) {
  const modalBody = ui.$('#modal-body');
  modalBody.innerHTML = '';
  setModalSurface(surface);
  modalBody.appendChild(aiSheetHead(mealType));
  return modalBody;
}

function showAiLoading(mealType, message, onCancel) {
  const modalBody = openAiSheet(mealType, 'ai-loading');
  modalBody.appendChild(ui.el('div', { className: 'analyze-loading', 'data-usage-section': 'ai-loading' }, [
    ui.el('div', { className: 'analyze-spinner' }),
    ui.el('div', { className: 'analyze-status', textContent: message }),
  ]));
  modalBody.appendChild(ui.el('button', {
    className: 'btn-secondary scanner-back',
    type: 'button',
    textContent: 'Cancel',
    onClick: () => { cancelAiLookup(); onCancel(); },
  }));
}

function showAiError(mealType, err, { query = '', onBack, retry } = {}) {
  const modalBody = openAiSheet(mealType, 'ai-error');
  modalBody.appendChild(ui.el('p', { className: 'analyze-error', textContent: err.message }));
  if (err.code === 'signed-out') {
    modalBody.appendChild(ui.el('p', { className: 'analyze-caption', textContent: 'Tap your profile icon (top right) to sign in.' }));
  }
  const canRetry = retry && (err.code === 'failed' || err.code === 'offline');
  const actions = [
    ui.el('button', {
      className: 'btn-secondary',
      type: 'button',
      textContent: 'Back',
      onClick: onBack || (() => openAddFoodModal(mealType, { resume: true, query })),
    }),
  ];
  if (canRetry) actions.push(ui.el('button', { className: 'btn-primary', type: 'button', textContent: 'Try again', onClick: retry }));
  modalBody.appendChild(ui.el('div', { className: 'serving-actions', style: 'margin-top:16px' }, actions));
}

// ── Text lookup ──

// fresh: skip the shared saved answer and look it up again (overwrites the saved one).
async function startAiTextLookup(mealType, query, { fresh = false } = {}) {
  cancelAiLookup();
  const ctrl = new AbortController();
  aiAbort = ctrl;
  const back = () => openAddFoodModal(mealType, { resume: true, query });
  showAiLoading(mealType, 'Searching the web…', back);
  try {
    const { items, cached, cachedAt } = await lookupFoodText(query, { signal: ctrl.signal, fresh });
    if (ctrl.signal.aborted) return;
    if (!items.length) {
      showAiError(mealType, new AiLookupError('empty', "Couldn't find reliable numbers for that. You can add it manually."), { query });
      return;
    }
    showAiReview(items, { mode: 'text', mealType, query, onBack: back, cached, cachedAt });
  } catch (e) {
    if (ctrl.signal.aborted || (e && e.code === 'cancelled')) return;
    showAiError(mealType, e instanceof AiLookupError ? e : new AiLookupError('failed', 'AI lookup failed. Try again, or add it manually.'),
      { query, retry: () => startAiTextLookup(mealType, query, { fresh }) });
  } finally {
    if (aiAbort === ctrl) aiAbort = null;
  }
}

// ── Photo lookup ──

function pickAiPhoto(mealType, query, note = '') {
  if (!fb.getCurrentUser()) {
    showAiError(mealType, new AiLookupError('signed-out', 'Sign in to use AI lookup.'), { query });
    return;
  }
  if (!aiPhotoInput) {
    aiPhotoInput = document.createElement('input');
    aiPhotoInput.type = 'file';
    aiPhotoInput.accept = 'image/*'; // no `capture`: the user chooses camera or library
    aiPhotoInput.style.display = 'none';
    document.body.appendChild(aiPhotoInput);
  }
  const input = aiPhotoInput;
  input.value = '';
  input.onchange = () => {
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    aiPhotoTakenAt = null;
    photoTakenAt(file).then(t => { aiPhotoTakenAt = t; }).catch(() => {});
    showAiPhotoNote(file, mealType, query, note);
  };
  input.click();
}

// When a photo was taken: EXIF DateTimeOriginal, else the file's own time when
// it's plausible (a fresh camera shot is "now"). Null when neither is usable.
async function photoTakenAt(file) {
  const now = Date.now();
  const ok = (t) => t && t <= now + 60000 && t >= now - 3 * 24 * 3600 * 1000;
  try {
    const t = glu.exifDateTaken(await file.slice(0, 256 * 1024).arrayBuffer());
    if (ok(t)) return t;
  } catch { /* no EXIF */ }
  return ok(file.lastModified) ? file.lastModified : null;
}

// Step between picking a photo and sending it: thumbnail + an optional note.
// A few words ("beef & veggie stew, about 1½ cups") matter a lot for soups,
// stews and casseroles, where the ingredients are invisible.
function showAiPhotoNote(file, mealType, query, note = '') {
  cancelAiLookup();
  releaseAiPhotoUrl();
  aiPhotoUrl = URL.createObjectURL(file);
  const modalBody = openAiSheet(mealType, 'ai-photo-note');

  const noteInput = ui.el('textarea', {
    className: 'input-search ai-note-input',
    rows: '3',
    maxlength: String(AI_MAX_HINT),
    placeholder: 'Optional: what’s in it, how much — e.g. beef & veggie stew, about 1½ cups',
    'aria-label': 'Optional note about the photo',
  });
  noteInput.value = note;

  modalBody.appendChild(ui.el('div', { className: 'ai-photo-note', 'data-usage-section': 'ai-photo-note' }, [
    ui.el('img', { className: 'ai-photo-thumb', src: aiPhotoUrl, alt: 'Your photo' }),
    ui.el('button', {
      className: 'ai-link',
      type: 'button',
      textContent: 'Choose a different photo',
      onClick: () => pickAiPhoto(mealType, query, noteInput.value),
    }),
    noteInput,
    ui.el('div', { className: 'serving-actions' }, [
      ui.el('button', {
        className: 'btn-secondary',
        type: 'button',
        textContent: 'Cancel',
        onClick: () => { releaseAiPhotoUrl(); openAddFoodModal(mealType, { resume: true, query }); },
      }),
      ui.el('button', {
        className: 'btn-primary',
        type: 'button',
        textContent: 'Analyze',
        onClick: () => startAiPhotoLookup(file, mealType, query, noteInput.value.trim()),
      }),
    ]),
  ]));
}

async function startAiPhotoLookup(file, mealType, query, note) {
  cancelAiLookup();
  const ctrl = new AbortController();
  aiAbort = ctrl;
  const back = () => showAiPhotoNote(file, mealType, query, note);
  showAiLoading(mealType, 'Looking at your photo…', back);
  try {
    const { items } = await lookupFoodPhoto(file, { hint: note, signal: ctrl.signal });
    if (ctrl.signal.aborted) return;
    if (!items.length) {
      showAiError(mealType, new AiLookupError('empty', "Couldn't spot any food in that photo. Try a closer shot, or add a note."), { onBack: back });
      return;
    }
    showAiReview(items, { mode: 'photo', mealType, query, onBack: back });
  } catch (e) {
    if (ctrl.signal.aborted || (e && e.code === 'cancelled')) return;
    showAiError(mealType, e instanceof AiLookupError ? e : new AiLookupError('failed', 'AI lookup failed. Try again, or add it manually.'),
      { onBack: back, retry: () => startAiPhotoLookup(file, mealType, query, note) });
  } finally {
    if (aiAbort === ctrl) aiAbort = null;
  }
}

// ── Review sheet ──

// [key, label, unit]. The first four are always numbers (blank -> 0, as in the manual
// form); the rest are optional and a blank stays UNKNOWN (never coerced to 0).
const AI_FIELDS = [
  ['calories', 'Cal', ''], ['protein', 'Protein', 'g'], ['carbs', 'Carbs', 'g'],
  ['fat', 'Fat', 'g'], ['fiber', 'Fiber', 'g'], ['sodium', 'Sodium', 'mg'],
  ['addedSugars', 'Added sugar', 'g'], ['saturatedFat', 'Sat fat', 'g'],
];
const AI_REQUIRED = new Set(['calories', 'protein', 'carbs', 'fat']);

// Editable 3-column nutrient grid for one item. read() -> numbers (null = unknown).
function buildAiEditor(item, onChange) {
  const inputs = {};
  const cells = AI_FIELDS.map(([key, label, unit]) => {
    const input = ui.el('input', {
      type: 'number',
      className: 'ai-field__input',
      inputmode: 'decimal',
      step: 'any',
      min: '0',
      placeholder: '—',
      'aria-label': `${label}${unit ? ` (${unit})` : ''}`,
    });
    if (item[key] != null) input.value = String(item[key]);
    input.addEventListener('input', onChange);
    inputs[key] = input;
    return ui.el('label', { className: 'ai-field' }, [
      ui.el('span', { className: 'ai-field__label', textContent: unit ? `${label} (${unit})` : label }),
      input,
    ]);
  });
  const read = () => {
    const out = {};
    for (const [key] of AI_FIELDS) {
      const raw = inputs[key].value.trim();
      const n = raw === '' ? NaN : parseFloat(raw);
      if (Number.isFinite(n)) out[key] = Math.max(0, n);
      else out[key] = AI_REQUIRED.has(key) ? 0 : null;
    }
    return out;
  };
  return { el: ui.el('div', { className: 'ai-fields' }, cells), read };
}

// The name, editable: the AI can miss what a dish is really called. Grows to fit long
// names. read() falls back to the AI's name if it's been emptied.
function buildAiNameField(item, onChange) {
  const input = ui.el('textarea', {
    className: 'ai-name__input',
    rows: '1',
    maxlength: '120',
    placeholder: item.name,
    'aria-label': 'Name',
    'data-usage-el': 'ai-name',
  });
  input.value = item.name;
  const read = () => input.value.replace(/\s+/g, ' ').trim() || item.name;
  const fit = () => { input.style.height = 'auto'; input.style.height = `${input.scrollHeight + 2}px`; };
  input.addEventListener('input', () => { fit(); if (onChange) onChange(read()); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
  requestAnimationFrame(fit);
  return { input, read, fit };
}

// "Trader Joe's · 1 cup · from traderjoes.com · high confidence"
function aiMetaLine(item) {
  const serving = ui.formatServing(item) || '1 serving';
  const parts = [item.brand ? `${item.brand} · ${serving}` : serving];
  const meta = ui.el('div', { className: 'ai-meta' });
  meta.appendChild(document.createTextNode(parts[0]));
  const sep = () => meta.appendChild(document.createTextNode(' · '));
  sep();
  if (item.source) {
    meta.appendChild(document.createTextNode('from '));
    meta.appendChild(ui.el('a', {
      className: 'ai-source',
      href: item.source.url,
      target: '_blank',
      rel: 'noopener',
      textContent: item.source.title,
    }));
  } else {
    meta.appendChild(document.createTextNode('AI estimate'));
  }
  sep();
  meta.appendChild(ui.el('span', { className: `ai-conf ai-conf--${item.confidence}`, textContent: `${item.confidence} confidence` }));
  return meta;
}

function aiFoodFromItem(item, name, vals, servings) {
  const food = {
    name,
    ...(item.brand ? { brand: item.brand } : {}),
    servingSize: item.servingSize,
    servingUnit: item.servingUnit,
    calories: vals.calories,
    protein: vals.protein,
    carbs: vals.carbs,
    fat: vals.fat,
    servings,
    source: 'ai',
    aiConfidence: item.confidence,
  };
  for (const key of ['fiber', 'sodium', 'saturatedFat', 'addedSugars']) {
    if (vals[key] != null) food[key] = vals[key]; // unknown stays absent
  }
  if (item.source) food.aiSource = { title: item.source.title, url: item.source.url };
  return food;
}

const aiMacroText = (v, s) =>
  `${Math.round(v.calories * s)} cal · ${Math.round(v.protein * s)}p · ${Math.round(v.carbs * s)}c · ${Math.round(v.fat * s)}f`;

// "Saved answer from Nov 12 · Look it up again" — shown when the answer came from the
// shared cache instead of a fresh AI call.
function aiCachedLine(mealType, query, cachedAt) {
  const when = cachedAt ? new Date(cachedAt) : null;
  const date = when && !isNaN(when) ? when.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : null;
  return ui.el('div', { className: 'ai-meta ai-cached' }, [
    document.createTextNode(date ? `Saved answer from ${date} · ` : 'Saved answer · '),
    ui.el('button', {
      className: 'ai-link',
      type: 'button',
      textContent: 'Look it up again',
      onClick: () => startAiTextLookup(mealType, query, { fresh: true }),
    }),
  ]);
}

function showAiReview(items, { mode, mealType, query, onBack, cached = false, cachedAt = null }) {
  const modalBody = openAiSheet(mealType, 'ai-review');
  const via = mode === 'photo' ? 'ai-photo' : 'ai-lookup';
  const mealLabel = ui.capitalize(mealType);
  const back = onBack || (() => openAddFoodModal(mealType, { resume: true, query }));
  const wrap = ui.el('div', { className: 'ai-review', 'data-usage-section': 'ai-review' });
  modalBody.appendChild(wrap);

  const finish = (count, msg) => {
    fb.pushDay(currentDate, store.getDay(currentDate));
    closeModal();
    render();
    showToast(msg || `Added ${count} item${count === 1 ? '' : 's'}`);
  };
  const aiPill = () => ui.el('span', { className: 'my-food-badge', textContent: 'AI' });

  // ── One item: full review with servings + Save to My Foods ──
  if (items.length === 1) {
    const item = items[0];
    let servings = 1;
    const preview = ui.el('div', { className: 'serving-preview' });
    const editor = buildAiEditor(item, () => refresh());
    const servingsInput = ui.el('input', {
      type: 'number', className: 'input-servings', value: '1', min: '0.25', step: '0.25', inputmode: 'decimal',
      onInput: (e) => { servings = parseFloat(e.target.value) > 0 ? parseFloat(e.target.value) : 1; refresh(); },
    });
    function refresh() {
      const v = editor.read();
      preview.textContent = '';
      preview.appendChild(ui.el('strong', { textContent: `${Math.round(v.calories * servings)} cal` }));
      preview.appendChild(document.createTextNode(` · ${Math.round(v.protein * servings)}p · ${Math.round(v.carbs * servings)}c · ${Math.round(v.fat * servings)}f`));
    }
    refresh();

    const saveBox = ui.el('input', { type: 'checkbox', id: 'ai-save-to-library' });
    saveBox.checked = mode === 'text';
    const dupNote = ui.el('div', { className: 'meal-sheet-note' });
    let confirmFor = null; // lowercased name already warned about (second Add tap replaces)
    saveBox.addEventListener('change', () => {
      confirmFor = null; dupNote.textContent = ''; dupNote.classList.remove('is-warn');
    });

    const nameField = buildAiNameField(item, () => {
      confirmFor = null; dupNote.textContent = ''; dupNote.classList.remove('is-warn');
    });
    wrap.appendChild(ui.el('label', { className: 'ai-name' }, [
      ui.el('span', { className: 'ai-field__label' }, ['Name', aiPill()]),
      nameField.input,
    ]));
    wrap.appendChild(aiMetaLine(item));
    if (cached && mode === 'text' && query) wrap.appendChild(aiCachedLine(mealType, query, cachedAt));
    if (item.note) wrap.appendChild(ui.el('p', { className: 'ai-note', textContent: item.note }));
    wrap.appendChild(editor.el);
    wrap.appendChild(ui.el('div', { className: 'serving-input-row' }, [
      ui.el('label', { textContent: 'Servings:' }),
      servingsInput,
    ]));
    wrap.appendChild(preview);
    wrap.appendChild(ui.el('label', { className: 'save-to-library-label' }, [
      saveBox,
      ui.el('span', { textContent: 'Save to My Foods' }),
    ]));
    wrap.appendChild(dupNote);
    wrap.appendChild(ui.el('div', { className: 'serving-actions' }, [
      ui.el('button', { className: 'btn-secondary', type: 'button', textContent: 'Back', onClick: back }),
      ui.el('button', {
        className: 'btn-primary',
        type: 'button',
        textContent: `Add to ${mealLabel}`,
        onClick: () => {
          const food = aiFoodFromItem(item, nameField.read(), editor.read(), servings);
          let toastMsg = null;
          if (saveBox.checked) {
            const key = food.name.trim().toLowerCase();
            const existing = store.findMyFoodByName(food.name);
            if (existing && store.isMealTemplate(existing)) {
              // Never clobber a saved meal: log the food, skip the save.
              toastMsg = `Added — a saved meal is already named “${food.name}”, so it wasn't saved to My Foods`;
            } else {
              if (existing && confirmFor !== key) {
                confirmFor = key;
                dupNote.textContent = `You already have ${describeMyFood(existing)}. Tap Add again to replace it, or uncheck “Save to My Foods” to just log it.`;
                dupNote.classList.add('is-warn');
                return;
              }
              if (existing) store.deleteMyFood(existing.myFoodId);
              store.saveMyFood({ ...food, servings: 1 });
              fb.pushMyFoods(store.getMyFoods());
              toastMsg = 'Added and saved to My Foods';
            }
          }
          logFoodToDay(mealType, food, via, 'ai');
          finish(1, toastMsg);
        },
      }),
    ]));
    return;
  }

  // ── Several items (photo): checklist, each expandable to the same editable fields ──
  wrap.appendChild(ui.el('p', {
    className: 'analyze-caption',
    textContent: `Found ${items.length} items. These are estimates. Check the portions, and edit anything that looks off.`,
  }));
  const rows = items.map((item) => ({ item, checked: true, servings: 1, open: false }));
  const addBtn = ui.el('button', { className: 'btn-primary', type: 'button' });
  const refreshAdd = () => {
    const n = rows.filter(r => r.checked).length;
    addBtn.textContent = n ? `Add ${n} to ${mealLabel}` : 'Nothing selected';
    addBtn.classList.toggle('is-disabled', n === 0);
  };

  const list = ui.el('div', { className: 'analyze-results' });
  rows.forEach((r) => {
    const macroEl = ui.el('span', { className: 'analyze-item-macros' });
    const editor = buildAiEditor(r.item, () => refreshRow());
    const servingsInput = ui.el('input', {
      type: 'number', className: 'input-servings', value: '1', min: '0.25', step: '0.25', inputmode: 'decimal',
      onInput: (e) => { r.servings = parseFloat(e.target.value) > 0 ? parseFloat(e.target.value) : 1; refreshRow(); },
    });
    r.editor = editor;
    const nameEl = ui.el('span', { className: 'analyze-item-name', textContent: r.item.name });
    r.nameField = buildAiNameField(r.item, (name) => { nameEl.textContent = name; });
    function refreshRow() { macroEl.textContent = aiMacroText(editor.read(), r.servings); }
    refreshRow();

    const detail = ui.el('div', { className: 'ai-item__detail hidden' }, [
      ui.el('label', { className: 'ai-name' }, [
        ui.el('span', { className: 'ai-field__label', textContent: 'Name' }),
        r.nameField.input,
      ]),
      editor.el,
      ui.el('div', { className: 'serving-input-row' }, [ui.el('label', { textContent: 'Servings:' }), servingsInput]),
    ]);
    const toggle = ui.el('button', {
      className: 'ai-link ai-item__toggle',
      type: 'button',
      textContent: 'Edit',
      'aria-expanded': 'false',
      onClick: () => {
        r.open = !r.open;
        detail.classList.toggle('hidden', !r.open);
        if (r.open) r.nameField.fit(); // it had no size while hidden
        toggle.textContent = r.open ? 'Done' : 'Edit';
        toggle.setAttribute('aria-expanded', String(r.open));
      },
    });
    const box = ui.el('input', {
      type: 'checkbox', className: 'analyze-item-check', 'aria-label': `Include ${r.item.name}`,
      onChange: (e) => { r.checked = e.target.checked; card.classList.toggle('unchecked', !r.checked); refreshAdd(); },
    });
    box.checked = true;
    const card = ui.el('div', { className: 'ai-item' }, [
      ui.el('div', { className: 'analyze-item' }, [
        box,
        ui.el('div', { className: 'analyze-item-info' }, [
          nameEl,
          ui.el('span', { className: 'analyze-item-portion', textContent: `est. ${ui.formatServing(r.item) || '1 serving'} · ${r.item.confidence} confidence` }),
          macroEl,
        ]),
        toggle,
      ]),
      r.item.note ? ui.el('p', { className: 'ai-note ai-item__note', textContent: r.item.note }) : null,
      detail,
    ]);
    list.appendChild(card);
  });
  wrap.appendChild(list);
  refreshAdd();
  addBtn.addEventListener('click', () => {
    const chosen = rows.filter(r => r.checked);
    if (!chosen.length) { showToast('No items selected'); return; }
    chosen.forEach(r => logFoodToDay(mealType, aiFoodFromItem(r.item, r.nameField.read(), r.editor.read(), r.servings), via, 'ai'));
    finish(chosen.length);
  });
  addBtn.setAttribute('data-tappable', '');
  wrap.appendChild(ui.el('div', { className: 'serving-actions', style: 'margin-top:16px' }, [
    ui.el('button', { className: 'btn-secondary', type: 'button', textContent: 'Back', onClick: back }),
    addBtn,
  ]));
}

// ── Toast ──

function showToast(msg) {
  const toast = ui.$('#toast');
  toast.textContent = msg;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 2000);
}

// Quick green-border flash on a field after autosave — quieter than a toast for every blur.
function flashSaved(el) {
  if (!el || !el.classList) return;
  el.classList.add('saved');
  setTimeout(() => el.classList.remove('saved'), 800);
}
