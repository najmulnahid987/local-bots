# Phase 15 — Connected Workspace & Branching

**Status:** Complete through Step 15.7  
**Migrations:** `017_bot_lineage.sql`, `018_bot_file_connections.sql`, `019_conversation_branches.sql`

---

## 1. Main Objective

Transform Orbit's Knowledge Base into a connected workspace while preserving Orbit's existing Electron architecture, SQLite database, RAG pipeline, and Agent Runtime:

1. Multiple Bots can share the same documents without duplicating original files.
2. Bots can have parent–child relationships.
3. Users can create independent conversations from existing conversations.
4. Each Bot can have its own document access permissions.
5. Context can be inherited selectively without leaking information between Knowledge Bases.

### Illustrative Example

An `Office` Knowledge Base containing six Bots (illustrative Bot lineage, not a fixed count):
- **Office Assistant** (Parent Bot)
  - **HR Assistant** (Child Bot) — `HR.pdf`, `Policies.pdf`
  - **Finance Bot** (Child Bot) — `Finance.xlsx`, `Budget.pdf`
  - **Legal Assistant** (Child Bot) — `Contracts.pdf`, `Policies.pdf`
  - **Project Manager** (Child Bot)
  - **Research Bot** (Child Bot) — All KB documents

All Bots belong to the same Knowledge Base, while each maintains its own instructions, configuration, memory, and document permissions.

---

## 2. Implementation Breakdown (Steps 15.1–15.7)

### Step 15.1 — Architecture Audit and Design
- Audited Bot, conversation, document, and Knowledge Base schemas.
- Inspected existing IPC handlers and authorization.
- Identified constraints in the canonical conversation model.
- Designed Bot lineage and conversation branching.
- Defined database migration strategy and documented security boundaries.

### Step 15.2 — Bot Branching and Lineage (`017_bot_lineage.sql`)
- Introduced parent–child Bot relationships with unique child IDs.
- Copied initial configuration as a **snapshot** from the parent (changing the parent does not automatically mutate the child).
- Kept child Bots independent in settings and memory, constrained to the same Knowledge Base.
- Prevented circular parent–child relationships and implemented safe Bot deletion.

### Step 15.3 — Bot–File Connections (`018_bot_file_connections.sql`)
- Introduced many-to-many Bot-to-document relationships without duplicating original files.
- Supported all-document access and selected-document access.
- Enforced document-level retrieval restrictions and prevented cross-Knowledge-Base connections.

### Step 15.4 — Conversation Branching (`019_conversation_branches.sql`)
- Preserved the existing `UNIQUE(bot_id)` canonical conversation constraint and introduced independent branch histories underneath it.
- Tracked fork points and message sequences, allowing users to switch branches, continue conversations independently, and persist branches across restarts.

### Step 15.5 — Context Resolution and Inheritance
- Resolved parent/child Bot relationships and selected-document retrieval restrictions.
- Controlled inherited context while keeping Bot memory independent, respecting branch-specific history, and preventing cross-KB context leakage.

### Step 15.6 — Minimal Canvas Integration
- Added Bot lineage visibility, document connection controls, and conversation branch switching within the existing Canvas design.

### Step 15.7 — Security, Integration and Final Verification
- Verified parent–child Bot isolation, shared documents, selected-document retrieval restrictions, cross-KB access rejection, branch creation/switching, conversation persistence, safe deletion, SQLite migration integrity, backup/restore, cloud providers and Ollama, and streaming/Agent Mode regressions.

---

## 3. Acceptance Criteria

- [x] Independent child Bots can be created with maintained lineage.
- [x] Documents can be shared between Bots with enforced document permissions.
- [x] Conversation branches are supported with independent branch histories.
- [x] Cross-KB access is prevented and existing architecture remains intact.
- [x] Security and regression tests pass.
