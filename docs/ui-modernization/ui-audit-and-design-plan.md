# Local Bots — UI Modernization Project
## Step 1: Existing UI Audit, Design System Analysis & Project Preparation

**Document Type:** UI Audit and Modernization Master Plan  
**Target Application:** Local Bots Desktop Workspace  
**Technology Stack:** Electron v44 + React 19 + TypeScript 5.9 + Vite 8 + SQLite (WAL mode)  
**Status:** Step 1 Completed (Audit and Preparation Only — Zero Source Code Modified)  
**Date:** November 2026  

---

## 1. Git Preflight and Preservation Status

### 1.1 Working Tree & Branch Status
Prior to performing any inspection or analysis, the repository working tree was inspected and verified against strict git safety policies:

- **Current Branch:** `main` (synchronized with `origin/main`)
- **Current HEAD Commit:** `d232804c51766122fdc5c758e5daa730e20522ca`
- **Working Tree Protection:** Zero modifications were discarded, reset, cleaned, stashed, staged, committed, or pushed.
- **Git State Verification Command:** `git status`

### 1.2 Identified Pre-existing Modifications (Phase 13 / User Work)
The audit identified pre-existing staged and modified files in the working tree, which have been preserved intact without modification:

| Area | File Path | Status | Context |
| :--- | :--- | :--- | :--- |
| **Renderer CSS** | `src/renderer/src/assets/main.css` | Staged (`M`) | Bot configuration form & policy pill CSS adjustments |
| **Bot Forms** | `src/renderer/src/components/bots/BotConfigurationForm.tsx` | Staged (`M`) | Provider connection & response policy metadata wiring |
| **Bot Tests** | `src/renderer/src/components/bots/BotConfigurationForm.test.tsx` | Staged (`M`) | Dynamic model discovery and response policy tests |
| **Bot Meta** | `src/renderer/src/components/bots/bot-tools-meta.ts` | Staged (`M`) | Tool definitions and documentation mappings |
| **Settings UI** | `src/renderer/src/components/settings/AddProviderConnectionDialog.tsx` | Staged (`M`) | Provider connection dialog updates |
| **Settings UI** | `src/renderer/src/components/settings/PrivacyTransparencySection.tsx` | Staged (`M`) | Privacy transparency section updates |
| **Settings UI** | `src/renderer/src/components/settings/ProviderConnectionCard.tsx` | Staged (`M`) | Connection card metadata updates |
| **Settings UI** | `src/renderer/src/components/settings/ProviderConnections.test.tsx` | Staged (`M`) | Provider settings test suites |
| **Settings UI** | `src/renderer/src/components/settings/ProviderPrivacyInformation.tsx` | Staged (`M`) | Provider privacy policy disclosures |
| **Settings UI** | `src/renderer/src/components/settings/TestProviderConnectionDialog.tsx` | Staged (`M`) | Connection testing modal |
| **Chat Hooks** | `src/renderer/src/hooks/useBotConversation.ts` | Staged (`M`) | Canonical conversation hook |
| **Shared** | `src/shared/providers.ts` | Staged (`M`) | Provider model types and catalog definitions |
| **Main Process** | `src/main/...` (various files) | Staged (`M`/`new`) | Phase 13 xAI provider integration, diagnostic sanitizer, secret scanner |
| **Documentation** | `docs/phase-13/...` | Staged / Untracked | Phase 13 readiness reports |

> [!IMPORTANT]
> **Zero Source Code Changes Guarantee:** During this audit and preparation task, no application source files, styles, hooks, or assets in `src/` were altered. All existing staged and unstaged work remains untouched.

---

## 2. Complete Page and Screen Inventory

The Renderer application is organized as a single-page application powered by `react-router-dom` (HashRouter). The complete inventory of screens, pages, and interactive views includes:

### 2.1 Application Shell & Navigation
- **Primary Layout (`AppLayout.tsx`):** Fixed dark sidebar (`.app-sidebar`) paired with scrollable main viewport (`.main-viewport`).
- **Sidebar Navigation (`Sidebar.tsx`):**
  - Brand header with icon and workspace name.
  - Active Knowledge Base section with name, link to active KB overview, and quick-switcher toggle button (`.sidebar-workspace-switcher-trigger`).
  - Quick-Switcher popover dropdown (`.workspace-switcher-dropdown`) listing non-archived Knowledge Bases with active checks and a direct link to Manage Knowledge Bases.
  - Main navigation links: Home (`/home`), Knowledge Bases (`/knowledge-bases`), Activity (`/activity`), Settings (`/settings`).
  - Sidebar footer with version tag.

### 2.2 Global Top-Level Pages
1. **Home Landing Page (`HomePage.tsx`):**
   - Welcomes user to the workspace.
   - Empty state card with "Explore Knowledge Bases" primary link.
2. **Knowledge Bases Dashboard (`KnowledgeBasesPage.tsx`):**
   - Header with page title, description, and primary action buttons ("Import Archive", "Create Knowledge Base").
   - Filter and search toolbar: text search query input and segmented status filter pills ("All", "Active", "Archived").
   - Dynamic Knowledge Base cards grid (`KnowledgeBaseCard.tsx`):
     - Workspace name, active status badge, current workspace indicator badge.
     - Description snippet, creation and update timestamps.
     - "Open Workspace" primary action, inline status indicator.
     - Icon action buttons: Edit name/description, Archive/Unarchive, and Delete.
   - Lifecycle Dialogs:
     - `CreateKnowledgeBaseModal.tsx` — Modal form with name and description validation.
     - `EditKnowledgeBaseModal.tsx` — Modal for editing existing KB metadata.
     - `ArchiveKnowledgeBaseDialog.tsx` — Confirmation dialog explaining archive semantics.
     - `DeleteKnowledgeBaseModal.tsx` — Danger confirmation modal requiring typing KB name.
     - `ImportKnowledgeBaseModal.tsx` — Wizard modal for selecting, previewing, and importing `.tar.gz` archives.
     - `ExportKnowledgeBaseModal.tsx` — Export modal for generating self-contained archive bundles.
3. **Global Activity Page (`ActivityPage.tsx`):**
   - Header with activity description.
   - Activity stream or empty state card ("No activity yet").
