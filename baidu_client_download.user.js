// ==UserScript==
// @name         百度网盘：用客户端下载
// @namespace    local.baidu-client-download
// @version      0.1.0
// @description  分享页增加客户端下载入口，复用百度官方验证和客户端任务流程。
// @match        https://pan.baidu.com/s/*
// @match        https://pan.baidu.com/share/link*
// @run-at       document-end
// @grant        unsafeWindow
// @noframes
// @license      MIT
// ==/UserScript==

(function () {
    "use strict";

    var PREFIX = "function-widget-1:download/";

    // Seven positions, in the same order as the supplied downloadController.
    function downloadKey(options, config, common) {
        var files = options.list;
        var totalMiB = Math.ceil(files.reduce(function (sum, file) {
            return sum + (Number(file.size) || 0);
        }, 0) / 1048576);
        var size = totalMiB < config.sizeConfig.fileSizeSmall
            ? config.FILE_SIZE_LESS_SMALL
            : totalMiB <= config.sizeConfig.fileSizeLimit
                ? config.File_SIZE_BETWEEN_SMALL_AND_LIMIT
                : config.FILE_SIZE_MORE_LIMIT;
        var directory = files.some(function (file) { return Number(file.isdir) === 1; });
        var special = files.length === 1 && !directory && common.isChrome()
            && /\.(exe|apk)$/i.test(files[0].server_filename || "");
        return [
            common.isPlatformWindows() ? config.PLATFORM_WINDOWS : config.PLATFORM_MAC,
            config.PRODUCT_SHARE,
            files.length === 1 ? config.FILE_NUM_SINGLE
                : files.length < 100 ? config.FILE_NUM_MULTIPLE : config.FILE_NUM_MORE_100,
            options.hasDlink ? config.FILE_HASDLINK : config.FILE_NODLINK,
            directory ? config.FILE_HASDIR : config.FILE_NOTDIR,
            size,
            special ? config.FILE_TYPE_CHROMEAPKEXE : config.FILE_TYPE_GENERAL
        ].join("");
    }

    // Match by a fresh array identity, never by a global "next download" flag.
    // start.js keeps this array through nameVerify and locals.get callbacks.
    function installBridge(modules) {
        var requests = new WeakMap();
        var original = modules.controller.download;
        modules.controller.download = function (options) {
            var request = requests.get(options.list);
            if (!request) return original.apply(this, arguments);
            if (request.consumed) return;
            request.consumed = true;
            if (request.expired) {
                request.report("请求已过期，请重新点击；没有转为浏览器下载。", true);
                if (options.shareDownloadTelemetry && options.shareDownloadTrace) {
                    options.shareDownloadTelemetry.attemptEnded(options.shareDownloadTrace, {
                        outcome: "canceled", reason: "client_button_expired"
                    });
                }
                return;
            }
            try {
                var nativeTelemetry = options.shareDownloadTelemetry;
                var trace = options.shareDownloadTrace || {
                    attemptId: "client_button_" + Date.now(), initialStrategy: "guanjia"
                };
                var telemetry = Object.create(nativeTelemetry || null);
                ["invokeStarted", "invokeSucceeded", "taskStarted", "attemptEnded"].forEach(function (method) {
                    telemetry[method] = function () {
                        if (nativeTelemetry && options.shareDownloadTrace) {
                            nativeTelemetry[method].apply(nativeTelemetry, arguments);
                        }
                        if (method === "taskStarted") request.report("官方接口已确认客户端任务启动。", true);
                        if (method === "attemptEnded") {
                            var result = arguments[1] || {};
                            request.report(result.outcome === "success"
                                ? "官方接口已确认客户端任务启动。"
                                : "客户端未确认下载任务：" + (result.error_code || result.reason || "未知原因"), true);
                        }
                    };
                });
                var clientOptions = Object.assign({}, options, {
                    mode: "preInstall",
                    newDownloadPolicyClient: true,
                    shareDownloadTrace: trace,
                    shareDownloadTelemetry: telemetry,
                    onClientTaskUnconfirmed: function () {
                        request.report("客户端未确认任务，请检查 Chrome 的打开应用提示和客户端状态。", true);
                    },
                    packName: modules.context.getContext().tools.baseService.parseDirFromPath(options.list[0].path),
                    logMsg: {
                        category: "share-singleFileDownloadCategory",
                        actionCompulsoryPlugin: "actionCompulsoryPluginDialog",
                        actionRecommendPlugin: "actionRecommendPluginDialog",
                        actionDownloadClient: "downloadClientAction",
                        actionAccelerateDownload: "accelerateDownloadAction",
                        actionOrdinaryDownload: "ordinaryDownloadAction",
                        actionDownReportIssue: "downReportIssueAction"
                    }
                });
                var key = downloadKey(clientOptions, modules.config, modules.common);
                if (nativeTelemetry && options.shareDownloadTrace) {
                    trace.initialStrategy = "guanjia";
                    trace.downloadKey = key;
                    nativeTelemetry.strategyDecided(trace, {
                        initial_strategy: "guanjia", execution_strategy: "guanjia", download_key: key
                    });
                }
                request.report("正在通过官方接口启动客户端，请留意 Chrome 的打开应用提示。", false);
                modules.dialog.initDialogEvent(key, clientOptions);
                modules.client.start(key, clientOptions);
            } catch (error) {
                if (options.shareDownloadTelemetry && options.shareDownloadTrace) {
                    options.shareDownloadTelemetry.attemptEnded(options.shareDownloadTrace, {
                        outcome: "error", reason: "client_button_error"
                    });
                }
                request.report("调用失败：" + error.message + "。没有转为浏览器下载。", true);
            }
        };
        return requests;
    }

    // Native start() calls nameVerify synchronously but its callbacks may run later.
    // Restore the method immediately; only this invocation's failure callback changes.
    function startVerified(entry, ctx, files, header, request) {
        if (!header || typeof header.nameVerify !== "function") {
            throw new Error("网页实名认证入口尚未准备完成");
        }
        var original = header.nameVerify;
        function verify(options) {
            var callbacks = Object.assign({}, options, {
                failed: function () {
                    request.expired = true;
                    try {
                        if (typeof options.failed === "function") return options.failed.apply(this, arguments);
                    } finally {
                        request.report("网页实名认证未完成，未提交客户端任务。", true);
                    }
                }
            });
            return original.call(this, callbacks);
        }
        header.nameVerify = verify;
        try {
            if (header.nameVerify !== verify) throw new Error("无法连接网页验证入口");
            return entry.start(ctx, {filesList: files, entry_name: "client_download_button"});
        } finally {
            if (header.nameVerify === verify) header.nameVerify = original;
        }
    }

    if (typeof module === "object" && module.exports && typeof window === "undefined") {
        module.exports = {downloadKey: downloadKey, installBridge: installBridge, startVerified: startVerified};
        return;
    }

    var page = unsafeWindow;
    var panel = document.createElement("div");
    panel.id = "baidu-client-download-panel";
    panel.style.cssText = "position:fixed;right:24px;bottom:24px;z-index:2147483647;max-width:330px;padding:12px;background:#fff;color:#222;border:1px solid #ddd;border-radius:10px;box-shadow:0 3px 16px #0002;font:14px/1.5 sans-serif";
    var button = document.createElement("button");
    button.type = "button";
    button.textContent = "用客户端下载";
    button.style.cssText = "padding:8px 18px;border:0;border-radius:6px;background:#1677ff;color:white;cursor:pointer;font:inherit";
    var status = document.createElement("div");
    status.setAttribute("role", "status");
    status.style.cssText = "margin-top:8px;overflow-wrap:anywhere";
    status.textContent = "勾选文件后点击；单文件页可直接点击。";
    panel.append(button, status);
    document.body.appendChild(panel);

    var loaded;
    var requests;
    var busy = false;
    var generation = 0;

    function loadModule(id) {
        return new Promise(function (resolve, reject) {
            if (typeof page.require !== "function") {
                reject(new Error("此页面没有受支持的百度下载模块"));
                return;
            }
            try {
                var existing = page.require(id);
                if (existing) { resolve(existing); return; }
            } catch (error) { /* Load an official module on demand. */ }
            if (typeof page.require.async !== "function") {
                reject(new Error("下载模块尚未加载，请刷新页面后重试"));
                return;
            }
            var timer = setTimeout(function () { reject(new Error("下载模块加载超时")); }, 8000);
            try {
                page.require.async(id, function (value) {
                    clearTimeout(timer);
                    value ? resolve(value) : reject(new Error("下载模块不可用"));
                });
            } catch (error) { clearTimeout(timer); reject(error); }
        });
    }

    async function prepare() {
        if (loaded) return loaded;
        var names = {
            entry: "start.js", context: "util/context.js", controller: "controller/downloadController.js",
            config: "config.js", common: "util/downloadCommonUtil.js",
            dialog: "service/dialogDownload.js", client: "service/guanjiaDownloadController.js"
        };
        var modules = {};
        modules.context = await loadModule(PREFIX + names.context);
        var ctx = modules.context.getContext();
        if (!ctx) {
            var system = await loadModule("system-core:context/context.js");
            ctx = system.instanceForSystem;
        }
        if (!ctx || !ctx.pageInfo || ctx.pageInfo.currentProduct !== "share") {
            throw new Error("分享页尚未准备完成，无法取得下载上下文");
        }
        modules.context.setContext(ctx);
        await Promise.all(Object.keys(names).map(async function (name) {
            if (name === "context") return;
            modules[name] = await loadModule(PREFIX + names[name]);
        }));
        if (typeof modules.entry.start !== "function" || typeof modules.controller.download !== "function"
            || typeof modules.client.start !== "function" || typeof modules.dialog.initDialogEvent !== "function") {
            throw new Error("百度下载接口已变化，需要适配新版模块");
        }
        requests = installBridge(modules);
        loaded = modules;
        return modules;
    }

    button.addEventListener("click", async function () {
        if (busy) return;
        busy = true;
        var currentGeneration = ++generation;
        button.disabled = true;
        status.textContent = "正在准备客户端任务…";
        var timer;
        var request;
        function report(message, finished) {
            if (currentGeneration !== generation) return;
            status.textContent = message;
            if (finished) { clearTimeout(timer); busy = false; button.disabled = false; }
        }
        try {
            var modules = await prepare();
            var ctx = modules.context.getContext();
            if (!ctx || !ctx.list || !ctx.locals || ctx.pageInfo.currentProduct !== "share"
                || modules.common.checkIsShare() || ctx.pageInfo.currentSubProduct === "doc-share") {
                throw new Error("仅支持普通百度网盘分享页，或页面尚未准备完成");
            }
            var selected = ctx.list.getSelected();
            if ((!selected || !selected.length) && page.SHAREPAGETYPE === "single_file_page") {
                var single = ctx.locals.get("file_list");
                if (Array.isArray(single) && single.length === 1) selected = single;
            }
            if (!Array.isArray(selected) || !selected.length) throw new Error("请先勾选要下载的文件");
            if (selected.some(function (file) { return !file || !file.path || file.fs_id == null; })) {
                throw new Error("选中文件信息不完整，请刷新页面");
            }
            if (selected.every(function (file) { return /\.fcb$/i.test(file.path); })) {
                throw new Error("百度官方不支持下载 fcb 文件");
            }
            var nativeTelemetry = await loadModule(PREFIX + "logs/shareDownloadTelemetry.js");
            if (nativeTelemetry.isAttemptActive()) throw new Error("已有下载流程正在进行，请先完成或关闭它");
            var files = selected.slice();
            request = {report: report, expired: false, consumed: false};
            requests.set(files, request);
            timer = setTimeout(function () {
                request.expired = true;
                report("尚未确认任务启动。请检查网页验证、Chrome 提示及客户端，避免重复提交。", true);
            }, 90000);
            startVerified(modules.entry, ctx, files, page.yunHeader, request);
        } catch (error) {
            if (request) request.expired = true;
            report(error.message + "。没有转为浏览器下载。", true);
        }
    });
})();
