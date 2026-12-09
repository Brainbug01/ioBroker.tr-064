"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CDevice = exports.Devices = void 0;
/**
 * Object and state cache of the adapter.
 *
 * `Devices` keeps a copy of all objects and values of the own namespace so that only really
 * changed values are written. `CDevice` collects new objects in a list; `update()` creates the
 * missing objects and writes the changed values.
 */
const utils_1 = require("./utils");
/** Sets `common.name` of an object without losing the rest of `common` */
function setObjectName(obj, name) {
    if (obj.common === undefined) {
        obj.common = { name };
    }
    else {
        obj.common.name = name;
    }
}
/** Converts a value into an object with `val`, or takes over the given object */
function val2obj(valOrObj, showName) {
    let obj;
    if (typeof valOrObj === 'object' && valOrObj !== null) {
        obj = valOrObj;
    }
    else {
        obj = {};
        if (valOrObj !== undefined) {
            obj.val = (0, utils_1.valType)(valOrObj);
        }
    }
    if (showName && !(0, utils_1.hasProp)(obj, 'common.name')) {
        setObjectName(obj, showName);
    }
    return obj;
}
class Devices {
    /** Objects which are waiting to be written by `update()` */
    list = [];
    /** The root device - everything without an own device name is created below it */
    root;
    /** `CDevice.set()` also writes a value which did not change (option `updateUnchanged`) */
    updateUnchanged = false;
    adapter;
    objects = {};
    /** Namespace of the adapter, e.g. `tr-064.0` */
    get namespace() {
        return this.adapter.namespace;
    }
    constructor(adapter, onReady) {
        this.adapter = adapter;
        this.root = new CDevice(this, '');
        this.readAllExistingObjects(onReady);
    }
    has(id, prop) {
        const b = Object.prototype.hasOwnProperty.call(this.objects, id);
        if (prop === undefined) {
            return b;
        }
        return b && this.objects[id] !== null && Object.prototype.hasOwnProperty.call(this.objects[id], prop);
    }
    get(id) {
        return this.objects[id];
    }
    remove(id) {
        delete this.objects[id];
    }
    setraw(id, obj) {
        this.objects[id] = obj;
    }
    /** Like `get()`, but the ID may also contain the namespace */
    getobjex(id) {
        const obj = this.get(id);
        if (obj || !this.adapter.namespace) {
            return obj;
        }
        return this.objects[id.substring(this.adapter.namespace.length + 1)];
    }
    getval(id, defaultValue) {
        const o = this.get(id);
        if (o && o.val !== undefined) {
            return o.val;
        }
        return defaultValue;
    }
    createObjectNotExists(id, obj, callback) {
        let val;
        const newobj = {
            type: 'state',
            common: {
                name: id,
                type: 'string',
                role: obj.type || 'state',
            },
            native: {},
        };
        (0, utils_1.fullExtend)(newobj, obj);
        if (obj.val !== undefined) {
            newobj.common.type = typeof obj.val;
            val = obj.val;
            delete newobj.val;
        }
        void this.adapter.setObjectNotExists(id, newobj, err => {
            if (!err) {
                this.objects[newobj._id] = newobj;
                if (val !== undefined) {
                    this.setState(newobj._id, val, true);
                }
            }
            if (typeof callback === 'function') {
                callback(err);
            }
        });
    }
    setState(id, val, ack = true) {
        const obj = this.objects[id];
        if (val !== undefined) {
            if (obj) {
                obj.val = val;
            }
        }
        else {
            val = obj?.val;
        }
        void this.adapter.setState(id, val, ack);
    }
    /** Creates the object if it does not exist yet, otherwise writes the value if it changed */
    setStateEx(id, newObj, ack = true, callback) {
        const obj = typeof newObj === 'object' && newObj !== null ? newObj : { val: newObj };
        if (!this.has(id)) {
            this.createObjectNotExists(id, obj, err => {
                if (typeof callback === 'function') {
                    callback(err || 0);
                }
            });
        }
        else {
            if (this.objects[id].val !== obj.val) {
                this.setState(id, obj.val, ack);
            }
            if (typeof callback === 'function') {
                callback(0);
            }
        }
    }
    /** Writes all collected objects and values. Without `list` the own list is used and cleared */
    update(list, callback) {
        if (typeof list === 'function') {
            callback = list;
            list = undefined;
        }
        if (!list || this.list === list) {
            list = this.list.slice();
            this.list.length = 0;
        }
        if (!list.length) {
            if (typeof callback === 'function') {
                callback(-1);
            }
            return;
        }
        (0, utils_1.forEachObjSync)(list, (obj, doit) => this.setStateEx(obj._id, obj, true, doit), callback);
    }
    /** Reads all existing objects and states of the own namespace into the cache */
    readAllExistingObjects(callback) {
        this.adapter.getForeignStates(`${this.adapter.namespace}.*`, (err, states) => {
            if (err || !states) {
                if (typeof callback === 'function') {
                    callback(-1);
                }
                return;
            }
            const namespaceLength = this.adapter.namespace.length + 1;
            for (const fullId in states) {
                const id = fullId.substring(namespaceLength);
                const as = id.split('.');
                let s = as[0];
                for (let i = 1; i < as.length; i++) {
                    if (!this.has(s)) {
                        this.setraw(s, {});
                    }
                    s += `.${as[i]}`;
                }
                this.setraw(id, { val: states[fullId] ? states[fullId].val : null });
            }
            const takeOver = (list) => {
                if (!list) {
                    return;
                }
                for (let i = 0; i < list.length; i++) {
                    const id = list[i]._id.substring(namespaceLength);
                    const o = { common: { name: list[i].common.name } };
                    if (!this.objects[id]) {
                        this.objects[id] = {};
                    }
                    if (list[i].native) {
                        o.native = list[i].native;
                    }
                    (0, utils_1.fullExtend)(this.objects[id], o);
                }
            };
            this.adapter.getDevices((err, devices) => {
                if (err || !devices) {
                    if (typeof callback === 'function') {
                        callback(-1);
                    }
                    return;
                }
                takeOver(devices);
                this.adapter.getChannels('', (err, channels) => {
                    if (err || !channels) {
                        if (typeof callback === 'function') {
                            callback(-1);
                        }
                        return;
                    }
                    takeOver(channels);
                    if (typeof callback === 'function') {
                        callback(0);
                    }
                });
            });
        });
    }
}
exports.Devices = Devices;
/**
 * Cursor on one device/channel of the cache.
 *
 * `setDevice()` and `setChannel()` set the position, `set()` writes a state below it. The objects
 * are only collected in `list` until `update()` is called.
 */
