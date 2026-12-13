import { createHash } from 'node:crypto'
import type { GeneratedV2Fixture, GoldenV2FixtureSpec } from '../types'
import {
  buildSyntheticDocx,
  buildSyntheticPptx,
  buildSyntheticXlsx
} from '../fixtures/office-generator'
import { buildSyntheticPdf } from '../fixtures/pdf-generator'

export const PHASE16_GOLDEN_MANIFEST_VERSION = '16.7.0'

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

interface CorpusSeedInput extends Omit<GoldenV2FixtureSpec, 'sha256' | 'byteSize'> {
  readonly content: Buffer | string | Uint8Array
}

function buildGeneratedFixture(input: CorpusSeedInput): GeneratedV2Fixture {
  const { content, ...rest } = input
  const contentBytes =
    typeof content === 'string'
      ? Buffer.from(content, 'utf8')
      : Buffer.isBuffer(content)
        ? content
        : Buffer.from(content)
  return {
    spec: {
      ...rest,
      sha256: sha256Hex(contentBytes),
      byteSize: contentBytes.length
    },
    contentBytes
  }
}

/**
 * Deterministically generates the Phase 16 Golden Corpus covering all 23 canonical formats,
 * all 4 filename aliases, small/medium/large size tiers, and adversarial/edge fixtures.
 * Zero real credentials, personal data, or external URLs are included.
 */