4. **Settings Page (`SettingsPage.tsx`):**
   - Page header.
   - `ProviderConnectionsSection.tsx` — Management of AI provider accounts (OpenAI, Anthropic, Gemini, Groq, xAI, Perplexity, OpenRouter).
     - Provider connection cards (`ProviderConnectionCard.tsx`) with provider name, model count, encryption badge, and action buttons (Test, Replace Key, Edit Label, Remove).
     - `AddProviderConnectionDialog.tsx` — Wizard for choosing provider, entering credentials, testing, and saving.
     - `TestProviderConnectionDialog.tsx` — Interactive latency and credential testing modal.
     - `ReplaceProviderCredentialDialog.tsx` — Re-keying modal.
     - `EditProviderLabelDialog.tsx` — Custom label editing modal.
     - `RemoveProviderConnectionDialog.tsx` — Connection removal confirmation dialog.
     - `ProviderPrivacyInformation.tsx` — Provider-specific privacy, retention, and billing disclosures.
   - `DatabaseHealthSection.tsx` — Local SQLite WAL-mode integrity indicators, foreign key verification, database size, and optimization controls.
   - `PrivacyTransparencySection.tsx` — Local filesystem storage metrics, zero-telemetry guarantees, and native OS folder launch buttons.

### 2.3 Knowledge Base Workspace Tabs (`KnowledgeBaseWorkspaceLayout.tsx`)
Nested under `/knowledge-bases/:kbId`:
- **Workspace Breadcrumbs:** Top navigation breadcrumb trail (`Knowledge Bases / <KB Name> / <Active Tab>`).
- **Workspace Header:** KB title, Active badge, Current Workspace indicator badge, description text.
- **Tab Bar (`.workspace-tab-bar`):** Five tabs with icons:
  1. **Overview Tab (`WorkspaceOverviewTab.tsx`):**
     - Welcome banner with Sparkles icon, description, and Refresh button.
     - Three metric summary cards:
       - *Specialized Bots Card:* Total count, active count, archived count, and direct link.
       - *Knowledge Documents Card:* Total count, ready status, total size in bytes, and direct link.
       - *Indexing Summary Card:* Total chunks indexed, tokens indexed, last indexed timestamp, and status.
     - Recent Activity Feed (`KnowledgeBaseRecentActivity.tsx`): List of recent document ingestions and bot mutations.
  2. **Knowledge Tab (`WorkspaceKnowledgeTab.tsx`):**
     - Panel header with Refresh button and "Import Document" button.
     - `DocumentSearchBar.tsx` — Full-text search query input with immediate and debounce execution.
     - `DocumentSearchResults.tsx` — FTS5 highlighted snippets, chunk ranks, and matching scores.
     - `DocumentListTable.tsx` — Tabular inventory of ingested files with columns: Document Name, Format badge, Size, Chunks count, Status badge, and Actions (Preview, Reindex, Delete).
     - Modals:
       - `DocumentPreviewModal.tsx` — Multi-tab modal displaying extracted text blocks, layout preservation reports, and citation chunks.
       - `DocumentDeleteConfirmModal.tsx` — Document deletion confirmation dialog.
       - `DocumentDuplicateModal.tsx` — Duplicate document resolution modal.
  3. **Bots Tab (`WorkspaceBotsPage.tsx`):**
     - Panel header with Refresh and "Create Bot" buttons.
     - Filter toolbar: All, Active, Archived filters with live counts.
     - `BotList.tsx` rendering `BotCard.tsx` cards:
       - Bot name, active/archived status badge, Response Policy pill (e.g. `KB First (Balanced)`).
       - Bot description.
       - Model badge (with CPU icon and model identifier code), Connection status badge.
       - Tool permission badges (wrench icons) for each enabled tool.
       - Action buttons: "Open Chat / Select", "Memories", "Edit", "Archive / Restore", "Delete".
     - Modals:
       - `CreateBotModal.tsx` wrapping `BotConfigurationForm.tsx`.
       - `EditBotModal.tsx` wrapping `BotConfigurationForm.tsx`.
       - `BotArchiveDialog.tsx` & `BotUnarchiveDialog.tsx`.
       - `BotDeleteDialog.tsx`.
  4. **Activity Tab (`WorkspaceActivityTab.tsx`):**
     - Scoped audit timeline for the active Knowledge Base.
  5. **Settings Tab (`WorkspaceSettingsTab.tsx`):**
     - Scoped Knowledge Base configuration, archive triggers, and export tools.

### 2.4 Unified Chat & Agent Workspace (`BotConversationsWorkspacePage.tsx`)
Nested under `/knowledge-bases/:kbId/bots/:botId/conversations`:
- **Workspace Subheader:**
  - "Back to Bots" button.
  - Bot name, Active badge, Response Policy badge (e.g. `KB Only Strict`, `KB First`, `General Fallback`), model code tag, and description.
  - View switcher segmented button: "Chat" vs "Memories".
- **Chat Main View:**
  - Conversation subheader: Conversation title, message count, threads/segments count, Refresh button, "Clear Conversation" danger button.
  - Diagnostic / Error banners: Cancellation notices, Generation error alert with "Retry" action, Agent task error alert, Citation resolution error alert.
  - `ConversationMessageList.tsx`:
    - `ConversationEmptyState.tsx` — Shown when no messages exist.
    - Segment dividers (`.chat-segment-divider`) showing thread sequence numbers and timestamps.
    - `ConversationMessage.tsx`:
      - Sender avatar / role badge (User vs Bot Name with Bot icon).
      - Execution mode pill (`Agent Task`).
      - Grounding provenance pill (`KB Evidence`, `Partial KB + General AI`, `General AI Fallback`).
      - Interrupted / Partial status pill.
      - Message bubble: User bubble (blue background, right-aligned) vs Assistant bubble (white card, left-aligned).
      - Markdown content (`MarkdownMessageContent.tsx`) with syntax-highlighted code blocks (`CodeBlock.tsx`), copy buttons, and inline citation markers (`[1]`, `[2]`).
      - Interactive Knowledge Base Citation chips (`[1] filename.pdf p.3`) triggering `DocumentPreviewModal`.
      - Collapsible Claim Provenance Inspector with claim-level validation status badges (`KB Supported`, `Partial Support`, `General AI`, `Unsupported`).
      - External Web Sources section (Perplexity / Gemini citations) with teal chips and external link icons.
      - Workspace Evidence section (inspected local files).
      - Collapsible Task Activity section (`ToolExecutionCard.tsx`) showing tool execution sequences, status, duration, and arguments.
      - "Save as Memory" button on assistant responses.
    - Streaming preview bubble (`StreamingAssistantBubble`) with live pulsing cursor.
    - Scroll-to-bottom floating jump button with unread indicator.
  - Fixed Bottom Composer (`ConversationComposer.tsx`):
    - Mode selector toggle: "Chat" vs "Agent Task" pills.
    - Agent capability context panel: lists enabled tools or displays warning if no tools are enabled.
    - Workspace folder authorization checkbox (for inspecting native directories).
    - Auto-resizing textarea with keyboard shortcuts (Enter to send, Shift+Enter for new line).
    - Send / Stop generation buttons.
