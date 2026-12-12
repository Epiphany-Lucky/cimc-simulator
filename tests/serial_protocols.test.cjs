const test = require('node:test');
const assert = require('node:assert/strict');
const { hex, parseHex, crc16, buildCustom, buildModbus, decodeEntries } = require('../web/serial-protocols.js');

const customRead = 'AA 55 FF FF 41 00 0C 01 EE 1F 55 AA';
const customReply = 'AA 55 00 01 02 00 0F 01 41 00 01 4A 10 55 AA';
const customStart = 'AA 55 00 01 88 00 0C 01 A9 1D 55 AA';
const modbusRead = '11 03 00 6B 00 03 76 87';
const modbusReply = '11 03 06 AE 41 56 52 43 40 49 AD';
const modbusException = '01 83 02 C0 F1';

function log(id, direction, data, channel = 'rs485') {
  return { id, direction, channel, time: '12:00:00', hex: data, text: '' };
}

test('HEX accepts pasted lines or unseparated bytes and enforces lengths', () => {
  assert.equal(hex(parseHex('aa55\n 01\t23')), 'AA 55 01 23');
  assert.deepEqual(parseHex('   ', { allowEmpty: true }), new Uint8Array());
  assert.throws(() => parseHex(''));
  assert.throws(() => parseHex('AA B'));
  assert.throws(() => parseHex('AB QQ'));
  assert.throws(() => parseHex('AB CD', { maxBytes: 1 }));
});

test('CRC check value and contest vectors include the header and use high byte first', () => {
  assert.equal(crc16(Buffer.from('123456789')), 0x4B37);
  assert.equal(hex(buildCustom(0xFFFF, 0x41, parseHex('', { allowEmpty: true }))), customRead);
  const wireExamples = [
    [0xFFFF, 0x01, '0023', 'AA55FFFF01000E010023DDC655AA'],
    [0x0023, 0xFF, '', 'AA550023FF000C011AFE55AA'],
    [0x0001, 0x02, '410001', customReply],
    [0x0001, 0x03, '688C3BE4', 'AA55000103001001688C3BE4335355AA'],
    [0x0001, 0xFF, '', 'AA550001FF000C011D0655AA'],
    [0x0001, 0x43, '', 'AA55000143000C018D2355AA'],
    [0x0001, 0x02, '43688C3BE4', 'AA5500010200110143688C3BE4C69455AA'],
    [0x0001, 0x04, '3FC0000041B2666642C76666', 'AA550001040018013FC0000041B2666642C76666628055AA'],
    [0x0001, 0x44, '', 'AA55000144000C01F92255AA'],
    [0x0001, 0x02, '443FC0000041B2666642C76666', 'AA55000102001901443FC0000041B2666642C76666602055AA'],
    [0x0001, 0x05, '3FC0000041B2666642C76666', 'AA550001050018013FC0000041B2666642C76666F24155AA'],
    [0x0001, 0x45, '', 'AA55000145000C01052355AA'],
    [0x0001, 0x02, '453FC0000041B2666642C76666', 'AA55000102001901453FC0000041B2666642C76666E12255AA'],
    [0x0001, 0x10, '0003', 'AA55000110000E0100038F9455AA'],
    [0x0001, 0x88, '', customStart],
  ];
  for (const [id, type, payload, expected] of wireExamples) {
    assert.deepEqual(buildCustom(id, type, parseHex(payload, { allowEmpty: true })), parseHex(expected));
  }
  assert.throws(() => buildCustom(0x10000, 0x41, new Uint8Array()));
  assert.throws(() => buildCustom(1, 0x100, new Uint8Array()));
  assert.equal(buildCustom(1, 0x41, new Uint8Array(4084)).length, 4096);
  assert.throws(() => buildCustom(1, 0x41, new Uint8Array(4085)));
});

test('custom decoder combines fragments and uses the original frame direction and log time', () => {
  const chunks = [
    log(1, 'rx', customRead), log(2, 'tx', 'AA'), log(3, 'rx', customRead),
    log(4, 'tx', `${customReply.slice(3)} ${customStart} AA 55 00`),
  ];
  const rows = decodeEntries(chunks, 'custom');
  assert.deepEqual(rows.map(row => row.id), [1, 2, 3, 4, 4]);
  assert.deepEqual(rows.map(row => row.direction), ['rx', 'tx', 'rx', 'tx', 'tx']);
  assert.equal(rows[1].hex, customReply);
  assert.match(rows[1].summary, /读取设备 ID应答.*设备 ID 0x0001.*CRC16 正确/);
  assert.equal(rows[3].hex, customStart);
  assert.match(rows[3].summary, /上电初始化/);
  assert.equal(rows[4].hex, 'AA 55 00');
  assert.match(rows[4].summary, /帧未收全/);
});

