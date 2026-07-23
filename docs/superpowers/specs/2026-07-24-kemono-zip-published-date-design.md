# Kemono ZIP Published Date Design

## Goal

Append the post's published calendar date to ZIP archive filenames when the date is available.

## Data source and formatting

- Read text from the page's `.post__published` element.
- Extract the first date matching `YYYY-MM-DD`.
- Remove the hyphens to produce `YYYYMMDD`.
- Do not parse the value through `Date`, so timezone conversion cannot change the displayed calendar date.

## Filename behavior

- Recognized date: `[author] title [YYYYMMDD].zip`
- Missing or unrecognized date: retain `[author] title.zip`
- A missing date must not fail or cancel the download.

## Scope

Only ZIP archive naming changes. Image filenames, download validation, queueing, and ZIP generation remain unchanged.

## Verification

Extend the existing Node verification script to cover recognized, missing, and malformed Published values, then run the complete script.
