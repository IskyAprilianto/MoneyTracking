import { get, post, put, remove } from './api.js';
import { drawCashflow, drawCategories, drawReport } from './charts.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const money = value => `Rp${new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 }).format(value || 0)}`;
const dateValue = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const today = () => dateValue(new Date());
const dateLabel = value => value ? new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${value}T12:00:00`)) : 'Tanpa tanggal target';
const monthLabel = value => new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric' }).format(new Date(`${value}-15T12:00:00`));
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const expenseCategories = ['Makanan dan minuman', 'Transportasi', 'Tempat tinggal', 'Tagihan listrik dan air', 'Internet', 'Belanja', 'Kesehatan', 'Hiburan', 'Pendidikan', 'Kebutuhan pribadi', 'Keluarga', 'Cicilan', 'Pengeluaran lainnya'];
const incomeCategories = ['Gaji bulanan', 'Bonus', 'Uang lembur', 'Freelance', 'Bisnis', 'Hadiah', 'Pendapatan lainnya'];
const state = { view: 'dashboard', summary: null, accounts: [], transactions: [], goals: [], adminUsers: [], period: 'month', toastTimer: null };
const categoryColors = ['#67d6a0', '#d28775', '#83b9dd', '#e8bc69', '#bf9be0', '#8fc2a1', '#dd9ab6'];
let themeChoice = 'system';

function applyTheme() {
  const systemLight = window.matchMedia('(prefers-color-scheme: light)').matches;
  const theme = themeChoice === 'system' ? (systemLight ? 'light' : 'dark') : themeChoice;
  document.documentElement.dataset.theme = theme;
  const label = themeChoice === 'system' ? 'Sistem' : themeChoice === 'light' ? 'Terang' : 'Gelap';
  $('#theme-toggle').title = `Tema: ${label}. Klik untuk mengganti.`;
  $('#theme-toggle').setAttribute('aria-label', `Tema saat ini: ${label}`);
  if (state.view === 'dashboard' && state.summary) renderDashboard(state.summary);
  if (state.view === 'reports') safe(loadReports);
}

function initializeTheme() {
  try {
    const saved = localStorage.getItem('ruang-finansial-theme');
    if (['system', 'light', 'dark'].includes(saved)) themeChoice = saved;
  } catch {}
  applyTheme();
  $('#theme-toggle').addEventListener('click', () => {
    themeChoice = ({ system: 'dark', dark: 'light', light: 'system' })[themeChoice];
    try { localStorage.setItem('ruang-finansial-theme', themeChoice); } catch {}
    applyTheme();
  });
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (themeChoice === 'system') applyTheme();
  });
}

function showToast(message, error = false) {
  const toast = document.createElement('div');
  toast.className = `toast${error ? ' error' : ''}`;
  toast.textContent = message;
  $('#toast-region').append(toast);
  window.setTimeout(() => toast.remove(), 3600);
}

async function safe(action) {
  try { await action(); }
  catch (error) { showToast(error.message || 'Terjadi kesalahan.', true); }
}

function periodRange() {
  const now = new Date();
  const current = today();
  if (state.period === 'today') return { from: current, to: current };
  if (state.period === 'week') {
    const start = new Date(now);
    start.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    return { from: dateValue(start), to: current };
  }
  if (state.period === 'previous') {
    const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    return { from: dateValue(first), to: dateValue(new Date(now.getFullYear(), now.getMonth(), 0)) };
  }
  if (state.period === 'year') return { from: `${now.getFullYear()}-01-01`, to: current };
  if (state.period === 'custom') return { from: $('#date-from').value || `${current.slice(0, 7)}-01`, to: $('#date-to').value || current };
  return { from: `${current.slice(0, 7)}-01`, to: current };
}

function queryString(values) {
  const search = new URLSearchParams();
  Object.entries(values).forEach(([key, value]) => { if (value) search.set(key, value); });
  return search.toString();
}

function setView(view) {
  state.view = view;
  $$('.view').forEach(section => section.classList.toggle('is-visible', section.id === `view-${view}`));
  $$('.nav-link').forEach(button => button.classList.toggle('is-active', button.dataset.view === view));
  $('#current-section').textContent = ({ dashboard: 'Ringkasan', transactions: 'Transaksi', accounts: 'Rekening', savings: 'Tabungan', budgets: 'Anggaran', goals: 'Tujuan tabungan', reports: 'Laporan & data' })[view];
  $('#sidebar').classList.remove('is-open');
  if (view === 'dashboard' && state.summary) renderDashboard(state.summary);
  if (view === 'transactions') loadTransactions();
  if (view === 'accounts') loadAccounts();
  if (view === 'savings') loadSavings();
  if (view === 'budgets') loadBudgets();
  if (view === 'goals') loadGoals();
  if (view === 'reports') loadReports();
}

function iconFor(kind) {
  if (kind === 'income') return '<svg viewBox="0 0 24 24"><path d="M12 19V5m-6 6 6-6 6 6"/></svg>';
  if (kind === 'transfer') return '<svg viewBox="0 0 24 24"><path d="M7 7h13l-3-3m3 13H4l3 3"/><path d="M20 7v4M4 17v-4"/></svg>';
  return '<svg viewBox="0 0 24 24"><path d="M12 5v14m6-6-6 6-6-6"/></svg>';
}

function renderMetrics(summary) {
  const savings = summary.goals.reduce((total, goal) => total + goal.saved, 0);
  const data = [
    { label: 'Total saldo rekening', value: money(summary.totalBalance), icon: '▰', foot: `${summary.accounts.length} rekening aktif`, tone: '' },
    { label: 'Pemasukan periode ini', value: money(summary.incomes), icon: '↗', foot: dateRangeText(summary.from, summary.to), tone: 'positive' },
    { label: 'Pengeluaran periode ini', value: money(summary.expenses), icon: '↘', foot: dateRangeText(summary.from, summary.to), tone: 'negative' },
    { label: 'Dana pada tujuan', value: money(savings), icon: '◎', foot: `${summary.goals.length} tujuan tabungan`, tone: '' },
    { label: 'Sisa anggaran bulan ini', value: money(summary.budgetRemaining), icon: '▤', foot: summary.budgetTotal ? `dari ${money(summary.budgetTotal)} ditetapkan` : 'Belum ada anggaran', tone: summary.budgetRemaining < 0 ? 'negative' : '' },
    { label: 'Tingkat tabungan', value: `${summary.savingsRate}%`, icon: '⌁', foot: 'dari pemasukan bersih periode ini', tone: summary.savingsRate > 0 ? 'positive' : '' }
  ];
  $('#metric-grid').innerHTML = data.map(item => `<article class="metric-card"><div class="metric-top"><span>${item.label}</span><span class="metric-icon" aria-hidden="true">${item.icon}</span></div><div class="metric-value">${item.value}</div><div class="metric-foot"><span class="${item.tone}">${item.foot}</span></div></article>`).join('');
}

function dateRangeText(from, to) { return from === to ? dateLabel(from) : `${dateLabel(from)} – ${dateLabel(to)}`; }

function renderTransactionsRows(items, compact = false) {
  return items.map(transaction => {
    const kind = transaction.type;
    const label = kind === 'income' ? 'Pemasukan' : kind === 'transfer' ? 'Transfer' : 'Pengeluaran';
    const amountClass = kind === 'income' ? 'amount-income' : kind === 'transfer' ? 'amount-transfer' : 'amount-expense';
    const amountPrefix = kind === 'income' ? '+' : kind === 'expense' ? '−' : '';
    const description = transaction.description || transaction.category;
    if (compact) return `<tr><td><div class="transaction-name"><span class="transaction-symbol ${kind}">${iconFor(kind)}</span><span><strong>${escapeHtml(description)}</strong><small>${escapeHtml(transaction.category)}</small></span></div></td><td>${dateLabel(transaction.transaction_date)}</td><td>${escapeHtml(transaction.account_name || '—')}</td><td class="align-right ${amountClass}">${amountPrefix}${money(transaction.amount)}</td></tr>`;
    return `<tr><td><div class="transaction-name"><span class="transaction-symbol ${kind}">${iconFor(kind)}</span><span><strong>${escapeHtml(description)}</strong><small>${label}</small></span></div></td><td><span class="category-pill">${escapeHtml(transaction.category)}</span></td><td>${dateLabel(transaction.transaction_date)}</td><td>${escapeHtml(transaction.account_name || '—')}${transaction.destination_account_name ? ` → ${escapeHtml(transaction.destination_account_name)}` : ''}</td><td class="align-right ${amountClass}">${amountPrefix}${money(transaction.amount)}</td><td><div class="row-actions">${kind !== 'transfer' ? `<button class="row-action" data-action="edit" data-id="${transaction.id}" title="Edit transaksi" aria-label="Edit transaksi">${editIcon()}</button>` : ''}<button class="row-action delete" data-action="delete" data-id="${transaction.id}" title="Hapus transaksi" aria-label="Hapus transaksi">${trashIcon()}</button></div></td></tr>`;
  }).join('');
}

function editIcon() { return '<svg viewBox="0 0 24 24"><path d="m14 5 5 5M4 20l4-.8L19 8a2.1 2.1 0 0 0-3-3L5 16l-1 4Z"/></svg>'; }
function trashIcon() { return '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6m4-6v6M5 7l1 14h12l1-14M9 7V4h6v3"/></svg>'; }

function renderDashboard(summary) {
  renderMetrics(summary);
  $('#category-period').textContent = monthLabel(summary.to.slice(0, 7));
  $('#cashflow-empty').hidden = summary.monthly.length > 0;
  drawCashflow($('#cashflow-chart'), summary.monthly);
  const total = summary.categories.reduce((sum, item) => sum + item.amount, 0);
  $('#category-empty').hidden = total > 0;
  drawCategories($('#category-chart'), summary.categories);
  $('#category-center').innerHTML = total ? `<strong>${money(total)}</strong><span>pengeluaran</span>` : '';
  $('#category-legend').innerHTML = summary.categories.slice(0, 5).map((item, index) => `<div class="legend-row"><span class="legend-label"><i class="legend-swatch" style="background:${categoryColors[index % categoryColors.length]}"></i><span>${escapeHtml(item.category)}</span></span><strong>${money(item.amount)}</strong></div>`).join('');
  $('#recent-transactions').innerHTML = renderTransactionsRows(summary.transactions, true);
  $('#recent-empty').hidden = summary.transactions.length > 0;
  const positive = summary.incomes - summary.expenses;
  const insight = !summary.totalBalance && !summary.incomes && !summary.expenses
    ? 'Mulai dengan menambahkan rekening. Setelah itu, catat pemasukan dan pengeluaran untuk melihat gambaran keuangan Anda.'
    : positive >= 0
      ? `Arus kas periode ini <strong>surplus ${money(positive)}</strong>. ${summary.savingsRate ? `Tingkat tabungan tercatat ${summary.savingsRate}%.` : 'Buat tujuan tabungan untuk merencanakan alokasi surplus.'}`
      : `Pengeluaran melebihi pemasukan sebesar <strong>${money(Math.abs(positive))}</strong> pada periode terpilih. Tinjau kategori pengeluaran dan anggaran Anda.`;
  $('#financial-insight').innerHTML = `<div class="insight-rule"><i></i><span>${insight}</span></div>`;
  $('#largest-expense').innerHTML = summary.largestExpense
    ? `<small>Transaksi pengeluaran terbesar · periode ini</small><strong>${escapeHtml(summary.largestExpense.description || summary.largestExpense.category)}</strong><span>${money(summary.largestExpense.amount)} · ${dateLabel(summary.largestExpense.transaction_date)}</span>`
    : '<small>Transaksi pengeluaran terbesar</small><strong>Belum ada data</strong><span>Transaksi akan muncul di sini.</span>';
  const alerts = summary.budgetAlerts;
  $('#budget-alerts').hidden = !alerts.length;
  $('#budget-alerts').innerHTML = alerts.map(item => `${escapeHtml(item.category)}: ${Math.round(item.ratio * 100)}% terpakai${item.ratio >= 1 ? ' · anggaran terlampaui' : ' · anggaran hampir habis'}`).join(' &nbsp;•&nbsp; ');
}

async function loadDashboard() {
  const range = periodRange();
  const summary = await get(`/api/summary?${queryString(range)}`);
  state.summary = summary;
  state.accounts = summary.accounts;
  state.goals = summary.goals;
  renderDashboard(summary);
}

function updateCategoryOptions(selected = '') {
  const values = [...new Set([...incomeCategories, ...expenseCategories, selected].filter(Boolean))];
  $('#category-options').innerHTML = values.map(value => `<option value="${escapeHtml(value)}"></option>`).join('');
}

function fillAccountSelect(select, selected, omit) {
  if (!select) return;
  const accounts = state.accounts.filter(account => account.id !== Number(omit));
  select.innerHTML = accounts.length
    ? accounts.map(account => `<option value="${account.id}" ${account.id === Number(selected) ? 'selected' : ''}>${escapeHtml(account.name)} · ${money(account.balance)}</option>`).join('')
    : '<option value="">Tambahkan rekening terlebih dahulu</option>';
}

function refreshAccountSelects(selectedAccount, selectedDestination) {
  fillAccountSelect($('#transaction-form [name="accountId"]'), selectedAccount);
  fillAccountSelect($('#transaction-form [name="destinationAccountId"]'), selectedDestination, selectedAccount);
  const transferFrom = $('#transfer-form [name="accountId"]');
  const transferTo = $('#transfer-form [name="destinationAccountId"]');
  fillAccountSelect(transferFrom, selectedAccount);
  fillAccountSelect(transferTo, selectedDestination, transferFrom?.value);
  fillAccountSelect($('#movement-form [name="accountId"]'), selectedAccount);
  fillAccountSelect($('#movement-form [name="savingsAccountId"]'), selectedDestination, $('#movement-form [name="accountId"]')?.value);
}

function showTransactionDialog(transaction = null) {
  if (!state.accounts.length) { showToast('Tambahkan rekening sebelum mencatat transaksi.', true); setView('accounts'); return; }
  const form = $('#transaction-form');
  form.reset();
  form.dataset.idempotencyKey = crypto.randomUUID();
  form.elements.id.value = transaction?.id || '';
  form.elements.type.value = transaction?.type || 'expense';
  form.elements.amount.value = transaction?.amount || '';
  form.elements.category.value = transaction?.category || '';
  form.elements.description.value = transaction?.description || '';
  form.elements.transactionDate.value = transaction?.transaction_date || today();
  form.elements.paymentMethod.value = transaction?.payment_method || '';
  form.elements.note.value = transaction?.note || '';
  updateCategoryOptions(transaction?.category || '');
  refreshAccountSelects(transaction?.account_id, transaction?.destination_account_id);
  $('#transaction-modal-title').textContent = transaction ? 'Edit transaksi' : 'Catat transaksi';
  updateTransactionFields();
  $('#transaction-dialog').showModal();
}

function updateTransactionFields() {
  const type = $('#transaction-form').elements.type.value;
  $('#transaction-form .destination-field').hidden = type !== 'transfer';
  $('#transaction-form .destination-field select').required = type === 'transfer';
  if (type === 'transfer') $('#transaction-form').elements.category.value = 'Transfer';
  else if ($('#transaction-form').elements.category.value === 'Transfer') $('#transaction-form').elements.category.value = '';
}

async function loadAccounts() {
  state.accounts = await get('/api/accounts');
  renderAccounts();
  refreshAccountSelects();
}

async function loadSavings() {
  state.accounts = await get('/api/accounts');
  const savings = state.accounts.filter(account => account.kind === 'Tabungan');
  const savingsIds = new Set(savings.map(account => Number(account.id)));
  const balance = savings.reduce((sum, account) => sum + account.balance, 0);
  $('#savings-overview').innerHTML = `<div class="account-overview-card"><span>Total saldo tabungan</span><strong>${money(balance)}</strong></div><div class="account-overview-card"><span>Rekening tabungan</span><strong>${savings.length} rekening</strong></div>`;
  $('#savings-grid').innerHTML = savings.length ? savings.map(account => `<article class="account-card"><div class="account-type"><svg viewBox="0 0 24 24"><path d="M5 10h12a3 3 0 0 1 3 3v4a2 2 0 0 1-2 2H7a4 4 0 0 1-4-4v-2a3 3 0 0 1 2-3Z"/><path d="M7 10V7a3 3 0 0 1 3-3h5"/></svg>Tabungan</div><div class="account-name">${escapeHtml(account.name)}</div><div class="account-balance">${money(account.balance)}</div><div class="account-actions"><button class="row-action" data-action="edit-account" data-id="${account.id}" title="Edit rekening" aria-label="Edit rekening ${escapeHtml(account.name)}">${editIcon()}</button><button class="row-action delete" data-action="delete-account" data-id="${account.id}" title="Hapus rekening" aria-label="Hapus rekening ${escapeHtml(account.name)}">${trashIcon()}</button></div></article>`).join('') : `<div class="empty-state panel" style="grid-column:1/-1"><span>Belum ada rekening tabungan</span><small>Buat rekening dengan jenis Tabungan untuk memisahkan saldo simpanan dari rekening harian.</small><button class="button button-secondary" data-action="add-savings">Tambah tabungan</button></div>`;
  const transactions = await get('/api/transactions');
  const movements = transactions.filter(transaction =>
    savingsIds.has(Number(transaction.account_id)) || savingsIds.has(Number(transaction.destination_account_id))
  );
  $('#savings-history').innerHTML = movements.map(transaction => {
    const fromSavings = savingsIds.has(Number(transaction.account_id));
    const toSavings = savingsIds.has(Number(transaction.destination_account_id));
    let activity;
    let amountLabel;
    let amountColor = 'var(--chart-expense)';
    if (transaction.type === 'transfer' && fromSavings && toSavings) {
      activity = 'Transfer antar rekening tabungan';
      amountLabel = `↔ ${money(transaction.amount)}`;
      amountColor = 'var(--text)';
    } else if (transaction.type === 'transfer' && toSavings) {
      activity = 'Setoran dari rekening lain';
      amountLabel = `+${money(transaction.amount)}`;
      amountColor = 'var(--chart-income)';
    } else if (transaction.type === 'transfer') {
      activity = 'Transfer ke rekening lain';
      amountLabel = `−${money(transaction.amount)}`;
    } else if (transaction.type === 'income') {
      activity = 'Pemasukan';
      amountLabel = `+${money(transaction.amount)}`;
      amountColor = 'var(--chart-income)';
    } else {
      activity = 'Pengeluaran';
      amountLabel = `−${money(transaction.amount)}`;
    }
    const accountLabel = transaction.type === 'transfer'
      ? `${escapeHtml(transaction.account_name)} → ${escapeHtml(transaction.destination_account_name || '')}`
      : escapeHtml(transaction.account_name);
    return `<tr><td>${dateLabel(transaction.transaction_date)}</td><td>${activity}</td><td>${accountLabel}</td><td class="align-right"><strong style="color:${amountColor}">${amountLabel}</strong></td></tr>`;
  }).join('');
  $('#savings-empty').hidden = movements.length > 0;
}

function renderAccounts() {
  const total = state.accounts.reduce((sum, account) => sum + account.balance, 0);
  const kinds = new Set(state.accounts.map(account => account.kind)).size;
  $('#account-overview').innerHTML = `<div class="account-overview-card"><span>Total saldo seluruh rekening</span><strong>${money(total)}</strong></div><div class="account-overview-card"><span>Tempat penyimpanan aktif</span><strong>${state.accounts.length} rekening <small>· ${kinds} jenis</small></strong></div>`;
  $('#account-grid').innerHTML = state.accounts.length ? state.accounts.map(account => `<article class="account-card"><div class="account-type"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18"/></svg>${escapeHtml(account.kind)}</div><div class="account-name">${escapeHtml(account.name)}</div><div class="account-balance">${money(account.balance)}</div><div class="account-actions"><button class="row-action" data-action="edit-account" data-id="${account.id}" title="Edit rekening" aria-label="Edit rekening ${escapeHtml(account.name)}">${editIcon()}</button><button class="row-action delete" data-action="delete-account" data-id="${account.id}" title="Hapus rekening" aria-label="Hapus rekening ${escapeHtml(account.name)}">${trashIcon()}</button></div></article>`).join('') : `<div class="empty-state panel" style="grid-column:1/-1"><span>Belum ada rekening</span><small>Tambahkan rekening atau dompet yang Anda gunakan. Saldo awal boleh diisi nol.</small><button class="button button-secondary" data-action="add-account">Tambah rekening</button></div>`;
  const selects = [$('#transfer-form [name="accountId"]'), $('#transfer-form [name="destinationAccountId"]')];
  selects.forEach((select, index) => {
    const old = select.value;
    fillAccountSelect(select, old || state.accounts[index]?.id, index ? selects[0].value : undefined);
    select.disabled = state.accounts.length < 2;
  });
  $('#transfer-form button').disabled = state.accounts.length < 2;
}