- **Bot Memories View (`BotMemorySection.tsx`):**
  - Section header: Icon, title, description, Refresh, and "+ Add Memory" button.
  - Conversation Memory Budget card: Progress bar showing active estimated token consumption vs safety ceiling (1,500 tokens).
  - Memory filter tabs ("All", "Pinned", "Notes") and search input.
  - `BotMemoryList.tsx` rendering `BotMemoryCard.tsx`:
    - Memory type pill (`Pinned Instruction` vs `User Note`).
    - Estimated token badge.
    - Content snippet.
    - Actions: Pin/Unpin, Edit (`BotMemoryEditor.tsx`), Delete (`BotMemoryDeleteDialog.tsx`).
- **Modals in Chat View:**
  - `ClearConversationDialog.tsx` — Confirmation modal explaining preserved KB and bot data.
  - `SaveReportApprovalModal.tsx` — Human-in-the-loop modal reviewing report markdown before saving.
  - `TaskSummaryMemoryProposalModal.tsx` — Proposes completed task findings as Bot Memory.

---

## 3. Main Component Hierarchy

```mermaid
graph TD
  App[App.tsx - HashRouter & KnowledgeBaseProvider]
  AppLayout[AppLayout.tsx - Shell]
  Sidebar[Sidebar.tsx]
  MainViewport[main.main-viewport]

  App --> AppLayout
  AppLayout --> Sidebar
  AppLayout --> MainViewport

  Sidebar --> Brand[Brand Header]
  Sidebar --> WorkspaceSwitcher[Workspace Indicator & Quick-Switcher]
  Sidebar --> NavLinks[Nav: Home, KBs, Activity, Settings]

  MainViewport --> Routes{Hash Routes}

  Routes -->|/home| HomePage[HomePage.tsx]
  Routes -->|/knowledge-bases| KBsPage[KnowledgeBasesPage.tsx]
  Routes -->|/activity| GlobalActivity[ActivityPage.tsx]
  Routes -->|/settings| SettingsPage[SettingsPage.tsx]
  Routes -->|/knowledge-bases/:kbId| KBWorkspace[KnowledgeBaseWorkspaceLayout.tsx]

  KBsPage --> KBCardList[KnowledgeBaseCard.tsx List]
  KBsPage --> CreateKBModal[CreateKnowledgeBaseModal.tsx]
  KBsPage --> EditKBModal[EditKnowledgeBaseModal.tsx]
  KBsPage --> ImportKBModal[ImportKnowledgeBaseModal.tsx]

  KBWorkspace --> KBBreadcrumbs[Breadcrumb Navigation]
  KBWorkspace --> KBHeader[Workspace Header & Status Badges]
  KBWorkspace --> KBTabBar[Workspace Tab Bar]
  KBWorkspace --> KBTabOutlet[Tab Content Outlet]

  KBTabOutlet -->|overview| OverviewTab[WorkspaceOverviewTab.tsx]
  KBTabOutlet -->|knowledge| KnowledgeTab[WorkspaceKnowledgeTab.tsx]
  KBTabOutlet -->|bots| BotsTab[WorkspaceBotsPage.tsx]
  KBTabOutlet -->|activity| KBActivityTab[WorkspaceActivityTab.tsx]
  KBTabOutlet -->|settings| KBSettingsTab[WorkspaceSettingsTab.tsx]
  KBTabOutlet -->|bots/:botId/conversations| ChatWorkspace[BotConversationsWorkspacePage.tsx]

  OverviewTab --> MetricCards[Specialized Bots, Documents, Indexing Summary]
  OverviewTab --> RecentActivity[KnowledgeBaseRecentActivity.tsx]

  KnowledgeTab --> DocSearch[DocumentSearchBar.tsx]
  KnowledgeTab --> DocTable[DocumentListTable.tsx]
  KnowledgeTab --> DocPreview[DocumentPreviewModal.tsx]

  BotsTab --> BotCards[BotCard.tsx List]
  BotsTab --> CreateBotModal[CreateBotModal.tsx -> BotConfigurationForm.tsx]
  BotsTab --> EditBotModal[EditBotModal.tsx -> BotConfigurationForm.tsx]

  ChatWorkspace --> ChatHeader[Bot Meta, Mode & View Switcher]
  ChatWorkspace --> ViewChat[Chat View]
  ChatWorkspace --> ViewMemories[Memories View - BotMemorySection.tsx]

  ViewChat --> MessageList[ConversationMessageList.tsx]
  MessageList --> Messages[ConversationMessage.tsx]
  Messages --> MarkdownContent[MarkdownMessageContent.tsx]
  MarkdownContent --> CodeBlocks[CodeBlock.tsx - Prism]
  Messages --> Citations[KB Citation Chips]
  Messages --> WebSources[External Web Source Chips]
  Messages --> Claims[Claim Provenance Inspector]
  Messages --> ToolCards[ToolExecutionCard.tsx]
  ViewChat --> Composer[ConversationComposer.tsx]
  ViewChat --> ApprovalModal[SaveReportApprovalModal.tsx]

  SettingsPage --> ProviderConnections[ProviderConnectionsSection.tsx]
  ProviderConnections --> ProviderCard[ProviderConnectionCard.tsx]
  ProviderConnections --> AddConnection[AddProviderConnectionDialog.tsx]
  SettingsPage --> DBHealth[DatabaseHealthSection.tsx]
  SettingsPage --> PrivacyInfo[PrivacyTransparencySection.tsx]
```

---

## 4. Existing Styling Architecture

### 4.1 CSS File Organization
The styling architecture consists of two global CSS files bundled via Vite:
1. `src/renderer/src/assets/base.css` (56 lines) — CSS reset, root CSS custom properties, base font family, and global tag styles.
2. `src/renderer/src/assets/main.css` (2,914 lines) — Monolithic CSS stylesheet organized by phase implementation steps.

There are **no CSS modules**, **no Tailwind CSS utility classes**, and **no styled-components/CSS-in-JS libraries**.

