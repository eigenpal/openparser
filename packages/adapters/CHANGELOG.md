# @openparser/adapters

## 1.0.42

### Patch Changes

- 8d9c04b: With Azure Document Intelligence, a checkbox in a form or table is now shown as ☒ or ☐ beside its answer, such as "☐ Yes ☒ No", in the text elements, tables, form fields and Markdown. Before, the text was ":unselected: :selected: Yes No", so the answer could be read wrongly. Formulas and barcodes are now at their place in the text too.
- 04240f3: Add `createAzureContentReader`, which reads the content of an Azure paragraph, table cell or caption with its checkboxes, formulas and barcodes at their place.
- 6558571: With Azure Document Intelligence, text inside a figure is no longer missing from the document's Markdown. In the Markdown, the cells of a table no longer appear a second time as loose lines, and the table stands at its place on the page instead of at the end.
- 23bbcac: With the key-value option of Azure Document Intelligence on, the label and the answer of a form field are no longer repeated beside the field in the Markdown. The contents of a table are no longer repeated as fields either. Text stays in both places where a field has only a part of a paragraph. `contains` relations now say whether a field shows a paragraph, or a table or paragraph shows the field.
- f09e47f: OCR tables keep more of their text: a table that is cut off no longer loses its last row, a row without a closing tag is no longer merged with the next one, and "if < 5 kg or > 90 kg" is no longer shortened to "if 90 kg". Very large broken tables no longer block other work.
- 752a575: A word or block without a width or a height, or past the edge of its page, no longer fails the whole document with Mistral OCR, Azure Document Intelligence and Google Document AI.
- 066039b: With Google Document AI, checkboxes and radio buttons found with `selection_marks` are now in the text and the Markdown, as ☐ and ☑ beside their label. A row of boxes without clear labels is at the end of its page. Before, they were only in the list of elements, unless OCR had also read them as a character.
- d212b28: Mistral OCR client: the time limit and a cancellation also cover the body of the answer, and `MistralOcrError` carries the `Retry-After` of a busy answer.
- 9386933: Mistral OCR: text in round brackets after a square bracket, such as "[1](see annex", stays in the document's text unless it is a link. A missing closing bracket could remove whole paragraphs. Thousands of open brackets no longer make a page slow to read.
- 019fa4d: Mistral OCR: text between a "<" and a later ">" is no longer dropped, and underscores, asterisks and tildes that are part of the document stay in it.
- 5c3838f: Paddle client: PDFs sent in chunks keep hidden layers hidden. The new `@openparser/adapters/pdf-pages` entry has `appendPdfPages`, which copies pages between PDFs together with their layer settings.
- 6e5269d: Captions and notes that Mistral OCR or PaddleOCR return together with a table, such as "in thousands of EUR", are no longer missing from the document's Markdown and from what extraction reads.
- c5961ff: With AWS Textract, form fields, checkboxes, signatures and answers to queries are now in the document's Markdown and in extraction. Before, they were only in the list of elements. A label that ends with a colon or a question mark no longer gets a second colon. The box of a value from a form field covers the label and the value. A document that is cut to a size limit stays valid when it has tables, form fields or page images.
- 419e3e3: With AWS Textract, a table is no longer a run of loose words in the document's Markdown and in extraction: it is a table with rows and cells, at its place on the page. Lines around the table, such as a unit or a source note, stay.
- @openparser/schema@1.0.42

## 1.0.41

### Patch Changes

- @openparser/schema@1.0.41

## 1.0.40

### Minor Changes

- 00b6d0c: Google Enterprise Document OCR (`google-docai-ocr`) now accepts PDFs of up to 30 pages. The limit stays at 15 pages when you request `symbols`. OpenParser checks page counts and the 40 MB file limit at submission. You can look up these limits with `GET /models/ocr`.

### Patch Changes

