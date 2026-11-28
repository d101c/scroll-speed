# SPDX-License-Identifier: GPL-2.0-or-later
"""The one privileged step: a udev rule giving the session user access to mice,
touchpads, pointing sticks and /dev/uinput.

The commands run as root are fixed strings built here, never a file a user
process could edit.
"""

import subprocess

RULE_PATH = '/etc/udev/rules.d/70-scroll-speed.rules'

# "uaccess" is what udev already uses for joysticks and sound cards. Physical
# keyboards are excluded from the event-node rules (a pointing stick is a mouse
# to udev); /dev/uinput, which can create virtual input devices, is not.
#
# The last two rules give a clone the hwdb entry of the mouse it mirrors (udev
# only looks it up on real buses); without it libinput would move the pointer
# at a different speed through the clone.
_CLONE = 'SUBSYSTEM=="input", KERNEL=="event*", ATTRS{phys}=="scroll-speed/clone"'


def _hwdb(bus):
    return ('IMPORT{builtin}="hwdb \'mouse:%s:v$attr{id/vendor}p$attr{id/product}'
            ':name:$attr{name}:\'"' % bus)


RULE_LINES = (
    '# Installed by the Scroll Speed GNOME extension.',
    'KERNEL=="uinput", SUBSYSTEM=="misc", TAG+="uaccess", OPTIONS+="static_node=uinput"',
    'SUBSYSTEM=="input", KERNEL=="event*", ENV{ID_INPUT_MOUSE}=="1", '
    'ENV{ID_INPUT_KEYBOARD}!="1", TAG+="uaccess"',
    'SUBSYSTEM=="input", KERNEL=="event*", ENV{ID_INPUT_TOUCHPAD}=="1", '
    'ENV{ID_INPUT_KEYBOARD}!="1", TAG+="uaccess"',
    '%s, ATTRS{id/bustype}=="0003", %s' % (_CLONE, _hwdb('usb')),
    '%s, ATTRS{id/bustype}=="0005", %s' % (_CLONE, _hwdb('bluetooth')),
)

# Re-runs the rules on the devices already plugged in, so nothing has to be
# unplugged or restarted.
_RELOAD = ' && '.join((
    'udevadm control --reload',
    'udevadm trigger --action=change --subsystem-match=input'
    ' --property-match=ID_INPUT_MOUSE=1 --property-match=ID_INPUT_TOUCHPAD=1',
    'udevadm trigger --action=change --subsystem-match=misc --sysname-match=uinput',
))


def rule_text():
    """What the rule file contains once installed."""
    return '\n'.join(RULE_LINES) + '\n'


def rule_state(path=RULE_PATH):
    """'missing', 'current', or 'outdated' when the file was written by a
    version that handled fewer devices."""
    try:
        with open(path, encoding='utf-8', errors='replace') as stream:
            contents = stream.read()
    except OSError:
        return 'missing'
    return 'current' if contents == rule_text() else 'outdated'


def _quote(word):
    return "'" + word.replace("'", "'\\''") + "'"


def install_script(path=RULE_PATH):
    lines = ' '.join(_quote(line) for line in RULE_LINES)
    return "umask 022 && printf '%%s\\n' %s > %s && %s" % (lines, path, _RELOAD)


def remove_script(path=RULE_PATH):
    return 'rm -f %s && %s' % (path, _RELOAD)


def install_argv():
    return ['pkexec', '/bin/sh', '-c', install_script()]


def remove_argv():
    return ['pkexec', '/bin/sh', '-c', remove_script()]


def run(argv):
    """True when the command ran and succeeded (pkexec exits with 126 when the
    password dialog is dismissed and 127 when the authorization is refused)."""
    try:
        return subprocess.run(argv, stdin=subprocess.DEVNULL, check=False).returncode == 0
    except OSError:
        return False
