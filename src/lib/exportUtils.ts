import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as Print from 'expo-print';

// Shared CSV/PDF export plumbing for every admin export button (Today's
// Deliveries, Date Range, Courier Report, Facility Report, Exceptions,
// KPIs, Audit Log — see docs/ADMIN_FACILITY_GUIDE.md). Every export is
// client-side: it operates on data the admin has already fetched and is
// looking at, scoped by whatever filters are currently applied on screen —
// there is no separate "export" RPC, and nothing here can surface a field
// the admin's own screen doesn't already show.

export interface ExportColumn<T> {
  label: string;
  value: (row: T) => string | number | null | undefined;
}

function csvEscape(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

// Every export's metadata block: what filters produced this data, when, and
// by whom — required so a CSV/PDF handed to someone else is self-describing
// rather than an opaque data dump (see the Phase 8 brief's export
// requirements).
export function buildExportMetadataLines(title: string, appliedFilters: string, exportedByEmail: string): string[] {
  return [
    title,
    `Exported: ${new Date().toLocaleString()}`,
    `Exported by: ${exportedByEmail}`,
    `Filters: ${appliedFilters || 'None'}`,
    '',
  ];
}

export function buildCsv<T>(rows: T[], columns: ExportColumn<T>[], metadataLines: string[] = []): string {
  const header = columns.map((c) => csvEscape(c.label)).join(',');
  const body = rows.map((row) => columns.map((c) => csvEscape(c.value(row))).join(','));
  const metadata = metadataLines.map((line) => csvEscape(line));
  return [...metadata, header, ...body].join('\n');
}

function escapeHtml(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function buildHtmlTable<T>(
  title: string,
  rows: T[],
  columns: ExportColumn<T>[],
  metadataLines: string[] = []
): string {
  const headerCells = columns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join('');
  const bodyRows = rows
    .map((row) => `<tr>${columns.map((c) => `<td>${escapeHtml(c.value(row))}</td>`).join('')}</tr>`)
    .join('');
  const metaHtml = metadataLines.filter(Boolean).map((line) => `<p>${escapeHtml(line)}</p>`).join('');

  return `
    <html>
      <head>
        <meta charset="utf-8" />
        <style>
          body { font-family: -apple-system, Helvetica, Arial, sans-serif; padding: 24px; color: #1a1a1a; }
          h1 { font-size: 18px; margin-bottom: 4px; }
          p { font-size: 11px; color: #555; margin: 2px 0; }
          table { border-collapse: collapse; width: 100%; margin-top: 16px; }
          th, td { border: 1px solid #ccc; padding: 6px 8px; font-size: 11px; text-align: left; }
          th { background: #f0f0f0; }
        </style>
      </head>
      <body>
        <h1>${escapeHtml(title)}</h1>
        ${metaHtml}
        <table>
          <thead><tr>${headerCells}</tr></thead>
          <tbody>${bodyRows}</tbody>
        </table>
      </body>
    </html>
  `;
}

// Saves/shares a text file (CSV). Web: triggers a browser download via a
// Blob + temporary <a>. Native: writes to the app's cache dir, then opens
// the OS share sheet (expo-sharing) so the admin can save it wherever they
// like — there is no direct filesystem "download" concept on iOS/Android.
export async function exportCsvFile(filename: string, csvContent: string): Promise<{ error: string | null }> {
  try {
    if (Platform.OS === 'web') {
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      return { error: null };
    }

    const fileUri = `${FileSystem.cacheDirectory}${filename}`;
    await FileSystem.writeAsStringAsync(fileUri, csvContent, { encoding: FileSystem.EncodingType.UTF8 });

    const canShare = await Sharing.isAvailableAsync();
    if (canShare) {
      await Sharing.shareAsync(fileUri, { mimeType: 'text/csv', dialogTitle: filename });
    }

    return { error: null };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Export failed.' };
  }
}

// PDF export: renders the given HTML via expo-print's native print
// pipeline. Opens the platform print dialog, which on every platform this
// app targets (web, iOS, Android) includes a "Save as PDF" destination —
// this is the standard Expo-recommended path and avoids pulling in a
// separate PDF-generation library.
export async function exportPdf(html: string): Promise<{ error: string | null }> {
  try {
    await Print.printAsync({ html });
    return { error: null };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'PDF export failed.' };
  }
}
