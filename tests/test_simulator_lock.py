"""Deterministic lock handoff and existing simulator reentry regressions."""
from pathlib import Path
import sys
import threading
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'engine'))
from simulator import Simulator, _SimulationLock


class SimulationLockTests(unittest.TestCase):
    def start_thread(self, target, failures):
        def capture_failure():
            try:
                target()
            except BaseException as error:
                failures.append(error)

        thread = threading.Thread(target=capture_failure, daemon=True)
        thread.start()
        return thread

    def run_guarded(self, scenario):
        # These joins only detect deadlocks. Assertions use queue order and
        # completed operations, without measuring platform-dependent latency.
        failures = []
        thread = self.start_thread(lambda: scenario(failures), failures)
        thread.join(timeout=10)
        self.assertFalse(thread.is_alive(), 'Lock scenario deadlocked')
        if failures:
            raise failures[0]

    def wait_for_queue(self, lock, expected):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            with lock._condition:
                queued = list(lock._waiters)
            if queued == expected:
                return
            time.sleep(.001)
        self.fail(f'Expected lock queue {expected}, observed {queued}')

    def test_waiting_readers_and_commands_precede_owner_reacquisition(self):
        def scenario(failures):
            lock = _SimulationLock()
            order = []

            def reader():
                with lock:
                    order.append('reader')

            def command():
                with lock:
                    order.append('command')

            with lock:
                owner = threading.get_ident()
                first = self.start_thread(reader, failures)
                self.wait_for_queue(lock, [first.ident])
                second = self.start_thread(command, failures)
                self.wait_for_queue(lock, [first.ident, second.ident])
                with lock:
                    self.assertEqual(lock._owner, owner)
                    self.assertEqual(lock._depth, 2)
                    self.assertEqual(order, [])
                    self.assertEqual(list(lock._waiters), [first.ident, second.ident])
                self.assertEqual(lock._depth, 1)
                self.assertEqual(lock._owner, owner)

            # The previous owner immediately asks for another CPU slice.
            # Both callers were already queued, so it must follow them.
            with lock:
                order.append('owner reacquired')
            first.join(timeout=5)
            second.join(timeout=5)
            self.assertFalse(first.is_alive())
            self.assertFalse(second.is_alive())
            self.assertEqual(order, ['reader', 'command', 'owner reacquired'])
            self.assertIsNone(lock._owner)
            self.assertEqual(lock._depth, 0)
            self.assertEqual(list(lock._waiters), [])

        self.run_guarded(scenario)

    def test_nested_exception_releases_outer_ownership_for_waiter(self):
        def scenario(failures):
            lock = _SimulationLock()
            acquired = threading.Event()

            def waiter():
                with lock:
                    acquired.set()

            with self.assertRaisesRegex(ValueError, 'command failed'):
                with lock:
                    thread = self.start_thread(waiter, failures)
                    self.wait_for_queue(lock, [thread.ident])
                    with lock:
                        self.assertEqual(lock._depth, 2)
                        raise ValueError('command failed')
            thread.join(timeout=5)
            self.assertFalse(thread.is_alive())
            self.assertTrue(acquired.is_set())
            with lock:
                self.assertEqual(lock._depth, 1)
            self.assertIsNone(lock._owner)
            self.assertEqual(lock._depth, 0)
            self.assertEqual(list(lock._waiters), [])

        self.run_guarded(scenario)

    def test_interrupted_waiter_leaves_no_abandoned_queue_entry(self):
        def scenario(failures):
            lock = _SimulationLock()

            def interrupted_waiter():
                with self.assertRaisesRegex(InterruptedError, 'wait interrupted'):
                    with lock:
                        self.fail('Interrupted caller acquired the lock')

            with lock:
                with patch.object(lock._condition, 'wait_for', side_effect=InterruptedError('wait interrupted')):
                    thread = self.start_thread(interrupted_waiter, failures)
                    thread.join(timeout=5)
                    self.assertFalse(thread.is_alive())
                self.assertEqual(list(lock._waiters), [])
                self.assertEqual(lock._depth, 1)
                self.assertEqual(lock._owner, threading.get_ident())
            with lock:
                self.assertEqual(lock._depth, 1)

        self.run_guarded(scenario)

    def test_existing_reset_state_and_sd_mount_paths_can_reenter(self):
        def scenario(failures):
            simulator = Simulator(ROOT)
            simulator.close()
            try:
                self.assertIsInstance(simulator.lock, _SimulationLock)
                with simulator.lock:
                    simulator.load((ROOT / 'firmware/systick.hex').read_bytes(), 'systick.hex')
                    old_cpu = simulator.uc
                    reset = simulator.command({'action': 'reset'})
                    self.assertEqual(reset['status'], 'ready')
                    self.assertIsNot(simulator.uc, old_cpu)
                    self.assertEqual(reset['cpu']['instructions'], 0)
                    mounted = simulator.mount_sd(bytes(4096), 'lock-test.img', True)
                    self.assertTrue(mounted['sdCard']['inserted'])
                    self.assertEqual(mounted['sdCard']['capacityBytes'], 4096)
                    self.assertEqual(simulator.export_sd(), bytes(4096))
                    selected = simulator.command({'action': 'board_select', 'boardId': 'cimc-v2'})
                    self.assertEqual(selected['board']['id'], 'cimc-v2')
                    self.assertEqual(simulator.project()['boardId'], 'cimc-v2')
                    self.assertEqual(simulator.lock._depth, 1)
            finally:
                simulator.close()

        self.run_guarded(scenario)


if __name__ == '__main__':
    unittest.main()
