// SPDX-License-Identifier: GPL-2.0-or-later
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    SLIDER_MIN, SLIDER_MAX, sliderToFactor, factorToSlider, formatFactor,
    settingsConfig, kindIsNeutral, summarize,
    BUS_NAME, OBJECT_PATH, INTERFACE, INSTALL_COMMAND
} from './model.js';

const PROBE_INTERVAL_S = 3;
const SLIDER_MARKS = [0.25, 0.5, 1, 2, 4];
const TEST_LINES = 120;

// A row with a logarithmic speed slider bound to a "factor" key.
function speedRow(settings, key, title, subtitle = '') {
    const row = new Adw.ActionRow({title, subtitle});
    const value = new Gtk.Label({width_chars: 7, xalign: 1, css_classes: ['numeric']});
    const scale = new Gtk.Scale({
        adjustment: new Gtk.Adjustment({
            lower: SLIDER_MIN, upper: SLIDER_MAX, step_increment: 0.1, page_increment: 0.5,
        }),
        draw_value: false,
        hexpand: true,
        valign: Gtk.Align.CENTER,
        width_request: 260,
    });
    for (const mark of SLIDER_MARKS)
        scale.add_mark(Math.log2(mark), Gtk.PositionType.BOTTOM, formatFactor(mark));

    // Moving the slider writes the setting; a setting changed elsewhere moves
    // the slider without being rounded to a slider step.
    let syncing = false;
    const show = () => {
        const factor = settings.get_double(key);
        value.label = formatFactor(factor);
        if (sliderToFactor(scale.get_value()) !== factor) {
            syncing = true;
            scale.set_value(factorToSlider(factor));
            syncing = false;
        }
    };
    scale.connect('value-changed', () => {
        if (syncing)
            return;
        const factor = sliderToFactor(scale.get_value());
        if (factor !== settings.get_double(key))
            settings.set_double(key, factor);
    });
    settings.connect(`changed::${key}`, show);
    show();

    row.add_suffix(scale);
    row.add_suffix(value);
    return row;
}

function accelerationRow(settings) {
    const row = new Adw.ActionRow({
        title: _('Acceleration'),
        subtitle: _('Scroll further when the wheel spins fast'),
    });
    const value = new Gtk.Label({width_chars: 7, xalign: 1, css_classes: ['numeric']});
    const scale = new Gtk.Scale({
        adjustment: new Gtk.Adjustment({lower: 0, upper: 1, step_increment: 0.05, page_increment: 0.25}),
        draw_value: false,
        hexpand: true,
        valign: Gtk.Align.CENTER,
        width_request: 260,
    });
    const show = () => {
        const amount = settings.get_double('acceleration');
        value.label = amount === 0 ? _('Off') : `${Math.round(amount * 100)} %`;
    };
    settings.bind('acceleration', scale.adjustment, 'value', Gio.SettingsBindFlags.DEFAULT);
    settings.connect('changed::acceleration', show);
    show();

    row.add_suffix(scale);
    row.add_suffix(value);
    return row;
}

// A place to feel the speed without leaving the window.
function testArea() {
    const lines = [];
    for (let i = 1; i <= TEST_LINES; i++)
        lines.push(_('Line %d').replace('%d', i));
    const label = new Gtk.Label({
        label: lines.join('\n'),
        xalign: 0,
        margin_top: 12, margin_bottom: 12, margin_start: 12, margin_end: 12,
    });
    return new Gtk.ScrolledWindow({
        child: label,
        min_content_height: 180,
        hscrollbar_policy: Gtk.PolicyType.NEVER,
        css_classes: ['card'],
    });
}

