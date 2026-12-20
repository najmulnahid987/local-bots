# Phase 16 — Structure-Aware Knowledge Format Expansion

**Status:** Next Major Knowledge-Engine Milestone  
**Prerequisite:** Phase 15 Complete (through Step 15.7)

---

## 1. Main Objective

Make Orbit capable of understanding more document formats while preserving their internal structure across extraction, chunking, indexing, and retrieval—extending Orbit's existing Electron architecture, SQLite database, RAG pipeline, and Agent Runtime without unnecessary architectural changes.

---

## 2. Supported File Formats

### Existing Formats (Baseline)
| Format | Extension |
| --- | --- |
| Plain text | `.txt` |
| Markdown | `.md` |
| PDF | `.pdf` |
| Microsoft Word | `.docx` |
| Microsoft Excel | `.xlsx` |
| Microsoft PowerPoint | `.pptx` |
| CSV | `.csv` |

### New Formats Targeted by Phase 16
| Category | Formats |
| --- | --- |
| Web documents | `HTML`, `HTM` |
| Structured data | `JSON`, `JSONL`, `XML` |
| Configuration | `YAML`, `YML`, `TOML`, `INI` |
| Tabular data | `TSV` |
| Programming | `JS`, `JSX`, `TS`, `TSX`, `PY` |
| Database | `SQL` |
| System records | `LOG` |
| Email | `EML` |

Aliases such as `text`, `markdown`, `htm`, and `yml` normalize to their canonical formats.

---

## 3. Sequential Implementation Breakdown

| Order | Step | Priority | Focus |
| --- | --- | --- | --- |
| 1 | **Step 16.1 — Architecture Audit & Baseline** | High | Audit Phase 11 UDM foundations, extraction, chunking, format validation, ingestion/persistence, missing metadata, `sourceSpan`/coverage gaps; synchronize format validation. |
| 2 | **Step 16.2 — Universal Document Model & Chunking Design** | Critical | Additively extend UDM with provenance & source locations; fix `sourceSpan` boundaries and chunk coverage; add token-budget & table utilities; handle oversized lines safely. *(No new extractors, allowlists, DB migrations, or UI changes.)* |
| 3 | **Step 16.3 — Format-Aware Chunkers** | Critical | Build structure-preserving chunkers for HTML, JSON, JSONL, XML, YAML, TOML, INI, TSV, Python, JS/TS, SQL, LOG, and EML respecting token budgets and hierarchy. |
| 4 | **Step 16.4 — New-Format Extraction** | High | Implement UDM-normalized extractors for HTML, JSON/JSONL, XML, YAML/TOML/INI, TSV, JS/TS/PY, SQL, LOG, and EML (preserving email headers/body/attachments and code symbols). |
| 5 | **Step 16.5 — Ingestion, Validation & Persistence** | High | Register canonical formats; synchronize validation across renderer, preload, IPC, Main, ingestion, and persistence; handle malformed files and re-ingestion/deletion safely. |
| 6 | **Step 16.6 — Structure Preservation, Citations, Preview & RAG Integration** | Critical | Preserve hierarchy, tables, source locations, and page/section references across citations, previews, RAG retrieval, and backup/restore. |
| 7 | **Step 16.7 — Golden Corpus, Benchmarks & Quality Testing** | High | Build multi-format corpus with Q&A ground truth to measure extraction accuracy, chunk quality, token budgets, retrieval relevance, citation accuracy, speed, and memory. |
| 8 | **Step 16.8 — Security, Integration & Final Verification** | Critical | Verify malicious inputs, path traversal, XML/HTML parser security, KB isolation, Phase 15 Bot document permissions, RAG, Ollama/cloud, Agent Mode, streaming/citations, migrations (if any), and backup/restore. |

---

## 4. Phase 16 Acceptance Criteria

- [ ] All approved new formats can be imported and existing 7 formats continue working.
- [ ] Each format uses an appropriate extraction strategy preserving structural information.
- [ ] Chunking respects document structure and token budgets.
- [ ] Source references and citations point accurately to the source.
- [ ] RAG retrieves meaningful structural context.
- [ ] Malformed files are handled safely.
- [ ] Existing Bot permissions (Phase 15) and KB isolation remain enforced.
- [ ] Full regression, benchmark, and security test suites pass.
