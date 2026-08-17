"use strict";

var assert = require("node:assert/strict");
var baraag = require("../baraag_media_download.user.js");

function attachment(type, url, previewUrl, remoteUrl) {
    return {
        id: url,
        type: type,
        url: url,
        preview_url: previewUrl || null,
        remote_url: remoteUrl || null,
    };
}

function status(overrides) {
    return Object.assign(
        {
            id: "100",
            created_at: "2026-08-18T12:34:56.000Z",
            content: "<p>Hello &amp; world</p>",
            account: {
                display_name: "Artist",
                username: "artist",
                acct: "artist",
            },
            media_attachments: [],
        },
        overrides || {}
    );
}

function assertThrowsCode(callback, code) {
    assert.throws(callback, function (error) {
        return error && error.code === code;
    });
}

var original = status({
    id: "200",
    account: {
        display_name: "Original Artist",
        username: "original",
        acct: "original",
    },
});
assert.equal(baraag.normalizeStatus({ id: "300", reblog: original }), original);
assert.equal(baraag.normalizeStatus(original), original);
assert.equal(
    baraag.statusIdFromHref("https://baraag.net/@user/123"),
    "123"
);
assert.equal(
    baraag.statusIdFromHref("/users/user/statuses/456"),
    "456"
);
assert.equal(baraag.statusIdFromHref("https://baraag.net/@user/media"), "");
var aliases = new Map([
    ["boost", "original"],
    ["older-boost", "boost"],
]);
assert.equal(baraag.resolveStatusAlias(aliases, "boost"), "original");
assert.equal(baraag.resolveStatusAlias(aliases, "older-boost"), "original");
assert.equal(baraag.resolveStatusAlias(aliases, "unchanged"), "unchanged");
assert.equal(
    baraag.resolveStatusAlias(new Map([["same", "same"]]), "same"),
    "same"
);
assert.equal(
    baraag.resolveStatusAlias(
        new Map([
            ["cycle-a", "cycle-b"],
            ["cycle-b", "cycle-a"],
        ]),
        "cycle-a"
    ),
    "cycle-a"
);

var mixed = status({
    media_attachments: [
        attachment("image", "https://media.baraag.net/a/full.JPG"),
        attachment("unknown", "https://media.baraag.net/a/ignored.bin"),
        attachment("gifv", "https://media.baraag.net/a/clip.mp4"),
        attachment("video", "https://media.baraag.net/a/movie.webm"),
        attachment("audio", "https://media.baraag.net/a/sound.ogg"),
    ],
});
assert.deepEqual(
    baraag.getSupportedMedia(mixed).map(function (item) {
        return [item.index, item.url];
    }),
    [
        [0, "https://media.baraag.net/a/full.JPG"],
        [2, "https://media.baraag.net/a/clip.mp4"],
        [3, "https://media.baraag.net/a/movie.webm"],
        [4, "https://media.baraag.net/a/sound.ogg"],
    ]
);
assert.equal(baraag.resolveMedia(mixed, "all").length, 4);

