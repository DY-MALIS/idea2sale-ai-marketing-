import { bangkokUsageDay } from './_billing.js';

export const listAllUserAccounts = async (auth) => {
  const users = [];
  let nextPageToken;
  do {
    const page = await auth.listUsers(1000, nextPageToken);
    users.push(...page.users.map((user) => ({ uid: user.uid, email: user.email || '', displayName: user.displayName || '' })));
    nextPageToken = page.pageToken;
  } while (nextPageToken);
  return users;
};

export const usageReportPeriods = (now = new Date()) => {
  const day = bangkokUsageDay(now);
  const monthStart = `${day.slice(0, 7)}-01`;
  const previousMonthStart = new Date(`${monthStart}T00:00:00.000Z`);
  previousMonthStart.setUTCMonth(previousMonthStart.getUTCMonth() - 1);
  return { day, monthStart, previousMonthStart: previousMonthStart.toISOString().slice(0, 10) };
};

const categories = ['text', 'image', 'video', 'music'];
const addCounts = (target, counts = {}) => {
  for (const [key, value] of Object.entries(counts)) {
    const units = Number(value);
    if (Number.isFinite(units) && units > 0) target[key] = (target[key] || 0) + units;
  }
};

export const summarizeUsageForUsers = (users, dailyRecords) => {
  const byUser = new Map(users.map((user) => [user.uid, {
    uid: user.uid,
    name: String(user.displayName || user.businessName || '').trim(),
    email: String(user.email || '').trim(),
    counts: {}, chargedCounts: {}, featureCounts: {},
  }]));
  for (const record of dailyRecords) {
    const uid = String(record.uid || '');
    if (!uid) continue;
    if (!byUser.has(uid)) byUser.set(uid, { uid, name: '', email: '', counts: {}, chargedCounts: {}, featureCounts: {} });
    const row = byUser.get(uid);
    addCounts(row.counts, record.counts);
    addCounts(row.chargedCounts, record.chargedCounts);
    addCounts(row.featureCounts, record.featureCounts);
  }
  const rows = [...byUser.values()].sort((a, b) => a.email.localeCompare(b.email) || a.uid.localeCompare(b.uid));
  const totals = { counts: {}, chargedCounts: {}, activeUsers: 0, userCount: rows.length };
  for (const row of rows) {
    addCounts(totals.counts, row.counts);
    addCounts(totals.chargedCounts, row.chargedCounts);
    if (categories.some((category) => Number(row.counts[category] || 0) > 0)) totals.activeUsers += 1;
  }
  return { rows, totals };
};

const csvCell = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
export const usageReportCsv = (summary) => {
  const header = ['User ID', 'Name', 'Email', ...categories.map((category) => `${category} uses`),
    ...categories.map((category) => `${category} counted toward limit`), 'Feature breakdown'];
  const rows = summary.rows.map((row) => [row.uid, row.name, row.email,
    ...categories.map((category) => row.counts[category] || 0),
    ...categories.map((category) => row.chargedCounts[category] || 0),
    Object.entries(row.featureCounts).sort(([a], [b]) => a.localeCompare(b)).map(([name, units]) => `${name}: ${units}`).join('; '),
  ]);
  return `\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
};

export const dailyAndMonthToDateCsv = (daily, monthToDate) => {
  const monthlyByUid = new Map(monthToDate.rows.map((row) => [row.uid, row]));
  const header = ['User ID', 'Name', 'Email',
    ...categories.map((category) => `today ${category} uses`),
    ...categories.map((category) => `today ${category} counted`),
    ...categories.map((category) => `month-to-date ${category} uses`),
    ...categories.map((category) => `month-to-date ${category} counted`),
    'Today feature breakdown', 'Month-to-date feature breakdown'];
  const breakdown = (counts) => Object.entries(counts || {}).sort(([a], [b]) => a.localeCompare(b))
    .map(([name, units]) => `${name}: ${units}`).join('; ');
  const rows = daily.rows.map((row) => {
    const monthly = monthlyByUid.get(row.uid) || { counts: {}, chargedCounts: {}, featureCounts: {} };
    return [row.uid, row.name, row.email,
      ...categories.map((category) => row.counts[category] || 0),
      ...categories.map((category) => row.chargedCounts[category] || 0),
      ...categories.map((category) => monthly.counts[category] || 0),
      ...categories.map((category) => monthly.chargedCounts[category] || 0),
      breakdown(row.featureCounts), breakdown(monthly.featureCounts)];
  });
  return `\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
};

export const usageReportCaption = (kind, label, totals) =>
  `${kind === 'monthly' ? 'Monthly' : 'Daily'} user usage · ${label}\n`
  + `Users: ${totals.userCount} · Active: ${totals.activeUsers}\n`
  + categories.map((category) => `${category}: ${totals.counts[category] || 0} uses (${totals.chargedCounts[category] || 0} counted)`).join('\n')
  + '\nThe attached CSV includes every account and a feature breakdown. Reporting begins when usage tracking was enabled.';

export const dailyUsageCaption = (day, dailyTotals, monthlyTotals) =>
  `Daily user usage · ${day} (18:00 Bangkok)\n`
  + `Users: ${dailyTotals.userCount} · Active today: ${dailyTotals.activeUsers}\n`
  + categories.map((category) => `${category}: today ${dailyTotals.counts[category] || 0}, month to date ${monthlyTotals.counts[category] || 0}`).join('\n')
  + '\nCSV includes every account, feature breakdown and counts against plan limits. Tracking begins from deployment.';

export const monthlyDashboardData = (users, records, month) => {
  const summary = summarizeUsageForUsers(users, records);
  const byDay = new Map();
  for (const record of records) {
    const day = String(record.day || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !day.startsWith(`${month}-`)) continue;
    if (!byDay.has(day)) byDay.set(day, { day, text: 0, image: 0, video: 0, music: 0, users: new Set() });
    const point = byDay.get(day);
    for (const category of categories) point[category] += Number(record.counts?.[category] || 0);
    if (categories.some((category) => Number(record.counts?.[category] || 0) > 0)) point.users.add(record.uid);
  }
  const trend = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day))
    .map(({ users: activeUsers, ...point }) => ({ ...point, activeUsers: activeUsers.size }));
  return { month, ...summary, trend };
};
