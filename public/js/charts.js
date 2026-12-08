const palette = ['#67d6a0', '#d28775', '#83b9dd', '#e8bc69', '#bf9be0', '#8fc2a1', '#dd9ab6'];
const moneyShort = value => new Intl.NumberFormat('id-ID', { notation: 'compact', maximumFractionDigits: 1 }).format(value);
const themeColor = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

function prepareCanvas(canvas) {
  const bounds = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(bounds.width * ratio));
  canvas.height = Math.max(1, Math.round(bounds.height * ratio));
  const context = canvas.getContext('2d');
  context.scale(ratio, ratio);
  return { context, width: bounds.width, height: bounds.height };
}

export function drawCashflow(canvas, rows) {
  const { context: ctx, width, height } = prepareCanvas(canvas);
  const grid = themeColor('--chart-grid', '#2c3731');
  const label = themeColor('--chart-label', '#829087');
  const hole = themeColor('--chart-hole', '#171e1b');
  const pad = { top: 16, right: 12, bottom: 28, left: 43 };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const values = rows.flatMap(row => [row.income || 0, row.expense || 0]);
  const max = Math.max(1, ...values) * 1.15;
  ctx.font = '10px Segoe UI, sans-serif';
  ctx.textBaseline = 'middle';
  for (let index = 0; index <= 3; index += 1) {
    const y = pad.top + (plotHeight * index) / 3;
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(width - pad.right, y); ctx.stroke();
    ctx.fillStyle = label;
    ctx.textAlign = 'right';
    ctx.fillText(index === 3 ? '0' : moneyShort(max * (1 - index / 3)), pad.left - 7, y);
  }
  if (!rows.length) return;
  const x = index => rows.length === 1 ? pad.left + plotWidth / 2 : pad.left + (index * plotWidth) / (rows.length - 1);
  const y = value => pad.top + plotHeight * (1 - value / max);
  const monthLabel = month => new Intl.DateTimeFormat('id-ID', { month: 'short' }).format(new Date(`${month}-15T12:00:00`));
  rows.forEach((row, index) => {
    ctx.fillStyle = label; ctx.textAlign = 'center';
    ctx.fillText(monthLabel(row.month), x(index), height - 11);
  });
  for (const [key, color] of [['income', themeColor('--chart-income', '#67d6a0')], ['expense', themeColor('--chart-expense', '#d28775')]]) {
    const points = rows.map((row, index) => ({ x: x(index), y: y(row[key] || 0) }));
    if (points.length > 1) {
      ctx.beginPath();
      points.forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y));
      ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.stroke();
    }
    points.forEach(point => {
      ctx.beginPath(); ctx.arc(point.x, point.y, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = color; ctx.fill();
      ctx.strokeStyle = hole; ctx.lineWidth = 2; ctx.stroke();
    });
  }
  canvas.title = rows.map(row => `${row.month}: pemasukan Rp${row.income || 0}, pengeluaran Rp${row.expense || 0}`).join('\n');
}

export function drawCategories(canvas, rows) {
  const { context: ctx, width, height } = prepareCanvas(canvas);
  const grid = themeColor('--chart-grid', '#2b3730');
  const total = rows.reduce((sum, item) => sum + item.amount, 0);
  const centerX = width / 2;
  const centerY = height / 2;
  const radius = Math.min(width, height) * 0.43;
  const thickness = Math.max(12, radius * 0.24);
  let start = -Math.PI / 2;
  if (!total) {
    ctx.beginPath(); ctx.arc(centerX, centerY, radius - thickness / 2, 0, Math.PI * 2);
    ctx.strokeStyle = grid; ctx.lineWidth = thickness; ctx.stroke();
    return palette;
  }
  rows.forEach((item, index) => {
    const end = start + (item.amount / total) * Math.PI * 2;
    ctx.beginPath(); ctx.arc(centerX, centerY, radius - thickness / 2, start, end - 0.025);
    ctx.strokeStyle = palette[index % palette.length]; ctx.lineWidth = thickness; ctx.lineCap = 'butt'; ctx.stroke();
    start = end;
  });
  canvas.title = rows.map(item => `${item.category}: Rp${item.amount.toLocaleString('id-ID')}`).join('\n');
  return palette;
}

export function drawReport(canvas, rows) {
  const { context: ctx, width, height } = prepareCanvas(canvas);
  const grid = themeColor('--chart-grid', '#2b3730');
  const label = themeColor('--chart-label', '#829087');
  const income = themeColor('--chart-income', '#67d6a0');
  const expense = themeColor('--chart-expense', '#d28775');
  const pad = { top: 18, right: 16, bottom: 31, left: 50 };
  const chartWidth = width - pad.left - pad.right;
  const chartHeight = height - pad.top - pad.bottom;
  const max = Math.max(1, ...rows.flatMap(row => [row.income || 0, row.expense || 0])) * 1.12;
  for (let line = 0; line < 4; line += 1) {
    const y = pad.top + (chartHeight * line) / 3;
    ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(width - pad.right, y);
    ctx.strokeStyle = grid; ctx.stroke();
    ctx.fillStyle = label; ctx.font = '10px Segoe UI, sans-serif'; ctx.textAlign = 'right';
    ctx.fillText(moneyShort(max * (1 - line / 3)), pad.left - 8, y + 3);
  }
  const groupWidth = chartWidth / Math.max(1, rows.length);
  rows.forEach((row, index) => {
    const center = pad.left + groupWidth * (index + 0.5);
    const barWidth = Math.min(20, groupWidth * 0.28);
    const incomeHeight = (row.income / max) * chartHeight;
    const expenseHeight = (row.expense / max) * chartHeight;
    ctx.fillStyle = income; ctx.fillRect(center - barWidth - 2, pad.top + chartHeight - incomeHeight, barWidth, incomeHeight);
    ctx.fillStyle = expense; ctx.fillRect(center + 2, pad.top + chartHeight - expenseHeight, barWidth, expenseHeight);
    ctx.fillStyle = label; ctx.font = '10px Segoe UI, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(new Intl.DateTimeFormat('id-ID', { month: 'short' }).format(new Date(`${row.month}-15T12:00:00`)), center, height - 12);
  });
}