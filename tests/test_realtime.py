"""Compare the shared run clock with interrupts actually executed by the MCU."""
from pathlib import Path
import struct
import sys
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'engine'))
from simulator import FLASH, SRAM, Simulator, _RunClock


def counter_image(sleep, timer=False):
    """Thumb loop with an SRAM increment in the SysTick or TIMER1 ISR."""
    image = bytearray(0x130)
    struct.pack_into('<II', image, 0, SRAM + 0x10000, FLASH + 0x101)
    struct.pack_into('<I', image, 4 * (44 if timer else 15), FLASH + 0x111)
    # WFI or NOP, branch back. The timer ISR first clears its update flag.
    struct.pack_into('<HH', image, 0x100, 0xBF30 if sleep else 0xBF00, 0xE7FD)
    clear = [0x4904, 0x2000, 0x6008] if timer else [0xBF00] * 3
    struct.pack_into('<8HII', image, 0x110, *clear, 0x4902, 0x6808, 0x3001,
                     0x6008, 0x4770, SRAM, 0x40000010)
    return bytes(image)


class RunClockTests(unittest.TestCase):
    def test_monotonic_budget_frequency_change_and_pause(self):
        with patch('simulator.time.monotonic_ns') as now:
            now.return_value = 0
            clock = _RunClock(16_000_000)
            clock.start(0)
            now.return_value += 1_000_000
            self.assertEqual(clock.due(0), 16_000)
            clock.set_frequency(168_000_000, 16_000)
            now.return_value += 1_000_000
            self.assertEqual(clock.due(16_000), 168_000)
            self.assertEqual(clock.elapsed_ns(184_000), 2_000_000)
            now.return_value += 30_000_000_000
            clock.start(184_000)
            self.assertEqual(clock.due(184_000), 0)
            now.return_value += 100_000
            self.assertEqual(clock.due(184_000), 16_800)
            now.return_value += 3_600_000_000_000
            self.assertEqual(clock.due(184_000), 16_800_000)

    def test_shared_clock_across_pll_and_ahb_divisors(self):
        s = Simulator(ROOT)
        s.close()
        s.load(counter_image(False), 'clock.bin')
        with patch('simulator.time.monotonic_ns') as now:
            now.return_value = 0
            s._clock.start(0)
            for mhz in (96, 120, 144, 168, 180, 192, 200, 216, 240):
                s._write(0x40023804, (1 << 22) | 25 | ((2 * mhz) << 6))
                for code, divisor in ((0, 1), (8, 2), (9, 4), (10, 8), (11, 16),
                                      (12, 64), (13, 128), (14, 256), (15, 512)):
                    s._write(0x40023808, 2 | (code << 4))
                    hz = mhz * 1_000_000 // divisor
                    self.assertEqual(s.hclk_frequency(), hz)
                    # Unspent fractional time from a slower HCLK may
                    # represent many whole cycles after switching to a PLL.
                    carry = now.return_value - s._clock.elapsed_ns(s.timing_ticks)
                    now.return_value += 1_000_000
                    ticks = s._clock.due(s.timing_ticks)
                    self.assertEqual(ticks, (1_000_000 + carry) * hz // 1_000_000_000)
                    s.timing_ticks += ticks
                    self.assertLessEqual(abs(s._clock.elapsed_ns(s.timing_ticks) - now.return_value),
                                         1_000_000_000 // hz + 1)

    def test_live_1ms_interrupts_and_pause(self):
        for board, sleep, timer, divide in (('cimc-v1', False, False, 1),
                                             ('cimc-v2', True, False, 8),
                                             ('cimc-v1', True, True, 1)):
            with self.subTest(board=board, sleep=sleep, timer=timer):
                s = Simulator(ROOT, board)
                try:
                    s.load(counter_image(sleep, timer), 'counter.bin')
                    s._write(0x40023804, (1 << 22) | 25 | (336 << 6))
                    s._write(0x40023808, 2 | (5 << 10))
                    if timer:
                        s._write(0x40023840, 1)
                        for offset, value in ((40, 83), (44, 999), (20, 1), (16, 0), (12, 1), (0, 1)):
                            s._write(0x40000000 + offset, value)
                        s._write(0xE000E100, 1 << 28)
                    else:
                        s._write(0xE000E014, 168_000 // divide - 1)
                        s._write(0xE000E018, 0)
                        s._write(0xE000E010, 7 if divide == 1 else 3)

                    def read():
                        with s.lock:
                            return time.monotonic(), s.timing_ticks, int.from_bytes(s.uc.mem_read(SRAM, 4), 'little')

                    s.command({'action': 'run'})
                    time.sleep(.15)
                    first = read()
                    time.sleep(.65)
                    last = read()
                    state = s.command({'action': 'pause'})
                    self.assertEqual(state['status'], 'paused', state['diagnostics'])
                    wall_ms = 1000 * (last[0] - first[0])
                    guest_ms = (last[1] - first[1]) / 168_000
                    interrupts = last[2] - first[2]
                    # Loose host bound for shared CI. The clock and actual ISR
                    # must agree closely, even when HTTP/UI work is absent.
                    self.assertAlmostEqual(guest_ms, wall_ms, delta=wall_ms * .15)
                    self.assertAlmostEqual(interrupts, guest_ms, delta=3)
                    paused = read()
                    time.sleep(.06)
                    self.assertEqual(read()[1:], paused[1:])
                    s.command({'action': 'run'})
                    time.sleep(.04)
                    resumed = read()
                    self.assertGreater(resumed[2], paused[2])
                    self.assertLess(resumed[2] - paused[2], 1000 * (resumed[0] - paused[0]) - 25)
                    self.assertEqual(s.command({'action': 'reset'})['clock']['elapsedMs'], 0)
                finally:
                    s.close()


if __name__ == '__main__':
    unittest.main()
