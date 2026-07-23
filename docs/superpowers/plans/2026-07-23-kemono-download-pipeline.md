# Kemono/Pawchive Reliable Download Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the fragile global download flow with isolated, observable download tasks that reject incomplete images and cancel ZIP creation atomically on failure.

**Architecture:** Keep the userscript as one deployable file, but separate pure helpers, request/retry logic, task orchestration, UI rendering, and DOM integration into named functions inside the existing IIFE. Each click creates one task object; a four-worker queue downloads validated Blobs, and ZIP generation starts only after every item succeeds.

**Tech Stack:** Tampermonkey userscript APIs, `GM_xmlhttpRequest`, browser Blob/Object URL APIs, JSZip 3.10.1, Node.js syntax and synthetic-Blob verification.

## Global Constraints

- Do not decode full images or copy complete Blobs into ArrayBuffers for validation.
- Read only small leading and trailing Blob slices for JPEG, PNG, GIF, and WebP checks.
- Maximum request concurrency is 4.
- Maximum attempts per image is 3.
- ZIP mode is atomic: one exhausted image failure cancels the entire ZIP task.
- Use `compression: "STORE"` and `streamFiles: true`.
- Do not use TDD; implement first, then run focused verification.
- Preserve SPA button reinjection and Pawchive dynamic page matching.

---

### Task 1: Pure metadata, filename, response-header, and image validation helpers

**Files:**
- Modify: `kemono_party_downloader.js:1-234`
- Create: `scripts/verify_kemono_validation.js`

**Interfaces:**
- Produces: `sanitizeFileName(value) -> string`
- Produces: `getExtension(url) -> string`
- Produces: `parseResponseHeaders(rawHeaders) -> Record<string, string>`
- Produces: `validateImageResponse(response) -> Promise<{valid: boolean, reason: string}>`
- Produces: `readBlobBytes(blob, start, end) -> Promise<Uint8Array>`

- [ ] **Step 1: Update userscript metadata and constants**

Update `@version` to `1.1.0`, replace JSZip 3.2.0 with:

```js
// @require      https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js
```

Remove unused `GM_getValue` and `GM_setValue` grants. Define:

```js
var maxDownloadAttempts = 3;
var maxConcurrentDownloads = 4;
var invalidFileNameCharacters = /[<>:"/\\|?*\u0000-\u001F]/g;
```

- [ ] **Step 2: Implement stable metadata and filename helpers**

Capture page metadata at click time and derive extensions from URL pathnames:

```js
function sanitizeFileName(value) {
    var sanitized = String(value)
        .replace(invalidFileNameCharacters, "_")
        .replace(/[. ]+$/g, "")
        .trim();
    return sanitized || "download";
}

function getExtension(url) {
    var pathname = new URL(url, window.location.href).pathname;
    var match = pathname.match(/\.([a-z0-9]{1,10})$/i);
    return match ? match[1].toLowerCase() : "bin";
}
```

- [ ] **Step 3: Implement low-memory response validation**

`validateImageResponse` must:

1. Reject non-2xx status.
2. Reject missing or zero-sized Blob.
3. Parse `Content-Length` only when it is a positive integer; reject a mismatch.
4. Read at most the first 16 and last 16 bytes with `blob.slice(...).arrayBuffer()`.
5. Validate:
   - JPEG: `FF D8 FF` header and an `FF D9` marker in the trailing bytes.
   - PNG: 8-byte signature and trailing `49 45 4E 44 AE 42 60 82`.
   - GIF: `GIF87a` or `GIF89a`, with final byte `3B`.
   - WebP: `RIFF`, `WEBP`, and little-endian RIFF size plus 8 equal to Blob size.
6. Accept unknown formats after the basic checks.

Return concise reasons such as `HTTP 503`, `empty response`, `Content-Length mismatch`, and `JPEG end marker missing`.

- [ ] **Step 4: Add post-implementation synthetic Blob verification**

Create `scripts/verify_kemono_validation.js` as a dependency-free Node script containing representative complete and truncated byte fixtures for JPEG, PNG, GIF, and WebP. It must load the actual validation helpers exposed by `kemono_party_downloader.js` in a Node-only export branch and assert:

