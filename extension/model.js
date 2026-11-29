// SPDX-License-Identifier: GPL-2.0-or-later
// Pure helpers shared by the extension and its preferences.
import GLib from 'gi://GLib';

// Where scroll-speed-helper answers on the session bus.
export const BUS_NAME = 'io.github.d101c.ScrollSpeed';
export const OBJECT_PATH = '/io/github/d101c/ScrollSpeed';
export const INTERFACE = 'io.github.d101c.ScrollSpeed1';

// What installs the helper, shown in the preferences while it is missing.
export const INSTALL_COMMAND = 'pipx install scroll-speed-helper && scroll-speed-helper setup';

export const FACTOR_MIN = 0.1;
export const FACTOR_MAX = 5;
export const SLIDER_MIN = Math.log2(FACTOR_MIN);
export const SLIDER_MAX = Math.log2(FACTOR_MAX);

const FACTOR_STEP = 0.05;
// The slider snaps to the normal speed when it lands this close to it, which
// makes 1× an easy target (a 0.05 step alone would be a few pixels wide).
const SNAP_TO_NORMAL = 0.07;

function clamp(value, low, high) {
    return Math.max(low, Math.min(high, value));
}

// The slider is logarithmic so that ×0.5 and ×2 sit at the same distance from
// the normal speed.
export function sliderToFactor(position) {
    const raw = 2 ** position;
    if (Math.abs(raw - 1) < SNAP_TO_NORMAL)
        return 1;
    const factor = Math.round(raw / FACTOR_STEP) * FACTOR_STEP;
    return Number(clamp(factor, FACTOR_MIN, FACTOR_MAX).toFixed(2));
}

export function factorToSlider(factor) {
    return clamp(Math.log2(factor), SLIDER_MIN, SLIDER_MAX);
}

export function formatFactor(factor, locale = undefined) {
    return `${factor.toLocaleString(locale, {maximumFractionDigits: 2})}×`;
}

export const KINDS = ['mouse', 'touchpad', 'pointingstick'];

// The configuration understood by the helper.
export function helperConfig({
    enabled, vertical, horizontalLinked, horizontal, acceleration,
    touchpad = 1, pointingstick = 1,
}) {
    return {
        enabled,
        vertical,
        horizontal: horizontalLinked ? vertical : horizontal,
        acceleration,
        touchpad,
        pointingstick,
    };
}

// The same, read from the extension's GSettings.
export function settingsConfig(settings) {
    return helperConfig({
        enabled: settings.get_boolean('enabled'),
        vertical: settings.get_double('vertical-factor'),
        horizontalLinked: settings.get_boolean('horizontal-linked'),
        horizontal: settings.get_double('horizontal-factor'),
        acceleration: settings.get_double('acceleration'),
        touchpad: settings.get_double('touchpad-factor'),
        pointingstick: settings.get_double('pointingstick-factor'),
    });
}

// The same, as the argument of the helper's SetConfig method: (a{sv}).
export function configVariant(config) {
    const entries = {enabled: GLib.Variant.new_boolean(config.enabled)};
    for (const key of ['vertical', 'horizontal', 'acceleration', 'touchpad', 'pointingstick'])
        entries[key] = GLib.Variant.new_double(config[key]);
    return new GLib.Variant('(a{sv})', [entries]);
}

// True when devices of that kind are left at their normal speed.
export function kindIsNeutral(config, kind) {
    if (!config.enabled)
        return true;
    if (kind === 'mouse')
        return config.vertical === 1 && config.horizontal === 1 && config.acceleration === 0;
    return config[kind] === 1;
}

export function isNeutral(config) {
    return KINDS.every(kind => kindIsNeutral(config, kind));
}

// Turns the helper's Probe report into what the preferences should show.
// `probe` is null when the helper did not answer; `installed` tells whether
// the session bus knows it at all. The report carries the state of the udev
// rule: 'missing', 'outdated' (written by a version that handled fewer
// devices) or 'current'.
export function summarize(probe, installed = true) {
    if (!probe)
        return {kind: installed ? 'helper-failed' : 'helper-missing', devices: []};

    const devices = probe.devices ?? [];
    const rule = probe.rule ?? 'missing';
    // No /dev/uinput at all: the kernel module is not loaded, and authorizing
    // again would not change that.
    if (probe.uinput === 'missing' && rule !== 'missing')
        return {kind: 'uinput-missing', devices};
    const blocked = probe.uinput !== 'ok' || devices.some(device => !device.access);
    if (blocked) {
        const kind = {
            missing: 'needs-authorization',
            outdated: 'authorization-outdated',
            current: 'authorization-pending',
        }[rule];
        return {kind, devices};
    }
    if (devices.length === 0)
        return {kind: 'no-device', devices};
    return {kind: 'ready', devices};
}
