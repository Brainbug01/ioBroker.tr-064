"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.Tr064Adapter = void 0;
/*
 * ioBroker tr-064 adapter
 *
 * Reads the main information of an AVM Fritz!Box over the TR-064 interface: call lists,
 * answering machine, phone book, presence of devices and the call monitor.
 *
 * Copyright (c) 2015-2023 soef <soef@gmx.net>
 * Copyright (c) 2023-2026 iobroker-community-adapters <iobroker-community-adapters@gmx.de>
 *
 * MIT License, see LICENSE
 */
const utils = __importStar(require("@iobroker/adapter-core"));
const mdns_discovery_1 = __importDefault(require("mdns-discovery"));
const devices_1 = require("./lib/devices");
const callmonitor_1 = require("./lib/callmonitor");
const calllist_1 = require("./lib/calllist");
const deflections_1 = require("./lib/deflections");
const help_1 = require("./lib/help");
const phonebook_1 = require("./lib/phonebook");
const presence_1 = require("./lib/presence");
const systemdata_1 = require("./lib/systemdata");
const tr064_1 = require("./lib/tr064");
const utils_1 = require("./lib/utils");
const mesh_1 = require("./lib/mesh");
const states_1 = require("./lib/states");
/** Default secret of `system.config` if the host has none */
const DEFAULT_SECRET = 'Zgfr56gFe87jJOM';
/** Milliseconds between two attempts to connect to the Fritz!Box */
const RECONNECT_INTERVAL = 30_000;
/** Milliseconds within which the connection (device and service descriptions) has to be set up */
const INIT_TIMEOUT = 60_000;
/**
 * Minimum milliseconds between two refreshes of the call lists and the answering machine messages
 * by the poll cycle. The call monitor refreshes right after every call; the poll cycle is the
 * fallback for an instance without call monitor or with a call monitor connection which was lost,
 * and it notices messages which were listened to in the meantime.
 */
