from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'engine'))
from i2c_oled import (ADDR, AF, BTF, CR1, CR2, DR, I2C1, I2C1_CLOCK, PE,
                      RCC_APB1ENR, RCC_APB1RSTR, SB, SR1, SR2, START, STOP, TXE)
from simulator import GPIO, Simulator


class I2cOledTests(unittest.TestCase):
    def setUp(self):
        self.sim = Simulator(ROOT, board_id='cimc-v1')
        self.sim.close()
        self.configure_master()

    def configure_master(self):
        self.sim._write(RCC_APB1ENR, I2C1_CLOCK)
        self.sim._write(0x40023830, 2)
        self.sim._write(GPIO['PB'], (2 << 16) | (2 << 18))
        self.sim._write(GPIO['PB'] + 4, 0x300)
        self.sim._write(GPIO['PB'] + 36, 0x44)

    def write(self, register, value):
        self.sim._write(I2C1 + register, value)

    def read(self, register):
        return self.sim._read(I2C1 + register)

    def start(self, address):
        self.write(CR1, PE | START)
        self.assertEqual(self.read(SR1), SB)
        self.write(DR, address)

    def send(self, control, byte):
        self.start(0x78)
        self.assertEqual(self.read(SR2), 7)
        self.assertEqual(self.read(SR1), ADDR)
        self.assertEqual(self.read(SR2), 7)
        self.assertEqual(self.read(SR1), TXE)
        self.write(DR, control)
        self.write(DR, byte)
        self.assertEqual(self.read(SR1), TXE | BTF)
        self.write(CR1, PE | STOP)
        self.assertEqual(self.read(SR2), 0)

    def test_firmware_bytes_reach_panel_in_addressed_writes(self):
        self.send(0, 0xAF)
        self.assertTrue(self.sim.oled.on)
        self.send(0x40, 0x81)
        self.assertEqual(self.sim.oled.ram[0], 0x81)
        self.assertEqual(self.read(CR1), PE)

    def test_v2_header_aliases_reach_the_same_schematic_nets(self):
        self.sim.select_board('cimc-v2')
        self.configure_master()
        self.send(0, 0xAF)
        self.send(0x40, 0x81)
        self.assertTrue(self.sim.oled.on)
        self.assertEqual(self.sim.oled.ram[0], 0x81)

    def test_bad_address_unrouted_pin_and_peripheral_reset(self):
        self.start(0x7A)
        self.assertEqual(self.read(SR1), AF)
        self.write(SR1, 0)
        self.assertEqual(self.read(SR1), 0)
        self.write(CR1, PE | STOP)
        self.sim._write(GPIO['PB'] + 36, 0x04)
        self.start(0x78)
        self.assertEqual(self.read(SR1), AF)
        self.assertFalse(self.sim.oled.on)
        self.write(CR2, 42)
        self.sim._write(RCC_APB1RSTR, I2C1_CLOCK)
        self.sim._write(RCC_APB1RSTR, 0)
        self.assertEqual(self.read(CR1), 0)
        self.assertEqual(self.read(CR2), 0)
