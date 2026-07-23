// ==UserScript==
// @name         kemono.party图片下载器
// @name:en      kemono.party Downloader
// @namespace    http://tampermonkey.net/
// @version      1.1.0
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
// @require      https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js
// ==/UserScript==

(function () {
    var dlList = [];
    var zip;
    var totalImage = -1;
    var maxDownloadAttempts = 3;
    var maxConcurrentDownloads = 4;
    var invalidFileNameCharacters = /[<>:"/\\|?*\u0000-\u001F]/g;
    var addFile = (name, content) => zip.file(name, content);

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
        if (!(blob instanceof Blob) || blob.size === 0) {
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
            onProgress: hooks.onProgress || function () {},
            onRetry: hooks.onRetry || function () {},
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
                    results[itemIndex] = await requestImage(item, task, requestFn);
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

    if (typeof module !== "undefined" && module.exports) {
        module.exports = {
            cancelTask: cancelTask,
            createDownloadTask: createDownloadTask,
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

    var modifiedPicName = document.createElement("modifiedNames");
    modifiedPicName.textContent = "Modified Names";

    var button = document.createElement("button");
    button.classList.add("post__download");
    button.type = "button";
    button.appendChild(span);

    button.onclick = function () {
        var imgs = getImageLinks();
        downloadImages(...imgs);
    }

    var buttonZip = document.createElement("button");
    buttonZip.classList.add("zip__download");
    buttonZip.type = "button";
    buttonZip.appendChild(spanZip);

    buttonZip.onclick = function () {
        zip = new JSZip();
        var imgs = getImageLinks();
        downloadImages_ZIP(...imgs);
    }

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

    //var p = document.getElementsByClassName("post__actions")[0];
    //p.appendChild(button);
    //p.appendChild(buttonZip);
    //p.appendChild(checkbox);
    //p.appendChild(checkboxLabel);

    function downloadImages(...urls) {
        var name = document.getElementsByClassName("post__title")[0].getElementsByTagName("span")[0].textContent;
        var index = 0;
        urls.forEach(function (url) {
            forceDownload(url, name + "_" + index + "." + url.split(".")[url.split(".").length - 1], false);
            index++;
        });
        return undefined;
    }

    function downloadImages_ZIP(...urls) {
        var index = 0;
        var name = document.getElementsByClassName("post__title")[0].getElementsByTagName("span")[0].textContent;
        totalImage = urls.length;
        urls.forEach(function (url) {
            forceDownload(url, name + "_" + index + "." + url.split(".")[url.split(".").length - 1], true);
            index++;
        });
        return undefined;
    }

    function forceDownload(url, fileName, zipFlag) {
        forceDownloadWithRetry(url, fileName, zipFlag, 0);
    }

    function forceDownloadWithRetry(url, fileName, zipFlag, count) {
        if (dlList.includes(fileName)) {
            return;
        }
        GM_xmlhttpRequest({
            method: "GET",
            url: url,
            binary: true,
            responseType: "blob",
            onload: function (response) {
                console.log("[Downloader.js] Downloaded " + fileName);
                if (response.response.size / 1024 < 0) {
                    console.error("[Downloader.js] Failed downloading file " + fileName);
                    count++;
                    if (count >= maxDownloadAttempts) {
                        console.error("[Downloader.js] Giving up " + fileName + " after " + count + " attempts");
                        return;
                    }
                    console.log("[Downloader.js] " + fileName + " retry count: " + count);
                    forceDownloadWithRetry(url, fileName, zipFlag, count);
                    return;
                }
                dlList.push(fileName);
                var urlCreator = window.URL || window.webkitURL;
                var imageUrl = urlCreator.createObjectURL(response.response);
                if (!zipFlag) {
                    var tag = document.createElement('a');
                    tag.href = imageUrl;
                    tag.download = fileName;
                    document.body.appendChild(tag);
                    tag.click();
                    document.body.removeChild(tag);
                    return;
                }
                addFile(fileName, response.response);
                if (dlList.length === totalImage) {
                    console.info("[Downloader.js] Preparing zip file...");
                    zip.generateAsync({ type: 'blob' }).then(function (blob) {
                        var imageUrl = urlCreator.createObjectURL(blob);
                        var tag = document.createElement('a');
                        tag.href = imageUrl;
                        tag.download = "[" + generateAuthorName() + "] " + document.getElementsByClassName("post__title")[0].getElementsByTagName("span")[0].textContent + ".zip";
                        document.body.appendChild(tag);
                        tag.click();
                        document.body.removeChild(tag);
                    });
                }
            },
            onprogress: function (e) {
                if (e.callengthComputable) {
                    var ratio = Math.floor((e.loaded / e.total) * 100) + '%';
                    console.log("[Downloader.js] " + fileName + " > " + ratio);
                    return;
                }
                console.log("[Downloader.js] " + fileName + " downloaded " + (e.loaded / 1024).toFixed(3) + "kB (No total length found)");
            },
            onerror: function (e) {
                console.error("[Downloader.js] Failed downloading file " + fileName);
                count++;
                if (count >= maxDownloadAttempts) {
                    console.error("[Downloader.js] Giving up " + fileName + " after " + count + " attempts");
                    return;
                }
                console.log("[Downloader.js] " + fileName + " retry count: " + count);
                forceDownloadWithRetry(url, fileName, zipFlag, count);
            },
        });
    }

    function generateAuthorName() {
        var str = document.getElementsByClassName("post__user-name")[0].textContent;
        return str.replace(/\s+/g, "").replace(/[\r\n]/g, "");
    }

    function getFileThumbs() {
        var list = document.getElementsByClassName("fileThumb image-link");
        if (list.length === 0) {
            list = document.getElementsByClassName("fileThumb");
        }
        return list;
    }

    function getImageLinks() {
        var thumbnail_list = getFileThumbs();
        var imgs = [];
        for (let index = 0; index < thumbnail_list.length; index++) {
            if (index === 0 && !document.getElementById("needFirstImageCheckbox").checked) {
                continue;
            }
            imgs.push(thumbnail_list[index]["href"]);
        }
        return imgs;
    }

    function modifiedNames() {
        var thumbnail_list = getFileThumbs();
        var name = document.getElementsByClassName("post__title")[0].getElementsByTagName("span")[0].textContent;
        for (let index = 0; index < thumbnail_list.length; index++) {
            if (index === 0 && !document.getElementById("needFirstImageCheckbox").checked) {
                continue;
            }
            var url = thumbnail_list[index]["href"];
            thumbnail_list[index]["download"] = name + "_" + index + "." + url.split(".")[url.split(".").length - 1];
        }
    }
})();
