"use strict";

// Usage: node scripts/verify_baidu_client_download.js <saved download-all bundle>
// Executes only captured module factories with local stubs. No browser/network access.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const helper = require("../baidu_client_download.user.js");
if (!process.argv[2]) throw new Error("Provide the saved Baidu download-all JavaScript bundle path.");
const definitions = new Map();
const source = fs.readFileSync(process.argv[2], "utf8");
vm.runInNewContext(source, {define: (id, fn) => definitions.set(id, fn)});
const moduleObject = {exports: {}};
definitions.get("function-widget-1:download/config.js")(() => {}, {}, moduleObject);
const config = moduleObject.exports;
const common = {isPlatformWindows: () => true, isChrome: () => true, checkIsShare: () => false};
const startOffset = source.indexOf("function calculateDownloadKey(options)");
const endOffset = source.indexOf("module.exports = {", startOffset);
assert.ok(startOffset >= 0 && endOffset > startOffset, "Native download key function must exist");
const nativeKey = vm.runInNewContext(source.slice(startOffset, endOffset) + "\ncalculateDownloadKey", {
    downloadConfig: config, downloadCommonUtil: common,
    getContext: () => ({pageInfo: {currentProduct: "share"}}),
    hasDir: list => list.some(f => f.isdir === 1),
    getExtName: name => (name.match(/\.(\w+)$/) || ["", ""])[1]
});
for (const list of [
    [{path: "/small.zip", server_filename: "small.zip", size: 12, isdir: 0}],
    [{path: "/huge.exe", server_filename: "huge.exe", size: 4e9, isdir: 0}],
    [{path: "/folder", size: 0, isdir: 1}],
    Array.from({length: 100}, (_, i) => ({path: "/file" + i, size: 12, isdir: 0}))
]) {
    for (const hasDlink of [false, true]) {
        assert.equal(helper.downloadKey({list, hasDlink}, config, common), nativeKey({list, hasDlink}));
    }
}
let originalCalls = 0, clientCalls = 0, dialogCalls = 0;
const messages = [];
const ctx = {
    pageInfo: {currentProduct: "share"},
    locals: {get(...args) {const cb = args.at(-1); if (typeof cb === "function") cb("owner", "share", "sign", 123, false, 1, "");}},
    list: {getSelected: () => []}, log: {send() {}},
    tools: {baseService: {parseDirFromPath: p => p}}
};
const context = {getContext: () => ctx, setContext() {}};
const modules = {
    context, config, common, controller: {download() {originalCalls++;}},
    dialog: {initDialogEvent() {dialogCalls++;}},
    client: {start(key, options) {
        clientCalls++;
        assert.equal(options.share_id, "share");
        assert.equal(options.sign, "sign");
        assert.equal(options.list, files);
        assert.equal(key[1], "1");
        options.shareDownloadTelemetry.taskStarted(options.shareDownloadTrace, "guanjia");
    }}
};
const requests = helper.installBridge(modules);
modules.controller.download({list: []});
let pendingVerify, nativeFailures = 0;
const originalVerify = options => {pendingVerify = options;};
const header = {nameVerify: originalVerify};
const ab = {getSidListArr: () => Promise.resolve([]), getSuidListArr: () => Promise.resolve([])};
const dependencies = {
    "base:widget/libs/underscore.js": {map: (l, f) => l.map(f), some: (l, f) => l.some(f), pluck: (l, k) => l.map(f => f[k])},
    "function-widget-1:download/util/context.js": context,
    "function-widget-1:download/logs/agentLog.js": {sendlog() {}},
    "function-widget-1:download/logs/shareDownloadTelemetry.js": {isTrackable: () => false},
    "function-widget-1:widget/system/utils/ab.js": ab,
    "function-widget-1:download/controller/downloadController.js": modules.controller
};
const entryModule = {exports: {}};
const entryFactory = vm.runInNewContext("(" + definitions.get("function-widget-1:download/start.js").toString() + ")", {
    window: {yunHeader: header, SHAREPAGETYPE: "multi_file_page"}, location: {pathname: "/s/test"},
    localStorage: {getItem: () => ""}, Promise, console, setTimeout, clearTimeout,
    document: {createElement: () => ({}), body: {appendChild() {}}, querySelector: () => ({})}
});
entryFactory(id => {assert.ok(id in dependencies, id); return dependencies[id];}, {}, entryModule);
const files = [{fs_id: 1, path: "/selected.zip", server_filename: "selected.zip", size: 1, isdir: 0}];
const request = {report: (message, finished) => messages.push({message, finished})};
requests.set(files, request);
helper.startVerified(entryModule.exports, ctx, files, header, request);
assert.equal(header.nameVerify, originalVerify);
assert.equal(clientCalls, 0, "Task must wait for native verification");
modules.controller.download({list: [{path: "/other"}]});
pendingVerify.complete();
assert.equal(clientCalls, 1);
assert.equal(dialogCalls, 1);
assert.equal(originalCalls, 2, "Unrelated downloads must use original controller");
assert.equal(messages.at(-1).finished, true);
modules.controller.download({list: files});
assert.equal(clientCalls, 1, "Same request must not be submitted twice");
const failedRequest = {report: (message, finished) => messages.push({message, finished})};
helper.startVerified({start() {header.nameVerify({failed() {nativeFailures++;}});}}, ctx, [], header, failedRequest);
pendingVerify.failed();
assert.equal(nativeFailures, 1);
assert.equal(failedRequest.expired, true);
assert.equal(messages.at(-1).finished, true);
assert.equal(header.nameVerify, originalVerify);
assert.throws(() => helper.startVerified({start() {throw new Error("entry failure");}}, ctx, [], header, failedRequest), /entry failure/);
assert.equal(header.nameVerify, originalVerify, "Entry exceptions must restore native verification method");
const expired = [{path: "/expired"}];
requests.set(expired, {expired: true, report() {}});
modules.controller.download({list: expired});
assert.equal(originalCalls, 2);
assert.equal(clientCalls, 1);
modules.client.start = () => {throw new Error("native failure");};
const failedFiles = [{path: "/failed"}];
requests.set(failedFiles, {report: message => messages.push({message})});
modules.controller.download({list: failedFiles});
assert.match(messages.at(-1).message, /native failure/);
assert.equal(originalCalls, 2, "Client failure must not fall back to browser download");
console.log("PASS: 8 native key comparisons; native entry/verification/selection routing; original downloads preserved; duplicate, expired and failed requests; callback restoration.");
