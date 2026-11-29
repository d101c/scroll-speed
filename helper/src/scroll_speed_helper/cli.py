# SPDX-License-Identifier: GPL-2.0-or-later
"""Command line of the Scroll Speed helper.

  scroll-speed-helper setup       register the D-Bus service for your session
  scroll-speed-helper remove      unregister it
  scroll-speed-helper serve       run the D-Bus service (what the session bus starts)
  scroll-speed-helper probe       print the detected devices and permissions
  scroll-speed-helper authorize   install the udev rule (asks for your password)
  scroll-speed-helper unauthorize remove the udev rule
  scroll-speed-helper run ...     rescale scrolling until Ctrl+C, without D-Bus
"""

import json
import os
import shutil
import sys

from . import __version__, core, permission

BUS_NAME = 'io.github.d101c.ScrollSpeed'


def service_file():
    data = os.environ.get('XDG_DATA_HOME') or os.path.expanduser('~/.local/share')
    return os.path.join(data, 'dbus-1', 'services', BUS_NAME + '.service')


def service_text(executable):
    return '[D-BUS Service]\nName=%s\nExec=%s serve\n' % (BUS_NAME, executable)


def own_executable():
    """The installed `scroll-speed-helper` command, as an absolute path."""
    candidate = os.path.abspath(sys.argv[0])
    if os.path.basename(candidate) == 'scroll-speed-helper' and os.access(candidate, os.X_OK):
        return candidate
    return shutil.which('scroll-speed-helper')


def setup():
    executable = own_executable()
    if not executable:
        print('scroll-speed-helper is not on your PATH; install it with pipx or pip first.',
              file=sys.stderr)
        return 1
    path = service_file()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as stream:
        stream.write(service_text(executable))
    print('Registered %s' % path)
    print('Open the Scroll Speed preferences to authorize your devices.')
    return 0


def remove():
    try:
        os.unlink(service_file())
        print('Unregistered the D-Bus service.')
    except FileNotFoundError:
        print('The D-Bus service was not registered.')
    if permission.rule_state() != 'missing':
        print('The udev rule is still installed; `scroll-speed-helper unauthorize` removes it.')
    return 0


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    command = argv[0] if argv else ''
    if command == 'serve':
        from . import service
        return service.serve()
    if command == 'setup':
        return setup()
    if command == 'remove':
        return remove()
    if command == 'probe':
        report = core.probe()
        report['rule'] = permission.rule_state()
        print(json.dumps(report))
        return 0
    if command == 'authorize':
        return 0 if permission.run(permission.install_argv()) else 1
    if command == 'unauthorize':
        return 0 if permission.run(permission.remove_argv()) else 1
    if command == 'run':
        return core.main(argv[1:])
    if command == '--version':
        print(__version__)
        return 0
    print(__doc__.strip(), file=sys.stderr if command else sys.stdout)
    return 2 if command not in ('', '-h', '--help') else 0


if __name__ == '__main__':
    sys.exit(main())
