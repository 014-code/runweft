import test from 'node:test'
import assert from 'node:assert/strict'
import { calendarOverlap } from '../apps/mobile/calendar-values.ts'

test('native epoch, Date and ISO event times all enforce calendar overlap', () => {
  const from = '2027-01-15T15:30:00+08:00', to = '2027-01-15T16:30:00+08:00'
  for (const [startDate, endDate] of [[Date.parse(from), Date.parse(to)], [new Date(from), new Date(to)], [from, to]]) {
    const event = { id: 'native', startDate: startDate!, endDate: endDate! }
    assert.equal(calendarOverlap(event, '2027-01-15T15:45:00+08:00', '2027-01-15T16:15:00+08:00'), true)
    assert.equal(calendarOverlap(event, to, '2027-01-15T17:00:00+08:00'), false)
    assert.equal(calendarOverlap(event, from, to, 'native'), false)
  }
  assert.throws(() => calendarOverlap({ id: 'bad', startDate: 'invalid', endDate: to }, from, to), /时间无效/)
})