- 00b6d0c: OpenParser converts long Azure Document Intelligence, AWS Textract and Mistral OCR documents faster. It also reuses tables that span multiple pages when rendering Markdown.
- 00b6d0c: Azure Document Intelligence now reports invalid page ranges and locales when you submit a request. The `422 unsupported_ocr_option` error names the option to fix. You can still rename a saved pipeline that has an invalid option.
- 00b6d0c: OpenParser checks Google Document AI and Amazon Textract results against the number of pages in the submitted document. If pages are missing or duplicated, the job stops before extraction or page charges. The Textract client also checks every response during pagination, including failures after the first response.
- 00b6d0c: Converting Google Document AI Layout Parser output no longer drops nested content. Paragraphs inside a section and multi-paragraph table cells now keep their text, and each nested block appears as its own element that renders in the markdown after its heading.
- 00b6d0c: PaddleOCR results now identify inline and display formulas, figure captions, visual footnotes and images in headers and footers. When PaddleOCR omits raster dimensions, the HTTP client reports fallback PDF dimensions in points.
- 00b6d0c: If Google Document AI finds no readable pages, OpenParser now returns `document_rejected` and explains that the file may be empty or damaged. The Google adapter exposes `inputRejected` and preserves the provider’s reason in `providerCode`.
- @openparser/schema@1.0.40

## 1.0.39

### Patch Changes

- @openparser/schema@1.0.39

## 1.0.38

### Patch Changes

- @openparser/schema@1.0.38

## 1.0.37

### Patch Changes

- aa2bd8d: Dense pages parse much faster with the self-hosted PaddleOCR models. One hard-to-read region no longer holds up the rest of its page, and a page range that runs too long is retried page by page straight away, so a single difficult page can no longer delay a whole document by hours.
- @openparser/schema@1.0.37

## 1.0.36

### Patch Changes

- @openparser/schema@1.0.36

## 1.0.35

### Patch Changes

- @openparser/schema@1.0.35

## 1.0.34

### Patch Changes

- b2cf882: Azure Document Intelligence: send each document on a fresh connection, so a pooled connection that Azure already closed no longer fails the upload and leaves the job indeterminate.
- @openparser/schema@1.0.34

## 1.0.33

### Patch Changes

- 57c9f93: Azure Document Intelligence: keep polling when a single poll request times out or drops its connection, instead of ending the job as indeterminate. This also covers a connection that drops while the poll response is being read. The job is reported indeterminate only after three poll failures in a row.
- @openparser/schema@1.0.33

## 1.0.32

### Patch Changes

- 3aae34a: Mistral OCR documents now link every scored word to the block it belongs to, so word-level recognition confidence is available per paragraph, heading and table. Lineage for table cells without their own coordinates now records the page they were read from.
- @openparser/schema@1.0.32

## 1.0.31

### Patch Changes

- 9698734: Update third-party dependencies to their latest minor and patch releases.
- @openparser/schema@1.0.31

## 1.0.30

### Patch Changes

- @openparser/schema@1.0.30

## 1.0.29

### Patch Changes

- 6558280: Update third-party dependencies to their latest minor and patch releases.
- @openparser/schema@1.0.29

## 1.0.28

### Patch Changes

- @openparser/schema@1.0.28

## 1.0.27

### Patch Changes

- db83c3f: The Paddle HPS client now keeps the error an injected fetch already classified, such as an availability error, instead of rewrapping it as a timeout.
- @openparser/schema@1.0.27

## 1.0.26

### Patch Changes

- 8c2d87f: Use the current Mistral OCR 4.1 native model ID in the client example and API documentation.
- @openparser/schema@1.0.26

## 1.0.25

### Patch Changes

- f84ad10: A 504 that a gateway marks with `x-openparser-deadline-exceeded: 1` now splits the PDF page range and retries the smaller ranges, the same as the client's own chunk timeout. A plain 504 is unchanged. The header is exported as `HPS_DEADLINE_HEADER`.
- 3b54a3f: Add GLM-OCR as a hosted OCR model (`glm-ocr`). The layout converter can now name the provider that served a document, so GLM-OCR results report Z.ai in their provenance instead of Baidu.
- @openparser/schema@1.0.25

## 1.0.24

### Patch Changes

- @openparser/schema@1.0.24

## 1.0.23

### Patch Changes

