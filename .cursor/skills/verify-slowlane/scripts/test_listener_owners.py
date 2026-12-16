import unittest

from listener_owners import listener_owners


class ListenerOwnersTest(unittest.TestCase):
    def test_next_process_title_and_all_reuseport_owners(self):
        output = '''LISTEN 0 511 127.0.0.1:60443 0.0.0.0:* users:(("next-server (v1",pid=194284,fd=22))
LISTEN 0 511 127.0.0.1:60443 0.0.0.0:* users:(("other",pid=194285,fd=22),("other",pid=194286,fd=22))
'''
        self.assertEqual(listener_owners(output), [194284, 194285, 194286])

    def test_ipv6_and_duplicate_file_descriptors(self):
        self.assertEqual(listener_owners(
            'LISTEN 0 511 [::1]:60443 [::]:* users:(("node",pid=123,fd=22),("node",pid=123,fd=23))'
        ), [123])

    def test_missing_or_partially_hidden_listener_fails_closed(self):
        for output in ['', 'LISTEN 0 511 127.0.0.1:60443 0.0.0.0:*',
                       'LISTEN 0 511 127.0.0.1:60443 0.0.0.0:* users:(("node",pid=123,fd=22))\nLISTEN 0 511 [::1]:60443 [::]:*',
                       'ESTAB 0 511 127.0.0.1:60443 0.0.0.0:* users:(("node",pid=123,fd=22))']:
            with self.subTest(output=output), self.assertRaises(RuntimeError):
                listener_owners(output)


if __name__ == '__main__':
    unittest.main()
