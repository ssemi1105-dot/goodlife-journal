// Compare local calendar dates as ISO strings. Never shift them through UTC.
export function monthLength(month) {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month.startsWith('0000')) return 0;
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5));
  if (m !== 2) return [4, 6, 9, 11].includes(m) ? 30 : 31;
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
}

export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = Number(value.slice(-2));
  return day > 0 && day <= monthLength(value.slice(0, 7));
}
