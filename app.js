(() => {
  'use strict';

  // ---------- Constants ----------
  const STORAGE_KEY = 'expenses_v1';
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
  const MAX_AMOUNT = 100000000;
  const MAX_NOTE = 200;
  const MAX_LABEL = 30;
  const LOCALE = 'ar-EG-u-nu-latn'; // Arabic, Western digits 0-9

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  // ---------- State ----------
  let expenses = [];
  let editingId = null;
  let pendingDeleteId = null;
  let pendingMenuId = null;
  let currentView = 'add';
  let summaryPeriod = 'month'; // 'month' | 'week'
  let summaryRef = new Date();  // any date inside the period being viewed
  let listRef = new Date();     // any date inside the month shown on the list
  let listCategory = 'all';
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
    return numberFmt.format(n) + ' ج.م';
  }

  const round2 = (n) => Math.round(n * 100) / 100;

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

  // ---------- Storage ----------
  function isValidExpense(x) {
    return x && typeof x === 'object' &&
      typeof x.id === 'string' &&
      typeof x.amount === 'number' && isFinite(x.amount) && x.amount > 0 &&
      Object.prototype.hasOwnProperty.call(CATEGORIES, x.category) &&
      Object.prototype.hasOwnProperty.call(METHODS, x.method) &&
      (x.note === undefined || typeof x.note === 'string') &&
      (x.customLabel === undefined || typeof x.customLabel === 'string') &&
      parseLocal(x.paidAt) !== null;
  }

  // Rows are read leniently: a slightly odd row is repaired, never thrown away.
  // Only rows with no usable id, amount, category or date are dropped.
  function normalizeExpense(x) {
    if (!x || typeof x !== 'object') return null;
    if (typeof x.id !== 'string' || !x.id) return null;
    const amount = typeof x.amount === 'number' ? x.amount : parseAmount(x.amount);
    if (!isFinite(amount) || amount <= 0) return null;
    if (!Object.prototype.hasOwnProperty.call(CATEGORIES, x.category)) return null;
    if (parseLocal(x.paidAt) === null) return null;
    const out = Object.assign({}, x, { amount: round2(amount) });
    if (!Object.prototype.hasOwnProperty.call(METHODS, out.method)) out.method = 'cash';
    if (out.note !== undefined && typeof out.note !== 'string') delete out.note;
    if (out.customLabel !== undefined && typeof out.customLabel !== 'string') delete out.customLabel;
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
      // One bad row never takes the others down with it.
      return data.map(normalizeExpense).filter(Boolean);
    } catch (e) {
      // Corrupted data: keep a copy so nothing is silently lost, then start clean.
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

  function newId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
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

  // ---------- Navigation ----------
  const fab = $('#fab-add');

  function setView(name) {
    if (currentView === 'add' && name !== 'add' && editingId) {
      resetForm(); // leaving the screen cancels an unfinished edit
    }
    currentView = name;
    $$('[data-view]').forEach((section) => {
      section.hidden = section.id !== 'view-' + name;
    });
    $$('[data-nav]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.nav === name);
    });
    if (fab) fab.hidden = name !== 'list';
    if (name === 'add' && !editingId && !$('#amount').value) {
      $('#paidAt').value = toLocalInput(new Date());
      updateEntryPreview();
    }
    if (name === 'list') renderList();
    if (name === 'summary') renderSummary();
    window.scrollTo(0, 0);
  }

  // ---------- Form ----------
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
    previewEl.textContent = 'هيتسجل: ' +
      (hasAmount ? money(round2(amount)) + ' · ' : '') + formatDateTime(when);
    previewEl.hidden = false;
  }

  function applyRememberedCategory() {
    const cat = prefs.lastCategory;
    const method = prefs.lastMethod;
    if (cat && Object.prototype.hasOwnProperty.call(CATEGORIES, cat)) {
      const el = form.querySelector('input[name="category"][value="' + cat + '"]');
      if (el) el.checked = true;
    }
    if (method && Object.prototype.hasOwnProperty.call(METHODS, method)) {
      const el = form.querySelector('input[name="method"][value="' + method + '"]');
      if (el) el.checked = true;
    }
  }

  function resetForm(keepRemembered) {
    editingId = null;
    form.reset(); // radio defaults come back (method = cash, category = none)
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
    updateEntryPreview();
  }

  function readForm() {
    const rawAmount = amountInput.value.trim();
    const amount = round2(parseAmount(rawAmount));
    const catEl = form.querySelector('input[name="category"]:checked');
    const methodEl = form.querySelector('input[name="method"]:checked');
    const paidAt = paidAtInput.value;

    if (!rawAmount || !isFinite(amount) || amount <= 0) {
      return { error: 'اكتب المبلغ (لازم يكون أكبر من صفر)' };
    }
    if (amount >= MAX_AMOUNT) {
      return { error: 'المبلغ كبير قوي، اتأكد منه' };
    }
    if (!catEl) return { error: 'اختار التصنيف' };
    if (!parseLocal(paidAt)) return { error: 'اختار التاريخ والوقت' };
    if (!methodEl) return { error: 'اختار طريقة الدفع' };

    const note = noteInput.value.trim().slice(0, MAX_NOTE);
    const customLabel = catEl.value === 'other' ? customInput.value.trim().slice(0, MAX_LABEL) : '';

    return { value: { amount, category: catEl.value, paidAt, method: methodEl.value, note, customLabel } };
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
    paidAtInput.value = item.paidAt;
    noteInput.value = item.note || '';
    customInput.value = item.customLabel || '';
    toggleCustomLabel();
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
    noteInput.value = item.note || '';
    customInput.value = item.customLabel || '';
    paidAtInput.value = toLocalInput(new Date());
    toggleCustomLabel();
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
    if (event.target && event.target.name === 'category') {
      toggleCustomLabel();
      if (event.target.value === 'other') customInput.focus();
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
    const hasData = expenses.length > 0;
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

  // ---------- List ----------
  const listEl = $('#expense-list');
  const emptyEl = $('#empty-state');
  const emptyMonthEl = $('#empty-month');
  const emptyFilterEl = $('#empty-filter');
  const itemTpl = $('#expense-item-tpl');
  const dayTpl = $('#day-heading-tpl');
  const searchInput = $('#search-input');
  const filterChips = $('#filter-chips');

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

  function buildFilterChips() {
    if (!filterChips) return;
    filterChips.textContent = '';
    const make = (key, label) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'filter-chip' + (listCategory === key ? ' active' : '');
      btn.dataset.category = key;
      btn.textContent = label;
      btn.setAttribute('aria-pressed', listCategory === key ? 'true' : 'false');
      filterChips.appendChild(btn);
    };
    make('all', 'الكل');
    CATEGORY_KEYS.forEach((key) => make(key, FILTER_LABELS[key] || CATEGORIES[key]));
  }

  function matchesQuery(item, query) {
    if (!query) return true;
    const haystack = [
      categoryLabel(item),
      item.note || '',
      METHODS[item.method] || '',
      String(item.amount)
    ].join(' ').toLowerCase();
    return haystack.indexOf(query) !== -1;
  }

  function renderList() {
    buildFilterChips();
    const monthItems = expenses.filter((e) => inMonth(e, listRef));
    const query = listQuery.trim().toLowerCase();
    const filtered = monthItems.filter((e) =>
      (listCategory === 'all' || e.category === listCategory) && matchesQuery(e, query)
    );

    $('#list-month-label').textContent = formatMonthLabel(listRef);
    const monthTotal = round2(monthItems.reduce((sum, e) => sum + e.amount, 0));
    $('#list-month-total').textContent = monthItems.length
      ? 'إجمالي الشهر: ' + money(monthTotal) + ' · ' + monthItems.length + ' مصروف'
      : 'مفيش مصاريف في الشهر ده';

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
      heading.querySelector('.js-day-total').textContent = money(round2(total));
      frag.appendChild(heading);

      items.forEach((item) => {
        const row = itemTpl.content.firstElementChild.cloneNode(true);
        row.classList.add('cat-' + item.category);
        row.dataset.id = item.id;
        row.querySelector('.js-category').textContent = categoryLabel(item);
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

  filterChips.addEventListener('click', (event) => {
    const chip = event.target.closest('.filter-chip');
    if (!chip) return;
    listCategory = chip.dataset.category;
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

  // ---------- Delete (with confirmation) ----------
  const dialog = $('#confirm-dialog');

  function deleteExpense(id) {
    const previous = expenses.slice();
    expenses = expenses.filter((e) => e.id !== id);
    if (!saveExpenses()) {
      expenses = previous;
      toast('معرفتش أحذف، جرّب تاني');
      return;
    }
    renderList();
    if (currentView === 'summary') renderSummary();
    toast('اتحذف ✓');
  }

  function askDelete(id) {
    pendingDeleteId = id;
    if (dialog && typeof dialog.showModal === 'function') {
      dialog.showModal();
    } else if (window.confirm('تحذف المصروف ده؟')) {
      deleteExpense(id);
      pendingDeleteId = null;
    } else {
      pendingDeleteId = null;
    }
  }

  $('#confirm-yes').addEventListener('click', () => {
    const id = pendingDeleteId;
    pendingDeleteId = null;
    if (dialog.open) dialog.close();
    if (id) deleteExpense(id);
  });

  $('#confirm-no').addEventListener('click', () => {
    pendingDeleteId = null;
    if (dialog.open) dialog.close();
  });

  dialog.addEventListener('close', () => { pendingDeleteId = null; });

  // ---------- Summary (week or month) ----------
  const breakdownEl = $('#category-breakdown');
  const breakdownList = $('#breakdown-list');

  function renderBreakdown(byCategory, total) {
    breakdownList.textContent = '';
    const rows = CATEGORY_KEYS
      .map((key) => ({ key, label: CATEGORIES[key], amount: byCategory[key] || 0 }))
      .filter((row) => row.amount > 0)
      .sort((a, b) => b.amount - a.amount);

    if (!rows.length || total <= 0) {
      breakdownEl.hidden = true;
      return;
    }

    rows.forEach((row) => {
      const share = row.amount / total;
      const pct = Math.round(share * 100);
      const pctLabel = share > 0 && pct === 0 ? '<1%' : pct + '%';

      const li = document.createElement('li');
      li.className = 'breakdown-row cat-' + row.key;

      const head = document.createElement('div');
      head.className = 'breakdown-head';

      const name = document.createElement('span');
      name.className = 'bd-name';
      name.textContent = row.label;

      const amount = document.createElement('span');
      amount.className = 'bd-amount';
      amount.textContent = money(round2(row.amount)) + ' · ' + pctLabel;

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
      breakdownList.appendChild(li);
    });
    breakdownEl.hidden = false;
  }

  function renderSummary() {
    const range = periodRange(summaryPeriod, summaryRef);
    const from = dayKey(range.start);
    const to = dayKey(range.end);
    let total = 0;
    let cash = 0;
    let card = 0;
    let count = 0;
    const byCategory = {};

    expenses.forEach((e) => {
      const day = e.paidAt.slice(0, 10);
      if (day < from || day > to) return;
      total += e.amount;
      count += 1;
      byCategory[e.category] = (byCategory[e.category] || 0) + e.amount;
      if (e.method === 'cash') cash += e.amount;
      else card += e.amount;
    });

    $('#month-label').textContent = summaryPeriod === 'week'
      ? formatWeekLabel(range.start, range.end)
      : formatMonthLabel(range.start);
    $('#summary-total-label').textContent = summaryPeriod === 'week' ? 'إجمالي الأسبوع' : 'إجمالي الشهر';
    $('#month-total').textContent = money(round2(total));
    $('#summary-count').textContent = count
      ? count + ' مصروف'
      : 'مفيش مصاريف في الفترة دي';
    $('#month-cash').textContent = money(round2(cash));
    $('#month-card').textContent = money(round2(card));

    renderBreakdown(byCategory, total);

    const current = periodRange(summaryPeriod, new Date());
    $('#next-month').disabled = range.start >= current.start;

    const radio = document.getElementById('period-' + summaryPeriod);
    if (radio) radio.checked = true;
  }

  function shiftPeriod(direction) {
    if (summaryPeriod === 'week') {
      summaryRef = new Date(summaryRef.getFullYear(), summaryRef.getMonth(), summaryRef.getDate() + 7 * direction);
    } else {
      summaryRef = new Date(summaryRef.getFullYear(), summaryRef.getMonth() + direction, 1);
    }
    renderSummary();
  }

  $('#prev-month').addEventListener('click', () => shiftPeriod(-1));

  $('#next-month').addEventListener('click', () => {
    const next = periodRange(summaryPeriod, summaryPeriod === 'week'
      ? new Date(summaryRef.getFullYear(), summaryRef.getMonth(), summaryRef.getDate() + 7)
      : new Date(summaryRef.getFullYear(), summaryRef.getMonth() + 1, 1));
    if (next.start > periodRange(summaryPeriod, new Date()).start) return;
    shiftPeriod(1);
  });

  $$('input[name="period"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      summaryPeriod = radio.value === 'week' ? 'week' : 'month';
      try { localStorage.setItem(PERIOD_KEY, summaryPeriod); } catch (e) { /* ignore */ }
      renderSummary();
    });
  });

  try {
    if (localStorage.getItem(PERIOD_KEY) === 'week') summaryPeriod = 'week';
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
    if (event.key !== STORAGE_KEY) return;
    expenses = loadExpenses();
    if (currentView === 'list') renderList();
    if (currentView === 'summary') renderSummary();
  });

  // ---------- Start ----------
  prefs = loadPrefs();
  expenses = loadExpenses();
  listRef = monthStart(new Date());
  summaryRef = new Date();
  resetForm();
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
