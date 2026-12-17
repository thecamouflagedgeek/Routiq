import test from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyIntentClient,
  isPlaceSearchClient,
  fatigueSeverityClient,
} from '../src/services/conversation/phrases.ts'

test('exact cafe utterance is classified as PLACE_SEARCH', () => {
  const text = 'Suggest me some nearby cafes.'
  assert.equal(isPlaceSearchClient(text), true)
  assert.equal(classifyIntentClient(text), 'PLACE_SEARCH')
})

test('natural place-search variants mirror backend intent rules', () => {
  const variants = [
    'Can you recommend a good cafe around here?',
    'Any good cafes?',
    'Find me restaurants on the way',
    'Any food places nearby?',
    'Where can I get petrol on my route?',
    'Suggest a petrol pump along the route',
    'Find a rest stop near my destination',
    'Is there a rest area on the way?',
    'Any cafes near destination?',
    "I'm hungry, where can I eat?",
    'Cafés near Bandra West open now',
    'Do you have any cafes nearby?',
    'Take me to a restaurant',
  ]
  for (const text of variants) {
    assert.equal(isPlaceSearchClient(text), true, `expected place search: ${text}`)
    assert.equal(classifyIntentClient(text), 'PLACE_SEARCH', `expected PLACE_SEARCH: ${text}`)
  }
})

test('non-requests stay out of PLACE_SEARCH', () => {
  for (const text of ['I love coffee', 'I had some good food yesterday', 'Take me to Bandra West']) {
    assert.equal(isPlaceSearchClient(text), false, `not a place search: ${text}`)
    assert.notEqual(classifyIntentClient(text), 'PLACE_SEARCH', `not PLACE_SEARCH: ${text}`)
  }
})

test('safety-critical priorities are unchanged', () => {
  assert.equal(classifyIntentClient('I crashed. Find me a coffee shop nearby'), 'EMERGENCY')
  assert.equal(
    classifyIntentClient("I'm tired. Find me a coffee shop on my route"),
    'FATIGUE_DISCLOSURE',
  )
  assert.equal(isPlaceSearchClient("I'm tired. Find me a coffee shop on my route"), true)
  assert.equal(fatigueSeverityClient("I'm tired. Find me a coffee shop on my route"), 'tired')
  assert.equal(fatigueSeverityClient("I'm falling asleep, find nearby cafes"), 'severe')
})

test('natural fatigue disclosures distinguish mild, significant, and severe', () => {
  assert.equal(fatigueSeverityClient("I'm feeling a little tired"), 'tired')
  assert.equal(fatigueSeverityClient("I'm really drowsy right now"), 'significant')
  assert.equal(fatigueSeverityClient("I'm exhausted"), 'significant')
  assert.equal(fatigueSeverityClient("I can't keep my eyes open"), 'severe')
  assert.equal(fatigueSeverityClient("I'm feeling okay now"), null)
  assert.equal(fatigueSeverityClient("Can you just talk to me?"), null)
})

test('destination queries remain DESTINATION_QUERY', () => {
  assert.equal(classifyIntentClient('How far am I from my destination?'), 'DESTINATION_QUERY')
  assert.equal(classifyIntentClient("What's the ETA?"), 'DESTINATION_QUERY')
})

test('position/pronoun selections are PLACE_SELECTION', () => {
  for (const text of [
    'Take me to the second one',
    'Okay, let\'s go there',
    'I want to visit that cafe',
    'Take me there',
  ]) {
    assert.equal(classifyIntentClient(text), 'PLACE_SELECTION', `expected PLACE_SELECTION: ${text}`)
    assert.equal(isPlaceSearchClient(text), false, `not a search: ${text}`)
  }
})

test('plain named destinations are not selections without search context', () => {
  assert.equal(classifyIntentClient('Take me to Bandra West'), 'GENERAL_CONVERSATION')
  assert.equal(classifyIntentClient("Let's go to Bandra West"), 'GENERAL_CONVERSATION')
})

test('resume and permanent-change intents are classified', () => {
  for (const text of ['Resume my journey', "Let's continue", "Let's continue to my original destination"]) {
    assert.equal(classifyIntentClient(text), 'RESUME_JOURNEY', `expected RESUME_JOURNEY: ${text}`)
  }
  for (const text of ['Change my destination to Mumbai', 'New permanent destination: Pune']) {
    assert.equal(classifyIntentClient(text), 'DESTINATION_CHANGE', `expected DESTINATION_CHANGE: ${text}`)
  }
})

test('temporary stop cancellation is distinct from a destination change', () => {
  for (const text of ['Cancel the cafe stop', 'Cancel my stop', 'The stop is cancelled']) {
    assert.equal(classifyIntentClient(text), 'CANCEL_STOP', `expected CANCEL_STOP: ${text}`)
    assert.equal(isPlaceSearchClient(text), false, `not a search: ${text}`)
  }
  assert.equal(classifyIntentClient('Change my destination to Mumbai'), 'DESTINATION_CHANGE')
  assert.notEqual(classifyIntentClient('Cancel my journey'), 'CANCEL_STOP')
})