- cdfc91d: Refresh integration and tooling dependencies for continued compatibility and maintenance.
- @openparser/schema@1.0.23

## 1.0.22

### Patch Changes

- @openparser/schema@1.0.22

## 1.0.21

### Patch Changes

- f62ff57: `tryBorrowRequestSlot` on the Paddle HPS client may now return a promise, so a caller can check fresh state before lending a GPU slot to an extra PDF chunk lane.
  - @openparser/schema@1.0.21

## 1.0.20

### Patch Changes

- f0f1532: The Paddle HPS client can send several PDF chunks of one document at once: set `pdfChunkConcurrency` and pass `tryBorrowRequestSlot`, which returns a lease on a free GPU slot (`HpsRequestSlotLease`) or null. Lanes past the first run only while a slot is lent; results still merge in page order, and the first failing chunk stops new chunks while those in flight finish.
  - @openparser/schema@1.0.20

## 1.0.19

### Patch Changes

- e2bfcd1: The Paddle HPS client accepts an `onRequestComplete` callback that receives `HpsRequestStats` for every physical GPU request (page range, pages, layout regions, request bytes and time, PDF preparation time), and exports `countLayoutRegions`.
  - @openparser/schema@1.0.19

## 1.0.18

### Patch Changes

- ade68bf: Azure Document Intelligence errors now carry Azure's HTTP status, its most specific error code (for example `InvalidContentDimensions`) and whether Azure rejected the document itself. `AZURE_DI_MAX_IMAGE_SIDE_PX` exports Azure's 10,000 px image limit, and `coordinateScale` on a parse maps page sizes and polygons back to the original image when you send Azure a shrunk copy.
- 496a748: Azure Document Intelligence and Mistral OCR now map a blank page to an empty document with `text` and `markdown` set to `""` instead of throwing, so a blank upload succeeds instead of ending indeterminate.
- 496a748: `MistralOcrError` now carries the HTTP `status` and Mistral's error code as `providerCode`, and its message includes the status. `AwsTextractError` has an `inputRejected` flag, set for `BadDocumentException`, `DocumentTooLargeException` and `UnsupportedDocumentException`.
  - @openparser/schema@1.0.18

## 1.0.17

### Patch Changes

- e3a544d: Tables whose cell spans overlap, which model-generated table HTML sometimes produces, no longer fail the whole parse. Each cell's `rowspan`/`colspan` is fitted to the free grid cells, `rowspan` stops at the last row, and `colspan` is capped at HTML's limit.
  - @openparser/schema@1.0.17

## 1.0.16

### Patch Changes

- @openparser/schema@1.0.16

## 1.0.15

### Patch Changes

- @openparser/schema@1.0.15

## 1.0.14

### Patch Changes

- @openparser/schema@1.0.14

## 1.0.13

### Patch Changes

- @openparser/schema@1.0.13

## 1.0.12

### Patch Changes

- Updated dependencies [12cf02a]
- Updated dependencies [e9e1eeb]
  - @openparser/schema@1.0.12

## 1.0.11

### Patch Changes

- @openparser/schema@1.0.11

## 1.0.10

### Patch Changes

- 812c311: Apply security updates to document validation and processing dependencies.
- Updated dependencies [812c311]
  - @openparser/schema@1.0.10

## 1.0.9

### Patch Changes

- @openparser/schema@1.0.9

## 1.0.8

### Patch Changes

- 8662f3c: PDF layout parsing now keeps detected charts available as figures for cropping and captioning, while still exposing any extracted chart data tables for table consumers.
  - @openparser/schema@1.0.8

## 1.0.7

### Patch Changes

- @openparser/schema@1.0.7

## 1.0.6

### Patch Changes

- @openparser/schema@1.0.6

## 1.0.5

### Patch Changes

- @openparser/schema@1.0.5

## 1.0.4

### Patch Changes

- e0c01f7: PaddleOCR-VL adapters can connect directly to HPS processing endpoints, including bounded PDF parsing, timeout recovery, and canonical OpenParser output.
  - @openparser/schema@1.0.4

## 1.0.3

### Patch Changes

- @openparser/schema@1.0.3