function showAccountDialog(account = null, defaultKind = 'Bank') {
  const form = $('#account-form');
  form.reset();
  form.elements.id.value = account?.id || '';
  form.elements.name.value = account?.name || '';
  form.elements.kind.value = account?.kind || defaultKind;
  form.elements.openingBalance.value = account?.opening_balance ?? 0;
  $('#account-modal-title').textContent = account ? 'Edit rekening' : 'Tambah rekening';
  openDialog($('#account-dialog'));
}

async function loadTransactions() {
  const values = {
    search: $('#transaction-search').value.trim(), type: $('#filter-type').value,
    category: $('#filter-category').value, from: $('#filter-from').value,
    to: $('#filter-to').value, sort: $('#sort-transactions').value === 'amount' ? 'amount' : ''
  };
  const transactions = await get(`/api/transactions?${queryString(values)}`);
  state.transactions = transactions;
  const categories = [...new Set(transactions.map(item => item.category))].sort((a, b) => a.localeCompare(b, 'id'));
  const categorySelect = $('#filter-category');
  const selectedCategory = categorySelect.value;
  categorySelect.innerHTML = `<option value="">Semua kategori</option>${categories.map(category => `<option value="${escapeHtml(category)}">${escapeHtml(category)}</option>`).join('')}`;
  categorySelect.value = categories.includes(selectedCategory) ? selectedCategory : '';
  $('#transactions-body').innerHTML = renderTransactionsRows(transactions);
  $('#transactions-empty').hidden = transactions.length > 0;
  $('#transaction-count').textContent = `${transactions.length} transaksi ditampilkan`;
}