### 4.2 Content Security Policy Constraints
In `electron.vite.config.ts`, Vite injects a strict Content-Security-Policy meta tag:
- **Development:** `style-src 'self' 'unsafe-inline'`
- **Production:** `style-src 'self'` (strict lockdown; inline styles are blocked or restricted in hardened production builds).

> [!WARNING]
> **Production CSP Vulnerability in Current Codebase:** A substantial number of components (especially `BotConversationsWorkspacePage.tsx`, `ConversationMessage.tsx`, `ConversationComposer.tsx`, and `BotMemorySection.tsx`) use extensive React `style={{ ... }}` inline style objects. In hardened production CSP (`style-src 'self'`), inline styles can trigger CSP violations or fail to render unless refactored into structured CSS classes.

---

## 5. Current Design-System Analysis

### 5.1 Color Variables in `base.css`
The current variables defined in `:root` are minimal:

```css
:root {
  --color-sidebar-bg: #192638;
  --color-sidebar-hover: #26374b;
  --color-sidebar-active: rgba(52, 120, 246, 0.16);
  --color-sidebar-border: #22344d;
  --color-sidebar-text: #f1f5f9;
  --color-sidebar-muted: #94a3b8;
  --color-sidebar-dim: #64748b;

  --color-main-bg: #f7f8fa;
  --color-surface: #ffffff;
  --color-text-primary: #182230;
  --color-text-secondary: #667085;
  --color-accent: #3478f6;
  --color-accent-hover: #2563eb;
  --color-border: #e6e9ef;

  --radius-sm: 4px;
  --radius-md: 6px;
  --radius-lg: 10px;

  --font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Fira Sans', 'Droid Sans', 'Helvetica Neue', sans-serif;
}
```

### 5.2 Identified Design Inconsistencies & Usability Issues

The audit evaluated the 14 mandatory design system aspects:

1. **Inconsistent Colors:**
   - *Primary Blue:* `--color-accent` is defined as `#3478f6` with hover `#2563eb`. Across components and `main.css`, at least 8 conflicting blue hues are used: `#2563eb`, `#1d4ed8`, `#1e40af`, `#3b82f6`, `#eff6ff`, `#f0f7ff`, `#dbeafe`, and `#93c5fd`.
   - *Neutrals & Grays:* Arbitrary grays (`#182230`, `#667085`, `#e6e9ef`, `#f7f8fa`) are mixed with Tailwind Slate (`#0f172a`, `#1e293b`, `#334155`, `#475569`, `#64748b`, `#94a3b8`, `#cbd5e1`, `#e2e8f0`, `#f1f5f9`, `#f8fafc`).
   - *Semantic Feedback Colors:* Success greens vary between `#16a34a`, `#15803d`, `#166534`, `#22c55e`, `#f0fdf4`, and `#bbf7d0`. Warnings range from `#b45309`, `#f59e0b`, `#fffbeb`, to `#fde68a`. Errors range from `#b91c1c`, `#991b1b`, `#ef4444`, to `#fef2f2`.
   - *Theme Imbalance:* An aggressive dark navy sidebar (`#192638`) abuts stark pure white main panels (`#ffffff`), producing an unbalanced two-tone interface.
2. **Inconsistent Typography:**
   - Font sizes jump with no cohesive modular scale: `24px` (page titles), `17px` (empty state headings), `16px` (panel titles), `14.5px` (conversation titles), `13.5px` (chat messages), `12.5px` (tool titles and memory cards), `11.5px` (badges and timestamps), `10.5px` (citation chips), and `10px` (execution mode pills).
   - Monospace typography is declared repeatedly with hardcoded font stacks (`ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`) rather than a shared `--font-mono` token.
3. **Inconsistent Spacing:**
   - Top-level page containers use `40px 48px` padding.
   - Workspace headers use `24px 32px` or `12px 20px`.
   - Modals use `18px 24px` or `20px`.
   - Composer uses `16px 20px`.
   - Chat bubbles use `12px 16px`.
   - This creates jarring vertical misalignment as users navigate between tabs.
4. **Inconsistent Button Styling:**
   - While `.btn`, `.btn-primary`, and `.btn-secondary` exist in `main.css`, components repeatedly apply ad-hoc inline overrides (`style={{ padding: '3px 8px', fontSize: '11.5px' }}`).
   - *Destructive Actions:* In `BotMemoryCard`, Delete is a solid filled red button (`#ef4444` background with white text). In `DocumentListTable` and `BotCard`, Delete is an outlined button with red border and red text (`btn-secondary text-danger`).
   - "Back to Bots" looks like a standalone card with an arrow rather than a cohesive navigation link.
5. **Inconsistent Input Styling:**
   - Standard modal forms use `.form-input` with rounded borders, while search bars use custom wrapper divs with absolute positioning, and the conversation composer uses a raw textarea with inline styling.
6. **Inconsistent Dialog Patterns:**
   - Standard dialogs use `.modal-backdrop` and `.modal-dialog` (max-width `520px`).
   - Complex dialogs (`DocumentPreviewModal`, `SaveReportApprovalModal`, `ImportKnowledgeBaseModal`) introduce conflicting inline modal sizes (`max-width: 720px`, `max-width: 900px`) and differing header layouts.
7. **Inconsistent Card Elevations & Containers:**
   - Knowledge Base cards use prominent border highlights and drop shadows.
   - Bot cards use a different border color and layout.
   - Overview metric cards in `WorkspaceOverviewTab` lack enclosing containers, appearing as floating text columns.
   - Tool execution cards use a custom border-radius and disclosure chevron.
8. **Poor Visual Hierarchy:**
   - Multiple badges compete for attention simultaneously (e.g., "Active" green badge, "✓ Current Workspace" green badge, "KB First (Balanced)" blue badge, and model ID all in a single header row).
   - In Chat mode, the conversation title is small (`14.5px`), while outer Knowledge Base breadcrumbs dominate the page.
9. **Excessive Visual Density vs. Unnecessary Whitespace:**
   - In narrow layouts (900px), a fixed 240px sidebar leaves only 660px for the workspace, causing message composer controls to wrap awkwardly.
   - In wide layouts (1440px), chat bubbles stretch across 1,000+ pixels, degrading reading comfort.
   - Large blank areas appear on the right side of Bot cards and Overview tabs.
10. **Poor Navigation Clarity:**
    - Dual "Activity" entries: Global `/activity` in the sidebar vs. Scoped `/knowledge-bases/:kbId/activity` in the workspace tab bar create user confusion.
    - The active Knowledge Base indicator in the sidebar truncates names aggressively without tooltip support.
