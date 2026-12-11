// Measures how well retrieval and the relevance threshold work on eval/questions.json.
//
// Run:  node --env-file=.env.local eval/run-eval.mjs
//
// It only READS from Pinecone (and uses the Gemini embedding API for the questions).
// Re-run it whenever you change the embedding model, chunking, or the threshold.
import fs from 'node:fs';
import { GoogleGenAI } from '@google/genai';
import { Pinecone } from '@pinecone-database/pinecone';

const TOP_K = 15; // same as the chat route
const CURRENT_THRESHOLD = 0.55; // same as the chat route
const THRESHOLDS = [0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75];

const questions = JSON.parse(fs.readFileSync(new URL('./questions.json', import.meta.url), 'utf-8'));
const index = new Pinecone({ apiKey: process.env.PINECONE_API_KEY }).index(process.env.PINECONE_INDEX_NAME || 'hr-policies');
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const norm = (s) => String(s ?? '').replace(/[’‘]/g, "'").toLowerCase();

// ---- 1. Load every indexed chunk, to check the question set itself ----
const ids = [];
let token;
do {
  const page = await index.listPaginated({ limit: 100, paginationToken: token });
  ids.push(...(page.vectors ?? []).map((v) => v.id));
  token = page.pagination?.next;
} while (token);
const chunks = [];
for (let i = 0; i < ids.length; i += 50) {
  const res = await index.fetch({ ids: ids.slice(i, i + 50) });
  chunks.push(...Object.values(res.records).map((r) => r.metadata));
}
const allText = chunks.map((c) => norm(c.text));
console.log(`Index: ${chunks.length} chunks from ${new Set(chunks.map((c) => c.filename)).size} documents`);
console.log(`Chunks the chat can currently see (type = "chunk"): ${chunks.filter((c) => c.type === 'chunk').length}\n`);

let setupProblems = 0;
for (const q of questions.answerable) {
  if (!q.gold.some((g) => allText.some((t) => t.includes(norm(g))))) {
    console.log(`SETUP PROBLEM ${q.id}: no chunk contains any gold phrase`);
    setupProblems++;
  }
}
for (const q of questions.unanswerable) {
  const hit = q.absent.find((w) => allText.some((t) => t.includes(norm(w))));
  if (hit) {
    console.log(`SETUP PROBLEM ${q.id}: "${hit}" appears in the documents, so this may be answerable`);
    setupProblems++;
  }
}
console.log(setupProblems === 0 ? 'Question set check: every gold phrase exists and every unanswerable topic is absent.\n' : '');

// ---- 2. Embed all questions the way the chat route does, then search in two views ----
const all = [...questions.answerable, ...questions.unanswerable];
const embedded = await ai.models.embedContent({
  model: 'gemini-embedding-001',
  contents: all.map((q) => q.question),
  config: { taskType: 'RETRIEVAL_QUERY', outputDimensionality: 768 },
});

const search = async (vector, filter) =>
  (await index.query({ vector, topK: TOP_K, includeMetadata: true, ...(filter ? { filter } : {}) })).matches ?? [];

const results = [];
for (let i = 0; i < all.length; i++) {
  const vector = embedded.embeddings[i].values;
  results.push({
    q: all[i],
    current: await search(vector, { type: { $eq: 'chunk' } }), // what the chat sees today
    full: await search(vector), // every chunk
  });
}

// Position and score of the first retrieved chunk containing a gold phrase
const findGold = (matches, gold) => {
  const pos = matches.findIndex((m) => gold.some((g) => norm(m.metadata?.text).includes(norm(g))));
  return pos === -1 ? null : { rank: pos + 1, score: matches[pos].score };
};

// ---- 3. Per-question table ----
console.log('ANSWERABLE QUESTIONS  (rank = position of the right chunk, score = its similarity)');
console.log('id   doc                           chat sees today        all chunks             question');
const fmt = (g) => (g ? `rank ${String(g.rank).padEnd(2)} score ${g.score.toFixed(2)}` : 'NOT FOUND'.padEnd(18));
for (const r of results.filter((r) => r.q.gold)) {
  r.goldCurrent = findGold(r.current, r.q.gold);
  r.goldFull = findGold(r.full, r.q.gold);
  console.log(`${r.q.id}  ${r.q.doc.slice(0, 28).padEnd(28)}  ${fmt(r.goldCurrent).padEnd(21)}  ${fmt(r.goldFull).padEnd(21)}  ${r.q.question.slice(0, 55)}`);
}

console.log('\nUNANSWERABLE QUESTIONS  (highest score any chunk reached)');
for (const r of results.filter((r) => !r.q.gold)) {
  r.topCurrent = r.current[0]?.score ?? 0;
  r.topFull = r.full[0]?.score ?? 0;
  console.log(`${r.q.id}  ${r.q.kind.padEnd(11)}  top score ${r.topFull.toFixed(2)}   ${r.q.question}`);
}

// ---- 4. Threshold sweep ----
const answerable = results.filter((r) => r.q.gold);
const unanswerable = results.filter((r) => !r.q.gold);
const pct = (n, d) => `${Math.round((100 * n) / d)}%`.padStart(4);

const sweep = (label, goldKey, topKey) => {
  console.log(`\nTHRESHOLD SWEEP: ${label}`);
  console.log('threshold | answerable questions that still get the right chunk | unanswerable questions that wrongly pass (any chunk >= threshold)');
  for (const t of THRESHOLDS) {
    const kept = answerable.filter((r) => r[goldKey] && r[goldKey].score >= t).length;
    const wrong = unanswerable.filter((r) => r[topKey] >= t).length;
    const mark = t === CURRENT_THRESHOLD ? '  <- current' : '';
    console.log(`  ${t.toFixed(2)}    | ${pct(kept, answerable.length)} (${kept}/${answerable.length})                                      | ${pct(wrong, unanswerable.length)} (${wrong}/${unanswerable.length})${mark}`);
  }
};
sweep('what the chat sees today (2 documents are invisible)', 'goldCurrent', 'topCurrent');
sweep('all chunks included (after the old documents are fixed)', 'goldFull', 'topFull');

// ---- 5. Ranking quality, which does not depend on the threshold ----
for (const [label, key] of [['chat today', 'goldCurrent'], ['all chunks', 'goldFull']]) {
  const found = answerable.filter((r) => r[key]);
  const top1 = found.filter((r) => r[key].rank === 1).length;
  const top5 = found.filter((r) => r[key].rank <= 5).length;
  const mrr = answerable.reduce((s, r) => s + (r[key] ? 1 / r[key].rank : 0), 0) / answerable.length;
  console.log(`\nRanking (${label}): right chunk in top 15: ${found.length}/${answerable.length}, top 5: ${top5}, top 1: ${top1}, mean reciprocal rank: ${mrr.toFixed(2)}`);
}
