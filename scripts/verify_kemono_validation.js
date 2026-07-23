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
}

main().catch(function (error) {
    console.error(error);
    process.exitCode = 1;
});
