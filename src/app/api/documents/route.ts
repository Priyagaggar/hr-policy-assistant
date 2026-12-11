import { NextRequest, NextResponse } from 'next/server';
import { list } from '@vercel/blob';
import { getPineconeIndex } from '@/lib/pinecone';
import { isAdmin } from '@/lib/admin-auth';
import { UploadedDocument } from '@/types';

// Number of indexed chunks for a file. Chunk ids look like "<filename>-page<n>-chunk<i>".
async function countChunks(filename: string): Promise<number> {
  const index = getPineconeIndex();
  let count = 0;
  let paginationToken: string | undefined;

  do {
    const page = await index.listPaginated({
      prefix: `${filename}-page`,
      limit: 100,
      paginationToken,
    });
    count += page.vectors?.length ?? 0;
    paginationToken = page.pagination?.next;
  } while (paginationToken);

  return count;
}

/**
 * GET /api/documents
 *
 * Lists the uploaded documents from the server (Vercel Blob for the files, Pinecone for how many
 * chunks each one has), so the admin panel shows the same list from any browser.
 */
export async function GET(req: NextRequest) {
  if (!(await isAdmin(req))) {
    return NextResponse.json({ error: 'Unauthorized. Please log in again.' }, { status: 401 });
  }

  try {
    const { blobs } = await list();

    const documents: UploadedDocument[] = await Promise.all(
      blobs
        .filter((blob) => /\.(pdf|docx)$/i.test(blob.pathname))
        .map(async (blob) => ({
          filename: blob.pathname,
          chunkCount: await countChunks(blob.pathname),
          uploadedAt: blob.uploadedAt.toISOString(),
        }))
    );

    documents.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
    return NextResponse.json({ documents });
  } catch (error) {
    console.error('Document list error:', error);
    return NextResponse.json({ error: 'Could not load the document list.' }, { status: 500 });
  }
}
