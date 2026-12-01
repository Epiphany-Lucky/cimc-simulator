"""I2C1 master transmit to the board's SSD1306-compatible controller.

The bus runs at functional byte boundaries. The register sequence follows
RM0090 chapter 27: START, 7-bit write address, SR1/SR2, data, STOP.
"""

I2C1 = 0x40005400
RCC_APB1RSTR = 0x40023820
RCC_APB1ENR = 0x40023840
I2C1_CLOCK = 1 << 21
CR1, CR2, OAR1, OAR2, DR, SR1, SR2, CCR, TRISE, FLTR = range(0, 0x28, 4)
PE, START, STOP, SWRST = 1, 1 << 8, 1 << 9, 1 << 15
SB, ADDR, BTF, TXE, AF = 1, 1 << 1, 1 << 2, 1 << 7, 1 << 10
MASTER_BUSY_TX = 7


class I2cOled:
    def __init__(self, sim):
        self.sim = sim
        self.reset()

    def reset(self):
        self.regs = {TRISE: 2}
        self.phase = 'idle'
        self.address_read = False
        self.control = None

    def contains(self, address):
        return address - I2C1 in range(0, FLTR + 4, 4)

    def clocked(self):
        return (self.sim.regs.get(RCC_APB1ENR, 0) & I2C1_CLOCK
                and not self.sim.regs.get(RCC_APB1RSTR, 0) & I2C1_CLOCK)

    def read(self, address):
        if not self.clocked():
            return 0
        offset = address - I2C1
        value = self.regs.get(offset, 0)
        if offset == SR1 and value & ADDR:
            self.address_read = True
        if offset == SR2 and self.address_read:
            self.address_read = False
            self.regs[SR1] = TXE
            self.phase = 'control'
        return value

    def write(self, address, value, size, byte_offset):
        if not self.clocked():
            return
        offset = address - I2C1
        written_mask = ((1 << (size * 8)) - 1) << (byte_offset * 8)
        previous = self.regs.get(offset, 0)
        updated = (previous & ~written_mask) | (value & written_mask)
        if offset == SR1:
            self.regs[SR1] = previous & (updated | ~AF)
            return
        if offset == SR2:
            return
        self.regs[offset] = updated
        if offset == CR1:
            if updated & SWRST:
                self.reset()
                self.regs[CR1] = SWRST
            elif not updated & PE or updated & STOP:
                self.regs[CR1] &= ~(START | STOP)
                self.regs[SR1] = self.regs[SR2] = 0
                self.phase = 'idle'
                self.address_read = False
            elif updated & START:
                self.regs[CR1] &= ~START
                self.regs[SR1], self.regs[SR2] = SB, MASTER_BUSY_TX
                self.phase = 'address'
                self.address_read = False
            return
        if offset == DR and not byte_offset:
            self.transmit(updated & 0xFF)

    def transmit(self, byte):
        panel = self.sim.board.get('oled', {})
        if self.phase == 'address':
            if byte == panel.get('address', -1) << 1 and self.panel_connected(panel):
                self.regs[SR1] = ADDR
                self.phase = 'addressed'
            else:
                self.regs[SR1] = AF
            return
        if self.phase == 'control':
            if not self.panel_connected(panel) or byte not in (0x00, 0x40):
                self.regs[SR1] = AF
                return
            self.control = byte
            self.phase = 'payload'
        elif self.phase == 'payload':
            if not self.panel_connected(panel):
                self.regs[SR1] = AF
                return
            if self.control == 0x40:
                self.sim.oled.data(byte)
            else:
                self.sim.oled.command(byte)
        else:
            return
        self.regs[SR1] = TXE | BTF

    def panel_connected(self, panel):
        scl = self.sim._pin_net(panel['scl'])
        sda = self.sim._pin_net(panel['sda'])
        pins = (('PB8', scl), ('PB9', sda))
        return (self.sim._oled_powered()
                and self.sim.regs.get(0x40023830, 0) & 2
                and self.sim.gpio_state['PB']['otype'] & 0x300 == 0x300
                and self.sim._fixed_af_path(pins, {scl, sda}, 4))