async function loadBudgets() {
  const month = $('#budget-month').value || today().slice(0, 7);
  $('#budget-month').value = month;
  const [budgets, transactions] = await Promise.all([
    get(`/api/budgets?month=${month}`),
    get(`/api/transactions?from=${month}-01&to=${dateValue(new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0))}&type=expense`)
  ]);
  const spent = Object.groupBy(transactions, transaction => transaction.category);
  const used = Object.fromEntries(Object.entries(spent).map(([category, entries]) => [category, entries.reduce((sum, item) => sum + item.amount, 0)]));
  const budgetSum = budgets.reduce((sum, item) => sum + item.amount, 0);
  const spentSum = Object.values(used).reduce((sum, amount) => sum + amount, 0);
  $('#budget-summary').innerHTML = `<div class="budget-summary-card"><span>Total anggaran</span><strong>${money(budgetSum)}</strong></div><div class="budget-summary-card"><span>Pengeluaran aktual</span><strong>${money(spentSum)}</strong></div><div class="budget-summary-card"><span>Sisa keseluruhan</span><strong>${money(budgetSum - spentSum)}</strong></div>`;
  $('#budget-list').innerHTML = budgets.length ? budgets.map(item => {
    const actual = used[item.category] || 0;
    const ratio = actual / item.amount;
    const tone = ratio >= 1 ? 'over' : ratio >= .8 ? 'warning' : '';
    return `<article class="budget-item"><div class="budget-category">${escapeHtml(item.category)}</div><div><div class="progress-track"><div class="progress-fill ${tone}" style="width:${Math.min(100, Math.round(ratio * 100))}%"></div></div><div class="budget-status"><span>${Math.round(ratio * 100)}% terpakai</span><span>${ratio >= 1 ? 'Melebihi batas' : ratio >= .8 ? 'Mendekati batas' : 'Dalam batas'}</span></div></div><div class="budget-amounts"><strong>${money(actual)}</strong> / ${money(item.amount)}</div></article>`;
  }).join('') : `<div class="empty-state panel"><span>Belum ada anggaran untuk ${monthLabel(month)}</span><small>Tambahkan batas per kategori untuk memantau pengeluaran.</small><button class="button button-secondary" data-action="add-budget">Atur anggaran</button></div>`;
}

