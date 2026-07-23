# Kemono ZIP Published Date Implementation Plan

> **For agentic workers:** Execute inline in the current session. The user explicitly requested no TDD; verify with the existing regression script after implementation.

**Goal:** Append `[YYYYMMDD]` from the page's Published field to ZIP filenames when recognizable.

**Architecture:** Add a small text parser that extracts the displayed calendar date without timezone conversion. Include its optional result in existing page metadata and compose the ZIP filename through a dedicated helper with a silent fallback.

**Tech Stack:** Tampermonkey userscript JavaScript, Node.js verification script

## Global Constraints

- Read `.post__published` directly.
- Convert `YYYY-MM-DD` to `YYYYMMDD` without using `Date`.
- Missing or malformed values must retain the existing filename and must not cancel downloading.
- Do not change image filenames or ZIP contents.

---

### Task 1: Add optional Published date filename suffix

**Files:**
- Modify: `kemono_party_downloader.js`
- Modify: `scripts/verify_kemono_validation.js`

**Interfaces:**
- Produces: `extractPublishedDate(text)` returning `YYYYMMDD` or an empty string.
- Produces: `createZipFileName(metadata)` returning the final ZIP filename.

- [ ] **Step 1: Implement date extraction**

Add a helper that matches the first `YYYY-MM-DD` substring and returns the three digit groups joined together. Return an empty string for absent or unmatched input.

- [ ] **Step 2: Extend page metadata**

Read `.post__published`, pass its `textContent` to `extractPublishedDate`, and store the optional result as `publishedDate`.

- [ ] **Step 3: Compose the ZIP filename**

Build `[author] title [publishedDate].zip` when `publishedDate` is non-empty; otherwise build the existing `[author] title.zip`.

- [ ] **Step 4: Extend regression coverage**

Verify conversion of `Published: 2026-07-17 22:30:16`, silent fallback for missing/malformed text, and both ZIP filename forms.

- [ ] **Step 5: Run complete verification**

Run `node scripts/verify_kemono_validation.js`. Expected: exit code 0 and every case reports `PASS`.

- [ ] **Step 6: Commit the implementation**

Stage only the userscript, verification script, and this plan, then commit with `feat(kemono): add published date to ZIP filename`.
