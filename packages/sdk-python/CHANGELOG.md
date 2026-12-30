# openparser-sdk

## 1.0.42

No changes in this release.

## 1.0.41

### Patch Changes

- 3697446: Check a batch without downloading completed child results on every request. Use `openparser jobs get <id> --no-child-results` or `GET /jobs/{id}?include_child_results=false`. The TypeScript and Python SDKs also accept this option when fetching a job or waiting for it to finish. Status, progress and per-file errors remain available.

## 1.0.40

### Minor Changes

- 00b6d0c: `GET /models/ocr` now reports whether a model can return tables with rows and cells in `capabilities.tables`. The TypeScript and Python SDKs expose the same field. Older servers omit it, so treat a missing value as unknown.

### Patch Changes

- 00b6d0c: Large batches now keep every child summary available while limiting inline results to 16 MiB per page. If a succeeded child has no `result`, use its `job_id` to fetch the full result with `GET /jobs/{id}` for extraction or `GET /jobs/{id}/result` for parsing. When a file exceeds the selected model's size, image or page limits, the error identifies the affected `client_item_id`.
- 00b6d0c: The TypeScript and Python SDKs now wait up to 420 seconds by default for synchronous parse and extract calls. This gives the API time to return a job ID when processing exceeds its five-minute wait. Explicit timeouts still apply and other requests keep their 300-second default.

  When the API returns a job ID, `openparser parse sync` and `openparser extract sync` poll for up to five more minutes. If the job still needs time, the CLI prints its ID and the command to resume.

## 1.0.39

### Patch Changes

- e016aff: The OpenParser CLI and SDK READMEs now show the latest published versions and link directly to the packages, documentation, and license.

## 1.0.38

No changes in this release.

## 1.0.37

No changes in this release.

## 1.0.36

### Minor Changes

- 34e0789: GLM-OCR is retired: requests for `glm-ocr` fail with `422 unsupported_ocr_model` and the message "glm-ocr was retired on 2026-12-03. Use paddleocr-vl-1.6 or paddleocr-vl-1.8.", and the SDK types no longer list `glm-ocr`.

## 1.0.35

### Minor Changes

- f41d698: The SDK types now list PaddleOCR-VL 1.8 (`paddleocr-vl-1.8`), Baidu's newest open-weight document parser, at the same page price and with the same options as PaddleOCR-VL 1.6, which stays the default. The hosted API reports it as `unavailable` in `GET /models/ocr` until its GPU fleet is switched on.

## 1.0.34

No changes in this release.

## 1.0.33

No changes in this release.

## 1.0.32

No changes in this release.

## 1.0.31

No changes in this release.

## 1.0.30

### Patch Changes

- 1e34161: Export `DEFAULT_HOSTED_LLM_MODEL_ID` from the SDK hosted-model helpers (TypeScript and Python) and use it as the CLI's default extraction model.

## 1.0.29

No changes in this release.

## 1.0.28

### Patch Changes

- 9e38725: Extraction now allows one schema repair attempt by default. When `repair_attempts` is omitted on an extract request, a batch item or a new saved pipeline, a result that fails schema validation gets one more model attempt with the validation errors instead of failing right away. Send `repair_attempts: 0` to turn repair off; the maximum stays 2. Each repair is a separate model call billed at the model's token rates. The SDK and CLI documentation now state the default.

## 1.0.27

### Patch Changes

- db83c3f: Hide the duplicate `mistral-ocr-4` model from the OCR model list and the model summaries. It stays accepted in the SDK request types and `MistralOcr4Options` stays exported, both marked deprecated: use `mistral-ocr-4-1` and `MistralOcr41Options`. Requests that name `mistral-ocr-4` still run on Mistral OCR 4.1. The Python SDK's HTTP layer now builds its requests from the generated client; its import paths, method signatures and return values are unchanged, and the private `_http` attribute is replaced by the generated client's httpx client. The Python `TERMINAL_JOB_STATUSES` constant no longer lists `partial`, a status the API never returns.
- db83c3f: Add `client.jobs.waitFor(jobId)`, which polls a job until it succeeds, fails or is indeterminate.

