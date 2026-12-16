import type { JsonValue } from './common';
import type { ConfidenceAssertion, ConfidenceKind } from './confidence';
import type { LineageDocument } from './document';
import { dottedPathFromPointer } from './dotted-path';
import type { Entity } from './entity';
import { createAncestorLookup, entityAncestors } from './traverse';

export {
  decodeDottedPathSegment,
  dottedPathFromPointer,
  encodeDottedPathSegment,
  parseDottedPathSegments,
  pointerFromDottedPath,
} from './dotted-path';

/** How a field's confidence came about, or that none was asserted at all. */
export type ConfidenceOrigin = ConfidenceKind | 'not_reported';

export type LineageField = {
  id: string;
  pointer: string;
  /** Dotted UI rendering of `pointer`; bijective with {@link dottedPathFromPointer}. */
  dottedPath: string;
  value: JsonValue | undefined;
  confidence: ConfidenceAssertion | undefined;
  confidenceOrigin: ConfidenceOrigin;
  entity: Entity;
};

export type LineageFieldTrace = {
  field: LineageField;
  evidence: Array<{ id: string; entity: Entity }>;
  activities: string[];
};

/** RFC 6901 pointer for an output entity. `path` is the only field locator. */
function fieldPointer(entity: Entity): string {
  return entity.path ?? '';
}

/** Most relevant confidence assertion: extraction-scoped, else the first. */
function fieldConfidence(entity: Entity): ConfidenceAssertion | undefined {
  const assertions = entity.confidence;
  if (!assertions || assertions.length === 0) return undefined;
  return assertions.find((assertion) => assertion.scope === 'extraction') ?? assertions[0];
}

type FieldEntry = { id: string; entity: Entity };

function outputByPointer(doc: LineageDocument, pointer: string): FieldEntry | undefined {
  for (const id of doc.outputs ?? []) {
    const entity = doc.entities[id];
    if (entity?.path === pointer) return { id, entity };
  }
  return undefined;
}

function preferredFallback(
  current: FieldEntry | undefined,
  id: string,
  entity: Entity
): FieldEntry {
  if (!current) return { id, entity };
  const decision = entity.kind === 'decision';
  const wins = decision !== (current.entity.kind === 'decision') ? decision : id < current.id;
  return wins ? { id, entity } : current;
}

/** Lookups for a single document snapshot. Rebuild after edits or a change to outputs. */
export type LineageIndex = {
  document: LineageDocument;
  fieldByPointer: ReadonlyMap<string, FieldEntry>;
  derivationByOutput: ReadonlyMap<string, LineageDocument['derivations'][number]>;
  parentByMember: ReadonlyMap<string, string>;
  membersByParent: ReadonlyMap<string, readonly string[]>;
  /** Like fieldTrace, only traces fields listed in outputs. */
  trace(pointer: string): LineageFieldTrace | undefined;
};

/** Resolve many fields with the same precedence as fieldEntityByPointer in one pass. */
export function createLineageIndex(document: LineageDocument): LineageIndex {
  const fieldByPointer = new Map<string, FieldEntry>();
  for (const [id, entity] of Object.entries(document.entities)) {
    if (entity.path === undefined) continue;
    fieldByPointer.set(entity.path, preferredFallback(fieldByPointer.get(entity.path), id, entity));
  }
  // Outputs supersede fallbacks. Walking backwards gives the first output priority.
  const outputs = document.outputs ?? [];
  for (let i = outputs.length - 1; i >= 0; i--) {
    const id = outputs[i]!;
    const entity = document.entities[id];
    if (entity?.path !== undefined) fieldByPointer.set(entity.path, { id, entity });
  }
  const derivationByOutput = new Map<string, LineageDocument['derivations'][number]>();
  for (const d of document.derivations) {
    if (!derivationByOutput.has(d.output)) derivationByOutput.set(d.output, d);
  }
  const parentByMember = new Map<string, string>();
  const membersByParent = new Map<string, string[]>();
  for (const { type, source, target } of document.relations ?? []) {
    if (type !== 'member_of') continue;
    if (!parentByMember.has(source)) parentByMember.set(source, target);
    const members = membersByParent.get(target);
    if (members) members.push(source);
    else membersByParent.set(target, [source]);
  }
  // Only callers tracing the full ancestry need the reverse graph. Other views
  // use the first derivation above and stop at the nearest evidence.
  let tracer: ReturnType<typeof createOutputTracer> | undefined;
  return {
    document,
    fieldByPointer,
    derivationByOutput,
    parentByMember,
    membersByParent,
    trace(pointer) {
      tracer ??= createOutputTracer(document);
      return tracer(pointer, fieldByPointer.get(pointer));
    },
  };
}

