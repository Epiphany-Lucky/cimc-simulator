"""Check serial request templates through the workbench and real demo UART."""
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright
from browser_waits import wait_for_api_state, wait_for_terminal_text

ROOT = Path(__file__).resolve().parents[1]


def check(page, url):
    page.goto(url)
    expect(page.locator('#board-select')).to_be_enabled()
    if page.locator('#board-select').input_value() != 'cimc-v1':
        page.once('dialog', lambda dialog: dialog.accept())
        page.locator('#board-select').select_option('cimc-v1')
        expect(page.locator('#v2-protocol')).to_be_hidden()
    page.locator('#demo-button').click()
    expect(page.locator('#wire-count')).to_have_text('12')
    page.locator('#run-button').click()
    wait_for_terminal_text(page, 'OLED READY')
    protocol = page.locator('#serial-protocol')
    frame = page.locator('#serial-protocol-frame')
    custom = page.locator('#serial-custom-function')
    values = page.locator('#serial-custom-values')
    send = page.locator('#serial-send')
    expect(protocol).to_have_value('raw')
    page.locator('#serial-input').fill('draft')

    def verify_uart(payload):
        before = page.request.get(url + '/api/state').json()['serial']
        last_id = max((entry['id'] for entry in before), default=0)
        send.click()

        def received(snapshot):
            recent = [e for e in snapshot['serial'] if e['id'] > last_id and e['channel'] == 'ch340']
            host = [bytes.fromhex(e['hex']) for e in recent if e['direction'] == 'rx']
            uart = b''.join(bytes.fromhex(e['hex']) for e in recent if e['direction'] == 'tx')
            if host != [payload]:
                return False
            position = 0
            for byte in payload:
                ack = b'ACK ' + bytes([byte]) + b'\r\n'
                offset = uart.find(ack, position)
                if offset < 0:
                    return False
                position = offset + len(ack)
            return True

        wait_for_api_state(page, url, received, description='ARM byte ACK for ' + payload.hex())

    protocol.select_option('custom')
    expect(page.locator('#serial-input')).to_be_hidden()
    request = bytes.fromhex('AA55FFFF41000C01EE1F55AA')
    expect(frame).to_have_text(request.hex(' ').upper())
    verify_uart(request)
    expect(page.locator('#terminal')).to_contain_text('CRC16 正确')
    custom.select_option('01')
    expect(frame).to_have_text('AA 55 FF FF 01 00 0E 01 00 23 DD C6 55 AA')
    custom.select_option('03')
    values.fill('0x688C3BE4')
    expect(frame).to_have_text('AA 55 00 01 03 00 10 01 68 8C 3B E4 33 53 55 AA')
    custom.select_option('04')
    expect(frame).to_have_text(bytes.fromhex('AA550001040018013FC0000041B2666642C76666628055AA').hex(' ').upper())
    values.fill('1, NaN, 2')
    expect(frame).to_have_attribute('data-error', 'true')
    before = page.request.get(url + '/api/state').json()['serial']
    send.click()
    expect(page.locator('#toast')).to_contain_text('浮点数')
    after = page.request.get(url + '/api/state').json()['serial']
    assert [e for e in before if e['direction'] == 'rx'] == [e for e in after if e['direction'] == 'rx']
    custom.select_option('10')
    expect(frame).to_have_text('AA 55 00 01 10 00 0E 01 00 03 8F 94 55 AA')
    custom.select_option('raw')
    page.locator('#serial-custom-code').fill('20')
    values.fill('00 0A AA 55')
    expect(frame).to_contain_text('AA 55 00 01 20 00 10 01 00 0A AA 55')
    page.locator('#serial-custom-mode').select_option('text')
    expect(frame).to_have_text('command:deviceID_read')
    page.locator('#serial-custom-crlf').check()
    custom.select_option('44')
    verify_uart(b'command:get_ratio\r\n')

    protocol.select_option('modbus')
    request = bytes.fromhex('010300000001840A')
    expect(frame).to_have_text(request.hex(' ').upper())
    verify_uart(request)
    expect(page.locator('#terminal')).to_contain_text('读保持寄存器')
    with page.expect_download() as download:
        page.locator('#export-button').click()
    exported = Path(download.value.path()).read_text(encoding='utf-8')
    assert '01 03 00 00 00 01 84 0A' in exported and 'CRC16 正确' in exported
    page.locator('#serial-modbus-unit').fill('0')
    expect(frame).to_have_attribute('data-error', 'true')
    page.locator('#serial-modbus-function').select_option('10')
    expect(frame).to_contain_text('00 10 00 00 00 02 04 00 01 00 02')
    page.locator('#serial-modbus-address').fill('65535')
    expect(frame).to_have_attribute('data-error', 'true')
    page.locator('#serial-modbus-address').fill('0')
    page.locator('#serial-modbus-values').fill(','.join(['65535'] * 123))
    expect(frame).to_have_attribute('data-error', 'false')
    for width in (390, 1280):
        page.set_viewport_size({'width': width, 'height': 850})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
        assert page.locator('#serial-form').evaluate('form => form.scrollWidth <= form.clientWidth + 1')
    page.locator('#serial-modbus-function').select_option('03')
    page.locator('#serial-modbus-unit').fill('1')
    expect(page.locator('#toast')).not_to_have_class('toast visible', timeout=8000)
    page.locator('#panel-serial').screenshot(path=str(ROOT / 'artifacts/serial-protocol-terminal.png'))
    protocol.select_option('raw')
    expect(page.locator('#serial-input')).to_have_value('draft')
    page.locator('#run-button').click()
    expect(page.locator('#connection-status')).to_contain_text('已暂停')


def main(url):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, channel='msedge' if sys.platform == 'win32' else None)
        try:
            page = browser.new_page(viewport={'width': 1440, 'height': 900})
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.route('**/api/updates**', lambda route: route.abort())
            check(page, url)
            assert not errors, errors
        finally:
            browser.close()
    print('PASS: custom binary and text, Modbus RTU, validation, binary export, ARM UART, narrow layout')


if __name__ == '__main__':
    main(sys.argv[1].rstrip('/'))
