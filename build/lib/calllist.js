"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CallLists = exports.S_HTML_TEMPLATE = exports.ROOT = void 0;
exports.normalizeConfig = normalizeConfig;
exports.refresh = refresh;
const utils_1 = require("./utils");
const LINESTART = '<!!--Entry-->';
const LINEEND = '<!!--EntryEnd-->';
/** `type` of a call in the XML of the box to the name of the list */
const NO2NAME = { 0: 'all', 1: 'inbound', 2: 'missed', 3: 'outbound', 10: 'missed' };
const TYPES = ['all', 'inbound', 'missed', 'outbound'];
const SYMS = {
    1: '>' /* blue */,
    2: 'x' /* red */,
    3: '<' /* green */, // completed entries
    9: '>' /* blue */,
    10: 'x' /* red */, // rejected, completed
    11: '<' /* green */, // currently running (9 and 11)
};
/** Milliseconds to wait for the call list, a box with a long list needs more than 10 seconds (issue #813) */
const CALL_LIST_TIMEOUT = 30_000;
/** Failed reads of the call list in a row after which a warning is logged */
const CALL_LIST_FAILURES_WARN = 3;
/** Channel below which the call lists are created */
exports.ROOT = 'calllists';
/** State with the HTML template of the call lists */
exports.S_HTML_TEMPLATE = `${exports.ROOT}.htmlTemplate.htmlTemplate`;
function createCallList(type) {
    return { count: 0, lastId: 0, array: [], type };
}
/** `dd.mm.yy hh:mm` of the call list as sortable `yymmddhhmm`, empty if the date has another form */
function dateKey(date) {
    const m = /^(\d\d)\.(\d\d)\.(\d\d) (\d\d):(\d\d)/.exec(date ?? '');
    return m ? `${m[3]}${m[2]}${m[1]}${m[4]}${m[5]}` : '';
}
/** A call which is still running: the box writes its final entry when it ends */
function isActive(call) {
    return ~~call.type === 9 || ~~call.type === 11;
}
/** Identifies a call without its ID */
function callSignature(call) {
    return `${call.date}|${~~call.type}|${call.caller ?? ''}|${call.called ?? ''}`;
}
/** `root.call` of the call list XML as an array, in the order of the box: the newest call first */
function getCalls(json) {
    const call = json.root?.call;
    if (!call) {
        return [];
    }
    return Array.isArray(call) ? call : [call];
}
/**
 * Brings the configuration of the call lists into the current form and determines which lists
 * are used at all.
 *
 * Adapter versions before 4.x wrote `generateJSON`/`generateHTML`, since then the admin writes
 * `generateJson`/`generateHtml`. Both spellings still occur in existing installations.
 */
