import os
from pathlib import Path
import unittest

from process_stamp import linux_process_stamp


class ProcessStampTest(unittest.TestCase):
    def test_process_title_does_not_change_start_identity(self):
        fields = ['S'] + ['0'] * 18 + ['123456'] + ['0'] * 10
        for title in ['MainThread', 'next-server (v1', 'title) with spaces']:
            self.assertEqual(linux_process_stamp(f'123 ({title}) ' + ' '.join(fields), 'boot-id\n'),
                             'linux:boot-id:123456')

    def test_kernel_identity_is_stable_and_pid_reuse_changes_it(self):
        stat = Path(f'/proc/{os.getpid()}/stat').read_text()
        boot = Path('/proc/sys/kernel/random/boot_id').read_text()
        observed = linux_process_stamp(stat, boot)
        self.assertEqual(linux_process_stamp(stat, boot), observed)
        fields = stat.rsplit(')', 1)[1].split()
        fields[19] = str(int(fields[19]) + 1)
        self.assertNotEqual(linux_process_stamp(stat.rsplit(')', 1)[0] + ') ' + ' '.join(fields), boot), observed)
        self.assertNotEqual(linux_process_stamp(stat, 'different-boot'), observed)


if __name__ == '__main__':
    unittest.main()
