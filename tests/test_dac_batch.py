"""Compare live TIM6 DAC DMA reduction with the per-edge register model."""
from pathlib import Path
import struct
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'engine'))
from simulator import Simulator, FLASH, SRAM
from dma import HT, TC, EN, CIRC, MINC
from v2_devices import DAC0, DAC_DMA_ENABLE, DAC_DMA_UNDERRUN
from unicorn.arm_const import UC_ARM_REG_R0, UC_ARM_REG_R1


DMA0 = 0x40026000
STREAM = DMA0 + 0x10 + 5 * 0x18
TIM6 = 0x40001000
SOURCE = SRAM + 0x100
PERIOD = 1680


class DacBatchTests(unittest.TestCase):
    def configure(self, live, *, board='cimc-v1', increment=True, circular=True,
                  count=100, irqs=0x1E, prescaler=0):
        s = Simulator(ROOT, board)
        s.close()
        # STRH R1,[R0] / branch back. Translate the block before enabling
        # DMA to check that later CPU stores still cross the write barrier.
        s.load(struct.pack('<IIHH', SRAM+0x1000, FLASH+9, 0x8001, 0xE7FD), 'store.bin')
        s.uc.reg_write(UC_ARM_REG_R0, SOURCE + 6)
        s.uc.reg_write(UC_ARM_REG_R1, 3999)
        s.run_chunk(2)
        s._live_slice = live
        s.uc.mem_write(SOURCE, struct.pack('<100H', *range(100, 200)))
        s._write(0x40023830, (1 << 21) | 1)
        s._write(0x40020000, 3 << 8)
        s._write(0x40023840, (1 << 29) | (1 << 4))
        s._write(0x40023808, 5 << 10)  # APB1 = HCLK/4, timer clock = HCLK/2.
        s._write(TIM6 + 0x28, prescaler)
        s._write(TIM6 + 0x2C, 839)
        s._write(TIM6 + 0x14, 1)
        s._write(TIM6 + 4, 2 << 4)
        s._write(STREAM + 4, count)
        s._write(STREAM + 8, DAC0 + 8)
        s._write(STREAM + 12, SOURCE)
        control = (7 << 25) | (1 << 13) | (1 << 11) | (1 << 6) | irqs | EN
        s._write(STREAM, control | (MINC if increment else 0) | (CIRC if circular else 0))
        s._write(DAC0, 5 | DAC_DMA_ENABLE | DAC_DMA_UNDERRUN)
        s._write(TIM6, 1)
        return s

    def advance(self, s, ticks):
        s.timing_ticks += ticks
        s._sync_timing()
        self.assertNotEqual(s.status, 'faulted', s.diagnostics)

    def snapshot(self, s):
        t = s.timers.timers[5]
        return (t.update_count, t.counter, t.raw_ticks, t.clock_fraction, t.prescaler_phase,
                dict(t.registers), list(s.timers.trigger_levels), s.v2_devices.dac.copy(),
                s.v2_devices.dac_output, s.v2_devices.dac_holding, s.v2_devices.dac_dma_pending,
                vars(s.dma.streams[0][5]).copy(), s.dma.irqs, s.timer_irqs)

    def test_uneven_partitions_wraps_prescaler_and_held_source(self):
        for options in ({}, {'board': 'cimc-v2', 'count': 11, 'prescaler': 2},
                        {'increment': False, 'count': 13, 'irqs': 0}):
            with self.subTest(**options):
                scalar = self.configure(False, **options)
                live = self.configure(True, **options)
                with patch.object(live.dma, 'advance_dac', wraps=live.dma.advance_dac) as grouped:
                    for ticks in (1, PERIOD-1, PERIOD*51+3, PERIOD*801+41, 1, PERIOD*3-11):
                        for s in (scalar, live):
                            self.advance(s, ticks)
                        self.assertEqual(self.snapshot(scalar), self.snapshot(live))
                    self.assertTrue(grouped.called)

    def test_hal_stop_and_restart_circular_dac(self):
        for board in ('cimc-v1', 'cimc-v2'):
            with self.subTest(board=board):
                s = self.configure(True, board=board, irqs=0)
                self.advance(s, PERIOD * 57)
                control, dac = s._read(STREAM), s._read(DAC0)
                # HAL_TIM_Base_Stop probes CCER twice before clearing CEN.
                for mask in (0x1111, 0x0444):
                    self.assertEqual(s._read(TIM6 + 0x20) & mask, 0)
                    self.assertNotEqual(s.status, 'faulted', s.diagnostics)
                s._write(TIM6, s._read(TIM6) & ~1)
                s._write(DAC0, dac & ~DAC_DMA_ENABLE)
                s._write(DAC0, s._read(DAC0) & ~1)
                s._write(STREAM, control & ~EN)
                s._write(DMA0 + 12, 0x3D << 6)
                s._write(DAC0, s._read(DAC0) & ~DAC_DMA_UNDERRUN)
                self.assertEqual(s._read(STREAM) & EN, 0)
                self.assertEqual(s.dma.streams[0][5].flags, 0)
                self.assertFalse(s.dma.dac_watch)
                self.advance(s, PERIOD * 137)
                self.assertEqual(s._read(STREAM + 4), 43)
                self.assertFalse(s.v2_devices.state()['dac']['enabled'])
                s._write(STREAM + 4, 100)
                s._write(STREAM, control)
                s._write(DAC0, dac)
                s._write(TIM6, 1)
                self.advance(s, PERIOD * 105)
                self.assertEqual(s._read(STREAM + 4), 95)
                self.assertEqual(s._read(DAC0 + 8), 104)
                self.assertTrue(s.v2_devices.state()['dac']['enabled'])

    def test_half_and_full_interrupt_boundaries(self):
        s = self.configure(True)
        self.advance(s, PERIOD)
        self.assertEqual(s.timers.next_event_ticks(), 49 * PERIOD)
        self.advance(s, 49 * PERIOD - 1)
        self.assertFalse(s.dma.irqs)
        self.assertEqual(s.timers.next_event_ticks(), 1)
        self.advance(s, 1)
        self.assertEqual(s.dma.irqs, 1 << 16)
        self.assertEqual(s.dma.streams[0][5].flags, HT)
        s._write(DMA0 + 12, HT << 6)
        self.assertFalse(s.dma.irqs)
        self.assertEqual(s.timers.next_event_ticks(), 50 * PERIOD)
        self.advance(s, 50 * PERIOD)
        self.assertEqual(s.dma.irqs, 1 << 16)
        self.assertEqual(s.dma.streams[0][5].flags, TC)
        self.assertEqual(s.dma.streams[0][5].remaining, 100)

    def test_cpu_store_consumes_previous_samples_before_overwriting(self):
        s = self.configure(True)
        self.advance(s, PERIOD)
        self.assertTrue(s.dma.dac_watch)
        s.timing_ticks += PERIOD * 3
        s._clock.step = 0
        s.run_chunk(1)
        self.assertEqual(s.uc.mem_read(SOURCE + 6, 2), struct.pack('<H', 3999))
        self.assertEqual(s._read(DAC0 + 8), 103)
        self.advance(s, PERIOD * 100)
        self.assertEqual(s._read(DAC0 + 8), 3999)
        s._write(STREAM, 0)
        self.assertIsNone(s.dma.dac_watch)

    def test_resets_disable_batching_and_normal_mode_keeps_underrun(self):
        s = self.configure(True)
        self.advance(s, PERIOD)
        s._write(0x40023810, 1 << 21)
        self.assertIsNone(s.dma.dac_watch)
        self.assertEqual(s.timers.next_event_ticks(), PERIOD)
        s = self.configure(True, circular=False)
        self.advance(s, PERIOD * 102)
        self.assertIsNone(s.dma.dac_watch)
        self.assertEqual(s._read(DAC0 + 0x34), DAC_DMA_UNDERRUN)
        self.assertEqual(s._read(DAC0 + 0x2C), 199)

    def test_rx_dma_writing_the_source_keeps_already_issued_samples(self):
        s = self.configure(True)
        self.advance(s, PERIOD)
        # Receive two bytes on USART0 via DMA1 channel 2, directly over
        # sample 3 in the DAC table. Host writes bypass Unicorn's CPU hook.
        rx = 0x40026440
        s._write(0x40023830, (3 << 21) | 1)
        s._write(0x4001100C, (1 << 13) | (1 << 2))
        s._write(0x40011014, 1 << 6)
        s._write(rx + 4, 2)
        s._write(rx + 8, 0x40011004)
        s._write(rx + 12, SOURCE + 6)
        s._write(rx, (4 << 25) | MINC | EN)
        s.timing_ticks += PERIOD * 3
        s.rx['USART0'].extend(struct.pack('<H', 3001))
        s.dma.service_rx('USART0')
        self.assertEqual(s._read(DAC0 + 8), 103)
        self.advance(s, PERIOD * 100)
        self.assertEqual(s._read(DAC0 + 8), 3001)

    def test_timer_irq_preload_and_invalid_gpio_require_next_pulse(self):
        s = self.configure(True)
        self.advance(s, PERIOD)
        s._write(TIM6 + 16, 0)
        s._write(TIM6 + 12, 1)
        self.assertEqual(s.timers.next_event_ticks(), PERIOD)
        self.advance(s, PERIOD)
        self.assertTrue(s.timer_irqs & (1 << 54))
        s._write(TIM6, 0x81)
        s._write(TIM6 + 44, 419)
        self.assertEqual(s.timers.next_event_ticks(), PERIOD)
        self.advance(s, PERIOD)
        self.assertGreater(s.timers.next_event_ticks(), PERIOD)
        s._write(0x40020000, 0)
        self.assertEqual(s.timers.next_event_ticks(), PERIOD // 2)
        s.timing_ticks += PERIOD // 2
        s._sync_timing()
        self.assertEqual(s.status, 'faulted')
        self.assertIn('PA4', s.diagnostics[-1]['message'])


if __name__ == '__main__':
    unittest.main()