function normalizeConfig(cfg, self) {
    cfg.use = false;
    for (const n of TYPES) {
        const o = cfg[n];
        if (!o) {
            continue;
        }
        if (o.generateHTML !== undefined && o.generateHtml === undefined) {
            o.generateHtml = o.generateHTML;
        }
        if (o.generateJSON !== undefined && o.generateJson === undefined) {
            o.generateJson = o.generateJSON;
        }
        const use = !!(o.generateHtml || o.generateJson) && o.maxEntries > 0;
        if (self?.[n]) {
            self[n].use = use;
            self[n].cfg = o;
        }
        cfg.use = cfg.use || use;
    }
}
/** Builds the HTML output of a call list from a template */
class HtmlTemplate {
    static DEFAULT_TEMPLATE = '<!-- Variables: id, type, caller, called, callednumber, name, numbertype, device, port date, duration, count, path.' +
        'to use with %() e.g. %(date) -->' +
        '<div>The last call was from %(name) at %(date) from %(caller)</div>' +
        '<div>%(type): %(count)' +
        '<table>' +
        `${LINESTART}<tr><td>%(date)</td><td>%(name)</td><td>%(caller)</td></tr>${LINEEND}` +
        '</table>' +
        '</div>';
    re = new RegExp(`${LINESTART}(.*?)${LINEEND}`);
    log;
    origTemplate = '';
    template = '';
    line = '';
    result = '';
    result2 = '';
    beforeLines = '';
    afterLines = '';
    constructor(log) {
        this.log = log;
    }
    set(s) {
        this.log.debug(`Set Template: ${JSON.stringify(s)}`);
        let start = 0;
        let template = (s || HtmlTemplate.DEFAULT_TEMPLATE);
        if (typeof template !== 'string') {
            template = String(template);
        }
        this.origTemplate = template;
        template = template.replace(/^<!--.*?-->/, '');
        this.template = template.replace(this.re, (_match, cmd, pos) => {
            this.line = cmd;
            start = pos;
            return '';
        });
        this.beforeLines = this.template.substring(0, start);
        this.afterLines = this.template.substring(start);
    }
    replace(str, obj) {
        if (!obj) {
            return str;
        }
        return str.replace(/%\((.*?)\)/g, (_match, p) => {
            const value = obj[p];
            return value ? String(value) : '';
        });
    }
    addLine(call) {
        this.result += this.replace(this.line, call);
    }
    prep(list) {
        if (!this.beforeLines || !this.afterLines) {
            this.log.info('Calllist HTML Template not initialized. Use default');
            this.set();
        }
        this.result = this.replace(this.beforeLines, list);
        this.result2 = this.replace(this.afterLines, list);
        this.result = this.replace(this.result, list.array[0]);
        this.result2 = this.replace(this.result2, list.array[0]);
    }
    build(list) {
        this.prep(list);
        for (let i = list.array.length - 1; i >= 0; i--) {
            this.addLine(list.array[i]);
        }
        this.result += this.result2;
    }
}
/**
 * All four call lists.
 *
 * An instance of this class is stored in `native.callLists` of the `meta` object of the adapter.
 * Therefore only the attributes which really have to survive a restart may be normal properties -
 * everything else is a `#` field, because those are not written by `JSON.stringify()`.
 */