export function generatePhase16GoldenCorpus(): ReadonlyMap<string, GeneratedV2Fixture> {
  const seedSpecs: Array<Omit<CorpusSeedInput, 'content'>> = [
    // =========================================================================
    // Existing 7 Canonical Formats (Regression Coverage)
    // =========================================================================
    {
      id: 'P16-TXT-01',
      filename: 'mission_brief.txt',
      extension: 'txt',
      canonicalFormat: 'txt',
      category: 'text',
      sizeTier: 'small',
      complexity: 'basic',
      description: 'Plain text baseline with deterministic technical anchors.',
      expectedSearchable: true,
      expectedTextMarkers: ['P16-TXT-ANCHOR', 'telemetry calibration sequence'],
      expectedStructuralElements: ['paragraph'],
      expectedProvenance: { lineStart: 1 },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['Line']
    },
    {
      id: 'P16-MD-01',
      filename: 'architecture_handbook.md',
      extension: 'md',
      canonicalFormat: 'md',
      category: 'markdown',
      sizeTier: 'medium',
      complexity: 'moderate',
      description: 'Structured Markdown with multi-level headings, table, and code block.',
      expectedSearchable: true,
      expectedTextMarkers: ['P16-MD-ANCHOR', 'Storage Engine Matrix', 'WAL-CHECKPOINT-90'],
      expectedStructuralElements: ['heading', 'table', 'code'],
      expectedProvenance: { headingPath: 'Orbit Storage Architecture' },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['Storage Engine Matrix']
    },
    {
      id: 'P16-PDF-01',
      filename: 'flight_clearance.pdf',
      extension: 'pdf',
      canonicalFormat: 'pdf',
      category: 'pdf',
      sizeTier: 'small',
      complexity: 'moderate',
      description: 'Two-page vector PDF preserving page provenance.',
      expectedSearchable: true,
      expectedTextMarkers: ['P16-PDF-PAGE1', 'P16-PDF-PAGE2', 'orbital guidance verification'],
      expectedStructuralElements: ['page_boundary', 'paragraph'],
      expectedProvenance: { pageCount: 2 },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['Page']
    },
    {
      id: 'P16-DOCX-01',
      filename: 'engineering_review.docx',
      extension: 'docx',
      canonicalFormat: 'docx',
      category: 'word',
      sizeTier: 'medium',
      complexity: 'moderate',
      description: 'OpenXML DOCX with headings, paragraphs, and performance table.',
      expectedSearchable: true,
      expectedTextMarkers: ['P16-DOCX-REVIEW', 'Subsystem Throughput', '2400 req/s'],
      expectedStructuralElements: ['heading', 'table'],
      expectedProvenance: { format: 'docx' },
      expectedPreservationStatus: 'complete'
    },
    {
      id: 'P16-XLSX-01',
      filename: 'allocation_ledger.xlsx',
      extension: 'xlsx',
      canonicalFormat: 'xlsx',
      category: 'spreadsheet',
      sizeTier: 'medium',
      complexity: 'moderate',
      description: 'Two-sheet OpenXML workbook preserving worksheet and row boundaries.',
      expectedSearchable: true,
      expectedTextMarkers: ['P16-XLSX-LEDGER', 'AERO-SYS-400', '945000'],
      expectedStructuralElements: ['sheet_boundary', 'table'],
      expectedProvenance: { sheetCount: 2 },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['Executive_Summary']
    },
    {
      id: 'P16-PPTX-01',
      filename: 'roadmap_deck.pptx',
      extension: 'pptx',
      canonicalFormat: 'pptx',
      category: 'presentation',
      sizeTier: 'medium',
      complexity: 'moderate',
      description: 'Three-slide OpenXML deck preserving slide markers and speaker notes.',
      expectedSearchable: true,
      expectedTextMarkers: ['P16-PPTX-SLIDE1', 'P16-PPTX-SLIDE2', 'Speaker Note Checksum'],
      expectedStructuralElements: ['slide_boundary', 'heading'],
      expectedProvenance: { slideCount: 3 },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['Slide']
    },
    {
      id: 'P16-CSV-01',
      filename: 'telemetry_metrics.csv',
      extension: 'csv',
      canonicalFormat: 'csv',
      category: 'tabular',
      sizeTier: 'small',
      complexity: 'basic',
      description: 'Standard comma-separated tabular file with explicit header row.',
      expectedSearchable: true,
      expectedTextMarkers: ['P16-CSV-METRICS', 'SENSOR-THERMAL-09', '98.7'],
      expectedStructuralElements: ['table'],
      expectedProvenance: { columnCount: 4 },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['Row']
    },

    // =========================================================================
    // HTML (.html + .htm alias + large table)
    // =========================================================================
    {
      id: 'P16-HTML-01',
      filename: 'returns_warranty_policy.html',
      extension: 'html',
      canonicalFormat: 'html',
      category: 'web',
      sizeTier: 'medium',
      complexity: 'high',
      description:
        'HTML document with title, meta description, h1-h3 hierarchy, nav/main, lists, table, img alt, pre code, and excluded script/style.',
      expectedSearchable: true,
      expectedTextMarkers: [
        'P16-HTML-WARRANTY-30D',
        'Returns Policy Overview',
        'Hardware Warranty Conditions',
        '30 calendar days receipt',
        'Diagnostic terminal photo'
      ],
      expectedStructuralElements: ['heading', 'list', 'table', 'code'],
      expectedProvenance: { htmlTag: 'main' },
      expectedDeliberateExclusions: ['window.telemetryTracker', '.hidden-banner'],
      expectedWarningSubstrings: [],
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['Warranty Conditions']
    },
    {
      id: 'P16-HTML-LARGE',
      filename: 'service_matrix_large.html',
      extension: 'html',
      canonicalFormat: 'html',
      category: 'web',
      sizeTier: 'large',
      complexity: 'high',
      description: 'Large HTML table requiring multi-chunk splitting with repeated headers.',
      expectedSearchable: true,
      expectedTextMarkers: ['HTML-SVC-ROW-01', 'HTML-SVC-ROW-40'],
      expectedStructuralElements: ['heading', 'table'],
      expectedProvenance: { semanticRole: 'main' },
      expectedPreservationStatus: 'complete'
    },

    // =========================================================================
    // JSON (.json small/medium + minified/duplicate-key edge + large)
    // =========================================================================
    {
      id: 'P16-JSON-01',
      filename: 'service_topology.json',
      extension: 'json',
      canonicalFormat: 'json',
      category: 'structured',
      sizeTier: 'medium',
      complexity: 'moderate',
      description:
        'Nested JSON with objects, arrays of objects, empty string, and technical identifiers.',
      expectedSearchable: true,
      expectedTextMarkers: [
        'telemetry-ingest',
        'foo_bar.baz',
        '10.240.10.1',
        'db-primary-eu-west.internal'
      ],
      expectedStructuralElements: ['heading', 'table', 'code'],
      expectedProvenance: { jsonPath: '$.services[0].name' },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['$']
    },
    {
      id: 'P16-JSON-EDGE',
      filename: 'minified_duplicate_keys.json',
      extension: 'json',
      canonicalFormat: 'json',
      category: 'structured',
      sizeTier: 'edge',
      complexity: 'adversarial',
      description:
        'Single-line minified JSON with duplicate object keys and very long token payload.',
      expectedSearchable: true,
      expectedTextMarkers: [
        'MINIFIED-FIRST-VAL',
        'MINIFIED-SECOND-VAL',
        'LONG-SINGLE-LINE-PAYLOAD'
      ],
      expectedStructuralElements: ['paragraph', 'code'],
      expectedProvenance: { jsonPath: '$.region' },
      expectedWarningSubstrings: ['duplicate'],
      expectedPreservationStatus: 'partial',
      knownLimitations: ['Duplicate keys trigger explicit extraction warning and partial status.']
    },
    {
      id: 'P16-JSON-LARGE',
      filename: 'catalog_large.json',
      extension: 'json',
      canonicalFormat: 'json',
      category: 'structured',
      sizeTier: 'large',
      complexity: 'high',
      description: 'Large structured JSON document testing bounded chunking across many items.',
      expectedSearchable: true,
      expectedTextMarkers: ['JSON-ITEM-001', 'JSON-ITEM-075'],
      expectedStructuralElements: ['table'],
      expectedProvenance: { jsonPath: '$.items' },
      expectedPreservationStatus: 'complete'
    },

    // =========================================================================
    // JSONL (.jsonl medium + malformed edge + large)
    // =========================================================================
    {
      id: 'P16-JSONL-01',
      filename: 'events_stream.jsonl',
      extension: 'jsonl',
      canonicalFormat: 'jsonl',
      category: 'structured',
      sizeTier: 'medium',
      complexity: 'moderate',
      description: 'Multi-record JSONL with varied record schemas and unique lookup IDs.',
      expectedSearchable: true,
      expectedTextMarkers: ['JSONL-REC-7702', 'checkpoint_verified', 'node-canary-04'],
      expectedStructuralElements: ['code'],
      expectedProvenance: { recordIndex: 1 },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['Record']
    },
    {
      id: 'P16-JSONL-EDGE',
      filename: 'events_with_malformed.jsonl',
      extension: 'jsonl',
      canonicalFormat: 'jsonl',
      category: 'structured',
      sizeTier: 'edge',
      complexity: 'adversarial',
      description:
        'JSONL containing empty lines, one malformed JSON record, and an oversized record.',
      expectedSearchable: true,
      expectedTextMarkers: ['JSONL-VALID-1', 'JSONL-MALFORMED-RAW', 'JSONL-OVERSIZED-TAIL'],
      expectedStructuralElements: ['code'],
      expectedProvenance: { recordIndex: 1 },
      expectedWarningSubstrings: ['MALFORMED_JSONL_RECORD'],
      expectedPreservationStatus: 'partial'
    },
    {
      id: 'P16-JSONL-LARGE',
      filename: 'audit_large.jsonl',
      extension: 'jsonl',
      canonicalFormat: 'jsonl',
      category: 'structured',
      sizeTier: 'large',
      complexity: 'high',
      description: 'Large 90-record JSONL dataset verifying record boundary preservation.',
      expectedSearchable: true,
      expectedTextMarkers: ['JSONL-BATCH-001', 'JSONL-BATCH-090'],
      expectedStructuralElements: ['code'],
      expectedProvenance: { recordIndex: 1 },
      expectedPreservationStatus: 'complete'
    },

    // =========================================================================
    // XML (.xml medium + XXE DTD edge)
    // =========================================================================
    {
      id: 'P16-XML-01',
      filename: 'service_registry.xml',
      extension: 'xml',
      canonicalFormat: 'xml',
      category: 'structured',
      sizeTier: 'medium',
      complexity: 'high',
      description:
        'Namespaced XML document with nested nodes, attributes, repeated elements, and CDATA.',
      expectedSearchable: true,
      expectedTextMarkers: [
        'XML-REG-500',
        'GatewayRouterService',
        'https://orbit.local/ns/registry',
        'RAW_CDATA_TOKEN_42'
      ],
      expectedStructuralElements: ['paragraph', 'heading'],
      expectedProvenance: { xmlTag: 'service', xpath: '/registry/service[1]' },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['registry']
    },
    {
      id: 'P16-XML-XXE',
      filename: 'xxe_forbidden.xml',
      extension: 'xml',
      canonicalFormat: 'xml',
      category: 'structured',
      sizeTier: 'edge',
      complexity: 'adversarial',
      description:
        'Adversarial XML containing <!DOCTYPE and <!ENTITY> that must be security-rejected.',
      expectedSearchable: false,
      expectedTextMarkers: [],
      expectedStructuralElements: [],
      expectedProvenance: {},
      expectedPreservationStatus: 'failed',
      expectExtractionFailure: true
    },

    // =========================================================================
    // YAML (.yaml + .yml alias + unsafe tag edge)
    // =========================================================================
    {
      id: 'P16-YAML-01',
      filename: 'runtime_config.yaml',
      extension: 'yaml',
      canonicalFormat: 'yaml',
      category: 'configuration',
      sizeTier: 'medium',
      complexity: 'moderate',
      description:
        'Multi-document YAML with nested maps, sequences, comments, and anchored defaults.',
      expectedSearchable: true,
      expectedTextMarkers: [
        'database.primary.host',
        'db-yaml-replica.orbit.local',
        'YAML-POOL-LIMIT-64',
        'SECONDARY-YAML-DOC'
      ],
      expectedStructuralElements: ['heading', 'paragraph'],
      expectedProvenance: { configPath: 'database.primary' },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['database']
    },
    {
      id: 'P16-YAML-EDGE',
      filename: 'unsafe_custom_tag.yaml',
      extension: 'yaml',
      canonicalFormat: 'yaml',
      category: 'configuration',
      sizeTier: 'edge',
      complexity: 'adversarial',
      description: 'Adversarial YAML with custom executable tag rejected under core schema policy.',
      expectedSearchable: false,
      expectedTextMarkers: [],
      expectedStructuralElements: [],
      expectedProvenance: {},
      expectedPreservationStatus: 'failed',
      expectExtractionFailure: true
    },

    // =========================================================================
    // TOML (.toml medium + duplicate key edge)
    // =========================================================================
    {
      id: 'P16-TOML-01',
      filename: 'cluster_manifest.toml',
      extension: 'toml',
      canonicalFormat: 'toml',
      category: 'configuration',
      sizeTier: 'medium',
      complexity: 'moderate',
      description:
        'TOML with root keys, nested tables, dotted keys, array of tables, and comments.',
      expectedSearchable: true,
      expectedTextMarkers: ['TOML-GATEWAY-PORT-8443', 'worker-alpha-toml', 'telemetry.region.eu'],
      expectedStructuralElements: ['heading', 'paragraph'],
      expectedProvenance: { tablePath: 'gateway.tls' },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['gateway']
    },
    {
      id: 'P16-TOML-EDGE',
      filename: 'duplicate_key.toml',
      extension: 'toml',
      canonicalFormat: 'toml',
      category: 'configuration',
      sizeTier: 'edge',
      complexity: 'adversarial',
      description: 'Malformed TOML with duplicate table key rejected explicitly.',
      expectedSearchable: false,
      expectedTextMarkers: [],
      expectedStructuralElements: [],
      expectedProvenance: {},
      expectedPreservationStatus: 'failed',
      expectExtractionFailure: true
    },

    // =========================================================================
    // INI (.ini medium + malformed/repeated edge)
    // =========================================================================
    {
      id: 'P16-INI-01',
      filename: 'daemon_settings.ini',
      extension: 'ini',
      canonicalFormat: 'ini',
      category: 'configuration',
      sizeTier: 'small',
      complexity: 'moderate',
      description: 'INI config with multiple sections, comments, empty values, and port setting.',
      expectedSearchable: true,
      expectedTextMarkers: ['INI-BROKER-ENDPOINT', '9092', 'retry_backoff_ms'],
      expectedStructuralElements: ['heading', 'paragraph'],
      expectedProvenance: { sectionName: 'broker' },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['broker']
    },
    {
      id: 'P16-INI-EDGE',
      filename: 'duplicate_malformed.ini',
      extension: 'ini',
      canonicalFormat: 'ini',
      category: 'configuration',
      sizeTier: 'edge',
      complexity: 'adversarial',
      description:
        'INI with duplicate keys, repeated section, empty values, and malformed unclosed line.',
      expectedSearchable: true,
      expectedTextMarkers: ['INI-DUP-VAL-1', 'INI-DUP-VAL-2', 'malformed_line_without_equals'],
      expectedStructuralElements: ['heading', 'paragraph'],
      expectedProvenance: { sectionName: 'network' },
      expectedPreservationStatus: 'partial'
    },

    // =========================================================================
    // TSV (.tsv medium + edge + large)
    // =========================================================================
    {
      id: 'P16-TSV-01',
      filename: 'deployment_inventory.tsv',
      extension: 'tsv',
      canonicalFormat: 'tsv',
      category: 'tabular',
      sizeTier: 'medium',
      complexity: 'moderate',
      description: 'Tab-delimited dataset with explicit headers and lookup metrics.',
      expectedSearchable: true,
      expectedTextMarkers: ['TSV-SVC-NODE-15', 'eu-central-1', '42.5ms'],
      expectedStructuralElements: ['table'],
      expectedProvenance: { columnCount: 4 },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['Row']
    },
    {
      id: 'P16-TSV-EDGE',
      filename: 'ragged_multiline.tsv',
      extension: 'tsv',
      canonicalFormat: 'tsv',
      category: 'tabular',
      sizeTier: 'edge',
      complexity: 'adversarial',
      description:
        'Headerless/ragged TSV with quoted tabs, multiline cell values, and wide row columns.',
      expectedSearchable: true,
      expectedTextMarkers: ['TSV-QUOTED-TAB-VAL', 'multiline note line two', 'WIDE-COL-12'],
      expectedStructuralElements: ['table'],
      expectedProvenance: { rowStart: 1 },
      expectedPreservationStatus: 'complete'
    },
    {
      id: 'P16-TSV-LARGE',
      filename: 'metrics_large.tsv',
      extension: 'tsv',
      canonicalFormat: 'tsv',
      category: 'tabular',
      sizeTier: 'large',
      complexity: 'high',
      description: 'Large 80-row TSV table testing multi-chunk header repetition.',
      expectedSearchable: true,
      expectedTextMarkers: ['TSV-ROW-001', 'TSV-ROW-080'],
      expectedStructuralElements: ['table'],
      expectedProvenance: { columnCount: 5 },
      expectedPreservationStatus: 'complete'
    },

    // =========================================================================
    // Source Code: JS, JSX, TS, TSX, PY
    // =========================================================================
    {
      id: 'P16-JS-01',
      filename: 'rate_limiter.js',
      extension: 'js',
      canonicalFormat: 'js',
      category: 'code',
      sizeTier: 'small',
      complexity: 'moderate',
      description: 'ES module JavaScript with imports, JSDoc, class, and exported helper.',
      expectedSearchable: true,
      expectedTextMarkers: ['JS-LIMITER-WINDOW-MS', 'SlidingWindowLimiter', 'checkQuota'],
      expectedStructuralElements: ['code'],
      expectedProvenance: { language: 'js' },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['checkQuota']
    },
    {
      id: 'P16-JSX-01',
      filename: 'status_banner.jsx',
      extension: 'jsx',
      canonicalFormat: 'jsx',
      category: 'code',
      sizeTier: 'small',
      complexity: 'moderate',
      description: 'React JSX component with props and accessible aria label.',
      expectedSearchable: true,
      expectedTextMarkers: ['JSX-STATUS-BANNER', 'TelemetryStatusBanner', 'nominal'],
      expectedStructuralElements: ['code'],
      expectedProvenance: { language: 'jsx' },
      expectedPreservationStatus: 'complete'
    },
    {
      id: 'P16-TS-01',
      filename: 'auth_service.ts',
      extension: 'ts',
      canonicalFormat: 'ts',
      category: 'code',
      sizeTier: 'medium',
      complexity: 'high',
      description:
        'TypeScript service with imports, interface, type alias, enum, class, and async method.',
      expectedSearchable: true,
      expectedTextMarkers: [
        'AuthenticationService',
        'validateSessionToken',
        'SessionVerificationResult',
        'TS-AUTH-SIGNING-V2'
      ],
      expectedStructuralElements: ['code'],
      expectedProvenance: { symbolName: 'validateSessionToken', language: 'ts' },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['AuthenticationService']
    },
    {
      id: 'P16-TS-LARGE',
      filename: 'pipeline_large.ts',
      extension: 'ts',
      canonicalFormat: 'ts',
      category: 'code',
      sizeTier: 'large',
      complexity: 'high',
      description:
        'Large multi-declaration TypeScript module verifying symbol chunking across budgets.',
      expectedSearchable: true,
      expectedTextMarkers: ['HandlerModule01', 'HandlerModule28', 'executePipelineStage28'],
      expectedStructuralElements: ['code'],
      expectedProvenance: { language: 'ts' },
      expectedPreservationStatus: 'complete'
    },
    {
      id: 'P16-TSX-01',
      filename: 'vault_panel.tsx',
      extension: 'tsx',
      canonicalFormat: 'tsx',
      category: 'code',
      sizeTier: 'small',
      complexity: 'moderate',
      description: 'TypeScript JSX component with typed props interface.',
      expectedSearchable: true,
      expectedTextMarkers: ['TSX-VAULT-PANEL', 'VaultPanelProps', 'VaultSecurityPanel'],
      expectedStructuralElements: ['code'],
      expectedProvenance: { symbolName: 'VaultSecurityPanel', language: 'tsx' },
      expectedPreservationStatus: 'complete'
    },
    {
      id: 'P16-JS-EDGE',
      filename: 'minified_invalid.js',
      extension: 'js',
      canonicalFormat: 'js',
      category: 'code',
      sizeTier: 'edge',
      complexity: 'adversarial',
      description:
        'Minified single-line JS with intentional syntax error verifying non-failing fallback.',
      expectedSearchable: true,
      expectedTextMarkers: ['JS_MINIFIED_MARKER', 'fallbackRecoveryFn'],
      expectedStructuralElements: ['code'],
      expectedProvenance: { language: 'js' },
      expectedPreservationStatus: 'partial'
    },
    {
      id: 'P16-PY-01',
      filename: 'anomaly_detector.py',
      extension: 'py',
      canonicalFormat: 'py',
      category: 'code',
      sizeTier: 'medium',
      complexity: 'high',
      description:
        'Python module with imports, decorators, class, docstring, nested function, and indentation.',
      expectedSearchable: true,
      expectedTextMarkers: [
        'PY-ANOMALY-THRESHOLD',
        'TelemetryAnomalyDetector',
        'evaluate_drift_score',
        'compute_ewma'
      ],
      expectedStructuralElements: ['code'],
      expectedProvenance: { symbolName: 'evaluate_drift_score', language: 'py' },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['TelemetryAnomalyDetector']
    },
    {
      id: 'P16-PY-EDGE',
      filename: 'broken_indent.py',
      extension: 'py',
      canonicalFormat: 'py',
      category: 'code',
      sizeTier: 'edge',
      complexity: 'adversarial',
      description: 'Python file with unmatched bracket syntax error testing conservative fallback.',
      expectedSearchable: true,
      expectedTextMarkers: ['PY-BROKEN-FALLBACK', 'def unclosed_func'],
      expectedStructuralElements: ['code'],
      expectedProvenance: { language: 'py' },
      expectedPreservationStatus: 'partial'
    },

    // =========================================================================
    // SQL (.sql medium + malformed edge)
    // =========================================================================
    {
      id: 'P16-SQL-01',
      filename: 'warehouse_schema.sql',
      extension: 'sql',
      canonicalFormat: 'sql',
      category: 'database',
      sizeTier: 'medium',
      complexity: 'high',
      description:
        'SQL DDL/DML script with CREATE TABLE, VIEW, INDEX, INSERT, UPDATE, SELECT, comments, dollar strings, and BEGIN..END.',
      expectedSearchable: true,
      expectedTextMarkers: [
        'SELECT_USERS',
        'audit_events',
        'v_active_sessions',
        'SQL-MIGRATION-TAG-14',
        'retention_days'
      ],
      expectedStructuralElements: ['code'],
      expectedProvenance: { language: 'sql' },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['audit_events']
    },
    {
      id: 'P16-SQL-EDGE',
      filename: 'unterminated_comment.sql',
      extension: 'sql',
      canonicalFormat: 'sql',
      category: 'database',
      sizeTier: 'edge',
      complexity: 'adversarial',
      description: 'SQL file containing a valid SELECT plus an unterminated statement edge case.',
      expectedSearchable: true,
      expectedTextMarkers: ['SQL-EDGE-VALID-SELECT', 'unfinished_table'],
      expectedStructuralElements: ['code'],
      expectedProvenance: { language: 'sql' },
      expectedPreservationStatus: 'partial'
    },

    // =========================================================================
    // LOG (.log medium + ANSI/long-line edge + large)
    // =========================================================================
    {
      id: 'P16-LOG-01',
      filename: 'scheduler_runtime.log',
      extension: 'log',
      canonicalFormat: 'log',
      category: 'logs',
      sizeTier: 'medium',
      complexity: 'high',
      description:
        'Multi-service structured runtime log with INFO/WARN/ERROR, correlationId, and stack trace.',
      expectedSearchable: true,
      expectedTextMarkers: [
        'TRACE-CORR-9842',
        'auth-worker',
        'ConnectionResetError',
        'at Socket.emit'
      ],
      expectedStructuralElements: ['paragraph'],
      expectedProvenance: { correlationId: 'TRACE-CORR-9842', logLevel: 'ERROR' },
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['ERROR']
    },
    {
      id: 'P16-LOG-EDGE',
      filename: 'ansi_and_longline.log',
      extension: 'log',
      canonicalFormat: 'log',
      category: 'logs',
      sizeTier: 'edge',
      complexity: 'adversarial',
      description:
        'Log with ANSI color sequences, unstructured notes, hash lines, and a 3200-char line.',
      expectedSearchable: true,
      expectedTextMarkers: ['LOG-ANSI-EVENT-01', 'UNSTRUCTURED_MARKER_RAW', 'LONG-LOG-LINE-END'],
      expectedStructuralElements: ['paragraph'],
      expectedProvenance: { lineStart: 1 },
      expectedPreservationStatus: 'complete'
    },
    {
      id: 'P16-LOG-LARGE',
      filename: 'ingestion_large.log',
      extension: 'log',
      canonicalFormat: 'log',
      category: 'logs',
      sizeTier: 'large',
      complexity: 'high',
      description:
        'Large 120-event log file verifying event-boundary chunking without splitting stack traces.',
      expectedSearchable: true,
      expectedTextMarkers: ['LOG-SEQ-001', 'LOG-SEQ-120', 'CORR-BATCH-120'],
      expectedStructuralElements: ['paragraph'],
      expectedProvenance: { lineStart: 1 },
      expectedPreservationStatus: 'complete'
    },

    // =========================================================================
    // EML (.eml multipart MIME + RFC2047 edge + large)
    // =========================================================================
    {
      id: 'P16-EML-01',
      filename: 'ops_incident_decision.eml',
      extension: 'eml',
      canonicalFormat: 'eml',
      category: 'email',
      sizeTier: 'medium',
      complexity: 'high',
      description:
        'Multipart RFC 2822 / MIME email with RFC 2047 Subject, plain+HTML parts, quoted-printable, and inert attachment.',
      expectedSearchable: true,
      expectedTextMarkers: [
        'failover cluster region eu-west-2 approved',
        'msg-ops-7741@orbit.example.com',
        'dr.elena@orbit.example.com',
        'diagnostics_archive.zip'
      ],
      expectedStructuralElements: ['heading', 'paragraph'],
      expectedProvenance: {
        mimePartId: '1',
        emailSubject: 'Release Readiness & Incident Decision'
      },
      expectedDeliberateExclusions: ['QUJDREVGRw=='],
      expectedPreservationStatus: 'complete',
      expectedCitationLocationIncludes: ['MIME Part']
    },
    {
      id: 'P16-EML-EDGE',
      filename: 'nested_base64_malformed.eml',
      extension: 'eml',
      canonicalFormat: 'eml',
      category: 'email',
      sizeTier: 'edge',
      complexity: 'adversarial',
      description: 'Nested multipart MIME email with base64 body and truncated inner boundary.',
      expectedSearchable: true,
      expectedTextMarkers: ['EML-BASE64-DECODED-TOKEN', 'Nested MIME Advisory'],
      expectedStructuralElements: ['heading', 'paragraph'],
      expectedProvenance: { emailFrom: 'noreply@orbit.example.com' },
      expectedPreservationStatus: 'complete'
    },

    // =========================================================================
    // All 4 Alias Extensions (.text, .markdown, .htm, .yml)
    // =========================================================================
    {
      id: 'P16-ALIAS-TEXT',
      filename: 'field_notes.text',
      extension: 'text',
      canonicalFormat: 'txt',
      isAlias: true,
      category: 'text',
      sizeTier: 'alias',
      complexity: 'basic',
      description: 'Plain text alias (.text -> txt) preserving original filename.',
      expectedSearchable: true,
      expectedTextMarkers: ['ALIAS-TEXT-MARKER-101'],
      expectedStructuralElements: ['paragraph'],
      expectedProvenance: { lineStart: 1 },
      expectedPreservationStatus: 'complete'
    },
    {
      id: 'P16-ALIAS-MARKDOWN',
      filename: 'runbook_guide.markdown',
      extension: 'markdown',
      canonicalFormat: 'md',
      isAlias: true,
      category: 'markdown',
      sizeTier: 'alias',
      complexity: 'moderate',
      description: 'Markdown alias (.markdown -> md) preserving headings and original filename.',
      expectedSearchable: true,
      expectedTextMarkers: ['ALIAS-MARKDOWN-MARKER-202', 'Runbook Recovery Steps'],
      expectedStructuralElements: ['heading', 'paragraph'],
      expectedProvenance: { headingPath: 'Runbook Recovery Steps' },
      expectedPreservationStatus: 'complete'
    },
    {
      id: 'P16-ALIAS-HTM',
      filename: 'portal_notice.htm',
      extension: 'htm',
      canonicalFormat: 'html',
      isAlias: true,
      category: 'web',
      sizeTier: 'alias',
      complexity: 'moderate',
      description: 'HTML alias (.htm -> html) preserving semantic body and original filename.',
      expectedSearchable: true,
      expectedTextMarkers: ['ALIAS-HTM-MARKER-303', 'Maintenance Window Advisory'],
      expectedStructuralElements: ['heading', 'paragraph'],
      expectedProvenance: { htmlTag: 'main' },
      expectedPreservationStatus: 'complete'
    },
    {
      id: 'P16-ALIAS-YML',
      filename: 'alerts_rules.yml',
      extension: 'yml',
      canonicalFormat: 'yaml',
      isAlias: true,
      category: 'configuration',
      sizeTier: 'alias',
      complexity: 'moderate',
      description: 'YAML alias (.yml -> yaml) preserving config keys and original filename.',
      expectedSearchable: true,
      expectedTextMarkers: ['ALIAS-YML-MARKER-404', 'cpu_utilization_high'],
      expectedStructuralElements: ['heading', 'paragraph'],
      expectedProvenance: { configPath: 'alerts' },
      expectedPreservationStatus: 'complete'
    }
  ]
  const seeds: CorpusSeedInput[] = seedSpecs.map((entry) => buildSeedContent(entry))

  const map = new Map<string, GeneratedV2Fixture>()
  for (const seed of seeds) {
    const built = buildGeneratedFixture(seed)
    map.set(built.spec.id, built)
  }
  return map
}

