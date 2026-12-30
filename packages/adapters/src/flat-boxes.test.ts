import type { ParsedDocument } from '@openparser/schema';
import { describe, expect, test } from 'bun:test';
import { mapAwsTextractToParsedDocument } from './aws-textract';
import { mapAzureDocumentIntelligenceToParsedDocument } from './azure-document-intelligence';
import { mapGoogleDocumentAiToParsedDocument } from './google-document-ai';
import { mapMistralOcrResponseToParsedDocument } from './mistral';
import { mapLayoutResultsToParsedDocument } from './paddle';
import { boxOnPage } from './shared/box';

const documentId = 'doc';
const [width, height] = [1700, 2200];
type Box = [left: number, top: number, right: number, bottom: number];

/** The text "Dash" with one box, as each provider answers it. */
const answers: Record<string, (box: Box) => ParsedDocument> = {
  azure: ([left, top, right, bottom]) =>
    mapAzureDocumentIntelligenceToParsedDocument({
      documentId,
      pageCount: 1,
      analyzeResult: {
        content: 'Dash',
        pages: [
          {
            pageNumber: 1,
            width,
            height,
            unit: 'pixel',
            words: [
              {
                content: 'Dash',
                polygon: [left, top, right, top, right, bottom, left, bottom],
                span: { offset: 0, length: 4 },
              },
            ],
          },
        ],
      },
    } as never),
  google: ([left, top, right, bottom]) =>
    mapGoogleDocumentAiToParsedDocument({
      documentId,
      response: {
        processor_type: 'OCR_PROCESSOR',
        page_count: 1,
        document: {
          text: 'Dash',
          pages: [
            {
              dimension: { width, height, unit: 'pixels' },
              tokens: [
                {
                  layout: {
                    textAnchor: { textSegments: [{ endIndex: '4' }] },
                    boundingPoly: {
                      vertices: [
                        { x: left, y: top },
                        { x: right, y: top },
                        { x: right, y: bottom },
                        { x: left, y: bottom },
                      ],
                    },
                  },
                },
              ],
            },
          ],
        },
      },
    }),
  aws: ([left, top, right, bottom]) =>
    mapAwsTextractToParsedDocument({
      documentId,
      response: {
        page_count: 1,
        blocks: [
          {
            Id: 'word',
            BlockType: 'WORD',
            Text: 'Dash',
            Page: 1,
            Geometry: {
              BoundingBox: {
                Left: left / width,
                Top: top / height,
                Width: (right - left) / width,
                Height: (bottom - top) / height,
              },
            },
          },
        ],
      },
    } as never),
  mistral: ([left, top, right, bottom]) =>
    mapMistralOcrResponseToParsedDocument({
      documentId,
      expectedPages: 1,
      payload: {
        pages: [
          {
            markdown: 'Dash',
            dimensions: { width, height, dpi: 200 },
            blocks: [
              {
                type: 'text',
                content: 'Dash',
                top_left_x: left,
                top_left_y: top,
                bottom_right_x: right,
                bottom_right_y: bottom,
              },
            ],
          },
        ],
      },
    } as never),
  paddle: (box) =>
    mapLayoutResultsToParsedDocument({
      documentId,
      pages: [{ number: 1, width, height }],
      layoutResults: [
        {
          prunedResult: {
            parsing_res_list: [
              { block_id: 1, block_label: 'text', block_content: 'Dash', block_bbox: box },
            ],
          },
        },
      ],
    } as never),
};

describe.each(Object.keys(answers))('%s', (provider) => {
  test.each<[string, Box]>([
    ['without a height', [100, 700, 140, 700]],
    ['without a width', [800, 700, 800, 720]],
    ['at the end of the page', [width, height, width, height]],
    ['past the end of the page', [width + 5, height + 5, width + 40, height + 20]],
    ['before the page', [-40, -20, -5, -5]],
  ])('a box %s keeps the document and stays on the page', (_name, box) => {
    const parsed = answers[provider]!(box);
    expect(parsed.markdown).toContain('Dash');
    const page = parsed.pages[0]!;
    const boxes = parsed.elements.flatMap((element) =>
      element.locations.map((location) => location.bbox)
    );
    expect(boxes.length).toBeGreaterThan(0);
    for (const { left, top, right, bottom } of boxes) {
      expect(left).toBeGreaterThanOrEqual(0);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(right).toBeGreaterThan(left);
      expect(bottom).toBeGreaterThan(top);
      expect(right).toBeLessThanOrEqual(page.width);
      expect(bottom).toBeLessThanOrEqual(page.height);
    }
  });
});

test('a box keeps its place, whichever corners it is given by', () => {
  const place = (left: number, top: number, right: number, bottom: number) =>
    boxOnPage({ left, top, right, bottom }, 100, 200);
  const normal = { left: 20, top: 10, right: 80, bottom: 70 };
  expect(place(20, 10, 80, 70)).toEqual(normal);
  expect(place(80, 70, 20, 10)).toEqual(normal);
  expect(place(-5, 150, 40, 260)).toEqual({ left: 0, top: 150, right: 40, bottom: 200 });
  expect(place(50, 60, 50, 60)).toEqual({ left: 50, top: 60, right: 50.0001, bottom: 60.0002 });
});