11. **Accessibility and Contrast Deficiencies:**
    - Dark sidebar text (`#64748b` on `#192638`) fails WCAG AA contrast (contrast ratio ~2.8:1, below the 4.5:1 requirement).
    - Status badges with light text on pastel backgrounds (`#166534` on `#bbf7d0`) have borderline contrast.
    - Small 10px font sizes in claim provenance badges and execution pills impair legibility.
12. **Responsive Layout Problems:**
    - The sidebar is fixed at 240px without collapse or drawer support.
    - Markdown tables force horizontal page expansion if not wrapped in `.chat-table-wrapper`.
    - Modal dialogs risk vertical clipping on short screens (< 700px height).
13. **Duplicate Styling Patterns:**
    - Inline badge styling (`display: inline-flex; border-radius: 999px; font-size: 10px; font-weight: 500;`) is copy-pasted across 6 different components instead of referencing a shared badge component.
14. **Lack of Dark/Light Theme System:**
    - No `prefers-color-scheme` support.
    - The application has hardcoded light backgrounds for content and hardcoded dark backgrounds for the sidebar and code blocks, making a true dark mode impossible without centralized design tokens.

---

## 6. Screenshots and Visual Inspection Evidence

Visual inspection was performed by running the built application under Electron (version 44.10.2 / Chromium 152) and capturing real PNG screenshots across all major views and viewport widths.

### 6.1 Captured Visual Evidence Inventory

All screenshots are stored in `docs/ui-modernization/screenshots/`:

| Screen / View | File Path | Resolution | Key Visual Observations |
| :--- | :--- | :--- | :--- |
| **Home Page** | [01-home-page.png](./screenshots/01-home-page.png) | 1200 × 800 | Clean application shell, dark navy sidebar, Home route container. |
| **Knowledge Bases Dashboard** | [02-knowledge-bases-dashboard.png](./screenshots/02-knowledge-bases-dashboard.png) | 1200 × 800 | Active KB card with bright blue border (`#3b82f6`); inactive card; filter pills; search bar. |
| **Workspace Overview** | [03-workspace-overview.png](./screenshots/03-workspace-overview.png) | 1200 × 800 | Welcome card with Sparkles icon; 3 metric cards; floating text columns; recent activity feed. |
| **Knowledge Documents** | [04-workspace-knowledge.png](./screenshots/04-workspace-knowledge.png) | 1200 × 800 | Document table with format pills (MD), file sizes, chunk counts, green completed pills, action buttons. |
| **AI Bots Tab** | [05-workspace-bots.png](./screenshots/05-workspace-bots.png) | 1200 × 800 | Bot cards with response policy pills, model codes, tool pills (snake_case vs title case), action buttons. |
| **Bot Chat Workspace** | [06-bot-chat.png](./screenshots/06-bot-chat.png) | 1200 × 800 | Assistant message bubble; syntax-highlighted code block; citation chips; claim provenance toggle; web sources; composer. |
| **Bot Memories Workspace** | [07-bot-memories.png](./screenshots/07-bot-memories.png) | 1200 × 800 | Memory budget progress bar; pinned instruction cards; user note cards; solid red Delete buttons. |
| **Activity Page** | [08-activity-page.png](./screenshots/08-activity-page.png) | 1200 × 800 | Global activity empty state card. |
| **Settings Page** | [09-settings-page.png](./screenshots/09-settings-page.png) | 1200 × 800 | Provider connection cards; encryption badges; test/replace/edit/remove buttons; privacy disclosures. |
| **Chat Narrow Viewport** | [10-bot-chat-narrow-900x670.png](./screenshots/10-bot-chat-narrow-900x670.png) | 900 × 670 | Fixed 240px sidebar constrains workspace; composer placeholder text truncates; cramped layout. |
| **Chat Wide Viewport** | [11-bot-chat-wide-1440x900.png](./screenshots/11-bot-chat-wide-1440x900.png) | 1440 × 900 | Message bubble stretches across 1,000+ px; prose readability degrades; excessive white space. |
| **Create KB Modal** | [12-modal-create-knowledge-base.png](./screenshots/12-modal-create-knowledge-base.png) | 1200 × 800 | Modal backdrop dimming over Knowledge Bases dashboard. |
| **Add Provider Modal** | [13-modal-add-provider-connection.png](./screenshots/13-modal-add-provider-connection.png) | 1200 × 800 | Provider connection modal trigger over Settings page. |

---

## 7. Recommended Visual Direction

The visual direction for the modernized Local Bots interface is **"Refined Precision Workspace"** — an intentional, high-density yet breathable desktop interface inspired by modern engineering tools (VS Code, Linear, Raycast, and GitHub Desktop).

### 7.1 Core Design Pillars

1. **Information Density with Breathability:**
   - Compact table rows, crisp borders, and subtle fills that maximize useful screen space for complex documentation, logs, and agent tools while maintaining comfortable line heights and whitespace.
2. **Harmonious Two-Tone or Unified Shell:**
   - Transition the sidebar from harsh dark navy (`#192638`) into a refined, low-contrast neutral surface (`#0f172a` in dark mode or a subtle tinted slate `#f8fafc` in light mode) that blends seamlessly with the main canvas.
3. **Typography for Long Working Sessions:**
   - Strict adherence to an 8-point modular typography scale.
   - Standardized monospace font family (`JetBrains Mono`, `SF Mono`, `Cascadia Code`, or `Menlo`) for all model identifiers, tokens, citations, code blocks, and hashes.
   - Max-width bounds on prose (`68ch` to `76ch`) inside message bubbles to prevent unreadable horizontal stretching on large monitors.
4. **Distinct Chat vs. Agent Visual Language:**
   - *Chat Mode:* Human-centric conversational interface with soft message bubbles, inline citations, and clean formatting.
   - *Agent Task Mode:* Distinct workbench aesthetics with subtle purple/indigo accents, iteration progress indicators, structured tool call cards, parameter inspectors, and human-in-the-loop approval gates.
5. **Subtle Elevation & Border Hierarchy:**
   - Replace inconsistent drop shadows with crisp `1px` border lines using subtle alpha channels (`rgba(0,0,0,0.06)` in light, `rgba(255,255,255,0.08)` in dark), paired with very subtle elevation (`0 1px 2px rgba(0,0,0,0.04)`).

---

## 8. Reusable Design System Proposal

