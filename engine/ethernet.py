"""GD32F470 ENET MAC, normal DMA descriptors and the V2 LAN8720A PHY."""

from collections import deque
from struct import pack, unpack
from zlib import crc32


BASE = 0x40028000
IRQ = 61
AHB1_RESET, AHB1_ENABLE = 0x40023810, 0x40023830
MAC_CLOCK, TX_CLOCK, RX_CLOCK = 1 << 25, 1 << 26, 1 << 27
SRAM_START, SRAM_END = 0x20000000, 0x20030000

MAC_CONFIG, FRAME_FILTER, HASH_HIGH, HASH_LOW = 0x00, 0x04, 0x08, 0x0C
MDIO_CONTROL, MDIO_DATA, MAC_FLOW, MAC_VLAN = 0x10, 0x14, 0x18, 0x1C
MAC_ADDR0H, MAC_ADDR0L = 0x40, 0x44
DMA_BUS, TX_POLL, RX_POLL, RX_LIST, TX_LIST = 0x1000, 0x1004, 0x1008, 0x100C, 0x1010
DMA_STATUS, DMA_CONTROL, DMA_MASK = 0x1014, 0x1018, 0x101C
DMA_MISSED, DMA_WATCHDOG = 0x1020, 0x1024
TX_DESCRIPTOR, RX_DESCRIPTOR, TX_BUFFER, RX_BUFFER = 0x1048, 0x104C, 0x1050, 0x1054

MAC_RECEIVE, MAC_TRANSMIT = 1 << 2, 1 << 3
DMA_RECEIVE, DMA_TRANSMIT = 1 << 1, 1 << 13
DMA_ENHANCED, DMA_FLUSH_TX = 1 << 7, 1 << 20
TX_DONE, TX_UNAVAILABLE = 1 << 0, 1 << 2
RX_OVERFLOW, RX_DONE, RX_UNAVAILABLE = 1 << 4, 1 << 6, 1 << 7
BUS_ERROR, ABNORMAL, NORMAL = 1 << 13, 1 << 15, 1 << 16
NORMAL_EVENTS = TX_DONE | TX_UNAVAILABLE | RX_DONE | (1 << 14)
ABNORMAL_EVENTS = 0x67BB & ~NORMAL_EVENTS
STATUS_W1C = NORMAL_EVENTS | ABNORMAL_EVENTS | ABNORMAL | NORMAL

OWN = 1 << 31
TX_CHAIN, TX_RING_END = 1 << 20, 1 << 21
TX_FIRST, TX_LAST, TX_INTERRUPT = 1 << 28, 1 << 29, 1 << 30
TX_NO_CARRIER, TX_ERROR = 1 << 10, 1 << 15
RX_CHAIN, RX_RING_END, RX_NO_INTERRUPT = 1 << 14, 1 << 15, 1 << 31
RX_FIRST, RX_LAST, RX_TYPE, RX_VLAN = 1 << 9, 1 << 8, 1 << 5, 1 << 10

PHY_ADDRESS = 0
PHYSICAL_ID = (0x0007, 0xC0F1)
PHY_AUTONEG, PHY_DOWN, PHY_ISOLATE = 1 << 12, 1 << 11, 1 << 10
PHY_SPEED, PHY_DUPLEX = 1 << 13, 1 << 8
BROADCAST = b'\xFF' * 6
MAX_FRAME_BYTES = 1518  # 1500-byte payload plus MAC header and one VLAN tag, no FCS.
MAX_QUEUE = 32
MAX_DESCRIPTORS = 64

REGISTER_DEFAULTS = {
    MAC_CONFIG: 0, FRAME_FILTER: 0, HASH_HIGH: 0, HASH_LOW: 0,
    MDIO_CONTROL: 0, MDIO_DATA: 0, MAC_FLOW: 0, MAC_VLAN: 0,
    0x28: 0, 0x2C: 0, 0x34: 0, 0x38: 0, 0x3C: 0,
    MAC_ADDR0H: 0x8000FFFF, MAC_ADDR0L: 0xFFFFFFFF,
    0x48: 0xFFFF, 0x4C: 0xFFFFFFFF, 0x50: 0xFFFF, 0x54: 0xFFFFFFFF,
    0x58: 0xFFFF, 0x5C: 0xFFFFFFFF,
    0x100: 0, 0x104: 0, 0x108: 0, 0x10C: 0, 0x110: 0,
    0x14C: 0, 0x150: 0, 0x194: 0, 0x198: 0, 0x1080: 0,
    DMA_BUS: 0x00002100, RX_LIST: 0, TX_LIST: 0, DMA_CONTROL: 0, DMA_MASK: 0,
    DMA_WATCHDOG: 0,
}


