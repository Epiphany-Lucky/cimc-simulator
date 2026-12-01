"""Timer events reach the modeled ADC/DAC through actual firmware time."""
from pathlib import Path
import struct
import sys
import unittest

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'engine'))
from simulator import Simulator, FLASH, SRAM
from v2_devices import DAC0, DAC_DMA_ENABLE, DAC_DMA_UNDERRUN, DAC_IRQ


DMA0 = 0x40026000
DAC_STREAM = DMA0 + 0x10 + 5 * 0x18
TIM6 = 0x40001000


class TimerTriggerTests(unittest.TestCase):
    def setUp(self):
        self.sim=Simulator(ROOT)
        self.sim.close()

    def tearDown(self):self.sim.close()

    def setup_adc(self,board,selection,edges=1):
        s=self.sim
        s.select_board(board)
        s.load(struct.pack('<IIH',SRAM+0x1000,FLASH+9,0xE7FE),'clock-loop.bin')
        s._write(0x40023830,1<<2)
        s._write(0x40023844,(1<<8)|1)
        s._write(0x40023840,1<<1)
        s._write(0x40020800,3)
        s._write(0x40012034,10)
        s._write(0x40012008,1|(selection<<24)|(edges<<28))

    def test_adc_timer_update_trigger_uses_selected_edge_and_clock(self):
        for board in ('cimc-v1','cimc-v2'):
            with self.subTest(board=board):
                self.setup_adc(board,8,2)  # TIMER2 TRGO, falling edge.
                s=self.sim
                ticks=s.board.get('clockTicksPerInstruction',1)
                s._write(0x40012008,0)
                s._write(0x4000042C,ticks*10-1)
                s._write(0x40000414,1)
                s._write(0x40000404,2<<4)
                s._write(0x40012008,1|(8<<24)|(2<<28))
                s._write(0x40000400,1)
                s.run_chunk(9)
                self.assertEqual(s.adc.sample_count,0)
                s.run_chunk(1)
                self.assertEqual(s.adc.sample_count,1)
                self.assertEqual(s._read(0x4001204C),2048)
                s._write(0x40023840,0)
                s.run_chunk(30)
                self.assertEqual(s.adc.sample_count,1)
                self.assertNotEqual(s.status,'faulted',s.diagnostics)

    def test_adc_compare_event_uses_correct_timer_and_channel(self):
        self.setup_adc('cimc-v1',1)  # TIMER0 CH1.
        s=self.sim
        ticks=s.board['clockTicksPerInstruction']
        s._write(0x4001002C,100*ticks-1)
        s._write(0x40010034,2*ticks)
        s._write(0x40010038,5*ticks)
        s._write(0x40010014,1)
        s._write(0x40010000,1)
        s.run_chunk(2)
        self.assertEqual(s.adc.sample_count,0)
        s.run_chunk(3)
        self.assertEqual(s.adc.sample_count,1)
        self.assertEqual(s._read(0x4001204C),2048)

    def test_basic_timer_triggers_dac_holding_value_and_ignores_software_trigger(self):
        s=self.sim
        s.select_board('cimc-v2')
        s.load(struct.pack('<IIH',SRAM+0x1000,FLASH+9,0xE7FE),'clock-loop.bin')
        s._write(0x40023830,1)
        s._write(0x40020000,3<<8)
        s._write(0x40023840,(1<<29)|(1<<4))
        s._write(0x4000102C,2399)
        s._write(0x40001014,1)
        s._write(0x40001004,2<<4)
        s._write(0x40007400,5)  # OUT0 enable, TIMER5 TRGO trigger enable.
        s._write(0x40007408,3072)
        s._write(0x40007404,1)
        self.assertEqual(s.v2_devices.dac_output,0)
        s._write(0x40001000,1)
        s.run_chunk(9)
        self.assertEqual(s.v2_devices.dac_output,0)
        s.run_chunk(1)
        self.assertEqual(s.v2_devices.dac_output,3072)
        s._write(0x40007408,2048)
        self.assertEqual(s.v2_devices.dac_output,3072)
        s.run_chunk(10)
        self.assertEqual(s.v2_devices.dac_output,2048)
        self.assertNotEqual(s.status,'faulted',s.diagnostics)

    def setup_dac_dma(self, board, request=7, circular=True, source=SRAM + 0x100):
        s = self.sim
        s.select_board(board)
        s.load(struct.pack('<IIH', SRAM+0x1000, FLASH+9, 0xE7FE), 'clock-loop.bin')
        s.uc.mem_write(SRAM + 0x100, struct.pack('<4H', 128, 3072, 64, 4095))
        s._write(0x40023830, (1 << 21) | 1)
        s._write(0x40020000, 3 << 8)
        s._write(0x40023840, (1 << 29) | (1 << 4))
        s._write(TIM6 + 0x2C, s.board['clockTicksPerInstruction'] * 10 - 1)
        s._write(TIM6 + 0x14, 1)
        s._write(TIM6 + 4, 2 << 4)
        s._write(DAC_STREAM + 4, 4)
        s._write(DAC_STREAM + 8, DAC0 + 8)
        s._write(DAC_STREAM + 12, source)
        s._write(DAC_STREAM, (request << 25) | (1 << 13) | (1 << 11) |
                 (1 << 10) | (int(circular) << 8) | (1 << 6) | 0x1D)
        s._write(DAC0, 5 | DAC_DMA_ENABLE | DAC_DMA_UNDERRUN)

    def test_dac_timer_dma_reads_sram_and_wraps_on_both_boards(self):
        for board in ('cimc-v1', 'cimc-v2'):
            with self.subTest(board=board):
                self.setup_dac_dma(board)
                s = self.sim
                s._write(DAC0 + 4, 1)  # Software trigger has no DMA request.
                self.assertEqual(s._read(DAC_STREAM + 4), 4)
                s._write(TIM6, 1)
                s.run_chunk(9)
                self.assertEqual(s._read(DAC_STREAM + 4), 4)
                for instructions, output, next_value, remaining in (
                    (1, 0, 128, 3), (10, 128, 3072, 2), (10, 3072, 64, 1),
                    (10, 64, 4095, 4), (10, 4095, 128, 3), (10, 128, 42, 2),
                ):
                    if next_value == 42:
                        # Reads the source on each request, including new CPU writes after wrap.
                        s.uc.mem_write(SRAM + 0x102, struct.pack('<H', 42))
                    s.run_chunk(instructions)
                    self.assertEqual(s._read(DAC0 + 0x2C), output)
                    self.assertEqual(s._read(DAC0 + 8), next_value)
                    self.assertEqual(s._read(DAC_STREAM + 4), remaining)
                self.assertEqual(s._read(DMA0 + 4), (1 << 10) | (1 << 11))
                self.assertTrue(s._pending_irqs() & (1 << 16))
                s._write(DMA0 + 0xC, (1 << 10) | (1 << 11))
                self.assertFalse(s._pending_irqs() & (1 << 16))
                s._write(TIM6, 0)
                s.run_chunk(50)
                self.assertEqual(s._read(DAC_STREAM + 4), 2)
                self.assertAlmostEqual(s.v2_devices.state()['dac']['voltage'], 128 * 3.3 / 4095)
                self.assertEqual(s._read(DAC0 + 0x34), 0)

    def test_dac_dma_normal_mode_and_underrun_flags(self):
        self.setup_dac_dma('cimc-v2', circular=False)
        s = self.sim
        s._write(TIM6, 1)
        s.run_chunk(50)
        self.assertEqual(s._read(DAC_STREAM + 4), 0)
        self.assertFalse(s._read(DAC_STREAM) & 1)
        self.assertEqual(s._read(DAC0 + 0x2C), 4095)
        self.assertEqual(s._read(DAC0 + 0x34), 0)
        s.run_chunk(10)
        self.assertEqual(s._read(DAC0 + 0x34), DAC_DMA_UNDERRUN)
        self.assertTrue(s.v2_devices.dac_irq & DAC_IRQ)
        s._write(DAC0 + 0x34, 0)
        self.assertEqual(s._read(DAC0 + 0x34), DAC_DMA_UNDERRUN)
        s._write(DAC0 + 0x34, DAC_DMA_UNDERRUN)
        self.assertEqual(s._read(DAC0 + 0x34), 0)
        self.assertFalse(s.v2_devices.dac_irq & DAC_IRQ)

    def test_dac_dma_rejects_unmapped_request(self):
        self.setup_dac_dma('cimc-v2', request=4)
        s = self.sim
        self.assertFalse(s._read(DAC_STREAM) & 1)
        self.assertEqual(s._read(DAC_STREAM + 4), 4)
        self.assertEqual(s.status, 'faulted')

    def test_dac_dma_invalid_buffer_sets_transfer_error(self):
        self.setup_dac_dma('cimc-v2', source=SRAM + 0x101)
        s = self.sim
        s._write(TIM6, 1)
        s.run_chunk(20)
        self.assertEqual(s._read(DAC0 + 0x2C), 0)
        self.assertEqual(s._read(DAC_STREAM + 4), 4)
        self.assertEqual(s._read(DAC0 + 0x34), DAC_DMA_UNDERRUN)
        self.assertEqual(s._read(DMA0 + 4), 1 << 9)


if __name__=='__main__':unittest.main()
