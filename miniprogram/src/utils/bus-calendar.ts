export interface CalendarCell {
  key: string;
  value: string;
  day: number;
  inRange: boolean;
  noTrips: boolean;
  enabled: boolean;
  inMonth: boolean;
  price: string;
}

export function calendarCells(
  month: string,
  today: string,
  endDate: string,
  prices: Record<string, string>,
): CalendarCell[] {
  const [year, number] = month.split('-').map(Number);
  if (!Number.isInteger(year) || !Number.isInteger(number) || number < 1 || number > 12) return [];
  const first = new Date(Date.UTC(year, number - 1, 1));
  const count = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const total = Math.ceil((first.getUTCDay() + count) / 7) * 7;
  return Array.from({ length: total }, (_, index) => {
    const date = new Date(first.getTime() + (index - first.getUTCDay()) * 86400000);
    const value = date.toISOString().slice(0, 10);
    const inMonth = value.slice(0, 7) === month;
    const inRange = inMonth && value >= today && value <= endDate;
    const rawPrice = inRange ? prices[value] || '查询中' : '';
    const noTrips = inRange && rawPrice === '无班次';
    const enabled = inRange && !noTrips;
    return {
      key: value,
      value,
      day: date.getUTCDate(),
      inMonth,
      inRange,
      enabled,
      noTrips,
      price: noTrips ? '' : rawPrice,
    };
  });
}

