import test from 'node:test'
import assert from 'node:assert/strict'
import { hazardsAnswer } from '../src/lib/assistCommands.ts'
import { warningSource } from '../src/lib/warnings.ts'

test('map and voice disclose community evidence and estimated impact', () => {
  const h = {type:'pothole', source:'user', severity:'high', status:'corroborated', confirmations:1,
    confidence:0.57, reported_at:new Date(Date.now()-120000).toISOString(), along_m:300, risk_points:3.5}
  assert.match(warningSource(h), /corroborated.*57%.*1 independent confirmation .*2 min ago/)
  assert.match(hazardsAnswer([h], 100, false), /Pothole 200 m.*corroborated.*57%.*3.5 points/)
  assert.doesNotMatch(hazardsAnswer([h], 301, false), /Pothole/)
})