/**
 * The entity holding a field's current value at `pointer`.
 *
 * Precedence is explicit and does not use `Object.entries` insertion order:
 * 1. An entity at that path listed in `doc.outputs` — after review, `outputs`
 *    is the current field set (plus a root snapshot / completion decision,
 *    which do not share field paths). If several outputs match, the earliest
 *    in `doc.outputs` wins.
 * 2. Otherwise a `kind: 'decision'` entity at that path (the producer-settled
 *    value on documents that never went through review). If several decisions
 *    match, the lexicographically smallest id wins.
 * 3. Otherwise the lexicographically smallest id among remaining matches.
 *
 * Use `createLineageIndex(doc).fieldByPointer` to resolve multiple pointers.
 * Entity ids themselves are not a stable contract.
 */
export function fieldEntityByPointer(
  doc: LineageDocument,
  pointer: string
): { id: string; entity: Entity } | undefined {
  const output = outputByPointer(doc, pointer);
  if (output) return output;
  let best: FieldEntry | undefined;
  for (const [id, entity] of Object.entries(doc.entities)) {
    if (entity.path === pointer) best = preferredFallback(best, id, entity);
  }
  return best;
}

function toField(id: string, entity: Entity): LineageField {
  const pointer = fieldPointer(entity);
  const confidence = fieldConfidence(entity);
  return {
    id,
    pointer,
    dottedPath: dottedPathFromPointer(pointer),
    value: entity.value,
    confidence,
    confidenceOrigin: confidence ? confidence.kind : 'not_reported',
    entity,
  };
}

/** Output field entities as fields, in `doc.outputs` order.
 *
 * Whole-document snapshots (`path === ''`) and other pathless outputs are
 * omitted — they are the whole result (or a run-level decision), not a field.
 */
export function fields(doc: LineageDocument): LineageField[] {
  const result: LineageField[] = [];
  for (const id of doc.outputs) {
    const entity = doc.entities[id];
    if (!entity) continue;
    if (fieldPointer(entity) === '') continue;
    result.push(toField(id, entity));
  }
  return result;
}

/**
 * Trace a field by JSON Pointer, including upstream evidence and activities.
 *
 * Whether that evidence is *sufficient* is a question for whoever produced the
 * document, since it turns on their own attributes; see the OpenParser profile
 * for one answer.
 */
export function fieldTrace(doc: LineageDocument, pointer: string): LineageFieldTrace | undefined {
  if (!pointer) return undefined;
  const output = outputByPointer(doc, pointer);
  if (!output) return undefined;
  const field = toField(output.id, output.entity);

  const ancestorIds = entityAncestors(doc, field.id);
  const relevant = new Set([field.id, ...ancestorIds]);
  const activities = doc.derivations.filter((d) => relevant.has(d.output)).map((d) => d.activity);
  return traceResult(doc, field, ancestorIds, activities);
}

function createOutputTracer(doc: LineageDocument) {
  const outputs = new Set(doc.outputs);
  const ancestors = createAncestorLookup(doc);
  const activitiesByOutput = new Map<string, string[]>();
  for (const { output, activity } of doc.derivations) {
    const activities = activitiesByOutput.get(output);
    if (activities) activities.push(activity);
    else activitiesByOutput.set(output, [activity]);
  }
  return (pointer: string, entry: FieldEntry | undefined) => {
    if (!pointer || !entry || !outputs.has(entry.id)) return undefined;
    const ancestorIds = ancestors(entry.id);
    const activities = [entry.id, ...ancestorIds].flatMap((id) => activitiesByOutput.get(id) ?? []);
    return traceResult(doc, toField(entry.id, entry.entity), ancestorIds, activities);
  };
}

function traceResult(
  doc: LineageDocument,
  field: LineageField,
  ancestorIds: string[],
  activityIds: string[]
): LineageFieldTrace {
  const evidence = ancestorIds
    .filter((id) => {
      const entity = doc.entities[id];
      return entity?.kind === 'collection' || entity?.kind === 'evidence';
    })
    .sort()
    .map((id) => ({ id, entity: doc.entities[id]! }));

  return { field, evidence, activities: [...new Set(activityIds)].sort() };
}
