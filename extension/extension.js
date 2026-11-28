// SPDX-License-Identifier: GPL-2.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {BUS_NAME, OBJECT_PATH, INTERFACE, settingsConfig, configVariant} from './model.js';

// A helper that leaves the bus on its own is asked back after a growing
// delay, a few times at most.
const RESTART_DELAYS_S = [2, 10, 60];
// A helper that stayed this long is considered healthy again.
const HEALTHY_AFTER_S = 120;

// The scrolling itself is rescaled by a separate program, scroll-speed-helper,
// which the session bus starts on demand. This extension only hands it the
// settings: the helper works for as long as the shell stays on the bus, and
// is told to stop when the extension is disabled.
export default class ScrollSpeedExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._settings.connectObject('changed', () => this._sendConfig(), this);
        this._failures = 0;
        this._startedAt = 0;
        this._watchId = Gio.bus_watch_name(Gio.BusType.SESSION, BUS_NAME,
            Gio.BusNameWatcherFlags.NONE,
            () => this._onAppeared(),
            () => this._onVanished());
        this._sendConfig();
    }

    disable() {
        this._settings.disconnectObject(this);
        this._settings = null;
        Gio.bus_unwatch_name(this._watchId);
        this._watchId = 0;
        if (this._restartId) {
            GLib.Source.remove(this._restartId);
            this._restartId = 0;
        }
        if (this._startedAt)
            this._call('Stop', null);
        this._startedAt = 0;
    }

    _call(method, parameters) {
        Gio.DBus.session.call(BUS_NAME, OBJECT_PATH, INTERFACE, method, parameters,
            null, Gio.DBusCallFlags.NONE, -1, null, (connection, result) => {
                try {
                    connection.call_finish(result);
                } catch (error) {
                    // Not installed yet: the preferences explain what to do.
                    if (!error.matches(Gio.DBusError, Gio.DBusError.SERVICE_UNKNOWN))
                        console.error(`Scroll Speed: ${method} failed: ${error.message}`);
                }
            });
    }

    // Calling the helper is also what makes the session bus start it.
    _sendConfig() {
        this._call('SetConfig', configVariant(settingsConfig(this._settings)));
    }

    // Also runs when the helper was started by someone else, such as the
    // preferences window just after the helper was installed.
    _onAppeared() {
        this._startedAt = GLib.get_monotonic_time();
        this._sendConfig();
    }

    _onVanished() {
        if (!this._startedAt)
            return;
        const livedFor = (GLib.get_monotonic_time() - this._startedAt) / GLib.USEC_PER_SEC;
        this._startedAt = 0;
        if (livedFor > HEALTHY_AFTER_S)
            this._failures = 0;
        if (this._restartId)
            return;
        if (this._failures >= RESTART_DELAYS_S.length) {
            console.error('Scroll Speed: the helper keeps stopping, giving up');
            return;
        }
        const delay = RESTART_DELAYS_S[this._failures++];
        this._restartId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, delay, () => {
            this._restartId = 0;
            this._sendConfig();
            return GLib.SOURCE_REMOVE;
        });
    }
}