const CALLS_REFRESH_INTERVAL = 60_000;
/** Milliseconds between two readings of the mesh topology and of the event log of the box */
const SLOW_REFRESH_INTERVAL = 60_000;
/** Number of events of the event log which are kept in `deviceLog.json` */
const DEVICE_LOG_ENTRIES = 50;
/** Longest name which `setHostName` sends to the box */
const MAX_HOST_NAME = 63;
/** `wlan` of the message `guestWlan` -> WLAN configuration of `TR064Client` */
const WLAN_QR_KINDS = {
    guest: 'wlanGuest',
    wlan24: 'wlan24',
    wlan50: 'wlan50',
    wlan52: 'wlan52',
    wlan60: 'wlan60',
};
const toBoolean = (val) => !!~~Number(val);
const toNumber = (val) => Number(val) || 0;
/** Text of an error of a callback, including the `timeout` of `CallbackTimers` */
function errorText(err) {
    if (err === 'timeout') {
        return 'no answer';
    }
    return err instanceof Error ? err.message : String(err);
}
class Tr064Adapter extends utils.Adapter {
    /** Object and state cache */
    devices;
    /** Cursor on the channel `states` */
    devStates;
    /** The `meta` object with the stored call lists */
    systemData;
    /** Timers which guard the answers of the box */
    callbackTimers = new utils_1.CallbackTimers();
    phonebook;
    tr064Client;
    deflections = null;
    callMonitor = null;
    mdns = null;
    /** Result of the last discovery for the admin */
    allDevices = [];
    allDevicesOnlyActive = undefined;
    /** Last known state per IP address - used by the mDNS detection */
    ipActive = {};
    initError = null;
    /** Last value written into `info.connection` - `connected` is taken by the base class */
    boxConnected = undefined;
    /** Number of connection attempts which failed in a row */
    connectAttempts = 0;
    connectTimer = null;
    pollingTimer = null;
    refreshCalllistTimeout = null;
    /** `Date.now()` of the last refresh of the call lists and messages */
    lastCallsRefresh = 0;
    lastSlowRefresh = 0;
    /** Last mesh topology which was read, for the admin (issue #383) */
    meshTopology = null;
    /** Persons, groups, guests and unknown devices below `presence`, created on the first connection */
    presence = null;
    /** Reading the mesh list failed - it is logged once */
    meshErrorLogged = false;
    /** Reading the event log failed - it is logged once */
    deviceLogErrorLogged = false;
    /** Keys of the events of the last reading of the event log, and the time of its newest event */
    deviceLogKeys = null;
    deviceLogNewest = '';
    /** Stops watching the credential of `config.credentialId` */
    unsubscribeCredential = null;
    constructor(options = {}) {
        super({ ...options, name: 'tr-064' });
        this.systemData = new systemdata_1.SystemData(this);
        this.on('ready', () => this.onReady());
        this.on('stateChange', (id, state) => this.onStateChange(id, state));
        this.on('message', obj => this.onMessage(obj));
        this.on('unload', callback => this.onUnload(callback));
    }
    onReady() {
        this.devices = new devices_1.Devices(this);
        void this.getForeignObject('system.config', (_err, systemConfig) => {
            if (this.config.credentialId) {
                void this.useCredential(this.config.credentialId);
                return;
            }
            if (this.config.password &&
                (!this.supportsFeature || !this.supportsFeature('ADAPTER_AUTO_DECRYPT_NATIVE'))) {
                this.config.password = this.decrypt(systemConfig?.native?.secret || DEFAULT_SECRET, this.config.password);
            }
            // eslint-disable-next-line no-control-regex
            if (/[\x00-\x08\x0E-\x1F\x80-\xFF]/.test(this.config.password)) {
                this.log.error('Password error: Please re-enter the password in Admin. Stopping');
                return;
            }
            void this.main();
        });
    }
    /**
     * Takes user and password from the central credential storage of the admin ("Settings ->
     * Credentials") instead of the instance configuration, and restarts the instance when the
     * credential is changed or deleted (issue #819)
     */
    async useCredential(id) {
        try {
            const credential = await utils.Credentials.getCredentials(this, id);
            this.config.user = credential.values.login ?? '';
            this.config.password = credential.values.password ?? '';
            this.unsubscribeCredential = await utils.Credentials.subscribeCredentials(this, id, (_id, changed) => {
                this.log.info(`The credential "${id}" was ${changed ? 'changed' : 'deleted'} - restarting`);
                this.restart();
            });
        }
        catch (err) {
            this.log.error(`Cannot read the credential "${id}": ${errorText(err).replace(/\.+$/, '')}. Select another credential in the tab "Options" or clear the field to use user and password of the instance. Stopping`);
            return;
        }
        if (!this.config.password) {
            this.log.error(`The credential "${id}" has no password. Select a credential with login and password. Stopping`);
            return;
        }
        this.log.debug(`Using user and password of the credential "${id}"`);
        void this.main();
    }
    onUnload(callback) {
        try {
            void this.unsubscribeCredential?.();
            this.unsubscribeCredential = null;
            if (this.pollingTimer) {
                this.clearTimeout(this.pollingTimer);
                this.pollingTimer = null;
            }
            if (this.refreshCalllistTimeout) {
                this.clearTimeout(this.refreshCalllistTimeout);
                this.refreshCalllistTimeout = null;
            }
            if (this.connectTimer) {
                this.clearTimeout(this.connectTimer);
                this.connectTimer = null;
            }
            this.tr064Client?.clearRingTimeout();
            this.callbackTimers.clearAll();
            this.callMonitor?.close();
            this.callMonitor = null;
            this.mdns?.close();
            this.mdns = null;
            callback();
        }
        catch {
            callback();
        }
    }
    onStateChange(id, state) {
        if (!state || !id.startsWith(`${this.namespace}.`)) {
            return;
        }
        if (this.initError) {
            this.log.warn('tr-064 adapter is not connected to a FritzBox, the command is ignored');
            return;
        }
        // the value may be a password, a phone number or a name - it is only logged with level silly
        this.log.debug(`State changed: ${id} (ack=${state.ack})`);
        this.log.silly(`State changed: ${id} = ${JSON.stringify(state)}`);
        if (!state.ack) {
            this.onCommandState(id, state);
        }
        else if (id.includes('callmonitor.lastCall.timestamp')) {
            // If multiple updates come we wait for 100ms stability
            if (this.refreshCalllistTimeout) {
                this.clearTimeout(this.refreshCalllistTimeout);
            }
            this.refreshCalllistTimeout =
                this.setTimeout(() => {
                    this.refreshCalllistTimeout = null;
                    this.refreshCalls();
                }, 100) ?? null;
        }
    }
    /** Handles a state which the user has written */
    onCommandState(id, state) {
        const as = id.split('.');
        if (as.length < 3) {
            return;
        }
        const cmd = as[3];
        switch (as[2]) {
            case states_1.CHANNEL_STATES: {
                const func = states_1.STATES[cmd]?.native?.func;
                const client = this.tr064Client;
                if (func && typeof client[func] === 'function' && state.val !== null && state.val !== undefined) {
                    const ret = client[func].call(this.tr064Client, state.val, () => { });
                    if (ret === true) {
                        this.devices.root.clear(id);
                    }
                }
                break;
            }
            case states_1.CHANNEL_CALLLISTS:
            case calllist_1.ROOT:
                if (cmd === 'htmlTemplate') {
                    if (state.val && this.systemData.native.callLists) {
                        this.systemData.native.callLists.htmlTemplate = state.val.toString();
                    }
                }
                else if (as[4] === 'count' && this.systemData.native.callLists) {
                    const list = this.systemData.native.callLists[cmd];
                    if (list) {
                        list.count = ~~Number(state.val);
                        // confirm the written value right away: the widgets offer a reset of the
                        // counter, the next poll would acknowledge it only up to a minute later
                        this.devices.root.set(`${as[2]}.${cmd}.count`, list.count);
                    }
                    // save system data in namespace
                    this.systemData.save();
                }
                return;
            case states_1.CHANNEL_PHONEBOOK:
                if (state.val) {
                    this.onPhonebook(cmd, state.val);
                }
                return;
            case deflections_1.CHANNEL_DEFLECTIONS:
                this.deflections?.onStateChange(cmd, as[4], state.val);
                break;
            default:
                return;
        }
    }
    onMessage(obj) {
        if (!obj) {
            return;
        }
        this.log.debug(`onMessage: ${obj.command} from ${obj.from}`);
        this.log.silly(`onMessage: ${JSON.stringify(obj)}`);
        switch (obj.command) {
            case 'help': {
                // the description of all commands for AI agents and scripts, also without a connection
                if (obj.callback) {
                    this.sendTo(obj.from, obj.command, { help: help_1.HELP, commands: help_1.COMMANDS }, obj.callback);
                }
                return;
            }
            case 'mesh': {
                // the mesh topology for the admin component (issue #383)
                if (!obj.callback) {
                    return;
                }
                const answer = (response) => {
                    this.sendTo(obj.from, obj.command, response, obj.callback);
                };
                if (!this.boxConnected || !this.tr064Client) {
                    answer({ error: 'not connected', nodes: [], links: [] });
                    return;
                }
                const canRename = this.tr064Client.canSetHostName();
                this.tr064Client.getMeshList(this.callbackTimers.wrap(15_000, (err, list) => {
                    if (err || !list) {
                        const error = errorText(err);
                        answer({
                            error: error === 'not supported' ? error : error || 'no mesh list',
                            nodes: [],
                            links: [],
                            canRename,
                        });
                        return;
                    }
                    // most boxes have no IP in the mesh list, the host list has it (issue #755)
                    this.getHostIps(hostIps => {
                        this.meshTopology = (0, mesh_1.buildMeshTopology)(list, this.config.devices, text => this.log.info(text), hostIps);
                        answer({ ...this.meshTopology, canRename });
                    });
                }));
                return;
            }
            case 'setHostName': {
                // renames a device in the box (X_AVM-DE_SetHostNameByMACAddress)
                const message = (typeof obj.message === 'object' && obj.message !== null ? obj.message : {});
                const mac = String(message.mac ?? '').trim();
                const name = String(message.name ?? '').trim();
                const answer = (response) => {
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, response, obj.callback);
                    }
                };
                if (!mac || !name) {
                    answer({ error: 'mac and name are required' });
                    return;
                }
                if (name.length > MAX_HOST_NAME) {
                    answer({ error: `the name must not be longer than ${MAX_HOST_NAME} characters` });
                    return;
                }
                if (!this.boxConnected || !this.tr064Client) {
                    answer({ error: 'not connected' });
                    return;
                }
                this.tr064Client.setHostName(mac, name, err => {
                    if (err) {
                        this.log.warn(`Cannot rename a device in the FritzBox: ${err.message}`);
                        this.log.silly(`setHostName ${mac} -> ${name}: ${err.message}`);
                        answer({ error: err.message });
                        return;
                    }
                    // the cached list of the button "Find a device" and the mesh are outdated now
                    this.allDevices = [];
                    this.lastSlowRefresh = 0;
                    this.log.debug('A device was renamed in the FritzBox');
                    this.log.silly(`setHostName: ${mac} -> ${name}`);
                    answer({});
                });
                return;
            }
            case 'guestWlan': {
                // access data of a WLAN for the QR code of the widgets - never into a state, never logged.
                // `{ wlan }` selects the WLAN, the guest WLAN without it (5.3.0 knew only that one)
                if (!obj.callback) {
                    return;
                }
                const answer = (response) => {
                    this.sendTo(obj.from, obj.command, response, obj.callback);
                };
                const requested = typeof obj.message === 'object' && obj.message !== null
                    ? obj.message.wlan
                    : undefined;
                const name = requested === undefined || requested === null || requested === '' ? 'guest' : requested;
                const kind = typeof name === 'string' && Object.hasOwn(WLAN_QR_KINDS, name)
                    ? WLAN_QR_KINDS[name]
                    : undefined;
                if (!kind) {
                    answer({ error: 'unknown wlan' });
                    return;
                }
                if (!this.boxConnected || !this.tr064Client) {
                    answer({ error: 'not connected' });
                    return;
                }
                this.tr064Client.getWlanInfo(kind, this.callbackTimers.wrap(15_000, (err, info) => {
                    if (err || !info) {
                        const error = err ? errorText(err) : 'no answer';
                        if (error !== 'not supported') {
                            this.log.warn(`Cannot read the WLAN (${kind}) for the QR code: ${error}`);
                        }
                        answer({ error });
                        return;
                    }
                    answer(info);
                }));
                return;
            }
            case 'presence': {
                // the persons and groups for the widgets
                if (obj.callback) {
                    const response = this.presence?.info() ?? { persons: [], groups: [] };
                    this.sendTo(obj.from, obj.command, response, obj.callback);
                }
                return;
            }
            case 'personList': {
                // the person picker of the ioBroker.devices tile (`autocompleteSendTo` wants an array)
                if (obj.callback) {
                    const names = (this.presence?.info().persons ?? [])
                        .map(person => person.name)
                        .sort((a, b) => a.localeCompare(b));
                    this.sendTo(obj.from, obj.command, names.map(name => ({ label: name, value: name })), obj.callback);
                }
                return;
            }
            case 'discovery': {
                let onlyActive;
                let reread;
                let asNative = false;
                let configured;
                if (typeof obj.message === 'object' && obj.message !== null) {
                    const message = obj.message;
                    onlyActive = message.onlyActive;
                    reread = message.reread;
                    asNative = !!message.native;
                    configured = message.devices;
                }
                if (!obj.callback) {
                    return;
                }
                if (!reread && this.allDevices.length > 0 && this.allDevicesOnlyActive === onlyActive) {
                    this.log.debug(`Discovery result: ${this.allDevices.length} devices`);
                    this.log.silly(`Discovery result: ${JSON.stringify(this.allDevices)}`);
                    this.sendDiscoveryResult(obj, this.allDevices, asNative, configured);
                    return;
                }
                if (!this.boxConnected || !this.tr064Client) {
                    // the search is always answered, otherwise the admin shows a timeout
                    this.log.warn('Search for devices: the adapter is not connected to the FritzBox');
                    this.sendDiscoveryResult(obj, [], asNative, configured);
                    return;
                }
                this.tr064Client.getHostList((err, hosts) => {
                    if (err) {
                        this.log.warn(`Search for devices: ${err.message}`);
                    }
                    const found = hosts
                        .map(host => ({
                        name: host.NewHostName,
                        ip: host.NewIPAddress,
                        mac: host.NewMACAddress,
                        active: !!~~Number(host.NewActive),
                    }))
                        .filter(device => device.mac && (!onlyActive || device.active));
                    if (!err) {
                        this.allDevices = found;
                        this.allDevicesOnlyActive = onlyActive;
                    }
                    this.log.debug(`Discovery result: ${found.length} devices`);
                    this.log.silly(`Discovery result: ${JSON.stringify(found)}`);
                    this.sendDiscoveryResult(obj, found, asNative, configured);
                });
                return;
            }
            default:
                this.log.warn(`Unknown command: ${obj.command}`);
                break;
        }
        if (obj.callback) {
            this.sendTo(obj.from, obj.command, obj.message, obj.callback);
        }
    }
    /**
     * Answers a `discovery` request.
     *
     * The admin asks with `native: true` and gets the device list of the configuration back,
     * completed by the found devices. Every other caller gets the found devices as a JSON string,
     * like all versions before.
     */
    sendDiscoveryResult(obj, found, asNative, configured) {
        if (!asNative) {
            this.sendTo(obj.from, obj.command, JSON.stringify(found), obj.callback);
            return;
        }
        const devices = (configured || []).filter(device => device.name || device.ip || device.mac);
        found.forEach(device => {
            const known = devices.find(entry => (0, utils_1.macsOverlap)(entry.mac || '', device.mac || ''));
            if (!known) {
                devices.push({ name: device.name, ip: device.ip, mac: device.mac });
            }
        });
        this.sendTo(obj.from, obj.command, { native: { devices } }, obj.callback);
    }
    setPhonebookStates(entry) {
        this.devices.root.set(`.${states_1.CHANNEL_PHONEBOOK}.number`, entry?.number ? entry.number : '');
        this.devices.root.set(`.${states_1.CHANNEL_PHONEBOOK}.name`, entry?.name ? entry.name : '');
        this.devices.root.set(`.${states_1.CHANNEL_PHONEBOOK}.image`, entry?.imageurl ? entry.imageurl : '');
        this.devices.update();
    }
    /** Resolves a number or a name in the phone book */
    onPhonebook(cmd, val) {
        if (!this.config.usePhonebook) {
            return;
        }
        switch (cmd) {
            case 'number':
                this.setPhonebookStates(this.phonebook.byNumber(String(val)));
                break;
            case 'name':
                this.setPhonebookStates(this.phonebook.byName(String(val)));
                break;
            case 'command':
                break;
        }
    }
    /** Creates the channels and all states which do not depend on the box */
    createObjects(cb) {
        this.devStates.setDevice(states_1.CHANNEL_CALLLISTS, { common: { name: 'Call lists', role: 'device' }, native: {} });
        if (this.config.calllists.use) {
            const htmlTemplate = this.systemData.native.callLists?.htmlTemplate || '';
            this.log.debug(`Initialize HTML template: ${htmlTemplate}`);
            this.devices.root.createNew(calllist_1.S_HTML_TEMPLATE, htmlTemplate);
        }
        this.devStates.setDevice(states_1.CHANNEL_DEVICES, { common: { name: 'Devices', role: 'device' }, native: {} });
        this.devStates.setDevice(states_1.CHANNEL_CALLMONITOR, { common: { name: 'Call monitor', role: 'device' }, native: {} });
        this.devStates.setDevice(states_1.CHANNEL_PHONEBOOK, { common: { name: 'Phone book', role: 'device' }, native: {} });
        for (const i in states_1.PB_STATES) {
            const st = { ...states_1.PB_STATES[i] };
            this.devStates.createNew(st.name, st);
        }
        this.devStates.setDevice(states_1.CHANNEL_STATES, {
            common: { name: 'States and commands', role: 'device' },
            native: {},
        });
        for (const i in states_1.STATES) {
            // the states of a band which the box does not have are not created
            if ((i.startsWith('wlan50') && !this.tr064Client.wlan50) ||
                (i.startsWith('wlan52') && !this.tr064Client.wlan52) ||
                (i.startsWith('wlan60') && !this.tr064Client.wlan60)) {
                continue;
            }
            const st = { ...states_1.STATES[i] };
            this.devStates.createNew(st.name, st);
        }
        this.devices.update(cb);
    }
    /** The configured device with this MAC address (or one of these addresses) */
    findDeviceByMac(mac) {
        return this.config.devices.find(entry => (0, utils_1.macsOverlap)(entry.mac || '', mac));
    }
    /**
     * Name of the channel of a configured device below `devices`: the name of the configuration
     * with `useConfiguredNames`, otherwise (and for a device without name) the name in the box.
     *
     * @param entry the device of the configuration
     * @param hostName the name of the device in the box, by default the one of the last answer
     */
    deviceChannelName(entry, hostName = entry.lastResult?.NewHostName) {
        return (this.config.useConfiguredNames && entry.channelName) || hostName || undefined;
    }
    /** Moves `dev` to the channel of a configured device, the channel is created if it is missing */
    setDeviceChannel(dev, entry, device) {
        const name = this.deviceChannelName(entry, device.NewHostName) || '';
        dev.setChannelEx(name, {
            common: { name: `${name} (${device.NewIPAddress})`, role: 'channel' },
            native: { mac: entry.mac },
        });
    }
    /**
     * Gives every configured device the name of its channel, if the objects are named after the
     * configuration. Characters which are not allowed in an object ID are replaced, a name which
     * occurs twice gets a number, so that two devices never write into the same channel.
     */
    prepareDeviceNames() {
        if (!this.config.useConfiguredNames) {
            return;
        }
        const used = new Set();
        const duplicates = new Set();
        for (const entry of this.config.devices) {
            const name = (entry.name || '').trim().replace(this.FORBIDDEN_CHARS, '_');
            if (!name) {
                continue;
            }
            let channelName = name;
            for (let n = 2; used.has((0, utils_1.normalizedName)(channelName)); n++) {
                channelName = `${name}_${n}`;
                duplicates.add(entry.name);
            }
            used.add((0, utils_1.normalizedName)(channelName));
            entry.channelName = channelName;
        }
        if (duplicates.size) {
            this.log.warn(`Several devices in the tab "Devices" have the same name (${[...duplicates].join(', ')}), their objects get a number at the end. Give them different names`);
        }
    }
    deleteStates(list, callback) {
        if (!list.length) {
            callback?.();
            return;
        }
        const id = list.shift();
        this.delForeignObject(id, () => setImmediate(() => this.deleteStates(list, callback)));
    }
    deleteDevices(list, callback) {
        if (!list.length) {
            callback?.();
            return;
        }
        const id = list.shift();
        this.getObjectView('system', 'state', { startkey: `${id}.`, endkey: `${id}.香` }, (_err, res) => {
            const ids = res ? res.rows.map(el => el.id) : [];
            this.deleteStates(ids, () => this.delForeignObject(id, () => setImmediate(() => this.deleteDevices(list, callback))));
        });
    }
    /**
     * Removes the objects of devices which are not configured any more.
     *
     * With `useConfiguredNames` also the channel of a configured device which has another name -
     * the objects were created with the name in the box before, or the device was renamed.
     */
    deleteUnusedDevices(callback) {
        const ch = `${this.namespace}.${states_1.CHANNEL_DEVICES}`;
        this.getObjectView('system', 'state', { startkey: `${ch}.`, endkey: `${ch}.香` }, (err, res) => {
            if (err || !res) {
                callback?.(err);
                return;
            }
            const toDelete = [];
            res.rows.forEach(o => {
                if (o.id.endsWith('.jsonDeviceList')) {
                    return;
                }
                const native = o.value?.native;
                const channel = o.id.substring(ch.length + 1);
                if (!native?.mac) {
                    // old device, without native.mac
                    if (!channel.includes('.')) {
                        toDelete.push(o.id);
                    }
                    return;
                }
                const entry = this.findDeviceByMac(native.mac);
                if (!entry) {
                    toDelete.push(o.id);
                }
                else if (this.config.useConfiguredNames &&
                    entry.channelName &&
                    channel !== (0, utils_1.normalizedName)(entry.channelName)) {
                    this.log.info(`Device "${entry.name}": the objects are created with the name of the tab "Devices" now, the old objects are deleted`);
                    this.log.silly(`Device "${entry.name}": ${o.id} is deleted`);
                    toDelete.push(o.id);
                }
            });
            this.deleteDevices(toDelete, callback);
        });
    }
    /** Writes the presence states of one device */
    setActive(dev, val, ip, mac) {
        const active = !!~~Number(val);
        if (ip !== undefined && this.ipActive[ip] !== active) {
            this.ipActive[ip] = active;
        }
        if (!dev.set('active', active)) {
            return; // state not changed
        }
        const dts = new Date();
        const sts = dts.toLocaleString();
        const ts = ~~(dts.getTime() / 1000);
        if (active) {
            dev.set('lastActive', sts);
            dev.set('lastActive-ts', ts);
            dev.set('lastIP', ip);
            dev.set('lastMAC-address', mac);
        }
        else {
            dev.set('lastInactive', sts);
            dev.set('lastInactive-ts', ts);
        }
        dev.set('', active);
    }
    /** Creates the objects of all configured devices */
    createConfiguredDevices(callback) {
        this.log.debug('createConfiguredDevices');
        const dev = new devices_1.CDevice(this.devices, states_1.CHANNEL_DEVICES, '');
        const arr = [];
        if (this.config.jsonDeviceList && !this.config.devices.length) {
            this.log.info('"Create JSON device list" is switched on, but no devices are configured in the tab "Devices" - the list stays empty');
        }
        this.tr064Client.forEachConfiguredDevice((device, entry) => {
            if (!device || !entry) {
                if (this.config.jsonDeviceList) {
                    dev.setChannelEx();
                    dev.set('jsonDeviceList', {
                        common: { name: 'jsonDeviceList', type: 'json', role: 'state' },
                        val: JSON.stringify(arr),
                    });
                }
                this.devices.update(callback);
                return;
            }
            this.setDeviceChannel(dev, entry, device);
            this.setActive(dev, device.NewActive, device.NewIPAddress, device.NewMACAddress);
            arr.push({
                active: !!~~Number(device.NewActive),
                ip: device.NewIPAddress,
                name: this.deviceChannelName(entry, device.NewHostName) || '',
                mac: entry.mac,
            });
        }, 
        // a device which the box does not know is listed as inactive instead of being left out
        entry => arr.push({ active: false, ip: entry.ip, name: entry.name, mac: entry.mac }));
    }
    /** Updates the presence states of all configured devices */
    updateDevices(callback) {
        this.log.debug('updateDevices');
        const dev = new devices_1.CDevice(this.devices, states_1.CHANNEL_DEVICES, '');
        const arr = [];
        this.tr064Client.forEachConfiguredDevice((device, entry) => {
            if (!device || !entry) {
                if (this.config.jsonDeviceList) {
                    dev.setChannelEx();
                    dev.set('jsonDeviceList', JSON.stringify(arr));
                }
                this.devices.update(callback);
                return;
            }
            this.log.silly(`forEachConfiguredDevice: ${JSON.stringify(device)}`);
            this.setDeviceChannel(dev, entry, device);
            this.setActive(dev, device.NewActive, device.NewIPAddress, device.NewMACAddress);
            if (this.config.jsonDeviceList) {
                arr.push({
                    active: !!~~Number(device.NewActive),
                    ip: device.NewIPAddress,
                    name: this.deviceChannelName(entry, device.NewHostName) || '',
                    mac: entry.mac,
                });
            }
        }, entry => {
            if (this.config.jsonDeviceList) {
                arr.push({ active: false, ip: entry.ip, name: entry.name, mac: entry.mac });
            }
        });
    }
    updateDeflections(callback) {
        if (this.deflections) {
            this.deflections.get(callback);
        }
        else {
            callback();
        }
    }
    /** Reads the call lists and the number of new answering machine messages, and remembers when */
    refreshCalls() {
        this.lastCallsRefresh = Date.now();
        this.tr064Client.refreshCalllist();
        this.tr064Client.refreshTAMMessages();
    }
    /** Reads the mesh topology and the event log of the box, and remembers when */
    refreshSlow() {
        this.lastSlowRefresh = Date.now();
        if (this.config.useMesh && this.config.useDevices && this.config.devices.length) {
            this.refreshAccessPoints();
        }
        if (this.config.useDeviceLog) {
            this.refreshDeviceLog();
        }
    }
    /**
     * Reads the IPv4 addresses of the host list by MAC address (upper case). `callback` is called
     * exactly once; if the list cannot be read, the map is empty.
     */
    getHostIps(callback) {
        this.tr064Client.getHostListXml(this.callbackTimers.wrap(10_000, (err, hosts) => {
            const hostIps = new Map();
            if (err) {
                this.log.debug(`Cannot read the host list for the IP addresses of the mesh: ${errorText(err)}`);
            }
            for (const host of hosts || []) {
                const mac = String(host.NewMACAddress || '')
                    .trim()
                    .toUpperCase();
                const ip = String(host.NewIPAddress || '').trim();
                if (mac && ip) {
                    hostIps.set(mac, ip);
                }
            }
            callback(hostIps);
        }));
    }
    /**
     * Writes `accessPoint` and `connection` of every configured device: the box or repeater it is
     * connected to and the band or LAN (issue #383).
     */
    refreshAccessPoints() {
        this.tr064Client.getMeshList(this.callbackTimers.wrap(15_000, (err, list) => {
            if (err || !list) {
                if (!this.meshErrorLogged) {
                    this.meshErrorLogged = true;
                    this.log.info(`Cannot read the mesh topology of the FritzBox, the access points of the devices are not shown: ${errorText(err)}`);
                }
                return;
            }
            this.meshErrorLogged = false;
            const topology = (0, mesh_1.buildMeshTopology)(list, this.config.devices, text => this.log.info(text));
            this.meshTopology = topology;
            const dev = new devices_1.CDevice(this.devices, states_1.CHANNEL_DEVICES, '');
            for (const entry of this.config.devices) {
                // the channel of a device exists only when the box knows it
                if (!entry.lastResult) {
                    continue;
                }
                const accessPoint = (0, mesh_1.findAccessPoint)(topology, entry);
                this.setDeviceChannel(dev, entry, entry.lastResult);
                dev.set('accessPoint', {
                    val: accessPoint?.name ?? '',
                    common: {
                        name: 'Access point (FRITZ!Box or repeater)',
                        type: 'string',
                        role: 'text',
                        write: false,
                    },
                });
                dev.set('connection', {
                    val: accessPoint?.connection ?? '',
                    common: {
                        name: 'Connection: 2.4 GHz, 5 GHz, 6 GHz or LAN',
                        type: 'string',
                        role: 'text',
                        write: false,
                    },
                });
            }
            this.devices.update();
        }));
    }
    /**
     * Reads the event log of the box into `deviceLog.json` and writes the events which came since
     * the last reading into `deviceLog.newEvents` (issue #444). After a start the events up to the
     * last run are known from `deviceLog.json`.
     */
    refreshDeviceLog() {
        const key = (e) => `${e.date}|${e.time}|${e.id}|${e.msg}`;
        // `dd.mm.yy` and `hh:mm:ss` as sortable text
        const time = (e) => {
            const m = /^(\d\d)\.(\d\d)\.(\d\d)$/.exec(e.date);
            return m ? `${m[3]}${m[2]}${m[1]}${e.time}` : '';
        };
        const newest = (events) => events.reduce((max, e) => (time(e) > max ? time(e) : max), '');
        this.tr064Client.getDeviceLog(this.callbackTimers.wrap(15_000, (err, events) => {
            if (err || !events) {
                if (!this.deviceLogErrorLogged) {
                    this.deviceLogErrorLogged = true;
                    this.log.info(`Cannot read the event log of the FritzBox: ${errorText(err)}`);
                }
                return;
            }
            this.deviceLogErrorLogged = false;
            if (!this.deviceLogKeys) {
                let stored = [];
                try {
                    const val = this.devices.getval(`${states_1.CHANNEL_DEVICELOG}.json`);
                    stored = typeof val === 'string' && val ? JSON.parse(val) : [];
                }
                catch {
                    // a broken value is replaced below
                }
                const known = Array.isArray(stored) && stored.length ? stored : events;
                this.deviceLogKeys = new Set(known.map(key));
                this.deviceLogNewest = newest(known);
            }
            const keys = this.deviceLogKeys;
            const fresh = events.filter(e => !keys.has(key(e)) && time(e) >= this.deviceLogNewest);
            this.deviceLogKeys = new Set(events.map(key));
            this.deviceLogNewest = newest(events) || this.deviceLogNewest;
            // the events contain addresses and names
            this.log.debug(`Event log: ${events.length} events, ${fresh.length} new`);
            this.log.silly(`Event log new: ${JSON.stringify(fresh)}`);
            const dev = new devices_1.CDevice(this.devices, states_1.CHANNEL_DEVICELOG, 'Event log');
            dev.set('json', {
                val: JSON.stringify(events.slice(0, DEVICE_LOG_ENTRIES)),
                common: { name: 'Last events of the event log', type: 'string', role: 'json', write: false },
            });
            if (fresh.length || !this.devices.get(`${states_1.CHANNEL_DEVICELOG}.newEvents`)) {
                dev.set('newEvents', {
                    val: JSON.stringify(fresh),
                    common: {
                        name: 'Events since the last reading',
                        type: 'string',
                        role: 'json',
                        write: false,
                    },
                });
            }
            this.devices.update();
        }));
    }
    /** Reads everything from the box which is polled cyclically */
    updateAll() {
        this.log.debug('in updateAll');
        if (Date.now() - this.lastCallsRefresh >= CALLS_REFRESH_INTERVAL) {
            this.refreshCalls();
        }
        if (Date.now() - this.lastSlowRefresh >= SLOW_REFRESH_INTERVAL) {
            this.refreshSlow();
        }
        const names = [
            {
                func: 'getExternalIPAddress',
                state: states_1.STATES.externalIP.name,
                result: 'NewExternalIPAddress',
                format: val => val,
            },
            {
                func: 'getExternalIPv6Address',
                state: states_1.STATES.externalIPv6.name,
                result: 'NewExternalIPv6Address',
                format: val => val,
            },
            {
                func: 'getExternalIPv6Prefix',
                state: states_1.STATES.externalIPv6Prefix.name,
                result: 'NewIPv6Prefix',
                format: val => val,
            },
            {
                func: 'getWLAN',
                state: states_1.STATES.wlan24.name,
                result: 'NewEnable',
                format: toBoolean,
                // the state of the WLAN button - older firmware does not report it
                more: [{ state: states_1.STATES.wlan.name, result: 'NewX_AVM-DE_WLANGlobalEnable', format: toBoolean }],
            },
            { func: 'getWLAN5', state: states_1.STATES.wlan50.name, result: 'NewEnable', format: toBoolean },
            { func: 'getWLAN52', state: states_1.STATES.wlan52.name, result: 'NewEnable', format: toBoolean },
            { func: 'getWLAN6', state: states_1.STATES.wlan60.name, result: 'NewEnable', format: toBoolean },
            { func: 'getWLANGuest', state: states_1.STATES.wlanGuest.name, result: 'NewEnable', format: toBoolean },
            {
                func: 'getWANLink',
                state: states_1.STATES.wanAccessType.name,
                result: 'NewWANAccessType',
                format: val => String(val).replace(/^X_AVM-DE_/, ''),
                more: [
                    { state: states_1.STATES.wanLinkStatus.name, result: 'NewPhysicalLinkStatus', format: val => val },
                    { state: states_1.STATES.wanProvider.name, result: 'NewX_AVM-DE_Provider', format: val => val },
                    {
                        state: states_1.STATES.wanDownstreamMax.name,
                        result: 'NewLayer1DownstreamMaxBitRate',
                        format: toNumber,
                    },
                    { state: states_1.STATES.wanUpstreamMax.name, result: 'NewLayer1UpstreamMaxBitRate', format: toNumber },
                ],
            },
            {
                func: 'getWANTraffic',
                state: states_1.STATES.wanBytesSent.name,
                result: 'sent',
                format: toNumber,
                more: [
                    { state: states_1.STATES.wanBytesReceived.name, result: 'received', format: toNumber },
                    { state: states_1.STATES.wanSendRate.name, result: 'sendRate', format: toNumber },
                    { state: states_1.STATES.wanReceiveRate.name, result: 'receiveRate', format: toNumber },
                ],
            },
        ];
        let i = 0;
        let anySuccess = false;
        const doIt = () => {
            if (i >= names.length) {
                // the box is only counted as connected while it really answers
                void this.setConnected(anySuccess);
                this.devStates.set('reboot', false);
                this.devices.update(err => {
                    if (err && err !== -1) {
                        this.log.error(`updateAll: ${err}`);
                    }
                    // the timer starts the next poll even if the box never answers
                    const guarded = this.callbackTimers.wrap(3000, () => {
                        if (this.config.pollingInterval) {
                            if (this.pollingTimer) {
                                this.clearTimeout(this.pollingTimer);
                            }
                            this.pollingTimer =
                                this.setTimeout(() => {
                                    this.pollingTimer = null;
                                    this.updateAll();
                                }, this.config.pollingInterval * 1000) ?? null;
                        }
                    });
                    this.updateDeflections(() => guarded(null, null));
                });
                return;
            }
            const name = names[i++];
            const client = this.tr064Client;
            const read = client[name.func];
            if (typeof read !== 'function') {
                doIt();
                return;
            }
            // the methods of the client use `this`, so they must not be called detached
            read.call(this.tr064Client, this.callbackTimers.wrap(3000, (err, res) => {
                if (!err && res) {
                    anySuccess = true;
                    // a value which the box does not report is not written
                    for (const out of [name, ...(name.more || [])]) {
                        if (res[out.result] !== undefined) {
                            this.devStates.set(out.state, out.format(res[out.result]));
                        }
                    }
                }
                this.setTimeout(doIt, 10);
            }));
        };
        this.tr064Client.setABIndex();
        const updatePresence = () => (this.presence ? this.presence.update(doIt) : doIt());
        if (this.config.useDevices) {
            this.updateDevices(updatePresence);
        }
        else {
            updatePresence();
        }
    }
    /** Detects the presence of a device by its mDNS announcements */
    runMDNS() {
        if (!this.config.useMDNS) {
            return;
        }
        const dev = new devices_1.CDevice(this.devices, states_1.CHANNEL_DEVICES, '');
        const mdns = (0, mdns_discovery_1.default)();
        this.mdns = mdns;
        mdns.on('message', (message, rinfo) => {
            if (!message || !rinfo) {
                return;
            }
            if (this.ipActive[rinfo.address] !== false) {
                return;
            }
            this.ipActive[rinfo.address] = true;
            const d = this.config.devices.find(device => device.ip === rinfo.address);
            // the same channel as the poll, not one of its own
            const channelName = d && this.deviceChannelName(d);
            if (d && channelName) {
                dev.setChannelEx(channelName);
                this.setActive(dev, true);
                this.devices.update();
                this.log.debug('mDNS: a configured device is active again');
                this.log.silly(`mDNS: ${d.name} (${rinfo.address}) is active again`);
            }
        });
        // The library keeps its sockets open (`setOptions()` forces a timeout of 0 without
        // `find`), so they have to be closed in `onUnload()`.
        mdns.run();
    }
    /** Brings the configuration into the form which the adapter expects */
    normalizeConfigVars() {
        if (!this.config.calllists) {
            this.config.calllists = this.ioPack.native.calllists;
        }
        (0, calllist_1.normalizeConfig)(this.config.calllists);
        this.log.debug(`Calllist Config after normalizing: ${JSON.stringify(this.config.calllists)}`);
        this.config.pollingInterval = ~~Number(this.config.pollingInterval);
        this.config.port = ~~Number(this.config.port);
        this.config.useCallMonitor = !!~~Number(this.config.useCallMonitor);
        this.config.useDevices = !!~~Number(this.config.useDevices);
        this.config.usePhonebook = !!~~Number(this.config.usePhonebook);
        if (this.config.useMDNS === undefined) {
            this.config.useMDNS = true;
        }
        if (this.config.useDeflectionOptions === undefined) {
            this.config.useDeflectionOptions = true;
        }
        // older instances do not have the option: their objects keep the names of the box
        this.config.useConfiguredNames = !!this.config.useConfiguredNames;
        if (this.config.useMesh === undefined) {
            this.config.useMesh = true;
        }
        this.config.useDeviceLog = !!this.config.useDeviceLog;
        this.config.updateUnchanged = !!this.config.updateUnchanged;
        if (!Array.isArray(this.config.phonebooksByNumber)) {
            this.config.phonebooksByNumber = [];
        }
        if (!Array.isArray(this.config.devices)) {
            this.config.devices = [];
        }
        this.prepareDeviceNames();
        if (!Array.isArray(this.config.persons)) {
            this.config.persons = [];
        }
        this.config.presenceDelay = Math.max(0, Number(this.config.presenceDelay) || 0);
        this.config.presenceHistory = ~~Number(this.config.presenceHistory) || 50;
        this.config.presenceGuests = !!this.config.presenceGuests;
        this.config.presenceUnknown = !!this.config.presenceUnknown;
    }
    async main() {
        this.devStates = new devices_1.CDevice(this.devices, '', '');
        this.devStates.setDevice(states_1.CHANNEL_STATES, {
            common: { name: 'States and commands', role: 'device' },
            native: {},
        });
        this.normalizeConfigVars();
        this.devices.updateUnchanged = this.config.updateUnchanged;
        this.deleteUnusedDevices();
        this.phonebook = new phonebook_1.Phonebook(this);
        await this.systemData.load();
        await this.setObjectNotExistsAsync('info.connection', {
            type: 'state',
            common: {
                name: 'Connected to the Fritz!Box',
                type: 'boolean',
                role: 'indicator.connected',
                read: true,
                write: false,
                def: false,
            },
            native: {},
        });
        await this.setConnected(false);
        this.tr064Client = new tr064_1.TR064Client(this, this.config.user, this.config.password, this.config.ip || this.config.iporhost, this.config.port);
        this.connect();
    }
    /**
     * Connects to the Fritz!Box.
     *
     * A box which cannot be reached is not a reason to stop: it may be rebooting or the network
     * may not be up yet. The attempt is therefore repeated until it works; only then the objects
     * are created and the polling starts.
     */
    connect() {
        // without a limit, a description which the box never delivers would stop the adapter silently
        const initialized = this.callbackTimers.wrap(INIT_TIMEOUT, err => {
            const error = err === 'timeout' ? `no complete answer from the FritzBox within ${INIT_TIMEOUT / 1000} seconds` : err;
            this.initError = error;
            if (error) {
                this.onConnectionFailed(error);
                return;
            }
            void this.setConnected(true);
            this.connectAttempts = 0;
            // the objects first, so that the refresh writes into objects with their full definition
            this.createObjects();
            this.devStates.set(states_1.STATES.boxModel.name, this.tr064Client.boxInfo.model);
            this.devStates.set(states_1.STATES.boxFirmware.name, this.tr064Client.boxInfo.firmware);
            this.refreshCalls();
            if (!this.presence) {
                this.presence = new presence_1.Presence(this, this.tr064Client);
                this.presence.init().catch(e => this.log.warn(`Cannot create the presence objects: ${errorText(e)}`));
            }
            this.createConfiguredDevices(() => {
                this.phonebook.start(this.tr064Client.sslDevice, { return: !this.config.usePhonebook }, () => {
                    if (this.pollingTimer) {
                        this.clearTimeout(this.pollingTimer);
                    }
                    this.pollingTimer =
                        this.setTimeout(() => {
                            this.pollingTimer = null;
                            this.updateAll();
                        }, 2000) ?? null;
                    if (this.config.useCallMonitor) {
                        this.callMonitor = new callmonitor_1.CallMonitor(this, this.devices, this.phonebook);
                    }
                    this.runMDNS();
                    this.subscribeStates('*');
                });
            });
            if (this.config.useDeflectionOptions) {
                this.deflections = new deflections_1.Deflections(this.tr064Client.sslDevice, this, this.devices);
            }
        });
        this.tr064Client.init(err => initialized(err ?? null, null));
    }
    /** Logs a failed connection attempt and schedules the next one */
    onConnectionFailed(err) {
        void this.setConnected(false);
        if (!this.connectAttempts) {
            // explain the problem once, the repeated attempts must not fill up the log
            this.log.error(`${err} - ${JSON.stringify(err)}`);
            this.log.error('~');
            if (typeof err === 'object' && err.loginRejected) {
                // a restart of the box does not help here (issue #527)
                this.log.error('~~ The FritzBox refused the login.');
                const where = this.config.credentialId
                    ? `of the credential "${this.config.credentialId}" (admin "Settings -> Credentials")`
                    : 'in the tab "Options"';
                this.log.error(`~~ Check user and password ${where} and that the user has at least one right in the FritzBox.`);
                this.log.error('~~ After wrong logins the FritzBox blocks further logins for a while.');
            }
            else {
                this.log.error('~~ Cannot connect to your FritzBox.');
                this.log.error('~~ If configuration, network, IP address, etc. ok, try to restart your FritzBox');
            }
            this.log.error(`~~ The connection is retried every ${RECONNECT_INTERVAL / 1000} seconds`);
            this.log.error('~');
        }
        else {
            this.log.debug(`Attempt ${this.connectAttempts + 1} to connect to the FritzBox failed: ${err}`);
        }
        this.connectAttempts++;
        if (this.connectTimer) {
            this.clearTimeout(this.connectTimer);
        }
        this.connectTimer =
            this.setTimeout(() => {
                this.connectTimer = null;
                this.connect();
            }, RECONNECT_INTERVAL) ?? null;
    }
    /** Writes `info.connection` if the state changed */
    async setConnected(connected) {
        if (this.boxConnected === connected) {
            return;
        }
        this.boxConnected = connected;
        await this.setState('info.connection', connected, true);
    }
}
exports.Tr064Adapter = Tr064Adapter;
// http://192.168.1.1:49000/tr64desc.xml
if (require.main !== module) {
    // Export the constructor in compact mode
    module.exports = (options) => new Tr064Adapter(options);
}
else {
    // otherwise start the instance directly
    (() => new Tr064Adapter())();
}
//# sourceMappingURL=main.js.map