```js
assert.equal((await validate(completeJpeg)).valid, true);
assert.equal((await validate(truncatedJpeg)).valid, false);
assert.equal((await validate(completePng)).valid, true);
assert.equal((await validate(truncatedPng)).valid, false);
assert.equal((await validate(completeGif)).valid, true);
assert.equal((await validate(truncatedGif)).valid, false);
assert.equal((await validate(completeWebp)).valid, true);
assert.equal((await validate(truncatedWebp)).valid, false);
assert.equal((await validate(unknownNonEmptyBlob)).valid, true);
```

The Node export path must return before DOM initialization and must not affect Tampermonkey execution.

- [ ] **Step 5: Run helper verification**

Run:

```powershell
node --check kemono_party_downloader.js
node scripts/verify_kemono_validation.js
```

Expected: both exit 0 and the verifier prints every complete/truncated case as passed.

- [ ] **Step 6: Commit**

```powershell
git add -- kemono_party_downloader.js scripts/verify_kemono_validation.js
git commit -m "refactor(kemono): add lightweight image validation"
```

---

### Task 2: Promise-based request retry and bounded worker queue

**Files:**
- Modify: `kemono_party_downloader.js`
- Modify: `scripts/verify_kemono_validation.js`

**Interfaces:**
- Consumes: `validateImageResponse(response)`
- Produces: `requestImage(item, task) -> Promise<{item, blob}>`
- Produces: `runDownloadQueue(items, task) -> Promise<Array<{item, blob}>>`
- Produces: task fields `cancelled`, `activeRequests`, `completed`, `total`, and `failure`

- [ ] **Step 1: Implement abortable GM request Promise**

Wrap `GM_xmlhttpRequest` so each returned request handle is added to `task.activeRequests` and removed on every terminal callback. Resolve only after validation succeeds. Reject with an `Error` carrying the validation or network reason.

The retry loop must:

```js
for (var attempt = 1; attempt <= maxDownloadAttempts; attempt++) {
    // update retry status, issue request, validate response
    // return validated result on success
}
throw new Error(lastReason);
```

Do not retain invalid Blobs after an attempt finishes.

- [ ] **Step 2: Implement four-worker queue**

Use a shared next-index counter and exactly:

```js
var workerCount = Math.min(maxConcurrentDownloads, items.length);
await Promise.all(Array.from({ length: workerCount }, worker));
```

Each worker stops immediately when `task.cancelled` becomes true. Successful results remain ordered by the original item index.

- [ ] **Step 3: Implement atomic cancellation**

`cancelTask(task, failure)` must:

```js
task.cancelled = true;
task.failure = failure;
task.activeRequests.forEach(function (request) {
    if (request && typeof request.abort === "function") {
        request.abort();
    }
});
task.activeRequests.clear();
```

ZIP mode calls this on the first exhausted item. The queue rejects and must never invoke JSZip.

- [ ] **Step 4: Extend the verification harness**

Provide a fake `GM_xmlhttpRequest` sequence and verify:

- A truncated response is retried exactly 3 times.
- A later complete response succeeds.
- Four workers never exceed 4 simultaneous requests.
- An exhausted ZIP item aborts other active request handles.

- [ ] **Step 5: Run verification and commit**

Run:

```powershell
node --check kemono_party_downloader.js
node scripts/verify_kemono_validation.js
```

Then:

```powershell
git add -- kemono_party_downloader.js scripts/verify_kemono_validation.js
git commit -m "refactor(kemono): isolate and bound download tasks"
```

---

### Task 3: Progress UI, atomic ZIP generation, and ordinary-download completion

**Files:**
- Modify: `kemono_party_downloader.js`
- Modify: `scripts/verify_kemono_validation.js`

**Interfaces:**
- Consumes: `runDownloadQueue(items, task)`
- Produces: `setStatus(message, state)`
- Produces: `createDownloadTask(mode) -> task`
- Produces: `runZipDownload() -> Promise<void>`
- Produces: `runIndividualDownloads() -> Promise<void>`

- [ ] **Step 1: Add persistent inline status UI**

