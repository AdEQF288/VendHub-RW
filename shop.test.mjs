// node shop.test.mjs
import assert from 'node:assert/strict';
import {crc16, promptpay} from './shop.js';
assert.equal(crc16('123456789'), '29B1'); // standard check value for CRC-16/CCITT-FALSE
const qr = promptpay('0813254311', 35);
assert.equal(qr.slice(0, -4), '00020101021229370016A0000006770101110113006681325431153037645405' + '35.00' + '5802TH6304');
assert.equal(qr.slice(-4), crc16(qr.slice(0, -4)));
assert.throws(() => promptpay('081325431', 35));
assert.throws(() => promptpay('0813254311', 0));
console.log('ok', qr);
