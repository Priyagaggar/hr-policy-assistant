import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ embedContent: vi.fn() }));
vi.mock('@/lib/gemini', () => ({
  ai: { models: { embedContent: mocks.embedContent } },
  EMBEDDING_MODEL: 'test-embedding-model',
}));

import { embedBatch, embedText } from '@/lib/embeddings';

// The fake returns one vector per input text, containing that text's number, so order can be checked.
const echoEmbeddings = ({ contents }: { contents: string | string[] }) => {
  const texts = Array.isArray(contents) ? contents : [contents];
  return Promise.resolve({ embeddings: texts.map((t) => ({ values: [Number(t.replace('text-', ''))] })) });
};

beforeEach(() => {
  mocks.embedContent.mockReset();
  mocks.embedContent.mockImplementation(echoEmbeddings);
});

describe('embedBatch', () => {
  it('sends texts to Gemini in groups of 50 and keeps the original order', async () => {
    const texts = Array.from({ length: 120 }, (_, i) => `text-${i}`);
    const result = await embedBatch(texts);

    expect(mocks.embedContent.mock.calls.map((c) => c[0].contents.length)).toEqual([50, 50, 20]);
    expect(result).toHaveLength(120);
    expect(result.map((v) => v[0])).toEqual(texts.map((_, i) => i));
  });

  it('asks for 768-dimension document embeddings', async () => {
    await embedBatch(['text-0']);
    expect(mocks.embedContent).toHaveBeenCalledWith({
      model: 'test-embedding-model',
      contents: ['text-0'],
      config: { taskType: 'RETRIEVAL_DOCUMENT', outputDimensionality: 768 },
    });
  });

  it('makes no request for an empty list', async () => {
    expect(await embedBatch([])).toEqual([]);
    expect(mocks.embedContent).not.toHaveBeenCalled();
  });

  it('fails instead of misaligning chunks when Gemini returns the wrong number of vectors', async () => {
    mocks.embedContent.mockResolvedValue({ embeddings: [{ values: [1] }] });
    await expect(embedBatch(['text-0', 'text-1'])).rejects.toThrow('Failed to generate embeddings');
  });

  it('fails when a vector is empty', async () => {
    mocks.embedContent.mockResolvedValue({ embeddings: [{ values: [] }] });
    await expect(embedBatch(['text-0'])).rejects.toThrow('Failed to generate embeddings');
  });

  it('passes API errors on to the caller', async () => {
    mocks.embedContent.mockRejectedValue(new Error('quota exceeded'));
    await expect(embedBatch(['text-0'])).rejects.toThrow('quota exceeded');
  });
});

describe('embedText', () => {
  it('embeds a question with the retrieval-query task type', async () => {
    const vector = await embedText('text-7', 'RETRIEVAL_QUERY');
    expect(vector).toEqual([7]);
    expect(mocks.embedContent.mock.calls[0][0].config).toEqual({
      taskType: 'RETRIEVAL_QUERY',
      outputDimensionality: 768,
    });
  });

  it('fails when no embedding comes back', async () => {
    mocks.embedContent.mockResolvedValue({ embeddings: [] });
    await expect(embedText('x')).rejects.toThrow('Failed to generate embedding');
  });
});
