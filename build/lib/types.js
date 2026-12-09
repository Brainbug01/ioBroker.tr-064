"use strict";
/**
 * Shapes of the data which the Fritz!Box delivers.
 *
 * The box answers SOAP calls with flat string records ("out" arguments, all prefixed with `New`)
 * and delivers call list, phone book and deflections as XML which is converted to JSON by
 * `xml2js` (`explicitArray: false`, `normalizeTags: true`) - therefore every value is a string
 * and every list may be a single object instead of an array.
 */
Object.defineProperty(exports, "__esModule", { value: true });
//# sourceMappingURL=types.js.map