## 1.0.26

No changes in this release.

## 1.0.25

### Patch Changes

- 3b54a3f: Add GLM-OCR as a hosted OCR model (`glm-ocr`). The layout converter can now name the provider that served a document, so GLM-OCR results report Z.ai in their provenance instead of Baidu.

## 1.0.24

### Patch Changes

- 5452849: GPU OCR handles large documents with more memory headroom and sends more of each document's text regions to recognition at once, so busy periods clear faster.

## 1.0.23

### Patch Changes

- c4b8375: GPU OCR recovers on its own when part of the layout pipeline fails: a task whose models stay unready for ten minutes now restarts and frees its GPU host for a healthy replacement.
- cdfc91d: Refresh integration and tooling dependencies for continued compatibility and maintenance.

## 1.0.22

## 1.0.21

## 1.0.20

## 1.0.19

## 1.0.18

## 1.0.17

## 1.0.16

### Patch Changes

- 43ed55f: GPU OCR runtimes now include image-processing security fixes.

## 1.0.15

### Patch Changes

- 4d28e50: Updated OCR runtime certificate bundles to exclude compromised certificate authorities.

## 1.0.14

### Patch Changes

- 7c5d565: The OCR gateway now runs on a supported Python runtime and includes image-processing security fixes.
- a5395aa: The Python SDK and OCR gateway now use an updated certificate trust store that excludes compromised certificate authorities, improving HTTPS connection security.

  The OCR gateway also includes HTTP client security fixes.

## 1.0.13

### Patch Changes

- 105f356: New extraction requests and pipelines default to GPT-6 Luna. SDK examples use current extraction models, and model recommendations exclude announced retirements.

## 1.0.12

## 1.0.11

### Patch Changes

- 3267908: Strengthened Python SDK generation security while preserving Python 3.10 compatibility.

## 1.0.10

## 1.0.9

## 1.0.8

## 1.0.7

## 1.0.6

### Patch Changes

- 1769389: Python SDK: installs now require `anyio` 4.14.2 or newer. Earlier versions encoded host names with IDNA 2003 when opening a TLS connection, so a crafted host name could be matched against the wrong certificate. The TypeScript SDK is unaffected.

## 1.0.5

## 1.0.4

## 1.0.3

### Patch Changes

- 57ccf0b: The TypeScript SDK now handles generated request parameters without exposing prototype-chain properties.

## 1.0.2

### Minor Changes

- e7bd767: Grounded extraction now makes every output field explainable. The extraction API can return a portable `lineage@1` derivation DAG connecting values to source text, page geometry, the closest recognition confidence supplied by the OCR model, and every operation that produced them. Downstream systems can append normalization, calculation, inference, and review activities without losing the original evidence.

  The new `@openparser/lineage` package provides runtime schemas, graph validation, traversal and builder helpers, and W3C PROV interoperability for using the same lineage protocol beyond document extraction. `fields()` and `fieldTrace()` return an output field, its confidence, and its supporting evidence directly, so per-field explanations do not require walking the graph.

  Lineage documents stay small enough to return with every extraction. Each field points back to the passage it came from and a single confidence for that passage, without repeating the word-by-word parse that already ships beside it. A typical multi-field result is now a few kilobytes per field, so full evidence arrives with the result rather than being dropped when it grows too large.

  `fields()` and `fieldTrace()` fill in the rest on demand — a field's display path, whether its confidence was reported or derived, and whether it is grounded — so consumers do not have to reconstruct those answers themselves. The document names the model behind each step and keeps the original evidence, not presentation strings.

  OpenParser Studio starts new Playground sessions with field grounding, so clicking a value immediately reveals where it came from. New review endpoints, SDK helpers, and `openparser jobs review` commands let teams confirm field values, or approve or reject a whole extraction, while preserving the original machine output and an attributed event history.