async function loadGoals() {
  const goals = await get('/api/goals');
  state.goals = goals;
  const histories = await Promise.all(goals.map(goal => get(`/api/goals/${goal.id}/movements`)));
  const sumSaved = goals.reduce((sum, goal) => sum + goal.saved, 0);
  const sumTarget = goals.reduce((sum, goal) => sum + goal.target_amount, 0);
  $('#goal-total').innerHTML = `Terkumpul di semua tujuan &nbsp; <strong>${money(sumSaved)}</strong> <span> / ${money(sumTarget)}</span>`;
  $('#goal-grid').innerHTML = goals.length ? goals.map((goal, index) => {
    const history = histories[index];
    const historyMarkup = history.length ? history.map(item => `<div class="goal-movement"><span><strong>${item.amount > 0 ? 'Setoran' : 'Penarikan'}</strong><small>${dateLabel(item.movement_date)} · ${escapeHtml(item.account_name)}</small></span><b class="${item.amount > 0 ? 'amount-income' : 'amount-expense'}">${item.amount > 0 ? '+' : '−'}${money(Math.abs(item.amount))}</b></div>`).join('') : '<small class="goal-history-empty">Belum ada mutasi untuk tujuan ini.</small>';
    return `<article class="goal-card"><div class="goal-card-top"><h3>${escapeHtml(goal.name)}</h3><small>${dateLabel(goal.target_date)}</small></div><div class="progress-track"><div class="progress-fill" style="width:${goal.progress}%"></div></div><div class="goal-progress-text"><span>${money(goal.saved)} dari ${money(goal.target_amount)}</span><strong>${goal.progress}%</strong></div><div class="goal-actions"><button class="button button-secondary" data-action="goal-deposit" data-id="${goal.id}">Setor</button><button class="button button-quiet" data-action="goal-withdraw" data-id="${goal.id}">Tarik</button></div><details class="goal-history"><summary>Riwayat mutasi <span>${history.length}</span></summary><div class="goal-history-list">${historyMarkup}</div></details></article>`;
  }).join('') : `<div class="empty-state panel" style="grid-column:1/-1"><span>Belum ada tujuan tabungan</span><small>Buat target seperti dana darurat atau rencana liburan.</small><button class="button button-secondary" data-action="add-goal">Buat tujuan</button></div>`;
}

