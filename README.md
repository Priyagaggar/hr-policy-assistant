# HR Policy Assistant 💬

An AI-powered HR Chatbot designed to help employees instantly query and understand company policy documents (PDF, DOCX). It utilizes RAG (Retrieval-Augmented Generation) to deliver accurate, context-aware answers coupled with precise page-level and paragraph-level citations.

🔗 **Live Demo**: [https://hr-policy-assistant-five.vercel.app](https://hr-policy-assistant-five.vercel.app)

---

## 🏗️ Architecture

```text
[PDF / DOCX Upload] ──> Vercel Blob (original file)
        │
        └──> Extract Text (pdf-parse / mammoth) ──> Chunking (~500 chars) ──> Gemini Embeddings (768-dim) ──> Pinecone (Vector Db)
                                                                                                                  │
                                                                                                                  ▼
[Employee Question] ──> Gemini Query Embedding ──> Semantic Search (top 15, score >= 0.55) ──> Groq (gpt-oss-120b) ──> Answer + Citations
```

---

## 🛠️ Technology Stack

| Component | Technology | Description |
|---|---|---|
| **Core Framework** | Next.js 16 (App Router) | React framework for frontend and serverless API routes |
| **Styling** | Tailwind CSS v4 | Custom variables + dark-mode support |
| **Vector Database** | Pinecone | Cloud-hosted vector database for fast semantic matching |
| **Embeddings** | Google Gemini (`gemini-embedding-001`, 768 dims) | Converts document chunks and questions into vectors |
| **Answer Generation** | Groq (`openai/gpt-oss-120b`) | Generates the answer from retrieved context, returned as JSON with citations |
| **Document Parsers** | `pdf-parse` & `mammoth` | For extracting text from PDF and Word (.docx) files |
| **File Storage** | Vercel Blob | Keeps the original uploaded file so users can download it |

---

## 🧠 Key RAG Concepts

- **RAG (Retrieval-Augmented Generation)**: Standard LLMs only know public data up to their training cutoff. RAG retrieves relevant document contexts from your custom uploaded documents first, then sends that context with the question to the LLM to get an accurate answer.
- **Embeddings**: Text converted into a list of numbers (vectors) representing its semantic meaning. Semantic search calculates distance between these vectors, matching questions by intent instead of raw keywords.
- **Pinecone (Vector Database)**: Unlike local vector storage (like FAISS), Pinecone keeps the document indices persistent in the cloud, allowing serverless Vercel functions to remain stateless and scale seamlessly.

---

## 🚀 Local Setup

### 1. Prerequisites
Ensure you have **Node.js (v18+)** installed.

### 2. Environment Configuration
Create a `.env.local` file in the root directory:
```env
GEMINI_API_KEY=your_gemini_api_key
GROQ_API_KEY=your_groq_api_key
PINECONE_API_KEY=your_pinecone_api_key
PINECONE_INDEX_NAME=hr-policies
BLOB_READ_WRITE_TOKEN=your_vercel_blob_token
ADMIN_PASSWORD=a_long_random_password
```
`ADMIN_PASSWORD` protects the Admin Panel and the upload/delete API. If it is not set, admin access is disabled. Set it in Vercel's Environment Variables too.

### 3. Install & Start Dev Server
```bash
npm install
npm run dev
```
Open **[http://localhost:3000](http://localhost:3000)** for the Employee Chat Portal, and **[http://localhost:3000/admin](http://localhost:3000/admin)** for the Admin Panel (it redirects to a login page; use `ADMIN_PASSWORD`).

> If every page returns 404 locally, a stray `package-lock.json` in a parent folder is confusing Turbopack. Run `npx next dev --webpack` instead, or delete the stray lockfile.

### Run the tests
```bash
npm test
```
The tests (in `tests/`) use fake Pinecone, Gemini, Groq and Blob clients, so they need no API keys and never touch real data.

### Run the retrieval evaluation
```bash
npm run eval
```
Runs 43 questions (`eval/questions.json`: 32 answerable, 11 that the documents do not cover) against the real Pinecone index and prints the rank and score of the right chunk, plus a sweep of score thresholds. It is read-only, but it needs the real API keys in `.env.local`. Re-run it after changing the embedding model, chunking or the 0.55 threshold.

---

## 📄 API Reference Summary

Admin endpoints need the admin session cookie set by `POST /api/admin/login`; without it they return `401`.

### `POST /api/admin/login`
- **Request**: `{ password: string }`
- **Response**: `{ success: true }` and sets an httpOnly session cookie (8 hours). `401` for a wrong password, `500` if `ADMIN_PASSWORD` is not set.

### `POST /api/upload` (admin)
- **Request**: `multipart/form-data` containing `file` (re-uploading a file replaces its old chunks)
- **Response**: `{ success: true, filename: string, chunkCount: number }`

### `DELETE /api/upload?filename=...` (admin)
- **Request**: Query parameter `filename`
- **Response**: `{ success: true, message: string }`

### `POST /api/chat`
- **Request**: `{ question: string, history?: ChatMessage[] }` (the last few messages are used to turn follow-up questions into standalone questions before searching)
- **Response**: `{ answer: string, sources: Source[] }`

### `GET /api/documents` (admin)
- **Response**: `{ documents: { filename, chunkCount, uploadedAt }[] }`, newest first. Read from Vercel Blob and Pinecone, so the list is the same on every device.

### `GET /api/document?filename=...`
- **Request**: Query parameter `filename`
- **Response**: Redirect to the original file stored in Vercel Blob (404 if not found)

---

## 💡 Troubleshooting & Common Issues

- **Pinecone dimension mismatch**: Ensure your Pinecone index is configured with **768 dimensions** (the code requests 768-dim vectors from `gemini-embedding-001`).
- **Rate Limit (429 errors)**: Files are uploaded one at a time from the Admin UI, and chunks are embedded in batches, to stay within API limits.
- **File size**: Vercel rejects request bodies over 4.5 MB, so the Admin UI accepts files up to 4 MB. Upload processing is allowed up to 60 seconds (`maxDuration`).

---

## 🔮 Future Improvements

Known limits, and what I would build next:

- **Rate limiting on `/api/chat`**: the endpoint is public and each question uses Gemini and Groq quota. Add a per-IP limit (for example 10 questions per minute) with a small store such as Upstash Redis.
- **Uploads over 4 MB**: Vercel rejects request bodies over 4.5 MB. Upload straight from the browser to Vercel Blob, then process the file from there.
- **DOCX page numbers and better chunking**: DOCX has no fixed pages, and chunks are a simple ~500-character split. Split by headings or sections instead.
- **Employee login and per-role access**: today only the admin panel is protected; any visitor can chat.
- **CI**: run the unit tests on every push with GitHub Actions.
