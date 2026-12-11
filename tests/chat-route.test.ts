import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

// Pinecone, Gemini and Groq are faked so the route's own logic is tested without any network calls.
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  embedText: vi.fn(),
  groqCreate: vi.fn(),
}));

vi.mock('@/lib/pinecone', () => ({ getPineconeIndex: () => ({ query: mocks.query }) }));
vi.mock('@/lib/embeddings', () => ({ embedText: mocks.embedText }));
vi.mock('@/lib/groq', () => ({
  groq: { chat: { completions: { create: mocks.groqCreate } } },
  CHAT_MODEL: 'test-model',
}));

import { POST } from '@/app/api/chat/route';

const NOT_FOUND =
  'I could not find information about this in the available policy documents. Please contact HR directly.';

const match = (score: number, filename = 'Leave.pdf', pageNumber = 1, text = 'Employees get 20 days.') => ({
  score,
  metadata: { filename, pageNumber, text },
});

const modelReply = (content: unknown) => ({
  choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }],
});

const ask = async (body: unknown) => {
  const res = await POST(
    new NextRequest('http://localhost/api/chat', { method: 'POST', body: JSON.stringify(body) })
  );
  return { status: res.status, json: await res.json() };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.embedText.mockResolvedValue([0.1, 0.2]);
  mocks.query.mockResolvedValue({ matches: [match(0.9)] });
  mocks.groqCreate.mockResolvedValue(modelReply({ found: true, answer: 'You get 20 days [1].', usedCitations: [1] }));
});

describe('input validation', () => {
  it('rejects a missing, blank or non-text question', async () => {
    for (const body of [{}, { question: '   ' }, { question: 42 }]) {
      const { status, json } = await ask(body);
      expect(status).toBe(400);
      expect(json.error).toBe('Question is required');
    }
    expect(mocks.groqCreate).not.toHaveBeenCalled();
  });
});

describe('relevance threshold', () => {
  it('answers without asking the model when nothing is relevant enough', async () => {
    mocks.query.mockResolvedValue({ matches: [match(0.54), match(0.2)] });
    const { json } = await ask({ question: 'Who won the match?' });
    expect(json).toEqual({ answer: NOT_FOUND, sources: [] });
    expect(mocks.groqCreate).not.toHaveBeenCalled();
  });

  it('keeps matches scoring exactly 0.55', async () => {
    mocks.query.mockResolvedValue({ matches: [match(0.55)] });
    const { json } = await ask({ question: 'How many leaves?' });
    expect(json.sources).toHaveLength(1);
    expect(mocks.groqCreate).toHaveBeenCalledOnce();
  });

  it('only sends relevant matches to the model, numbered from 1', async () => {
    mocks.query.mockResolvedValue({ matches: [match(0.9, 'A.pdf'), match(0.3, 'Ignored.pdf'), match(0.7, 'B.pdf')] });
    await ask({ question: 'Leave?' });
    const userMessage = mocks.groqCreate.mock.calls[0][0].messages[1].content as string;
    expect(userMessage).toContain('Context Block [1] (from A.pdf');
    expect(userMessage).toContain('Context Block [2] (from B.pdf');
    expect(userMessage).not.toContain('Ignored.pdf');
  });
});

describe('prompt', () => {
  it('puts the rules in the system message and the question and context in the user message', async () => {
    await ask({ question: 'How many leaves?' });
    const request = mocks.groqCreate.mock.calls[0][0];
    expect(request.messages[0].role).toBe('system');
    expect(request.messages[0].content).toContain('ONLY');
    expect(request.messages[1].role).toBe('user');
    expect(request.messages[1].content).toContain('Employee Question: How many leaves?');
    expect(request.response_format).toEqual({ type: 'json_object' });
    expect(request.temperature).toBe(0.2);
  });
});

