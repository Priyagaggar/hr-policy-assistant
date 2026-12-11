import { ai, EMBEDDING_MODEL } from './gemini';

// Task type strings for the new @google/genai SDK
const TASK_RETRIEVAL_DOCUMENT = 'RETRIEVAL_DOCUMENT';
const TASK_RETRIEVAL_QUERY = 'RETRIEVAL_QUERY';

export type EmbedTaskType = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';

export async function embedText(
  text: string,
  taskType: EmbedTaskType = 'RETRIEVAL_DOCUMENT'
): Promise<number[]> {
  const result = await ai.models.embedContent({
    model: EMBEDDING_MODEL,
    contents: text,
    config: {
      taskType,
      outputDimensionality: 768,
    },
  });

  const values = result.embeddings?.[0]?.values;
  if (!values || values.length === 0) {
    throw new Error('Failed to generate embedding from Gemini API');
  }

  return values;
}

// Texts are sent to Gemini in groups instead of one request per chunk, which is far faster
// and uses far fewer requests against the rate limit.
const EMBED_BATCH_SIZE = 50;

export async function embedBatch(texts: string[]): Promise<number[][]> {
  const embeddings: number[][] = [];

  for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
    const group = texts.slice(i, i + EMBED_BATCH_SIZE);
    const result = await ai.models.embedContent({
      model: EMBEDDING_MODEL,
      contents: group,
      config: {
        taskType: TASK_RETRIEVAL_DOCUMENT,
        outputDimensionality: 768,
      },
    });

    const values = result.embeddings?.map((e) => e.values);
    if (!values || values.length !== group.length || values.some((v) => !v || v.length === 0)) {
      throw new Error('Failed to generate embeddings from Gemini API');
    }
    embeddings.push(...(values as number[][]));
  }

  return embeddings;
}
