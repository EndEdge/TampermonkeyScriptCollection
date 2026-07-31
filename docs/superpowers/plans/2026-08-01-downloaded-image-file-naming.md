# Downloaded Image File Naming Implementation Plan

> Execute this plan in later bounded mandates with the same persistent implementer. Do not rewrite or restore the pre-existing uncommitted Fanbox work.

**Goal:** Apply the approved author/title/date/sequence image filename contract to both userscripts and every covered image-download path.

**Architecture:** Each userscript gets the same pure `createImageFileName(metadata, sequenceNumber, total, url)` helper. Its `createItems(entries, metadata)` maps the final selected list to filenames while preserving each original `entry.index`. Existing ZIP and individual flows continue consuming `item.fileName`; Kemono **Modified Names** is changed to consume the same generated items.

**Technology:** Dependency-free JavaScript userscripts and Node's built-in `node:assert/strict`.

## Guardrails

- Treat the current `fanbox_downloader.js` diff as user-owned baseline work. Make only narrow naming edits on top of it; never restore or mechanically rewrite the file.
- Do not change ZIP archive names, selectors, image selection, queueing, retries, validation, atomic failure, Blob/ZIP code, Object URL handling, buttons, status behavior, or DOM mounting.
- Do not change `scripts/verify_kemono_validation.js`; add a dedicated filename verifier instead.
- Keep `metadata.publishedDate` optional. Never invent a date or parse it through `Date`.
- Run formatter, test, and Git mutations only through root when a later mandate authorizes them and elevation is required.

## Task 1: Implement the matching pure filename helpers

**Files:**

- Modify: `fanbox_downloader.js`
- Modify: `kemono_party_downloader.js`

- [ ] In each userscript, add this matching pure helper immediately before `createItems`:

```js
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
```

This preserves the existing full-name sanitization and URL-path extension helper. With an empty date, no placeholder or doubled underscore is emitted.

- [ ] Change the matching item factory signature in both files to `createItems(entries, metadata)` and preserve task identity separately from filename position:

```js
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
```

- [ ] Export both `createImageFileName` and `createItems` from each userscript's existing CommonJS test seam. Kemono's function declarations are hoisted above its early CommonJS return, so no DOM setup needs to run under Node.

- [ ] Update only the existing item-factory call sites:

  - Fanbox `captureCurrentPost()`: `createItems(getImageEntries(article), metadata)`.
  - Kemono `runZipDownload()`: `createItems(getImageEntries(), metadata)`.
  - Kemono `runIndividualDownloads()`: `createItems(getImageEntries(), metadata)`.

- [ ] Confirm by inspection that Fanbox ZIP and individual actions still share the `items` returned by `captureCurrentPost()`, and Kemono ZIP/individual actions still pass those generated items unchanged to the existing queue.

## Task 2: Route Kemono Modified Names through generated items

**File:**

- Modify: `kemono_party_downloader.js`

- [ ] Replace the independent title/index filename loop in `modifiedNames()` with the same metadata, selection, and item factory used by download actions:

```js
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
```

This indexes the DOM with the preserved original `item.index`, while the filename sequence comes from compact selected-list position. Do not alter checkbox behavior or the selected entries.

- [ ] Inspect all filename sinks with `rg -n "fileName|\\.download\\s*=|createItems\\(" fanbox_downloader.js kemono_party_downloader.js`. Expected: image ZIP records and individual anchors consume `item.fileName`, and Kemono Modified Names assigns `item.fileName`; no old `title + "_" + index` path remains.

## Task 3: Add focused cross-downloader filename verification

**File:**

- Create: `scripts/verify_downloaded_image_filenames.js`

- [ ] Use only `node:assert/strict` and require both userscripts:

```js
"use strict";

var assert = require("node:assert/strict");
var fanbox = require("../fanbox_downloader.js");
var kemono = require("../kemono_party_downloader.js");
var downloaders = [fanbox, kemono];
```

- [ ] For each downloader, assert the exact approved names:

