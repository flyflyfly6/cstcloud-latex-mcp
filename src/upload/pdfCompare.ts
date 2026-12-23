/**
 * Lightweight PDF inspection & local-vs-cloud consistency comparison.
 *
 * Avoids heavy native dependencies: counts pages using a pure-Node PDF object scan
 * and optionally invokes `pdfinfo` / `pdftotext` if available on PATH.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

export interface PdfSummary {
  path: string;
  sizeBytes: number;
  pageCount: number | null;
  pageCountSource: 'pdfinfo' | 'regex' | 'unavailable';
}

export interface PdfComparisonReport {
  cloud: PdfSummary;
  local: PdfSummary;
  pageCountMatch: boolean | null;
  sizeDiffBytes: number;
  sizeDiffRatio: number;
  textSimilarityNote?: string;
}

function tryPdfInfoPages(pdfPath: string): number | null {
  try {
    const out = execFileSync('pdfinfo', [pdfPath], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    });
    const m = out.match(/^Pages:\s*(\d+)/m);
    return m ? parseInt(m[1], 10) : null;
  } catch {
    return null;
  }
}

function tryRegexPages(buffer: Buffer): number | null {
  // Match "/Type /Page" but not "/Type /Pages"
  const latin1 = buffer.toString('latin1');
  const matches = latin1.match(/\/Type\s*\/Page(?![sA-Za-z])/g);
  return matches ? matches.length : null;
}

function tryExtractText(pdfPath: string): string | null {
  try {
    const out = execFileSync('pdftotext', [pdfPath, '-'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10000,
      maxBuffer: 20 * 1024 * 1024,
    });
    return out;
  } catch {
    return null;
  }
}

function normalizeWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export function inspectPdf(pdfPath: string): PdfSummary {
  const buf = fs.readFileSync(pdfPath);
  const fromInfo = tryPdfInfoPages(pdfPath);
  if (fromInfo !== null) {
    return {
      path: pdfPath,
      sizeBytes: buf.length,
      pageCount: fromInfo,
      pageCountSource: 'pdfinfo',
    };
  }
  const fromRegex = tryRegexPages(buf);
  return {
    path: pdfPath,
    sizeBytes: buf.length,
    pageCount: fromRegex,
    pageCountSource: fromRegex !== null ? 'regex' : 'unavailable',
  };
}

export function comparePdfs(cloudPdfPath: string, localPdfPath: string): PdfComparisonReport {
  const cloud = inspectPdf(cloudPdfPath);
  const local = inspectPdf(localPdfPath);

  const pageCountMatch =
    cloud.pageCount !== null && local.pageCount !== null
      ? cloud.pageCount === local.pageCount
      : null;

  const sizeDiffBytes = cloud.sizeBytes - local.sizeBytes;
  const sizeDiffRatio =
    local.sizeBytes > 0 ? Math.abs(sizeDiffBytes) / local.sizeBytes : 0;

  let textSimilarityNote: string | undefined;
  const cloudText = tryExtractText(cloudPdfPath);
  const localText = tryExtractText(localPdfPath);
  if (cloudText !== null && localText !== null) {
    const normCloud = normalizeWhitespace(cloudText);
    const normLocal = normalizeWhitespace(localText);
    if (normCloud === normLocal) {
      textSimilarityNote = 'Extracted text matches identically (after whitespace normalization).';
    } else {
      const lenDiff = normCloud.length - normLocal.length;
      textSimilarityNote =
        `Extracted text differs (cloud: ${normCloud.length} chars, local: ${normLocal.length} chars, diff: ${lenDiff >= 0 ? '+' : ''}${lenDiff}). ` +
        'Minor differences may be caused by TeX Live version or font differences.';
    }
  }

  return {
    cloud,
    local,
    pageCountMatch,
    sizeDiffBytes,
    sizeDiffRatio,
    textSimilarityNote,
  };
}
