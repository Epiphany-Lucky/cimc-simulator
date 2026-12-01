"""Exercise V2 virtual Ethernet from the workbench with the packaged Keil probe."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright


FIRMWARE = Path(__file__).resolve().parents[1] / 'firmware' / 'ethernet_probe.hex'
PAYLOAD = 'Hello，网口\n第二行'


def state(page, url):
    response = page.request.get(url + '/api/state')
    assert response.ok, response.text()
    snapshot = response.json()
    assert snapshot['status'] != 'faulted', snapshot['diagnostics']
    return snapshot


def select_board(page, value):
    def confirm_switch(dialog):
        assert '切换板卡' in dialog.message
        dialog.accept()

    page.on('dialog', confirm_switch)
    try:
        page.locator('#board-select').select_option(value)
    finally:
        page.remove_listener('dialog', confirm_switch)


def udp_payload(frame):
    raw = bytes.fromhex(frame['hex'])
    if len(raw) < 42 or raw[12:14] != b'\x08\x00' or raw[23] != 17:
        return None
    udp = 14 + (raw[14] & 15) * 4
    size = int.from_bytes(raw[udp + 4:udp + 6], 'big')
    return raw[udp + 8:udp + size]


def exercise(page, url, screenshot=None, *, mobile=True, download=True):
    board = page.locator('#board-select')
    card = page.locator('#ethernet-card')
    expect(board).to_be_enabled()
    select_board(page, 'cimc-v1')
    expect(card).to_be_hidden()
    expect(page.locator('#ethernet-tab')).to_be_hidden()
    assert not state(page, url)['ethernet']

    select_board(page, 'cimc-v2')
    expect(card).to_be_visible()
    expect(card.locator('#ethernet-peer-ip')).to_have_text('192.168.10.1')
    card.get_by_role('button', name='打开网口测试').click()
    panel = page.get_by_role('tabpanel', name='网口')
    expect(panel).to_be_visible()
    ping = panel.get_by_role('button', name='Ping', exact=True)
    send = panel.get_by_role('button', name='发送 UDP')
    expect(ping).to_be_disabled()
    expect(send).to_be_disabled()

    panel.get_by_role('button', name='载入网口示例').click()
    expect(page.locator('#run-button')).to_be_enabled()
    assert state(page, url)['firmware']['sha256'] == sha256(FIRMWARE.read_bytes()).hexdigest()
    cable = card.get_by_role('checkbox', name='虚拟网线')
    cable.check()
    page.locator('#run-button').click()
    expect(card.get_by_role('status')).to_have_text('链路已连接', timeout=30000)
    expect(ping).to_be_enabled()
    expect(send).to_be_enabled()

    replies = panel.locator('.ethernet-result[data-status="replied"]')
    ping.click()
    expect(replies.filter(has_text='Ping')).to_contain_text('192.168.10.2', timeout=20000)
    panel.get_by_role('textbox', name='UDP 数据').fill(PAYLOAD)
    send.click()
    udp = replies.filter(has_text='UDP · 192.168.10.2:5000')
    expect(udp.locator('code')).to_have_text(PAYLOAD, timeout=20000)
    network = state(page, url)['ethernet']
    assert network['linkUp'] and network['framesRx'] > 0 and network['framesTx'] > 0
    assert {frame['direction'] for frame in network['frames']
            if udp_payload(frame) == PAYLOAD.encode('utf-8')} == {'tx', 'rx'}

    frames = panel.locator('.ethernet-frame')
    expect(frames.first).to_be_visible()
    frames.first.locator('summary').click()
    expect(frames.first.locator('pre')).to_be_visible()
    if download:
        with page.expect_download() as pending:
            page.get_by_role('button', name='导出当前面板内容').click()
        downloaded = json.loads(Path(pending.value.path()).read_text(encoding='utf-8'))
        assert downloaded['peerIp'] == network['peerIp']
        assert any(row['kind'] == 'udp' and row.get('payload') == PAYLOAD for row in downloaded['results'])

    if mobile:
        page.set_viewport_size({'width': 390, 'height': 844})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        bounds = panel.bounding_box()
        assert bounds and bounds['x'] >= 0 and bounds['x'] + bounds['width'] <= 390
    if screenshot:
        expect(page.locator('#toast')).not_to_have_class('toast visible', timeout=8000)
        panel.screenshot(path=screenshot)

    cable.uncheck()
    expect(card.get_by_role('status')).to_have_text('虚拟网线已断开')
    expect(ping).to_be_disabled()
    expect(send).to_be_disabled()
    assert not state(page, url)['ethernet']['linkUp']
    cable.check()
    expect(card.get_by_role('status')).to_have_text('链路已连接', timeout=20000)

    panel.get_by_role('textbox', name='板端 IPv4 地址').fill('192.168.10.3')
    ping.click()
    expect(panel.locator('.ethernet-result[data-status="timeout"]')).to_contain_text('192.168.10.3', timeout=20000)

    page.get_by_role('button', name='清空当前面板显示').click()
    expect(panel.locator('#ethernet-frames')).to_have_text('等待以太网帧')
    expect(panel.locator('#ethernet-results')).to_be_hidden()
    cleared = state(page, url)['ethernet']
    assert cleared['framesRx'] >= network['framesRx'] and cleared['framesTx'] >= network['framesTx']
    select_board(page, 'cimc-v1')
    expect(panel).to_be_hidden()
    expect(page.get_by_role('tabpanel').first).to_be_visible()
    return network


def check(url, screenshot=None):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel='msedge' if sys.platform == 'win32' else None, headless=True)
        try:
            page = browser.new_page(viewport={'width': 1440, 'height': 1000}, accept_downloads=True)
            page.add_init_script("localStorage.setItem('cimc.studio.preferences',JSON.stringify({autoUpdates:false,motion:true}));")
            errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(url, wait_until='domcontentloaded')
            network = exercise(page, url, screenshot)
            assert not errors, errors
        finally:
            browser.close()
    print('PASS: V2 Keil Ethernet Ping, UTF-8 UDP echo, real frames, cable, timeout, export, clear and mobile')
    return network


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('url', help='URL of an isolated local CIMC Studio engine')
    parser.add_argument('--screenshot', type=Path)
    args = parser.parse_args()
    check(args.url.rstrip('/'), args.screenshot)
