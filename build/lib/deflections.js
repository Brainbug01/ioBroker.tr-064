"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Deflections = exports.CHANNEL_DEFLECTIONS = void 0;
/** Call forwardings ("Rufumleitungen") of the Fritz!Box */
const xml2js_1 = require("xml2js");
const devices_1 = require("./devices");
const utils_1 = require("./utils");
/** Channel below which the call forwardings are created */
exports.CHANNEL_DEFLECTIONS = 'callForwarding';
const parser = new xml2js_1.Parser({
    explicitArray: false,
    mergeAttrs: true,
    normalizeTags: true,
    ignoreAttrs: true,
});
/** Whether a value of an answer is an XML list (`<List>`), also with XML declaration or an empty list */
function isXmlList(value) {
    return typeof value === 'string' && /^\s*(<\?xml[^>]*\?>\s*)?<List[\s>/]/.test(value);
}
/**
 * Creates the wrapped actions of one service in `dest`.
 *
 * Some actions of the box answer with a single string which contains an XML list. Those are
 * converted into an array here, so that the caller always gets the same shape.
 */
function getFunctions(dest, source, path, options) {
    let services = source;
    if (typeof source.services === 'object') {
        services = source.services;
    }
    const actions = (0, utils_1.getProp)(services, path.endsWith('.actions') ? path : `${path}.actions`);
    if (!actions) {
        return false;
    }
    function getFunction(funcName) {
        const func = actions[funcName];
        return function (...args) {
            const len = args.length - 1;
            const cb = len >= 0 ? args[len] : undefined;
            if (typeof cb === 'function') {
                args[len] = function (err, data) {
                    if (err || !data) {
                        if (cb.length >= 2) {
                            cb(err, data);
                        }
                        return;
                    }
                    const keys = Object.keys(data);
                    if (keys.length === 1 && isXmlList(data[keys[0]])) {
                        parser.parseString(data[keys[0]], (err, json) => {
                            if (err) {
                                return;
                            }
                            // xml2js returns a single item as object and an empty list without item:
                            // with one call forwarding nothing was created (issue #480)
                            const item = typeof json?.list === 'object' ? json.list.item : undefined;
                            const ar = (item ? (Array.isArray(item) ? item : [item]) : []);
                            ar.returnedName = keys[0];
                            if (cb.length >= 2) {
                                cb(err, ar);
                            }
                            else {
                                cb(ar);
                            }
                        });
                        return;
                    }
                    if (cb.length >= 2) {
                        cb(err, data);
                    }
                    else {
                        cb(data);
                    }
                };
            }
            else {
                args.push(() => { });
            }
            func(...args);
        };
    }
    let only;
    if (options && typeof options === 'object' && !Array.isArray(options) && options.only) {
        only = typeof options.only === 'string' ? options.only.split(',') : options.only;
    }
    Object.keys(actions).forEach(funcName => {
        if (only && !only.includes(funcName)) {
            return;
        }
        if (funcName.startsWith('X_AVM-DE_')) {
            dest.avm = dest.avm || {};
            dest.avm[funcName.substring(9)] = getFunction(funcName);
        }
        else {
            dest[funcName] = getFunction(funcName);
        }
    });
    if (!options) {
        return true;
    }
    let expected;
    if (typeof options === 'string') {
        expected = options.split(',');
    }
    else if (Array.isArray(options)) {
        expected = options;
    }
    else if (options.only) {
        expected = typeof options.only === 'string' ? options.only.split(',') : options.only;
    }
    else if (options.expected) {
        expected = typeof options.expected === 'string' ? options.expected.split(',') : options.expected;
    }
    if (expected) {
        const nop = () => { };
        expected.forEach(fn => (dest[fn] = dest[fn] || nop));
    }
    return true;
}
class Deflections {
    adapter;
    devices;
    OnTel = {};
    VoIP = {};
    constructor(sslDevice, adapter, devices) {
        this.adapter = adapter;
        this.devices = devices;
        this.init(sslDevice);
    }
    init(sslDevice) {
        const ret = getFunctions(this.OnTel, sslDevice, 'urn:dslforum-org:service:X_AVM-DE_OnTel:1', {
            only: ['GetDeflections', 'SetDeflectionEnable', 'GetDeflection'],
        });
        if (!ret) {
            return;
        }
        getFunctions(this.VoIP, sslDevice, 'urn:dslforum-org:service:X_VoIP:1', 'GetExistingVoIPNumbers');
        this.get(undefined, true);
    }
    /** Reads all call forwardings and the VoIP numbers belonging to them */
    get(callback, create) {
        const voips = {};
        if (!this.OnTel.GetDeflections || !this.VoIP.GetExistingVoIPNumbers || !this.VoIP.avm?.GetNumbers) {
            this.adapter.log.info('No Telephone Deflections available');
            callback?.();
            return;
        }
        this.OnTel.GetDeflections((deflections) => {
            this.VoIP.GetExistingVoIPNumbers((data) => {
                let i = ~~Number(data.NewExistingVoIPNumbers);
                this.VoIP.avm.GetNumbers((numbers) => {
                    const doIt = () => {
                        if (--i < 0) {
                            if (create) {
                                this.createStates(deflections, voips);
                            }
                            else {
                                this.updateStates(deflections);
                            }
                            callback?.();
                            return;
                        }
                        this.VoIP.avm.GetVoIPAccount({ NewVoIPAccountIndex: i }, (account) => {
                            if (i < numbers.length && numbers[i]) {
                                const num = numbers[i];
                                account.name = num.name;
                                voips[num.number] = account;
                            }
                            doIt();
                        });
                    };
                    doIt();
                });
            });
        });
    }
    createStates(deflections, voips) {
        const dev = new devices_1.CDevice(this.devices, exports.CHANNEL_DEFLECTIONS, 'Call forwarding');
        for (let i = 0; i < deflections.length; i++) {
            const entry = deflections[i];
            let showName = '';
            if (entry.type === 'toVoIP' && voips[entry.number]) {
                const voip = voips[entry.number];
                showName = voip.name || voip.NewVoIPNumber || '';
                if (showName) {
                    showName = ` (${showName})`;
                }
            }
            const name = `${entry.type} ${entry.number}${showName} -> ${entry.deflectiontonumber}`;
            dev.set(entry.deflectionid, {
                val: entry.enable === '1',
                common: { name, type: 'boolean', role: 'state' },
            });
            // the name contains the phone numbers of the deflection
            this.adapter.log.debug(`setting ${entry.deflectionid} enable=${entry.enable === '1'}`);
            this.adapter.log.silly(`setting ${entry.deflectionid} (${name}) enable=${entry.enable === '1'}`);
        }
        this.devices.update();
    }
    updateStates(deflections) {
        const dev = new devices_1.CDevice(this.devices, exports.CHANNEL_DEFLECTIONS, 'Call forwarding');
        for (let i = 0; i < deflections.length; i++) {
            const entry = deflections[i];
            dev.set(entry.deflectionid, entry.enable === '1');
            this.adapter.log.debug(`setting ${entry.deflectionid} enable=${entry.enable === '1'}`);
        }
        this.devices.update();
    }
    enable(id, val) {
        if (!this.OnTel.SetDeflectionEnable) {
            return;
        }
        this.OnTel.SetDeflectionEnable({ NewDeflectionId: id, NewEnable: ~~Number(val) });
    }
    onStateChange(id, _cmd, val) {
        this.enable(id, val);
    }
}
exports.Deflections = Deflections;
//# sourceMappingURL=deflections.js.map