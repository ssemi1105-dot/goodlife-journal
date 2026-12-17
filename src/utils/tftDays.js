// Use the same Korean calendar day as tft_calendar_days, even when travelling.
const dayKey = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function groupTftDays(matches = []) {
  const days = new Map();
  const seen = new Set();
  for (const match of matches) {
    const { match_id, played_at, queue_id, placement } = match;
    const time = Date.parse(played_at);
    if (!match_id || seen.has(match_id) || !Number.isFinite(time) ||
        ![1090, 1100].includes(queue_id) || !Number.isInteger(placement) || placement < 1 || placement > 8) continue;
    seen.add(match_id);
    const date = dayKey.format(time);
    if (!days.has(date)) days.set(date, { date, games: 0, top4: 0, wins: 0, matches: [] });
    const day = days.get(date);
    day.games++;
    if (placement <= 4) day.top4++;
    if (placement === 1) day.wins++;
    day.matches.push(match);
  }
  for (const day of days.values()) {
    day.matches.sort((a, b) => Date.parse(b.played_at) - Date.parse(a.played_at));
  }
  return [...days.values()].sort((a, b) => b.date.localeCompare(a.date));
}
