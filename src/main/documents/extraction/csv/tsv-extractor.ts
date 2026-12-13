import type {
  IDocumentExtractor,
  ExtractorMetadata,
  DocumentExtractionRequest,
  DocumentExtractionContext,
  DocumentExtractionResult
} from '../types'
import { normalizeFormatExtension } from '../format-detector'
import { extractDelimitedTabularDocument, type CsvExtractorOptions } from './csv-extractor'

/**
 * Tab-Separated Values (.tsv) extractor reusing the RFC 4180 streaming tabular parser
 * with `delimiter: '\t'`, UTF-8/UTF-16 BOM decoding, ragged-row handling, and header states.
 */
export class TsvExtractor implements IDocumentExtractor {
  public readonly metadata: ExtractorMetadata = {
    id: 'tsv-extractor',
    name: 'RFC 4180 TSV Tabular Extractor',
    version: '1.0.0',
    supportedFormats: ['tsv'],
    supportedMimeTypes: ['text/tab-separated-values', 'text/tsv'],
    isHeavy: false,
    requiresUtilityProcess: false
  }

  public supports(format: string): boolean {
    return normalizeFormatExtension(format) === 'tsv'
  }

  public async extract(
    request: DocumentExtractionRequest,
    context?: DocumentExtractionContext,
    options?: CsvExtractorOptions
  ): Promise<DocumentExtractionResult> {
    return extractDelimitedTabularDocument({
      request,
      context,
      extractorOptions: options,
      format: 'tsv',
      delimiter: '\t',
      extractorMetadata: this.metadata
    })
  }
}
