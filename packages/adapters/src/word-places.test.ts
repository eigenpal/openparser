import type { ParsedDocument } from '@openparser/schema';
import { expect, test } from 'bun:test';
import { mapAwsTextractToParsedDocument } from './aws-textract';
import { mapAzureDocumentIntelligenceToParsedDocument } from './azure-document-intelligence';
import { mapGoogleDocumentAiToParsedDocument } from './google-document-ai';
import { mapMistralOcrResponseToParsedDocument } from './mistral';
import { mapLayoutResultsToParsedDocument } from './paddle';

const documentId = 'doc';
const corners = [10, 10, 80, 10, 80, 30, 10, 30];

/** The word "Invoice" as each provider answers it. */
const answers: Record<string, () => ParsedDocument> = {
  azure: () =>
    mapAzureDocumentIntelligenceToParsedDocument({
      documentId,
      pageCount: 1,
      analyzeResult: {
        content: 'Invoice',
        pages: [
          {
            pageNumber: 1,
            width: 100,
            height: 100,
            unit: 'pixel',
            words: [
              {
                content: 'Invoice',
                polygon: corners,
                span: { offset: 0, length: 7 },
                confidence: 1,
              },
            ],
          },
        ],
      },
    } as never),
  aws: () =>
    mapAwsTextractToParsedDocument({
      documentId,
      response: {
        page_count: 1,
        blocks: [
          {
            Id: 'word',
            BlockType: 'WORD',
            Text: 'Invoice',
            Page: 1,
            Geometry: { BoundingBox: { Left: 0.1, Top: 0.1, Width: 0.7, Height: 0.2 } },
          },
        ],
      },
    } as never),
  google: () =>
    mapGoogleDocumentAiToParsedDocument({
      documentId,
      response: {
        processor_type: 'OCR_PROCESSOR',
        page_count: 1,
        document: {
          text: 'Invoice',
          pages: [
            {
              dimension: { width: 100, height: 100 },
              tokens: [
                {
                  layout: {
                    textAnchor: { textSegments: [{ endIndex: '7' }] },
                    boundingPoly: {
                      vertices: [
                        { x: 10, y: 10 },
                        { x: 80, y: 10 },
                        { x: 80, y: 30 },
                        { x: 10, y: 30 },
                      ],
                    },
                  },
                },
              ],
            },
          ],
        },
      },
    } as never),
  mistral: () =>
    mapMistralOcrResponseToParsedDocument({
      documentId,
      expectedPages: 1,
      payload: {
        pages: [
          {
            markdown: 'Invoice',
            dimensions: { width: 100, height: 100, dpi: 72 },
            confidence_scores: {
              word_confidence_scores: [{ text: 'Invoice', start_index: 0, confidence: 1 }],
            },
          },
        ],
      },
    } as never),
  paddle: () =>
    mapLayoutResultsToParsedDocument({
      documentId,
      pages: [{ number: 1, width: 100, height: 100 }],
      layoutResults: [
        {
          prunedResult: {
            parsing_res_list: [
              {
                block_id: 1,
                block_label: 'text',
                block_content: 'Invoice',
                block_bbox: [10, 10, 80, 30],
              },
            ],
          },
        },
      ],
    } as never),
};

// Who asks for the place of each word can use only some providers. Mistral scores each word without saying
// where it stands, and PaddleOCR-VL places whole blocks. The answers are written by hand in each API's format.
test.each([
  ['azure', true],
  ['aws', true],
  ['google', true],
  ['mistral', false],
  ['paddle', false],
])('%s: a place for each word is %p', (provider, placed) => {
  const { elements } = answers[provider]!();
  const texts = elements.filter((element) => element.kind === 'text');
  expect(texts.map((element) => element.text)).toContain('Invoice');
  expect(texts.some((element) => element.role === 'word' && element.locations?.length)).toBe(
    placed
  );
});
