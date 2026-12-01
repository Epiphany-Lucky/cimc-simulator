"""One local IPv4 peer on the simulated Ethernet cable."""

from collections import deque
from dataclasses import dataclass
from ipaddress import IPv4Address, IPv4Network
import struct


PEER_IP = IPv4Address('192.168.10.1')
NETWORK = IPv4Network('192.168.10.0/24')
PEER_MAC = bytes.fromhex('02 43 49 4D 43 01')
BROADCAST = b'\xff' * 6
ICMP_ID = 0x4349
ARP = struct.Struct('!HHBBH6s4s6s4s')
PROBE_TIMEOUT = 5


def checksum(data):
    if len(data) & 1:
        data += b'\0'
    value = sum(word for word, in struct.iter_unpack('!H', data))
    while value >> 16:
        value = (value & 0xFFFF) + (value >> 16)
    return value ^ 0xFFFF


@dataclass
class Probe:
    id: int
    kind: str
    ip: IPv4Address
    started_ticks: int
    clock_hz: int
    port: int | None = None
    data: bytes = b''
    sent: bool = False

    @property
    def token(self):
        return self.id % 16384


class EthernetPeer:
    def __init__(self, sim):
        self.sim = sim
        self.connected = True
        self.sequence = 0
        self.reset()

    def reset(self):
        self.addresses = {}
        self.pending = {}
        self.frames = deque(maxlen=32)
        self.results = {}
        self.frames_tx = self.frames_rx = 0

    def set_connected(self, connected):
        if type(connected) is not bool:
            raise ValueError('虚拟网线状态必须是布尔值')
        if connected == self.connected:
            return
        self.connected = connected
        self.sim.ethernet.link_changed()
        self.addresses.clear()
        if not connected:
            for probe in tuple(self.pending.values()):
                self._finish(probe, 'cancelled', '虚拟网线已断开')

    def clear(self):
        self.frames.clear()
        self.results = {key: self.results[key] for key in self.pending}

    def _next_id(self):
        self.sequence += 1
        return self.sequence

    def _expire(self):
        for probe in tuple(self.pending.values()):
            if self.sim.timing_ticks - probe.started_ticks >= PROBE_TIMEOUT * probe.clock_hz:
                message = '等待固件回包超时' if probe.sent else '等待目标的 ARP 应答超时'
                self._finish(probe, 'timeout', message)

    def _finish(self, probe, status, message, data=None):
        self.pending.pop(probe.id, None)
        result = self.results[probe.id]
        result.update(status=status, message=message)
        if status == 'replied':
            result['elapsedMs'] = round(1000 * (self.sim.timing_ticks - probe.started_ticks) / probe.clock_hz)
            if data is not None:
                result['payload'] = data.decode('utf-8', errors='replace')

    def probe(self, kind, address, port=None, payload=''):
        if not isinstance(address, str):
            raise ValueError('请输入目标 IPv4 地址')
        try:
            ip = IPv4Address(address)
        except ValueError:
            raise ValueError('目标 IPv4 地址无效') from None
        if ip not in NETWORK or ip in (PEER_IP, NETWORK.network_address, NETWORK.broadcast_address):
            raise ValueError('目标须为虚拟网段 192.168.10.2～192.168.10.254 中的板卡地址')
        data = b''
        if kind == 'udp':
            if type(port) is not int or not 1 <= port <= 65535:
                raise ValueError('UDP 端口须为 1～65535')
            if not isinstance(payload, str):
                raise ValueError('UDP 数据须为文本')
            data = payload.encode('utf-8')
            if len(data) > 1472:
                raise ValueError('UDP 数据最多 1472 个 UTF-8 字节')
        if not self.sim.ethernet.link_up():
            raise ValueError('网口链路未建立，请接通虚拟网线并运行网口固件')
        self._expire()
        if len(self.pending) >= 16:
            raise ValueError('待回复的网络请求已满')
        if len(self.results) == 32:
            finished = next(key for key in self.results if key not in self.pending)
            del self.results[finished]
        # Firmware and the local peer share simulated time. Rendering or a slow
        # host must not expire a request while the virtual board has not run.
        probe = Probe(self._next_id(), kind, ip, self.sim.timing_ticks, self.sim.hclk_frequency(), port, data)
        self.pending[probe.id] = probe
        self.results[probe.id] = {'id': probe.id, 'kind': kind, 'ip': str(ip), 'port': port,
                                  'status': 'pending', 'message': '等待固件回包'}
        if ip in self.addresses:
            self._send_probe(probe, self.addresses[ip])
        else:
            self.results[probe.id]['message'] = '等待目标的 ARP 应答'
            self._send_arp(1, BROADCAST, ip, b'\0' * 6)

    def _record(self, direction, frame, summary):
        self.frames.append({'id': self._next_id(), 'direction': direction, 'summary': summary,
                            'length': len(frame), 'hex': frame[:128].hex(' ').upper()})

    def _send(self, mac, ethertype, payload, summary):
        frame = (mac + PEER_MAC + struct.pack('!H', ethertype) + payload).ljust(60, b'\0')
        self.frames_rx += 1
        self._record('rx', frame, summary)
        self.sim.ethernet.receive(frame)

    def _send_arp(self, operation, destination, ip, target_mac):
        data = ARP.pack(1, 0x0800, 6, 4, operation, PEER_MAC, PEER_IP.packed, target_mac, ip.packed)
        self._send(destination, 0x0806, data, f'ARP {"查询" if operation == 1 else "应答"} {ip}')

    def _send_ip(self, mac, ip, protocol, payload, summary):
        header = struct.pack('!BBHHHBBH4s4s', 0x45, 0, len(payload) + 20, self.sequence & 0xFFFF,
                             0, 64, protocol, 0, PEER_IP.packed, ip.packed)
        header = header[:10] + struct.pack('!H', checksum(header)) + header[12:]
        self._send(mac, 0x0800, header + payload, summary)

    def _send_probe(self, probe, mac):
        probe.sent = True
        self.results[probe.id]['message'] = '等待固件回包'
        if probe.kind == 'ping':
            probe.data = b'CIMC' + struct.pack('!H', probe.token)
            message = struct.pack('!BBHHH', 8, 0, 0, ICMP_ID, probe.token) + probe.data
            message = message[:2] + struct.pack('!H', checksum(message)) + message[4:]
            self._send_ip(mac, probe.ip, 1, message, f'ICMP Echo Request → {probe.ip}')
        else:
            port = 49152 + probe.token
            length = 8 + len(probe.data)
            pseudo = PEER_IP.packed + probe.ip.packed + struct.pack('!BBH', 0, 17, length)
            message = struct.pack('!HHHH', port, probe.port, length, 0) + probe.data
            computed = checksum(pseudo + message) or 0xFFFF
            message = message[:6] + struct.pack('!H', computed) + message[8:]
            self._send_ip(mac, probe.ip, 17, message, f'UDP → {probe.ip}:{probe.port}')

    def receive_from_guest(self, frame):
        if not self.connected or len(frame) < 14:
            return
        self._expire()
        frame = bytes(frame)
        self.frames_tx += 1
        protocol = int.from_bytes(frame[12:14], 'big')
        payload = frame[14:]
        summary = f'EtherType 0x{protocol:04X}'
        if protocol == 0x0806 and len(payload) >= ARP.size:
            _, _, _, _, operation, _, source, _, target = ARP.unpack_from(payload)
            summary = f'ARP {"查询" if operation == 1 else "应答" if operation == 2 else operation} {IPv4Address(source)} → {IPv4Address(target)}'
        elif protocol == 0x0800 and len(payload) >= 20:
            label = {1: 'ICMP', 6: 'TCP', 17: 'UDP'}.get(payload[9], 'IPv4')
            summary = f'{label} {IPv4Address(payload[12:16])} → {IPv4Address(payload[16:20])}'
        self._record('tx', frame, summary)
        if frame[:6] not in (PEER_MAC, BROADCAST):
            return
        if protocol == 0x0806:
            self._read_arp(payload, frame[6:12])
        elif protocol == 0x0800:
            self._read_ip(payload)

    def _read_arp(self, data, source_mac):
        if len(data) < ARP.size:
            return
        hw, proto, hlen, plen, op, sender, source, target_mac, target = ARP.unpack_from(data)
        if ((hw, proto, hlen, plen) != (1, 0x0800, 6, 4) or sender != source_mac
                or sender[0] & 1 or sender == bytes(6) or target != PEER_IP.packed):
            return
        ip = IPv4Address(source)
        if ip not in NETWORK or ip in (PEER_IP, NETWORK.network_address, NETWORK.broadcast_address):
            return
        if op != 1 and (op != 2 or target_mac != PEER_MAC):
            return
        self.addresses[ip] = sender
        if op == 1:
            self._send_arp(2, sender, ip, sender)
        for probe in tuple(self.pending.values()):
            if probe.ip == ip and not probe.sent:
                self._send_probe(probe, sender)

    def _read_ip(self, data):
        if len(data) < 20 or data[0] >> 4 != 4 or data[16:20] != PEER_IP.packed:
            return
        offset = (data[0] & 15) * 4
        length, _, fragment = struct.unpack_from('!HHH', data, 2)
        if not 20 <= offset <= length <= len(data) or fragment & 0x3FFF or checksum(data[:offset]):
            return
        protocol = data[9]
        ip = IPv4Address(data[12:16])
        body = data[offset:length]
        if len(body) < 8 or protocol not in (1, 17):
            return
        if protocol == 1:
            typ, code, _, ident, token = struct.unpack_from('!BBHHH', body)
            if (typ, code, ident) != (0, 0, ICMP_ID) or checksum(body):
                return
            for probe in self.pending.values():
                if probe.sent and probe.kind == 'ping' and probe.ip == ip and probe.token == token and probe.data == body[8:]:
                    self._finish(probe, 'replied', '收到 ICMP Echo Reply')
                    return
        else:
            source, dest, size, crc = struct.unpack_from('!HHHH', body)
            if not 8 <= size <= len(body):
                return
            pseudo = ip.packed + PEER_IP.packed + struct.pack('!BBH', 0, 17, size)
            if crc and checksum(pseudo + body[:size]):
                return
            for probe in self.pending.values():
                if probe.sent and probe.kind == 'udp' and probe.ip == ip and probe.port == source and 49152 + probe.token == dest:
                    self._finish(probe, 'replied', '收到 UDP 回复', body[8:size])
                    return

    def state(self):
        self._expire()
        return {'connected': self.connected, **self.sim.ethernet.state(), 'peerIp': str(PEER_IP),
                'framesTx': self.frames_tx, 'framesRx': self.frames_rx, 'frames': list(self.frames),
                'results': [dict(result) for result in self.results.values()]}
