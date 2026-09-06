// ==UserScript==
// @name         kemono.party图片下载器
// @name:en      kemono.party Downloader
// @namespace    http://tampermonkey.net/
// @version      1.1.1
// @description  Download kemono.party Images.
// @description:en  Download kemono.party Images.
// @author       endedge
// @match        https://kemono.party/*
// @match        https://kemono.su/*
// @match        https://kemono.cr/*
// @include      /^https:\/\/pawchive\.[a-z0-9-]+\/.*$/
// @icon         https://kemono.party/favicon.ico
// @connect      file.pawchive.st
// @connect      file.pawchive.pw
// @grant        GM_xmlhttpRequest
// ==/UserScript==

(function () {
    var maxDownloadAttempts = 3;
    var maxConcurrentDownloads = 4;
    var requestTimeoutMilliseconds = 120000;
    var invalidFileNameCharacters = /[<>:"/\\|?*\u0000-\u001F]/g;
    var activeTask = null;

    function sanitizeFileName(value) {
        var sanitized = String(value)
            .replace(invalidFileNameCharacters, "_")
            .replace(/[. ]+$/g, "")
            .trim();
        return sanitized || "download";
    }

    function getExtension(url) {
        var baseUrl = typeof window !== "undefined" ? window.location.href : "https://example.invalid/";
        var pathname = new URL(url, baseUrl).pathname;
        var match = pathname.match(/\.([a-z0-9]{1,10})$/i);
        return match ? match[1].toLowerCase() : "bin";
    }

    function parseResponseHeaders(rawHeaders) {
        var headers = {};
        String(rawHeaders || "").split(/\r?\n/).forEach(function (line) {
            var separator = line.indexOf(":");
            if (separator <= 0) {
                return;
            }
            var name = line.slice(0, separator).trim().toLowerCase();
            var value = line.slice(separator + 1).trim();
            headers[name] = value;
        });
        return headers;
    }

    function readBlobBytes(blob, start, end) {
        return blob.slice(start, end).arrayBuffer().then(function (buffer) {
            return new Uint8Array(buffer);
        });
    }

    function bytesEqual(bytes, offset, expected) {
        if (offset < 0 || offset + expected.length > bytes.length) {
            return false;
        }
        for (var index = 0; index < expected.length; index++) {
            if (bytes[offset + index] !== expected[index]) {
                return false;
            }
        }
        return true;
    }

    function asciiEquals(bytes, offset, value) {
        for (var index = 0; index < value.length; index++) {
            if (offset + index >= bytes.length || bytes[offset + index] !== value.charCodeAt(index)) {
                return false;
            }
        }
        return true;
    }

    function hasJpegEndMarker(bytes) {
        for (var index = bytes.length - 2; index >= 0; index--) {
            if (bytes[index] === 0xFF && bytes[index + 1] === 0xD9) {
                return true;
            }
        }
        return false;
    }

    function readUint32LittleEndian(bytes, offset) {
        return (
            bytes[offset] +
            bytes[offset + 1] * 0x100 +
            bytes[offset + 2] * 0x10000 +
            bytes[offset + 3] * 0x1000000
        );
    }

    async function validateImageResponse(response) {
        var status = Number(response && response.status);
        if (status < 200 || status >= 300) {
            return { valid: false, reason: "HTTP " + (status || "error") };
        }

        var blob = response && response.response;
        if (
            !blob ||
            typeof blob.size !== "number" ||
            typeof blob.slice !== "function" ||
            blob.size === 0
        ) {
            return { valid: false, reason: "empty response" };
        }

        var headers = parseResponseHeaders(response.responseHeaders);
        var contentLength = Number(headers["content-length"]);
        var contentEncoding = (headers["content-encoding"] || "identity").toLowerCase();
        if (
            Number.isSafeInteger(contentLength) &&
            contentLength > 0 &&
            contentEncoding === "identity" &&
            contentLength !== blob.size
        ) {
            return { valid: false, reason: "Content-Length mismatch" };
        }

        var head = await readBlobBytes(blob, 0, Math.min(16, blob.size));
        var tail = await readBlobBytes(blob, Math.max(0, blob.size - 16), blob.size);

        if (bytesEqual(head, 0, [0xFF, 0xD8, 0xFF])) {
            return hasJpegEndMarker(tail)
                ? { valid: true, reason: "" }
                : { valid: false, reason: "JPEG end marker missing" };
        }

        if (bytesEqual(head, 0, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) {
            return bytesEqual(tail, tail.length - 12, [
                0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
                0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
            ])
                ? { valid: true, reason: "" }
                : { valid: false, reason: "PNG IEND missing" };
        }

        if (asciiEquals(head, 0, "GIF87a") || asciiEquals(head, 0, "GIF89a")) {
            return tail[tail.length - 1] === 0x3B
                ? { valid: true, reason: "" }
                : { valid: false, reason: "GIF trailer missing" };
        }

        if (asciiEquals(head, 0, "RIFF") && asciiEquals(head, 8, "WEBP")) {
            var declaredSize = readUint32LittleEndian(head, 4) + 8;
            return declaredSize === blob.size
                ? { valid: true, reason: "" }
                : { valid: false, reason: "WebP size mismatch" };
        }

        return { valid: true, reason: "" };
    }

    function createCrc32Table() {
        var table = new Uint32Array(256);
        for (var index = 0; index < 256; index++) {
            var value = index;
            for (var bit = 0; bit < 8; bit++) {
                value = value & 1
                    ? 0xEDB88320 ^ (value >>> 1)
                    : value >>> 1;
            }
            table[index] = value >>> 0;
        }
        return table;
    }

    var crc32Table = createCrc32Table();

    async function crc32Blob(blob, onChunk) {
        if (!blob || typeof blob.stream !== "function") {
            throw new Error("当前浏览器不支持 Blob 流式读取");
        }
        var reader = blob.stream().getReader();
        var crc = 0xFFFFFFFF;
        try {
            while (true) {
                var chunk = await reader.read();
                if (chunk.done) {
                    break;
                }
                var bytes = chunk.value;
                for (var index = 0; index < bytes.length; index++) {
                    crc = crc32Table[(crc ^ bytes[index]) & 0xFF] ^ (crc >>> 8);
                }
                if (onChunk) {
                    onChunk(bytes.length);
                }
            }
        } finally {
            reader.releaseLock();
        }
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    function getDosDateTime(date) {
        var year = Math.max(1980, date.getFullYear());
        return {
            date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
            time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
        };
    }

    function createLocalZipHeader(record) {
        var header = new Uint8Array(30 + record.nameBytes.length);
        var view = new DataView(header.buffer);
        view.setUint32(0, 0x04034B50, true);
        view.setUint16(4, 20, true);
        view.setUint16(6, 0x0800, true);
        view.setUint16(8, 0, true);
        view.setUint16(10, record.dosTime, true);
        view.setUint16(12, record.dosDate, true);
        view.setUint32(14, record.crc32, true);
        view.setUint32(18, record.size, true);
        view.setUint32(22, record.size, true);
        view.setUint16(26, record.nameBytes.length, true);
        view.setUint16(28, 0, true);
        header.set(record.nameBytes, 30);
        return header;
    }

    function createCentralZipHeader(record) {
        var header = new Uint8Array(46 + record.nameBytes.length);
        var view = new DataView(header.buffer);
        view.setUint32(0, 0x02014B50, true);
        view.setUint16(4, 0x0314, true);
        view.setUint16(6, 20, true);
        view.setUint16(8, 0x0800, true);
        view.setUint16(10, 0, true);
        view.setUint16(12, record.dosTime, true);
        view.setUint16(14, record.dosDate, true);
        view.setUint32(16, record.crc32, true);
        view.setUint32(20, record.size, true);
        view.setUint32(24, record.size, true);
        view.setUint16(28, record.nameBytes.length, true);
        view.setUint16(30, 0, true);
        view.setUint16(32, 0, true);
        view.setUint16(34, 0, true);
        view.setUint16(36, 0, true);
        view.setUint32(38, 0, true);
        view.setUint32(42, record.localOffset, true);
        header.set(record.nameBytes, 46);
        return header;
    }

    function createEndOfCentralDirectory(fileCount, centralSize, centralOffset) {
        var footer = new Uint8Array(22);
        var view = new DataView(footer.buffer);
        view.setUint32(0, 0x06054B50, true);
        view.setUint16(4, 0, true);
        view.setUint16(6, 0, true);
        view.setUint16(8, fileCount, true);
        view.setUint16(10, fileCount, true);
        view.setUint32(12, centralSize, true);
        view.setUint32(16, centralOffset, true);
        view.setUint16(20, 0, true);
        return footer;
    }

    async function buildStoredZip(results, onProgress) {
        var maximumUint16 = 0xFFFF;
        var maximumUint32 = 0xFFFFFFFF;
        if (results.length > maximumUint16) {
            throw new Error("ZIP 文件数量超过 65535 个");
        }

        var encoder = new TextEncoder();
        var totalInputBytes = results.reduce(function (total, result) {
            return total + result.blob.size;
        }, 0);
        var processedBytes = 0;
        var localOffset = 0;
        var localParts = [];
        var records = [];
        var timestamp = getDosDateTime(new Date());

        for (var index = 0; index < results.length; index++) {
            var result = results[index];
            if (result.blob.size > maximumUint32) {
                throw new Error("单个文件超过经典 ZIP 的 4GB 限制");
            }
            var nameBytes = encoder.encode(result.item.fileName);
            if (nameBytes.length > maximumUint16) {
                throw new Error("ZIP 内文件名过长");
            }

            var crc32 = await crc32Blob(result.blob, function (chunkSize) {
                processedBytes += chunkSize;
                if (onProgress) {
                    onProgress({
                        completedFiles: index,
                        fileCount: results.length,
                        processedBytes: processedBytes,
                        totalBytes: totalInputBytes,
                    });
                }
            });
            var record = {
                nameBytes: nameBytes,
                crc32: crc32,
                size: result.blob.size,
                dosTime: timestamp.time,
                dosDate: timestamp.date,
                localOffset: localOffset,
            };
            var localHeader = createLocalZipHeader(record);
            localParts.push(localHeader, result.blob);
            localOffset += localHeader.length + result.blob.size;
            if (localOffset > maximumUint32) {
                throw new Error("ZIP 总大小超过经典 ZIP 的 4GB 限制");
            }
            records.push(record);
            if (onProgress) {
                onProgress({
                    completedFiles: index + 1,
                    fileCount: results.length,
                    processedBytes: processedBytes,
                    totalBytes: totalInputBytes,
                });
            }
        }

        var centralParts = records.map(createCentralZipHeader);
        var centralSize = centralParts.reduce(function (total, part) {
            return total + part.length;
        }, 0);
        if (localOffset + centralSize + 22 > maximumUint32) {
            throw new Error("ZIP 总大小超过经典 ZIP 的 4GB 限制");
        }
        var footer = createEndOfCentralDirectory(records.length, centralSize, localOffset);
        return new Blob(localParts.concat(centralParts, [footer]), {
            type: "application/zip",
        });
    }

    function createDownloadTask(mode, hooks) {
        hooks = hooks || {};
        return {
            mode: mode,
            cancelled: false,
            activeRequests: new Set(),
            completed: 0,
            total: 0,
            failure: null,
            failures: [],
            retainResults: hooks.retainResults !== false,
            onProgress: hooks.onProgress || function () {},
            onRetry: hooks.onRetry || function () {},
            onResult: hooks.onResult || function () {},
        };
    }

    function cancelTask(task, failure) {
        if (task.cancelled) {
            return;
        }
        task.cancelled = true;
        task.failure = failure;
        task.activeRequests.forEach(function (request) {
            if (request && typeof request.abort === "function") {
                request.abort();
            }
        });
        task.activeRequests.clear();
    }

    function requestOnce(item, task, requestFn) {
        return new Promise(function (resolve, reject) {
            if (task.cancelled) {
                reject(new Error("task cancelled"));
                return;
            }

            var requestHandle;
            var settled = false;

            function finish(callback, value) {
                if (settled) {
                    return;
                }
                settled = true;
                if (requestHandle) {
                    task.activeRequests.delete(requestHandle);
                }
                callback(value);
            }

            try {
                requestHandle = requestFn({
                    method: "GET",
                    url: item.url,
                    binary: true,
                    responseType: "blob",
                    timeout: requestTimeoutMilliseconds,
                    onload: function (response) {
                        finish(resolve, response);
                    },
                    onerror: function () {
                        finish(reject, new Error("network error"));
                    },
                    ontimeout: function () {
                        finish(reject, new Error("request timeout"));
                    },
                    onabort: function () {
                        finish(reject, new Error("request aborted"));
                    },
                });
                if (!settled && requestHandle) {
                    task.activeRequests.add(requestHandle);
                }
            } catch (error) {
                finish(reject, error);
            }
        });
    }

    async function requestImage(item, task, requestFn) {
        var lastReason = "download failed";
        for (var attempt = 1; attempt <= maxDownloadAttempts; attempt++) {
            if (task.cancelled) {
                throw new Error("task cancelled");
            }
            if (attempt > 1) {
                task.onRetry(item, attempt, maxDownloadAttempts);
            }
            try {
                var response = await requestOnce(item, task, requestFn);
                var validation = await validateImageResponse(response);
                if (validation.valid) {
                    return { item: item, blob: response.response };
                }
                lastReason = validation.reason;
            } catch (error) {
                lastReason = error && error.message ? error.message : String(error);
            }
        }
        var exhaustedError = new Error(lastReason);
        exhaustedError.item = item;
        throw exhaustedError;
    }

    async function runDownloadQueue(items, task, requestFn) {
        var results = new Array(items.length);
        var nextIndex = 0;
        task.total = items.length;

        async function worker() {
            while (!task.cancelled) {
                var itemIndex = nextIndex;
                nextIndex++;
                if (itemIndex >= items.length) {
                    return;
                }

                var item = items[itemIndex];
                try {
                    var result = await requestImage(item, task, requestFn);
                    await task.onResult(result);
                    if (task.retainResults) {
                        results[itemIndex] = result;
                    }
                } catch (error) {
                    var failure = {
                        item: item,
                        reason: error && error.message ? error.message : String(error),
                    };
                    if (task.mode === "zip") {
                        cancelTask(task, failure);
                        throw error;
                    }
                    task.failures.push(failure);
                } finally {
                    task.completed++;
                    task.onProgress(task.completed, task.total);
                }
            }
        }

        var workerCount = Math.min(maxConcurrentDownloads, items.length);
        var workers = Array.from({ length: workerCount }, function () {
            return worker();
        });
        await Promise.all(workers);

        if (task.cancelled && task.failure) {
            var taskError = new Error(task.failure.reason);
            taskError.item = task.failure.item;
            throw taskError;
        }
        return results.filter(Boolean);
    }

    function extractPublishedDate(text) {
        var match = String(text || "").match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
        return match ? match[1] + match[2] + match[3] : "";
    }

    function createZipFileName(metadata) {
        var dateSuffix = metadata.publishedDate
            ? " [" + metadata.publishedDate + "]"
            : "";
        return "[" + metadata.author + "] " + metadata.title + dateSuffix + ".zip";
    }

    if (typeof module !== "undefined" && module.exports) {
        module.exports = {
            cancelTask: cancelTask,
            buildStoredZip: buildStoredZip,
            crc32Blob: crc32Blob,
            createDownloadTask: createDownloadTask,
            createImageFileName: createImageFileName,
            createItems: createItems,
            createZipFileName: createZipFileName,
            extractPublishedDate: extractPublishedDate,
            getExtension: getExtension,
            parseResponseHeaders: parseResponseHeaders,
            requestImage: requestImage,
            runDownloadQueue: runDownloadQueue,
            sanitizeFileName: sanitizeFileName,
            validateImageResponse: validateImageResponse,
        };
        return;
    }

    var checkbox = document.createElement('input');
    checkbox.type = "checkbox";
    checkbox.id = "needFirstImageCheckbox";

    var checkboxLabel = document.createElement('label')
    checkboxLabel.htmlFor = "needFirstImageCheckbox";
    checkboxLabel.appendChild(document.createTextNode('Need First Image'));

    var span = document.createElement("span");
    span.textContent = "Download Pictures";

    var spanZip = document.createElement("span");
    spanZip.textContent = "Download ZIP";

    var status = document.createElement("span");
    status.className = "download_status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.style.display = "inline-block";
    status.style.marginLeft = "0.75rem";
    status.style.whiteSpace = "normal";

    var modifiedPicName = document.createElement("span");
    modifiedPicName.textContent = "Modified Names";

    var button = document.createElement("button");
    button.classList.add("post__download");
    button.type = "button";
    button.appendChild(span);

    button.onclick = runIndividualDownloads;

    var buttonZip = document.createElement("button");
    buttonZip.classList.add("zip__download");
    buttonZip.type = "button";
    buttonZip.appendChild(spanZip);

    buttonZip.onclick = runZipDownload;

    var buttonModifiedPicName = document.createElement("button");
    buttonModifiedPicName.classList.add("modified_name");
    buttonModifiedPicName.type = "button";
    buttonModifiedPicName.appendChild(modifiedPicName);
    buttonModifiedPicName.onclick = function () {
        modifiedNames();
    }

    function appendButtons() {
        var p = document.getElementsByClassName("post__actions")[0];
        if (p && !p.querySelector(".post__download")) {
            p.appendChild(button);
            p.appendChild(buttonZip);
            p.appendChild(buttonModifiedPicName);
            p.appendChild(checkbox);
            p.appendChild(checkboxLabel);
            p.appendChild(status);
            return true;
        }
        return false;
    }

    appendButtons();

    var observer = new MutationObserver(function () {
        appendButtons();
    });
    observer.observe(document.body, {
        childList: true,
        subtree: true,
    });

    function setStatus(message, state) {
        status.textContent = message;
        status.dataset.state = state;
        if (state === "error") {
            status.style.color = "#d32f2f";
        } else if (state === "success") {
            status.style.color = "#2e7d32";
        } else {
            status.style.color = "";
        }
    }

    function setControlsDisabled(disabled) {
        button.disabled = disabled;
        buttonZip.disabled = disabled;
        buttonModifiedPicName.disabled = disabled;
    }

    function getPageMetadata() {
        var titleElement = document.querySelector(".post__title span");
        var authorElement = document.getElementsByClassName("post__user-name")[0];
        var publishedElement = document.querySelector(".post__published");
        if (!titleElement || !authorElement) {
            throw new Error("找不到帖子标题或作者信息");
        }
        return {
            title: sanitizeFileName(titleElement.textContent),
            author: sanitizeFileName(authorElement.textContent.replace(/\s+/g, "")),
            publishedDate: extractPublishedDate(
                publishedElement ? publishedElement.textContent : ""
            ),
        };
    }

    function getImageEntries() {
        var thumbnailList = getFileThumbs();
        var entries = [];
        for (var index = 0; index < thumbnailList.length; index++) {
            if (index === 0 && !checkbox.checked) {
                continue;
            }
            entries.push({
                index: index,
                url: thumbnailList[index].href,
            });
        }
        return entries;
    }

    function createImageFileName(metadata, sequenceNumber, total, url) {
        var parts = [metadata.author, metadata.title];
        if (metadata.publishedDate) {
            parts.push(metadata.publishedDate);
        }
        if (total > 1) {
            parts.push(
                String(sequenceNumber).padStart(String(total).length, "0")
            );
        }
        return sanitizeFileName(parts.join("_") + "." + getExtension(url));
    }

    function createItems(entries, metadata) {
        return entries.map(function (entry, position) {
            return {
                index: entry.index,
                url: entry.url,
                fileName: createImageFileName(
                    metadata,
                    position + 1,
                    entries.length,
                    entry.url
                ),
            };
        });
    }

    function createUiTask(mode, items, onResult) {
        return createDownloadTask(mode, {
            retainResults: mode === "zip",
            onResult: onResult,
            onRetry: function (item, attempt, maximumAttempts) {
                if (!activeTask || activeTask.cancelled) {
                    return;
                }
                setStatus(
                    "正在重试：第 " + (item.index + 1) + " 张（第 " +
                    attempt + "/" + maximumAttempts + " 次）",
                    "working"
                );
            },
            onProgress: function (completed, total) {
                if (!activeTask || activeTask.cancelled) {
                    return;
                }
                var percent = total === 0 ? 0 : Math.floor((completed / total) * 100);
                setStatus("下载中：" + completed + "/" + total + "（" + percent + "%）", "working");
            },
        });
    }

    function triggerBlobDownload(blob, fileName) {
        var objectUrl = URL.createObjectURL(blob);
        var tag = document.createElement("a");
        tag.href = objectUrl;
        tag.download = fileName;
        document.body.appendChild(tag);
        tag.click();
        document.body.removeChild(tag);
        setTimeout(function () {
            URL.revokeObjectURL(objectUrl);
        }, 1000);
    }

    async function runZipDownload() {
        if (activeTask) {
            return;
        }

        var task;
        try {
            var metadata = getPageMetadata();
            var items = createItems(getImageEntries(), metadata);
            if (items.length === 0) {
                throw new Error("当前帖子没有可下载的图片");
            }

            setControlsDisabled(true);
            setStatus("准备下载：共 " + items.length + " 张", "working");
            task = createUiTask("zip", items);
            activeTask = task;
            var results = await runDownloadQueue(items, task, GM_xmlhttpRequest);

            var lastZipPercent = -1;
            setStatus("正在准备 ZIP：0/" + results.length + "（0%）", "working");
            var zipBlob = await buildStoredZip(results, function (zipProgress) {
                var percent = zipProgress.totalBytes === 0
                    ? 100
                    : Math.floor((zipProgress.processedBytes / zipProgress.totalBytes) * 100);
                if (percent === lastZipPercent) {
                    return;
                }
                lastZipPercent = percent;
                setStatus(
                    "正在准备 ZIP：" + zipProgress.completedFiles + "/" +
                    zipProgress.fileCount + "（" + percent + "%）",
                    "working"
                );
            });

            triggerBlobDownload(zipBlob, createZipFileName(metadata));
            setStatus("下载完成：" + items.length + " 张", "success");
        } catch (error) {
            var failedItem = task && task.failure && task.failure.item;
            var reason = task && task.failure
                ? task.failure.reason
                : (error && error.message ? error.message : String(error));
            var prefix = failedItem
                ? "第 " + (failedItem.index + 1) + " 张图片不完整"
                : "下载失败";
            setStatus(prefix + "：" + reason + "，任务已取消，请重新点击下载", "error");
            console.error("[Downloader.js] ZIP task failed:", error);
        } finally {
            activeTask = null;
            setControlsDisabled(false);
        }
    }

    async function runIndividualDownloads() {
        if (activeTask) {
            return;
        }

        try {
            var metadata = getPageMetadata();
            var items = createItems(getImageEntries(), metadata);
            if (items.length === 0) {
                throw new Error("当前帖子没有可下载的图片");
            }

            setControlsDisabled(true);
            setStatus("准备下载：共 " + items.length + " 张", "working");
            var task = createUiTask("individual", items, function (result) {
                triggerBlobDownload(result.blob, result.item.fileName);
            });
            activeTask = task;
            await runDownloadQueue(items, task, GM_xmlhttpRequest);

            if (task.failures.length > 0) {
                setStatus(
                    "下载完成：" + (items.length - task.failures.length) +
                    " 张成功，" + task.failures.length + " 张失败，请重新点击下载",
                    "error"
                );
            } else {
                setStatus("下载完成：" + items.length + " 张", "success");
            }
        } catch (error) {
            setStatus(
                "下载失败：" + (error && error.message ? error.message : String(error)),
                "error"
            );
            console.error("[Downloader.js] Download task failed:", error);
        } finally {
            activeTask = null;
            setControlsDisabled(false);
        }
    }

    function getFileThumbs() {
        var list = document.getElementsByClassName("fileThumb image-link");
        if (list.length === 0) {
            list = document.getElementsByClassName("fileThumb");
        }
        return list;
    }

    function modifiedNames() {
        try {
            var metadata = getPageMetadata();
            var thumbnailList = getFileThumbs();
            var items = createItems(getImageEntries(), metadata);
            items.forEach(function (item) {
                thumbnailList[item.index].download = item.fileName;
            });
            setStatus("文件名已更新", "success");
        } catch (error) {
            setStatus(
                "无法修改文件名：" +
                (error && error.message ? error.message : String(error)),
                "error"
            );
        }
    }
})();
