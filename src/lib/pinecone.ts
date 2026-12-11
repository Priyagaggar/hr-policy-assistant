import { Pinecone } from '@pinecone-database/pinecone';

let client: Pinecone | null = null;

// The key is checked when the index is first used (inside a request), not when this file is
// imported, so a missing key can't crash `next build`.
export function getPineconeIndex() {
  const apiKey = process.env.PINECONE_API_KEY;
  if (!apiKey) {
    throw new Error('PINECONE_API_KEY is not defined in environment variables.');
  }

  client ??= new Pinecone({ apiKey });
  return client.index(process.env.PINECONE_INDEX_NAME || 'hr-policies');
}
