# @openparser/extract

## 1.0.42

### Patch Changes

- 2eab81d: A quote no longer supports a value that has the same words and marks but another number. `12 May 2024` with the quote `13 May 2024` was an exact match and is now `ungrounded`. The same goes for `INV-1234` with the quote `INV-1235`. Fields whose schema declares a conversion, numbers without a word, amounts that can be in another unit, such as thousands or billions, and numbers that may stand in the quote in another form are judged as before.
- 61840b8: A value with another number than the document no longer counts as found because its other words match. `5 May 2024` was a `match_exact` for `6 May 2024`, and is now `ungrounded`.
- 23bbcac: The confidence of a value read from a form field now comes from the words of the field's label and answer, as for paragraphs and table cells.
- 9002e6e: Extraction with citations accepts the schemas that Pydantic and Zod write for nested models and optional fields: a local `$ref` into `$defs`, `anyOf` with `null`, and an `anyOf` of scalar types. They were rejected as unsupported. Recursive models and a choice between objects are still rejected.

  For Claude, optional fields with `default: null` no longer count towards its limit of 16 nullable fields when they do not fit, with and without citations.

- 4881832: An extraction with citations no longer sends the text of a Google text block both as the block and as its paragraphs, or the paragraphs in an Azure table or form field beside that table or field. An AWS Textract list is sent as its items only. The input is shorter, and a long document usually reaches its limit later.
- adb3ce4: A cited table cell that lists its paragraphs, as with Azure Document Intelligence, now has the OCR confidence of its words. Before, it had none.
- c5961ff: With AWS Textract, form fields, checkboxes, signatures and answers to queries are now in the document's Markdown and in extraction. Before, they were only in the list of elements. A label that ends with a colon or a question mark no longer gets a second colon. The box of a value from a form field covers the label and the value. A document that is cut to a size limit stays valid when it has tables, form fields or page images.
- 5d55e1b: The alignment of a value with the text of the document compares whole words. A short value or a phrase that is only inside other words, such as `12` in `2012`, is `ungrounded` instead of `match_exact`. A number cut out of a longer one, such as `1234` from `1,234.56`, is `match_fuzzy`. When the model quotes the longer number, `finalValueAlignment` gives `match_fuzzy` too, unless the schema declares a conversion, whose check then decides.
- 7dd4af0: A quote with one amount or one date no longer supports another amount or date in a different form. `15008` with the quote `Total: 15,000.00` and `2024-05-12` with the quote `13 May 2024` were exact matches and are now `ungrounded`. Amounts in different forms are compared only when they have the same number of digits before the decimal point and the quote has at least four digits. Amounts that are cut short or rounded to the nearest value, the names of months, and fields whose schema declares a conversion are judged as before.
- b0adb74: A number copied without its sign is now checked with the sign in the source, if the schema declares `numeric_format`, `quantity_magnitude` or `unit_conversion`. With `numeric_format`, 500 from `-500` is now `ungrounded` instead of an exact match, and with `accountingParentheses` so is 500 from `(500)`. With the other two, a declared unit must follow, as in `-500 m`.
- 9d63074: A time that lost its AM, PM or offset is no longer accepted as an exact match when the model's quote leaves it out too. If the cited text says `02:30:00 PM` and the declared target is 24-hour time, `02:30:00` is now `ungrounded`, and `02:30:00 PM` is reported as the text it was read from.
- 404beea: A time format with `kk` no longer confirms a value. In Luxon, `kk` is the year of the ISO week and not an hour, so with the source format `kk:mm:ss` the wrong value `00:30:05` was `verified` from `14:30:05`. Use `HH` for the hour.
- c899e36: A time that lost its AM, PM or offset is no longer accepted as an exact match when the model's quote has other text around it, separated by spaces. With a declared 24-hour target, `02:30:00` from `at 02:30:00 PM` is now `ungrounded`.
- c21c44a: A time copied without its offset, `Z`, AM or PM is now also checked if other text touches that part in the source. `02:30:00` from `02:30:00+01:00,ok` or `02:30:00 PM/gate 4` is now `ungrounded` instead of an exact match.
- 8042475: A time that lost its AM or PM is no longer accepted when the model reformatted a quote that leaves it out, such as `02:30:00` from `2:30:00` where the cited text says `2:30:00 PM`. It is also `ungrounded` when AM or PM touches the time, as in `02:30:00PM`, which used to be a fuzzy match.
- 3ac84d5: A date-time that lost its AM, PM or offset is no longer accepted when the quote skips words or a line break before the time, such as `2026-01-05 2:30:00` for `Date: 2026-01-05 Time: 2:30:00 PM`. It is also `ungrounded` when the value was reformatted and AM or PM touches the time, as in `2026-01-05 2:30:00PM`.
- c7ed9bc: A `Z` at the end of a time is now read as UTC when the schema's format has an offset, as `format: date-time` does. Correct values such as `2026-01-05T02:30:00+00:00` from `2026-01-05T02:30:00Z` are now `verified`, and a value that lost its `Z` is `ungrounded`.
- ed58104: A number copied without its unit is now checked with the unit that follows it in the source, if the schema declares `quantity_magnitude` or `unit_conversion`. With metres as the target, 500 from `500 km` is now `ungrounded` instead of an exact match.
- 417073e: A value that stands word for word in the cited text no longer skips the conversion the schema declares. If the declared check contradicts it, given the model's quote that contains it, `finalValueAlignment` gives `ungrounded` and the lineage shows a contradicted transform step. Examples are `02:30:00` from `02:30:00 PM` with a 24-hour target, `500` from `500 km` with metres as the target, and the number `1.234` from `1.234` when the dot groups thousands. `alignFieldToSourceTexts` and `alignExtractionField` accept an optional `contradictedBy` for such a check.
- e0d5efc: A value of several words no longer counts as found when one of them is missing from the document. `Jan Novak` was a `match_fuzzy` for `Petr Novak`, and is now `ungrounded`. A value that was rewritten from an exact quote still counts as found, unless at least 85% of its words are in the document, not counting words of one letter.
- 4befeb9: A value of several words that is looked for in the whole document no longer counts as found when its words only stand far apart. `Jan Novak` was a match for a document with `Jan Svoboda` on the first page and `Petr Novak` on the last, and is now `ungrounded`. The words must share a passage of at most 1,000 characters plus four times the length of the value, unless the field cites all of their places. Without a citation, the same goes for the words of a quote, unless the value itself stands in the document word for word.
- Updated dependencies [8042475]
- Updated dependencies [b261f70]
- Updated dependencies [a10c208]
- Updated dependencies [a31e9d4]
- Updated dependencies [709ad76]
- Updated dependencies [2855d49]
- Updated dependencies [4663a71]
- Updated dependencies [a23ffb0]
- Updated dependencies [a4c71bc]
- Updated dependencies [6ebc158]
- Updated dependencies [df32464]
- Updated dependencies [404beea]
- Updated dependencies [c7ed9bc]
  - @openparser/lineage@1.0.42
  - @openparser/schema@1.0.42