Create a status element next to the controls:

```js
var status = document.createElement("span");
status.className = "download_status";
status.setAttribute("role", "status");
status.setAttribute("aria-live", "polite");
```

`setStatus` sets text plus a `data-state` value of `idle`, `working`, `success`, or `error`. Reinsert the same status node during SPA navigation together with the buttons.

- [ ] **Step 2: Disable overlapping actions and report progress**

Both download buttons remain disabled while a task is active. Update visible messages at these boundaries:

```text
准备下载：共 N 张
下载中：X/N（P%）
正在重试：第 X 张（第 A/3 次）
正在生成 ZIP：P%
下载完成：N 张
下载失败：第 X 张图片不完整，任务已取消，请重新点击下载
```

Always restore button state in `finally`.

- [ ] **Step 3: Implement atomic ZIP flow**

At click time, capture sanitized author/title and item filenames. After the queue resolves:

```js
var taskZip = new JSZip();
results.forEach(function (result) {
    taskZip.file(result.item.fileName, result.blob);
});
var zipBlob = await taskZip.generateAsync({
    type: "blob",
    compression: "STORE",
    streamFiles: true,
}, function (metadata) {
    setStatus("正在生成 ZIP：" + Math.floor(metadata.percent) + "%", "working");
});
```

Generate an Object URL only for the final ZIP, click the anchor, and revoke it after the click. Add `.catch`/`try-catch` handling so generation failures are visible.

- [ ] **Step 4: Implement ordinary image flow**

Use the same validated queue. Trigger each successful file download with a short-lived Object URL and revoke it after the click. An exhausted file is reported, while already downloaded files remain saved. The completion message includes successful and failed counts.

- [ ] **Step 5: Add empty-list and SPA metadata guards**

If no images or required title/author elements are present, show an error without starting a task. Never query title or author DOM nodes after asynchronous work begins.

- [ ] **Step 6: Extend verification and commit**

Verify with fakes that:

- ZIP generation is never called after an exhausted item.
- Buttons are restored after success and failure.
- Captured metadata remains unchanged after simulated DOM replacement.
- Object URLs are revoked.

Run:

```powershell
node --check kemono_party_downloader.js
node scripts/verify_kemono_validation.js
```

Then:

```powershell
git add -- kemono_party_downloader.js scripts/verify_kemono_validation.js
git commit -m "feat(kemono): show reliable download progress"
```

---

### Task 4: Cleanup and final verification

**Files:**
- Modify: `kemono_party_downloader.js`
- Modify: `scripts/verify_kemono_validation.js`
- Reference: `docs/superpowers/specs/2026-07-23-kemono-download-pipeline-design.md`

**Interfaces:**
- Consumes all prior task interfaces.
- Produces the final standalone Tampermonkey userscript and repeatable verification command.

- [ ] **Step 1: Remove superseded global and duplicate code**

Remove:

- `dlList`, global `zip`, and `totalImage`.
- `forceDownload`, `forceDownloadWithRetry`, and duplicated retry branches.
- Dead commented button-injection code.
- Unused Object URL creation.
- The misspelled `callengthComputable` progress branch.

- [ ] **Step 2: Check requirements line by line**

Confirm the implementation preserves:

- Pawchive dynamic `@include`.
- Known Pawchive `@connect` hosts.
- SPA reinjection.
- First-image checkbox behavior.
- Modified-name button behavior.
- Four-request concurrency.
- Three attempts.
- Atomic ZIP cancellation.
- Lightweight-only validation.
- Progress and visible failure states.

- [ ] **Step 3: Run fresh verification**

Run:

```powershell
node --check kemono_party_downloader.js
node scripts/verify_kemono_validation.js
git diff --check
git status --short
```

Expected:

- Syntax command exits 0.
- All synthetic complete/truncated and orchestration cases pass.
- `git diff --check` reports no errors.
- Only intended implementation/verification files are modified.

- [ ] **Step 4: Commit final cleanup**

```powershell
git add -- kemono_party_downloader.js scripts/verify_kemono_validation.js
git commit -m "chore(kemono): finalize reliable downloader"
```
