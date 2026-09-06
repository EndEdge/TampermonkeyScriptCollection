"use strict";

var assert = require("node:assert/strict");
var fanbox = require("../fanbox_downloader.js");
var kemono = require("../kemono_party_downloader.js");

function verifyDownloader(name, downloader) {
    var dated = {
        author: "Author",
        title: "Title",
        publishedDate: "20260801",
    };
    var undated = {
        author: "Author",
        title: "Title",
        publishedDate: "",
    };

    assert.equal(
        downloader.createImageFileName(
            dated,
            1,
            1,
            "https://host/image.JPEG?token=x"
        ),
        "Author_Title_20260801.jpeg"
    );
    assert.equal(
        downloader.createImageFileName(
            undated,
            1,
            1,
            "https://host/image.png"
        ),
        "Author_Title.png"
    );
    assert.equal(
        downloader.createImageFileName(
            dated,
            1,
            12,
            "https://host/image.webp"
        ),
        "Author_Title_20260801_01.webp"
    );
    assert.equal(
        downloader.createImageFileName(
            dated,
            12,
            12,
            "https://host/image.webp"
        ),
        "Author_Title_20260801_12.webp"
    );
    assert.equal(
        downloader.createImageFileName(
            dated,
            1,
            1000,
            "https://host/no-extension"
        ),
        "Author_Title_20260801_0001.bin"
    );
    assert.equal(
        downloader.createImageFileName(
            dated,
            1000,
            1000,
            "https://host/image.gif"
        ),
        "Author_Title_20260801_1000.gif"
    );
    assert.equal(
        downloader.createImageFileName(
            { author: "A/B", title: "T?X", publishedDate: "20260801" },
            1,
            2,
            "https://host/image.webp"
        ),
        "A_B_T_X_20260801_1.webp"
    );

    var items = downloader.createItems([
        { index: 1, url: "https://host/first.jpg" },
        { index: 4, url: "https://host/second.png" },
    ], undated);
    assert.deepEqual(
        items.map(function (item) {
            return item.index;
        }),
        [1, 4]
    );
    assert.deepEqual(
        items.map(function (item) {
            return item.fileName;
        }),
        ["Author_Title_1.jpg", "Author_Title_2.png"]
    );

    console.log("PASS " + name + " downloaded image filenames");
    return items;
}

function main() {
    var fanboxItems = verifyDownloader("Fanbox", fanbox);
    var kemonoItems = verifyDownloader("Kemono", kemono);
    assert.deepEqual(kemonoItems, fanboxItems);
    console.log("PASS matching cross-downloader filename behavior");
}

try {
    main();
} catch (error) {
    console.error(error);
    process.exitCode = 1;
}
