/* CIMC Studio — the UI only renders state produced by the simulation engine. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const svg = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const API = location.protocol === 'file:' ? 'http://127.0.0.1:8765' : '';
  let connected = false, state = null, board = null, selectedPin = null, sessionExited = false;
  let activePanel = 'serial', channel = 'ch340', pendingFile = null, busy = false;
  let serialSettingsTarget = null, serialSettingsSaving = false;
  const defaultSerialFrame = { baudRate: 115200, dataBits: 8, parity: 'none', stopBits: 1 };
  const serialParityCode = { none: 'N', even: 'E', odd: 'O' };
  let toastTimer, pollTimer, pollInProgress = false, serialCutoff = -1, diagnosticCutoff = 0;
  let lastWires = '', lastSerial = '', lastDiagnostics = '', lastOled = '';
  let adcPreview = 1.65, adcPending = null, adcSending = false, adcDragging = false, adcDragOrigin = null;
  let schematicPage = 1, schematicReturnFocus = null;
  let firmwareDraft = [], firmwareDraftBoot = null, firmwareDraftSequence = 0, firmwareSetBusy = false, firmwareSetReturnFocus = null;
  let sdCardOperation = '';
  let ethernetBusy = false, lastEthernetResults = '', lastEthernetFrames = '';
  let schematicTitles = ['MCU 与排针','板载外设','电源','串口通信'];
  const heldKeys = new Set();
  const pendingKeyStates = new Map();
  let keyCommandQueue = Promise.resolve();
  const themeColors = ['blue', 'teal', 'green', 'purple', 'rose', 'amber'];
  const defaultPreferences = { labels: false, motion: false, shortcuts: true, autoUpdates: true, themeColor: 'blue' };
  const storedPreferences = readStorage('cimc.studio.preferences', {});
  const preferences = { ...defaultPreferences, ...(storedPreferences && typeof storedPreferences === 'object' && !Array.isArray(storedPreferences) ? storedPreferences : {}) };
  for (const key of ['labels', 'motion', 'shortcuts', 'autoUpdates']) {
    if (typeof preferences[key] !== 'boolean') preferences[key] = defaultPreferences[key];
  }
  if (!themeColors.includes(preferences.themeColor)) preferences.themeColor = 'blue';
  let checkingUpdate = false, lastUpdateAttempt = 0, notifiedVersion = '';
  let updateMetadata = null, updateToken = '', updatePollTimer = null;
  let themeInitialized = false, themeUserChanged = false, themeSaveQueue = Promise.resolve();

  function readStorage(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; } }
  function node(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  function toast(message, error = false) { $('toast').textContent = message; $('toast').classList.add('visible'); $('toast').style.background = error ? '#743d35f5' : ''; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('visible'), error ? 6000 : 3200); }
  function address(value) { if (typeof value === 'string' && value.startsWith('0x')) return value.toUpperCase().replace('0X', '0x'); if (value === undefined || value === null) return '—'; return '0x' + (Number(value) >>> 0).toString(16).padStart(8, '0').toUpperCase(); }
  function bytesLabel(n) { return n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`; }
  function toBase64(bytes) { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(s); }
  function saveFile(name, content, type = 'application/json') { const url = URL.createObjectURL(new Blob([content], { type })); const a = node('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 3000); }
  function stamp() { return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19); }
  function hasFirmware() { return !!(state?.firmware?.name || state?.firmware?.size); }
  function isRunning() { return state?.status === 'running'; }
  function channelMapping(name) { return state?.board?.serialMappings?.[name] || board?.serialMappings?.[name] || board?.uart_channels?.[name] || null; }

  async function api(path, body) {
    const raw = body instanceof Blob;
    const options = { cache: 'no-store' };
    if (!raw) options.signal = AbortSignal.timeout(10000);
    if (body !== undefined) {
      options.method = 'POST';
      options.headers = { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' };
      options.body = raw ? body : JSON.stringify(body);
    }
    const response = await fetch(API + path, options);
    const text = await response.text();
    let data; try { data = JSON.parse(text); } catch { throw new Error('内核返回了无法识别的数据。'); }
    if (!response.ok || data.ok === false || data.error) throw new Error(typeof data.error === 'string' ? data.error : data.message || `请求失败 (${response.status})`);
    return data;
  }

  async function command(action, fields = {}, showError = true) {
    if (!connected) { if (showError) toast('请先启动本地仿真内核。', true); return null; }
    try {
      const result = await api('/api/command', { action, ...fields });
      const next = result.state || (result.status && result.cpu ? result : null);
      if (next) renderState(next);
      else void poll();
      return result;
    } catch (error) { if (showError) toast(error.message, true); return null; }
  }

  async function poll() {
    if (pollInProgress || sessionExited) return;
    pollInProgress = true;
    clearTimeout(pollTimer);
    try {
      const result = await api('/api/state');
      if (sessionExited) return;
      connected = true;
      if (preferences.autoUpdates && !lastUpdateAttempt) void checkUpdates(false);
      $('connection-notice').hidden = true;
      if (!sessionExited) renderState(result.state || result);
    } catch {
      if (sessionExited) return;
      connected = false;
      $('connection-notice').hidden = false;
      $('connection-status').className = 'status-pill';
      $('connection-status').innerHTML = '<i></i>内核未连接';
      $('session-sub').textContent = '等待本地仿真服务';
      $('footer-engine').textContent = '尚未连接 · 不产生模拟输出';
      if (location.protocol === 'file:') $('connection-message').textContent = '请运行启动器，使用浏览器打开 http://127.0.0.1:8765。HTML 文件仍可查看界面。';
      $('oled-live').classList.remove('on');
      updateEnabled();
      updateSerialSettingsStatus();
    } finally {
      pollInProgress = false;
      if (!sessionExited) pollTimer = setTimeout(poll, connected ? (document.hidden ? 700 : 130) : 1600);
    }
  }

  function updateEnabled() {
    $('exit-app-button').hidden = !state?.engine?.desktopSession || sessionExited;
    $('exit-app-button').disabled = !connected || busy;
    document.querySelectorAll('[data-engine]').forEach(b => b.disabled = !connected || busy);
    document.querySelectorAll('[data-firmware]').forEach(b => b.disabled = !connected || !hasFirmware() || busy);
    $('step-button').disabled = !connected || !hasFirmware() || isRunning() || busy;
    $('run-button').disabled = !connected || !hasFirmware() || state?.status === 'faulted' || busy;
    $('serial-send').disabled = !connected || !hasFirmware() || !channelMapping(channel) || busy;
    $('serial-mode').disabled = !connected || busy;
    $('serial-settings-open').disabled = !connected || !state?.serialSettings || !channelMapping(channel) || busy;
    const adcReady = connected && !!state?.adc;
    $('adc-slider').disabled = !adcReady;
    $('board-select').disabled = !connected || busy;
    $('adc1-slider').disabled = !adcReady;
    $('adc-knob').setAttribute('aria-disabled',String(!adcReady));
    $('adc-knob').tabIndex = adcReady ? 0 : -1;
    document.querySelectorAll('[data-channel]').forEach(b => { b.disabled = !channelMapping(b.dataset.channel); b.title = b.disabled ? `${b.dataset.channel.toUpperCase()} 固定映射待 V1 原理图核验` : ''; });
    document.querySelectorAll('.key').forEach(b => b.disabled = !connected || !hasFirmware());
    document.querySelectorAll('.pin').forEach(b => b.disabled = !connected || b.dataset.connectable === 'false');
    updateFirmwareSetControls();
    updateSdCard();
    updateEthernet();
  }

  function renderState(next) {
    if (sessionExited) return;
    state = next;
    if (!themeInitialized && next.preferences) {
      themeInitialized = true;
      if (!themeUserChanged) {
        preferences.themeColor = themeColors.includes(next.preferences.themeColor) ? next.preferences.themeColor : 'blue';
        applyPreferences();
      }
    }
    const labels = { running: '正在运行', paused: '已暂停', loaded: '固件就绪', ready: '准备就绪', idle: '准备就绪', stopped: '已停止', error: '运行已中止', halted: '运行已中止', faulted: '运行已中止' };
    const status = next.status || 'idle';
    $('connection-status').className = `status-pill ${status === 'running' ? 'running' : ['error','halted','faulted'].includes(status) ? 'error' : 'ready'}`;
    $('connection-status').replaceChildren(node('i'), document.createTextNode(labels[status] || status));
    $('session-sub').textContent = 'GD32F470 · ARM Cortex-M4';
    $('footer-engine').textContent = `ARM 内核${next.engine?.version ? ' ' + next.engine.version : ''} · ${status === 'running' ? '运行中' : '本地连接'}`;
    if (next.board && (!board || next.board.id !== board.id)) setBoard(next.board);
    if (next.board?.pins?.length && !board?.pins?.length) setBoard(next.board);
    const fw = next.firmware || {};
    $('firmware-name').textContent = fw.name || '导入你的固件';
    $('firmware-name').title = fw.name || '';
    const firmwareCount = next.firmwares?.length || (hasFirmware() ? 1 : 0);
    $('firmware-detail').textContent = firmwareCount > 1 ? `${firmwareCount} 个镜像 · 启动 ${address(next.bootAddress)}` : fw.size ? `${bytesLabel(fw.size)} · 点击更换固件` : '选择单文件，或打开“多固件”';
    $('firmware-set-open').textContent = firmwareCount > 1 ? `多固件 · ${firmwareCount}` : '多固件';
    $('firmware-open').title = firmwareCount > 1 ? '导入单文件，将替换当前全部烧录镜像' : '导入单个 HEX 或 BIN';
    $('firmware-set-vtor').textContent = address(next.currentVectorAddress);
    $('firmware-format').textContent = fw.format ? fw.format.toUpperCase() : 'HEX / BIN';
    $('firmware-open').classList.toggle('loaded', hasFirmware());
    $('firmware-meta').hidden = !hasFirmware();
    $('entry-address').textContent = address(fw.entry);
    const run = $('run-button');
    run.classList.toggle('running', isRunning());
    run.querySelector('use').setAttribute('href', isRunning() ? '#i-pause' : '#i-play');
    run.querySelector('span').textContent = isRunning() ? '暂停' : '运行';
    $('cpu-pc').textContent = address(next.cpu?.pc);
    $('cpu-instructions').textContent = Number(next.cpu?.instructions || 0).toLocaleString('en-US');
    renderLeds(next.leds || []);
    (next.keys || []).forEach((pressed, i) => { const key = $('keys').children[i]; if (key) key.classList.toggle('pressed', pendingKeyStates.get(i)?.pressed ?? !!(typeof pressed === 'object' ? pressed.pressed : pressed)); });
    renderOled(next.oled);
    renderAdc(next.adc);
    renderFlash(next.flash);
    renderAnalogDevices(next);
    if (['rs485','rs232'].includes(next.serialMode)) $('serial-mode').value = next.serialMode;
    renderWires(next.wires || []);
    renderSerial();
    renderDiagnostics();
    if (activePanel === 'timers') renderTimers();
    updateEnabled();
    updateChannelNote();
  }

  function updateChannelNote() {
    const mapping = channelMapping(channel);
    $('serial-mode-label').textContent = typeof mapping === 'string' ? mapping : mapping?.uart || '待核验';
    const v2Notes = {
      ch340: 'H12 · CH340 接 USART0 PA9/PA10，使用 1–3、2–4 跳帽。',
      ttl: 'H11 · TTL 接 USART2 PD8/PD9，使用 1–3、2–4 跳帽。',
      rs485: 'H10 · RS485 接 USART1 PD5/PD6，PE8 控制方向。V2 升级命令发送 ASCII 十六进制帧，BIN 按原始字节发送。',
      rs232: 'H10 · RS232 与 RS485 共用 USART1，使用 3–5、4–6 跳帽。'
    };
    const message = board?.id === 'cimc-v2' ? v2Notes[channel] || '' : channel.startsWith('rs') ? `H6 当前选择 ${(state?.serialMode || 'rs485').toUpperCase()}。RS232 / RS485 共用 USART1；通过右侧接口选择切换，页签只切换终端视图。` : channel === 'ch340' ? 'H7 · CH340 固定连接 USART0，无需手动接线。' : 'CN1 · USART2：PB10 TX / PB11 RX，TTL 调试通道。';
    $('channel-note').textContent = message;
    $('channel-note').hidden = !message;
    updateSerialSettingsStatus();
  }

  function serialFrameLabel(frame) {
    return `${frame.baudRate} bps ${frame.dataBits}${serialParityCode[frame.parity]}${frame.stopBits}`;
  }

  function updateSerialSettingsStatus() {
    const summary = $('serial-settings-summary');
    let mode = 'unavailable';
    let message = '等待仿真内核连接';
    if (connected) {
      message = '当前通道参数不可用';
      if (state?.serialSettings && channelMapping(channel)) {
        const manual = state.serialSettings[channel];
        const firmware = state.serialParameters?.[channel];
        const compatibility = state.serialCompatibility?.[channel];
        mode = !firmware ? 'waiting' : !manual ? 'auto' : compatibility === false ? 'mismatch' : 'matched';
        const terminal = manual ? `手动 ${serialFrameLabel(manual)}` : '自动跟随';
        const detected = firmware ? `固件 ${serialFrameLabel(firmware)}` : '等待固件初始化';
        message = `${terminal} · ${detected}${mode === 'mismatch' ? ' · 参数不匹配' : ''}`;
      }
    }
    if (summary.dataset.state !== mode) summary.dataset.state = mode;
    if (summary.textContent !== message) summary.textContent = message;
    if (!$('serial-settings-dialog').open || !serialSettingsTarget) return;

    const targetCurrent = connected && board?.id === serialSettingsTarget.boardId;
    const firmware = targetCurrent && state?.serialParameters?.[serialSettingsTarget.channel];
    const detail = !targetCurrent ? '当前板卡连接已变化，请重新打开串口参数。' : firmware ? `固件 ${serialFrameLabel(firmware)}` : '等待固件初始化';
    if ($('serial-settings-firmware').textContent !== detail) $('serial-settings-firmware').textContent = detail;
    $('serial-settings-apply').disabled = serialSettingsSaving || !targetCurrent;
  }

  function updateSerialSettingsForm() {
    const manual = $('serial-settings-mode').value === 'manual';
    const custom = manual && $('serial-baud-rate').value === 'custom';
    const fields = $('serial-settings-manual');
    fields.hidden = !manual;
    fields.disabled = !manual || serialSettingsSaving;
    $('serial-baud-custom-field').hidden = !custom;
    $('serial-baud-custom').disabled = !custom;
    $('serial-settings-mode').disabled = serialSettingsSaving;
    $('serial-settings-form').setAttribute('aria-busy', String(serialSettingsSaving));
    $('serial-settings-dialog').querySelectorAll('[data-close]').forEach(button => { button.disabled = serialSettingsSaving; });
    updateSerialSettingsStatus();
  }

  function openSerialSettings() {
    if ($('serial-settings-open').disabled || serialSettingsSaving) return;
    serialSettingsTarget = { boardId: board?.id, channel };
    const manual = state.serialSettings[channel];
    const frame = manual || state.serialParameters?.[channel] || defaultSerialFrame;
    const baudRate = frame.baudRate <= 12000000 ? frame.baudRate : defaultSerialFrame.baudRate;
    const preset = $('serial-baud-rate');
    preset.value = [...preset.options].some(option => option.value === String(baudRate)) ? String(baudRate) : 'custom';
    $('serial-baud-custom').value = String(baudRate);
    $('serial-data-bits').value = frame.dataBits === 7 ? '7' : '8';
    $('serial-parity').value = frame.parity;
    $('serial-stop-bits').value = String(frame.stopBits);
    $('serial-settings-mode').value = manual ? 'manual' : 'auto';
    $('serial-settings-channel').textContent = document.querySelector('[data-channel].active').textContent.trim();
    setSerialSettingsError('');
    $('serial-settings-dialog').showModal();
    updateSerialSettingsForm();
  }

  function setSerialSettingsError(message) {
    const error = $('serial-settings-error');
    error.textContent = message;
    error.hidden = !message;
  }

  async function applySerialSettings(event) {
    event.preventDefault();
    if ($('serial-settings-apply').disabled || !serialSettingsTarget) return;
    setSerialSettingsError('');
    let settings = null;
    if ($('serial-settings-mode').value === 'manual') {
      const preset = $('serial-baud-rate').value;
      const custom = $('serial-baud-custom');
      const baudRate = preset === 'custom' ? custom.valueAsNumber : Number(preset);
      if (!Number.isInteger(baudRate) || baudRate < 1 || baudRate > 12000000) {
        setSerialSettingsError('波特率须为 1 到 12000000 之间的整数。');
        custom.focus();
        return;
      }
      settings = { baudRate, dataBits: Number($('serial-data-bits').value), parity: $('serial-parity').value, stopBits: Number($('serial-stop-bits').value) };
    }
    serialSettingsSaving = true;
    updateSerialSettingsForm();
    try {
      const result = await api('/api/command', { action: 'serial_settings', channel: serialSettingsTarget.channel, settings });
      renderState(result.state || result);
      $('serial-settings-dialog').close();
    } catch (error) {
      setSerialSettingsError(error.message);
    } finally {
      serialSettingsSaving = false;
      updateSerialSettingsForm();
    }
  }

  function setBoard(profile) {
    board = profile;
    const v2 = profile.id === 'cimc-v2';
    $('board-select').value = profile.id;
    $('board-image').alt = v2 ? 'CIMC V2 原理图接线视图' : 'CIMC V1.0 原理图接线视图';
    $('spi-flash-card').hidden = false;
    document.querySelector('#spi-flash-card .flash-foot').textContent = v2 ? '原图固定 SPI0 · PB3–PB5 · PA15 CS' : '板载固定连接 · PB12–PB15';
    $('v2-devices').hidden = !v2;
    $('v2-protocol').hidden = !v2 || $('serial-protocol').value !== 'raw';
    document.querySelector('label[for="adc-slider"] span').textContent = 'VR1 · PC0';
    $('keys').closest('.key-group').hidden = profile.keys?.length === 0;
    $('serial-mode').closest('label').hidden = false;
    $('serial-mode').closest('label').firstChild.textContent = v2 ? 'H10 接口' : 'H6 接口';
    $('schematic-button').disabled = false;
    $('wiring-example').hidden = !v2;
    $('schematic-button').title = v2 ? 'V2.0 原理图' : 'V1.0 原理图';
    $('demo-button').lastElementChild?.remove();
    $('demo-button').replaceChildren(document.createTextNode(v2 ? '载入 V2 Bootloader + App' : '载入示例固件'));
    if (!profile.uart_channels?.[channel]) channel = v2 ? 'rs485' : 'ch340';
    document.querySelectorAll('[data-channel]').forEach(button => button.classList.toggle('active', button.dataset.channel === channel));
    const photo = $('board-image');
    if (profile.image) {
      photo.onload = () => { photo.hidden = false; $('board-placeholder').hidden = true; };
      photo.onerror = () => { photo.hidden = true; $('board-placeholder').hidden = false; $('board-placeholder').querySelector('span').textContent = '板卡图片暂未载入'; };
      photo.src = profile.image;
      schematicTitles = v2 ? ['MCU 与排针','板载外设','电源','串口通信','以太网'] : ['MCU 与排针','板载外设','电源','串口通信'];
      $('schematic-page-select').replaceChildren(...schematicTitles.map((title, index) => { const option = node('option', '', title); option.value = String(index + 1); return option; }));
      const drawing = v2 ? 'assets/schematics/GD32F470-V2.0-schematic.pdf' : 'assets/schematics/GD32F470-V1.0-schematic.pdf';
      $('schematic-download').href = drawing;
      $('schematic-download').download = v2 ? 'GD32F470-V2.0-schematic.pdf' : 'GD32F470-V1.0-schematic.pdf';
      $('schematic-download').lastChild.textContent = '下载 PDF';
      $('schematic-open-pdf').href = drawing;
      $('schematic-dialog').querySelector('.schematic-header p').textContent = v2 ? 'GD32F470 · V2.0' : 'GD32F470 · V1.0';
    }
    if (profile.verified === false) {
      $('board-info-button').firstChild.textContent = v2 ? 'V2 接线视图 · 示例可编辑' : 'V1 原理图 · 接线视图';
      $('board-info-button').title = '点击查看原理图证据与仿真范围';
    }
    const viewBox = profile.viewBox || [0, 0, 1000, 650];
    $('wire-layer').setAttribute('viewBox', viewBox.join(' '));
    $('board-visual').style.aspectRatio = `${viewBox[2]}/${viewBox[3]}`;
    $('pin-layer').replaceChildren();
    for (const pin of profile.pins || []) {
      const b = node('button', 'pin');
      b.style.left = `${(pin.x - viewBox[0]) / viewBox[2] * 100}%`;
      b.style.top = `${(pin.y - viewBox[1]) / viewBox[3] * 100}%`;
      b.dataset.pin = pin.id; b.dataset.label = pin.label || pin.id;
      b.dataset.connectable = pin.connectable === false || pin.locked ? 'false' : 'true';
      b.dataset.locked = pin.lockedReason ? 'true' : 'false';
      b.setAttribute('aria-label', `排针 ${pin.group || ''} ${pin.label || pin.id}${pin.net ? '，网络 ' + pin.net : ''}`);
      b.title = `${pin.group || ''} · ${pin.label || pin.id}${pin.net ? ' → ' + pin.net : ''}${pin.lockedReason ? '（' + pin.lockedReason + '）' : pin.connectable === false ? '（不可连接）' : ''}`;
      b.addEventListener('click', () => choosePin(pin));
      $('pin-layer').append(b);
    }
    buildHardwareControls(profile.keys?.length ?? 6, profile.leds?.length ?? 6);
    lastWires = '';
    renderWires(state?.wires || []);
    updateEnabled();
  }

  function renderAnalogDevices(next) {
    const dac = next.analog?.dac, outputPin = document.querySelector('[data-pin="PA4"]');
    if (outputPin && dac) {
      const label = board.pins.find(pin => pin.id === 'PA4')?.label || 'PA4';
      outputPin.title = dac.enabled && dac.voltage !== null
        ? `${label} · DAC0 ${dac.value} / 4095 · ${Number(dac.voltage).toFixed(3)} V`
        : `${label} · DAC0 待固件启用`;
    }
    if (board?.id !== 'cimc-v2') return;
    const voltage = next.adc?.inputVoltages?.['11'] ?? 1.65;
    if (document.activeElement !== $('adc1-slider')) $('adc1-slider').value = voltage;
    const pc1 = next.adc?.channelValues?.['11'];
    $('adc1-voltage').value = `${Number(voltage).toFixed(3)} V${pc1 === null || pc1 === undefined ? '' : ` · ${pc1} / ${2 ** (next.adc?.channelBits?.['11'] || 12) - 1}`}`;
    const flash = next.internalFlash;
    if (flash) $('internal-flash-state').textContent = `内部 Flash · 写入 ${flash.programCount ?? flash.writes ?? 0} · 擦除 ${flash.eraseCount ?? flash.erases ?? 0}`;
  }

  $('wiring-example').addEventListener('click', async () => { if (await command('v2_wiring')) toast('参考跳线已添加，可在接线面板逐条删除。'); });
  $('board-select').addEventListener('change', async event => {
    const target = event.target.value;
    if (hasFirmware() && !confirm('切换板卡会清空当前固件和接线。已导出的工程可重新打开。继续切换？')) {
      event.target.value = board.id; return;
    }
    releaseKeys();
    if (await command('board_select', { boardId: target })) {
      serialCutoff = -1; diagnosticCutoff = 0; clearPinSelection();
      lastSerial = ''; lastOled = ''; toast('板卡已切换。');
    } else event.target.value = board.id;
  });
  $('adc1-slider').addEventListener('change', event => void command('adc_voltage', { channel: 11, voltage: Number(event.target.value) }));

  async function choosePin(pin) {
    if (!connected || pin.connectable === false || pin.locked) return;
    if (!selectedPin) {
      selectedPin = pin.id;
      document.querySelectorAll('.pin').forEach(b => b.classList.toggle('selected', b.dataset.pin === selectedPin));
      $('wiring-hint').classList.add('selecting');
      $('wiring-hint').lastElementChild.textContent = `${pin.label || pin.id} 已选中 · 点击另一端点，Esc 取消`;
      return;
    }
    if (selectedPin === pin.id) { clearPinSelection(); return; }
    const from = selectedPin;
    clearPinSelection();
    const colors = ['#43a5ff','#f3a346','#ba8ce5','#51c69e','#e6849e','#68bec9'];
    const result = await command('wire_add', { from, to: pin.id, color: colors[(state?.wires?.length || 0) % colors.length] });
    if (result) toast(`已连接 ${from} → ${pin.id}`);
  }

  function clearPinSelection() {
    selectedPin = null;
    document.querySelectorAll('.pin.selected').forEach(b => b.classList.remove('selected'));
    $('wiring-hint').classList.remove('selecting');
    $('wiring-hint').lastElementChild.textContent = '选择空闲 GPIO 与 LED / KEY 排针，添加跳线';
  }

  function renderWires(wires) {
    const managed = state?.managedWires || [];
    const fixed = board?.fixedVisualWires || [];
    const signature = JSON.stringify([wires,managed,fixed]) + (board?.id || '');
    if (signature === lastWires) return;
    lastWires = signature;
    $('wire-count').textContent = wires.length;
    $('wire-layer').replaceChildren();
    $('wire-list').replaceChildren();
    const pins = new Map((board?.pins || []).map(p => [p.id, p]));
    [...fixed.map(w=>({...w,locked:true,fixedVisual:true})),...managed.map(w=>({...w,locked:true})),...wires].forEach((w, index) => {
      const from = w.from ?? w.a ?? w.fromPin, to = w.to ?? w.b ?? w.toPin;
      const a = pins.get(from), b = pins.get(to), color = /^#[0-9a-f]{3,8}$/i.test(w.color || '') ? w.color : '#43a5ff';
      if (a && b) {
        const height = Math.min(125, Math.max(35, Math.abs(b.x - a.x) * .22 + Math.abs(b.y - a.y) * .12));
        const points = w.fixedVisual && Array.isArray(w.points) && w.points.length > 1 && w.points.every(p=>Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)) ? w.points : null;
        const path = points ? points.map((p,i)=>`${i ? 'L' : 'M'} ${p[0]} ${p[1]}`).join(' ') : `M ${a.x} ${a.y} C ${a.x} ${a.y-height}, ${b.x} ${b.y-height}, ${b.x} ${b.y}`;
        if (!w.fixedVisual) {
          const hit = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          hit.setAttribute('d', path); hit.setAttribute('class', 'wire-hit');
          hit.addEventListener('click', () => { activatePanel('wires'); $('console-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); });
          $('wire-layer').append(hit);
        }
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        line.setAttribute('d', path); line.setAttribute('stroke', color); line.setAttribute('stroke-width', '4');
        if (w.fixedVisual) {
          line.setAttribute('class','fixed-board-wire'); line.dataset.wireId = w.id; line.dataset.from = from; line.dataset.to = to;
          line.setAttribute('aria-label',`${w.label || '原板固定线'}：${from} 至 ${to}`);
        } else if (w.locked) { line.setAttribute('stroke-width','2.5'); line.setAttribute('stroke-dasharray','5 4'); }
        $('wire-layer').append(line);
      }
      const row = node('div', w.fixedVisual ? 'wire-row fixed-wire-row' : 'wire-row');
      if (w.fixedVisual) row.dataset.wireId = w.id;
      const swatch = node('span', 'wire-swatch'); swatch.style.background = color;
      row.append(swatch, node('code', '', from), node('span', 'wire-arrow', '→'), node('code', '', to));
      if (w.demo || w.source === 'demo') row.append(node('small', '', '示例跳线'));
      if (w.fixedVisual) row.append(node('small','fixed-wire-label',w.label || '原板固定线'));
      else if (w.locked) row.append(node('small','managed-wire-label','系统连接 · 已锁定'));
      else {
        const del = node('button', 'icon-button'); del.innerHTML = svg('trash'); del.title = '删除这条用户跳线'; del.setAttribute('aria-label', `删除跳线 ${from} 至 ${to}`);
        del.addEventListener('click', async () => { if (await command('wire_remove', { id: w.id ?? index - fixed.length - managed.length })) toast('已删除用户跳线，原板固定连线保持不变。'); });
        row.append(del);
      }
      $('wire-list').append(row);
    });
    if (!wires.length) $('wire-list').append(empty('wire', '还没有添加用户跳线', '选择未占用 GPIO 与 LED / KEY 排针，添加连接。'));
  }

  function buildHardwareControls(keyCount, ledCount) {
    if ($('keys').children.length !== keyCount) {
      $('keys').replaceChildren();
      for (let i = 0; i < keyCount; i++) {
        const b = node('button', 'key', String(i + 1)); b.dataset.index = i;
        b.title = `KEY${i + 1} · 按下与松开`; b.setAttribute('aria-label', `KEY${i+1}`);
        b.addEventListener('pointerdown', e => { if (b.disabled) return; e.preventDefault(); b.setPointerCapture(e.pointerId); pressKey(i, true); });
        b.addEventListener('pointerup', () => pressKey(i, false));
        b.addEventListener('pointercancel', () => pressKey(i, false));
        b.addEventListener('lostpointercapture', () => pressKey(i, false));
        b.addEventListener('keydown', e => { if ([' ', 'Enter'].includes(e.key)) { e.preventDefault(); if (!e.repeat) pressKey(i, true); } });
        b.addEventListener('keyup', e => { if ([' ', 'Enter'].includes(e.key)) { e.preventDefault(); pressKey(i, false); } });
        b.addEventListener('blur', () => pressKey(i, false));
        $('keys').append(b);
      }
    }
    if ($('leds').children.length !== ledCount) {
      $('leds').replaceChildren();
      for (let i = 0; i < ledCount; i++) { const led = node('div','led-item'); const light = node('i','led-light'); light.setAttribute('role','img'); light.setAttribute('aria-label',`LED${i+1} 熄灭`); led.append(light,node('span','',String(i+1))); $('leds').append(led); }
    }
  }

  async function pressKey(index, pressed) {
    if (pressed && (!connected || !hasFirmware())) return;
    if (pressed === heldKeys.has(index)) return;
    if (pressed) heldKeys.add(index); else heldKeys.delete(index);
    const pending = { pressed };
    pendingKeyStates.set(index, pending);
    $('keys').children[index]?.classList.toggle('pressed', pressed);
    const sending = keyCommandQueue.then(() => command('key', { index, pressed }, pressed));
    keyCommandQueue = sending;
    const result = await sending;
    if (pendingKeyStates.get(index) === pending) {
      pendingKeyStates.delete(index);
      if (!result && pressed) {
        heldKeys.delete(index);
        $('keys').children[index]?.classList.remove('pressed');
      }
    }
  }

  function releaseKeys() { for (const index of [...heldKeys]) void pressKey(index, false); }
  function renderLeds(leds) { leds.forEach((entry, i) => { const on = typeof entry === 'object' ? !!(entry.on ?? entry.value) : !!entry; const n = $('leds').children[i]?.firstChild; if (n) { n.classList.toggle('on', on); n.setAttribute('aria-label',`LED${i+1} ${on ? '点亮' : '熄灭'}`); } }); }
  function renderOled(oled) {
    if (!oled) return;
    const width = Math.min(256, Math.max(1, oled.width || 128)), height = Math.min(128, Math.max(1, oled.height || 32));
    let pixels = oled.pixels || [];
    if (typeof pixels === 'string') { try { pixels = [...atob(pixels)].map(c => c.charCodeAt(0)); } catch { pixels = []; } }
    const enabled = oled.enabled ?? oled.on ?? true;
    const signature = `${width}x${height}:${enabled}:${Array.isArray(pixels) ? pixels.join('') : ''}`;
    $('oled-live').classList.toggle('on', isRunning());
    $('oled-state').textContent = hasFirmware() ? (!enabled ? '屏幕已关闭' : isRunning() ? '接收固件输出' : '保留最后一帧') : '等待固件输出';
    if (signature === lastOled) return;
    lastOled = signature;
    const canvas = $('oled-canvas'); canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d'); const bitmap = ctx.createImageData(width, height);
    for (let i = 0; i < width * height; i++) { const on = enabled && !!pixels[i]; bitmap.data[i*4] = on ? 182 : 11; bitmap.data[i*4+1] = on ? 232 : 17; bitmap.data[i*4+2] = on ? 251 : 25; bitmap.data[i*4+3] = 255; }
    ctx.putImageData(bitmap, 0, 0); $('oled-size').textContent = `${width} × ${height}`;
  }

  function showAdcInput(voltage) {
    const limit = Number(state?.adc?.referenceVoltage) || 3.3;
    const value = Math.max(0,Math.min(limit,Number(voltage) || 0));
    adcPreview = value;
    $('adc-voltage').textContent = `${value.toFixed(3)} V`;
    $('adc-slider').max = String(limit);
    $('adc-slider').value = String(value);
    $('adc-knob').setAttribute('aria-valuemax',String(limit));
    $('adc-knob').setAttribute('aria-valuenow',value.toFixed(3));
    $('adc-knob').setAttribute('aria-valuetext',`${value.toFixed(3)} V`);
    $('adc-needle').style.transform = `rotate(${-135 + value / limit * 270}deg)`;
  }

  function renderAdc(adc) {
    if (!adc) return;
    if (!adcDragging && !adcSending && adcPending === null) showAdcInput(adc.voltage);
    const value = board?.id === 'cimc-v2' ? adc.channelValues?.['10'] : adc.value;
    const bits = board?.id === 'cimc-v2' ? adc.channelBits?.['10'] : adc.bits;
    const sampled = Number(adc.sampleCount) > 0 && value !== null && value !== undefined;
    $('adc-sample').textContent = sampled ? `采样 ${value} / ${2 ** (bits || 12) - 1}` : '待固件采样';
    $('adc-sample').title = sampled ? `固件最近一次 ADC 转换结果；已转换 ${adc.sampleCount} 次` : '输入电压已设置，等待 MCU 固件发起 ADC 转换';
  }

  async function sendAdcInput() {
    if (adcSending || adcPending === null) return;
    adcSending = true;
    try {
      while (adcPending !== null) {
        const voltage = adcPending;
        adcPending = null;
        if (!await command('adc_voltage',{voltage})) { adcPending = null; break; }
      }
    } finally {
      adcSending = false;
      if (!adcDragging && state?.adc) renderAdc(state.adc);
    }
  }

  function setAdcInput(voltage) {
    if (!connected || !state?.adc) return;
    showAdcInput(Math.round(voltage * 1000) / 1000);
    adcPending = adcPreview;
    void sendAdcInput();
  }

  function renderFlash(flash) {
    if (!flash) return;
    const command = flash.lastCommand;
    $('flash-command').textContent = typeof command === 'number' ? `CMD 0x${command.toString(16).padStart(2,'0').toUpperCase()}` : command || '—';
    const status = flash.status;
    $('flash-state').textContent = command === null || command === undefined ? '等待固件访问' : typeof status === 'number' ? (status & 1 ? '操作中' : status & 2 ? '写使能' : '就绪') : status === 'busy' ? '操作中' : status === 'deep-power-down' ? '深度休眠' : flash.writeEnabled ? '写使能' : '就绪';
    $('flash-state').title = typeof status === 'number' ? `状态寄存器 0x${status.toString(16).padStart(2,'0').toUpperCase()}` : String(status || '');
    $('flash-reads').textContent = `${Number(flash.readCount || 0).toLocaleString('en-US')} B`;
    $('flash-writes').textContent = `${Number(flash.writeCount || 0).toLocaleString('en-US')} 次`;
    $('flash-erases').textContent = `${Number(flash.eraseCount || 0).toLocaleString('en-US')} 次`;
  }

  function updateSdCard() {
    const card = connected ? state?.sdCard : null;
    const inserted = !!card?.inserted;
    const locked = !card || busy || !!sdCardOperation;
    let label = '等待内核连接';
    if (connected) label = card ? '未挂载镜像' : '当前内核不支持 TF 卡';
    if (inserted) label = card.readOnly ? '已挂载 · 只读' : '已挂载 · 可写';
    const status = $('sd-card-status');
    const visibleStatus = sdCardOperation || label;
    if (status.textContent !== visibleStatus) status.textContent = visibleStatus;
    const name = $('sd-card-name');
    name.textContent = inserted ? card.name || '' : '';
    name.title = name.textContent;
    name.hidden = !name.textContent;
    $('sd-card-capacity').textContent = inserted ? bytesLabel(card.capacityBytes) : '—';
    $('sd-card-reads').textContent = Number(card?.sectorsRead || 0).toLocaleString('zh-CN');
    $('sd-card-writes').textContent = Number(card?.sectorsWritten || 0).toLocaleString('zh-CN');
    $('sd-card-open').textContent = inserted ? '更换镜像' : '挂载镜像';
    $('sd-card-open').disabled = locked;
    $('sd-card-read-only').disabled = locked;
    $('sd-card-export').disabled = locked || !inserted;
    $('sd-card-eject').disabled = locked || !inserted;
  }

  async function changeSdCard(message, operation) {
    if ($('sd-card-open').disabled) return;
    if (state.sdCard.inserted && state.sdCard.sectorsWritten > 0 &&
        !window.confirm('当前 TF 卡镜像有写入记录。继续操作会弹出镜像，如需保留修改，请先导出。继续吗？')) return;
    sdCardOperation = message;
    updateSdCard();
    try { await operation(); }
    catch (error) { toast(error.message, true); }
    finally { sdCardOperation = ''; updateSdCard(); }
  }

  function updateEthernet() {
    const v2 = board?.id === 'cimc-v2';
    $('ethernet-card').hidden = !v2;
    $('ethernet-tab').hidden = !v2;
    $('console-card').classList.toggle('ethernet-available', v2);
    if (!v2) {
      if (activePanel === 'ethernet') activatePanel('serial');
      return;
    }
    const ethernet = connected ? state?.ethernet : null;
    const locked = !ethernet || busy || ethernetBusy;
    const cable = $('ethernet-cable');
    if (!ethernetBusy) cable.checked = !!ethernet?.connected;
    cable.disabled = locked;
    let label = connected ? '当前内核不支持网口' : '等待内核连接';
    if (ethernet) label = !ethernet.connected ? '虚拟网线已断开' : ethernet.linkUp ? '链路已连接' : '等待固件初始化';
    const status = $('ethernet-link-status');
    if (status.textContent !== label) status.textContent = label;
    $('ethernet-peer-ip').textContent = ethernet?.peerIp || '—';
    $('ethernet-virtual-host').textContent = ethernet?.peerIp || '—';
    $('ethernet-tx').textContent = Number(ethernet?.framesTx || 0).toLocaleString('zh-CN');
    $('ethernet-rx').textContent = Number(ethernet?.framesRx || 0).toLocaleString('zh-CN');
    $('ethernet-demo').disabled = locked;
    const canSend = !locked && ethernet.linkUp && isRunning();
    $('ethernet-ping').disabled = !canSend;
    $('ethernet-send').disabled = !canSend;
    const note = $('ethernet-send-note');
    note.textContent = !ethernet ? label : !ethernet.connected ? '接上虚拟网线后发送'
      : !isRunning() ? '运行固件后发送' : !ethernet.linkUp ? '等待链路就绪' : '';
    note.hidden = !note.textContent;
    if (activePanel === 'ethernet') {
      $('clear-button').disabled = locked;
      $('export-button').disabled = !ethernet;
      renderEthernet(ethernet);
    }
  }

  function renderEthernet(ethernet) {
    const results = (ethernet?.results || []).slice(-8).reverse();
    const resultSignature = JSON.stringify(results);
    if (lastEthernetResults !== resultSignature) {
      lastEthernetResults = resultSignature;
      const resultLabels = { pending: '等待回复', replied: '收到回复', timeout: '超时', cancelled: '已取消', error: '失败' };
      const list = $('ethernet-results');
      list.hidden = !results.length;
      list.replaceChildren(...results.map(result => {
        const row = node('li', 'ethernet-result');
        row.dataset.status = result.status;
        const target = result.port ? `${result.ip}:${result.port}` : result.ip;
        const label = result.kind === 'ping' ? 'Ping' : 'UDP';
        const message = result.message || resultLabels[result.status] || result.status;
        const elapsed = Number.isFinite(result.elapsedMs) ? ` · 仿真 ${result.elapsedMs} ms` : '';
        row.append(node('strong', '', `${label} · ${target}`), node('span', '', message + elapsed));
        if (result.status === 'replied' && typeof result.payload === 'string') {
          row.append(node('code', '', result.payload || '空数据（0 字节）'));
        }
        return row;
      }));
    }

    const frames = (ethernet?.frames || []).slice().reverse();
    const frameSignature = JSON.stringify(frames);
    if (lastEthernetFrames !== frameSignature) {
      lastEthernetFrames = frameSignature;
      const list = $('ethernet-frames');
      const opened = new Set(Array.from(list.querySelectorAll('details[open]'), row => row.dataset.frame));
      const rows = frames.map(frame => {
        const transmitted = frame.direction === 'tx';
        const row = node('details', 'ethernet-frame');
        row.dataset.frame = frame.id;
        row.open = opened.has(row.dataset.frame);
        const heading = node('summary');
        heading.append(node('span', `log-direction ${transmitted ? 'tx' : 'rx'}`, transmitted ? '板端 TX' : '板端 RX'),
          node('span', '', `${frame.summary} · ${frame.length} B`));
        const more = frame.length > 128 ? '\n… 显示前 128 字节' : '';
        row.append(heading, node('pre', '', frame.hex + more));
        return row;
      });
      list.replaceChildren(...(rows.length ? rows : [node('p', '', '等待以太网帧')]));
    }
  }

  async function ethernetCommand(action, fields) {
    if (ethernetBusy) return null;
    ethernetBusy = true;
    updateEthernet();
    try { return await command(action, fields); }
    finally { ethernetBusy = false; updateEthernet(); }
  }

  function sendEthernet(action) {
    if ($(action === 'eth_ping' ? 'ethernet-ping' : 'ethernet-send').disabled) return;
    const target = $('ethernet-target');
    const ip = target.value.trim();
    const addressMatch = /^192\.168\.10\.([1-9]\d{0,2})$/.exec(ip);
    if (!addressMatch || Number(addressMatch[1]) < 2 || Number(addressMatch[1]) > 254) {
      toast('板端 IPv4 地址须在 192.168.10.2 至 192.168.10.254 之间。', true);
      target.focus();
      return;
    }
    if (action === 'eth_ping') { void ethernetCommand(action, { ip }); return; }
    const portField = $('ethernet-port'), port = portField.valueAsNumber;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      toast('UDP 端口须为 1 到 65535 之间的整数。', true);
      portField.focus();
      return;
    }
    const payloadField = $('ethernet-payload'), payload = payloadField.value;
    if (new TextEncoder().encode(payload).length > 1472) {
      toast('UDP 数据最多 1472 个 UTF-8 字节。', true);
      payloadField.focus();
      return;
    }
    void ethernetCommand(action, { ip, port, payload });
  }

  function empty(icon, title, subtitle) { const e = node('div','empty-state'); const i = node('span','empty-icon'); i.innerHTML = svg(icon); e.append(i,node('p','',title),node('span','',subtitle)); return e; }
  function logTime(value) { if (!value) return '—'; if (typeof value === 'string' && /^\d\d:\d\d/.test(value)) return value; const date = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value); return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleTimeString('en-GB', { hour12:false }); }
  function serialEntries() { return (state?.serial || []).filter((entry,index) => (entry.channel || 'ch340').toLowerCase() === channel && (Number(entry.id) || index) > serialCutoff); }

  function serialLogRows(entries, finalizeOpen = false) {
    const rows = [], pending = new Map();
    const rowByteLimit = 4096;
    for (const entry of entries) {
      const key = (entry.channel || 'ch340').toLowerCase();
      let row = pending.get(key);
      const hex = typeof entry.hex === 'string' ? entry.hex.trim() : '';
      if ((entry.direction || 'rx').toLowerCase() !== 'tx' || !/^[\da-f]{2}(?:\s+[\da-f]{2})*$/i.test(hex)) {
        if (row) row.complete = true;
        pending.delete(key);
        rows.push({ entry });
        continue;
      }
      for (const pair of hex.split(/\s+/)) {
        const byte = parseInt(pair, 16);
        if (!row || (row.bytes.length >= rowByteLimit && byte !== 10)) {
          // Carry UTF-8 state across bounded rows of the same byte stream.
          const decoder = row?.decoder || new TextDecoder('utf-8', { ignoreBOM: true });
          row = { entry, bytes: [], decoder, complete: false };
          pending.set(key, row);
          rows.push(row);
        }
        row.bytes.push(byte);
        if (byte === 10) {
          row.complete = true;
          pending.delete(key);
          row = null;
        }
      }
    }
    if (finalizeOpen) for (const row of pending.values()) row.complete = true;
    return rows.map(({ entry, bytes, decoder, complete }) => {
      if (!bytes) return entry;
      return {
        ...entry,
        text: decoder.decode(Uint8Array.from(bytes), { stream: !complete }).replace(/\r?\n$/, ''),
        hex: bytes.map(byte => byte.toString(16).padStart(2, '0').toUpperCase()).join(' '),
      };
    });
  }

  function terminalRows(entries, finalizeOpen = false) {
    const mode = CimcSerialComposer.logMode();
    if (mode === 'custom' || mode === 'modbus') return CimcSerialProtocols.decodeEntries(entries, mode);
    return serialLogRows(entries, finalizeOpen);
  }

  function renderSerial(force = false) {
    const entries = serialEntries().slice(-350);
    const signature = JSON.stringify(entries);
    if (!force && lastSerial === signature) return;
    lastSerial = signature;
    const terminal = $('terminal'); const oldTop = terminal.scrollTop;
    terminal.replaceChildren();
    if (!entries.length) terminal.append(empty('terminal','等待第一条消息','运行固件后，在这里与开发板对话。'));
    const mode = CimcSerialComposer.logMode();
    const showHex = mode === 'raw' ? $('serial-format').value === 'hex' : mode !== 'text';
    terminalRows(entries).forEach(entry => {
      const direction = (entry.direction || 'rx').toLowerCase();
      const row = node('div','log-line');
      const content = node('span', 'log-content', showHex ? entry.hex || entry.text || '' : entry.text ?? entry.hex ?? '');
      if (entry.summary) content.append(node('span', 'log-protocol-summary', entry.summary));
      row.append(node('span','log-time',logTime(entry.time)),node('span',`log-direction ${direction === 'tx' ? 'tx' : ''}`,direction.toUpperCase()),content);
      terminal.append(row);
    });
    terminal.scrollTop = $('auto-scroll').checked ? terminal.scrollHeight : oldTop;
  }

  function renderDiagnostics(force = false) {
    const all = state?.diagnostics || [], entries = all.slice(diagnosticCutoff).slice(-100);
    $('diagnostic-count').textContent = entries.length;
    $('diagnostic-count').classList.toggle('alert', entries.some(x => ['warning','error','warn'].includes(x.level)));
    const signature = JSON.stringify(entries);
    if (!force && signature === lastDiagnostics) return;
    lastDiagnostics = signature;
    $('diagnostic-list').replaceChildren();
    if (!entries.length) $('diagnostic-list').append(empty('check','暂时没有运行提示','有新的诊断信息时，会在这里显示。'));
    entries.forEach(entry => {
      const row = node('div','diagnostic-row'); const level = entry.level === 'warn' ? 'warning' : entry.level || 'info';
      row.append(node('span',`diagnostic-level ${level}`,level.toUpperCase()),node('div','diagnostic-message',entry.message || String(entry)));
      $('diagnostic-list').append(row);
    });
  }

  function renderTimers() {
    const timers = state?.timers || [];
    const frequency = hz => Number.isFinite(hz) ? `${Number(hz).toLocaleString('en-US', { maximumFractionDigits: hz > 0 && hz < 1 ? 6 : 2 })} Hz` : '—';
    const clock = state?.clock;
    const summary = $('timer-clock-summary');
    summary.textContent = clock ? `HCLK ${frequency(clock.hclkHz)} · APB1 ${frequency(clock.apb1Hz)} · APB2 ${frequency(clock.apb2Hz)}` : '等待内核状态';
    if (Number.isFinite(clock?.elapsedMs)) {
      summary.append(document.createElement('br'), `已仿真 ${(clock.elapsedMs / 1000).toFixed(3)} s`);
      if (Number.isFinite(clock.runRatio)) summary.append(` · 本次运行平均速率 ${clock.runRatio.toFixed(3)}×`);
    }
    const selection = $('timer-detail-select');
    if (selection.options.length !== timers.length) {
      selection.replaceChildren(...timers.map(timer => {
        const option = node('option', '', timer.name);
        option.value = String(timer.index);
        return option;
      }));
    }
    $('timer-table-body').replaceChildren(...timers.map(timer => {
      const row = node('tr');
      const types = { advanced: '高级', general: '通用', basic: '基本' };
      const cells = [timer.name, `${types[timer.type] || timer.type} · ${timer.bits}位`,
        !timer.clockEnabled ? '时钟关闭' : timer.enabled ? '计数中' : '停止',
        timer.counter, timer.activePrescaler, timer.activeReload, timer.updates,
        `0x${Number(timer.flags).toString(16).toUpperCase()}`];
      cells.forEach((value, index) => row.append(node(index ? 'td' : 'th', '', String(value))));
      row.firstChild.scope = 'row';
      return row;
    }));
    const selected = timers.find(timer => timer.index === Number(selection.value));
    $('timer-frequency').textContent = selected ? `配置频率 ${frequency(selected.cycleHz)}` : '';
    $('timer-channel-list').replaceChildren(...(selected?.channels || []).map(channel => {
      const card = node('div', 'timer-channel');
      const modes = ['保持', '匹配置高', '匹配置低', '匹配翻转', '强制低', '强制高', 'PWM0', 'PWM1'];
      const mode = channel.mode === 'input' ? '输入捕获' : modes[channel.outputMode] || '输出比较';
      const signal = value => value === null || value === undefined ? '关闭' : value ? '高' : '低';
      card.append(node('strong', '', `CH${channel.channel} · ${mode}`));
      card.append(node('span', '', channel.mode === 'input'
        ? `捕获值 ${channel.capture} · 捕获次数 ${channel.captures}`
        : `比较值 ${channel.compare} · 输出${signal(channel.output)} · 边沿 ${channel.transitions}`));
      if (channel.complementary !== null && channel.complementary !== undefined) card.append(node('span', '', `互补输出${signal(channel.complementary)}`));
      if (typeof channel.duty === 'number') card.append(node('span', '', `设定占空比 ${(channel.duty * 100).toFixed(2)}%`));
      return card;
    }));
    if (selected && !selected.channels.length) $('timer-channel-list').append(node('p', 'timer-basic-note', '基本定时器提供计数、更新和内部触发。'));
    const system = $('timer-system-list');
    system.replaceChildren();
    const tick = state?.systick;
    if (tick) {
      const card = node('div', 'timer-system');
      card.append(node('strong', '', 'SysTick · 24位'), node('span', '', `${tick.ctrl & 1 ? '计数中' : '停止'} · CNT ${tick.value} · RELOAD ${tick.reload}`),
        node('span', '', `时钟 ${frequency(tick.inputClockHz)} · 中断${tick.ctrl & 2 ? '开启' : '关闭'} · 待处理${tick.pending ? '是' : '否'}`));
      if (tick.reload && clock?.hclkHz) {
        const period = (tick.reload + 1) * (tick.ctrl & 4 ? 1 : 8) * 1000 / clock.hclkHz;
        card.append(node('span', '', `配置周期 ${period.toLocaleString('en-US', {maximumSignificantDigits: 7})} ms`));
      }
      system.append(card);
    }
    const watchdogs = state?.watchdogs;
    if (watchdogs) {
      for (const [name, watchdog] of [['FWDGT', watchdogs.fwdgt], ['WWDGT', watchdogs.wwdgt]]) {
        if (!watchdog) continue;
        const card = node('div', 'timer-system');
        card.append(node('strong', '', name), node('span', '', `${watchdog.enabled ? '运行中' : '停止'} · CNT ${watchdog.counter} · 分频 ${watchdog.prescaler}`),
          node('span', '', name === 'FWDGT' ? `重装载 ${watchdog.reload} · 喂狗次数 ${watchdog.reloadCount}`
            : `窗口 ${watchdog.window} · 提前唤醒${watchdog.earlyWakeupFlag ? '已触发' : '未触发'}`));
        system.append(card);
      }
    }
  }

  function activatePanel(name) {
    activePanel = name;
    document.querySelectorAll('[data-panel]').forEach(b => { const active = b.dataset.panel === name; b.classList.toggle('active',active); b.setAttribute('aria-selected',String(active)); });
    document.querySelectorAll('.panel').forEach(panel => { const active = panel.id === `panel-${name}`; panel.hidden = !active; panel.classList.toggle('active',active); });
    $('clear-button').hidden = name === 'timers';
    $('clear-button').disabled = false;
    $('export-button').disabled = false;
    if (name === 'timers') renderTimers();
    if (name === 'ethernet') updateEthernet();
  }

  async function loadDemo() {
    busy = true; updateEnabled();
    const result = await command(board?.id === 'cimc-v2' ? 'v2_demo' : 'demo');
    busy = false; serialCutoff = -1; diagnosticCutoff = 0; updateEnabled();
    if (result && board?.id === 'cimc-v2') document.querySelector('[data-channel="rs485"]').click();
    if (result) toast(board?.id === 'cimc-v2' ? 'V2 Bootloader、App 与参考跳线已载入。跳线可自行增删，点击运行。' : `示例固件与 ${state?.wires?.length || 0} 条 LED/KEY 跳线已载入，板载连接保持固定。点击运行。`);
  }

  function setFirmwareDraftError(message = '') {
    $('firmware-set-error').textContent = message;
    $('firmware-set-error').hidden = !message;
  }

  function updateFirmwareSetControls() {
    const custom = $('firmware-set-custom').checked;
    $('firmware-set-apply').disabled = firmwareSetBusy || !connected || !firmwareDraft.length;
    $('firmware-set-apply').textContent = firmwareSetBusy ? '正在烧录…' : '一次烧录';
    $('firmware-set-add').disabled = firmwareSetBusy;
    $('firmware-set-custom').disabled = firmwareSetBusy;
    $('firmware-set-boot-address').disabled = firmwareSetBusy || !custom;
    document.querySelectorAll('#firmware-set-dialog [data-close], #firmware-set-list button, #firmware-set-list input').forEach(control=>{
      control.disabled = firmwareSetBusy || (control.type === 'radio' && custom);
    });
    $('firmware-set-count').textContent = `${firmwareDraft.length} 个镜像`;
    const selected = firmwareDraft.find(entry=>entry.key === firmwareDraftBoot);
    const summary = custom ? `从 ${$('firmware-set-boot-address').value || '自定义地址'} 启动` : selected ? `从 ${selected.name} 启动` : '添加固件后选择启动项';
    $('firmware-set-start-summary').textContent = summary;
    $('firmware-set-start-summary').title = summary;
  }

  function renderFirmwareDraft() {
    const list = $('firmware-set-list');
    list.replaceChildren();
    firmwareDraft.forEach(entry=>{
      const row = node('div','firmware-set-row'); row.dataset.key = entry.key;
      row.classList.toggle('boot-selected',entry.key === firmwareDraftBoot && !$('firmware-set-custom').checked);
      const start = node('label','firmware-boot-choice');
      const radio = node('input'); radio.type = 'radio'; radio.name = 'firmware-boot'; radio.value = entry.key; radio.checked = entry.key === firmwareDraftBoot;
      radio.setAttribute('aria-label',`从 ${entry.name} 启动`);
      radio.addEventListener('change',()=>{
        firmwareDraftBoot=entry.key;setFirmwareDraftError();
        list.querySelectorAll('.firmware-set-row').forEach(item=>item.classList.toggle('boot-selected',item.dataset.key === firmwareDraftBoot));
        updateFirmwareSetControls();
      });
      start.append(radio,node('span','','启动'));
      const identity = node('div','firmware-set-identity');
      const filename = node('strong','',entry.name); filename.title = entry.name;
      identity.append(filename,node('span','',`${entry.format.toUpperCase()} · ${bytesLabel(entry.size)} · ${entry.id ? '已烧录' : '新增'}`));
      const location = node('div','firmware-set-location');
      if (entry.format === 'bin' && !entry.id) {
        const label = node('label','','装载地址'); label.htmlFor = `firmware-address-${entry.key}`;
        const input = node('input','firmware-image-address'); input.id = label.htmlFor; input.value = entry.address; input.spellcheck = false;
        input.setAttribute('aria-label',`${entry.name} BIN 装载地址`);
        input.addEventListener('input',()=>{entry.address=input.value;setFirmwareDraftError();updateFirmwareSetControls();});
        location.append(label,input);
      } else {
        location.append(node('span','',entry.format === 'hex' && !entry.id ? 'HEX 内置地址' : '装载地址'),node('code','',entry.address ? address(entry.address) : '由文件记录决定'));
        if (entry.id && entry.format === 'bin') location.append(node('small','','重选文件可调整地址'));
      }
      const remove = node('button','icon-button firmware-remove'); remove.type = 'button'; remove.innerHTML = svg('trash'); remove.title = '从待烧录列表移除'; remove.setAttribute('aria-label',`移除 ${entry.name}`);
      remove.addEventListener('click',()=>{
        const index = firmwareDraft.findIndex(item=>item.key === entry.key);
        firmwareDraft = firmwareDraft.filter(item=>item.key !== entry.key);
        if (firmwareDraftBoot === entry.key) firmwareDraftBoot = firmwareDraft[0]?.key || null;
        setFirmwareDraftError(); renderFirmwareDraft();
        (list.children[Math.min(index,firmwareDraft.length-1)]?.querySelector('.firmware-remove') || $('firmware-set-add')).focus();
      });
      row.append(start,identity,location,remove); list.append(row);
    });
    if (!firmwareDraft.length) list.append(empty('file','添加你的固件','支持多个 HEX / BIN；各 BIN 使用自己的链接地址。'));
    updateFirmwareSetControls();
  }

  function openFirmwareSet() {
    if ($('firmware-set-dialog').open) return;
    firmwareSetReturnFocus = document.activeElement;
    firmwareDraft = (state?.firmwares || []).map(item=>({id:item.id,key:String(++firmwareDraftSequence),name:item.name,format:String(item.format).toLowerCase(),size:item.size,address:item.address}));
    firmwareDraftBoot = (firmwareDraft.find(item=>item.id === state?.firmware?.id) || firmwareDraft[0])?.key || null;
    const selected = firmwareDraft.find(item=>item.key === firmwareDraftBoot);
    const custom = state?.bootAddress != null && selected && Number(state.bootAddress) !== Number(selected.address);
    $('firmware-set-custom').checked = !!custom;
    $('firmware-set-boot-address').value = address(state?.bootAddress ?? '0x08000000');
    $('firmware-set-advanced').open = !!custom;
    setFirmwareDraftError(); renderFirmwareDraft(); releaseKeys();
    $('firmware-set-dialog').showModal(); document.body.classList.add('firmware-set-open');
    $('firmware-set-add').focus();
  }

  function addFirmwareFiles(files) {
    if (firmwareSetBusy) return;
    const additions = Array.from(files || []);
    if (!additions.length) return;
    const invalid = additions.find(file=>!(/\.(hex|bin)$/i.test(file.name)) || file.size > 4 * 1024 * 1024 || !file.size);
    if (invalid) { setFirmwareDraftError(`${invalid.name}：请选择非空 HEX / BIN，单文件不超过 4 MiB。`); return; }
    firmwareDraft.push(...additions.map(file=>({file,key:String(++firmwareDraftSequence),name:file.name,format:file.name.toLowerCase().endsWith('.bin') ? 'bin' : 'hex',size:file.size,address:file.name.toLowerCase().endsWith('.bin') ? '0x08000000' : null})));
    if (!firmwareDraftBoot) firmwareDraftBoot = firmwareDraft[0].key;
    setFirmwareDraftError(); renderFirmwareDraft();
  }

  $('firmware-set-open').addEventListener('click',openFirmwareSet);
  $('firmware-set-add').addEventListener('click',()=>$('firmware-set-files').click());
  $('firmware-set-files').addEventListener('change',e=>{addFirmwareFiles(e.target.files);e.target.value='';});
  $('firmware-set-custom').addEventListener('change',()=>{setFirmwareDraftError();renderFirmwareDraft();});
  $('firmware-set-boot-address').addEventListener('input',()=>{setFirmwareDraftError();updateFirmwareSetControls();});
  $('firmware-set-dialog').addEventListener('cancel',e=>{if(firmwareSetBusy)e.preventDefault();});
  $('firmware-set-dialog').addEventListener('close',()=>{
    document.body.classList.remove('firmware-set-open'); firmwareDraft=[]; firmwareDraftBoot=null;
    firmwareSetReturnFocus?.focus({preventScroll:true});
  });
  $('firmware-set-form').addEventListener('submit',async event=>{
    event.preventDefault();
    if (firmwareSetBusy || !firmwareDraft.length || !connected) return;
    const validAddress = value=>/^(0x[0-9a-f]+|\d+)$/i.test(value.trim()) && Number.isSafeInteger(Number(value)) && Number(value) <= 0xFFFFFFFF;
    const invalid = firmwareDraft.find(item=>!item.id && item.format === 'bin' && !validAddress(item.address));
    if (invalid) { setFirmwareDraftError(`${invalid.name}：请输入有效 BIN 装载地址，例如 0x08010000。`); return; }
    const custom = $('firmware-set-custom').checked, bootAddress = $('firmware-set-boot-address').value.trim();
    if (custom && !validAddress(bootAddress)) { setFirmwareDraftError('请输入有效的启动向量地址，例如 0x08000000。'); return; }
    if (firmwareDraft.reduce((size,item)=>size + (item.file ? 4 * Math.ceil(item.file.size/3) : 0),0) > 16 * 1024 * 1024) { setFirmwareDraftError('新增文件编码后超过单次 16 MiB 请求限制，请减少文件体积。'); return; }
    firmwareSetBusy=true;busy=true;setFirmwareDraftError();updateEnabled();
    try {
      const images = await Promise.all(firmwareDraft.map(async item=>item.id ? {id:item.id} : {filename:item.name,data:toBase64(new Uint8Array(await item.file.arrayBuffer())),...(item.format === 'bin' ? {address:item.address.trim()} : {})}));
      const fields = custom ? {bootAddress} : {bootIndex:Math.max(0,firmwareDraft.findIndex(item=>item.key === firmwareDraftBoot))};
      const payload = {action:'load_set',images,...fields};
      if (new TextEncoder().encode(JSON.stringify(payload)).length > 16 * 1024 * 1024) throw new Error('固件集合超过单次 16 MiB 请求限制，请减少文件体积。');
      const result = await api('/api/command',payload);
      const next = result.state || result;
      if (next.status && next.cpu) renderState(next);
      else await poll();
      serialCutoff=-1;diagnosticCutoff=0;
      $('firmware-set-dialog').close();
      toast(`已烧录 ${images.length} 个镜像，点击“运行”从所选向量启动。`);
    } catch(error) { setFirmwareDraftError(error.message); }
    finally {firmwareSetBusy=false;busy=false;updateEnabled();}
  });

  function prepareFile(file) {
    if (!file) return;
    if (!/\.(hex|bin)$/i.test(file.name)) { toast('请选择 .hex 或 .bin 固件文件。',true); return; }
    if (file.size > 4 * 1024 * 1024) { toast('固件文件超过 4 MB，请检查选择的文件。',true); return; }
    pendingFile = file;
    $('import-filename').textContent = file.name;
    $('import-filesize').textContent = bytesLabel(file.size);
    $('address-field').hidden = !/\.bin$/i.test(file.name);
    $('import-description').textContent = (/\.bin$/i.test(file.name) ? 'BIN 文件不包含装载地址，请确认链接配置。' : 'HEX 文件包含装载地址，内核将检查校验和与地址范围。') + (state?.firmwares?.length > 1 ? '此次导入将替换当前全部镜像；一起烧录请使用“多固件”。' : '');
    $('import-dialog').showModal();
  }

  $('import-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!pendingFile) return;
    const file = pendingFile;
    const loadAddress = $('bin-address').value.trim();
    if (/\.bin$/i.test(file.name) && !/^(0x[0-9a-f]+|\d+)$/i.test(loadAddress)) { toast('请输入有效的装载地址，例如 0x08000000。',true); return; }
    $('import-confirm').disabled = true;
    try {
      const data = toBase64(new Uint8Array(await file.arrayBuffer()));
      const result = await command('load', { filename:file.name, data, address:loadAddress });
      if (result) { $('import-dialog').close(); pendingFile = null; serialCutoff = -1; diagnosticCutoff = 0; toast('固件已载入，等待运行。'); }
    } catch(error) { toast(error.message,true); }
    finally { $('import-confirm').disabled = false; $('firmware-file').value = ''; }
  });

  $('serial-form').addEventListener('submit', async event => {
    event.preventDefault();
    if ($('serial-send').disabled) return;
    if (!channelMapping(channel)) { toast('此通道固定映射待 V1 原理图核验，暂时无法发送。',true); return; }
    const mode = CimcSerialComposer.logMode();
    if (mode !== 'raw') {
      const parameters = state?.serialSettings?.[channel] || state?.serialParameters?.[channel];
      if (mode !== 'text' && parameters?.dataBits === 7) {
        toast('二进制报文需要 8 位数据位，请核对串口参数和固件配置。', true);
        return;
      }
      let bytes;
      try { bytes = CimcSerialComposer.bytes(); }
      catch (error) { toast(error.message, true); return; }
      await command('serial', { channel, data: toBase64(bytes) });
      return;
    }
    const value = $('serial-input').value;
    if (!value) { $('serial-input').focus(); return; }
    let bytes;
    if ($('serial-format').value === 'hex') {
      try { bytes = CimcSerialProtocols.parseHex(value); }
      catch (error) { toast(error.message, true); return; }
    } else bytes = new TextEncoder().encode(value + ($('serial-newline').checked ? '\r\n' : ''));
    if (bytes.length > 65536) { toast('单次消息不能超过 64 KB。',true); return; }
    const result = await command('serial', { channel, data:toBase64(bytes) });
    if (result) { $('serial-input').value = ''; $('serial-input').focus(); }
  });

  $('firmware-open').addEventListener('click', () => $('firmware-file').click());
  $('firmware-file').addEventListener('change',e => prepareFile(e.target.files[0]));
  $('sd-card-open').addEventListener('click', () => $('sd-card-file').click());
  $('sd-card-file').addEventListener('change', event => {
    const input = event.currentTarget;
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    const params = new URLSearchParams({ readOnly: $('sd-card-read-only').checked ? '1' : '0', name: file.name });
    void changeSdCard('正在挂载镜像…', async () => {
      const result = await api(`/api/sd-card?${params}`, file);
      renderState(result.state || result);
    });
  });
  $('sd-card-export').addEventListener('click', () => {
    const link = node('a');
    link.href = API + '/api/sd-card';
    link.download = 'cimc-tf.img';
    document.body.append(link);
    link.click();
    link.remove();
  });
  $('sd-card-eject').addEventListener('click', () => {
    void changeSdCard('正在弹出…', () => command('sd_eject'));
  });
  $('ethernet-cable').addEventListener('change', event => {
    void ethernetCommand('eth_link', { connected: event.currentTarget.checked });
  });
  $('ethernet-open').addEventListener('click', () => {
    activatePanel('ethernet');
    $('ethernet-tab').focus({ preventScroll: true });
    $('console-card').scrollIntoView({ behavior: preferences.motion ? 'auto' : 'smooth', block: 'start' });
  });
  $('ethernet-demo').addEventListener('click', async () => {
    if (await ethernetCommand('eth_demo')) {
      $('ethernet-target').value = '192.168.10.2';
      $('ethernet-port').value = '5000';
      toast('网口示例已载入。点击运行，等待链路就绪。');
    }
  });
  $('ethernet-ping').addEventListener('click', () => sendEthernet('eth_ping'));
  $('ethernet-form').addEventListener('submit', event => {
    event.preventDefault();
    sendEthernet('eth_udp');
  });
  $('run-button').addEventListener('click', () => command(isRunning() ? 'pause' : 'run'));
  $('reset-button').addEventListener('click', async () => { releaseKeys(); if (await command('reset')) { serialCutoff = -1; diagnosticCutoff = 0; toast('固件已复位，用户跳线保持不变。'); } });
  $('step-button').addEventListener('click', () => command('step'));
  $('demo-button').addEventListener('click',loadDemo);
  $('quick-demo').addEventListener('click',loadDemo);
  $('retry-button').addEventListener('click',() => { clearTimeout(pollTimer); void poll(); });
  $('pin-toggle').addEventListener('click',() => { const on = $('pin-toggle').getAttribute('aria-pressed') !== 'true'; $('pin-toggle').setAttribute('aria-pressed',String(on)); $('pin-toggle').classList.toggle('selected',on); $('board-visual').classList.toggle('hide-pins',!on); if (!on) clearPinSelection(); });
  $('board-expand').addEventListener('click',() => { $('board-card').classList.toggle('expanded'); $('board-expand').setAttribute('aria-label',$('board-card').classList.contains('expanded') ? '还原开发板大小' : '放大开发板'); });
  $('oled-capture').addEventListener('click',() => { const a = node('a'); a.href = $('oled-canvas').toDataURL('image/png'); a.download = `oled-${stamp()}.png`; a.click(); toast('OLED 像素截图已保存。'); });
  document.querySelectorAll('[data-panel]').forEach(b => b.addEventListener('click',() => activatePanel(b.dataset.panel)));
  document.querySelectorAll('[data-channel]').forEach(b => b.addEventListener('click',() => { channel = b.dataset.channel; document.querySelectorAll('[data-channel]').forEach(x => x.classList.toggle('active',x === b)); updateEnabled(); updateChannelNote(); renderSerial(true); }));
  $('serial-settings-open').addEventListener('click', openSerialSettings);
  $('serial-settings-mode').addEventListener('change', updateSerialSettingsForm);
  $('serial-baud-rate').addEventListener('change', updateSerialSettingsForm);
  $('serial-settings-form').addEventListener('input', () => setSerialSettingsError(''));
  $('serial-settings-form').addEventListener('submit', applySerialSettings);
  $('serial-settings-dialog').addEventListener('cancel', event => { if (serialSettingsSaving) event.preventDefault(); });
  $('serial-mode').addEventListener('change',async e => {
    const mode = e.target.value;
    if (await command('serial_mode',{mode})) toast(`H6 已选择 ${mode.toUpperCase()}，板载固定连线保持不变。`);
    else e.target.value = state?.serialMode || 'rs485';
  });
  $('adc-slider').addEventListener('input',e=>setAdcInput(Number(e.target.value)));
  $('adc-knob').addEventListener('pointerdown',e=>{
    if ($('adc-knob').getAttribute('aria-disabled') === 'true') return;
    e.preventDefault(); $('adc-knob').focus(); $('adc-knob').setPointerCapture(e.pointerId);
    adcDragging = true; adcDragOrigin = {x:e.clientX,y:e.clientY,voltage:adcPreview};
  });
  $('adc-knob').addEventListener('pointermove',e=>{
    if (adcDragging && adcDragOrigin) setAdcInput(adcDragOrigin.voltage + ((e.clientX-adcDragOrigin.x) - (e.clientY-adcDragOrigin.y)) * .012);
  });
  function endAdcDrag() { adcDragging = false; adcDragOrigin = null; if (state?.adc) renderAdc(state.adc); }
  for (const event of ['pointerup','pointercancel','lostpointercapture']) $('adc-knob').addEventListener(event,endAdcDrag);
  $('adc-knob').addEventListener('keydown',e=>{
    if ($('adc-knob').getAttribute('aria-disabled') === 'true') return;
    const max = Number(state?.adc?.referenceVoltage) || 3.3;
    const values = {ArrowUp:adcPreview+.01,ArrowRight:adcPreview+.01,ArrowDown:adcPreview-.01,ArrowLeft:adcPreview-.01,PageUp:adcPreview+.1,PageDown:adcPreview-.1,Home:0,End:max};
    if (e.key in values) { e.preventDefault(); setAdcInput(values[e.key]); }
  });
  $('serial-format').addEventListener('change',() => { $('serial-input').placeholder = $('serial-format').value === 'hex' ? '输入十六进制字节，例如 48 65 6C 6C 6F…' : '输入消息，按 Enter 发送…'; renderSerial(true); });
  $('serial-send-file').addEventListener('click', () => $('serial-bin-file').click());
  $('serial-bin-file').addEventListener('change', async event => {
    const file = event.target.files[0];
    try {
      if (!file) return;
      if (file.size < 1 || file.size > 131072) throw new Error('V2 升级包须为 1–131072 字节。');
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (await command('serial', { channel: 'rs485', data: toBase64(bytes) })) toast(`${file.name} 已送入 USART1 接收队列，等待固件处理。`);
    } catch (error) { toast(error.message, true); }
    finally { event.target.value = ''; }
  });
  $('v2-send-command').addEventListener('click', async () => {
    const id = Number($('v2-device-id').value), value = parseInt($('v2-command').value, 16);
    if (!Number.isInteger(id) || id < 1 || id > 65535) { toast('设备 ID 须为 1–65535。', true); return; }
    const bytes = [0xA5, 0xB6, id >> 8, id & 255, 1, value >> 8, value & 255, 0, 2];
    const crc = CimcSerialProtocols.crc16(bytes);
    bytes.push(crc >> 8, crc & 255, 0xB6, 0xA5);
    const frame = bytes.map(byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
    await command('serial', { channel: 'rs485', data: toBase64(new TextEncoder().encode(frame)) });
  });

  document.querySelectorAll('[data-nav]').forEach(b => b.addEventListener('click',() => { document.querySelectorAll('[data-nav]').forEach(x => x.classList.toggle('active',x === b)); const target = b.dataset.nav; if (target === 'workbench') $('workbench').scrollIntoView({behavior:'smooth'}); else { activatePanel(target); $('console-card').scrollIntoView({behavior:'smooth',block:'start'}); } }));
  document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click',() => b.closest('dialog')?.close()));
  document.querySelectorAll('dialog').forEach(dialog => dialog.addEventListener('click', e => {
    if (e.target !== dialog) return;
    if (dialog.id === 'firmware-set-dialog' && firmwareSetBusy) return;
    if (dialog.id === 'serial-settings-dialog' && serialSettingsSaving) return;
    const bounds = dialog.getBoundingClientRect();
    if (e.clientX < bounds.left || e.clientX > bounds.right || e.clientY < bounds.top || e.clientY > bounds.bottom) dialog.close();
  }));
  $('help-button').addEventListener('click',() => $('help-dialog').showModal());
  $('exit-app-button').addEventListener('click',async () => {
    if (!state?.engine?.desktopSession || !connected) return;
    busy = true; updateEnabled();
    try {
      await api('/api/session/quit',{instanceId:state.engine.instanceId});
      sessionExited = true; connected = false; clearTimeout(pollTimer);
      $('connection-status').className = 'status-pill';
      $('connection-status').replaceChildren(node('i'),document.createTextNode('应用已退出'));
      $('session-sub').textContent = '可以关闭此页面';
      $('footer-engine').textContent = '本次仿真会话已结束';
      $('oled-live').classList.remove('on');
      $('connection-notice').hidden = false;
      $('connection-notice').querySelector('strong').textContent = '应用已退出';
      $('connection-message').textContent = '可关闭此页面；需要继续时，从应用菜单重新启动 CIMC Studio。';
      $('retry-button').hidden = true;
    } catch(error) { toast(error.message,true); }
    finally { busy = false; updateEnabled(); }
  });
  $('settings-button').addEventListener('click',() => $('settings-dialog').showModal());

  function applySchematicZoom() {
    const image = $('schematic-image'), zoom = $('schematic-zoom').value;
    image.style.width = zoom === 'fit' ? '100%' : `${(image.naturalWidth || 3200) * Number(zoom) / 100}px`;
  }
  function showSchematicPage(page) {
    schematicPage = Math.max(1,Math.min(schematicTitles.length,Number(page) || 1));
    $('schematic-page-select').value = String(schematicPage);
    $('schematic-page-count').textContent = `${schematicPage} / ${schematicTitles.length}`;
    $('schematic-prev').disabled = schematicPage === 1;
    $('schematic-next').disabled = schematicPage === schematicTitles.length;
    const image = $('schematic-image');
    image.hidden = true;
    image.alt = `GD32F470 ${board?.id === 'cimc-v2' ? 'V2.0' : 'V1.0'} 接线图，第 ${schematicPage} 页 ${schematicTitles[schematicPage-1]}`;
    $('schematic-loading').textContent = '正在载入原理图…';
    $('schematic-loading').hidden = false;
    image.src = `assets/schematics/${board?.id === 'cimc-v2' ? 'v2' : 'v1'}-page-${schematicPage}.png`;
    $('schematic-viewport').scrollTo({top:0,left:0,behavior:'instant'});
  }
  $('schematic-image').addEventListener('load',()=>{applySchematicZoom();$('schematic-image').hidden=false;$('schematic-loading').hidden=true;});
  $('schematic-image').addEventListener('error',()=>{$('schematic-loading').textContent='此页暂时无法显示，请打开原始 PDF。';});
  $('schematic-button').addEventListener('click',()=>{
    schematicReturnFocus = document.activeElement;
    releaseKeys();
    $('schematic-dialog').showModal();
    document.body.classList.add('schematic-open');
    $('schematic-button').setAttribute('aria-expanded','true');
    $('schematic-button').classList.add('active');
    showSchematicPage(schematicPage);
    $('schematic-page-select').focus();
  });
  $('schematic-dialog').addEventListener('close',()=>{
    document.body.classList.remove('schematic-open');
    $('schematic-button').setAttribute('aria-expanded','false');
    $('schematic-button').classList.remove('active');
    schematicReturnFocus?.focus({preventScroll:true});
  });
  $('schematic-page-select').addEventListener('change',e=>showSchematicPage(e.target.value));
  $('schematic-prev').addEventListener('click',()=>showSchematicPage(schematicPage-1));
  $('schematic-next').addEventListener('click',()=>showSchematicPage(schematicPage+1));
  $('schematic-zoom').addEventListener('change',()=>{applySchematicZoom();$('schematic-viewport').scrollTo({top:0,left:0,behavior:'instant'});});

  function showInfo(title, eyebrow, content) { $('info-title').textContent=title; $('info-eyebrow').textContent=eyebrow; $('info-content').replaceChildren(...content); $('info-dialog').showModal(); }
  $('about-button').addEventListener('click',() => {
    const settings = node('button', 'button secondary full-width', '软件更新与设置');
    settings.id = 'about-settings-button';
    settings.addEventListener('click', () => { $('info-dialog').close(); $('settings-dialog').showModal(); });
    showInfo('CIMC Studio',document.querySelector('.brand .version').textContent,[node('p','','Windows、Linux 与浏览器共用的嵌入式仿真工作台。'),node('p','','共同烧录 Bootloader 与多个 ARM 应用，从选定向量启动。'),node('p','','外设支持范围请参阅使用说明和运行诊断。CIMC Studio 为独立开发项目，非赛事官方软件。'),settings]);
  });
  $('board-info-button').addEventListener('click',() => {
    const content = [];
    for (const [label,value] of [['板卡',board?.name || 'GD32F470 V1.0'],['资料状态',board?.verified ? '已核验' : board?.id === 'cimc-v2' ? 'V2 五页原理图已核对，代码提供参考跳线' : 'V1 原理图已核对；外设功能为子集'],['可见端点',String(board?.pins?.length || 0)],['线路规则','固定网络只读；仅增删自己的跳线']]) { const row=node('div','info-row');row.append(node('span','',label),node('strong','',value));content.push(row); }
    if (board?.id === 'cimc-v1' && board?.verified === false) content.push(node('p','','连接按 V1.0 原理图核对。视图表示接线拓扑，不表示 PCB 物理位置。ADC 旋钮固定接 PC0；SPI Flash 固定接 PB12–PB15。被板载外设占用的引脚已锁定，用户只能从空闲 GPIO 给 LED/KEY 添加跳线。'));
    if (board?.notes?.length) content.push(node('p','',Array.isArray(board.notes) ? board.notes.join('\n') : board.notes));
    showInfo('开发板信息','BOARD PROFILE',content);
  });

  $('save-project').addEventListener('click',async () => { try { const result=await api('/api/project');saveFile(`cimc-project-${stamp()}.json`,JSON.stringify(result.project||result,null,2));toast('固件、启动设置与接线工程已保存。'); } catch(error) { toast(error.message,true); } });
  $('timer-detail-select').addEventListener('change', renderTimers);
  $('timer-demo-button').addEventListener('click', async () => {
    busy = true; updateEnabled();
    const result = await command('timer_demo');
    busy = false; updateEnabled();
    if (result) {
      serialCutoff = -1; diagnosticCutoff = 0;
      document.querySelector('[data-channel="ch340"]').click();
      renderTimers();
      toast('定时器验证固件与 LED、CH340 参考接线已载入，点击运行。');
    }
  });
  $('import-project').addEventListener('click',() => $('project-file').click());
  $('project-file').addEventListener('change',async e => { const file=e.target.files[0];if(!file)return;try { const project=JSON.parse(await file.text());if(await command('project_load',{project})){serialCutoff=-1;diagnosticCutoff=0;toast(project.version >= 3 ? '固件与接线工程已恢复。' : '旧版接线工程已恢复。');} }catch(error){toast(`无法打开工程文件：${error.message}`,true);}finally{e.target.value='';} });
  $('export-button').addEventListener('click', () => {
    if (activePanel === 'ethernet') {
      saveFile(`cimc-ethernet-${stamp()}.json`, JSON.stringify(state?.ethernet ?? {}, null, 2));
      return;
    }
    if (activePanel === 'timers') {
      saveFile(`cimc-timers-${stamp()}.json`, JSON.stringify({clock:state?.clock,timers:state?.timers,systick:state?.systick,watchdogs:state?.watchdogs}, null, 2));
      return;
    }
    if (activePanel === 'wires') { $('save-project').click(); return; }
    if (activePanel === 'diagnostics') {
      saveFile(`cimc-diagnostics-${stamp()}.json`, JSON.stringify(state?.diagnostics || [], null, 2));
      return;
    }
    const structured = $('serial-protocol').value !== 'raw';
    const rows = terminalRows(structured ? serialEntries() : state?.serial || [], true);
    const lines = rows.map(e => {
      const content = e.summary ? `${e.hex} · ${e.summary}` : e.text ?? e.hex ?? '';
      return `[${logTime(e.time)}] [${e.channel}] [${e.direction}] ${content}`;
    });
    saveFile(`cimc-serial-${stamp()}.txt`, lines.join('\n'), 'text/plain;charset=utf-8');
    toast('串口日志已导出。');
  });
  $('clear-button').addEventListener('click', () => {
    if (activePanel === 'ethernet') { void ethernetCommand('eth_clear'); return; }
    if (activePanel === 'wires') { toast('请使用每条跳线旁的删除按钮，避免误删接线。'); return; }
    if (activePanel === 'diagnostics') {
      diagnosticCutoff = (state?.diagnostics || []).length;
      renderDiagnostics(true);
      return;
    }
    serialCutoff = Math.max(-1, ...(state?.serial || []).map((e, i) => Number(e.id) || i));
    renderSerial(true);
    toast('已清空当前日志显示。');
  });

  function applyPreferences() {
    document.body.classList.toggle('show-pin-labels', preferences.labels);
    document.body.classList.toggle('reduce-motion', preferences.motion);
    document.documentElement.dataset.themeColor = preferences.themeColor;
    $('setting-labels').checked = preferences.labels;
    $('setting-motion').checked = preferences.motion;
    $('setting-shortcuts').checked = preferences.shortcuts;
    $('setting-updates').checked = preferences.autoUpdates;
    for (const input of document.querySelectorAll('input[name="theme-color"]')) input.checked = input.value === preferences.themeColor;
    try { localStorage.setItem('cimc.studio.preferences', JSON.stringify(preferences)); } catch {}
  }
  for (const input of document.querySelectorAll('input[name="theme-color"]')) {
    input.addEventListener('change', event => {
      if (!event.target.checked) return;
      const color = event.target.value;
      themeUserChanged = true;
      preferences.themeColor = color;
      applyPreferences();
      themeSaveQueue = themeSaveQueue.then(() => api('/api/preferences', { themeColor: color })).catch(error => {
        if (preferences.themeColor === color) toast(`主题颜色已保存在此浏览器，同步失败：${error.message}`, true);
      });
    });
  }
  for(const [id,key] of [['setting-labels','labels'],['setting-motion','motion'],['setting-shortcuts','shortcuts'],['setting-updates','autoUpdates']])$(id).addEventListener('change',e=>{preferences[key]=e.target.checked;applyPreferences();if(key==='autoUpdates'&&e.target.checked)void checkUpdates(false);});

  function updateLink(url) {
    try { const target = new URL(url); return target.origin === 'https://github.com' && target.pathname.startsWith('/Epiphany-Lucky/cimc-simulator/releases/') && !target.username && !target.password ? target.href : null; }
    catch { return null; }
  }
  async function checkUpdates(manual) {
    if (checkingUpdate || sessionExited) return;
    checkingUpdate = true; lastUpdateAttempt = Date.now();
    $('check-updates').disabled = true;
    $('update-status').textContent = '正在检查更新…';
    try {
      const result = await api('/api/updates' + (manual ? '?force=1' : ''));
      if (sessionExited) return;
      updateMetadata = result;
      updateToken = result.updater?.token || updateToken;
      $('update-current').textContent = `当前版本 ${result.currentVersion}`;
      $('update-status').textContent = result.message;
      const release = updateLink(result.releaseUrl);
      const available = result.status === 'ok' && result.available && !!release;
      $('settings-button').classList.toggle('has-update', available);
      $('about-button').classList.toggle('has-update', available);
      $('about-button').setAttribute('aria-label', available ? '关于 CIMC Studio，有新版本可用' : '关于 CIMC Studio');
      $('settings-button').setAttribute('aria-label', available ? '设置，有新版本可用' : '设置');
      $('update-downloads').replaceChildren();
      $('update-downloads').hidden = !available;
      $('update-actions').hidden = !available;
      if (available) {
        $('download-update').disabled = false;
        $('update-install-status').textContent = result.updater?.message || '';
        void pollUpdateDownload();
      }
      if (available) {
        const choices = result.platform === 'windows'
          ? [['Windows 安装包', result.assets?.windowsInstaller], ['HTML 版', result.assets?.html]]
          : [['Ubuntu / Debian 安装包', result.assets?.linuxDeb], ['Linux 便携包', result.assets?.linuxPortable]];
        choices.push(['查看更新说明', release]);
        for (const [label, value] of choices) {
          const url = updateLink(value); if (!url) continue;
          const link = node('a', 'update-link', label); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer';
          $('update-downloads').append(link);
        }
        if (notifiedVersion !== result.latestVersion) {
          notifiedVersion = result.latestVersion;
          toast(`CIMC Studio ${result.latestVersion} 已发布，可在“设置”中下载更新。`);
        }
      }
    } catch {
      $('update-status').textContent = '暂时无法检查更新，请检查网络后重试。仿真可继续使用。';
    } finally {
      checkingUpdate = false; $('check-updates').disabled = sessionExited;
    }
  }
  $('check-updates').addEventListener('click', () => void checkUpdates(true));
  function renderUpdateDownload(result) {
    updateToken = result.token || updateToken;
    const downloading = result.status === 'downloading', ready = result.status === 'ready';
    $('update-progress').value = result.percent || 0;
    $('update-progress').hidden = result.status === 'idle';
    $('update-install-status').textContent = downloading
      ? `正在下载 ${bytesLabel(result.receivedBytes || 0)} / ${bytesLabel(result.totalBytes || 0)} · ${result.percent || 0}%`
      : result.message || '';
    $('download-update').disabled = downloading || ready || result.status === 'installing';
    $('download-update').textContent = result.status === 'error' ? '重新下载' : '下载更新';
    $('install-update').hidden = !ready;
    $('install-update').textContent = result.canInstall ? '安装并重启' : '打开已校验文件夹';
    $('install-update').dataset.install = String(!!result.canInstall);
    if (ready && result.filePath) $('update-install-status').textContent += `\n${result.filePath}`;
    if (result.willExit) {
      sessionExited = true;
      clearTimeout(pollTimer); clearTimeout(updatePollTimer);
      $('update-install-status').textContent = '正在退出当前应用并安装更新。安装完成后将重新启动。';
    }
  }
  async function pollUpdateDownload() {
    clearTimeout(updatePollTimer);
    if (sessionExited) return;
    try {
      const result = await api('/api/updates/status');
      renderUpdateDownload(result);
      if (result.status === 'downloading') updatePollTimer = setTimeout(pollUpdateDownload, 500);
    } catch (error) { $('update-install-status').textContent = error.message; }
  }
  $('download-update').addEventListener('click', async () => {
    if (!updateMetadata?.latestVersion || !updateToken) return;
    $('download-update').disabled = true;
    try {
      renderUpdateDownload(await api('/api/updates/download', { token: updateToken, version: updateMetadata.latestVersion }));
      void pollUpdateDownload();
    } catch (error) { $('download-update').disabled = false; $('update-install-status').textContent = error.message; }
  });
  $('update-save-project').addEventListener('click', () => $('save-project').click());
  $('install-update').addEventListener('click', async () => {
    const install = $('install-update').dataset.install === 'true';
    if (install && !confirm('安装将退出当前仿真会话。请先保存工程。现在安装并重新启动？')) return;
    $('install-update').disabled = true;
    try { renderUpdateDownload(await api(install ? '/api/updates/install' : '/api/updates/open', { token: updateToken })); }
    catch (error) { $('update-install-status').textContent = error.message; }
    finally { $('install-update').disabled = false; }
  });
  function periodicUpdate() { if (preferences.autoUpdates && connected && !document.hidden && Date.now() - lastUpdateAttempt >= 6 * 60 * 60 * 1000) void checkUpdates(false); }
  setInterval(periodicUpdate, 60 * 1000);
  document.addEventListener('visibilitychange', periodicUpdate);
  function editing(){return ['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName)||document.activeElement?.getAttribute('role')==='slider'||document.querySelector('dialog[open]');}
  window.addEventListener('keydown',e=>{if(document.querySelector('dialog[open]')){if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='o')e.preventDefault();return;}if(e.key==='Escape'){clearPinSelection();$('board-card').classList.remove('expanded');}if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='o'){e.preventDefault();$('firmware-file').click();return;}if(editing())return;if(e.code==='Space'&&document.activeElement?.tagName!=='BUTTON'){e.preventDefault();if(!e.repeat&&!$('run-button').disabled)$('run-button').click();}if(preferences.shortcuts&&/^[1-6]$/.test(e.key)&&!e.repeat){e.preventDefault();void pressKey(Number(e.key)-1,true);}});
  window.addEventListener('keyup', e => {
    if (/^[1-6]$/.test(e.key)) void pressKey(Number(e.key)-1, false);
  });
  window.addEventListener('blur',releaseKeys);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)releaseKeys();});

  let dragDepth=0;
  document.addEventListener('dragenter',e=>{if(e.dataTransfer?.types.includes('Files')){e.preventDefault();dragDepth++;$('drop-cover').classList.add('active');}});
  document.addEventListener('dragover',e=>{if(e.dataTransfer?.types.includes('Files'))e.preventDefault();});
  document.addEventListener('dragleave',e=>{if(e.dataTransfer?.types.includes('Files')){dragDepth=Math.max(0,dragDepth-1);if(!dragDepth)$('drop-cover').classList.remove('active');}});
  document.addEventListener('drop',e=>{e.preventDefault();dragDepth=0;$('drop-cover').classList.remove('active');const files=e.dataTransfer?.files;if(!files?.length)return;if($('firmware-set-dialog').open){addFirmwareFiles(files);return;}if(document.querySelector('dialog[open]'))return;if(files.length>1){openFirmwareSet();addFirmwareFiles(files);}else prepareFile(files[0]);});

  CimcSerialComposer.init(() => {
    $('v2-protocol').hidden = board?.id !== 'cimc-v2' || $('serial-protocol').value !== 'raw';
    renderSerial(true);
  });
  buildHardwareControls(6,6);applyPreferences();updateEnabled();renderWires([]);renderDiagnostics(true);
  fetch('board-v1.json').then(r=>r.ok?r.json():Promise.reject()).then(setBoard).catch(()=>{});
  void poll();
})();