async function loadReports() {
  const from = `${today().slice(0, 4)}-01-01`;
  const summary = await get(`/api/summary?from=${from}&to=${today()}`);
  drawReport($('#report-chart'), summary.monthly);
  const config = await get('/api/config');
  const backupPanel = $('.backup-panel');
  backupPanel.hidden = !config.backups;
  $('.local-status strong').textContent = config.storage === 'cloudflare-d1' ? 'Data tersimpan di cloud' : 'Data tersimpan lokal';
  $('.local-status small').textContent = config.storage === 'cloudflare-d1' ? 'Cloudflare D1' : 'SQLite di perangkat ini';
  if (!config.backups) return;
  const backups = await get('/api/backups');
  $('#backup-list').innerHTML = backups.length ? backups.map(item => `<div class="backup-item"><span>${escapeHtml(item.name)} <small>· ${formatBytes(item.size)}</small></span><a href="/api/backups/${encodeURIComponent(item.name)}">Unduh</a></div>`).join('') : '<small style="color:#7b8980">Backup akan muncul di sini.</small>';
}

function configureUserForm(user = null) {
  const form = $('#user-form');
  form.reset();
  form.elements.id.value = user?.id || '';
  form.elements.username.value = user?.username || '';
  form.elements.password.required = !user;
  $('#user-password-label').textContent = user ? 'Password baru (opsional)' : 'Password awal';
  form.elements.password.placeholder = user ? 'Kosongkan jika tidak ingin mengganti' : '';
  form.querySelector('[type="submit"]').textContent = user ? 'Simpan perubahan' : 'Buat akun';
  $('#user-cancel-edit').hidden = !user;
}

