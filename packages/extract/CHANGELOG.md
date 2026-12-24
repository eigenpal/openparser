# @openparser/extract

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