## 1.0.41

### Patch Changes

- @openparser/lineage@1.0.41
  - @openparser/schema@1.0.41

## 1.0.40

### Minor Changes

- 00b6d0c: Extraction respects the fields you mark as required. A missing optional field can now be left out of the result without a repair attempt. Fields that allow `null` keep explicit nulls, including in nested objects and array items. Existing pipelines keep their saved required fields.

### Patch Changes

- 00b6d0c: Extraction with Claude models can fit more schemas that use shared definitions, tagged unions and nested nullable fields. OpenParser also rejects unresolved references and invalid patterns before calling a model.

  When an array contains invalid items, extraction and review validation now stop at the first invalid item. This keeps error reports small for long documents.

- @openparser/lineage@1.0.40
  - @openparser/schema@1.0.40

## 1.0.39

### Patch Changes

- Updated dependencies [e6afb61]
  - @openparser/lineage@1.0.39
  - @openparser/schema@1.0.39

## 1.0.38

### Patch Changes

- Updated dependencies [37e57d8]
  - @openparser/lineage@1.0.38
  - @openparser/schema@1.0.38

## 1.0.37

### Patch Changes

- @openparser/lineage@1.0.37
  - @openparser/schema@1.0.37

## 1.0.36

### Patch Changes

- @openparser/lineage@1.0.36
  - @openparser/schema@1.0.36

## 1.0.35

### Patch Changes

- @openparser/lineage@1.0.35
  - @openparser/schema@1.0.35

## 1.0.34

### Patch Changes

- @openparser/lineage@1.0.34
  - @openparser/schema@1.0.34

## 1.0.33

### Patch Changes

- @openparser/lineage@1.0.33
  - @openparser/schema@1.0.33

## 1.0.32

### Patch Changes

- 3aae34a: Mistral OCR documents now link every scored word to the block it belongs to, so word-level recognition confidence is available per paragraph, heading and table. Lineage for table cells without their own coordinates now records the page they were read from.
- @openparser/lineage@1.0.32
  - @openparser/schema@1.0.32