class CallLists {
    lastId = 0;
    lastTimestamp = 0;
    /**
     * Name of the telephone per port, learned from the calls (`Port` and `Device` of the call
     * list). The call monitor reports only the port of a call as `extension` (issue #215).
     */
    ports = {};
    all = createCallList('all');
    inbound = createCallList('inbound');
    missed = createCallList('missed');
    outbound = createCallList('outbound');
    #adapter;
    #html;
    /** failed reads of the call list in a row */
    #failures = 0;
    /** a read of the call list is running */
    #reading = false;
    /**
     * @param adapter the adapter instance
     * @param saved the content of `native.callLists` of a previous run
     */
    constructor(adapter, saved) {
        this.#adapter = adapter;
        this.#html = new HtmlTemplate(adapter.log);
        if (saved) {
            this.lastId = saved.lastId ?? 0;
            this.lastTimestamp = saved.lastTimestamp ?? 0;
            this.ports = { ...(saved.ports ?? {}) };
            for (const n of TYPES) {
                const list = saved[n];
                if (list) {
                    this[n] = { ...createCallList(n), ...list, type: n };
                }
            }
        }
        normalizeConfig(adapter.config.calllists, this);
    }
    /**
     * Template of the HTML output.
     *
     * An accessor on purpose: it must not be written into the `meta` object, but it has to be
     * assignable like a normal attribute, because that is how it was used before.
     */
    get htmlTemplate() {
        return this.#html.origTemplate;
    }
    set htmlTemplate(value) {
        this.#html.set(value);
    }
    /** A read of the call list is running. An accessor, so it is not written into the `meta` object */
    get reading() {
        return this.#reading;
    }
    set reading(value) {
        this.#reading = value;
    }
    /** Counts a failed read of the call list and returns the number of failed reads in a row */
    readFailed() {
        return ++this.#failures;
    }
    /** Resets the counter after a successful read and returns the number of failed reads before */
    readSucceeded() {
        const failures = this.#failures;
        this.#failures = 0;
        return failures;
    }
    /**
     * Adds a call to one list, the oldest entries are removed
     *
     * @param call the call
     * @param listName the list
     * @param counted false: the call is not new, the counter of the list stays as it is
     */
    addCall2List(call, listName, counted = true) {
        if (!call) {
            return;
        }
        const list = this[listName];
        if (!list || !list.use) {
            this.#adapter.log.debug(`list ${listName} not used, ignore`);
            return;
        }
        if (!list.array.find(v => v.id === call.id)) {
            list.array.unshift(call);
            while (list.array.length > (list.cfg?.maxEntries ?? 0)) {
                list.array.pop();
            }
            if (list.lastId < call.id) {
                list.lastId = call.id;
                if (counted) {
                    list.count += 1;
                }
            }
        }
    }
    addCall(call, counted = true) {
        call.id = ~~call.id;
        if (call.port !== undefined && call.port !== '' && call.device) {
            this.ports[String(call.port)] = String(call.device);
        }
        if (isActive(call)) {
            this.#adapter.log.debug(`Ignoring call ID${call.id} because call still active (call.type = ${call.type})`);
            return;
        }
        const listName = NO2NAME[~~call.type];
        if (!listName) {
            this.#adapter.log.debug(`Ignoring call ID${call.id} because of unknown call.type = ${call.type}`);
            return;
        }
        this.#adapter.log.debug(`Processing call ID${call.id} (call.type = ${call.type})`);
        call.sym = SYMS[~~call.type];
        call.external = ~~call.type === 3 ? call.called : call.caller;
        this.addCall2List(call, listName, counted);
        this.addCall2List(call, 'all', counted);
    }
    /**
     * Adds the calls of the box to the lists.
     *
     * @param calls the calls in the order of the box: the newest call first
     * @param timestamp `timestamp` of the call list
     * @param isNew decides whether a call increases the counters, by default every call which is not known yet
     */
    add(calls, timestamp, isNew) {
        if (timestamp) {
            // Not a point in time but the ID of the call list of the box: a list which the box has
            // created again (e.g. another box) may have a smaller one, therefore it is not compared.
            this.lastTimestamp = timestamp;
        }
        let blocker = false;
        // the oldest call first
        for (const call of [...calls].reverse()) {
            this.addCall(call, isNew ? isNew(call) : true);
            // do not move lastId past a call which is still active, its final entry has to be read again
            if (isActive(call)) {
                blocker = true;
            }
            if (!blocker && call.id > this.lastId) {
                this.lastId = call.id;
            }
        }
    }
    /**
     * Builds the lists again from the complete call list of the box.
     *
     * The IDs of the calls cannot be compared any more (the box has numbered its calls from the
     * beginning again), therefore a call is counted as new if it is not older than the newest known
     * call and not one of the known calls.
     *
     * @param calls the complete call list of the box, the newest call first
     * @param timestamp `timestamp` of the call list
     */
    rebuild(calls, timestamp) {
        const known = new Set();
        let newest = '';
        for (const n of TYPES) {
            for (const call of this[n].array) {
                known.add(callSignature(call));
                const key = dateKey(call.date);
                if (key > newest) {
                    newest = key;
                }
            }
        }
        this.lastId = 0;
        for (const n of TYPES) {
            this[n].array = [];
            this[n].lastId = 0;
        }
        this.add(calls, timestamp, call => {
            const key = dateKey(call.date);
            return !!key && key >= newest && !known.has(callSignature(call));
        });
    }
    /** Calls `cb` for every used list, `html` contains the generated HTML */
    forEach(cb) {
        for (const n of TYPES) {
            const list = this[n];
            if (!list || !list.use) {
                continue;
            }
            if (list.cfg?.generateHtml) {
                this.#html.build(list);
            }
            cb(list, n, this.#html.result, this);
        }
    }
}
exports.CallLists = CallLists;
/**
 * Reads the call list of the box and adds the new calls to the lists.
 *
 * Only the calls after the last known one are requested (`timestamp` together with `id`). A box
 * which numbers its calls from the beginning again - another box, a factory reset, a list which
 * the box has created again - answers that request with an empty list for good, because it has no
 * call after that ID. Therefore an empty answer is checked against the newest call of the box, and
 * the lists are built again from the complete call list if the IDs do not fit (issue #582).
 *
 * @param adapter the adapter instance
 * @param systemData the meta object with the stored lists
 * @param err error of `GetCallList`
 * @param data result of `GetCallList` with the URL of the list
 * @param cb called for every regenerated list
 * @param done called when all lists are processed
 */
function refresh(adapter, systemData, err, data, cb, done) {
    const callLists = systemData.native.callLists;
    const url = data?.NewCallListURL;
    // the previous read is still running (a slow box), it is not started a second time
    if (err || !callLists || !url || url.startsWith('https:') || callLists.reading) {
        done?.();
        return;
    }
    callLists.reading = true;
    const stored = JSON.stringify(callLists);
    const finish = () => {
        callLists.reading = false;
        callLists.forEach(cb);
        // the list is read every minute, the object is only written if something changed
        if (JSON.stringify(callLists) !== stored) {
            systemData.save();
        }
        done?.();
    };
    const read = (params, onRead) => {
        adapter.log.debug(`Request Calllist JSON: url = ${(0, utils_1.redactUrl)(url + params)}`);
        (0, utils_1.getXml)(url + params, (httpErr, json) => {
            if (httpErr || !json?.root) {
                callLists.reading = false;
                const failures = callLists.readFailed();
                const reason = httpErr ? httpErr.message : 'no call list in the answer';
                // a slow box misses a read now and then, only a failure several times in a row is reported
                if (failures === CALL_LIST_FAILURES_WARN) {
                    adapter.log.warn(`Cannot read the call list: ${reason}. The FRITZ!Box did not deliver it ${failures} times in a row`);
                }
                else {
                    adapter.log.debug(`Cannot read the call list: ${reason} (${failures} times in a row)`);
                }
                done?.();
                return;
            }
            if (callLists.readSucceeded() >= CALL_LIST_FAILURES_WARN) {
                adapter.log.info('The call list is read again');
            }
            // the calls contain phone numbers and names
            adapter.log.debug('Calllist received');
            adapter.log.silly(`Result Calllist JSON: ${JSON.stringify(json)}`);
            onRead(getCalls(json), ~~Number(json.root.timestamp));
        }, CALL_LIST_TIMEOUT);
    };
    const rebuild = (reason) => {
        adapter.log.info(`${reason}, the call lists are read again completely`);
        read('', (calls, timestamp) => {
            callLists.rebuild(calls, timestamp);
            finish();
        });
    };
    const lastId = callLists.lastId;
    // AVM: the parameters work only together, one of them alone is ignored
    if (!lastId || !callLists.lastTimestamp) {
        read('', (calls, timestamp) => {
            callLists.add(calls, timestamp);
            finish();
        });
        return;
    }
    read(`&timestamp=${callLists.lastTimestamp}&id=${lastId}`, (calls, timestamp) => {
        if (calls.some(call => ~~call.id < lastId)) {
            // the box has not filtered the list, it does not know the ID
            rebuild(`The FRITZ!Box sent calls before the last known call ID ${lastId}`);
            return;
        }
        if (calls.length) {
            callLists.add(calls, timestamp);
            finish();
            return;
        }
        // "no new calls" - or no call after `lastId` any more: the newest call of the box tells
        read('&max=1', ([newest]) => {
            const newestId = ~~(newest?.id ?? 0);
            if (newestId && newestId < lastId) {
                rebuild(`The FRITZ!Box numbers its calls from the beginning again (last known call ID ${lastId}, newest ${newestId})`);
            }
            else if (newestId > lastId && !isActive(newest)) {
                // the box has newer calls, but not for this request (a call which has just started is not
                // a reason, it is read with the next refresh)
                rebuild(`The FRITZ!Box did not send the calls after the last known call ID ${lastId}`);
            }
            else {
                // an empty call list of the box (e.g. deleted by the user) keeps the lists as they are
                callLists.add([], timestamp);
                finish();
            }
        });
    });
}
//# sourceMappingURL=calllist.js.map