(() => {
  'use strict';

  // ---------- Constants ----------
  const STORAGE_KEY = 'expenses_v1';       // existing expenses (kept exactly as before)
  const INCOMES_KEY = 'incomes_v1';        // income entries + their split
  const ACCOUNTS_KEY = 'accounts_v1';      // account notes and manual movements
  const PREFS_KEY = 'expenses_prefs_v1';
  const PERIOD_KEY = 'expenses_period';

  const CATEGORIES = {
    food: 'أكل وشرب',
    transport: 'مواصلات',
    fun: 'تسلية وخروجات',
    bills: 'فواتير (نت/كهربا)',
    gifts: 'هدايا',
    other: 'أخرى'
  };
  const CATEGORY_KEYS = Object.keys(CATEGORIES);
  // Short labels for the filter chips; rows keep the full names.
  const FILTER_LABELS = {
    food: 'أكل',
    transport: 'مواصلات',
    fun: 'تسلية',
    bills: 'فواتير',
    gifts: 'هدايا',
    other: 'أخرى'
  };
  const METHODS = { cash: 'كاش', card: 'كارت' };
  const ACCOUNTS = { invest: 'استثمار', savings: 'ادخار', personal: 'شخصي' };
  const ACCOUNT_KEYS = Object.keys(ACCOUNTS);
  const MAX_AMOUNT = 100000000;
  const MAX_NOTE = 200;
  const MAX_LABEL = 30;
  const MAX_INCOME_NOTE = 120;
  const MAX_ACCT_NOTE = 160;
  const LOCALE = 'ar-EG-u-nu-latn'; // Arabic, Western digits 0-9

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  // ---------- State ----------
  let expenses = [];
  let incomes = [];
  let accountData = { notes: [], moves: [] };
  let editingId = null;
  let editingIncomeId = null;
  let pendingDeleteId = null;
  let pendingMenuId = null;
  let currentView = 'add';
  let currentAccount = 'personal';
  let acctFormMode = 'note';
  let summaryPeriod = 'day'; // 'day' | 'week' | 'month' | 'year'
  let summaryRef = new Date();  // any date inside the period being viewed
  let listRef = new Date();     // any date inside the month shown on the list
  let listCategory = 'all';
  let listAccount = 'all';
  let listQuery = '';
  let prefs = {};

  // ---------- Date helpers (all dates are stored as local "YYYY-MM-DDTHH:mm") ----------
  const pad = (n) => String(n).padStart(2, '0');

  function toLocalInput(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function dayKey(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function monthKey(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1);
  }

  function monthStart(d) {
    return new Date(d.getFullYear(), d.getMonth(), 1);
  }

  // Week = Saturday to Friday
  function weekStart(d) {
    const back = (d.getDay() + 1) % 7; // Sat->0, Sun->1 ... Fri->6
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back);
  }

  function periodRange(period, ref) {
    if (period === 'day') {
      const start = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
      return { start: start, end: start };
    }
    if (period === 'year') {
      return { start: new Date(ref.getFullYear(), 0, 1), end: new Date(ref.getFullYear(), 11, 31) };
    }
    if (period === 'week') {
      const start = weekStart(ref);
      const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
      return { start, end };
    }
    const start = monthStart(ref);
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 0);
    return { start, end };
  }

  function parseLocal(str) {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(str || '');
    if (!m) return null;
    const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    return isNaN(d.getTime()) ? null : d;
  }

  // ---------- Formatting ----------
  const numberFmt = new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

  function money(n) {
    return numberFmt.format(round2(n)) + ' ج.م';
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function safeLocale(fn, fallback) {
    try { return fn(); } catch (e) { return fallback; }
  }

  function formatTime(d) {
    return safeLocale(
      () => d.toLocaleTimeString(LOCALE, { hour: 'numeric', minute: '2-digit' }),
      pad(d.getHours()) + ':' + pad(d.getMinutes())
    );
  }

  function formatDayLabel(d) {
    const today = new Date();
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    if (dayKey(d) === dayKey(today)) return 'النهارده';
    if (dayKey(d) === dayKey(yesterday)) return 'امبارح';
    return safeLocale(
      () => d.toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' }),
      dayKey(d)
    );
  }

  // The one date+time format used by the form preview and the list.
  function formatDateTime(d) {
    return formatDayLabel(d) + ' · ' + formatTime(d);
  }

  function formatShortDate(d) {
    return safeLocale(
      () => d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' }),
      pad(d.getDate()) + '/' + pad(d.getMonth() + 1)
    );
  }

  function formatWeekLabel(start, end) {
    const full = (d) => d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'long' });
    return safeLocale(() => {
      if (start.getMonth() === end.getMonth()) return start.getDate() + ' – ' + full(end);
      return full(start) + ' – ' + full(end);
    }, dayKey(start) + ' – ' + dayKey(end));
  }

  function formatMonthLabel(d) {
    return safeLocale(
      () => d.toLocaleDateString(LOCALE, { month: 'long', year: 'numeric' }),
      monthKey(d)
    );
  }

  // ---------- Amount parsing (accepts Arabic-Indic digits) ----------
  function normalizeAmountText(raw) {
    let s = String(raw == null ? '' : raw);
    s = s.replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660)); // ٠-٩
    s = s.replace(/[\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) - 0x06F0)); // ۰-۹
    s = s.replace(/\u066B/g, '.');                                              // ٫ decimal separator
    s = s.replace(/[\u066C\u060C,\s]/g, '');                                    // ٬ ، , spaces
    s = s.replace(/[^\d.]/g, '');
    const parts = s.split('.');
    if (parts.length > 2) s = parts[0] + '.' + parts.slice(1).join('');
    return s;
  }

  function parseAmount(raw) {
    const normalized = normalizeAmountText(raw);
    if (!normalized || normalized === '.') return NaN;
    const n = Number(normalized);
    return isFinite(n) ? n : NaN;
  }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function isAccount(key) {
    return typeof key === 'string' && hasOwn(ACCOUNTS, key);
  }

  // Split an amount three ways. The remainder cents go to the first accounts,
  // so the three parts always add up to exactly the amount.
  function autoSplit(total) {
    const cents = Math.round(total * 100);
    const base = Math.floor(cents / 3);
    const rem = cents - base * 3;
    return {
      invest: (base + (rem > 0 ? 1 : 0)) / 100,
      savings: (base + (rem > 1 ? 1 : 0)) / 100,
      personal: base / 100
    };
  }

  function newId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  // ---------- Storage: expenses (unchanged format + optional account) ----------
  function normalizeExpense(x) {
    if (!x || typeof x !== 'object') return null;
    if (typeof x.id !== 'string' || !x.id) return null;
    const amount = typeof x.amount === 'number' ? x.amount : parseAmount(x.amount);
    if (!isFinite(amount) || amount <= 0) return null;
    if (!hasOwn(CATEGORIES, x.category)) return null;
    if (parseLocal(x.paidAt) === null) return null;
    const out = Object.assign({}, x, { amount: round2(amount) });
    if (!hasOwn(METHODS, out.method)) out.method = 'cash';
    if (out.note !== undefined && typeof out.note !== 'string') delete out.note;
    if (out.customLabel !== undefined && typeof out.customLabel !== 'string') delete out.customLabel;
    // Expenses recorded before accounts existed have no account: keep them, mark them unassigned.
    if (out.account !== undefined && !isAccount(out.account)) delete out.account;
    return out;
  }

  function loadExpenses() {
    let raw = null;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch (e) {
      return [];
    }
    if (!raw) return [];
    try {
      const data = JSON.parse(raw);
      if (!Array.isArray(data)) throw new Error('not an array');
      return data.map(normalizeExpense).filter(Boolean);
    } catch (e) {
      try { localStorage.setItem(STORAGE_KEY + '_corrupt_' + Date.now(), raw); } catch (e2) { /* ignore */ }
      return [];
    }
  }

  function saveExpenses() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(expenses));
      return true;
    } catch (e) {
      return false;
    }
  }

  // ---------- Storage: incomes ----------
  function normalizeIncome(x) {
    if (!x || typeof x !== 'object') return null;
    if (typeof x.id !== 'string' || !x.id) return null;
    const amount = typeof x.amount === 'number' ? x.amount : parseAmount(x.amount);
    if (!isFinite(amount) || amount <= 0) return null;
    if (parseLocal(x.at) === null) return null;
    const total = round2(amount);
    const out = {
      id: x.id,
      amount: total,
      at: x.at,
      note: typeof x.note === 'string' ? x.note : '',
      mode: x.mode === 'manual' ? 'manual' : 'auto',
      createdAt: typeof x.createdAt === 'string' ? x.createdAt : x.at
    };
    const split = x.split && typeof x.split === 'object' ? x.split : null;
    let clean = null;
    if (split) {
      const parts = {};
      let ok = true;
      ACCOUNT_KEYS.forEach((k) => {
        const v = typeof split[k] === 'number' ? split[k] : parseAmount(split[k]);
        if (!isFinite(v) || v < 0) ok = false;
        parts[k] = isFinite(v) && v > 0 ? round2(v) : 0;
      });
      const sum = round2(parts.invest + parts.savings + parts.personal);
      if (ok && Math.abs(sum - total) < 0.02) clean = parts;
    }
    if (!clean) {
      // A damaged split is repaired rather than losing the income itself.
      out.split = autoSplit(total);
      out.mode = 'auto';
    } else {
      out.split = clean;
    }
    return out;
  }

  function loadIncomes() {
    let raw = null;
    try { raw = localStorage.getItem(INCOMES_KEY); } catch (e) { return []; }
    if (!raw) return [];
    try {
      const data = JSON.parse(raw);
      if (!Array.isArray(data)) throw new Error('not an array');
      return data.map(normalizeIncome).filter(Boolean);
    } catch (e) {
      try { localStorage.setItem(INCOMES_KEY + '_corrupt_' + Date.now(), raw); } catch (e2) { /* ignore */ }
      return [];
    }
  }

  function saveIncomes() {
    try {
      localStorage.setItem(INCOMES_KEY, JSON.stringify(incomes));
      return true;
    } catch (e) {
      return false;
    }
  }

  // ---------- Storage: account notes + manual movements ----------
  function normalizeAccountData(data) {
    const out = { notes: [], moves: [] };
    if (!data || typeof data !== 'object') return out;
    if (Array.isArray(data.notes)) {
      data.notes.forEach((n) => {
        if (!n || typeof n !== 'object') return;
        if (typeof n.id !== 'string' || !n.id) return;
        if (!isAccount(n.account)) return;
        if (typeof n.text !== 'string' || !n.text.trim()) return;
        const at = parseLocal(n.at) ? n.at : null;
        if (!at) return;
        out.notes.push({ id: n.id, account: n.account, text: n.text.slice(0, MAX_ACCT_NOTE), at: at });
      });
    }
    if (Array.isArray(data.moves)) {
      data.moves.forEach((m) => {
        if (!m || typeof m !== 'object') return;
        if (typeof m.id !== 'string' || !m.id) return;
        if (!isAccount(m.account)) return;
        const delta = typeof m.delta === 'number' ? m.delta : parseAmount(m.delta);
        if (!isFinite(delta) || delta === 0) return;
        const at = parseLocal(m.at) ? m.at : null;
        if (!at) return;
        out.moves.push({
          id: m.id,
          account: m.account,
          delta: round2(delta),
          note: typeof m.note === 'string' ? m.note.slice(0, MAX_ACCT_NOTE) : '',
          at: at
        });
      });
    }
    return out;
  }

  function loadAccountData() {
    let raw = null;
    try { raw = localStorage.getItem(ACCOUNTS_KEY); } catch (e) { return { notes: [], moves: [] }; }
    if (!raw) return { notes: [], moves: [] };
    try {
      return normalizeAccountData(JSON.parse(raw));
    } catch (e) {
      try { localStorage.setItem(ACCOUNTS_KEY + '_corrupt_' + Date.now(), raw); } catch (e2) { /* ignore */ }
      return { notes: [], moves: [] };
    }
  }

  function saveAccountData() {
    try {
      localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accountData));
      return true;
    } catch (e) {
      return false;
    }
  }

  function loadPrefs() {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      const data = raw ? JSON.parse(raw) : null;
      return data && typeof data === 'object' ? data : {};
    } catch (e) {
      return {};
    }
  }

  function savePrefs() {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) { /* ignore */ }
  }

  // ---------- Account totals ----------
  function accountTotals() {
    const totals = {};
    ACCOUNT_KEYS.forEach((k) => { totals[k] = { in: 0, out: 0, balance: 0 }; });
    incomes.forEach((inc) => {
      ACCOUNT_KEYS.forEach((k) => { totals[k].in += inc.split[k] || 0; });
    });
    accountData.moves.forEach((m) => {
      if (!totals[m.account]) return;
      if (m.delta >= 0) totals[m.account].in += m.delta;
      else totals[m.account].out += -m.delta;
    });
    expenses.forEach((e) => {
      if (isAccount(e.account) && totals[e.account]) totals[e.account].out += e.amount;
    });
    ACCOUNT_KEYS.forEach((k) => {
      totals[k].in = round2(totals[k].in);
      totals[k].out = round2(totals[k].out);
      totals[k].balance = round2(totals[k].in - totals[k].out);
    });
    return totals;
  }

  // ---------- Toast ----------
  let toastEl = null;
  let toastTimer = null;

  function toast(message) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'toast';
      toastEl.setAttribute('role', 'status');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = message;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1800);
  }

  // ---------- Confirm dialog (one dialog, any question) ----------
  const dialog = $('#confirm-dialog');
  const confirmText = $('#confirm-text');
  let confirmCallback = null;

  function askConfirm(text, yesLabel, onYes) {
    confirmCallback = onYes;
    if (confirmText) confirmText.textContent = text;
    const yes = $('#confirm-yes');
    if (yes) yes.textContent = yesLabel || 'حذف';
    if (dialog && typeof dialog.showModal === 'function') {
      dialog.showModal();
    } else if (window.confirm(text)) {
      const fn = confirmCallback;
      confirmCallback = null;
      if (fn) fn();
    } else {
      confirmCallback = null;
    }
  }

  $('#confirm-yes').addEventListener('click', () => {
    const fn = confirmCallback;
    confirmCallback = null;
    if (dialog.open) dialog.close();
    if (fn) fn();
  });

  $('#confirm-no').addEventListener('click', () => {
    confirmCallback = null;
    if (dialog.open) dialog.close();
  });

  dialog.addEventListener('close', () => { confirmCallback = null; });

  // ---------- Navigation ----------
  const fab = $('#fab-add');
  const NAV_VIEWS = { add: 'add', list: 'list', income: 'income', summary: 'summary' };

  function setView(name) {
    if (currentView === 'add' && name !== 'add' && editingId) {
      resetForm(); // leaving the screen cancels an unfinished edit
    }
    currentView = name;
    $$('[data-view]').forEach((section) => {
      section.hidden = section.id !== 'view-' + name;
    });
    const navKey = name === 'account' ? 'income' : name;
    $$('[data-nav]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.nav === navKey);
    });
    if (fab) fab.hidden = name !== 'list';
    if (name === 'add' && !editingId && !$('#amount').value) {
      $('#paidAt').value = toLocalInput(new Date());
      updateEntryPreview();
    }
    if (name === 'list') renderList();
    if (name === 'summary') renderSummary();
    if (name === 'income') renderIncome();
    if (name === 'account') renderAccount();
    window.scrollTo(0, 0);
  }

  function refreshCurrentView() {
    if (currentView === 'list') renderList();
    if (currentView === 'summary') renderSummary();
    if (currentView === 'income') renderIncome();
    if (currentView === 'account') renderAccount();
    if (currentView === 'add') updateEntryPreview();
  }

  // ---------- Expense form ----------
  const form = $('#expense-form');
  const amountInput = $('#amount');
  const paidAtInput = $('#paidAt');
  const errorEl = $('#form-error');
  const saveBtn = $('#save-btn');
  const cancelBtn = $('#cancel-edit-btn');
  const formTitle = $('#form-title');
  const noteInput = $('#note');
  const customGroup = $('#custom-label-group');
  const customInput = $('#customLabel');
  const previewEl = $('#entry-preview');
  const firstUseCard = $('#first-use-card');
  const accountHint = $('#account-balance-hint');

  function checkedAccount() {
    const el = form.querySelector('input[name="account"]:checked');
    return el ? el.value : null;
  }

  function updateAccountHint() {
    if (!accountHint) return;
    const key = checkedAccount();
    if (!key) {
      accountHint.textContent = 'اختار الحساب اللي المصروف بيتسحب منه';
      return;
    }
    const totals = accountTotals();
    const balance = totals[key].balance;
    accountHint.textContent = 'المتاح في ' + ACCOUNTS[key] + ': ' + money(balance);
  }

  function toggleCustomLabel() {
    const checked = form.querySelector('input[name="category"]:checked');
    customGroup.hidden = !(checked && checked.value === 'other');
  }

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = false;
  }

  function clearError() {
    errorEl.textContent = '';
    errorEl.hidden = true;
  }

  // One line that shows exactly how the entry will read in the list.
  function updateEntryPreview() {
    if (!previewEl) return;
    const amount = parseAmount(amountInput.value);
    const when = parseLocal(paidAtInput.value);
    if (!when) {
      previewEl.hidden = true;
      previewEl.textContent = '';
      return;
    }
    const hasAmount = isFinite(amount) && amount > 0;
    const acc = checkedAccount();
    previewEl.textContent = 'هيتسجل: ' +
      (hasAmount ? money(round2(amount)) + ' · ' : '') +
      (acc ? ACCOUNTS[acc] + ' · ' : '') + formatDateTime(when);
    previewEl.hidden = false;
  }

  function applyRememberedCategory() {
    const cat = prefs.lastCategory;
    const method = prefs.lastMethod;
    const acc = prefs.lastAccount;
    if (cat && hasOwn(CATEGORIES, cat)) {
      const el = form.querySelector('input[name="category"][value="' + cat + '"]');
      if (el) el.checked = true;
    }
    if (method && hasOwn(METHODS, method)) {
      const el = form.querySelector('input[name="method"][value="' + method + '"]');
      if (el) el.checked = true;
    }
    if (isAccount(acc)) {
      const el = form.querySelector('input[name="account"][value="' + acc + '"]');
      if (el) el.checked = true;
    }
  }

  function resetForm(keepRemembered) {
    editingId = null;
    form.reset(); // radio defaults come back (method = cash, account = personal, category = none)
    amountInput.value = '';
    noteInput.value = '';
    customInput.value = '';
    if (keepRemembered !== false) applyRememberedCategory();
    toggleCustomLabel();
    paidAtInput.value = toLocalInput(new Date());
    formTitle.textContent = 'مصروف جديد';
    saveBtn.textContent = 'حفظ';
    cancelBtn.hidden = true;
    $('#view-add').classList.remove('editing');
    clearError();
    updateAccountHint();
    updateEntryPreview();
  }

  function readForm() {
    const rawAmount = amountInput.value.trim();
    const amount = round2(parseAmount(rawAmount));
    const catEl = form.querySelector('input[name="category"]:checked');
    const methodEl = form.querySelector('input[name="method"]:checked');
    const accountEl = form.querySelector('input[name="account"]:checked');
    const paidAt = paidAtInput.value;

    if (!rawAmount || !isFinite(amount) || amount <= 0) {
      return { error: 'اكتب المبلغ (لازم يكون أكبر من صفر)' };
    }
    if (amount >= MAX_AMOUNT) {
      return { error: 'المبلغ كبير قوي، اتأكد منه' };
    }
    if (!catEl) return { error: 'اختار التصنيف' };
    if (!accountEl) return { error: 'اختار الحساب اللي هيتسحب منه' };
    if (!parseLocal(paidAt)) return { error: 'اختار التاريخ والوقت' };
    if (!methodEl) return { error: 'اختار طريقة الدفع' };

    const note = noteInput.value.trim().slice(0, MAX_NOTE);
    const customLabel = catEl.value === 'other' ? customInput.value.trim().slice(0, MAX_LABEL) : '';

    return {
      value: {
        amount: amount,
        category: catEl.value,
        paidAt: paidAt,
        method: methodEl.value,
        account: accountEl.value,
        note: note,
        customLabel: customLabel
      }
    };
  }

  function startEdit(id) {
    const item = expenses.find((e) => e.id === id);
    if (!item) return;
    editingId = id;
    amountInput.value = String(item.amount);
    const catEl = form.querySelector('input[name="category"][value="' + item.category + '"]');
    const methodEl = form.querySelector('input[name="method"][value="' + item.method + '"]');
    if (catEl) catEl.checked = true;
    if (methodEl) methodEl.checked = true;
    form.querySelectorAll('input[name="account"]').forEach((el) => { el.checked = false; });
    if (isAccount(item.account)) {
      const accEl = form.querySelector('input[name="account"][value="' + item.account + '"]');
      if (accEl) accEl.checked = true;
    }
    paidAtInput.value = item.paidAt;
    noteInput.value = item.note || '';
    customInput.value = item.customLabel || '';
    toggleCustomLabel();
    updateAccountHint();
    updateEntryPreview();
    formTitle.textContent = 'تعديل مصروف';
    saveBtn.textContent = 'حفظ التعديل';
    cancelBtn.hidden = false;
    $('#view-add').classList.add('editing');
    clearError();
    setView('add');
    setListMonthTo(item.paidAt);
  }

  // Same details again, dated now.
  function duplicateExpense(id) {
    const item = expenses.find((e) => e.id === id);
    if (!item) return;
    resetForm(false);
    amountInput.value = String(item.amount);
    const catEl = form.querySelector('input[name="category"][value="' + item.category + '"]');
    const methodEl = form.querySelector('input[name="method"][value="' + item.method + '"]');
    if (catEl) catEl.checked = true;
    if (methodEl) methodEl.checked = true;
    if (isAccount(item.account)) {
      const accEl = form.querySelector('input[name="account"][value="' + item.account + '"]');
      if (accEl) accEl.checked = true;
    }
    noteInput.value = item.note || '';
    customInput.value = item.customLabel || '';
    paidAtInput.value = toLocalInput(new Date());
    toggleCustomLabel();
    updateAccountHint();
    updateEntryPreview();
    setView('add');
    amountInput.focus();
    amountInput.select();
  }

  function submitActiveForm() {
    if (typeof form.requestSubmit === 'function') {
      form.requestSubmit();
    } else {
      form.dispatchEvent(new Event('submit', { cancelable: true }));
    }
  }

  saveBtn.addEventListener('click', submitActiveForm);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    clearError();
    const result = readForm();
    if (result.error) {
      showError(result.error);
      return;
    }
    const data = result.value;
    const nowIso = toLocalInput(new Date());
    const previous = expenses.slice();
    const wasEditing = !!editingId;
    const cleanup = (rec) => {
      if (!rec.note) delete rec.note;
      if (rec.category !== 'other' || !rec.customLabel) delete rec.customLabel;
      return rec;
    };

    if (wasEditing) {
      const idx = expenses.findIndex((e) => e.id === editingId);
      if (idx === -1) {
        resetForm();
        showError('المصروف ده اتحذف، جرّب تضيفه من جديد');
        return;
      }
      expenses[idx] = cleanup(Object.assign({}, expenses[idx], data, { updatedAt: nowIso }));
    } else {
      expenses.push(cleanup(Object.assign({ id: newId() }, data, { createdAt: nowIso, updatedAt: nowIso })));
    }

    if (!saveExpenses()) {
      expenses = previous;
      showError('معرفتش أحفظ على الموبايل. اتأكد إن في مساحة وإن المتصفح مش في وضع التصفح الخفي');
      return;
    }

    // Remember how he enters things, so the next entry is two taps.
    prefs.lastCategory = data.category;
    prefs.lastMethod = data.method;
    prefs.lastAccount = data.account;
    savePrefs();
    setListMonthTo(data.paidAt);

    resetForm();
    if (wasEditing) {
      toast('اتعدّل ✓');
      setView('list');
    } else {
      toast('اتحفظ ✓');
    }
  });

  cancelBtn.addEventListener('click', () => {
    resetForm();
    setView('list');
  });

  form.addEventListener('change', (event) => {
    if (!event.target) return;
    if (event.target.name === 'category') {
      toggleCustomLabel();
      if (event.target.value === 'other') customInput.focus();
    }
    if (event.target.name === 'account') {
      updateAccountHint();
      updateEntryPreview();
    }
  });

  amountInput.addEventListener('input', () => {
    const normalized = normalizeAmountText(amountInput.value);
    if (normalized !== amountInput.value) amountInput.value = normalized;
    updateEntryPreview();
  });

  paidAtInput.addEventListener('input', updateEntryPreview);
  paidAtInput.addEventListener('change', updateEntryPreview);

  // Quick amount chips: tap to fill, tap the same one again to clear.
  $$('.quick-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const value = chip.dataset.amount;
      if (amountInput.value === value) {
        amountInput.value = '';
      } else {
        amountInput.value = value;
      }
      updateEntryPreview();
      clearError();
    });
  });

  // First-use card, only for a brand new install.
  function maybeShowFirstUse() {
    if (!firstUseCard) return;
    const hasData = expenses.length > 0 || incomes.length > 0;
    firstUseCard.hidden = hasData || prefs.onboarded === true;
  }

  const dismissFirstUse = $('#dismiss-first-use');
  if (dismissFirstUse) {
    dismissFirstUse.addEventListener('click', () => {
      prefs.onboarded = true;
      savePrefs();
      firstUseCard.hidden = true;
    });
  }

  // ---------- Expense list ----------
  const listEl = $('#expense-list');
  const emptyEl = $('#empty-state');
  const emptyMonthEl = $('#empty-month');
  const emptyFilterEl = $('#empty-filter');
  const itemTpl = $('#expense-item-tpl');
  const dayTpl = $('#day-heading-tpl');
  const searchInput = $('#search-input');
  const filterChips = $('#filter-chips');
  const accountChips = $('#account-chips');

  function setListMonthTo(paidAt) {
    const d = parseLocal(paidAt);
    if (d) listRef = monthStart(d);
  }

  function inMonth(item, ref) {
    const key = monthKey(ref);
    return typeof item.paidAt === 'string' && item.paidAt.slice(0, 7) === key;
  }

  function categoryLabel(item) {
    return item.category === 'other' && item.customLabel
      ? CATEGORIES.other + ' · ' + item.customLabel
      : CATEGORIES[item.category];
  }

  function sortedExpenses(items) {
    return items.slice().sort((a, b) => {
      if (a.paidAt !== b.paidAt) return a.paidAt < b.paidAt ? 1 : -1;
      return (a.createdAt || '') < (b.createdAt || '') ? 1 : -1;
    });
  }

  function buildChips(container, items, current, onPick) {
    if (!container) return;
    container.textContent = '';
    items.forEach((it) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'filter-chip' + (current === it.key ? ' active' : '');
      btn.dataset.key = it.key;
      btn.textContent = it.label;
      btn.setAttribute('aria-pressed', current === it.key ? 'true' : 'false');
      btn.addEventListener('click', () => onPick(it.key));
      container.appendChild(btn);
    });
  }

  function buildFilterChips() {
    buildChips(
      accountChips,
      [{ key: 'all', label: 'كل الحسابات' }].concat(ACCOUNT_KEYS.map((k) => ({ key: k, label: ACCOUNTS[k] }))),
      listAccount,
      (key) => { listAccount = key; renderList(); }
    );
    buildChips(
      filterChips,
      [{ key: 'all', label: 'كل الفئات' }].concat(CATEGORY_KEYS.map((k) => ({ key: k, label: FILTER_LABELS[k] || CATEGORIES[k] }))),
      listCategory,
      (key) => { listCategory = key; renderList(); }
    );
  }

  function matchesQuery(item, query) {
    if (!query) return true;
    const haystack = [
      categoryLabel(item),
      item.note || '',
      METHODS[item.method] || '',
      isAccount(item.account) ? ACCOUNTS[item.account] : 'غير محدد',
      String(item.amount)
    ].join(' ').toLowerCase();
    return haystack.indexOf(query) !== -1;
  }

  function renderStats() {
    const now = new Date();
    const today = dayKey(now);
    const week = periodRange('week', now);
    const month = periodRange('month', now);
    const wFrom = dayKey(week.start);
    const wTo = dayKey(week.end);
    const mFrom = dayKey(month.start);
    const mTo = dayKey(month.end);
    let t = 0;
    let w = 0;
    let m = 0;
    expenses.forEach((e) => {
      const day = e.paidAt.slice(0, 10);
      if (day === today) t += e.amount;
      if (day >= wFrom && day <= wTo) w += e.amount;
      if (day >= mFrom && day <= mTo) m += e.amount;
    });
    $('#stat-today').textContent = money(t);
    $('#stat-week').textContent = money(w);
    $('#stat-month').textContent = money(m);
  }

  function renderList() {
    renderStats();
    buildFilterChips();
    const monthItems = expenses.filter((e) => inMonth(e, listRef));
    const query = listQuery.trim().toLowerCase();
    const filtered = monthItems.filter((e) =>
      (listAccount === 'all' || e.account === listAccount) &&
      (listCategory === 'all' || e.category === listCategory) &&
      matchesQuery(e, query)
    );

    $('#list-month-label').textContent = formatMonthLabel(listRef);
    const monthTotal = round2(monthItems.reduce((sum, e) => sum + e.amount, 0));
    const isCurrentMonth = monthKey(listRef) === monthKey(new Date());
    $('#list-month-total').textContent = !monthItems.length
      ? 'مفيش مصاريف في الشهر ده'
      : (isCurrentMonth
        ? monthItems.length + ' مصروف الشهر ده'
        : 'إجمالي ' + formatMonthLabel(listRef) + ': ' + money(monthTotal) + ' · ' + monthItems.length + ' مصروف');

    const now = new Date();
    $('#list-next').disabled = monthStart(listRef) >= monthStart(now);

    listEl.textContent = '';
    emptyEl.hidden = expenses.length > 0;
    emptyMonthEl.hidden = !(expenses.length > 0 && monthItems.length === 0);
    emptyFilterEl.hidden = !(monthItems.length > 0 && filtered.length === 0);

    if (!filtered.length) return;

    const groups = new Map();
    sortedExpenses(filtered).forEach((item) => {
      const key = item.paidAt.slice(0, 10);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    });

    const frag = document.createDocumentFragment();
    groups.forEach((items, key) => {
      const date = parseLocal(key + 'T00:00');
      const total = items.reduce((sum, i) => sum + i.amount, 0);

      const heading = dayTpl.content.firstElementChild.cloneNode(true);
      heading.querySelector('.js-day-label').textContent = formatDayLabel(date);
      heading.querySelector('.js-day-total').textContent = money(total);
      frag.appendChild(heading);

      items.forEach((item) => {
        const row = itemTpl.content.firstElementChild.cloneNode(true);
        row.classList.add('cat-' + item.category);
        row.dataset.id = item.id;
        row.querySelector('.js-category').textContent = categoryLabel(item);
        const accEl = row.querySelector('.js-account');
        if (isAccount(item.account)) {
          accEl.textContent = ACCOUNTS[item.account];
          accEl.classList.add('acc-' + item.account);
        } else {
          accEl.textContent = 'غير محدد';
          accEl.classList.add('acc-none');
        }
        const noteEl = row.querySelector('.js-note');
        if (item.note) {
          noteEl.textContent = item.note;
          noteEl.hidden = false;
        }
        row.querySelector('.js-time').textContent = formatTime(parseLocal(item.paidAt));
        row.querySelector('.js-amount').textContent = money(item.amount);
        row.querySelector('.js-method').textContent = METHODS[item.method];
        frag.appendChild(row);
      });
    });
    listEl.appendChild(frag);
  }

  listEl.addEventListener('click', (event) => {
    const row = event.target.closest('.expense-item');
    if (!row) return;
    const id = row.dataset.id;
    if (event.target.closest('.js-edit')) {
      startEdit(id);
    } else if (event.target.closest('.js-more')) {
      openRowMenu(id);
    }
  });

  searchInput.addEventListener('input', () => {
    listQuery = searchInput.value;
    renderList();
  });

  $('#list-prev').addEventListener('click', () => {
    listRef = new Date(listRef.getFullYear(), listRef.getMonth() - 1, 1);
    renderList();
  });

  $('#list-next').addEventListener('click', () => {
    const next = new Date(listRef.getFullYear(), listRef.getMonth() + 1, 1);
    if (next > monthStart(new Date())) return;
    listRef = next;
    renderList();
  });

  // ---------- Row menu ----------
  const rowMenu = $('#row-menu');

  function openRowMenu(id) {
    pendingMenuId = id;
    if (rowMenu && typeof rowMenu.showModal === 'function') {
      rowMenu.showModal();
    }
  }

  $('#menu-cancel').addEventListener('click', () => {
    pendingMenuId = null;
    if (rowMenu.open) rowMenu.close();
  });

  $('#menu-duplicate').addEventListener('click', () => {
    const id = pendingMenuId;
    pendingMenuId = null;
    if (rowMenu.open) rowMenu.close();
    if (id) duplicateExpense(id);
  });

  $('#menu-delete').addEventListener('click', () => {
    const id = pendingMenuId;
    pendingMenuId = null;
    if (rowMenu.open) rowMenu.close();
    if (id) askDelete(id);
  });

  rowMenu.addEventListener('close', () => { pendingMenuId = null; });

  // ---------- Delete expense ----------
  function deleteExpense(id) {
    const previous = expenses.slice();
    expenses = expenses.filter((e) => e.id !== id);
    if (!saveExpenses()) {
      expenses = previous;
      toast('معرفتش أحذف، جرّب تاني');
      return;
    }
    refreshCurrentView();
    toast('اتحذف ✓');
  }

  function askDelete(id) {
    askConfirm('تحذف المصروف ده؟', 'حذف', () => deleteExpense(id));
  }

  // ---------- Income ----------
  const incomeAmount = $('#income-amount');
  const incomeNote = $('#income-note');
  const incomeAt = $('#income-at');
  const incomeManual = $('#income-manual');
  const incomeSplitBox = $('#income-split-box');
  const incomeError = $('#income-error');
  const incomePreview = $('#income-preview');
  const splitHint = $('#split-hint');
  const incomeSaveBtn = $('#income-save');
  const incomeCancelBtn = $('#income-cancel-edit');
  const incomeFormTitle = $('#income-form-title');
  const incomeListEl = $('#income-list');
  const incomeEmptyEl = $('#income-empty');
  const incomeRowTpl = $('#income-row-tpl');
  const splitInputs = { invest: $('#split-invest'), savings: $('#split-savings'), personal: $('#split-personal') };

  function incomeErrorShow(message) {
    incomeError.textContent = message;
    incomeError.hidden = false;
  }

  function incomeErrorClear() {
    incomeError.textContent = '';
    incomeError.hidden = true;
  }

  function readSplitInputs() {
    const parts = {};
    let allFilled = true;
    ACCOUNT_KEYS.forEach((k) => {
      const raw = splitInputs[k].value.trim();
      if (!raw) allFilled = false;
      const n = parseAmount(raw);
      parts[k] = isFinite(n) && n > 0 ? round2(n) : 0;
    });
    const sum = round2(parts.invest + parts.savings + parts.personal);
    return { parts: parts, sum: sum, allFilled: allFilled };
  }

  function fillSplitInputs(split) {
    ACCOUNT_KEYS.forEach((k) => {
      splitInputs[k].value = split[k] ? String(split[k]) : '';
    });
  }

  function updateSplitHint() {
    const amount = round2(parseAmount(incomeAmount.value));
    const read = readSplitInputs();
    if (!isFinite(amount) || amount <= 0) {
      splitHint.textContent = 'اكتب المبلغ الأول.';
      splitHint.classList.remove('hint-bad');
      return;
    }
    const diff = round2(amount - read.sum);
    if (Math.abs(diff) < 0.01) {
      splitHint.textContent = 'التقسيمة مظبوطة ✓';
      splitHint.classList.remove('hint-bad');
    } else if (diff > 0) {
      splitHint.textContent = 'فاضل ' + money(diff) + ' مش متوزعين.';
      splitHint.classList.add('hint-bad');
    } else {
      splitHint.textContent = 'زيادة ' + money(-diff) + ' عن المبلغ.';
      splitHint.classList.add('hint-bad');
    }
  }

  function updateIncomePreview() {
    const amount = round2(parseAmount(incomeAmount.value));
    if (!isFinite(amount) || amount <= 0) {
      incomePreview.hidden = true;
      incomePreview.textContent = '';
    } else if (incomeManual.checked) {
      incomePreview.hidden = true;
      incomePreview.textContent = '';
    } else {
      const split = autoSplit(amount);
      incomePreview.textContent = 'هيتقسم: ' +
        ACCOUNTS.invest + ' ' + money(split.invest) + ' · ' +
        ACCOUNTS.savings + ' ' + money(split.savings) + ' · ' +
        ACCOUNTS.personal + ' ' + money(split.personal);
      incomePreview.hidden = false;
    }
    if (incomeManual.checked) updateSplitHint();
  }

  function resetIncomeForm() {
    editingIncomeId = null;
    incomeAmount.value = '';
    incomeNote.value = '';
    incomeManual.checked = false;
    incomeSplitBox.hidden = true;
    ACCOUNT_KEYS.forEach((k) => { splitInputs[k].value = ''; });
    incomeAt.value = toLocalInput(new Date());
    incomeFormTitle.textContent = 'دخل جديد';
    incomeSaveBtn.textContent = 'سجّل الدخل';
    incomeCancelBtn.hidden = true;
    incomeErrorClear();
    updateIncomePreview();
  }

  function readIncomeForm() {
    const amount = round2(parseAmount(incomeAmount.value));
    if (!isFinite(amount) || amount <= 0) return { error: 'اكتب المبلغ (لازم يكون أكبر من صفر)' };
    if (amount >= MAX_AMOUNT) return { error: 'المبلغ كبير قوي، اتأكد منه' };
    if (!parseLocal(incomeAt.value)) return { error: 'اختار التاريخ' };
    const note = incomeNote.value.trim().slice(0, MAX_INCOME_NOTE);

    if (incomeManual.checked) {
      const read = readSplitInputs();
      if (read.sum <= 0) return { error: 'اكتب التقسيمة في الخانات التلاتة' };
      if (Math.abs(round2(amount - read.sum)) >= 0.01) {
        return { error: 'التقسيمة لازم تساوي المبلغ بالظبط (المجموع ' + money(read.sum) + ' والمبلغ ' + money(amount) + ')' };
      }
      return { value: { amount: amount, at: incomeAt.value, note: note, split: read.parts, mode: 'manual' } };
    }

    return { value: { amount: amount, at: incomeAt.value, note: note, split: autoSplit(amount), mode: 'auto' } };
  }

  incomeSaveBtn.addEventListener('click', () => {
    incomeErrorClear();
    const result = readIncomeForm();
    if (result.error) {
      incomeErrorShow(result.error);
      return;
    }
    const data = result.value;
    const nowIso = toLocalInput(new Date());
    const previous = incomes.slice();

    if (editingIncomeId) {
      const idx = incomes.findIndex((i) => i.id === editingIncomeId);
      if (idx === -1) {
        resetIncomeForm();
        incomeErrorShow('الدخل ده اتحذف، جرّب تسجله من جديد');
        return;
      }
      incomes[idx] = Object.assign({}, incomes[idx], data, { updatedAt: nowIso });
    } else {
      incomes.push(Object.assign({ id: newId() }, data, { createdAt: nowIso, updatedAt: nowIso }));
    }

    if (!saveIncomes()) {
      incomes = previous;
      incomeErrorShow('معرفتش أحفظ على الموبايل. اتأكد إن في مساحة فاضية');
      return;
    }

    const wasEditing = !!editingIncomeId;
    resetIncomeForm();
    renderIncome();
    toast(wasEditing ? 'اتعدّل ✓' : 'الدخل اتسجل واتقسم ✓');
  });

  incomeCancelBtn.addEventListener('click', () => {
    resetIncomeForm();
  });

  incomeAmount.addEventListener('input', () => {
    const normalized = normalizeAmountText(incomeAmount.value);
    if (normalized !== incomeAmount.value) incomeAmount.value = normalized;
    if (incomeManual.checked && !splitInputs.invest.value && !splitInputs.savings.value && !splitInputs.personal.value) {
      const amount = round2(parseAmount(incomeAmount.value));
      if (isFinite(amount) && amount > 0) fillSplitInputs(autoSplit(amount));
    }
    updateIncomePreview();
  });

  incomeManual.addEventListener('change', () => {
    incomeSplitBox.hidden = !incomeManual.checked;
    if (incomeManual.checked) {
      const amount = round2(parseAmount(incomeAmount.value));
      if (!splitInputs.invest.value && !splitInputs.savings.value && !splitInputs.personal.value && isFinite(amount) && amount > 0) {
        fillSplitInputs(autoSplit(amount));
      }
      updateSplitHint();
    }
    updateIncomePreview();
  });

  ACCOUNT_KEYS.forEach((k) => {
    splitInputs[k].addEventListener('input', () => {
      const normalized = normalizeAmountText(splitInputs[k].value);
      if (normalized !== splitInputs[k].value) splitInputs[k].value = normalized;
      updateSplitHint();
    });
  });

  function startEditIncome(id) {
    const inc = incomes.find((i) => i.id === id);
    if (!inc) return;
    editingIncomeId = id;
    incomeAmount.value = String(inc.amount);
    incomeNote.value = inc.note || '';
    incomeAt.value = inc.at;
    incomeManual.checked = inc.mode === 'manual';
    incomeSplitBox.hidden = !incomeManual.checked;
    fillSplitInputs(inc.split);
    incomeFormTitle.textContent = 'تعديل دخل';
    incomeSaveBtn.textContent = 'حفظ التعديل';
    incomeCancelBtn.hidden = false;
    incomeErrorClear();
    updateIncomePreview();
    if (currentView !== 'income') setView('income');
    incomeAmount.focus();
    incomeAmount.select();
  }

  function deleteIncome(id) {
    const previous = incomes.slice();
    incomes = incomes.filter((i) => i.id !== id);
    if (!saveIncomes()) {
      incomes = previous;
      toast('معرفتش أحذف، جرّب تاني');
      return;
    }
    if (editingIncomeId === id) resetIncomeForm();
    renderIncome();
    toast('اتحذف ✓');
  }

  function renderAccountCards() {
    const wrap = $('#account-cards');
    const totals = accountTotals();
    wrap.textContent = '';
    ACCOUNT_KEYS.forEach((key) => {
      const t = totals[key];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'account-card acc-' + key;
      btn.dataset.account = key;

      const name = document.createElement('span');
      name.className = 'acct-name';
      name.textContent = ACCOUNTS[key];

      const balance = document.createElement('strong');
      balance.className = 'acct-balance';
      balance.textContent = money(t.balance);

      const flow = document.createElement('span');
      flow.className = 'acct-flow';
      flow.textContent = 'دخل ' + money(t.in) + ' · مصروف ' + money(t.out);

      const chev = document.createElement('span');
      chev.className = 'acct-chev';
      chev.textContent = '‹';

      btn.appendChild(name);
      btn.appendChild(balance);
      btn.appendChild(flow);
      btn.appendChild(chev);
      btn.addEventListener('click', () => openAccount(key));
      wrap.appendChild(btn);
    });
  }

  function renderIncome() {
    const now = new Date();
    const range = periodRange('month', now);
    const from = dayKey(range.start);
    const to = dayKey(range.end);
    let total = 0;
    let count = 0;
    incomes.forEach((inc) => {
      const day = inc.at.slice(0, 10);
      if (day >= from && day <= to) {
        total += inc.amount;
        count += 1;
      }
    });
    $('#income-month-total').textContent = money(total);
    $('#income-month-sub').textContent = count
      ? count + ' دخل · ' + formatMonthLabel(range.start)
      : 'لسه مفيش دخل مسجل الشهر ده';

    renderAccountCards();

    incomeListEl.textContent = '';
    incomeEmptyEl.hidden = incomes.length > 0;

    incomes
      .slice()
      .sort((a, b) => (a.at === b.at ? ((a.createdAt || '') < (b.createdAt || '') ? 1 : -1) : (a.at < b.at ? 1 : -1)))
      .forEach((inc) => {
        const row = incomeRowTpl.content.firstElementChild.cloneNode(true);
        row.dataset.id = inc.id;
        row.querySelector('.js-inc-amount').textContent = money(inc.amount);
        row.querySelector('.js-inc-date').textContent = formatDateTime(parseLocal(inc.at));
        const noteEl = row.querySelector('.js-inc-note');
        if (inc.note) {
          noteEl.textContent = inc.note;
          noteEl.hidden = false;
        }
        const splitEl = row.querySelector('.js-inc-split');
        ACCOUNT_KEYS.forEach((k) => {
          const chip = document.createElement('span');
          chip.className = 'split-chip acc-' + k;
          chip.textContent = ACCOUNTS[k] + ' ' + money(inc.split[k] || 0);
          splitEl.appendChild(chip);
        });
        incomeListEl.appendChild(row);
      });
  }

  incomeListEl.addEventListener('click', (event) => {
    const row = event.target.closest('.income-row');
    if (!row) return;
    const id = row.dataset.id;
    if (event.target.closest('.js-inc-del')) {
      askConfirm('تحذف الدخل ده؟ التقسيمة هتتشال من التلات حسابات.', 'حذف', () => deleteIncome(id));
    } else {
      startEditIncome(id);
    }
  });

  // ---------- One account ----------
  const acctForm = $('#account-form');
  const acctAmountGroup = $('#acct-amount-group');
  const acctAmount = $('#acct-amount');
  const acctNote = $('#acct-note');
  const acctNoteLabel = $('#acct-note-label');
  const acctError = $('#acct-error');
  const notesEl = $('#account-notes');
  const notesEmptyEl = $('#account-notes-empty');
  const movesEl = $('#account-moves');
  const movesEmptyEl = $('#account-moves-empty');

  function openAccount(key) {
    if (!isAccount(key)) return;
    currentAccount = key;
    hideAcctForm();
    setView('account');
  }

  function hideAcctForm() {
    acctFormMode = null;
    acctForm.hidden = true;
    acctAmount.value = '';
    acctNote.value = '';
    acctError.hidden = true;
    acctError.textContent = '';
    $$('.account-actions button').forEach((b) => b.classList.remove('active'));
  }

  function showAcctForm(mode) {
    acctFormMode = mode;
    acctForm.hidden = false;
    acctAmount.value = '';
    acctNote.value = '';
    acctError.hidden = true;
    acctAmountGroup.hidden = mode === 'note';
    acctNoteLabel.textContent = mode === 'note' ? 'الملاحظة' : 'الملاحظة (اختياري)';
    acctNote.placeholder = mode === 'note'
      ? 'اكتب أي حاجة تحب تفتكرها عن الحساب ده'
      : 'مثلاً: نقلت من شخصي';
    $$('.account-actions button').forEach((b) => {
      b.classList.toggle('active', b.dataset.acctAction === mode);
    });
    if (mode === 'note') acctNote.focus();
    else acctAmount.focus();
  }

  $$('.account-actions button').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (acctFormMode === btn.dataset.acctAction) hideAcctForm();
      else showAcctForm(btn.dataset.acctAction);
    });
  });

  $('#acct-cancel').addEventListener('click', hideAcctForm);

  $('#acct-save').addEventListener('click', () => {
    acctError.hidden = true;
    const mode = acctFormMode;
    if (!mode) return;
    const nowIso = toLocalInput(new Date());
    const text = acctNote.value.trim().slice(0, MAX_ACCT_NOTE);

    if (mode === 'note') {
      if (!text) {
        acctError.textContent = 'اكتب الملاحظة الأول';
        acctError.hidden = false;
        return;
      }
      const prev = { notes: accountData.notes.slice(), moves: accountData.moves.slice() };
      accountData.notes.push({ id: newId(), account: currentAccount, text: text, at: nowIso });
      if (!saveAccountData()) {
        accountData.notes = prev.notes;
        acctError.textContent = 'معرفتش أحفظ، جرّب تاني';
        acctError.hidden = false;
        return;
      }
      hideAcctForm();
      renderAccount();
      toast('الملاحظة اتحفظت ✓');
      return;
    }

    const amount = round2(parseAmount(acctAmount.value));
    if (!isFinite(amount) || amount <= 0) {
      acctError.textContent = 'اكتب مبلغ أكبر من صفر';
      acctError.hidden = false;
      return;
    }
    if (amount >= MAX_AMOUNT) {
      acctError.textContent = 'المبلغ كبير قوي، اتأكد منه';
      acctError.hidden = false;
      return;
    }
    const delta = mode === 'out' ? -amount : amount;
    const prevMoves = accountData.moves.slice();
    accountData.moves.push({ id: newId(), account: currentAccount, delta: delta, note: text, at: nowIso });
    if (!saveAccountData()) {
      accountData.moves = prevMoves;
      acctError.textContent = 'معرفتش أحفظ، جرّب تاني';
      acctError.hidden = false;
      return;
    }
    hideAcctForm();
    renderAccount();
    toast(mode === 'out' ? 'اتسحب من الحساب ✓' : 'اتضاف للحساب ✓');
  });

  function deleteNote(id) {
    const prev = accountData.notes.slice();
    accountData.notes = accountData.notes.filter((n) => n.id !== id);
    if (!saveAccountData()) {
      accountData.notes = prev;
      toast('معرفتش أحذف، جرّب تاني');
      return;
    }
    renderAccount();
    toast('اتحذفت ✓');
  }

  function deleteMove(id) {
    const prev = accountData.moves.slice();
    accountData.moves = accountData.moves.filter((m) => m.id !== id);
    if (!saveAccountData()) {
      accountData.moves = prev;
      toast('معرفتش أحذف، جرّب تاني');
      return;
    }
    renderAccount();
    toast('اتحذفت ✓');
  }

  function accountMovements(key) {
    const rows = [];
    incomes.forEach((inc) => {
      const value = inc.split[key] || 0;
      if (value > 0) {
        rows.push({
          kind: 'income',
          incomeId: inc.id,
          at: inc.at,
          createdAt: inc.createdAt || '',
          in: value,
          label: 'دخل' + (inc.note ? ' · ' + inc.note : '')
        });
      }
    });
    accountData.moves.forEach((m) => {
      if (m.account !== key) return;
      rows.push({
        kind: 'move',
        moveId: m.id,
        at: m.at,
        createdAt: '',
        in: m.delta >= 0 ? m.delta : 0,
        out: m.delta < 0 ? -m.delta : 0,
        label: (m.delta >= 0 ? 'أضفت مبلغ' : 'سحبت مبلغ') + (m.note ? ' · ' + m.note : '')
      });
    });
    expenses.forEach((e) => {
      if (e.account !== key) return;
      rows.push({
        kind: 'expense',
        expenseId: e.id,
        at: e.paidAt,
        createdAt: e.createdAt || '',
        out: e.amount,
        label: categoryLabel(e) + (e.note ? ' · ' + e.note : '')
      });
    });
    return rows.sort((a, b) => {
      if (a.at !== b.at) return a.at < b.at ? 1 : -1;
      return (a.createdAt || '') < (b.createdAt || '') ? 1 : -1;
    });
  }

  function renderAccount() {
    const key = currentAccount;
    const totals = accountTotals();
    const t = totals[key];
    $('#account-title').textContent = ACCOUNTS[key];
    const card = $('#view-account').querySelector('.account-total-card');
    if (card) {
      card.classList.remove('acc-invest', 'acc-savings', 'acc-personal');
      card.classList.add('acc-' + key);
    }
    $('#account-balance').textContent = money(t.balance);
    $('#account-flow').textContent = 'دخل ' + money(t.in) + ' · مصروف ' + money(t.out);

    notesEl.textContent = '';
    const notes = accountData.notes
      .filter((n) => n.account === key)
      .sort((a, b) => (a.at < b.at ? 1 : -1));
    notesEmptyEl.hidden = notes.length > 0;
    notes.forEach((n) => {
      const row = document.createElement('article');
      row.className = 'note-row';
      row.dataset.id = n.id;

      const main = document.createElement('div');
      main.className = 'item-main';
      const text = document.createElement('strong');
      text.className = 'note-text';
      text.textContent = n.text;
      const when = document.createElement('small');
      when.textContent = formatDateTime(parseLocal(n.at));
      main.appendChild(text);
      main.appendChild(when);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'note-del';
      del.setAttribute('aria-label', 'حذف الملاحظة');
      del.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6 7l1 13h10l1-13"/></svg>';
      del.addEventListener('click', () => {
        askConfirm('تحذف الملاحظة دي؟', 'حذف', () => deleteNote(n.id));
      });

      row.appendChild(main);
      row.appendChild(del);
      notesEl.appendChild(row);
    });

    movesEl.textContent = '';
    const rows = accountMovements(key).slice(0, 40);
    movesEmptyEl.hidden = rows.length > 0;
    rows.forEach((r) => {
      const row = document.createElement('article');
      row.className = 'move-row';

      const main = document.createElement('div');
      main.className = 'item-main';
      const label = document.createElement('strong');
      label.textContent = r.label;
      const when = document.createElement('small');
      when.textContent = formatDateTime(parseLocal(r.at));
      main.appendChild(label);
      main.appendChild(when);

      const amount = document.createElement('strong');
      amount.className = 'move-amount ' + (r.out ? 'is-out' : 'is-in');
      const num = document.createElement('span');
      num.className = 'amt-num';
      num.dir = 'ltr';
      num.textContent = (r.out ? '−' : '+') + numberFmt.format(round2(r.out || r.in));
      amount.appendChild(num);
      amount.appendChild(document.createTextNode(' ج.م'));

      row.appendChild(main);
      row.appendChild(amount);

      if (r.kind === 'income') {
        row.classList.add('is-tappable');
        row.addEventListener('click', () => startEditIncome(r.incomeId));
      } else if (r.kind === 'expense') {
        row.classList.add('is-tappable');
        row.addEventListener('click', () => startEdit(r.expenseId));
      } else if (r.kind === 'move') {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'note-del';
        del.setAttribute('aria-label', 'حذف الحركة');
        del.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6 7l1 13h10l1-13"/></svg>';
        del.addEventListener('click', (ev) => {
          ev.stopPropagation();
          askConfirm('تحذف الحركة دي؟', 'حذف', () => deleteMove(r.moveId));
        });
        row.appendChild(del);
      }
      movesEl.appendChild(row);
    });
  }

  $('#account-back').addEventListener('click', () => setView('income'));

  // ---------- Summary: four periods ----------
  const breakdownEl = $('#category-breakdown');
  const breakdownList = $('#breakdown-list');
  const PERIODS = ['day', 'week', 'month', 'year'];

  function formatPeriodLabel(period, range) {
    if (period === 'day') {
      const sameYear = range.start.getFullYear() === new Date().getFullYear();
      return safeLocale(
        () => range.start.toLocaleDateString(LOCALE, sameYear
          ? { weekday: 'long', day: 'numeric', month: 'long' }
          : { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).replace(/[،,]/g, ''),
        dayKey(range.start)
      );
    }
    if (period === 'week') return formatWeekLabel(range.start, range.end);
    if (period === 'month') return formatMonthLabel(range.start);
    return String(range.start.getFullYear());
  }

  function renderBars(container, wrapEl, rows, total) {
    container.textContent = '';
    if (!rows.length || total <= 0) {
      wrapEl.hidden = true;
      return;
    }
    rows.forEach((row) => {
      const share = row.amount / total;
      const pct = Math.round(share * 100);
      const pctLabel = share > 0 && pct === 0 ? '<1%' : pct + '%';

      const li = document.createElement('li');
      li.className = 'breakdown-row ' + (row.cls || '');

      const head = document.createElement('div');
      head.className = 'breakdown-head';

      const name = document.createElement('span');
      name.className = 'bd-name';
      name.textContent = row.label;

      const amount = document.createElement('span');
      amount.className = 'bd-amount';
      amount.textContent = money(row.amount) + ' · ' + pctLabel;

      head.appendChild(name);
      head.appendChild(amount);

      const bar = document.createElement('div');
      bar.className = 'bd-bar';
      bar.setAttribute('role', 'img');
      bar.setAttribute('aria-label', row.label + ' ' + pctLabel);
      const fill = document.createElement('span');
      fill.className = 'bd-fill';
      fill.style.width = Math.max(share * 100, 2).toFixed(1) + '%';
      bar.appendChild(fill);

      li.appendChild(head);
      li.appendChild(bar);
      container.appendChild(li);
    });
    wrapEl.hidden = false;
  }

  function renderSummary() {
    const range = periodRange(summaryPeriod, summaryRef);
    const from = dayKey(range.start);
    const to = dayKey(range.end);
    let inc = 0;
    let exp = 0;
    let cash = 0;
    let card = 0;
    const byCategory = {};
    const per = {};
    ACCOUNT_KEYS.forEach((k) => { per[k] = { in: 0, out: 0 }; });

    incomes.forEach((i) => {
      const d = i.at.slice(0, 10);
      if (d < from || d > to) return;
      inc += i.amount;
      ACCOUNT_KEYS.forEach((k) => { per[k].in += i.split[k] || 0; });
    });
    accountData.moves.forEach((m) => {
      const d = m.at.slice(0, 10);
      if (d < from || d > to) return;
      if (m.delta >= 0) per[m.account].in += m.delta;
      else per[m.account].out += -m.delta;
    });
    expenses.forEach((e) => {
      const d = e.paidAt.slice(0, 10);
      if (d < from || d > to) return;
      exp += e.amount;
      byCategory[e.category] = (byCategory[e.category] || 0) + e.amount;
      if (isAccount(e.account)) per[e.account].out += e.amount;
      if (e.method === 'cash') cash += e.amount;
      else card += e.amount;
    });

    const net = round2(inc - exp);
    const netEl = $('#period-net');
    netEl.textContent = money(net);
    netEl.classList.toggle('is-negative', net < 0);
    netEl.classList.toggle('is-positive', net > 0);
    $('#period-in').textContent = money(inc);
    $('#period-out').textContent = money(exp);
    $('#period-label').textContent = formatPeriodLabel(summaryPeriod, range);
    $('#period-cash').textContent = money(cash);
    $('#period-card-pay').textContent = money(card);

    const totals = accountTotals();
    const list = $('#period-accounts');
    list.textContent = '';
    ACCOUNT_KEYS.forEach((key) => {
      const p = per[key];
      const li = document.createElement('li');
      li.className = 'today-acct acc-' + key;

      const name = document.createElement('span');
      name.className = 'ta-name';
      name.textContent = ACCOUNTS[key];

      const flowEl = document.createElement('span');
      flowEl.className = 'ta-flow';
      flowEl.textContent = 'دخل ' + money(p.in) + ' · مصروف ' + money(p.out);

      const bal = document.createElement('span');
      bal.className = 'ta-balance';
      bal.textContent = 'الرصيد ' + money(totals[key].balance);

      li.appendChild(name);
      li.appendChild(flowEl);
      li.appendChild(bal);
      list.appendChild(li);
    });

    renderBars(
      breakdownList,
      breakdownEl,
      CATEGORY_KEYS
        .map((key) => ({ key: key, label: CATEGORIES[key], amount: byCategory[key] || 0, cls: 'cat-' + key }))
        .filter((row) => row.amount > 0)
        .sort((a, b) => b.amount - a.amount),
      exp
    );

    const current = periodRange(summaryPeriod, new Date());
    $('#next-period').disabled = range.start >= current.start;

    const radio = document.getElementById('period-' + summaryPeriod);
    if (radio) radio.checked = true;
  }

  function shiftPeriod(direction) {
    const y = summaryRef.getFullYear();
    const m = summaryRef.getMonth();
    const d = summaryRef.getDate();
    if (summaryPeriod === 'day') summaryRef = new Date(y, m, d + direction);
    else if (summaryPeriod === 'week') summaryRef = new Date(y, m, d + 7 * direction);
    else if (summaryPeriod === 'month') summaryRef = new Date(y, m + direction, 1);
    else summaryRef = new Date(y + direction, 0, 1);
    renderSummary();
  }

  $('#prev-period').addEventListener('click', () => shiftPeriod(-1));

  $('#next-period').addEventListener('click', () => {
    if ($('#next-period').disabled) return;
    shiftPeriod(1);
  });

  $$('input[name="period"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      if (PERIODS.indexOf(radio.value) === -1) return;
      summaryPeriod = radio.value;
      summaryRef = new Date();
      try { localStorage.setItem(PERIOD_KEY, summaryPeriod); } catch (e) { /* ignore */ }
      renderSummary();
    });
  });

  try {
    const stored = localStorage.getItem(PERIOD_KEY);
    if (PERIODS.indexOf(stored) !== -1) summaryPeriod = stored;
  } catch (e) { /* ignore */ }

  // ---------- Wiring ----------
  $$('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => setView(btn.dataset.nav));
  });

  if (fab) {
    fab.addEventListener('click', () => {
      resetForm();
      setView('add');
      amountInput.focus();
    });
  }

  // Keep the default date/time fresh if the app sat in the background with an empty form.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !editingId && !amountInput.value) {
      paidAtInput.value = toLocalInput(new Date());
      updateEntryPreview();
    }
  });

  // Another tab/window changed the data.
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) expenses = loadExpenses();
    else if (event.key === INCOMES_KEY) incomes = loadIncomes();
    else if (event.key === ACCOUNTS_KEY) accountData = loadAccountData();
    else return;
    refreshCurrentView();
  });

  // ---------- Start ----------
  prefs = loadPrefs();
  expenses = loadExpenses();
  incomes = loadIncomes();
  accountData = loadAccountData();
  listRef = monthStart(new Date());
  summaryRef = new Date();
  resetForm();
  resetIncomeForm();
  maybeShowFirstUse();
  setView('add');

  // Ask the browser not to evict our data when storage is tight.
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist();
    }
  } catch (e) { /* ignore */ }

  // Offline support (only works over https or localhost).
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => { /* offline mode unavailable, app still works */ });
    });
  }
})();