## 1.0.31

### Patch Changes

- @openparser/lineage@1.0.31
  - @openparser/schema@1.0.31

## 1.0.30

### Patch Changes

- @openparser/lineage@1.0.30
  - @openparser/schema@1.0.30

## 1.0.29

### Patch Changes

- Updated dependencies [6558280]
  - @openparser/lineage@1.0.29
  - @openparser/schema@1.0.29

## 1.0.28

### Patch Changes

- 8e68dcc: Extraction with Claude models now accepts schemas with many optional (nullable) fields. Previously such schemas were rejected by the model provider while the same schema worked on other models; failed provider requests now also record the provider's reason.
- @openparser/lineage@1.0.28
  - @openparser/schema@1.0.28

## 1.0.27

### Patch Changes

- db83c3f: Remove `transformSchemaForGroundingLeafWrapped`. It was a benchmark-only helper that runtime extraction never used.
- @openparser/lineage@1.0.27
  - @openparser/schema@1.0.27

## 1.0.26

### Patch Changes

- @openparser/lineage@1.0.26
  - @openparser/schema@1.0.26

## 1.0.25

### Patch Changes

- @openparser/lineage@1.0.25
  - @openparser/schema@1.0.25

## 1.0.24

### Patch Changes

- @openparser/lineage@1.0.24
  - @openparser/schema@1.0.24

## 1.0.23

### Patch Changes

- Updated dependencies [cdfc91d]
  - @openparser/lineage@1.0.23
  - @openparser/schema@1.0.23

## 1.0.22

### Patch Changes

- Updated dependencies [ab37b58]
  - @openparser/lineage@1.0.22
  - @openparser/schema@1.0.22

## 1.0.21

### Patch Changes

- @openparser/schema@1.0.21
- @openparser/lineage@1.0.21

## 1.0.20

### Patch Changes

- @openparser/schema@1.0.20
- @openparser/lineage@1.0.20

## 1.0.19

### Patch Changes

- @openparser/schema@1.0.19
- @openparser/lineage@1.0.19

## 1.0.18

### Patch Changes

- @openparser/schema@1.0.18
- @openparser/lineage@1.0.18

## 1.0.17

### Patch Changes

- @openparser/schema@1.0.17
- @openparser/lineage@1.0.17

## 1.0.16

### Patch Changes

- @openparser/schema@1.0.16
- @openparser/lineage@1.0.16

## 1.0.15

### Patch Changes

- @openparser/schema@1.0.15
- @openparser/lineage@1.0.15

## 1.0.14

### Patch Changes

- @openparser/schema@1.0.14
- @openparser/lineage@1.0.14

## 1.0.13

### Patch Changes

- @openparser/schema@1.0.13
- @openparser/lineage@1.0.13

## 1.0.12

### Patch Changes

- Updated dependencies [12cf02a]
- Updated dependencies [e9e1eeb]
  - @openparser/schema@1.0.12
  - @openparser/lineage@1.0.12

## 1.0.11

### Patch Changes

- @openparser/schema@1.0.11
- @openparser/lineage@1.0.11

## 1.0.10

### Patch Changes

- Updated dependencies [812c311]
  - @openparser/schema@1.0.10
  - @openparser/lineage@1.0.10

## 1.0.9

### Patch Changes

- @openparser/schema@1.0.9
- @openparser/lineage@1.0.9

## 1.0.8

### Patch Changes

- @openparser/schema@1.0.8
- @openparser/lineage@1.0.8

## 1.0.7

### Patch Changes

- 78ec70a: Ship the missing 1.0.6 version stamp for `@openparser/extract` so it matches the rest of the lockstep group.
  - @openparser/schema@1.0.7
  - @openparser/lineage@1.0.7

## 1.0.6

### Patch Changes

- @openparser/schema@1.0.6
- @openparser/lineage@1.0.6

## 1.0.5

### Minor Changes

- d46a558: Grounded extraction now ships as `@openparser/extract`, a runtime-neutral library that hosts run in-process. Hosts inject structured completion; the package owns schema preparation, the repair loop, validation, source-tagged rendering, citation resolution, and lineage production so Eigenpal and OpenParser extract the same way without the hosted extract service.

### Patch Changes

- Updated dependencies [d46a558]
  - @openparser/lineage@1.0.5
  - @openparser/schema@1.0.5

## 1.0.4

- Grounded extraction algorithm (`runGroundedExtraction`) with a structured-completion port.
