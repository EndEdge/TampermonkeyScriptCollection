# Downloaded Image File Naming Design

## Goal

Use one deterministic image filename rule across Fanbox Downloader and kemono.party Downloader without changing archive names or download reliability behavior.

## Covered Paths

- Fanbox ZIP image entries and individual image downloads.
- Kemono ZIP image entries and individual image downloads.
- Kemono **Modified Names** links.

All covered paths must derive names from the same filename helper so they cannot drift.

## Filename Contract

For more than one selected image:

`作者_标题_YYYYMMDD_序号.ext`

For exactly one selected image:

`作者_标题_YYYYMMDD.ext`

The fields mean:

- `作者` and `标题` use the downloader's existing page metadata and existing filename sanitization.
- `YYYYMMDD` is the existing ZIP `publishedDate`. If it is absent or unrecognized, omit this segment and its adjacent underscore without failing the download.
- `序号` is the one-based position in the actual selected/downloaded list. Pad it to the decimal width of the total selected count: 12 images use `01` through `12`; 1000 images use `0001` through `1000`. A single selected image has no sequence segment.
- `ext` remains the existing URL-derived, lower-case extension, including the existing fallback behavior when no extension is recognized.

Examples:

- Twelve selected images with a known date: `Author_Title_20260801_01.jpg` through `Author_Title_20260801_12.jpg`.
- Twelve selected images without a recognized date: `Author_Title_01.jpg` through `Author_Title_12.jpg`.
- One selected image with a known date: `Author_Title_20260801.jpg`.
- One selected image without a recognized date: `Author_Title.jpg`.

## Sequence and Metadata Semantics

Name generation receives the full sanitized metadata object and the final selected entry list. For each entry, the filename sequence is computed from its position in that list, equivalent to `String(position + 1).padStart(String(total).length, "0")` when `total > 1`.

Kemono may exclude its cover image. Exclusion must compact filename numbering so the first remaining image starts at 1. The existing original `entry.index` remains unchanged for queue ordering, progress, retry, and error-reporting semantics; filename position is a separate value.

The date remains a publication-date string. Name generation must not substitute the current time, invent a date, parse through timezone-sensitive `Date` conversion, or reject a download when the date is missing.

## Implementation Boundary

Change only image filename construction and the metadata passed into it. ZIP entries and individual-download anchors consume the same generated item filename. Kemono **Modified Names** must use the same selected-list and filename logic as its download actions.

Do not change:

- ZIP archive filenames.
- Image selection or cover-checkbox behavior.
- Queueing, concurrency, retries, response/image validation, or atomic ZIP failure handling.
- Blob contents, ZIP encoding, Object URL lifetime, buttons, status reporting, or DOM mounting.
- Existing unrelated or uncommitted Fanbox work.

## Acceptance Criteria

- Every covered download path follows the single-image or multi-image contract above.
- Missing or malformed publication dates remove only the date segment and never block downloading.
- Kemono cover exclusion still yields filename sequence 1 for the first selected image while preserving its original task index.
- Sanitization and URL-derived extension behavior remain unchanged.
- The ZIP archive filename and the downloaded image bytes remain unchanged.
- Regression validation covers both downloaders, all covered naming paths, date present/absent cases, one and multiple images, count-width boundaries, cover exclusion, sanitization, and extension retention.

## Residual Risks

Adding author and date can produce longer filenames than before. This change does not introduce truncation or collision handling because doing so would alter existing naming semantics beyond the requested scope.