## 1.0.2

### Minor Changes

- e7bd767: Grounded extraction now makes every output field explainable. The extraction API can return a portable `lineage@1` derivation DAG connecting values to source text, page geometry, the closest recognition confidence supplied by the OCR model, and every operation that produced them. Downstream systems can append normalization, calculation, inference, and review activities without losing the original evidence.

  The new `@openparser/lineage` package provides runtime schemas, graph validation, traversal and builder helpers, and W3C PROV interoperability for using the same lineage protocol beyond document extraction. `fields()` and `fieldTrace()` return an output field, its confidence, and its supporting evidence directly, so per-field explanations do not require walking the graph.

  Lineage documents stay small enough to return with every extraction. Each field points back to the passage it came from and a single confidence for that passage, without repeating the word-by-word parse that already ships beside it. A typical multi-field result is now a few kilobytes per field, so full evidence arrives with the result rather than being dropped when it grows too large.

  `fields()` and `fieldTrace()` fill in the rest on demand — a field's display path, whether its confidence was reported or derived, and whether it is grounded — so consumers do not have to reconstruct those answers themselves. The document names the model behind each step and keeps the original evidence, not presentation strings.

  OpenParser Studio starts new Playground sessions with field grounding, so clicking a value immediately reveals where it came from. New review endpoints, SDK helpers, and `openparser jobs review` commands let teams confirm field values, or approve or reject a whole extraction, while preserving the original machine output and an attributed event history.

### Patch Changes

- @openparser/schema@1.0.2

## 1.0.1

### Patch Changes

- @openparser/schema@1.0.1

## 1.0.0

### Minor Changes

- 34c31bd: `@openparser/adapters` now ships production clients and canonical `openparser@1` converters for PaddleOCR, Mistral OCR, Azure Document Intelligence, Google Document AI, and AWS Textract. Applications can switch OCR providers while retaining the same document graph, text-span, geometry, table, asset, and confidence semantics.
- 34c31bd: `@openparser/schema` is now document-only: `openparser@1` graph types plus the generic raw OCR envelope. Hosted API request/job/catalog/extraction wire schemas moved out of the published package (private Eigenpal workspace surface). Install `@openparser/schema` for document validation; use the SDKs for the hosted HTTP API.

### Patch Changes

- Updated dependencies [34c31bd]
- Updated dependencies [34c31bd]
  - @openparser/schema@1.0.0

## 0.1.0

### Patch Changes

- fdf6bae: Fix binary downloads in the TypeScript SDK and CLI, detect upload media types in the CLI, preserve Python response fields such as `items`, and publish declarations that work in NodeNext projects.
- Updated dependencies [fdf6bae]
  - @openparser/schema@0.1.0

## 0.0.4

### Patch Changes

- 63a2368: Align package descriptions and CLI help with the public guides, and organize the repository package table by use case.
- Updated dependencies [63a2368]
  - @openparser/schema@0.0.4

## 0.0.3

### Patch Changes

- f241476: Rewrite the public repository and package guides with clearer setup instructions, examples, and contribution steps.
- Updated dependencies [f241476]
  - @openparser/schema@0.0.4

## 0.0.2

### Patch Changes

- f23f255: Make the OpenParser repository easier to navigate with direct links to the website, documentation, source directories, and published packages.
- Updated dependencies [f23f255]
  - @openparser/schema@0.0.3

## 0.0.1

### Minor Changes

- 6483fb4: Initial public release of the OpenParser package suite.
  - `@openparser/schema` — openparser@1 wire schemas and shared types
  - `@openparser/adapters` — provider adapters for OCR backends
  - `@openparser/sdk` — TypeScript client generated from the public OpenAPI contract
  - `openparser-sdk` (PyPI) — Python client (`from openparser import OpenParserClient`)
  - `@openparser/cli` — command-line interface for parse, extract, jobs, and pipelines

  Lockstep version `0.1.0` (minor bump from the `0.0.0` source baseline) keeps the four npm packages and the Python distribution on one suite version.

### Patch Changes

- Updated dependencies [6483fb4]
  - @openparser/schema@0.1.0