class CDevice {
    list;
    devices;
    deviceName = '';
    channelName = '';
    constructor(devices, name, showName, list) {
        this.devices = devices;
        this.list = list === undefined ? devices.list : list;
        this.setDevice(name, typeof showName === 'string' ? (showName ? { common: { name: showName } } : undefined) : showName);
    }
    /** Adds the object to the list, or merges it into an entry which is already there */
    push(obj) {
        for (let i = 0; i < this.list.length; i++) {
            if (this.list[i]._id === obj._id) {
                return (0, utils_1.fullExtend)(this.list[i], obj);
            }
        }
        this.list.push(obj);
        return obj;
    }
    setDevice(name, options) {
        this.channelName = '';
        if (!name) {
            return undefined;
        }
        this.deviceName = (0, utils_1.normalizedName)(name);
        const obj = { type: 'device', _id: this.deviceName };
        if (options) {
            Object.assign(obj, options);
        }
        return this.push(obj);
    }
    setChannel(name, showNameOrObject) {
        if (name === undefined) {
            this.channelName = '';
            return undefined;
        }
        this.channelName = name;
        return this.pushChannel(name, showNameOrObject);
    }
    /** Like `setChannel()`, but the channel name is converted into a valid object ID */
    setChannelEx(name, showNameOrObject) {
        if (name === undefined) {
            this.channelName = '';
            return undefined;
        }
        this.channelName = (0, utils_1.normalizedName)(name);
        return this.pushChannel(name, showNameOrObject);
    }
    pushChannel(name, showNameOrObject) {
        const id = (0, utils_1.dcs)(this.deviceName, this.channelName);
        if (this.devices.has(id)) {
            return undefined;
        }
        let obj;
        if (typeof showNameOrObject === 'object' && showNameOrObject !== null) {
            obj = { type: 'channel', _id: id, common: { name } };
            if (showNameOrObject.common) {
                obj.common = showNameOrObject.common;
            }
            if (showNameOrObject.native) {
                obj.native = showNameOrObject.native;
            }
        }
        else {
            obj = { type: 'channel', _id: id, common: { name: showNameOrObject || name } };
        }
        return this.push(obj);
    }
    /** Splits an ID with dots into device, channel and state and adds the state */
    split(id, valOrObj, showName) {
        const ar = (id && id[0] === '.' ? id.substring(1) : (0, utils_1.dcs)(this.deviceName, this.channelName, id)).split('.');
        const dName = this.deviceName;
        const cName = this.channelName;
        let ret;
        switch (ar.length) {
            case 3:
                this.setDevice(ar.shift());
            // BF: Hope it is desired without break here
            // eslint-disable-next-line no-fallthrough
            case 2:
                this.setChannel(ar.shift());
            // BF: Hope it is desired without break here
            // eslint-disable-next-line no-fallthrough
            default:
                ret = this.add(ar[0], valOrObj, showName);
                this.deviceName = dName;
                this.channelName = cName;
                return ret;
        }
    }
    add(name, valOrObj, showName) {
        if (valOrObj === null) {
            return undefined;
        }
        if (name.includes('.')) {
            return this.split(name, valOrObj, showName);
        }
        const obj = val2obj(valOrObj, showName || name);
        obj._id = (0, utils_1.dcs)(this.deviceName, this.channelName, name);
        obj.type = 'state';
        return this.push(obj);
    }
    /**
     * Writes a state below the current device/channel.
     *
     * Returns the created object if it did not exist yet, `true` if the value changed and
     * `false` if it was already there with this value.
     */
    set(id, newObj, showName) {
        if (newObj === undefined || newObj === null) {
            return undefined;
        }
        const _id = (0, utils_1.dcs)(this.deviceName, this.channelName, id);
        const known = this.devices.get(_id);
        if (!known) {
            return this.add(id, newObj, showName);
        }
        const val = typeof newObj === 'object' && newObj !== null && newObj.val !== undefined
            ? newObj.val
            : newObj;
        if (known.val !== val) {
            this.devices.setState(_id, val, true);
            return true;
        }
        if (this.devices.updateUnchanged) {
            // the value stays the same, only its time stamp is new (issue #441)
            this.devices.setState(_id, val, true);
        }
        return false;
    }
    getobjex(id) {
        return this.devices.getobjex((0, utils_1.dcs)(this.deviceName, this.channelName, id));
    }
    setraw(id, val) {
        const obj = this.getobjex(id);
        if (obj) {
            obj.val = val;
        }
    }
    get(channel, id) {
        const _id = id === undefined ? (0, utils_1.dcs)(this.deviceName, this.channelName, channel) : (0, utils_1.dcs)(this.deviceName, channel, id);
        return this.devices.get(_id);
    }
    /** Only creates the state if it does not exist yet - an existing value is not overwritten */
    createNew(id, newObj, showName) {
        if (this.get(id)) {
            return;
        }
        this.set(id, newObj, showName);
    }
    setAndUpdate(id, newObj, cb) {
        this.set(id, newObj);
        this.update(cb);
    }
    /** Resets a state to the empty value of its type - used for button-like states */
    clear(id) {
        const prefix = `${this.devices.namespace}.`;
        if (id.startsWith(prefix)) {
            id = id.substring(prefix.length);
        }
        const obj = this.devices.getobjex(id);
        if (obj === undefined) {
            return;
        }
        let value;
        switch (typeof obj.val) {
            case 'string':
                value = '';
                break;
            case 'boolean':
                value = false;
                break;
            case 'number':
                value = 0;
                break;
            default:
                return;
        }
        this.setAndUpdate(id, value);
    }
    update(callback) {
        if (this.list.length > 0) {
            this.devices.update(this.list, callback);
        }
        else if (typeof callback === 'function') {
            callback();
        }
    }
}
exports.CDevice = CDevice;
//# sourceMappingURL=devices.js.map