- e7bd767: A field's parse confidence now reflects the words that value was actually read from, instead of the worst word anywhere near it. When one sentence supplies two fields — a square footage and a street address, say — a street name the scanner struggled with used to drag the crisply scanned number down with it, and both fields reported the same low number. Each field is now scored on its own words, discounted a little when the surrounding text scanned poorly, so a value that reads cleanly reads as confident and reviewers can trust a low score to mean that particular value is worth a look.

  Lineage keeps both readings, because they answer different questions. A cited region still reports how that region scanned as a whole, and each field that quotes it reports how clearly _its_ wording came through — so two fields from the same sentence can have different confidence, and reviewers are not asked to treat them as one score.

  Pipelines that build their own lineage can apply the same per-field scoring instead of inventing a parallel rule.

- e7bd767: Extraction review now asks a reviewer for one thing: confirm what a field should say. If the value is right, confirming it signs it off; if it is wrong, correct it in the same box and confirming records the correction and the sign-off together. There is no longer a separate approve step to remember, and no way to end up with an approval that describes a value nobody agreed to — a sign-off always names the exact value it was given.

  Confirming keeps you on the field, so the confirmation you just made is there to read, and Previous and Next below it move through the queue in the order the field list shows — lowest confidence first — for working a run field by field without going back to the list between each one.

  Once a field is confirmed, the card that asked for the confirmation says so plainly: it turns green, carries a tick and the number of reviewers behind the value, and names whether the value was confirmed as it stood or corrected. Revisiting a field never leaves you hunting through its history to work out whether you already signed it off.

  Each confirmation survives a refresh, appears in the field's history next to what it changed, and names the person who made it and when. Several reviewers can confirm the same field and each is counted separately, so a team can require two people on anything below a confidence threshold before treating it as settled. A field shows how many reviewers stand behind its current value, and you are still asked for your own confirmation on a field a colleague has already confirmed. Confirming is not a one-way door: a reviewer can still take back an eligible confirmation.

  Reviewers can take back their own most recent confirmation on a field — and only that one. Withdrawing a signature from a value someone else also confirmed leaves that value standing; withdrawing one that introduced a value restores exactly what the field said before. Neither erases anything: the withdrawal is kept in the review trail. A confirmation cannot be taken back once another value has been built on top of it, and signing the run off freezes every field until the run is reopened.

  Confirmations apply to anything lineage can describe, not just output fields, so teams reviewing pages or extracted regions record sign-off the same way. A confirmation covers only what it names: confirming a field makes no claim about the region it was read from.

  `openparser jobs review-update` follows the same shape: `--confirm-json` takes the `{ path, value }` entries that used to go to `--changes-json`, and a value that differs from the current one corrects the field as it signs it off.