export default class ScrollSpeedPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();
        window.add(page);

        const general = new Adw.PreferencesGroup();
        page.add(general);
        const enabled = new Adw.SwitchRow({
            title: _('Change the scroll speed'),
            subtitle: _('1× is the normal speed'),
        });
        settings.bind('enabled', enabled, 'active', Gio.SettingsBindFlags.DEFAULT);
        general.add(enabled);

        const speed = new Adw.PreferencesGroup({title: _('Mouse wheel')});
        page.add(speed);

        const vertical = speedRow(settings, 'vertical-factor', _('Scroll speed'));
        speed.add(vertical);

        const linked = new Adw.SwitchRow({title: _('Same speed for horizontal scrolling')});
        settings.bind('horizontal-linked', linked, 'active', Gio.SettingsBindFlags.DEFAULT);
        speed.add(linked);

        const horizontal = speedRow(settings, 'horizontal-factor', _('Horizontal scroll speed'));
        settings.bind('horizontal-linked', horizontal, 'visible', Gio.SettingsBindFlags.INVERT_BOOLEAN);
        speed.add(horizontal);

        const acceleration = accelerationRow(settings);
        speed.add(acceleration);

        // Shown once a device of that kind has been detected.
        const touchpadGroup = new Adw.PreferencesGroup({title: _('Touchpad'), visible: false});
        page.add(touchpadGroup);
        const touchpad = speedRow(settings, 'touchpad-factor', _('Scroll speed'),
            _('Two-finger scrolling'));
        touchpadGroup.add(touchpad);

        const stickGroup = new Adw.PreferencesGroup({title: _('Pointing stick'), visible: false});
        page.add(stickGroup);
        const stick = speedRow(settings, 'pointingstick-factor', _('Scroll speed'),
            _('Middle button held'));
        stickGroup.add(stick);

        for (const row of [vertical, linked, horizontal, acceleration, touchpad, stick])
            settings.bind('enabled', row, 'sensitive', Gio.SettingsBindFlags.GET);
        const status = new Adw.PreferencesGroup({title: _('Devices')});
        page.add(status);
        let statusRows = [];
        const kindLabels = {
            mouse: _('Mouse'),
            touchpad: _('Touchpad'),
            pointingstick: _('Pointing stick'),
        };

        // Every exchange with the helper goes through the session bus; a call
        // is also what makes the bus start it. Resolves to the reply, or to
        // null with `installed` telling whether the bus knows the helper.
        let closed = false;
        const callHelper = (method, timeout = -1) => new Promise(resolve => {
            Gio.DBus.session.call(BUS_NAME, OBJECT_PATH, INTERFACE, method, null,
                null, Gio.DBusCallFlags.NONE, timeout, null, (connection, result) => {
                    try {
                        resolve({reply: connection.call_finish(result).deepUnpack()[0], installed: true});
                    } catch (error) {
                        resolve({
                            reply: null,
                            installed: !error.matches(Gio.DBusError, Gio.DBusError.SERVICE_UNKNOWN),
                        });
                    }
                });
        });

        // The helper asks for the password itself, so the answer can take as
        // long as the dialog stays open.
        const authorize = async (method, done) => {
            const {reply} = await callHelper(method, GLib.MAXINT32);
            if (closed)
                return;
            window.add_toast(new Adw.Toast({title: reply ? done : _('Nothing was changed')}));
            refresh();
        };

        const buttonRow = (title, subtitle, label, onClick, suggested) => {
            const row = new Adw.ActionRow({title, subtitle});
            const button = new Gtk.Button({
                label,
                valign: Gtk.Align.CENTER,
                css_classes: suggested ? ['suggested-action'] : [],
            });
            button.connect('clicked', onClick);
            row.add_suffix(button);
            row.activatable_widget = button;
            return row;
        };

        const deviceRow = (device, neutral) => {
            let state;
            if (!device.access)
                state = _('No access yet');
            else if (device.active)
                state = _('Active');
            else if (neutral)
                state = _('Normal speed');
            else
                state = _('Starting…');
            const row = new Adw.ActionRow({
                title: device.name,
                subtitle: kindLabels[device.kind] ?? '',
            });
            row.add_suffix(new Gtk.Label({label: state, css_classes: ['dim-label']}));
            return row;
        };

        const installRow = () => {
            const box = new Gtk.Box({
                orientation: Gtk.Orientation.VERTICAL,
                spacing: 6,
                margin_top: 12, margin_bottom: 12, margin_start: 12, margin_end: 12,
            });
            box.append(new Gtk.Label({label: _('Install the helper'), xalign: 0}));
            box.append(new Gtk.Label({
                label: _('Scrolling is rescaled by a small separate program. Run this once in a terminal, then come back here:'),
                wrap: true,
                xalign: 0,
                css_classes: ['dim-label', 'caption'],
            }));
            box.append(new Gtk.Label({
                label: INSTALL_COMMAND,
                selectable: true,
                wrap: true,
                xalign: 0,
                css_classes: ['monospace'],
            }));
            return new Adw.PreferencesRow({child: box, activatable: false});
        };

        const render = (probe, installed) => {
            for (const row of statusRows)
                status.remove(row);
            statusRows = [];

            const summary = summarize(probe, installed);
            const config = settingsConfig(settings);
            touchpadGroup.visible = summary.devices.some(device => device.kind === 'touchpad');
            stickGroup.visible = summary.devices.some(device => device.kind === 'pointingstick');
            const installRule = () =>
                authorize('Authorize', _('Authorization granted'));

            switch (summary.kind) {
            case 'helper-missing':
                statusRows.push(installRow());
                break;
            case 'helper-failed':
                statusRows.push(new Adw.ActionRow({
                    title: _('The helper could not be started'),
                    subtitle: _('Install it again with the command from its README, then reopen this window.'),
                }));
                break;
            case 'needs-authorization':
                statusRows.push(buttonRow(
                    _('Authorization needed'),
                    _('Let your session read the mouse, touchpad and pointing stick, and replay them with the new scroll speed. Asked once, with your password.'),
                    _('Authorize…'), installRule, true));
                break;
            case 'authorization-outdated':
                statusRows.push(buttonRow(
                    _('Authorization to renew'),
                    _('The one installed by an earlier version only covers mice, not touchpads and pointing sticks.'),
                    _('Authorize…'), installRule, true));
                break;
            case 'authorization-pending':
                statusRows.push(buttonRow(
                    _('Authorization installed, but not effective yet'),
                    _('Authorize again. If that does not help, restart the computer.'),
                    _('Authorize again…'), installRule, false));
                break;
            case 'uinput-missing':
                statusRows.push(new Adw.ActionRow({
                    title: _('The virtual input device is not available'),
                    subtitle: _('Restart the computer so that the uinput kernel module is loaded.'),
                }));
                break;
            case 'no-device':
                statusRows.push(new Adw.ActionRow({
                    title: _('No mouse, touchpad or pointing stick detected'),
                    subtitle: _('Plug in a mouse: it will be picked up within a few seconds.'),
                }));
                break;
            }
            for (const device of summary.devices)
                statusRows.push(deviceRow(device, kindIsNeutral(config, device.kind)));

            if (probe && probe.rule !== 'missing') {
                statusRows.push(buttonRow(
                    _('Remove the authorization'),
                    _('Deletes the udev rule. Access already granted lasts until the next restart.'),
                    _('Remove…'),
                    () => authorize('RemoveAuthorization', _('Authorization removed')), false));
            }
            for (const row of statusRows)
                status.add(row);
        };

        let probing = false;
        async function refresh() {
            if (probing || closed)
                return;
            probing = true;
            const {reply, installed} = await callHelper('Probe');
            probing = false;
            if (closed)
                return;
            let probe = null;
            try {
                probe = reply ? JSON.parse(reply) : null;
            } catch {
                // an unreadable report is shown as a helper that failed
            }
            render(probe, installed);
        }

        refresh();
        const timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, PROBE_INTERVAL_S, () => {
            refresh();
            return GLib.SOURCE_CONTINUE;
        });
        window.connect('close-request', () => {
            closed = true;
            GLib.Source.remove(timer);
            return false;
        });
        const tryIt = new Adw.PreferencesGroup({
            title: _('Try it'),
            description: _('Scroll here to feel the speed; changes apply immediately.'),
        });
        tryIt.add(testArea());
        page.add(tryIt);
    }
}