The design system will be established as a unified set of CSS custom properties in `src/renderer/src/assets/base.css`, supporting both Light and Dark modes via `data-theme="dark"` or `@media (prefers-color-scheme: dark)`.

### 8.1 Design Tokens Specification

```css
:root {
  /* Brand / Primary Accent (Indigo-Blue) */
  --color-primary-50: #eef2ff;
  --color-primary-100: #e0e7ff;
  --color-primary-200: #c7d2fe;
  --color-primary-500: #6366f1;
  --color-primary-600: #4f46e5;
  --color-primary-700: #4338ca;

  /* Neutrals (Light Mode Canvas) */
  --color-bg-app: #f8fafc;
  --color-bg-sidebar: #f1f5f9;
  --color-bg-surface: #ffffff;
  --color-bg-surface-elevated: #ffffff;
  --color-bg-surface-subtle: #f8fafc;
  --color-bg-surface-hover: #f1f5f9;
  --color-bg-surface-active: #e2e8f0;

  /* Borders */
  --color-border-subtle: #f1f5f9;
  --color-border-default: #e2e8f0;
  --color-border-strong: #cbd5e1;
  --color-border-focus: #6366f1;

  /* Typography Colors */
  --color-text-primary: #0f172a;
  --color-text-secondary: #475569;
  --color-text-muted: #64748b;
  --color-text-dim: #94a3b8;
  --color-text-inverse: #ffffff;

  /* Semantic Feedback Colors */
  --color-success-bg: #f0fdf4;
  --color-success-border: #bbf7d0;
  --color-success-text: #15803d;

  --color-warning-bg: #fffbeb;
  --color-warning-border: #fde68a;
  --color-warning-text: #b45309;

  --color-error-bg: #fef2f2;
  --color-error-border: #fecaca;
  --color-error-text: #b91c1c;

  --color-info-bg: #eff6ff;
  --color-info-border: #bfdbfe;
  --color-info-text: #1d4ed8;

  /* Agent Task Accent (Violet/Purple) */
  --color-agent-bg: #faf5ff;
  --color-agent-border: #e9d5ff;
  --color-agent-text: #7e22ce;
  --color-agent-accent: #8b5cf6;

  /* External Web Source Accent (Teal) */
  --color-web-bg: #f0fdfa;
  --color-web-border: #99f6e4;
  --color-web-text: #0f766e;

  /* Typography Scale */
  --font-family-sans: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  --font-family-mono: 'JetBrains Mono', 'SF Mono', 'Cascadia Code', Consolas, Menlo, monospace;

  --text-xs: 11px;
  --text-sm: 12.5px;
  --text-base: 13.5px;
  --text-md: 15px;
  --text-lg: 17px;
  --text-xl: 20px;
  --text-2xl: 24px;

  --font-weight-regular: 400;
  --font-weight-medium: 500;
  --font-weight-semibold: 600;
  --font-weight-bold: 700;

  /* Spacing Scale */
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;
  --space-8: 32px;
  --space-10: 40px;

  /* Radii */
  --radius-xs: 3px;
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 12px;
  --radius-full: 9999px;

  /* Shadows */
  --shadow-xs: 0 1px 2px rgba(15, 23, 42, 0.04);
  --shadow-sm: 0 1px 3px rgba(15, 23, 42, 0.08), 0 1px 2px rgba(15, 23, 42, 0.04);
  --shadow-md: 0 4px 6px -1px rgba(15, 23, 42, 0.08), 0 2px 4px -2px rgba(15, 23, 42, 0.04);
  --shadow-lg: 0 10px 15px -3px rgba(15, 23, 42, 0.08), 0 4px 6px -4px rgba(15, 23, 42, 0.04);

  /* Transitions */
  --transition-fast: 120ms ease;
  --transition-normal: 180ms ease;
}
```

### 8.2 Standardized Component Variants
- **Buttons:**
  - `btn btn-primary`: Filled indigo button (`--color-primary-600`), white text, subtle hover brightness.
  - `btn btn-secondary`: Neutral surface, subtle border (`--color-border-default`), hover surface-hover.
  - `btn btn-ghost`: Transparent background, hover surface-subtle.
  - `btn btn-danger`: Destructive variant with subtle red surface in secondary or filled red in primary.
  - `btn btn-sm` (height 28px), `btn btn-md` (height 34px), `btn btn-xs` (height 24px).
- **Status Pills & Badges:**
  - Standardized `.status-pill` base class with modifier classes: `.status-pill-success`, `.status-pill-warning`, `.status-pill-error`, `.status-pill-info`, `.status-pill-agent`.
- **Form Controls:**
  - Standardized `.form-input` and `.form-textarea` with consistent focus ring (`box-shadow: 0 0 0 2px var(--color-primary-100)`).
- **Modal Dialogs:**
  - Standardized `.modal-backdrop` with backdrop blur and `.modal-dialog` with max-height `85vh` and clean flex header, scrollable body, and action footer.

---

## 9. UI Modernization Roadmap

The modernization will be executed in **11 small, independently verifiable steps**. Each step targets a self-contained visual area, has strict file boundaries, preserves all functional behavior, and validates against the regression test suite.

```mermaid
flowchart TD
  S1[UI Step 1: Design Tokens & Base Typography] --> S2[UI Step 2: Application Shell & Sidebar]
  S2 --> S3[UI Step 3: Knowledge Bases Dashboard & Cards]
  S3 --> S4[UI Step 4: Workspace Shell, Tabs & Overview]
  S4 --> S5[UI Step 5: Knowledge Documents & Search Table]
  S5 --> S6[UI Step 6: Workspace AI Bots & Configuration Forms]
  S6 --> S7[UI Step 7: Chat Workspace Layout & Message Timeline]
  S7 --> S8[UI Step 8: Composer, CodeBlocks, Citations & Streaming]
  S8 --> S9[UI Step 9: Agent Task Experience & Approval Modals]
  S9 --> S10[UI Step 10: Provider Settings & Privacy Transparency]
  S10 --> S11[UI Step 11: Responsive, Accessibility & Visual Polish Audit]
```

### Step-by-Step Breakdown

#### UI Step 1: Global Design Tokens & Base Typography
- **Scope:** Define complete CSS custom properties in `base.css` (colors, spacing, typography, radii, shadows, animations). Normalize reset and global HTML element defaults.
- **Allowed Files:** `src/renderer/src/assets/base.css`, `src/renderer/src/assets/main.css`.
- **Forbidden Changes:** No React component markup or props changes.
- **Visual Criteria:** Consistent background colors, base font family, and CSS variable availability.
- **Regression Tests:** `App.test.tsx`.