var gallery = status({
    media_attachments: [
        attachment(
            "image",
            "https://media.baraag.net/media/full/one.jpg?download=1",
            "https://media.baraag.net/media/preview/one.jpg"
        ),
        attachment(
            "image",
            "https://media.baraag.net/media/full/two.png",
            "https://media.baraag.net/media/preview/two.png"
        ),
    ],
});
assert.equal(
    baraag.matchMediaAttachment(gallery, {
        urls: ["https://media.baraag.net/media/preview/two.png?size=small"],
    }).index,
    1
);
assertThrowsCode(function () {
    baraag.matchMediaAttachment(gallery, {
        urls: ["https://unrelated.invalid/card"],
        attachmentIndex: 0,
    });
}, "MEDIA_NOT_MATCHED");
var duplicateBasenames = status({
    media_attachments: [
        attachment("image", "https://media.baraag.net/one/shared.jpg"),
        attachment("image", "https://media.baraag.net/two/shared.jpg"),
    ],
});
assert.equal(
    baraag.matchMediaAttachment(duplicateBasenames, {
        urls: ["https://media.baraag.net/two/shared.jpg?size=small"],
    }).index,
    1
);
assert.equal(
    baraag.matchMediaAttachment(duplicateBasenames, {
        urls: ["https://different.invalid/shared.jpg"],
        attachmentIndex: 1,
    }).index,
    1
);
assertThrowsCode(function () {
    baraag.matchMediaAttachment(gallery, {
        urls: ["https://media.baraag.net/media/preview/two.png"],
        attachmentIndex: 0,
    });
}, "MEDIA_NOT_MATCHED");
assertThrowsCode(function () {
    baraag.resolveMedia(gallery, "single", {
        urls: ["https://unrelated.invalid/card"],
    });
}, "MEDIA_NOT_MATCHED");
assertThrowsCode(function () {
    baraag.resolveMedia(
        status({ media_attachments: [attachment("unknown", "https://x/a")] }),
        "all"
    );
}, "MEDIA_UNSUPPORTED");
assertThrowsCode(function () {
    baraag.resolveMedia(status(), "all");
}, "MEDIA_NOT_FOUND");

assert.equal(
    baraag.DEFAULT_FILENAME,
    "{user-name}_@{user-id}_{instance}_{status-id}"
);
var oneImage = status({
    id: "400",
    media_attachments: [attachment("image", "https://host/no-extension")],
});
var oneEntry = baraag.getSupportedMedia(oneImage)[0];
assert.equal(
    baraag.createDownloadName(
        oneImage,
        oneEntry,
        baraag.DEFAULT_FILENAME,
        false
    ),
    "Artist_@artist_baraag_400.jpg"
);
assert.equal(
    baraag.createDownloadName(
        { id: "999", reblog: oneImage },
        oneEntry,
        baraag.DEFAULT_FILENAME,
        false
    ),
    "Artist_@artist_baraag_400.jpg"
);
assert.equal(
    baraag.createDownloadName(
        oneImage,
        oneEntry,
        baraag.DEFAULT_FILENAME,
        true
    ),
    "Artist_@artist_baraag_400-0.jpg"
);

var multiple = status({
    id: "500",
    media_attachments: [
        attachment("image", "https://host/first.jpg"),
        attachment("unknown", "https://host/ignored.bin"),
        attachment("audio", "https://host/no-extension"),
    ],
});
var audioEntry = baraag.getSupportedMedia(multiple)[1];
assert.equal(audioEntry.index, 2);
assert.equal(
    baraag.createDownloadName(
        multiple,
        audioEntry,
        baraag.DEFAULT_FILENAME,
        false
    ),
    "Artist_@artist_baraag_500-2.mp3"
);
assert.equal(baraag.getExtension("https://host/no-extension", "gifv"), "mp4");
assert.equal(baraag.getExtension("https://host/no-extension", "video"), "mp4");
assert.equal(baraag.getExtension("https://host/no-extension", "audio"), "mp3");
assert.equal(baraag.getExtension("https://host/no-extension", "image"), "jpg");
assert.equal(baraag.downloadMethodForType("image"), "blob");
assert.equal(baraag.downloadMethodForType("gifv"), "gm");
assert.equal(baraag.downloadMethodForType("video"), "gm");
assert.equal(baraag.downloadMethodForType("audio"), "gm");

assert.equal(baraag.sanitizeFilename("CON.txt"), "_CON.txt");
assert.equal(baraag.sanitizeFilename("A/B?.jpg"), "A／B？.jpg");
assert.equal(baraag.sanitizeFilename("..."), "baraag_media");
var longName = baraag.sanitizeFilename("x".repeat(250) + ".webp");
assert.equal(Array.from(longName).length, 180);
assert.ok(longName.endsWith(".webp"));

console.log("Baraag media downloader focused verification passed.");