class DescriptorError(ValueError):
    pass


class EthernetDevice:
    def __init__(self, sim):
        self.sim = sim
        self.reset()

    def _board_has_phy(self):
        return getattr(self.sim, 'board', {}).get('id') == 'cimc-v2'

    def contains(self, address):
        return self._board_has_phy() and BASE <= address < BASE + 0x1400

    def reset(self):
        self._reset_phy()
        self._reset_mac()
        self.previous_phy_power = False
        self.previous_link = False
        self.link_latched_low = False

    def _reset_phy(self):
        self.phy = {0: PHY_SPEED | PHY_AUTONEG | PHY_DUPLEX, 4: 0x01E1,
                    18: 0x00E0 | PHY_ADDRESS, 27: 0, 30: 0}

    def _reset_mac(self):
        self.registers = REGISTER_DEFAULTS.copy()
        self.tx_descriptor = self.rx_descriptor = 0
        self.tx_buffer = self.rx_buffer = 0
        self.tx_state = self.rx_state = 0
        self.dma_events = 0
        self.rx_queue = deque()
        self.tx_frames = self.rx_frames = self.rx_unicast = 0
        self.tx_bytes = self.rx_bytes = 0
        self.tx_errors = self.rx_dropped = 0

    def _clocked(self, mask=MAC_CLOCK):
        return (self._board_has_phy() and not self.sim.regs.get(AHB1_RESET, 0) & MAC_CLOCK and
                self.sim.regs.get(AHB1_ENABLE, 0) & mask == mask)

    def _phy_powered(self):
        return self._board_has_phy() and self.sim._ethernet_phy_powered()

    def link_up(self):
        return bool(self._phy_powered() and self.sim.ethernet_peer.connected and
                    not self.phy[0] & (PHY_DOWN | PHY_ISOLATE))

    def _refresh_link(self):
        powered = bool(self._phy_powered())
        if powered != self.previous_phy_power:
            self.previous_phy_power = powered
            self._reset_phy()
        link = self.link_up()
        if self.previous_link and not link:
            self.link_latched_low = True
            self.rx_dropped += len(self.rx_queue)
            self.rx_queue.clear()
        self.previous_link = link
        return link

    def link_changed(self):
        up = self._refresh_link()
        if up and self.rx_queue:
            self._service_receive()

    def notify_rcu_write(self, address, value):
        if address == AHB1_RESET and value & MAC_CLOCK:
            self._reset_mac()
        elif address == AHB1_ENABLE and value & MAC_CLOCK:
            self._kick()

    def _speed_duplex(self):
        control = self.phy[0]
        if control & PHY_AUTONEG:
            return 100, True
        return (100 if control & PHY_SPEED else 10), bool(control & PHY_DUPLEX)

    def _read_phy(self, index):
        link = self._refresh_link()
        if index == 1:
            ready = link and not self.link_latched_low
            self.link_latched_low = False
            return 0x7809 | (4 if ready else 0) | (0x20 if link and self.phy[0] & PHY_AUTONEG else 0)
        if index in (2, 3):
            return PHYSICAL_ID[index - 2]
        if index == 5:
            return 0x41E1 if link else 0
        if index == 6:
            return int(link)
        if index == 17:
            return 2 if link else 0
        if index == 31:
            speed, duplex = self._speed_duplex()
            speed_bits = (2 if speed == 100 else 1) | (4 if duplex else 0)
            return 0x40 | (speed_bits << 2 if link else 0) | (0x1000 if link and self.phy[0] & PHY_AUTONEG else 0)
        return self.phy.get(index, 0)

    def _write_phy(self, index, value):
        if index == 0:
            if value & 0x8000:
                self._reset_phy()
            else:
                self.phy[0] = value & 0x7D00  # Restart negotiation self-clears.
            self.link_changed()
        elif index in (4, 27, 30):
            self.phy[index] = value

    def _mdio(self, control):
        self.registers[MDIO_CONTROL] = control & 0xFFDE
        if not control & 1:
            return
        phy_address = control >> 11 & 31
        phy_register = control >> 6 & 31
        self._refresh_link()
        addressed = phy_address == PHY_ADDRESS and self._phy_powered() and self.sim._ethernet_path()
        if control & 2:
            if addressed:
                self._write_phy(phy_register, self.registers[MDIO_DATA])
        else:
            self.registers[MDIO_DATA] = self._read_phy(phy_register) if addressed else 0xFFFF

    def _mac_address(self, index=0):
        high = self.registers[MAC_ADDR0H + index * 8] & 0xFFFF
        low = self.registers[MAC_ADDR0L + index * 8]
        return low.to_bytes(4, 'little') + high.to_bytes(2, 'little')

    def _accept_destination(self, frame):
        mode = self.registers[FRAME_FILTER]
        if mode & ((1 << 31) | 1):
            return True
        destination = frame[:6]
        if destination == BROADCAST:
            return not mode & (1 << 5)
        if destination[0] & 1:
            return bool(mode & (1 << 4))
        matches = destination == self._mac_address() or any(
            self.registers[MAC_ADDR0H + index * 8] & (1 << 31) and
            destination == self._mac_address(index) for index in range(1, 4)
        )
        return matches != bool(mode & (1 << 3))

    def _latch_summaries(self):
        enabled_events = self.dma_events & self.registers[DMA_MASK]
        if enabled_events & NORMAL_EVENTS:
            self.dma_events |= NORMAL
        if enabled_events & ABNORMAL_EVENTS:
            self.dma_events |= ABNORMAL

    def _event(self, flag):
        self.dma_events |= flag
        self._latch_summaries()

    def irq_pending(self):
        if not self._clocked():
            return False
        events = self.dma_events & self.registers[DMA_MASK]
        return bool((events & NORMAL and events & NORMAL_EVENTS) or
                    (events & ABNORMAL and events & ABNORMAL_EVENTS))

    def read(self, address):
        if not self._clocked():
            return 0
        offset = address - BASE
        if offset == DMA_STATUS:
            return self.dma_events | (self.tx_state << 20) | (self.rx_state << 17)
        if offset in self.registers:
            return self.registers[offset]
        if offset in (TX_POLL, RX_POLL):
            return 0
        if offset == TX_DESCRIPTOR:
            return self.tx_descriptor
        if offset == RX_DESCRIPTOR:
            return self.rx_descriptor
        if offset == TX_BUFFER:
            return self.tx_buffer
        if offset == RX_BUFFER:
            return self.rx_buffer
        if offset == DMA_MISSED:
            return min(self.rx_dropped, 0xFFFF)
        if offset == 0x168:
            return self.tx_frames
        if offset == 0x1C4:
            return self.rx_unicast
        return self.sim._unsupported(address, '读取')

    def write(self, address, value, size=4, byte_offset=0):
        if not self._clocked():
            return
        offset = address - BASE
        mask = ((1 << (size * 8)) - 1) << (byte_offset * 8)
        if offset == DMA_STATUS:
            self.dma_events &= ~(value & mask & STATUS_W1C)
            return
        if offset == TX_POLL:
            self._service_transmit()
            return
        if offset == RX_POLL:
            self._service_receive()
            return
        if offset not in self.registers:
            if offset not in (DMA_MISSED, TX_DESCRIPTOR, RX_DESCRIPTOR, TX_BUFFER, RX_BUFFER, 0x168, 0x1C4):
                self.sim._unsupported(address, '写入')
            return
        merged = (self.registers[offset] & ~mask) | (value & mask)
        if offset == MDIO_CONTROL:
            self._mdio(merged)
            return
        if offset == DMA_BUS and merged & 1:
            self._reset_mac()
            return
        if offset == MDIO_DATA:
            merged &= 0xFFFF
        if offset == MAC_ADDR0H:
            merged = (merged & 0xFFFF) | (1 << 31)
        if offset == DMA_CONTROL:
            merged &= ~DMA_FLUSH_TX
        if offset == DMA_MASK:
            merged &= STATUS_W1C
        self.registers[offset] = merged
        if offset == TX_LIST:
            self.tx_descriptor = merged
        elif offset == RX_LIST:
            self.rx_descriptor = merged
        elif offset == DMA_MASK:
            self._latch_summaries()
        elif offset in (MAC_CONFIG, DMA_CONTROL):
            self._kick()

    def _kick(self):
        self._service_receive()
        self._service_transmit()

    def _enabled(self, transmit):
        mac_bit, dma_bit, clock = ((MAC_TRANSMIT, DMA_TRANSMIT, TX_CLOCK) if transmit else
                                  (MAC_RECEIVE, DMA_RECEIVE, RX_CLOCK))
        return bool(self.sim.uc and self._clocked(MAC_CLOCK | clock) and
                    self.registers[MAC_CONFIG] & mac_bit and self.registers[DMA_CONTROL] & dma_bit and
                    self.sim._ethernet_path())

    @staticmethod
    def _require_sram(address, length, aligned=False):
        if not (SRAM_START <= address <= SRAM_END - length) or (aligned and address & 3):
            raise DescriptorError(f'无效 SRAM 地址 0x{address:08X}，长度 {length}')

    def _descriptor(self, address):
        self._require_sram(address, 16, aligned=True)
        return unpack('<4I', self.sim.uc.mem_read(address, 16))

    def _advance(self, pointer, start, chained, last_in_ring, address2):
        if chained:
            next_pointer = address2
        elif last_in_ring:
            next_pointer = start
        else:
            next_pointer = pointer + 16 + ((self.registers[DMA_BUS] >> 2 & 31) * 4)
        self._require_sram(next_pointer, 16, aligned=True)
        return next_pointer

    @staticmethod
    def _buffers(sizes, first, second, chained):
        yield first, sizes & 0x1FFF
        if not chained and sizes & (0x1FFF << 16):
            yield second, sizes >> 16 & 0x1FFF

    def _set_descriptor(self, address, status):
        self.sim.uc.mem_write(address, pack('<I', status))

    def _dma_failure(self, error):
        self._event(BUS_ERROR)
        self.registers[DMA_CONTROL] &= ~(DMA_RECEIVE | DMA_TRANSMIT)
        self.tx_state = self.rx_state = 0
        self.sim.diagnose(f'以太网 DMA：{error}', 'warning', code='ethernet-dma')

    def _check_dma_mode(self):
        if self.registers[DMA_BUS] & DMA_ENHANCED:
            raise DescriptorError('增强描述符尚未实现，请使用普通 4 字描述符')
        if self.registers[MAC_CONFIG] & (1 << 12) or self.phy[0] & (1 << 14):
            raise DescriptorError('MAC 或 PHY 环回模式尚未实现')

    def _transmit_frame(self):
        pointer = self.tx_descriptor
        start = self.registers[TX_LIST]
        frame = bytearray()
        descriptors = {}
        for segment in range(MAX_DESCRIPTORS):
            if pointer in descriptors:
                raise DescriptorError('TX 描述符链在帧结束前循环')
            status, sizes, first, second = self._descriptor(pointer)
            if not status & OWN:
                return None
            if bool(status & TX_FIRST) != (segment == 0):
                raise DescriptorError('TX 描述符帧首标记不正确')
            if status & ((3 << 22) | (1 << 25)):
                raise DescriptorError('TX 校验和卸载及时间戳尚未实现')
            chained = bool(status & TX_CHAIN)
            next_pointer = self._advance(pointer, start, chained, status & TX_RING_END, second)
            previous_size = len(frame)
            for address, length in self._buffers(sizes, first, second, chained):
                if not length:
                    continue
                if len(frame) + length > MAX_FRAME_BYTES:
                    raise DescriptorError('TX 帧超过标准以太网长度')
                self._require_sram(address, length)
                frame.extend(self.sim.uc.mem_read(address, length))
            if len(frame) == previous_size:
                raise DescriptorError('TX 描述符缓冲区为空')
            descriptors[pointer] = status
            if status & TX_LAST:
                if len(frame) < 14:
                    raise DescriptorError('TX 帧缺少以太网头部')
                self.tx_buffer = first
                return bytes(frame), descriptors, next_pointer, status
            pointer = next_pointer
        raise DescriptorError('TX 描述符数量超过上限')

    def _service_transmit(self):
        if not self._enabled(transmit=True):
            self.tx_state = 0
            return
        try:
            self._check_dma_mode()
            for _ in range(MAX_DESCRIPTORS):
                staged = self._transmit_frame() if self.tx_descriptor else None
                if staged is None:
                    self.tx_state = 6
                    self._event(TX_UNAVAILABLE)
                    return
                frame, descriptors, self.tx_descriptor, status = staged
                connected = self._refresh_link()
                last = next(reversed(descriptors))
                for address, original in descriptors.items():
                    error = (TX_ERROR | TX_NO_CARRIER) if not connected and address == last else 0
                    self._set_descriptor(address, (original & 0x7FF00000) | error)
                if status & TX_INTERRUPT:
                    self._event(TX_DONE)
                if not connected:
                    self.tx_errors += 1
                    continue
                if not status & (1 << 26):
                    frame = frame.ljust(60, b'\0')
                self.tx_frames += 1
                self.tx_bytes += len(frame)
                self.sim.ethernet_peer.receive_from_guest(frame)
            self.tx_state = 1
        except DescriptorError as error:
            self.tx_errors += 1
            self._dma_failure(error)

    def receive(self, frame):
        if not self._board_has_phy():
            return False
        if not self._refresh_link() or not 14 <= len(frame) <= MAX_FRAME_BYTES:
            self.rx_dropped += 1
            return False
        if len(self.rx_queue) >= MAX_QUEUE:
            self.rx_dropped += 1
            self._event(RX_OVERFLOW)
            return False
        self.rx_queue.append(bytes(frame))
        self._service_receive()
        return True

    def _rx_payload(self, raw):
        frame = raw.ljust(60, b'\0')
        frame_type = int.from_bytes(frame[12:14], 'big')
        is_type = frame_type >= 0x600
        metadata = RX_TYPE if is_type else 0
        if frame_type in (0x8100, 0x88A8):
            metadata |= RX_VLAN
        control = self.registers[MAC_CONFIG]
        if is_type and control & (1 << 25):
            return frame, len(frame), metadata
        if not is_type and control & (1 << 7):
            stripped = frame[:min(len(frame), 14 + frame_type)]
            return stripped, len(stripped) + 4, metadata
        buffered = frame + crc32(frame).to_bytes(4, 'little')
        return buffered, len(buffered), metadata

    def _receive_buffers(self, payload):
        pointer = self.rx_descriptor
        start = self.registers[RX_LIST]
        descriptors = {}
        buffers = []
        filled = 0
        for _ in range(MAX_DESCRIPTORS):
            if pointer in descriptors:
                raise DescriptorError('RX 描述符链在帧结束前循环')
            status, sizes, first, second = self._descriptor(pointer)
            if not status & OWN:
                return None
            descriptors[pointer] = sizes
            chained = bool(sizes & RX_CHAIN)
            next_pointer = self._advance(pointer, start, chained, sizes & RX_RING_END, second)
            before = filled
            for address, capacity in self._buffers(sizes, first, second, chained):
                length = min(len(payload) - filled, capacity)
                if not length:
                    continue
                self._require_sram(address, length)
                buffers.append((address, payload[filled:filled + length]))
                filled += length
            if filled == before:
                raise DescriptorError('RX 描述符缓冲区为空')
            if filled == len(payload):
                for address, fragment in buffers:
                    if any(address < descriptor + 16 and descriptor < address + len(fragment)
                           for descriptor in descriptors):
                        raise DescriptorError('RX 缓冲区与描述符重叠')
                self.rx_buffer = first
                return descriptors, buffers, next_pointer
            pointer = next_pointer
        raise DescriptorError('RX 描述符数量超过上限')

    def _service_receive(self):
        if not self._enabled(transmit=False):
            self.rx_state = 0
            return
        if not self._refresh_link():
            return
        try:
            self._check_dma_mode()
            self.rx_state = 3
            while self.rx_queue:
                frame = self.rx_queue[0]
                if not self._accept_destination(frame):
                    self.rx_queue.popleft()
                    self.rx_dropped += 1
                    continue
                payload, length, metadata = self._rx_payload(frame)
                staged = self._receive_buffers(payload) if self.rx_descriptor else None
                if staged is None:
                    self.rx_state = 4
                    self._event(RX_UNAVAILABLE)
                    return
                descriptors, buffers, self.rx_descriptor = staged
                for address, fragment in buffers:
                    self.sim.uc.mem_write(address, fragment)
                last = next(reversed(descriptors))
                for index, address in enumerate(descriptors):
                    status = RX_FIRST if index == 0 else 0
                    if address == last:
                        status |= RX_LAST | (length << 16) | metadata
                    self._set_descriptor(address, status)
                self.rx_queue.popleft()
                self.rx_frames += 1
                self.rx_unicast += int(not frame[0] & 1)
                self.rx_bytes += len(frame)
                if not descriptors[last] & RX_NO_INTERRUPT:
                    self._event(RX_DONE)
        except DescriptorError as error:
            self._dma_failure(error)

    def state(self):
        link = self._refresh_link()
        speed, duplex = self._speed_duplex()
        return {
            'phyModel': 'LAN8720A',
            'phyAddress': PHY_ADDRESS,
            'phyReset': not self.previous_phy_power,
            'linkUp': link,
            'speedMbps': speed if link else None,
            'fullDuplex': duplex if link else None,
            'macAddress': self._mac_address().hex(':').upper(),
            'txFrames': self.tx_frames,
            'rxFrames': self.rx_frames,
            'txBytes': self.tx_bytes,
            'rxBytes': self.rx_bytes,
            'txErrors': self.tx_errors,
            'rxDropped': self.rx_dropped,
            'queuedFrames': len(self.rx_queue),
        }