- e7bd767: Grounded extraction now records a short reason for every extracted field, explaining what in the source supports that value. Reviewers can see why the model produced each answer, not only where it came from. A reason belongs to the step that made the claim, so a field whose wording was reformatted explains the passage it read and the conversion it applied separately, each shown with the step it describes.
- e7bd767: When a model does not copy a value straight off the page — your schema asks for a date, the contract says "20 day of May 2025", the result is `2025-05-20` — extraction still records the wording that was actually read. That read is verified by locating it in the page and discarded when it cannot be found. What the model turned the wording into is a second step, which nothing can verify, because performing that conversion mechanically is the work the model was asked to do.

  Each step carries its own confidence, so a reviewer can see which half of the claim is solid. The read scores like any other verbatim match. The conversion carries the model's own reported score when the model gives one, and no score at all when it does not, because nothing measured it — a figure invented for it would be indistinguishable from the ones that mean something. What tells you a value was rewritten is the transform step being there, not a number chosen to look doubtful. One blended score would describe neither half: not that the read checked out, and not that the formatting rests on the model's word alone.

  The wording is looked for first in the regions the model cited for it, so a short value that happens to appear elsewhere in the document is not treated as exactly grounded in a passage it was never read from. That holds for the quote too: wording found only outside the regions a field cites is reported as a loose match rather than a verified read of them.

  A rewrite is recognised by the value differing from the verified wording, not by the value failing to resemble it. A currency amount rendered as a plain number, a name recased, a figure with its thousands separators dropped — these still resemble the text they came from, and each is now a read plus a conversion with its own account, where previously it was presented as a direct read and the model's explanation of the conversion was dropped.

  In practice a reformatted value is no longer uniformly doubtful. You can highlight the exact passage a date came from at full confidence and still route the conversion to a human, and a consumer that scores a field by the weakest step in its history now gets the read's score — a true statement about the wording on the page — with the unverifiable step declaring itself in the trace rather than dragging that number down by a fixed amount.

  The two steps are also explained separately. Extraction now asks the model for two accounts instead of one: why the quote it picked is the right passage, and — only when the value is not that quote as written — a bounded structured claim about how the quote became the value. Both appear in the grounding output, as `reason` and `transform_claim`, and a rewritten field's trace no longer explains a conversion in the step that merely read the page. Reviewers can accept the citation and question the formatting, which was previously one sentence covering both.

  A rewritten field's trace therefore has two steps in the graph and one request on the wire: the verified wording from the page, then a transform attributed to the same model call that did the extraction. Values that appear in the document as written are a single extraction.

- e7bd767: Signing a whole run off is now unmistakable and reversible. An approved run reads as approved at a glance — the card turns green and carries the decision — and a rejected one turns red, so nobody has to hunt through a field trace to find out where a run stands. The job list and each job's own page show the same verdict, so a reviewer can see which runs are settled and which still need someone before opening any of them.

  Job rows also stopped shouting the obvious. A finished job no longer wears a "succeeded" badge that looks just like an approval; instead the row's icon carries where the job is — spinning while it runs, waiting while it is queued — and a failure tints the whole row red. That leaves green and red on a job row meaning what a person decided, not a second copy of what the machine did.

  A sign-off is no longer a one-way door. The reviewer who approved or rejected a run can reopen it, which returns the run to pending and unfreezes its fields for another pass — useful when a correction arrives after sign-off, or when the wrong button was clicked. Only the reviewer who signed the run off can reopen it, so one person cannot quietly undo another's decision.

  Reopening hides nothing. Both the sign-off and the reopening stay in the review trail, attributed and timestamped, and the run's lineage reflects the decision that currently stands rather than every decision ever made. An auditor can still see that a run was approved on Tuesday, reopened on Wednesday, and rejected on Thursday.

  `POST /jobs/{id}/review/reopen` exposes this to API, SDK, and CLI callers, and both `GET /jobs` and `GET /jobs/{id}` now report `review_status`, omitting it entirely for jobs nobody has reviewed. `GET /jobs/{id}` also reports `completed_at`, so clients can measure processing time without later review activity changing it. `openparser jobs review-reopen` does the same from the command line.

  Reformatted values now carry confidence that says what was actually checked. OpenParser gives a transform full confidence only when a declared transform plan permits a versioned validator and that validator proves its narrow claim. Date/time formatting, exact decimal and unit conversions, quantity magnitudes, currency policies, aliases, and controlled text normalization can be checked without another model call. Otherwise the structured transform claim keeps the extraction model's coarse `low`, `medium`, or `high` assessment visibly reported and uncalibrated, and confidence stays unknown when nobody measured the rewrite.