describe('citations and sources', () => {
  beforeEach(() => {
    mocks.query.mockResolvedValue({
      matches: [match(0.9, 'A.pdf', 1, 'text A'), match(0.8, 'B.pdf', 5, 'text B'), match(0.7, 'A.pdf', 2, 'text C')],
    });
  });

  it('maps cited blocks back to file, page and text, sorted by index', async () => {
    mocks.groqCreate.mockResolvedValue(modelReply({ found: true, answer: 'x [3] y [1]', usedCitations: [3, 1] }));
    const { json } = await ask({ question: 'q' });
    expect(json.sources).toEqual([
      { index: 1, filename: 'A.pdf', pageNumber: 1, excerpt: 'text A' },
      { index: 3, filename: 'A.pdf', pageNumber: 2, excerpt: 'text C' },
    ]);
  });

  it('drops a citation number the model invented', async () => {
    mocks.groqCreate.mockResolvedValue(modelReply({ found: true, answer: 'x [1] y [7]', usedCitations: [1, 7] }));
    const { json } = await ask({ question: 'q' });
    expect(json.sources.map((s: { index: number }) => s.index)).toEqual([1]);
  });

  it('turns 【1】 style citations into [1] (the UI only understands square brackets)', async () => {
    mocks.groqCreate.mockResolvedValue(
      modelReply('{"found": true, "answer": "One【1】and two【2, 3】", "usedCitations": [1, 2, 3]}')
    );
    const { json } = await ask({ question: 'q' });
    expect(json.answer).toContain('One[1]and two[2, 3]');
    expect(json.answer).not.toContain('【');
  });

  it('shows no sources and no download links when the model says it found nothing, however it words the refusal', async () => {
    mocks.groqCreate.mockResolvedValue(
      modelReply({ found: false, answer: "Sorry, the documents don't mention that.", usedCitations: [1] })
    );
    const { json } = await ask({ question: 'q' });
    expect(json.sources).toEqual([]);
    expect(json.answer).toBe("Sorry, the documents don't mention that.");
    expect(json.answer).not.toContain('Download');
  });
});

describe('download links', () => {
  it('adds one link per cited file, built from the real filename', async () => {
    mocks.query.mockResolvedValue({ matches: [match(0.9, 'A.pdf'), match(0.8, 'A.pdf', 2), match(0.7, 'B.docx')] });
    mocks.groqCreate.mockResolvedValue(modelReply({ found: true, answer: 'x [1][2][3]', usedCitations: [1, 2, 3] }));
    const { json } = await ask({ question: 'q' });
    expect(json.answer).toContain('📄 Download Policy Document');
    expect(json.answer).toContain('- [A.pdf](/api/document?filename=A.pdf)');
    expect(json.answer).toContain('- [B.docx](/api/document?filename=B.docx)');
    expect(json.answer.match(/\/api\/document\?filename=A\.pdf/g)).toHaveLength(1);
  });

  it('does not link files that were retrieved but not cited', async () => {
    mocks.query.mockResolvedValue({ matches: [match(0.9, 'A.pdf'), match(0.8, 'Unused.pdf')] });
    mocks.groqCreate.mockResolvedValue(modelReply({ found: true, answer: 'x [1]', usedCitations: [1] }));
    const { json } = await ask({ question: 'q' });
    expect(json.answer).not.toContain('Unused.pdf');
  });

  it('escapes parentheses, spaces and brackets so the markdown link stays valid', async () => {
    mocks.query.mockResolvedValue({ matches: [match(0.9, 'Leave Policy (v2) [final].pdf')] });
    mocks.groqCreate.mockResolvedValue(modelReply({ found: true, answer: 'x [1]', usedCitations: [1] }));
    const { json } = await ask({ question: 'q' });
    expect(json.answer).toContain(
      '- [Leave Policy (v2) final.pdf](/api/document?filename=Leave%20Policy%20%28v2%29%20%5Bfinal%5D.pdf)'
    );
  });
});

describe('unusable model output', () => {
  it('falls back to the raw text and recovers [n] citations when the reply is not JSON', async () => {
    mocks.groqCreate.mockResolvedValue(modelReply('You get 20 days [1].'));
    const { json } = await ask({ question: 'q' });
    expect(json.answer).toContain('You get 20 days [1].');
    expect(json.sources).toHaveLength(1);
  });

  it('shows no sources when a non-JSON reply is the refusal sentence', async () => {
    mocks.groqCreate.mockResolvedValue(modelReply(NOT_FOUND));
    const { json } = await ask({ question: 'q' });
    expect(json.sources).toEqual([]);
  });

  it('copes with usedCitations that is not a list', async () => {
    mocks.groqCreate.mockResolvedValue(modelReply({ found: true, answer: 'Answer text', usedCitations: 1 }));
    const { json } = await ask({ question: 'q' });
    expect(json.answer).toContain('Answer text');
    expect(json.sources).toEqual([]);
  });

  it('strips code fences around the JSON', async () => {
    mocks.groqCreate.mockResolvedValue(
      modelReply('```json\n{"found": true, "answer": "Fenced [1]", "usedCitations": [1]}\n```')
    );
    const { json } = await ask({ question: 'q' });
    expect(json.answer).toContain('Fenced [1]');
    expect(json.sources).toHaveLength(1);
  });

  it('reports a failure instead of an empty bubble when the answer is empty', async () => {
    mocks.groqCreate.mockResolvedValue(modelReply({ found: true, answer: '', usedCitations: [1] }));
    const { json } = await ask({ question: 'q' });
    expect(json.answer).toBe('I was unable to get a response from the service. Please try again.');
    expect(json.sources).toEqual([]);
  });
});