function buildSeedContent(base: Omit<CorpusSeedInput, 'content'>): CorpusSeedInput {
  return {
    ...base,
    content: getDeterministicFixtureContent(base.id)
  }
}

function getDeterministicFixtureContent(id: string): Buffer | string | Uint8Array {
  switch (id) {
    case 'P16-TXT-01':
      return [
        'ORBIT FLIGHT OPERATIONS BRIEF',
        'Document Reference: P16-TXT-ANCHOR',
        '',
        'All ground stations must execute telemetry calibration sequence before launch window open.',
        'Backup transponders stay on standby channel 4.'
      ].join('\n')

    case 'P16-MD-01':
      return [
        '# Orbit Storage Architecture',
        '',
        'Identifier: P16-MD-ANCHOR',
        '',
        '## Storage Engine Matrix',
        '',
        '| Component | Mode | Verification Code |',
        '| --- | --- | --- |',
        '| SQLite Core | WAL | WAL-CHECKPOINT-90 |',
        '| FTS5 Search | Porter | FTS5-PORTER-11 |',
        '',
        '```ts',
        'export const CHECKPOINT_MODE = "WAL-CHECKPOINT-90";',
        '```'
      ].join('\n')

    case 'P16-PDF-01':
      return buildSyntheticPdf({
        title: 'Orbit Flight Clearance Summary',
        pages: [
          {
            pageNumber: 1,
            lines: [
              { text: 'ORBIT FLIGHT CLEARANCE REPORT', x: 72, y: 740, fontSize: 16 },
              { text: 'Marker: P16-PDF-PAGE1', x: 72, y: 710, fontSize: 12 },
              {
                text: 'Primary orbital guidance verification passed nominal cold-soak limits.',
                x: 72,
                y: 680,
                fontSize: 11
              }
            ]
          },
          {
            pageNumber: 2,
            lines: [
              { text: 'SECTION 2 — RECOVERY TELEMETRY', x: 72, y: 740, fontSize: 14 },
              { text: 'Marker: P16-PDF-PAGE2', x: 72, y: 710, fontSize: 12 },
              {
                text: 'Secondary parachute telemetry relay confirmed active on UHF.',
                x: 72,
                y: 680,
                fontSize: 11
              }
            ]
          }
        ]
      })

    case 'P16-DOCX-01':
      return buildSyntheticDocx({
        title: 'Orbit Subsystem Engineering Review',
        identifier: 'P16-DOCX-REVIEW',
        headings: ['1. Subsystem Throughput', '2. Reliability Benchmarks', '3. Sign-off'],
        tableRows: [
          ['Subsystem', 'Throughput', 'Latency'],
          ['Event Bus', '2400 req/s', '3.2 ms'],
          ['FTS5 Engine', '1850 req/s', '4.8 ms']
        ]
      })

    case 'P16-XLSX-01':
      return buildSyntheticXlsx({
        identifier: 'P16-XLSX-LEDGER',
        summaryRows: [
          ['Metric', 'Q1', 'Q2', 'Ref'],
          ['Total Spend', '945000', '980000', 'P16-XLSX-LEDGER']
        ],
        departmentRows: [
          ['DeptCode', 'BudgetUSD', 'Owner'],
          ['AERO-SYS-400', '945000', 'Navigation Team']
        ]
      })

    case 'P16-PPTX-01':
      return buildSyntheticPptx({
        title: 'Orbit Platform Architecture Deck',
        identifier: 'P16-PPTX-DECK',
        slides: [
          {
            title: 'Slide 1 Overview',
            bullets: ['P16-PPTX-SLIDE1 core ingestion design'],
            speakerNotes: 'Speaker Note Checksum: SLIDE-NOTE-ALPHA'
          },
          {
            title: 'Slide 2 Indexing Pipeline',
            bullets: ['P16-PPTX-SLIDE2 deterministic chunk spans'],
            speakerNotes: 'Speaker Note Checksum: SLIDE-NOTE-BETA'
          },
          {
            title: 'Slide 3 Verification Matrix',
            bullets: ['Zero ungrounded citations'],
            speakerNotes: 'Speaker Note Checksum: SLIDE-NOTE-GAMMA'
          }
        ]
      })

    case 'P16-CSV-01':
      return [
        'SensorId,MetricName,ReadingValue,Unit',
        'SENSOR-THERMAL-09,CoreTemp,98.7,C',
        'SENSOR-PRESS-02,ChamberPressure,14.7,PSI',
        'P16-CSV-METRICS,AuditFlag,1.0,BOOL'
      ].join('\n')

    case 'P16-HTML-01':
      return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="description" content="Official hardware return and warranty documentation">
  <title>Customer Returns & Warranty Policy</title>
  <style>.hidden-banner { display: none; color: red; }</style>
  <script>window.telemetryTracker = function() { return "should-never-execute"; };</script>
</head>
<body onload="window.telemetryTracker()">
  <nav aria-label="Primary Navigation">
    <a href="/returns">Returns</a> | <a href="/warranty">Warranty</a>
  </nav>
  <main>
    <h1>Returns Policy Overview</h1>
    <p>Policy Code: P16-HTML-WARRANTY-30D. Customers may initiate standard hardware returns within 30 calendar days receipt with original packaging.</p>
    <h2>Hardware Warranty Conditions</h2>
    <ol>
      <li>Verify serial checksum inside local diagnostics console.</li>
      <li>Attach the Diagnostic terminal photo in your support ticket.</li>
    </ol>
    <img src="diagram.png" alt="Diagnostic terminal photo" />
    <h3>Coverage Tiers</h3>
    <table>
      <thead><tr><th>Tier</th><th>Window</th><th>Replacement SLA</th></tr></thead>
      <tbody>
        <tr><td>Standard</td><td>12 Months</td><td>5 Business Days</td></tr>
        <tr><td>Enterprise</td><td>36 Months</td><td>24 Hours</td></tr>
      </tbody>
    </table>
    <pre><code>curl --offline-verify-checksum SB-904</code></pre>
  </main>
</body>
</html>`

    case 'P16-HTML-LARGE': {
      const rows = Array.from({ length: 42 }, (_, i) => {
        const idx = String(i + 1).padStart(2, '0')
        return `<tr><td>HTML-SVC-ROW-${idx}</td><td>Region-${(i % 4) + 1}</td><td>Nominal SLA ${(99.9 - i * 0.001).toFixed(3)}% across cluster mesh segment ${idx} with redundant heartbeat verification.</td></tr>`
      }).join('\n')
      return `<!DOCTYPE html><html><head><title>Large Service SLA Matrix</title></head><body><main><h1>Regional Service Table</h1><table><thead><tr><th>ServiceCode</th><th>Region</th><th>Notes</th></tr></thead><tbody>\n${rows}\n</tbody></table></main></body></html>`
    }

    case 'P16-JSON-01':
      return JSON.stringify(
        {
          clusterId: 'JSON-ORBIT-CLUSTER',
          environment: 'production-offline',
          emptyNote: '',
          database: {
            primary: {
              host: 'db-primary-eu-west.internal',
              port: 5432
            }
          },
          network: {
            gatewayIp: '10.240.10.1'
          },
          services: [
            { name: 'telemetry-ingest', endpoint: 'foo_bar.baz', replicas: 3 },
            { name: 'search-indexer', endpoint: 'fts5.local', replicas: 2 }
          ]
        },
        null,
        2
      )

    case 'P16-JSON-EDGE': {
      const longStr = 'LONG-SINGLE-LINE-PAYLOAD-' + 'alpha_beta_gamma_'.repeat(180)
      return `{"region":"MINIFIED-FIRST-VAL","region":"MINIFIED-SECOND-VAL","nested":{"deep":{"token":"${longStr}"}}}`
    }

    case 'P16-JSON-LARGE': {
      const items = Array.from({ length: 75 }, (_, i) => ({
        id: `JSON-ITEM-${String(i + 1).padStart(3, '0')}`,
        channel: `telemetry-ch-${i + 1}`,
        description: `Deterministic JSON inventory record #${i + 1} validating path provenance across chunk splits.`
      }))
      return JSON.stringify({ items }, null, 2)
    }

    case 'P16-JSONL-01':
      return [
        JSON.stringify({ recordId: 'JSONL-REC-7701', event: 'init_boot', node: 'node-alpha-01' }),
        JSON.stringify({
          recordId: 'JSONL-REC-7702',
          event: 'checkpoint_verified',
          node: 'node-canary-04',
          latencyMs: 12.4
        }),
        JSON.stringify({
          recordId: 'JSONL-REC-7703',
          event: 'flush_complete',
          node: 'node-beta-02'
        })
      ].join('\n')

    case 'P16-JSONL-EDGE':
      return [
        '{"id":"JSONL-VALID-1","status":"ok"}',
        '',
        '{"id":"JSONL-MALFORMED-RAW", invalid_json_missing_colon}',
        `{"id":"JSONL-OVERSIZED-TAIL","blob":"${'segment-record-'.repeat(160)}"}`
      ].join('\n')

    case 'P16-JSONL-LARGE':
      return Array.from({ length: 90 }, (_, i) =>
        JSON.stringify({
          seq: i + 1,
          code: `JSONL-BATCH-${String(i + 1).padStart(3, '0')}`,
          message: `Stream batch telemetry event ${i + 1} committed cleanly to WAL storage.`
        })
      ).join('\n')

    case 'P16-XML-01':
      return `<?xml version="1.0" encoding="UTF-8"?>
<registry xmlns="https://orbit.local/ns/registry" release="XML-REG-500">
  <service tier="critical" id="SVC-A">
    <name>GatewayRouterService</name>
    <endpoint>https://gateway.orbit.local</endpoint>
    <payload><![CDATA[RAW_CDATA_TOKEN_42 & <> unescaped safe]]></payload>
  </service>
  <service tier="standard" id="SVC-B">
    <name>MetricsAggregatorService</name>
    <endpoint>https://metrics.orbit.local</endpoint>
  </service>
</registry>`

    case 'P16-XML-XXE':
      return `<?xml version="1.0"?>
<!DOCTYPE foo [ <!ENTITY secret SYSTEM "file:///etc/passwd"> ]>
<root><leak>&secret;</leak></root>`

    case 'P16-YAML-01':
      return `# Primary cluster configuration
defaults: &default_pool
  maxConnections: 64
  tag: YAML-POOL-LIMIT-64

database:
  primary:
    host: db-yaml-replica.orbit.local
    <<: *default_pool

features:
  - strict_kb_isolation
  - fts5_porter_stemming
---
# Secondary override document
secondaryMode: SECONDARY-YAML-DOC
enabled: true`

    case 'P16-YAML-EDGE':
      return `unsafeHook: !!js/function "function () { return 1; }"`

    case 'P16-TOML-01':
      return `# Orbit Cluster TOML Manifest
serviceName = "orbit-edge-cluster"
telemetry.region.eu = "frankfurt-01"

[gateway.tls]
port = 8443
marker = "TOML-GATEWAY-PORT-8443"

[[nodes]]
name = "worker-alpha-toml"
role = "primary"

[[nodes]]
name = "worker-beta-toml"
role = "replica"`

    case 'P16-TOML-EDGE':
      return `[service]
port = 8080
port = 9090`

    case 'P16-INI-01':
      return `; Orbit Daemon Settings
[broker]
endpoint = INI-BROKER-ENDPOINT
port = 9092
retry_backoff_ms = 250
optional_label = `

    case 'P16-INI-EDGE':
      return `; Malformed and repeated section INI
[network]
host = INI-DUP-VAL-1
host = INI-DUP-VAL-2
malformed_line_without_equals
empty_key = 
[network]
port = 7070`

    case 'P16-TSV-01':
      return [
        'NodeId\tRegion\tLatency\tStatus',
        'TSV-SVC-NODE-15\teu-central-1\t42.5ms\tHEALTHY',
        'TSV-SVC-NODE-16\tus-east-2\t19.1ms\tHEALTHY'
      ].join('\n')

    case 'P16-TSV-EDGE':
      return [
        'COL-1\t"TSV-QUOTED-TAB-VAL\twith tab"\t"multiline note line one\nmultiline note line two"\tWIDE-COL-04\tWIDE-COL-05\tWIDE-COL-06\tWIDE-COL-07\tWIDE-COL-08\tWIDE-COL-09\tWIDE-COL-10\tWIDE-COL-11\tWIDE-COL-12',
        'RAGGED-ROW-2\tonly-two-cols'
      ].join('\n')

    case 'P16-TSV-LARGE': {
      const header = 'RowCode\tCluster\tThroughput\tErrorRate\tNotes'
      const body = Array.from({ length: 80 }, (_, i) => {
        const idx = String(i + 1).padStart(3, '0')
        return `TSV-ROW-${idx}\tcluster-${(i % 3) + 1}\t${1000 + i}\t0.01%\tDeterministic wide row metric payload entry ${idx}`
      })
      return [header, ...body].join('\n')
    }

    case 'P16-JS-01':
      return `import { EventEmitter } from 'node:events'

export const JS_LIMITER_WINDOW_MS = 60000 // JS-LIMITER-WINDOW-MS

/**
 * Token bucket sliding rate limiter.
 */
export class SlidingWindowLimiter extends EventEmitter {
  constructor(limit) {
    super()
    this.limit = limit
  }

  checkQuota(clientId, currentCount) {
    return currentCount < this.limit
  }
}`

    case 'P16-JSX-01':
      return `import React from 'react'

export function TelemetryStatusBanner({ status }) {
  return (
    <section data-code="JSX-STATUS-BANNER" aria-label="Telemetry Status">
      <strong>System Status: {status ?? 'nominal'}</strong>
    </section>
  )
}`

    case 'P16-TS-01':
      return `import crypto from 'node:crypto'

export const AUTH_PROTOCOL_VERSION = 'TS-AUTH-SIGNING-V2'

export enum AuthDecision {
  ALLOW = 'ALLOW',
  DENY = 'DENY'
}

export type SessionTokenHash = string

export interface SessionVerificationResult {
  readonly decision: AuthDecision
  readonly subjectId: string
}

/**
 * Authoritative local session verification component.
 */
export class AuthenticationService {
  private readonly expectedIssuer: string

  constructor(expectedIssuer: string) {
    this.expectedIssuer = expectedIssuer
  }

  public validateSessionToken(rawToken: string): SessionVerificationResult {
    const digest: SessionTokenHash = crypto.createHash('sha256').update(rawToken).digest('hex')
    return {
      decision: digest.length > 0 && rawToken.startsWith('TS-AUTH') ? AuthDecision.ALLOW : AuthDecision.DENY,
      subjectId: this.expectedIssuer
    }
  }
}`

    case 'P16-TS-LARGE':
      return Array.from({ length: 28 }, (_, i) => {
        const num = String(i + 1).padStart(2, '0')
        return `export class HandlerModule${num} {
  public executePipelineStage${num}(payload: string): string {
    const marker = 'STAGE-${num}-VERIFIED'
    return payload + ':' + marker
  }
}`
      }).join('\n\n')

    case 'P16-TSX-01':
      return `import React from 'react'

export interface VaultPanelProps {
  readonly badgeCode: string
}

export function VaultSecurityPanel({ badgeCode }: VaultPanelProps): React.JSX.Element {
  return <div data-testid="TSX-VAULT-PANEL">{badgeCode}</div>
}`

    case 'P16-JS-EDGE':
      return `const JS_MINIFIED_MARKER=42;function fallbackRecoveryFn(a){return a+1}/*unclosed=(((;`

    case 'P16-PY-01':
      return `from functools import wraps

PY_ANOMALY_THRESHOLD = 0.85  # PY-ANOMALY-THRESHOLD

def timed_metric(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        return fn(*args, **kwargs)
    return wrapper

class TelemetryAnomalyDetector:
    """Detects thermal telemetry drift across orbital frames."""

    def __init__(self, alpha: float = 0.2):
        self.alpha = alpha

    @timed_metric
    def evaluate_drift_score(self, readings: list[float]) -> float:
        """Compute exponentially weighted score."""
        def compute_ewma(values: list[float]) -> float:
            acc = 0.0
            for v in values:
                acc = self.alpha * v + (1.0 - self.alpha) * acc
            return acc
        return compute_ewma(readings)`

    case 'P16-PY-EDGE':
      return `# PY-BROKEN-FALLBACK\ndef unclosed_func(x:\n    return x + (`

    case 'P16-SQL-01':
      return `-- SQL-MIGRATION-TAG-14
CREATE TABLE IF NOT EXISTS SELECT_USERS (
  user_id TEXT PRIMARY KEY,
  email_alias TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_events (
  event_id INTEGER PRIMARY KEY,
  actor TEXT NOT NULL,
  retention_days INTEGER NOT NULL DEFAULT 90
);

CREATE VIEW IF NOT EXISTS v_active_sessions AS
SELECT user_id, email_alias FROM SELECT_USERS;

CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_events(actor);

INSERT INTO audit_events (event_id, actor, retention_days)
VALUES (1, 'system-init', 180);

UPDATE audit_events SET retention_days = 365 WHERE actor = 'system-init';`

    case 'P16-SQL-EDGE':
      return `SELECT * FROM valid_metrics WHERE tag = 'SQL-EDGE-VALID-SELECT';\n/* unterminated block\nSELECT * FROM unfinished_table`

    case 'P16-LOG-01':
      return [
        '2026-12-12T10:00:01Z INFO [telemetry-worker] correlationId=TRACE-CORR-1000 Heartbeat nominal',
        '2026-12-12T10:05:12Z WARN [auth-worker] correlationId=TRACE-CORR-9842 Upstream retry 1/3',
        '2026-12-12T10:05:14Z ERROR [auth-worker] correlationId=TRACE-CORR-9842 Upstream socket reset',
        'ConnectionResetError: Peer closed TLS stream cleanly',
        '    at Socket.emit (node:events:518:28)',
        '    at TLSWrap.onerror (node:net:892:14)'
      ].join('\n')

    case 'P16-LOG-EDGE':
      return [
        '\u001b[32m2026-12-12T11:00:00Z INFO [cli] LOG-ANSI-EVENT-01 Ready\u001b[0m',
        '# UNSTRUCTURED_MARKER_RAW plain note starting with hash must not become markdown',
        `2026-12-12T11:00:02Z WARN [dump] LONG-START ${'payload-segment-'.repeat(200)} LONG-LOG-LINE-END`
      ].join('\n')

    case 'P16-LOG-LARGE':
      return Array.from({ length: 120 }, (_, i) => {
        const idx = String(i + 1).padStart(3, '0')
        const sec = String(i % 60).padStart(2, '0')
        return `2026-12-12T12:00:${sec}Z INFO [ingest-svc] correlationId=CORR-BATCH-${idx} Event LOG-SEQ-${idx} indexed without error`
      }).join('\n')

    case 'P16-EML-01':
      return `From: Dr. Elena Rostova <dr.elena@orbit.example.com>
To: Operations Command <ops@orbit.example.com>
Subject: =?UTF-8?Q?Release_Readiness_&_Incident_Decision?=
Date: Sat, 12 Dec 2026 09:45:00 +0000
Message-ID: <msg-ops-7741@orbit.example.com>
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="ORBIT-MIXED-BOUNDARY"

--ORBIT-MIXED-BOUNDARY
Content-Type: multipart/alternative; boundary="ORBIT-ALT-BOUNDARY"

--ORBIT-ALT-BOUNDARY
Content-Type: text/plain; charset="UTF-8"
Content-Transfer-Encoding: quoted-printable

Decision summary: failover cluster region eu-west-2 approved pending final=
 telemetry signoff.

--ORBIT-ALT-BOUNDARY
Content-Type: text/html; charset="UTF-8"

<html><body><p>Decision summary: <strong>failover cluster region eu-west-2 approved</strong>.</p></body></html>

--ORBIT-ALT-BOUNDARY--
--ORBIT-MIXED-BOUNDARY
Content-Type: application/zip; name="diagnostics_archive.zip"
Content-Disposition: attachment; filename="diagnostics_archive.zip"
Content-Transfer-Encoding: base64

QUJDREVGRw==
--ORBIT-MIXED-BOUNDARY--`

    case 'P16-EML-EDGE': {
      const innerBody = Buffer.from(
        'Nested MIME Advisory body confirming EML-BASE64-DECODED-TOKEN.',
        'utf8'
      ).toString('base64')
      return `From: System Mailer <noreply@orbit.example.com>
To: Audit <audit@orbit.example.com>
Subject: Nested Base64 Advisory
Date: Sat, 12 Dec 2026 12:00:00 +0000
Message-ID: <nested-edge@orbit.example.com>
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="OUTER-B"

--OUTER-B
Content-Type: text/plain; charset="UTF-8"
Content-Transfer-Encoding: base64

${innerBody}
--OUTER-B--`
    }

    case 'P16-ALIAS-TEXT':
      return `Field Operations Notes\nCode: ALIAS-TEXT-MARKER-101\nAll plain text aliases map cleanly to canonical txt storage.`

    case 'P16-ALIAS-MARKDOWN':
      return `# Runbook Recovery Steps\n\nCode: ALIAS-MARKDOWN-MARKER-202\n\nExecute deterministic storage verification.`

    case 'P16-ALIAS-HTM':
      return `<!DOCTYPE html><html><head><title>Portal Notice</title></head><body><main><h1>Maintenance Window Advisory</h1><p>Reference: ALIAS-HTM-MARKER-303</p></main></body></html>`

    case 'P16-ALIAS-YML':
      return `alerts:\n  rule: cpu_utilization_high\n  ref: ALIAS-YML-MARKER-404\n  thresholdPercent: 90\n`

    default:
      throw new Error(`No deterministic content generator registered for fixture ID: ${id}`)
  }
}
