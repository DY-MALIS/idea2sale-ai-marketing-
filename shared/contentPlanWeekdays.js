const weekdays = new Map([
  ['ចន្ទ', 0], ['អង្គារ', 1], ['ពុធ', 2], ['ព្រហស្បតិ៍', 3],
  ['សុក្រ', 4], ['សៅរ៍', 5], ['អាទិត្យ', 6],
  ['monday', 0], ['mon', 0], ['tuesday', 1], ['tue', 1],
  ['wednesday', 2], ['wed', 2], ['thursday', 3], ['thu', 3],
  ['friday', 4], ['fri', 4], ['saturday', 5], ['sat', 5],
  ['sunday', 6], ['sun', 6],
]);

const bangkokDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit',
});

// A recurring weekly calendar has no year, month or day number. Anchor it to
// the next Monday (today when run on Monday), preserving the weekday order.
export function dateForWeeklyPlanDay(label, now = new Date()) {
  const offset = weekdays.get(String(label || '').trim().replace(/^["']|["']$/g, '').toLowerCase());
  if (offset === undefined) return null;
  const today = new Date(`${bangkokDate.format(now)}T00:00:00Z`);
  const daysUntilMonday = (8 - today.getUTCDay()) % 7;
  today.setUTCDate(today.getUTCDate() + daysUntilMonday + offset);
  return today.toISOString().slice(0, 10);
}

export function anchorWeeklyContentPlanRows(planText, now = new Date()) {
  return String(planText || '').split('\n').map((line) => {
    const separator = line.indexOf(',');
    if (separator < 0) return line;
    const label = line.slice(0, separator);
    const date = dateForWeeklyPlanDay(label, now);
    return date ? `${date} ${label.trim()}${line.slice(separator)}` : line;
  }).join('\n');
}

// read-excel-file represents Excel time-only cells as dates in December 1899.
// Keep just their clock time so the AI cannot mistake 1899 for a posting year.
export function contentPlanSpreadsheetCellText(cell) {
  if (cell instanceof Date && cell.getUTCFullYear() < 1901) return cell.toISOString().slice(11, 16);
  return String(cell ?? '');
}