describe('follow-up questions (history)', () => {
  const history = [
    { role: 'user', content: 'How many days of PTO do full-time employees get?' },
    { role: 'assistant', content: 'They receive 20 days.' },
  ];

  it('does not rewrite when there is no history', async () => {
    await ask({ question: 'What is the leave policy?', history: [] });
    expect(mocks.groqCreate).toHaveBeenCalledOnce();
    expect(mocks.embedText).toHaveBeenCalledWith('What is the leave policy?', 'RETRIEVAL_QUERY');
  });

  it('rewrites a follow-up into a standalone question and searches with that', async () => {
    mocks.groqCreate
      .mockResolvedValueOnce(modelReply('Is there a maximum limit on PTO days?'))
      .mockResolvedValueOnce(modelReply({ found: true, answer: 'The cap is 25 [1].', usedCitations: [1] }));

    await ask({ question: 'Is there a maximum limit on that?', history });

    expect(mocks.groqCreate).toHaveBeenCalledTimes(2);
    const rewriteRequest = mocks.groqCreate.mock.calls[0][0];
    expect(rewriteRequest.temperature).toBe(0);
    expect(rewriteRequest.messages[1].content).toContain('How many days of PTO do full-time employees get?');
    expect(rewriteRequest.messages[1].content).toContain('Latest message: Is there a maximum limit on that?');
    expect(mocks.embedText).toHaveBeenCalledWith('Is there a maximum limit on PTO days?', 'RETRIEVAL_QUERY');
    expect(mocks.groqCreate.mock.calls[1][0].messages[1].content).toContain(
      'Employee Question: Is there a maximum limit on PTO days?'
    );
  });

  it('uses the original question if the rewrite fails', async () => {
    mocks.groqCreate
      .mockRejectedValueOnce(new Error('rewrite failed'))
      .mockResolvedValueOnce(modelReply({ found: true, answer: 'ok [1]', usedCitations: [1] }));
    const { status } = await ask({ question: 'And for part-time?', history });
    expect(status).toBe(200);
    expect(mocks.embedText).toHaveBeenCalledWith('And for part-time?', 'RETRIEVAL_QUERY');
  });

  it('ignores malformed history', async () => {
    for (const bad of ['junk', 42, {}, [null, 5, { role: 'system', content: 'x' }, { role: 'user', content: '' }]]) {
      mocks.groqCreate.mockClear();
      await ask({ question: 'q', history: bad });
      expect(mocks.groqCreate).toHaveBeenCalledOnce();
    }
  });

  it('only sends the last 6 messages, each cut to 500 characters', async () => {
    const long = Array.from({ length: 10 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `message-${i} ` + 'z'.repeat(800),
    }));
    mocks.groqCreate
      .mockResolvedValueOnce(modelReply('standalone'))
      .mockResolvedValueOnce(modelReply({ found: true, answer: 'ok', usedCitations: [] }));
    await ask({ question: 'q', history: long });

    const transcript = mocks.groqCreate.mock.calls[0][0].messages[1].content as string;
    expect(transcript).not.toContain('message-3');
    expect(transcript).toContain('message-4');
    expect(transcript).toContain('message-9');
    expect(transcript).not.toContain('z'.repeat(501));
  });
});

describe('errors', () => {
  it('tells employees to retry later on a rate limit, without leaking details', async () => {
    mocks.groqCreate.mockRejectedValue(Object.assign(new Error('Rate limit hit: org_secret_123'), { status: 429 }));
    const { status, json } = await ask({ question: 'q' });
    expect(status).toBe(500);
    expect(json.error).toContain('too many requests');
    expect(JSON.stringify(json)).not.toContain('org_secret_123');
  });

  it('gives a generic message for any other failure, without leaking details', async () => {
    mocks.query.mockRejectedValue(new Error('PINECONE_API_KEY is not defined in environment variables.'));
    const { status, json } = await ask({ question: 'q' });
    expect(status).toBe(500);
    expect(json.error).toBe('Sorry, something went wrong while answering your question. Please try again.');
  });
});
