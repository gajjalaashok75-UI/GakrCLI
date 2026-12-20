import { zipSync } from 'fflate'

export const MAX_ARCHIVE_FILES = 200
export const MAX_ARCHIVE_SIZE = 25 * 1024 * 1024

export function zipFiles(
  files: { name: string; data: Buffer | Uint8Array }[],
  level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6,
): Buffer {
  if (files.length > MAX_ARCHIVE_FILES) {
    throw new Error(
      `Too many files: ${files.length}; limit is ${MAX_ARCHIVE_FILES}.`,
    )
  }

  const entries: Record<string, Uint8Array> = {}
  let totalBytes = 0
  for (const file of files) {
    const name = file.name.trim()
    const parts = name.split(/[\\/]/)
    if (!name || name.startsWith('/') || name.startsWith('\\') || parts.includes('..')) {
      throw new Error(`Invalid archive entry path: ${JSON.stringify(file.name)}`)
    }
    totalBytes += file.data.byteLength
    if (totalBytes > MAX_ARCHIVE_SIZE) {
      throw new Error(
        `Archive is larger than ${MAX_ARCHIVE_SIZE} bytes.`,
      )
    }
    entries[name] = new Uint8Array(file.data)
  }
  return Buffer.from(zipSync(entries, { level }))
}

export function zipSingleFile(html: string, entryName = 'index.html'): Buffer {
  return zipFiles([{ name: entryName, data: Buffer.from(html, 'utf8') }])
}