async function loadAdminUsers() {
  const users = await get('/api/admin/users');
  state.adminUsers = users;
  $('#admin-user-list').innerHTML = users.length ? users.map(user =>
    `<div class="admin-user-row"><div class="admin-user-ident"><strong>${escapeHtml(user.username)}</strong><small>${user.role === 'superadmin' ? 'Superadmin' : 'Pengguna'}</small></div>${user.role === 'user' ? `<div class="admin-user-actions"><button class="row-action" data-action="edit-user" data-id="${user.id}" title="Edit akun ${escapeHtml(user.username)}" aria-label="Edit akun ${escapeHtml(user.username)}">${editIcon()}</button><button class="row-action delete" data-action="delete-user" data-id="${user.id}" title="Hapus akun ${escapeHtml(user.username)}" aria-label="Hapus akun ${escapeHtml(user.username)}">${trashIcon()}</button></div>` : ''}</div>`
  ).join('') : '<small>Belum ada akun.</small>';
}

function formatBytes(bytes) {
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function openGoalMovement(goal, direction) {
  if (state.accounts.length < 2) { showToast('Tambahkan minimal dua rekening untuk memindahkan dana tujuan tabungan.', true); setView('accounts'); return; }
  const form = $('#movement-form');
  form.reset();
  form.dataset.idempotencyKey = crypto.randomUUID();
  form.elements.goalId.value = goal.id;
  form.elements.direction.value = direction;
  form.elements.movementDate.value = today();
  $('#movement-title').textContent = direction === 'deposit' ? `Setor ke ${goal.name}` : `Tarik dari ${goal.name}`;
  refreshAccountSelects(state.accounts[0].id, state.accounts[1].id);
  $('#movement-dialog').showModal();
}

function downloadCsv(rows) {
  const columns = ['Tanggal', 'Jenis', 'Kategori', 'Keterangan', 'Rekening', 'Nominal', 'Catatan'];
  const data = rows.map(item => [item.transaction_date, item.type, item.category, item.description, item.account_name, item.amount, item.note]);
  const csv = [columns, ...data].map(row => row.map(value => `"${String(value ?? '').replaceAll('"', '""')}"`).join(',')).join('\r\n');
  const blob = new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `laporan-transaksi-${today()}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function openDialog(dialog) { dialog.showModal(); }

function bindEvents() {
  $$('.nav-link').forEach(button => button.addEventListener('click', () => setView(button.dataset.view)));
  $$('[data-open-view]').forEach(button => button.addEventListener('click', () => setView(button.dataset.openView)));
  $('#menu-button').addEventListener('click', () => $('#sidebar').classList.toggle('is-open'));
  $('#logout-button').addEventListener('click', () => safe(async () => {
    await post('/auth/logout', {});
    location.assign('/login');
  }));
  $('#manage-users-button').addEventListener('click', () => safe(async () => {
    configureUserForm();
    await loadAdminUsers();
    openDialog($('#users-dialog'));
  }));
  $('#user-form').addEventListener('submit', event => safe(async () => {
    event.preventDefault();
    const form = event.currentTarget;
    const id = form.elements.id.value;
    const body = { username: form.elements.username.value, password: form.elements.password.value };
    if (id) await put(`/api/admin/users/${id}`, body);
    else await post('/api/admin/users', body);
    configureUserForm();
    showToast(id ? 'Akun pengguna berhasil diperbarui.' : 'Akun pengguna berhasil dibuat.');
    await loadAdminUsers();
  }));
  $('#user-cancel-edit').addEventListener('click', () => configureUserForm());
  $('#admin-user-list').addEventListener('click', event => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const user = state.adminUsers.find(item => item.id === Number(button.dataset.id));
    if (!user || user.role !== 'user') return;
    if (button.dataset.action === 'edit-user') configureUserForm(user);
    if (button.dataset.action === 'delete-user') safe(async () => {
      if (!confirm(`Hapus akun "${user.username}" secara permanen beserta semua rekening, transaksi, anggaran, tujuan, dan mutasi tabungannya? Tindakan ini tidak dapat dibatalkan.`)) return;
      await remove(`/api/admin/users/${user.id}`);
      configureUserForm();
      showToast('Akun dan seluruh data keuangannya berhasil dihapus.');
      await loadAdminUsers();
    });
  });
  $('#quick-add').addEventListener('click', () => showTransactionDialog());
  $('#transaction-add').addEventListener('click', () => showTransactionDialog());
  $('#account-add').addEventListener('click', () => showAccountDialog());
  $('#savings-add').addEventListener('click', () => showAccountDialog(null, 'Tabungan'));
  $('#budget-add').addEventListener('click', () => {
    $('#budget-form').elements.month.value = $('#budget-month').value || today().slice(0, 7);
    updateCategoryOptions(); openDialog($('#budget-dialog'));
  });
  $('#goal-add').addEventListener('click', () => openDialog($('#goal-dialog')));
  $$('.close-modal').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
  $('#transaction-form').elements.type.addEventListener('change', updateTransactionFields);
  $('#transaction-form').elements.accountId.addEventListener('change', () => fillAccountSelect($('#transaction-form').elements.destinationAccountId, undefined, $('#transaction-form').elements.accountId.value));
  $('#transfer-form').elements.accountId.addEventListener('change', () => fillAccountSelect($('#transfer-form').elements.destinationAccountId, undefined, $('#transfer-form').elements.accountId.value));
  $('#movement-form').elements.accountId.addEventListener('change', () => fillAccountSelect($('#movement-form').elements.savingsAccountId, undefined, $('#movement-form').elements.accountId.value));
  $('#period-select').addEventListener('change', async event => {
    state.period = event.target.value;
    $('#custom-range').hidden = state.period !== 'custom';
    if (state.period === 'custom') {
      const range = periodRange(); $('#date-from').value = range.from; $('#date-to').value = range.to;
    }
    await safe(loadDashboard);
  });
  $('#date-from').addEventListener('change', () => safe(loadDashboard));
  $('#date-to').addEventListener('change', () => safe(loadDashboard));
  let searchTimer;
  $('#transaction-search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => safe(loadTransactions), 180); });
  ['filter-type', 'filter-category', 'filter-from', 'filter-to', 'sort-transactions'].forEach(id => $(`#${id}`).addEventListener('change', () => safe(loadTransactions)));
  $('#budget-month').addEventListener('change', () => safe(loadBudgets));

  $('#transaction-form').addEventListener('submit', event => safe(async () => {
    event.preventDefault();
    const form = event.currentTarget;
    const id = form.elements.id.value;
    const body = {
      type: form.elements.type.value, amount: form.elements.amount.value,
      category: form.elements.category.value, description: form.elements.description.value,
      transactionDate: form.elements.transactionDate.value, accountId: form.elements.accountId.value,
      destinationAccountId: form.elements.destinationAccountId.value, note: form.elements.note.value,
      paymentMethod: form.elements.paymentMethod.value
    };
    if (id) await put(`/api/transactions/${id}`, body);
    else await post('/api/transactions', { ...body, idempotencyKey: form.dataset.idempotencyKey });
    $('#transaction-dialog').close();
    showToast(id ? 'Transaksi berhasil diperbarui.' : 'Transaksi berhasil disimpan.');
    await Promise.all([loadDashboard(), loadAccounts(), state.view === 'transactions' ? loadTransactions() : Promise.resolve(), state.view === 'savings' ? loadSavings() : Promise.resolve()]);
  }));

  $('#account-form').addEventListener('submit', event => safe(async () => {
    event.preventDefault();
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    if (body.id) await put(`/api/accounts/${body.id}`, body);
    else await post('/api/accounts', body);
    $('#account-dialog').close(); form.reset();
    showToast(body.id ? 'Rekening berhasil diperbarui.' : 'Rekening berhasil ditambahkan.');
    await loadAccounts(); await loadDashboard();
    if (state.view === 'savings') await loadSavings();
  }));

  $('#transfer-form').addEventListener('submit', event => safe(async () => {
    event.preventDefault();
    const form = event.currentTarget;
    if (form.elements.accountId.value === form.elements.destinationAccountId.value) throw new Error('Pilih rekening tujuan yang berbeda.');
    await post('/api/transactions', {
      type: 'transfer', amount: form.elements.amount.value, category: 'Transfer', description: 'Transfer antar rekening',
      transactionDate: form.elements.transactionDate.value, accountId: form.elements.accountId.value,
      destinationAccountId: form.elements.destinationAccountId.value, idempotencyKey: form.dataset.idempotencyKey
    });
    form.elements.amount.value = ''; form.elements.transactionDate.value = today();
    form.dataset.idempotencyKey = crypto.randomUUID();
    showToast('Transfer berhasil dicatat tanpa mengubah total pemasukan/pengeluaran.');
    await loadAccounts(); await loadDashboard();
    if (state.view === 'savings') await loadSavings();
  }));

  $('#budget-form').addEventListener('submit', event => safe(async () => {
    event.preventDefault();
    const form = event.currentTarget;
    await put('/api/budgets', Object.fromEntries(new FormData(form)));
    $('#budget-dialog').close(); form.reset();
    showToast('Anggaran berhasil disimpan.');
    await loadBudgets(); await loadDashboard();
  }));

  $('#goal-form').addEventListener('submit', event => safe(async () => {
    event.preventDefault();
    const form = event.currentTarget;
    await post('/api/goals', Object.fromEntries(new FormData(form)));
    $('#goal-dialog').close(); form.reset();
    showToast('Tujuan tabungan berhasil dibuat.');
    await loadGoals(); await loadDashboard();
  }));

  $('#movement-form').addEventListener('submit', event => safe(async () => {
    event.preventDefault();
    const form = event.currentTarget;
    const goal = state.goals.find(item => item.id === Number(form.elements.goalId.value));
    if (form.elements.direction.value === 'withdraw' && Number(form.elements.amount.value) > goal.saved) throw new Error('Nominal penarikan melebihi saldo tujuan.');
    await post(`/api/goals/${form.elements.goalId.value}/movements`, {
      ...Object.fromEntries(new FormData(form)), idempotencyKey: form.dataset.idempotencyKey
    });
    $('#movement-dialog').close();
    showToast(form.elements.direction.value === 'deposit' ? 'Setoran berhasil dicatat.' : 'Penarikan berhasil dicatat.');
    await loadGoals(); await loadAccounts(); await loadDashboard();
  }));

  $('#transactions-body').addEventListener('click', event => safe(async () => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const transaction = state.transactions.find(item => item.id === Number(button.dataset.id));
    if (button.dataset.action === 'edit' && transaction) showTransactionDialog(transaction);
    if (button.dataset.action === 'delete' && transaction && confirm(`Hapus transaksi “${transaction.description || transaction.category}” sebesar ${money(transaction.amount)}? Saldo rekening akan dihitung ulang.`)) {
      await remove(`/api/transactions/${transaction.id}`);
      showToast('Transaksi berhasil dihapus.'); await loadTransactions(); await loadDashboard(); await loadAccounts();
    }
  }));

  document.body.addEventListener('click', event => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const actions = {
      'add-account': () => showAccountDialog(),
      'add-savings': () => showAccountDialog(null, 'Tabungan'),
      'edit-account': () => {
        const account = state.accounts.find(item => item.id === Number(button.dataset.id));
        if (account) showAccountDialog(account);
      },
      'delete-account': () => safe(async () => {
        const account = state.accounts.find(item => item.id === Number(button.dataset.id));
        if (!account || !confirm(`Hapus rekening “${account.name}”? Rekening yang memiliki riwayat transaksi atau tabungan tidak dapat dihapus.`)) return;
        await remove(`/api/accounts/${account.id}`);
        showToast('Rekening berhasil dihapus.');
        await loadAccounts(); await loadDashboard();
        if (state.view === 'savings') await loadSavings();
      }),
      'add-budget': () => { $('#budget-form').elements.month.value = $('#budget-month').value || today().slice(0, 7); openDialog($('#budget-dialog')); },
      'add-goal': () => openDialog($('#goal-dialog')),
      'goal-deposit': () => { const goal = state.goals.find(item => item.id === Number(button.dataset.id)); if (goal) openGoalMovement(goal, 'deposit'); },
      'goal-withdraw': () => { const goal = state.goals.find(item => item.id === Number(button.dataset.id)); if (goal) openGoalMovement(goal, 'withdraw'); }
    };
    actions[button.dataset.action]?.();
  });

  $('#create-backup').addEventListener('click', () => safe(async () => {
    const result = await post('/api/backups', {});
    showToast(`Backup terverifikasi: ${result.name}`); await loadReports();
  }));
  $('#export-csv').addEventListener('click', () => safe(async () => downloadCsv(await get('/api/transactions'))));
  $('#restore-file').addEventListener('change', event => safe(async () => {
    const file = event.target.files[0];
    if (!file) return;
    if (!confirm(`Pulihkan database dari “${file.name}”? Aplikasi akan menyimpan backup database saat ini terlebih dahulu, lalu mengganti data aktif.`)) { event.target.value = ''; return; }
    const response = await fetch('/api/restore-upload', { method: 'POST', headers: { 'Content-Type': 'application/vnd.sqlite3' }, body: file });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Pemulihan gagal.');
    showToast('Database berhasil diverifikasi dan dipulihkan.');
    await Promise.all([loadDashboard(), loadAccounts(), loadReports()]);
  }));

  window.addEventListener('resize', () => {
    if (state.view === 'dashboard' && state.summary) renderDashboard(state.summary);
    if (state.view === 'reports') safe(loadReports);
  });
}

async function start() {
  const config = await get('/api/config');
  const isCloudStorage = config.storage === 'cloudflare-d1';
  $('#logout-button').hidden = !isCloudStorage;
  $('#manage-users-button').hidden = config.role !== 'superadmin';
  $('.local-status strong').textContent = isCloudStorage ? 'Data tersimpan di cloud' : 'Data tersimpan lokal';
  $('.local-status small').textContent = isCloudStorage ? 'Cloudflare D1' : 'SQLite di perangkat ini';
  $('.sidebar-foot').textContent = isCloudStorage ? 'CLOUD · DATA TERPISAH' : 'RUANG PRIVAT · OFFLINE';
  initializeTheme();
  $('#today-label').textContent = new Intl.DateTimeFormat('id-ID', { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date());
  $('#transfer-form').elements.transactionDate.value = today();
  $('#transfer-form').dataset.idempotencyKey = crypto.randomUUID();
  $('#budget-month').value = today().slice(0, 7);
  updateCategoryOptions();
  bindEvents();
  await Promise.all([loadAccounts(), loadDashboard()]);
}

start().catch(error => showToast(error.message || 'Aplikasi gagal dimulai.', true));