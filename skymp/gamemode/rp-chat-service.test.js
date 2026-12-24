const assert = require('assert');
const { createRpChatService, RANGES } = require('./rp-chat-service');
const identity = require('./identity-service');

function createHarness() {
  const broadcasts = [];
  const notifications = [];
  const logs = [];
  let nowValue = 1000;
  let randomValue = 0.49;

  const service = createRpChatService({
    now: () => nowValue,
    random: () => randomValue,
    getCharacterName: () => 'Aela Nord',
    getDisplayName: (actorId, observerActorId) => {
      if (observerActorId === actorId) return 'Aela Nord';
      if (observerActorId === 0xaa) return 'Renowned Warrior';
      return 'Stranger';
    },
    getCharacterData: () => ({ characterId: 7, accountId: 3 }),
    sendNotification: (actorId, message) => notifications.push({ actorId, message }),
    broadcastProximityMessage: (actorId, message, radius) => {
      const render = typeof message === 'function' ? message : () => message;
      broadcasts.push({
        actorId,
        message: render(actorId),
        knownObserverMessage: render(0xaa),
        unknownObserverMessage: render(0xbb),
        radius
      });
    },
    logEvent: (event) => logs.push(event)
  });

  return {
    service,
    broadcasts,
    notifications,
    logs,
    setNow: (value) => { nowValue = value; },
    setRandom: (value) => { randomValue = value; }
  };
}

{
  const h = createHarness();
  assert.strictEqual(h.service.handleChatInput(0xff, '/me observes the door'), true);
  assert.deepStrictEqual(h.broadcasts[0], {
    actorId: 0xff,
    message: '* Aela Nord observes the door',
    knownObserverMessage: '* Renowned Warrior observes the door',
    unknownObserverMessage: '* Stranger observes the door',
    radius: RANGES.emote
  });
  assert.strictEqual(h.logs[0].type, 'me');
}

{
  const h = createHarness();
  h.service.handleChatInput(0xff, '/s careful');
  h.service.handleChatInput(0xff, '/g guards!');
  assert.strictEqual(h.broadcasts[0].message, 'Aela Nord whispers: careful');
  assert.strictEqual(h.broadcasts[0].unknownObserverMessage, 'Stranger whispers: careful');
  assert.strictEqual(h.broadcasts[0].radius, RANGES.whisper);
  assert.strictEqual(h.broadcasts[1].message, 'Aela Nord shouts: guards!');
  assert.strictEqual(h.broadcasts[1].knownObserverMessage, 'Renowned Warrior shouts: guards!');
  assert.strictEqual(h.broadcasts[1].radius, RANGES.shout);
}

{
  const h = createHarness();
  h.setRandom(0.99);
  h.service.handleChatInput(0xff, '/roll 20');
  assert.strictEqual(h.broadcasts[0].message, '* Aela Nord rolled 1d20 and got 20');
}

{
  const h = createHarness();
  h.service.handleChatInput(0xff, '/report player stuck in a door');
  h.service.handleChatInput(0xff, '/report according to the report');
  assert.strictEqual(h.notifications[0].message, 'Report sent to staff.');
  assert.strictEqual(h.notifications[1].message, 'Please wait before sending another report.');
  assert.strictEqual(h.logs[0].type, 'report');
}

{
  const h = createHarness();
  for (let i = 0; i < 6; i += 1) {
    h.service.handleChatInput(0xff, `fala ${i}`);
  }
  assert.strictEqual(h.broadcasts.length, 5);
  assert.strictEqual(h.notifications[0].message, "You're sending messages too fast. Wait a few seconds.");

  h.setNow(12000);
  h.service.handleChatInput(0xff, 'returned to the normal');
  assert.strictEqual(h.broadcasts.length, 6);
}

{
  const h = createHarness();
  assert.strictEqual(h.service.handleChatInput(0xff, '/kick ff motivo'), false);
}

{
  const observer = { characterId: 10, firstName: 'Jon', lastName: 'Battleborn' };
  const target = { characterId: 20, firstName: 'Jarl', lastName: 'Balgruuf' };
  assert.strictEqual(identity.getDisplayName(observer, target), 'Stranger');
  identity.cacheKnownIdentity(10, 20, 'Jarl Balgruuf', 'introduced');
  assert.strictEqual(identity.getDisplayName(observer, target), 'Jarl Balgruuf');
  assert.strictEqual(identity.getDisplayName(target, target), 'Jarl Balgruuf');
}

console.log('rp-chat-service tests passed');