- e7bd767: Extraction now copies each field from the document as written — wording, spelling, casing, and punctuation — instead of rewriting dates, addresses, names, or phrasing into a canonical form. Ask for a specific format in the field's schema type or description when you need one; otherwise apply formatting in your own downstream step. Keeping the source wording means you still have the document's actual text, and grounded review can check the value against that text instead of a silently rewritten string.
- e7bd767: A correction made during extraction review is now visible at a glance. The reviewed output is what the field list and the JSON view show, so a corrected field no longer displays the value the model first produced, and a small pencil beside its name says a person changed it — hover the pencil to read that edit without leaving the list. Confidence badges now take their colour from sign-off rather than from the score, so a confirmed field wears the same green a confident one does while still reporting what the extraction scored.

  Opening a corrected field shows the edit itself, character by character: the wording that was removed struck through in red, what replaced it in green. A single-letter fix in a street name is now as obvious as a rewritten sentence. When a value was replaced outright rather than touched up, the original and the correction are shown in full instead of an unreadable letter-by-letter comparison.

  Each field's trace reads as one story again. A confirmation appears as a single review step naming the person who made it and when, in place of two near-identical entries, and each step shows the change that step made — so a field corrected twice reports what each pass did rather than only where it ended up. Confirming a value without changing it is a review step too — it names the person and the time, and shows no value, because nothing about the value changed. So a field several people signed off on says who they were, and the value extraction originally produced stays on that field's Output step.

  Several corrections made by the same person in one sitting read as one step showing the net change, with the individual passes a click away, so settling on a value no longer buries the rest of the trace. A sitting that ends where it started reports no change at all.

  The confirmation a reviewer is about to make now reads as the last step in the field's story, in the same card style as the steps above it, and stays fixed to the bottom of the panel — so a field with a long history no longer pushes the only thing there is to do out of sight. Once you have confirmed a field, that card says so and offers to withdraw it, which is the one place withdrawal is offered rather than something repeated in the history above.

### Patch Changes

- e7bd767: The first stage of the pipeline is now called Parse everywhere it is named, replacing the mix of "OCR" and "parse" in labels, option descriptions, and lineage step names. Model names keep their own spelling, so a route such as Mistral OCR 4 still appears exactly as its vendor calls it. Option keys, request and response fields, and model ids are unchanged, so nothing needs updating in existing integrations.

## 1.0.1

### Minor Changes

- dc94fcc: `GET /models/ocr` now includes portable SVG logo data for every provider, allowing model pickers to use OpenParser-managed branding without bundling their own provider-logo map.

## 1.0.0

### Minor Changes

- 34c31bd: OpenParser's `openparser@1` response now uses one provider-neutral document graph for text, pages, tables, figures, formulas, key-values, geometry, confidence, and provenance. UTF-16 spans and canonical Markdown make responses predictable across providers, while the updated SDK types expose the complete graph directly.
- 34c31bd: `@openparser/schema` is now document-only: `openparser@1` graph types plus the generic raw OCR envelope. Hosted API request/job/catalog/extraction wire schemas moved out of the published package (private Eigenpal workspace surface). Install `@openparser/schema` for document validation; use the SDKs for the hosted HTTP API.

## 0.1.0

### Patch Changes

- fdf6bae: Fix binary downloads in the TypeScript SDK and CLI, detect upload media types in the CLI, preserve Python response fields such as `items`, and publish declarations that work in NodeNext projects.

## 0.0.4

### Patch Changes

- 63a2368: Align package descriptions and CLI help with the public guides, and organize the repository package table by use case.

## 0.0.3

### Patch Changes

- f241476: Rewrite the public repository and package guides with clearer setup instructions, examples, and contribution steps.

## 0.0.2

### Patch Changes

- f23f255: Make the OpenParser repository easier to navigate with direct links to the website, documentation, source directories, and published packages.

## 0.0.1

### Minor Changes

- 6483fb4: Initial public release of the OpenParser package suite.
  - `@openparser/schema` — openparser@1 wire schemas and shared types
  - `@openparser/adapters` — provider adapters for OCR backends
  - `@openparser/sdk` — TypeScript client generated from the public OpenAPI contract
  - `openparser-sdk` (PyPI) — Python client (`from openparser import OpenParserClient`)
  - `@openparser/cli` — command-line interface for parse, extract, jobs, and pipelines

  Lockstep version `0.1.0` (minor bump from the `0.0.0` source baseline) keeps the four npm packages and the Python distribution on one suite version.