#### UI Step 2: Application Shell & Sidebar
- **Scope:** Modernize `.app-shell`, `.app-sidebar`, brand mark, quick-switcher card, switcher popover menu, and navigation links.
- **Allowed Files:** `src/renderer/src/components/layout/AppLayout.tsx`, `src/renderer/src/components/layout/Sidebar.tsx`, `main.css`.
- **Forbidden Changes:** Preserve active KB context synchronization, quick-switcher click handlers, and route NavLinks.
- **Visual Criteria:** Refined sidebar palette, crisp active indicators, readable typography, responsive quick-switcher dropdown.
- **Regression Tests:** `src/renderer/src/App.test.tsx`, `src/renderer/src/contexts/KnowledgeBaseContext.test.tsx`.

#### UI Step 3: Knowledge Bases Dashboard & Cards
- **Scope:** Restyle `KnowledgeBasesPage.tsx`, `KnowledgeBaseCard.tsx`, search bar, and filter pills.
- **Allowed Files:** `src/renderer/src/pages/KnowledgeBasesPage.tsx`, `src/renderer/src/components/kb/KnowledgeBaseCard.tsx`, `main.css`.
- **Forbidden Changes:** Preserve search filtering logic, unarchive/archive/delete callbacks, and modal open states.
- **Visual Criteria:** Polished grid of KB cards, clear active workspace ring, unified action button rows.
- **Regression Tests:** `src/renderer/src/pages/KnowledgeBasesPage.test.tsx`.

#### UI Step 4: Workspace Shell, Tabs & Overview
- **Scope:** Modernize `KnowledgeBaseWorkspaceLayout.tsx`, breadcrumb bar, tab bar, and `WorkspaceOverviewTab.tsx` metric cards and recent activity feed.
- **Allowed Files:** `src/renderer/src/components/kb/KnowledgeBaseWorkspaceLayout.tsx`, `src/renderer/src/pages/workspace/WorkspaceOverviewTab.tsx`, `src/renderer/src/components/kb/KnowledgeBaseRecentActivity.tsx`, `main.css`.
- **Forbidden Changes:** Preserve outlet context, tab routing, workspace activation IPC calls, and refresh hooks.
- **Visual Criteria:** Balanced header, tab pills with active highlight, elevated summary metric cards, clean activity timeline.
- **Regression Tests:** `src/renderer/src/pages/KnowledgeBaseWorkspace.test.tsx`, `src/renderer/src/pages/workspace/WorkspaceOverviewTab.test.tsx`.

#### UI Step 5: Knowledge Documents & Search Table
- **Scope:** Modernize `WorkspaceKnowledgeTab.tsx`, `DocumentSearchBar.tsx`, `DocumentSearchResults.tsx`, and `DocumentListTable.tsx`.
- **Allowed Files:** `src/renderer/src/pages/workspace/WorkspaceKnowledgeTab.tsx`, `src/renderer/src/components/documents/*`, `main.css`.
- **Forbidden Changes:** Preserve import trigger, delete confirmation, reindex execution, and FTS5 search debouncing.
- **Visual Criteria:** Clean table with alignment, format badges, progress indicators, search bar focus rings, and highlighted snippet cards.
- **Regression Tests:** `src/renderer/src/pages/workspace/WorkspaceKnowledgeTab.test.tsx`, `src/renderer/src/components/documents/DocumentPreviewModal.test.tsx`.

#### UI Step 6: Workspace AI Bots & Configuration Forms
- **Scope:** Modernize `WorkspaceBotsPage.tsx`, `BotList.tsx`, `BotCard.tsx`, and `BotConfigurationForm.tsx`.
- **Allowed Files:** `src/renderer/src/pages/workspace/WorkspaceBotsPage.tsx`, `src/renderer/src/components/bots/*`, `main.css`.
- **Forbidden Changes:** Preserve bot CRUD form validation, response policy selection, tool toggles, and dynamic model discovery.
- **Visual Criteria:** Beautiful bot cards with consistent badge styling, structured configuration form with tool checkboxes and model selector.
- **Regression Tests:** `src/renderer/src/pages/workspace/WorkspaceBotsPage.test.tsx`, `src/renderer/src/components/bots/BotConfigurationForm.test.tsx`, `src/renderer/src/components/bots/BotCard.test.tsx`.

#### UI Step 7: Chat Workspace Layout & Message Timeline
- **Scope:** Modernize `BotConversationsWorkspacePage.tsx` and `ConversationMessageList.tsx`. Fix outer page scrolling so only message list scrolls while header and composer remain anchored.
- **Allowed Files:** `src/renderer/src/pages/workspace/BotConversationsWorkspacePage.tsx`, `src/renderer/src/components/chat/ConversationMessageList.tsx`, `src/renderer/src/components/chat/ConversationEmptyState.tsx`, `main.css`.
- **Forbidden Changes:** Preserve canonical conversation 1:1 invariant, thread segments grouping, citation resolution, and clear conversation flow.
- **Visual Criteria:** Fixed header, smooth scrollable timeline, ergonomic message widths (max 72ch), elegant jump-to-bottom button.
- **Regression Tests:** `src/renderer/src/pages/workspace/BotConversationsWorkspacePage.test.tsx`, `src/renderer/src/components/chat/Step135StreamingUi.test.tsx`.

#### UI Step 8: Composer, CodeBlocks, Citations & Streaming
- **Scope:** Modernize `ConversationComposer.tsx`, `ConversationMessage.tsx`, `MarkdownMessageContent.tsx`, and `CodeBlock.tsx`.
- **Allowed Files:** `src/renderer/src/components/chat/ConversationComposer.tsx`, `src/renderer/src/components/chat/ConversationMessage.tsx`, `src/renderer/src/components/chat/MarkdownMessageContent.tsx`, `src/renderer/src/components/chat/CodeBlock.tsx`, `main.css`.
- **Forbidden Changes:** Preserve Enter/Shift+Enter key handling, streaming text preview, citation marker clicks, and markdown sanitization.
- **Visual Criteria:** Modern floating or docked composer, mode selector pills (Chat vs Agent Task), code block header with language badge and copy feedback, readable citation chips.
- **Regression Tests:** `src/renderer/src/components/chat/ConversationComposer.test.tsx`, `src/renderer/src/components/chat/MarkdownMessageContent.test.tsx`, `src/renderer/src/components/chat/ConversationMessage.perplexity.test.tsx`.

