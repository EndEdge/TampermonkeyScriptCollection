"use strict";

var assert = require("node:assert/strict");
var downloader = require("../kemono_party_downloader.js");

function response(bytes, headers) {
    return {
        status: 200,
        response: new Blob([Uint8Array.from(bytes)]),
        responseHeaders: headers || "",
    };
}

async function expectValidity(name, bytes, expected) {
    var result = await downloader.validateImageResponse(response(bytes));
    assert.equal(result.valid, expected, name + ": " + result.reason);
    console.log("PASS " + name);
}

async function main() {
    assert.equal(downloader.sanitizeFileName('a<b>:"c"/d\\e|f?g* '), "a_b___c__d_e_f_g_");
    assert.equal(
        downloader.getExtension("https://example.invalid/file.jpeg?token=value.png"),
        "jpeg"
    );
    console.log("PASS filename and extension helpers");

    var httpFailure = await downloader.validateImageResponse({
        status: 503,
        response: new Blob([Uint8Array.from([0x01])]),
        responseHeaders: "",
    });
    assert.equal(httpFailure.valid, false);
    assert.equal(httpFailure.reason, "HTTP 503");
    console.log("PASS HTTP error response");

    var emptyFailure = await downloader.validateImageResponse({
        status: 200,
        response: new Blob([]),
        responseHeaders: "",
    });
    assert.equal(emptyFailure.valid, false);
    assert.equal(emptyFailure.reason, "empty response");
    console.log("PASS empty response");

    await expectValidity("complete JPEG", [0xFF, 0xD8, 0xFF, 0x00, 0xFF, 0xD9], true);
    await expectValidity("truncated JPEG", [0xFF, 0xD8, 0xFF, 0x00], false);

    await expectValidity("complete PNG", [
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44,
        0xAE, 0x42, 0x60, 0x82,
    ], true);
    await expectValidity("truncated PNG", [
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
    ], false);

    await expectValidity("complete GIF", [
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x00, 0x3B,
    ], true);
    await expectValidity("truncated GIF", [
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x00,
    ], false);

    await expectValidity("complete WebP", [
        0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00,
        0x57, 0x45, 0x42, 0x50,
    ], true);
    await expectValidity("truncated WebP", [
        0x52, 0x49, 0x46, 0x46, 0x08, 0x00, 0x00, 0x00,
        0x57, 0x45, 0x42, 0x50,
    ], false);

    await expectValidity("unknown non-empty format", [0x01, 0x02, 0x03], true);

    var lengthMismatch = await downloader.validateImageResponse(
        response([0x01, 0x02, 0x03], "Content-Length: 4")
    );
    assert.equal(lengthMismatch.valid, false);
    assert.equal(lengthMismatch.reason, "Content-Length mismatch");
    console.log("PASS Content-Length mismatch");

    var retryAttempts = 0;
    var requestTimeout;
    var retryTask = downloader.createDownloadTask("individual");
    var retryResult = await downloader.requestImage(
        { index: 0, url: "https://example.invalid/retry.jpg", fileName: "retry.jpg" },
        retryTask,
        function (options) {
            retryAttempts++;
            requestTimeout = options.timeout;
            var handle = { abort: function () {} };
            setImmediate(function () {
                if (retryAttempts < 3) {
                    options.onload(response([0xFF, 0xD8, 0xFF, 0x00]));
                } else {
                    options.onload(response([0xFF, 0xD8, 0xFF, 0x00, 0xFF, 0xD9]));
                }
            });
            return handle;
        }
    );
    assert.equal(retryAttempts, 3);
    assert.equal(requestTimeout, 120000);
    assert.equal(retryResult.blob.size, 6);
    console.log("PASS retry succeeds on third attempt");

    var activeRequests = 0;
    var maximumActiveRequests = 0;
    var queueItems = Array.from({ length: 12 }, function (_, index) {
        return {
            index: index,
            url: "https://example.invalid/" + index + ".jpg",
            fileName: index + ".jpg",
        };
    });
    var queueTask = downloader.createDownloadTask("individual");
    var queueResults = await downloader.runDownloadQueue(
        queueItems,
        queueTask,
        function (options) {
            activeRequests++;
            maximumActiveRequests = Math.max(maximumActiveRequests, activeRequests);
            var handle = { abort: function () {} };
            setTimeout(function () {
                activeRequests--;
                options.onload(response([0xFF, 0xD8, 0xFF, 0x00, 0xFF, 0xD9]));
            }, 2);
            return handle;
        }
    );
    assert.equal(queueResults.length, 12);
    assert.equal(maximumActiveRequests, 4);
    console.log("PASS queue limits concurrency to four");

    var deliveredFiles = 0;
    var streamingTask = downloader.createDownloadTask("individual", {
        retainResults: false,
        onResult: function () {
            deliveredFiles++;
        },
    });
    var streamingResults = await downloader.runDownloadQueue(
        queueItems.slice(0, 3),
        streamingTask,
        function (options) {
            var handle = { abort: function () {} };
            setImmediate(function () {
                options.onload(response([0xFF, 0xD8, 0xFF, 0x00, 0xFF, 0xD9]));
            });
            return handle;
        }
    );
    assert.equal(deliveredFiles, 3);
    assert.equal(streamingResults.length, 0);
    console.log("PASS individual mode releases validated results immediately");

    var abortedRequests = 0;
    var zipTask = downloader.createDownloadTask("zip");
    var zipItems = [
        { index: 0, url: "https://example.invalid/bad.jpg", fileName: "bad.jpg" },
        { index: 1, url: "https://example.invalid/slow-1.jpg", fileName: "slow-1.jpg" },
        { index: 2, url: "https://example.invalid/slow-2.jpg", fileName: "slow-2.jpg" },
    ];
    await assert.rejects(
        downloader.runDownloadQueue(zipItems, zipTask, function (options) {
            var handle = {
                abort: function () {
                    abortedRequests++;
                    options.onabort();
                },
            };
            if (options.url.includes("bad.jpg")) {
                setImmediate(function () {
                    options.onload(response([0xFF, 0xD8, 0xFF, 0x00]));
                });
            }
            return handle;
        })
    );
    assert.equal(zipTask.cancelled, true);
    assert.ok(abortedRequests >= 2);
    console.log("PASS ZIP failure aborts active requests");
}

main().catch(function (error) {
    console.error(error);
    process.exitCode = 1;
});
