// ==UserScript==
// @name         Baraag Media Downloader
// @name:ja      Baraag メディアダウンローダー
// @name:zh-cn   Baraag 媒体下载器
// @name:zh-tw   Baraag 媒體下載器
// @description  Download original media from Baraag posts.
// @description:ja Baraag の投稿からオリジナルメディアをダウンロードします。
// @description:zh-cn 下载 Baraag 帖子的原始媒体。
// @description:zh-tw 下載 Baraag 貼文的原始媒體。
// @version      1.0.1
// @author       EndEdge
// @namespace    https://baraag.net/
// @match        https://baraag.net/*
// @grant        GM_registerMenuCommand
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_download
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @connect      baraag.net
// @connect      *.baraag.net
// @compatible   Chrome
// @compatible   Firefox
// @license      MIT
// ==/UserScript==

(function () {
    "use strict";

    var DEFAULT_FILENAME =
        "{user-name}_@{user-id}_{instance}_{status-id}";
    var SUPPORTED_TYPES = ["image", "gifv", "video", "audio"];
    var FILENAME_MAX_LENGTH = 180;
    var FILENAME_REPLACEMENTS = {
        "\\": "＼",
        "/": "／",
        "|": "｜",
        "<": "＜",
        ">": "＞",
        ":": "：",
        "*": "＊",
        "?": "？",
        '"': "＂",
    };

    function createError(code, cause) {
        var error = new Error(code);
        error.code = code;
        error.cause = cause;
        return error;
    }

    function normalizeStatus(status) {
        if (!status || typeof status !== "object") {
            throw createError("INVALID_STATUS");
        }
        return status.reblog && typeof status.reblog === "object"
            ? status.reblog
            : status;
    }

    function statusIdFromHref(value) {
        var match = String(value || "").match(
            /\/(?:@[^/]+\/|users\/[^/]+\/statuses\/)(\d+)(?:[/?#]|$)/
        );
        return match ? match[1] : "";
    }

    function resolveStatusAlias(aliases, statusId) {
        var start = String(statusId || "");
        var current = start;
        var seen = new Set();
        while (current) {
            if (seen.has(current)) return start;
            seen.add(current);
            var next = aliases && typeof aliases.get === "function"
                ? aliases.get(current)
                : aliases && aliases[current];
            if (next === undefined || next === null || next === "") {
                return current;
            }
            next = String(next);
            if (next === current) return current;
            current = next;
        }
        return start;
    }

    function getSupportedMedia(status) {
        var original = normalizeStatus(status);
        var attachments = Array.isArray(original.media_attachments)
            ? original.media_attachments
            : [];
        return attachments.reduce(function (items, attachment, index) {
            if (
                attachment &&
                SUPPORTED_TYPES.indexOf(attachment.type) >= 0 &&
                typeof attachment.url === "string" &&
                attachment.url
            ) {
                items.push({
                    attachment: attachment,
                    index: index,
                    url: attachment.url,
                });
            }
            return items;
        }, []);
    }

    function safeDecode(value) {
        try {
            return decodeURIComponent(value);
        } catch (_error) {
            return value;
        }
    }

    function comparableUrlParts(value) {
        if (!value || typeof value !== "string") return [];
        try {
            var parsed = new URL(value, "https://baraag.net/");
            var pathname = safeDecode(parsed.pathname).replace(/\/+$/, "");
            var filename = pathname.split("/").pop();
            return [pathname, filename].filter(Boolean);
        } catch (_error) {
            return [];
        }
    }

    function mediaComparableParts(media) {
        var attachment = media.attachment || media;
        return [attachment.url, attachment.preview_url, attachment.remote_url]
            .reduce(function (parts, value) {
                return parts.concat(comparableUrlParts(value));
            }, [])
            .filter(function (value, index, values) {
                return values.indexOf(value) === index;
            });
    }

    function matchMediaAttachment(status, signals) {
        var media = getSupportedMedia(status);
        var urls = signals && Array.isArray(signals.urls)
            ? signals.urls
            : [];
        var signalUrlParts = urls.map(comparableUrlParts).filter(function (parts) {
            return parts.length > 0;
        });
        var signalPaths = signalUrlParts.map(function (parts) {
            return parts[0];
        });
        var signalFilenames = signalUrlParts.map(function (parts) {
            return parts[parts.length - 1];
        });
        var pathMatches = media.filter(function (item) {
            return [
                item.attachment.url,
                item.attachment.preview_url,
                item.attachment.remote_url,
            ].some(function (value) {
                var parts = comparableUrlParts(value);
                return parts.length && signalPaths.indexOf(parts[0]) >= 0;
            });
        });
        var filenameMatches = media.filter(function (item) {
            return mediaComparableParts(item).some(function (candidate) {
                return signalFilenames.indexOf(candidate) >= 0;
            });
        });
        var attachmentIndex = signals && Number.isInteger(signals.attachmentIndex)
            ? signals.attachmentIndex
            : null;

        var candidates = pathMatches.length ? pathMatches : filenameMatches;
        if (!candidates.length) throw createError("MEDIA_NOT_MATCHED");
        if (attachmentIndex !== null) {
            var indexedMatches = candidates.filter(
                function (item) {
                    return item.index === attachmentIndex;
                }
            );
            if (indexedMatches.length === 1) return indexedMatches[0];
            throw createError("MEDIA_NOT_MATCHED");
        }
        if (candidates.length === 1) return candidates[0];
        throw createError("MEDIA_NOT_MATCHED");
    }

    function resolveMedia(status, mode, signals) {
        var media = getSupportedMedia(status);
        if (!media.length) {
            var original = normalizeStatus(status);
            var attachments = Array.isArray(original.media_attachments)
                ? original.media_attachments
                : [];
            throw createError(
                attachments.length ? "MEDIA_UNSUPPORTED" : "MEDIA_NOT_FOUND"
            );
        }
        if (mode === "all") return media;
        if (mode === "single") {
            return [matchMediaAttachment(status, signals || {})];
        }
        throw createError("INVALID_MEDIA_MODE");
    }

    function replaceFilenameChars(value, replacementMap) {
        var map = replacementMap || FILENAME_REPLACEMENTS;
        return String(value || "")
            .replace(/[\u200b-\u200d\u2060\ufeff]/g, "")
            .replace(/[\x00-\x1f\x7f]/g, "")
            .replace(/[\\/:*?"<>|]/g, function (character) {
                return map[character] || "_";
            });
    }

    function sanitizeFilenamePart(value) {
        return replaceFilenameChars(value);
    }

    function truncateFilename(filename, maxLength) {
        var characters = Array.from(filename);
        if (!maxLength || characters.length <= maxLength) return filename;
        var dotIndex = filename.lastIndexOf(".");
        var extension =
            dotIndex > 0 && filename.length - dotIndex <= 12
                ? filename.slice(dotIndex)
                : "";
        var name = extension ? filename.slice(0, dotIndex) : filename;
        var keep = Math.max(1, maxLength - Array.from(extension).length);
        return (
            Array.from(name)
                .slice(0, keep)
                .join("")
                .replace(/[. ]+$/g, "") + extension
        );
    }

    function sanitizeFilename(value) {
        var filename = sanitizeFilenamePart(value)
            .replace(/[. ]+$/g, "")
            .trim();
        filename = truncateFilename(filename, FILENAME_MAX_LENGTH);
        if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(filename)) {
            filename = "_" + filename;
        }
        return filename || "baraag_media";
    }

    function getExtension(url, type) {
        var extension = "";
        try {
            var pathname = new URL(url, "https://baraag.net/").pathname;
            var filename = safeDecode(pathname).split("/").pop() || "";
            var match = filename.match(/\.([^.]+)$/);
            if (match) extension = match[1].toLowerCase();
        } catch (_error) {
            extension = "";
        }
        if (extension) return extension;
        if (type === "image") return "jpg";
        if (type === "gifv" || type === "video") return "mp4";
        if (type === "audio") return "mp3";
        return "bin";
    }

    function downloadMethodForType(type) {
        return type === "image" ? "blob" : "gm";
    }

    function htmlToText(value) {
        return String(value || "")
            .replace(/<br\s*\/?>/gi, " ")
            .replace(/<[^>]+>/g, " ")
            .replace(/&nbsp;/gi, " ")
            .replace(/&amp;/gi, "&")
            .replace(/&lt;/gi, "<")
            .replace(/&gt;/gi, ">")
            .replace(/&quot;/gi, '"')
            .replace(/&#39;/gi, "'")
            .replace(/\s+/g, " ")
            .trim();
    }

    function accountValues(account) {
        account = account || {};
        var userId = account.acct || account.username || "unknown";
        var userName =
            String(account.display_name || "").trim() ||
            account.username ||
            userId;
        return {
            "user-id": sanitizeFilenamePart(userId),
            "user-name": sanitizeFilenamePart(userName),
        };
    }

    function createDownloadName(status, media, template, singleSelected) {
        var original = normalizeStatus(status);
        var attachment = media.attachment;
        var extension = getExtension(media.url, attachment.type);
        var account = accountValues(original.account);
        var filePath = comparableUrlParts(media.url)[0] || "";
        var fileName = (filePath.split("/").pop() || "media").replace(
            /\.[^.]+$/,
            ""
        );
        var info = {
            "user-name": account["user-name"],
            "user-id": account["user-id"],
            instance: "baraag",
            "status-id": sanitizeFilenamePart(original.id),
            "date-time": sanitizeFilenamePart(original.created_at || ""),
            "full-text": sanitizeFilenamePart(htmlToText(original.content)),
            "file-name": sanitizeFilenamePart(fileName),
            "file-ext": extension,
            "file-type": sanitizeFilenamePart(attachment.type),
        };
        var pattern = String(template || DEFAULT_FILENAME)
            .split("\n")
            .join("")
            .replace(/\.?{file-ext}/g, "");
        var base = pattern.replace(
            /{([^{}:]+)(:[^{}]+)?}/g,
            function (_match, name) {
                return Object.prototype.hasOwnProperty.call(info, name)
                    ? info[name]
                    : "";
            }
        );
        var totalAttachments = Array.isArray(original.media_attachments)
            ? original.media_attachments.length
            : 0;
        var suffix = totalAttachments > 1 || singleSelected
            ? "-" + media.index
            : "";
        return sanitizeFilename(base + suffix + "." + extension);
    }

    var pureExports = {
        DEFAULT_FILENAME: DEFAULT_FILENAME,
        normalizeStatus: normalizeStatus,
        statusIdFromHref: statusIdFromHref,
        resolveStatusAlias: resolveStatusAlias,
        getSupportedMedia: getSupportedMedia,
        comparableUrlParts: comparableUrlParts,
        matchMediaAttachment: matchMediaAttachment,
        resolveMedia: resolveMedia,
        sanitizeFilenamePart: sanitizeFilenamePart,
        truncateFilename: truncateFilename,
        sanitizeFilename: sanitizeFilename,
        getExtension: getExtension,
        downloadMethodForType: downloadMethodForType,
        createDownloadName: createDownloadName,
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = pureExports;
        return;
    }

    var SELECTORS = {
        status: "article, div.status[data-id], .detailed-status__wrapper",
        actionBar: ".status__action-bar, .detailed-status__action-bar",
        visibleMedia:
            ".media-gallery, .media-gallery__item, .video-player, .audio-player",
        mediaPageCard: ".account-gallery__item",
        signalElements: "img, video, audio, source, a[href]",
    };

    function selectIncludingRoot(root, selector) {
        var results = [];
        if (root && root.nodeType === 1) {
            var closest = root.closest(selector);
            if (closest) results.push(closest);
            if (root.matches(selector) && results.indexOf(root) < 0) {
                results.push(root);
            }
        }
        if (root && root.querySelectorAll) {
            Array.prototype.forEach.call(
                root.querySelectorAll(selector),
                function (element) {
                    if (results.indexOf(element) < 0) results.push(element);
                }
            );
        }
        return results;
    }

    function findOwnedDescendant(status, selector) {
        return Array.prototype.find.call(
            status.querySelectorAll(selector),
            function (element) {
                return element.closest(SELECTORS.status) === status;
            }
        ) || null;
    }

    function extractStatusId(element) {
        var candidates = [];
        if (element && element.dataset && element.dataset.id) {
            candidates.push(element.dataset.id);
        }
        var dataOwner = element && element.closest
            ? element.closest("[data-id]")
            : null;
        if (dataOwner && dataOwner.dataset.id) {
            candidates.push(dataOwner.dataset.id);
        }
        if (element) {
            var rootHref = element.href ||
                (element.getAttribute && element.getAttribute("href"));
            var rootStatusId = statusIdFromHref(rootHref);
            if (rootStatusId) candidates.push(rootStatusId);
        }
        if (element && element.querySelectorAll) {
            Array.prototype.forEach.call(
                element.querySelectorAll("a[href]"),
                function (link) {
                    var statusId = statusIdFromHref(
                        link.href || link.getAttribute("href")
                    );
                    if (statusId) candidates.push(statusId);
                }
            );
        }
        return candidates.find(function (value) {
            return /^\d+$/.test(String(value));
        }) || "";
    }

    function deriveAttachmentIndex(card) {
        var values = [];
        if (card && card.dataset) {
            values.push(card.dataset.attachmentIndex);
        }
        if (card && card.querySelectorAll) {
            Array.prototype.forEach.call(
                card.querySelectorAll("[data-attachment-index]"),
                function (element) {
                    values.push(element.dataset.attachmentIndex);
                }
            );
            Array.prototype.forEach.call(
                card.querySelectorAll("a[href]"),
                function (link) {
                    var match = String(link.href || "").match(
                        /\/(?:media|photo)\/(\d+)(?:[/?#]|$)/
                    );
                    if (match) values.push(String(Number(match[1]) - 1));
                }
            );
        }
        var numeric = values
            .filter(function (value) {
                return value !== undefined && value !== null && value !== "";
            })
            .map(Number)
            .filter(function (value) {
                return Number.isInteger(value) && value >= 0;
            });
        return numeric.length && numeric.every(function (value) {
            return value === numeric[0];
        })
            ? numeric[0]
            : null;
    }

    function collectCardSignals(card) {
        var urls = [];
        Array.prototype.forEach.call(
            card.querySelectorAll(SELECTORS.signalElements),
            function (element) {
                ["src", "href", "poster"].forEach(function (attribute) {
                    var value = element.getAttribute(attribute);
                    if (value) urls.push(new URL(value, location.href).href);
                });
            }
        );
        return {
            urls: urls.filter(function (value, index, values) {
                return values.indexOf(value) === index;
            }),
            attachmentIndex: deriveAttachmentIndex(card),
        };
    }

    function MastodonClient() {
        this.cache = new Map();
    }

    MastodonClient.prototype.getStatus = function (statusId) {
        if (!statusId) return Promise.reject(createError("STATUS_ID_NOT_FOUND"));
        if (!this.cache.has(statusId)) {
            var request = fetch(
                "/api/v1/statuses/" + encodeURIComponent(statusId)
            )
                .then(function (response) {
                    if (!response.ok) {
                        throw createError("API_HTTP_" + response.status);
                    }
                    return response.json();
                })
                .then(function (status) {
                    var original = normalizeStatus(status);
                    if (
                        !original.id ||
                        !original.account ||
                        !Array.isArray(original.media_attachments)
                    ) {
                        throw createError("INVALID_STATUS");
                    }
                    return status;
                });
            request.catch(function () {
                this.cache.delete(statusId);
            }.bind(this));
            this.cache.set(statusId, request);
        }
        return this.cache.get(statusId);
    };

    function HistoryStore() {
        this.items = new Set();
        this.saveEnabled = true;
    }

    HistoryStore.prototype.init = async function () {
        var stored = await GM_getValue("bmd_download_history", []);
        this.items = new Set(Array.isArray(stored) ? stored.map(String) : []);
        this.saveEnabled = await GM_getValue("bmd_save_history", true);
    };

    HistoryStore.prototype.has = function (statusId) {
        return this.items.has(String(statusId));
    };

    HistoryStore.prototype.add = async function (statusId) {
        if (!this.saveEnabled) return;
        this.items.add(String(statusId));
        await GM_setValue("bmd_download_history", Array.from(this.items));
    };

    HistoryStore.prototype.clear = async function () {
        this.items.clear();
        await GM_setValue("bmd_download_history", []);
    };

    HistoryStore.prototype.setSaveEnabled = async function (enabled) {
        this.saveEnabled = Boolean(enabled);
        await GM_setValue("bmd_save_history", this.saveEnabled);
    };

    function errorCode(result) {
        if (!result) return "DOWNLOAD_FAILED";
        if (typeof result === "string") return result;
        if (result.code) return result.code;
        if (result.error) return String(result.error);
        if (result.details && result.details.current) {
            return String(result.details.current);
        }
        if (result.details && result.details.error) {
            return String(result.details.error);
        }
        return "DOWNLOAD_FAILED";
    }

    function isCanceled(result) {
        var values = [];
        function scan(value) {
            if (!value) return;
            if (typeof value === "string") values.push(value);
            else if (typeof value === "object") {
                Object.keys(value).forEach(function (key) {
                    scan(value[key]);
                });
            }
        }
        scan(result);
        return values.some(function (value) {
            return /USER_CANCELED|USER_CANCELLED|CANCELED|CANCELLED|not_succeeded/i.test(
                value
            );
        });
    }

    function Downloader() {
        this.queue = [];
        this.active = 0;
        this.failed = 0;
        this.maxThreads = 2;
        this.maxRetries = 2;
        this.notifier = null;
    }

    Downloader.prototype.add = function (url, name, method) {
        return new Promise(function (resolve, reject) {
            this.queue.push({
                url: url,
                name: name,
                method: method || "gm",
                retry: 0,
                resolve: resolve,
                reject: reject,
            });
            this.pump();
        }.bind(this));
    };

    Downloader.prototype.pump = function () {
        while (this.active < this.maxThreads && this.queue.length) {
            var task = this.queue.shift();
            this.active += 1;
            this.start(task);
        }
        this.updateNotifier();
    };

    Downloader.prototype.start = function (task) {
        this.run(task)
            .then(function () {
                task.resolve();
            })
            .catch(function (result) {
                this.failed += 1;
                task.reject(createError(errorCode(result), result));
            }.bind(this))
            .then(function () {
                this.active -= 1;
                this.pump();
            }.bind(this));
    };

    Downloader.prototype.run = function (task) {
        var request = task.method === "blob"
            ? this.runBlob(task)
            : this.runGmDownload(task);
        return request.catch(function (result) {
            if (isCanceled(result) || task.retry >= this.maxRetries) {
                throw result;
            }
            task.retry += 1;
            return this.run(task);
        }.bind(this));
    };

    Downloader.prototype.runGmDownload = function (task) {
        return new Promise(function (resolve, reject) {
            GM_download({
                url: task.url,
                name: task.name,
                onload: resolve,
                onerror: reject,
                ontimeout: reject,
            });
        });
    };

    Downloader.prototype.runBlob = function (task) {
        return new Promise(function (resolve, reject) {
            GM_xmlhttpRequest({
                method: "GET",
                url: task.url,
                responseType: "blob",
                onload: function (response) {
                    var blob = response && response.response;
                    if (
                        !response ||
                        response.status < 200 ||
                        response.status >= 300 ||
                        !blob ||
                        typeof blob.size !== "number" ||
                        blob.size === 0
                    ) {
                        reject(createError("BLOB_DOWNLOAD_FAILED", response));
                        return;
                    }
                    var objectUrl = URL.createObjectURL(blob);
                    var link = document.createElement("a");
                    link.href = objectUrl;
                    link.download = task.name;
                    link.style.display = "none";
                    document.body.appendChild(link);
                    link.click();
                    window.setTimeout(function () {
                        URL.revokeObjectURL(objectUrl);
                        link.remove();
                    }, 1000);
                    resolve();
                },
                onerror: reject,
                ontimeout: reject,
            });
        });
    };

    Downloader.prototype.updateNotifier = function () {
        if (!this.notifier) {
            this.notifier = document.createElement("button");
            this.notifier.type = "button";
            this.notifier.className = "bmd-notifier";
            this.notifier.addEventListener("click", function () {
                this.failed = 0;
                this.updateNotifier();
            }.bind(this));
            document.body.appendChild(this.notifier);
        }
        this.notifier.textContent =
            this.active + " | " + this.queue.length + " | " + this.failed;
        this.notifier.title = currentLanguage().notifier;
        this.notifier.classList.toggle(
            "running",
            this.active > 0 || this.queue.length > 0 || this.failed > 0
        );
    };

    var LANGUAGE = {
        en: {
            download: "Download media",
            completed: "Download completed",
            loading: "Loading media",
            failed: "Download failed",
            settings: "Baraag Media Downloader settings",
            save: "Save",
            close: "Close",
            saveHistory: "Remember download history",
            clearHistory: "Clear history",
            clearConfirm: "Clear download history?",
            filename: "File name pattern",
            notifier: "Active | queued | failed (click to clear failures)",
            errors: {
                STATUS_ID_NOT_FOUND: "Status ID not found",
                MEDIA_NOT_FOUND: "Supported media not found",
                MEDIA_UNSUPPORTED: "This media type is not supported",
                MEDIA_NOT_MATCHED: "Current media could not be matched",
                INVALID_STATUS: "Invalid status response",
                DOWNLOAD_FAILED: "Download failed",
            },
        },
        ja: {
            download: "メディアをダウンロード",
            completed: "ダウンロード完了",
            loading: "メディアを読み込み中",
            failed: "ダウンロード失敗",
            settings: "Baraag メディアダウンローダー設定",
            save: "保存",
            close: "閉じる",
            saveHistory: "ダウンロード履歴を保存",
            clearHistory: "履歴を消去",
            clearConfirm: "ダウンロード履歴を消去しますか？",
            filename: "ファイル名パターン",
            notifier: "実行中 | 待機中 | 失敗（クリックで失敗数を消去）",
            errors: {
                STATUS_ID_NOT_FOUND: "投稿 ID が見つかりません",
                MEDIA_NOT_FOUND: "対応メディアが見つかりません",
                MEDIA_UNSUPPORTED: "このメディア形式には対応していません",
                MEDIA_NOT_MATCHED: "現在のメディアを特定できません",
                INVALID_STATUS: "投稿データが不正です",
                DOWNLOAD_FAILED: "ダウンロード失敗",
            },
        },
        zh: {
            download: "下载媒体",
            completed: "下载完成",
            loading: "正在读取媒体",
            failed: "下载失败",
            settings: "Baraag 媒体下载器设置",
            save: "保存",
            close: "关闭",
            saveHistory: "保存下载记录",
            clearHistory: "清除下载记录",
            clearConfirm: "确认清除下载记录？",
            filename: "文件名格式",
            notifier: "活动 | 排队 | 失败（点击清除失败数）",
            errors: {
                STATUS_ID_NOT_FOUND: "找不到帖子 ID",
                MEDIA_NOT_FOUND: "找不到支持的媒体",
                MEDIA_UNSUPPORTED: "不支持这种媒体类型",
                MEDIA_NOT_MATCHED: "无法唯一匹配当前媒体",
                INVALID_STATUS: "帖子数据无效",
                DOWNLOAD_FAILED: "下载失败",
            },
        },
        "zh-Hant": {
            download: "下載媒體",
            completed: "下載完成",
            loading: "正在讀取媒體",
            failed: "下載失敗",
            settings: "Baraag 媒體下載器設定",
            save: "儲存",
            close: "關閉",
            saveHistory: "儲存下載記錄",
            clearHistory: "清除下載記錄",
            clearConfirm: "確認清除下載記錄？",
            filename: "檔案名稱格式",
            notifier: "活動 | 排隊 | 失敗（點擊清除失敗數）",
            errors: {
                STATUS_ID_NOT_FOUND: "找不到貼文 ID",
                MEDIA_NOT_FOUND: "找不到支援的媒體",
                MEDIA_UNSUPPORTED: "不支援這種媒體類型",
                MEDIA_NOT_MATCHED: "無法唯一配對目前媒體",
                INVALID_STATUS: "貼文資料無效",
                DOWNLOAD_FAILED: "下載失敗",
            },
        },
    };

    function currentLanguage() {
        var value = document.documentElement.lang || navigator.language || "en";
        if (/^zh-(tw|hk|hant)/i.test(value)) return LANGUAGE["zh-Hant"];
        if (/^zh/i.test(value)) return LANGUAGE.zh;
        if (/^ja/i.test(value)) return LANGUAGE.ja;
        return LANGUAGE.en;
    }

    function displayError(error) {
        var code = error && (error.code || error.message)
            ? error.code || error.message
            : "DOWNLOAD_FAILED";
        var language = currentLanguage();
        return language.errors[code] || code || language.failed;
    }

    function setButtonStatus(button, status, title) {
        button.classList.remove("download", "loading", "completed", "failed");
        button.classList.add(status);
        button.title = title;
        button.setAttribute("aria-label", title);
        button.disabled = status === "loading";
    }

    function createDownloadButton(overlay) {
        var button = document.createElement("button");
        button.type = "button";
        button.className = "bmd-button download" + (overlay ? " overlay" : "");
        button.innerHTML =
            '<svg viewBox="0 0 24 24" aria-hidden="true">' +
            '<g class="download"><path d="M3 14v5a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5M7 10l4 4a1 1 0 0 0 2 0l4-4M12 3v11"/></g>' +
            '<g class="completed"><path d="M3 14v5a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5M7 10l3 4a1 1 0 0 0 2 0l8-11"/></g>' +
            '<g class="loading"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 9 9"/></g>' +
            '<g class="failed"><circle cx="12" cy="12" r="10"/><path d="M12 6v7m0 4v1"/></g>' +
            "</svg>";
        setButtonStatus(button, "download", currentLanguage().download);
        return button;
    }

    function DomAdapter(controller) {
        this.controller = controller;
        this.observer = null;
    }

    DomAdapter.prototype.start = function () {
        this.scan(document);
        this.observer = new MutationObserver(function (mutations) {
            mutations.forEach(function (mutation) {
                Array.prototype.forEach.call(mutation.addedNodes, function (node) {
                    try {
                        this.scan(node);
                    } catch (error) {
                        console.warn("Baraag Media Downloader scan failed", error);
                    }
                }.bind(this));
            }.bind(this));
        }.bind(this));
        this.observer.observe(document.body, { childList: true, subtree: true });
    };

    DomAdapter.prototype.scan = function (root) {
        selectIncludingRoot(root, SELECTORS.status).forEach(function (status) {
            this.mountStatus(status);
        }.bind(this));
        if (/\/(?:@[^/]+|users\/[^/]+)\/media\/?(?:[?#]|$)/.test(location.href)) {
            selectIncludingRoot(root, SELECTORS.mediaPageCard).forEach(
                function (card) {
                    this.mountMediaCard(card);
                }.bind(this)
            );
        }
    };

    DomAdapter.prototype.mountStatus = function (status) {
        var media = findOwnedDescendant(status, SELECTORS.visibleMedia);
        var actionBar = findOwnedDescendant(status, SELECTORS.actionBar);
        if (!media || !actionBar) return;
        var statusId = extractStatusId(status);
        if (!statusId) return;
        if (
            actionBar.dataset.bmdActionMounted === "true" ||
            actionBar.querySelector('.bmd-button[data-bmd-mode="all"]')
        ) {
            actionBar.dataset.bmdActionMounted = "true";
            return;
        }
        var button = createDownloadButton(false);
        button.dataset.bmdStatusId = this.controller.resolveStatusId(statusId);
        button.dataset.bmdMode = "all";
        if (this.controller.isStatusCompleted(statusId)) {
            setButtonStatus(button, "completed", currentLanguage().completed);
        }
        button.addEventListener("click", function (event) {
            event.preventDefault();
            event.stopPropagation();
            this.controller.handleClick(button, status, "all");
        }.bind(this));
        actionBar.appendChild(button);
        actionBar.dataset.bmdActionMounted = "true";
    };

    DomAdapter.prototype.mountMediaCard = function (card) {
        var statusId = extractStatusId(card);
        if (!statusId) return;
        if (
            card.dataset.bmdMediaMounted === "true" ||
            card.querySelector('.bmd-button[data-bmd-mode="single"]')
        ) {
            card.dataset.bmdMediaMounted = "true";
            return;
        }
        var button = createDownloadButton(true);
        button.dataset.bmdStatusId = this.controller.resolveStatusId(statusId);
        button.dataset.bmdMode = "single";
        if (this.controller.isStatusCompleted(statusId)) {
            setButtonStatus(button, "completed", currentLanguage().completed);
        }
        button.addEventListener("click", function (event) {
            event.preventDefault();
            event.stopPropagation();
            this.controller.handleClick(button, card, "single");
        }.bind(this));
        card.classList.add("bmd-media-card");
        card.appendChild(button);
        card.dataset.bmdMediaMounted = "true";
    };

    function Controller(client, history, downloader) {
        this.client = client;
        this.history = history;
        this.downloader = downloader;
        this.statusAliases = new Map();
    }

    Controller.prototype.resolveStatusId = function (statusId) {
        return resolveStatusAlias(this.statusAliases, statusId);
    };

    Controller.prototype.isStatusCompleted = function (statusId) {
        return this.history.has(this.resolveStatusId(statusId));
    };

    Controller.prototype.bindStatusAlias = function (requestedId, originalId) {
        requestedId = String(requestedId);
        originalId = String(originalId);
        this.statusAliases.set(requestedId, originalId);
        Array.prototype.forEach.call(
            document.querySelectorAll(".bmd-button[data-bmd-status-id]"),
            function (button) {
                if (button.dataset.bmdStatusId === requestedId) {
                    button.dataset.bmdStatusId = originalId;
                }
            }
        );
    };

    Controller.prototype.handleClick = async function (button, owner, mode) {
        if (button.classList.contains("loading")) return;
        setButtonStatus(button, "loading", currentLanguage().loading);
        try {
            var requestedId = button.dataset.bmdStatusId || extractStatusId(owner);
            if (!requestedId) throw createError("STATUS_ID_NOT_FOUND");
            var responseStatus = await this.client.getStatus(requestedId);
            var status = normalizeStatus(responseStatus);
            this.bindStatusAlias(requestedId, status.id);
            var signals = mode === "single" ? collectCardSignals(owner) : null;
            var media = resolveMedia(status, mode, signals);
            var template = await GM_getValue("bmd_filename", DEFAULT_FILENAME);
            var results = await Promise.all(
                media.map(function (item) {
                    var name = createDownloadName(
                        status,
                        item,
                        template,
                        mode === "single"
                    );
                    var method = downloadMethodForType(item.attachment.type);
                    return this.downloader.add(item.url, name, method).then(
                        function () { return null; },
                        function (error) { return error; }
                    );
                }.bind(this))
            );
            var failure = results.find(function (result) { return result; });
            if (failure) throw failure;
            await this.history.add(status.id);
            this.syncStatus(String(status.id), "completed", currentLanguage().completed);
            setButtonStatus(button, "completed", currentLanguage().completed);
        } catch (error) {
            setButtonStatus(button, "failed", displayError(error));
        }
    };

    Controller.prototype.syncStatus = function (statusId, state, title) {
        Array.prototype.forEach.call(
            document.querySelectorAll(".bmd-button[data-bmd-status-id]"),
            function (button) {
                if (button.dataset.bmdStatusId === statusId) {
                    setButtonStatus(button, state, title);
                }
            }
        );
    };

    function openSettings(history) {
        if (document.querySelector(".bmd-settings-backdrop")) return;
        var language = currentLanguage();
        var backdrop = document.createElement("div");
        backdrop.className = "bmd-settings-backdrop";
        var dialog = document.createElement("section");
        dialog.className = "bmd-settings";
        dialog.setAttribute("role", "dialog");
        dialog.setAttribute("aria-modal", "true");

        var title = document.createElement("h2");
        title.textContent = language.settings;
        var filenameLabel = document.createElement("label");
        filenameLabel.textContent = language.filename;
        var filenameInput = document.createElement("textarea");
        filenameInput.value = DEFAULT_FILENAME;
        Promise.resolve(GM_getValue("bmd_filename", DEFAULT_FILENAME)).then(
            function (value) {
                filenameInput.value = value;
            }
        );
        filenameLabel.appendChild(filenameInput);

        var historyLabel = document.createElement("label");
        historyLabel.className = "bmd-settings-check";
        var historyInput = document.createElement("input");
        historyInput.type = "checkbox";
        historyInput.checked = history.saveEnabled;
        historyLabel.appendChild(historyInput);
        historyLabel.appendChild(document.createTextNode(language.saveHistory));

        var buttons = document.createElement("div");
        buttons.className = "bmd-settings-buttons";
        var clearButton = document.createElement("button");
        clearButton.type = "button";
        clearButton.textContent = language.clearHistory;
        clearButton.addEventListener("click", async function () {
            if (confirm(language.clearConfirm)) await history.clear();
        });
        var closeButton = document.createElement("button");
        closeButton.type = "button";
        closeButton.textContent = language.close;
        closeButton.addEventListener("click", function () {
            backdrop.remove();
        });
        var saveButton = document.createElement("button");
        saveButton.type = "button";
        saveButton.textContent = language.save;
        saveButton.addEventListener("click", async function () {
            await GM_setValue("bmd_filename", filenameInput.value);
            await history.setSaveEnabled(historyInput.checked);
            backdrop.remove();
        });
        buttons.appendChild(clearButton);
        buttons.appendChild(closeButton);
        buttons.appendChild(saveButton);
        dialog.appendChild(title);
        dialog.appendChild(filenameLabel);
        dialog.appendChild(historyLabel);
        dialog.appendChild(buttons);
        backdrop.appendChild(dialog);
        backdrop.addEventListener("click", function (event) {
            if (event.target === backdrop) backdrop.remove();
        });
        document.body.appendChild(backdrop);
    }

    var CSS = [
        ".bmd-button{appearance:none!important;-webkit-appearance:none!important;box-sizing:border-box!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;width:36px!important;height:36px!important;min-width:36px!important;margin:0!important;padding:0!important;border:0!important;border-radius:50%!important;background:transparent!important;box-shadow:none!important;color:inherit;cursor:pointer}",
        ".bmd-button:hover{background:rgba(99,100,255,.15);color:#6364ff}",
        ".bmd-button svg{display:block!important;width:20px!important;height:20px!important;overflow:visible!important;fill:none!important;stroke:currentColor!important;stroke-width:2!important;stroke-linecap:round!important;stroke-linejoin:round!important}",
        ".bmd-button svg g{display:none}",
        ".bmd-button.download g.download,.bmd-button.completed g.completed,.bmd-button.loading g.loading,.bmd-button.failed g.failed{display:block}",
        ".bmd-button.completed{color:#4caf50}",
        ".bmd-button.failed{color:#e53935}",
        ".bmd-button.loading svg{animation:bmd-spin 1s linear infinite}",
        ".bmd-media-card{position:relative}",
        ".bmd-button.overlay{position:absolute;right:6px;bottom:6px;z-index:5;color:#fff;background:rgba(0,0,0,.55)}",
        ".bmd-button.overlay:hover{background:rgba(99,100,255,.9)}",
        "@keyframes bmd-spin{to{transform:rotate(360deg)}}",
        ".bmd-notifier{display:none;position:fixed;left:16px;bottom:16px;z-index:10000;padding:6px 10px;border:1px solid #bbb;border-radius:8px;background:#fff;color:#222}",
        ".bmd-notifier.running{display:block}",
        ".bmd-settings-backdrop{position:fixed;inset:0;z-index:10001;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55)}",
        ".bmd-settings{box-sizing:border-box;width:min(560px,calc(100vw - 32px));padding:20px;border-radius:12px;background:#fff;color:#222;box-shadow:0 12px 40px rgba(0,0,0,.35)}",
        ".bmd-settings h2{margin:0 0 16px;font-size:20px}",
        ".bmd-settings label{display:block;margin:12px 0}",
        ".bmd-settings textarea{box-sizing:border-box;display:block;width:100%;min-height:90px;margin-top:8px;padding:8px}",
        ".bmd-settings-check{display:flex!important;gap:8px;align-items:center}",
        ".bmd-settings-buttons{display:flex;justify-content:flex-end;gap:8px;margin-top:16px}",
    ].join("");

    async function init() {
        GM_addStyle(CSS);
        var history = new HistoryStore();
        await history.init();
        var controller = new Controller(
            new MastodonClient(),
            history,
            new Downloader()
        );
        GM_registerMenuCommand(currentLanguage().settings, function () {
            openSettings(history);
        });
        new DomAdapter(controller).start();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", function () {
            init().catch(function (error) {
                console.error("Baraag Media Downloader init failed", error);
            });
        }, { once: true });
    } else {
        init().catch(function (error) {
            console.error("Baraag Media Downloader init failed", error);
        });
    }
})();
