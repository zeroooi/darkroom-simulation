const assert = require('node:assert/strict');
const { test } = require('node:test');
const { ensureUsbReverse } = require('../adb-reverse.cjs');

test('sets up USB reverse only for authorized USB devices with no mapping', async () => {
  const calls = [];
  const replies = [
    'List of devices attached\nnew-phone device usb:1-1\nready-phone device usb:1-2\nother-owner device usb:1-3\nwaiting unauthorized usb:1-4\nemulator-5554 device product:sdk\n',
    '',
    '',
    'UsbFfs tcp:8765 tcp:8765\n',
    'UsbFfs tcp:8765 tcp:9765\n',
  ];
  await ensureUsbReverse('/path/to/adb', 8765, async (_bin, args) => {
    calls.push(args);
    return { stdout: replies.shift() };
  });
  assert.deepEqual(calls, [
    ['devices', '-l'],
    ['-s', 'new-phone', 'reverse', '--list'],
    ['-s', 'new-phone', 'reverse', '--no-rebind', 'tcp:8765', 'tcp:8765'],
    ['-s', 'ready-phone', 'reverse', '--list'],
    ['-s', 'other-owner', 'reverse', '--list'],
  ]);
});

test('a disconnect during a scan does not prevent setup for the next phone', async () => {
  const calls = [];
  await ensureUsbReverse('/path/to/adb', 8765, async (_bin, args) => {
    calls.push(args);
    if (args[0] === 'devices') return { stdout: 'removed device usb:1-1\nattached device usb:1-2\n' };
    if (args[1] === 'removed') throw new Error('device gone');
    return { stdout: '' };
  });
  assert.deepEqual(calls.at(-1), ['-s', 'attached', 'reverse', '--no-rebind', 'tcp:8765', 'tcp:8765']);
});