#### UI Step 9: Agent Task Experience & Approval Modals
- **Scope:** Modernize `TaskActivityTimeline.tsx`, `ToolExecutionCard.tsx`, `SaveReportApprovalModal.tsx`, `TaskSummaryMemoryProposalModal.tsx`, and `BotMemorySection.tsx`.
- **Allowed Files:** `src/renderer/src/components/agents/*`, `src/renderer/src/components/bots/memory/*`, `main.css`.
- **Forbidden Changes:** Preserve human-in-the-loop approval decisions (approve/reject), live agent event stream reconciliation, and memory budget calculations.
- **Visual Criteria:** Distinct agent workbench styling with purple accents, structured tool step cards, modal report markdown inspector, clean memory budget meter.
- **Regression Tests:** `src/renderer/src/components/agents/TaskActivityTimeline.test.tsx`, `src/renderer/src/components/agents/SaveReportApprovalModal.test.tsx`, `src/renderer/src/components/bots/memory/BotMemorySection.test.tsx`.

#### UI Step 10: Provider Settings & Privacy Transparency
- **Scope:** Modernize `SettingsPage.tsx`, `ProviderConnectionsSection.tsx`, `ProviderConnectionCard.tsx`, `DatabaseHealthSection.tsx`, `PrivacyTransparencySection.tsx`, and provider dialogs.
- **Allowed Files:** `src/renderer/src/pages/SettingsPage.tsx`, `src/renderer/src/components/settings/*`, `main.css`.
- **Forbidden Changes:** Zero exposure of plaintext API keys, preserve connection test flows, credential replacement, and storage folder launches.
- **Visual Criteria:** Elevated provider cards with model badges, health status indicators, clean privacy disclosure cards.
- **Regression Tests:** `src/renderer/src/pages/SettingsPage.test.tsx`, `src/renderer/src/components/settings/ProviderConnections.test.tsx`, `src/renderer/src/components/settings/DatabaseHealthSection.test.tsx`, `src/renderer/src/components/settings/PrivacyTransparencySection.test.tsx`.

#### UI Step 11: Responsive, Accessibility & Visual Polish Audit
- **Scope:** Final sweep across the entire application verifying responsive behavior from 900x670 to 4K displays, keyboard navigation focus rings (`:focus-visible`), contrast ratios, and edge-case overflow.
- **Allowed Files:** `src/renderer/src/assets/main.css`, `base.css`.
- **Forbidden Changes:** No logic modifications.
- **Visual Criteria:** Seamless responsive adaptation, accessible contrast ratios exceeding WCAG AA, zero clipped text or unwanted horizontal scrollbars.
- **Regression Tests:** Full renderer test suite (`46 test files, 484 tests`).

---

## 10. Files and Application Layers

### 10.1 Allowed Files for Future UI Steps
Only files in the React Renderer presentation layer may be modified during future steps:
- `src/renderer/src/assets/base.css`
- `src/renderer/src/assets/main.css`
- `src/renderer/src/components/**/*.(tsx|ts)`
- `src/renderer/src/pages/**/*.(tsx|ts)`

### 10.2 Strictly Forbidden Files & Layers (Untouchable)
The following files and layers contain authoritative business logic, database operations, security bounds, and IPC bridges, and **must remain completely untouched**:

```
src/main/**/*                <-- ALL Main-process services, adapters, repos, and IPC handlers
src/preload/**/*             <-- ALL ContextBridge and IPC bindings
src/shared/**/*              <-- ALL Data contracts, DTOs, and Zod schemas
src/renderer/src/hooks/**/*  <-- ALL React state hooks, API integrations, and event lifecycles
package.json                 <-- Dependency boundaries (no unauthorized packages)
electron.vite.config.ts      <-- Bundler & CSP security configuration
electron-builder.yml         <-- Desktop packaging configuration
tsconfig*.json               <-- TypeScript compiler configurations
```

---

## 11. Functional Regression-Testing Strategy

To ensure zero regressions occur during UI refactoring:

1. **Pre-Step Baseline Check:**
   - Execute `npm run typecheck:web` to ensure zero TypeScript compiler errors.
   - Execute `npx vitest run src/renderer` to ensure all 484 renderer tests pass.
2. **Component Test ID Preservation:**
   - All `data-testid` attributes used by tests (e.g. `data-testid="message-composer"`, `data-testid="create-bot-btn"`, `data-testid="citation-chip-*"`) must be preserved exactly as named.
3. **Event & Hook Interface Invariance:**
   - Props interfaces, callback signatures (`onSend`, `onSelect`, `onSubmit`, `onClose`), and state structures cannot be renamed or altered.
4. **Post-Step Verification Gate:**
   - Run the scoped test suite for the modified components.
   - Run the full test suite (`npx vitest run src/renderer`).
   - Run production bundling (`npx electron-vite build`) to verify that no CSS syntax or asset bundling regressions were introduced.

---

## 12. Unknowns and Limitations

1. **Inline Style Refactoring Volume:**
   - Over 40 components currently use inline `style={{ ... }}` blocks. Systematically extracting these into clean CSS classes will require meticulous attention to preserve exact conditional behaviors.
2. **Display Scaling & OS Fonts:**
   - On Windows high-DPI displays (e.g. 125% or 150% scaling), sub-pixel rendering can cause minor 1px rounding discrepancies in border alignments. Using CSS variables with relative units (`rem` or standard `px` with border-box) prevents visual jitter.
3. **Vite CSP Development vs. Production Differences:**
   - Inline styles function in development due to `style-src 'unsafe-inline'`, but may trigger warnings in production unless properly class-driven. Modernizing to class-based CSS resolves this issue permanently.

---

## 13. Audit Summary & Conclusion

| Milestone / Metric | Measured Baseline Status |
| :--- | :--- |
| **Git Working Tree** | Clean; all pre-existing Phase 13 work intact and preserved. Zero staging/commit/push. |
| **Renderer Test Suite** | **46 test files passed, 484 tests passed (100%)** |
| **Web TypeScript Check** | **0 errors** (`tsc --noEmit -p tsconfig.web.json`) |
| **Production Bundle** | **Passed** (`npx electron-vite build` in 3.1s) |
| **Visual Evidence** | **13 real PNG screenshots captured** across all routes, dialogs, and viewport widths |
| **Modernization Plan** | **11 discrete, safe, independently testable UI steps** fully specified |

The repository is now fully audited, documented, visually verified, and prepared for Step 1 of the UI Modernization roadmap upon user authorization.
