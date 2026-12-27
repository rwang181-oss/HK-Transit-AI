const assert = require('node:assert/strict');
const policies = require('../../.core-test-dist/journey/planner/routePolicies.js');
function option(id, totalMinutes, transfers, walkingMeters = 300, waitMin = 5) {
  return {
    id,
    totalMinutes,
    walkingMeters,
    waitMin,
    itinerary: { transfers, isDirect: transfers === 0 },
  };
}

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }

test('recommended keeps a direct route first when the saving is under eight minutes', () => {
  const ranked = policies.applyJourneyPolicy([
    option('transfer', 30, 1),
    option('direct', 37, 0),
  ], 'recommended');
  assert.equal(ranked[0].id, 'direct');
});

test('recommended allows a much faster transfer route to overtake direct', () => {
  const ranked = policies.applyJourneyPolicy([
    option('direct', 38, 0),
    option('transfer', 30, 1),
  ], 'recommended');
  assert.equal(ranked[0].id, 'transfer');
});

test('direct policy groups all direct routes before transfers', () => {
  const ranked = policies.applyJourneyPolicy([
    option('transfer', 20, 1),
    option('direct', 45, 0),
  ], 'direct');
  assert.equal(ranked[0].id, 'direct');
});

test('one-transfer policy removes routes with two or more transfers', () => {
  const ranked = policies.applyJourneyPolicy([
    option('two', 20, 2),
    option('one', 30, 1),
    option('direct', 35, 0),
  ], 'oneTransfer');
  assert.deepEqual(ranked.map((item) => item.id).sort(), ['direct', 'one']);
});

test('fastest and less-walking policies use materially different priorities', () => {
  const values = [option('fast', 20, 1, 900), option('walk', 30, 0, 100)];
  assert.equal(policies.applyJourneyPolicy(values, 'fastest')[0].id, 'fast');
  assert.equal(policies.applyJourneyPolicy(values, 'lessWalking')[0].id, 'walk');
});

(async () => {
  for (const { name, fn } of tests) {
    await fn();
    console.log(`✓ ${name}`);
  }
  console.log(`\n${tests.length} journey policy tests passed.`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
