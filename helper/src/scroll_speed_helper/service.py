# SPDX-License-Identifier: GPL-2.0-or-later
"""The helper as a D-Bus session service.

The Scroll Speed extension owns the configuration: it calls SetConfig, and the
helper rescales scrolling for as long as that caller stays on the bus. When the
caller leaves (extension disabled, session over) or calls Stop, the devices are
given back and the helper exits. Started by anything else, such as the
preferences window asking for the device list, it exits after a short idle time.
"""

import asyncio
import json
import signal

from dbus_fast import BusType, Message, MessageType, RequestNameReply
from dbus_fast.aio import MessageBus
from dbus_fast.service import ServiceInterface, method

from . import __version__, core, permission

BUS_NAME = 'io.github.d101c.ScrollSpeed'
OBJECT_PATH = '/io/github/d101c/ScrollSpeed'
INTERFACE = 'io.github.d101c.ScrollSpeed1'

# How long the helper stays around when nobody owns the configuration.
IDLE_EXIT_S = 20.0


class LoopHelper(core.Helper):
    """The device loop of core.Helper, driven by asyncio instead of run()."""

    def __init__(self, loop):
        super().__init__(core.NEUTRAL_CONFIG)
        self.loop = loop

    def watch(self, mouse):
        self.loop.add_reader(mouse.fd, self._ready, mouse)

    def unwatch(self, mouse):
        if mouse.fd >= 0:
            self.loop.remove_reader(mouse.fd)

    def _ready(self, mouse):
        if self.mice.get(mouse.path) is mouse:
            self.pump(mouse)

    def report(self):
        # Nobody reads a status stream here; Probe answers on demand.
        self.changed = False


class Service(ServiceInterface):
    def __init__(self, loop):
        super().__init__(INTERFACE)
        self.loop = loop
        self.helper = LoopHelper(loop)
        self.stopped = asyncio.Event()
        self.owner = None
        self._tick_handle = None
        self._idle_handle = None
        self._touch()

    # -- lifetime

    def _touch(self):
        """Restarts the idle countdown; it only runs while nobody owns the
        configuration."""
        if self._idle_handle:
            self._idle_handle.cancel()
            self._idle_handle = None
        if self.owner is None:
            self._idle_handle = self.loop.call_later(IDLE_EXIT_S, self.stop)

    def stop(self):
        self.stopped.set()

    def close(self):
        for handle in (self._tick_handle, self._idle_handle):
            if handle:
                handle.cancel()
        self.helper.release_all()

    def _tick(self):
        self._tick_handle = self.loop.call_later(self.helper.tick(), self._tick)

    def _apply(self, config):
        self.helper.set_config(config)
        self.helper.scan()
        if self._tick_handle:
            self._tick_handle.cancel()
        self._tick()

    def on_message(self, message):
        """Sees every message before it is dispatched: remembers who sets the
        configuration and notices when that caller leaves the bus."""
        if message.message_type == MessageType.METHOD_CALL:
            if message.interface == INTERFACE and message.member == 'SetConfig':
                self.owner = message.sender
        elif (message.message_type == MessageType.SIGNAL
              and message.member == 'NameOwnerChanged'
              and message.sender == 'org.freedesktop.DBus'):
            name, _old, new = message.body
            if name == self.owner and not new:
                self.stop()

    # -- D-Bus methods

    @method()
    def SetConfig(self, config: 'a{sv}'):
        raw = {key: variant.value for key, variant in config.items()}
        try:
            normalized = core.normalize_config(raw)
        except (TypeError, ValueError):
            return
        self._touch()
        self._apply(normalized)

    @method()
    def Probe(self) -> 's':
        self._touch()
        report = core.probe()
        report['rule'] = permission.rule_state()
        report['version'] = __version__
        return json.dumps(report)

    @method()
    async def Authorize(self) -> 'b':
        return await self._privileged(permission.install_argv())

    @method()
    async def RemoveAuthorization(self) -> 'b':
        return await self._privileged(permission.remove_argv())

    @method()
    def Stop(self):
        # Answer first, then leave.
        self.loop.call_soon(self.stop)

    async def _privileged(self, argv):
        # The password dialog can stay open for a long time: no idle exit
        # meanwhile, and the device loop keeps running.
        if self._idle_handle:
            self._idle_handle.cancel()
            self._idle_handle = None
        try:
            return await self.loop.run_in_executor(None, permission.run, argv)
        finally:
            self._touch()
            self.helper.next_scan = 0.0


async def _serve():
    loop = asyncio.get_running_loop()
    bus = await MessageBus(bus_type=BusType.SESSION).connect()
    service = Service(loop)
    bus.add_message_handler(service.on_message)
    bus.export(OBJECT_PATH, service)
    await bus.call(Message(
        destination='org.freedesktop.DBus', path='/org/freedesktop/DBus',
        interface='org.freedesktop.DBus', member='AddMatch', signature='s',
        body=["type='signal',sender='org.freedesktop.DBus',member='NameOwnerChanged'"]))
    reply = await bus.request_name(BUS_NAME)
    if reply != RequestNameReply.PRIMARY_OWNER:
        core.log('another helper already owns %s' % BUS_NAME)
        bus.disconnect()
        return 3

    for number in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        loop.add_signal_handler(number, service.stop)
    service._tick()
    try:
        waiters = [asyncio.ensure_future(service.stopped.wait()),
                   asyncio.ensure_future(bus.wait_for_disconnect())]
        _done, pending = await asyncio.wait(waiters, return_when=asyncio.FIRST_COMPLETED)
        for waiter in pending:
            waiter.cancel()
    finally:
        service.close()
        bus.disconnect()
    return 0


def serve():
    try:
        lock = core.take_instance_lock()
    except OSError as error:
        core.log('cannot take the instance lock: %s' % error)
        return 4
    if lock is None:
        core.log('another helper is already running')
        return 3
    return asyncio.run(_serve())
