# SPDX-License-Identifier: GPL-2.0-or-later
"""The helper as a D-Bus service, on a private session bus."""

import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest

HELPER_DIR = os.path.join(os.path.dirname(__file__), '..', 'helper', 'src')
sys.path.insert(0, HELPER_DIR)

from scroll_speed_helper import cli, permission  # noqa: E402

BUS_NAME = 'io.github.d101c.ScrollSpeed'
OBJECT_PATH = '/io/github/d101c/ScrollSpeed'
INTERFACE = 'io.github.d101c.ScrollSpeed1'


class PermissionTest(unittest.TestCase):
    def test_install_runs_through_pkexec_sh(self):
        self.assertEqual(permission.install_argv()[:3], ['pkexec', '/bin/sh', '-c'])
        self.assertTrue(permission.remove_script().startswith('rm -f ' + permission.RULE_PATH))

    def test_keyboards_are_excluded(self):
        rules = [line for line in permission.RULE_LINES
                 if 'uaccess' in line and 'SUBSYSTEM=="input"' in line]
        self.assertEqual(len(rules), 2)
        for line in rules:
            self.assertIn('ENV{ID_INPUT_KEYBOARD}!="1"', line)

    def test_install_script_writes_exactly_the_rule(self):
        with tempfile.TemporaryDirectory() as directory:
            scratch = os.path.join(directory, '70-scroll-speed.rules')
            write_only = permission.install_script(scratch).split(' && udevadm')[0]
            subprocess.run(['/bin/sh', '-c', write_only], check=True)
            with open(scratch, encoding='utf-8') as stream:
                self.assertEqual(stream.read(), permission.rule_text())
            self.assertEqual(permission.rule_state(scratch), 'current')
            with open(scratch, 'w', encoding='utf-8') as stream:
                stream.write('# an older rule\n')
            self.assertEqual(permission.rule_state(scratch), 'outdated')
            self.assertEqual(permission.rule_state(scratch + '.absent'), 'missing')
            if shutil.which('udevadm'):
                with open(scratch, 'w', encoding='utf-8') as stream:
                    stream.write(permission.rule_text())
                subprocess.run(['udevadm', 'verify', scratch], check=True, capture_output=True)


class SetupTest(unittest.TestCase):
    def test_service_file(self):
        text = cli.service_text('/home/me/.local/bin/scroll-speed-helper')
        self.assertEqual(text, '[D-BUS Service]\nName=%s\n'
                               'Exec=/home/me/.local/bin/scroll-speed-helper serve\n' % BUS_NAME)


@unittest.skipUnless(shutil.which('dbus-daemon') and shutil.which('gdbus'),
                     'needs dbus-daemon and gdbus')
class ServiceTest(unittest.TestCase):
    def setUp(self):
        self.runtime = tempfile.TemporaryDirectory()
        self.addCleanup(self.runtime.cleanup)
        services = os.path.join(self.runtime.name, 'dbus-1', 'services')
        os.makedirs(services)
        launcher = os.path.join(self.runtime.name, 'scroll-speed-helper')
        with open(launcher, 'w', encoding='utf-8') as stream:
            stream.write('#!/bin/sh\nexec %s -m scroll_speed_helper "$@"\n' % sys.executable)
        os.chmod(launcher, 0o755)
        with open(os.path.join(services, BUS_NAME + '.service'), 'w', encoding='utf-8') as stream:
            stream.write(cli.service_text(launcher))
        env = dict(os.environ, XDG_RUNTIME_DIR=self.runtime.name,
                   XDG_DATA_HOME=self.runtime.name, PYTHONPATH=HELPER_DIR)
        env.pop('DBUS_SESSION_BUS_ADDRESS', None)
        self.daemon = subprocess.Popen(
            ['dbus-daemon', '--session', '--nofork', '--print-address'],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, env=env)
        self.addCleanup(self.stop_daemon)
        env['DBUS_SESSION_BUS_ADDRESS'] = self.daemon.stdout.readline().strip()
        self.env = env

    def stop_daemon(self):
        self.daemon.send_signal(signal.SIGTERM)
        self.daemon.wait(timeout=5)
        self.daemon.stdout.close()

    def gdbus(self, *args, check=True):
        return subprocess.run(['gdbus', *args], capture_output=True, text=True,
                              env=self.env, check=check, timeout=20)

    def call(self, member, *args, check=True):
        return self.gdbus('call', '--session', '--dest', BUS_NAME, '--object-path', OBJECT_PATH,
                          '--method', '%s.%s' % (INTERFACE, member), *args, check=check)

    def has_owner(self):
        reply = self.gdbus('call', '--session', '--dest', 'org.freedesktop.DBus',
                           '--object-path', '/org/freedesktop/DBus',
                           '--method', 'org.freedesktop.DBus.NameHasOwner', BUS_NAME)
        return 'true' in reply.stdout

    def wait_gone(self, timeout=5.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if not self.has_owner():
                return
            time.sleep(0.1)
        self.fail('the helper is still on the bus')

    def test_probe_starts_the_service_on_demand(self):
        self.assertFalse(self.has_owner())
        reply = self.call('Probe').stdout.strip()
        report = json.loads(eval(reply)[0])  # gdbus prints a GVariant tuple: ('…',)
        self.assertIn(report['uinput'], ('ok', 'denied', 'missing'))
        self.assertIsInstance(report['devices'], list)
        self.assertIn(report['rule'], ('missing', 'outdated', 'current'))
        self.assertTrue(self.has_owner())
        self.call('Stop')
        self.wait_gone()

    def test_exits_when_the_configuration_owner_leaves(self):
        # gdbus leaves the bus as soon as its call returns: the helper follows.
        self.call('SetConfig', "{'enabled': <true>, 'vertical': <1.0>}")
        self.wait_gone()

    def test_bad_configuration_is_ignored(self):
        self.call('SetConfig', "{'vertical': <'fast'>}")
        self.call('Probe')
        self.call('Stop')
        self.wait_gone()


if __name__ == '__main__':
    unittest.main()