test('custom decoder validates head, length, footer and CRC while retaining bad bytes', () => {
  const badCrc = customStart.replace('A9 1D', '1D A9');
  const badTail = customStart.replace(/55 AA$/, 'AA 55');
  const broken = `48 65 6C 6C 6F 0A AA 55 00 00 01 00 02 ${badCrc} ${badTail} ${customStart}`;
  const rows = decodeEntries([log(1, 'tx', broken)], 'custom');
  assert.match(rows[0].summary, /未找到.*帧头/);
  assert.match(rows[1].summary, /总长度无效/);
  assert.equal(rows[3].hex, badCrc);
  assert.match(rows[3].summary, /CRC16 错误/);
  assert.match(rows[4].summary, /帧尾应为 55 AA/);
  const truncated = decodeEntries([log(1, 'tx', 'AA 55 00 01 02 06 00 01'), log(2, 'tx', customStart)], 'custom');
  assert.match(truncated[0].summary, /长度与后续有效帧冲突/);
  assert.equal(truncated[1].hex, customStart);
  assert.ok(rows.some(row => row.hex === customStart && row.summary.includes('CRC16 正确')));
});

test('custom decoder reads float32 and RTC fields in big-endian order', () => {
  const values = 'AA55000102001901443FC0000041B2666642C76666602055AA';
  const rtc = 'AA5500010200110143688C3BE4C69455AA';
  const baud = 'AA55000110000E0100038F9455AA';
  const rows = decodeEntries([log(1, 'tx', `${values} ${rtc}`), log(2, 'rx', baud)], 'custom');
  assert.match(rows[0].summary, /读取变比应答.*ch0 1\.5，ch1 22\.3，ch2 99\.7/);
  assert.match(rows[1].summary, /读取 RTC 时间应答.*UNIX 1754020836/);
  assert.match(rows[2].summary, /设置波特率.*19200 baud/);
});

test('Modbus RTU builds the eight common functions with little-endian CRC', () => {
  const cases = [
    [1, 0x01, 0x13, 37, '01 01 00 13 00 25 0C 14'],
    [1, 0x02, 0xC4, 22, '01 02 00 C4 00 16 B8 39'],
    [0x11, 0x03, 0x6B, 3, modbusRead],
    [1, 0x04, 8, 1, '01 04 00 08 00 01 B0 08'],
    [1, 0x05, 0xAC, true, '01 05 00 AC FF 00 4C 1B'],
    [0x11, 0x06, 1, 3, '11 06 00 01 00 03 9A 9B'],
    [0x11, 0x0F, 0x13, [1, 0, 1, 1, 0, 0, 1, 1, 1, 0], '11 0F 00 13 00 0A 02 CD 01 BF 0B'],
    [0x11, 0x10, 1, [10, 0x0102], '11 10 00 01 00 02 04 00 0A 01 02 C6 F0'],
    [0, 0x06, 0x100, 0xFFFD, '00 06 01 00 FF FD 09 96'],
  ];
  for (const [unit, code, address, value, expected] of cases) {
    assert.equal(hex(buildModbus(unit, code, address, value)), expected);
  }
});

test('Modbus address, broadcast, value and quantity constraints are checked before send', () => {
  assert.doesNotThrow(() => buildModbus(247, 0x01, 65536 - 2000, 2000));
  assert.doesNotThrow(() => buildModbus(1, 0x03, 65535, 1));
  assert.equal(buildModbus(1, 0x0F, 0, new Uint8Array(1968)).length, 255);
  assert.equal(buildModbus(1, 0x10, 0, new Uint16Array(123)).length, 255);
  const invalid = [
    [0, 0x01, 0, 1], [248, 0x06, 0, 1], [1, 0x20, 0, 1],
    [1, 0x03, 65535, 2], [1, 0x01, 0, 2001], [1, 0x03, 0, 126], [1, 0x04, 0, 0],
    [1, 0x05, 0, 2], [1, 0x06, 0, 65536], [1, 0x0F, 0, [0, 2]],
    [1, 0x0F, 0, new Uint8Array(1969)], [1, 0x10, 0, new Uint16Array(124)], [1, 0x10, 0, []],
  ];
  for (const args of invalid) assert.throws(() => buildModbus(...args));
});

