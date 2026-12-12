/* Serial terminal request templates. Replies always come from the loaded firmware. */
const CimcSerialComposer = (() => {
  'use strict';
  const $ = id => document.getElementById('serial-' + id);
  const codec = CimcSerialProtocols;
  const customCommand = $('custom-function');
  const customValues = $('custom-values');
  const modbusCommand = $('modbus-function');
  const preview = $('protocol-frame');
  const encoder = new TextEncoder();

  function hexNumber(value, digits, label) {
    const hex = value.trim().replace(/^0x/i, '');
    if (!/^[a-f0-9]+$/i.test(hex) || hex.length > digits) {
      throw new Error(label + ' 需填写 1～' + digits + ' 位十六进制数。');
    }
    return parseInt(hex, 16);
  }

  function integer(value, label) {
    if (!/^(?:\d+|0x[\da-f]+)$/i.test(value.trim())) {
      throw new Error(label + ' 需填写十进制整数或以 0x 开头的十六进制数。');
    }
    return Number(value);
  }

  function numbers(value) {
    const fields = value.trim().split(/\s*[,，]\s*|\s+/);
    if (fields.includes('')) throw new Error('请填写完整参数，多项用逗号或空格隔开。');
    return fields;
  }

  function channelValues(value) {
    const fields = numbers(value);
    if (fields.length !== 3 || fields.some(field =>
      !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(field) ||
      !Number.isFinite(Math.fround(Number(field))))) {
      throw new Error('请依次填写 ch0、ch1、ch2 的三个有限浮点数。');
    }
    return fields.map(Number);
  }

  function localTime(date) {
    const padded = n => String(n).padStart(2, '0');
    return [date.getFullYear(), padded(date.getMonth() + 1), padded(date.getDate())].join('-') +
      ' ' + [date.getHours(), date.getMinutes(), date.getSeconds()].map(padded).join(':');
  }

  function plainCommand(code, value) {
    const reads = { '41': 'deviceID_read', '43': 'get_RTC', '44': 'get_ratio', '45': 'get_limit' };
    if (reads[code]) return 'command:' + reads[code];
    if (code === '01') {
      const id = hexNumber(value, 4, '新设备 ID');
      return 'command:set_device_id=0x' + id.toString(16).toUpperCase().padStart(4, '0');
    }
    if (code === '03') {
      const date = new Date(value.replace(' ', 'T'));
      if (localTime(date) !== value) throw new Error('请填写有效的本地日期和时间，格式为 YYYY-MM-DD HH:mm:ss。');
      return 'command:set_RTC = ' + value;
    }
    const name = code === '04' ? 'ratio' : 'limit';
    const fields = channelValues(value).map((n, index) => 'ch' + index + '=' + n);
    return 'command:set_' + name + ':' + fields.join(',');
  }

  function customPayload(code, value) {
    if (code === 'raw') return codec.parseHex(value, { allowEmpty: true, maxBytes: 4084 });
    if (code === '01' || code === '10') {
      const rates = ['4800', '9600', '19200', '115200'];
      const word = code === '01' ? hexNumber(value, 4, '新设备 ID') : rates.indexOf(value) + 1;
      if (code === '10' && !word) throw new Error('波特率可选 4800、9600、19200、115200。');
      return Uint8Array.of(word >> 8, word & 255);
    }
    if (code === '03') {
      const seconds = integer(value, 'UNIX 秒');
      if (seconds > 0xFFFFFFFF) throw new Error('UNIX 秒须在 0～4294967295 之间。');
      const data = new DataView(new ArrayBuffer(4));
      data.setUint32(0, seconds, false);
      return new Uint8Array(data.buffer);
    }
    if (code === '04' || code === '05') {
      const data = new DataView(new ArrayBuffer(12));
      channelValues(value).forEach((n, index) => data.setFloat32(index * 4, n, false));
      return new Uint8Array(data.buffer);
    }
    return new Uint8Array();
  }

  function customBytes() {
    const code = customCommand.value;
    const value = customValues.value.trim();
    if ($('custom-mode').value === 'text') {
      return encoder.encode(plainCommand(code, value) + ($('custom-crlf').checked ? '\r\n' : ''));
    }
    const device = hexNumber($('custom-device').value, 4, '设备 ID');
    const type = code === 'raw' ? hexNumber($('custom-code').value, 2, '报文类型') : parseInt(code, 16);
    if (type < 1 || type > 0x5F) throw new Error('下发报文类型须在 01～5F 之间。');
    return codec.buildCustom(device, type, customPayload(code, value));
  }

  function modbusBytes() {
    const unit = integer($('modbus-unit').value, '从站地址');
    const code = parseInt(modbusCommand.value, 16);
    const address = integer($('modbus-address').value, '起始地址');
    const input = $('modbus-values').value;
    const label = $('modbus-values-label').textContent;
    const values = code === 15 || code === 16
      ? numbers(input).map(field => integer(field, label)) : integer(input, label);
    return codec.buildModbus(unit, code, address, values);
  }

  function logMode() {
    const protocol = $('protocol').value;
    return protocol === 'custom' && $('custom-mode').value === 'text' ? 'text' : protocol;
  }

  function bytes() {
    return $('protocol').value === 'custom' ? customBytes() : modbusBytes();
  }

  function updatePreview() {
    if ($('protocol').value === 'raw') return;
    try {
      const frame = bytes();
      const plain = logMode() === 'text';
      preview.value = plain ? new TextDecoder().decode(frame).replace(/\r\n$/, '␍␊') : codec.hex(frame);
      preview.dataset.error = 'false';
    } catch (error) {
      preview.value = error.message;
      preview.dataset.error = 'true';
    }
  }

  function updateCustomFields() {
    const plain = $('custom-mode').value === 'text';
    for (const option of customCommand.options) {
      option.hidden = option.disabled = plain && ['10', 'raw'].includes(option.value);
    }
    if (customCommand.selectedOptions[0]?.disabled) customCommand.value = '41';
    const code = customCommand.value;
    $('custom-device-field').hidden = plain;
    $('custom-crlf-field').hidden = !plain;
    $('custom-code-field').hidden = code !== 'raw';
    const inputs = {
      '01': ['新设备 ID（HEX）', '0023'],
      '03': plain ? ['本地时间', localTime(new Date())] : ['UNIX 时间戳（秒）', Math.floor(Date.now() / 1000)],
      '04': ['三路变比（ch0～2）', '1.5, 22.3, 99.7'],
      '05': ['三路阈值（ch0～2）', '1.5, 22.3, 99.7'],
      '10': ['波特率（bps）', '19200'],
      raw: ['载荷（HEX，可空）', ''],
    };
    $('custom-values-field').hidden = !inputs[code];
    const [label, initial] = inputs[code] || ['', ''];
    $('custom-values-label').textContent = label;
    customValues.value = initial;
    if (!$('custom-device').dataset.edited) {
      $('custom-device').value = ['41', '01'].includes(code) ? 'FFFF' : '0001';
    }
  }

  function updateModbusFields() {
    const fields = {
      '05': ['线圈值（0 或 1）', '1'],
      '06': ['寄存器值', '0'],
      '0F': ['线圈值（逗号分隔）', '1, 0, 1'],
      '10': ['寄存器值（逗号分隔）', '1, 2'],
    };
    const [label, initial] = fields[modbusCommand.value] || ['读取数量', '1'];
    $('modbus-values-label').textContent = label;
    $('modbus-values').value = initial;
  }

  function init(onModeChange) {
    function switchMode() {
      const protocol = $('protocol').value;
      for (const id of ['raw-format', 'input', 'raw-newline']) $(id).hidden = protocol !== 'raw';
      $('custom-fields').hidden = protocol !== 'custom';
      $('modbus-fields').hidden = protocol !== 'modbus';
      $('protocol-preview').hidden = protocol === 'raw';
      preview.labels[0].textContent = logMode() === 'text' ? '发送明文' : '发送字节（HEX）';
      updatePreview();
      onModeChange();
    }
    $('protocol').addEventListener('change', switchMode);
    $('custom-mode').addEventListener('change', () => { updateCustomFields(); switchMode(); });
    $('custom-device').addEventListener('input', event => { event.target.dataset.edited = 'true'; });
    customCommand.addEventListener('change', updateCustomFields);
    modbusCommand.addEventListener('change', updateModbusFields);
    $('form').addEventListener('input', updatePreview);
    $('form').addEventListener('change', updatePreview);
    updateCustomFields();
    updateModbusFields();
    switchMode();
  }

  return { init, bytes, logMode };
})();