```js
var dated = { author: "Author", title: "Title", publishedDate: "20260801" };
var undated = { author: "Author", title: "Title", publishedDate: "" };

assert.equal(
    downloader.createImageFileName(dated, 1, 1, "https://host/image.JPEG?token=x"),
    "Author_Title_20260801.jpeg"
);
assert.equal(
    downloader.createImageFileName(undated, 1, 1, "https://host/image.png"),
    "Author_Title.png"
);
assert.equal(
    downloader.createImageFileName(dated, 1, 12, "https://host/image.webp"),
    "Author_Title_20260801_01.webp"
);
assert.equal(
    downloader.createImageFileName(dated, 12, 12, "https://host/image.webp"),
    "Author_Title_20260801_12.webp"
);
assert.equal(
    downloader.createImageFileName(dated, 1, 1000, "https://host/no-extension"),
    "Author_Title_20260801_0001.bin"
);
assert.equal(
    downloader.createImageFileName(dated, 1000, 1000, "https://host/image.gif"),
    "Author_Title_20260801_1000.gif"
);
```

- [ ] Add a sanitization assertion such as author `A/B` and title `T?X`, expecting the existing replacements in the final name.

- [ ] Verify compact selection and preserved task indices with entries whose original indices start above zero:

```js
var items = downloader.createItems([
    { index: 1, url: "https://host/first.jpg" },
    { index: 4, url: "https://host/second.png" },
], undated);

assert.deepEqual(items.map(function (item) { return item.index; }), [1, 4]);
assert.deepEqual(items.map(function (item) { return item.fileName; }), [
    "Author_Title_1.jpg",
    "Author_Title_2.png",
]);
```

Two selected images have padding width 1 because `String(2).length === 1`; this is intentional. Also assert both downloader modules produce identical results for the same cases.

- [ ] End with a clear success message and set a nonzero exit code on assertion failure using the same dependency-free pattern as the existing verifier.

## Task 4: Proportionate verification and review

**Files to review:**

- `fanbox_downloader.js`
- `kemono_party_downloader.js`
- `scripts/verify_downloaded_image_filenames.js`

- [ ] Run syntax checks:

```powershell
node --check fanbox_downloader.js
node --check kemono_party_downloader.js
node --check scripts/verify_downloaded_image_filenames.js
```

Expected: all commands exit 0 with no syntax errors.

- [ ] Run the focused filename verifier, then the unchanged Kemono reliability regression:

```powershell
node scripts/verify_downloaded_image_filenames.js
node scripts/verify_kemono_validation.js
```

Expected: the new script reports all cross-downloader filename cases passed; the existing verifier retains all prior PASS results and exits 0.

- [ ] Run `git diff --check`. Expected: exit 0; line-ending warnings alone are not content failures.

- [ ] Review `git diff -- fanbox_downloader.js kemono_party_downloader.js scripts/verify_downloaded_image_filenames.js`. Confirm the Fanbox pre-existing diff was preserved and that new work is limited to helper/export/call-site changes plus the focused verifier.

- [ ] Re-run `git status --short` and `git diff --cached --name-only` before any staging. Expected: no file is staged unless root explicitly performed an earlier authorized atomic operation.

## Atomic Commit Boundaries

1. The approved design specification is already isolated in commit `e097956` and must not be amended.
2. This plan document must receive its own standalone documentation commit before implementation; stage and verify only `docs/superpowers/plans/2026-08-01-downloaded-image-file-naming.md`, then commit with `docs: plan downloaded image filenames`.
3. After implementation and all verification pass, the intended implementation boundary is `fanbox_downloader.js`, `kemono_party_downloader.js`, and `scripts/verify_downloaded_image_filenames.js`, with commit message `feat: standardize downloaded image filenames`.
4. Because `fanbox_downloader.js` already contains substantial unstaged work, do not stage or commit the implementation boundary until root has explicitly confirmed that the full current Fanbox diff belongs in that commit or has separately checkpointed the pre-existing work. Do not restore the file or use partial-index manipulation without a separate mandate.

## Completion Evidence

- Exact helper signatures and exports match in both userscripts.
- All five covered paths consume generated `item.fileName`.
- Single/multiple, date present/absent, dynamic width, cover exclusion, sanitization, and extension fallback assertions pass in both modules.
- Existing Kemono reliability validation still passes.
- ZIP archive naming and pipeline code have no behavioral edits.
- Final status and staged-name evidence demonstrate unrelated work was preserved.
