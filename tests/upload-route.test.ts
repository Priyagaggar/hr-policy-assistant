import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

// Blob, Pinecone, Gemini and the parsers are faked, so nothing touches real data.
const mocks = vi.hoisted(() => ({
  put: vi.fn(),
  del: vi.fn(),
  extractPdf: vi.fn(),
  extractDocx: vi.fn(),
  embedBatch: vi.fn(),
  upsert: vi.fn(),
  deleteMany: vi.fn(),
  query: vi.fn(),
}));

vi.mock('@vercel/blob', () => ({ put: mocks.put, del: mocks.del }));
vi.mock('@/lib/pdf-parser', () => ({ extractAndChunk: mocks.extractPdf }));
vi.mock('@/lib/docx-parser', () => ({ extractAndChunkDocx: mocks.extractDocx }));
vi.mock('@/lib/embeddings', () => ({ embedBatch: mocks.embedBatch }));
vi.mock('@/lib/pinecone', () => ({
  getPineconeIndex: () => ({ upsert: mocks.upsert, deleteMany: mocks.deleteMany, query: mocks.query }),
}));

import { POST, DELETE } from '@/app/api/upload/route';
import { ADMIN_COOKIE, getAdminToken } from '@/lib/admin-auth';

const originalPassword = process.env.ADMIN_PASSWORD;

const chunk = (filename: string, chunkIndex: number) => ({
  id: `${filename}-page1-chunk${chunkIndex}`,
  text: `text ${chunkIndex}`,
  metadata: { filename, pageNumber: 1, chunkIndex },
});

const adminHeaders = async () => ({ cookie: `${ADMIN_COOKIE}=${await getAdminToken()}` });

const uploadRequest = async (file: File | null, headers?: Record<string, string>) => {
  const form = new FormData();
  if (file) form.append('file', file);
  return new NextRequest('http://localhost/api/upload', { method: 'POST', body: form, headers });
};

const pdfFile = (name = 'Leave.pdf') => new File(['%PDF'], name, { type: 'application/pdf' });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  process.env.ADMIN_PASSWORD = 'test-password';
  mocks.put.mockResolvedValue({ url: 'https://blob.example/Leave.pdf' });
  mocks.extractPdf.mockResolvedValue([chunk('Leave.pdf', 0), chunk('Leave.pdf', 1)]);
  mocks.embedBatch.mockResolvedValue([[0.1], [0.2]]);
  mocks.upsert.mockResolvedValue(undefined);
  mocks.deleteMany.mockResolvedValue(undefined);
  mocks.query.mockResolvedValue({ matches: [] });
});

afterEach(() => {
  if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD;
  else process.env.ADMIN_PASSWORD = originalPassword;
});

