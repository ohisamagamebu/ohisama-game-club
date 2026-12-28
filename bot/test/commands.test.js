import test from 'node:test';
import assert from 'node:assert/strict';
import { commands } from '../src/commands.js';

test('Discord slash command definitions are unique and valid', () => {
  const definitions = commands.map(command => command.toJSON());
  const names = definitions.map(command => command.name);
  assert.equal(new Set(names).size, names.length, 'slash command names must be unique');
  for (const command of definitions) {
    assert.match(command.name, /^[a-z0-9_-]{1,32}$/);
    assert.ok(command.description.length > 0 && command.description.length <= 100);
    assert.ok((command.options || []).length <= 25, command.name + ' must stay within Discord option limits');
  }
});
