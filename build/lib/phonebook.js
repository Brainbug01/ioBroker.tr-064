"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Phonebook = void 0;
/** Phone book of the Fritz!Box - used to resolve numbers to names */
const node_http_1 = require("node:http");
const node_https_1 = require("node:https");
const xml2js_1 = require("xml2js");
const utils_1 = require("./utils");
/**
 * Collects all contacts of the phone book XML.
 *
 * `xml2js` only creates an array if there is more than one element, so a phone book with a
 * single contact - or a file with a single phone book - arrives as a plain object.
 */
function collectContacts(json) {
    const books = json?.phonebooks?.phonebook;
    if (!books) {
        return [];
    }
    const contacts = [];
    for (const book of Array.isArray(books) ? books : [books]) {
        if (book?.contact) {
            contacts.push(...(Array.isArray(book.contact) ? book.contact : [book.contact]));
        }
    }
    return contacts;
}
class Phonebook {
    adapter;
    parser = new xml2js_1.Parser({
        explicitArray: false,
        mergeAttrs: true,
        normalizeTags: true,
        ignoreAttrs: true,
    });
    entries = [];
    /** Name of every phone book by its ID */
    bookNames = {};
    areaCode = '';
    countryCode = '';
    countryAndAreaCode = '';
    /** URL pattern to load a contact image, `{imageurl}` is replaced by the image path */
    ownUrl = '';
    getPhonebookList;
    getPhonebook;
    getVoIPCommonAreaCode;
    getVoIPCommonCountryCode;
    constructor(adapter) {
        this.adapter = adapter;
    }
    /** Reads area code, country code and all phone books of the box */
    start(sslDevice, options, cb) {
        if (options?.return) {
            cb?.(0);
            return;
        }
        this.init(sslDevice, () => this.read(true, cb));
    }
    init(sslDevice, cb) {
        // a repeater has no phone book, so check it
        if (sslDevice?.services) {
            const tel = sslDevice.services['urn:dslforum-org:service:X_AVM-DE_OnTel:1'];
            if (tel?.actions) {
                this.getPhonebookList = tel.actions.GetPhonebookList;
                this.getPhonebook = tel.actions.GetPhonebook;
            }
            const voip = sslDevice.services['urn:dslforum-org:service:X_VoIP:1'];
            if (voip?.actions) {
                this.getVoIPCommonAreaCode = voip.actions.GetVoIPCommonAreaCode;
                this.getVoIPCommonCountryCode = voip.actions.GetVoIPCommonCountryCode;
            }
        }
        if (!this.getVoIPCommonCountryCode) {
            cb?.(-1);
            return;
        }
        this.getVoIPCommonCountryCode((err, res) => {
            this.adapter.log.debug(`getVoIPCommonCountryCode: ${err ? err.message : 'ok'}`);
            this.adapter.log.silly(`getVoIPCommonCountryCode: ${res?.NewVoIPCountryCode}`);
            if (!err && res) {
                this.countryCode = res.NewVoIPCountryCode;
            }
            this.getVoIPCommonAreaCode((err, res) => {
                this.adapter.log.debug(`getVoIPCommonAreaCode: ${err ? err.message : 'ok'}`);
                this.adapter.log.silly(`getVoIPCommonAreaCode: ${res?.NewVoIPAreaCode}`);
                if (!err && res) {
                    this.areaCode = res.NewVoIPAreaCode;
                    this.countryAndAreaCode = this.countryCode + this.areaCode.substring(1);
                }
                cb?.(0);
            });
        });
    }
    read(read, cb) {
        if (!read) {
            cb?.(0);
            return;
        }
        this.adapter.log.debug('Phonebook.read');
        if (!this.getPhonebookList) {
            this.adapter.log.warn('Phonebook not supported');
            cb?.(-1);
            return;
        }
        this.getPhonebookList((err, res) => {
            if (err || !res) {
                cb?.(-1);
                return;
            }
            this.adapter.log.debug(`Phonebook.read: NewPhonebookList=${res.NewPhonebookList}`);
            const books = res.NewPhonebookList.split(',');
            let no = 0;
            this.entries = [];
            const doIt = () => {
                if (no >= books.length) {
                    cb?.(0);
                    return;
                }
                const phonebookId = books[no++];
                this.getPhonebook({ NewPhonebookID: phonebookId }, (err, res) => {
                    // the answer contains the URL with the session ID - it is not logged at all
                    this.adapter.log.debug(`Phonebook ${phonebookId}: ${err ? err.message : 'URL received'}`);
                    if (err || !res) {
                        cb?.(err);
                        return;
                    }
                    this.bookNames[phonebookId] = res.NewPhonebookName || '';
                    const url = new URL(res.NewPhonebookURL);
                    let data = '';
                    const ar = /^(.*)\/phonebook.lua\?(.*)/.exec(res.NewPhonebookURL);
                    if (ar && ar.length >= 3) {
                        this.ownUrl = `${ar[1]}{imageurl}&${ar[2]}`;
                    }
                    const get = url.protocol === 'https:' ? node_https_1.get : node_http_1.get;
                    get({
                        hostname: url.hostname,
                        port: url.port,
                        path: `${url.pathname}${url.search}`,
                        rejectUnauthorized: false,
                    }, result => {
                        result.on('data', chunk => (data += chunk));
                        result.on('end', () => {
                            this.parser.parseString(data, (err, json) => {
                                const contacts = collectContacts(json);
                                if (err || !contacts.length) {
                                    cb?.(err);
                                    return;
                                }
                                for (let i = 0; i < contacts.length; i++) {
                                    this.addContact(contacts[i], phonebookId);
                                }
                                this.adapter.log.debug(`Phonebook ${phonebookId}: ${contacts.length} contacts`);
                                this.adapter.setTimeout(doIt, 10);
                            });
                        });
                        result.on('error', (e) => cb?.(e));
                    });
                });
            };
            doIt();
        });
    }
    addContact(contact, phonebookId) {
        const numbers = Array.isArray(contact.telephony.number) ? contact.telephony.number : [contact.telephony.number];
        for (let j = 0; j < numbers.length; j++) {
            if (!numbers[j] || typeof numbers[j] !== 'string') {
                continue;
            }
            const newEntry = {
                name: contact.person.realname,
                normalizedName: (0, utils_1.normalizeName)(contact.person.realname),
                number: this.complete(numbers[j]),
                id: contact.uniqueid,
                phonebookId,
            };
            if (contact.person.imageurl && this.ownUrl) {
                const ar = /^(.*)\/download.lua\?path=(http[^=&]+)&*.*$/.exec(contact.person.imageurl);
                if (ar?.[2]) {
                    newEntry.imageurl = ar[2];
                }
                else {
                    newEntry.imageurl = this.ownUrl.replace(/{imageurl}/, contact.person.imageurl);
                }
            }
            this.adapter.log.silly(`Phonebook ${phonebookId} New Entry: ${JSON.stringify(newEntry)}`);
            this.entries.push(newEntry);
        }
    }
    /** Completes a number with country and area code, so that all numbers can be compared */
    complete(number) {
        number = (0, utils_1.normalizeNumber)(number);
        if (this.areaCode !== '') {
            if (this.countryAndAreaCode !== '' && number.indexOf(this.countryAndAreaCode) !== 0) {
                if (number[0] === '0') {
                    if (number.substring(0, 2) === '00') {
                        return number;
                    }
                    return this.countryCode + number.substring(1);
                }
                return this.countryAndAreaCode + number;
            }
        }
        return number;
    }
    findNumber(number) {
        const v = this.byNumber(number);
        return v ? v.name : '';
    }
    /**
     * Searches a number.
     *
     * @param number the number to search
     * @param ownNumber the own number of the call: the phone books which the configuration assigns
     *     to it are searched first (issue #226), then all of them
     */
    byNumber(number, ownNumber) {
        const completed = this.complete(number);
        const found = this.entries.filter(v => v.number === completed);
        const books = ownNumber ? this.booksOf(ownNumber) : [];
        const entry = found.find(v => books.includes(v.phonebookId)) || found[0];
        this.adapter.log.debug(`Search number in phonebook: ${entry ? 'found' : 'not found'}`);
        this.adapter.log.silly(`Search number ${completed} in phonebook: ${JSON.stringify(entry)}`);
        return entry;
    }
    /**
     * IDs of the phone books which the configuration assigns to an own number. The numbers are
     * compared by their last digits, because the call monitor reports an own number with or
     * without area code.
     */
    booksOf(ownNumber) {
        const own = ownNumber.replace(/[^0-9]/g, '');
        if (own.length < 3) {
            return [];
        }
        const ids = [];
        for (const cfg of this.adapter.config.phonebooksByNumber || []) {
            const number = String(cfg.number || '').replace(/[^0-9]/g, '');
            if (number.length < 3 || !(own.endsWith(number) || number.endsWith(own))) {
                continue;
            }
            const book = String(cfg.phonebook || '')
                .trim()
                .toLowerCase();
            for (const id of Object.keys(this.bookNames)) {
                if (id === book || this.bookNames[id].trim().toLowerCase() === book) {
                    ids.push(id);
                }
            }
        }
        return ids;
    }
    /** Searches by name. First the complete name is compared, then a part of it */
    byName(name) {
        const normalized = (0, utils_1.normalizeName)(name);
        let entry = this.entries.find(v => v.normalizedName === normalized);
        let fallbackUsed = false;
        if (!entry) {
            entry = this.entries.find(v => v.normalizedName.includes(normalized));
            fallbackUsed = true;
        }
        this.adapter.log.debug(`Search name in phonebook (Fallback=${fallbackUsed}): ${entry ? 'found' : 'not found'}`);
        this.adapter.log.silly(`Search name ${normalized} in phonebook (Fallback=${fallbackUsed}): ${JSON.stringify(entry)}`);
        return entry;
    }
}
exports.Phonebook = Phonebook;
//# sourceMappingURL=phonebook.js.map