describe('access control', () => {
  it('blocks upload without an admin session and does nothing', async () => {
    const res = await POST(await uploadRequest(pdfFile()));
    expect(res.status).toBe(401);
    expect(mocks.put).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('blocks delete without an admin session and deletes nothing', async () => {
    const res = await DELETE(new NextRequest('http://localhost/api/upload?filename=Leave.pdf', { method: 'DELETE' }));
    expect(res.status).toBe(401);
    expect(mocks.deleteMany).not.toHaveBeenCalled();
    expect(mocks.del).not.toHaveBeenCalled();
  });

  it('blocks a forged session cookie', async () => {
    const res = await POST(await uploadRequest(pdfFile(), { cookie: `${ADMIN_COOKIE}=deadbeef` }));
    expect(res.status).toBe(401);
  });
});

describe('POST /api/upload (as admin)', () => {
  it('rejects a request without a file', async () => {
    const res = await POST(await uploadRequest(null, await adminHeaders()));
    expect(res.status).toBe(400);
  });

  it('rejects files that are not PDF or DOCX', async () => {
    const res = await POST(await uploadRequest(new File(['hi'], 'notes.txt'), await adminHeaders()));
    expect(res.status).toBe(400);
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it('indexes a PDF: stores the file, embeds the chunks and saves them with metadata', async () => {
    const res = await POST(await uploadRequest(pdfFile(), await adminHeaders()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, filename: 'Leave.pdf', chunkCount: 2 });

    expect(mocks.put).toHaveBeenCalledOnce();
    expect(mocks.embedBatch).toHaveBeenCalledWith(['text 0', 'text 1']);

    const records = mocks.upsert.mock.calls[0][0].records;
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      id: 'Leave.pdf-page1-chunk0',
      values: [0.1],
      metadata: { text: 'text 0', filename: 'Leave.pdf', pageNumber: 1, chunkIndex: 0, type: 'chunk' },
    });
  });

  it('stores the download URL only on the first chunk', async () => {
    await POST(await uploadRequest(pdfFile(), await adminHeaders()));
    const records = mocks.upsert.mock.calls[0][0].records;
    expect(records[0].metadata.blobUrl).toBe('https://blob.example/Leave.pdf');
    expect(records[1].metadata.blobUrl).toBeUndefined();
  });

  it('uses the DOCX parser for .docx files', async () => {
    mocks.extractDocx.mockResolvedValue([chunk('Policy.docx', 0)]);
    mocks.embedBatch.mockResolvedValue([[0.5]]);
    const docx = new File(['x'], 'Policy.docx');
    const res = await POST(await uploadRequest(docx, await adminHeaders()));
    expect(res.status).toBe(200);
    expect(mocks.extractDocx).toHaveBeenCalledOnce();
    expect(mocks.extractPdf).not.toHaveBeenCalled();
  });

  it('saves chunks in batches of 100', async () => {
    const chunks = Array.from({ length: 250 }, (_, i) => chunk('Leave.pdf', i));
    mocks.extractPdf.mockResolvedValue(chunks);
    mocks.embedBatch.mockResolvedValue(chunks.map(() => [0.1]));
    await POST(await uploadRequest(pdfFile(), await adminHeaders()));
    expect(mocks.upsert.mock.calls.map((c) => c[0].records.length)).toEqual([100, 100, 50]);
  });

  it('reports a document without readable text as 0 chunks and writes nothing', async () => {
    mocks.extractPdf.mockResolvedValue([]);
    const res = await POST(await uploadRequest(pdfFile(), await adminHeaders()));
    expect(await res.json()).toEqual({ success: true, filename: 'Leave.pdf', chunkCount: 0 });
    expect(mocks.embedBatch).not.toHaveBeenCalled();
    expect(mocks.deleteMany).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});

describe('re-uploading a file', () => {
  it('removes the old chunks of that file after embedding and before saving the new ones', async () => {
    await POST(await uploadRequest(pdfFile(), await adminHeaders()));
    expect(mocks.deleteMany).toHaveBeenCalledWith({ filter: { filename: { $eq: 'Leave.pdf' } } });
    const order = (fn: { mock: { invocationCallOrder: number[] } }) => fn.mock.invocationCallOrder[0];
    expect(order(mocks.embedBatch)).toBeLessThan(order(mocks.deleteMany));
    expect(order(mocks.deleteMany)).toBeLessThan(order(mocks.upsert));
  });

  it('keeps the existing version if embedding fails', async () => {
    mocks.embedBatch.mockRejectedValue(new Error('Gemini is down'));
    const res = await POST(await uploadRequest(pdfFile(), await adminHeaders()));
    expect(res.status).toBe(500);
    expect(mocks.deleteMany).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/upload (as admin)', () => {
  const remove = async (query: string) =>
    DELETE(new NextRequest(`http://localhost/api/upload${query}`, { method: 'DELETE', headers: await adminHeaders() }));

  it('requires a filename', async () => {
    expect((await remove('')).status).toBe(400);
  });

  it('deletes the stored file and every chunk of that document', async () => {
    mocks.query.mockResolvedValue({ matches: [{ metadata: { blobUrl: 'https://blob.example/Leave.pdf' } }] });
    const res = await remove('?filename=Leave.pdf');
    expect(res.status).toBe(200);
    expect(mocks.del).toHaveBeenCalledWith('https://blob.example/Leave.pdf');
    expect(mocks.deleteMany).toHaveBeenCalledWith({ filter: { filename: { $eq: 'Leave.pdf' } } });
  });

  it('still removes the chunks when the stored file cannot be found', async () => {
    mocks.query.mockRejectedValue(new Error('lookup failed'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const res = await remove('?filename=Leave.pdf');
    expect(res.status).toBe(200);
    expect(mocks.deleteMany).toHaveBeenCalledOnce();
  });
});
