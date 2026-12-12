(() => {
  'use strict';

  const CUSTOM_OVERHEAD = 12;
  const CUSTOM_LIMIT = 4096;
  const RTU_LIMIT = 256;
  const OBSERVATION_CHARS = 3 * 65536;
  const OBSERVATION_ROWS = 400;
  const RAW_PREVIEW = 256;
  const HEX_BYTES = Array.from({ length: 256 }, (_, value) => value.toString(16).padStart(2, '0').toUpperCase());
  const CRC16_TABLE = Uint16Array.from(HEX_BYTES, (_, crc) => {
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xA001 : 0);
    return crc;
  });

  const MODBUS_FUNCTIONS = {
    0x01: '读线圈', 0x02: '读离散输入', 0x03: '读保持寄存器', 0x04: '读输入寄存器',
    0x05: '写单线圈', 0x06: '写单寄存器', 0x0F: '写多个线圈', 0x10: '写多个寄存器',
  };
  const MODBUS_EXCEPTIONS = {
    0x01: '非法功能', 0x02: '非法数据地址', 0x03: '非法数据值', 0x04: '从站设备故障',
    0x05: '确认处理中', 0x06: '从站设备忙', 0x08: '存储奇偶校验错误',
    0x0A: '网关路径不可用', 0x0B: '网关目标设备无响应',
  };
  const CUSTOM_COMMANDS = {
    0x01: '设置设备 ID', 0x03: '设置 RTC 时间', 0x04: '设置变比', 0x05: '设置阈值',
    0x10: '设置波特率', 0x41: '读取设备 ID', 0x43: '读取 RTC 时间',
    0x44: '读取变比', 0x45: '读取阈值',
  };

  function hex(bytes) {
    return Array.from(bytes, byte => HEX_BYTES[byte]).join(' ');
  }

  function parseHex(value, { allowEmpty = false, maxBytes = 65536 } = {}) {
    const digits = value.replace(/\s+/g, '');
    if (!digits.length && !allowEmpty) throw new Error('请输入十六进制字节。');
    if (digits.length % 2 || /[^0-9A-Fa-f]/.test(digits)) {
      throw new Error('十六进制内容须以完整字节输入，例如 AA 55。');
    }
    if (digits.length / 2 > maxBytes) throw new Error(`十六进制内容最多 ${maxBytes} 字节。`);
    const bytes = new Uint8Array(digits.length / 2);
    for (let index = 0; index < bytes.length; index++) {
      bytes[index] = parseInt(digits.substring(2 * index, 2 * index + 2), 16);
    }
    return bytes;
  }

  function crc16(bytes) {
    let crc = 0xFFFF;
    for (const byte of bytes) crc = (crc >>> 8) ^ CRC16_TABLE[(crc ^ byte) & 0xFF];
    return crc;
  }

  function integer(value, min, max, name) {
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`${name}须为 ${min} 到 ${max} 之间的整数。`);
    }
    return value;
  }

  function wordAt(bytes, index) {
    return (bytes[index] << 8) | bytes[index + 1];
  }

  function setWord(bytes, index, value) {
    bytes[index] = value >>> 8;
    bytes[index + 1] = value;
  }

  function hexByte(value) {
    return '0x' + HEX_BYTES[value];
  }

  function hexWord(value) {
    return '0x' + HEX_BYTES[value >>> 8] + HEX_BYTES[value & 0xFF];
  }

  function buildCustom(deviceId, functionCode, payload) {
    integer(deviceId, 0, 0xFFFF, '设备 ID');
    integer(functionCode, 0, 0xFF, '报文类型');
    if (!(payload instanceof Uint8Array) || payload.length + CUSTOM_OVERHEAD > CUSTOM_LIMIT) {
      throw new Error(`报文内容须为字节序列，最多 ${CUSTOM_LIMIT - CUSTOM_OVERHEAD} 字节。`);
    }
    const bytes = new Uint8Array(payload.length + CUSTOM_OVERHEAD);
    bytes.set([0xAA, 0x55]);
    setWord(bytes, 2, deviceId);
    bytes[4] = functionCode;
    setWord(bytes, 5, bytes.length);
    bytes[7] = 1;
    bytes.set(payload, 8);
    const crcOffset = bytes.length - 4;
    setWord(bytes, crcOffset, crc16(bytes.subarray(0, crcOffset)));
    bytes.set([0x55, 0xAA], bytes.length - 2);
    return bytes;
  }

  function coil(value) {
    if (value === true || value === 1) return 1;
    if (value === false || value === 0) return 0;
    throw new Error('线圈值须为 0 或 1。');
  }

  function buildModbus(unit, functionCode, address, value) {
    const read = functionCode >= 0x01 && functionCode <= 0x04;
    if (!Number.isInteger(functionCode) || !MODBUS_FUNCTIONS[functionCode]) {
      throw new Error('请选择支持的 Modbus RTU 功能码。');
    }
    integer(unit, read ? 1 : 0, 247, '从站地址');
    integer(address, 0, 0xFFFF, '起始地址');

    const multiple = functionCode === 0x0F || functionCode === 0x10;
    let quantity = 1;
    let dataLength = 0;
    if (read) {
      quantity = integer(value, 1, functionCode <= 0x02 ? 2000 : 125, '读取数量');
    } else if (multiple) {
      if (!Array.isArray(value) && !ArrayBuffer.isView(value)) throw new Error('请输入待写入的值列表。');
      quantity = integer(value.length, 1, functionCode === 0x0F ? 1968 : 123, '写入数量');
      dataLength = functionCode === 0x0F ? Math.ceil(quantity / 8) : 2 * quantity;
    }
    if (address + quantity > 0x10000) throw new Error('起始地址和数量超出地址范围。');

    const bytes = new Uint8Array(multiple ? 9 + dataLength : 8);
    bytes.set([unit, functionCode]);
    setWord(bytes, 2, address);
    if (read || multiple) {
      setWord(bytes, 4, quantity);
    } else {
      setWord(bytes, 4, functionCode === 0x05 ? coil(value) * 0xFF00 : integer(value, 0, 0xFFFF, '寄存器值'));
    }
    if (multiple) {
      bytes[6] = dataLength;
      for (let index = 0; index < quantity; index++) {
        if (functionCode === 0x0F) {
          bytes[7 + (index >> 3)] |= coil(value[index]) << (index % 8);
        } else {
          setWord(bytes, 7 + 2 * index, integer(value[index], 0, 0xFFFF, `寄存器值 ${index + 1}`));
        }
      }
    }
    const crcOffset = bytes.length - 2;
    const crc = crc16(bytes.subarray(0, crcOffset));
    bytes[crcOffset] = crc;
    bytes[crcOffset + 1] = crc >>> 8;
    return bytes;
  }

  function crcMessage(expected, received) {
    return expected === received ? 'CRC16 正确' : `CRC16 错误（收到 ${hexWord(received)}，应为 ${hexWord(expected)}）`;
  }

  function customPayloadSummary(command, payload) {
    switch (command) {
      case 0x01:
      case 0x41:
        return payload.length === 2 ? `设备 ID ${hexWord(wordAt(payload, 0))}` : '设备 ID 长度应为 2 字节';
      case 0x03:
      case 0x43: {
        if (payload.length !== 4) return '时间戳长度应为 4 字节';
        const seconds = new DataView(payload.buffer, payload.byteOffset, payload.length).getUint32(0);
        return `${new Date(seconds * 1000).toISOString()}（UNIX ${seconds}）`;
      }
      case 0x04:
      case 0x05:
      case 0x44:
      case 0x45: {
        if (!payload.length || payload.length % 4) return '浮点载荷长度须为 4 字节的倍数';
        const data = new DataView(payload.buffer, payload.byteOffset, payload.length);
        const channels = Array.from({ length: Math.min(8, payload.length / 4) }, (_, index) => {
          const value = data.getFloat32(4 * index);
          return `ch${index} ${Number(value.toPrecision(7))}`;
        });
        if (payload.length / 4 > channels.length) channels.push(`共 ${payload.length / 4} 路`);
        return channels.join('，');
      }
      case 0x10: {
        if (payload.length !== 2) return '波特率编码长度应为 2 字节';
        const code = wordAt(payload, 0);
        const rate = [null, 4800, 9600, 19200, 115200][code];
        return rate ? `${rate} baud` : `未知波特率编码 ${hexWord(code)}`;
      }
      default:
        return `${payload.length} 字节数据`;
    }
  }

  function summarizeCustom(bytes, firmware) {
    const kind = bytes[4];
    const prefix = `设备 ${hexWord(wordAt(bytes, 2))} · 类型 ${hexByte(kind)}`;
    const crcOffset = bytes.length - 4;
    const expected = crc16(bytes.subarray(0, crcOffset));
    const received = wordAt(bytes, crcOffset);
    const check = crcMessage(expected, received);
    if (expected !== received) return `${prefix} · ${check}`;
    if (bytes[7] !== 1) return `${prefix} · 未知协议版本 ${hexByte(bytes[7])} · ${check}`;

    const payload = bytes.subarray(8, crcOffset);
    let detail;
    if (!firmware) {
      const label = CUSTOM_COMMANDS[kind];
      if (!label) detail = `${payload.length} 字节数据`;
      else if (kind >= 0x40) detail = label + (payload.length ? ' · 请求应无载荷' : '');
      else detail = `${label} · ${customPayloadSummary(kind, payload)}`;
    } else if (kind === 0x02) {
      const command = payload[0];
      if (!payload.length) detail = '应答缺少命令码';
      else if (!CUSTOM_COMMANDS[command]) detail = `命令 ${hexByte(command)} 的应答 · ${payload.length - 1} 字节数据`;
      else detail = `${CUSTOM_COMMANDS[command]}应答 · ${customPayloadSummary(command, payload.subarray(1))}`;
    } else {
      const label = { 0x01: '数据上报', 0x88: '上电初始化', 0xFF: '确认 OK' }[kind];
      detail = [label, payload.length || !label ? `${payload.length} 字节数据` : ''].filter(Boolean).join(' · ');
    }
    return `${prefix} · ${detail} · ${check}`;
  }

  function findCustomHeader(bytes, start) {
    for (let index = start; index + 1 < bytes.length; index++) {
      if (bytes[index] === 0xAA && bytes[index + 1] === 0x55) return index;
    }
    return -1;
  }

  function findValidCustomFrame(bytes, start, stop) {
    for (let index = findCustomHeader(bytes, start); index >= 0 && index < stop; index = findCustomHeader(bytes, index + 2)) {
      const length = wordAt(bytes, index + 5);
      const end = index + length;
      if (length < CUSTOM_OVERHEAD || length > CUSTOM_LIMIT || end > bytes.length) continue;
      if (bytes[end - 2] !== 0x55 || bytes[end - 1] !== 0xAA) continue;
      if (crc16(bytes.subarray(index, end - 4)) === wordAt(bytes, end - 4)) return index;
    }
    return -1;
  }

  function readCustom(bytes, start, firmware) {
    if (bytes[start] !== 0xAA || bytes[start + 1] !== 0x55) {
      const next = findCustomHeader(bytes, start + 1);
      const end = next < 0 ? bytes.length - Number(bytes.at(-1) === 0xAA) : next;
      return end > start ? { end, summary: '未找到自定义报文帧头 AA 55', raw: true } : null;
    }
    if (bytes.length - start < 7) return null;
    const length = wordAt(bytes, start + 5);
    if (length < CUSTOM_OVERHEAD || length > CUSTOM_LIMIT) {
      return { end: start + 2, summary: `自定义报文总长度无效（${length} 字节）`, raw: true };
    }
    const end = start + length;
    if (end > bytes.length) {
      const next = findValidCustomFrame(bytes, start + 2, bytes.length);
      return next < 0 ? null : { end: next, summary: '自定义报文长度与后续有效帧冲突', raw: true };
    }
    if (bytes[end - 2] !== 0x55 || bytes[end - 1] !== 0xAA) {
      const next = findValidCustomFrame(bytes, start + 2, end);
      return { end: next >= 0 ? next : end, summary: '自定义报文帧尾应为 55 AA', raw: true };
    }
    return { end, summary: summarizeCustom(bytes.subarray(start, end), firmware) };
  }

  function summarizeModbus(bytes, firmware) {
    const code = bytes[1];
    const station = bytes[0] === 0 ? '从站 0（广播）' : `从站 ${bytes[0]}`;
    const prefix = `${station} · 功能 ${hexByte(code)}`;
    const crcOffset = bytes.length - 2;
    const expected = crc16(bytes.subarray(0, crcOffset));
    const received = modbusCrcAt(bytes, crcOffset);
    const check = crcMessage(expected, received);
    if (expected !== received) return `${prefix} · ${check}`;
    if (code & 0x80) {
      const exception = bytes[2];
      return `${prefix} · 异常 ${hexByte(exception)} ${MODBUS_EXCEPTIONS[exception] || '未知异常'} · ${check}`;
    }

    let fields;
    if (firmware && code <= 0x04) {
      const data = bytes.subarray(3, crcOffset);
      if (!data.length) fields = '响应数据为空';
      else if (code <= 0x02) {
        const bits = Array.from({ length: Math.min(24, data.length * 8) }, (_, index) => (data[index >> 3] >>> (index % 8)) & 1);
        if (data.length * 8 > bits.length) bits.push(`… 共 ${data.length * 8} 位`);
        fields = `位值 ${bits.join(' ')}（先低位，含可能的填充位）`;
      }
      else if (data.length % 2) fields = '寄存器响应的字节数应为偶数';
      else {
        const words = Array.from({ length: Math.min(12, data.length / 2) }, (_, index) => hexWord(wordAt(data, index * 2)));
        if (data.length / 2 > words.length) words.push(`共 ${data.length / 2} 个寄存器`);
        fields = `寄存器 ${words.join('，')}`;
      }
    } else {
      const address = wordAt(bytes, 2);
      const value = wordAt(bytes, 4);
      if (code === 0x05) fields = value === 0 ? '关闭' : value === 0xFF00 ? '开启' : `无效线圈值 ${hexWord(value)}`;
      else if (code === 0x06) fields = `值 ${hexWord(value)}`;
      else fields = `数量 ${value}`;
      fields = `地址 ${hexWord(address)} · ${fields}`;
    }
    return `${prefix} ${MODBUS_FUNCTIONS[code]} · ${fields} · ${check}`;
  }

  function modbusLength(bytes, start, firmware) {
    const remaining = bytes.length - start;
    const station = bytes[start];
    const code = bytes[start + 1];
    if (station > 247 || (station === 0 && (firmware || (code >= 1 && code <= 4)))) return -1;
    if (remaining < 2) return 0;
    const exception = firmware && code > 0x80;
    if (!exception && !MODBUS_FUNCTIONS[code]) return -1;
    if (exception) return 5;
    if (firmware && code <= 0x04) {
      return remaining < 3 ? 0 : 5 + bytes[start + 2];
    }
    if (!firmware && (code === 0x0F || code === 0x10)) return remaining < 7 ? 0 : 9 + bytes[start + 6];
    return 8;
  }

  function modbusCrcAt(bytes, index) {
    return bytes[index] | (bytes[index + 1] << 8);
  }

  function validModbusCrc(bytes, start, end) {
    return crc16(bytes.subarray(start, end - 2)) === modbusCrcAt(bytes, end - 2);
  }

  function readModbus(bytes, start, firmware) {
    const length = modbusLength(bytes, start, firmware);
    const end = start + length;
    const complete = length > 0 && length <= RTU_LIMIT && end <= bytes.length;
    if (complete && validModbusCrc(bytes, start, end)) {
      return { end, summary: summarizeModbus(bytes.subarray(start, end), firmware) };
    }
    // There are no UART gap timestamps in these logs. Recover only at a frame
    // with a recognized shape and matching CRC. Keep a complete bad frame if
    // there is no confirmed start within its span.
    const stop = complete ? end : bytes.length;
    let partial = -1;
    for (let index = start + 1; index < stop && index + 1 < bytes.length; index++) {
      const nextLength = modbusLength(bytes, index, firmware);
      if (nextLength < 0 || nextLength > RTU_LIMIT) continue;
      if (!nextLength || index + nextLength > bytes.length) {
        if (partial < 0 && MODBUS_FUNCTIONS[bytes[index + 1] & 0x7F]) partial = index;
      } else if (validModbusCrc(bytes, index, index + nextLength)) {
        return { end: index, summary: '跳过无法校验的 Modbus RTU 字节', raw: true };
      }
    }
    if (complete) return { end, summary: summarizeModbus(bytes.subarray(start, end), firmware) };
    if (length >= 0 && length <= RTU_LIMIT) return null;

    const station = bytes[start];
    const code = bytes[start + 1];
    let summary;
    if (length > RTU_LIMIT) summary = `Modbus RTU 长度无效（${length} 字节）`;
    else if (station > 247 || (firmware && station === 0)) summary = 'Modbus RTU 从站地址无效';
    else if (station === 0 && code >= 1 && code <= 4) summary = 'Modbus RTU 广播只支持写入';
    else summary = `未解析的 Modbus RTU 功能码 ${hexByte(code)}`;
    return { end: partial >= 0 ? partial : bytes.length, summary, raw: true };
  }

  function displayHex(bytes, raw) {
    if (raw && bytes.length > RAW_PREVIEW) return `${hex(bytes.subarray(0, RAW_PREVIEW))} …（共 ${bytes.length} 字节）`;
    return hex(bytes);
  }

  function decodeEntries(entries, protocol) {
    if (protocol !== 'custom' && protocol !== 'modbus') return entries;
    const readFrame = protocol === 'custom' ? readCustom : readModbus;
    const label = protocol === 'custom' ? '自定义报文' : 'Modbus RTU';
    const rows = [];
    const pending = new Map();
    // Process a bounded recent portion of the serial history, including noise
    // and oversized raw messages sent while another terminal mode was active.
    let first = entries.length;
    let remainingChars = OBSERVATION_CHARS;
    while (first > 0) {
      const cost = Math.min(OBSERVATION_CHARS, entries[first - 1].hex?.length || 0);
      if (cost > remainingChars) break;
      remainingChars -= cost;
      first--;
    }
    for (let index = first; index < entries.length; index++) {
      const entry = entries[index];
      const direction = (entry.direction || 'rx').toLowerCase();
      const key = `${entry.channel || ''}:${direction}`;
      const previous = pending.get(key);
      pending.delete(key);
      if (typeof entry.hex !== 'string' || entry.hex.length > OBSERVATION_CHARS) {
        rows.push({ ...entry, hex: entry.hex?.slice(0, 3 * RAW_PREVIEW), summary: `${label}原始数据超出解析范围` });
        continue;
      }

      let bytes;
      try {
        bytes = parseHex(entry.hex);
      } catch {
        rows.push({ ...entry, hex: entry.hex.slice(0, 3 * RAW_PREVIEW), summary: `${label}原始数据无法解析为字节` });
        continue;
      }
      const previousSize = previous?.bytes.length || 0;
      if (previousSize) {
        const joined = new Uint8Array(previousSize + bytes.length);
        joined.set(previous.bytes);
        joined.set(bytes, previousSize);
        bytes = joined;
      }
      let offset = 0;
      let rowCount = 0;
      while (offset < bytes.length) {
        const origin = offset < previousSize ? previous.entry : entry;
        const result = rowCount < 64 ? readFrame(bytes, offset, direction === 'tx') : {
          end: bytes.length, summary: `${label}解析条数已达上限`, raw: true,
        };
        const segment = bytes.subarray(offset, result ? result.end : bytes.length);
        const row = {
          ...origin,
          hex: displayHex(segment, result ? result.raw : true),
          summary: result ? result.summary : `${label}帧未收全（已收到 ${segment.length} 字节）`,
        };
        const rowIndex = offset === 0 && previous ? previous.rowIndex : rows.length;
        rows[rowIndex] = row;
        if (!result) {
          // Each RX log is a separate host send. Firmware TX is flushed in
          // arbitrary chunks and needs to retain an incomplete frame.
          if (direction === 'tx') pending.set(key, { bytes: segment, entry: origin, rowIndex });
          break;
        }
        offset = result.end;
        rowCount++;
      }
    }
    return rows.slice(-OBSERVATION_ROWS);
  }

  const api = { hex, parseHex, crc16, buildCustom, buildModbus, decodeEntries };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.CimcSerialProtocols = api;
})();
