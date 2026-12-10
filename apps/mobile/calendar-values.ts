// Native calendars may return Date, ISO strings or epoch milliseconds.
// Date.parse(String(epoch)) is NaN and silently disables overlap detection.
export function calendarOverlap(event: { id: string; startDate: string | number | Date; endDate: string | number | Date }, start: string, end: string, excluded?: string) {
  const from = new Date(event.startDate).getTime(), to = new Date(event.endDate).getTime()
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw new Error('手机返回的事件时间无效，未执行写入')
  return event.id !== excluded && from < Date.parse(end) && to > Date.parse(start)
}
