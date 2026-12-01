"""Run the original ARMCC5 firmware through GD32F470 ENET MMIO and IRQ61."""

from hashlib import sha256
from pathlib import Path
import struct
import sys
import unittest


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'engine'))
from simulator import Simulator
from ethernet_peer import PROBE_TIMEOUT


GUEST_IP = '192.168.10.2'
GUEST_MAC = bytes.fromhex('020000000002')
MAILBOX = struct.Struct('<9I')
READY_LINK_UP = (0x454E4554, 0x0007C0F1, 0, 1)


def checksum(data):
    if len(data) % 2:
        data += b'\x00'
    total = sum(int.from_bytes(data[index:index + 2], 'big') for index in range(0, len(data), 2))
    while total > 0xFFFF:
        total = (total >> 16) + (total & 0xFFFF)
    return total ^ 0xFFFF


class EthernetFirmwareTests(unittest.TestCase):
    def setUp(self):
        self.sim = Simulator(ROOT)
        self.sim.close()
        loaded = self.command('eth_demo')
        raw = (ROOT / 'firmware' / 'ethernet_probe.hex').read_bytes()
        self.assertEqual(loaded['firmware']['sha256'], sha256(raw).hexdigest())
        self.assertEqual(loaded['board']['id'], 'cimc-v2')
        self.run_cpu(7000)
        self.assertEqual(self.mailbox(), READY_LINK_UP + (0, 0, 0, 0, 0))
        self.assertEqual(self.sim.hclk_frequency(), 25_000_000)

    def command(self, action, **values):
        return self.sim.command({'action': action, **values})

    def mailbox(self):
        return MAILBOX.unpack(self.sim.uc.mem_read(0x2001F000, MAILBOX.size))

    def run_cpu(self, instructions=5000):
        self.assertEqual(self.sim.run_chunk(instructions), instructions, self.sim.diagnostics)
        self.assertNotEqual(self.sim.status, 'faulted', self.sim.diagnostics)
        self.assertFalse([item for item in self.sim.diagnostics if item['level'] == 'error'])

    def probe(self, kind, **values):
        state = self.command('eth_' + kind, ip=GUEST_IP, **values)['ethernet']
        self.assertEqual(state['results'][-1]['status'], 'pending')
        self.run_cpu(40000 if kind == 'udp' else 5000)
        state = self.sim.state()['ethernet']
        result = state['results'][-1]
        self.assertEqual(result['status'], 'replied', state['results'])
        return result, state

    def test_arp_ping_udp_hardware_path(self):
        _, state = self.probe('ping')
        request, arp_reply, icmp_request, icmp_reply = [
            bytes.fromhex(frame['hex']) for frame in state['frames']
        ]
        self.assertEqual(request[:6], b'\xff' * 6)
        self.assertEqual(arp_reply[:12], request[6:12] + GUEST_MAC)
        self.assertEqual(arp_reply[12:14], b'\x08\x06')
        self.assertEqual(arp_reply[20:22], b'\x00\x02')
        self.assertEqual(arp_reply[22:32], GUEST_MAC + bytes((192, 168, 10, 2)))
        self.assertEqual(icmp_request[34:36], b'\x08\x00')
        self.assertEqual(icmp_reply[34:36], b'\x00\x00')
        end = 14 + int.from_bytes(icmp_reply[16:18], 'big')
        self.assertEqual(icmp_reply[38:end], icmp_request[38:end])
        self.assertEqual(checksum(icmp_reply[14:34]), 0)
        self.assertEqual(checksum(icmp_reply[34:end]), 0)
        self.assertEqual(self.mailbox(), READY_LINK_UP + (2, 2, 1, 1, 0))

        for index, text in enumerate(('A\0以太网🌐', '', 'Z' * 1472), start=1):
            with self.subTest(bytes=len(text.encode('utf-8'))):
                result, state = self.probe('udp', port=5000, payload=text)
                self.assertEqual(result['payload'].encode('utf-8'), text.encode('utf-8'))
                reply = state['frames'][-1]
                self.assertEqual(reply['direction'], 'tx')
                self.assertEqual(reply['length'], max(60, 42 + len(text.encode('utf-8'))))
                if reply['length'] <= 128:
                    frame = bytes.fromhex(reply['hex'])
                    length = struct.unpack_from('!H', frame, 38)[0]
                    pseudo = frame[26:34] + struct.pack('!BBH', 0, 17, length)
                    self.assertNotEqual(frame[40:42], b'\x00\x00')
                    self.assertEqual(checksum(pseudo + frame[34:34 + length]), 0)
                self.assertEqual(self.mailbox(), READY_LINK_UP + (2 + index, 2 + index, 1, 1, index))
                self.assertEqual(state['framesTx'], 2 + index)
                self.assertEqual(state['framesRx'], 2 + index)

    def test_missing_arp_reply_expires_after_virtual_time(self):
        address = '192.168.10.254'
        pending = self.command('eth_ping', ip=address)['ethernet']['results'][-1]
        self.assertEqual(pending['status'], 'pending')
        ticks = PROBE_TIMEOUT * self.sim.hclk_frequency()
        self.sim.timing_ticks += ticks - 1
        self.assertEqual(self.sim.ethernet_peer.state()['results'][-1]['status'], 'pending')
        self.sim.timing_ticks += 1
        self.assertEqual(self.sim.ethernet_peer.state()['results'][-1]['status'], 'timeout')

    def test_firmware_drops_invalid_network_data_and_rearms(self):
        _, state = self.probe('udp', port=5000, payload='datagram')
        packet = bytes.fromhex(state['frames'][-2]['hex'])
        baseline = self.mailbox()
        invalid_ip_checksum = bytearray(packet)
        invalid_ip_checksum[24] ^= 1
        invalid_udp_checksum = bytearray(packet)
        invalid_udp_checksum[42] ^= 1
        invalid_udp_length = bytearray(packet)
        struct.pack_into('!HH', invalid_udp_length, 38, 7, 0)
        fragmented_ipv4 = bytearray(packet)
        struct.pack_into('!H', fragmented_ipv4, 20, 0x2000)
        struct.pack_into('!H', fragmented_ipv4, 24, 0)
        struct.pack_into('!H', fragmented_ipv4, 24, checksum(bytes(fragmented_ipv4[14:34])))

        for index, malformed in enumerate(
            (invalid_ip_checksum, invalid_udp_checksum, invalid_udp_length, fragmented_ipv4), start=1
        ):
            with self.subTest(packet=index):
                self.assertTrue(self.sim.ethernet.receive(bytes(malformed)))
                self.run_cpu()
                current = self.mailbox()
                self.assertEqual(current[4], baseline[4] + index)
                self.assertEqual(current[5:], baseline[5:])
                self.assertEqual(self.sim.state()['ethernet']['framesTx'], state['framesTx'])
        self.probe('udp', port=5000, payload='valid after malformed data')
        self.assertEqual(self.mailbox()[8], baseline[8] + 1)

    def test_link_changes_are_read_by_firmware(self):
        state = self.command('eth_link', connected=False)['ethernet']
        self.assertFalse(state['linkUp'])
        self.run_cpu()
        self.assertEqual(self.mailbox()[3], 0)
        with self.assertRaises(ValueError):
            self.command('eth_ping', ip=GUEST_IP)
        state = self.command('eth_link', connected=True)['ethernet']
        self.assertTrue(state['linkUp'])
        self.run_cpu()
        self.assertEqual(self.mailbox()[3], 1)
        self.probe('ping')
        self.assertEqual(self.mailbox(), READY_LINK_UP + (2, 2, 1, 1, 0))


if __name__ == '__main__':
    unittest.main()
