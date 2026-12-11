import { describe, it, expect, vi, beforeEach } from 'vitest';

// The parsing libraries are faked so the project's own chunking code runs on controlled text.
const mammothMock = vi.hoisted(() => ({ extractRawText: vi.fn() }));
vi.mock('mammoth', () => ({ default: mammothMock }));

const pdfState = vi.hoisted(() => ({
  pages: [] as { num: number; text: string }[],
  destroy: vi.fn(),
}));
vi.mock('pdf-parse', () => ({
  PDFParse: class {
    static setWorker() {}
    async getText() {
      return { pages: pdfState.pages };
    }
    async destroy() {
      pdfState.destroy();
    }
  },
}));

import { extractAndChunkDocx } from '@/lib/docx-parser';
import { extractAndChunk } from '@/lib/pdf-parser';

// A sentence of roughly 130 characters, so about three fit in one 500-character chunk.
const sentence = (n: number) => `Rule number ${n} says employees must follow this policy ${'x'.repeat(70)}`;
const textOf = (count: number) =>
  Array.from({ length: count }, (_, i) => sentence(i + 1)).join('. ') + '.';

describe('DOCX chunking', () => {
  beforeEach(() => mammothMock.extractRawText.mockReset());

  const chunkText = async (text: string) => {
    mammothMock.extractRawText.mockResolvedValue({ value: text });
    return extractAndChunkDocx(Buffer.from(''), 'Policy.docx');
  };

  it('returns no chunks for empty text', async () => {
    expect(await chunkText('')).toEqual([]);
    expect(await chunkText('   ')).toEqual([]);
  });

  it('keeps short text in a single chunk with the expected id and metadata', async () => {
    const chunks = await chunkText('Employees get 20 days of leave. Leave resets each year.');
    expect(chunks).toHaveLength(1);
    expect(chunks[0].id).toBe('Policy.docx-page1-chunk0');
    expect(chunks[0].metadata).toEqual({ filename: 'Policy.docx', pageNumber: 1, chunkIndex: 0 });
  });

  it('splits long text into chunks of at most 500 characters', async () => {
    const chunks = await chunkText(textOf(20));
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(500);
  });

  it('starts each chunk with the last sentence of the previous one (overlap)', async () => {
    const chunks = await chunkText(textOf(20));
    for (let i = 1; i < chunks.length; i++) {
      const previousSentences = chunks[i - 1].text.split('. ');
      const lastOfPrevious = previousSentences[previousSentences.length - 1];
      expect(chunks[i].text.startsWith(lastOfPrevious)).toBe(true);
    }
  });

  it('never loses a sentence', async () => {
    const chunks = await chunkText(textOf(20));
    const all = chunks.map((c) => c.text).join(' ');
    for (let n = 1; n <= 20; n++) expect(all).toContain(`Rule number ${n} says`);
  });

  it('numbers chunks in order and gives unique ids', async () => {
    const chunks = await chunkText(textOf(20));
    expect(chunks.map((c) => c.metadata.chunkIndex)).toEqual(chunks.map((_, i) => i));
    expect(new Set(chunks.map((c) => c.id)).size).toBe(chunks.length);
  });

  it('also splits on line breaks', async () => {
    const chunks = await chunkText('First paragraph\n\nSecond paragraph');
    expect(chunks).toHaveLength(1);
    expect(chunks[0].text).toBe('First paragraph. Second paragraph');
  });

  // Known limitation: DOCX has no real pages, so the page is estimated as 3 chunks per page.
  it('estimates the page number as 3 chunks per page', async () => {
    const chunks = await chunkText(textOf(40));
    expect(chunks.length).toBeGreaterThan(6);
    expect(chunks[0].metadata.pageNumber).toBe(1);
    expect(chunks[2].metadata.pageNumber).toBe(1);
    expect(chunks[3].metadata.pageNumber).toBe(2);
    expect(chunks[6].metadata.pageNumber).toBe(3);
  });

  // Known limitation: there is no hard cap, so one very long "sentence" becomes one oversized chunk.
  it('keeps a single over-long sentence as one oversized chunk', async () => {
    const chunks = await chunkText('y'.repeat(800));
    expect(chunks).toHaveLength(1);
    expect(chunks[0].text.length).toBe(800);
  });
});

describe('PDF chunking', () => {
  beforeEach(() => {
    pdfState.pages = [];
    pdfState.destroy.mockReset();
  });

  const chunkPages = (pages: { num: number; text: string }[]) => {
    pdfState.pages = pages;
    return extractAndChunk(Buffer.from(''), 'Handbook.pdf');
  };

  it('uses the real page number of each chunk', async () => {
    const chunks = await chunkPages([
      { num: 1, text: 'Page one text.' },
      { num: 2, text: 'Page two text.' },
    ]);
    expect(chunks.map((c) => c.metadata.pageNumber)).toEqual([1, 2]);
    expect(chunks.map((c) => c.id)).toEqual(['Handbook.pdf-page1-chunk0', 'Handbook.pdf-page2-chunk0']);
  });

  it('never mixes text from different pages in one chunk', async () => {
    const chunks = await chunkPages([
      { num: 1, text: 'Alpha rule applies here.' },
      { num: 2, text: 'Beta rule applies here.' },
    ]);
    expect(chunks).toHaveLength(2);
    expect(chunks[0].text).not.toContain('Beta');
    expect(chunks[1].text).not.toContain('Alpha');
  });

  it('restarts chunkIndex on every page and keeps ids unique', async () => {
    const chunks = await chunkPages([
      { num: 1, text: textOf(10) },
      { num: 2, text: textOf(10) },
    ]);
    const pageTwo = chunks.filter((c) => c.metadata.pageNumber === 2);
    expect(pageTwo[0].metadata.chunkIndex).toBe(0);
    expect(new Set(chunks.map((c) => c.id)).size).toBe(chunks.length);
  });

  it('splits a long page into chunks of at most 500 characters with overlap', async () => {
    const chunks = await chunkPages([{ num: 1, text: textOf(20) }]);
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(500);
    for (let i = 1; i < chunks.length; i++) {
      const previousSentences = chunks[i - 1].text.split('. ');
      expect(chunks[i].text.startsWith(previousSentences[previousSentences.length - 1])).toBe(true);
    }
  });

  it('skips pages with no text', async () => {
    const chunks = await chunkPages([
      { num: 1, text: '' },
      { num: 2, text: 'Only this page has text.' },
    ]);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].metadata.pageNumber).toBe(2);
  });

  // Known limitation: scanned PDFs have no text layer and there is no OCR, so nothing is indexed.
  it('returns no chunks for a document without extractable text', async () => {
    expect(await chunkPages([{ num: 1, text: '' }])).toEqual([]);
  });

  it('always releases the parser', async () => {
    await chunkPages([{ num: 1, text: 'Some text.' }]);
    expect(pdfState.destroy).toHaveBeenCalledOnce();
  });
});
