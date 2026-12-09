"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SystemData = void 0;
/**
 * The `meta` object of the adapter (`tr-064.<instance>`).
 *
 * It stores the call lists between two starts of the adapter. The object is written with
 * `setObject()`, therefore everything which must not end up in the database is a `#` field.
 */
const calllist_1 = require("./calllist");
class SystemData {
    type = 'meta';
    common = { name: 'tr-064' };
    native = {};
    #adapter;
    constructor(adapter) {
        this.#adapter = adapter;
    }
    /** Reads the stored object and creates the call lists out of it */
    async load() {
        if (this.native.loaded) {
            return;
        }
        try {
            const obj = await this.#adapter.getObjectAsync(this.#adapter.namespace);
            if (obj?.native.loaded) {
                // Only the data is taken over, not the whole object: adapter versions from 2017 to 2020
                // had the own functions `load` and `save`, which the objects database stored as `{}`.
                // Copied onto this instance they would hide the methods of this class.
                this.native = obj.native;
            }
        }
        catch {
            // ignore - the object is created below
        }
        if (this.#adapter.config.calllists.use) {
            // the stored lists are plain JSON, the methods have to be added again
            this.native.callLists = new calllist_1.CallLists(this.#adapter, this.native.callLists);
            let htmlTemplate = null;
            try {
                const htmlTemplateState = await this.#adapter.getStateAsync(calllist_1.S_HTML_TEMPLATE);
                if (htmlTemplateState) {
                    htmlTemplate = htmlTemplateState.val;
                }
            }
            catch (err) {
                this.#adapter.log.info(`Error when initializing html Template: ${err.message}`);
            }
            this.native.callLists.htmlTemplate = htmlTemplate;
        }
        if (!this.native.loaded) {
            this.native.loaded = true;
            this.save();
        }
    }
    /** Writes the object back into the database */
    save() {
        // a new object, so that outdated attributes of the stored object are removed from the database
        const obj = { type: this.type, common: this.common, native: this.native };
        void this.#adapter.setObject(this.#adapter.namespace, obj);
    }
}
exports.SystemData = SystemData;
//# sourceMappingURL=systemdata.js.map