test('Modbus decoder separates coalesced messages, errors and write acknowledgments', () => {
  const rows = decodeEntries([
    log(1, 'rx', modbusRead),
    log(2, 'tx', '11 03'),
    log(3, 'tx', `${modbusReply.slice(6)} ${modbusException} 11 0F 00 13 00 0A 26 99 ${modbusException.replace('C0 F1', 'F1 C0')} 01`),
  ], 'modbus');
  assert.equal(rows.length, 6);
  assert.match(rows[0].summary, /功能 0x03 读保持寄存器.*地址 0x006B.*数量 3.*CRC16 正确/);
  assert.equal(rows[1].id, 2);
  assert.equal(rows[1].hex, modbusReply);
  assert.match(rows[1].summary, /寄存器 0xAE41，0x5652，0x4340.*CRC16 正确/);
  assert.match(rows[2].summary, /异常 0x02 非法数据地址/);
  assert.match(rows[3].summary, /功能 0x0F 写多个线圈.*地址 0x0013.*数量 10/);
  assert.match(rows[4].summary, /CRC16 错误/);
  assert.match(rows[5].summary, /帧未收全/);
});

test('Modbus uses request byte counts for 0F and 10 and shows unsupported raw bytes', () => {
  const manyCoils = '11 0F 00 13 00 0A 02 CD 01 BF 0B';
  const manyWords = '11 10 00 01 00 02 04 00 0A 01 02 C6 F0';
  const noise = '41 43 4B 0A';
  const rows = decodeEntries([log(1, 'rx', `${manyCoils} ${manyWords}`), log(2, 'tx', noise)], 'modbus');
  assert.equal(rows.length, 3);
  assert.equal(rows[0].hex, manyCoils);
  assert.equal(rows[1].hex, manyWords);
  assert.match(rows[0].summary, /数量 10.*CRC16 正确/);
  assert.match(rows[1].summary, /数量 2.*CRC16 正确/);
  assert.equal(rows[2].hex, noise);
  assert.match(rows[2].summary, /未解析的 Modbus RTU 功能码/);
});

test('Modbus recovers replies after garbage or incomplete headers and shows coil values LSB first', () => {
  const coilReply = '11 01 02 4D 01 8C AF';
  const prefix = 'FF 41 43 4B 0A';
  const rows = decodeEntries([
    log(1, 'tx', `${prefix} ${modbusReply} 11 03 F8`),
    log(2, 'tx', `${coilReply} 11 03 FF ${modbusException}`),
  ], 'modbus');
  assert.deepEqual(rows.map(row => row.hex), [prefix, modbusReply, '11 03 F8', coilReply, '11 03 FF', modbusException]);
  assert.match(rows[2].summary, /无法校验/);
  assert.match(rows[3].summary, /位值 1 0 1 1 0 0 1 0 1 0 0 0 0 0 0 0.*CRC16 正确/);
  assert.match(rows[5].summary, /异常 0x02.*CRC16 正确/);
});

test('each host send starts a new frame candidate for both protocols', () => {
  for (const [protocol, partial, valid] of [['custom', 'AA 55 00 01', customRead], ['modbus', '11 10 00', modbusRead]]) {
    const rows = decodeEntries([log(1, 'rx', partial), log(2, 'rx', valid)], protocol);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].hex, partial);
    assert.match(rows[0].summary, /帧未收全/);
    assert.equal(rows[1].id, 2);
    assert.equal(rows[1].hex, valid);
    assert.match(rows[1].summary, /CRC16 正确/);
  }
});

test('noise remains available in a bounded display preview and never blocks later frames', () => {
  const noise = '41 43 4B 0A '.repeat(6000).trimEnd();
  for (const [protocol, frame] of [['custom', customStart], ['modbus', modbusReply]]) {
    const rows = decodeEntries([log(1, 'tx', noise), log(2, 'tx', frame)], protocol);
    assert.equal(rows.length, 2);
    assert.ok(rows[0].hex.length < 1024);
    assert.match(rows[0].hex, /共 24000 字节/);
    assert.equal(rows[1].hex, frame);
    assert.match(rows[1].summary, /CRC16 正确/);
  }
});
